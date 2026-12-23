"""Wave 5A contract tests: anti-agentic gate cleanup and InsertVisualArgs.rotation."""

from __future__ import annotations

from types import SimpleNamespace
from unittest.mock import AsyncMock
from uuid import uuid4

import pytest
from pydantic import ValidationError

from app.agents.tool_progress import bind_progress
from app.chat.creative_review import Review, production_error
from app.chat.editor import GenerateVoiceArgs, InsertVisualArgs
from app.chat.editor_media import _prepare_media_submission, _PreparedMediaSubmission
from app.chat.plan_turn import PlanTurn
from app.editing.advanced_ops import build_insert_visual_ops
from app.models.schemas import (
    Brief,
    BriefQuestionItem,
    BriefQuestionOption,
    BriefSlot,
    BriefSlotSource,
    CreativeCommitments,
    PlanAskArgs,
    SubmitProposalArgs,
)
from test.support.composition_fixtures import base_content


def test_insert_visual_args_rotation_threads_into_transform():
    source_id = uuid4()
    args = InsertVisualArgs(
        source_id=source_id,
        start_seconds=0.0,
        end_seconds=2.0,
        rotation=-6,
    )
    assert args.rotation == -6.0

    content = base_content()
    ops, _ = build_insert_visual_ops(
        content,
        source_id=source_id,
        source_kind="image",
        source_digest="a" * 64,
        source_meta={"width": 800, "height": 600},
        source_duration_ticks=None,
        identity=uuid4().hex,
        start_seconds=args.start_seconds,
        end_seconds=args.end_seconds,
        rotation=args.rotation,
    )
    added = ops[-1].clip
    assert added.object.transform.rotation == -6.0

    # Default is 0.0 and bounds [-360, 360] are validated.
    default_args = InsertVisualArgs(source_id=source_id, start_seconds=0.0, end_seconds=1.0)
    assert default_args.rotation == 0.0
    with pytest.raises(ValidationError):
        InsertVisualArgs(source_id=source_id, start_seconds=0.0, end_seconds=1.0, rotation=400.0)


@pytest.mark.asyncio
async def test_prepare_media_submission_export_does_not_sequence_police(monkeypatch):
    comp_id = uuid4()
    old_ver_id = str(uuid4())
    new_ver_id = str(uuid4())
    composition = SimpleNamespace(id=comp_id)
    version = SimpleNamespace(content_digest="digest_new")
    fake_spec = {"composition_id": str(comp_id), "duration_frames": 90}

    monkeypatch.setattr(
        "app.tools.video.export.fixed_export_spec",
        AsyncMock(return_value=(fake_spec, [])),
    )

    # Even with: (1) prior whole review on older version + attempts=1 + same group_id,
    # and (2) stale/same-batch preview evidence, export preparation succeeds cleanly.
    with bind_progress("call-export", None, group_id="grp-same"):
        turn = SimpleNamespace(
            _editor_draft_review_history=[
                {
                    "composition_id": str(comp_id),
                    "version_id": old_ver_id,
                    "content_digest": "digest_old",
                    "focused": False,
                    "decision": "grp-same",
                },
                {
                    "composition_id": str(comp_id),
                    "version_id": new_ver_id,
                    "content_digest": "digest_new",
                    "focused": True,
                    "decision": "grp-same",
                },
            ],
            _whole_review_attempts={str(comp_id): 1},
            _editor_last_preview={
                "composition_version_id": old_ver_id,
                "content_digest": "digest_old",
                "decision": "grp-same",
                "sheet_sha256": "abc123",
            },
        )
        prepared = await _prepare_media_submission(
            db=None,
            turn=turn,
            project=SimpleNamespace(id=uuid4()),
            opening=SimpleNamespace(id=uuid4()),
            name="export_video",
            args=SimpleNamespace(),
            raw_params={"format": "mp4"},
            composition=composition,
            version=version,
            version_id=new_ver_id,
        )

    assert isinstance(prepared, _PreparedMediaSubmission)
    assert prepared.spec == fake_spec
    assert prepared.missing == []
    assert prepared.preview == turn._editor_last_preview


def test_document_error_for_proposal_allows_style_scope_without_regex_keywords():
    project_id = uuid4()
    review = Review(
        basis=CreativeCommitments(project_id=project_id, work_id=uuid4(), conversation_id=uuid4())
    )
    turn = PlanTurn.__new__(PlanTurn)
    turn.text = "Make a brand launch film for our product."
    turn.creative_review = review
    turn.creative_facts = {}
    turn.turn_id = uuid4()
    turn.document_ids = set()
    turn._submitted_proposal = None

    params = SubmitProposalArgs(
        document={"title": "Visual Direction", "content": "Warm sunlit paper aesthetic."},
        review_scope="style",
        awaiting_approval=True,
    )
    assert turn._document_error_for_proposal(params) is None

    # awaiting_approval=False is still rejected cleanly for style scope.
    params_no_wait = SubmitProposalArgs(
        document={"title": "Visual Direction", "content": "Warm sunlit paper aesthetic."},
        review_scope="style",
        awaiting_approval=False,
    )
    err = turn._document_error_for_proposal(params_no_wait)
    assert err is not None and "awaiting_approval" in err


def test_production_error_allows_parenthetical_text_in_generate_voice():
    project_id = uuid4()
    comp_id = uuid4()
    ver_id = uuid4()
    review = Review(
        basis=CreativeCommitments(
            project_id=project_id,
            work_id=comp_id,
            conversation_id=uuid4(),
            composition_id=comp_id,
            limit="delivery",
            exception="skip_review",
        ),
        composition_id=comp_id,
        version_id=ver_id,
        status="approved",
    )
    assert review.can_make

    script_with_parens = "Welcome to Rookie (formerly Studio Alpha) — built for creators."
    turn = SimpleNamespace(
        text="Generate the voiceover.",
        guard_statements=[],
        creative_review=review,
        creative_facts={
            "approved": {"document": {"content": script_with_parens}},
        },
        _video_base_ref={"composition_id": str(comp_id), "composition_version_id": str(ver_id)},
        _editor_recent=None,
        _batch_commit=None,
        _initialized_work=str(comp_id),
        pending_q=None,
    )

    args = GenerateVoiceArgs(text=script_with_parens, language="en")
    assert production_error(turn, "generate_voice", args) is None

    # Genuine export limit guard remains intact.
    preview_only_review = review.model_copy(
        update={"basis": review.basis.model_copy(update={"limit": "preview"})}
    )
    turn.creative_review = preview_only_review
    assert production_error(turn, "export_video", SimpleNamespace()) == (
        "Formal export is not authorized for this request."
    )


@pytest.mark.asyncio
async def test_ask_user_does_not_drop_items_with_default_or_inferred_brief_slots(monkeypatch):
    project_id = uuid4()
    conv_id = uuid4()
    turn_id = uuid4()

    brief = Brief(
        tone=BriefSlot(value="calm", source=BriefSlotSource.DEFAULT),
        aspect=BriefSlot(value="16:9", source=BriefSlotSource.INFERRED),
        audience=BriefSlot(value="developers", source=BriefSlotSource.USER_STATED),
    )

    docked: list[tuple] = []

    async def fake_dock_question(db, conversation_id, content, payload, *, intent):
        docked.append((content, payload, intent))
        return SimpleNamespace(id=uuid4(), intent=dict(intent), turn_id=None)

    monkeypatch.setattr("app.chat.plan_turn._dock_question", fake_dock_question)
    monkeypatch.setattr("app.providers.llm.turn_trace.record_mid_run_ask", lambda *a, **kw: None)

    turn = PlanTurn.__new__(PlanTurn)
    turn.db = None
    turn.conversation_id = conv_id
    turn.turn_id = turn_id
    turn.text = "Make a launch video."
    turn.request = SimpleNamespace(persona_id=None)
    turn.project = SimpleNamespace(id=project_id, pending_brief=None)
    turn.assets = []
    turn.delegated = []
    turn.pending_q = None
    turn.settled_pending = None
    turn.outcome = None
    turn._video_base_ref = None
    turn._current_pending = lambda: None
    turn._role_pins = lambda: {}
    turn._absorb = AsyncMock(return_value=brief)
    turn._hydrate_option_audio = AsyncMock(side_effect=lambda opts, **_kwargs: (opts, None))

    params = PlanAskArgs(
        question="Confirm visual mood and framing",
        items=[
            BriefQuestionItem(
                slot="tone",
                question="What visual mood do you prefer?",
                options=[
                    BriefQuestionOption(id="calm", label="Calm", value="calm"),
                    BriefQuestionOption(id="bold", label="Bold", value="bold"),
                ],
            ),
            BriefQuestionItem(
                slot="aspect",
                question="Which aspect ratio?",
                options=[
                    BriefQuestionOption(id="w", label="16:9", value="16:9"),
                    BriefQuestionOption(id="v", label="9:16", value="9:16"),
                ],
            ),
            BriefQuestionItem(
                slot="audience",
                question="Who is this for?",
                options=[
                    BriefQuestionOption(id="dev", label="Developers", value="developers"),
                    BriefQuestionOption(id="ops", label="Ops", value="ops"),
                ],
            ),
        ],
    )

    result = await turn._ask_user(params, "Before drafting, pick your preferred tone and aspect.")
    assert result is None
    assert len(docked) == 1
    payload = docked[0][1]
    asked_slots = [item.slot for item in payload.items]
    # DEFAULT ("tone") & INFERRED ("aspect") stay; USER_STATED ("audience") drops.
    assert asked_slots == ["tone", "aspect"]


@pytest.mark.asyncio
async def test_execute_allows_update_focus_and_update_steps_after_proposal_submitted():
    turn = PlanTurn.__new__(PlanTurn)
    turn._editor_delivery = None
    turn._submitted_proposal = {
        "document_id": "doc-1",
        "document_link": "[S](#workbench:document/doc-1)",
    }
    turn.video_confirmation = None
    turn.creative_review = None
    turn.pending_q = None
    turn._timeline_has_clips = False
    turn._latest_steps = [{"title": "Draft", "status": "in_progress"}]
    turn._can_refine_steps = True
    turn.turn_id = None

    focus_obs = await turn.execute("update_focus", SimpleNamespace(focus="Wrapping up"), "")
    assert focus_obs is not None and focus_obs.ok

    steps_obs = await turn.execute(
        "update_steps",
        SimpleNamespace(steps=None, updates=[SimpleNamespace(step=1, status="done")]),
        "",
    )
    assert steps_obs is not None and steps_obs.ok

    # Non-progress tools are still rejected after proposal submission.
    blocked_obs = await turn.execute("insert_text", SimpleNamespace(), "")
    assert blocked_obs is not None and not blocked_obs.ok
    assert "already submitted" in blocked_obs.text


def test_voice_guard_never_misclassifies_no_music_keep_narration_or_ai_option_descriptions():
    from datetime import UTC, datetime
    from app.chat.media_guards import voice_generation_forbidden
    from app.chat.video_turn_seats import guard_statements

    # Exact contrastive phrasing that previously false-triggered across a comma.
    assert not voice_generation_forbidden("不铺配乐，只留旁白和少量动作音")
    assert not voice_generation_forbidden("不用配乐，纯英文旁白")
    assert not voice_generation_forbidden("No music, keep English narration")

    # Genuine user exclusions still hold.
    assert voice_generation_forbidden("不要旁白，只留画面")
    assert voice_generation_forbidden("不用配音")
    assert voice_generation_forbidden("no narration please")
    assert voice_generation_forbidden("music_only")

    # guard_statements must not feed AI-authored option descriptions into restriction regexes.
    decision = {
        "topic_key": "music",
        "label": "纯人声 + 克制拟音（推荐）",
        "value": "no_music",
        "description": "不铺配乐，只留旁白和少量动作音。",
        "decided_at": "2026-12-23T14:24:57+00:00",
    }
    stmts = guard_statements("全英文画面和英文旁白", [decision], datetime(2026, 12, 23, 14, 20, tzinfo=UTC))
    assert not any("不铺配乐" in s for s in stmts)
    assert not voice_generation_forbidden("", statements=stmts)


def test_production_error_decouples_project_asset_prep_from_pre_approval_timeline_gate():
    project_id = uuid4()
    conv_id = uuid4()
    review = Review(
        basis=CreativeCommitments(
            project_id=project_id,
            work_id=project_id,
            conversation_id=conv_id,
            limit="delivery",
        ),
        status="discussion",
    )
    assert not review.can_make

    turn = SimpleNamespace(
        text="帮我做一支 45 秒科普，英文旁白。",
        guard_statements=["帮我做一支 45 秒科普，英文旁白。"],
        creative_review=review,
        _video_base_ref=None,
        _editor_recent=None,
        _batch_commit=None,
        _initialized_work=None,
        pending_q=None,
    )

    # Project-level reusable asset preparation is allowed pre-approval to serve style frames & asset sharing.
    for tool_name in ("generate_image", "generate_voice", "design_voice", "generate_music"):
        assert production_error(turn, tool_name, SimpleNamespace()) is None

    # Timeline mutations, batch video generation, and formal export stay gated pre-approval.
    for tool_name in ("configure_timeline", "insert_program", "generate_video", "export_video"):
        assert production_error(turn, tool_name, SimpleNamespace()) is not None

    # Explicit user media restrictions are still enforced even for asset prep.
    turn.guard_statements = ["不要旁白"]
    assert production_error(turn, "generate_voice", SimpleNamespace()) == (
        "The user explicitly disallowed narration generation."
    )


def test_decide_allows_substantive_approval_to_clear_unresolved_while_blocking_bare_assent():
    from app.chat.creative_review import decide
    from app.models.schemas import CreativeDecision, ProposalRef

    project_id = uuid4()
    conv_id = uuid4()
    ref = ProposalRef(
        conversation_id=conv_id,
        message_id=uuid4(),
        document_id="doc-1",
        scope="script",
        base_version_id=None,
        digest="a" * 64,
    )

    def _make_review():
        return Review(
            basis=CreativeCommitments(
                project_id=project_id,
                work_id=project_id,
                conversation_id=conv_id,
                limit="delivery",
            ),
            pending=ref,
            unresolved=["请确认是否用 Abvy 音色"],
            status="pending",
        )

    # Bare assent still cannot bypass unresolved blockers.
    bare_opening = SimpleNamespace(id=uuid4(), content="可以", intent={})
    with pytest.raises(ValueError, match="Resolve outstanding questions"):
        decide(
            _make_review(),
            CreativeDecision(kind="approve", document_id="doc-1", quote="可以"),
            bare_opening,
        )

    # Substantive user reply resolving the point and approving proceeds cleanly.
    resolved_review = _make_review()
    substantive_opening = SimpleNamespace(id=uuid4(), content="就用 Abvy 音色，直接开工出成片", intent={})
    decide(
        resolved_review,
        CreativeDecision(kind="approve", document_id="doc-1", quote="就用 Abvy 音色，直接开工出成片"),
        substantive_opening,
    )
    assert resolved_review.status == "approved"
    assert resolved_review.unresolved == []
    assert resolved_review.can_make


