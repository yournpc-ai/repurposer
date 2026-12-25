"""Uploaded video and narration — unit contracts."""
from __future__ import annotations

import io
import wave
from types import SimpleNamespace
from uuid import UUID, uuid4

import numpy as np
import pytest

from app.editing.alignment import NarrationPayload, NarrationSentence, NarrationWord
from app.editing.edits import AddClip, AddTrack, BindSource, apply_ops
from app.editing.schemas import (
    AudioObject,
    Clip,
    CompositionContent,
    Scene,
    SourceBinding,
    TimeRange,
    Track,
    Transform,
    VideoObject,
)
from app.editing.source_selection import source_sentences
from app.editing.timing import SOURCE_TIMEBASE
from app.editing.validators import validate_content
from app.editing.video_spec import compile_video_spec
from app.pipeline.errors import user_error_line
from app.tools.video.media_analysis import LoudnessAnalysisError, analyze_audio_bytes

pytestmark = pytest.mark.unit


VIDEO_ID = UUID("aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa")


AUDIO_ID = UUID("bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb")


VIDEO_DIGEST = "c" * 64


AUDIO_DIGEST = "d" * 64


COMPOSITION_ID = UUID("33333333-3333-3333-3333-333333333333")


VERSION_ID = UUID("44444444-4444-4444-4444-444444444444")


def word(text, start, end):
    return {"word": text, "start": start, "end": end}


WORDS = [
    word("Welcome.", 0, 4),
    word("Today we discuss the product.", 6, 10),
    word("Pricing is the next topic.", 12, 18),
    word("Annual plans ", 18, 21),
    word("include support.", 22, 25),
    word("That closes the pricing answer.", 27, 31),
    word("Thank you.", 33, 36),
]


FACT = {
    "kind": "video",
    "digest": VIDEO_DIGEST,
    "duration_ticks": 40 * SOURCE_TIMEBASE,
    "storage_key": "snapshots/upload.mp4",
    "meta": {
        "words": WORDS,
        "media": {"width": 1920, "height": 1080, "has_audio": True},
    },
}


FACTS = {
    VIDEO_ID: FACT,
    AUDIO_ID: {
        "kind": "audio",
        "digest": AUDIO_DIGEST,
        "duration_ticks": 13 * SOURCE_TIMEBASE,
        "storage_key": "snapshots/narration.wav",
        "meta": {},
    },
}


def initial_content():
    return CompositionContent(
        settings={"width": 1080, "height": 1920},
        scenes=[Scene(
            scene_id="scn_pricing",
            range=TimeRange(start=0, end=40 * SOURCE_TIMEBASE),
            intent="Explain the pricing choice",
        )],
        timeline={"tracks": [
            {"track_id": "trk_main", "kind": "visual", "role": "main", "order": 0, "clips": []},
        ]},
    )


def clip_by_id(content, clip_id):
    return next(
        clip
        for track in content.timeline.tracks
        for clip in track.clips
        if clip.clip_id == clip_id
    )


def test_word_axis_preserves_zero_duration_token_text_with_real_sentence_bounds():
    sentences = source_sentences([
        word("Annual", 10, 11),
        word(" plans.", 11, 12),
        word(" We", 12.06, 12.06),
        word(" include", 12.08, 13),
        word(" support.", 13, 14),
    ], duration_ticks=FACT["duration_ticks"])
    assert len(sentences) == 2
    assert sentences[0].start == 10
    assert sentences[0].end == 12
    assert sentences[1].start == 12.06
    assert sentences[1].end == 14
    assert sentences[1].text == "We include support."

    with pytest.raises(ValueError, match="no usable"):
        source_sentences([word("Silent.", 1, 1)], duration_ticks=FACT["duration_ticks"])
    with pytest.raises(ValueError, match="non-monotonic"):
        source_sentences([word("First", 3, 4), word("Backwards", 2, 5)], duration_ticks=FACT["duration_ticks"])


def test_word_axis_rejects_overflow():
    with pytest.raises(ValueError, match="exceeds"):
        source_sentences([word("Beyond.", 39, 41)], duration_ticks=FACT["duration_ticks"])


def _tone_wav():
    rate = 48000
    samples = 0.25 * 32767 * np.sin(2 * np.pi * 1000 * np.arange(rate) / rate)
    buffer = io.BytesIO()
    with wave.open(buffer, "wb") as stream:
        stream.setparams((1, 2, rate, rate, "NONE", "not compressed"))
        stream.writeframes(samples.astype("<i2").tobytes())
    return buffer.getvalue()


def test_loudness_failure_reports_the_audio_stage(monkeypatch, tmp_path):

    monkeypatch.setenv("IMAGEIO_FFMPEG_EXE", str(tmp_path / "unavailable"))
    with pytest.raises(LoudnessAnalysisError) as exc:
        analyze_audio_bytes(_tone_wav(), snapshot_id=str(uuid4()))
    reason = user_error_line(exc.value, "zh")
    assert "响度与真峰值校验失败" in reason


def test_mixed_mp4_with_trailing_index_has_measured_loudness(tmp_path):
    import subprocess

    from imageio_ffmpeg import get_ffmpeg_exe

    path = tmp_path / "mixed.mp4"
    subprocess.run(
        [get_ffmpeg_exe(), "-hide_banner", "-loglevel", "error", "-f", "wav", "-i", "pipe:0",
         "-c:a", "aac", str(path)],
        input=_tone_wav(), check=True, capture_output=True,
    )
    data = path.read_bytes()
    assert data.index(b"mdat") < data.index(b"moov")
    measured = analyze_audio_bytes(data, snapshot_id=str(uuid4())).media_facts["loudness"]
    assert measured["integrated_lufs"] == pytest.approx(-15, abs=1)
    assert measured["true_peak_dbtp"] == pytest.approx(-12, abs=2)


async def test_output_transcript_uses_recorded_word_edges_and_export_clock(database):
    from app.editing.output_transcript import output_words
    from app.models.tables import SourceSnapshot
    from test.support.db_helpers import _user

    owner = await _user(database)
    digest = "b" * 64
    clip = {"clip_id": "vo", "object": {"kind": "audio"}, "source": {
        "digest": digest, "start_frame": 10, "end_frame": 30,
    }, "start_frame": 40, "end_frame": 50, "playback_rate": 2}
    spec = {"fps": {"num": 10, "den": 1}, "tracks": [{"role": "dialogue", "clips": [clip]}]}
    async with database() as db:
        db.add(SourceSnapshot(owner_id=owner, kind="audio", storage_key="vo.wav", digest=digest,
                              duration_ticks=4 * SOURCE_TIMEBASE, meta={"cues": [
                                  {"text": "Billions learn.", "words": [
                                      {"word": "Bill", "time_begin": 900, "time_end": 1200},
                                      {"word": "ions", "time_begin": 1200, "time_end": 1400},
                                      {"word": "learn", "time_begin": 1800, "time_end": 3400},
                                  ]},
                              ]}))
        await db.flush()
        assert await output_words(db, owner, spec) == [
            {"clip_id": "vo", "text": "Billions ", "start": 4, "end": 4.2},
            {"clip_id": "vo", "text": "learn.", "start": 4.4, "end": 5},
        ]
        assert await output_words(db, uuid4(), spec) == []




