"""Unit tests for Stage 1 talking-head forensics fixes & L1 reliability upgrades."""

from __future__ import annotations

import json
from types import SimpleNamespace
from uuid import uuid4

import pytest
from pydantic import ValidationError

from app.chat.editor import ExtractFrameArgs, PreviewArgs
from app.chat.intent import intent_router
from app.chat.prompts import assemble_video_round
from app.chat.turn_tools import tools_for_bound_skill
from app.models.schemas import (
    CreativeCommitments,
    DirectorDocument,
    PlanAskArgs,
    ReviewVideoArgs,
    SceneMaterialPlan,
)
from app.tools.material_evidence import word_window


def _discussion_review():
    from app.chat.creative_review import Review

    pid = uuid4()
    return Review(
        basis=CreativeCommitments(project_id=pid, conversation_id=uuid4(), work_id=pid),
        status="discussion",
    )


def _approved_review():
    from app.chat.creative_review import Review

    pid = uuid4()
    return Review(
        basis=CreativeCommitments(project_id=pid, conversation_id=uuid4(), work_id=pid),
        status="approved",
    )


def test_delivery_scope_suppressed_when_creative_review_blocks_production():
    """Root cause of 2bdc1070: pre-approval turns must never inject 'Batch the edits' delivery_scope."""
    facts = {
        "user_text": "帮我剪一下口播，要高质量",
        "iteration": 0,
        "tools": [],
        "creative_review": _discussion_review(),
        "creative_facts": {"user_history": ["帮我剪一下口播，要高质量"]},
        "wants_delivery": False,
        "draft_only": False,
    }
    assembled = assemble_video_round(facts)
    ctx = json.loads(assembled.context)
    assert "delivery_scope" not in ctx
    assert ctx["creative_review"]["production_allowed"] is False


def test_delivery_scope_still_present_once_approved():
    facts = {
        "user_text": "开始剪吧",
        "iteration": 0,
        "tools": [],
        "creative_review": _approved_review(),
        "creative_facts": {"user_history": ["开始剪吧"]},
        "wants_delivery": False,
        "draft_only": False,
    }
    assembled = assemble_video_round(facts)
    ctx = json.loads(assembled.context)
    assert "delivery_scope" in ctx
    assert "Batch the edits" in ctx["delivery_scope"]


@pytest.mark.asyncio
async def test_update_steps_rejected_before_proposal_approval():
    """Pre-approval discussion turns must reject update_steps so fake production steps never appear."""
    from app.chat.plan_turn import PlanTurn
    from app.chat.turn_tools import StepItem, UpdateStepsArgs

    turn = object.__new__(PlanTurn)
    turn.creative_review = _discussion_review()
    turn._editor_delivery = None
    turn._submitted_proposal = None
    turn._latest_steps = None
    turn.video_confirmation = None
    turn.pending_q = None

    params = UpdateStepsArgs(
        steps=[
            StepItem(title="按气口收紧停顿", status="in_progress"),
            StepItem(title="交付草稿", status="pending"),
        ]
    )
    obs = await turn.execute("update_steps", params, "")
    assert obs.ok is False
    assert "not authorized" in obs.text.lower()
    assert turn._latest_steps is None


def test_word_window_default_limit_covers_three_minute_talking_head():
    words = [
        {"word": f"词{i}", "start": i * 0.25, "end": (i + 1) * 0.25}
        for i in range(420)
    ]
    snap = SimpleNamespace(
        id=uuid4(),
        duration_ticks=int(420 * 0.25 * 90_000),
        meta={"words": words, "word_provenance": "asr"},
    )
    win = word_window(snap)
    assert win["available"] is True
    assert len(win["words"]) == 420
    assert win["truncated"] is False
    assert "next_offset" not in win


def test_extract_frame_args_supports_single_and_batch_timestamps():
    sid = uuid4()
    single = ExtractFrameArgs(source_id=sid, at_seconds=3.5)
    assert single.at_seconds == 3.5
    assert single.timestamps_seconds is None

    batch = ExtractFrameArgs(source_id=sid, timestamps_seconds=[1.0, 12.5, 25.0, 62.0])
    assert batch.timestamps_seconds == [1.0, 12.5, 25.0, 62.0]
    assert batch.at_seconds is None

    with pytest.raises(ValidationError):
        ExtractFrameArgs(source_id=sid, at_seconds=1.0, timestamps_seconds=[2.0])
    with pytest.raises(ValidationError):
        ExtractFrameArgs(source_id=sid)


def test_plan_ask_args_derives_question_from_items():
    args = PlanAskArgs.model_validate(
        {
            "framing": "两个方向请你定一下：",
            "items": [
                {
                    "slot": "visual_style",
                    "question": "画面包装做到多重？",
                    "options": [{"id": "a", "label": "证据派", "description": "全屏证据舞台"}],
                    "recommended_id": "a",
                },
                {
                    "slot": "music",
                    "question": "声音怎么处理？",
                    "options": [{"id": "dry", "label": "纯人声", "description": "零配乐"}],
                    "recommended_id": "dry",
                },
            ],
        }
    )
    assert args.question == "画面包装做到多重？"
    assert len(args.items) == 2

    with pytest.raises(ValidationError):
        PlanAskArgs.model_validate({"options": [{"id": "a", "label": "A", "description": "s"}]})


def test_preview_and_review_allow_six_timestamps_for_five_act_structure():
    p = PreviewArgs(inspect_seconds=[1.0, 10.0, 20.0, 30.0, 40.0, 50.0])
    assert len(p.inspect_seconds) == 6
    r = ReviewVideoArgs(at_seconds=[1.0, 10.0, 20.0, 30.0, 40.0, 50.0])
    assert len(r.at_seconds) == 6


def test_align_recording_hidden_without_audio_mention_and_honest_schema():
    hidden = tools_for_bound_skill(intent_router.tools, None, has_audio_mention=False)
    assert "align_recording" not in {t.name for t in hidden}

    shown = tools_for_bound_skill(intent_router.tools, None, has_audio_mention=True)
    align_tool = next(t for t in shown if t.name == "align_recording")
    assert "AUDIO" in align_tool.description
    assert "Do NOT call on video" in align_tool.description


def test_director_blueprint_contract_mentions_transitions_and_staging():
    doc_desc = DirectorDocument.model_fields["content"].description or ""
    assert "视觉态" in doc_desc
    assert "故事推进 × 情绪弧线" in doc_desc
    assert "过渡" in doc_desc
    plan_trans = SceneMaterialPlan.model_fields["transition"].description or ""
    assert "J/L-cut" in plan_trans
    assert "mask" in plan_trans.lower()
