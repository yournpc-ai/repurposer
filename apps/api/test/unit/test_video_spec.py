"""Video compiler and cross-runtime contracts."""

from __future__ import annotations

import json
from pathlib import Path
import subprocess

import pytest
from pydantic import ValidationError

from app.editing.advanced_ops import build_camera_track
from app.editing.validators import ContentValidationError, validate_content
from app.editing.video_spec import CompileError, compile_video_spec
from app.editing.schemas import (
    Animation,
    CameraTrack,
    Clip,
    Easing,
    SpringParams,
    Transform,
    WiggleParams,
    LayoutBox,
    ProgramObject,
    TimeRange,
    Track,
    VideoObject,
)


from test.support.composition_fixtures import SNAPSHOT_FACTS, valid_content


COMP_ID = "33333333-3333-3333-3333-333333333333"


VER_ID = "44444444-4444-4444-4444-444444444444"


def compile_sample(*, rich=False):
    content = valid_content()
    prog_src = 'export function render(){return "<div style=\\"width:100%;height:100%;background:#3366FF\\"></div>"}'
    content.timeline.tracks.append(
        Track(
            track_id="trk_prog", kind="visual", role="overlay", order=2,
            clips=[Clip(
                clip_id="clp_prog", range=TimeRange(start=0, end=360000), scene_id=None,
                source=None,
                object=ProgramObject(
                    kind="program", object_id="obj_prog",
                    source=prog_src, sha256="a" * 64,
                    layout=LayoutBox(x=40, y=50, width=320, height=180),
                ),
                animations=[],
            )],
        )
    )
    if rich:
        title = next(c for t in content.timeline.tracks for c in t.clips if c.clip_id == "clp_title")
        content.camera = build_camera_track(content, [
            {"at_seconds": 2, "zoom": 1.8, "focus_xy": (0.72, 0.35), "rotate_y": 10, "easing": "spring_smooth"},
        ], wiggle=WiggleParams(frequency=1, amplitude=2), wiggle_seconds=(1, 3))
        title.parent_clip_id = "clp_bg"
        title.velocity_blur = 0.5
        title.object.transform = Transform(rotate_x=16, rotate_y=-6, perspective=900)
        title.animations.append(Animation(
            animation_id="tilt", target_object_id=title.object.object_id, property="transform.rotate_y",
            keyframes=[{"at": 0, "value": 15, "easing": {"kind": "spring", "spring": {"damping": 14}}},
                       {"at": 90000, "value": 0}], wiggle=WiggleParams(frequency=2, amplitude=0.5),
        ))
    return compile_video_spec(
        content,
        SNAPSHOT_FACTS,
        composition_id=COMP_ID,
        version_id=VER_ID,
        content_digest="c" * 64,
    )


def test_video_spec_enforces_the_current_production_frame_cap():
    content = valid_content()
    content.settings.fps.num = 60
    clip = content.timeline.tracks[0].clips[0]
    clip.range = TimeRange(start=0, end=300 * content.settings.timebase)
    assert compile_video_spec(content, SNAPSHOT_FACTS, composition_id=COMP_ID, version_id=VER_ID,
                              content_digest="c" * 64)["duration_frames"] == 18000
    clip.range.end += content.settings.timebase // 60
    with pytest.raises(CompileError, match="18000 frames"):
        compile_video_spec(
            content,
            SNAPSHOT_FACTS,
            composition_id=COMP_ID,
            version_id=VER_ID,
            content_digest="c" * 64,
        )


def test_spec_shape_and_quantization():
    spec = compile_sample()
    assert spec["family"] == "video" and spec["format"] == 1
    assert spec["fps"] == {"num": 60, "den": 1}
    assert spec["width"] == 1920 and spec["height"] == 1080
    assert spec["duration_frames"] == 240  # 4s @ 60fps
    assert spec["provenance"] == {
        "composition_id": COMP_ID,
        "composition_version_id": VER_ID,
        "content_digest": "c" * 64,
    }

    tracks = {t["track_id"]: t for t in spec["tracks"]}
    clips = {c["clip_id"]: c for t in spec["tracks"] for c in t["clips"]}

    # Output windows quantized at the single seat (0.3s fade-in = 18 frames).
    assert clips["clp_bg"]["start_frame"] == 0 and clips["clp_bg"]["end_frame"] == 240
    assert clips["clp_title"]["start_frame"] == 60 and clips["clp_title"]["end_frame"] == 240
    fade = clips["clp_title"]["animations"][0]
    assert fade["keyframes"][0]["at"] == 0 and fade["keyframes"][1]["at"] == 18

    # Static source: image clip has a source URL but NO source window.
    assert clips["clp_bg"]["source"] == {"url": "snapshots/img.png", "digest": "a" * 64}

    # Audio: 1× source window in SOURCE frames at output fps.
    bed = tracks["trk_music"]["clips"][0]
    assert bed["source"] == {
        "url": "snapshots/audio.wav",
        "digest": "b" * 64,
        "start_frame": 0,
        "end_frame": 240,
    }
    assert bed["object"] == {"kind": "audio", "object_id": "obj_bed", "gain_db": -20.0}

    # Text clip: an explicit null source, never an absent key.
    assert clips["clp_title"]["source"] is None
    assert clips["clp_prog"]["object"]["kind"] == "program"
    assert clips["clp_prog"]["source"] is None


def test_provenance_is_identity_not_renderer_state():
    spec = compile_sample()
    # No renderer concepts may leak into the contract surface.
    import json

    blob = json.dumps(spec).lower()
    for banned in ("remotion", "react", "component", "jsx"):
        assert banned not in blob


def test_video_source_window_preserves_one_x_output_frames_and_audio_controls():
    content = valid_content()
    content.settings.fps.num = 30  # Explicitly match the live footage.
    clip = next(c for t in content.timeline.tracks for c in t.clips if c.clip_id == "clp_bg")
    snapshot_id = clip.source.snapshot_id
    clip.object = VideoObject(
        kind="video", object_id="obj_bg", layout=clip.object.layout,
        fit="contain", gain_db=-6.0, muted=True,
    )
    clip.source.source_range = TimeRange(start=45000, end=405000)  # 0.5–4.5s
    facts = {**SNAPSHOT_FACTS, snapshot_id: {
        **SNAPSHOT_FACTS[snapshot_id], "kind": "video", "duration_ticks": 540000,
        "storage_key": "snapshots/video.mp4",
    }}
    spec = compile_video_spec(
        content, facts, composition_id=COMP_ID, version_id=VER_ID, content_digest="c" * 64
    )
    compiled = next(c for t in spec["tracks"] for c in t["clips"] if c["clip_id"] == "clp_bg")
    assert compiled["source"]["start_frame"] == 15
    assert compiled["source"]["end_frame"] == 135  # exact 120-frame output window
    assert compiled["object"]["fit"] == "contain"
    assert compiled["object"]["gain_db"] == -6.0
    assert compiled["object"]["muted"] is True


def test_missing_snapshot_facts_fail_compile():
    content = valid_content()
    with pytest.raises(CompileError, match="not resolved"):
        compile_video_spec(
            content, {}, composition_id=COMP_ID, version_id=VER_ID, content_digest="c" * 64
        )


@pytest.mark.parity
@pytest.mark.parametrize("rich", [False, True])
def test_spec_round_trips_the_ts_schema(rich):
    """The compiled spec must satisfy the wire contract the renderer
    validates against (packages/video-spec zod schema)."""
    spec = compile_sample(rich=rich)
    if rich:
        title_clip = next(c for t in spec["tracks"] for c in t["clips"] if c["clip_id"] == "clp_title")
        assert title_clip["object"]["kind"] == "program"
        assert title_clip["object"]["transform"]["perspective"] == 900
        pan = next(a for a in spec["camera"]["animations"] if a["property"] == "camera.pan")
        assert pan["wiggle_range"] == [60, 180]
        assert pan["keyframes"][1]["value"] == pytest.approx([-760.32, 291.6])
        assert pan["keyframes"][0]["easing"]["spring"]["stiffness"] == 140
    else:
        assert "camera" not in spec
    repo = Path(__file__).resolve().parents[4]
    probe = (
        "import { readFileSync } from 'node:fs';"
        "import { videoSpecSchema } from '@rookie/video-spec';"
        "const spec = JSON.parse(readFileSync(0, 'utf8'));"
        "const r = videoSpecSchema.safeParse(spec);"
        "import assert from 'node:assert/strict';"
        "if (!r.success) { console.error(JSON.stringify(r.error.issues)); process.exit(1); }"
        "assert.deepEqual(r.data.camera, spec.camera);"
        "for (const [i,t] of spec.tracks.entries()) for (const [j,c] of t.clips.entries()) {"
        "for (const k of ['animations','velocity_blur','parent_clip_id']) assert.deepEqual(r.data.tracks[i].clips[j][k], c[k]);"
        "assert.deepEqual(r.data.tracks[i].clips[j].object.transform, c.object.transform);"
        "for (const k of ['spans','strokes','shadows','fill_gradient','motion'])"
        "assert.deepEqual(r.data.tracks[i].clips[j].object[k], c.object[k]);}"
    )
    proc = subprocess.run(
        ["node", "--import", "tsx", "--input-type=module", "-e", probe],
        input=json.dumps(spec),
        capture_output=True,
        text=True,
        cwd=repo / "apps" / "render",
    )
    assert proc.returncode == 0, proc.stderr








@pytest.mark.parametrize("parent", ["clp_bg", "clp_bed", "missing", "clp_title"])
def test_parent_must_be_an_acyclic_visual_reference(parent):
    content = valid_content()
    content.timeline.tracks[0].clips[0].parent_clip_id = parent
    content.timeline.tracks[1].clips[0].parent_clip_id = "clp_bg"
    with pytest.raises(ContentValidationError, match="parent_clip_id"):
        validate_content(content, SNAPSHOT_FACTS)


def test_motion_wire_bounds_and_camera_scope():
    assert Easing(kind="spring", spring={}).spring == SpringParams(stiffness=180, damping=20, mass=1, velocity=0)
    assert "spring" not in Easing().model_dump()
    assert {"rotate_x", "rotate_y", "perspective"}.isdisjoint(Transform().model_dump())
    for kwargs in ({"kind": "spring"}, {"kind": "linear", "spring": {}}, {"kind": "spring", "spring": {"mass": 0}},
                   {"kind": "spring", "spring": {}, "params": (0, 0, 1, 1)}):
        with pytest.raises(ValidationError):
            Easing.model_validate(kwargs)
    for patch in ({"seed": 2147483648}, {"frequency": 0}, {"amplitude": -1}):
        with pytest.raises(ValidationError):
            WiggleParams.model_validate({"frequency": 1, "amplitude": 2, **patch})
    raw = dict(animation_id="zoom", target_object_id="camera", property="camera.zoom",
               keyframes=[{"at": 0, "value": 2}])
    for patch in ({"target_object_id": "obj"}, {"property": "transform.scale"}, {"property": "camera.pan"},
                  {"keyframes": [{"at": 0, "value": 0}]}):
        with pytest.raises(ValidationError):
            CameraTrack(animations=[{**raw, **patch}])
    with pytest.raises(ValidationError):
        CameraTrack(animations=[raw, raw])
    with pytest.raises(ValidationError):
        Animation(**{**raw, "property": "text.color", "keyframes": [{"at": 0, "value": "#FFFFFF"}]},
                  wiggle={"frequency": 2, "amplitude": 1})
