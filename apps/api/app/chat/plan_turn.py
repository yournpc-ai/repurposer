"""Native project editor turn, grounded context assembly and tool execution."""

import json
import math
import re
from dataclasses import replace
from datetime import UTC, datetime
from sys import float_info
from typing import Any
from uuid import UUID, uuid4

import structlog
from fastapi import HTTPException
from pydantic import BaseModel, ConfigDict, Field, ValidationError
from sqlalchemy import or_, select, text
from sqlalchemy.ext.asyncio import AsyncSession

from app.agents.tool_loop import (
    ReadExecuting,
    TerminalRefusal,
    ToolObservation,
)
from app.agents.tool_loop import (
    ToolRejected as LoopToolRejected,  # alias: app.tools.ToolRejected (the
    # chain-adjudication exception, imported below) shadows the loop event's
    # name in this module — the retract seat must match the LOOP's class
)
from app.chat.intent import intent_router
from app.chat.perception import PERCEPTION_TOOLS, run_perception_tool
from app.chat.perception.executes import speaker_form_lines, understanding_digest_lines
from app.chat.service import (
    _ask_content,
    _cannot_do_text,
    _create_message,
    _design_no_progress_text,
    _dock_question,
    _interim_prose_callback,
    _loop_incomplete_text,
    _topic_gate_question,
    _video_capability_text,
    _video_review_failure_text,
    latest_pending_question,
    merge_brief,
)
from app.models.schemas import (
    AnswerPayload,
    AssetStatus,
    AssetType,
    Brief,
    BriefSlot,
    BriefSlotSource,
    ChatMentionNormalizedRect,
    ChatRequest,
    CreativeState,
    MaterialUnderstanding,
    ProjectBrief,
    ResolvePendingQuestionArgs,
    SubmitProposalArgs,
    PlanAskArgs,
    AlignRecordingArgs,
    QuestionPayload,
    QuestionProposal,
    ReviewVideoArgs,
    CompareVideoFramesArgs,
    SkillReference,
    missing_brief_question_items,
    question_group_digest,
    resolve_recommended_id,
)
from app.models.tables import Asset, Composition, CompositionVersion, Message, Persona, Project, User
from app.pipeline.asset_processing import has_any_text_material
from app.pipeline.assets import (
    create_transcript_asset_from_text,
    create_web_page_assets_committed_from_urls,
)
from app.platform.project_context import resolve_default_persona
from app.tools.material_evidence import accessible_asset
from app.platform.user_settings import read_confirmation_prefs

logger = structlog.get_logger()

# The return shape the service layer's callers hold (unchanged):
# (assistant message, started run id, answered task-book question,
# cascade-bailed run ids). The assistant message is None when the turn
# closes without a row (the degrade paths land their own shape).
PlanTurnOutcome = tuple[Message | None, Message | None]


class _RuntimeObject(BaseModel):
    model_config = ConfigDict(extra="forbid")

    version_id: UUID
    content_digest: str = Field(pattern=r"^[a-f0-9]{64}$")
    frame: int = Field(ge=0)
    scene_id: str
    clip_id: str
    object_id: str
    object_kind: str
    bbox: ChatMentionNormalizedRect


class _RuntimeSelection(BaseModel):
    model_config = ConfigDict(extra="forbid")

    runtime_objects: list[_RuntimeObject] = Field(min_length=1)


_MARKDOWN_TABLE_SEP_RE = re.compile(r"^\s*\|?\s*:?-{3,}:?\s*\|", re.MULTILINE)
_APPROVAL_INVITE_RE = re.compile(
    r"(?:"
    r"确认.{0,8}(?:开机|制作|铺轨|开始|动工)"
    r"|回复确认"
    r"|有要调(?:整)?的幕次"
    r"|(?:编排|方案|脚本|节奏|文案).{0,12}(?:OK|ok|可以吗|行吗|如何)"
    r"|拍板(?:确认)?"
    r"|\blooks?\s+(?:good|right)\?"
    r"|\bready\s+to\s+(?:build|produce|start|proceed)\b"
    r"|\breply\b.{0,24}\b(?:go ahead|approve|confirm)\b"
    r")",
    re.IGNORECASE,
)
_PRE_APPROVAL_PRODUCTION_TOOLS = frozenset(
    {"insert_visual", "insert_program", "set_subtitles", "export_video"}
)


def _looks_like_approval_pause(content: str) -> bool:
    """Detect a pre-production Gate 2 storyboard table awaiting user confirmation."""
    text = (content or "").strip()
    if not text or not _MARKDOWN_TABLE_SEP_RE.search(text):
        return False
    return bool(_APPROVAL_INVITE_RE.search(text[-260:]))


def _runtime_scene_starts(spec: dict) -> list[tuple[int, str]]:
    # The mounted scene owns the hit, including overlays spanning a cut.
    # Mirror describeRuntimeScenes: a centered transition switches at its editorial cut.
    if spec.get("scene_cuts"):
        return [(s["start_frame"], s["scene_id"]) for s in spec["scene_cuts"]]
    cuts = {t["to_clip_id"]: t["cut_frame"] for t in spec.get("transitions", [])}
    starts = {}
    clips = [clip for track in spec["tracks"] if track["kind"] == "visual" and track["role"] == "main"
             for clip in track["clips"]]
    main_scenes = {clip["scene_id"] for clip in clips}
    clips.extend(clip for track in spec["tracks"] if track["kind"] == "visual" and track["role"] == "title"
                 for clip in track["clips"] if clip["scene_id"] not in main_scenes)
    for clip in clips:
        if (scene := clip["scene_id"]) and clip["start_frame"] < spec["duration_frames"]:
            start = max(0, cuts.get(clip["clip_id"], clip["start_frame"]))
            starts[scene] = min(start, starts.get(scene, start))
    if 0 not in starts.values():
        scene = "timeline"
        while scene in starts:
            scene += "-"
        starts[scene] = 0
    return sorted((start, scene) for scene, start in starts.items())


async def resolve_runtime_selection(
    db: AsyncSession, project: Project, message: str,
) -> tuple[str, list[dict]]:
    """Split the Workbench wire suffix and resolve hits against the same immutable spec as preview."""
    prose, sep, suffix = message.rpartition("\n\n")
    if not sep or not suffix.startswith('{"runtime_objects"'):
        return message, []
    from app.tools.video.export import fixed_export_spec

    try:
        targets = _RuntimeSelection.model_validate_json(suffix, strict=True).runtime_objects
    except ValidationError as exc:
        raise HTTPException(422, "Invalid preview selection.") from exc

    versions = {target.version_id for target in targets}
    query = (
        select(Composition, CompositionVersion)
        .join(CompositionVersion, CompositionVersion.composition_id == Composition.id)
        .where(Composition.owner_id == project.user_id, Composition.origin_project_id == project.id,
               CompositionVersion.id.in_(versions))
    )
    rows = (await db.execute(query)).all()
    if len(rows) != len(versions):
        raise HTTPException(404, "Preview selection unavailable.")
    compositions = {}
    for comp, version in rows:
        selected = [target for target in targets if target.version_id == version.id]
        if any(target.content_digest != version.content_digest for target in selected):
            raise HTTPException(422, "Preview version digest mismatch.")
        try:
            spec, _ = await fixed_export_spec(db, project, comp, version)
        except ValueError as exc:
            raise HTTPException(422, "Preview version unavailable.") from exc
        if spec is None:
            raise HTTPException(422, "Preview version unavailable.")
        clips = {
            clip["clip_id"]: clip for track in spec["tracks"] if track["kind"] == "visual"
            for clip in track["clips"] if clip["object"]["kind"] != "audio"
        }
        scene_starts = _runtime_scene_starts(spec)
        for target in selected:
            clip = clips.get(target.clip_id)
            scene = next(scene for start, scene in reversed(scene_starts) if start <= target.frame)
            box = target.bbox
            if (box.width > 1 - box.x + float_info.epsilon
                    or box.height > 1 - box.y + float_info.epsilon):
                raise HTTPException(422, "Selection exceeds the preview viewport.")
            if (not clip or scene != target.scene_id or target.frame >= spec["duration_frames"]
                    or not clip["start_frame"] <= target.frame < clip["end_frame"]
                    or clip["object"]["object_id"] != target.object_id
                    or clip["object"]["kind"] != target.object_kind):
                raise HTTPException(422, "Object does not match the selected preview frame.")
        compositions[version.id] = str(comp.id)
    return prose, [
        {**target.model_dump(mode="json"), "composition_id": compositions[target.version_id]}
        for target in targets
    ]


_DOCUMENT_TARGET = re.compile(r"#workbench:(?:document|script)/([^\s)\]]*)", re.I)
_DOCUMENT_REPAIR = (
    "No new script was delivered. Call submit_proposal(document={title, content}, "
    "awaiting_approval=true) with the complete changed script, preserving agreed material. "
    "For a script-only commission keep awaiting_approval=false. "
    "After success reply directly with the returned link. For discussion without edits, "
    "use record_creative_decision with kind=clarify or partial and quote the user, "
    "or reply directly without claiming a delivery or asking for approval."
)


class PlanTurn:
    """Native tool dispatch and conversation facts for one project opening."""

    def __init__(
        self,
        db: AsyncSession,
        user_id: UUID,
        conversation,
        project: Project,
        request: ChatRequest,
        skill: SkillReference | None = None,
        on_phase=None,
        on_activity=None,
        on_candidates=None,
        on_row_append=None,
        turn_id: UUID | None = None,
    ) -> None:
        self.db = db
        self.user_id = user_id
        self.turn_id = turn_id
        self.conversation_id = UUID(str(conversation.id))
        self.project = project
        self.request = request
        self.skill = skill
        self.explicit_skill = skill
        self._skill_package_sessions = {}
        self.skill_creative_contexts = {}
        self.on_phase = on_phase
        # 工作会话里程碑通道 (iter-2 ⑥): the SSE pump's projector feed —
        # called at the exploration door's successes; None = the one-shot
        # path (no stream, no frames).
        self.on_activity = on_activity
        self.on_candidates = on_candidates
        # Retired with the program-markdown publication (2026-10-18 裁决):
        # the design beat no longer lands its own row mid-turn — the
        # presenting model's ONE message carries the board. The param stays
        # for the runner's signature parity (the channel is generic).
        self.on_row_append = on_row_append
        # A saved-version presentation keeps its exact read here;
        # finish stamps the receipt (pending_brief.video_presentation, with
        # the terminal row's id) and attaches the storyboard block to that
        # row — only after the row actually persists. The write door
        # committed on its own session already; this turn's transaction
        # carries only the receipt + the message block.
        self._video_presentation_pending: dict | None = None
        # Per-turn idempotency counter for the video write door's
        # request_id (a repair-loop retry of the SAME call replays; distinct
        # calls mint distinct ids).
        self._video_call_counter: int = 0
        self.document_ids: set[str] = set()
        self.delegated: list[dict] = []
        self.observed_videos: set[UUID] = set()
        self.observed_windows: set[tuple[UUID, tuple[float, ...]]] = set()
        self.reference_windows: dict[UUID, list[tuple[float, float, float]]] = {}
        self.observed_assets: dict[UUID, UUID] = {}
        # Turn state (filled by the assembly below and the executions):
        from app.chat.conversation_context import context_items, working_context
        for entry in context_items(getattr(conversation, "context", None)):
            if entry["turn_id"] != str(turn_id) or not entry["ok"] or not entry.get("media_refs"):
                continue
            name = entry.get("target_tool") or entry["tool"]
            if name == "prepare_video_materials":
                self._remember_prepared_videos(json.loads(entry["text"])["resources"])
            elif name in {"probe_reference_video", "inspect_source_frames"}:
                args = entry.get("executed_arguments") or entry["arguments"]
                if name == "inspect_source_frames":
                    self.observed_windows.add((UUID(args["source_id"]), tuple(sorted(set(args.get("timestamps_seconds") or [])))))
                else:
                    self._remember_reference(json.loads(entry["text"]))
        self.working = working_context(conversation)
        self.text = ""
        self.stored: ProjectBrief | None = None
        self.pending_q: Message | None = None
        self.assets: list[Asset] = []
        self.has_text_material = False
        self.persona: Persona | None = None
        # (execution, credits) — the turn's confirmation prefs (ADR-117 D1),
        # loaded in assemble; default ("auto", "auto") until then.
        self.confirmation: tuple[str, str] = ("auto", "auto")
        self.infer_kwargs: dict[str, Any] = {}
        # Loop state:
        self.material_asset: Asset | None = None
        self.merged_brief: Brief | None = None
        self.settled_pending: Message | None = None
        self._submitted_proposal: dict[str, Any] | None = None
        self.document_ids: set[str] = set()
        self.outcome: PlanTurnOutcome | None = None
        self.saw_rootless_rejection = False
        self.echo_override: str | None = None
        # 建议点选 provenance (ADR-099 §4): this turn's message IS a
        # Latest sanitized checklist steps from update_steps + lightweight eval metadata.
        self._can_refine_steps = False
        self._latest_steps: list[dict[str, str]] | None = None
        self._resumed_from_interrupted = False
        self._last_eval_meta: dict[str, Any] = {}

    # ---- assembly (the retired _plan_turn's pre-call block, verbatim) ------

    def _current_pending(self) -> ProjectBrief | None:
        """Read the latest ProjectBrief after independently committed writes."""
        self.stored = (
            ProjectBrief.model_validate(self.project.pending_brief)
            if isinstance(self.project.pending_brief, dict)
            else None
        )
        return self.stored

    async def assemble(self, recent: list[Message] | None) -> None:
        db, project, request = self.db, self.project, self.request
        text = request.message
        if not text.strip() and request.attachments:
            # Attachment-only turn (files staged in the overlay's input group,
            # sent with no text): the persisted user message stays empty (the
            # chips carry the record), but the inference needs honest words —
            # the files themselves are listed in the Assets context block.
            names = ", ".join(a.name for a in request.attachments)
            text = (
                f"(I just attached new source files: {names}. "
                "No note — treat them as material for what I asked, or ask what "
                "I'd like made from them.)"
            )
        self.text = text

        # Hydrate persisted live checklist steps from the opening row so
        # background worker continuations keep and finalize the same plan.
        if self.turn_id is not None and self._latest_steps is None:
            from app.chat.activity import sanitize_steps
            from app.chat.video_turn_seats import is_continuation_utterance

            opening_row = await db.get(Message, self.turn_id)
            raw_opening_steps = (opening_row.intent or {}).get("steps") if opening_row else None
            hydrated_steps = sanitize_steps(raw_opening_steps)
            if hydrated_steps:
                self._latest_steps = hydrated_steps
            elif recent and is_continuation_utterance(text):
                # If the immediately preceding user turn was interrupted/cancelled with an
                # unfinished roadmap, carry it forward seamlessly instead of reinventing
                # discovery from scratch when the user says "继续" / "continue".
                prev_opening = next(
                    (
                        msg
                        for msg in reversed(recent)
                        if msg.role == "user" and msg.id != self.turn_id
                    ),
                    None,
                )
                if prev_opening is not None:
                    # Also check the settled assistant row of prev_opening in case frozen steps
                    # were stamped there (e.g. no_progress / exhausted turns end turn_state="settled"
                    # with a step marked "stopped" or "failed").
                    prev_settled_msg = next(
                        (
                            msg
                            for msg in reversed(recent)
                            if msg.role == "assistant"
                            and msg.turn_id == prev_opening.id
                            and (msg.intent or {}).get("steps")
                        ),
                        None,
                    )
                    prev_steps = sanitize_steps(
                        (prev_opening.intent or {}).get("steps")
                        or ((prev_settled_msg.intent or {}).get("steps") if prev_settled_msg else None)
                    )
                    has_interrupted_step = bool(
                        prev_steps
                        and any(step["status"] in {"stopped", "failed", "in_progress"} for step in prev_steps)
                    )
                    is_interrupted_turn = prev_opening.turn_state in {"failed", "cancelled"} or has_interrupted_step
                    if is_interrupted_turn and prev_steps and any(step["status"] != "done" for step in prev_steps):
                        resumed: list[dict[str, str]] = []
                        promoted = False
                        for step in prev_steps:
                            st = step["status"]
                            if st == "done":
                                resumed.append({"title": step["title"], "status": "done"})
                            elif not promoted:
                                resumed.append({"title": step["title"], "status": "in_progress"})
                                promoted = True
                            else:
                                resumed.append({"title": step["title"], "status": "pending"})
                        self._resumed_from_interrupted = True
                        self._latest_steps = resumed
                        await self._persist_live_steps(resumed)

        stored = self._current_pending()
        # ADR-052 B2 D2-C2: the accumulated prompt narrative is retired — the
        # brief is the dialog's structured state (code-merged), and this
        # turn's message is judged on its own words. The archive already holds
        # each turn as its own user message; stored.prompt stays the birth
        # prompt, frozen at the first dock (never re-accumulated).

        # 插话支持 (ADR-053 R2): a still-open plain question rides the router's
        # context explicitly (the pending block) — a user-stated proposal for
        # ITS slot is the answer (code settles the row in the absorb below),
        # an unrelated interjection leaves the question open.
        pending_q = await latest_pending_question(db, self.conversation_id)
        if pending_q is not None and (pending_q.question or {}).get("kind") != "question":
            pending_q = None
        self.pending_q = pending_q

        assets = list(
            (
                await db.execute(
                    select(Asset)
                    .where(
                        accessible_asset(project.user_id, project.id, library_ids=request.mentioned_asset_ids),
                        # A captured page has no bytes by design (file_url
                        # stays NULL) yet IS attached material — the film
                        # family's whole input.
                        or_(
                            Asset.file_url.isnot(None),
                            Asset.type == AssetType.WEB_PAGE,
                            Asset.id.in_(request.mentioned_asset_ids),
                        ),
                    )
                    .order_by(Asset.created_at, Asset.id)
                    .execution_options(populate_existing=True)
                )
            )
            .scalars()
            .all()
        )
        self.assets = assets
        # Fresh per-source text and status come from the project projection.
        understanding_lines: list[str] | None = None
        if assets:
            from app.pipeline.understanding import (  # deferred: pipeline weight
                find_reusable_understanding,
            )
            from app.pipeline.step_context import asset_digest

            understanding_digest = asset_digest(assets)
            understanding_row = await find_reusable_understanding(
                db, project, understanding_digest
            )
            if understanding_row is not None:
                try:
                    understanding_lines = understanding_digest_lines(
                        MaterialUnderstanding.model_validate(
                            understanding_row.payload
                        ), assets,
                    ) or None
                except Exception:  # noqa: BLE001 — a stale-shaped row reads as absent
                    understanding_lines = None

        # Readiness gate (I-PFA-07, 2026-09-18): the attached-but-unready fact
        # is CODE-stamped into the context — the router never infers readiness
        # from absent evidence (a missing excerpt/understanding used to be the
        # only signal, so the model faced the unready world alone and could
        # improvise「I can't read it」). Pasted-text material lands ready
        # (transcript at birth), so the predicate rides file assets only.
        processing_count = sum(
            1
            for a in assets
            if a.file_url
            and a.processing_status
            in (AssetStatus.PENDING, AssetStatus.PROCESSING)
        )
        failed_count = sum(
            1
            for a in assets
            if a.file_url and a.processing_status == AssetStatus.FAILED
        )
        material_pending_line: str | None = None
        if processing_count:
            # 服务员话术律 (2026-10-06 用户拍板): the pre-read speech is a
            # WAITER line only — you haven't seen the content, so no
            # proposals, no direction suggestions, no question ride it; the
            # plan talk comes after the read, never before. (The line lands
            # as its own interim_prose segment — tool_loop's iteration-0 seat.)
            material_pending_line = (
                f"开场时有 {processing_count} 个上传文件尚未就绪，当前状态以 project_evidence.assets 为准。若本轮答复取决于文件内容，用 prepare_video_materials 准备所选素材，再根据返回的事实作答。"
                f"调用前只用用户的语言简短说明已收到文件，将先查看，首次查看需要几分钟。尚未看到内容时不提方案、不推荐方向、不提问，读完再讨论方案。"
            )
        elif failed_count:
            material_pending_line = (
                f"开场时有 {failed_count} 个上传文件处理失败，当前状态以 project_evidence.assets 为准。"
            )
        from app.chat.readiness import canonical_url, infer_task_kind, urls_from_text
        if material_pending_line is None and infer_task_kind(text) == "website_promo":
            urls = {canonical_url(url) for url in urls_from_text(text)}
            web_assets = [a for a in assets if a.type == AssetType.WEB_PAGE
                          and canonical_url((a.meta or {}).get("capture_url") or "") in urls]
            if any(asset.processing_status == AssetStatus.FAILED for asset in web_assets):
                material_pending_line = (
                    "开场时所选网站有采集失败，当前状态见 source_readiness。页面尚不能用作可读证据，不要推断品牌方向或询问创意偏好。"
                )
            elif any(asset.processing_status in {AssetStatus.PENDING, AssetStatus.PROCESSING} for asset in web_assets):
                material_pending_line = (
                    "开场时所选网站尚未采集完成，当前状态见 source_readiness。"
                )

        recent_lines: list[str] = []
        from app.chat.video_turn_seats import video_context_lines
        recent_lines.extend(await video_context_lines(
            db, project, request.mentions,
            skill=self.skill,
        ))
        # The presented chain (ADR-043): the panel's current task list when the
        # caller sends one (hand edits ride along), else the stored plan's. The
        # intent router sees it as a JSON chain and re-emits the WHOLE refined chain
        # — panel edits survive because the LLM preserves what the message does
        # not revise (chat revisions always win; the field-level merge machinery
        # died with the slots grammar).
        # The brief the router reads (ADR-052 B2): the stored brief with the
        # material state freshly code-stamped (the router reads it for the root
        # judgment, never proposes it). This turn's own proposal merges in the
        # absorb — LLM proposes, code decides.
        self.has_text_material = await has_any_text_material(db, UUID(str(project.id)))
        brief_in = (stored.brief if stored else Brief()).model_copy(deep=True)
        brief_in.material_state = BriefSlot(
            value=(
                "attached"
                if any(a.file_url for a in assets)
                else "pasted"
                if self.has_text_material
                else "none"
            ),
            source=BriefSlotSource.DEFAULT,
        )
        # Asking strategy ②'s pantry (C2): resolve the turn's persona so the
        # router can source concrete one-word option values from it (explicit
        # pick → the pending plan's → the project mount → the user default —
        # the same precedence resolve_run_persona stamps at start). Without
        # this block the "3 concrete options" rule had no material and
        # questions starved to bare text.
        persona_id = (
            request.persona_id
            or (stored.persona_id if stored else None)
            or project.persona_id
        )
        persona: Persona | None = None
        if persona_id:
            persona = (
                await db.execute(select(Persona).where(Persona.id == persona_id))
            ).scalar_one_or_none()
        if persona is None:
            persona = await resolve_default_persona(db, self.user_id)
        self.persona = persona
        # ADR-117 D1: the turn's confirmation prefs ride the assembled
        # context as a FACT line (the mode-conditional law stays in the
        # static system template — 一法一座, prefix-cache intact). The
        # server-side enforcement reads the SAME two prefs fresh at the
        # dock (resolve_confirmation_need), never this assembly.
        user_row = await db.get(User, self.user_id)
        self.confirmation = read_confirmation_prefs(
            user_row.settings if user_row is not None else None
        )
        self.infer_kwargs = dict(
            message="",
            brief=brief_in,
            persona=persona,
            pending_question=pending_q,
            recent=recent_lines or None,
            understanding_lines=understanding_lines,
            # The footage's speaker form (deterministic, off asset.meta —
            # independent of the understanding row's readiness): the framing
            # direction's evidence seat, so a vertical ask on interview /
            # single-speaker footage never silently defaults to center crop.
            speaker_form_lines=speaker_form_lines(assets) or None,
            material_pending_line=material_pending_line,
            # The sender's surface (2026-09-25 canvas↔chat 联动): "canvas" =
            # the plan's draft graph lives beside the conversation — the
            # review invitation may name that home; None/"chat" = the
            # surface-neutral law stands.
            # ADR-117 D1 — the confirmation-settings fact (the system
            # template's mode-conditional close law reads it).
            confirmation=self.confirmation,
        )

    def _role_pins(self) -> dict[str, str | None]:
        """Preserve previously settled roles when serializing an existing brief."""
        return {
            "source_asset_id": self.stored.source_asset_id if self.stored else None,
            "exemplar_asset_id": self.stored.exemplar_asset_id if self.stored else None,
        }

    # ---- the envelope absorb (once per turn, idempotent) -------------------

    async def _absorb(
        self,
        brief: Brief | None,
        material_text: str | None,
        material_urls: list[str] | None = None,
    ) -> Brief:
        """The turn's envelope absorb — the retired pre-branch block, run at
        the head of every tool execution that carries the seats. Idempotent:
        the material promotion writes at most once per turn, the merge is a
        pure function of the stored brief + THIS call's proposal (the last
        call's merge is what a dock persists), the slot handshake settles the
        pending row once."""
        db = self.db
        # Declared-material promotion (2026-08-05 手测决策): the user explicitly
        # said "this is my transcript/content" — the pasted text becomes a real
        # TRANSCRIPT asset (visible, named). Never inferred from text length.
        if (
            self.material_asset is None
            and material_text
            and material_text.strip()
        ):
            self.material_asset = await create_transcript_asset_from_text(
                db, UUID(str(self.project.id)), self.user_id, material_text.strip()
            )
            self.assets.append(self.material_asset)

        # Declared-URL capture (网页资产化): the router judged the link
        # MATERIAL ("make a film of https://…"), so it becomes a WEB_PAGE
        # asset through the singular creation seat — committed in its own
        # transaction so the capture worker can claim it while this chat
        # turn stays open (the dock-seat storyboard waits for that capture;
        # a flush-only row would deadlock the wait). Idempotent per page:
        # an existing project asset with the same capture_url is reused,
        # never duplicated. CaptureBlocked propagates (the creation seat's
        # SSRF gate).
        if material_urls:
            created_ids = await create_web_page_assets_committed_from_urls(
                UUID(str(self.project.id)), self.user_id, material_urls
            )
            if created_ids:
                born = list(
                    (
                        await db.execute(
                            select(Asset)
                            .where(Asset.id.in_(created_ids))
                            .execution_options(populate_existing=True)
                        )
                    )
                    .scalars()
                    .all()
                )
                born_by_id = {str(a.id): a for a in born}
                for asset_id in created_ids:
                    asset = born_by_id.get(str(asset_id))
                    if asset is not None:
                        self.assets.append(asset)

        # brief (ADR-052 B2): the call's update proposal lands by source
        # precedence, then the material state is code-stamped over it. Every
        # downstream decision — the ask-loop guard, the 出书门槛, the dock
        # write — reads this ONE merged brief (出书决策只看 brief).
        merged_brief = merge_brief(
            brief, self.stored.brief if self.stored else Brief()
        )
        merged_brief.material_state = BriefSlot(
            value=(
                "attached"
                if any(
                    a.file_url or a.type == AssetType.WEB_PAGE for a in self.assets
                )
                else "pasted"
                if self.has_text_material or self.material_asset is not None
                else "none"
            ),
            source=BriefSlotSource.DEFAULT,
        )
        self.merged_brief = merged_brief

        # 插话判定结算 (ADR-053 R2): the router saw the pending question in
        # context; a user-stated proposal for ITS OWN slot is the answer —
        # code settles the row (freeform, the user's stated value) and the
        # enriched brief drives the gates below.
        pending_q = self.pending_q
        if pending_q is not None and not (pending_q.intent or {}).get("media_permission"):
            from app.models.schemas import BRIEF_QUESTION_SLOTS
            p_slot = (pending_q.question or {}).get("slot")
            proposed_slot = (
                getattr(brief, p_slot, None)
                if p_slot in BRIEF_QUESTION_SLOTS and brief is not None
                else None
            )
            if (
                proposed_slot is not None
                and proposed_slot.source == BriefSlotSource.USER_STATED
                and isinstance(proposed_slot.value, str)
                and proposed_slot.value.strip()
            ):
                answer = AnswerPayload(
                    kind="freeform",
                    text=proposed_slot.value.strip(),
                    answered_at=datetime.now(UTC),
                )
                from app.chat.service import settle_creative_reply
                if not await settle_creative_reply(db, pending_q, answer):
                    self.pending_q = None
                    return merged_brief
                await db.flush()
                self.settled_pending = pending_q
                self.pending_q = None
        return merged_brief

    # ---- the loop's execute dispatch ----------------------------------------

    def _steps_for_update(self, raw_steps):
        from app.chat.activity import sanitize_steps

        steps = sanitize_steps(raw_steps)
        previous = self._latest_steps
        if not steps or not previous:
            return steps
        resizing = len(steps) != len(previous)
        if resizing and (not self._can_refine_steps or any(s["status"] == "done" for s in previous[len(steps):])):
            return previous
        for index, (old, new) in enumerate(zip(previous, steps)):
            if old["status"] == "done":
                steps[index] = dict(old)
            elif not resizing:
                new["title"] = old["title"]
        return steps

    def _apply_step_status(self, updates):
        previous = self._latest_steps
        if not previous or not updates:
            return None
        next_steps = [dict(item) for item in previous]
        for patch in updates:
            idx = patch.step - 1
            if 0 <= idx < len(next_steps):
                next_steps[idx]["status"] = patch.status
        return next_steps

    async def execute(self, name: str, params, prose: str) -> str | None | ToolObservation | TerminalRefusal:
        """The LoopExecute seat: validate → (reject: feedback, zero writes) →
        accept: writes + the outcome stashed → None (terminal stop). A
        PERCEPTION call short-circuits the seats above: reads are dispatched
        to the family registry and ride back as a ToolObservation (the loop
        iterates — 终态工具一调即停 covers the terminal tools only)."""
        from app.chat.editor import EDITOR_NAMES, WRITE_TOOLS, execute_editor

        delivered = bool((getattr(self, "_editor_delivery", None) or {}).get("delivered_to_chat"))
        if delivered and name not in {"update_steps", "update_focus"}:
            if name in {"read_conversation_context", "inspect_timeline", "export_video"}:
                return ToolObservation(
                    "The MP4 is already attached to this chat. No further tool calls are needed — write your brief closing reply now.",
                    ok=True,
                )
            return ToolObservation("The MP4 is attached. Close this turn.", ok=False)
        if getattr(self, "_submitted_proposal", None) is not None and name not in {"submit_proposal", "update_steps", "update_focus"}:
            return ToolObservation(
                "The proposal is already submitted. Write your brief user-facing reply directly without calling tools.",
                ok=False,
            )
        confirmation = getattr(self, "video_confirmation", None) or {}
        if not delivered and confirmation.get("action") in {"wait", "stale", "existing_export"} and name != "ask_user":
            return ToolObservation("Report the confirmation status directly in the reply, without calling another tool.", ok=False)
        if getattr(self, "creative_review", None):
            from app.chat.creative_review import production_error, record_decision
            if name in {"render_style_frames", "read_style_frame"}:
                from app.chat.style_frames import execute_style_frame
                return await execute_style_frame(self, params)
            if name == "record_creative_decision":
                try:
                    await record_decision(self, params)
                except ValueError as exc:
                    return ToolObservation(str(exc), ok=False)
                return ToolObservation(self.creative_review.status, persist=False)
            if error := production_error(self, name, params):
                if (name in WRITE_TOOLS or name == "instantiate_template") and self.creative_review.status == "discussion":
                    self._unapproved_edit = True
                if name == "review_video" and not params.output_id and not params.at_seconds:
                    self._draft_review_failed = True
                return ToolObservation(error, ok=False)
        first_write = name in WRITE_TOOLS and not getattr(self, "_timeline_has_clips", False)
        if first_write and self.pending_q is not None:
            return ToolObservation("Resolve the pending creative choices before saving the first version.", ok=False)
        if name == "update_focus":
            focus_text = getattr(params, "focus", None)
            if focus_text:
                await self._persist_live_focus(focus_text)
            return ToolObservation("Focus updated.", ok=True, context_lifetime="call", persist=False)
        if name == "update_steps":
            if delivered and self._latest_steps:
                return ToolObservation("The delivery checklist is complete.", ok=True, persist=False)
            if getattr(self, "creative_review", None) is not None and not self.creative_review.can_make:
                return ToolObservation(
                    "Production is not authorized yet. Do not create a production roadmap before proposal approval; "
                    "use update_focus for pre-approval progress and submit_proposal for the full script.",
                    ok=False,
                    persist=False,
                )
            if getattr(params, "updates", None):
                updated = self._apply_step_status(params.updates)
                if not updated:
                    return ToolObservation("Call update_steps(steps=...) first to establish the roadmap before updating step status.", ok=False, persist=False)
                self._latest_steps = updated
                await self._persist_live_steps(updated)
                return ToolObservation(
                    f"Step progress updated: {json.dumps(updated, ensure_ascii=False)}",
                    ok=True,
                    context_lifetime="turn",
                    persist=False,
                )
            sanitized = self._steps_for_update(params.steps)
            if sanitized:
                if self._latest_steps and len(sanitized) != len(self._latest_steps):
                    self._can_refine_steps = False
                self._latest_steps = sanitized
                await self._persist_live_steps(sanitized)
                return ToolObservation(
                    f"Roadmap set (advance progress later with update_steps(updates=...)): {json.dumps(sanitized, ensure_ascii=False)}",
                    ok=True,
                    context_lifetime="turn",
                    persist=False,
                )
            return ToolObservation("Steps updated.", ok=True, context_lifetime="call", persist=False)
        if name in EDITOR_NAMES:
            return await execute_editor(self, name, params, statements=self.guard_statements)
        if name == "read_conversation_context":
            return await self._conversation_context.read(params)
        if name in PERCEPTION_TOOLS:
            return await run_perception_tool(
                self.db,
                self.project,
                name,
                params,
            )
        disposition = (
            getattr(params, "pending_disposition", "none") if params is not None else "none"
        )
        result = await self._dispatch(name, params, prose)
        if result is None:
            await self._settle_pending_by_disposition(disposition)
        return result

    def _remember_prepared_videos(self, resources):
        for resource in resources:
            evidence = resource.get("model_evidence") or {}
            if evidence.get("mode") != "contact_sheet" or evidence.get("scope") != "full_source":
                continue
            sid = UUID(resource["snapshot_id"])
            self.observed_videos.add(sid)
            if resource.get("asset_id"):
                self.observed_assets[UUID(resource["asset_id"])] = sid

    def _remember_reference(self, report):
        start, end = report["window_seconds"]
        self.reference_windows.setdefault(UUID(report["snapshot_id"]), []).append((start, end, report["duration_seconds"]))

    def observed_source(self, name, params):
        if name == "inspect_source_frames":
            key = (params.source_id, tuple(sorted(set(params.timestamps_seconds or []))))
            if (params.recheck_reason or "").strip():
                return None
            if key in self.observed_windows or (not key[1] and key[0] in self.observed_videos):
                return ToolObservation(
                    f"Already sampled snapshot {key[0]}, source seconds {key[1] or 'overview'}. "
                    "Use the matching receipt and findings. For an unresolved detail specify "
                    "recheck_reason, or request new source seconds.", persist=False,
                )
        if name == "probe_reference_video":
            for start, end, duration in self.reference_windows.get(params.snapshot_id, ()):
                target_end = duration if params.end_seconds is None else params.end_seconds
                if (params.start_seconds, target_end) == (start, end) or (
                    duration <= 60 and start <= params.start_seconds < target_end <= end
                ):
                    return ToolObservation(
                        f"The earlier reference analysis covers source seconds {start:g}–{end:g}. "
                        "Use its measured cuts, ASR and audio timings. For a closer look at composition, "
                        "request a specific timestamp with inspect_source_frames.", persist=False,
                    )
        if name == "prepare_video_materials" and not (
            params.material_urls or params.material_output_ids or params.material_music_ids or params.material_reads
        ):
            assets = params.material_asset_ids or []
            targets = params.material_targets or []
            if ((assets or targets) and all(a in self.observed_assets for a in assets)
                    and all(t.snapshot_id in self.observed_videos and not (t.view_id or t.element_id) for t in targets)):
                return ToolObservation("The selected videos were already prepared and sampled in this turn. Use their earlier snapshots and time-labelled sheets.", persist=False)
        return None

    async def _dispatch(self, name: str, params, prose: str) -> str | None | ToolObservation | TerminalRefusal:
        if name == "probe_reference_video":
            from app.chat.video_turn_seats import probe_reference_seat
            result = await probe_reference_seat(self.db, self.project, params)
            if result.ok:
                self._remember_reference(json.loads(result.text))
            return result
        if name == "freeze_director_ledger":
            from app.chat.video_turn_seats import freeze_director_ledger_seat
            if self.pending_q is not None:
                return ToolObservation("Resolve the open question before freezing the director ledger.", ok=False)
            frozen = await freeze_director_ledger_seat(self, params)
            return frozen
        if name in {"search_stock_media", "import_stock_media"}:
            from app.models.database import AsyncSessionLocal
            from app.tools.video.stock_media import (
                StockMediaError,
                build_stock_contact_sheet,
                import_stock_candidate,
                import_stock_candidates_batch,
                search_stock_candidates,
            )

            preview_images: tuple = ()
            try:
                async with AsyncSessionLocal() as db:
                    if name == "search_stock_media":
                        orientation = getattr(params, "orientation", "any")
                        result = await search_stock_candidates(
                            db, project=self.project, conversation_id=self.conversation_id,
                            query=params.query, media_type=params.media_type,
                            orientation=orientation, turn_id=self.turn_id,
                        )
                        preview_images = await build_stock_contact_sheet(
                            result.get("members") or [],
                            topic=params.query,
                            orientation=orientation,
                        )
                        result = {**result, "members": [
                            {key: value for key, value in member.items() if key != "media_url"}
                            for member in result["members"]
                        ]}
                        if preview_images:
                            result["visual_contact_sheet"] = True
                    elif params.member_indices:
                        result = await import_stock_candidates_batch(
                            db, project=self.project, conversation_id=self.conversation_id,
                            candidate_set_id=params.candidate_set_id,
                            member_indices=params.member_indices, turn_id=self.turn_id,
                        )
                        result = {
                            **result,
                            "imported": [
                                {**item, "origin": {k: v for k, v in item["origin"].items() if k != "media_url"}}
                                for item in result["imported"]
                            ],
                        }
                    else:
                        result = await import_stock_candidate(
                            db, project=self.project, conversation_id=self.conversation_id,
                            candidate_set_id=params.candidate_set_id, member_index=params.member_index, turn_id=self.turn_id,
                        )
                        result = {**result, "origin": {
                            key: value for key, value in result["origin"].items() if key != "media_url"
                        }}
            except StockMediaError as exc:
                return ToolObservation(str(exc), ok=False)
            return ToolObservation(
                json.dumps(result, ensure_ascii=False),
                images=preview_images,
                context_lifetime="project",
            )
        if name == "load_skill":
            from app.chat.video_turn_seats import load_skill_seat
            return await load_skill_seat(self.db, self.project, self, params)
        if name == "load_audio_profiles":
            from app.chat.video_turn_seats import load_audio_profiles_seat
            return await load_audio_profiles_seat(self.db, self.project, params)
        if name in {"list_skill_shots", "read_skill_reference", "read_skill_demo", "get_skill_preview"}:
            from app.chat.video_turn_seats import skill_read_seat
            return await skill_read_seat(
                project=self.project,
                skill=self.skill,
                package_sessions=self._skill_package_sessions,
                name=name,
                args=params,
            )
        if name == "prepare_video_materials":
            from app.chat.video_turn_seats import prepare_video_materials_seat
            observation = await prepare_video_materials_seat(
                project=self.project, args=params, turn_id=self.turn_id, observed_videos=self.observed_videos,
            )
            if observation.ok:
                self._remember_prepared_videos(json.loads(observation.text)["resources"])
            return observation
        if name == "capture_web":
            from app.chat.video_turn_seats import capture_web_seat
            return await capture_web_seat(project=self.project, args=params)
        if name == "compare_video_frames":
            assert isinstance(params, CompareVideoFramesArgs)
            from app.chat.video_turn_seats import compare_video_frames_seat
            return await compare_video_frames_seat(turn=self, args=params)
        if name == "review_video":
            assert isinstance(params, ReviewVideoArgs)
            from app.chat.video_turn_seats import review_video_seat
            return await review_video_seat(turn=self, args=params)
        from app.catalog.search import TOOLS as catalog_tools
        if name in catalog_tools:
            from app.chat.video_turn_seats import catalog_seat
            return await catalog_seat(self.project, name, params)
        if name == "align_recording":
            assert isinstance(params, AlignRecordingArgs)
            from app.chat.video_turn_seats import align_recording_seat
            return await align_recording_seat(
                project=self.project, args=params, mentions=self.request.mentions
            )
        if name == "ask_user":
            assert isinstance(params, PlanAskArgs)
            return await self._ask_user(params, prose)
        if name == "submit_proposal":
            return await self._submit_proposal(params)
        if name == "resolve_pending_question":
            return await self._resolve_pending_question(params)
        return f"unknown tool {name!r}"  # unreachable — the driver gates names

    async def _settle_pending_by_disposition(self, disposition: str) -> None:
        """Settle the pending plain question or decline a pending media authorization
        when the user explicitly pivoted away."""
        pending = self.pending_q
        if pending is None or disposition == "none" or not self.text.strip():
            return
        if (pending.intent or {}).get("media_permission"):
            if disposition != "skip":
                # Paid media/export authorizations must be confirmed via the
                # explicit card action, never auto-approved from free text.
                return
            pending.intent = {**(pending.intent or {}), "media_result": {"status": "declined"}}
            row_id = (pending.intent or {}).get("activity_id")
            if row_id:
                try:
                    act_row = await self.db.get(Message, UUID(str(row_id)))
                except (ValueError, TypeError):
                    act_row = None
                if act_row is not None:
                    frame = (act_row.intent or {}).get("frame") or {}
                    if frame.get("call_state") == "awaiting_authorization":
                        act_row.intent = {
                            **(act_row.intent or {}),
                            "frame": {**frame, "status": "cancelled", "call_state": "cancelled"},
                        }
        answer = AnswerPayload(
            kind="freeform" if disposition == "answer" else "bail",
            text=self.text,
            answered_at=datetime.now(UTC),
        )
        if (pending.intent or {}).get("media_permission"):
            pending.answer = answer.model_dump(mode="json")
        else:
            from app.chat.service import settle_creative_reply
            if not await settle_creative_reply(self.db, pending, answer, cancelled=disposition == "skip"):
                self.pending_q = None
                return
        await self.db.flush()
        self.settled_pending = pending
        self.pending_q = None

    async def _stamp_presentation(self, message) -> None:
        """The presented-message association (2026-10-18 裁决 — LLM 唯一
        呈现): fires from ``finish`` when a design beat this turn is owed
        its presentation and a TERMINAL speech row actually persisted
        (the outcome row / the bare-reply floor). Degrade rows that do not
        present a saved version never stamp it; a no-progress row carrying
        the complete saved storyboard is a presentation row. Version-guarded by
        ``presentation_stamp_update`` (a newer draft owns its own
        presentation); the write rides the turn's one transaction, so a
        failed/cancelled turn never leaves a phantom "presented" mark."""
        await self._stamp_video_presentation(message)
    async def _stamp_video_presentation(self, message) -> None:
        """The video family's presentation association (ADR-145 phase B):
        delegates to the shared seat (video_turn_seats) — the receipt on
        pending_brief.video_presentation + the storyboard block on the
        persisted row that actually presents the saved facts."""
        pending = self._video_presentation_pending
        self._video_presentation_pending = None
        if getattr(self, "_editor_delivery", None):
            return
        from app.chat.video_turn_seats import (  # deferred: same layer
            requested_video_production,
            stamp_video_presentation,
        )

        updated = stamp_video_presentation(
            self.project, message, pending,
            production_requested=bool(pending and pending.get("fresh_design"))
            and requested_video_production(self.text),
        )
        if updated is not None:
            self.stored = updated

    async def _emit_milestone(self, key: str, count: int) -> None:
        """Fire one work-session milestone frame (iter-2 ⑥, N-57) at a door
        success — in-session interleave only, never persisted. No-op on the
        one-shot path."""
        if self.on_activity is not None:
            await self.on_activity(key, count)


    async def _emit_candidates(self, payload: dict) -> None:
        """Candidate Surface 信道: stream over SSE when attached, and always persist
        as a candidates_log message row so music and voice selections resolve reliably
        across JSON, answer-resume, and refresh paths."""
        if self.on_candidates is not None:
            await self.on_candidates(payload)
            return
        from app.chat.service import record_candidates_log
        from app.models.database import AsyncSessionLocal

        ref = (
            f"direct:{self.turn_id or self.conversation_id}:"
            f"{payload.get('candidate_set_id')}:{payload.get('kind') or payload.get('event')}:{payload.get('member_index')}"
        )
        async with AsyncSessionLocal() as db:
            await record_candidates_log(
                db, self.conversation_id, [payload], ref=ref, turn_id=self.turn_id,
            )
            await db.commit()


    async def _hydrate_option_audio(
        self, options: list, *, input_kind: str = "choice", preferred_language: str | None = None
    ) -> tuple[list, str | None]:
        """Enforce audio_ref isolation by input_kind and hydrate TOS preview metadata."""
        refs = [opt.audio_ref for opt in options if getattr(opt, "audio_ref", None) is not None]
        if refs and input_kind not in {"music", "voice"}:
            return (
                [],
                "Do not mix audio_ref into a normal 'choice', 'upload', or 'look' question. "
                "Keep visual/narrative direction separate, and put music or voice audition "
                "in its own dedicated item with input_kind='music' (or input_kind='voice').",
            )
        if input_kind == "music" and any(ref.kind != "music" for ref in refs):
            return (
                [],
                "input_kind='music' only accepts audio_ref with kind='music' "
                "(plus optional non-audio choices such as custom score or no music).",
            )
        if input_kind == "voice" and any(ref.kind != "voice" for ref in refs):
            return (
                [],
                "input_kind='voice' only accepts audio_ref with kind='voice' "
                "(plus optional non-audio choices such as designing a new voice).",
            )
        if not refs:
            return options, None
        from app.models.schemas import OptionAudioPreview
        from app.models.tables import Music, Voice
        from app.providers import storage

        music_ids = {ref.id for ref in refs if ref.kind == "music"}
        voice_ids = {ref.id for ref in refs if ref.kind == "voice"}
        music_by_id: dict[UUID, Music] = {}
        voice_by_id: dict[UUID, Voice] = {}
        if music_ids:
            rows = (
                await self.db.scalars(
                    select(Music).where(
                        Music.id.in_(music_ids),
                        Music.status != "archived",
                        or_(
                            Music.scope == "platform",
                            Music.is_public.is_(True),
                            Music.generated_by_user_id == self.user_id,
                        ),
                    )
                )
            ).all()
            music_by_id = {row.id: row for row in rows}
        if voice_ids:
            rows = (
                await self.db.scalars(
                    select(Voice).where(
                        Voice.id.in_(voice_ids),
                        or_(Voice.scope == "platform", Voice.owner_id == self.user_id),
                    )
                )
            ).all()
            voice_by_id = {row.id: row for row in rows}

        hydrated = []
        for opt in options:
            ref = getattr(opt, "audio_ref", None)
            if ref is None:
                hydrated.append(opt)
                continue
            if ref.kind == "music":
                track = music_by_id.get(ref.id)
                if track is None or not track.file_path:
                    return [], f"audio_ref music {ref.id} is not accessible; call search_music first and pass a valid music_id."
                url = storage.public_url(track.file_path)
                if not url:
                    return [], f"audio_ref music {ref.id} has no playable preview URL."
                meta = track.meta if isinstance(track.meta, dict) else {}
                start_seconds = 0.0
                raw_sections = meta.get("sections")
                if isinstance(raw_sections, list):
                    for section in raw_sections:
                        if not isinstance(section, dict) or section.get("recommended") is not True:
                            continue
                        raw_start = section.get("start_seconds")
                        if (
                            isinstance(raw_start, (int, float))
                            and not isinstance(raw_start, bool)
                            and math.isfinite(float(raw_start))
                            and float(raw_start) >= 0.0
                        ):
                            start_seconds = float(raw_start)
                            break
                raw_peaks = meta.get("waveform_peaks")
                peaks = (
                    [
                        round(max(0.0, min(1.0, float(v))), 4)
                        for v in raw_peaks
                        if isinstance(v, (int, float))
                        and not isinstance(v, bool)
                        and math.isfinite(float(v))
                    ][:72]
                    if isinstance(raw_peaks, list)
                    else []
                )
                title_zh = meta.get("title_zh")
                title = (
                    title_zh
                    if isinstance(title_zh, str) and title_zh.strip()
                    else None
                ) or track.title
                preview = OptionAudioPreview(
                    kind="music",
                    id=str(track.id),
                    url=url,
                    title=title,
                    duration_seconds=track.duration_seconds if isinstance(track.duration_seconds, int) else None,
                    start_seconds=start_seconds,
                    peaks=peaks or None,
                )
                hydrated.append(opt.model_copy(update={"audio": preview}))
            else:
                from app.pipeline.voices import resolve_voice_preview

                voice = voice_by_id.get(ref.id)
                if voice is None:
                    return [], f"audio_ref voice {ref.id} is not accessible; call search_voices first and pass a valid voice_id."
                target_lang = getattr(ref, "language", None) or preferred_language
                key, duration_seconds, peaks = resolve_voice_preview(voice, target_lang)
                if not key:
                    url = None
                elif getattr(voice, "scope", None) == "user":
                    url = await storage.presign_download(key, ttl=3600) or f"/api/v1/voices/{voice.id}/audio"
                else:
                    url = storage.public_url(key)
                if not url:
                    return [], f"audio_ref voice {ref.id} has no playable TOS preview URL."
                preview = OptionAudioPreview(
                    kind="voice",
                    id=str(voice.id),
                    url=url,
                    title=voice.name,
                    duration_seconds=duration_seconds,
                    start_seconds=0.0,
                    peaks=peaks,
                )
                hydrated.append(opt.model_copy(update={"audio": preview}))
        return hydrated, None

    def _hydrate_option_looks(
        self, options: list, *, input_kind: str = "choice"
    ) -> tuple[list, str | None]:
        """Enforce look_ref isolation by input_kind and hydrate curated visual look previews."""
        refs = [opt.look_ref for opt in options if getattr(opt, "look_ref", None) is not None]
        if refs and input_kind != "look":
            return (
                [],
                "Do not mix look_ref into a 'choice', 'upload', 'music', or 'voice' question. "
                "Put visual look cards in their own dedicated item with input_kind='look' "
                "(alongside an equal non-look option for a director-crafted original visual world).",
            )
        if not refs:
            return options, None
        from app.catalog.visual_looks import get_visual_look
        from app.models.schemas import OptionLookPreview

        hydrated = []
        for opt in options:
            ref = getattr(opt, "look_ref", None)
            if ref is None:
                hydrated.append(opt)
                continue
            look = get_visual_look(ref.id)
            if look is None:
                return (
                    [],
                    f"look_ref '{ref.id}' is not a valid curated look_id; "
                    "call search_visual_looks first and pass a valid look_id.",
                )
            preview = OptionLookPreview(
                id=look.look_id,
                title=look.title,
                title_zh=look.title_zh,
                preview_url=look.preview_url,
                preview_aspect=look.preview_aspect,
                medium=look.medium,
                polarity=look.polarity,
                palette_hexes=look.recipe.palette.swatches(),
            )
            hydrated.append(opt.model_copy(update={"look": preview}))
        return hydrated, None

    async def _ask_user(self, params: PlanAskArgs, prose: str) -> str | None:
        """Dock one clarification interaction through the ask_user machinery."""
        if _DOCUMENT_TARGET.search(prose):
            return _DOCUMENT_REPAIR
        if self.delegated:
            for item in params.items or [params]:
                topic = item.slot if item.slot and not item.slot.startswith("item_") else None
                if any(
                    d["question"].strip() == item.question.strip() or d["topic_key"] == topic
                    for d in self.delegated
                ):
                    return (
                        "The user delegated this choice. Continue with your recommendation. "
                        "The complete script still needs review before production."
                    )
        stored = self._current_pending()
        from app.chat.readiness import creative_state_for_pending, creative_state_with_brief

        merged_brief = await self._absorb(
            params.brief, params.material_text, getattr(params, "material_urls", None),
        )
        # Guard against malformed choice/music/voice docks that omit `options` while
        # claiming a recommendation or audition list (prevents empty "Something else..."-only cards).
        targets = params.items if params.items else [params]
        for idx, item in enumerate(targets, start=1):
            if getattr(item, "slot", None) == "asset_role":
                continue
            item_options = getattr(item, "options", None) or []
            item_kind = getattr(item, "input_kind", "choice")
            item_rec = (getattr(item, "recommended_id", None) or "").strip()
            item_label = getattr(item, "slot", None) or f"question_{idx}"
            if item_kind in ("music", "voice", "look") and not item_options:
                ref_hint = (
                    "look_ref={id: '...'} for curated looks, plus an equal non-look option for a director-crafted original visual world"
                    if item_kind == "look"
                    else f"audio_ref={{kind: '{item_kind}', id: '...'}} for library tracks, plus optional non-audio actions like custom score / no music"
                )
                return (
                    f"Question '{item_label}' has input_kind='{item_kind}' but passed empty options=[]. "
                    f"Provide 2–4 concrete option objects in `options` (each with id, label, value, description, "
                    f"and {ref_hint}), then resubmit ask_user."
                )
            if item_rec and not item_options:
                return (
                    f"Question '{item_label}' set recommended_id='{item_rec}' but passed empty options=[]. "
                    f"Provide 2–4 concrete option objects in `options` (each with id, label, value, description) "
                    f"including id='{item_rec}', then resubmit ask_user."
                )
        def _infer_audition_lang(question_text: str) -> str:
            nar_val = getattr(getattr(merged_brief, "narration_language", None), "value", None)
            if isinstance(nar_val, str) and nar_val.strip():
                return nar_val.strip()
            sample = f"{question_text or ''} {self.text or ''}"
            cjk = sum(1 for ch in sample if "\u4e00" <= ch <= "\u9fff")
            return "zh" if cjk >= 2 else "en"

        if params.options:
            hydrated_opts, audio_err = await self._hydrate_option_audio(
                params.options,
                input_kind=params.input_kind,
                preferred_language=_infer_audition_lang(params.question),
            )
            if audio_err:
                return audio_err
            hydrated_opts, look_err = self._hydrate_option_looks(
                hydrated_opts,
                input_kind=params.input_kind,
            )
            if look_err:
                return look_err
            params = params.model_copy(update={"options": hydrated_opts})
        from app.models.schemas import BRIEF_QUESTION_SLOTS
        group_items = []
        group_digest = None
        if params.items:
            user_settled_brief = merged_brief.model_copy(
                update={
                    slot: BriefSlot()
                    for slot in BRIEF_QUESTION_SLOTS
                    if getattr(merged_brief, slot).source != BriefSlotSource.USER_STATED
                }
            )
            try:
                group_items = missing_brief_question_items(params.items, user_settled_brief)
            except ValueError as exc:
                return str(exc)
            if not group_items:
                return "every requested Brief field is already present; do not re-ask it"
            hydrated_group = []
            for item in group_items:
                if item.options:
                    h_opts, audio_err = await self._hydrate_option_audio(
                        item.options,
                        input_kind=item.input_kind,
                        preferred_language=_infer_audition_lang(item.question),
                    )
                    if audio_err:
                        return audio_err
                    h_opts, look_err = self._hydrate_option_looks(
                        h_opts,
                        input_kind=item.input_kind,
                    )
                    if look_err:
                        return look_err
                    item = item.model_copy(update={"options": h_opts})
                hydrated_group.append(item)
            group_items = hydrated_group
            group_digest = question_group_digest(group_items, merged_brief)
        if not params.question.strip():
            return "问题内容不能为空。请提供具体问题，或直接回复用户。"
        # Keep the original question until the user answers or dismisses it.
        if self.pending_q is not None:
            return (
                "当前已有一张待用户确认的问题卡。请直接用用户的语言自然回答用户刚发的消息，"
                "并在结尾温和提醒原待确认事项，不要再发起第二个问题。"
            )
        if group_items:
            merged_brief.asked = list(dict.fromkeys([
                *merged_brief.asked, *(item.slot for item in group_items if item.slot in BRIEF_QUESTION_SLOTS)
            ]))
            params = params.model_copy(update={"slot": None})
        elif params.slot in BRIEF_QUESTION_SLOTS:
            merged_brief.asked = [*merged_brief.asked, params.slot]
        if params.slot == "asset_role":
            # 资产角色消歧 (ADR-078 判词④): the question's options are
            # CODE-BUILT from the project's videos (option id = asset id,
            # label = filename) — the LLM frames the speech, code guarantees
            # the ids resolve at the answer's settle. Fewer than two videos =
            # nothing to disambiguate: reject back into the loop.
            from app.chat.service import _build_role_question

            role_question = _build_role_question(self.text, self.assets)
            if role_question is None:
                return (
                    "fewer than two video files are attached — there is no "
                    "role ambiguity to ask about. Use the attached material."
                )
            params = params.model_copy(
                update={
                    "question": role_question.question,
                    "options": role_question.options,
                    "allow_freeform": role_question.allow_freeform,
                    "default_path": role_question.default_path or params.default_path,
                }
            )

        effective_prose = (prose or "").strip() or (params.framing or "").strip()
        has_dock = bool(params.options or group_items or params.input_kind == "upload")
        if not params.inline and has_dock and not effective_prose:
            if not getattr(self, "_asked_empty_prose_once", False):
                self._asked_empty_prose_once = True
                return (
                    "Your assistant message content outside the tool call was empty, so only the raw "
                    "question title would appear above the card. Write 1–2 concise sentences of findings "
                    "or recommendation in the message text (or pass `framing` inside ask_user) in the user's language."
                )
            effective_prose = params.question.strip()

        from app.editing.service import video_carry_state  # deferred: editing seam
        self.project.pending_brief = ProjectBrief(
            # The birth prompt stays frozen (stored.prompt wins) — the
            # accumulated narrative retired with the brief switch.
            prompt=stored.prompt if stored and stored.prompt else self.text,
            brief=merged_brief,
            creative_state=creative_state_with_brief(
                creative_state_for_pending(stored) or CreativeState(), merged_brief
            ),
            persona_id=(
                self.request.persona_id
                or (stored.persona_id if stored else None)
            ),
            # The versioned storyboard survives an interjection ask verbatim
            # (review hold included — only a proposal dock releases it).
            **video_carry_state(stored),
            **self._role_pins(),
        ).model_dump(mode="json")
        # Framing prose belongs to the reply. The dock title lives in the question payload.
        # 推荐标记 (2026-09-27 一问拍一体化): the shared validation lives in
        # resolve_recommended_id — the asset_role code-built options
        # invalidate any LLM-written id the same way.
        recommended_id = resolve_recommended_id(params.recommended_id, params.options)
        ask = QuestionProposal(
            prose=effective_prose,
            question=params.question,
            input_kind=params.input_kind,
            upload=params.upload,
            options=params.options,
            allow_freeform=params.allow_freeform,
            recommended_id=recommended_id,
            slot=params.slot,
            default_path=params.default_path,
        )
        assistant_message = await _dock_question(
            self.db,
            self.conversation_id,
            _ask_content(ask, has_dock_options=bool(group_items) or params.input_kind == "upload"),
            QuestionPayload(
                kind="question",
                question=params.question,
                input_kind=params.input_kind,
                upload=params.upload,
                options=params.options,
                allow_freeform=params.allow_freeform,
                recommended_id=recommended_id,
                slot=params.slot,
                default_path=params.default_path,
                items=group_items,
                group_digest=group_digest,
            ),
            intent={"ask": ask.model_dump(mode="json"), "inline": params.inline},
        )
        from app.providers.llm.turn_trace import record_mid_run_ask
        assistant_message.turn_id = self.turn_id
        assistant_message.intent = {**assistant_message.intent,
                                    "at_version": (self._video_base_ref or {}).get("composition_version_id")}
        record_mid_run_ask("suspend", assistant_message.id)
        self.outcome = (assistant_message, self.settled_pending)
        return None


    def _document_feedback(self, prose: str) -> str | None:
        error = self._document_error(prose)
        if not error:
            self._missing_document = False
            return None
        if self._submitted_proposal is not None:
            return error
        # Preserve a rejected outline for repair without making it an approval.
        self._missing_document = True
        return error

    def _document_error(self, prose: str) -> str | None:
        from app.chat.video_turn_seats import asks_for_new_video

        targets = _DOCUMENT_TARGET.findall(prose)
        if proposal := self._submitted_proposal:
            if any(t not in self.document_ids and t.lower() not in {"current", "latest"} for t in targets):
                return f"The draft is already submitted. Reply directly using {proposal['document_link']}."
            return None
        if getattr(self, "unpublished_frame", None):
            return (
                "正文和链接不会交付图片。请先调用 submit_proposal，带 document、frame_ids、"
                "review_scope、awaiting_approval=true。独立风格帧用 style 和简短镜头构想，整稿用 script。"
            )
        review = getattr(self, "creative_review", None)
        if review and review.status == "style" and review.basis.style_by == self.turn_id:
            return ("The user approved the visual direction only. Use submit_proposal for the full script now. "
                    "Keep the approved style without resending old frame IDs or starting production.")
        current = (getattr(self, "creative_facts", None) or {}).get("pending")
        pending = current and current["scope"] == "script"
        decision = review and review.decision
        revision = decision and (decision.kind == "revise" or (decision.kind != "approve" and decision.change))
        discussion = decision and decision.kind in {"partial", "clarify"} and not revision
        written_proposal = (
            review and asks_for_new_video(self.text) and review.status == "discussion" and not discussion
            and (getattr(self, "frame_failed", False)
                 or (getattr(self, "_unapproved_edit", False) and not getattr(self, "_editor_recent", None)))
        )
        if (written_proposal or any(t not in self.document_ids for t in targets) or revision
                or (getattr(self, "_missing_document", False) and not discussion)
                or (pending and not discussion and not review.decision and not review.unresolved)):
            return _DOCUMENT_REPAIR
        return None

    def _document_error_for_proposal(self, params: SubmitProposalArgs) -> str | None:
        from app.chat.video_turn_seats import asks_for_new_video

        review = getattr(self, "creative_review", None)
        if getattr(self, "frame_failed", False) and (params.frame_ids or params.review_scope == "style"):
            return "The still failed. Present the complete written script without a frame or style approval."
        if not review and (params.frame_ids or params.evidence_ids or params.review_scope == "style"):
            return "Attach the frames and evidence to this work's document."
        if params.feedback and params.feedback.kind not in {"partial", "revise", "clarify"}:
            return "Use record_creative_decision for an explicit approval."
        if any(_DOCUMENT_TARGET.search(value or "") for value in (
            params.document.content, params.document.title, params.document.subtitle,
        )):
            return "The document itself needs the actual script. Put its link only in the subsequent reply."
        if (review and review.status == "style" and review.basis.style_by == self.turn_id
                and not (params.review_scope == "script" and (params.awaiting_approval or review.basis.limit == "script"))):
            return "Only the visual direction was approved. Submit the full script with the approved style."
        new_video = asks_for_new_video(self.text)
        if params.review_scope == "style":
            if not params.awaiting_approval:
                return "Style review proposals require awaiting_approval=true."
            return None
        if review and review.basis.limit == "script" and params.awaiting_approval:
            return "This is a script-only request. Submit the document without production approval."
        if (review and new_video and not params.awaiting_approval and review.basis.limit != "script"
                and not (review.can_make and getattr(self, "_timeline_has_clips", False)
                         and getattr(self, "_editor_recent", None))):
            return _DOCUMENT_REPAIR
        facts = getattr(self, "creative_facts", None) or {}
        previous = facts.get("pending") or facts.get("revision_source")
        if previous and previous["scope"] == "script":
            decision = params.feedback or review.decision
            revision = decision and (decision.kind == "revise" or (decision.kind != "approve" and decision.change))
            unchanged = "".join(previous["document"]["content"].split()) == "".join(params.document.content.split())
            if unchanged and (revision or not params.frame_ids):
                return "The submitted script is unchanged. " + _DOCUMENT_REPAIR
            if not params.awaiting_approval and review.basis.limit != "script":
                return _DOCUMENT_REPAIR
        return None

    def _defer_prose(self, text, calls):
        if any(c.name == "submit_proposal" for c in calls):
            return True
        if self._submitted_proposal:
            return bool(calls or self._document_error(text))
        if (getattr(self, "_unapproved_edit", False) or getattr(self, "unpublished_frame", None) or getattr(self, "_missing_document", False)
                or getattr(self, "_editor_recent", None) or getattr(self, "_editor_export", None)
                or getattr(self, "_draft_review_failed", False) or getattr(self, "_editor_draft_review_history", None)):
            return True
        if _DOCUMENT_TARGET.search(text or "") or getattr(self, "frame_failed", False):
            return True
        review = self.creative_review
        return bool(review and (review.pending or review.basis.style_by == self.turn_id
                                or (review.decision and review.decision.kind == "revise")))

    async def _resolve_pending_question(self, params: ResolvePendingQuestionArgs) -> ToolObservation:
        await self._settle_pending_by_disposition(params.disposition)
        return ToolObservation(
            json.dumps({"ok": True, "disposition": params.disposition}, ensure_ascii=False),
            context_lifetime="turn", persist=False,
        )

    async def _submit_proposal(self, params: SubmitProposalArgs) -> ToolObservation:
        """Validate once. The next direct reply and this document are published together."""
        from app.chat.creative_review import ensure_current_opening, proposal_material, record_decision

        await self._absorb(None, None, None)
        review = getattr(self, "creative_review", None)
        material = {"frames": [], "evidence": {}}
        try:
            if review:
                if review.status == "ambiguous":
                    raise ValueError("Select a single current work before presenting a proposal.")
                if base := getattr(self, "_video_base_ref", None):
                    if review.composition_id and str(review.composition_id) != base["composition_id"]:
                        raise ValueError("The selected work changed before presentation.")
                    review.composition_id = review.basis.composition_id = UUID(base["composition_id"])
                    review.version_id = UUID(base["composition_version_id"])
                await ensure_current_opening(self.db, await self.db.get(Message, self.turn_id))
                unpublished = getattr(self, "unpublished_frames", None) or (
                    [self.unpublished_frame] if getattr(self, "unpublished_frame", None) else []
                )
                if (
                    unpublished
                    and not params.frame_ids
                    and not getattr(self, "frame_failed", False)
                ):
                    params = params.model_copy(update={"frame_ids": list(unpublished)})
                material = await proposal_material(self.db, self.project, self.turn_id, review, params)
            if error := self._document_error_for_proposal(params):
                raise ValueError(error)
            if review and params.feedback:
                await record_decision(self, params.feedback)
        except ValueError as exc:
            if not (getattr(self, "frame_failed", False) and params.review_scope == "style"):
                self._missing_document = True
            return ToolObservation(str(exc), ok=False, persist=False)
        await self._settle_pending_by_disposition(params.pending_disposition)
        doc_id = f"doc-{uuid4().hex[:10]}"
        doc_title = params.document.title.strip()
        link_title = re.sub(r"[\[\]\r\n]", " ", doc_title).strip() or "📄"
        link = f"[{link_title}](#workbench:document/{doc_id})"
        arc_beats_dump = (
            [b.model_dump(mode="json") for b in params.document.arc_beats]
            if params.document.arc_beats
            else None
        )
        block = {
            "kind": "director_script", "id": doc_id, "title": doc_title,
            "subtitle": (params.document.subtitle or "").strip() or None,
            "content": params.document.content.strip(), "awaiting_approval": params.awaiting_approval,
            **({"arc_beats": arc_beats_dump} if arc_beats_dump else {}),
        }
        self.document_ids.add(doc_id)
        self._submitted_proposal = {
            "doc_id": doc_id, "doc_title": doc_title, "document_link": link,
            "block": block, "params": params, "material": material,
        }
        self.unpublished_frame = None
        self.unpublished_frames = []
        self._missing_document = False
        # Clear any stale production checklist so a proposal turn never stamps
        # unfinished in_progress production steps onto the proposal reply.
        self._latest_steps = None
        project = getattr(self, "project", None)
        await self._persist_live_proposal(
            {
                "project_id": str(project.id) if project else None,
                "work_id": str(review.basis.work_id) if review else None,
                "base_version_id": str(review.version_id) if review and review.version_id else None,
                "block": {
                    **block,
                    "review_scope": params.review_scope,
                    **({"frames": material["frames"]} if material["frames"] else {}),
                },
                "frames": material["frames"],
            }
        )
        receipt = {
            "ok": True, "document_id": doc_id, "document_link": link,
            "awaiting_approval": params.awaiting_approval, "review_scope": params.review_scope,
            "frame_count": len(material["frames"]),
        }
        if material["frames"]:
            receipt["frame_ids"] = [f["snapshot_id"] for f in material["frames"]]
        if arc_beats_dump:
            try:
                from app.editing.affective_analysis import diagnose_blueprint_beats

                receipt["blueprint_diagnostics"] = diagnose_blueprint_beats(arc_beats_dump)
            except Exception:
                pass
        return ToolObservation(json.dumps(receipt, ensure_ascii=False), context_lifetime="turn", persist=False)

    def _proposal_reply(self, prose: str, end: bool = True) -> str:
        """Resolve link aliases before streaming and signing the presentation."""
        from app.chat.service import _prefers_zh

        proposal = self._submitted_proposal
        href = f"#workbench:document/{proposal['doc_id']}"
        link = proposal["document_link"]
        if not prose.strip() or (not end and self._document_error(prose)):
            return ""
        prose = prose.strip()
        text = re.sub(r"#workbench:(?:document|script)/(?:current|latest)(?=[\s)\]]|$)", href, prose, flags=re.I)
        text = text.replace(f"[稿名]({href})", link)
        if not re.search(r"\[[^\]\n]+\]\(" + re.escape(href) + r"\)", text):
            if not end:
                # Keep incomplete Markdown private until we know it targets this submission.
                return ""
            text = text.replace(href, "").strip()
            lead = f"完整方案已整理好：{link}" if _prefers_zh(self.text) else f"Here’s the full script: {link}"
            text = f"{text}\n\n{lead}"
        if end and getattr(self, "frame_failed", False) and not proposal["params"].frame_ids:
            note = ("本次试画未成功，随稿没有附图，请按文字判断。"
                    if _prefers_zh(self.text) else "The still could not be rendered. This draft is text only.")
            text = f"{text}\n\n{note}"
        return text

    async def _persist_live_proposal(self, live_proposal: dict[str, Any]) -> None:
        """Persist validated proposal metadata on the opening row right after submit_proposal
        so SSE streams the director script and style frames BEFORE the closing reply starts
        typewriting (eliminating mid-paragraph CoverFlow pop-in)."""
        turn_id = getattr(self, "turn_id", None)
        if turn_id is None:
            return
        try:
            from app.models.database import AsyncSessionLocal

            async with AsyncSessionLocal() as prop_db:
                await prop_db.execute(text("SET LOCAL lock_timeout = '3s'"))
                opening = (
                    await prop_db.execute(
                        select(Message)
                        .where(Message.id == self.turn_id)
                        .with_for_update()
                    )
                ).scalar_one_or_none()
                if (
                    opening is None
                    or opening.turn_state != "in_flight"
                    or bool((opening.intent or {}).get("stop_requested_at"))
                ):
                    return
                opening_intent = dict(opening.intent or {})
                from app.chat.service import alloc_message_seq
                opening_intent["revision_seq"] = await alloc_message_seq(opening.conversation_id, prop_db)
                opening_intent["live_proposal"] = live_proposal
                opening_intent.pop("steps", None)
                opening.intent = opening_intent
                await prop_db.commit()
            if self.on_row_append:
                await self.on_row_append(opening)
        except Exception:
            logger.warning("plan_turn_persist_live_proposal_failed", turn_id=str(self.turn_id), exc_info=True)

    async def _persist_live_steps(self, steps: list[dict[str, str]]) -> None:
        """Persist mid-turn checklist updates on an independent short transaction so refreshes keep live progress."""
        if self.turn_id is None or not steps:
            return
        try:
            from app.models.database import AsyncSessionLocal

            async with AsyncSessionLocal() as steps_db:
                await steps_db.execute(text("SET LOCAL lock_timeout = '3s'"))
                opening = (
                    await steps_db.execute(
                        select(Message)
                        .where(Message.id == self.turn_id)
                        .with_for_update()
                    )
                ).scalar_one_or_none()
                if (
                    opening is None
                    or opening.turn_state in {"cancelled", "retracted"}
                    or bool((opening.intent or {}).get("stop_requested_at"))
                ):
                    return
                opening_intent = dict(opening.intent or {})
                from app.chat.service import alloc_message_seq
                opening_intent["revision_seq"] = await alloc_message_seq(opening.conversation_id, steps_db)
                opening_intent["steps"] = steps
                opening.intent = opening_intent
                await steps_db.commit()
            if self.on_row_append:
                await self.on_row_append(opening)
        except Exception:
            logger.warning("plan_turn_persist_live_steps_failed", turn_id=str(self.turn_id), exc_info=True)

    async def _persist_live_focus(self, raw_focus: str) -> None:
        """Persist sanitized live focus label on the opening row so SSE and refreshes share it."""
        from app.chat.activity import sanitize_focus_text

        clean = sanitize_focus_text(raw_focus)
        if self.turn_id is None or not clean:
            return
        try:
            from app.models.database import AsyncSessionLocal

            async with AsyncSessionLocal() as focus_db:
                await focus_db.execute(text("SET LOCAL lock_timeout = '3s'"))
                opening = (
                    await focus_db.execute(
                        select(Message)
                        .where(Message.id == self.turn_id)
                        .with_for_update()
                    )
                ).scalar_one_or_none()
                if (
                    opening is None
                    or opening.turn_state in {"cancelled", "retracted"}
                    or bool((opening.intent or {}).get("stop_requested_at"))
                ):
                    return
                opening_intent = dict(opening.intent or {})
                from app.chat.service import alloc_message_seq

                opening_intent["revision_seq"] = await alloc_message_seq(opening.conversation_id, focus_db)
                opening_intent["focus"] = clean
                opening_intent["focus_seq"] = opening_intent["revision_seq"]
                opening.intent = opening_intent
                await focus_db.commit()
            if self.on_row_append:
                await self.on_row_append(opening)
        except Exception:
            logger.warning("plan_turn_persist_live_focus_failed", turn_id=str(self.turn_id), exc_info=True)

    async def _stamp_final_steps_on_opening(self, steps: list[dict[str, str]]) -> None:
        """Persist settled checklist onto the opening row within the outer turn transaction.

        Must reuse ``self.db`` (never open a second session) because degrade paths
        may already hold a row lock on the opening message in ``self.db``.
        """
        if self.turn_id is None or not steps:
            return
        opening = (
            await self.db.execute(
                select(Message)
                .where(Message.id == self.turn_id)
                .with_for_update(key_share=True)
                .execution_options(populate_existing=True)
            )
        ).scalar_one_or_none()
        if (
            opening is None
            or opening.turn_state in {"cancelled", "retracted"}
            or bool((opening.intent or {}).get("stop_requested_at"))
        ):
            return
        opening_intent = dict(opening.intent or {})
        opening_intent["steps"] = steps
        opening.intent = opening_intent
        await self.db.flush()

    async def _stamp_turn_metadata(self, message: Message | None, *, completed: bool) -> None:
        """Stamp finalized steps, turn_prose boundary, and eval_meta onto the settled assistant row."""
        if message is None or message.role != "assistant":
            return
        from app.chat.activity import finalize_steps
        from app.chat.editor_recovery import attach_workbench_link

        completed = await attach_workbench_link(self, message, completed=completed)
        intent = dict(message.intent or {})
        if (
            (message.content or "").strip()
            and intent.get("type") != "interim_prose"
            and message.question is None
        ):
            intent["turn_prose"] = True
        review_pause = bool(intent.get("review_pause"))
        paused = bool(message.question) or (review_pause and any(step["status"] == "pending" for step in self._latest_steps or []))
        final_steps = finalize_steps(
            self._latest_steps,
            completed=completed and not paused,
            stopped=(not completed and not paused),
        )
        if final_steps:
            intent["steps"] = final_steps
            if not paused:
                await self._stamp_final_steps_on_opening(final_steps)
        eval_meta = dict(self._last_eval_meta)
        base_ref = getattr(self, "_video_base_ref", None) or {}
        pending_pres = self._video_presentation_pending or {}
        comp_id = (
            pending_pres.get("composition_id")
            or base_ref.get("composition_id")
            or eval_meta.get("composition_id")
        )
        ver_id = (
            pending_pres.get("composition_version_id")
            or base_ref.get("composition_version_id")
            or eval_meta.get("composition_version_id")
        )
        if comp_id:
            eval_meta["composition_id"] = str(comp_id)
        if ver_id:
            eval_meta["composition_version_id"] = str(ver_id)
        if self.skill is not None and "skill_reference" not in eval_meta:
            eval_meta["skill_reference"] = (
                self.skill.model_dump(mode="json")
                if hasattr(self.skill, "model_dump")
                else self.skill
            )
        if eval_meta:
            intent["eval_meta"] = eval_meta
        run_id = getattr(self, "run_id", None)
        if run_id:
            intent["run_id"] = run_id
        if intent != (message.intent or {}):
            message.intent = intent

    # ---- the outcome mapping -------------------------------------------------

    async def finish(self, result) -> PlanTurnOutcome:
        """LoopResult → the caller's 4-tuple. An accepted execution stashed
        its outcome already; the bare reply and the exhaustion degrade land
        here (an honest degrade, never a fabricated success)."""
        normal_completion = (
            not result.exhausted and result.ended_by is None and result.no_progress_tool is None
        )
        self._last_eval_meta.update(model_iterations=result.iterations, loop_exhausted=result.exhausted,
                                    no_progress_tool=result.no_progress_tool)
        if self.outcome is not None:
            # 呈现关联 (2026-10-18 裁决): a design beat this turn owes its
            # presentation — the TERMINAL row IS the presentation message;
            # stamp its provenance now that the row persisted.
            await self._stamp_presentation(self.outcome[0])
            await self._stamp_turn_metadata(self.outcome[0], completed=normal_completion)
            return self.outcome
        if normal_completion and self._submitted_proposal is not None and result.prose.strip():
            from app.chat.creative_review import present

            proposal = self._submitted_proposal
            params = proposal["params"]
            message = await _create_message(
                self.db, self.conversation_id, "assistant", self._proposal_reply(result.prose.strip()),
                intent={"review_pause": True} if params.awaiting_approval else None,
                blocks=[proposal["block"]],
            )
            if review := getattr(self, "creative_review", None):
                present(review, message, params, proposal["material"])
            await self._stamp_presentation(message)
            await self._stamp_turn_metadata(message, completed=True)
            return message, self.settled_pending
        if self._submitted_proposal or getattr(self, "unpublished_frame", None) or getattr(self, "_missing_document", False):
            from app.chat.service import _prefers_zh

            text = ("这次未能交付新的完整编导稿。已有稿件不会被替换，这次没有新版需要你确认。"
                    if _prefers_zh(self.text) else
                    "I couldn’t deliver a new script. Earlier drafts remain available. No new draft is awaiting approval.")
            if getattr(self, "unpublished_frame", None):
                text = ("这次没能把新画面附上。可以继续讨论构图，或再试一次。"
                        if _prefers_zh(self.text) else
                        "I couldn't attach the new frame. We can discuss the composition or try again.")
            message = await _create_message(self.db, self.conversation_id, "assistant", text, turn_id=self.turn_id)
            if review := self.creative_review:
                if review.pending and (review.pending.scope == "script" or getattr(self, "unpublished_frame", None)):
                    review.revision_source, review.pending = review.pending, None
                    review.status = "discussion"
                    review.stamp(message)
            await self._stamp_turn_metadata(message, completed=False)
            return message, self.settled_pending
        if getattr(self, "_editor_delivery", None) and (not normal_completion or not result.prose.strip()):
            message = await _create_message(
                self.db, self.conversation_id, "assistant",
                _design_no_progress_text(self.text, version_saved=True, delivered=True), turn_id=self.turn_id,
            )
            await self._stamp_turn_metadata(message, completed=True)
            return message, self.settled_pending
        if self.turn_id and (result.no_progress_tool or result.exhausted or result.ended_by):
            from app.chat.editor_recovery import compose_graceful_partial_reply
            from app.chat.service import _lock_turn_for_transcript_write, _prefers_zh

            # Edits committed on separate sessions. Read the fresh opening under
            # the same fence as the final reply, including any concurrent Stop.
            opening = await _lock_turn_for_transcript_write(self.db, self.turn_id)
            zh = _prefers_zh(opening.content)
            if result.no_progress_tool:
                reason = "后续微调暂时无法自动继续，我已保留当前草稿。" if zh else "The follow-up tweak couldn’t complete automatically, so I kept your saved draft intact."
            elif result.ended_by:
                kind = (result.refusal_facts or {}).get("kind")
                reasons = {
                    "video_review_failure": ("成片复查未完成。", "The output recheck did not finish."),
                    "video_capability": ("现有工具无法完成后续调整。", "The available tools could not complete the follow-up change."),
                }
                reason = reasons.get(kind, ("后续操作未完成。", "The follow-up operation did not finish."))[0 if zh else 1]
            else:
                reason = "本轮已达到处理时长上限，已保存当前最新草稿。" if zh else "This turn reached its time budget, and your latest draft is safely saved."
            partial = await compose_graceful_partial_reply(self.db, opening, reason)
            if partial:
                message = await _create_message(self.db, self.conversation_id, "assistant", partial, turn_id=self.turn_id)
                await self._stamp_video_presentation(message)
                await self._stamp_turn_metadata(message, completed=False)
                return message, self.settled_pending
        if result.no_progress_tool is not None:
            video_read = self._video_presentation_pending
            assistant_message = await _create_message(
                self.db,
                self.conversation_id,
                "assistant",
                _design_no_progress_text(
                    self.text,
                    exported=(getattr(self, "_editor_export", None) or {}).get("status") == "available",
                    delivered=bool(getattr(self, "_editor_delivery", None)),
                    version_saved=bool(video_read or result.version_saved),
                    video_read=video_read,
                ),
            )
            # A direct video save is real even when its later correction stops.
            # Present those saved facts and attach the normal review receipt.
            await self._stamp_video_presentation(assistant_message)
            await self._stamp_turn_metadata(assistant_message, completed=False)
            return assistant_message, self.settled_pending
        if result.ended_by is not None:
            # A deterministic refusal ends the loop without another model
            # roll. Video capability facts have their own honest close; the
            # design begin latch retains its distinct state-conflict meaning.
            facts = result.refusal_facts or {}
            content = (
                _video_review_failure_text(self.text, facts)
                if facts.get("kind") == "video_review_failure"
                else _video_capability_text(self.text, facts)
                if facts.get("kind") == "video_capability"
                else _loop_incomplete_text(self.text, result)
            )
            assistant_message = await _create_message(
                self.db,
                self.conversation_id,
                "assistant",
                content,
            )
            await self._stamp_turn_metadata(assistant_message, completed=False)
            return assistant_message, self.settled_pending
        if not result.exhausted:
            content = result.prose.strip() or (
                _design_no_progress_text(
                    self.text, version_saved=True, video_read=self._video_presentation_pending,
                )
                if result.version_saved else _cannot_do_text(self.text)
            )
            delivered = bool((getattr(self, "_editor_delivery", None) or {}).get("delivered_to_chat"))
            inferred_review_pause = (
                not delivered
                and not any(call in _PRE_APPROVAL_PRODUCTION_TOOLS for call in result.calls)
                and _looks_like_approval_pause(content)
            )
            if (
                inferred_review_pause
                and self.pending_q is not None
                and not (self.pending_q.intent or {}).get("media_permission")
            ):
                await self._settle_pending_by_disposition("answer")
            assistant_message = await _create_message(
                self.db,
                self.conversation_id,
                "assistant",
                content,
                intent={"review_pause": True} if inferred_review_pause else None,
                blocks=None,
            )
            # The bare reply IS the presentation when the model closed a
            # design beat without a further call — same association seat.
            await self._stamp_presentation(assistant_message)
            await self._stamp_turn_metadata(assistant_message, completed=True)
            return assistant_message, self.settled_pending
        # Exhaustion can follow successful reads and failed submissions.
        # A latched begin refusal speaks
        # the busy/conflict line (never the capability refusal — the design
        # entry was alive, its start was blocked). When the rootless
        # rejection was among them, the code-composed topic question docks
        # (the asked roll stamped — the bound holds); anything else degrades
        # to a fact-based incomplete-work response. Never a docked broken plan.
        logger.info(
            "plan_turn_loop_exhausted",
            calls=result.calls,
            rootless=self.saw_rootless_rejection,
        )
        if self.saw_rootless_rejection:
            stored = self._current_pending()
            merged_brief = self.merged_brief or Brief()
            merged_brief.asked = [*merged_brief.asked, "topic"]

            from app.chat.readiness import creative_state_for_pending, creative_state_with_brief
            from app.editing.service import video_carry_state  # deferred: editing seam
            self.project.pending_brief = ProjectBrief(
                prompt=stored.prompt if stored and stored.prompt else self.text,
                brief=merged_brief,
                creative_state=creative_state_with_brief(
                    creative_state_for_pending(stored) or CreativeState(), merged_brief
                ),
                persona_id=(
                    self.request.persona_id
                    or (stored.persona_id if stored else None)
                ),
                **video_carry_state(stored),
                **self._role_pins(),
            ).model_dump(mode="json")
            topic_ask = _topic_gate_question(self.text)
            assistant_message = await _dock_question(
                self.db,
                self.conversation_id,
                topic_ask["question"],
                QuestionPayload(
                    kind="question",
                    question=topic_ask["question"],
                    options=[],
                    allow_freeform=True,
                    slot="topic",
                    default_path=topic_ask["default_path"],
                ),
                intent={"ask": topic_ask},
            )
        else:
            assistant_message = await _create_message(
                self.db,
                self.conversation_id,
                "assistant",
                _loop_incomplete_text(self.text, result),
            )
        await self._stamp_turn_metadata(assistant_message, completed=False)
        return assistant_message, self.settled_pending


async def run_plan_turn(
    db: AsyncSession,
    user_id: UUID,
    conversation,
    project: Project,
    request: ChatRequest,
    skill: SkillReference | None = None,
    recent: list[Message] | None = None,
    on_delta=None,
    on_reasoning=None,
    on_phase=None,
    on_tool_call=None,
    on_tool_stream=None,
    on_tool_ready=None,
    on_interim_prose=None,
    on_loop_event=None,
    on_activity=None,
    on_candidates=None,
    on_row_append=None,
    turn_id: UUID | None = None,
    run_id: str | None = None,
    creative_choice_submitted: bool = False,
    resumed_from_ask_user: bool = False,
    authorized_media: Message | None = None,
) -> PlanTurnOutcome:
    """Assemble the opening and its receipts, execute native tools, and persist the reply."""
    turn = PlanTurn(
        db, user_id, conversation, project, request,
        skill=skill,
        on_phase=on_phase, on_activity=on_activity, on_candidates=on_candidates,
        on_row_append=on_row_append, turn_id=turn_id,
    )
    turn.run_id = run_id = run_id or (str(turn_id) if turn_id else None)
    from app.chat.context import compact_cutoff, conversation_messages, model_history_rows
    from app.chat.prompts import assemble_video_round
    from app.chat.speech_language import conversation_speech_language
    from app.chat.video_turn_seats import video_target_hint
    from app.tools.project_context import project_context_reader
    opening = await db.get(Message, turn_id) if turn_id is not None else None
    template_reference = (opening.intent or {}).get("template_reference") if opening else None
    if not template_reference and not request.first_message:
        template_reference = await db.scalar(select(Message.intent["template_reference"]).where(
            Message.conversation_id == conversation.id, Message.role == "user",
            Message.turn_state.is_distinct_from("retracted"),
            Message.intent.has_key("template_reference"),
        ).order_by(Message.seq).limit(1))
    turn._template_reference = template_reference
    context_reader = project_context_reader(
        project.id, project.user_id, skill.model_dump(mode="json") if skill else None,
        mentioned_asset_ids=request.mentioned_asset_ids,
    ) if project else None
    history = model_history_rows(recent or [])
    turn.document_ids = {
        b["id"] for row in history if row.role == "assistant" and row.conversation_id == conversation.id
        for b in row.blocks or [] if isinstance(b, dict) and b.get("kind") == "director_script" and b.get("id")
    }
    await turn.assemble(recent)
    mention_target = await video_target_hint(db, project, request.mentions)
    runtime_objects = (opening.intent or {}).get("runtime_objects", []) if opening else []
    if runtime_objects:
        versions = {(hit["composition_id"], hit["version_id"]) for hit in runtime_objects}
        if len(versions) == 1 and not mention_target:
            composition_id, version_id = next(iter(versions))
            mention_target = {"composition_id": composition_id, "version_id": version_id}
        elif len(versions) != 1 or (mention_target.get("composition_id"), mention_target.get("version_id")) not in versions:
            mention_target = {"unavailable": True}
    completed_media = []
    recovered_gate_images = ()
    if authorized_media is not None:
        completed_media = list(await db.scalars(select(Message.intent["media_result"]).where(
            Message.turn_id == turn_id, Message.conversation_id == conversation.id,
            Message.intent.has_key("media_job"), Message.intent.has_key("media_result"),
        ).order_by(Message.seq)))
        if authorized_media.intent.get("composition_id"):
            mention_target = {"composition_id": authorized_media.intent["composition_id"]}
            turn._inspected_version = authorized_media.intent["version_id"]
        if authorized_media.intent["media_result"].get("role") == "export":
            turn._editor_export = dict(authorized_media.intent["media_result"])
            mention_target["version_id"] = authorized_media.intent["version_id"]
            if turn._editor_export.get("status") == "available":
                from app.chat.editor_media import _attach_output_to_chat
                from app.models.database import AsyncSessionLocal
                async with AsyncSessionLocal() as delivery_db:
                    await _attach_output_to_chat(delivery_db, turn, authorized_media.id)
            if turn._editor_export.get("status") == "quality_blocked":
                from app.chat.editor_media import blocked_export_images

                recovered_gate_images = tuple(await blocked_export_images(turn._editor_export, project))
    from app.chat.creative_review import from_message, review_facts, scoped_state
    from app.models.schemas import CreativeState
    turn.frame_resume_seq = (opening.intent or {}).get("resume_after_seq") if opening else None
    turn.creative_review = review = from_message(opening)
    if opening and project and not review:
        from app.chat.creative_review import recover_legacy_review
        turn.creative_review = review = await recover_legacy_review(turn, mention_target)
    turn.creative_question = bool(creative_choice_submitted or resumed_from_ask_user or authorized_media
                                  or (opening and (opening.intent or {}).get("answered_question_id")))
    turn.creative_facts = None
    saved_state = None
    if review:
        if review.composition_id and not mention_target:
            mention_target = {"composition_id": str(review.composition_id)}
        if review.version_id:
            version = await db.get(CompositionVersion, review.version_id)
            if version and version.creative_state:
                saved_state = CreativeState.model_validate(version.creative_state)
        turn.creative_facts = await review_facts(db, project, review)
        cited = [m.id for m in request.mentions if m.type == "proposal_frame"]
        if cited:
            turn.creative_facts["cited_frames"] = cited
        # Question answers are project history. Only the selected work supplies active decisions.
        relevant = set(review.basis.user_messages)
        relevant.add(opening.id)
        question_ids = {str(m.id) for m in recent or [] if m.turn_id in relevant and m.question}
        turn.working["user_decisions"] = [
            item for item in turn.working["user_decisions"] if item.get("question_id") in question_ids
        ]
    if resumed_from_ask_user and opening:
        # The handoff created another opening, but did not change immutable sample windows.
        from app.chat.conversation_context import context_items

        answered_id = (opening.intent or {}).get("answered_question_id")
        source_turn = next((m.turn_id for m in history if str(m.id) == answered_id), None)
        answered = {answered_id} if answered_id else {
            str(m.id) for m in history if m.turn_id == turn_id and m.question and m.answer
        }
        turn.delegated = [
            d for d in turn.working["user_decisions"]
            if d["question_id"] in answered and d["mode"] == "bail"
        ]
        if source_turn:
            for entry in context_items(conversation.context):
                if (entry["turn_id"] == str(source_turn) and entry["ok"] and entry.get("media_refs")
                        and (entry.get("target_tool") or entry["tool"]) == "inspect_source_frames"):
                    args = entry.get("executed_arguments") or entry["arguments"]
                    turn.observed_windows.add((UUID(args["source_id"]), tuple(sorted(set(args.get("timestamps_seconds") or [])))))
    turn._editor_output_pin = mention_target
    from app.chat.video_turn_seats import guard_statements
    turn.guard_statements = guard_statements(request.message, turn.working["user_decisions"], opening.created_at if opening else None)
    if turn.creative_facts:
        turn.guard_statements[:0] = [item["text"] for item in turn.creative_facts["user_history"][:-1]]
    goal_request = turn.working["active_goal"].get("request")
    if goal_request and goal_request != request.message:
        turn.guard_statements.insert(0, goal_request)
    if opening:
        from app.chat.editor_recovery import _committed_edits
        committed = await _committed_edits(db, opening)
        if committed:
            latest = committed[-1][1]
            turn._editor_recent = {
                "composition_id": str(latest.composition_id), "version_id": str(latest.id), "clips": {},
                "applied": [{"tool": marker["tool"], "version": version.version} for marker, version in committed
                            if version.composition_id == latest.composition_id][-12:],
            }
    if turn.working["latest_preview"]:
        from app.chat.conversation_context import context_items

        preview = turn.working["latest_preview"]
        for item in reversed(context_items(conversation.context)):
            if item["tool"] not in {"preview", "preview_range"} or not item["ok"] or not item["media_refs"]:
                continue
            try:
                evidence = json.loads(item["text"])
            except (TypeError, ValueError):
                continue
            if (evidence.get("composition_version_id") == preview["composition_version_id"]
                    and evidence.get("content_digest") == preview["content_digest"]
                    and preview.get("sheet_sha256")
                    and any(ref.get("digest") == preview["sheet_sha256"] for ref in item["media_refs"])):
                turn._editor_last_preview = {
                    **preview, "version_id": preview["composition_version_id"],
                    "composition_id": evidence["composition_id"],
                    "window_seconds": (evidence.get("windows") or [{}])[-1].get("window_seconds"),
                    "model_media": [ref["type"] for ref in item["media_refs"]],
                }
                break
    answered_this_opening = any(m.turn_id == turn_id and m.question and m.answer
                                and not (m.intent or {}).get("media_permission") for m in recent or ())
    turn._can_refine_steps = creative_choice_submitted
    confirmation = ((opening.intent or {}) if opening is not None else {}).get("video_confirmation")
    from app.chat.video_turn_seats import preceding_delivery
    from app.models.tables import ExportJob, Output

    turn.preceding_delivery = await preceding_delivery(db, turn.conversation_id, opening)
    verified_output_rows = (
        await db.execute(
            select(Output.composition_version_id, Output.id)
            .join(ExportJob, Output.id == ExportJob.id)
            .where(
                Output.project_id == turn.project.id,
                Output.composition_version_id.is_not(None),
                ExportJob.status == "succeeded",
            )
            .order_by(ExportJob.created_at.desc())
        )
    ).all()
    verified_outputs: dict[str, str] = {}
    for ver_id, out_id in verified_output_rows:
        key = str(ver_id)
        if key not in verified_outputs:
            verified_outputs[key] = str(out_id)
    turn.video_confirmation = confirmation
    if on_loop_event is not None:
        base_on_loop_event = on_loop_event

        async def project_loop_event(event) -> None:
            if base_on_loop_event is not None:
                if isinstance(event, ReadExecuting) and event.tool_name == "update_steps":
                    if getattr(event.params, "updates", None):
                        steps = turn._apply_step_status(event.params.updates)
                    else:
                        steps = turn._steps_for_update(event.params.steps)
                    if steps:
                        from app.chat.turn_tools import UpdateStepsArgs
                        event = replace(event, params=UpdateStepsArgs(steps=steps))
                elif isinstance(event, ReadExecuting):
                    from app.models.schemas import canonical_json_hash

                    # Match retries on the very same target. Never expose the
                    # arguments (which can contain copy or program source).
                    batch = getattr(turn, "_batch_commit", None)
                    base = batch[1] if batch and batch[0] == event.group_id else turn._video_base_ref
                    event = replace(event, retry_key=canonical_json_hash({
                        "tool": event.tool_name,
                        "version": (base or {}).get("composition_version_id"),
                        "params": event.params.model_dump(mode="json") if event.params else {},
                    }))
                await base_on_loop_event(event)

        on_loop_event = project_loop_event
        if turn._resumed_from_interrupted and turn._latest_steps and base_on_loop_event is not None:
            from app.chat.turn_tools import UpdateStepsArgs

            await base_on_loop_event(
                ReadExecuting(tool_name="update_steps", params=UpdateStepsArgs(steps=turn._latest_steps))
            )
    persist_note = _interim_prose_callback(db, turn.conversation_id, on_interim_prose, turn_id, run_id=run_id)

    async def interim_prose_hook(text):
        if not _DOCUMENT_TARGET.search(text):
            await persist_note(text)
    from app.chat.conversation_context import ConversationContext, conversation_context_tool
    from app.chat.turn_tools import tools_for_bound_skill, video_rejection_stop
    from app.skills.resolution import list_available_skills

    methods = await list_available_skills(db, owner_id=project.user_id, methods_only=True) if project else []
    available_skills = [
        {"skill_id": m.skill_id, "outline": m.description[:180], **({"name": m.name} if m.name != m.skill_id else {})}
        for m in methods
    ]
    conversation_context = (
        ConversationContext(conversation_id=turn.conversation_id, owner_id=turn.user_id,
                            turn_id=turn_id, skill=getattr(turn, "skill", None))
        if turn_id is not None else None
    )
    turn._conversation_context = conversation_context
    context_tools = [conversation_context_tool()] if conversation_context is not None else []

    from app.chat.readiness import creation_source_text, creative_state_for_pending
    turn.infer_kwargs["pending_question"] = None

    compact_summary = (getattr(conversation, "context", None) or {}).get("compact_summary")
    if compact_summary and turn.creative_facts:
        # Preserve the director's own judgments as attributed notes, never as verified facts.
        cutoff = compact_cutoff(compact_summary)
        turn.creative_facts["prior_director_notes"] = [
            {"source_turn_id": str(m.turn_id), "note": m.content[:320]}
            for m in history if m.turn_id in relevant and (m.seq or 0) <= cutoff
            and (m.intent or {}).get("type") == "interim_prose" and m.content
        ][-4:]
    mentioned_ids = request.mentioned_asset_ids
    asset_mentions = {str(a.id): a.display_name for a in turn.assets if a.id in mentioned_ids}
    # Chat admission verified ownership. Only these pins may be reported as
    # unavailable, never an arbitrary ID absent from the project context.
    unavailable_pins = [str(uid) for uid in sorted(mentioned_ids) if str(uid) not in asset_mentions]

    from app.providers.llm.base import current_local_llm, current_reasoning_effort

    local_binding = current_local_llm()

    def assemble_round(**facts):
        import hashlib
        from app.chat.service import INTERACTION_POLICY_VERSION
        from app.providers.llm import get_llm_client

        target_hint = mention_target
        current_pending = turn._current_pending()
        source_text = creation_source_text(request.message, current_pending.prompt if current_pending else None)
        assembly = assemble_video_round({
            **facts,
            "working_context": turn.working,
            "guard_statements": turn.guard_statements,
            "answered_this_opening": answered_this_opening or creative_choice_submitted,
            "resumed_from_ask_user": resumed_from_ask_user,
            "speech_language": speech_language or getattr(conversation, "ui_language", None),
            "mode": "plan",
            "skill": turn.skill,
            "available_skills": available_skills,
            "opening_references": turn.infer_kwargs.get("recent"),
            "user_text": request.message,
            "attachments": request.attachments,
            "inherited_attachment_ids": (opening.intent or {}).get("inherited_attachment_ids") if opening else None,
            "asset_mentions": asset_mentions,
            "unavailable_asset_pins": unavailable_pins,
            "referenced_assets": [
                {"asset_id": str(a.id), "type": a.type.value,
                 "generation": {key: a.meta[key] for key in ("prompt", "model", "direction", "references")
                                if key in (a.meta or {})}}
                for a in turn.assets if a.id in mentioned_ids
            ],
            "source_text": source_text,
            "video_confirmation": confirmation,
            "preceding_delivery": turn.preceding_delivery,
            "verified_outputs": verified_outputs,
            "exported": getattr(turn, "_editor_export", None),
            "delivered": getattr(turn, "_editor_delivery", None),
            "pending_question": lambda: turn.pending_q,
            "media_receipts": completed_media,
            "authorized_media": authorized_media.intent["media_result"] if authorized_media is not None else None,
            "last_preview": getattr(turn, "_editor_last_preview", None),
            "recent_edit": getattr(turn, "_editor_recent", None),
            "editor_labels": turn.__dict__.setdefault("_editor_labels", {}),
            "target_hint": target_hint,
            "runtime_objects": runtime_objects,
            "template_reference": template_reference,
            "creative_state": scoped_state(turn.creative_review, creative_state_for_pending(current_pending), saved_state),
            "creative_review": turn.creative_review,
            "creative_facts": turn.creative_facts,
            "submitted_proposal": turn._submitted_proposal,
            "compact_summary": compact_summary,
            "current_steps": turn._latest_steps,
            "resumed_from_interrupted": turn._resumed_from_interrupted,
        })
        assembly = replace(
            assembly, validate_bare_reply=turn._document_feedback, defer_prose=turn._defer_prose,
            project_final=turn._proposal_reply if turn._submitted_proposal else None,
        )
        if turn.creative_review and turn.creative_review.pending and turn.creative_review.unresolved:
            from app.chat.video_turn_seats import approves_review

            # A bare acknowledgement cannot answer an outstanding fact. Keep
            # the director in the conversation instead of starting a false run.
            if approves_review(request.message) and not (request.attachments or request.mentions):
                assembly = replace(
                    assembly,
                    tools=[tool for tool in assembly.tools if tool.name in {"submit_proposal", "ask_user"}],
                    missing_tool_feedback=None,
                    allow_bare_reply=True,
                )
        if recovered_gate_images and facts.get("iteration", 0) == 0:
            assembly = replace(assembly, media=(*assembly.media, *recovered_gate_images))
        target = (assembly.caller_state or {}).get("video_target") or {}
        turn._video_preview_style = target.get("composition_style_input")
        turn._video_base_ref = target.get("base_ref")
        turn._timeline_has_clips = bool(target.get("clip_count"))
        hidden_tools: set[str] = set()
        if turn.pending_q is None:
            hidden_tools.add("resolve_pending_question")
        if (turn._timeline_has_clips or (turn.creative_review and turn.creative_review.can_make)
                or len(getattr(turn, "frame_candidates", ())) >= 15):
            hidden_tools.add("render_style_frames")
        if turn.creative_review and turn.creative_review.status == "edit" and not turn.creative_review.pending:
            hidden_tools.add("record_creative_decision")
        if hidden_tools:
            assembly = replace(assembly, tools=[t for t in assembly.tools if t.name not in hidden_tools])
        try:
            if local_binding is not None and local_binding.kind == "cli":
                model_name = local_binding.full_id
            else:
                model_name = get_llm_client().model
        except Exception:  # noqa: BLE001
            model_name = None
        turn._last_eval_meta = {
            "model_name": model_name,
            "system_prompt_sha256": hashlib.sha256((assembly.system or "").encode("utf-8")).hexdigest(),
            "interaction_policy_version": INTERACTION_POLICY_VERSION,
            "composition_id": (turn._video_base_ref or {}).get("composition_id"),
            "composition_version_id": (turn._video_base_ref or {}).get("composition_version_id"),
            "assembled_context_excerpt": (assembly.context or "")[:2000],
        }
        return assembly

    speech_language = conversation_speech_language(recent or [])
    dialogue = conversation_messages(recent or [], compact_summary=compact_summary)
    if authorized_media is not None:
        dialogue = [{"role": "user", "content": request.message}]
        if authorized_media.intent["media_result"].get("status") == "declined":
            dialogue.extend([
                {"role": "assistant", "content": authorized_media.content},
                {"role": "user", "content": (authorized_media.answer or {}).get("text") or "Decline"},
            ])
    opening_history = None

    async def restore_opening_history(snapshot, messages):
        nonlocal opening_history
        if opening_history is None:
            opening_history = await conversation_context.restore(snapshot, messages)
        return opening_history

    available_tools = [*intent_router.tools, *context_tools]
    has_audio_mention = any(
        getattr(mention, "type", None) == "asset"
        for mention in (turn.request.mentions or ())
    )
    selected_tools = tools_for_bound_skill(
        available_tools,
        turn.explicit_skill,
        has_template=bool(template_reference),
        has_audio_mention=has_audio_mention,
    )

    if local_binding is not None and local_binding.kind == "cli":
        from app.chat.desktop_cli_loop import run_desktop_cli_loop

        result = await run_desktop_cli_loop(
            turn.execute,
            dialogue=dialogue,
            tools=selected_tools,
            round_assembler=assemble_round,
            local_binding=local_binding,
            reasoning_effort=current_reasoning_effort(),
            conversation_id=turn.conversation_id,
            project_id=project.id if project else None,
            on_delta=on_delta,
            on_reasoning=on_reasoning,
            on_tool_call=on_tool_call,
            on_tool_stream=on_tool_stream,
            on_interim_prose=interim_prose_hook,
            on_loop_event=on_loop_event,
            refresh_context=context_reader,
            on_context_event=conversation_context.record if conversation_context else None,
        )
    else:
        result = await intent_router.call_loop(
            turn.execute,
            dialogue=dialogue,
            speech_language_hint=speech_language,
            tools=selected_tools,
            round_assembler=assemble_round,
            on_delta=on_delta,
            on_reasoning=on_reasoning,
            on_tool_call=on_tool_call,
            on_tool_stream=on_tool_stream,
            on_tool_ready=on_tool_ready,
            on_interim_prose=interim_prose_hook,
            on_loop_event=on_loop_event,
            should_stop_rejection=video_rejection_stop,
            reuse_observation=turn.observed_source,
            refresh_context=context_reader,
            restore_context=restore_opening_history if conversation_context else None,
            on_context_event=conversation_context.record if conversation_context else None,
            **turn.infer_kwargs,
        )
    outcome = await turn.finish(result)
    if result.context_usage is not None and turn_id is not None:
        from app.chat.conversation_context import lock_context

        locked = await lock_context(db, turn.conversation_id, owner_id=user_id)
        locked.context = {**(locked.context or {}), "context_usage": result.context_usage.payload(locked.id)}
    if (
        outcome[0] is not None
        and turn_id is not None
        and outcome[0] is not outcome[1]
    ):
        # Every newly-created terminal row shape (plain reply, dock, start
        # speech) carries the opening-user association. A prose-less Start
        # returns the OLD answered plan row as its echo; that row keeps its
        # original turn instead of being re-parented.
        outcome[0].turn_id = turn_id
    return outcome



__all__ = ["run_plan_turn", "PlanTurn", "PlanTurnOutcome"]
