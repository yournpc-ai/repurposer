"""Project video observations, scoped confirmations and delivery facts."""

import base64
import json
import re
from datetime import UTC, datetime
from typing import TYPE_CHECKING, Any
from uuid import UUID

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


async def video_target_hint(db, project, mentions=()):
    pins = [m for m in mentions or [] if m.type == "output"]
    if pins:
        if len(pins) > 1:
            return {"unavailable": True, "multiple_outputs": True}
        row = await _owned_video_output(db, project, pins[0])
        if row is None or not row.composition_id or not row.composition_version_id:
            return {"unavailable": True}
        return {"output_id": str(row.id), "output_version_id": str(row.composition_version_id), "composition_id": str(row.composition_id), "version_id": str(row.composition_version_id),
                **({"selected_region": pins[0].region.model_dump(mode="json")} if pins[0].region else {})}
    return None


async def video_context_lines(
    db, project, mentions=(), *, skill: SkillReference | None = None,
):
    """Skill, candidate and presentation facts; resources have one fresh assembler."""
    import json

    from sqlalchemy import select

    from app.models.tables import Asset, Conversation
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
        if mention.type == "asset":
            try:
                asset_id = UUID(str(mention.id))
            except ValueError:
                continue  # A staged local file has no server asset id yet.
            asset = await db.scalar(select(Asset).where(Asset.id == asset_id, Asset.user_id == project.user_id))
            if asset is not None:
                lines.append("用户提到的源素材：" + json.dumps({"asset_id": str(asset.id),
                    "type": asset.type.value, "name": asset.title,
                    "processing_status": asset.processing_status.value}, ensure_ascii=False))
            continue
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


async def review_video_seat(
    *,
    turn, args: ReviewVideoArgs,
) -> str | ToolObservation | TerminalRefusal:
    """First-class Independent Director Review for either the current saved draft or a delivered Output."""

    import json

    from sqlalchemy import select

    from app.editing.service import video_version_read
    from app.editing.store import content_of
    from app.models.database import AsyncSessionLocal
    from app.models.schemas import VideoRangeScrubTarget
    from app.models.tables import Composition, CompositionVersion, SourceSnapshot
    from app.tools.video.preview import (
        composition_diagnostics,
        enrich_video_scrub,
        inspect_preview_frames,
        saved_preview_media,
    )
    from app.tools.video.review import (
        ReviewAttemptFailed,
        ReviewError,
        build_draft_review_dossier,
        review_video,
        run_preview_director_review,
    )

    # Mode 1: Draft Independent Director Review (output_id omitted) — primary pre-export review flow.
    if args.output_id is None:
        if args.motion_scene_id is not None:
            return ToolObservation("motion_scene_id applies only when reviewing a delivered output_id.", ok=False)
        async with AsyncSessionLocal() as db:
            ver = (
                await db.scalars(
                    select(CompositionVersion)
                    .join(Composition, Composition.current_version_id == CompositionVersion.id)
                    .where(
                        Composition.origin_project_id == turn.project.id,
                        Composition.owner_id == turn.project.user_id,
                    )
                    .order_by(CompositionVersion.created_at.desc())
                    .limit(1)
                )
            ).one_or_none()
            if ver is None:
                return ToolObservation("No saved composition draft exists yet to review.", ok=False)
            version_id = ver.id
            content = content_of(ver, project_scenes=True)
            used_snapshot_ids = {c.source.snapshot_id for t in content.timeline.tracks for c in t.clips if c.source}
            cached = getattr(turn, "_editor_last_preview_bundle", None) or {}
            use_cached = (
                cached.get("version_id") == str(version_id)
                and not args.at_seconds
                and not args.refresh
                and bool(cached.get("media"))
            )
            if use_cached:
                spec = cached["spec"]
                diagnostics = cached["diagnostics"]
                media = cached["media"]
                sample_seconds = cached.get("sample_seconds")
                visual_mode = str(cached.get("visual_evidence_mode") or "contact_sheet")
            else:
                end_tick = max((c.range.end for t in content.timeline.tracks for c in t.clips), default=0)
                if not end_tick:
                    return ToolObservation("The saved draft has no reviewable clips yet.", ok=False)
                read_base = await video_version_read(db, owner_id=turn.project.user_id, version_id=version_id)
                target = VideoRangeScrubTarget(start_seconds=0, end_seconds=end_tick / content.settings.timebase)
                read = await enrich_video_scrub(db, read_base, owner_id=turn.project.user_id, target=target)
                preview_obj = read["video_preview"]
                if preview_obj.get("status") != "ready":
                    detail = preview_obj.get("detail") or preview_obj.get("reason") or preview_obj.get("status")
                    return ToolObservation(f"Draft is not ready for review: {detail}", ok=False)
                spec = preview_obj["video_spec"]
                bound_ids = list(used_snapshot_ids)
                source_metas: dict = {}
                if bound_ids:
                    snap_rows = (
                        await db.scalars(select(SourceSnapshot).where(SourceSnapshot.id.in_(bound_ids)))
                    ).all()
                    source_metas = {str(s.id): dict(s.meta or {}) for s in snap_rows}
                if args.at_seconds:
                    media, evidence = await inspect_preview_frames(preview_obj, version_id, args.at_seconds)
                else:
                    media, evidence = await saved_preview_media([preview_obj], version_id)
                diagnostics = composition_diagnostics(content, spec, source_metas=source_metas)
                sample_seconds = evidence.get("sample_seconds")
                visual_mode = str(evidence.get("visual_evidence_mode") or "contact_sheet")
                turn._editor_last_preview_bundle = {
                    "version_id": str(version_id),
                    "spec": spec,
                    "diagnostics": diagnostics,
                    "media": media,
                    "sample_seconds": sample_seconds,
                    "visual_evidence_mode": visual_mode,
                }
                # Ensure export_video and subsequent edits share the exact same preview contract.
                prev_last = getattr(turn, "_editor_last_preview", None) or {}
                if prev_last.get("composition_version_id") != str(version_id) or not prev_last.get("version_id"):
                    scope_window = preview_obj["scope"]["source_range_seconds"]
                    turn._editor_last_preview = {
                        "composition_id": str(ver.composition_id),
                        "version_id": str(version_id),
                        "composition_version_id": str(version_id),
                        "content_digest": ver.content_digest,
                        "sheet_sha256": evidence.get("sheet_sha256"),
                        "window_seconds": scope_window,
                        "model_media": [item.type for item in media],
                        "windows": [scope_window],
                    }

            current_req = str(
                getattr(getattr(turn, "request", None), "message", None)
                or getattr(turn, "text", None)
                or ""
            )
            explicit_skill_ref = getattr(turn, "explicit_skill", None) or getattr(turn, "skill", None)
            explicit_skill_name = (
                getattr(explicit_skill_ref, "slug", None)
                or getattr(explicit_skill_ref, "name", None)
                or (explicit_skill_ref if isinstance(explicit_skill_ref, str) else None)
            )
            dossier, source_materials = await build_draft_review_dossier(
                db,
                conversation_id=getattr(turn, "conversation_id", None),
                project_id=turn.project.id,
                owner_id=turn.project.user_id,
                current_request=current_req,
                used_snapshot_ids=used_snapshot_ids,
                explicit_skill=explicit_skill_name,
            )

        history: list[dict] = list(getattr(turn, "_editor_draft_review_history", None) or [])
        review_round = len(history) + 1
        director_report = await run_preview_director_review(
            requirements=dossier,
            spec=spec,
            diagnostics=diagnostics,
            media=media,
            sample_seconds=sample_seconds,
            visual_evidence_mode=visual_mode,
            source_materials=source_materials,
            review_round=review_round,
            previous_review_facts=history or None,
        )
        if director_report is None:
            return ToolObservation("Independent director review could not complete right now.", ok=False)
        history.append({
            "round": review_round,
            "version_id": str(version_id),
            "verdict": director_report.get("verdict"),
            "hard_defects_count": len(director_report.get("hard_defects") or []),
            "summary": director_report.get("summary") or "",
            "raised": [
                (f.get("observed") or "")[:140]
                for f in (
                    (director_report.get("hard_defects") or [])
                    + (director_report.get("director_upgrades") or [])
                )[:5]
            ],
        })
        turn._editor_draft_review_history = history
        payload = {
            "scope": "draft",
            "composition_version_id": str(version_id),
            **director_report,
        }
        return ToolObservation(json.dumps(payload, ensure_ascii=False))

    # Mode 2: Historical Delivered Output Review (explicit output_id provided).
    selected = getattr(turn, "_editor_output_pin", None) or {}
    current_export = getattr(turn, "_editor_export", None) or {}
    if str(args.output_id) != selected.get("output_id") or str(args.output_id) == current_export.get("output_id"):
        return ToolObservation("Review the exact selected Output.", ok=False)
    try:
        async with AsyncSessionLocal() as video_db:
            report = await review_video(video_db, owner_id=turn.project.user_id, project_id=turn.project.id,
                                        opening_id=turn.turn_id, args=args)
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
        .where(Message.conversation_id == conversation_id, Message.role == "user")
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

    try:
        option = await resolve_method(db, owner_id=project.user_id, skill_id=args.skill_id, binding=turn.explicit_skill)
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
        return ToolObservation("Skill is unavailable for this opening.", ok=False)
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
    return ToolObservation(json.dumps({
        "skill_id": option.skill_id, "name": option.name,
        "version": reference.version if isinstance(reference, BuiltInSkillReference) else option.version_number,
        "source": reference.kind, "description": option.description, "instructions": instructions,
        "package_tools_available": isinstance(turn.explicit_skill, ExternalSkillReference) and package is not None,
    }, ensure_ascii=False), context_lifetime="turn", receipt=receipt)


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
        "resources": [
            {
                key: value
                for key, value in resource.items()
                if key not in {"lines", "citable_lines", "views", "selected_target"}
            }
            for resource in facts.get("resources", [])
        ],
        "selected_targets": [
            {
                "snapshot_id": resource.get("snapshot_id"),
                "view_id": (resource.get("selected_target") or {}).get("view_id"),
                "element_id": (resource.get("selected_target") or {}).get("element_id"),
            }
            for resource in facts.get("resources", [])
            if resource.get("selected_target")
        ],
        "source_body": "简要标识见 CURRENT PROJECT EVIDENCE；用 material_targets 取回所选目标的确切事实或媒体",
    }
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
        project_text=_shared_material_summary(facts) if images else None,
    )


async def analyze_brand_seat(*, project: Project, args: Any, user_text: str) -> ToolObservation:
    """Extract with real PNG evidence, then save through one independent short transaction."""
    from app.chat.readiness import (
        brief_with_user_constraints,
        creative_state_for_pending,
        urls_from_text,
    )
    from app.chat.service import merge_brief
    from app.models.database import AsyncSessionLocal
    from app.models.schemas import CreativeState, ProjectBrief, seal_creative_state
    from app.providers.llm.base import LLMError
    from app.tools.video.brand import BrandEvidenceError, analyze_brand

    stored = ProjectBrief.model_validate(project.pending_brief or {})
    current = creative_state_for_pending(stored) or CreativeState()
    source_text = user_text if urls_from_text(user_text) else stored.prompt or user_text
    brief = merge_brief(
        args.brief,
        brief_with_user_constraints(
            user_text, brief_with_user_constraints(source_text, current.brief)
        ),
    )
    try:
        profile, facts = await analyze_brand(
            owner_id=project.user_id,
            project_id=project.id,
            user_text=source_text,
            brief=brief,
        )
    except (BrandEvidenceError, LLMError, ValueError, OSError) as exc:
        return ToolObservation(
            f"Brand analysis failed without saving a BrandProfile: {exc}", ok=False
        )

    async with AsyncSessionLocal() as db:
        current_project = await db.get(Project, project.id, with_for_update=True)
        if current_project is None or current_project.user_id != project.user_id:
            return ToolObservation("Brand analysis could not save: project unavailable", ok=False)
        latest = ProjectBrief.model_validate(current_project.pending_brief or {})
        latest_state = creative_state_for_pending(latest) or CreativeState()
        latest_source_text = (
            user_text if urls_from_text(user_text) else latest.prompt or source_text
        )
        latest_brief = merge_brief(
            args.brief,
            brief_with_user_constraints(
                user_text, brief_with_user_constraints(latest_source_text, latest_state.brief)
            ),
        )
        if not latest.prompt:
            latest.prompt = source_text
        latest.brief = latest_brief
        latest.creative_state = seal_creative_state(latest_state.model_copy(update={
            "brief": latest_brief, "brand_profile": profile, "source_refs": profile.source_refs,
        }))
        current_project.pending_brief = latest.model_dump(mode="json")
        await db.commit()
        committed_brief = current_project.pending_brief
    # Sync the committed value onto the turn-scoped ORM instance without
    # marking it dirty on turn.db; otherwise turn.db's autoflush re-issues an
    # uncommitted UPDATE projects before the editor's inner session locks
    # the same project row, causing a permanent self-deadlock.
    try:
        from sqlalchemy.orm.attributes import set_committed_value

        set_committed_value(project, "pending_brief", committed_brief)
    except Exception:
        project.pending_brief = committed_brief
    return ToolObservation(json.dumps(facts, ensure_ascii=False))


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
    payload = (read.get("payload") or {})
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
        "scope": "结果仅含原速音频及其实际对齐，未创建 CompositionVersion 或视频 Output。",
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
        value = decision["value"]
        if decision["topic_key"] == "target_seconds" and str(value).isdigit():
            value = f"duration: {value} seconds"
        decided_at = utc_time(datetime.fromisoformat(decision["decided_at"]))
        statements.append((decided_at, " ".join(dict.fromkeys(str(part) for part in (
            decision["label"], value, decision["description"]) if part))))
    return [words for _, words in sorted(statements, key=lambda entry: entry[0])]


def asks_for_export(text: str) -> bool:
    if draft_only_request(text) or re.search(
        r"多少|多久|多长|如何|怎样|怎么|\b(?:how (?:much|long|do)|what|which|why|when)\b", text, re.I
    ):
        return False
    return bool(re.search(
        r"导出|交付|(?:成片|mp4).{0,8}(?:发给|发我)|(?:发给我|给我发).{0,8}(?:成片|mp4)|"
        r"新品发布|(?:制作|生成|创作|做)(?:一[条个部支段]|个)?[^。！？\n]{0,20}(?:宣传片|发布片|短片|广告片|演示片|视频|成片)|"
        r"\b(?:export|deliver|send.{0,30}mp4|"
        r"(?:make|create|produce|generate)\s+(?:a|an|the)?\s*(?:[a-z0-9_-]+\s+){0,4}(?:promo|launch|product|marketing|brand)?\s*(?:video|film|commercial|trailer))\b",
        text, re.I,
    ))


async def preceding_delivery(db, conversation_id, opening):
    """Read the delivery on the immediately preceding user turn."""
    from sqlalchemy import select

    if opening is None:
        return None
    prior = select(Message.id).where(
        Message.conversation_id == conversation_id, Message.role == "user",
        Message.seq < opening.seq,
    ).order_by(Message.seq.desc()).limit(1).scalar_subquery()
    receipt = await db.scalar(select(Message.intent).where(
        Message.conversation_id == conversation_id, Message.turn_id == prior,
        Message.intent.has_key("delivered_version"), Message.intent.has_key("output_refs"),
    ).order_by(Message.seq.desc()).limit(1))
    if receipt and receipt["output_refs"]:
        return {**receipt["delivered_version"], "output_id": receipt["output_refs"][0]}
    return None


def approves_review(text: str) -> bool:
    return bool(re.fullmatch(r"(?:好[的啊]?|可以|批准|通过|同意|继续(?:制作)?|按这个(?:方案|稿子)?做|开工|"
                             r"ok(?:ay)?|yes|approved|go ahead|proceed|looks good)(?:[，, ]+(?:继续|开工|做吧|go ahead))?[.!。！]?",
                             text.strip(), re.I))


def is_continuation_utterance(text: str) -> bool:
    cleaned = re.sub(r"[\s！!。.?？,，~～]+", "", (text or "").strip().lower())
    return cleaned in {
        "继续", "继续吧", "继续做", "继续剪", "继续制作", "接着", "接着做", "接着来", "接着剪", "重试", "恢复",
        "continue", "resume", "retry", "goon", "proceed", "keepgoing",
    }


def draft_only_request(text: str) -> bool:
    return bool(re.search(
        r"(?:^\s*(?:取消|算了|cancel|stop)[。.!！]?\s*$|聊聊|只看方案|先讨论|先聊|取消制作|停止制作|先停|先不做|just (?:discuss|talk)|cancel (?:it|production))|"
        r"(?:只(?:要|需|看|出|做)|仅(?:需|要)?)(?:可编辑的?)?(?:初稿|草稿|分镜|预览)|"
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
    if presented is None or presented.conversation_id != conversation_id:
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
