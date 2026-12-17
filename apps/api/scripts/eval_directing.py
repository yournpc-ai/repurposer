"""Inspect a saved Chat SSE response and its turn trace offline. Never calls a provider."""

import argparse
import json
import re
from pathlib import Path

import yaml

from scripts.eval_chat_e2e import check_internal_id_leaks, parse_sse_frames

FIXTURES = Path(__file__).resolve().parents[1] / "test" / "fixtures" / "directing"
SUITE = yaml.safe_load((FIXTURES / "cases.yaml").read_text())
CASES = SUITE["cases"]

# Check attempted calls too. A rejected write is still a bad directing decision.
BEFORE_PRODUCTION = {
    "submit_proposal",
    "resolve_pending_question",
    "record_creative_decision",
    "ask_user",
    "update_focus",
    "update_steps",
    "load_skill",
    "read_skill_reference",
    "read_skill_demo",
    "list_skill_shots",
    "get_skill_preview",
    "prepare_video_materials",
    "probe_reference_video",
    "analyze_brand",
    "get_web_page",
    "search_web",
    "search_music",
    "search_voices",
    "search_stock_media",
    "inspect_source_frames",
    "render_style_frame",
    "read_style_frame",
    "inspect_clip",
    "inspect_timeline",
    "compare_video_frames",
    "read_conversation_context",
}


def inspect_turn(case, turn, events):
    end = case["end"]
    spans = [e for e in events if e["event"] == "tool_span"]
    accepted = [s["tool_name"] for s in spans if s["ok"]]
    attempted = {s["tool_name"] for s in spans}
    attempted.update(
        call["name"] for e in events if e["event"] == "llm_exchange" for call in e["tool_calls"]
    )
    docs = [
        item["block"]
        for item in (turn.get("delivery") or {}).get("blocks", [])
        if item["block"]["kind"] == "director_script"
    ]
    reply = (turn.get("final_reply") or {}).get("text", "")
    visible = "\n".join(
        [reply, *(d.get(k) or "" for d in docs for k in ("title", "subtitle", "content"))]
    )
    checks = {
        "opening": turn["user"]["text"] == case["input"],
        "trace": bool(events)
        and all(e.get("turn_id") == turn["turn_id"] for e in events)
        and events[-1]["event"] == "turn_summary"
        and not events[-1].get("truncated")
        and len(spans) == events[-1]["tool_count"],
        "required": set(case.get("required", [])) <= set(accepted),
        "handoff": (
            turn["status"] == ("awaiting_user_reply" if end == "ask" else "completed")
            and bool(turn.get("active_dock")) == (end == "ask")
        ),
        "no_internal_labels": not check_internal_id_leaks(visible)
        and not re.search(
            r"\b(ask_user|submit_proposal|resolve_pending_question|load_skill|review_pause|director_script|generate_voice|insert_program|awaiting_approval)\b",
            visible,
        ),
    }
    if end == "draft":
        changes = {
            "insert_text",
            "insert_visual",
            "insert_shape",
            "insert_program",
            "edit_text",
            "insert_audio",
        }
        checks["draft_only"] = (
            not docs
            and not attempted.intersection(
                {
                    "export_video",
                    "generate_image",
                    "generate_video",
                    "generate_voice",
                    "design_voice",
                }
            )
            and any(
                s["ok"] and s["tool_name"] in changes and s.get("produced_version") for s in spans
            )
        )
    else:
        checks["before_production"] = attempted <= BEFORE_PRODUCTION
        if case.get("without_method"):
            checks["without_method"] = "load_skill" not in attempted
        checks["terminal"] = bool(accepted) and accepted[-1] == (
            "ask_user" if end == "ask" else "submit_proposal"
        )
        if end == "ask":
            checks["clarification"] = not docs and accepted.count("ask_user") == 1
        else:
            checks["document"] = (
                "ask_user" not in attempted
                and len(docs) == 1
                and bool(docs[0]["content"].strip())
                and docs[0]["awaiting_approval"] is (end == "review")
                and f"(#workbench:document/{docs[0]['id']})" in reply
            )
    return {
        "failed": [key for key, ok in checks.items() if not ok],
        "attempted": sorted(attempted),
        "human_review": case["judge"],
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("case", nargs="?", choices=CASES)
    parser.add_argument("--sse", type=Path)
    parser.add_argument("--trace", type=Path)
    args = parser.parse_args()
    if args.sse or args.trace:
        if not (args.case and args.sse and args.trace):
            parser.error("Supply case, --sse and --trace together.")
        frames = parse_sse_frames(args.sse.read_text())
        if not frames or frames[-1][0] != "turn.settled":
            parser.error("Missing settled turn.")
        events = [json.loads(line) for line in args.trace.read_text().splitlines() if line.strip()]
        report = inspect_turn(CASES[args.case], frames[-1][1]["turn"], events)
        print(json.dumps(report, ensure_ascii=False, indent=2))
        return int(bool(report["failed"]))
    print(
        yaml.safe_dump(
            CASES[args.case] if args.case else CASES, allow_unicode=True, sort_keys=False
        )
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
