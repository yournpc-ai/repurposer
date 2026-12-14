from datetime import UTC, datetime
from importlib import import_module
from types import SimpleNamespace
from unittest.mock import AsyncMock, Mock
from uuid import uuid4

from sqlalchemy.dialects import postgresql

projects = import_module("app.pipeline.routes.projects")


async def test_list_project_conversations_prioritizes_session_states(monkeypatch):
    owner, project_id = SimpleNamespace(id=uuid4()), uuid4()
    monkeypatch.setattr(projects, "get_project_for_user", AsyncMock())
    now = datetime.now(UTC)
    working, approval, question, failed, idle, empty = ids = [uuid4() for _ in range(6)]
    conversations = [SimpleNamespace(id=cid, created_at=now, context=None, title=None) for cid in ids]
    questions = [(cid, {"options": ["yes"]}) for cid in (working, approval, question)]
    latest_user = [
        (working, "failed"),
        (approval, "settled"),
        (question, "failed"),
        (failed, "failed"),
        (idle, "settled"),
    ]
    latest_review = [
        (working, "pending"),
        (approval, "pending"),
        (question, None),
        (failed, "discussion"),
        (idle, "approved"),
    ]
    db = AsyncMock()
    db.scalars.side_effect = [conversations, [working], [], []]
    db.execute.side_effect = [
        Mock(all=Mock(return_value=[(cid, 1, now) for cid in ids[:-1]])),
        Mock(all=Mock(return_value=questions)),
        latest_user,
        latest_review,
    ]

    rows = await projects.list_project_conversations(project_id, db, owner)
    states = {row.id: (row.session_state, row.has_active_job, row.has_pending_question) for row in rows}
    assert states == {
        working: ("working", True, True),
        approval: ("awaiting_approval", False, True),
        question: ("awaiting_input", False, True),
        failed: ("failed", False, False),
        idle: ("idle", False, False),
        empty: ("idle", False, False),
    }
    # Queries both latest user turns and latest creative_review stamps (including assistant replies).
    assert db.execute.await_count == 4
    review_stmt = db.execute.await_args_list[3].args[0]
    sql = str(review_stmt.compile(dialect=postgresql.dialect(), compile_kwargs={"literal_binds": True}))
    assert "DISTINCT ON (messages.conversation_id)" in sql
    assert "messages.role = 'user'" not in sql
    assert "ORDER BY messages.conversation_id, messages.seq DESC NULLS LAST" in sql
