"""Project video observations, scoped confirmations and delivery facts."""

import asyncio
import base64
import json
import re
from datetime import UTC, datetime
from typing import TYPE_CHECKING, Any
from uuid import UUID

import structlog
from botocore.exceptions import BotoCoreError, ClientError

from app.agents.tool_loop import TerminalRefusal, ToolObservation
from app.chat.activity_receipts import SkillReadReceipt
from app.models.schemas import (
    BuiltInSkillReference,
    DirectorLedger,
    ExternalSkillReference,
    ProjectBrief,
    ProbeReferenceVideoArgs,
    AlignRecordingArgs,
    ReviewVideoArgs,
    CompareVideoFramesArgs,
    LoadSkillArgs,
    SkillReference,
)
from app.models.tables import Message, Project

if TYPE_CHECKING:
    pass


def audio_candidate_context_lines(candidate_logs: list[dict[str, Any]]) -> list[str]:
    """Project persisted music/voice sets and selections into model-facing facts.

    Candidate rows have empty prose by design, so the ordinary recent-message
    projection cannot carry their identities into the selection turn. This is
    a read-only projection of the same candidates_log archive used by selection;
    it never chooses a set on the user's behalf.
    """
    import json

    sets: dict[str, dict[str, Any]] = {}
    for log in candidate_logs:
        events = log.get("events") if isinstance(log, dict) else None
        if not isinstance(events, list):
            continue
        for event in events:
            if not isinstance(event, dict):
                continue
            set_id = event.get("candidate_set_id")
            if not isinstance(set_id, str) or not set_id:
                continue
            kind = event.get("kind")
            if kind in {"music_set", "voice_set"}:
                members = event.get("members")
                expected_provider = "music_library" if kind == "music_set" else "voice_library"
                if (
                    event.get("asset_id") is not None
                    or not isinstance(members, list)
                    or not members
                    or not all(
                        isinstance(member, dict)
                        and member.get("provider") == expected_provider
                        for member in members
                    )
                ):
                    continue
                sets[set_id] = {
                    "candidate_set_id": set_id,
                    "candidate_kind": (
                        "music"
                        if kind == "music_set"
                        else "voice"
                    ),
                    "topic": event.get("topic"),
                    "members": [
                        {
                            "member_index": index,
                            "ordinal": index + 1,
                            "title": member.get("title"),
                            "duration_seconds": member.get("duration_seconds") or member.get("end"),
                        }
                        for index, member in enumerate(members)
                    ],
                    "selected": [],
                }
            elif kind == "selection" and set_id in sets:
                selected = event.get("selected")
                if isinstance(selected, list):
                    sets[set_id]["selected"] = [
                        index for index in selected
                        if isinstance(index, int) and not isinstance(index, bool)
                    ]
    if not sets:
        return []
    return [
        "已保存的音频候选集（供后续选择时引用）：",
        *(json.dumps(item, ensure_ascii=False) for item in sets.values()),
    ]


async def _owned_video_output(db, project, mention):
    from sqlalchemy import select

    from app.models.tables import Output

    try:
        output_id = UUID(str(mention.id))
    except ValueError:
        return None
    return await db.scalar(select(Output).join(Project, Output.project_id == Project.id).where(
        Output.id == output_id, Output.project_id == project.id, Project.user_id == project.user_id
    ))


async def _owned_video_version(db, project, mention):
    from sqlalchemy import select

    from app.models.tables import Composition, CompositionVersion

    try:
        version_id = UUID(str(mention.id))
    except ValueError:
        return None
    return await db.scalar(
        select(CompositionVersion)
        .join(Composition, CompositionVersion.composition_id == Composition.id)
        .where(
            CompositionVersion.id == version_id,
            Composition.origin_project_id == project.id,
            Composition.owner_id == project.user_id,
        )
    )


async def video_target_hint(db, project, mentions=()):
    pins = [m for m in mentions or [] if m.type == "output"]
    if pins:
        unique_ids = list(dict.fromkeys(m.id for m in pins))
        if len(unique_ids) > 1:
            return {"unavailable": True, "multiple_outputs": True}
        regions = [m.region.model_dump(mode="json") for m in pins if m.region]
        row = await _owned_video_output(db, project, pins[0])
        if row is not None and row.composition_id and row.composition_version_id:
            hint = {
                "output_id": str(row.id),
                "output_version_id": str(row.composition_version_id),
                "composition_id": str(row.composition_id),
                "version_id": str(row.composition_version_id),
            }
        else:
            ver = await _owned_video_version(db, project, pins[0])
            if ver is None:
                return {"unavailable": True}
            hint = {
                "composition_id": str(ver.composition_id),
                "version_id": str(ver.id),
            }
        if len(regions) == 1:
            hint["selected_region"] = regions[0]
        elif len(regions) > 1:
            hint["selected_regions"] = regions
        return hint
    return None


async def video_context_lines(
    db, project, mentions=(), *, skill: SkillReference | None = None,
):
    """Skill, candidate and presentation facts; resources have one fresh assembler."""
    import json

    from sqlalchemy import select

    from app.models.tables import Conversation
    candidate_logs = list((await db.execute(
        select(Message.intent)
        .join(Conversation, Message.conversation_id == Conversation.id)
        .where(
            Conversation.project_id == project.id,
            Conversation.user_id == project.user_id,
            Message.intent["type"].astext == "candidates_log",
        )
        .order_by(Message.seq)
    )).scalars())
    lines = [
        *audio_candidate_context_lines(candidate_logs),
    ]
    if skill is not None:
        lines.append(
            "服务端仅为本轮首稿绑定的 Skill："
            + json.dumps(skill.model_dump(mode="json"), ensure_ascii=False)
        )
    # Assets, page bodies, frozen sources and complete compositions ride the
    # fresh shared project context, never a second stale identity-only list.
    receipt = (project.pending_brief or {}).get("video_presentation")
    if receipt:
        lines.append("正在审阅的视频：" + json.dumps(receipt, ensure_ascii=False))
    for mention in mentions or []:
        if mention.type != "output":
            continue
        row = await _owned_video_output(db, project, mention)
        if row is not None and row.composition_version_id:
            payload: dict[str, object] = {"output_id": str(row.id),
                "composition_id": str(row.composition_id),
                "composition_version_id": str(row.composition_version_id),
                "content_digest": (row.payload or {}).get("composition_digest")}
            if mention.region:
                payload["selected_region"] = mention.region.model_dump(mode="json")
            lines.append("用户提到的视频输出：" + json.dumps(payload, ensure_ascii=False))
        else:
            ver = await _owned_video_version(db, project, mention)
            if ver is not None:
                payload = {
                    "composition_id": str(ver.composition_id),
                    "composition_version_id": str(ver.id),
                    "content_digest": ver.content_digest,
                }
                if mention.region:
                    payload["selected_region"] = mention.region.model_dump(mode="json")
                lines.append("用户提到的实时草稿预览：" + json.dumps(payload, ensure_ascii=False))
    return lines


def _version_context_keys(read: dict) -> tuple[str, ...]:
    version_id, digest = read.get("composition_version_id"), read.get("content_digest")
    return (f"composition:{version_id}:{digest}",) if version_id and digest else ()


async def read_video_for_presentation(db, project, params):
    """Read the saved version and prepare an explicitly requested local Scrub."""
    from app.editing.service import format_storyboard_text, video_version_read
    from app.editing.store import CompositionNotFound, PermissionDenied
    try:
        read = await video_version_read(db, owner_id=project.user_id,
            version_id=params.version_id, composition_id=params.composition_id,
            output_id=params.output_id)
        if params.scrub is not None:
            from app.tools.video.preview import enrich_video_scrub
            read = await enrich_video_scrub(
                db, read, owner_id=project.user_id, target=params.scrub
            )
    except (CompositionNotFound, PermissionDenied, ValueError):
        return None, "No accessible video version at this reference."
    observation = format_storyboard_text(read)
    if read.get("video_preview"):
        import json
        preview = read["video_preview"]
        observation += "\nLOCAL SCRUB (not an Output or complete-video preview): " + json.dumps({
            "status": preview.get("status"),
            "reason": preview.get("reason"),
            "scope": preview.get("scope"),
        }, ensure_ascii=False)
    return read, ToolObservation(
        observation, context_keys=_version_context_keys(read)
    )


async def compare_video_frames_seat(*, turn, args: CompareVideoFramesArgs) -> ToolObservation:
    from app.models.database import AsyncSessionLocal
    from app.tools.video.review import ReviewError, compare_video_frames

    try:
        async with AsyncSessionLocal() as db:
            facts, images = await compare_video_frames(db, owner_id=turn.project.user_id,
                                                        project_id=turn.project.id, args=args)
    except (ReviewError, ValueError) as exc:
        return ToolObservation(str(exc), ok=False, user_error=str(exc))
    return ToolObservation(json.dumps(facts), images=images)


async def _active_review_skills(db, turn) -> list[str]:
    """Read the latest committed load_skill results, including this turn's."""
    from sqlalchemy import select

    from app.chat.conversation_context import working_context
    from app.models.tables import Conversation

    conversation = await db.scalar(select(Conversation).where(
        Conversation.id == turn.conversation_id, Conversation.user_id == turn.project.user_id,
        Conversation.project_id == turn.project.id,
    ))
    return working_context(conversation).get("active_skills") or []


async def _review_saved_draft(turn, args):
    from sqlalchemy import select

    from app.agents.tool_progress import current_group_id
    from app.editing.service import video_version_read
    from app.editing.store import content_of, get_video_version
    from app.models.database import AsyncSessionLocal
    from app.models.schemas import MediaInputType, VideoRangeScrubTarget
    from app.models.tables import CompositionVersion, SourceSnapshot
    from app.tools.video.preview import (
        ScrubTargetError,
        composition_diagnostics,
        enrich_video_scrub,
        extract_preview_focus_frames_from_mp4,
        inspect_preview_frames,
        motion_energy_telemetry,
        render_preview,
        saved_preview_media,
        summarize_dom_telemetry,
    )
    from app.tools.video.review import (
        REVIEW_VIDEO_MAX_BYTES,
        REVIEW_VIDEO_MAX_DURATION_SECONDS,
        build_draft_review_dossier,
        fit_review_video_bytes,
        review_video_input,
        reviewer_supports_video,
        run_preview_director_review,
    )
    from app.tools.video.review_evidence import changes_since, execution_map, focus_times

    base = getattr(turn, "_video_base_ref", None) or {}
    batch = getattr(turn, "_batch_commit", None)
    if batch and batch[0] == current_group_id():
        base = batch[1]
    if not base.get("composition_version_id"):
        raise ValueError("Select the saved draft to review.")
    owner, project = turn.project.user_id, turn.project.id
    version_id = UUID(str(base["composition_version_id"]))
    async with AsyncSessionLocal() as db:
        work, ver = await get_video_version(db, owner_id=owner, version_id=version_id)
        if (
            work.origin_project_id != project
            or str(work.id) != base["composition_id"]
            or work.current_version_id != version_id
            or ver.content_digest != base.get("content_digest")
        ):
            raise ValueError("The selected draft changed. Inspect its current version first.")
        content = content_of(ver, project_scenes=True)
        end_tick = max((c.range.end for t in content.timeline.tracks for c in t.clips), default=0)
        if not end_tick:
            raise ValueError("The saved draft has no reviewable clips yet.")
        duration = end_tick / content.settings.timebase
        if any(not 0 <= ts < duration for ts in args.at_seconds or []):
            raise ValueError("Review times must fall inside this draft.")
        whole_attempt = 0
        if not args.at_seconds:
            counts = getattr(turn, "_whole_review_attempts", {})
            whole_attempt = counts.get(str(work.id), 0) + 1
            if whole_attempt > 4:
                return ToolObservation(
                    "Whole review limit reached for this cut. Stop polishing. "
                    "Preview any final correction on the latest version, then use export_video "
                    "for delivery or return the preview for a draft-only request.",
                    ok=False,
                )
            turn._whole_review_attempts = {**counts, str(work.id): whole_attempt}
        dossier, sources = await build_draft_review_dossier(
            db,
            project_id=project,
            owner_id=owner,
            version_id=version_id,
            current_request=turn.request.message,
            opening_id=turn.turn_id,
        )
        history = [
            h
            for h in getattr(turn, "_editor_draft_review_history", [])
            if h["composition_id"] == str(work.id)
        ]
        previous = next(
            (h for h in reversed(history) if not h["focused"]), history[-1] if history else {}
        )
        cached = getattr(turn, "_editor_last_preview_bundle", None) or {}
        if (
            not args.at_seconds
            and not args.refresh
            and cached.get("version_id") == str(version_id)
            and cached.get("content_digest") == ver.content_digest
            and (cached.get("evidence") or {}).get("windows")
            and cached.get("media")
        ):
            spec, diagnostics = cached["spec"], cached["diagnostics"]
            media, evidence = cached["media"], cached["evidence"]
            preview = {
                "video_spec": spec,
                "scope": {"source_range_seconds": evidence["windows"][0]["window_seconds"]},
            }
        else:
            read = await video_version_read(db, owner_id=owner, version_id=version_id)
            target = VideoRangeScrubTarget(start_seconds=0, end_seconds=duration)
            preview = (await enrich_video_scrub(db, read, owner_id=owner, target=target))[
                "video_preview"
            ]
            if preview.get("status") != "ready":
                raise ValueError("This draft is not ready for review.")
            spec = preview["video_spec"]
            ids = {
                c.source.snapshot_id for t in content.timeline.tracks for c in t.clips if c.source
            }
            metas = (
                {
                    str(s.id): s.meta or {}
                    for s in await db.scalars(
                        select(SourceSnapshot).where(
                            SourceSnapshot.id.in_(ids), SourceSnapshot.owner_id == owner
                        )
                    )
                }
                if ids
                else {}
            )
            diagnostics = composition_diagnostics(content, spec, source_metas=metas)
            if args.at_seconds:
                media, evidence = await inspect_preview_frames(preview, version_id, args.at_seconds)
                if evidence.get("visual_evidence_mode") != "microscope_frames":
                    raise ValueError("Focused review requires image support.")
            else:
                media, evidence = await saved_preview_media([preview], version_id)
                turn._editor_last_preview_bundle = {
                    "version_id": str(version_id),
                    "content_digest": ver.content_digest,
                    "spec": spec,
                    "diagnostics": diagnostics,
                    "media": media,
                    "evidence": evidence,
                }
        active_skills = await _active_review_skills(db, turn)
        execution = await execution_map(db, owner, ver, spec)
        issues = previous.get("findings", [])
        if previous and previous["version_id"] != str(version_id):
            prior = await db.get(CompositionVersion, UUID(previous["version_id"]))
            if prior and prior.composition_id == work.id:
                execution["changes"] = changes_since(prior, ver, issues)

    # Cache the MP4 alongside the editor's preview, before adding round-specific focus frames.
    diagnostics = dict(diagnostics)
    evidence = dict(evidence)
    motion_telemetry = evidence.get("motion_telemetry") or {}
    raw_review_mp4: bytes | None = None
    if (not args.at_seconds and duration <= REVIEW_VIDEO_MAX_DURATION_SECONDS and reviewer_supports_video()
            and not any(item.type == MediaInputType.VIDEO for item in media)):
        video = await render_preview(spec)
        raw_review_mp4 = video
        fitted = await asyncio.to_thread(fit_review_video_bytes, video, REVIEW_VIDEO_MAX_BYTES)
        if fitted:
            def _probe_audio_stream(raw: bytes) -> bool:
                import io
                import av
                try:
                    with av.open(io.BytesIO(raw)) as container:
                        return bool(container.streams.audio)
                except Exception:
                    return False

            has_audio = await asyncio.to_thread(_probe_audio_stream, fitted)
            if not motion_telemetry:
                motion_telemetry = await asyncio.to_thread(motion_energy_telemetry, video, spec)
            has_images = any(item.type != MediaInputType.VIDEO for item in media)
            media = (review_video_input(fitted), *media)
            evidence = {
                **evidence,
                "video_has_audio_stream": has_audio,
                "visual_evidence_mode": "native_video_stream+contact_sheet" if has_images else "native_video_stream",
                **({"motion_telemetry": motion_telemetry} if motion_telemetry else {}),
            }
            if hasattr(turn, "_editor_last_preview_bundle") and isinstance(turn._editor_last_preview_bundle, dict):
                turn._editor_last_preview_bundle.update(media=media, evidence=evidence)
    elif not motion_telemetry:
        cached_video = next((m for m in media if m.type == MediaInputType.VIDEO), None)
        if cached_video and getattr(cached_video, "data_url", None):
            payload_b64 = cached_video.data_url.partition(",")[2]
            if payload_b64:
                try:
                    raw_mp4 = base64.b64decode(payload_b64)
                    motion_telemetry = await asyncio.to_thread(motion_energy_telemetry, raw_mp4, spec)
                    if motion_telemetry:
                        evidence["motion_telemetry"] = motion_telemetry
                except Exception:
                    pass

    if motion_telemetry:
        diagnostics["motion_telemetry"] = motion_telemetry
        aff_tel = motion_telemetry.get("affective_telemetry")
        if isinstance(aff_tel, dict):
            from app.editing.affective_analysis import cache_version_affective_telemetry

            cache_version_affective_telemetry(str(version_id), ver.content_digest, aff_tel)
            # Feed RAM-4 planned-vs-measured diagnostics & causal_shift into the reviewer's deterministic_checks
            # so Round-1 whole-film review can turn measured arousal/valence/sync/structural collapses into upgrades.
            if not args.at_seconds:
                try:
                    async with AsyncSessionLocal() as aff_db:
                        aff_read = await video_version_read(
                            aff_db,
                            owner_id=owner,
                            version_id=version_id,
                            include_dialogue=True,
                            include_waveforms=True,
                        )
                    aff_model = ((aff_read.get("director_score") or {}).get("affective_model") or {})
                    if aff_model:
                        compact_beats = [
                            {
                                k: b[k]
                                for k in ("number", "story_role", "causal_shift", "arousal", "valence")
                                if b.get(k) is not None
                            }
                            for b in (aff_model.get("planned_beats") or [])[:12]
                            if isinstance(b, dict)
                        ]
                        diagnostics["affective_model"] = {
                            "arc_shape": aff_model.get("arc_shape"),
                            **({"planned_beats": compact_beats} if compact_beats else {}),
                            "diagnostics": (aff_model.get("diagnostics") or [])[:6],
                            "ssm_summary": aff_model.get("ssm_summary"),
                            "color_telemetry": aff_model.get("color_telemetry"),
                        }
                except Exception:
                    pass
    compact_dom = summarize_dom_telemetry(evidence.get("dom_telemetry"))
    if compact_dom:
        diagnostics["dom_telemetry"] = compact_dom

    # Retain the crisp contact sheet alongside VIDEO so the reviewer sees both
    # continuous motion (VIDEO) and crisp per-act stills (F01..F06) + focus frames.
    mode = evidence.get("visual_evidence_mode", "contact_sheet")
    video_media = tuple(m for m in media if m.type == MediaInputType.VIDEO)
    image_media = tuple(m for m in media if m.type != MediaInputType.VIDEO)
    if video_media and image_media:
        media = (*video_media, *image_media)
        times = list(evidence.get("sample_seconds") or [])
        if "contact_sheet" not in mode:
            mode = f"{mode}+contact_sheet"
    elif video_media:
        media = video_media
        times = []
    else:
        times = list(evidence.get("sample_seconds") or [])
    telemetry_bundle = (
        {
            **({"motion_telemetry": motion_telemetry} if motion_telemetry else {}),
            **({"dom_telemetry": evidence["dom_telemetry"]} if evidence.get("dom_telemetry") else {}),
        }
        if (motion_telemetry or evidence.get("dom_telemetry"))
        else None
    )
    focus = [] if args.at_seconds else focus_times(spec, execution, dossier, issues, telemetry=telemetry_bundle)
    if focus:
        evidence["focus_requested"] = focus
        try:
            from app.providers.llm import get_llm_client

            if not getattr(get_llm_client().capabilities, "supports_tool_result_images", False):
                raise ScrubTargetError("High-resolution images unavailable.")
            decoded_focus = (
                await asyncio.to_thread(
                    extract_preview_focus_frames_from_mp4,
                    raw_review_mp4,
                    preview,
                    version_id,
                    focus,
                )
                if raw_review_mp4
                else None
            )
            if decoded_focus is not None:
                extra, detail = decoded_focus
            else:
                extra, detail = await inspect_preview_frames(preview, version_id, focus, picture_only=True)
            if detail.get("visual_evidence_mode") == "microscope_frames":
                evidence["focus_returned"] = detail["sample_seconds"]
                evidence["sample_frames"] = [
                    *evidence.get("sample_frames", []),
                    *detail["sample_frames"],
                ]
                media = (
                    *media,
                    *(
                        m.model_copy(update={"caption": f"F{i:02d} {m.caption}"})
                        for i, m in enumerate(extra, len(times) + 1)
                    ),
                )
                times.extend(detail["sample_seconds"])
                mode += "+microscope_frames"
        except ScrubTargetError:
            pass  # Missing requested samples remain visible in the evidence scope.

    pixels = {str(row["seconds"]): row["frame_sha256"] for row in evidence.get("sample_frames", [])}
    if changes := execution.get("changes"):
        prior_pixels = previous.get("sample_hashes", {})
        changes["same_time_pixel_hash_matches"] = {
            sec: pixels[sec] == prior_pixels[sec] for sec in pixels if sec in prior_pixels
        }
    review_round = 2 if whole_attempt == 2 or execution.get("changes") else previous.get("round", 1)
    report = await run_preview_director_review(
        requirements=dossier,
        spec=spec,
        diagnostics=diagnostics,
        media=media,
        sample_seconds=times,
        visual_evidence_mode=mode,
        evidence=evidence,
        execution=execution,
        source_materials=sources,
        active_skills=active_skills,
        review_round=review_round,
        previous_review_facts=(
            [{k: previous[k] for k in ("version_id", "findings", "round")}] if previous else None
        ),
    )
    if report is None:
        raise ValueError("Independent director review could not complete right now.")
    if evidence.get("sheet_sha256") and media:
        window = preview["scope"]["source_range_seconds"]
        last = getattr(turn, "_editor_last_preview", None) or {}
        observed = list(last.get("windows", ())) if last.get("version_id") == str(version_id) else []
        if window not in observed:
            observed.append(window)
        aff_tel_for_preview = (
            motion_telemetry.get("affective_telemetry")
            if isinstance(motion_telemetry, dict)
            else None
        )
        turn._editor_last_preview = {
            **(last if last.get("version_id") == str(version_id) else {}),
            **base,
            "version_id": str(version_id),
            "decision": current_group_id(),
            "sheet_sha256": evidence["sheet_sha256"],
            "window_seconds": window,
            "model_media": [item.type for item in media],
            "windows": observed,
            "sample_seconds": times,
            "visual_evidence_mode": mode,
            "audio_available_to_model": report["evidence_scope"]["audio_available_to_model"],
            **({"affective_telemetry": aff_tel_for_preview} if isinstance(aff_tel_for_preview, dict) else {}),
        }
    record = {
        "composition_id": str(work.id),
        "version_id": str(version_id),
        "content_digest": ver.content_digest,
        "round": review_round,
        "verdict": report["verdict"],
        "decision": current_group_id(),
        "sample_hashes": pixels,
        "focused": bool(args.at_seconds),
        "findings": [
            {
                k: f.get(k)
                for k in (
                    "category",
                    "observed",
                    "time_seconds",
                    "clip_id",
                    "preserve",
                    "recheck_seconds",
                )
            }
            for f in report["findings"]
            if f["category"] != "preference"
        ],
    }
    turn._editor_draft_review_history = [*getattr(turn, "_editor_draft_review_history", []), record]
    payload = {
        "scope": "focused_draft" if args.at_seconds else "draft",
        "composition_version_id": str(version_id),
        "content_digest": ver.content_digest,
        "changes": execution.get("changes"),
        **{k: v for k, v in report.items() if k != "findings"},
        "preferences": [f for f in report["findings"] if f["category"] == "preference"],
    }
    if whole_attempt == 2:
        payload["next"] = (
            "Final whole review. Stop polishing. Fix only confirmed hard defects and preview the "
            "affected moments on the latest version. Use export_video for delivery or return the "
            "preview for a draft-only request. Mention any remaining limitations."
        )
    return ToolObservation(json.dumps(payload, ensure_ascii=False))


async def review_video_seat(
    *,
    turn, args: ReviewVideoArgs,
) -> str | ToolObservation | TerminalRefusal:
    """First-class Independent Director Review for either the current saved draft or a delivered Output."""

    from app.models.database import AsyncSessionLocal
    from app.tools.video.review import ReviewAttemptFailed, ReviewError, review_video

    if args.output_id is None:
        if args.motion_scene_id is not None:
            return ToolObservation("motion_scene_id requires a delivered Output.", ok=False)
        try:
            result = await _review_saved_draft(turn, args)
        except ValueError as exc:
            if not args.at_seconds:
                turn._draft_review_failed = True
            return ToolObservation(str(exc), ok=False)
        if not args.at_seconds and result.ok:
            turn._draft_review_failed = False
        return result

    # Mode 2: Historical Delivered Output Review (explicit output_id provided).
    selected = getattr(turn, "_editor_output_pin", None) or {}
    current_export = getattr(turn, "_editor_export", None) or {}
    if str(args.output_id) != selected.get("output_id") or str(args.output_id) == current_export.get("output_id"):
        return ToolObservation("Review the exact selected Output.", ok=False)
    try:
        async with AsyncSessionLocal() as video_db:
            report = await review_video(
                video_db, owner_id=turn.project.user_id, project_id=turn.project.id,
                opening_id=turn.turn_id, args=args, active_skills=await _active_review_skills(video_db, turn),
            )
    except ReviewAttemptFailed as exc:
        return TerminalRefusal(
            str(exc),
            facts={
                "kind": "video_review_failure",
                "output_id": str(args.output_id),
                "at_seconds": args.at_seconds,
                "previous_report": exc.previous_report,
            },
        )
    except (ReviewError, ValueError) as exc:
        return ToolObservation(str(exc), ok=False, user_error=str(exc))

    return ToolObservation(
        "独立导演审片完成。硬缺陷须优先修复，高杠杆升级建议请结合目标落实。报告如下：\n"
        + json.dumps(report, ensure_ascii=False),
    )


async def video_request_id(db, conversation_id: UUID, counter: int) -> str:
    """Key a call by its persisted user turn, never the whole conversation.

    Re-entering the same turn/call keeps its key; subsequent user messages
    in the same Chat get a different namespace. The existing Chat execution
    mutex serializes turns in one conversation.
    """
    from sqlalchemy import select

    message_id = await db.scalar(
        select(Message.id)
        .where(Message.conversation_id == conversation_id, Message.role == "user",
               Message.turn_state.is_distinct_from("retracted"))
        .order_by(Message.seq.desc())
        .limit(1)
    )
    if message_id is None:
        raise ValueError("video edits require a persisted user message")
    return f"video:{message_id}:{counter}"


async def _restore_skill_reads(db, project, package, reference):
    from app.tools.project_context import settled_skill_read_receipts

    receipts = await settled_skill_read_receipts(db, project_id=project.id, owner_id=project.user_id)
    if receipt := receipts.get(package.receipt_identity(reference)):
        await package.restore_text_reads(receipt, skill=reference, owner_id=project.user_id)


async def load_skill_seat(db, project, turn, args: LoadSkillArgs) -> ToolObservation:
    from app.config import settings
    from app.skills import SKILL_REGISTRY
    from app.skills.loading import load_skill_creative_context
    from app.skills.package_reader import SkillPackageError, open_builtin_skill_package
    from app.skills.package_session import SkillPackageSession
    from app.skills.resolution import SkillResolutionError, is_internal_craft_skill, resolve_method
    from app.skills.store import SkillNotFoundError

    requested_ids = args.resolved_skill_ids()
    loaded: list[dict[str, Any]] = []
    errors: list[str] = []
    primary_receipt: SkillReadReceipt | None = None
    for requested_id in requested_ids:
        try:
            option = await resolve_method(db, owner_id=project.user_id, skill_id=requested_id, binding=turn.explicit_skill)
            reference = option.reference
            key = reference.model_dump_json()
            package = turn._skill_package_sessions.get(key)
            creative = None
            if isinstance(reference, ExternalSkillReference):
                creative = turn.skill_creative_contexts.get(reference.skill_version_id)
                if creative is None:
                    creative = await load_skill_creative_context(
                        db, owner_id=project.user_id, skill_version_id=reference.skill_version_id,
                    )
                if package is not None and package is not creative.package:
                    from dataclasses import replace
                    creative = replace(creative, package=package)
                package = creative.package
            elif package is None and settings.managed_skill_versions.get(option.skill_id):
                package = SkillPackageSession(open_builtin_skill_package(option.skill_id, reference.version))
            if package is not None and key not in turn._skill_package_sessions:
                await _restore_skill_reads(db, project, package, reference)
            instructions = await package.read_initial(["SKILL.md"]) if package else SKILL_REGISTRY[option.skill_id].body
        except (SkillResolutionError, SkillNotFoundError, SkillPackageError):
            if len(requested_ids) == 1:
                return ToolObservation("Skill is unavailable for this opening.", ok=False)
            errors.append(requested_id)
            continue
        is_internal_craft = is_internal_craft_skill(option.skill_id)
        if not is_internal_craft or turn.skill is None:
            turn.skill = reference
            if getattr(turn, "_conversation_context", None) is not None:
                turn._conversation_context.skill_reference = reference.model_dump(mode="json")
        if creative is not None:
            turn.skill_creative_contexts[reference.skill_version_id] = creative
        if package:
            turn._skill_package_sessions[key] = package
        receipt = SkillReadReceipt(
            package_identity=package.receipt_identity(reference) if package else key,
            skill_reference=reference.model_dump(mode="json"), owner_id=str(project.user_id),
            reads=package.provenance["reads"] if package else [], media_files=package.media_files if package else 0,
        )
        if primary_receipt is None or not is_internal_craft:
            primary_receipt = receipt
        loaded.append({
            "skill_id": option.skill_id,
            "name": option.name,
            "version": reference.version if isinstance(reference, BuiltInSkillReference) else option.version_number,
            "source": reference.kind,
            "description": option.description,
            "instructions": instructions,
            "package_tools_available": isinstance(turn.explicit_skill, ExternalSkillReference) and package is not None,
        })

    if not loaded:
        return ToolObservation("Skill is unavailable for this opening.", ok=False)
    if len(requested_ids) == 1:
        return ToolObservation(json.dumps(loaded[0], ensure_ascii=False), context_lifetime="turn", receipt=primary_receipt)
    sections = [
        f"=== {item['skill_id']} (v{item['version']}) ===\n{item['instructions']}"
        for item in loaded
    ]
    payload: dict[str, Any] = {
        "skills": [
            {
                "skill_id": item["skill_id"],
                "name": item["name"],
                "version": item["version"],
                "source": item["source"],
                "description": item["description"],
                "package_tools_available": item["package_tools_available"],
            }
            for item in loaded
        ],
        "instructions": "\n\n".join(sections),
    }
    if errors:
        payload["unavailable_skill_ids"] = errors
    return ToolObservation(json.dumps(payload, ensure_ascii=False), context_lifetime="turn", receipt=primary_receipt)


async def load_audio_profiles_seat(db, project, args) -> ToolObservation:
    """Batch-load measured audio_profile details on demand (mirroring load_skill).

    Cross-resolves Music IDs accidentally passed in `snapshot_ids`/`asset_ids` (and
    vice-versa), aligns Music accessibility with `insert_audio` (`is_public`,
    `scope == "platform"`, or owner-generated, excluding archived), and lazily
    hydrates missing `Music.meta["audio_profile"]` from storage on first read.
    """
    import asyncio
    from sqlalchemy import or_, select

    from app.editing.sources import snapshot_accessible_in_project
    from app.models.tables import Asset, Music, SourceSnapshot
    from app.providers import storage
    from app.tools.material_evidence import accessible_asset
    from app.tools.music.beats import (
        analyze_audio_profile,
        audio_profile_summary,
        working_audio_profile_summary,
    )

    def _project_profile(profile: dict[str, Any]) -> dict[str, Any]:
        duration = float(profile.get("duration_s") or 0.0)
        if args.start_seconds is not None or args.end_seconds is not None or args.min_strength > 0.0:
            start = float(args.start_seconds or 0.0)
            default_end = max(duration, start + 180.0) if duration > 0 else start + 180.0
            end = float(args.end_seconds) if args.end_seconds is not None else min(default_end, start + 180.0)
            if end <= start:
                end = start + 1.0
            return audio_profile_summary(
                profile,
                start,
                end,
                limit=128,
                min_strength=float(args.min_strength),
            )
        return working_audio_profile_summary(profile, window_seconds=180.0, limit=96)

    async def _load_accessible_music(ids: list[Any]) -> dict[Any, Music]:
        if not ids:
            return {}
        rows = (
            await db.scalars(
                select(Music).where(
                    Music.id.in_(ids),
                    Music.status != "archived",
                    or_(
                        Music.is_public.is_(True),
                        Music.scope == "platform",
                        Music.generated_by_user_id == project.user_id,
                    ),
                )
            )
        ).all()
        return {row.id: row for row in rows}

    async def _ensure_music_profile(track: Music) -> dict[str, Any] | None:
        meta = dict(track.meta or {})
        raw = meta.get("audio_profile")
        if isinstance(raw, dict):
            return raw
        if not track.file_path:
            return None
        try:
            data = await storage.read(track.file_path)
            if not data:
                return None
            computed = await asyncio.to_thread(analyze_audio_profile, data)
            if isinstance(computed, dict):
                meta["audio_profile"] = computed
                track.meta = meta
                await db.commit()
                return computed
        except Exception:
            return None
        return None

    profiles: list[dict[str, Any]] = []
    unavailable: list[dict[str, str]] = []
    seen_music_ids: set[Any] = set()

    if args.snapshot_ids:
        rows = (
            await db.scalars(select(SourceSnapshot).where(SourceSnapshot.id.in_(args.snapshot_ids)))
        ).all()
        by_id = {row.id: row for row in rows}
        missing_snap_ids = [
            sid for sid in args.snapshot_ids
            if sid not in by_id or not snapshot_accessible_in_project(
                by_id[sid], owner_id=project.user_id, project_id=project.id
            )
        ]
        fallback_music = await _load_accessible_music(missing_snap_ids)
        for sid in args.snapshot_ids:
            snap = by_id.get(sid)
            if snap is None or not snapshot_accessible_in_project(
                snap, owner_id=project.user_id, project_id=project.id
            ):
                track = fallback_music.get(sid)
                if track is not None:
                    raw_music = await _ensure_music_profile(track)
                    if isinstance(raw_music, dict):
                        seen_music_ids.add(track.id)
                        profiles.append({
                            "kind": "music",
                            "music_id": str(track.id),
                            "title": track.title,
                            "audio_profile": _project_profile(raw_music),
                        })
                    else:
                        unavailable.append({"kind": "music", "id": str(sid), "reason": "no_audio_profile"})
                    continue
                unavailable.append({"kind": "snapshot", "id": str(sid), "reason": "not_accessible"})
                continue
            meta = snap.meta or {}
            raw = meta.get("audio_profile")
            if not isinstance(raw, dict):
                unavailable.append({"kind": "snapshot", "id": str(sid), "reason": "no_audio_profile"})
                continue
            profiles.append({
                "kind": "snapshot",
                "snapshot_id": str(snap.id),
                "title": meta.get("title") or (meta.get("music") or {}).get("title"),
                "audio_profile": _project_profile(raw),
            })

    if args.asset_ids:
        rows = (
            await db.scalars(
                select(Asset).where(
                    Asset.id.in_(args.asset_ids),
                    accessible_asset(project.user_id, project.id, library_ids=set(args.asset_ids)),
                )
            )
        ).all()
        by_id = {row.id: row for row in rows}
        missing_asset_ids = [aid for aid in args.asset_ids if aid not in by_id]
        fallback_music_for_assets = await _load_accessible_music(missing_asset_ids)
        missing_profile_asset_ids = [
            aid for aid in args.asset_ids
            if aid in by_id and not isinstance((by_id[aid].meta or {}).get("audio_profile"), dict)
        ]
        fallback_snaps: dict[Any, SourceSnapshot] = {}
        if missing_profile_asset_ids:
            snap_rows = (
                await db.scalars(
                    select(SourceSnapshot)
                    .where(SourceSnapshot.asset_id.in_(missing_profile_asset_ids))
                    .order_by(SourceSnapshot.captured_at.desc())
                )
            ).all()
            for snap in snap_rows:
                if (
                    snap.asset_id not in fallback_snaps
                    and snapshot_accessible_in_project(snap, owner_id=project.user_id, project_id=project.id)
                    and isinstance((snap.meta or {}).get("audio_profile"), dict)
                ):
                    fallback_snaps[snap.asset_id] = snap
        for aid in args.asset_ids:
            asset = by_id.get(aid)
            if asset is None:
                track = fallback_music_for_assets.get(aid)
                if track is not None:
                    raw_music = await _ensure_music_profile(track)
                    if isinstance(raw_music, dict):
                        seen_music_ids.add(track.id)
                        profiles.append({
                            "kind": "music",
                            "music_id": str(track.id),
                            "title": track.title,
                            "audio_profile": _project_profile(raw_music),
                        })
                    else:
                        unavailable.append({"kind": "music", "id": str(aid), "reason": "no_audio_profile"})
                    continue
                unavailable.append({"kind": "asset", "id": str(aid), "reason": "not_accessible"})
                continue
            raw = (asset.meta or {}).get("audio_profile")
            fallback_snap = None
            if not isinstance(raw, dict):
                fallback_snap = fallback_snaps.get(aid)
                raw = (fallback_snap.meta or {}).get("audio_profile") if fallback_snap is not None else None
            if not isinstance(raw, dict):
                unavailable.append({"kind": "asset", "id": str(aid), "reason": "no_audio_profile"})
                continue
            profiles.append({
                "kind": "asset",
                "asset_id": str(asset.id),
                **({"snapshot_id": str(fallback_snap.id)} if fallback_snap is not None else {}),
                "title": asset.filename,
                "audio_profile": _project_profile(raw),
            })

    if args.music_ids:
        by_id = await _load_accessible_music(list(args.music_ids))
        missing_music_ids = [mid for mid in args.music_ids if mid not in by_id]
        fallback_snaps_for_music: dict[Any, SourceSnapshot] = {}
        if missing_music_ids:
            snap_rows = (
                await db.scalars(select(SourceSnapshot).where(SourceSnapshot.id.in_(missing_music_ids)))
            ).all()
            for snap in snap_rows:
                if snapshot_accessible_in_project(snap, owner_id=project.user_id, project_id=project.id):
                    fallback_snaps_for_music[snap.id] = snap
        for mid in args.music_ids:
            if mid in seen_music_ids:
                continue
            track = by_id.get(mid)
            if track is None:
                snap = fallback_snaps_for_music.get(mid)
                if snap is not None and isinstance((snap.meta or {}).get("audio_profile"), dict):
                    meta = snap.meta or {}
                    profiles.append({
                        "kind": "snapshot",
                        "snapshot_id": str(snap.id),
                        "title": meta.get("title") or (meta.get("music") or {}).get("title"),
                        "audio_profile": _project_profile(meta["audio_profile"]),
                    })
                    continue
                unavailable.append({"kind": "music", "id": str(mid), "reason": "not_accessible"})
                continue
            raw = await _ensure_music_profile(track)
            if not isinstance(raw, dict):
                unavailable.append({"kind": "music", "id": str(mid), "reason": "no_audio_profile"})
                continue
            profiles.append({
                "kind": "music",
                "music_id": str(track.id),
                "title": track.title,
                "audio_profile": _project_profile(raw),
            })

    if not profiles:
        return ToolObservation(
            json.dumps({"profiles": [], "unavailable": unavailable}, ensure_ascii=False),
            ok=False,
            persist=False,
        )
    payload: dict[str, Any] = {"profiles": profiles}
    if unavailable:
        payload["unavailable"] = unavailable
    return ToolObservation(json.dumps(payload, ensure_ascii=False), context_lifetime="turn")


async def skill_read_seat(
    *,
    project: Project,
    skill: SkillReference | None,
    package_sessions: dict[str, Any],
    name: str,
    args: Any,
) -> ToolObservation:
    """Read the currently bound immutable Skill inside the ordinary Chat loop."""
    from app.skills.package_reader import open_builtin_skill_package
    from app.skills.package_session import SkillPackageBudgetError, SkillPackageSession

    if skill is None:
        return ToolObservation("No Skill is bound to this message; package reads are unavailable.", ok=False)
    key = skill.model_dump_json()
    package = package_sessions.get(key)
    if package is None:
        if isinstance(skill, BuiltInSkillReference):
            package = SkillPackageSession(open_builtin_skill_package(skill.skill_id, skill.version))
        elif isinstance(skill, ExternalSkillReference):
            from app.models.database import AsyncSessionLocal
            from app.skills.loading import load_skill_creative_context

            async with AsyncSessionLocal() as db:
                context = await load_skill_creative_context(
                    db,
                    owner_id=project.user_id,
                    skill_version_id=skill.skill_version_id,
                )
                await _restore_skill_reads(db, project, context.package, skill)
            package = context.package
        else:
            return ToolObservation("The bound Skill reference is unavailable.", ok=False)
        package_sessions[key] = package
    try:
        observed = await package.observe(name, args)
    except SkillPackageBudgetError as exc:
        return ToolObservation(f"Skill read stopped: {exc}", ok=False)
    receipt = SkillReadReceipt(
        package_identity=package.receipt_identity(skill),
        skill_reference=skill.model_dump(mode="json"),
        owner_id=str(project.user_id),
        reads=package.provenance["reads"],
        preview_checks=package.provenance["preview_checks"],
        media_files=package.media_files,
    )
    return ToolObservation(
        observed.text,
        ok=observed.ok,
        images=observed.images,
        receipt=receipt if observed.ok else None,
        # Actual image evidence remains attached for the whole current loop;
        # a textual manifest never substitutes for it.
        context_lifetime="turn" if observed.images else "project",
        context_keys=(),
    )


def _shared_material_summary(facts: dict) -> str:
    summary = {
        **facts,
        "resources": [],
        "media_attached": False,
        "selected_targets": [
            {
                "snapshot_id": resource.get("snapshot_id"),
                "view_id": (resource.get("selected_target") or {}).get("view_id"),
                "element_id": (resource.get("selected_target") or {}).get("element_id"),
            }
            for resource in facts.get("resources", [])
            if resource.get("selected_target")
        ],
        "source_body": "Prior observation only. Expand text or words with material_reads, visuals with material_targets.",
    }
    for resource in facts.get("resources", []):
        row = {key: value for key, value in resource.items()
               if key not in {"lines", "citable_lines", "views", "selected_target", "asr", "audio_profile"}}
        if resource.get("kind") in {"audio", "video"}:
            row["audio_available_to_model"] = False
        if lines := resource.get("citable_lines"):
            row["line_count"] = len(lines)
            row["citable_lines"] = [{"line_id": item.get("line_id"), "text": item["text"][:120],
                                      "truncated": len(item["text"]) > 120} for item in lines[:4]]
        summary["resources"].append(row)
    return json.dumps(summary, ensure_ascii=False)


async def prepare_video_materials_seat(
    *, project: Project, args: Any, turn_id: UUID | None = None, observed_videos: set[UUID] | None = None,
) -> ToolObservation:
    from app.agents.errors import AgentStopError
    from app.tools.research.capture import CaptureError
    from app.tools.video.design import DesignError, prepare_video_materials

    try:
        facts, images = await prepare_video_materials(
            owner_id=project.user_id, project_id=project.id, args=args, turn_id=turn_id, observed_videos=observed_videos,
        )
    except (CaptureError, OSError) as exc:
        # Unreachable external assets are context facts, never turn-killing rejections.
        return ToolObservation(
            json.dumps(
                {
                    "status": "unavailable",
                    "resources": [],
                    "error": str(exc),
                    "note": (
                        "This external source could not be captured right now and does not block editing. "
                        "Continue with already-ready materials, fetched webpage copy, stock footage, or code-authored motion B-roll."
                    ),
                },
                ensure_ascii=False,
            ),
            ok=True,
            persist=False,
        )
    except DesignError as exc:
        if "Webpage capture failed" in str(exc):
            return ToolObservation(
                json.dumps(
                    {
                        "status": "unavailable",
                        "resources": [],
                        "error": str(exc),
                        "note": (
                            "Webpage visual capture was unavailable and does not block editing. "
                            "Continue with already-ready materials, fetched webpage copy, stock footage, or code-authored motion B-roll."
                        ),
                    },
                    ensure_ascii=False,
                ),
                ok=True,
                persist=False,
            )
        return ToolObservation(f"Material preparation rejected: {exc}", ok=False)
    except (ValueError, AgentStopError) as exc:
        return ToolObservation(f"Material preparation rejected: {exc}", ok=False)
    keys = tuple(facts.pop("context_keys"))
    return ToolObservation(
        json.dumps(facts, ensure_ascii=False),
        images=tuple(images),
        context_lifetime="project",
        context_keys=keys,
        project_text=_shared_material_summary(facts) if images or keys else None,
    )


def _parse_arc_time_window(raw: Any) -> tuple[float, float] | None:
    if not isinstance(raw, str) or not raw:
        return None
    m = re.search(r"(\d{1,2}):(\d{2}(?:\.\d+)?)\s*[-–—~至]\s*(\d{1,2}):(\d{2}(?:\.\d+)?)", raw)
    if not m:
        return None
    s0 = int(m.group(1)) * 60 + float(m.group(2))
    s1 = int(m.group(3)) * 60 + float(m.group(4))
    return (s0, max(s0, s1)) if s1 >= s0 else None


def _backfill_ledger_from_arc_beats(
    ledger: DirectorLedger,
    arc_beats: list[dict[str, Any]] | None,
) -> DirectorLedger:
    """Gently backfill missing emotion_valence / emotion_energy from approved DirectorDocument.arc_beats."""
    if not arc_beats:
        return ledger
    beats = [b for b in arc_beats if isinstance(b, dict)]
    if not beats:
        return ledger
    plans = ledger.scene_material_plan
    if not any(p.emotion_valence is None or p.emotion_energy is None or p.causal_shift is None for p in plans):
        return ledger

    total_plans = len(plans)
    updated_plans = []
    changed = False
    for idx, plan in enumerate(plans):
        if plan.emotion_valence is not None and plan.emotion_energy is not None and plan.causal_shift is not None:
            updated_plans.append(plan)
            continue
        matched: dict[str, Any] | None = None
        p_win = _parse_arc_time_window(plan.time_window) or _parse_arc_time_window(plan.scene)
        if p_win is not None:
            best_overlap = 0.0
            for b in beats:
                b_win = _parse_arc_time_window(b.get("time_window"))
                if b_win is None:
                    continue
                ov = max(0.0, min(p_win[1], b_win[1]) - max(p_win[0], b_win[0]))
                if ov > best_overlap:
                    best_overlap = ov
                    matched = b
            if best_overlap < 0.25:
                matched = None
        if matched is None:
            if len(beats) == total_plans:
                matched = beats[idx]
            else:
                mapped = min(len(beats) - 1, int((idx / max(1, total_plans)) * len(beats)))
                matched = beats[mapped]
        patch: dict[str, Any] = {}
        if plan.emotion_valence is None and isinstance(matched.get("valence"), (int, float)) and not isinstance(matched.get("valence"), bool):
            patch["emotion_valence"] = round(max(-1.0, min(1.0, float(matched["valence"]))), 4)
        if plan.emotion_energy is None and isinstance(matched.get("arousal"), (int, float)) and not isinstance(matched.get("arousal"), bool):
            patch["emotion_energy"] = max(1, min(10, int(round(float(matched["arousal"])))))
        if plan.causal_shift is None and isinstance(matched.get("causal_shift"), str) and matched["causal_shift"].strip():
            patch["causal_shift"] = matched["causal_shift"].strip()[:200]
        if patch:
            updated_plans.append(plan.model_copy(update=patch))
            changed = True
        else:
            updated_plans.append(plan)
    return ledger.model_copy(update={"scene_material_plan": updated_plans}) if changed else ledger


async def freeze_director_ledger_seat(turn, ledger: DirectorLedger) -> ToolObservation:
    from sqlalchemy.orm.attributes import set_committed_value

    from app.chat.readiness import creative_state_for_pending
    from app.chat.service import _lock_turn_for_transcript_write
    from app.models.database import AsyncSessionLocal
    from app.models.schemas import seal_creative_state

    async with AsyncSessionLocal() as db:
        opening = await _lock_turn_for_transcript_write(db, turn.turn_id, require_in_flight=True)
        if opening.role != "user" or opening.conversation_id != turn.conversation_id:
            return ToolObservation("Opening unavailable.", ok=False)
        owned = await db.get(Project, turn.project.id, with_for_update=True)
        if owned is None or owned.user_id != turn.user_id:
            return ToolObservation("Project unavailable.", ok=False)
        pending = ProjectBrief.model_validate(owned.pending_brief or {})
        state = creative_state_for_pending(pending)
        from app.chat.creative_review import ensure_current_opening, scoped_state
        try:
            await ensure_current_opening(db, opening)
        except ValueError as exc:
            return ToolObservation(str(exc), ok=False)
        state = scoped_state(getattr(turn, "creative_review", None), state)
        approved_arc_beats: list[dict[str, Any]] | None = None
        cfacts = getattr(turn, "creative_facts", None)
        if isinstance(cfacts, dict):
            for key in ("approved", "pending"):
                doc = (cfacts.get(key) or {}).get("document") if isinstance(cfacts.get(key), dict) else None
                if isinstance(doc, dict) and isinstance(doc.get("arc_beats"), list) and doc["arc_beats"]:
                    approved_arc_beats = doc["arc_beats"]
                    break
        if approved_arc_beats is None and state.commitments and state.commitments.approved:
            approved_ref = state.commitments.approved
            approved_msg = await db.get(Message, approved_ref.message_id)
            if approved_msg and approved_msg.blocks:
                doc_block = next(
                    (
                        b
                        for b in approved_msg.blocks
                        if isinstance(b, dict)
                        and b.get("kind") == "director_script"
                        and b.get("id") == approved_ref.document_id
                    ),
                    None,
                )
                if isinstance(doc_block, dict) and isinstance(doc_block.get("arc_beats"), list) and doc_block["arc_beats"]:
                    approved_arc_beats = doc_block["arc_beats"]
        ledger = _backfill_ledger_from_arc_beats(ledger, approved_arc_beats)
        pending.creative_state = seal_creative_state(state.model_copy(update={"director_ledger": ledger}))
        owned.pending_brief = pending.model_dump(mode="json")
        committed = owned.pending_brief
        await db.commit()
    set_committed_value(turn.project, "pending_brief", committed)
    return ToolObservation(json.dumps({"status": "frozen", "creative_state_digest": pending.creative_state.content_digest}))


async def probe_reference_seat(db, project: Project, args: ProbeReferenceVideoArgs) -> ToolObservation:
    from app.models.schemas import MediaInput
    from app.models.tables import SourceSnapshot
    from app.providers import storage
    from app.providers.llm import get_llm_client
    from app.tools.video.reference_probe import probe_reference_video

    try:
        summary, frames = await probe_reference_video(db, project=project, **args.model_dump())
    except (OSError, BotoCoreError, ClientError):
        return ToolObservation("The stored reference could not be read or decoded.", ok=False)
    except ValueError as exc:
        return ToolObservation(f"Reference video unavailable: {exc}", ok=False)

    media: list[MediaInput] = []
    sent_native_video = False
    if (
        get_llm_client().capabilities.supports_video_input
        and args.start_seconds == 0
        and args.end_seconds is None
        and summary.get("duration_seconds", 0) <= 60
    ):
        snap = await db.get(SourceSnapshot, args.snapshot_id)
        if snap and snap.storage_key:
            try:
                raw_video = await storage.read(snap.storage_key)
                if raw_video and len(raw_video) <= 12 * 1024 * 1024:
                    media.append(MediaInput(
                        type="video",
                        mime="video/mp4",
                        caption="Full reference video stream (watch continuous motion, staging, and visual craft directly; read ASR words and audio_profile in JSON above for speech & rhythm).",
                        data_url="data:video/mp4;base64," + base64.b64encode(raw_video).decode("ascii"),
                    ))
                    sent_native_video = True
            except (OSError, BotoCoreError, ClientError):
                sent_native_video = False

    for caption, jpeg in frames:
        if sent_native_video and caption.startswith("Chronological reference sheet"):
            continue
        media.append(MediaInput(
            type="image", mime="image/jpeg", caption=caption,
            data_url="data:image/jpeg;base64," + base64.b64encode(jpeg).decode("ascii"),
        ))
    if sent_native_video:
        summary["visual_evidence_mode"] = "native_video_stream"
    text = json.dumps(summary, ensure_ascii=False)
    return ToolObservation(text, images=tuple(media), context_lifetime="project",
                           context_keys=(f"snapshot:{args.snapshot_id}:{summary['snapshot_digest']}",), project_text=text)


async def capture_web_seat(*, project: Project, args: Any) -> ToolObservation:
    from app.tools.video.design import DesignError, capture_video_web

    try:
        facts, images = await capture_video_web(
            owner_id=project.user_id, project_id=project.id, request=args,
        )
    except (DesignError, ValueError) as exc:
        return ToolObservation(f"Web capture rejected or failed: {exc}", ok=False)
    keys = tuple(facts.pop("context_keys"))
    return ToolObservation(
        json.dumps(facts, ensure_ascii=False),
        images=tuple(images),
        context_lifetime="project",
        context_keys=keys,
        project_text=_shared_material_summary(facts) if images else None,
    )








async def catalog_seat(project, name, args):
    from app.catalog.search import TOOLS, search_catalog
    from app.catalog.sync import ensure_builtin_catalog
    from app.models.database import AsyncSessionLocal

    kind, _ = TOOLS[name]
    async with AsyncSessionLocal() as db:
        await ensure_builtin_catalog(db)
        result = await search_catalog(db, project.user_id, kind, args)
    return ToolObservation(json.dumps(result, ensure_ascii=False, separators=(",", ":")))


async def align_recording_seat(
    *, project: Project | None, args: AlignRecordingArgs, mentions=()
) -> str | ToolObservation:
    if project is None:
        return "narration preparation needs a project context"
    from app.editing.timing import SOURCE_TIMEBASE
    from app.models.database import AsyncSessionLocal
    from app.tools.video.alignment_store import request_alignment, wait_for_alignment
    request_text = args.text
    try:
        async with AsyncSessionLocal() as db:
            from app.models.tables import Asset
            from app.tools.video.preparation import snapshot_audio_asset

            asset = await db.get(Asset, args.audio_asset_id)
            if asset is None or asset.user_id != project.user_id:
                return "the referenced AUDIO asset is not accessible"
            generated = isinstance((asset.meta or {}).get("origin"), dict) and bool(
                asset.meta["origin"].get("video_narration_hash")
            )
            mentioned = {
                str(getattr(mention, "id", ""))
                for mention in mentions
                if getattr(mention, "type", None) == "asset"
            }
            if not generated and str(args.audio_asset_id) not in mentioned:
                return (
                    "align_recording requires the user's explicit @asset reference for "
                    "this AUDIO recording; no alignment was requested"
                )
            snapshot = await snapshot_audio_asset(db, asset, owner_id=project.user_id)
            await db.commit()
            snapshot_id = snapshot.id
        requested = await request_alignment(
            owner_id=project.user_id, audio_snapshot_id=snapshot_id, text=request_text
        )
        read = await wait_for_alignment(
            owner_id=project.user_id, alignment_id=UUID(requested["alignment_id"])
        )
        analysis = None
        async with AsyncSessionLocal() as db:
            from app.models.tables import SourceSnapshot

            fixed = await db.get(SourceSnapshot, snapshot_id)
            analysis_ref = (fixed.meta or {}).get("analysis_ref") if fixed is not None else None
        if analysis_ref:
            from app.tools.video.media_analysis import read_report

            analysis = await read_report(analysis_ref)
    except (ValueError, PermissionError) as exc:
        return ToolObservation(f"align_recording rejected: {exc}", ok=False)
    except (BotoCoreError, ClientError, OSError):
        return ToolObservation("Narration audio or its measured analysis is unavailable.", ok=False)
    payload = (read.get("payload") or {}) if read.get("status") in {"READY", "ALIGNED"} else {}
    available = bool(payload.get("sentences"))
    duration_ticks = payload.get("duration_ticks")
    read.update({
        "actual_duration_seconds": (
            duration_ticks / (payload.get("source_timebase") or SOURCE_TIMEBASE)
            if duration_ticks is not None else None
        ),
        "cues": [
            {
                "sentence_id": sentence.get("sentence_id"),
                "text": sentence.get("text"),
                "start_tick": sentence.get("start_tick"),
                "end_tick": sentence.get("end_tick"),
            }
            for sentence in payload.get("sentences") or []
        ],
        "analysis": analysis,
        "audio_snapshot_id": str(snapshot_id),
        "audio_asset_id": str(args.audio_asset_id),
        "timing_available": available,
        "scope": (
            "仅限本条原速录音。逐词核对 anchored 与 interpolated，插值是估计。成片位置还要换算入点、裁切与速度。"
            if available else "尚无可用对齐。不能据此指定词的落点。"
        ),
    })
    return ToolObservation(json.dumps(read, ensure_ascii=False))


def stamp_video_presentation(
    project: Project, message: Message | None, read: dict[str, Any] | None,
    *, production_requested: bool = False,
) -> ProjectBrief | None:
    """The presentation association (ADR-145 phase B; the film stamp's
    sibling): fires from a runner's finish when a video design/revision
    beat this turn is owed its presentation and a TERMINAL speech row
    actually persisted. Two writes ride the turn's one transaction: the
    receipt on ``pending_brief.video_presentation`` (with the presenting
    row's id filled in) and the storyboard block on that row. Returns the
    updated ProjectBrief, or None when nothing was owed / no row persisted.
    A rejection stop that presents the saved version's complete facts is a
    presentation row too; a degrade without that presentation never stamps.

    The first design records whether the user requested production.
    """
    if message is None or read is None:
        return None
    from app.editing.service import (  # deferred: editing seam
        storyboard_block,
        video_presentation_receipt,
    )

    intent = message.intent if isinstance(message.intent, dict) else {}
    if intent.get("output_refs") or intent.get("media_permission") or (
        getattr(message, "question", None) and read.get("range_blocks")
    ):
        return None
    # One successful preview call owns the whole selection, all from its pinned read.
    blocks = read.get("range_blocks") or [storyboard_block(read)]
    message.blocks = [
        *(block for block in message.blocks or [] if block.get("kind") != "video_storyboard"),
        *({**block, "presented_message_id": str(message.id)} for block in blocks),
    ]
    if (read.get("scrub") or {}).get("kind") == "range":
        return None

    receipt = video_presentation_receipt(read, review_hold=True)
    if production_requested and read["version"] == 1:
        receipt["production_invited"] = True
    for key in ("authorized_revision_message_id", "prior_presented_message_id"):
        if read.get(key):
            receipt[key] = read[key]
    receipt["presented_message_id"] = str(message.id)
    stored = ProjectBrief.model_validate(project.pending_brief or {})
    updated = stored.model_copy(update={"video_presentation": receipt})
    project.pending_brief = updated.model_dump(mode="json")
    return updated


def guard_statements(request, decisions, opened_at):
    """Apply the opening and selected decisions chronologically, without question or alternative text."""
    def utc_time(value: datetime) -> datetime:
        return value.astimezone(UTC) if value.tzinfo else value.replace(tzinfo=UTC)

    statements = [(utc_time(opened_at or datetime.min), request)]
    for decision in decisions:
        if decision.get("mode") == "bail":
            continue
        value = decision["value"]
        if decision["topic_key"] == "target_seconds" and str(value).isdigit():
            value = f"duration: {value} seconds"
        decided_at = utc_time(datetime.fromisoformat(decision["decided_at"]))
        # Only scan the user's selected label and semantic value—never AI-authored
        # option descriptions (whose contrastive phrasing like "不铺配乐，只留旁白"
        # can otherwise false-trigger negation regexes).
        statements.append((decided_at, " ".join(dict.fromkeys(str(part) for part in (
            decision["label"], value) if part))))
    return [words for _, words in sorted(statements, key=lambda entry: entry[0])]


def asks_for_new_video(text: str) -> bool:
    """Recognize a commission for a new video."""
    return bool(re.search(
        r"新品发布|(?:(?<!剩余)(?<!完成)(?:制作|生成|创作)|(?<![继续接着])做)(?:一[条个部支段]|个)?(?:(?!(?:导出|交付|审片|审阅|当前|这版|本版))[^。！？\n、,，;；]){0,20}(?:宣传片|发布片|短片|广告片|演示片|视频|成片)|"
        r"\b(?:make|create|produce|generate)\s+(?:a|an|the)?\s*(?:[a-z0-9_-]+\s+){0,4}(?:promo|launch|product|marketing|brand)?\s*(?:video|film|commercial|trailer)\b",
        text, re.I,
    ))


def script_only_request(text: str) -> bool:
    return bool(re.search(
        r"只(?:看|要|写).{0,12}(?:脚本|文案|编导稿)|\b(?:script only|only (?:the |a )?script)\b",
        text, re.I,
    ))


def asks_for_export(text: str) -> bool:
    """New films include delivery by default. Ignore links, quoted copy and examples."""
    words = re.sub(r'https?://[^\s，。！？]+|\x60[^\x60]*\x60|“[^”]*”|「[^」]*」|"[^"]*"|[\w.-]+\.mp4\b', ' ', text, flags=re.I)
    if draft_only_request(words) or script_only_request(words) or re.search(
        r"多少|多久|多长|如何|怎样|怎么|是否|如果|能否|报价|费用|多少钱|[?？]|"
        r"(?:功能|演示|点击|按钮|展示|文案|字幕|教程|流程|示范|示例).{0,8}(?:导出|交付|下载)|"
        r"(?:导出|下载).{0,8}(?:按钮|功能|选项|流程|说明|界面|教程)|"
        r"\b(?:show|explain|demonstrate|click|describe|mention|example)\b.{0,40}\b(?:export|download)\b|"
        r"(?:取消|暂停|停止|撤回|暂缓|别|不(?:要|用|必|再|需要)?).{0,8}(?:导出|交付|下载|发我|成片|文件|mp4)|"
        r"\b(?:how|what|which|why|when|if|cost|price|without|cancel|stop|never|don.t|do not|not yet)\b.{0,50}\b(?:export|deliver|send|download|mp4)\b",
        words, re.I,
    ):
        return False
    return asks_for_new_video(words) or bool(re.search(
        r"(?:^|[，,。！!\s]|请|帮我|给我|直接|再|并|后|现在|需要|确认|可以|完成|做完|重新|继续|然后|就|要|去|和|这版|这一版|成片|定稿|视频)"
        r"(?:导出(?:$|[，。！,!.\s]|吧|来|为|成|这|该|当前|视频|影片|正式|成片|文件|mp4|高清|最终|一份)|"
        r"交付(?:$|[，。！,!.\s]|给我|视频|成片|正式|文件|mp4)|下载(?:这版|(?:这个?|该)?(?:视频|成片|文件|mp4|正式))|"
        r"(?:发给我|发我|给我|我要|需要)\s*(?:一[份个支条部])?(?:最终|高清|正式|可下载的?)?\s*(?:成片|视频文件|mp4)|"
        r"(?:生成|制作|做)(?:一[份个支条部])?(?:可下载的?(?:成片|视频)|视频文件|mp4))|"
        r"(?:成片|视频文件|mp4).{0,8}(?:发给我|发我|给我下载)|"
        r"\b(?:export|deliver)(?:\s+(?:the|a|this|my|that|it|as|an?|final|video|mp4|file|now|again|please)\b|\s*[.!,]?$)|"
        r"\bdownload\s+(?:(?:this|the|my|a|final)\s+)*(?:video|file|mp4|cut)\b|"
        r"\b(?:send|give|want|need|create|make|provide)\b.{0,28}\b(?:mp4|downloadable (?:file|video)|final (?:file|cut))\b",
        words.strip(), re.I,
    ))


async def preceding_delivery(db, conversation_id, opening):
    """Read the delivery on the immediately preceding user turn."""
    from sqlalchemy import select

    if opening is None:
        return None
    prior = select(Message.id).where(
        Message.conversation_id == conversation_id, Message.role == "user",
        Message.turn_state.is_distinct_from("retracted"),
        Message.seq < opening.seq,
    ).order_by(Message.seq.desc()).limit(1).scalar_subquery()
    receipt = await db.scalar(select(Message.intent).where(
        Message.conversation_id == conversation_id, Message.turn_id == prior,
        Message.turn_state.is_distinct_from("retracted"),
        Message.intent.has_key("delivered_version"), Message.intent.has_key("output_refs"),
    ).order_by(Message.seq.desc()).limit(1))
    if receipt and receipt["output_refs"]:
        return {**receipt["delivered_version"], "output_id": receipt["output_refs"][0]}
    return None


def approves_review(text: str) -> bool:
    return bool(re.fullmatch(
        r"(?:好[的啊]?|可以|批准|通过|同意|继续(?:制作)?|(?:就)?按这个(?:方案|稿子)?做|开工|"
        r"开始(?:制作|剪辑?)吧?|开剪吧?|拍板|没问题[，, ]*开始吧|"
        r"ok(?:ay)?|yes|approved|go ahead|proceed|looks good)(?:[，, ]+(?:继续|开工|做吧|开始制作|开剪|go ahead))?[.!。！]?",
        text.strip(), re.I,
    ))


def is_continuation_utterance(text: str) -> bool:
    cleaned = re.sub(r"[\s！!。.?？,，~～]+", "", (text or "").strip().lower())
    return cleaned in {
        "继续", "继续吧", "继续做", "继续剪", "继续制作", "接着", "接着做", "接着来", "接着剪", "重试", "恢复",
        "continue", "resume", "retry", "goon", "proceed", "keepgoing",
    }


_CANCEL_OR_DISCUSS_RE = re.compile(
    r"(?:^\s*(?:取消|算了|cancel|stop)[。.!！]?\s*$|聊聊|只看方案|先讨论|先聊|取消制作|停止制作|先停|先不做|just (?:discuss|talk)|cancel (?:it|production))",
    re.I,
)


def stops_production_request(text: str) -> bool:
    return bool(_CANCEL_OR_DISCUSS_RE.search(text))


def draft_only_request(text: str) -> bool:
    return bool(_CANCEL_OR_DISCUSS_RE.search(text) or re.search(
        r"(?:只(?:要|需|看|出|做)|仅(?:需|要)?)(?:可编辑的?)?(?:初稿|初版|草稿|分镜|预览)|"
        r"(?:不要|不用|无需|不需要|暂不|先不|别|不)(?:正式)?(?:导出|交付)|"
        r"\b(?:preview only|draft only|only (?:a |the )?(?:draft|preview)|no new media or export|(?:do not|don't|no) (?:formal )?(?:export|render|deliver))\b",
        text, re.I,
    ))


def draft_only_scope(text, statements=()):
    return next((draft_only_request(words) for words in reversed(statements or [text])
                 if draft_only_request(words) or asks_for_export(words)), False)


def requested_video_production(text: str) -> bool:
    """Recognize an explicit initial make request on a saved design turn."""
    if draft_only_request(text) or re.search(
        r"不(?:要|用)?(?:制作|渲染)|只(?:看|出|要|做)分镜|"
        r"\b(?:do not|don't|no)\s+(?:produce|production|render)|"
        r"\bstoryboard only\b|\b(?:make|create|produce)\s+(?:an?\s+)?(?:editable\s+)?storyboard\b",
        text, re.I,
    ):
        return False
    return bool(re.search(r"制作|做(?:一[个部条支只]|成片)|\b(?:make|produce|create)\b", text, re.I))


async def short_video_confirmation(db, project, conversation_id, text, pending):
    """Resolve a brief affirmation against the last visible confirmation."""
    from sqlalchemy import select

    from app.models.tables import Composition, ExportJob, Output

    if project is None or pending is not None or not re.fullmatch(
        r"(?:ok(?:ay)?|yes)[.!。！]?", text.strip(), re.I
    ):
        return None
    receipt = (project.pending_brief or {}).get("video_presentation") or {}
    if not receipt.get("production_invited"):
        return None
    presented = await db.get(Message, UUID(receipt["presented_message_id"]))
    if presented is None or presented.turn_state == "retracted" or presented.conversation_id != conversation_id:
        return None
    base_ref = {key: receipt[key] for key in ("composition_id", "composition_version_id", "content_digest")}
    target = {"base_ref": base_ref, "presented_message_id": str(presented.id)}
    work = await db.get(Composition, UUID(base_ref["composition_id"]))
    if work is None or work.origin_project_id != project.id:
        return None
    current = str(work.current_version_id) == base_ref["composition_version_id"]
    last = await db.scalar(
        select(Message).where(
            Message.conversation_id == conversation_id, Message.role == "assistant",
            Message.turn_state.is_distinct_from("retracted"),
            Message.seq >= presented.seq, Message.intent["type"].as_string().is_distinct_from("interim_prose"),
        ).order_by(Message.seq.desc()).limit(1)
    )
    # An acknowledgement after export refers to the visible turn. An export
    # of the same version in another turn cannot answer a new question.
    if last is not None and last.turn_id:
        row = (await db.execute(
            select(ExportJob, Message).join(Message, Message.id == ExportJob.receipt_id).where(
                ExportJob.project_id == project.id,
                ExportJob.version_id == UUID(base_ref["composition_version_id"]),
                Message.conversation_id == conversation_id, Message.turn_id == last.turn_id,
            ).order_by(Message.seq.desc()).limit(1)
        )).first()
        if row is not None:
            job, tool = row
            delivery = None
            if job.status == "succeeded" and await db.get(Output, job.id) is not None:
                delivery = await db.scalar(select(Message).where(
                    Message.conversation_id == conversation_id, Message.turn_id == tool.turn_id,
                    Message.intent["delivered_version"].contains(base_ref),
                    Message.intent["output_refs"].contains([str(job.id)]),
                ).order_by(Message.seq.desc()).limit(1))
            return {
                **target, "action": "existing_export", "export_job_id": str(job.id),
                "status": job.status, "media_result": (tool.intent or {}).get("media_result"),
                "output_refs": [str(job.id)] if delivery else [],
                "delivery_message_id": str(delivery.id) if delivery else None,
            }
    if last is None or last.id != presented.id:
        opening = await db.get(Message, last.turn_id) if last is not None and last.turn_id else None
        prior = ((opening.intent or {}).get("video_confirmation") or {}) if opening is not None else {}
        if prior.get("action") != "wait" or prior.get("presented_message_id") != str(presented.id):
            return None
    if not current:
        return {"action": "stale", **target}
    return {"action": "produce" if receipt.get("presentation_complete") else "wait", **target}
