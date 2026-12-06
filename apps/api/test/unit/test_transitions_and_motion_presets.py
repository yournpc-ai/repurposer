"""Unit tests for the 13 Golden Transitions, 14 Motion Presets, and 3 Speed Ramp Presets."""

from __future__ import annotations

from typing import get_args
from uuid import uuid4

import pytest
from pydantic import ValidationError

from app.catalog.search import SearchArgs, TOOLS, search_catalog
from app.chat.editor import AnimateObjectArgs, SetClipSpeedArgs
from app.editing.edits import apply_ops
from app.editing.motion_presets import (
    MOTION_PRESET_CATALOG,
    SPEED_RAMP_CATALOG,
    MotionPresetId,
    SpeedRampPresetId,
    compile_motion_preset_ops,
    compile_speed_ramp_ops,
    search_motion_preset_catalog,
)
from app.editing.schemas import (
    Clip,
    ClipSource,
    CompositionContent,
    ImageObject,
    LayoutBox,
    SourceBinding,
    TextObject,
    TextStyle,
    TimeRange,
    Timeline,
    Track,
    Transition,
    TransitionKind,
    VersionSettings,
    VideoObject,
)
from app.editing.timing import SOURCE_TIMEBASE
from app.editing.transitions import TRANSITION_CATALOG, search_transition_catalog, transition_windows
from app.editing.validators import validate_content


def _two_clip_content(kind: TransitionKind = "crossfade", clip_seconds: float = 3.0) -> CompositionContent:
    snap_a, snap_b = uuid4(), uuid4()
    digest = "a" * 64
    tb = 600
    dur = int(round(clip_seconds * tb))
    clip_a = Clip(
        clip_id="clp_a",
        range=TimeRange(start=0, end=dur),
        source=ClipSource(snapshot_id=snap_a, snapshot_digest=digest),
        object=ImageObject(
            kind="image",
            object_id="obj_a",
            layout=LayoutBox(x=0, y=0, width=1920, height=1080),
            fit="cover",
        ),
    )
    clip_b = Clip(
        clip_id="clp_b",
        range=TimeRange(start=dur, end=dur * 2),
        source=ClipSource(snapshot_id=snap_b, snapshot_digest=digest),
        object=ImageObject(
            kind="image",
            object_id="obj_b",
            layout=LayoutBox(x=0, y=0, width=1920, height=1080),
            fit="cover",
        ),
    )
    txt_clip = Clip(
        clip_id="clp_txt",
        range=TimeRange(start=0, end=dur),
        object=TextObject(
            kind="text",
            object_id="obj_txt",
            text="Flagship Launch",
            layout=LayoutBox(x=240, y=420, width=1440, height=160),
            style=TextStyle(font_size=72, color="#FFFFFF", align="center", weight=800),
        ),
    )
    return CompositionContent(
        settings=VersionSettings(width=1920, height=1080, timebase=tb),
        sources=[
            SourceBinding(snapshot_id=snap_a, snapshot_digest=digest),
            SourceBinding(snapshot_id=snap_b, snapshot_digest=digest),
        ],
        timeline=Timeline(
            tracks=[
                Track(track_id="trk_main", kind="visual", role="main", order=0, clips=[clip_a, clip_b]),
                Track(track_id="trk_title", kind="visual", role="title", order=1, clips=[txt_clip]),
            ],
            transitions=[
                Transition(
                    transition_id="trn_1",
                    from_clip_id="clp_a",
                    to_clip_id="clp_b",
                    kind=kind,
                    duration=int(round(0.35 * tb)),
                )
            ],
        ),
    )


def _video_clip_content(with_transition: bool = False) -> tuple[CompositionContent, dict]:
    snap_a, snap_b = uuid4(), uuid4()
    digest = "b" * 64
    tb = 600
    dur = 3 * tb
    src_total = 10 * SOURCE_TIMEBASE
    clip_a = Clip(
        clip_id="clp_va",
        range=TimeRange(start=0, end=dur),
        source=ClipSource(
            snapshot_id=snap_a,
            snapshot_digest=digest,
            source_range=TimeRange(start=1 * SOURCE_TIMEBASE, end=4 * SOURCE_TIMEBASE),
        ),
        object=VideoObject(
            kind="video",
            object_id="obj_va",
            layout=LayoutBox(x=0, y=0, width=1920, height=1080),
            fit="cover",
            muted=True,
        ),
    )
    clip_b = Clip(
        clip_id="clp_vb",
        range=TimeRange(start=dur, end=dur * 2),
        source=ClipSource(
            snapshot_id=snap_b,
            snapshot_digest=digest,
            source_range=TimeRange(start=1 * SOURCE_TIMEBASE, end=4 * SOURCE_TIMEBASE),
        ),
        object=VideoObject(
            kind="video",
            object_id="obj_vb",
            layout=LayoutBox(x=0, y=0, width=1920, height=1080),
            fit="cover",
            muted=True,
        ),
    )
    transitions = (
        [
            Transition(
                transition_id="trn_v1",
                from_clip_id="clp_va",
                to_clip_id="clp_vb",
                kind="luma_fade",
                duration=int(round(0.4 * tb)),
            )
        ]
        if with_transition
        else []
    )
    content = CompositionContent(
        settings=VersionSettings(width=1920, height=1080, timebase=tb),
        sources=[
            SourceBinding(snapshot_id=snap_a, snapshot_digest=digest),
            SourceBinding(snapshot_id=snap_b, snapshot_digest=digest),
        ],
        timeline=Timeline(
            tracks=[Track(track_id="trk_main", kind="visual", role="main", order=0, clips=[clip_a, clip_b])],
            transitions=transitions,
        ),
    )
    snapshots = {
        snap_a: {"kind": "video", "digest": digest, "duration_ticks": src_total},
        snap_b: {"kind": "video", "digest": digest, "duration_ticks": src_total},
    }
    return content, snapshots


def test_all_13_golden_transitions_registered_and_valid():
    schema_kinds = set(get_args(TransitionKind))
    assert len(schema_kinds) == 13
    assert "luma_fade" in schema_kinds
    assert set(TRANSITION_CATALOG.keys()) == schema_kinds

    for kind in schema_kinds:
        content = _two_clip_content(kind=kind)
        rows = transition_windows(content, {})
        assert len(rows) == 1
        assert rows[0]["kind"] == kind
        assert rows[0]["start_frame"] < rows[0]["cut_frame"] < rows[0]["end_frame"]


def test_search_transition_catalog_filters_and_ranking():
    all_res = search_transition_catalog(limit=20)
    assert len(all_res["items"]) == 13

    luma = search_transition_catalog(query="luma luminance", limit=5)
    assert luma["items"][0]["id"] == "luma_fade"

    montage = search_transition_catalog(category="montage_energy", limit=20)
    assert {item["id"] for item in montage["items"]} == {
        "whip_pan", "whip_pan_up", "zoom_through", "zoom_pull", "film_flash",
    }

    glitch = search_transition_catalog(query="glitch cyber", limit=5)
    assert glitch["items"][0]["id"] == "glitch_slice"
    assert glitch["items"][0]["usage"]["tool"] == "set_transition"

    gallery_res = search_transition_catalog(ids=["dip_to_black", "luma_fade", "split_open"], gallery=True)
    assert [i["id"] for i in gallery_res["items"]] == ["dip_to_black", "luma_fade", "split_open"]
    assert "usage" not in gallery_res["items"][0]


@pytest.mark.parametrize("clip_seconds", [3.0, 0.25])
def test_all_14_motion_presets_compile_and_pass_validation(clip_seconds: float):
    schema_presets = set(get_args(MotionPresetId))
    assert len(schema_presets) == 14
    assert set(MOTION_PRESET_CATALOG.keys()) == schema_presets

    base = _two_clip_content(clip_seconds=clip_seconds)
    img_clip = base.timeline.tracks[0].clips[0]
    txt_clip = base.timeline.tracks[1].clips[0]
    snapshots = {
        src.snapshot_id: {"kind": "image", "digest": src.snapshot_digest}
        for src in base.sources
    }

    for preset_id in sorted(schema_presets):
        target_clip = txt_clip if preset_id == "tracking_expand" else img_clip
        ops, extra = compile_motion_preset_ops(base, target_clip, preset_id=preset_id, intensity=1.1)
        assert len(ops) == 1
        assert extra["preset_id"] == preset_id
        assert extra["keyframe_count"] >= 2
        updated = apply_ops(base, ops, {})
        updated_clip = updated.timeline.tracks[1 if preset_id == "tracking_expand" else 0].clips[0]
        assert len(updated_clip.animations) == len(extra["compiled_properties"])
        if preset_id == "curtain_reveal":
            assert updated_clip.object.mask is not None
            assert updated_clip.object.mask.shape == "linear_wipe"
        if preset_id == "mask_rise":
            assert updated_clip.object.mask is not None
            assert updated_clip.object.mask.shape == "rect"
        validate_content(updated, snapshots)


@pytest.mark.parametrize("with_transition", [False, True])
def test_all_3_speed_ramp_presets_compile_and_pass_validation(with_transition: bool):
    ramp_ids = set(get_args(SpeedRampPresetId))
    assert len(ramp_ids) == 3
    assert set(SPEED_RAMP_CATALOG.keys()) == ramp_ids

    base, snapshots = _video_clip_content(with_transition=with_transition)
    clip = base.timeline.tracks[0].clips[0]

    for ramp_id in sorted(ramp_ids):
        ops, extra = compile_speed_ramp_ops(base, clip, ramp_preset=ramp_id, intensity=1.1)
        assert len(ops) == 1
        assert extra["ramp_preset"] == ramp_id
        updated = apply_ops(base, ops, {})
        updated_clip = updated.timeline.tracks[0].clips[0]
        assert updated_clip.source_time_curve is not None
        assert updated_clip.playback_rate == 1.0
        validate_content(updated, snapshots)


def test_animate_and_speed_args_validation():
    preset_args = AnimateObjectArgs(clip_id="clp_a", preset_id="mask_rise", intensity=1.2)
    assert preset_args.preset_id == "mask_rise"

    ramp_args = SetClipSpeedArgs(clip_id="clp_va", ramp_preset="ramp_beat_dip", intensity=1.1)
    assert ramp_args.ramp_preset == "ramp_beat_dip"
    assert ramp_args.playback_rate is None

    uniform_args = SetClipSpeedArgs(clip_id="clp_va", playback_rate=0.5, ripple=True)
    assert uniform_args.playback_rate == 0.5

    with pytest.raises(ValidationError):
        AnimateObjectArgs(clip_id="clp_a")
    with pytest.raises(ValidationError):
        AnimateObjectArgs(clip_id="clp_a", preset_id="spring_pop", property="opacity")
    with pytest.raises(ValidationError):
        SetClipSpeedArgs(clip_id="clp_va")
    with pytest.raises(ValidationError):
        SetClipSpeedArgs(clip_id="clp_va", playback_rate=2.0, ramp_preset="ramp_in_slow")


@pytest.mark.asyncio
async def test_catalog_search_dispatches_transitions_motions_and_speed_ramps():
    assert "search_sfx_library" in TOOLS
    assert "search_transitions" not in TOOLS
    assert "search_motion_presets" not in TOOLS

    tr_res = await search_catalog(None, uuid4(), "transition", SearchArgs(query="luma"))
    assert tr_res["items"][0]["id"] == "luma_fade"

    mp_res = await search_catalog(None, uuid4(), "motion_preset", SearchArgs(category="speed_ramp"))
    assert {item["id"] for item in mp_res["items"]} == {
        "ramp_in_slow", "ramp_beat_dip", "ramp_whip_out",
    }
    assert mp_res["items"][0]["usage"]["tool"] == "set_clip_speed"

    direct = search_motion_preset_catalog(query="apple baseline mask")
    assert direct["items"][0]["id"] == "mask_rise"
