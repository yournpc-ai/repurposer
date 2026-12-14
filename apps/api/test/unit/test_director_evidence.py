"""Evidence and decision contracts. Scripted findings do not measure model detection rates."""

import base64
import io
import json
from types import SimpleNamespace
from unittest.mock import AsyncMock
from uuid import uuid4

import av
import pytest
from PIL import Image, ImageDraw

from app.models.schemas import MediaInput
from app.tools.video.agents import video_reviewer
from app.tools.video.review import ContentReviewAnswer, ReviewError, run_preview_director_review
from app.tools.video.review_evidence import changes_since, focus_times
from scripts.eval_review_blind import QUESTIONS, collect, prepare, reveal
from test.support.media_helpers import encode_mp4

SPEC = {"width": 640, "height": 360, "duration_frames": 240, "fps": {"num": 30, "den": 1}}
DOCUMENT = (
    "Studio $24. Say twenty-four as the other plans dim. Pay with wallet "
    "(show wallet before the word). Hold payment confirmation and the receipt for reassurance."
)
DOSSIER = {
    "commitments": {
        "approved": {"document": {"content": DOCUMENT}},
        "user_instructions": [{"change": ["wallet"], "keep": ["receipt"]}],
    }
}
WORDS = [["forty-two", 1, 1.5, "spoken", "digest"], ["wallet", 3, 3.4, "spoken", "digest"]]


def screen(case):
    frame = Image.new("RGB", (640, 360), "white")
    draw = ImageDraw.Draw(frame)
    draw.text((26, 28), "Studio $24", fill="black", font_size=28)
    draw.text(
        (26, 84), "Checkout v1" if case == "old_ui" else "Checkout v2", fill="black", font_size=28
    )
    if case == "missed_revision":
        draw.text((26, 140), "Pay by card", fill="blue", font_size=26)
    elif case != "missing_button":
        draw.text((26, 140), "Pay with wallet", fill="blue", font_size=26)
    if case == "occlusion":
        draw.rectangle((16, 130, 260, 186), fill="black")
        draw.text((26, 140), "Choose a plan", fill="white", font_size=28)
    if case == "distraction":
        draw.text((300, 60), "$99", fill="red", font_size=104)
    if case != "missing_hold":
        draw.text((26, 214), "Payment confirmed | Receipt", fill="green", font_size=26)
    draw.text(
        (26, 300), "Loop Store", fill="#fafafa" if case == "contrast" else "black", font_size=30
    )
    buf = io.BytesIO()
    frame.save(buf, "PNG")
    return MediaInput(
        type="image",
        mime="image/png",
        data_url="data:image/png;base64," + base64.b64encode(buf.getvalue()).decode(),
    )


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("case", "category", "channel", "verdict"),
    [
        ("wrong_price", "correctness", "word_axis", "blocked"),
        ("old_ui", "correctness", "pixels", "blocked"),
        ("missing_button", "correctness", "pixels", "blocked"),
        ("distraction", "commitment", "pixels", "needs_polish"),
        ("missing_hold", "commitment", "timeline", "needs_polish"),
        ("逐卡点亮改为整体亮", "commitment", "pixels", "needs_polish"),
        ("字幕高亮比词轴晚 0.3 秒", "commitment", "word_axis", "needs_polish"),
        ("字幕高亮提前了 0.49 秒", "correctness", "word_axis", "needs_polish"),
        ("字幕高亮落后0.3秒", "correctness", "word_axis", "needs_polish"),
        ("Subtitle highlighting lags by 320 ms", "correctness", "pixels", "needs_polish"),
        ("Subtitle highlight is 0.3s late", "correctness", "word_axis", "needs_polish"),
        ("Highlighted price at 0.3s is $42 instead of $24", "correctness", "pixels", "blocked"),
        ("镜头推近稍慢", "preference", "timeline", "ready"),
        ("contrast", "correctness", "pixels", "blocked"),
        ("occlusion", "correctness", "pixels", "blocked"),
        ("music_masking", "unknown", "signal", "ready"),
        ("missed_revision", "correctness", "pixels", "blocked"),
        ("unheard", "correctness", "audio", "ready"),
        ("continuous_motion", "correctness", "video", "ready"),
        ("preference", "preference", "pixels", "ready"),
        ("polish", "upgrade", "pixels", "needs_polish"),
        ("clean", None, None, "ready"),
    ],
)
async def test_observation_scope_and_triage(monkeypatch, case, category, channel, verdict):
    finding = {
        "frame_id": "F01",
        "kind": "observed_issue",
        "category": category,
        "channel": channel,
        "observed": case,
        "requirement": DOCUMENT,
        "suggestion": "Recheck this moment",
        "impact": "Checkout unclear",
        "preserve": "Voice",
        "recheck_seconds": [3.1, 3.3],
    }
    answer = ContentReviewAnswer(verdict="blocked", findings=[finding] if category else [])
    client = AsyncMock(return_value=answer)
    monkeypatch.setattr(video_reviewer, "call", client)
    attachment = screen(case)
    words = WORDS if case == "wrong_price" else [["twenty-four", *WORDS[0][1:]], WORDS[1]]
    execution = {"words": words, "transitions": []}
    masking = (
        [{"bus": "music", "window_end_seconds": 3.4, "relative_to_voice_lu": 8}]
        if case == "music_masking"
        else []
    )
    kwargs = dict(
        requirements=DOSSIER,
        spec=SPEC,
        diagnostics={},
        execution=execution,
        media=(attachment,),
        visual_evidence_mode="microscope_frames",
        sample_seconds=[3.2],
        evidence={"windows": [{"audio": {"masking": masking}}], "audio_available_to_model": True},
    )
    result = await run_preview_director_review(**kwargs)
    sent = client.await_args.kwargs
    assert sent["frames"] == [attachment] and json.loads(sent["storyboard"])["words"] == words
    assert (
        json.loads(sent["deterministic_checks"])["audio_windows"][0]["audio"]["masking"] == masking
    )
    assert result["verdict"] == verdict and not result["evidence_scope"]["audio_available_to_model"]
    assert not result["evidence_scope"]["continuous_playback_verified"]
    if verdict == "blocked":
        assert result["hard_defects"][0]["frame"] == 96
        assert result["hard_defects"][0]["preserve"] == "Voice"
        assert (await run_preview_director_review(**kwargs, review_round=2))["verdict"] == "blocked"
    if case in ("music_masking", "unheard", "continuous_motion"):
        assert result["evidence_gaps"] and not result["hard_defects"]
    if verdict == "needs_polish":
        assert not result["hard_defects"]
        assert result["director_upgrades"][0]["kind"] == "aesthetic_suggestion"
        second = await run_preview_director_review(**kwargs, review_round=2)
        assert second["verdict"] == "ready" and not second["hard_defects"]
        assert second["director_upgrades"][0]["observed"] == case
    if case == "clean":
        assert not result["findings"]
        client.return_value = ContentReviewAnswer(summary="我听过全片，旁白很清晰。")
        limited = await run_preview_director_review(**kwargs)
        assert limited["verification_incomplete"] and not limited["summary"]
        client.return_value = ContentReviewAnswer(
            findings=[
                {
                    **finding,
                    "frame_id": "F08",
                    "category": "correctness",
                }
            ]
        )
        with pytest.raises(ReviewError):
            await run_preview_director_review(**kwargs)


def test_recheck_tracks_preserved_original_sound_and_new_error_outside_target():
    def version(gain, end_title):
        def clip(name, start, end, obj):
            return {"clip_id": name, "range": {"start": start, "end": end}, "object": obj}

        return SimpleNamespace(
            id=uuid4(),
            settings={"timebase": 1},
            timeline={
                "tracks": [
                    {
                        "kind": "visual",
                        "role": "main",
                        "clips": [
                            clip(
                                "original", 0, 2, {"kind": "video", "gain_db": gain, "muted": False}
                            ),
                            clip("end", 6, 8, {"kind": "text", "text": end_title}),
                        ],
                    }
                ]
            },
        )

    before = version(0, "Receipt")
    result = changes_since(before, version(-60, "Reciept"), [{"recheck_seconds": [2.5, 3.6]}])
    assert [c["clip_id"] for c in result["clips"]] == ["original", "end"]
    assert all(c["outside_recheck"] for c in result["clips"])
    assert result["clips"][0]["audio_edit_changed"] and not result["clips"][1]["audio_edit_changed"]
    assert not changes_since(before, version(0, "Receipt"), [])["clips"]
    times = focus_times(
        SPEC,
        {"words": WORDS, "changes": result, "transitions": []},
        DOSSIER,
        [{"time_seconds": 3.1, "recheck_seconds": [2.5, 3.6]}],
    )
    assert len(times) <= 4 and min(times) < 3 and max(times) > 3.4
    assert 3.1 in times and 3.2 in times and 7 in times


def test_blind_screening_separates_goals_and_preserves_first_response(tmp_path, monkeypatch):
    path = encode_mp4(
        tmp_path / "SECRET_GROUP.mp4",
        width=160,
        height=90,
        audio=True,
        tone_hz=440,
        fill_rgb=(70, 90, 120),
    )
    goals = tmp_path / "key.json"
    goals.write_text(json.dumps({"memory": "SECRET_TARGET", "approved": DOCUMENT}))
    run = tmp_path / "run"
    prepare(path, goals, run)
    screening = run / "screening"
    assert sorted(p.name for p in screening.iterdir()) == ["film.mp4", "questions.json"]
    assert b"SECRET" not in b"".join(p.read_bytes() for p in screening.iterdir())
    with av.open(str(screening / "film.mp4")) as media:
        assert media.streams.video and media.streams.audio
    with pytest.raises(FileNotFoundError):
        reveal(run, goals)
    monkeypatch.setattr("builtins.input", lambda _: "Independent response")
    collect(screening)
    with pytest.raises(FileExistsError):
        collect(screening)
    original = goals.read_text()
    goals.write_text("{}")
    with pytest.raises(ValueError):
        reveal(run, goals)
    goals.write_text(original)
    reveal(run, goals)
    data = json.loads((run / "comparison.json").read_text())
    assert set(data["comparison"]) == set(QUESTIONS) and data["human_assessment"] is None
    assert data["comparison"]["memory"] == {
        "response": "Independent response",
        "target": "SECRET_TARGET",
    }


@pytest.mark.asyncio
@pytest.mark.parametrize(("audio", "supports_sound"), [(True, False), (False, True), (True, True)])
async def test_video_on_the_wire_requires_both_stream_and_reviewer_capability(
    tmp_path, monkeypatch, audio, supports_sound
):
    from app.tools.video import preview

    mp4 = encode_mp4(
        tmp_path / "test.mp4",
        width=160,
        height=90,
        frames=30,
        fps=30,
        audio=audio,
        tone_hz=440,
        fill_rgb=(10, 20, 30),
    ).read_bytes()

    async def render(route, spec, **kw):
        if route == "preview-frames":
            assert kw["frames"] == []
            return SimpleNamespace(json=lambda: {"audio": {"buses": {"voice": {"peak_dbfs": -12}}}})
        return SimpleNamespace(content=mp4)

    monkeypatch.setattr(preview, "_preview_request", render)
    caps = SimpleNamespace(supports_video_input=True, understands_video_audio=supports_sound)
    model = AsyncMock(
        return_value=ContentReviewAnswer(
            summary="I heard the voice.",
            findings=[
                {
                    "kind": "observed_issue",
                    "category": "correctness",
                    "frame_id": "VIDEO",
                    "channel": "audio",
                    "observed": "I heard only a tone.",
                    "suggestion": "Check the voice.",
                    "recheck_seconds": [0.1, 0.9],
                }
            ],
        )
    )
    client = SimpleNamespace(capabilities=caps, generate_stream=model)
    monkeypatch.setattr("app.providers.llm.get_llm_client", lambda: client)
    monkeypatch.setattr(video_reviewer, "client", client)
    spec = {**SPEC, "tracks": [], "duration_frames": 30, "width": 160, "height": 90}
    media, facts = await preview.saved_preview_media(
        [
            {
                "scope": {"source_range_seconds": {"start": 0, "end": 1}},
                "video_spec": spec,
            }
        ],
        uuid4(),
    )
    result = await run_preview_director_review(
        requirements=DOSSIER,
        spec=spec,
        diagnostics={},
        media=media,
        evidence=facts,
        visual_evidence_mode=facts["visual_evidence_mode"],
    )
    parts = model.await_args.kwargs["messages"][1]["content"]
    assert base64.b64decode(parts[0]["video_url"]["url"].split(",")[1]) == mp4
    assert str(parts).count('"sample_seconds"') == 1  # Only the empty list in evidence_scope.
    assert result["evidence_scope"]["sample_seconds"] == []
    assert result["evidence_scope"]["audio_available_to_model"] is (audio and supports_sound)
    assert bool(result["hard_defects"]) is (audio and supports_sound)
    if not (audio and supports_sound):
        assert "I heard" not in str(result) and result["verification_incomplete"]


def test_review_gain_uses_local_frames_and_preserves_both_ends():
    from app.tools.video.review_evidence import _gain_evidence

    gain = {
        "property": "audio.gain",
        "target_object_id": "bed",
        "target_text_part_id": None,
        "keyframes": [{"at": i * 15, "value": i / 32} for i in reversed(range(33))],
    }
    clip = {
        "object": {"kind": "audio", "object_id": "bed", "gain_db": -4},
        "start_frame": 60,
        "animations": [
            {**gain, "target_object_id": "other", "keyframes": []},
            {**gain, "target_text_part_id": "part", "keyframes": []},
            gain,
        ],
    }
    data = _gain_evidence(clip, 30)["gain_automation"]
    assert data["omitted_middle"] == 9
    assert data["local_seconds_linear_gain"][:2] == [[0, 0], [0.5, 1 / 32]]
    assert data["local_seconds_linear_gain"][-1] == [16, 1]
    clip["object"].update(kind="video", muted=True)
    assert not _gain_evidence(clip, 30)
