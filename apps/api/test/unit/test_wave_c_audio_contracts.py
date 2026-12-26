"""Wave 2 (Worker C) unit contracts for the unified Rookie audio architecture."""

from __future__ import annotations

import json
import subprocess
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import AsyncMock
from uuid import uuid4

import pytest
from pydantic import ValidationError

from app.chat.editor import (
    EDITOR_NAMES,
    EditAudioClipArgs,
    GenerateSfxArgs,
    InsertAudioArgs,
    TrackEdit,
    _resolve_music_section_start,
)
from app.chat.editor_media import (
    _resolve_anchor_start_seconds,
    execute_generate_sfx,
)
from app.chat.perception import PERCEPTION_TOOLS
from app.chat.perception.executes import SearchMusicParams, search_music
from app.chat.turn_tools import PLAN_READ_TOOLS
from app.editing.revisions import music_clips_for_window
from app.editing.schemas import (
    Animation,
    AudioObject,
    Clip,
    ClipSource,
    CompositionContent,
    Easing,
    Keyframe,
    Scene,
    SourceBinding,
    TimeRange,
    Timeline,
    Track,
    VersionSettings,
)
from app.editing.timing import SOURCE_TIMEBASE
from app.editing.validators import ContentValidationError, validate_content
from app.editing.video_spec import compile_video_spec


def _parse_with_video_spec_ts(spec: dict) -> None:
    root = Path(__file__).resolve().parents[4] / "packages" / "video-spec"
    script = f"""
        import {{ videoSpecSchema }} from './src/index.ts';
        const spec = {json.dumps(spec)};
        videoSpecSchema.parse(spec);
        console.log('OK');
    """
    result = subprocess.run(
        ["node", "--import", "tsx", "--input-type=module", "-e", script],
        cwd=root,
        check=True,
        capture_output=True,
        text=True,
    )
    assert result.stdout.strip() == "OK"


def test_audio_object_fields_pan_animation_and_ambience_compile_to_valid_video_spec():
    tb = 90000
    snap_id = uuid4()
    digest = "a" * 64
    snapshots = {
        snap_id: {
            "kind": "audio",
            "digest": digest,
            "storage_key": "sfx/rain.wav",
            "duration_ticks": 10 * tb,
            "meta": {
                "acoustics": {
                    "lufs": -21.5,
                    "active_db_35ms": -18.2,
                    "peak_offset_ms": 120.5,
                    "tail_ms": 800,
                    "bright_ratio": 0.42,
                    "sync_cue": "onset",
                    "energy": "subtle",
                }
            },
        }
    }
    clips = music_clips_for_window(
        settings=VersionSettings(width=1920, height=1080, timebase=tb),
        start=0,
        end=25 * tb,
        source_id=snap_id,
        digest=digest,
        source_ticks=10 * SOURCE_TIMEBASE,
        id_stem="amb_rain",
        gain_db=-3.0,
        fade_in_seconds=0.5,
        fade_out_seconds=1.0,
        loop=True,
        pan=-0.35,
        pitch_semitones=-2.0,
        tone="warm",
        duck_mode="auto",
    )
    assert len(clips) == 1
    clip = clips[0]
    assert clip.object.loop is True
    assert clip.object.pan == -0.35
    assert clip.object.pitch_semitones == -2.0
    assert clip.object.tone == "warm"
    assert clip.object.duck_mode == "auto"

    pan_anim = Animation(
        animation_id="anm_pan_1",
        target_object_id=clip.object.object_id,
        property="audio.pan",
        keyframes=[
            Keyframe(at=0, value=-0.6, easing=Easing(kind="linear")),
            Keyframe(at=25 * tb, value=0.6, easing=Easing(kind="linear")),
        ],
    )
    clip = clip.model_copy(update={"animations": [*clip.animations, pan_anim]})
    content = CompositionContent(
        settings=VersionSettings(width=1920, height=1080, timebase=tb),
        sources=[SourceBinding(snapshot_id=snap_id, snapshot_digest=digest)],
        scenes=[Scene(scene_id="scn_1", range=TimeRange(start=0, end=25 * tb))],
        timeline=Timeline(
            tracks=[
                Track(
                    track_id="trk_amb",
                    kind="audio",
                    role="ambience",
                    order=0,
                    clips=[clip],
                )
            ]
        ),
    )
    validate_content(content, snapshots)
    spec = compile_video_spec(
        content, snapshots, composition_id=uuid4(), version_id=uuid4(), content_digest="b" * 64
    )
    compiled_clip = spec["tracks"][0]["clips"][0]
    assert compiled_clip["object"]["loop"] is True
    assert compiled_clip["object"]["pan"] == -0.35
    assert compiled_clip["object"]["pitch_semitones"] == -2.0
    assert compiled_clip["object"]["tone"] == "warm"
    assert compiled_clip["object"]["duck_mode"] == "auto"
    assert compiled_clip["source"]["start_frame"] == 0
    assert compiled_clip["source"]["end_frame"] == 600  # 10s * 60fps loop window, not 25s
    assert compiled_clip["source"]["acoustics"] == {
        "lufs": -21.5,
        "active_db_35ms": -18.2,
        "peak_offset_ms": 120.5,
        "energy": "subtle",
    }
    _parse_with_video_spec_ts(spec)


def test_ambience_track_rejects_visual_kind():
    content = CompositionContent(
        settings=VersionSettings(width=1920, height=1080),
        timeline=Timeline(tracks=[Track(track_id="t1", kind="visual", role="ambience", order=0)]),
    )
    with pytest.raises(ContentValidationError, match="ambience is an audio bus"):
        validate_content(content, {})


def test_audio_pan_out_of_range_rejected():
    tb = 90000
    snap_id = uuid4()
    digest = "c" * 64
    content = CompositionContent(
        settings=VersionSettings(width=1920, height=1080, timebase=tb),
        sources=[SourceBinding(snapshot_id=snap_id, snapshot_digest=digest)],
        timeline=Timeline(
            tracks=[
                Track(
                    track_id="t1",
                    kind="audio",
                    role="sfx",
                    order=0,
                    clips=[
                        Clip(
                            clip_id="c1",
                            range=TimeRange(start=0, end=tb),
                            source=ClipSource(
                                snapshot_id=snap_id,
                                snapshot_digest=digest,
                                source_range=TimeRange(start=0, end=SOURCE_TIMEBASE),
                            ),
                            object=AudioObject(kind="audio", object_id="o1"),
                            animations=[
                                Animation(
                                    animation_id="a1",
                                    target_object_id="o1",
                                    property="audio.pan",
                                    keyframes=[Keyframe(at=0, value=1.5)],
                                )
                            ],
                        )
                    ],
                )
            ]
        ),
    )
    with pytest.raises(ContentValidationError, match="pan out of"):
        validate_content(content, {snap_id: {"kind": "audio", "digest": digest, "duration_ticks": SOURCE_TIMEBASE}})


def test_music_section_choreography_start_and_align_beat_snap():
    meta = {
        "music": {
            "sections": [
                {"name": "intro", "start_seconds": 0.0, "end_seconds": 12.0},
                {"name": "groove", "start_seconds": 12.0, "end_seconds": 30.0},
                {"name": "highlight", "start_seconds": 30.0, "end_seconds": 60.0},
            ]
        },
        "beat_grid": {
            "beats": [19.8, 20.05, 20.5, 21.0],
        },
    }
    assert (
        _resolve_music_section_start(
            meta,
            start_section="groove",
            align_section_at=None,
            clip_start_seconds=0.0,
            duration_seconds=90.0,
        )
        == 12.0
    )
    # highlight at 30.0 landing at timeline 10.0 -> raw 20.0 -> snaps to beat 20.05 (within 0.35s)
    aligned = _resolve_music_section_start(
        meta,
        start_section=None,
        align_section_at=InsertAudioArgs(
            music_id=uuid4(),
            role="music",
            start_seconds=0.0,
            align_section_at={"section": "highlight", "timeline_seconds": 10.0},
        ).align_section_at,
        clip_start_seconds=0.0,
        duration_seconds=90.0,
    )
    assert aligned == pytest.approx(20.05)

    with pytest.raises(ValueError, match="Unknown music section 'drop'"):
        _resolve_music_section_start(
            meta,
            start_section="drop",
            align_section_at=None,
            clip_start_seconds=0.0,
            duration_seconds=90.0,
        )

    # Mutually exclusive validation
    with pytest.raises(ValidationError):
        InsertAudioArgs(
            music_id=uuid4(),
            role="music",
            start_seconds=0.0,
            start_section="intro",
            source_start_seconds=5.0,
        )


def test_generate_sfx_schema_pruned_unified_and_fuzzy_suggestions():
    schema = GenerateSfxArgs.model_json_schema()
    recipe_prop = schema["properties"]["recipe_id"]
    # Ensure we no longer dump an 80-item enum into every LLM turn
    assert "enum" not in json.dumps(recipe_prop)

    # Accepts both dsp_* and foley_* / sample slugs seamlessly
    dsp = GenerateSfxArgs(sfx_id="dsp_swoosh_cut", at_seconds=1.5)
    assert dsp.recipe_id == "swoosh_cut"
    foley = GenerateSfxArgs(sfx_id="foley_page_turn", at_seconds=2.0, anchor="auto")
    assert foley.sfx_id == "foley_page_turn"
    assert foley.recipe_id is None

    # Fuzzy suggestion for close miss on DSP recipe
    with pytest.raises(ValidationError, match="Did you mean:.*swoosh_cut"):
        GenerateSfxArgs(recipe_id="whoosh_cut")

    # Anchor alignment math
    assert (
        _resolve_anchor_start_seconds(2.0, "auto", sync_cue="onset", peak_offset_ms=250.0, duration_seconds=1.0)
        == 2.0
    )
    assert (
        _resolve_anchor_start_seconds(2.0, "auto", sync_cue="energy_peak", peak_offset_ms=250.0, duration_seconds=1.0)
        == pytest.approx(1.75)
    )
    assert (
        _resolve_anchor_start_seconds(2.0, "end", sync_cue="onset", peak_offset_ms=0.0, duration_seconds=0.8)
        == pytest.approx(1.2)
    )

    # EditAudioClipArgs drops routine duck_windows cleanly
    assert "duck_windows" not in EditAudioClipArgs.model_fields
    with pytest.raises(ValidationError):
        EditAudioClipArgs(clip_id="clp_1", duck_windows=[])  # type: ignore[call-arg]


def test_generate_music_exposed_as_first_class_chat_tool():
    assert "generate_music" in EDITOR_NAMES
    plan_names = {tool.name for tool in PLAN_READ_TOOLS}
    assert "generate_music" in plan_names
    assert "search_music" in PERCEPTION_TOOLS


@pytest.mark.asyncio
async def test_search_music_passes_diversity_and_renders_family_and_sections(monkeypatch):
    captured = {}
    mid = uuid4()
    recent_id = uuid4()

    async def fake_recent(_db, _project, *, max_projects=3):
        assert max_projects == 3
        return [recent_id]

    async def fake_search(_db, **kwargs):
        captured.update(kwargs)
        return [
            SimpleNamespace(
                id=mid,
                title="Clean Pulse",
                summary="Dry minimalist UI groove",
                mood="minimal",
                duration_seconds=90,
                bpm=112,
                genre="electronic",
                energy="medium",
                tags=["ui", "clean"],
                compatible_styles=["swiss"],
                lufs=-14.2,
                use_for=["saas"],
                avoid=["horror"],
                scope="platform",
                status="curated",
                use_count=0,
                meta={
                    "category": "ui",
                    "texture_family": "minimal_pulse",
                    "voice_friendly": True,
                    "sections": [
                        {"name": "intro", "start_seconds": 0, "end_seconds": 12, "voice_friendly": True},
                        {"name": "groove", "start_seconds": 12, "end_seconds": 48, "recommended": True, "voice_friendly": True},
                        {"name": "peak", "start_seconds": 48, "end_seconds": 90, "voice_friendly": False},
                    ],
                },
            )
        ]

    monkeypatch.setattr("app.chat.perception.executes._recent_project_music_ids", fake_recent)
    monkeypatch.setattr("app.pipeline.music.search_music_library", fake_search)

    project = SimpleNamespace(id=uuid4(), user_id=uuid4())
    params = SearchMusicParams(voice_friendly=True, texture_family="minimal_pulse")
    obs = await search_music(AsyncMock(), project, params)

    assert captured["voice_friendly"] is True
    assert captured["texture_family"] == "minimal_pulse"
    assert captured["exclude_recent_ids"] == [recent_id]
    assert "family=minimal_pulse" in obs
    assert "voice_friendly=true" in obs
    assert "*groove(12-48s)" in obs
    assert "peak(48-90s,no_vo)" in obs
    assert "use_for=" not in obs
    assert "avoid=" not in obs


@pytest.mark.asyncio
async def test_search_voices_omits_use_for_and_avoid_labels(monkeypatch):
    from app.chat.perception.executes import SearchVoicesParams, search_voices

    vid = uuid4()

    async def fake_search_voices(_db, **_kwargs):
        return [
            SimpleNamespace(
                id=vid,
                name="温润青年男声",
                scope="platform",
                languages=["zh"],
                gender="male",
                age_band="young_adult",
                pacing="moderate",
                tone_tags=["warm", "gentle"],
                description="温润柔和、略带磁性的青年男声，语调舒展自然。",
                use_for=["科学科普"],
                avoid=["高燃硬广"],
            )
        ]

    monkeypatch.setattr("app.pipeline.voices.search_voices", fake_search_voices)
    project = SimpleNamespace(id=uuid4(), user_id=uuid4())
    obs = await search_voices(AsyncMock(), project, SearchVoicesParams(language="zh"))
    assert "温润青年男声" in obs
    assert "温润柔和" in obs
    assert "use_for=" not in obs
    assert "avoid=" not in obs
    assert "科学科普" not in obs
