"""Wave 5B-2 contract tests: creative_review slimming, plan_turn frame auto-attach, and schema alignment."""

from __future__ import annotations

import json
from contextlib import asynccontextmanager
from types import SimpleNamespace
from unittest.mock import AsyncMock
from uuid import uuid4

import pytest

from app.chat.creative_review import (
    Review,
    begin_review,
    decide,
    record_decision,
)
from app.chat.plan_turn import PlanTurn
from app.models.schemas import (
    CreativeCommitments,
    CreativeDecision,
    PlanAskArgs,
    ProposalRef,
    SubmitProposalArgs,
)


def _pending_review(*, doc_id: str = "doc-1", scope: str = "script") -> tuple[Review, ProposalRef]:
    pid, cid, wid, mid = uuid4(), uuid4(), uuid4(), uuid4()
    ref = ProposalRef(
        conversation_id=cid,
        message_id=mid,
        document_id=doc_id,
        scope=scope,
        base_version_id=None,
        digest="a" * 64,
    )
    review = Review(
        basis=CreativeCommitments(project_id=pid, conversation_id=cid, work_id=wid),
        status="pending",
        pending=ref,
    )
    return review, ref


def test_decide_autofills_blank_quote_from_opening_and_rejects_both_blank():
    review, ref = _pending_review()
    long_text = "  " + ("按这个方案直接开始制作吧！" * 30) + "  "
    opening = SimpleNamespace(id=uuid4(), content=long_text, intent={})

    decide(review, CreativeDecision(kind="approve", document_id=ref.document_id), opening)
    assert review.status == "approved"
    assert review.decision is not None
    assert review.decision.quote == long_text.strip()[:240].strip()

    empty_review, empty_ref = _pending_review()
    blank_opening = SimpleNamespace(id=uuid4(), content="   ", intent={})
    with pytest.raises(ValueError, match="Summarize or cite"):
        decide(empty_review, CreativeDecision(kind="approve", document_id=empty_ref.document_id), blank_opening)


def test_decide_autobinds_omitted_document_id_and_still_rejects_wrong_id():
    review, ref = _pending_review(doc_id="doc-current")
    opening = SimpleNamespace(id=uuid4(), content="这份脚本没问题，开始剪吧。", intent={})

    # Explicit wrong document_id MUST still be rejected.
    with pytest.raises(ValueError, match="not the current proposal"):
        decide(
            review,
            CreativeDecision(kind="approve", document_id="doc-wrong", quote=opening.content),
            opening,
        )
    assert review.status == "pending" and review.pending == ref

    # Omitting document_id binds cleanly to the single pending proposal.
    decide(review, CreativeDecision(kind="approve", quote=opening.content), opening)
    assert review.status == "approved"
    assert review.pending is None
    assert review.basis.approved == ref
    assert review.decision is not None and review.decision.document_id == "doc-current"


def test_decide_allows_concise_skip_review_and_still_requires_both_tracks_for_final_script():
    pid, cid, wid = uuid4(), uuid4(), uuid4()
    review = Review(basis=CreativeCommitments(project_id=pid, conversation_id=cid, work_id=wid))
    opening = SimpleNamespace(id=uuid4(), content="冲", intent={})

    decide(review, CreativeDecision(kind="skip_review", quote="冲"), opening)
    assert review.status == "direct"
    assert review.basis.exception == "skip_review"
    assert review.can_make is True

    # final_script MUST still require both distinct picture and sound tracks.
    final_review = Review(basis=CreativeCommitments(project_id=pid, conversation_id=cid, work_id=wid))
    script_opening = SimpleNamespace(id=uuid4(), content="按定稿直接做", intent={})
    with pytest.raises(ValueError, match="actual picture and sound"):
        decide(
            final_review,
            CreativeDecision(kind="final_script", quote="按定稿直接做", sound="纯口播"),
            script_opening,
        )
    with pytest.raises(ValueError, match="actual picture and sound"):
        decide(
            final_review,
            CreativeDecision(kind="final_script", quote="按定稿直接做", picture="相同", sound="相同"),
            script_opening,
        )
    decide(
        final_review,
        CreativeDecision(
            kind="final_script",
            quote="按定稿直接做",
            picture="0-3s 收据特写",
            sound="静音",
        ),
        script_opening,
    )
    assert final_review.status == "direct" and final_review.basis.exception == "final_script"


@pytest.mark.asyncio
async def test_record_decision_idempotent_on_same_approve_and_rejects_conflict(monkeypatch):
    review, ref = _pending_review(doc_id="doc-42")
    opening_id = uuid4()
    opening = SimpleNamespace(
        id=opening_id,
        conversation_id=review.basis.conversation_id,
        content="可以",
        turn_state="in_flight",
        intent={},
    )
    decide(review, CreativeDecision(kind="approve", document_id=ref.document_id, quote="可以"), opening)
    review.stamp(opening)

    @asynccontextmanager
    async def fake_session():
        yield SimpleNamespace(commit=AsyncMock())

    monkeypatch.setattr("app.models.database.AsyncSessionLocal", fake_session)
    monkeypatch.setattr(
        "app.chat.service._lock_turn_for_transcript_write",
        AsyncMock(return_value=opening),
    )

    turn = SimpleNamespace(
        turn_id=opening_id,
        conversation_id=review.basis.conversation_id,
        project=SimpleNamespace(id=review.basis.project_id),
        db=None,
        pending_q=None,
        creative_question=None,
        working={},
    )

    # Idempotent: paraphrased quote and omitted document_id.
    await record_decision(turn, CreativeDecision(kind="approve", quote="User approved the script"))
    # Idempotent: matching explicit document_id with paraphrased quote.
    await record_decision(
        turn, CreativeDecision(kind="approve", document_id="doc-42", quote="Approved draft")
    )

    # Conflicting kind MUST still be rejected.
    with pytest.raises(ValueError, match="already has a creative decision"):
        await record_decision(turn, CreativeDecision(kind="revise", quote="Actually change scene 1"))

    # Conflicting explicit document_id MUST still be rejected.
    with pytest.raises(ValueError, match="already has a creative decision"):
        await record_decision(
            turn, CreativeDecision(kind="approve", document_id="doc-other", quote="Approved")
        )

    # Conflicting limit escalation MUST still be rejected.
    review.basis.limit = "preview"
    review.stamp(opening)
    with pytest.raises(ValueError, match="already has a creative decision"):
        await record_decision(
            turn, CreativeDecision(kind="approve", limit="delivery", quote="Approved")
        )


@pytest.mark.asyncio
async def test_begin_review_does_not_auto_approve_legacy_final_script_regex():
    project = SimpleNamespace(id=uuid4(), user_id=uuid4())
    opening = SimpleNamespace(
        id=uuid4(),
        conversation_id=uuid4(),
        seq=1,
        content="按定稿做：0-3秒白字黑底标题，3-6秒切产品镜头，全程静音。",
        mentions=[],
        attachments=[],
        intent={},
    )

    class _EmptyScalars:
        def all(self):
            return []

    db = SimpleNamespace(scalars=AsyncMock(return_value=_EmptyScalars()), get=AsyncMock(return_value=None))
    review = await begin_review(db, project, opening, [], {})
    assert review.status == "discussion"
    assert review.decision is None
    assert review.can_make is False


@pytest.mark.asyncio
async def test_submit_proposal_auto_attaches_unpublished_frame_unless_failed(monkeypatch):
    frame_id = uuid4()
    pid, cid, wid = uuid4(), uuid4(), uuid4()

    def make_turn(*, frame_failed: bool) -> PlanTurn:
        turn = PlanTurn.__new__(PlanTurn)
        turn.db = SimpleNamespace(get=AsyncMock(return_value=SimpleNamespace(id=uuid4(), intent={})))
        turn.project = SimpleNamespace(id=pid)
        turn.turn_id = uuid4()
        turn.text = "做一支品牌宣传片。"
        turn.creative_review = Review(basis=CreativeCommitments(project_id=pid, conversation_id=cid, work_id=wid))
        turn.creative_facts = {}
        turn.document_ids = set()
        turn._submitted_proposal = None
        turn._video_base_ref = None
        turn.unpublished_frame = frame_id
        turn.frame_failed = frame_failed
        turn._missing_document = False
        turn._absorb = AsyncMock(return_value=None)
        turn._settle_pending_by_disposition = AsyncMock(return_value=None)
        return turn

    seen_frame_ids: list[list] = []

    async def fake_proposal_material(db, project, opening_id, review, args):
        seen_frame_ids.append(list(args.frame_ids))
        frames = [{"snapshot_id": str(sid), "digest": "a" * 64} for sid in args.frame_ids]
        return {"frames": frames, "evidence": {}}

    monkeypatch.setattr("app.chat.creative_review.ensure_current_opening", AsyncMock(return_value=None))
    monkeypatch.setattr("app.chat.creative_review.proposal_material", fake_proposal_material)

    params = SubmitProposalArgs(
        document={"title": "Sunlight", "content": "Warm light across the desk for 3 seconds."},
        awaiting_approval=True,
        review_scope="script",
    )

    # Case 1: frame_failed=False -> auto-attaches unpublished_frame and returns frame_ids in receipt.
    turn_ok = make_turn(frame_failed=False)
    obs_ok = await turn_ok._submit_proposal(params)
    assert obs_ok.ok is True
    payload_ok = json.loads(obs_ok.text)
    assert seen_frame_ids[-1] == [frame_id]
    assert payload_ok["frame_count"] == 1
    assert payload_ok["frame_ids"] == [str(frame_id)]
    assert turn_ok.unpublished_frame is None

    # Case 2: frame_failed=True -> does NOT auto-attach unpublished_frame.
    turn_failed = make_turn(frame_failed=True)
    obs_failed = await turn_failed._submit_proposal(params)
    assert obs_failed.ok is True
    payload_failed = json.loads(obs_failed.text)
    assert seen_frame_ids[-1] == []
    assert payload_failed["frame_count"] == 0
    assert "frame_ids" not in payload_failed


def test_schema_alignment_for_plan_ask_args_and_creative_decision():
    options_desc = PlanAskArgs.model_fields["options"].description or ""
    items_desc = PlanAskArgs.model_fields["items"].description or ""
    assert "audio_ref" in options_desc
    assert "search_music" in options_desc and "search_voices" in options_desc
    assert "1–3" in items_desc
    assert "问卷" in items_desc

    # CreativeDecision.quote defaults to "" so omitting/blanking passes schema validation.
    d_omitted = CreativeDecision(kind="approve")
    assert d_omitted.quote == ""
    d_blank = CreativeDecision(kind="approve", quote="   ")
    assert d_blank.quote == ""
