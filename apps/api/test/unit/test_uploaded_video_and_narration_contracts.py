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
from app.editing.revisions import SetTextOp, expand_revision_op, set_text_ops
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
from app.editing.source_selection import SourceSelectionAnswer, resolve_selection, source_sentences
from app.editing.timing import SOURCE_TIMEBASE
from app.editing.validators import validate_content
from app.editing.video_spec import compile_video_spec
from app.pipeline.errors import user_error_line
from app.tools.video.design import CompositionSceneAuthoring, _expand_scene_authoring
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


async def expanded_content():
    scene = CompositionSceneAuthoring(
        scene_id="scn_pricing",
        snapshot_id=VIDEO_ID,
        source_query="the pricing argument; include the previous sentence too",
        captions_asr=True,
        source_fit="cover",
        source_transform=Transform(x=12),
        source_gain_db=-18,
    )

    async def select(*, query, sentences):
        assert query and sentences
        return SourceSelectionAnswer(sentence_ids=["asr_0003", "asr_0004", "asr_0005"])

    from unittest.mock import patch

    with patch("app.tools.video.agents.source_selector.call", new=select):
        expanded = await _expand_scene_authoring(
            initial_content().model_dump(mode="json"),
            scene,
            FACTS,
        )
        return CompositionContent.model_validate(expanded)


def clip_by_id(content, clip_id):
    return next(
        clip
        for track in content.timeline.tracks
        for clip in track.clips
        if clip.clip_id == clip_id
    )


@pytest.mark.asyncio
async def test_semantic_middle_selection_captions_fixed_layout_and_dialogue_spec():
    content = await expanded_content()
    source = clip_by_id(content, "clp_scn_pricing_source")
    assert source.range.duration == 13 * SOURCE_TIMEBASE
    assert source.source.source_range == TimeRange(
        start=12 * SOURCE_TIMEBASE,
        end=25 * SOURCE_TIMEBASE,
    )
    assert isinstance(source.object, VideoObject)
    assert source.object.fit == "cover"
    assert source.object.transform.x == 12
    assert source.object.gain_db == -18
    assert source.object.muted is False

    captions = [
        clip
        for track in content.timeline.tracks
        if track.role == "caption"
        for clip in track.clips
    ]
    assert len(captions) == 3
    assert all(clip.object.style.background is None for clip in captions)
    assert [clip.range.duration for clip in captions] == [
        6 * SOURCE_TIMEBASE,
        3 * SOURCE_TIMEBASE,
        3 * SOURCE_TIMEBASE,
    ]
    assert captions[0].object.caption.source_range == TimeRange(
        start=12 * SOURCE_TIMEBASE,
        end=18 * SOURCE_TIMEBASE,
    )
    assert captions[1].object.caption.source_range == TimeRange(
        start=18 * SOURCE_TIMEBASE,
        end=21 * SOURCE_TIMEBASE,
    )
    assert captions[2].object.caption.source_range == TimeRange(
        start=22 * SOURCE_TIMEBASE,
        end=25 * SOURCE_TIMEBASE,
    )
    assert captions[1].object.text + " " + captions[2].object.text == "Annual plans include support."

    dub_clip = Clip(
        clip_id="clp_dub",
        range=TimeRange(start=0, end=13 * SOURCE_TIMEBASE),
        scene_id="scn_pricing",
        source={
            "snapshot_id": AUDIO_ID,
            "snapshot_digest": AUDIO_DIGEST,
            "source_range": {"start": 0, "end": 13 * SOURCE_TIMEBASE},
        },
        object=AudioObject(kind="audio", object_id="obj_dub", gain_db=-3),
        animations=[],
    )
    content = apply_ops(content, [
        BindSource(op="bind_source", snapshot_id=AUDIO_ID),
        AddTrack(
            op="add_track",
            track=Track(
                track_id="trk_dialogue",
                kind="audio",
                role="dialogue",
                order=0,
                clips=[],
            ),
        ),
        AddClip(op="add_clip", track_id="trk_dialogue", clip=dub_clip),
    ], {VIDEO_ID: VIDEO_DIGEST, AUDIO_ID: AUDIO_DIGEST})
    validate_content(content, FACTS)
    spec = compile_video_spec(
        content,
        FACTS,
        composition_id=COMPOSITION_ID,
        version_id=VERSION_ID,
        content_digest="e" * 64,
    )
    assert (spec["width"], spec["height"]) == (1080, 1920)
    compiled = {
        clip["clip_id"]: clip
        for track in spec["tracks"]
        for clip in track["clips"]
    }
    assert compiled[source.clip_id]["source"]["start_frame"] == 360
    assert compiled[source.clip_id]["source"]["end_frame"] == 750
    assert compiled["clp_dub"]["object"] == {
        "kind": "audio",
        "object_id": "obj_dub",
        "gain_db": -3.0,
    }
    assert compiled["clp_dub"]["source"]["end_frame"] == 390
    assert len([clip for clip in compiled if clip.startswith("clp_caption_")]) == 3


@pytest.mark.asyncio
async def test_hand_edited_caption_becomes_independent_without_changing_source_window():
    content = await expanded_content()
    content = apply_ops(content, set_text_ops(
        content,
        SetTextOp(
            op="set_text",
            clip_id="clp_caption_scn_pricing_asr_0003",
            text="Pricing made simple.",
        ),
    ), {VIDEO_ID: VIDEO_DIGEST})
    validate_content(content, FACTS)
    edited = clip_by_id(content, "clp_caption_scn_pricing_asr_0003")
    assert edited.object.text == "Pricing made simple."
    assert edited.object.caption.state == "independent"
    assert edited.object.caption.source_range == TimeRange(
        start=12 * SOURCE_TIMEBASE,
        end=18 * SOURCE_TIMEBASE,
    )
    source = clip_by_id(content, "clp_scn_pricing_source")
    assert source.source.source_range.duration == 13 * SOURCE_TIMEBASE
    assert source.range.duration == 13 * SOURCE_TIMEBASE


def test_selection_rejects_disconnected_and_unknown_sentences():
    sentences = source_sentences(WORDS, duration_ticks=FACT["duration_ticks"])
    with pytest.raises(ValueError, match="contiguous"):
        resolve_selection(
            sentences,
            SourceSelectionAnswer(sentence_ids=["asr_0002", "asr_0005"]),
        )
    with pytest.raises(ValueError, match="unknown"):
        resolve_selection(
            sentences,
            SourceSelectionAnswer(sentence_ids=["not-a-sentence"]),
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


@pytest.mark.asyncio
async def test_ready_narration_audio_and_caption_provenance():
    content = await expanded_content()
    payload = NarrationPayload(
        source_timebase=SOURCE_TIMEBASE,
        duration_ticks=13 * SOURCE_TIMEBASE,
        sentences=[
            NarrationSentence(
                sentence_id="s0001",
                text="Annual plans",
                text_start=0,
                text_end=12,
                start_tick=0,
                end_tick=5 * SOURCE_TIMEBASE,
                match=1.0,
                status="aligned",
                words=[NarrationWord(
                    word_id="w000001",
                    text="Annual plans",
                    text_start=0,
                    text_end=12,
                    start_tick=0,
                    end_tick=5 * SOURCE_TIMEBASE,
                    timing="anchored",
                )],
            ),
            NarrationSentence(
                sentence_id="s0002",
                text="include support.",
                text_start=13,
                text_end=29,
                start_tick=5 * SOURCE_TIMEBASE,
                end_tick=13 * SOURCE_TIMEBASE,
                match=1.0,
                status="aligned",
                words=[NarrationWord(
                    word_id="w000002",
                    text="include support.",
                    text_start=13,
                    text_end=29,
                    start_tick=5 * SOURCE_TIMEBASE,
                    end_tick=13 * SOURCE_TIMEBASE,
                    timing="anchored",
                )],
            ),
        ],
    )
    alignment_id = uuid4()
    alignment = SimpleNamespace(
        id=alignment_id,
        audio_snapshot_id=AUDIO_ID,
        audio_digest=AUDIO_DIGEST,
        status="READY",
        content_digest="f" * 64,
        algorithm="minimax-t2a-v2-sentence-v1",
        payload=payload.model_dump(mode="json"),
    )
    from app.editing.revisions import AddNarrationOp

    content = apply_ops(content, expand_revision_op(
        AddNarrationOp(
            op="add_narration",
            source_id=AUDIO_ID,
            alignment_id=alignment_id,
            scene_id="scn_pricing",
        ),
        content,
        facts=FACTS,
        narration_alignment=alignment,
    ), {VIDEO_ID: VIDEO_DIGEST, AUDIO_ID: AUDIO_DIGEST})
    validate_content(content, FACTS)

    narration_captions = [
        clip
        for track in content.timeline.tracks
        if track.track_id == "trk_narration_caption_scn_pricing"
        for clip in track.clips
    ]
    assert len(narration_captions) == 2
    assert narration_captions[0].object.caption.narration_alignment_id == alignment_id
    assert narration_captions[0].object.caption.narration_content_digest == "f" * 64

    dialogue = clip_by_id(content, "clp_dialogue_scn_pricing")
    assert dialogue.range.duration == 13 * SOURCE_TIMEBASE
    assert dialogue.source.source_range.duration == 13 * SOURCE_TIMEBASE
    assert narration_captions[1].range.start == 5 * SOURCE_TIMEBASE
    assert narration_captions[1].range.end == 13 * SOURCE_TIMEBASE
    spec = compile_video_spec(
        content,
        FACTS,
        composition_id=COMPOSITION_ID,
        version_id=VERSION_ID,
        content_digest="e" * 64,
    )
    compiled = next(
        clip for track in spec["tracks"] for clip in track["clips"]
        if clip["clip_id"] == "clp_dialogue_scn_pricing"
    )
    assert compiled["source"]["end_frame"] == 390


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
    assert all(c.scene_id is None and c.object.caption.narration_alignment_id == row.id and c.animations for c in caps)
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
