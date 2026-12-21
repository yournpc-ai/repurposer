"""Unit tests for Wave 6 Track B:
1. visual_fx.gradient_map + fx.gradient_map_mix (Py schema, advanced_ops, validators)
2. extract_subject single & batch items (1..16 validation, >16 rejected, zero-credit quote)
3. ProgramArgs.asset_ids / ProgramObject.asset_ids limit expanded to 24 (16 accepted, 25 rejected)
4. ConfigureTimelineArgs no longer exposes style_preset or update_transitions (backend style compatibility kept)
"""

from __future__ import annotations

from uuid import uuid4

import pytest
from pydantic import ValidationError

from app.chat.editor import (
    ConfigureTimelineArgs,
    ExtractSubjectArgs,
    SetVisualFxArgs,
)
from app.editing.advanced_ops import build_set_visual_fx_ops
from app.editing.schemas import (
    Animation,
    Clip,
    ClipSource,
    CompositionContent,
    CompositionStyle,
    Easing,
    Fps,
    GradientMap,
    ImageObject,
    Keyframe,
    LayoutBox,
    ProgramObject,
    Scene,
    SourceBinding,
    TimeRange,
    Timeline,
    Track,
    VersionSettings,
    VisualFx,
)
from app.editing.styles import resolve_style_tokens
from app.editing.validators import validate_content
from app.pipeline.media_jobs import (
    MAX_ACTIVE_EXTRACT_SUBJECT_JOBS_PER_USER,
    MAX_EXTRACT_SUBJECT_BATCH,
    media_quote,
)
from app.tools.video.programs import ProgramArgs

SOURCE_TIMEBASE = 90000


def _sample_content() -> tuple[CompositionContent, dict]:
    snap_id = uuid4()
    digest = "a" * 64
    clip = Clip(
        clip_id="img_1",
        range=TimeRange(start=0, end=3 * SOURCE_TIMEBASE),
        scene_id="scn_1",
        source=ClipSource(
            snapshot_id=snap_id,
            snapshot_digest=digest,
        ),
        object=ImageObject(
            kind="image",
            object_id="obj_img_1",
            fit="contain",
            layout=LayoutBox(x=0, y=0, width=1920, height=1080),
        ),
    )
    content = CompositionContent(
        settings=VersionSettings(width=1920, height=1080, fps=Fps(num=24, den=1), background="#000000"),
        sources=[SourceBinding(snapshot_id=snap_id, snapshot_digest=digest)],
        scenes=[Scene(scene_id="scn_1", range=TimeRange(start=0, end=3 * SOURCE_TIMEBASE), intent="main")],
        timeline=Timeline(tracks=[Track(track_id="v0", kind="visual", role="main", order=0, clips=[clip])]),
    )
    snapshots = {
        snap_id: {
            "id": snap_id,
            "kind": "image",
            "digest": digest,
            "storage_key": "test/image.png",
            "duration_ticks": None,
            "meta": {"width": 1920, "height": 1080},
        }
    }
    return content, snapshots


def test_gradient_map_schema_and_ops_and_animation_validation():
    gm = GradientMap(stops=["#161618", "#1D4E9E", "#EAE3D5", "#D94626"], mix=0.8)
    fx = VisualFx(gradient_map=gm)
    assert fx.gradient_map.stops == ["#161618", "#1D4E9E", "#EAE3D5", "#D94626"]
    assert fx.gradient_map.mix == 0.8

    with pytest.raises(ValidationError):
        GradientMap(stops=["#111111"])
    with pytest.raises(ValidationError):
        GradientMap(stops=["#111111", "#222222", "#333333", "#444444", "#555555", "#666666"])
    with pytest.raises(ValidationError):
        GradientMap(stops=["#111111", "not-a-hex"])

    content, snapshots = _sample_content()
    clip = content.timeline.tracks[0].clips[0]

    args = SetVisualFxArgs(
        clip_id=clip.clip_id,
        gradient_map={"stops": ["#161618", "#EAE3D5"], "mix": 0.65},
    )
    ops, extra = build_set_visual_fx_ops(
        content,
        clip,
        gradient_map=args.gradient_map.model_dump(),
    )
    assert len(ops) == 1
    assert ops[0].object.visual_fx.gradient_map.stops == ["#161618", "#EAE3D5"]
    assert ops[0].object.visual_fx.gradient_map.mix == 0.65
    assert extra["visual_fx"]["gradient_map"]["mix"] == 0.65

    # Animation fx.gradient_map_mix in [0, 1] passes validator; >1 fails
    updated_clip = ops[0].object
    clip_with_anim = clip.model_copy(
        update={
            "object": updated_clip,
            "animations": [
                Animation(
                    animation_id="a_gm",
                    target_object_id="obj_img_1",
                    property="fx.gradient_map_mix",
                    keyframes=[
                        Keyframe(at=0, value=0.0, easing=Easing(kind="linear")),
                        Keyframe(at=60000, value=1.0, easing=Easing(kind="linear")),
                    ],
                )
            ],
        }
    )
    content_ok = content.model_copy(
        update={"timeline": Timeline(tracks=[Track(track_id="v0", kind="visual", role="main", order=0, clips=[clip_with_anim])])}
    )
    validate_content(content_ok, snapshots)

    # Clear removes gradient_map AND its animation
    clear_ops, _ = build_set_visual_fx_ops(content_ok, clip_with_anim, clear_gradient_map=True)
    assert clear_ops[0].object.visual_fx is None
    assert clear_ops[0].animations == []

    # Out-of-range keyframe rejected by validator
    clip_bad = clip_with_anim.model_copy(
        update={
            "animations": [
                Animation(
                    animation_id="a_gm_bad",
                    target_object_id="obj_img_1",
                    property="fx.gradient_map_mix",
                    keyframes=[Keyframe(at=0, value=1.5, easing=Easing(kind="linear"))],
                )
            ]
        }
    )
    content_bad = content.model_copy(
        update={"timeline": Timeline(tracks=[Track(track_id="v0", kind="visual", role="main", order=0, clips=[clip_bad])])}
    )
    with pytest.raises(Exception, match="fx.gradient_map_mix"):
        validate_content(content_bad, snapshots)


def test_program_asset_ids_limit_expanded_to_24():
    ids_16 = [uuid4() for _ in range(16)]
    ids_25 = [uuid4() for _ in range(25)]

    prog_args = ProgramArgs(
        start_seconds=0.0,
        end_seconds=5.0,
        kind="html",
        asset_ids=ids_16,
        source="export function render(ctx) {}",
    )
    assert len(prog_args.asset_ids) == 16

    with pytest.raises(ValidationError):
        ProgramArgs(
            start_seconds=0.0,
            end_seconds=5.0,
            kind="html",
            asset_ids=ids_25,
            source="export function render(ctx) {}",
        )

    prog_obj = ProgramObject(
        kind="program",
        object_id="obj_prog",
        program_kind="html",
        source="export function render(ctx) {}",
        sha256="b" * 64,
        asset_ids=[str(u) for u in ids_16],
        layout=LayoutBox(x=0, y=0, width=1920, height=1080),
    )
    assert len(prog_obj.asset_ids) == 16

    with pytest.raises(ValidationError):
        ProgramObject(
            kind="program",
            object_id="obj_prog_bad",
            program_kind="html",
            source="export function render(ctx) {}",
            sha256="b" * 64,
            asset_ids=[str(u) for u in ids_25],
            layout=LayoutBox(x=0, y=0, width=1920, height=1080),
        )


@pytest.mark.asyncio
async def test_extract_subject_single_and_batch_and_zero_credit_quote():
    sid = uuid4()
    # Legacy single flat args still work
    single = ExtractSubjectArgs(source_id=sid, subject_mode="object", tight_crop=True)
    assert single.items is None
    assert len(single.resolved_items()) == 1
    assert single.resolved_items()[0].source_id == sid

    # Batch of 16 succeeds and never exceeds the per-user extract_subject queue ceiling
    assert MAX_ACTIVE_EXTRACT_SUBJECT_JOBS_PER_USER >= MAX_EXTRACT_SUBJECT_BATCH
    batch_items = [{"source_id": str(uuid4()), "subject_mode": "object"} for _ in range(MAX_EXTRACT_SUBJECT_BATCH)]
    batch = ExtractSubjectArgs(items=batch_items)
    assert len(batch.resolved_items()) == 16

    # Reject >16 items
    with pytest.raises(ValidationError):
        ExtractSubjectArgs(items=batch_items + [{"source_id": str(uuid4())}])

    # Reject mixing items and top-level source_id
    with pytest.raises(ValidationError):
        ExtractSubjectArgs(source_id=sid, items=[{"source_id": str(sid)}])

    # Quote is strictly [0, 0] for both single and batch
    q_single = await media_quote(None, "extract_subject", {"parent_snapshot_id": str(sid)}, project=None)
    assert q_single.total == [0, 0]
    assert q_single.per_task == [[0, 0]]

    q_batch = await media_quote(None, "extract_subject", {"items": batch_items[:4]}, project=None)
    assert q_batch.total == [0, 0]
    assert q_batch.per_task == [[0, 0], [0, 0], [0, 0], [0, 0]]

    with pytest.raises(ValueError):
        await media_quote(None, "extract_subject", {"items": batch_items + [{"source_id": str(uuid4())}]}, project=None)


def test_configure_timeline_decoupled_from_style_preset_but_backend_compatible():
    fields = set(ConfigureTimelineArgs.model_fields.keys())
    assert "style_preset" not in fields
    assert "update_transitions" not in fields
    assert {"name", "aspect", "fps", "caption_font_id", "accent_color", "canvas_bg", "backdrop_style", "theme", "update_captions"} <= fields

    # Passing style_preset to LLM tool schema must be rejected
    with pytest.raises(ValidationError):
        ConfigureTimelineArgs(style_preset="tech_saas")

    # Backend style deserialization/resolution still supports historical presets
    tokens = resolve_style_tokens(CompositionStyle(preset_id="institutional_dark"))
    assert tokens["preset_id"] == "institutional_dark"
