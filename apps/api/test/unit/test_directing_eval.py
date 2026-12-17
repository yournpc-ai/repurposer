"""Adversarial traces for the offline evaluator, independent of prompt wording."""

import pytest

from scripts.eval_directing import CASES, inspect_turn


def review():
    turn = {
        "turn_id": "t",
        "user": {"text": CASES["name"]["input"]},
        "status": "completed",
        "final_reply": {"text": "你想让[付款之后](#workbench:document/doc-a)的尾音再多留一拍吗？"},
        "delivery": {
            "blocks": [
                {
                    "block": {
                        "kind": "director_script",
                        "id": "doc-a",
                        "awaiting_approval": True,
                        "content": "（画面 · 手指停在付款键上。）",
                    }
                }
            ]
        },
    }
    events = [
        {"turn_id": "t", "event": "tool_span", "tool_name": "submit_proposal", "ok": True},
        {"turn_id": "t", "event": "turn_summary", "tool_count": 1},
    ]
    return turn, events


@pytest.mark.parametrize(
    "name",
    [
        "generate_voice",
        "generate_image",
        "extract_subject",
        "configure_timeline",
        "insert_text",
        "instantiate_template",
        "freeze_director_ledger",
        "export_video",
    ],
)
def test_detects_premature_attempt_even_when_rejected_before_dispatch(name):
    turn, events = review()
    events.insert(0, {"turn_id": "t", "event": "llm_exchange", "tool_calls": [{"name": name}]})
    assert inspect_turn(CASES["name"], turn, events)["failed"] == ["before_production"]


def test_an_unrelated_or_incomplete_trace_cannot_certify_a_review():
    turn, events = review()
    assert "trace" in inspect_turn(CASES["name"], turn, [])["failed"]
    events[0]["turn_id"] = "other"
    assert "trace" in inspect_turn(CASES["name"], turn, events)["failed"]
    events[0]["turn_id"] = "t"
    events[-1]["truncated"] = True
    assert "trace" in inspect_turn(CASES["name"], turn, events)["failed"]


def test_wrong_document_link_and_private_label_are_visible_in_failures():
    turn, events = review()
    turn["final_reply"]["text"] = "看[这份](#workbench:document/doc-old)"
    turn["delivery"]["blocks"][0]["block"]["content"] += " review_pause"
    report = inspect_turn(CASES["name"], turn, events)
    assert set(report["failed"]) == {"no_internal_labels", "document"}
