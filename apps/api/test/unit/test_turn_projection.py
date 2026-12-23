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
    assert replying["work"]["started_at_ms"] == live["work"]["started_at_ms"] + 90000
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


def test_stop_collapses_work_immediately_and_preserves_frozen_steps():
    steps = [{"title": "Mix the soundtrack", "status": "in_progress"}]
    opening = message(1, 0, {"steps": steps}, role="user", turn_state="cancelled")
    args = dict(outputs={}, jobs={}, feedback={})
    current = project_turn(opening, [opening], latest=True, **args)
    past = project_turn(opening, [opening], latest=False, **args)
    assert current["work"]["steps"] == [{"title": "Mix the soundtrack", "status": "stopped"}]
    assert current["work"]["collapsed"] and current["work"] == past["work"]
    assert past["final_reply"]["role"] == "stopped"


def test_stop_keeps_visible_fragment_but_owns_its_feedback_until_resume():
    opening = message(1, 0, {}, role="user", turn_state="cancelled")
    partial = message(2, 2, {"type": "partial"}, "Visible fragment")
    stop = message(3, 3, {"type": "turn_stopped"}, "This turn has been stopped.")
    feedback = {str(stop.id): {"rating": "good"}}
    rows = [opening, partial, stop]
    args = dict(latest=True, outputs={}, jobs={}, feedback=feedback)
    assert project_turn(opening, rows, **args)["final_reply"] == {
        "role": "stopped", "streaming": False, "text": partial.content,
        "message_id": str(stop.id), "created_at": stop.created_at.isoformat(),
        "feedback": feedback[str(stop.id)],
    }
    opening.turn_state = "in_flight"
    opening.intent = {"resume_after_seq": stop.seq}
    assert "final_reply" not in project_turn(opening, rows, **args)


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
    assert exporting["work"]["items"][0]["active_label"] == "核对导出请求"
    active_export.intent["frame"]["receipt"] = {}
    issued = project_turn(opening, [opening, active_export], latest=True, outputs={}, jobs={}, feedback={})
    assert issued["work"]["items"][0]["active_label"] == "导出成片"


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
    # A preview tells us nothing about whether the failed edit actually landed.
    runs = [item for item in live["work"]["items"] if item["kind"] == "action_run"]
    assert [[c["tool_name"] for c in run["calls"]] for run in runs] == [
        ["inspect_source_frames"], ["insert_visual", "preview"],
    ]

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
        ("inspect_source_frames", "failed"),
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
    assert runs[0]["summary"] == "截取官网画面"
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


def test_preflight_and_research_are_not_recording_or_editing():
    from app.chat.turn_projection import action_label, append_call

    assert action_label("align_recording", True) == "核对录音词轴"
    assert action_label("read_conversation_context", True) == "回看对话记录"
    for name in ("design_voice", "generate_voice"):
        for status in ("active", "failed", "cancelled"):
            items = []
            append_call(items, "voice", {
                "tool_name": name, "key": "chat.activity.recordVoice", "status": status,
            }, 0, True)
            call = items[0]["calls"][0]
            assert "key" not in call
            assert call["label"] == "核对制作请求" and call["status"] == status


def test_review_in_a_declared_batch_is_not_active_until_dispatch():
    opening = message(1, 0, {}, "审片", role="user", turn_state="in_flight")
    preview = read(2, "preview")
    review = message(3, 2, {"type": "activity", "frame": {
        "tool_name": "review_video", "key": "chat.activity.checkReview",
        "status": "active", "call_state": "queued",
    }})

    def calls():
        turn = project_turn(opening, [opening, preview, review],
                            latest=True, outputs={}, jobs={}, feedback={})
        return turn["work"]["items"][0]["calls"]

    assert [call["tool_name"] for call in calls()] == ["preview"]
    review.intent["frame"].update(call_state="running")
    assert calls()[-1]["label"] == "核对审片条件"
    review.intent["frame"].update(key="chat.activity.videoReview")
    assert calls()[-1]["label"] == "独立审片"
    review.intent["frame"].update(status="failed", call_state="failed")
    assert calls()[-1]["status"] == "failed"


def test_review_progress_and_retries_require_matching_evidence():
    opening = message(1, 0, {}, "审片", role="user", turn_state="settled")

    def activity(n, status, retry, key=""):
        return message(n, n, {"type": "activity", "frame": {
            "tool_name": "review_video", "key": key, "status": status, "retry_key": retry,
        }})

    def calls(*rows):
        turn = project_turn(opening, [opening, *rows], latest=True, outputs={}, jobs={}, feedback={})
        assert "retry_key" not in str(turn)
        return turn["work"]["items"][0]["calls"]

    rejected = activity(2, "failed", "v1")
    failed = activity(3, "failed", "v2", "chat.activity.videoReview")
    focused = activity(4, "completed", "v2-focused", "chat.activity.videoReviewDone")
    retried = activity(5, "completed", "v2", "chat.activity.videoReviewDone")
    items = calls(rejected, failed, focused, read(6, "preview"))
    assert [c["status"] for c in items] == ["failed", "failed", "completed", "completed"]
    assert items[0]["label"] == "核对审片条件" and "key" not in items[0]
    assert items[1]["label"] == "独立审片未完成" and "key" not in items[1]
    assert [c["status"] for c in calls(rejected, failed, retried)] == ["failed", "completed"]


@pytest.mark.asyncio
async def test_only_an_unconditional_reply_releases_early_fragments():
    fragments = []
    speech = RoundSpeech(working=False, project=None, emit=fragments.append, on_tool=None)
    await speech.delta("先看")
    assert fragments == ["先看"]
    await speech.delta("这张。")
    await speech.finish([])
    assert fragments == ["先看", "这张。"]
    guarded = RoundSpeech(working=False, project=None, emit=fragments.append, on_tool=None, guarded=True)
    await guarded.delta("仍需校验")
    assert fragments[-1] == "这张。"


def test_history_can_link_only_the_finished_preview_referenced_by_the_document():
    from app.chat.turn_projection import _saved_cut

    vid = uuid4()
    row = message(
        3, 1,
        {
            "proposal": {"base_version_id": str(vid)},
            "creative_review": {"version_id": str(vid)},
            "eval_meta": {"composition_version_id": str(vid)},
        },
        blocks=[{"kind": "director_script", "awaiting_approval": False}],
    )
    call = {"tool_name": "preview", "status": "completed"}
    reply = {"role": "final", "text": "成片分镜", "message_id": str(row.id)}
    turn = {"status": "completed", "final_reply": reply, "work": {"items": [{"calls": [call]}]}}
    assert _saved_cut(row, turn) == vid
    call["status"] = "failed"
    assert _saved_cut(row, turn) is None
    call["status"] = "completed"
    row.blocks[0]["awaiting_approval"] = True
    assert _saved_cut(row, turn) is None
    row.blocks[0]["awaiting_approval"] = False
    reply["text"] = f"[草稿](#workbench:version/{vid})"
    assert _saved_cut(row, turn) is None
    reply["text"] = "分镜"
    row.intent["creative_review"]["version_id"] = str(uuid4())
    assert _saved_cut(row, turn) is None


@pytest.mark.asyncio
async def test_shot_list_and_delivery_can_coexist_but_approval_stays_separate():
    from unittest.mock import AsyncMock

    from app.chat.editor_recovery import attach_workbench_link

    version = SimpleNamespace(
        id=uuid4(), composition_id=uuid4(), version=3, timeline={"tracks": [{"clips": [{}]}]}
    )
    db = SimpleNamespace(scalar=AsyncMock(side_effect=[version, version.id]))
    turn = SimpleNamespace(
        text="可以。", db=db, project=SimpleNamespace(id=uuid4(), user_id=uuid4()),
        _editor_recent={"version_id": str(version.id)},
    )
    doc = {"kind": "director_script", "awaiting_approval": True}
    row = message(2, 1, {"proposal": {"name": "分镜"}}, "分镜", blocks=[doc])
    assert await attach_workbench_link(turn, row, completed=True)
    assert row.content == "分镜"
    doc["awaiting_approval"] = False
    row.question = {"title": "选哪版？"}
    assert await attach_workbench_link(turn, row, completed=True)
    assert row.content == "分镜"
    row.question = None
    assert await attach_workbench_link(turn, row, completed=True)
    assert row.content == f"分镜\n\n[观看预览](#workbench:version/{version.id})"


@pytest.mark.asyncio
async def test_unreviewed_edit_keeps_watch_notes_and_verified_target():
    from types import SimpleNamespace
    from unittest.mock import AsyncMock

    from app.chat.editor_recovery import attach_workbench_link

    version = SimpleNamespace(
        id=uuid4(), composition_id=uuid4(), settings={"name": "微光宣传片"},
        content_digest="new", timeline={"tracks": [{"clips": [{}]}]},
    )
    turn = SimpleNamespace(
        text="可以", project=SimpleNamespace(id=uuid4(), user_id=uuid4()),
        db=SimpleNamespace(scalar=AsyncMock(side_effect=[version, version.id])),
        _editor_recent={"version_id": str(version.id)},
        _editor_draft_review_history=[{
            "version_id": str(uuid4()), "focused": False, "content_digest": "old",
            "composition_id": str(version.composition_id), "verdict": "blocked",
        }],
    )
    notes = "开头先让你看见杯沿的光。最后一批修改还没有重新预览和复审。你觉得落版要不要再停一拍？"
    row = message(2, 1, {}, notes + "独立审片已通过。")
    assert not await attach_workbench_link(turn, row, completed=True)
    assert row.content == f"{notes}\n\n[观看 微光宣传片](#workbench:version/{version.id})"
    assert row.intent["playback"] == {"kind": "version", "id": str(version.id), "title": "观看 微光宣传片"}


def test_second_interruption_never_shows_a_blank_error_or_the_previous_checkpoint():
    opening = message(1, 0, {"resume_after_seq": 4}, "可以。", role="user", turn_state="failed")
    failed = message(3, 1, {"type": "turn_failed"}, "上次失败的原因")
    turn = project_turn(opening, [opening, failed], latest=True, outputs={}, jobs={}, feedback={})
    assert turn["final_reply"] == {"role": "error", "text": "本轮已中断。", "streaming": False}


@pytest.mark.asyncio
async def test_error_during_closing_emits_one_terminal_snapshot(monkeypatch):
    from unittest.mock import AsyncMock, MagicMock

    from app.chat.routes import TurnStream

    stream = TurnStream()
    stream.turn_id = uuid4()
    tid = str(stream.turn_id)
    stream.previous = {tid: {"turn_id": tid, "status": "working", "seq": 2}}
    failed = {
        "turn_id": tid,
        "seq": 3,
        "status": "failed",
        "final_reply": {"text": "本轮已中断。", "role": "error"},
    }
    monkeypatch.setattr("app.models.database.AsyncSessionLocal", MagicMock())
    monkeypatch.setattr("app.chat.routes.conversation_turns", AsyncMock(return_value=[failed]))
    sent = []
    stream.send = lambda name, payload: sent.append((name, payload))
    await stream.refresh()
    await stream.refresh(settled=True)
    assert [name for name, _ in sent] == ["reply.delta", "turn.settled"]
    assert sent[-1][1]["turn"] == failed


@pytest.mark.asyncio
async def test_delivered_output_preserves_natural_details_anchor_and_uses_details_label():
    from types import SimpleNamespace

    from app.chat.editor_recovery import attach_workbench_link

    out_id = uuid4()
    turn = SimpleNamespace(
        text="可以",
        project=SimpleNamespace(id=uuid4(), user_id=uuid4(), title="Oxvalue"),
        _editor_delivery={"delivered_to_chat": True, "output_id": str(out_id)},
    )
    row = message(2, 1, {}, f"成片已做好，这里是分镜与下载详情：[Oxvalue 视频详情](#workbench:output/{out_id})。")
    assert await attach_workbench_link(turn, row, completed=True)
    assert f"[Oxvalue 视频详情](#workbench:output/{out_id})" in row.content
    assert row.intent["playback"] == {"kind": "output", "id": str(out_id), "title": "Oxvalue 详情"}

    row_missing = message(3, 1, {}, "成片已经做好。")
    assert await attach_workbench_link(turn, row_missing, completed=True)
    assert row_missing.content == f"成片已经做好。\n\n[Oxvalue 详情](#workbench:output/{out_id})"

    # Inline video embed + details link both survive without appending a duplicate fallback link.
    row_embed = message(
        4, 1, {},
        f"成片好了：\n\n![Oxvalue 宣传片](#workbench:output/{out_id})\n\n展开 [Oxvalue 详情](#workbench:output/{out_id}) 可看分镜。",
    )
    assert await attach_workbench_link(turn, row_embed, completed=True)
    assert f"![Oxvalue 宣传片](#workbench:output/{out_id})" in row_embed.content
    assert f"[Oxvalue 详情](#workbench:output/{out_id})" in row_embed.content
    assert row_embed.content.count(f"#workbench:output/{out_id}") == 2


@pytest.mark.asyncio
async def test_draft_edit_preserves_natural_anchor_and_timed_links_without_appending_watch():
    from types import SimpleNamespace
    from unittest.mock import AsyncMock

    from app.chat.editor_recovery import attach_workbench_link

    version = SimpleNamespace(
        id=uuid4(), composition_id=uuid4(), settings={"name": "OxValue.AI 宣传片"},
        content_digest="v17", timeline={"tracks": [{"clips": [{}]}]},
    )
    turn = SimpleNamespace(
        text="可以换个字幕吗不要这个背景色",
        project=SimpleNamespace(id=uuid4(), user_id=uuid4(), title="OxValue"),
        db=SimpleNamespace(scalar=AsyncMock(side_effect=[version, version.id])),
        _editor_recent={"version_id": str(version.id)},
        _editor_draft_review_history=[],
    )
    body = (
        f"字幕底色已经去掉，点这里看新版：[无底色字幕草稿](#workbench:version/{version.id})，"
        f"尤其可以留意 [0:34 这一拍](#workbench:version/{version.id}?t=34)。"
    )
    row = message(5, 1, {}, body)
    assert await attach_workbench_link(turn, row, completed=True)
    assert row.content == body
    assert "观看 OxValue" not in row.content


def test_post_delivery_edit_revise_never_demotes_edit_status():
    from types import SimpleNamespace

    from app.chat.creative_review import CreativeCommitments, CreativeDecision, Review, decide

    review = Review(
        basis=CreativeCommitments(project_id=uuid4(), conversation_id=uuid4(), work_id=uuid4()),
        status="edit",
        pending=None,
    )
    opening = SimpleNamespace(content="可以换个字幕吗不要这个背景色", intent={})
    decide(
        review,
        CreativeDecision(
            kind="revise",
            quote="可以换个字幕吗不要这个背景色",
            change=["可以换个字幕吗不要这个背景色"],
        ),
        opening,
    )
    assert review.status == "edit"
    assert review.can_make is True


def test_decide_trusts_semantic_summary_without_verbatim_substring_match():
    from types import SimpleNamespace

    from app.chat.creative_review import CreativeCommitments, CreativeDecision, ProposalRef, Review, decide

    pid, cid, wid, mid = uuid4(), uuid4(), uuid4(), uuid4()
    pending = ProposalRef(
        conversation_id=cid,
        message_id=mid,
        document_id="doc-1",
        scope="script",
        base_version_id=None,
        digest="abc",
    )
    review = Review(
        basis=CreativeCommitments(project_id=pid, conversation_id=cid, work_id=wid),
        status="pending",
        pending=pending,
    )
    opening = SimpleNamespace(id=uuid4(), content="可以，记得做全英文的", intent={})
    decide(
        review,
        CreativeDecision(
            kind="approve",
            quote="Approved, make the entire film in English",
            document_id="doc-1",
            change=["Use English for narration, captions, and on-screen text"],
        ),
        opening,
    )
    assert review.status == "approved"
    assert review.can_make is True


def test_repair_done_after_inline_ask_stays_in_pre_ask_run_and_keeps_ask_active():
    opening = message(
        1,
        0,
        {"language": "zh", "steps": [{"title": "Step 1", "status": "in_progress"}]},
        "继续",
        role="user",
        turn_state="in_flight",
    )
    note = message(2, 5, {"type": "interim_prose"}, "收到，继续开工。")
    act = message(
        3,
        6,
        {
            "type": "activity",
            "frame": {
                "kind": "read",
                "tool_name": "record_creative_decision",
                "status": "failed",
                "duration_ms": 120,
            },
        },
    )
    ask = message(
        4,
        10,
        {"inline": True, "ask": {"prose": ""}},
        "确认按这份编导稿开机制作吗？",
        question={"kind": "question", "question": "确认按这份编导稿开机制作吗？", "options": []},
    )
    repair = message(
        5,
        10,
        {
            "type": "activity",
            "frame": {
                "kind": "repair",
                "key": "chat.activity.repairDone",
                "status": "completed",
                "duration_ms": 3800,
            },
        },
    )

    before = project_turn(opening, [opening, note, act, ask], latest=True, outputs={}, jobs={}, feedback={})
    after = project_turn(opening, [opening, note, act, ask, repair], latest=True, outputs={}, jobs={}, feedback={})

    items = after["work"]["items"]
    assert [it["kind"] for it in items] == ["note", "action_run", "inline_ask"]
    assert items[1]["status"] == "done"
    assert items[1]["summary"] == "核对创作要求、换了个方式"
    assert items[2]["id"] == str(ask.id)
    assert items[2]["status"] == "awaiting_user"
    assert after["status"] == "awaiting_user_reply"
    changes = list(turn_changes(before, after))
    assert any(event == "work.item.update" and payload["item"]["id"] == items[1]["id"] for event, payload in changes)

    # Once the user answers 7 minutes later, seq=5 (repairDone created before the answer)
    # must STILL stay in the pre-ask run instead of spawning a stale post-ask thinking row.
    answered_at = (EPOCH + timedelta(seconds=450)).isoformat()
    ask_answered = message(
        4,
        10,
        {"inline": True, "ask": {"prose": ""}},
        "确认按这份编导稿开机制作吗？",
        id=ask.id,
        question={"kind": "question", "question": "确认按这份编导稿开机制作吗？", "options": [{"id": "start", "label": "按稿开工"}]},
        answer={"kind": "option", "option_id": "start", "answered_at": answered_at},
    )
    resumed = project_turn(
        opening, [opening, note, act, ask_answered, repair], latest=True, outputs={}, jobs={}, feedback={}
    )
    resumed_items = resumed["work"]["items"]
    assert [it["kind"] for it in resumed_items] == ["note", "action_run", "inline_ask"]
    assert resumed_items[1]["summary"] == "核对创作要求、换了个方式"
    assert resumed_items[2]["status"] == "answered"
    assert resumed["status"] == "working"


def test_batch_extract_subject_folds_into_single_row():
    opening = message(1, 0, {}, "帮我抠这 3 张贴纸", role="user", turn_state="settled")
    sib1 = message(
        4, 3,
        {
            "editor_media": "job-2", "media_job": "job-2", "tool": "extract_subject",
            "native_call_id": "call_m.2",
            "media_result": {"status": "available", "role": "foreground", "charged_credits": 0, "reserved_credits": 0},
        },
        "透明人物前景已存入资产库。",
    )
    sib2 = message(
        5, 4,
        {
            "editor_media": "job-3", "media_job": "job-3", "tool": "extract_subject",
            "native_call_id": "call_m.3",
            "media_result": {"status": "available", "role": "foreground", "charged_credits": 0, "reserved_credits": 0},
        },
        "透明人物前景已存入资产库。",
    )
    act = message(
        2, 1,
        {"type": "activity", "frame": {"tool_name": "extract_subject", "call_id": "call_m", "key": "chat.activity.extractSubjectDone", "status": "completed"}},
    )
    primary = message(
        3, 2,
        {
            "editor_media": "job-1", "media_job": "job-1", "tool": "extract_subject",
            "native_call_id": "call_m",
            "sibling_receipts": [str(sib1.id), str(sib2.id)],
            "media_result": {"status": "available", "role": "foreground", "charged_credits": 0, "reserved_credits": 0},
        },
        "透明人物前景已存入资产库。",
    )
    projected = project_turn(
        opening, [opening, act, primary, sib1, sib2],
        latest=True, outputs={}, jobs={}, feedback={},
    )
    runs = [it for it in projected["work"]["items"] if it["kind"] == "action_run"]
    assert len(runs) == 1
    assert len(runs[0]["calls"]) == 1
    call = runs[0]["calls"][0]
    assert call["label"] == "批量主体抠像（3 项）"
    assert "key" not in call
    assert call["receipt"]["batch_count"] == 3
    assert call["receipt"]["succeeded_count"] == 3
    assert runs[0]["summary"] == "批量主体抠像（3 项）"


def test_intermediate_generated_visuals_hidden_below_export_but_standalone_kept():
    # 1. Full film turn with export_video: intermediate generate_image/generate_video
    #    preview blocks must NOT leak below the export status row (both silent & historical).
    opening = message(1, 0, {}, "可以，按这个方案直接制作并导出成片。", role="user", turn_state="settled")
    img_receipt = message(
        2, 1,
        {"editor_media": "img-1", "media_job": "img-1", "tool": "generate_image", "native_call_id": "c1",
         "media_result": {"status": "available", "role": "image"}},
        "",
        blocks=[{"kind": "image_preview", "snapshot_id": "s1", "project_id": "p1", "digest": "d1", "description": "plane"}],
    )
    vid_receipt = message(
        3, 2,
        {"editor_media": "vid-1", "media_job": "vid-1", "tool": "generate_video", "native_call_id": "c2",
         "silent_chat_receipt": True, "media_result": {"status": "available", "role": "video"}},
        "",
        blocks=[{"kind": "video_preview", "snapshot_id": "s2", "project_id": "p1", "digest": "d2", "description": "broll"}],
    )
    exp_receipt = message(
        4, 3,
        {"editor_media": "exp-1", "export_job": "exp-1", "tool": "export_video", "native_call_id": "c3",
         "output_refs": ["out-1"], "media_result": {"status": "available", "role": "export", "delivered_to_chat": True}},
        "",
    )
    final_msg = message(5, 4, {"type": "final"}, "成片做好了 ![片名](#workbench:output/out-1)")
    projected = project_turn(
        opening,
        [opening, img_receipt, vid_receipt, exp_receipt, final_msg],
        latest=True,
        outputs={"out-1": {"id": "out-1"}},
        jobs={},
        feedback={},
    )
    assert projected["delivery"]["blocks"] == []
    assert [o["id"] for o in projected["delivery"]["outputs"]] == ["out-1"]

    # 2. Standalone single-operation generate_image (no export / no silent_chat_receipt) keeps its preview block.
    standalone_opening = message(1, 0, {}, "帮我生成一张夕阳客机图", role="user", turn_state="settled")
    standalone_img = message(
        2, 1,
        {"editor_media": "img-2", "media_job": "img-2", "tool": "generate_image", "native_call_id": "c1",
         "media_result": {"status": "available", "role": "image"}},
        "图片已存入我的资产库。",
        blocks=[{"kind": "image_preview", "snapshot_id": "s3", "project_id": "p1", "digest": "d3", "description": "plane"}],
    )
    standalone = project_turn(
        standalone_opening,
        [standalone_opening, standalone_img],
        latest=True,
        outputs={},
        jobs={},
        feedback={},
    )
    assert [b["block"]["kind"] for b in standalone["delivery"]["blocks"]] == ["image_preview"]

    # 3. Quality-blocked export_video contact sheet (tool=export_video) stays visible for debugging.
    blocked_opening = message(1, 0, {}, "导出成片", role="user", turn_state="settled")
    blocked_exp = message(
        2, 1,
        {"editor_media": "exp-2", "export_job": "exp-2", "tool": "export_video", "native_call_id": "c1",
         "media_result": {"status": "quality_blocked", "role": "export", "delivered_to_chat": False}},
        "",
        blocks=[{"kind": "image_preview", "snapshot_id": "s4", "project_id": "p1", "digest": "d4", "description": "gate"}],
    )
    blocked = project_turn(
        blocked_opening,
        [blocked_opening, blocked_exp],
        latest=True,
        outputs={},
        jobs={},
        feedback={},
    )
    assert [b["block"]["kind"] for b in blocked["delivery"]["blocks"]] == ["image_preview"]


def test_all_editor_tools_have_specific_labels_and_batch_image_folding():
    import pathlib
    import re
    from uuid import UUID
    from app.chat.editor import EDITOR_TOOLS
    from app.chat.turn_projection import action_label, media_receipt

    # Zero visible tools across EDITOR_TOOLS and turn_tools.py may fall back to "编辑作品".
    internal_control = {"ask_user", "update_focus", "update_steps", "resolve_pending_question"}
    turn_tools_src = (pathlib.Path(__file__).resolve().parents[2] / "app/chat/turn_tools.py").read_text()
    all_tool_names = sorted((set(t.name for t in EDITOR_TOOLS) | set(re.findall(r'name="([a-z0-9_]+)"', turn_tools_src))) - internal_control)
    for name in all_tool_names:
        lbl = action_label(name, True)
        assert lbl != "编辑作品", f"Tool {name} fell back to generic label"

    assert action_label("search_web", True) == "搜索网页"
    assert action_label("generate_image", True) == "生成画面"
    assert action_label("generate_video", True) == "生成视频镜头"
    assert action_label("insert_sfx", True) == "添加音效"
    assert action_label("set_camera", True) == "调整镜头"

    # provider_unknown receipts must project as failed (never grey completed).
    rec = media_receipt({
        "tool": "generate_image",
        "media_result": {"status": "provider_unknown", "error": "The provider result needs reconciliation.", "reserved_credits": 24},
    })
    assert rec["status"] == "failed"

    # Batched generate_image sibling receipts fold into one single aggregated row.
    opening = message(1, 0, {}, "做个科普片", role="user", turn_state="settled")
    act = message(2, 1, {"type": "activity", "frame": {
        "tool_name": "generate_image", "call_id": "call_img_1", "key": "chat.activity.visualAssets", "status": "failed",
    }})
    r2 = message(4, 3, {
        "editor_media": "j2", "media_job": "j2", "tool": "generate_image", "native_call_id": "call_img_1.2",
        "media_result": {"status": "provider_unknown", "error": "The provider result needs reconciliation.", "reserved_credits": 24},
    }, "")
    r1 = message(3, 2, {
        "editor_media": "j1", "media_job": "j1", "tool": "generate_image", "native_call_id": "call_img_1",
        "sibling_receipts": [str(r2.id)],
        "media_result": {"status": "provider_unknown", "error": "The provider result needs reconciliation.", "reserved_credits": 24},
    }, "")
    projected = project_turn(opening, [opening, act, r1, r2], latest=True, outputs={}, jobs={}, feedback={})
    calls = projected["work"]["items"][0]["calls"]
    assert len(calls) == 1
    assert calls[0]["label"] == "批量生成画面（2 项）"
    assert calls[0]["status"] == "failed"
    assert calls[0]["receipt"]["reserved_credits"] == 48
    assert calls[0]["receipt"]["failed_count"] == 2
