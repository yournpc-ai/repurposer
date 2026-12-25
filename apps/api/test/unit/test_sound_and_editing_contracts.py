"""Contracts for sound synthesis, native editing and storyboard readback."""
import json
import subprocess
from pathlib import Path
from typing import get_args
from uuid import uuid4

import pytest

from app.editing.catalog import (
    SOUND_ACOUSTICS, SOUND_RECIPE_CATALOG, TUNE_SCHEMA, VERIFIED_VOICE_IDS,
    SoundRecipeId, build_sound_spec, sound_spec_digest,
)
from app.editing.revisions import build_audio_gain_animation
from app.editing.schemas import (
    Animation, AudioObject, Clip, ClipSource, CompositionContent, Scene, SourceBinding,
    TimeRange, Timeline, Track, VersionSettings,
)
from app.editing.validators import validate_content
from app.editing.video_spec import compile_video_spec

pytestmark = pytest.mark.unit


@pytest.mark.parity
def test_sound_catalog_and_cache_keys_match_typescript():
    """Use the same TS entry point as POST /synthesize-sfx, once per catalog."""
    engine = Path(__file__).resolve().parents[4] / "packages" / "sound-engine"
    script = """
        import { createHash } from 'node:crypto';
        import { SOUND_RECIPES, TUNE_SCHEMA, synthesizeSound, buildSoundSpec, canonicalSoundSpecJson } from './src/index.ts';
        const rows = SOUND_RECIPES.map(recipe => {
          const variants = [{}, ...['min', 'max'].map(bound =>
            Object.fromEntries(Object.entries(recipe.params).map(([k,p]) => [k,p[bound]]))),
            recipe.params.pitch ? {pitch: recipe.params.pitch.min + 0.5, length: recipe.params.length.max + 10} : {}];
          const cases = variants.map((params, i) => {
            const seed = [undefined, 0, 0xffffffff, 17][i];
            const tune = [undefined, {}, Object.fromEntries(Object.entries(TUNE_SCHEMA).map(([k,v])=>[k,v.max])),
              {length_scale: 0.67123901, pitch_st: -3.25, volume_db: -80, punch_pct: 19.5}][i];
            const canonical = canonicalSoundSpecJson(buildSoundSpec({recipeId: recipe.id, params, seed, tune}));
            return {params, seed, tune, canonical, sha: createHash('sha256').update(canonical).digest('hex')};
          });
          return {recipe, cases, schema: TUNE_SCHEMA, acoustics: synthesizeSound({recipeId:recipe.id}).acoustics};
        });
        console.log(JSON.stringify(rows));
    """
    result = subprocess.run(
        ["node", "--import", "tsx", "--input-type=module", "-e", script],
        cwd=engine, check=True, capture_output=True, text=True,
    )
    rows = json.loads(result.stdout)
    assert len(rows) == len(SOUND_RECIPE_CATALOG) >= 80
    assert {row["recipe"]["id"] for row in rows} == set(get_args(SoundRecipeId)) == set(SOUND_RECIPE_CATALOG)
    for row in rows:
        recipe = row["recipe"]
        recipe_id = recipe["id"]
        assert recipe == SOUND_RECIPE_CATALOG[recipe_id]
        assert TUNE_SCHEMA == row["schema"]
        assert SOUND_ACOUSTICS[recipe_id] == row["acoustics"]
        for case in row["cases"]:
            spec = build_sound_spec(recipe_id, case["params"], case.get("seed"), case.get("tune"))
            assert spec["engine_version"] == 3
            assert json.dumps(spec, sort_keys=True, separators=(",", ":")).encode() == case["canonical"].encode()
            assert sound_spec_digest(spec) == case["sha"]


def test_sound_spec_digest_excludes_discovery_metadata():
    spec_a = build_sound_spec("impact", params={"pitch": 82, "tone": 38}, seed=1248)
    digest_a = sound_spec_digest(spec_a)

    # Mutating discovery metadata must not affect spec digest.
    old_desc = SOUND_RECIPE_CATALOG["impact"]["desc"]
    try:
        SOUND_RECIPE_CATALOG["impact"]["desc"] = "Completely rewritten marketing description"
        spec_b = build_sound_spec("impact", params={"pitch": 82, "tone": 38}, seed=1248)
        assert sound_spec_digest(spec_b) == digest_a
    finally:
        SOUND_RECIPE_CATALOG["impact"]["desc"] = old_desc

    # Parameter changes MUST change spec digest.
    spec_c = build_sound_spec("impact", params={"pitch": 68, "tone": 38}, seed=1248)
    assert sound_spec_digest(spec_c) != digest_a
    assert len(VERIFIED_VOICE_IDS) >= 8


def test_audio_gain_envelope_fades_and_ducking_compile_without_collapsed_frames():
    tb = 90000
    bgm_id = uuid4()
    bgm_digest = "f" * 64
    snapshots = {
        bgm_id: {
            "kind": "audio",
            "digest": bgm_digest,
            "storage_key": "music/bgm.mp3",
            "duration_ticks": 40 * tb,
            "meta": {},
        }
    }
    anim_dict = build_audio_gain_animation(
        object_id="obj_bgm",
        clip_start_ticks=0,
        clip_end_ticks=36 * tb,
        timebase=tb,
        fps_num=30,
        fps_den=1,
        fade_in_seconds=1.2,
        fade_out_seconds=2.0,
    )
    assert anim_dict is not None
    anim = Animation.model_validate(anim_dict)
    assert anim.keyframes[0].at == 0 and anim.keyframes[0].value == 0.0
    assert anim.keyframes[-1].at == 36 * tb and anim.keyframes[-1].value == 0.0
    assert all(0.0 <= float(kf.value) <= 1.0 for kf in anim.keyframes)

    content = CompositionContent(
        settings=VersionSettings(width=1920, height=1080, timebase=tb),
        sources=[SourceBinding(snapshot_id=bgm_id, snapshot_digest=bgm_digest)],
        scenes=[Scene(scene_id="scn_1", range=TimeRange(start=0, end=36 * tb))],
        timeline=Timeline(tracks=[
            Track(
                track_id="trk_editor_music",
                kind="audio",
                role="music",
                order=0,
                clips=[
                    Clip(
                        clip_id="clp_bgm",
                        range=TimeRange(start=0, end=36 * tb),
                        scene_id=None,
                        source=ClipSource(
                            snapshot_id=bgm_id,
                            snapshot_digest=bgm_digest,
                            source_range=TimeRange(start=0, end=36 * tb),
                        ),
                        object=AudioObject(kind="audio", object_id="obj_bgm", gain_db=-24.0),
                        animations=[anim],
                    )
                ],
            )
        ]),
    )
    validate_content(content, snapshots)
    spec = compile_video_spec(
        content, snapshots, composition_id=uuid4(), version_id=uuid4(), content_digest="1" * 64
    )
    compiled_anim = spec["tracks"][0]["clips"][0]["animations"][0]
    assert compiled_anim["property"] == "audio.gain"
    frames = [kf["at"] for kf in compiled_anim["keyframes"]]
    assert frames == sorted(set(frames))


def test_swoosh_cut_catalog_and_digest_isolation():
    spec_a = build_sound_spec("swoosh_cut", {"length": 340, "pitch": 560}, seed=99)
    spec_b = build_sound_spec("swoosh_cut", {"length": 340, "pitch": 560}, seed=99)
    spec_c = build_sound_spec("swoosh_cut", {"length": 340, "pitch": 420}, seed=99)
    assert sound_spec_digest(spec_a) == sound_spec_digest(spec_b)
    assert sound_spec_digest(spec_a) != sound_spec_digest(spec_c)


def test_parse_tool_arguments_repairs_comma_slips_but_rejects_truncation():
    from app.providers.llm.base import LLMSchemaError
    from app.providers.llm.openai_chat import _parse_tool_arguments

    repaired = _parse_tool_arguments(
        "configure_timeline",
        '{"name":"OxValue" "fps":30,"items":[{"a":1 "b":"x, }"},],}',
        "tool_calls",
    )
    assert repaired == {"name": "OxValue", "fps": 30, "items": [{"a": 1, "b": "x, }"}]}

    with pytest.raises(LLMSchemaError):
        _parse_tool_arguments("configure_timeline", '{"name":"truncated', "tool_calls")




def test_derived_scenes_and_storyboard_fill_main_gaps_without_shattering():
    from app.editing.schemas import (
        AudioObject,
        Clip,
        ClipSource,
        CompositionContent,
        ImageObject,
        LayoutBox,
        ProgramObject,
        Scene,
        SourceBinding,
        TimeRange,
        Track,
    )
    from app.editing.storyboard import storyboard_payload

    tb = 90000
    music_sid = uuid4()
    img_sid = uuid4()
    digest = "b" * 64

    # Simulates a multi-track composition where main covers [0-5s] and [14-20s],
    # overlay fills gap [5-9s] and [9-14s], a staggered overlay starts at 0.2s inside
    # main [0-5s] (must NOT shatter Act 1), and a 0.34s flash straddles the 5.0s cut.
    content = CompositionContent(
        settings={"width": 1920, "height": 1080, "timebase": tb},
        sources=[
            SourceBinding(snapshot_id=music_sid, snapshot_digest=digest),
            SourceBinding(snapshot_id=img_sid, snapshot_digest=digest),
        ],
        # Legacy persisted 2-scene derived list (must be upgraded on read without mutation)
        scenes=[
            Scene(scene_id="timeline", derived=True, range=TimeRange(start=0, end=14 * tb)),
            Scene(scene_id="cut_end", derived=True, range=TimeRange(start=14 * tb, end=20 * tb)),
        ],
        timeline={
            "tracks": [
                Track(
                    track_id="trk_music",
                    kind="audio",
                    role="music",
                    order=0,
                    clips=[
                        Clip(
                            clip_id="clp_music",
                            range=TimeRange(start=0, end=20 * tb),
                            source=ClipSource(snapshot_id=music_sid, snapshot_digest=digest),
                            object=AudioObject(kind="audio", object_id="obj_music"),
                        )
                    ],
                ),
                Track(
                    track_id="trk_main",
                    kind="visual",
                    role="main",
                    order=1,
                    clips=[
                        Clip(
                            clip_id="prog_open",
                            range=TimeRange(start=0, end=5 * tb),
                            object=ProgramObject(
                                kind="program",
                                object_id="obj_open",
                                label="Opening curve",
                                source="export function render() {}",
                                sha256=digest,
                                layout=LayoutBox(x=0, y=0, width=1920, height=1080),
                            ),
                        ),
                        Clip(
                            clip_id="prog_close",
                            range=TimeRange(start=14 * tb, end=20 * tb),
                            object=ProgramObject(
                                kind="program",
                                object_id="obj_close",
                                label="Closing CTA",
                                source="export function render() {}",
                                sha256=digest,
                                layout=LayoutBox(x=0, y=0, width=1920, height=1080),
                            ),
                        ),
                    ],
                ),
                Track(
                    track_id="trk_overlay",
                    kind="visual",
                    role="overlay",
                    order=2,
                    clips=[
                        Clip(
                            clip_id="prog_stagger",
                            range=TimeRange(start=int(0.2 * tb), end=5 * tb),
                            object=ProgramObject(
                                kind="program",
                                object_id="obj_stagger",
                                source="export function render() {}",
                                sha256=digest,
                                layout=LayoutBox(x=0, y=0, width=1920, height=1080),
                            ),
                        ),
                        Clip(
                            clip_id="img_act2",
                            range=TimeRange(start=5 * tb, end=9 * tb),
                            source=ClipSource(snapshot_id=img_sid, snapshot_digest=digest),
                            object=ImageObject(
                                kind="image",
                                object_id="obj_img2",
                                layout=LayoutBox(x=0, y=0, width=1920, height=1080),
                            ),
                        ),
                        Clip(
                            clip_id="prog_act3",
                            range=TimeRange(start=9 * tb, end=14 * tb),
                            object=ProgramObject(
                                kind="program",
                                object_id="obj_act3",
                                source="export function render() {}",
                                sha256=digest,
                                layout=LayoutBox(x=0, y=0, width=1920, height=1080),
                            ),
                        ),
                    ],
                ),
                Track(
                    track_id="trk_flash",
                    kind="visual",
                    role="overlay",
                    order=3,
                    clips=[
                        Clip(
                            clip_id="prog_flash_1",
                            range=TimeRange(start=int(4.83 * tb), end=int(5.17 * tb)),
                            object=ProgramObject(
                                kind="program",
                                object_id="obj_flash_1",
                                source="export function render() {}",
                                sha256=digest,
                                layout=LayoutBox(x=0, y=0, width=1920, height=1080),
                            ),
                        ),
                    ],
                ),
            ]
        },
    )

    payload = storyboard_payload(
        content,
        composition_id=uuid4(),
        version_id=uuid4(),
        version=3,
        content_digest=digest,
        source_facts={
            music_sid: {"kind": "audio", "meta": {"music": {"title": "Signal & Evidence"}, "beat_grid": {"bpm": 135.7}}},
            img_sid: {"kind": "image", "meta": {"origin": "web_view"}},
        },
    )
    # Persisted content.scenes must remain untouched (read-only projection)
    assert len(content.scenes) == 2
    assert payload["music"] == {"title": "Signal & Evidence", "bpm": 135.7, "duration_seconds": 20.0}
    ranges = [(s["range_seconds"]["start"], s["range_seconds"]["end"]) for s in payload["scenes"]]
    assert ranges == [(0.0, 5.0), (5.0, 9.0), (9.0, 14.0), (14.0, 20.0)]
    assert payload["scenes"][0]["label"] == "Opening curve"
    assert payload["scenes"][0]["transition_after"] == "flash"
    assert payload["scenes"][1]["visual_highlights"] == ["web_capture"]
    assert payload["scenes"][2]["visual_highlights"] == ["motion_graphics"]
    assert payload["scenes"][3]["label"] == "Closing CTA"


def test_review_visual_targets_avoid_transition_windows():
    from app.tools.video.review import _active_transitions, _visual_targets

    spec = {
        "duration_frames": 300,
        "tracks": [
            {
                "kind": "visual",
                "clips": [
                    {"clip_id": "clp_1", "scene_id": "scene_1", "start_frame": 0, "end_frame": 150},
                    {"clip_id": "clp_2", "scene_id": "scene_2", "start_frame": 150, "end_frame": 300},
                ],
            },
            {
                "kind": "visual",
                "clips": [
                    # Caption ends at 144, creating a 6-frame gap [144, 150) wholly inside transition [142, 158)
                    {"clip_id": "cap_1", "scene_id": "scene_1", "start_frame": 10, "end_frame": 144},
                ],
            },
        ],
        "transitions": [
            {
                "transition_id": "trn_1",
                "kind": "whip_pan",
                "from_clip_id": "clp_1",
                "to_clip_id": "clp_2",
                "start_frame": 142,
                "end_frame": 158,
                "cut_frame": 150,
            }
        ],
    }
    targets = _visual_targets(spec)
    assert targets
    for frame, _ in targets:
        assert not _active_transitions(spec, int(frame)), f"sampled frame {frame} fell inside transition window"


