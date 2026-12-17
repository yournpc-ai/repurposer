"""Unit tests for the 5-aspect side-pane director_script document flow."""

import json
from datetime import UTC, datetime
from types import SimpleNamespace
from unittest.mock import AsyncMock, patch
from uuid import uuid4

import pytest
from pydantic import ValidationError

from app.agents.tool_loop import LoopResult

from app.chat.context import conversation_messages
from app.chat.plan_turn import PlanTurn
from app.chat.turn_projection import project_turn
from app.models.schemas import DirectorDocument, SubmitProposalArgs


def test_submit_proposal_requires_document_and_tolerates_null_options():
    for raw in ({}, {"document": None}, {"reply": "hello"}):
        with pytest.raises(ValidationError):
            SubmitProposalArgs.model_validate(raw)

    with_doc = SubmitProposalArgs.model_validate(
        {
            "awaiting_approval": None, "pending_disposition": None, "feedback": None,
            "document": {
                "title": "Launch Film · Director Script",
                "subtitle": "16:9 · 84s · 60fps",
                "content": "# Launch Film\n\n## Act 1\nOpen with a crisp track matte reveal.",
            },
        }
    )
    assert with_doc.awaiting_approval and with_doc.pending_disposition == "none"
    assert with_doc.document.title == "Launch Film · Director Script"


@pytest.mark.asyncio
async def test_plan_turn_proposal_persists_director_script_block_and_rewrites_inline_link():
    turn = object.__new__(PlanTurn)
    turn.db = AsyncMock()
    turn.document_ids = set()
    turn.text = "请写一份编导稿。"
    turn._submitted_proposal = None
    turn._last_eval_meta = {}
    turn._stamp_presentation = AsyncMock()
    turn._stamp_turn_metadata = AsyncMock()
    turn.conversation_id = uuid4()
    turn.settled_pending = None
    turn.outcome = None
    turn._absorb = AsyncMock()
    turn._settle_pending_by_disposition = AsyncMock()

    created_kwargs: dict = {}

    async def fake_create_message(db, conv_id, role, content, **kwargs):
        created_kwargs.update({"role": role, "content": content, **kwargs})
        return SimpleNamespace(
            id=uuid4(),
            role=role,
            content=content,
            intent=kwargs.get("intent"),
            blocks=kwargs.get("blocks") or [],
            question=None,
            answer=None,
            attachments=[],
            created_at=datetime.now(UTC),
            updated_at=datetime.now(UTC),
            seq=2,
            turn_id=None,
            turn_state=None,
        )

    params = SubmitProposalArgs(
        awaiting_approval=True,
        document=DirectorDocument(
            title="promo-film-script.md",
            subtitle="16:9 · 84s · 60fps · EN",
            content="# Promo Film Script\n\n## Act 1\nNo timelines. Just direction.",
        ),
    )
    prose = "编导稿已写好，请直接点开审阅：[promo-film-script.md](#workbench:document/current)"

    with patch("app.chat.plan_turn._create_message", side_effect=fake_create_message):
        receipt = await turn._submit_proposal(params)
        assert receipt.ok and not receipt.persist and receipt.context_lifetime == "turn"
        assert not created_kwargs
        data = json.loads(receipt.text)
        assert data["document_id"] in turn.document_ids
        assert data["document_link"] == f"[promo-film-script.md](#workbench:document/{data['document_id']})"
        assert turn._document_feedback("[稿名](#workbench:document/doc-missing)")
        assert turn._document_feedback(prose) is None
        assistant_msg, _ = await turn.finish(LoopResult(prose=prose, tool_name=None, params=None, iterations=2))

    turn._stamp_presentation.assert_awaited_once_with(assistant_msg)
    turn._stamp_turn_metadata.assert_awaited_once_with(assistant_msg, completed=True)
    assert created_kwargs["intent"] == {"review_pause": True}
    blocks = created_kwargs["blocks"]
    assert len(blocks) == 1
    doc_block = blocks[0]
    assert doc_block["kind"] == "director_script"
    assert doc_block["id"].startswith("doc-")
    assert doc_block["title"] == "promo-film-script.md"
    assert doc_block["awaiting_approval"] is True
    assert f"#workbench:document/{doc_block['id']}" in created_kwargs["content"]
    assert "#workbench:document/current" not in created_kwargs["content"]

    # Replay aspect: conversation_messages injects the saved document into LLM context
    dialogue = conversation_messages([assistant_msg])
    assert len(dialogue) == 1
    assert "[Director Script: promo-film-script.md (16:9 · 84s · 60fps · EN)]" in dialogue[0]["content"]
    assert "## Act 1" in dialogue[0]["content"]

    # Projection aspect: TurnView receives the director_script block in delivery.blocks
    opening = SimpleNamespace(
        id=uuid4(),
        role="user",
        content="写一个宣传片编导稿",
        intent={},
        blocks=[],
        question=None,
        answer=None,
        attachments=[],
        created_at=datetime.now(UTC),
        updated_at=datetime.now(UTC),
        seq=1,
        turn_id=None,
        turn_state="completed",
    )
    assistant_msg.turn_id = opening.id
    projected = project_turn(
        opening,
        [opening, assistant_msg],
        latest=True,
        outputs={},
        jobs={},
        feedback={},
    )
    assert projected["delivery"]["blocks"][0]["block"]["kind"] == "director_script"
    assert projected["delivery"]["blocks"][0]["block"]["id"] == doc_block["id"]


@pytest.mark.asyncio
async def test_plan_turn_proposal_injects_inline_link_when_omitted_by_model():
    turn = object.__new__(PlanTurn)
    turn.db = AsyncMock()
    turn.document_ids = set()
    turn.text = "请写一份编导稿。"
    turn._submitted_proposal = None
    turn._last_eval_meta = {}
    turn._stamp_presentation = AsyncMock()
    turn._stamp_turn_metadata = AsyncMock()
    turn.conversation_id = uuid4()
    turn.settled_pending = None
    turn.outcome = None
    turn._absorb = AsyncMock()
    turn._settle_pending_by_disposition = AsyncMock()

    captured: dict = {}

    async def fake_create_message(db, conv_id, role, content, **kwargs):
        captured["content"] = content
        captured["blocks"] = kwargs.get("blocks") or []
        return SimpleNamespace(id=uuid4(), blocks=captured["blocks"], content=content)

    params = SubmitProposalArgs(
        awaiting_approval=True,
        document=DirectorDocument(
            title="品牌宣传片 · 编导脚本与分镜方案",
            subtitle="16:9 · 30s",
            content="# 品牌宣传片\n\n## 第一幕\n开场画面与旁白。",
        ),
    )
    with patch("app.chat.plan_turn._create_message", side_effect=fake_create_message):
        assert (await turn._submit_proposal(params)).ok
        await turn.finish(LoopResult(prose="完整编导脚本已经写好。\n\n看完直接告诉我哪里想调！",
                                     tool_name=None, params=None, iterations=2))

    doc_id = captured["blocks"][0]["id"]
    link = f"[品牌宣传片 · 编导脚本与分镜方案](#workbench:document/{doc_id})"
    assert f"完整方案已整理好：{link}" in captured["content"]
    assert captured["content"].startswith("完整编导脚本已经写好。\n\n看完直接告诉我哪里想调！\n\n")


def test_question_topic_does_not_choose_the_turn_boundary():
    from app.models.schemas import PlanAskArgs

    for slot in ("story_direction", "language", None):
        assert not PlanAskArgs(question="怎么开场？", slot=slot).inline
        assert not PlanAskArgs(question="怎么开场？", slot=slot, inline=False).inline
        assert PlanAskArgs(question="怎么开场？", slot=slot, inline=True).inline
