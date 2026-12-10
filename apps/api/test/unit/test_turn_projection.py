from datetime import datetime, timedelta, timezone
from types import SimpleNamespace
from uuid import uuid4

import pytest

from app.agents.tool_loop import RoundSpeech
from app.chat.editor import project_editor_reply
from app.chat.turn_projection import project_turn, turn_changes

EPOCH = datetime(2025, 1, 1, tzinfo=timezone.utc)


def message(seq, at, intent, content="", **fields):
    data = dict(
        id=uuid4(),
        seq=seq,
        intent=intent,
        content=content,
        role="assistant",
        created_at=EPOCH + timedelta(seconds=at),
        updated_at=None,
        blocks=[],
        attachments=[],
        question=None,
        answer=None,
        turn_state=None,
    )
    return SimpleNamespace(**{**data, **fields})


def read(seq, tool):
    return message(seq, seq, {"type": "activity", "frame": {"tool_name": tool, "status": "completed"}})


def test_journal_merges_reads_and_excludes_wait_from_the_final_timer():
    opening = message(1, 0, {}, "剪一个片", role="user", turn_state="in_flight")
    rows = [opening, read(2, "prepare_video_materials"), read(3, "search_music")]

    def project():
        return project_turn(opening, rows, latest=True, outputs={}, jobs={}, feedback={})

    live = project()
    (action,) = live["work"]["items"]
    assert action["status"] == "thinking" and action["summary"] == "解析素材、检索配乐"
    assert len(action["calls"]) == 2
    rows.append(message(4, 4, {"type": "interim_prose"}, "先剪开头。"))
    rows.append(read(5, "configure_timeline"))
    question = message(6, 6, {"inline": True}, question={"question": "继续吗？", "options": []})
    rows.append(question)
    waiting = project()
    assert waiting["active_dock"]["inline"] and waiting["work"]["elapsed_ms"] == 6000
    question.answer = {
        "kind": "freeform",
        "text": "继续",
        "answered_at": (EPOCH + timedelta(seconds=96)).isoformat(),
    }
    rows.append(message(7, 98, {"type": "partial"}, "完成"))
    replying = project()
    assert replying["work"]["elapsed_ms"] == 8000 and replying["work"]["collapsed"]
    assert [i["kind"] for i in replying["work"]["items"]] == [
        "action_run",
        "note",
        "action_run",
        "inline_ask",
    ]
    names = [event for event, _ in turn_changes(waiting, replying)]
    assert names.index("work.collapse") < names.index("reply.delta")
    before = replying
    rows[-1].content += " 🎬"
    (delta,) = [
        data["reply_delta"] for event, data in turn_changes(before, project()) if event == "reply.delta"
    ]
    assert (delta["offset"], delta["text"]) == (2, " 🎬")


@pytest.mark.asyncio
async def test_round_classifies_at_tool_name_and_releases_final_at_window():
    notes, deltas = [], []
    make = lambda working: RoundSpeech(
        working=working,
        project=None,
        emit=deltas.append,
        note=notes.append,
        on_tool=None,
        tools=[SimpleNamespace(name="read", terminal=False)],
    )
    first = make(False)
    await first.delta("Checking ")
    assert deltas == []  # iter 0 holds prose until tool vs final is known (no fake Worked flash)
    await first.tool("read")
    assert notes == ["Checking"]
    working = make(True)
    await working.delta("一" * 80)
    await working.delta("字")
    assert deltas == []  # held while working so WorkFold stays live until settled
    await working.finish([])
    assert deltas[-1] == "一" * 80 + "字"
    brief = make(True)
    await brief.delta("完成")
    await brief.finish([])
    assert deltas[-1] == "完成"
    stage = make(True)
    await stage.delta("确认字幕")
    await stage.tool("read")
    assert notes[-1] == "确认字幕" and "确认字幕" not in deltas


@pytest.mark.asyncio
async def test_redaction_across_every_packet_and_workbench_markdown():
    token = "a5c88812-0a03-5777-99eb-32b441b0540c"
    link = f"[视频详情](#workbench:output/{token})"
    text = f"查看 {token} 和 obj_secret 然后打开 {link}。"
    pieces = []
    speech = RoundSpeech(
        working=False,
        project=lambda s: project_editor_reply(s, {}, "中文"),
        emit=pieces.append,
        on_tool=None,
    )
    for char in text:
        await speech.delta(char)
    await speech.finish([])
    assert "".join(pieces) == f"查看 该项目 和 该项目 然后打开 {link}。"


def test_stopped_plan_stays_visible_until_the_next_opening():
    steps = [{"title": "Mix the soundtrack", "status": "in_progress"}]
    opening = message(1, 0, {"steps": steps}, role="user", turn_state="cancelled")
    args = dict(outputs={}, jobs={}, feedback={})
    current = project_turn(opening, [opening], latest=True, **args)
    past = project_turn(opening, [opening], latest=False, **args)
    assert current["work"]["steps"] == [{"title": "Mix the soundtrack", "status": "stopped"}]
    assert not current["work"]["collapsed"] and past["work"]["collapsed"]
    assert past["final_reply"]["role"] == "stopped"


def test_resumed_opening_steps_are_never_overwritten_by_stale_recovery_row():
    resumed_steps = [
        {"title": "搭出初版时间线", "status": "done"},
        {"title": "审片并按重拍精修", "status": "in_progress"},
    ]
    stale_recovery_steps = [
        {"title": "搭出初版时间线", "status": "done"},
        {"title": "审片并按重拍精修", "status": "stopped"},
    ]
    opening = message(
        1, 0, {"steps": resumed_steps, "resume_after_seq": 3}, "继续", role="user", turn_state="in_flight"
    )
    recovery = message(2, 5, {"type": "editor_recovery", "steps": stale_recovery_steps}, "本轮已中断。")
    projected = project_turn(opening, [opening, recovery], latest=True, outputs={}, jobs={}, feedback={})
    assert projected["status"] == "working"
    assert projected["work"]["steps"] == resumed_steps


@pytest.mark.asyncio
async def test_meta_tools_and_ask_user_hold_framing_prose_until_question_settles():
    notes, deltas = [], []
    tools = [
        SimpleNamespace(name="update_steps", terminal=False, presentation=SimpleNamespace(kind="steps")),
        SimpleNamespace(name="update_focus", terminal=False, presentation=SimpleNamespace(kind="focus")),
        SimpleNamespace(name="ask_user", terminal=True, presentation=None),
    ]
    speech = RoundSpeech(
        working=True,
        project=None,
        emit=deltas.append,
        note=notes.append,
        on_tool=None,
        tools=tools,
    )
    await speech.delta("三个风格方向供你选择。" + "细节说明" * 30)
    await speech.tool("update_steps")
    await speech.tool("ask_user")
    await speech.finish([SimpleNamespace(name="update_steps"), SimpleNamespace(name="ask_user")])
    assert notes == []
    # ask_user settles framing prose + dock atomically once validated, so no partial delta leaks early
    assert deltas == []


def test_live_focus_surfaces_on_running_work_and_yields_to_export():
    opening = message(
        1, 0, {"focus": "正在压缩时长并重排技术段"}, "精修片子", role="user", turn_state="in_flight"
    )
    active_edit = message(2, 2, {"type": "activity", "frame": {"tool_name": "extract_subject", "status": "active"}})
    live = project_turn(opening, [opening, active_edit], latest=True, outputs={}, jobs={}, feedback={})
    run = live["work"]["items"][0]
    assert run["active_label"] == "正在压缩时长并重排技术段"
    assert run["summary"] == "主体抠像"

    active_export = message(3, 5, {"type": "activity", "frame": {"tool_name": "export_video", "status": "active"}})
    exporting = project_turn(opening, [opening, active_export], latest=True, outputs={}, jobs={}, feedback={})
    assert exporting["work"]["items"][0]["active_label"] == "导出成片"


def test_pure_thinking_freezes_at_the_persisted_first_character():
    opening = message(1, 0, {}, "Hello", role="user", turn_state="in_flight")
    start = int(EPOCH.timestamp() * 1000)
    args = dict(latest=True, outputs={}, jobs={}, feedback={})
    live = project_turn(opening, [opening], **args)
    assert live["work"] == {"started_at_ms": start, "elapsed_ms": 0, "collapsed": False, "items": []}

    partial = message(2, 2.125, {"type": "partial"}, "H", updated_at=EPOCH + timedelta(seconds=5))
    streaming = project_turn(opening, [opening, partial], **args)
    assert streaming["status"] == "streaming_final"
    assert streaming["work"] == {**live["work"], "elapsed_ms": 2125, "collapsed": True}
    collapse, delta = turn_changes(live, streaming)
    assert collapse[0] == "work.collapse" and collapse[1]["work_meta"]["started_at_ms"] == start
    assert delta[0] == "reply.delta" and delta[1]["reply_delta"]["text"] == "H"

    opening.turn_state = "settled"
    final = message(3, 8, {"reply_started_at": partial.created_at.isoformat()}, "Hello")
    assert project_turn(opening, [opening, final], **args)["work"] == streaming["work"]


def test_projection_skips_not_executed_noise_empty_candidates_and_preserves_done_runs():
    opening = message(1, 0, {}, "Make a promo", role="user", turn_state="failed")
    skipped = message(
        2, 1,
        {"type": "activity", "frame": {"tool_name": "search_stock_media", "status": "cancelled", "call_state": "not_executed"}},
    )
    empty_stock = message(
        3, 2,
        {"type": "candidates_log", "events": [{"kind": "stock_set", "candidate_set_id": "set-empty", "topic": "coffee", "members": []}]},
    )
    done_preview = read(4, "preview_range")
    err = message(5, 6, {"type": "turn_failed"}, "The AI service is busy right now")

    projected = project_turn(
        opening,
        [opening, skipped, empty_stock, done_preview, err],
        latest=True,
        outputs={},
        jobs={},
        feedback={},
    )
    assert "delivery" not in projected
    assert len(projected["work"]["items"]) == 1
    run = projected["work"]["items"][0]
    assert [c["tool_name"] for c in run["calls"]] == ["preview_range"]
    assert run["status"] == "done"


def test_seal_closes_leftover_active_calls_on_settled_turn():
    opening = message(1, 0, {}, "Make a promo", role="user", turn_state="settled")
    dangling = message(
        2, 1,
        {"type": "activity", "frame": {"tool_name": "search_stock_media", "status": "active", "key": "chat.activity.videoMaterials"}},
    )
    projected = project_turn(opening, [opening, dangling], latest=True, outputs={}, jobs={}, feedback={})
    call = projected["work"]["items"][0]["calls"][0]
    assert call["status"] == "cancelled"
    assert "key" not in call


def test_recovered_internal_tool_failures_are_hidden_while_receipts_and_terminal_failures_stay():
    opening = message(1, 0, {}, "Cut a UK montage", role="user", turn_state="in_flight")
    failed_inspect = message(
        2, 1,
        {"type": "activity", "frame": {"tool_name": "inspect_source_frames", "status": "failed"}},
    )
    note = message(3, 2, {"type": "interim_prose"}, "Adjusting the cut.")
    failed_crop = message(
        4, 3,
        {"type": "activity", "frame": {"tool_name": "insert_visual", "status": "failed"}},
    )
    ok_preview = read(5, "preview")

    live = project_turn(
        opening,
        [opening, failed_inspect, note, failed_crop, ok_preview],
        latest=True,
        outputs={},
        jobs={},
        feedback={},
    )
    # Cross-run / cross-tool internal failures are silently hidden once subsequent work succeeds.
    runs = [item for item in live["work"]["items"] if item["kind"] == "action_run"]
    assert len(runs) == 1
    assert [c["tool_name"] for c in runs[0]["calls"]] == ["preview"]

    # Terminal unrecovered failure on a failed turn remains visible.
    failed_opening = message(1, 0, {}, "Cut a UK montage", role="user", turn_state="failed")
    terminal_fail = message(
        6, 6,
        {"type": "activity", "frame": {"tool_name": "review_video", "status": "failed"}},
    )
    failed_turn = project_turn(
        failed_opening,
        [failed_opening, failed_inspect, ok_preview, terminal_fail],
        latest=True,
        outputs={},
        jobs={},
        feedback={},
    )
    failed_calls = failed_turn["work"]["items"][0]["calls"]
    assert [(c["tool_name"], c["status"]) for c in failed_calls] == [
        ("preview", "completed"),
        ("review_video", "failed"),
    ]

    # Failed media/export receipt stays visible even when a later call succeeds.
    receipt_fail = message(
        2, 1,
        {
            "type": "activity",
            "frame": {
                "tool_name": "export_video",
                "status": "failed",
                "receipt": {"status": "quality_blocked", "role": "export"},
            },
        },
    )
    with_receipt = project_turn(
        opening,
        [opening, receipt_fail, ok_preview],
        latest=True,
        outputs={},
        jobs={},
        feedback={},
    )
    assert [c["tool_name"] for c in with_receipt["work"]["items"][0]["calls"]] == [
        "export_video",
        "preview",
    ]


def test_projection_uses_activity_variant_labels_and_hides_stock_candidates():
    opening = message(1, 0, {}, "给 https://www.oxvalue.ai/ 做一支宣传片", role="user", turn_state="settled")
    browse = message(
        2, 1,
        {"type": "activity", "frame": {"tool_name": "prepare_video_materials", "key": "chat.activity.prepareWebMaterialsDone", "status": "completed"}},
    )
    note = message(3, 2, {"type": "interim_prose"}, "正在核对品牌与素材。")
    brand = message(4, 3, {"type": "activity", "frame": {"tool_name": "analyze_brand", "status": "completed"}})
    music = message(5, 3, {"type": "activity", "frame": {"tool_name": "search_music", "status": "completed"}})
    voices = message(6, 3, {"type": "activity", "frame": {"tool_name": "search_voices", "status": "completed"}})
    stock = message(7, 3, {"type": "activity", "frame": {"tool_name": "search_stock_media", "status": "completed"}})
    stock_candidates = message(
        8, 4,
        {
            "type": "candidates_log",
            "events": [{
                "kind": "stock_set",
                "candidate_set_id": "stock-1",
                "topic": "Oxford",
                "members": [{"kind": "image", "title": "Photo 1", "media_url": "https://example.com/1.jpg"}],
            }],
        },
    )
    projected = project_turn(
        opening,
        [opening, browse, note, brand, music, voices, stock, stock_candidates],
        latest=True,
        outputs={},
        jobs={},
        feedback={},
    )
    runs = [item for item in projected["work"]["items"] if item["kind"] == "action_run"]
    assert runs[0]["summary"] == "浏览官网"
    assert runs[1]["summary"] == "分析品牌、检索配乐、检索音色、检索图库"
    assert "delivery" not in projected


def test_stable_action_run_id_prevents_ghost_rows_on_first_call_failure_and_prunes_folded_runs():
    opening = message(
        1, 0,
        {"focus": "Reading the OxValue site", "focus_seq": 3},
        "Create a promo video", role="user", turn_state="in_flight",
    )
    note1 = message(2, 1, {"type": "interim_prose"}, "Pulling site first.")
    browse = message(
        3, 2,
        {"type": "activity", "frame": {"tool_name": "prepare_video_materials", "status": "completed"}},
    )
    note2 = message(4, 5, {"type": "interim_prose"}, "Pulling music and voices.")
    first_call = message(
        5, 6,
        {"type": "activity", "frame": {"tool_name": "search_music", "status": "active"}},
    )
    before = project_turn(
        opening, [opening, note1, browse, note2, first_call],
        latest=True, outputs={}, jobs={}, feedback={},
    )
    tail_before = before["work"]["items"][-1]
    assert tail_before["id"] == f"run:{note2.id}"
    # Old focus_seq (3) < note2.seq (4) must NOT overwrite the new segment's label.
    assert tail_before["active_label"] == "Find music"

    # First call fails validation and sibling succeeds -> ID stays stable, in-place update only.
    first_call.intent["frame"]["status"] = "failed"
    second_call = message(
        6, 7,
        {"type": "activity", "frame": {"tool_name": "search_voices", "status": "completed"}},
    )
    after = project_turn(
        opening, [opening, note1, browse, note2, first_call, second_call],
        latest=True, outputs={}, jobs={}, feedback={},
    )
    tail_after = after["work"]["items"][-1]
    assert tail_after["id"] == tail_before["id"]
    changes = list(turn_changes(before, after))
    assert [name for name, _ in changes] == ["work.item.update"]
    assert "work_item_ids" not in changes[0][1]

    # When a whole earlier failed action_run is folded away across a boundary,
    # turn_changes emits authoritative work_item_ids (including pruning to []).
    solo_opening = message(1, 0, {}, "Make a video", role="user", turn_state="in_flight")
    solo_fail = message(2, 1, {"type": "activity", "frame": {"tool_name": "search_music", "status": "active"}})
    live_one = project_turn(solo_opening, [solo_opening, solo_fail], latest=True, outputs={}, jobs={}, feedback={})
    solo_fail.intent["frame"]["status"] = "failed"
    solo_fail.intent["frame"]["call_state"] = "not_executed"
    emptied = project_turn(solo_opening, [solo_opening, solo_fail], latest=True, outputs={}, jobs={}, feedback={})
    prune_events = list(turn_changes(live_one, emptied))
    assert prune_events and prune_events[0][1]["work_item_ids"] == []
