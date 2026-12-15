"""Decoded image, timeline, and evidence contracts of a delivered Output review."""
import hashlib
import io

import pytest
from PIL import Image, ImageDraw
from pydantic import ValidationError

from app.models.schemas import ReviewVideoArgs
from app.tools.video.contact_sheet import build_contact_sheets
from app.tools.video.output_checks import FrameSample, inspect_frame_samples
from app.tools.video.review import (
    ContentReviewAnswer, ReviewError, ReviewFrame, _editorial_rhythm, _extract_frames, _judgment, _motion_sampling_facts,
    _scene_targets, _scene_windows, _visual_targets,
)
from test.support.media_helpers import encode_mp4


def sample(index, size):
    image = Image.new("RGB", size, "gray")
    draw = ImageDraw.Draw(image)
    w, h = size
    for x, y, color in [(0, 0, "red"), (.8, 0, "lime"), (0, .8, "blue"), (.8, .8, "yellow")]:
        draw.rectangle((int(x*w), int(y*h), int((x+.2)*w), int((y+.2)*h)), fill=color)
    buf = io.BytesIO()
    image.save(buf, "JPEG", quality=94)
    jpeg = buf.getvalue()
    return ReviewFrame(f"F{index:02d}", index, 1.25 + index, "场景_" + "long_id_" * 8,
                       jpeg, hashlib.sha256(jpeg).hexdigest(), None)


@pytest.mark.parametrize("size", [(160, 90), (90, 160)])
@pytest.mark.parametrize("count", [1, 9, 10, 16, 19])
def test_uncropped_pages_and_original_frame_signals(count, size):
    frames = [sample(i + 1, size) for i in range(count)]
    pages = build_contact_sheets(frames, width=size[0], height=size[1])
    assert [p.page_index for p in pages] == list(range(1, (count + 8) // 9 + 1))
    assert [fid for p in pages for fid in p.frame_ids] == [f.frame_id for f in frames]
    for page in pages:
        assert len(page.frame_ids) <= 9
        with Image.open(io.BytesIO(page.jpeg)) as image:
            assert image.width * size[1] == image.height * size[0]
            for slot in range(len(page.frame_ids)):
                w, h = image.width // 3, image.height // 3
                x, y = slot % 3 * w, slot // 3 * h
                cell = image.crop((x, y, x+w, y+h))
                assert cell.crop((0, 0, w, 32)).convert("L").getextrema()[1] > 200
                # Each corner marker survives and sits in the appropriate picture quadrant.
                pixels = cell.load()
                colors = {"red": [], "green": [], "blue": [], "yellow": []}
                for cy in range(32, h, 6):
                    for cx in range(0, w, 6):
                        r, g, b = pixels[cx, cy]
                        if r > 180 and g < 60 and b < 60:
                            colors["red"].append((cx, cy))
                        elif g > 180 and r < 60 and b < 60:
                            colors["green"].append((cx, cy))
                        elif b > 180 and r < 60 and g < 60:
                            colors["blue"].append((cx, cy))
                        elif r > 180 and g > 180 and b < 60:
                            colors["yellow"].append((cx, cy))
                assert all(colors.values())
                assert max(x for x, _ in colors["red"]) < min(x for x, _ in colors["green"])
                assert max(y for _, y in colors["red"]) < min(y for _, y in colors["blue"])
            if len(page.frame_ids) < 9:
                assert image.getpixel((image.width-20, image.height-20)) == pytest.approx((23,25,29), abs=3)
    if count > 1:
        signals = inspect_frame_samples([FrameSample(f.frame, f.time_seconds, f.jpeg) for f in frames])
        assert signals.repeated_frame_groups[0].frames == [f.frame for f in frames]
    assert build_contact_sheets(frames[:1], width=size[0], height=size[1])[0].jpeg == (
        build_contact_sheets(frames[:1], width=size[0], height=size[1])[0].jpeg)


def clip(identity, scene, start, end, kind, **obj):
    return {"clip_id": identity, "scene_id": scene, "start_frame": start, "end_frame": end,
            "object": {"kind": kind, "object_id": identity + "_object", **obj}}


def track(role, clips):
    return {"kind": "audio" if role in {"music", "dialogue", "effect"} else "visual",
            "role": role, "clips": clips}


def test_executed_scene_ownership_dialogue_and_visual_distribution():
    main = [clip("a", "A", 0, 33, "video", muted=True), clip("b", "B", 27, 60, "image", mask={"shape": "circle"}),
            clip("c", "C", 60, 90, "shape"), clip("d", "D", 90, 120, "shape"),
            clip("e", "E", 120, 150, "shape")]
    inset = clip("inset", "B", 35, 58, "image", layout={"width": 80, "height": 40}, color_grade={"intensity": .4})
    inset["animations"] = [{"property": "transform.scale"}]
    spec = {"duration_frames": 150, "fps": {"num": 30}, "width": 160, "height": 90,
            "color_grade": {"intensity": .2}, "transitions": [{"from_clip_id": "a", "to_clip_id": "b",
            "start_frame": 27, "cut_frame": 30, "end_frame": 33, "kind": "wipe_reveal"}],
            "tracks": [track("main", main), track("caption", [clip("sub", "A", 5, 8, "text")]),
                       track("overlay", [inset]), track("dialogue", [
                           clip("jcut", "A", 10, 40, "audio"), clip("single", "C", 60, 90, "audio")]),
                       track("music", [clip("score", None, 90, 120, "audio")])]}
    windows = _scene_windows(spec)
    assert [w.spans for w in windows] == [[(i, i + 30)] for i in range(0, 150, 30)]
    assert [float(t) for t, _ in _scene_targets(spec, windows)] == [13.5, 46.5, 75, 105, 135]
    rhythm = _editorial_rhythm(spec, windows)
    assert rhythm["duration_frames"] == {"min": 30, "median": 30, "max": 30}
    assert [r["dialogue_free_frames"] for r in rhythm["scenes"]] == [10, 20, 0, 30, 30]
    assert [r["sound_roles"] for r in rhythm["scenes"]][-2:] == [["music"], []]
    assert rhythm["dialogue"] == {"no_dialogue_scenes": 2, "no_declared_sound_scenes": 1,
                                   "one_to_one_scenes": 1, "named_scenes": 5,
                                   "one_to_one_ratio": .2, "cross_scene_clip_ids": ["jcut"]}
    layers = rhythm["visual_layer_scene_counts"]
    assert all(layers[key] == 1 for key in ("video", "object_grade", "mask", "image",
                                            "inset_overlay", "overlay", "animated"))
    assert rhythm["transition_counts"] == {"wipe_reveal": 1} and rhythm["global_grade"]


def test_fallback_scene_and_transition_only_sample():
    spec = {"duration_frames": 10, "fps": {"num": 30}, "tracks": [
        track("title", [clip("a", "A", 2, 5, "text")])],
        "transitions": [{"from_clip_id": "other", "to_clip_id": "outside",
                         "cut_frame": 4, "start_frame": 1, "end_frame": 6, "kind": "crossfade"}]}
    windows = _scene_windows(spec)
    assert [w.scene_id for w in windows] == [None, "A", None]
    assert _scene_targets(spec, windows)[1] == (3.5, "A")
    spec["tracks"] = [track("main", [clip("x", None, 0, 4, "shape"), clip("y", None, 4, 10, "video")])]
    assert [(w.scene_id, w.spans) for w in _scene_windows(spec)] == [(None, [(0, 4)]), (None, [(4, 10)])]
    spec["tracks"] = []
    assert _editorial_rhythm(spec, _scene_windows(spec))["dialogue"]["one_to_one_ratio"] is None


def test_focused_decode_and_legacy_empty_list(tmp_path):
    video = encode_mp4(tmp_path / "fine.mp4", width=1440, height=810, frames=90, fps=30,
                       fill_rgb=(10, 30, 90)).read_bytes()
    spec = {"duration_frames": 90, "fps": {"num": 30}, "tracks": [
        track("main", [clip("a", "A", 0, 90, "shape")]),
        track("title", [clip("sub", "A", 30, 60, "text")])]}
    focused = _extract_frames(video, spec, [2, .5, .5])
    assert [f.time_seconds for f in focused] == [.5, 2]
    assert Image.open(io.BytesIO(focused[0].jpeg)).size == (1280, 720)
    assert [f.frame for f in _extract_frames(video, spec, [])] == [int(t) for t, _ in _visual_targets(spec)]
    motion = _extract_frames(video, spec, None, "A")
    assert [f.frame for f in motion] == [0, 15, 30, 45, 60, 75, 89]
    facts = _motion_sampling_facts(motion, spec, "A")
    assert facts["ordered_frame_ids"] == [f.frame_id for f in motion]
    assert facts["max_adjacent_sample_interval_seconds"] == .5
    with pytest.raises(ValidationError):
        ReviewVideoArgs(output_id="00000000-0000-0000-0000-000000000000", at_seconds=[], motion_scene_id="A")


def test_stills_only_review_preserves_timed_nonvisual_evidence_without_claiming_playback():
    spec = {"fps": {"num": 60}, "duration_frames": 600, "tracks": []}
    index = {"F01": {"time_seconds": 2, "frame": 120}}
    access = {"video_attached": False, "audio_available_to_model": False,
              "audio_signal_checked": True, "word_count": 12}
    finding = dict(kind="observed_issue", category="correctness", frame_id="VIDEO",
                   recheck_seconds=[3, 5], suggestion="Recheck this interval.")
    answer = ContentReviewAnswer(verdict="blocked", findings=[
        dict(finding, channel="signal", observed="Peak exceeded the limit."),
        dict(finding, channel="word_axis", observed="Long gap between words."),
        dict(finding, channel="video", observed="Motion stutters."),
        dict(finding, channel="pixels", observed="The logo is cropped."),
        dict(finding, channel="signal", observed="我听到人声失真。"),
        dict(finding, channel="word_axis", observed="我看到连续画面卡顿。"),
        dict(finding, channel="signal", observed="Peak too high.", recheck_seconds=[8, 11]),
        dict(finding, channel="signal", observed="Peak too high.", evidence="连续画面中可以看到卡顿。"),
    ])
    result = _judgment(answer, index, spec, access)
    assert result["verdict"] == "blocked" and result["verification_incomplete"]
    assert [f["channel"] for f in result["hard_defects"]] == ["signal", "word_axis"]
    for row in result["hard_defects"]:
        assert "frame" not in row and row["time_seconds"] == 4 and row["recheck_seconds"] == [3, 5]
    assert [f["category"] for f in result["findings"][2:]] == ["unknown"] * 6
    missing = _judgment(answer, index, spec, dict(access, audio_signal_checked=False, word_count=0))
    assert not missing["hard_defects"] and len(missing["evidence_gaps"]) == len(answer.findings)
    attached = _judgment(answer, {**index, "VIDEO": {}}, spec, dict(access, video_attached=True))
    assert attached["findings"][2]["category"] == "correctness"
    assert attached["findings"][4]["category"] == "unknown"  # Still no listening access.
    answer.findings[0].frame_id = "F99"
    with pytest.raises(ReviewError, match="unknown frame 'F99'"):
        _judgment(answer, index, spec, access)


@pytest.mark.asyncio
@pytest.mark.parametrize("effort", ["low", "xhigh"])
async def test_preview_reviewer_inherits_and_preserves_director_effort(monkeypatch, effort):
    import json
    from app.models.schemas import MediaInput, MediaInputType
    from app.providers.llm.base import bind_reasoning_effort, current_reasoning_effort
    from app.tools.video.agents import video_reviewer
    from app.tools.video.review import run_preview_director_review

    captured: dict = {}

    async def fake_call(**kwargs):
        captured["kwargs"] = kwargs
        captured["effort"] = current_reasoning_effort()
        return ContentReviewAnswer(verdict="ready", summary="Strong emotional arc and clean cut.", findings=[])

    monkeypatch.setattr(video_reviewer, "call", fake_call)
    dossier = {
        "opening_request": "Make a vivid, proud UK montage using all 13 European photos.",
        "current_turn_request": "Continue and export",
        "creative_decisions_from_qa": [{"question": "Pacing", "answer": "High-energy beat drop"}],
    }
    materials = {
        "raw_total": 14,
        "raw_used": 13,
        "raw_unused_titles": ["extra_rainy_street.jpg"],
        "derived_cutouts_or_frames": 1,
        "materials": [{"title": "royal_guard.jpg", "kind": "image", "used_in_cut": True}],
    }
    original = current_reasoning_effort()
    with bind_reasoning_effort(effort):
        report = await run_preview_director_review(
            requirements=dossier,
            spec={"width": 1920, "height": 1080, "duration_frames": 540, "fps": {"num": 30, "den": 1}},
            diagnostics={"pacing_by_window": [{"window_s": "0-2s", "visual_starts": 6, "starts_per_sec": 3.0}]},
            media=(MediaInput(type=MediaInputType.IMAGE, mime="image/jpeg", data_url="data:image/jpeg;base64,AA=="),),
            sample_seconds=[0.0, 9.0, 18.0],
            source_materials=materials,
            review_round=2,
            previous_review_facts=[{"round": 1, "verdict": "needs_polish", "hard_defects_count": 0}],
        )
        assert current_reasoning_effort() == effort
    assert current_reasoning_effort() == original
    assert report is not None
    assert report["verdict"] == "ready"
    assert report["review_round"] == 2
    assert captured["effort"] == effort
    assert json.loads(captured["kwargs"]["requirements"])["opening_request"] == dossier["opening_request"]
    assert json.loads(captured["kwargs"]["source_materials"])["raw_unused_titles"] == ["extra_rainy_street.jpg"]
    assert captured["kwargs"]["review_round"] == 2
    assert json.loads(captured["kwargs"]["previous_review_facts"])[0]["round"] == 1
