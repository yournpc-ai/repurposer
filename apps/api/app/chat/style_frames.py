"""Proposal attachments live on existing openings, snapshots and director documents."""

import asyncio
import json
from uuid import UUID, uuid4, uuid5

import structlog
from sqlalchemy import select

from app.agents.tool_loop import ToolObservation
from app.chat.creative_review import ensure_current_opening, from_message
from app.editing.sources import register_snapshot, snapshot_accessible_in_project
from app.models.ids import source_snapshot_id
from app.models.schemas import ProposalFrame
from app.models.tables import Composition, Message, SourceSnapshot, now_utc
from app.providers import storage
from app.tools.video.preparation import store_source_bytes
from app.tools.video.style_frames import (
    ReadStyleFrameArgs,
    RenderStyleFramesArgs,
    StoredStyleFrame,
    StyleFrameArgs,
    drawing_digest,
    extract_style_frame_swatches,
    fixed_images,
    inspect_png,
    measure_style_frame_telemetry,
    png_bytes,
    render_png_with_telemetry,
)

log = structlog.get_logger()


async def check_base(db, project, review):
    query = select(Composition).where(
        Composition.origin_project_id == project.id, Composition.owner_id == project.user_id
    )
    if review.composition_id:
        query = query.where(Composition.id == review.composition_id)
    work = await db.scalar(query.execution_options(populate_existing=True))
    if (work.id if work else None) != review.composition_id or (
        work and work.current_version_id != review.version_id
    ):
        raise ValueError("The work changed. Reopen its current version before presenting a frame.")


async def check_receipt(db, project, snap):
    if (
        not snapshot_accessible_in_project(
            snap, owner_id=project.user_id, project_id=project.id, kind="image"
        )
        or snap.origin_project_id != project.id
    ):
        raise ValueError("Frame unavailable.")
    meta = (snap.meta or {}).get("proposal_frame")
    if not isinstance(meta, dict) or not meta.get("frame") or not meta.get("drawing"):
        raise ValueError(
            "This snapshot is not a rendered style frame (only style frames created by render_style_frames can be revisited with read_style_frame)."
        )
    frame = ProposalFrame.model_validate(meta.get("frame"))
    args = StoredStyleFrame.model_validate(meta.get("drawing"))
    images = await fixed_images(db, project, args.asset_ids)
    if (
        frame.input_digest != drawing_digest(args, images)
        or frame.snapshot_id != snap.id
        or frame.digest != snap.digest
        or frame.sources != args.asset_ids
        or (frame.width, frame.height) not in ((None, None), (args.width, args.height))
        or frame.intent != args.intent
        or frame.at_seconds != args.at_seconds
        or frame.kind != ("mockup" if images else "illustration")
    ):
        raise ValueError("The drawing or source identity has changed.")
    return frame, args


async def presented_frame(db, project, sid, *, conversation_id=None, lock=False):
    """Only expose submitted attachments, including superseded ones, never unfinished work."""
    snap = await db.get(SourceSnapshot, sid)
    frame, args = await check_receipt(db, project, snap)
    meta = snap.meta["proposal_frame"]
    opening_id = UUID(meta["opening_id"])
    opening = await db.get(Message, opening_id, with_for_update=lock, populate_existing=lock)
    if (
        not opening
        or opening.turn_state not in ("settled", "in_flight")
        or (conversation_id and opening.conversation_id != conversation_id)
    ):
        raise ValueError("Frame unavailable.")
    if opening.turn_state == "in_flight":
        live = (opening.intent or {}).get("live_proposal")
        if (
            isinstance(live, dict)
            and live.get("project_id") == str(project.id)
            and live.get("work_id") == meta["work_id"]
            and live.get("base_version_id") == meta["base_version_id"]
            and frame.model_dump(mode="json") in (live.get("frames") or [])
        ):
            return snap, opening, args
        raise ValueError("This frame has not been presented.")
    proposals = await db.scalars(
        select(Message).where(
            Message.conversation_id == opening.conversation_id,
            Message.turn_id == opening.id,
            Message.role == "assistant",
            Message.intent.has_key("proposal"),
        )
    )
    for row in proposals:
        proposal = row.intent["proposal"]
        if (
            proposal["project_id"] == str(project.id)
            and proposal["work_id"] == meta["work_id"]
            and proposal["base_version_id"] == meta["base_version_id"]
            and frame.model_dump(mode="json") in proposal["frames"]
            and any(
                b.get("kind") == "director_script" and b.get("frames") == proposal["frames"]
                for b in row.blocks or []
            )
        ):
            return snap, opening, args
    raise ValueError("This frame has not been presented.")


async def ready_for_approval(db, project, proposal):
    frames = proposal.get("frames") or []
    for item in frames:
        try:
            snap, _, _ = await presented_frame(db, project, UUID(item["snapshot_id"]))
            if snap.meta["proposal_frame"]["frame"] != item:
                return False
            await png_bytes(snap)
        except ValueError:
            return False
    return True


async def _draw(turn, args):
    from app.chat.service import TurnStopped, _lock_turn_for_transcript_write
    from app.models.database import AsyncSessionLocal

    project, review = turn.project, turn.creative_review
    if review.status in {"ambiguous", "duplicate"}:
        raise ValueError("Select the current work before drawing.")
    async with AsyncSessionLocal() as read_db:
        opening = await read_db.get(Message, turn.turn_id, populate_existing=True)
        if (
            not opening
            or opening.turn_state != "in_flight"
            or (opening.intent or {}).get("stop_requested_at")
            or (opening.intent or {}).get("resume_after_seq") != turn.frame_resume_seq
        ):
            raise TurnStopped(str(turn.turn_id))
        await ensure_current_opening(read_db, opening)
        started = now_utc()
        log.info("style_frame_started", turn_id=str(turn.turn_id), started_at=started.isoformat())
        await check_base(read_db, project, review)
        images = await fixed_images(read_db, project, args.asset_ids)
        digest = drawing_digest(args, images)
        anchor = uuid5(turn.turn_id, digest)
        cached = await read_db.scalar(
            select(SourceSnapshot).where(
                SourceSnapshot.owner_id == project.user_id,
                SourceSnapshot.origin_project_id == project.id,
                SourceSnapshot.meta["proposal_frame"]["opening_id"].astext == str(turn.turn_id),
                SourceSnapshot.meta["proposal_frame"]["frame"]["input_digest"].astext == digest,
            )
        )
        if cached:
            frame, _ = await check_receipt(read_db, project, cached)
            cached_bytes = await png_bytes(cached)
            cached_tel = await asyncio.to_thread(measure_style_frame_telemetry, cached_bytes, None)
            return frame, await asyncio.to_thread(inspect_png, cached_bytes, args), cached_tel

        effective_style = args.style
        if effective_style is None and review.version_id is not None:
            from app.editing.store import content_of
            from app.models.tables import CompositionVersion

            base_version = await read_db.get(CompositionVersion, review.version_id)
            if base_version is not None:
                effective_style = content_of(base_version).settings.style

    data, dom_telemetry = await render_png_with_telemetry(
        args, images, review.basis.work_id, turn.turn_id, style=effective_style
    )
    observation = await asyncio.to_thread(inspect_png, data, args)
    telemetry = await asyncio.to_thread(measure_style_frame_telemetry, data, dom_telemetry)
    barcode_hex, dominant_hexes = await asyncio.to_thread(extract_style_frame_swatches, data)
    finished = now_utc()
    # An opaque path keeps the public-read storage adapter out of the Chat URL contract.
    directory = storage.snapshot_dir(project.user_id, project.id) + "/proposals/" + uuid4().hex
    key, sha = await store_source_bytes(data, ".png", "image/png", directory=directory)
    frame = ProposalFrame(
        snapshot_id=source_snapshot_id(project.user_id, anchor, "image", sha),
        digest=sha,
        input_digest=digest,
        sources=args.asset_ids,
        width=args.width,
        height=args.height,
        at_seconds=args.at_seconds,
        intent=args.intent,
        kind="mockup" if images else "illustration",
        barcode_hex=barcode_hex,
        dominant_hexes=dominant_hexes,
    )
    # Do not leave the unique upload behind on a late Stop or a duplicate.
    discard = True
    try:
        async with AsyncSessionLocal() as db:
            opening = await _lock_turn_for_transcript_write(
                db, turn.turn_id, require_in_flight=True
            )
            if (opening.intent or {}).get("resume_after_seq") != turn.frame_resume_seq:
                raise TurnStopped(str(turn.turn_id))
            current = from_message(opening)
            if (
                not current
                or opening.conversation_id != turn.conversation_id
                or current.basis.work_id != review.basis.work_id
                or current.version_id != review.version_id
            ):
                raise ValueError("The proposal was superseded.")
            await ensure_current_opening(db, opening)
            await check_base(db, project, current)
            if images != await fixed_images(db, project, args.asset_ids):
                raise ValueError("A source has changed.")
            existing = await db.get(SourceSnapshot, frame.snapshot_id)
            if existing:
                await check_receipt(db, project, existing)
            else:
                await register_snapshot(
                    db,
                    owner_id=project.user_id,
                    asset=None,
                    identity=anchor,
                    origin_project_id=project.id,
                    kind="image",
                    storage_key=key,
                    digest=sha,
                    captured_at=finished,
                    duration_ticks=None,
                    meta={
                        "width": args.width,
                        "height": args.height,
                        "content_type": "image/png",
                        "proposal_frame": {
                            "work_id": str(review.basis.work_id),
                            "opening_id": str(opening.id),
                            "base_version_id": str(review.version_id)
                            if review.version_id
                            else None,
                            "frame": frame.model_dump(mode="json"),
                            "drawing": args.model_dump(mode="json"),
                            "started_at": started.isoformat(),
                            "png_at": finished.isoformat(),
                        },
                    },
                )
            discard = existing is not None
            await db.commit()
    finally:
        if discard:
            try:
                await storage.delete(key)
            except Exception:
                log.warning("style_frame_cleanup_failed", turn_id=str(turn.turn_id))
    log.info(
        "style_frame_ready",
        turn_id=str(turn.turn_id),
        snapshot_id=str(frame.snapshot_id),
        sent_at=opening.created_at.isoformat(),
        png_at=finished.isoformat(),
        media_credits=0,
    )
    return frame, observation, telemetry


async def _draw_batch(turn, args_list: list[StyleFrameArgs]):
    """Render 1..6 style frames in parallel with one pre-read and one post-commit DB roundtrip."""
    from app.chat.service import TurnStopped, _lock_turn_for_transcript_write
    from app.models.database import AsyncSessionLocal

    if len(args_list) == 1:
        drawn = await _draw(turn, args_list[0])
        frame, obs, tel = (*drawn, None) if len(drawn) == 2 else drawn
        return [(0, frame, obs, tel)], []

    project, review = turn.project, turn.creative_review
    if review.status in {"ambiguous", "duplicate"}:
        raise ValueError("Select the current work before drawing.")

    all_asset_ids = list(dict.fromkeys(sid for a in args_list for sid in a.asset_ids))
    async with AsyncSessionLocal() as read_db:
        opening = await read_db.get(Message, turn.turn_id, populate_existing=True)
        if (
            not opening
            or opening.turn_state != "in_flight"
            or (opening.intent or {}).get("stop_requested_at")
            or (opening.intent or {}).get("resume_after_seq") != turn.frame_resume_seq
        ):
            raise TurnStopped(str(turn.turn_id))
        await ensure_current_opening(read_db, opening)
        started = now_utc()
        log.info("style_frame_batch_started", turn_id=str(turn.turn_id), count=len(args_list))
        await check_base(read_db, project, review)
        all_images = await fixed_images(read_db, project, all_asset_ids) if all_asset_ids else {}

        base_style = None
        if review.version_id is not None and any(a.style is None for a in args_list):
            from app.editing.store import content_of
            from app.models.tables import CompositionVersion

            base_version = await read_db.get(CompositionVersion, review.version_id)
            if base_version is not None:
                base_style = content_of(base_version).settings.style

        per_item = []
        digests = []
        for idx, a in enumerate(args_list):
            imgs = {sid: all_images[sid] for sid in a.asset_ids}
            dg = drawing_digest(a, imgs)
            digests.append(dg)
            per_item.append((idx, a, imgs, dg, uuid5(turn.turn_id, dg)))

        cached_rows = (
            await read_db.scalars(
                select(SourceSnapshot).where(
                    SourceSnapshot.owner_id == project.user_id,
                    SourceSnapshot.origin_project_id == project.id,
                    SourceSnapshot.meta["proposal_frame"]["opening_id"].astext == str(turn.turn_id),
                    SourceSnapshot.meta["proposal_frame"]["frame"]["input_digest"].astext.in_(digests),
                )
            )
        ).all()
        cached_by_digest = {
            (r.meta or {}).get("proposal_frame", {}).get("frame", {}).get("input_digest"): r
            for r in cached_rows
        }
        ready: list[tuple[int, ProposalFrame, object, dict | None]] = []
        to_render = []
        for idx, a, imgs, dg, anchor in per_item:
            cached = cached_by_digest.get(dg)
            if cached:
                frame, _ = await check_receipt(read_db, project, cached)
                cached_bytes = await png_bytes(cached)
                obs = await asyncio.to_thread(inspect_png, cached_bytes, a)
                tel = await asyncio.to_thread(measure_style_frame_telemetry, cached_bytes, None)
                ready.append((idx, frame, obs, tel))
            else:
                to_render.append((idx, a, imgs, dg, anchor))

    if not to_render:
        ready.sort(key=lambda r: r[0])
        return ready, []

    render_sem = asyncio.Semaphore(3)

    async def _render_one(idx, a, imgs, dg, anchor):
        eff_style = a.style if a.style is not None else base_style
        async with render_sem:
            data, dom_telemetry = await render_png_with_telemetry(
                a, imgs, review.basis.work_id, turn.turn_id, style=eff_style
            )
        obs = await asyncio.to_thread(inspect_png, data, a)
        tel = await asyncio.to_thread(measure_style_frame_telemetry, data, dom_telemetry)
        barcode_hex, dominant_hexes = await asyncio.to_thread(extract_style_frame_swatches, data)
        finished = now_utc()
        directory = storage.snapshot_dir(project.user_id, project.id) + "/proposals/" + uuid4().hex
        key, sha = await store_source_bytes(data, ".png", "image/png", directory=directory)
        frame = ProposalFrame(
            snapshot_id=source_snapshot_id(project.user_id, anchor, "image", sha),
            digest=sha,
            input_digest=dg,
            sources=a.asset_ids,
            width=a.width,
            height=a.height,
            at_seconds=a.at_seconds,
            intent=a.intent,
            kind="mockup" if imgs else "illustration",
            barcode_hex=barcode_hex,
            dominant_hexes=dominant_hexes,
        )
        return (idx, a, imgs, anchor, key, sha, finished, frame, obs, tel)

    results = await asyncio.gather(
        *(_render_one(*item) for item in to_render), return_exceptions=True
    )
    rendered = []
    failed: list[dict] = []
    for (idx, a, *_), res in zip(to_render, results, strict=True):
        if isinstance(res, TurnStopped):
            raise res
        if isinstance(res, Exception):
            err_text = str(res).strip() or type(res).__name__
            log.warning(
                "style_frame_item_failed",
                turn_id=str(turn.turn_id),
                frame_index=idx,
                error_type=type(res).__name__,
                error=err_text[:240],
            )
            failed.append({"index": idx, "intent": a.intent, "error": err_text})
        else:
            rendered.append(res)

    if not rendered:
        ready.sort(key=lambda r: r[0])
        return ready, failed

    keys_to_discard = {r[4] for r in rendered}
    try:
        async with AsyncSessionLocal() as db:
            opening = await _lock_turn_for_transcript_write(
                db, turn.turn_id, require_in_flight=True
            )
            if (opening.intent or {}).get("resume_after_seq") != turn.frame_resume_seq:
                raise TurnStopped(str(turn.turn_id))
            current = from_message(opening)
            if (
                not current
                or opening.conversation_id != turn.conversation_id
                or current.basis.work_id != review.basis.work_id
                or current.version_id != review.version_id
            ):
                raise ValueError("The proposal was superseded.")
            await ensure_current_opening(db, opening)
            await check_base(db, project, current)
            if all_asset_ids and all_images != await fixed_images(db, project, all_asset_ids):
                raise ValueError("A source has changed.")
            for idx, a, _imgs, anchor, key, sha, finished, frame, obs, tel in rendered:
                existing = await db.get(SourceSnapshot, frame.snapshot_id)
                if existing:
                    await check_receipt(db, project, existing)
                else:
                    await register_snapshot(
                        db,
                        owner_id=project.user_id,
                        asset=None,
                        identity=anchor,
                        origin_project_id=project.id,
                        kind="image",
                        storage_key=key,
                        digest=sha,
                        captured_at=finished,
                        duration_ticks=None,
                        meta={
                            "width": a.width,
                            "height": a.height,
                            "content_type": "image/png",
                            "proposal_frame": {
                                "work_id": str(review.basis.work_id),
                                "opening_id": str(opening.id),
                                "base_version_id": str(review.version_id)
                                if review.version_id
                                else None,
                                "frame": frame.model_dump(mode="json"),
                                "drawing": a.model_dump(mode="json"),
                                "started_at": started.isoformat(),
                                "png_at": finished.isoformat(),
                            },
                        },
                    )
                    keys_to_discard.discard(key)
                ready.append((idx, frame, obs, tel))
            await db.commit()
    finally:
        for key in keys_to_discard:
            try:
                await storage.delete(key)
            except Exception:
                log.warning("style_frame_cleanup_failed", turn_id=str(turn.turn_id))

    ready.sort(key=lambda r: r[0])
    log.info(
        "style_frame_batch_ready",
        turn_id=str(turn.turn_id),
        succeeded=len(ready),
        failed=len(failed),
    )
    return ready, failed


def _detect_repeated_layout_template(frame_entries: list[dict]) -> dict | None:
    """Detect when >=3 frames (and >=50% of batch) lock a multi-block text stack onto the same horizontal side."""
    total = len(frame_entries)
    if total < 3:
        for entry in frame_entries:
            tel = entry.get("telemetry") if isinstance(entry, dict) else None
            if isinstance(tel, dict):
                tel.pop("_layout_probe", None)
                if not tel:
                    entry.pop("telemetry", None)
        return None
    left_indices: list[int] = []
    right_indices: list[int] = []
    for entry in frame_entries:
        tel = entry.get("telemetry") if isinstance(entry, dict) else None
        if not isinstance(tel, dict):
            continue
        probe = tel.pop("_layout_probe", None)
        bc = probe.get("blocks") if isinstance(probe, dict) else tel.get("canvas_text_block_count")
        xc = probe.get("x_center") if isinstance(probe, dict) else tel.get("canvas_text_x_center")
        if not tel:
            entry.pop("telemetry", None)
        if not isinstance(bc, (int, float)) or bc < 4 or not isinstance(xc, (int, float)):
            continue
        if xc < 0.42:
            left_indices.append(int(entry["index"]))
        elif xc > 0.58:
            right_indices.append(int(entry["index"]))
    for side, idxs in (("left", left_indices), ("right", right_indices)):
        if len(idxs) >= 3 and (len(idxs) / total) >= 0.5:
            return {
                "warning": "repeated_layout_template",
                "side": side,
                "frame_indices": idxs,
                "count": len(idxs),
                "total": total,
                "note": (
                    f"{len(idxs)}/{total} frames place a {side}-side multi-block text stack. "
                    "One structured breakdown frame is fine, but repeating the same side-column template across most acts reads like a slide deck—vary staging with full-bleed 3D/visual motion and restrained 1-2 word anchors on other acts."
                ),
            }
    return None


async def execute_style_frame(turn, args):
    from app.chat.service import TurnStopped

    reading = isinstance(args, ReadStyleFrameArgs)
    try:
        if reading:
            in_turn_candidates = set(getattr(turn, "frame_candidates", ()) or ()) | set(
                getattr(turn, "unpublished_frames", ()) or ()
            )
            if args.snapshot_id in in_turn_candidates:
                snap = await turn.db.get(SourceSnapshot, args.snapshot_id)
                _, drawing = await check_receipt(turn.db, turn.project, snap)
            else:
                snap, _, drawing = await presented_frame(
                    turn.db, turn.project, args.snapshot_id, conversation_id=turn.conversation_id
                )
            if snap.meta["proposal_frame"]["work_id"] != str(turn.creative_review.basis.work_id):
                raise ValueError("Select this frame's work first.")
            image = await asyncio.to_thread(inspect_png, await png_bytes(snap), drawing)
            payload = {
                "reference_only": str(snap.id),
                "intent": drawing.intent,
                "width": drawing.width,
                "height": drawing.height,
                "at_seconds": drawing.at_seconds,
                "asset_ids": [str(a) for a in drawing.asset_ids],
                "note": (
                    "Visual reference only: anchor palette, typography feel, material, and lighting mood from this frame. "
                    "Do not copy its HTML/layout shell across acts; compose each scene's stage fresh for its own narrative beat."
                ),
            }
            image.caption = "Proposed still · " + str(args.snapshot_id)
            return ToolObservation(
                json.dumps(payload, ensure_ascii=False), images=(image,), persist=False
            )

        if isinstance(args, RenderStyleFramesArgs):
            single_args_list = args.to_single_args()
            ready, failed = await _draw_batch(turn, single_args_list)
            if not ready:
                err_msg = "; ".join(f"frame[{f['index']}] ({f['intent']}): {f['error']}" for f in failed)
                raise ValueError(err_msg or "Failed to render style frames.")
            turn.frame_failed = False
            candidates = turn.__dict__.setdefault("frame_candidates", [])
            if isinstance(candidates, set):
                candidates = list(candidates)
                turn.__dict__["frame_candidates"] = candidates
            unpublished = turn.__dict__.setdefault("unpublished_frames", [])
            frame_times = turn.__dict__.setdefault("unpublished_frame_times", {})
            frame_entries = []
            images_out = []
            for entry_tuple in ready:
                if len(entry_tuple) == 3:
                    idx, frame, img = entry_tuple
                    tel = None
                else:
                    idx, frame, img, tel = entry_tuple
                if frame.snapshot_id not in candidates:
                    candidates.append(frame.snapshot_id)
                at_s = float(getattr(frame, "at_seconds", single_args_list[idx].at_seconds))
                frame_times[frame.snapshot_id] = at_s
                if frame.snapshot_id not in unpublished:
                    unpublished.append(frame.snapshot_id)
                turn.unpublished_frame = frame.snapshot_id
                img.caption = f"Proposed still {idx + 1} · {frame.intent} · {frame.snapshot_id}"
                images_out.append(img)
                entry = {
                    "index": idx,
                    "frame_id": str(frame.snapshot_id),
                    "kind": frame.kind,
                    "at_seconds": at_s,
                    "intent": frame.intent,
                    "markdown_embed": f"![{frame.intent}](#workbench:frame/{frame.snapshot_id})",
                }
                if tel:
                    entry["telemetry"] = tel
                frame_entries.append(entry)
            unpublished.sort(key=lambda sid: frame_times.get(sid, 0.0))
            batch_layout_warn = _detect_repeated_layout_template(frame_entries)
            payload = {
                "frame_ids": [e["frame_id"] for e in frame_entries],
                "frames": frame_entries,
                "markdown_embeds": "\n".join(e["markdown_embed"] for e in frame_entries),
                **({"batch_telemetry": batch_layout_warn} if batch_layout_warn else {}),
                "delivery": (
                    "Inspect the rendered PNGs and any per-frame/batch telemetry findings (overlaps, edge clipping, tiny text, portrait bottom-22% caption-zone text, dark void ratio, canvas text competing with narration, subtitle copy duplication, or repeated side-column layout template) before submitting. "
                    "Pass all kept frame_ids in chronological order to submit_proposal(document, frame_ids, review_scope, awaiting_approval=true). "
                    "After success, place markdown_embeds consecutively inside your reply so the UI presents them as an interactive 3D CoverFlow storyboard rail. "
                    "For style only, use a brief shot note as document. "
                    "Each frame anchors its moment's palette, typography feel, material, and lighting mood — never copy its layout shell across acts."
                ),
            }
            if failed:
                payload["failed"] = failed
                payload["delivery"] += " Redraw only the failed frame(s) if needed, or proceed with the succeeded frames."
            elif len(candidates) >= 5:
                payload["delivery"] += (
                    " You already have a full storyboard set for this turn. "
                    "Submit these frames in chronological order now; redraw only if a material error prevents judging the direction."
                )
            return ToolObservation(
                json.dumps(payload, ensure_ascii=False), images=tuple(images_out), persist=False
            )

        # Single StyleFrameArgs path (used by internal callers / direct unit tests).
        drawn = await _draw(turn, args)
        frame, image, tel = (*drawn, None) if len(drawn) == 2 else drawn
        if isinstance(tel, dict):
            tel.pop("_layout_probe", None)
            if not tel:
                tel = None
        turn.frame_failed = False
        candidates = turn.__dict__.setdefault("frame_candidates", [])
        if isinstance(candidates, set):
            candidates = list(candidates)
            turn.__dict__["frame_candidates"] = candidates
        if frame.snapshot_id not in candidates:
            candidates.append(frame.snapshot_id)
        unpublished = turn.__dict__.setdefault("unpublished_frames", [])
        frame_times = turn.__dict__.setdefault("unpublished_frame_times", {})
        frame_times[frame.snapshot_id] = float(getattr(frame, "at_seconds", args.at_seconds))
        if frame.snapshot_id not in unpublished:
            unpublished.append(frame.snapshot_id)
        unpublished.sort(key=lambda sid: frame_times.get(sid, 0.0))
        turn.unpublished_frame = frame.snapshot_id
        payload = {
            "frame_id": str(frame.snapshot_id),
            "kind": frame.kind,
            "at_seconds": getattr(frame, "at_seconds", args.at_seconds),
            "intent": frame.intent,
            "markdown_embed": f"![{frame.intent}](#workbench:frame/{frame.snapshot_id})",
            **({"telemetry": tel} if tel else {}),
            "delivery": (
                "Inspect the rendered PNG and any telemetry findings before submitting. "
                "Pass all kept frame_ids in chronological order to submit_proposal(document, frame_ids, review_scope, awaiting_approval=true). "
                "After success, place their markdown_embed lines consecutively inside your reply so the UI presents them as an interactive 3D CoverFlow storyboard rail. "
                "For style only, use a brief shot note as document. "
                "Each frame anchors its moment's palette, typography feel, material, and lighting mood — never copy its layout shell across acts."
            ),
        }
        if len(candidates) >= 5:
            payload["delivery"] += (
                " You already have a full 5-frame storyboard set for this turn. "
                "Submit these frames in chronological order now; redraw only if a material error "
                "prevents judging the direction."
            )
        image.caption = "Proposed still · " + str(frame.snapshot_id)
        return ToolObservation(
            json.dumps(payload, ensure_ascii=False), images=(image,), persist=False
        )
    except TurnStopped:
        raise
    except Exception as exc:
        # A later failed experiment must not discard a usable candidate.
        if not reading and not getattr(turn, "unpublished_frame", None):
            turn.frame_failed = True
        log.warning("style_frame_failed", turn_id=str(turn.turn_id), error=type(exc).__name__)
        detail = str(exc)[:350] if isinstance(exc, ValueError) else ""
        return ToolObservation(
            "No image available. Retry if useful, otherwise disclose this and submit the complete written script. Never claim a frame is attached. "
            + detail,
            ok=False,
            persist=False,
        )
