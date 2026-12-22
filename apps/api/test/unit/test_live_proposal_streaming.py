"""Unit tests for live proposal streaming delivery (eliminating mid-paragraph CoverFlow pop-in)."""

from __future__ import annotations

from datetime import UTC, datetime
from types import SimpleNamespace
from unittest.mock import AsyncMock, patch
from uuid import uuid4

import pytest

from app.chat.style_frames import presented_frame
from app.chat.turn_projection import project_turn, turn_changes


def _msg(
    *,
    role: str,
    content: str = "",
    seq: int = 1,
    turn_id=None,
    turn_state: str = "in_flight",
    intent: dict | None = None,
    blocks: list | None = None,
):
    mid = uuid4()
    return SimpleNamespace(
        id=mid,
        conversation_id=uuid4(),
        role=role,
        content=content,
        seq=seq,
        turn_id=turn_id or mid,
        turn_state=turn_state,
        intent=intent or {},
        blocks=blocks or [],
        question=None,
        answer=None,
        attachments=[],
        created_at=datetime(2026, 12, 23, 4, 40, seq, tzinfo=UTC),
        updated_at=datetime(2026, 12, 23, 4, 40, seq, tzinfo=UTC),
    )


def test_project_turn_emits_live_proposal_during_streaming_final_and_avoids_duplicates_on_settle():
    frame = {
        "snapshot_id": str(uuid4()),
        "digest": "sha256:abc",
        "input_digest": "sha256:in",
        "sources": [],
        "width": 1920,
        "height": 1080,
        "at_seconds": 0.0,
        "intent": "00:00 · Opening",
        "kind": "illustration",
    }
    doc_block = {
        "kind": "director_script",
        "id": "doc-live123456",
        "title": "《大脑的马拉松》",
        "subtitle": "约 77s",
        "content": "完整脚本",
        "awaiting_approval": True,
        "review_scope": "script",
        "frames": [frame],
    }
    opening = _msg(
        role="user",
        content="帮我剪这条科普",
        seq=1,
        turn_state="in_flight",
        intent={
            "language": "zh",
            "live_proposal": {
                "project_id": str(uuid4()),
                "work_id": str(uuid4()),
                "base_version_id": None,
                "block": doc_block,
                "frames": [frame],
            },
        },
    )
    partial = _msg(
        role="assistant",
        content="按你选的方向，先看 5 帧：\n\n![00:00 · Opening](#workbench:frame/" + frame["snapshot_id"] + ")\n\n完整稿件：[《大脑的马拉松》](#workbench:document/doc-live123456)",
        seq=2,
        turn_id=opening.id,
        intent={"type": "partial"},
    )

    before_stream = project_turn(opening, [], latest=True, outputs={}, jobs={}, feedback={})
    assert before_stream["status"] == "working"
    assert before_stream["delivery"]["blocks"] == [{"message_id": str(opening.id), "block": doc_block}]

    during_stream = project_turn(opening, [partial], latest=True, outputs={}, jobs={}, feedback={})
    assert during_stream["status"] == "streaming_final"
    assert during_stream["delivery"]["blocks"] == [{"message_id": str(partial.id), "block": doc_block}]

    patches = list(turn_changes(before_stream, during_stream))
    assert any(name == "delivery.set" for name, _ in patches)

    # Once settled with a real persisted director_script block, no duplicate live block is appended.
    settled_opening = _msg(
        role="user",
        content="帮我剪这条科普",
        seq=1,
        turn_state="settled",
        intent=opening.intent,
    )
    settled_reply = _msg(
        role="assistant",
        content=partial.content,
        seq=3,
        turn_id=settled_opening.id,
        intent={"review_pause": True},
        blocks=[doc_block],
    )
    after_settle = project_turn(settled_opening, [settled_reply], latest=True, outputs={}, jobs={}, feedback={})
    assert after_settle["status"] == "completed"
    assert len(after_settle["delivery"]["blocks"]) == 1
    assert after_settle["delivery"]["blocks"][0]["message_id"] == str(settled_reply.id)


@pytest.mark.asyncio
async def test_presented_frame_allows_live_proposal_in_flight_and_blocks_unsubmitted():
    project_id = uuid4()
    work_id = uuid4()
    opening_id = uuid4()
    snap_id = uuid4()
    other_snap_id = uuid4()
    project = SimpleNamespace(id=project_id, user_id=uuid4())

    frame_dict = {
        "snapshot_id": str(snap_id),
        "digest": "sha256:aaa",
        "input_digest": "sha256:bbb",
        "sources": [],
        "width": 1920,
        "height": 1080,
        "at_seconds": 0.0,
        "intent": "00:00 · Hook",
        "kind": "illustration",
    }
    snap_submitted = SimpleNamespace(
        id=snap_id,
        meta={
            "proposal_frame": {
                "opening_id": str(opening_id),
                "work_id": str(work_id),
                "base_version_id": None,
                "frame": frame_dict,
            }
        },
    )
    snap_unsubmitted = SimpleNamespace(
        id=other_snap_id,
        meta={
            "proposal_frame": {
                "opening_id": str(opening_id),
                "work_id": str(work_id),
                "base_version_id": None,
                "frame": {**frame_dict, "snapshot_id": str(other_snap_id)},
            }
        },
    )
    opening = SimpleNamespace(
        id=opening_id,
        conversation_id=uuid4(),
        turn_state="in_flight",
        intent={
            "live_proposal": {
                "project_id": str(project_id),
                "work_id": str(work_id),
                "base_version_id": None,
                "frames": [frame_dict],
            }
        },
    )

    class _FakeDb:
        async def get(self, model, pk, **_kwargs):
            if pk == snap_id:
                return snap_submitted
            if pk == other_snap_id:
                return snap_unsubmitted
            if pk == opening_id:
                return opening
            return None

    fake_frame_obj = SimpleNamespace(model_dump=lambda mode="json": frame_dict)
    other_frame_obj = SimpleNamespace(
        model_dump=lambda mode="json": {**frame_dict, "snapshot_id": str(other_snap_id)}
    )

    async def _fake_check(_db, _proj, snap):
        if snap is snap_submitted:
            return fake_frame_obj, SimpleNamespace()
        return other_frame_obj, SimpleNamespace()

    with patch("app.chat.style_frames.check_receipt", side_effect=_fake_check):
        got_snap, got_opening, _ = await presented_frame(_FakeDb(), project, snap_id)
        assert got_snap is snap_submitted
        assert got_opening is opening

        with pytest.raises(ValueError, match="not been presented"):
            await presented_frame(_FakeDb(), project, other_snap_id)


def test_project_turn_keeps_focus_active_label_during_thinking_gaps():
    opening = _msg(
        role="user",
        content="改一下第一帧景深",
        seq=1,
        turn_state="in_flight",
        intent={"language": "zh", "focus": "重绘 5 张风格帧", "focus_seq": 2},
    )
    tool_done = _msg(
        role="assistant",
        content="",
        seq=2,
        turn_id=opening.id,
        intent={
            "type": "activity",
            "frame": {
                "tool_name": "extract_subject",
                "call_id": "tc-1",
                "call_state": "done",
                "status": "completed",
                "label": "已保存透明抠图",
                "duration_ms": 5000,
            },
        },
    )
    projected = project_turn(opening, [tool_done], latest=True, outputs={}, jobs={}, feedback={})
    items = projected["work"]["items"]
    assert items[-1]["kind"] == "action_run"
    assert items[-1]["status"] == "thinking"
    assert items[-1]["active_label"] == "重绘 5 张风格帧"
