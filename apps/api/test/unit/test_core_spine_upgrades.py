"""Unit tests for Core Spine Upgrades (Slices A, B, C):
- Open SoundGraph DSP + ModalLayer + batch insert_sfx validation
- Project-level VideoSpec rhythm clock (beats, onsets, speech_words, zero-drift omission)
- 3-tier preview (inspect_seconds schema, av_sync_deltas telemetry)
"""

from __future__ import annotations

from uuid import uuid4

import pytest

from app.chat.editor import GenerateSfxArgs, PreviewArgs, TrackEdit
from app.editing.catalog import (
    CUSTOM_GRAPH_RECIPE_ID,
    build_custom_sound_spec,
    normalize_custom_sound_graph,
    sound_spec_digest,
)
from app.editing.schemas import (
    AudioObject,
    Clip,
    ClipSource,
    CompositionContent,
    Fps,
    ProgramObject,
    SourceBinding,
    TimeRange,
    Timeline,
    Track,
    VersionSettings,
)
from app.editing.timing import SOURCE_TIMEBASE
from app.editing.video_spec import compile_video_spec
from app.tools.video.preview import _av_sync_deltas


def test_custom_sound_graph_normalization_and_batch_args():
    raw_graph = {
        "durationMs": 450,
        "drive": 0.5,
        "layers": [
            {
                "kind": "oscillator",
                "waveform": "sine",
                "freqStart": 150,
                "freqEnd": 35,
                "pitchDecayRate": 20,
                "gain": 0.9,
                "envelope": {"attackMs": 1.2, "decayMs": 220, "releaseMs": 20},
            },
            {
                "kind": "modal",
                "freqStart": 620,
                "ratios": [1, 2.76, 5.4],
                "amps": [1.0, 0.65, 0.35],
                "decaysMs": [160, 100, 60],
                "strike": 0.4,
                "gain": 0.7,
                "envelope": {"attackMs": 0.8, "decayMs": 200},
            },
        ],
    }
    norm = normalize_custom_sound_graph(raw_graph)
    assert norm["durationMs"] == 450
    assert len(norm["layers"]) == 2
    assert norm["layers"][1]["kind"] == "modal"

    spec = build_custom_sound_spec(raw_graph, seed=99)
    assert spec["recipe_id"] == CUSTOM_GRAPH_RECIPE_ID
    assert len(sound_spec_digest(spec)) == 64

    batch = TrackEdit[GenerateSfxArgs](
        items=[
            GenerateSfxArgs(graph=raw_graph, label="Metal Crash", at_seconds=3.45, anchor="peak", gain_db=-10.0),
            GenerateSfxArgs(sfx_id="dsp_select_tick", at_seconds=4.10, anchor="onset", gain_db=-14.0),
        ]
    )
    assert len(batch.items) == 2

    with pytest.raises(ValueError, match="not both"):
        GenerateSfxArgs(sfx_id="dsp_select_tick", graph=raw_graph)


def test_compile_video_spec_emits_project_rhythm_and_omits_when_absent():
    comp_id = uuid4()
    ver_id = uuid4()
    digest = "a" * 64
    tb = 60000

    box = {"x": 100, "y": 400, "width": 1720, "height": 280}
    prog_src = "export function render(ctx) { ctx.root.textContent = 'HELLO'; }"
    prog_sha = "e" * 64

    # Without audio: rhythm key must be omitted completely (zero drift for existing specs)
    text_only = CompositionContent(
        settings=VersionSettings(width=1920, height=1080, fps=Fps(num=30, den=1), timebase=tb),
        timeline=Timeline(
            tracks=[
                Track(
                    track_id="t1",
                    kind="visual",
                    role="title",
                    order=0,
                    clips=[
                        Clip(
                            clip_id="c1",
                            range=TimeRange(start=0, end=3 * tb),
                            object=ProgramObject(kind="program", object_id="o1", source=prog_src, sha256=prog_sha, layout=box),
                        )
                    ],
                )
            ]
        ),
    )
    spec_plain = compile_video_spec(text_only, {}, composition_id=comp_id, version_id=ver_id, content_digest=digest)
    assert "rhythm" not in spec_plain

    # With music beat_grid + onsets + dialogue speech_words: rhythm projects cleanly into timeline seconds
    music_snap = uuid4()
    music_digest = "b" * 64
    voice_snap = uuid4()
    voice_digest = "c" * 64
    with_audio = CompositionContent(
        settings=VersionSettings(width=1920, height=1080, fps=Fps(num=30, den=1), timebase=tb),
        sources=[
            SourceBinding(snapshot_id=music_snap, snapshot_digest=music_digest),
            SourceBinding(snapshot_id=voice_snap, snapshot_digest=voice_digest),
        ],
        timeline=Timeline(
            tracks=[
                Track(
                    track_id="t1",
                    kind="visual",
                    role="title",
                    order=0,
                    clips=[
                        Clip(
                            clip_id="c1",
                            range=TimeRange(start=0, end=4 * tb),
                            object=ProgramObject(kind="program", object_id="o1", source=prog_src, sha256=prog_sha, layout=box),
                        ),
                        Clip(
                            clip_id="c2",
                            range=TimeRange(start=2 * tb, end=4 * tb),
                            object=ProgramObject(kind="program", object_id="o2", source=prog_src, sha256=prog_sha, layout=box),
                        ),
                    ],
                ),
                Track(
                    track_id="a_music",
                    kind="audio",
                    role="music",
                    order=1,
                    clips=[
                        Clip(
                            clip_id="m1",
                            range=TimeRange(start=0, end=4 * tb),
                            source=ClipSource(
                                snapshot_id=music_snap,
                                snapshot_digest=music_digest,
                                source_range=TimeRange(start=10 * SOURCE_TIMEBASE, end=14 * SOURCE_TIMEBASE),
                            ),
                            object=AudioObject(kind="audio", object_id="om1"),
                        )
                    ],
                ),
                Track(
                    track_id="a_voice",
                    kind="audio",
                    role="dialogue",
                    order=2,
                    clips=[
                        Clip(
                            clip_id="v1",
                            range=TimeRange(start=int(0.5 * tb), end=3 * tb),
                            source=ClipSource(
                                snapshot_id=voice_snap,
                                snapshot_digest=voice_digest,
                                source_range=TimeRange(start=0, end=int(2.5 * SOURCE_TIMEBASE)),
                            ),
                            object=AudioObject(kind="audio", object_id="ov1"),
                        )
                    ],
                ),
            ]
        ),
    )
    snapshots = {
        music_snap: {
            "kind": "audio",
            "digest": music_digest,
            "storage_key": "s3://music.mp3",
            "duration_ticks": 30 * SOURCE_TIMEBASE,
            "meta": {
                "beat_grid": {"bpm": 120.0, "beats": [10.0, 10.5, 11.0, 11.5, 12.0, 12.5, 13.0, 13.5]},
                "audio_profile": {"onsets": [{"t": 10.0, "strength": 0.9}, {"t": 12.0, "strength": 0.85}]},
            },
        },
        voice_snap: {
            "kind": "audio",
            "digest": voice_digest,
            "storage_key": "s3://voice.wav",
            "duration_ticks": 3 * SOURCE_TIMEBASE,
            "meta": {"transcript": {"words": [{"text": "Hello", "start": 0.1, "end": 0.55}]}},
        },
    }
    spec_rhythm = compile_video_spec(
        with_audio,
        snapshots,
        composition_id=comp_id,
        version_id=ver_id,
        content_digest=digest,
    )
    assert "rhythm" in spec_rhythm
    assert spec_rhythm["rhythm"]["bpm"] == 120.0
    assert spec_rhythm["rhythm"]["beats_s"][:4] == [0.0, 0.5, 1.0, 1.5]
    assert spec_rhythm["rhythm"]["onsets_s"] == [0.0, 2.0]
    assert spec_rhythm["rhythm"]["speech_words"] == [{"text": "Hello", "start_s": 0.6, "end_s": 1.05}]

    # Deterministic A/V sync delta check on cut at t=2.0s (exact beat 2.0s -> 0ms delta!)
    deltas = _av_sync_deltas(spec_rhythm)
    assert len(deltas) == 1
    assert deltas[0]["cut_seconds"] == 2.0
    assert deltas[0]["beat_delta_ms"] == 0
    assert "off_beat" not in deltas[0]


def test_preview_args_accepts_microscope_inspect_seconds():
    args = PreviewArgs(inspect_seconds=[1.85, 3.46, 9.05])
    assert args.inspect_seconds == [1.85, 3.46, 9.05]
    with pytest.raises(ValueError):
        PreviewArgs(inspect_seconds=[0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7])


def test_tool_schemas_and_trace_debug_telemetry():
    from app.agents.tool_loop import _tool_span_debug
    from app.providers.llm.turn_trace import _markdown
    from app.tools.video.programs import ProgramArgs

    # 1. Verify LLM-visible JSON schemas actually advertise ctx v2, microscope preview, and freeform SoundGraph
    prog_desc = ProgramArgs.model_json_schema()["properties"]["source"]["description"]
    for token in ("localTime", "state", "onDispose", "safeArea", "audio", "measureText", "rand", "noise2D", "assetMeta"):
        assert token in prog_desc, f"Missing {token} in ProgramArgs.source description"

    preview_schema = PreviewArgs.model_json_schema()
    assert "inspect_seconds" in preview_schema["properties"]

    sfx_props = GenerateSfxArgs.model_json_schema()["properties"]
    for hidden_dsp_key in ("graph", "params", "tune"):
        assert hidden_dsp_key not in sfx_props
    pitch_num = next(b for b in sfx_props["pitch_semitones"]["anyOf"] if b.get("type") == "number")
    assert pitch_num["minimum"] == -4.0
    assert pitch_num["maximum"] == 4.0

    # 2. Verify structured trace debug extraction for preview, insert_program, insert_sfx
    prog_params = ProgramArgs(
        start_seconds=0,
        end_seconds=3,
        source=(
            "export function render(ctx) { "
            "const w = ctx.measureText('HI', {size: 120}).width; "
            "ctx.state.hits = ctx.audio.beats.length; "
            "return `<div style='color:${ctx.theme.accent}'>${ctx.localTime}:${w}</div>`; }"
        ),
    )
    prog_dbg = _tool_span_debug("insert_program", prog_params, {})
    assert set(prog_dbg["ctx_v2_features"]) >= {"state", "localTime", "theme", "audio", "measureText"}

    sfx_batch = TrackEdit[GenerateSfxArgs](
        items=[
            GenerateSfxArgs(
                graph={"durationMs": 300, "layers": [{"kind": "modal", "freqStart": 500, "ratios": [1, 2.76], "gain": 0.8, "envelope": {"attackMs": 1, "decayMs": 120}}]},
                at_seconds=1.5,
                anchor="peak",
            ),
            GenerateSfxArgs(sfx_id="dsp_select_tick", at_seconds=2.0, anchor="onset"),
        ]
    )
    sfx_dbg = _tool_span_debug("insert_sfx", sfx_batch, {})
    assert sfx_dbg == {
        "item_count": 2,
        "custom_graph_count": 1,
        "preset_count": 1,
        "custom_layer_kinds": ["modal"],
    }

    prev_dbg = _tool_span_debug(
        "preview",
        PreviewArgs(inspect_seconds=[1.5, 3.46]),
        {
            "visual_evidence_mode": "microscope_frames",
            "sample_seconds": [1.5, 3.46],
            "layout_checks": [],
            "diagnostics": {
                "rhythm_summary": {"has_rhythm": True, "bpm": 120.0, "beats_count": 16, "onsets_count": 8, "speech_words_count": 0},
                "av_sync_deltas": [{"cut_seconds": 1.5, "beat_delta_ms": 0}, {"cut_seconds": 3.46, "beat_delta_ms": 110, "off_beat": True}],
            },
        },
    )
    assert prev_dbg["visual_evidence_mode"] == "microscope_frames"
    assert prev_dbg["inspect_seconds"] == [1.5, 3.46]
    assert prev_dbg["av_sync_cuts"] == 2
    assert prev_dbg["off_beat_cuts"] == 1
    assert prev_dbg["rhythm"]["bpm"] == 120.0

    # 3. Verify turn trace markdown summary renders both assembly_diagnostics and tool_span debug
    md = _markdown([
        {"event": "prompt_assembly", "iteration": 2, "template_files": ["video_editor.j2"], "context_sources": {}, "project_resources": {}, "diagnostics": {"evicted_preview_messages": 1, "evicted_media_parts": 1}},
        {"event": "tool_span", "iteration": 2, "tool_name": "preview", "duration_ms": 420, "ok": True, "debug": prev_dbg},
        {"event": "turn_summary", "turn_id": "t-1", "conversation_id": "c-1", "project_id": "p-1", "outcome": "done", "duration_ms": 1200, "total_iterations": 3},
    ])
    assert "assembly_diagnostics" in md
    assert "evicted_preview_messages" in md
    assert "microscope_frames" in md
