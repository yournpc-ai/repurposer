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


@pytest.mark.parametrize("status", ["READY", "ALIGNED"])
def test_cross_scene_dialogue_with_silent_beats_compiles_on_word_ruler(status):
    from app.editing.alignment import project_word_timings
    from app.editing.narration_audio import aligned_dialogue_ops
    from app.editing.store import content_of, content_digest_of
    from app.editing.timing import seconds_to_ticks
    from app.models.tables import CompositionVersion

    ticks = seconds_to_ticks
    content = initial_content()
    content.scenes.clear()
    content.sources = [SourceBinding(snapshot_id=VIDEO_ID, snapshot_digest=VIDEO_DIGEST)]
    edges = [0, 3, 4.25, 6, 8.5, 8.637, 12]
    for index, (start, end) in enumerate(zip(edges, edges[1:])):
        window = TimeRange(start=ticks(start), end=ticks(end))
        scene = Scene(scene_id=f"s{index}", range=window)
        content.scenes.append(scene)
        content.timeline.tracks[0].clips.append(Clip(
            clip_id=f"c{index}", scene_id=scene.scene_id, range=window,
            source=dict(snapshot_id=VIDEO_ID, snapshot_digest=VIDEO_DIGEST, source_range=window),
            object=VideoObject(kind="video", object_id=f"v{index}", layout=dict(x=0, y=0, width=1080, height=1920), muted=True),
        ))
    payload = NarrationPayload(source_timebase=90000, duration_ticks=ticks(13), sentences=[
        NarrationSentence(sentence_id="s", text="Hear this", text_start=0, text_end=9,
            start_tick=ticks(1), end_tick=ticks(4), match=1, status="aligned", words=[
                NarrationWord(word_id="w1", text="Hear", text_start=0, text_end=4,
                              start_tick=ticks(1), end_tick=ticks(2.125), timing="anchored"),
                NarrationWord(word_id="w2", text="this", text_start=5, text_end=9,
                              start_tick=ticks(2.35), end_tick=ticks(4), timing="anchored"),
            ])
    ])
    row = SimpleNamespace(id=uuid4(), status=status, audio_snapshot_id=AUDIO_ID, audio_digest=AUDIO_DIGEST,
                          content_digest="f" * 64, algorithm="faster-whisper-script-v1", payload=payload)
    for stem, at in [("first", 3), ("second", 8.5)]:
        ops = aligned_dialogue_ops(
            content, clip_id=f"clp_{stem}", alignment=row, snapshot_id=AUDIO_ID, snapshot_digest=AUDIO_DIGEST,
            start_ticks=ticks(at), end_ticks=ticks(at + 3), source_start_ticks=ticks(1), captions=True,
        )
        content = apply_ops(content, ops, {AUDIO_ID: AUDIO_DIGEST, VIDEO_ID: VIDEO_DIGEST})
    version = CompositionVersion(composition_id=COMPOSITION_ID, id=VERSION_ID,
                                 **content.model_dump(mode="json"), content_digest=content_digest_of(content))
    saved = content_of(version)
    validate_content(saved, FACTS)
    spec = compile_video_spec(saved, FACTS, composition_id=version.composition_id, version_id=version.id,
                              content_digest=version.content_digest)
    audio = next(t["clips"] for t in spec["tracks"] if t["track_id"] == "trk_dialogue")
    assert [(c["start_frame"], c["end_frame"]) for c in audio] == [(90, 180), (255, 345)]
    assert all(c["scene_id"] is None and set(c["object"]) == {"kind", "object_id", "gain_db"} for c in audio)
    caps = [c for t in saved.timeline.tracks if t.role == "caption" for c in t.clips]
    assert [c.range for c in caps] == [TimeRange(start=ticks(s), end=ticks(s+3)) for s in (3, 8.5)]
    assert all(c.scene_id is None and c.object.caption.narration_alignment_id == row.id and not c.animations for c in caps)
    clip = clip_by_id(saved, "clp_second")
    assert clip.range.start == saved.scenes[-1].range.start - ticks(.137)
    ruler = project_word_timings(clip, payload.sentences, timebase=90000)
    assert [(w["start_s"], w["end_s"], w["gap_before_s"]) for w in ruler["sentences"][0]["words"]] == [
        (8.5, 9.625, None), (9.85, 11.5, .225),
    ]
    assert ruler["speaking_intervals"] == [{"start_s": 8.5, "end_s": 9.625}, {"start_s": 9.85, "end_s": 11.5}]
    legacy = {"kind": "audio", "object_id": "original", "gain_db": 0.0}
    assert AudioObject.model_validate(legacy).alignment is None
    assert AudioObject.model_validate(legacy).model_dump(mode="json") == legacy


def test_bilingual_karaoke_focus_animates_both_lines_in_parallel():
    from app.editing.animation import derive_text_parts
    from app.editing.revisions import insert_text_ops
    from app.editing.timing import seconds_to_ticks

    content = initial_content()
    content.scenes.clear()
    content.sources = [SourceBinding(snapshot_id=VIDEO_ID, snapshot_digest=VIDEO_DIGEST)]
    text = "Market.\n市场条件。"
    ops, summary = insert_text_ops(
        content,
        clip_id="clp_bilingual_karaoke",
        object_id="obj_bilingual_karaoke",
        text=text,
        start=0,
        end=seconds_to_ticks(2.0),
        role="caption",
        preset_id="karaoke_focus",
    )
    assert summary["karaoke_active"] is True
    updated = apply_ops(content, ops, {VIDEO_ID: VIDEO_DIGEST})
    validate_content(updated, FACTS)
    clip = next(c for t in updated.timeline.tracks if t.role == "caption" for c in t.clips)
    color_anims = [a for a in clip.animations if a.property == "text.color"]
    assert color_anims
    # Every animation on the clip shares one TextPart kind (validator-safe)
    assert {a.text_part.kind for a in color_anims} == {"grapheme"}
    graphemes = {p.part_id: p for p in derive_text_parts(text, "grapheme")}
    newline_pos = text.index("\n")
    line1_starts = [
        a.keyframes[0].at
        for a in color_anims
        if all(graphemes[pid].text_range.end <= newline_pos for pid in a.text_part.part_ids)
        and a.keyframes[0].value != clip.object.style.color
    ]
    line2_starts = [
        a.keyframes[0].at
        for a in color_anims
        if all(graphemes[pid].text_range.start > newline_pos for pid in a.text_part.part_ids)
        and a.keyframes[0].value != clip.object.style.color
    ]
    # Both line 1 and line 2 begin highlighting at tick 0 simultaneously (not line 1 then line 2).
    assert line1_starts == [0]
    assert line2_starts == [0]
