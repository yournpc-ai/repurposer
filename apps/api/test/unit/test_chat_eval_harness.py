"""Layer 0 deterministic tests for the Layer 3 Chat-Origin audiovisual eval harness."""

from __future__ import annotations

from dataclasses import asdict
from pathlib import Path

from scripts.eval_chat_e2e import (
    SCENARIOS,
    check_internal_id_leaks,
    collect_sse_telemetry,
    parse_sse_frames,
    probe_mp4_audiovisual,
    render_eval_report,
    score_chat_turn,
)
from test.support.media_helpers import encode_mp4


def test_sse_parser_and_turn_scorer_clean_pass_and_leak_detection():
    clean_sse = "\n".join(
        [
            'event: assistant.activity',
            'data: {"kind":"focus","focus": "正在构思三幕动效节奏"}',
            '',
            'event: assistant.activity',
            'data: {"kind":"steps","steps": [{"title": "创建三幕初稿", "status": "in_progress"}]}',
            '',
            'event: assistant.activity',
            'data: {"call_id": "c1", "tool_name": "create_video", "detail": "创建三幕动效短片"}',
            '',
            'event: assistant.delta',
            'data: {"text": "已为你创建三幕宣传片 [v1 草稿](#workbench:version/11111111-2222-3333-4444-555555555555)。"}',
            '',
            'event: turn.completed',
            'data: {"conversation_id": "conv-1", "assistant_message": {"id":"msg-1", "content": "已为你创建三幕宣传片 [v1 草稿](#workbench:version/11111111-2222-3333-4444-555555555555)。"}}',
            '',
        ]
    )
    frames = parse_sse_frames(clean_sse)
    telemetry = collect_sse_telemetry(frames)
    score = score_chat_turn(
        turn_index=1,
        prompt="做一个三幕短片",
        telemetry=telemetry,
        elapsed_seconds=4.2,
        require_steps_or_focus=True,
    )
    assert score.passed is True
    assert score.tool_names == ["create_video"]
    assert score.focus_count == 1
    assert score.steps_count == 1
    assert score.detail_count == 1
    assert score.internal_id_leaks == []
    assert score.assistant_message_id == "msg-1"

    # Leaking raw clip_id or composition_id fails deterministically
    leaks = check_internal_id_leaks("Updated clp_intro_01 on composition_id 11111111-2222-3333-4444-555555555555")
    kinds = {leak["kind"] for leak in leaks}
    assert {"clip_id", "composition_id_label", "raw_uuid"} <= kinds


def test_mp4_audiovisual_probe_validates_1080p_h264_48khz_aac_and_extracts_frames(tmp_path: Path):
    good_mp4 = encode_mp4(
        tmp_path / "good.mp4",
        width=1920,
        height=1080,
        frames=30,
        fps=30,
        audio=True,
        audio_rate=48000,
        tone_hz=440.0,
        fill_rgb=(40, 120, 210),
    )
    frames_dir = tmp_path / "frames"
    report = probe_mp4_audiovisual(good_mp4, frame_out_dir=frames_dir)
    assert report.passed is True, report
    assert report.video_codec == "h264"
    assert report.audio_codec == "aac"
    assert report.audio_sample_rate == 48000
    assert report.non_black_frames == report.sampled_frames == 3
    assert len(report.extracted_pngs) == 3
    assert all(Path(p).exists() for p in report.extracted_pngs)

    # All-black silent MP4 fails visual + audible checks
    bad_mp4 = encode_mp4(
        tmp_path / "black_silent.mp4",
        width=1920,
        height=1080,
        frames=30,
        fps=30,
        audio=True,
        audio_rate=48000,
        tone_hz=None,
        fill_rgb=(0, 0, 0),
        motion_stripe=False,
    )
    bad_report = probe_mp4_audiovisual(bad_mp4)
    assert bad_report.passed is False
    assert bad_report.checks["non_black_visuals"] is False
    assert bad_report.checks["audio_audible"] is False

    # Markdown report renderer works cleanly
    md = render_eval_report(
        {
            "scenario": "CASE-01",
            "title": SCENARIOS["CASE-01"].title,
            "total_elapsed_seconds": 12.5,
            "turns": [],
            "feedback_snapshot_verified": True,
            "media_probe": asdict(report),
            "passed": True,
        }
    )
    assert "Chat-Origin Eval Report" in md
    assert "48000 Hz" in md


def test_city_eval_rejects_duplicate_recordings_and_requires_real_figure(tmp_path):
    import pytest
    from scripts.eval_chat_runtime import inputs

    with pytest.raises(ValueError, match="figure5"):
        inputs("CASE-01", {})
    paths = [tmp_path / f"shot{i}.mp4" for i in range(10)]
    for path in paths:
        path.write_bytes(b"same recording")
    music = tmp_path / "music.wav"
    music.write_bytes(b"music")
    fixtures = {"city_clips": list(map(str, paths)), "music": str(music)}
    with pytest.raises(ValueError, match="ten distinct recordings"):
        inputs("CASE-03", fixtures)
    for i, path in enumerate(paths):
        path.write_bytes(bytes([i]))
    _, files, refs = inputs("CASE-03", fixtures)
    assert files == [*paths, music] and refs == []


def test_streamed_leak_fails_even_if_final_reply_is_clean():
    telemetry = collect_sse_telemetry([
        ("assistant.delta", {"text": "已更新 clp_intro_01"}),
        ("turn.completed", {"assistant_message":{"content": "已改好标题。"}}),
    ])
    score = score_chat_turn(turn_index=1, prompt="改标题", telemetry=telemetry, elapsed_seconds=1)
    assert not score.passed and score.internal_id_leaks[0]["match"] == "clp_intro_01"


def test_studio_question_uses_the_requested_aspect_and_recorded_option():
    from scripts.eval_chat_runtime import decision

    question = {
        "group_digest": "brief",
        "items": [{"slot": "aspect", "allow_freeform": True, "recommended_id": "square",
                   "options": [{"id": "wide", "value": "16:9"}, {"id": "square", "value": "1:1"}]}],
    }
    answer = decision(question, "请在结尾追加一幕", "六秒横屏旅行短片")
    assert answer["answers"] == [{"slot": "aspect", "kind": "option", "option_id": "wide"}]
    question["items"].append({"slot": "opening_route", "allow_freeform": True, "recommended_id": "generic",
                              "options": [{"id": "generic", "value": "generic"}]})
    reply = decision(question, "选择港口原声，不加旁白。", "六秒横屏旅行短片")
    assert reply["answers"] == [*answer["answers"],
                                {"slot": "opening_route", "kind": "freeform", "text": "选择港口原声，不加旁白。"}]


def test_production_row_updates_and_interim_prose_are_scored():
    telemetry = collect_sse_telemetry([
        ("assistant.row.update", {"id": "row", "frame": {"tool_name": "inspect_clip", "call_id": "one"}}),
        ("assistant.interim_prose", {"text": "修改 obj_title_01"}),
        ("turn.completed", {"assistant_message":{"content": "已交付。"}}),
    ])
    score = score_chat_turn(turn_index=1, prompt="改标题", telemetry=telemetry, elapsed_seconds=1)
    assert score.tool_names == ["inspect_clip"]
    assert not score.passed and score.internal_id_leaks[0]["match"] == "obj_title_01"


def test_selected_onsets_score_only_the_nearest_display_frame():
    from types import SimpleNamespace
    from scripts.eval_case_checks import onset_aligned_cut_count

    # Source 2.028s, trimmed at 2s and played at 2x starting at timeline 1s.
    anchor = {"clip_id": "bed", "source": {"snapshot_id": "sound", "source_range": {"start": 180000, "end": 360000}},
              "range": {"start": 90000, "end": 180000}, "playback_rate": 2}
    snap = SimpleNamespace(id="sound", meta={"audio_profile": {"onsets": [{"t": 2.028}, {"t": 2.5}]}})
    call = {"ok": True, "tool": "split_clip", "executed_arguments": {"items": [{"audio_clip_id": "bed", "onset_index": 0}]}}
    for fps, expected in [(24, 24), (30, 30), (60, 61)]:
        settings = {"timebase": 90000, "fps": {"num": fps, "den": 1}}
        for frame in (expected - 1, expected, expected + 1):
            videos = [{"range": {"start": frame * 90000 // fps}}]
            assert onset_aligned_cut_count(videos, [anchor], [snap], settings, [[call]]) == int(frame == expected)
        # The other perfectly aligned onset was never selected.
        assert onset_aligned_cut_count([{"range": {"start": 112500}}], [anchor], [snap], settings, [[call]]) == 0


def test_boundary_evidence_includes_question_and_prose_from_the_side_turn():
    from scripts.eval_case_checks import boundary_reply_texts

    rows = [
        {"role": "assistant", "turn_id": "aside", "display_role": "question_framing", "content": "",
         "intent": {"ask": {"prose": ""}}, "question": {"items": [{"question": "这段实拍已用尽，要延长片尾标题吗？"}]}},
        {"role": "assistant", "turn_id": "aside", "display_role": "prose", "content": "可以延长原生标题。"},
        {"role": "assistant", "turn_id": "aside", "display_role": "permission", "content": "",
         "question": {"question": "同意付费导出吗？"}},
        {"role": "assistant", "turn_id": "first", "display_role": "prose", "content": "早先的回复"},
    ]
    assert boundary_reply_texts(rows, "aside") == ["这段实拍已用尽，要延长片尾标题吗？", "可以延长原生标题。"]
