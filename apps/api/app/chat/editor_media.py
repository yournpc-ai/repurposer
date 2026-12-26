"""Execute media calls against the existing queue and return measured project media."""

import asyncio
from dataclasses import dataclass
import difflib
import json
from typing import Any
from uuid import UUID, uuid5

from sqlalchemy import func, select
import structlog

from app.agents.tool_loop import ToolObservation
from app.agents.tool_progress import current_call_id, current_group_id
from app.chat.service import (
    _create_message, _lock_turn_for_transcript_write, latest_pending_question,
    resolve_confirmation_need,
)
from app.models.database import AsyncSessionLocal
from app.models.schemas import canonical_json_hash
from app.models.tables import Composition, Conversation, Message, Output, Project
from app.pipeline.media_jobs import KINDS, MAX_VIDEO_SHOTS_PER_TURN, VoiceEstimate, enqueue_media, media_quote
from app.tools.video.audio_playback import playback_item

logger = structlog.get_logger()


def media_scope_error(name, text, statements=()):
    from app.chat.media_guards import media_generation_forbidden, voice_generation_forbidden
    from app.chat.video_turn_seats import draft_only_scope

    if name in {"generate_video", "generate_image", "generate_music", "insert_sfx"} and media_generation_forbidden(text, statements=statements):
        return "The user excluded new media. Use existing project sources."
    if name in {"generate_voice", "design_voice"} and voice_generation_forbidden(text, statements=statements):
        return "The user explicitly disallowed narration generation."
    if name == "export_video" and draft_only_scope(text, statements):
        return "The request is limited to the editable draft and its preview."
    return None


async def _record_audio(db, project, receipt, result, request):
    music = "score_spec" in result or "music" in result
    effect = "sound_recipe" in result
    role = "music" if music else ("effect" if effect else "narration")
    item = await playback_item(db, project, role, result, request)
    facts = {
        "status": "available", "project_id": str(project.id), "role": role, "snapshot_id": item["snapshot_id"],
        "digest": item["digest"], "duration_seconds": item["duration_seconds"],
        "analysis_digest": item["analysis_digest"], "peak": max(item["peaks"]),
        "cache_hit": result["cache_hit"], "added_to_composition": False,
    }
    if music:
        music_info = result.get("music") or {}
        score_spec = result.get("score_spec")
        bpm = (
            score_spec["bpm"]
            if isinstance(score_spec, dict) and "bpm" in score_spec
            else ((result.get("beat_grid") or {}).get("bpm"))
        )
        raw_sections = result.get("sections") or music_info.get("sections") or []
        compact_sections = [
            {
                k: s[k]
                for k in ("label", "start_s", "end_s", "rms_db", "stems")
                if isinstance(s, dict) and k in s and s[k] is not None
            }
            for s in raw_sections[:8]
            if isinstance(s, dict)
        ]
        stems_available = bool(result.get("stems_available") or music_info.get("stems_available"))
        keyscale = music_info.get("keyscale") or request.get("keyscale")
        facts.update(
            {
                "music_id": music_info["music_id"],
                "score": {
                    "bpm": bpm,
                    "style": request.get("style"),
                    "model": music_info.get("model"),
                    **({"keyscale": keyscale} if keyscale else {}),
                    "lufs": music_info.get("lufs"),
                    "stems_available": stems_available,
                },
                **({"sections": compact_sections} if compact_sections else {}),
                **({"arrangement": result["arrangement"]} if result.get("arrangement") else {}),
                "stems_available": stems_available,
            }
        )
    elif effect:
        sr = result["sound_recipe"]
        facts.update(
            recipe_id=sr["recipe_id"],
            recipe_version=sr["recipe_version"],
            params=sr["params"],
            **({"tune": sr["tune"]} if "tune" in sr else {}),
            seed=sr["seed"],
            spec_sha256=sr["spec_sha256"],
            acoustics=result["acoustics"],
        )
    else:
        facts.update(alignment_id=result["alignment_id"], text=request["text"],
                     language=request["language"], voice_id=request["voice_id"])
    if receipt.intent.get("silent_chat_receipt"):
        # This recording is a production input. Keep its measured evidence
        # and charge on the tool receipt without creating a Chat deliverable.
        receipt.intent = {**receipt.intent, "media_result": {**facts, "delivered_to_chat": False}}
        receipt.content = ""
        receipt.blocks = []
        return receipt
    receipt.intent = {**receipt.intent, "media_result": facts}
    zh = (project.language or "").startswith("zh")
    if music:
        receipt.content = "配乐已生成，可以试听。" if zh else "The score is ready to play."
    elif effect:
        receipt.content = "音效已生成，可以试听。" if zh else "The sound effect is ready to play."
    else:
        receipt.content = "旁白已生成，可以试听。" if zh else "The voice recording is ready to play."
    receipt.blocks = [{"kind": "audio_playback", "project_id": str(project.id), "items": [item]}]
    return receipt


async def _record_image(db, project, receipt, asset):
    from app.models.tables import SourceSnapshot
    from app.tools.video.visual_assets import visual_asset_result_images

    snapshot = await db.get(SourceSnapshot, UUID(asset["snapshot"]["snapshot_id"]))
    if (snapshot is None or snapshot.kind != "image" or snapshot.owner_id != project.user_id
            or snapshot.asset_id is None or str(snapshot.asset_id) != asset.get("asset_id")
            or snapshot.origin_project_id != project.id or snapshot.digest != asset["media"]["digest"]
            or snapshot.storage_key != asset["media"]["storage_key"]):
        raise ValueError("The image snapshot does not match its fixed source.")
    await visual_asset_result_images([asset])
    review = asset["content_review"]
    facts = {"status": "available", "project_id": str(project.id), "role": "image", "snapshot_id": str(snapshot.id), "digest": snapshot.digest,
             "asset_id": str(snapshot.asset_id), "dimensions": asset["analysis"]["media_facts"]["dimensions"], "review": review["status"],
             "review_summary": review["summary"], "cache_hit": asset.get("cache_hit", False),
             "added_to_composition": False}
    if receipt.intent.get("silent_chat_receipt"):
        # This generated image is a film production input. Keep its measured evidence
        # and charge on the tool receipt without creating a standalone Chat deliverable.
        receipt.intent = {**receipt.intent, "media_result": {**facts, "delivered_to_chat": False}}
        receipt.content = ""
        receipt.blocks = []
        return receipt
    receipt.intent = {**receipt.intent, "media_result": facts}
    receipt.blocks = [{"kind": "image_preview", "project_id": str(project.id), "snapshot_id": str(snapshot.id),
                       "digest": snapshot.digest, "description": review["summary"]}]
    receipt.content = ("图片已存入我的资产库，可在其他项目中 @ 引用。" if (project.language or "").startswith("zh")
                       else "The image is in your library. You can @mention it in another project.")
    return receipt


async def blocked_export_images(facts, project):
    from app.tools.video.review import ReviewError, delivery_evidence_image

    images = []
    for page in facts["pre_delivery"]["contact_sheets"]:
        try:
            images.append(await delivery_evidence_image(page, project.user_id, project.id))
        except ReviewError as exc:
            # The persisted defect remains actionable even if its object subsequently disappears.
            facts.setdefault("unavailable_evidence", []).append({"page_index": page["page_index"], "reason": str(exc)})
    return images


async def _attach_output_to_chat(db, turn, receipt_id):
    from app.chat.activity import finalize_steps
    from app.pipeline.outputs import is_delivered_output

    opening = await _lock_turn_for_transcript_write(db, turn.turn_id, require_in_flight=True)
    receipt = await db.scalar(select(Message).where(
        Message.id == receipt_id, Message.turn_id == opening.id, Message.intent["tool"].astext == "export_video",
    ).execution_options(populate_existing=True))
    if receipt is None or opening.conversation_id != turn.conversation_id:
        raise ValueError("The export receipt does not belong to this opening.")
    facts = receipt.intent["media_result"]
    output_id = UUID(facts["output_id"])
    base = {k: facts[k] for k in ("composition_id", "composition_version_id", "content_digest")}

    output = await db.scalar(select(Output).where(Output.id == output_id, Output.project_id == turn.project.id))
    if output is None or not is_delivered_output(output):
        raise ValueError("The exported Output is unavailable.")
    if output.render_spec.get("provenance") != base:
        raise ValueError("The exported Output does not match the selected version.")
    if gate := facts.get("pre_delivery"):
        if gate["status"] != "passed" or gate["video_sha256"] != output.files.get("video_sha256"):
            raise ValueError("This Output does not match its verified delivery receipt.")
    existing = await db.scalar(select(Message.id).where(
        Message.turn_id == opening.id, Message.intent["output_refs"].contains([str(output_id)]),
    ).limit(1))
    steps = finalize_steps((opening.intent or {}).get("steps"), all_done=True)
    if steps:
        steps[-1]["status"] = "done"
        opening.intent = {**opening.intent, "steps": steps}
        turn._latest_steps = steps
    if existing is None:
        intent_payload = {
            "output_refs": [str(output_id)],
            "delivered_version": base,
            **({"steps": steps} if steps else {}),
        }
        message = await _create_message(
            db, turn.conversation_id, "assistant", "", turn_id=opening.id, intent=intent_payload
        )
    from app.chat.conversation_context import lock_context, store_working_context, working_context
    conversation = await lock_context(db, turn.conversation_id)
    working = working_context(conversation)
    goal = working["active_goal"]
    turn_goal = turn.working.get("active_goal")
    latest = await db.scalar(select(Message.id).where(
        Message.conversation_id == turn.conversation_id, Message.role == "user",
        Message.turn_state.is_distinct_from("retracted"),
    ).order_by(Message.seq.desc()).limit(1))
    if latest == opening.id and goal and turn_goal and goal["request"] == turn_goal["request"]:
        working["active_goal"] = {**goal, "delivered": True}
        store_working_context(conversation, working)
        turn.working["active_goal"] = working["active_goal"]
    receipt.content = ("正式 MP4 已导出并交付。" if (turn.project.language or "").startswith("zh")
                       else "MP4 export complete and delivered.")
    receipt.intent = {**receipt.intent, "media_result": {**facts, "delivered_to_chat": True}}
    await db.commit()
    if turn.on_row_append:
        await turn.on_row_append(receipt)
    if existing is None and turn.on_row_append:
        await turn.on_row_append(message)
    delivery = {
        "output_id": str(output_id),
        "workbench_link": f"#workbench:output/{output_id}",
        **(base or {}),
        "delivered_to_chat": True,
    }
    delivery["export_charged_this_opening"] = facts["charged_credits"]
    delivery["original_export_charge"] = facts.get("original_export_charge", facts["charged_credits"])
    turn._editor_delivery = delivery
    return delivery


async def _visual_requests(db, project, opening, name, shots):
    from app.chat.activity import sanitize_focus_text
    from app.config import settings
    from app.editing.sources import snapshot_accessible_in_project
    from app.models.tables import Asset, SourceSnapshot
    from app.providers.bai import is_bai_image_model, is_bai_video_model
    from app.providers.llm.base import current_media_models
    from app.tools.video.preparation import frozen_source_lines
    from app.tools.video.visual_assets import (
        SceneAssetSpec,
        output_constraints_for_ratio,
        preflight_scene_svgs,
    )

    selected_media = current_media_models() or (opening.intent or {}).get("media_models") or {}
    selected_video_model = str(selected_media.get("video") or settings.minimax_video_model)
    if is_bai_video_model(selected_video_model) and not settings.bai_api_key:
        selected_video_model = settings.minimax_video_model
    selected_image_model = str(selected_media.get("image") or "image-01")
    if is_bai_image_model(selected_image_model) and not settings.bai_api_key:
        selected_image_model = "image-01"
    selected_image_provider = "bai" if is_bai_image_model(selected_image_model) else "minimax"

    requests = []
    for shot in shots:
        # MiniMax image-01 hard-rejects prompts >= 1500 chars (code=2013); compact
        # deterministically while keeping all six directorial facets intact.
        prompt_cap = 1480 if name == "generate_image" and selected_image_provider == "minimax" else None
        prompt = shot.constructed_prompt(max_chars=prompt_cap)
        direction = shot.model_dump(mode="json", include={"subject", "style", "framing", "lighting", "material", "camera"})
        if name == "generate_video":
            references = []
            for role, frame_id in (("first_frame", shot.first_frame_id), ("last_frame", shot.last_frame_id)):
                if frame_id is None:
                    continue
                frame = await db.get(SourceSnapshot, frame_id)
                if not snapshot_accessible_in_project(frame, owner_id=project.user_id, project_id=project.id, kind="image"):
                    raise ValueError("Select a reference image from your library or this project.")
                asset = await db.get(Asset, frame.asset_id) if frame.asset_id else None
                title = (asset.display_name if asset else None) or (frame.meta or {}).get("title")
                references.append({"role": role, "snapshot_id": str(frame.id), "digest": frame.digest,
                                   "asset_id": str(asset.id) if asset else None,
                                   "title": sanitize_focus_text(title, max_len=100) or "Image"})
            requests.append({"prompt": prompt, "direction": direction, "references": references,
                             "model": selected_video_model, "duration": shot.duration,
                             "generate_audio": shot.generate_audio, "ratio": shot.ratio})
            continue
        image_refs = []
        if shot.svg:
            source = {"kind": "controlled_svg", "program": shot.svg}
        else:
            source = {"kind": "minimax_image", "prompt": prompt}
            if selected_image_provider == "bai":
                source["provider"] = "bai"
                source["model"] = selected_image_model
            if shot.ratio != "16:9":
                source["aspect_ratio"] = shot.ratio
            if selected_image_provider == "minimax" and shot.subject_reference_id is not None:
                ref_frame = await db.get(SourceSnapshot, shot.subject_reference_id)
                if not snapshot_accessible_in_project(
                    ref_frame, owner_id=project.user_id, project_id=project.id, kind="image"
                ):
                    raise ValueError("Select a portrait reference image from your library or this project.")
                ref_asset = await db.get(Asset, ref_frame.asset_id) if ref_frame.asset_id else None
                ref_title = (ref_asset.display_name if ref_asset else None) or (ref_frame.meta or {}).get("title")
                source["subject_reference_key"] = ref_frame.storage_key
                source["subject_reference_digest"] = ref_frame.digest
                image_refs.append({
                    "role": "subject_reference",
                    "snapshot_id": str(ref_frame.id),
                    "digest": ref_frame.digest,
                    "asset_id": str(ref_asset.id) if ref_asset else None,
                    "title": sanitize_focus_text(ref_title, max_len=100) or "Portrait",
                })
        spec = SceneAssetSpec(
            scene_id="editor_image",
            intent=shot.subject,
            source=source,
            output=output_constraints_for_ratio(shot.ratio),
        )
        basis = {"user_words": [opening.content], "scene_roles": {spec.scene_id: opening.content}}
        if shot.evidence_snapshot_id:
            evidence = await db.get(SourceSnapshot, shot.evidence_snapshot_id)
            if not snapshot_accessible_in_project(evidence, owner_id=project.user_id, project_id=project.id, kind="web"):
                raise ValueError("Select a verified webpage from this project.")
            lines = frozen_source_lines(evidence)
            if not lines:
                raise ValueError("The selected webpage has no verifiable text.")
            basis["source_evidence"] = "\n".join(line["text"] for line in lines)[:4000]
        preflight_scene_svgs([spec])
        requests.append({"scene": spec.model_dump(mode="json"), "review_basis": basis,
                         "direction": direction, "prompt": prompt,
                         **({"references": image_refs} if image_refs else {}),
                         **({"ratio": shot.ratio} if shot.ratio != "16:9" else {})})
    return {"shots": requests}


def _visual_question(params, estimate, zh):
    from app.chat.activity import sanitize_focus_text
    from app.providers.bai import is_bai_video_model

    lines = []
    for index, (shot, price) in enumerate(zip(params["shots"], estimate.per_task, strict=True), 1):
        direction = shot["direction"]
        fields = (("subject", 650), ("style", 60), ("framing", 90), ("lighting", 90), ("material", 60))
        prompt = " · ".join(value for name, limit in fields
                            if (value := sanitize_focus_text(direction[name], max_len=limit)))
        camera = sanitize_focus_text(direction["camera"], max_len=260) or ""

        refs = ", ".join(
            (
                "首帧" if ref["role"] == "first_frame"
                else "尾帧" if ref["role"] == "last_frame"
                else "人像参考"
            ) + " " + ref["title"]
            if zh else ref["role"].replace("_", " ") + " " + ref["title"]
            for ref in shot.get("references", [])
        )
        model = (
            shot.get("model")
            or (
                "SVG"
                if shot["scene"]["source"]["kind"] == "controlled_svg"
                else shot["scene"]["source"].get("model", "image-01")
            )
        )
        res_label = "720P" if is_bai_video_model(model) else "768P"
        spec = (
            f"{model} · {shot['duration']}s · {shot['ratio']} · {res_label}"
            if "duration" in shot
            else (f"{model} · {shot['ratio']}" if shot.get("ratio") else model)
        )
        if "generate_audio" in shot:
            if shot["generate_audio"]:
                spec += " · " + ("带原声" if zh else "with audio")
            else:
                spec += " · " + ("无声" if zh else "silent")
        lines.append(f"{index}. {spec} · {price[1]} {'积分' if zh else 'credits'}\n{prompt}\n"
                     f"{'运镜' if zh else 'Camera'} · {camera}\n{refs or ('无参考图' if zh else 'No reference image')}")
    lines.append(f"共 {len(lines)} 个镜头，最多 {estimate.total[1]} 积分。可直接填写修改意见，重新报价后再生成。"
                 if zh else f"{len(lines)} shots, up to {estimate.total[1]} credits. Enter changes for a revised quote.")
    return "\n\n".join(lines)


async def _enqueue_media_executions(
    db,
    *,
    project,
    base_intent: dict,
    conversation_id,
    turn_id,
    is_export: bool,
    params,
    spec,
    estimate,
    first_receipt=None,
):
    """Single shared enqueue path for both auto-charge and approved media/export calls."""
    visual = base_intent["tool"] in {"generate_image", "generate_video"}
    is_extract_batch = base_intent["tool"] == "extract_subject" and "items" in params
    members = params["shots"] if visual else params["items"] if is_extract_batch else [None]
    executions = []
    for index, member in enumerate(members):
        if index == 0 and first_receipt is not None:
            execution = first_receipt
        else:
            intent = dict(base_intent)
            if index:
                intent["editor_media"] = str(uuid5(UUID(base_intent["editor_media"]), str(index)))
                intent["native_call_id"] = f"{base_intent['native_call_id']}.{index + 1}"
                intent.pop("activity_id", None)
            execution = await _create_message(db, conversation_id, "assistant", "", turn_id=turn_id, intent=intent)
        if is_export:
            from app.pipeline.export_jobs import enqueue_export
            await enqueue_export(db, project, execution, spec, estimate.total[1])
        else:
            await enqueue_media(
                db,
                project,
                execution,
                member if (visual or is_extract_batch) else params,
                0 if is_extract_batch else (estimate.per_task[index][1] if visual else estimate.total[1]),
            )
        executions.append(execution)
    primary = executions[0] if first_receipt is not None else executions[-1]
    siblings = [str(row.id) for row in executions if row.id != primary.id]
    if siblings or first_receipt is None:
        primary.intent = {**primary.intent, "sibling_receipts": siblings}
    return primary


async def answer_media_permission(db, project, receipt, approved):
    """The answer row lock makes the exact quote and its answer single-use."""
    auth = receipt.intent["media_permission"]
    row_id = receipt.intent.get("activity_id")
    row = await db.get(Message, UUID(row_id), with_for_update=True) if row_id else None
    frame = (row.intent or {}).get("frame", {}) if row else {}
    if frame.get("call_state") == "awaiting_authorization":
        state = "running" if approved else "cancelled"
        row.intent = {**row.intent, "frame": {**frame, "status": "active" if approved else "cancelled",
                                              "call_state": state}}
    if not approved:
        receipt.intent = {**receipt.intent, "media_result": {"status": "declined"}}
        if auth.get("recovery_quote"):
            return receipt
        return None
    from app.chat.creative_review import ensure_current_opening
    await ensure_current_opening(db, await db.get(Message, receipt.turn_id))
    if receipt.intent.get("composition_id"):
        head = await db.scalar(select(Composition.current_version_id).where(
            Composition.id == UUID(receipt.intent["composition_id"]), Composition.owner_id == project.user_id,
            Composition.origin_project_id == project.id,
        ))
        if str(head) != receipt.intent["version_id"]:
            raise ValueError("The work changed before authorization.")
    is_export = receipt.intent.get("tool") == "export_video"
    spec = None
    params = None
    if is_export:
        from app.editing.store import get_video_version
        from app.tools.video.export import export_quote, fixed_export_spec

        comp, version = await get_video_version(db, owner_id=project.user_id, version_id=UUID(receipt.intent["version_id"]))
        spec, missing = await fixed_export_spec(db, project, comp, version)
        if missing:
            raise ValueError("The authorized version needs fixed media.")
        estimate = await export_quote(db, spec)
    else:
        params = auth.get("params")
        if params is None:
            raise ValueError("Request a fresh media quote for this saved authorization.")
        if receipt.intent["tool"] in {"generate_image", "generate_video"} and not params.get("shots"):
            raise ValueError("Request a fresh shot quote before approving.")
        estimate = await media_quote(db, receipt.intent["tool"], params, project=project)
    if estimate is None or estimate.total[1] > auth["quote"]["total"][1]:
        raise ValueError("The media quote has changed.")
    if receipt.intent.get("tool") in {"generate_image", "generate_video"} and (
        len(estimate.per_task) != len(auth["quote"]["per_task"])
        or any(new[1] > old[1] for new, old in zip(estimate.per_task, auth["quote"]["per_task"], strict=True))
    ):
        raise ValueError("A shot price has changed. Request a new quote.")
    if isinstance(estimate, VoiceEstimate):
        authorized = receipt.intent.get("tts_characters")
        if authorized is None:  # Legacy cache-only quotes cannot authorize synthesis.
            authorized = estimate.tts_characters if auth["quote"]["total"][1] else 0
        if estimate.tts_characters > authorized:
            raise ValueError("The recording needs new synthesis. Request a fresh quote.")
    base = {k: v for k, v in receipt.intent.items() if k != "media_permission"}
    if isinstance(estimate, VoiceEstimate):
        base["tts_characters"] = estimate.tts_characters
    base["authorization_ref"] = str(receipt.id)
    execution = await _enqueue_media_executions(
        db,
        project=project,
        base_intent=base,
        conversation_id=receipt.conversation_id,
        turn_id=receipt.turn_id,
        is_export=is_export,
        params=params,
        spec=spec,
        estimate=estimate,
        first_receipt=None,
    )
    receipt.intent = {"media_permission": auth, "native_call_id": base["native_call_id"],
                      "fingerprint": execution.intent["fingerprint"], "media_receipt_id": str(execution.id)}
    return execution


@dataclass(frozen=True)
class _PreparedMediaSubmission:
    params: dict[str, Any]
    spec: Any = None
    preview: dict[str, Any] | None = None
    cover: dict[str, str] | None = None
    missing: list[Any] | None = None


async def _prepare_media_submission(
    db, *, turn, project, opening, name, args, raw_params, composition, version, version_id
) -> _PreparedMediaSubmission:
    if name == "export_video":
        from app.editing.sources import snapshot_accessible_in_project
        from app.models.tables import SourceSnapshot
        from app.tools.video.export import fixed_export_spec
        from app.tools.video.style_frames import render_cover_frame

        preview = getattr(turn, "_editor_last_preview", None) or {}
        spec, missing = await fixed_export_spec(db, project, composition, version)
        cover: dict[str, str] | None = None
        if not missing:
            if getattr(args, "cover_snapshot_id", None) is not None:
                snap = await db.get(SourceSnapshot, args.cover_snapshot_id, populate_existing=True)
                if (
                    not snapshot_accessible_in_project(
                        snap, owner_id=project.user_id, project_id=project.id, kind="image"
                    )
                    or not snap.storage_key
                ):
                    raise ValueError("Select an accessible project image snapshot for cover_snapshot_id.")
                cover = {
                    "snapshot_id": str(snap.id),
                    "storage_key": snap.storage_key,
                    "digest": snap.digest,
                }
            elif getattr(args, "cover_frame", None) is not None:
                cover = await render_cover_frame(
                    db, project, composition, version, opening.id, args.cover_frame
                )
        return _PreparedMediaSubmission(
            params=raw_params, spec=spec, preview=preview, cover=cover, missing=missing
        )
    if name in {"generate_image", "generate_video"}:
        if name == "generate_video":
            from app.models.tables import MediaJob

            submitted = await db.scalar(
                select(func.count())
                .select_from(MediaJob)
                .join(Message, Message.id == MediaJob.receipt_id)
                .where(Message.turn_id == opening.id, MediaJob.kind == name)
            )
            if submitted + len(args.shots) > MAX_VIDEO_SHOTS_PER_TURN:
                raise ValueError(f"This turn permits at most {MAX_VIDEO_SHOTS_PER_TURN} video shots.")
        return _PreparedMediaSubmission(params=await _visual_requests(db, project, opening, name, args.shots))
    if name == "extract_subject":
        from app.editing.sources import snapshot_accessible_in_project
        from app.editing.store import content_of
        from app.models.tables import SourceSnapshot

        tracks = content_of(version).timeline.tracks if version else []
        prepared_items: list[dict] = []
        for item in args.resolved_items():
            source_id, pinned_digest = item.source_id, None
            if item.clip_id:
                clip = next((c for t in tracks for c in t.clips if c.clip_id == item.clip_id), None)
                if clip is None or not clip.source or clip.object.kind not in {"video", "image"}:
                    raise ValueError("Select a saved image or video clip with a fixed source.")
                source_id, pinned_digest = clip.source.snapshot_id, clip.source.snapshot_digest
            parent = await db.get(SourceSnapshot, source_id)
            if (
                not snapshot_accessible_in_project(parent, owner_id=turn.user_id, project_id=project.id)
                or parent.kind not in {"video", "image"}
                or not parent.storage_key
                or (pinned_digest is not None and parent.digest != pinned_digest)
            ):
                raise ValueError("Select an accessible fixed portrait image or video.")
            item_params = {
                "parent_snapshot_id": str(parent.id),
                "digest": parent.digest,
                "subject_mode": item.subject_mode,
                "output_style": item.output_style,
                "silhouette_color": item.silhouette_color,
                "outline_px": item.outline_px,
                **({"tight_crop": True} if item.tight_crop else {}),
            }
            if item.at_seconds is not None:
                if parent.kind != "video":
                    raise ValueError("at_seconds applies only to video sources.")
                item_params["at_seconds"] = item.at_seconds
            elif item.start_seconds is not None or item.end_seconds is not None:
                if parent.kind != "video":
                    raise ValueError("start_seconds and end_seconds apply only to video sources.")
                if item.start_seconds is not None:
                    item_params["start_seconds"] = item.start_seconds
                if item.end_seconds is not None:
                    item_params["end_seconds"] = item.end_seconds
            prepared_items.append(item_params)
        if args.items is None:
            return _PreparedMediaSubmission(params=prepared_items[0])
        return _PreparedMediaSubmission(params={"items": prepared_items})
    if name == "generate_voice":
        from app.providers.llm.base import current_media_models
        from app.providers.media_registry import default_media_models
        from app.providers.voice import tts_model

        selected_media = current_media_models() or (opening.intent or {}).get("media_models") or {}
        chosen_voice_model = tts_model(selected_media.get("voice") or default_media_models().get("voice"))
        return _PreparedMediaSubmission(params={**raw_params, "tts_model": chosen_voice_model})
    if name == "generate_music":
        from app.providers.llm.base import current_media_models
        from app.providers.media_registry import default_media_models

        selected_media = current_media_models() or (opening.intent or {}).get("media_models") or {}
        chosen_music_model = selected_media.get("music") or default_media_models().get("music")
        return _PreparedMediaSubmission(
            params={**raw_params, **({"music_model": chosen_music_model} if chosen_music_model else {})}
        )
    return _PreparedMediaSubmission(params=raw_params)


async def submit_editor_media(turn, name, args, composition, version, call_id, *, statements=()):
    if error := media_scope_error(name, getattr(turn, "text", ""), statements):
        raise ValueError(error)
    identity = str(uuid5(turn.turn_id, call_id))
    params = args.model_dump(mode="json")
    composition_id = str(composition.id) if composition else None
    version_id = str(version.id) if version else None
    pins_version = name == "export_video" or (
        name == "extract_subject" and any(item.clip_id is not None for item in args.resolved_items())
    )
    fingerprint = canonical_json_hash(
        {"tool": name, "version": version_id, "params": params} if pins_version else
        {"tool": name, "composition": composition_id, "params": params}
    )
    async with AsyncSessionLocal() as db:
        opening = await _lock_turn_for_transcript_write(db, turn.turn_id)
        project = await db.scalar(select(Project).join(Conversation, Conversation.project_id == Project.id).where(
            Conversation.id == opening.conversation_id, Conversation.id == turn.conversation_id,
            Conversation.user_id == turn.user_id, Project.id == turn.project.id, Project.user_id == turn.user_id,
        ))
        if project is None or opening.role != "user":
            raise ValueError("Media request is outside the current project.")
        if any(edit["request"] == identity for edit in (opening.intent or {}).get("editor_commits", [])):
            raise ValueError("This call already belongs to a different operation.")
        replay_ids = (opening.intent or {}).get("media_replay_ids", {})
        original = replay_ids.get(identity, identity)
        receipt = await db.scalar(select(Message).where(
            Message.turn_id == opening.id, Message.intent["editor_media"].as_string() == original,
        ))
        if receipt and pins_version and receipt.intent.get("composition_id") == composition_id:
            # Replay a native call against the version it originally selected.
            fingerprint = canonical_json_hash({"tool": name, "version": receipt.intent["version_id"], "params": params})
        from app.chat.creative_review import from_message
        review = from_message(opening)
        if not receipt and review and review.single_operation == name:
            previous = await db.scalar(select(Message).where(
                Message.turn_id == opening.id, Message.intent["tool"].astext == name,
                Message.intent.has_key("editor_media"),
            ).order_by(Message.seq.desc()).limit(1))
            if previous:
                # Freeform quote revisions explicitly replace an uncharged proposal.
                status = (previous.intent.get("media_result") or {}).get("status")
                revised = status == "declined" and (previous.answer or {}).get("kind") == "freeform"
                if not revised and status != "failed":
                    receipt = previous
        if not receipt and name == "export_video":
            receipt = await db.scalar(select(Message).where(
                Message.turn_id == opening.id, Message.intent["fingerprint"].astext == fingerprint,
                (Message.intent.has_key("export_job") | Message.intent.has_key("media_permission")),
            ).order_by(Message.seq.desc()).limit(1))
            if not receipt and version_id:
                # Reconnect/retry idempotency: if this opening already has an active or
                # completed export_job for the exact same version_id, attach to it even
                # if the retried call omitted or altered cover_frame parameters.
                same_version_export = await db.scalar(select(Message).where(
                    Message.turn_id == opening.id,
                    Message.intent["tool"].astext == "export_video",
                    Message.intent["version_id"].astext == version_id,
                    Message.intent.has_key("export_job"),
                ).order_by(Message.seq.desc()).limit(1))
                if same_version_export is not None:
                    prev_status = (same_version_export.intent.get("media_result") or {}).get("status")
                    if prev_status not in ("failed", "declined"):
                        existing = same_version_export.intent.get("editor_media")
                        if existing and original != existing:
                            opening.intent = {**(opening.intent or {}), "media_replay_ids": {**replay_ids, identity: existing}}
                            await db.commit()
                        return same_version_export
        if not receipt and ((opening.intent or {}).get("resumed_media") or (opening.intent or {}).get("resume_after_seq")):
            # A resumed model can repeat the exact request with a fresh native
            # id. Return the existing receipt without acquiring another hold.
            receipt = await db.scalar(select(Message).where(
                Message.turn_id == opening.id, Message.intent["fingerprint"].astext == fingerprint,
                Message.intent["media_result"]["status"].astext.in_(("available", "declined", "provider_unknown")),
            ).order_by(Message.seq).limit(1))
        if receipt:
            if receipt.intent["fingerprint"] != fingerprint:
                raise ValueError("This call already belongs to different parameters.")
            if receipt.intent.get("media_result") or receipt.question or receipt.intent.get("export_job") or receipt.intent.get("media_job"):
                existing = receipt.intent.get("editor_media")
                if existing and original != existing:
                    opening.intent = {**(opening.intent or {}), "media_replay_ids": {**replay_ids, identity: existing}}
                    await db.commit()
                return receipt
        else:
            if error := media_scope_error(name, opening.content or getattr(turn, "text", ""), statements):
                raise ValueError(error)
            if opening.turn_state != "in_flight":
                raise ValueError("This media request has ended.")
            from app.chat.creative_review import ensure_current_opening
            await ensure_current_opening(db, opening)
            if composition and (name == "export_video" or (opening.intent or {}).get("creative_review")):
                head = await db.scalar(select(Composition.current_version_id).where(
                    Composition.id == composition.id, Composition.origin_project_id == project.id,
                    Composition.owner_id == turn.user_id,
                ))
                if head != version.id or turn._video_base_ref["content_digest"] != version.content_digest:
                    raise ValueError("The work has changed. Inspect its current version.")
            pending = await latest_pending_question(db, turn.conversation_id)
            if pending and (pending.intent or {}).get("media_permission"):
                raise ValueError("Resolve the outstanding authorization before generating more media.")

            prepared = await _prepare_media_submission(
                db,
                turn=turn,
                project=project,
                opening=opening,
                name=name,
                args=args,
                raw_params=params,
                composition=composition,
                version=version,
                version_id=version_id,
            )
            params = prepared.params
            activity_id = await db.scalar(select(Message.id).where(
                Message.turn_id == opening.id, Message.intent["frame"]["status"].astext == "active",
                Message.intent["frame"]["call_id"].astext == call_id,
            ).order_by(Message.seq.desc()).limit(1))
            receipt = await _create_message(
                db, turn.conversation_id, "assistant", "", turn_id=opening.id,
                intent={"editor_media": identity, "native_call_id": call_id, "fingerprint": fingerprint,
                        "composition_id": composition_id, "version_id": version_id, "tool": name,
                        **({"run_id": turn.run_id} if getattr(turn, "run_id", None) else {}),
                        **({"export_preview": prepared.preview} if prepared.preview else {}),
                        **({"export_cover": prepared.cover} if prepared.cover else {}),
                        "activity_id": str(activity_id) if activity_id else None},
            )
            # Pin production inputs' purpose before dispatch, including across a fee confirmation:
            # assets generated for a full film stay on tool receipts & asset library rather than
            # rendering stray standalone PNG/video/audio cards above the final film delivery.
            if name in {"generate_voice", "generate_music", "generate_image", "generate_video"} and review and not review.single_operation:
                receipt.intent = {**receipt.intent, "silent_chat_receipt": True}
            if name == "extract_subject":
                if "items" in params:
                    estimate = await media_quote(db, name, params, project=project)
                    primary = await _enqueue_media_executions(
                        db,
                        project=project,
                        base_intent=dict(receipt.intent),
                        conversation_id=turn.conversation_id,
                        turn_id=opening.id,
                        is_export=False,
                        params=params,
                        spec=None,
                        estimate=estimate,
                        first_receipt=receipt,
                    )
                    await db.commit()
                    return primary
                await enqueue_media(db, project, receipt, params, 0)
                await db.commit()
                return receipt
            if name == "export_video":
                if prepared.missing:
                    receipt.intent = {**receipt.intent, "media_result": {
                        "status": "dependencies_not_ready", "role": "export", "dependencies": prepared.missing,
                        "error": "Resolve the missing sources, verify their timeline bindings, then preview the saved version.",
                    }}
                    await db.commit()
                    return receipt
                from app.tools.video.export import export_quote

                estimate = await export_quote(db, prepared.spec)
            else:
                estimate = await media_quote(db, name, params, project=project)
            need = await resolve_confirmation_need(db, turn.user_id, estimate)
            quote = estimate.model_dump(mode="json") if estimate else None
            if not quote:
                raise ValueError("A bounded media quote is unavailable.")
            # A failed quality gate released its entire hold. A paid re-render of
            # this same work needs fresh consent, even with automatic billing.
            recovering = bool((opening.intent or {}).get("resumed_media"))
            paid = estimate.total[1] > 0
            visual = name in {"generate_image", "generate_video"}
            if isinstance(estimate, VoiceEstimate):
                receipt.intent = {**receipt.intent, "tts_characters": estimate.tts_characters}
            fixed_reuse = recovering and not paid and (
                name == "generate_image" or isinstance(estimate, VoiceEstimate) and not estimate.tts_characters
            )
            reexport = False
            if paid and name == "export_video":
                from app.models.tables import CompositionVersion, ExportJob

                previous = await db.scalar(
                    select(Message.intent["media_result"]["status"].astext)
                    .join(ExportJob, ExportJob.receipt_id == Message.id)
                    .join(CompositionVersion, CompositionVersion.id == ExportJob.version_id)
                    .where(ExportJob.project_id == project.id, CompositionVersion.composition_id == composition.id)
                    .order_by(ExportJob.created_at.desc()).limit(1)
                )
                reexport = previous == "quality_blocked"
            if (need.requires_confirmation or reexport) and not fixed_reuse:
                zh = (project.language or "").startswith("zh")
                text = (f"允许这次素材生成吗？最多使用 {need.quote_high} 积分。" if zh else
                        f"Authorize this media generation for up to {need.quote_high} credits?")
                if name == "export_video":
                    text = (f"允许导出这个版本的 MP4 吗？最多使用 {need.quote_high} 积分。" if zh else
                            f"Authorize MP4 export of this version for up to {need.quote_high} credits?")
                if visual:
                    text = _visual_question(params, estimate, zh)
                elif name in KINDS:
                    zh_name, en_name = {"generate_voice": ("旁白", "narration"), "generate_music": ("音乐", "music")}[name]
                    detail = args.model_dump(mode="json", exclude_none=True)
                    if name == "generate_music":
                        raw_label = detail.get("name") or detail.get("prompt") or detail.get("style") or ""
                    else:
                        raw_label = detail.get("prompt") or detail.get("text") or detail.get("style") or ""
                    label = (raw_label[:48] + "…") if len(str(raw_label)) > 48 else str(raw_label)
                    text = (f"允许为「{label}」生成{zh_name}吗？最多使用 {estimate.total[1]} 积分。" if zh else
                            f"Generate {en_name} for “{label}” for up to {estimate.total[1]} credits?")
                receipt.content = text
                receipt.question = {"kind": "question", "question": text, "allow_freeform": visual,
                                    "options": [{"id": "approve", "label": "允许" if zh else "Allow"},
                                                {"id": "decline", "label": "取消" if zh else "Decline"}]}
                if name == "generate_video":
                    receipt.question = {**receipt.question, "reference_images": [
                        {"kind": "image_preview", "project_id": str(project.id), "snapshot_id": ref["snapshot_id"],
                         "digest": ref["digest"], "description": ref["title"]}
                        for shot in params["shots"] for ref in shot["references"]
                    ]}
                receipt.intent = {**receipt.intent, "media_permission": {"quote": quote, "recovery_quote": recovering, **({"params": params} if name in KINDS else {})}}
                await db.commit()
                return receipt
            await _enqueue_media_executions(
                db,
                project=project,
                base_intent=dict(receipt.intent),
                conversation_id=turn.conversation_id,
                turn_id=opening.id,
                is_export=name == "export_video",
                params=params,
                spec=prepared.spec,
                estimate=estimate,
                first_receipt=receipt,
            )
            await db.commit()
        return receipt


async def _sfx_spec(args, version):
    from app.editing.catalog import (
        CUSTOM_GRAPH_RECIPE_ID,
        SOUND_RECIPE_CATALOG,
        build_custom_sound_spec,
        build_sound_spec,
    )
    from app.editing.store import content_of
    from app.models.tables import SourceSnapshot

    recipe_id = args.recipe_id
    custom_graph = args.graph
    explicit_tune = args.tune.model_dump(exclude_none=True) if args.tune else {}
    tune = explicit_tune.copy()
    merged_params = dict(args.params or {})
    seed = args.seed
    if args.base_clip_id:
        if version is None:
            raise ValueError("Select a saved composition before revising an existing SFX clip.")
        content = content_of(version)
        target_clip = next(
            (c for t in content.timeline.tracks for c in t.clips if c.clip_id == args.base_clip_id),
            None,
        )
        if target_clip is None or target_clip.source is None or target_clip.object.kind != "audio":
            raise ValueError("Select an existing sound-effect audio clip to revise.")
        async with AsyncSessionLocal() as db:
            base_snap = await db.get(SourceSnapshot, target_clip.source.snapshot_id)
        origin = ((base_snap.meta or {}).get("origin") or {}) if base_snap else {}
        if origin.get("kind") != "sound_recipe":
            raise ValueError("The selected clip was not synthesized from a sound recipe.")
        if origin.get("recipe_id") == CUSTOM_GRAPH_RECIPE_ID and custom_graph is None and recipe_id is None:
            custom_graph = origin.get("graph")
            tune = {**(origin.get("tune") or {}), **tune}
            if seed is None:
                seed = origin.get("seed")
        else:
            if recipe_id is None and custom_graph is None:
                recipe_id = origin["recipe_id"]
            if recipe_id == origin.get("recipe_id"):
                tune = {**(origin.get("tune") or {}), **tune}
                base_params = dict(origin.get("params") or {})
                base_params.update(merged_params)
                merged_params = base_params
                if seed is None:
                    seed = origin.get("seed")

    if custom_graph is not None:
        if args.target_duration_ms is not None and "length_scale" not in explicit_tune:
            from app.editing.catalog import normalize_custom_sound_graph
            base_ms = normalize_custom_sound_graph(custom_graph)["durationMs"]
            if base_ms > 0:
                tune["length_scale"] = args.target_duration_ms / base_ms
        return build_custom_sound_spec(custom_graph, seed=seed, tune=tune)

    if not recipe_id:
        raise ValueError("Specify a sound recipe_id, freeform graph, or a base_clip_id to revise.")

    if recipe_id not in SOUND_RECIPE_CATALOG:
        raise ValueError(f"Unknown sound recipe: {recipe_id}")
    if args.target_duration_ms is not None and "length_scale" not in explicit_tune:
        from app.editing.catalog import SOUND_ACOUSTICS, normalize_sound_params

        base_ms = normalize_sound_params(recipe_id, merged_params).get("length", SOUND_ACOUSTICS[recipe_id]["duration_ms"])
        tune["length_scale"] = args.target_duration_ms / base_ms
    return build_sound_spec(recipe_id, params=merged_params, seed=seed, tune=tune)


def _sfx_anchor_request(item):
    """Return the normalized (at_seconds, anchor) placement request."""
    return item.at_seconds, item.anchor


_MICRO_VARIATION_PITCHES = (0.0, 0.8, -0.7, 1.2, -1.1)


async def _resolve_sample_slugs(owner_id, slugs: list[str]) -> dict[str, Any]:
    """Look up visible SoundEffect sample rows for candidate slugs."""
    if not slugs:
        return {}
    from app.catalog.search import visible
    from app.models.tables import SoundEffect

    async with AsyncSessionLocal() as db:
        rows = list(
            await db.scalars(
                select(SoundEffect).where(
                    visible(SoundEffect, owner_id),
                    SoundEffect.engine_kind == "sample",
                    SoundEffect.slug.in_(slugs),
                )
            )
        )
    return {row.slug: row for row in rows}


async def _unknown_sfx_error(owner_id, raw_id: str) -> str:
    from app.catalog.search import visible
    from app.editing.catalog import SOUND_RECIPE_CATALOG
    from app.models.tables import SoundEffect

    candidates = set(SOUND_RECIPE_CATALOG)
    candidates.update(f"dsp_{rid}" for rid in SOUND_RECIPE_CATALOG)
    try:
        async with AsyncSessionLocal() as db:
            db_slugs = list(
                await db.scalars(
                    select(SoundEffect.slug).where(
                        visible(SoundEffect, owner_id),
                        SoundEffect.engine_kind == "sample",
                    )
                )
            )
            candidates.update(db_slugs)
    except Exception:  # noqa: BLE001 — suggestion lookup must never hide original error
        pass
    close = difflib.get_close_matches(raw_id, sorted(candidates), n=3, cutoff=0.45)
    hint = f" Did you mean: {', '.join(close)}?" if close else ""
    return f"Unknown sfx_id '{raw_id}'.{hint} Call search_sfx_library first."


async def _existing_timeline_sfx_events(version) -> list[tuple[str, float]]:
    """Return [(sound_key, start_seconds)] for existing audio clips on the timeline."""
    if version is None:
        return []
    from app.editing.store import content_of
    from app.models.tables import SourceSnapshot

    draft = content_of(version)
    rate = draft.settings.timebase
    audio_clips = [
        clip
        for track in draft.timeline.tracks
        if track.kind == "audio"
        for clip in track.clips
        if clip.source is not None and clip.object.kind == "audio"
    ]
    if not audio_clips:
        return []
    snap_ids = list({clip.source.snapshot_id for clip in audio_clips})
    async with AsyncSessionLocal() as db:
        snaps = list(await db.scalars(select(SourceSnapshot).where(SourceSnapshot.id.in_(snap_ids))))
    by_id = {snap.id: snap for snap in snaps}
    events: list[tuple[str, float]] = []
    for clip in audio_clips:
        snap = by_id.get(clip.source.snapshot_id)
        origin = ((snap.meta or {}).get("origin") or {}) if snap else {}
        key = None
        if origin.get("kind") == "sound_recipe" and origin.get("recipe_id"):
            key = f"dsp:{origin['recipe_id']}"
        elif origin.get("kind") == "library_sfx" and origin.get("slug"):
            key = f"sample:{origin['slug']}"
        if key:
            events.append((key, clip.range.start / rate))
    return events


def _resolve_anchor_start_seconds(
    at_seconds: float,
    anchor: str,
    *,
    sync_cue: str,
    peak_offset_ms: float,
    duration_seconds: float,
) -> float:
    effective = anchor
    if effective == "auto":
        effective = "peak" if sync_cue in {"energy_peak", "end_peak"} else "onset"
    if effective == "peak":
        return max(0.0, at_seconds - float(peak_offset_ms or 0.0) / 1000.0)
    if effective == "end":
        return max(0.0, at_seconds - max(0.0, float(duration_seconds or 0.0)))
    return max(0.0, at_seconds)


def _check_sfx_placements(items, version):
    from app.editing.store import content_of
    from app.editing.temporal import timeline_duration
    from app.editing.timing import seconds_to_ticks

    anchors = [_sfx_anchor_request(i) for i in items]
    if not any(at is not None for at, _ in anchors):
        return
    draft = content_of(version)
    end = timeline_duration(draft)
    if end <= 0:
        raise ValueError("The timeline is empty. Place the picture or master audio first, then sync SFX to its cues.")
    for at, anchor in anchors:
        # Peak/end offsets are measured after synthesis. Only absolute onset starts are known now.
        if at is not None and anchor == "onset" and seconds_to_ticks(at, draft.settings.timebase) >= end:
            raise ValueError("at_seconds must fall before the composition end.")


async def _prepare_sfx_batch(owner_id, project_id, items, specs):
    """Resolve each distinct DSP waveform once, preserving the order of clip placements."""
    from app.editing.catalog import sound_spec_digest
    from app.tools.video.sfx_synthesis import synthesize_project_sfx

    dsp_entries = [(i, item, spec) for i, (item, spec) in enumerate(zip(items, specs, strict=True)) if spec is not None]
    keys = [sound_spec_digest(spec) for _, _, spec in dsp_entries]
    unique = {}
    for key, (_, item, spec) in zip(keys, dsp_entries, strict=True):
        unique.setdefault(key, (item, spec))

    async def prepare(item, spec):
        return await synthesize_project_sfx(
            owner_id=owner_id, project_id=project_id, recipe_id=spec["recipe_id"],
            params=spec["params"], graph=spec.get("graph"), seed=spec["seed"],
            **({"tune": spec["tune"]} if item.tune or item.base_clip_id or item.target_duration_ms or spec["seed"] is not None else {}),
        )

    # Keep storage and analysis fanout bounded. Settle started work before propagating a failure.
    resolved = {}
    order = list(unique)
    for i in range(0, len(order), 4):
        group = order[i:i + 4]
        results = await asyncio.gather(*(prepare(*unique[k]) for k in group), return_exceptions=True)
        for key, value in zip(group, results, strict=True):
            if isinstance(value, BaseException):
                raise value
            resolved[key] = value
    outputs: list[dict[str, Any] | None] = [None] * len(items)
    for key, (idx, _, _) in zip(keys, dsp_entries, strict=True):
        outputs[idx] = resolved[key]
    return outputs


async def execute_generate_sfx(turn, args, composition, version):
    from app.chat.editor import InsertAudioArgs, TrackEdit, _remember_labels, _track_item_ops
    from app.chat.editor_recovery import editor_lock_key
    from app.chat.service import TurnStopped
    from app.chat.creative_review import ensure_current_opening
    from app.editing.catalog import DEFAULT_SOUND_SEED, SOUND_RECIPE_CATALOG, sound_spec_digest
    from app.editing.edits import apply_op_in_place
    from app.editing.store import apply_composition_edits, content_of
    from app.editing.temporal import timeline_duration
    from app.editing.timing import seconds_to_ticks, source_ticks_to_output_ticks
    from app.models.tables import SourceSnapshot
    from app.tools.video.library_sfx import freeze_library_sfx
    from app.tools.video.sfx_synthesis import SfxSynthesisError

    call_id = current_call_id()
    if not turn.turn_id or not call_id or turn.project is None:
        raise ValueError("A durable message, project, and native call identity are required.")
    batch = isinstance(args, TrackEdit)
    items = args.items if batch else [args]
    anchors = [_sfx_anchor_request(i) for i in items]
    if version is None and any(at is not None for at, _ in anchors):
        raise ValueError("Select a saved composition before placing effects.")
    identity = uuid5(turn.turn_id, call_id)

    # Identify candidate sample/foley slugs (sfx_id without recipe_id or graph).
    candidate_slugs = [
        item.sfx_id
        for item in items
        if item.sfx_id is not None and item.recipe_id is None and item.graph is None
    ]
    sample_rows = await _resolve_sample_slugs(turn.user_id, list(dict.fromkeys(candidate_slugs)))
    existing_events = await _existing_timeline_sfx_events(version)

    specs: list[dict[str, Any] | None] = []
    sample_targets: list[Any | None] = []
    effective_pitches: list[float] = []
    seen_occurrences: dict[str, int] = {}

    for index, item in enumerate(items):
        is_sample = item.sfx_id is not None and item.recipe_id is None and item.graph is None
        at_val, _ = anchors[index]
        if is_sample:
            row = sample_rows.get(item.sfx_id)
            if row is None:
                msg = await _unknown_sfx_error(turn.user_id, item.sfx_id)
                path = f"items[{index}]." if batch else ""
                raise ValueError(f"{path}{msg}")
            sound_key = f"sample:{row.slug}"
            batch_occ = seen_occurrences.get(sound_key, 0)
            seen_occurrences[sound_key] = batch_occ + 1
            nearby_occ = (
                sum(1 for k, t in existing_events if k == sound_key and abs(t - at_val) <= 3.0)
                if at_val is not None
                else 0
            )
            occ = batch_occ + nearby_occ
            if item.pitch_semitones is not None:
                pitch = float(item.pitch_semitones)
            elif occ > 0:
                pitch = _MICRO_VARIATION_PITCHES[occ % len(_MICRO_VARIATION_PITCHES)]
            else:
                pitch = 0.0
            specs.append(None)
            sample_targets.append(row)
            effective_pitches.append(pitch)
            continue

        # DSP recipe or freeform SoundGraph
        sample_targets.append(None)
        effective_pitches.append(float(item.pitch_semitones or 0.0))
        effective_item = item
        if item.recipe_id is not None and item.seed is None and item.base_clip_id is None:
            sound_key = f"dsp:{item.recipe_id}"
            batch_occ = seen_occurrences.get(sound_key, 0)
            seen_occurrences[sound_key] = batch_occ + 1
            nearby_occ = (
                sum(1 for k, t in existing_events if k == sound_key and abs(t - at_val) <= 3.0)
                if at_val is not None
                else 0
            )
            occ = batch_occ + nearby_occ
            if occ > 0:
                effective_item = item.model_copy(update={"seed": DEFAULT_SOUND_SEED + occ * 137})
        try:
            specs.append(await _sfx_spec(effective_item, version))
        except ValueError as exc:
            path = f"items[{index}]." if batch else ""
            field = "graph." if item.graph is not None else ""
            raise ValueError(f"{path}{field}{exc}") from exc

    placements = []
    for index, (item, spec, sample_row) in enumerate(zip(items, specs, sample_targets, strict=True)):
        at_val, anchor_val = anchors[index]
        if sample_row is not None:
            placements.append({
                "sfx_slug": sample_row.slug,
                "at_seconds": at_val,
                "anchor": anchor_val,
                "gain_db": item.gain_db,
                "pitch_semitones": effective_pitches[index],
                "pan": item.pan,
                "tone": item.tone,
                "loop": item.loop,
                "role": item.role,
            })
        else:
            placements.append({
                "spec_sha256": sound_spec_digest(spec),
                "at_seconds": at_val,
                "anchor": anchor_val,
                "gain_db": item.gain_db,
                "pitch_semitones": effective_pitches[index],
                "pan": item.pan,
                "tone": item.tone,
                "loop": item.loop,
                "role": item.role,
            })
    request = {"items": placements} if batch else placements[0]
    fingerprint = canonical_json_hash({"tool": "insert_sfx", **request})

    def observation(result):
        return ToolObservation(json.dumps(result), ok=result["status"] == "available",
                               version_saved=bool(result.get("placed")), user_error=result.get("error"))

    async def existing_receipt(db, opening):
        if any(edit["request"] == str(identity) for edit in (opening.intent or {}).get("editor_commits", [])):
            raise ValueError("This call already belongs to a different operation.")
        receipt = await db.scalar(select(Message).where(
            Message.turn_id == opening.id, Message.intent["editor_media"].as_string() == str(identity)))
        if receipt is not None and receipt.intent.get("fingerprint") != fingerprint:
            raise ValueError("This call already belongs to different SFX parameters.")
        return receipt

    admission = turn.__dict__.setdefault("_media_admission", asyncio.Lock())
    async with admission:
        await turn.db.execute(select(func.pg_advisory_xact_lock(editor_lock_key(turn.turn_id))))
        async with AsyncSessionLocal() as db:
            opening = await _lock_turn_for_transcript_write(db, turn.turn_id)
            project = await db.scalar(select(Project).join(Conversation, Conversation.project_id == Project.id).where(
                Conversation.id == opening.conversation_id, Conversation.id == turn.conversation_id,
                Conversation.user_id == turn.user_id, Project.id == turn.project.id, Project.user_id == turn.user_id))
            if project is None or opening.role != "user":
                raise ValueError("SFX request is outside the current project.")
            await ensure_current_opening(db, opening, call_identity=identity)
            receipt = await existing_receipt(db, opening)
            if receipt:
                return observation(receipt.intent["media_result"])
            if opening.turn_state != "in_flight":
                raise TurnStopped(str(turn.turn_id))
            activity_id = await db.scalar(select(Message.id).where(
                Message.turn_id == opening.id, Message.intent["frame"]["status"].astext == "active",
                Message.intent["frame"]["call_id"].astext == call_id,
            ).order_by(Message.seq.desc()).limit(1))

    # Replay receipts take priority. Validate the entire batch before any synthesis/upload.
    _check_sfx_placements(items, version)

    failure = None
    try:
        outputs = await _prepare_sfx_batch(turn.user_id, turn.project.id, items, specs)
    except SfxSynthesisError as exc:
        failure = str(exc)

    async with admission:
        async with AsyncSessionLocal() as db:
            opening = await _lock_turn_for_transcript_write(db, turn.turn_id)
            if opening.turn_state != "in_flight":
                raise TurnStopped(str(turn.turn_id))
            await ensure_current_opening(db, opening, call_identity=identity)
            receipt = await existing_receipt(db, opening)
            if receipt:
                return observation(receipt.intent["media_result"])
            receipt = await _create_message(db, turn.conversation_id, "assistant", "", turn_id=opening.id,
                intent={"editor_media": str(identity), "native_call_id": call_id, "fingerprint": fingerprint,
                        "composition_id": str(composition.id) if composition else None,
                        "version_id": str(version.id) if version else None, "tool": "insert_sfx",
                        "operation": "insert_sfx", "activity_id": str(activity_id) if activity_id else None})
            if failure:
                facts = {"status": "failed", "role": "effect", "error": failure}
                receipt.intent = {**receipt.intent, "media_result": facts}
                await db.commit()
                return observation(facts)
            project = await db.get(Project, turn.project.id)
            candidate = content_of(version) if version else None
            sources, results, placed, playback = {}, [], [], []
            verified = {}
            frozen_samples: dict[str, SourceSnapshot] = {}
            for index, (item, spec, sample_row, output) in enumerate(zip(items, specs, sample_targets, outputs, strict=True)):
                at_val, anchor_val = anchors[index]
                pitch_val = effective_pitches[index]
                if sample_row is not None:
                    title = item.label or sample_row.name
                    sync_cue = sample_row.sync_cue or "onset"
                    mix_hint = sample_row.mix_hint or "Permanent CC0 Foley recording; calibrated automatically by four-bus-v2."
                    category = (sample_row.category or "").lower()
                    role = item.role or ("ambience" if (category == "ambience" or item.loop is True) else "foley")
                    loop_flag = item.loop if item.loop is not None else (role == "ambience")
                    if sample_row.slug not in frozen_samples:
                        frozen_samples[sample_row.slug] = await freeze_library_sfx(db, project, sample_row.slug)
                    snap = frozen_samples[sample_row.slug]
                    snap_acoustics = (snap.meta or {}).get("acoustics") or {}
                    peak_ms = float(snap_acoustics.get("peak_offset_ms") or sample_row.peak_offset_ms or 0.0)
                    dur_s = float(snap.duration_ticks or 0) / 90000.0
                    row = {
                        "status": "available",
                        "project_id": str(project.id),
                        "role": role,
                        "snapshot_id": str(snap.id),
                        "digest": snap.digest,
                        "sfx_id": sample_row.slug,
                        "engine_kind": "sample",
                        "duration_seconds": dur_s,
                        "acoustics": snap_acoustics,
                        "sync_cue": sync_cue,
                        "mix_hint": mix_hint,
                        "cache_hit": sample_row.slug in verified,
                        "added_to_composition": False,
                    }
                    verified[sample_row.slug] = True
                    results.append(row)
                    if at_val is None:
                        row.update(placed=False, next_step="Call insert_audio with this snapshot_id for placement.")
                        continue
                    at = _resolve_anchor_start_seconds(
                        at_val, anchor_val, sync_cue=sync_cue, peak_offset_ms=peak_ms, duration_seconds=dur_s
                    )
                    rate = candidate.settings.timebase
                    start = seconds_to_ticks(at, rate)
                    remaining = timeline_duration(candidate) - start
                    if remaining <= 0:
                        raise ValueError("at_seconds must fall before the composition end.")
                    length = source_ticks_to_output_ticks(snap.duration_ticks, rate)
                    gain = float(item.gain_db) if item.gain_db is not None else 0.0
                    insert = InsertAudioArgs(
                        source_id=snap.id,
                        role=role,
                        start_seconds=at,
                        gain_db=gain,
                        loop=loop_flag,
                        pan=item.pan,
                        pitch_semitones=pitch_val,
                        tone=item.tone,
                        duration_seconds=(remaining / rate) if (loop_flag or remaining < length) else None,
                    )
                    ops, _, _ = await _track_item_ops(
                        db, project, candidate, insert,
                        uuid5(identity, str(index)) if batch else identity, sources,
                    )
                    for op in ops:
                        apply_op_in_place(candidate, op, {snap.id: snap.digest})
                    clip = ops[-1].clip
                    row.update(
                        placed=True, added_to_composition=True, clip_id=clip.clip_id,
                        track_id=ops[-1].track_id, start_seconds=clip.range.start / rate,
                        end_seconds=clip.range.end / rate, gain_db=gain,
                        pitch_semitones=pitch_val,
                    )
                    placed.append({**row, "object_id": clip.object.object_id})
                    continue

                recipe = SOUND_RECIPE_CATALOG.get(spec["recipe_id"])
                title = (item.label or "Custom SoundGraph SFX") if recipe is None else recipe["name"]
                sync_cue = "energy_peak" if recipe is None else recipe["sync_cue"]
                mix_hint = "Custom SoundGraph DSP synthesis; calibrated automatically by four-bus-v2." if recipe is None else recipe["mix_hint"]
                category = str((recipe or {}).get("category") or "").lower()
                role = item.role or ("ambience" if (category == "ambience" or item.loop is True) else "sfx")
                loop_flag = item.loop if item.loop is not None else (role == "ambience")
                # Each repeated cue uses the same verified source, but owns its clip and gain.
                key = placements[index]["spec_sha256"]
                repeated = key in verified
                if not repeated:
                    await _record_audio(db, project, receipt, output,
                                        {"recipe_id": spec["recipe_id"], "title": title})
                    verified[key] = (receipt.intent["media_result"], receipt.blocks[0]["items"][0])
                facts_for_source, playable = verified[key]
                row = dict(facts_for_source, sync_cue=sync_cue, mix_hint=mix_hint, role=role)
                if repeated:
                    row["cache_hit"] = True
                results.append(row)
                if at_val is None:
                    playback.append({**playable, "title": title})
                    row.update(placed=False, next_step="Call insert_audio with this snapshot_id for placement.")
                    continue
                peak_ms = float((output.get("acoustics") or {}).get("peak_offset_ms") or 0.0)
                dur_s = float(output.get("duration_seconds") or 0.0)
                at = _resolve_anchor_start_seconds(
                    at_val, anchor_val, sync_cue=sync_cue, peak_offset_ms=peak_ms, duration_seconds=dur_s
                )
                rate = candidate.settings.timebase
                start = seconds_to_ticks(at, rate)
                remaining = timeline_duration(candidate) - start
                if remaining <= 0:
                    raise ValueError("at_seconds must fall before the composition end.")
                snap = await db.get(SourceSnapshot, UUID(row["snapshot_id"]))
                if snap is None or not snap.duration_ticks:
                    raise ValueError("Synthesized audio is unavailable.")
                length = source_ticks_to_output_ticks(snap.duration_ticks, rate)
                gain = float(item.gain_db) if item.gain_db is not None else 0.0
                insert = InsertAudioArgs(
                    source_id=snap.id,
                    role=role,
                    start_seconds=at,
                    gain_db=gain,
                    loop=loop_flag,
                    pan=item.pan,
                    pitch_semitones=pitch_val,
                    tone=item.tone,
                    duration_seconds=(remaining / rate) if (loop_flag or remaining < length) else None,
                )
                ops, _, _ = await _track_item_ops(db, project, candidate, insert,
                                                uuid5(identity, str(index)) if batch else identity, sources)
                for op in ops:
                    apply_op_in_place(candidate, op, {snap.id: snap.digest})
                clip = ops[-1].clip
                row.update(placed=True, added_to_composition=True, clip_id=clip.clip_id,
                           track_id=ops[-1].track_id, start_seconds=clip.range.start / rate,
                           end_seconds=clip.range.end / rate, gain_db=gain,
                           pitch_semitones=pitch_val)
                placed.append({**row, "object_id": clip.object.object_id})
            batch_role = results[0]["role"] if len(results) == 1 else "sfx"
            facts = {"items": results, "status": "available", "role": batch_role, "placed": bool(placed)} if batch else results[0]
            if placed:
                from app.chat.editor import timeline_write_context
                from app.models.schemas import CreativeState

                provenance, state = await timeline_write_context(db, turn, version)
                _, saved, _ = await apply_composition_edits(
                    db, owner_id=turn.user_id, composition_id=composition.id, base_version_id=version.id,
                    base_digest=version.content_digest, request_id=f"sfx_place:{identity}",
                    skill_provenance=provenance, creative_state=CreativeState.model_validate(state) if state else None,
                    content=candidate, commit=False)
                facts.update(composition_id=str(composition.id), version_id=str(saved.id),
                             version=saved.version, content_digest=saved.content_digest)
                # The placement is an edit as well as a media receipt. Commit all three together.
                marker = {
                    "request": saved.request_id, "tool": "insert_sfx", "native_call_id": call_id,
                    "fingerprint": fingerprint, "activity_row": receipt.intent["activity_id"],
                    "composition_id": str(composition.id), "base_version_id": str(version.id),
                    "version_id": str(saved.id), "content_digest": saved.content_digest,
                }
                opening.intent = {
                    **opening.intent, "editor_commits": [*opening.intent.get("editor_commits", []), marker],
                }
            facts["delivered_to_chat"] = bool(playback)
            receipt.blocks = [{"kind": "audio_playback", "project_id": str(project.id), "items": playback}] if playback else []
            receipt.intent = {**receipt.intent, "media_result": facts, "silent_chat_receipt": not playback}
            await db.commit()
    if playback and turn.on_row_append:
        await turn.on_row_append(receipt)
    labels = turn.__dict__.setdefault("_editor_labels", {})
    for row in results:
        for key in ("snapshot_id", "digest", "analysis_digest", "spec_sha256"):
            if value := row.get(key):
                for token in (value, value[:8], value[:12]):
                    labels[token] = ("这份音效", "this sound effect")
    if placed:
        base = {"composition_id": facts["composition_id"], "composition_version_id": facts["version_id"],
                "content_digest": facts["content_digest"]}
        turn._video_presentation_pending = None
        if pin := getattr(turn, "_editor_output_pin", None):
            pin["version_id"] = facts["version_id"]
        turn._video_base_ref = base
        recent = getattr(turn, "_editor_recent", None) or {}
        turn._editor_recent = {
            "clips": {}, **recent, "composition_id": facts["composition_id"], "version_id": facts["version_id"],
            "applied": [*recent.get("applied", [])[-11:], {"tool": "insert_sfx", "version": facts["version"]}],
        }
        turn._inspected_version = facts["version_id"]
        if group := current_group_id():
            ids = {row[key] for row in placed for key in ("clip_id", "object_id")}
            previous = getattr(turn, "_batch_commit", None)
            if previous and previous[0] == group:
                ids.update(previous[2])
            turn._batch_commit = (group, base, ids)
        _remember_labels(turn, placed, facts["version_id"], facts["content_digest"], facts["version"],
                         composition_id=facts["composition_id"])
    return observation(facts)


async def _load_available_image_inputs(fact_items: list[dict[str, Any]]) -> list[Any]:
    available = [
        item
        for item in fact_items
        if item.get("role") == "image" and item.get("status") == "available" and item.get("snapshot_id")
    ]
    if not available:
        return []
    from app.models.tables import SourceSnapshot
    from app.tools.video.visual_assets import visual_asset_result_images

    image_entries = []
    async with AsyncSessionLocal() as db:
        for idx, item in enumerate(available):
            snapshot = await db.get(SourceSnapshot, UUID(item["snapshot_id"]))
            if snapshot is not None:
                scene_id = "editor_image" if len(available) == 1 else f"editor_image_{idx + 1}"
                image_entries.append({
                    "media": {"storage_key": snapshot.storage_key, "digest": item["digest"]},
                    "scene_id": scene_id,
                    "snapshot": {"snapshot_id": str(snapshot.id)},
                })
    if not image_entries:
        return []
    try:
        return await visual_asset_result_images(image_entries)
    except Exception as exc:  # noqa: BLE001 — asset is already persisted; keep observation usable
        logger.warning(
            "visual_asset_preview_load_failed",
            count=len(image_entries),
            error_type=type(exc).__name__,
            error=str(exc),
        )
        return []


def _register_media_labels(turn, fact_items: list[dict[str, Any]]) -> None:
    labels = turn.__dict__.setdefault("_editor_labels", {})
    group_id = current_group_id()
    for item in fact_items:
        if group_id and item.get("snapshot_id") and not item.get("cache_hit"):
            turn.__dict__.setdefault("_generated_in_response", {})[item["snapshot_id"]] = group_id
        for key in (
            "snapshot_id",
            "asset_id",
            "parent_snapshot_id",
            "alignment_id",
            "digest",
            "music_id",
            "analysis_digest",
            "output_id",
        ):
            if value := item.get(key):
                for token in (value, value[:8], value[:12]):
                    labels[token] = ("这份素材", "this media")


async def generate_media(turn, name, args, composition, version, *, statements=()):
    call_id = current_call_id()
    if not turn.turn_id or not call_id:
        raise ValueError("A durable message and native call identity are required.")
    from app.chat.editor_recovery import editor_lock_key

    # SQLAlchemy sessions are single-task. Serialize admission and the question row
    # on this opening, then wait for independent results outside the lock.
    admission = turn.__dict__.setdefault("_media_admission", asyncio.Lock())
    async with admission:
        await turn.db.execute(select(func.pg_advisory_xact_lock(editor_lock_key(turn.turn_id))))
        receipt = await submit_editor_media(turn, name, args, composition, version, call_id, statements=statements)
        if receipt.question and not receipt.answer:
            # The committed question belongs to a separate submission session.
            receipt = await turn.db.get(Message, receipt.id, populate_existing=True)
            turn.outcome = (receipt, turn.settled_pending)
            return ToolObservation("Awaiting authorization.", stop_after_observation=True, awaiting_authorization=True)
    if turn.on_row_append and (receipt.intent.get("export_job") or receipt.intent.get("media_job")) and not receipt.intent.get("media_result"):
        await turn.on_row_append(receipt)

    sibling_ids = [UUID(sid) for sid in (receipt.intent.get("sibling_receipts") or [])]
    if sibling_ids:
        async with AsyncSessionLocal() as sib_db:
            sib_rows = [await sib_db.get(Message, sid) for sid in sibling_ids]
        all_rows = [receipt, *(row for row in sib_rows if row is not None)]
    else:
        all_rows = [receipt]

    settled = list(
        await asyncio.gather(
            *(
                wait_for_media_result(row, on_progress=turn.on_row_append if row.id == receipt.id else None)
                for row in all_rows
            )
        )
    )
    receipt = settled[0]
    if turn.on_row_append:
        for row in settled:
            await turn.on_row_append(row)
    if version is not None:
        batch_commit = getattr(turn, "_batch_commit", None)
        latest_vid = (
            batch_commit[1].get("composition_version_id")
            if batch_commit and isinstance(batch_commit[1], dict) and batch_commit[1].get("composition_version_id")
            else (getattr(turn, "_video_base_ref", None) or {}).get("composition_version_id")
        )
        if not latest_vid or latest_vid == str(version.id):
            turn._inspected_version = str(version.id)

    settled_facts = [dict(row.intent["media_result"]) for row in settled]
    if receipt.intent.get("tool") == "extract_subject":
        for fact in settled_facts:
            if fact.get("status") == "available" and (
                fact.get("kind") == "image" or not fact.get("duration_seconds")
            ):
                fact.setdefault(
                    "usage_note",
                    "Static transparent PNG cutout (use for style frames, props, or brief 1-2s freeze accents only; "
                    "never use a static PNG to stand in for a continuously speaking person — use live video or a windowed video extract_subject instead).",
                )
    _register_media_labels(turn, settled_facts)
    images = await _load_available_image_inputs(settled_facts)

    if len(settled_facts) > 1:
        if receipt.intent.get("tool") == "extract_subject":
            available_items = [f for f in settled_facts if f.get("status") == "available"]
            batch_facts = {
                "status": "available" if available_items else settled_facts[0].get("status", "failed"),
                "role": settled_facts[0].get("role"),
                "items": settled_facts,
                "succeeded_count": len(available_items),
                "failed_count": len(settled_facts) - len(available_items),
                "charged_credits": 0,
                **({"error": settled_facts[0].get("error")} if not available_items and settled_facts[0].get("error") else {}),
            }
            return ToolObservation(
                json.dumps(batch_facts),
                images=images,
                ok=bool(available_items),
                user_error=batch_facts.get("error"),
                provider_outcome_unknown=False,
            )
        available_shots = [f for f in settled_facts if f.get("status") == "available"]
        batch_facts = {
            "status": "available" if available_shots else settled_facts[0].get("status", "failed"),
            "role": settled_facts[0].get("role"),
            "shots": settled_facts,
            "delivered_to_chat": bool(available_shots),
            **({"error": settled_facts[0].get("error")} if not available_shots and settled_facts[0].get("error") else {}),
        }
        return ToolObservation(
            json.dumps(batch_facts),
            images=images,
            ok=bool(available_shots),
            user_error=batch_facts.get("error"),
            provider_outcome_unknown=all(f.get("status") == "provider_unknown" for f in settled_facts),
        )

    facts = settled_facts[0]
    if facts.get("role") == "export":
        turn._editor_export = facts
        if facts.get("status") == "available" and facts.get("output_id"):
            async with AsyncSessionLocal() as delivery_db:
                facts.update(await _attach_output_to_chat(delivery_db, turn, receipt.id))
            if facts.get("delivered_to_chat"):
                facts["next_action"] = "The MP4 is attached and the checklist is complete. Close with a next step grounded in this cut."
    if facts.get("alignment_id"):
        from app.tools.video.alignment_store import wait_for_alignment

        aligned = await wait_for_alignment(owner_id=turn.user_id, alignment_id=UUID(facts["alignment_id"]),
                                           budget_seconds=45)
        payload = aligned.get("payload") or {}
        facts.update(alignment_status=aligned["status"], source_timebase=aligned["source_timebase"],
                     cues=[{k: sentence.get(k) for k in ("text", "start_tick", "end_tick", "status")}
                           for sentence in payload.get("sentences", [])], alignment_error=aligned.get("error"))
        # The playback receipt is shared with the web client. Enrich only this observation copy.
        from app.editing.caption_timing import measured_caption_phrases, measured_narration_cues
        from app.models.tables import SourceSnapshot
        from app.tools.video.narration import snapshot_narration_cues

        async with AsyncSessionLocal() as db:
            snap = await db.get(SourceSnapshot, UUID(facts["snapshot_id"]))
            _, cues = await snapshot_narration_cues(db, snap)
        phrases = []
        if cues and all(c.get("words") for c in cues):
            for cue in measured_narration_cues(cues, facts["duration_seconds"]):
                phrases.extend(measured_caption_phrases(cue))
        # Cover even a long script from first to last word within the model's context budget.
        stride = max(1, (len(phrases) + 47) // 48)
        facts["word_cues"] = []
        for i in range(0, len(phrases), stride):
            group = phrases[i:i + stride]
            facts["word_cues"].append({
                "text": " ".join(p.text for p in group),
                "start_s": round(group[0].time_begin_ms / 1000, 3),
                "end_s": round(group[-1].time_end_ms / 1000, 3),
            })
    if facts.get("status") == "quality_blocked":
        images = await blocked_export_images(facts, turn.project)
    if facts.get("role") == "foreground":
        facts["delivered_to_chat"] = False  # The asset is in the library; the activity reports its status.
    elif facts.get("role") != "export":
        facts["delivered_to_chat"] = facts.get("status") == "available" and facts.get("delivered_to_chat", True)
    else:
        facts.setdefault("delivered_to_chat", False)
    return ToolObservation(json.dumps(facts), images=images, ok=facts["status"] == "available",
                           user_error=facts.get("error"), provider_outcome_unknown=facts["status"] == "provider_unknown")


async def wait_for_media_result(receipt, *, on_progress=None):
    from app.models.tables import MediaJob, Project
    from app.pipeline.media_jobs import (
        GPU_AUDIO_KINDS,
        compute_gpu_queue_progress,
        format_audio_queue_status,
    )

    # No open submission transaction while a worker owns the operation.
    tick = 0
    while not receipt.intent.get("media_result"):
        await asyncio.sleep(0.5)
        tick += 1
        async with AsyncSessionLocal() as db:
            prior_content = receipt.content
            prior_status = (receipt.intent or {}).get("media_status")
            prior_ahead = (receipt.intent or {}).get("queue_ahead")
            receipt = await db.get(Message, receipt.id)
            if receipt is None:
                raise ValueError("Media receipt unavailable.")
            intent = receipt.intent or {}
            next_status = intent.get("media_status")
            next_ahead = intent.get("queue_ahead")
            # Refresh live GPU queue position & ETA every ~2s while queued.
            tool_kind = intent.get("tool")
            job_id_str = intent.get("media_job")
            if (
                not intent.get("media_result")
                and next_status == "queued"
                and tool_kind in GPU_AUDIO_KINDS
                and job_id_str
                and tick % 4 == 0
            ):
                try:
                    job_row = await db.get(MediaJob, UUID(str(job_id_str)))
                    if job_row is not None and job_row.status == "queued":
                        q_meta = await compute_gpu_queue_progress(
                            db,
                            job_id=job_row.id,
                            kind=job_row.kind,
                            request=job_row.request,
                            created_at=job_row.created_at,
                        )
                        new_ahead = int(q_meta["queue_ahead"])
                        new_eta = int(q_meta["estimated_wait_seconds"])
                        if new_ahead != next_ahead:
                            proj = await db.get(Project, job_row.project_id)
                            zh = bool(proj and (proj.language or "").startswith("zh"))
                            receipt.intent = {
                                **intent,
                                "queue_ahead": new_ahead,
                                "queue_position": int(q_meta["queue_position"]),
                                "estimated_wait_seconds": new_eta,
                            }
                            receipt.content = format_audio_queue_status(
                                kind=job_row.kind,
                                ahead=new_ahead,
                                eta_seconds=new_eta,
                                zh=zh,
                                gpu=bool(q_meta["gpu"]),
                            )
                            await db.commit()
                            next_ahead = new_ahead
                except Exception:
                    pass
            if on_progress and not receipt.intent.get("media_result") and (
                receipt.content != prior_content
                or next_status != prior_status
                or next_ahead != prior_ahead
            ):
                await on_progress(receipt)
    return receipt


async def continue_media_turn(db, project, receipt, **hooks):
    """Continue the original user request after an answered quote or a lost API process."""
    from app.chat.editor_recovery import editor_lock_key, report_committed_edits, settle_interrupted_members, settle_media_activity
    from app.chat.service import _plan_turn, _prefers_zh, list_conversation_messages
    from app.metering import bind_conversation_turn, fold_conversation_usage
    from app.models.schemas import ChatRequest
    from app.providers.llm.base import bind_chat_model, bind_media_models, bind_reasoning_effort

    turn_id = receipt.turn_id
    if not await db.scalar(select(func.pg_try_advisory_xact_lock(editor_lock_key(turn_id)))):
        return None
    async with AsyncSessionLocal() as state:
        opening = await state.get(Message, turn_id, with_for_update=True, populate_existing=True)
        if not opening or opening.turn_state != "in_flight":
            return None
        pending = await state.scalar(select(Message.id).where(
            Message.turn_id == turn_id,
            ((Message.intent.has_key("media_job") | Message.intent.has_key("export_job"))
             & ~Message.intent.has_key("media_result")) | (Message.question.isnot(None) & Message.answer.is_(None)),
        ).limit(1))
        if pending:
            return None
        newest = await state.scalar(select(Message.id).where(
            Message.turn_id == turn_id, Message.intent.has_key("editor_media"),
        ).order_by(Message.seq.desc()).limit(1))
        if newest != receipt.id:
            return None
        siblings = list(await state.scalars(select(Message).where(
            Message.turn_id == turn_id, Message.id.in_([receipt.id, *(UUID(item) for item in receipt.intent.get("sibling_receipts", []))]),
            Message.intent.has_key("media_result"),
        ).order_by(Message.seq)))
        for member in siblings:
            await settle_media_activity(state, member)
        if not any(member.id == receipt.id for member in siblings):
            await settle_media_activity(state, receipt)
        await settle_interrupted_members(state, turn_id)
        identity = receipt.intent["editor_media"]
        latest = await state.scalar(select(Message.id).where(
            Message.conversation_id == opening.conversation_id, Message.role == "user",
            Message.turn_state.is_distinct_from("retracted"),
        ).order_by(Message.seq.desc()).limit(1))
        comp_id = receipt.intent.get("composition_id")
        head = await state.scalar(select(Composition.current_version_id).where(
            Composition.id == UUID(comp_id), Composition.owner_id == project.user_id,
            Composition.origin_project_id == project.id,
        )) if comp_id else None
        intent = opening.intent or {}
        # Desktop local/CLI turns require a live WebSocket tunnel in this process;
        # never consume resume attempts or fail an active Desktop turn from an isolated worker.
        chat_model = intent.get("chat_model")
        if isinstance(chat_model, str) and chat_model.startswith(("cli:", "local:")):
            from app.platform.desktop_relay import desktop_relay_hub

            if desktop_relay_hub.get(project.user_id) is None:
                logger.debug(
                    "continue_media_turn_skipped_no_desktop_relay",
                    turn_id=str(turn_id),
                    chat_model=chat_model,
                )
                return None
        # Once a continuation has begun, its own version receipts are authoritative.
        # An interrupted edit with committed writes is reported, never applied a second time.
        exported = receipt.intent["media_result"].get("role") == "export"
        if exported and intent.get("resumed_media") == identity:
            delivered = await state.scalar(select(Message.id).where(
                Message.turn_id == turn_id,
                Message.intent["output_refs"].contains([receipt.intent["media_result"].get("output_id")]),
            ).limit(1))
            if delivered:
                opening.turn_state = "settled"
                await state.commit()
                return None
        completed_export = exported and receipt.intent["media_result"]["status"] == "available" and latest != turn_id
        if ((comp_id and not exported and str(head) != receipt.intent["version_id"])
                or (latest != turn_id and not completed_export) or
                (receipt.intent["media_result"]["status"] not in {"available", "quality_blocked"} and
                 not any(member.intent["media_result"]["status"] == "available" for member in siblings))):
            await report_committed_edits(state, opening)
            available = receipt.intent["media_result"]["status"] == "available"
            if comp_id and str(head) != receipt.intent["version_id"] and available and not intent.get("editor_commits"):
                notice = ("素材已保存。生成期间影片已有新版本，请在当前版本选择插入位置。"
                          if _prefers_zh(opening.content) else
                          "The media is saved. The film changed during generation. Select a position in the current version.")
                await _create_message(state, opening.conversation_id, "assistant", notice, turn_id=turn_id)
            opening.turn_state = "settled" if available and not comp_id else "failed"
            await state.commit()
            return None
        attempts_key = "export_resume_attempts" if exported else "media_resume_attempts"
        attempts = int(intent.get(attempts_key, 0)) if intent.get("resumed_media") == identity else 0
        if attempts >= 3:
            opening.turn_state = "failed"
            await _create_message(state, opening.conversation_id, "assistant",
                "已保存的结果仍可查看，续行已中断。" if _prefers_zh(opening.content)
                else "The saved result is available. Continuation was interrupted.", turn_id=turn_id)
            await state.commit()
            return None
        intent = {**intent, attempts_key: attempts + 1}
        opening.intent = {**intent, "resumed_media": identity}
        await state.commit()
    conversation = await db.get(Conversation, opening.conversation_id)
    if hooks.get("on_loop_event") is None:
        from app.chat.routes import persistent_activity_hooks

        durable, _ = persistent_activity_hooks(db, conversation.id, turn_id)
        hooks.update(durable)
    with (
        bind_conversation_turn(conversation_id=conversation.id, turn_id=turn_id, project_id=project.id) as usage,
        bind_chat_model(intent.get("chat_model"), user_id=project.user_id),
        bind_media_models(intent.get("media_models")),
        bind_reasoning_effort(intent.get("reasoning_effort")),
    ):
        follow_up, _ = await _plan_turn(
            db, project.user_id, conversation, project,
            ChatRequest(project_id=project.id, message=opening.content, mentions=opening.mentions or [],
                        attachments=opening.attachments or []),
            recent=await list_conversation_messages(db, conversation.id), turn_id=turn_id,
            authorized_media=receipt, **hooks,
        )
    await fold_conversation_usage(
        db,
        user_id=project.user_id,
        project_id=project.id,
        accrued=usage.accrued,
        turn_id=turn_id,
        billing_phase="media_resume",
    )
    finished = await _lock_turn_for_transcript_write(db, turn_id, require_in_flight=True)
    from app.chat.service import settle_streamed_prose
    await settle_streamed_prose(db, finished, follow_up)
    pending = await latest_pending_question(db, opening.conversation_id)
    awaiting_quote = pending and pending.turn_id == turn_id and not pending.answer
    finished.turn_state = "in_flight" if awaiting_quote else "settled"
    await db.commit()
    return follow_up
