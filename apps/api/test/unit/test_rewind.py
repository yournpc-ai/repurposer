from uuid import uuid4

from app.chat.context import conversation_messages, model_history_rows
from app.models.tables import Message


def test_model_history_hides_retracted_rows_and_children_without_hiding_null_states():
    def opening(state):
        mid = uuid4()
        return Message(id=mid, turn_id=mid, turn_state=state, role="user", content="request")

    def reply(parent, state=None):
        return Message(
            id=uuid4(), turn_id=parent.id, turn_state=state, role="assistant", content="reply"
        )

    kept = opening("settled")
    visible = reply(kept)
    refused = opening("refused")
    withdrawn = opening("retracted")
    rows = [
        kept,
        visible,
        reply(kept, "retracted"),
        refused,
        reply(refused),
        withdrawn,
        reply(withdrawn),
    ]
    assert model_history_rows(rows) == [kept, visible]
    assert conversation_messages(rows) == [
        {"role": "user", "content": "request"},
        {"role": "assistant", "content": "reply"},
    ]
