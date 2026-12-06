"""Unit tests for the 12 Golden Transitions and 12 Golden Motion Presets."""

from __future__ import annotations

from typing import get_args
from uuid import uuid4

import pytest
from pydantic import ValidationError

from app.catalog.search import SearchArgs, TOOLS, search_catalog
from app.chat.editor import AnimateObjectArgs
from app.editing.edits import apply_ops
from app.editing.motion_presets import (
    MOTION_PRESET_CATALOG,
    MotionPresetId,
    compile_motion_preset_ops,
    search_motion_preset_catalog,
)
from app.editing.schemas import (
    Clip,
    ClipSource,
    CompositionContent,
    ImageObject,
    LayoutBox,
    SourceBinding,
    TimeRange,
    Timeline,
    Track,
    Transition,
    TransitionKind,
    VersionSettings,
)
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
    return CompositionContent(
        settings=VersionSettings(width=1920, height=1080, timebase=tb),
        sources=[
            SourceBinding(snapshot_id=snap_a, snapshot_digest=digest),
            SourceBinding(snapshot_id=snap_b, snapshot_digest=digest),
        ],
        timeline=Timeline(
            tracks=[Track(track_id="trk_main", kind="visual", role="main", order=0, clips=[clip_a, clip_b])],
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


def test_all_12_golden_transitions_registered_and_valid():
    schema_kinds = set(get_args(TransitionKind))
    assert len(schema_kinds) == 12
    assert set(TRANSITION_CATALOG.keys()) == schema_kinds

    for kind in schema_kinds:
        content = _two_clip_content(kind=kind)
        rows = transition_windows(content, {})
        assert len(rows) == 1
        assert rows[0]["kind"] == kind
        assert rows[0]["start_frame"] < rows[0]["cut_frame"] < rows[0]["end_frame"]


def test_search_transition_catalog_filters_and_ranking():
    all_res = search_transition_catalog(limit=20)
    assert len(all_res["items"]) == 12

    montage = search_transition_catalog(category="montage_energy", limit=20)
    assert {item["id"] for item in montage["items"]} == {
        "whip_pan", "whip_pan_up", "zoom_through", "zoom_pull", "film_flash",
    }

    glitch = search_transition_catalog(query="glitch cyber", limit=5)
    assert glitch["items"][0]["id"] == "glitch_slice"
    assert glitch["items"][0]["usage"]["tool"] == "set_transition"

    gallery_res = search_transition_catalog(ids=["dip_to_black", "split_open"], gallery=True)
    assert [i["id"] for i in gallery_res["items"]] == ["dip_to_black", "split_open"]
    assert "usage" not in gallery_res["items"][0]


@pytest.mark.parametrize("clip_seconds", [3.0, 0.25])
def test_all_12_motion_presets_compile_and_pass_validation(clip_seconds: float):
    schema_presets = set(get_args(MotionPresetId))
    assert len(schema_presets) == 12
    assert set(MOTION_PRESET_CATALOG.keys()) == schema_presets

    base = _two_clip_content(clip_seconds=clip_seconds)
    clip = base.timeline.tracks[0].clips[0]
    snapshots = {
        src.snapshot_id: {"kind": "image", "digest": src.snapshot_digest}
        for src in base.sources
    }

    for preset_id in sorted(schema_presets):
        ops, extra = compile_motion_preset_ops(base, clip, preset_id=preset_id, intensity=1.1)
        assert len(ops) == 1
        assert extra["preset_id"] == preset_id
        assert extra["keyframe_count"] >= 2
        updated = apply_ops(base, ops, {})
        updated_clip = updated.timeline.tracks[0].clips[0]
        assert len(updated_clip.animations) == len(extra["compiled_properties"])
        if preset_id == "curtain_reveal":
            assert updated_clip.object.mask is not None
            assert updated_clip.object.mask.shape == "linear_wipe"
        # Full composition validator must accept compiled clips with zero issues
        validate_content(updated, snapshots)


def test_animate_object_args_accepts_preset_or_custom():
    preset_args = AnimateObjectArgs(clip_id="clp_a", preset_id="ken_burns_in", intensity=1.2)
    assert preset_args.preset_id == "ken_burns_in"
    assert preset_args.property is None

    custom_args = AnimateObjectArgs(
        clip_id="clp_a",
        property="opacity",
        keyframes=[{"at_seconds": 0.0, "value": 0.0}, {"at_seconds": 0.5, "value": 1.0}],
    )
    assert custom_args.property == "opacity"

    with pytest.raises(ValidationError):
        AnimateObjectArgs(clip_id="clp_a")

    with pytest.raises(ValidationError):
        AnimateObjectArgs(clip_id="clp_a", preset_id="spring_pop", property="opacity")


@pytest.mark.asyncio
async def test_catalog_search_dispatches_transitions_and_motion_presets():
    assert "search_transitions" in TOOLS
    assert "search_motion_presets" in TOOLS

    tr_res = await search_catalog(None, uuid4(), "transition", SearchArgs(query="flash"))
    assert any(item["id"] == "film_flash" for item in tr_res["items"])

    mp_res = await search_catalog(None, uuid4(), "motion_preset", SearchArgs(category="camera"))
    assert {item["id"] for item in mp_res["items"]} == {
        "ken_burns_in", "ken_burns_out", "handheld_drift", "beat_punch",
    }

    direct = search_motion_preset_catalog(query="curtain mask")
    assert direct["items"][0]["id"] == "curtain_reveal"
