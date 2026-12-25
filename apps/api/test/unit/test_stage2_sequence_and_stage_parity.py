"""Unit tests for Stage 2: set_sequence primary storyline compiler, visual/program stage parity,
circular PiP, cutout auto-defaults, declarative enter/exit reveals, and wire schema slimming."""

from __future__ import annotations

from uuid import uuid4

import pytest

from app.agents.tool_loop import compact_json_schema
from app.chat.editor import (
    EDITOR_TOOLS,
    InsertAudioArgs,
    InsertProgramArgs,
    InsertVisualArgs,
    SequenceSegmentArg,
    SequenceTransitionArg,
    SetSequenceArgs,
    SetTransitionArgs,
    StageRevealArg,
)
from app.editing.advanced_ops import (
    apply_stage_reveal,
    build_insert_visual_ops,
    resolve_visual_layout_box,
)
from app.editing.schemas import (
    Clip,
    CompositionContent,
    Fps,
    LayoutBox,
    ProgramObject,
    TimeRange,
    Timeline,
    VersionSettings,
)
from app.editing.timing import DEFAULT_TIMEBASE


def _empty_content(width: int = 1080, height: int = 1920, fps: int = 60) -> CompositionContent:
    return CompositionContent(
        settings=VersionSettings(width=width, height=height, fps=Fps(num=fps), timebase=DEFAULT_TIMEBASE),
        timeline=Timeline(),
    )


def test_pip_circle_presets_produce_exact_pixel_square_and_safe_zones():
    # 9:16 portrait
    box_tr = resolve_visual_layout_box(1080, 1920, layout_preset="pip_circle_tr")
    assert box_tr.width == box_tr.height
    assert box_tr.width >= 200
    # Top safe zone (>= 11% on portrait)
    assert box_tr.y >= 1920 * 0.11

    box_br = resolve_visual_layout_box(1080, 1920, layout_preset="pip_circle_br")
    assert box_br.width == box_br.height
    # Bottom 22% caption safe zone protected on portrait
    assert box_br.y + box_br.height <= 1920 * 0.78

    # 16:9 landscape
    box_l = resolve_visual_layout_box(1920, 1080, layout_preset="pip_circle_tr")
    assert box_l.width == box_l.height


def test_build_insert_visual_ops_pip_circle_and_cutout_auto_defaults():
    content = _empty_content(1080, 1920)
    sid = uuid4()

    # 1. Circular PiP auto-sets corner_radius=500, white ring, head-shoulder crop on tall portrait
    ops, _ = build_insert_visual_ops(
        content,
        source_id=sid,
        source_kind="video",
        source_digest="a" * 64,
        source_meta={"width": 540, "height": 960},
        source_duration_ticks=90_000 * 30,
        identity="abc1234567890000",
        start_seconds=5.0,
        end_seconds=12.0,
        source_start_seconds=5.0,
        source_end_seconds=12.0,
        layout_preset="pip_circle_tr",
        layer="overlay",
        clip_id="pip_host_1",
    )
    clip = ops[-1].clip
    assert clip.clip_id == "pip_host_1"
    assert clip.object.layout.width == clip.object.layout.height
    assert clip.object.fit == "cover"
    assert clip.object.frame is not None
    assert clip.object.frame.corner_radius == 500.0
    assert clip.object.crop is not None
    assert clip.object.crop.height == pytest.approx(0.68)

    # 2. extract_subject video cutout auto-defaults fit='contain' and muted=True
    cut_ops, _ = build_insert_visual_ops(
        content,
        source_id=uuid4(),
        source_kind="video",
        source_digest="b" * 64,
        source_meta={"width": 1080, "height": 1920, "origin": {"kind": "extract_subject"}},
        source_duration_ticks=90_000 * 4,
        identity="def1234567890000",
        start_seconds=0.0,
        end_seconds=3.0,
        source_start_seconds=0.0,
        source_end_seconds=3.0,
        layout_preset="fullscreen",
        muted=False,  # Even if caller forgot muted=True, L1 protects cutout WebM
    )
    cut_clip = cut_ops[-1].clip
    assert cut_clip.object.fit == "contain"
    assert cut_clip.object.muted is True


def test_apply_stage_reveal_compiles_onto_program_and_visual_clips():
    content = _empty_content(1080, 1920)
    prog_clip = Clip(
        clip_id="stage_evidence_1",
        range=TimeRange(start=0, end=DEFAULT_TIMEBASE * 6),
        object=ProgramObject(
            kind="program",
            object_id="obj_stage_1",
            source="export function render(ctx) { ctx.root.textContent = 'hi'; }",
            sha256="c" * 64,
            layout=LayoutBox(x=0, y=0, width=1080, height=1920),
        ),
    )
    revealed = apply_stage_reveal(
        content,
        prog_clip,
        enter={"kind": "wipe_diagonal", "duration_seconds": 0.35},
        exit_spec={"kind": "fade", "duration_seconds": 0.30},
    )
    assert revealed.primitives is not None
    assert revealed.primitives["mask"]["kind"] == "diagonal_wipe"
    props = {a.property for a in revealed.animations}
    assert "mask.progress" in props
    assert "opacity" in props


def test_insert_visual_accepts_main_and_overlay_layers_and_semantic_clip_id():
    sid = uuid4()
    v_main = InsertVisualArgs(
        clip_id="hero_shot",
        source_id=sid,
        start_seconds=0.0,
        end_seconds=4.0,
        layer="main",
        layout_preset="fullscreen",
        enter=StageRevealArg(kind="iris_open", duration_seconds=0.4),
    )
    assert v_main.layer == "main"
    assert v_main.clip_id == "hero_shot"
    assert v_main.enter.kind == "iris_open"

    v_overlay = InsertVisualArgs(
        source_id=sid,
        start_seconds=4.0,
        end_seconds=9.0,
        layer="overlay",
        layout_preset="pip_circle_tr",
    )
    assert v_overlay.layer == "overlay"


def test_insert_program_accepts_overlay_layer_and_enter_exit_reveals():
    p = InsertProgramArgs(
        clip_id="stage_dopamine",
        start_seconds=14.6,
        end_seconds=39.4,
        layer="overlay",
        source="export function render(ctx) {}",
        enter=StageRevealArg(kind="wipe_diagonal", duration_seconds=0.35),
        exit=StageRevealArg(kind="fade", duration_seconds=0.25),
    )
    assert p.clip_id == "stage_dopamine"
    assert p.layer == "overlay"
    assert p.enter.kind == "wipe_diagonal"
    assert p.exit.kind == "fade"


def test_set_sequence_args_validation_and_tool_registration():
    sid = uuid4()
    args = SetSequenceArgs(
        segments=[
            SequenceSegmentArg(clip_id="s1_hook", source_id=sid, in_s=1.74, out_s=4.74, scale=1.0),
            SequenceSegmentArg(
                clip_id="s2_twist",
                source_id=sid,
                in_s=5.30,
                out_s=9.64,
                scale=1.15,
                j_cut_s=0.25,
                transition_in=SequenceTransitionArg(kind="whip_pan", duration_s=0.3),
            ),
        ],
        snap_to_valleys=True,
    )
    assert len(args.segments) == 2
    assert args.segments[1].j_cut_s == 0.25

    tool_names = {t.name for t in EDITOR_TOOLS}
    assert "set_sequence" in tool_names


def test_wire_schema_slimming_hides_redundant_legacy_fields_while_preserving_python_compat():
    vis_schema = compact_json_schema(InsertVisualArgs.model_json_schema())
    vis_props = vis_schema["properties"]
    assert "position" not in vis_props
    assert "width_ratio" not in vis_props
    assert "mask" not in vis_props
    assert "enter" in vis_props
    assert "exit" in vis_props
    assert "clip_id" in vis_props
    # Legacy Python calls still validate cleanly
    legacy = InsertVisualArgs(source_id=uuid4(), start_seconds=0.0, end_seconds=2.0, position="bottom_left", width_ratio=0.3)
    assert legacy.position == "bottom_left"

    aud_schema = compact_json_schema(InsertAudioArgs.model_json_schema())
    aud_props = aud_schema["properties"]
    assert "sfx_slug" not in aud_props
    assert "captions" not in aud_props
    # Legacy Python calls still validate cleanly
    legacy_aud = InsertAudioArgs(sfx_slug="foley_click", start_seconds=1.0)
    assert legacy_aud.sfx_slug == "foley_click"

    # SetTransitionArgs has no self-contradictory "same visual track" requirement on TransitionPatch
    tr_schema = compact_json_schema(SetTransitionArgs.model_json_schema())
    patch_desc = tr_schema["$defs"]["TransitionPatch"]["properties"]["to_clip_id"]["description"]
    assert "cross visual track" in patch_desc


def test_set_sequence_registered_in_write_tools_and_ledger_limits():
    from app.chat.editor import WRITE_TOOLS
    from app.models.schemas import DirectorLedger, SceneMaterialPlan

    assert "set_sequence" in WRITE_TOOLS
    ledger = DirectorLedger(
        rhythm_axis="A" * 520,
        style_anchor="B" * 520,
        scene_material_plan=[
            SceneMaterialPlan(
                scene="01 Opening",
                materials="Procedural 2D/3D stage",
            )
        ],
    )
    assert len(ledger.style_anchor) == 520


@pytest.mark.asyncio
async def test_style_frames_wysiwyg_subtitle_track_compiles_into_spec(monkeypatch):
    import base64
    from unittest.mock import AsyncMock

    from app.tools.video.style_frames import (
        RenderStyleFramesArgs,
        StyleFrameItem,
        StyleFrameSubtitleStyle,
        render_png_with_telemetry,
    )

    batch = RenderStyleFramesArgs(
        width=1080,
        height=1920,
        subtitle_style=StyleFrameSubtitleStyle(
            preset_id="glass",
            font_size=40,
            highlight_color="#D9462B",
        ),
        frames=[
            StyleFrameItem(
                at_seconds=3.0,
                intent="00:03 · Bilingual hook",
                source="export function render(ctx) { ctx.root.innerHTML = '<div>ok</div>'; }",
                subtitle_lines=["Both can **imagine**—", "两者都能想象——"],
            )
        ],
    )
    single = batch.to_single_args()[0]
    assert single.subtitle_lines == ["Both can **imagine**—", "两者都能想象——"]
    assert single.subtitle_style is not None and single.subtitle_style.preset_id == "glass"

    captured_spec = {}

    class _FakeResp:
        def raise_for_status(self):
            return None

        def json(self):
            return {
                "frames": [
                    {
                        "frame": 0,
                        "png": base64.b64encode(b"fake-png-bytes").decode(),
                        "dom_telemetry": {},
                    }
                ]
            }

    class _FakeClient:
        def __init__(self, *args, **kwargs):
            pass

        async def __aenter__(self):
            return self

        async def __aexit__(self, *args):
            return False

        async def post(self, url, json=None, headers=None):
            captured_spec.update(json["spec"])
            return _FakeResp()

    monkeypatch.setattr(
        "app.tools.video.style_frames.audited_program",
        AsyncMock(return_value={"sha256": "d" * 64}),
    )
    monkeypatch.setattr("app.tools.video.style_frames.ensure_font_resources", AsyncMock(return_value=None))
    monkeypatch.setattr("app.tools.video.style_frames.httpx.AsyncClient", _FakeClient)

    png_data, _ = await render_png_with_telemetry(single, {}, uuid4(), uuid4())
    assert png_data == b"fake-png-bytes"
    assert captured_spec.get("subtitles") is not None
    sub = captured_spec["subtitles"]
    assert sub["render_mode"] == "builtin"
    assert sub["style"]["preset"] == "glass"
    assert sub["style"]["highlight_color"] == "#D9462B"
    assert len(sub["cues"]) == 1
    assert sub["cues"][0]["text"] == "Both can **imagine**—\n两者都能想象——"


def test_pip_soft_and_pip_circle_border_controls_and_scale_pop_orthogonality():
    content = _empty_content(1920, 1080)
    sid = uuid4()

    # 1. pip_soft_* produces borderless radial-feathered circle mask + portrait head-shoulder crop
    soft_ops, _ = build_insert_visual_ops(
        content,
        source_id=sid,
        source_kind="video",
        source_digest="a" * 64,
        source_meta={"width": 1080, "height": 1920},
        source_duration_ticks=90_000 * 20,
        identity="soft123456789000",
        start_seconds=2.0,
        end_seconds=10.0,
        source_start_seconds=2.0,
        source_end_seconds=10.0,
        layout_preset="pip_soft_br",
        layer="overlay",
        clip_id="pip_soft_host",
    )
    soft_clip = soft_ops[-1].clip
    assert soft_clip.object.layout.width == soft_clip.object.layout.height
    assert soft_clip.object.frame is None
    assert soft_clip.object.mask is not None
    assert soft_clip.object.mask.shape == "circle"
    assert soft_clip.object.mask.feather_px == pytest.approx(24.0)
    assert soft_clip.object.mask.size == (0.84, 0.84)
    assert soft_clip.object.crop is not None
    assert soft_clip.object.crop.height == pytest.approx(0.68)

    # 2. scale_pop enter/exit composes orthogonally on top of pip_soft_* without overwriting mask
    popped = apply_stage_reveal(
        content,
        soft_clip,
        enter={"kind": "scale_pop", "duration_seconds": 0.28},
        exit_spec={"kind": "scale_pop", "duration_seconds": 0.22},
    )
    assert popped.object.mask is not None
    assert popped.object.mask.shape == "circle"
    assert popped.object.mask.feather_px == pytest.approx(24.0)
    props = {a.property for a in popped.animations}
    assert {"transform.scale", "opacity"} <= props
    assert "mask.progress" not in props

    # 3. pip_circle_* defaults to subtle 2px ring and respects explicit border_width=0
    ring_ops, _ = build_insert_visual_ops(
        content,
        source_id=sid,
        source_kind="video",
        source_digest="a" * 64,
        source_meta={"width": 1920, "height": 1080},
        source_duration_ticks=90_000 * 20,
        identity="ring123456789000",
        start_seconds=0.0,
        end_seconds=5.0,
        source_start_seconds=0.0,
        source_end_seconds=5.0,
        layout_preset="pip_circle_tr",
        layer="overlay",
    )
    assert ring_ops[-1].clip.object.frame.border_width == pytest.approx(2.0)

    borderless_ops, _ = build_insert_visual_ops(
        content,
        source_id=sid,
        source_kind="video",
        source_digest="a" * 64,
        source_meta={"width": 1920, "height": 1080},
        source_duration_ticks=90_000 * 20,
        identity="nobd123456789000",
        start_seconds=0.0,
        end_seconds=5.0,
        source_start_seconds=0.0,
        source_end_seconds=5.0,
        layout_preset="pip_circle_tr",
        border_width=0.0,
        layer="overlay",
    )
    assert borderless_ops[-1].clip.object.frame.border_width == 0.0
    assert borderless_ops[-1].clip.object.frame.border_color is None


@pytest.mark.asyncio
async def test_set_sequence_compiles_per_segment_crop_with_eyeline_punch_in():
    from types import SimpleNamespace
    from unittest.mock import AsyncMock, patch

    from app.chat.editor import CropBoxArg, edit_clip

    owner_id = uuid4()
    project_id = uuid4()
    comp_id = uuid4()
    ver_id = uuid4()
    sid = uuid4()
    digest = "e" * 64
    snap = SimpleNamespace(
        id=sid,
        owner_id=owner_id,
        origin_project_id=project_id,
        kind="video",
        storage_key="projects/x/talk.mp4",
        digest=digest,
        duration_ticks=90_000 * 30,
        meta={"words": []},
    )
    project = SimpleNamespace(id=project_id, user_id=owner_id, language="zh")
    comp = SimpleNamespace(id=comp_id, origin_project_id=project_id, owner_id=owner_id, current_version_id=ver_id)
    content = _empty_content(1080, 1920, fps=60)
    dumped = content.model_dump(mode="json")
    base_version = SimpleNamespace(
        id=ver_id,
        composition_id=comp_id,
        version=1,
        schema_version=dumped["schema_version"],
        settings=dumped["settings"],
        sources=dumped["sources"],
        timeline=dumped["timeline"],
        scenes=dumped["scenes"],
        content_digest="f" * 64,
        skill_provenance=None,
        creative_state=None,
    )

    async def fake_get(model, obj_id, **_kw):
        if obj_id == sid:
            return snap
        if obj_id == comp_id:
            return comp
        return None

    db = SimpleNamespace(get=AsyncMock(side_effect=fake_get), scalar=AsyncMock(return_value=None))
    captured: dict = {}

    async def fake_apply(_db, *, content, **_kw):
        captured["content"] = content
        saved_dump = content.model_dump(mode="json")
        return (
            comp,
            SimpleNamespace(
                id=uuid4(),
                composition_id=comp_id,
                version=2,
                schema_version=saved_dump["schema_version"],
                settings=saved_dump["settings"],
                sources=saved_dump["sources"],
                timeline=saved_dump["timeline"],
                scenes=saved_dump["scenes"],
                content_digest="1" * 64,
                skill_provenance=None,
                creative_state=None,
            ),
            False,
        )

    args = SetSequenceArgs(
        segments=[
            SequenceSegmentArg(
                clip_id="seg_clean",
                source_id=sid,
                in_s=0.0,
                out_s=4.0,
                scale=1.14,
                crop=CropBoxArg(x=0.08, y=0.18, width=0.84, height=0.82),
            )
        ]
    )
    with (
        patch("app.chat.editor.get_video_version", new=AsyncMock(return_value=(comp, base_version))),
        patch("app.chat.editor.apply_composition_edits", new=AsyncMock(side_effect=fake_apply)),
    ):
        await edit_clip(
            db,
            name="set_sequence",
            project=project,
            opening_id=None,
            conversation_id=uuid4(),
            call_id="call_seq_crop",
            base={
                "composition_id": str(comp_id),
                "composition_version_id": str(ver_id),
                "content_digest": base_version.content_digest,
            },
            args=args,
        )

    saved_clip = captured["content"].timeline.tracks[0].clips[0]
    assert saved_clip.clip_id == "seg_clean"
    assert saved_clip.object.crop is not None
    assert saved_clip.object.crop.y == pytest.approx(0.18)
    assert saved_clip.object.crop.height == pytest.approx(0.82)
    assert saved_clip.object.transform.scale == pytest.approx(1.14)
    assert saved_clip.object.transform.y > 0.0


def test_match_clip_id_inherits_exact_crop_scale_eyeline_and_overlay_layer():
    from pydantic import ValidationError
    from app.editing.schemas import CropBox, Track, Transform, VideoObject

    content = _empty_content(1080, 1920, fps=60)
    a_roll_clip = Clip(
        clip_id="seq_seg_1",
        range=TimeRange(start=0, end=DEFAULT_TIMEBASE * 10),
        object=VideoObject(
            kind="video",
            object_id="obj_seq_1",
            layout=LayoutBox(x=0.0, y=0.0, width=1080.0, height=1920.0),
            fit="cover",
            crop=CropBox(x=0.05, y=0.16, width=0.90, height=0.84),
            transform=Transform(x=0.0, y=43.01, scale=1.14, flip_x=True, rotation=-1.5),
        ),
    )
    content.timeline.tracks.append(
        Track(track_id="trk_main", kind="visual", role="main", order=0, clips=[a_roll_clip])
    )

    ops, extra = build_insert_visual_ops(
        content,
        source_id=uuid4(),
        source_kind="video",
        source_digest="c" * 64,
        source_meta={"width": 1080, "height": 1920, "origin": {"kind": "extract_subject"}},
        source_duration_ticks=90_000 * 6,
        identity="cutmatch12345678",
        start_seconds=2.0,
        end_seconds=5.0,
        source_start_seconds=0.0,
        source_end_seconds=3.0,
        layout_preset="fullscreen",
        layer="overlay",
        match_clip_id="seq_seg_1",
        clip_id="cutout_hero",
    )
    cut_clip = ops[-1].clip
    assert cut_clip.clip_id == "cutout_hero"
    # Stays on overlay track rather than colliding with main track
    assert extra["track_id"] != "trk_main"
    assert cut_clip.object.fit == "cover"
    assert cut_clip.object.muted is True
    assert cut_clip.object.crop is not None
    assert cut_clip.object.crop.y == pytest.approx(0.16)
    assert cut_clip.object.crop.height == pytest.approx(0.84)
    assert cut_clip.object.transform.scale == pytest.approx(1.14)
    assert cut_clip.object.transform.y == pytest.approx(43.01)
    assert cut_clip.object.transform.flip_x is True
    assert cut_clip.object.transform.rotation == pytest.approx(-1.5)

    # Reject conflicting PiP preset or box alongside match_clip_id
    with pytest.raises(ValidationError, match="match_clip_id"):
        InsertVisualArgs(
            source_id=uuid4(),
            start_seconds=0.0,
            end_seconds=3.0,
            layout_preset="pip_soft_br",
            match_clip_id="seq_seg_1",
        )
    with pytest.raises(ValueError, match="match_clip_id"):
        build_insert_visual_ops(
            content,
            source_id=uuid4(),
            source_kind="video",
            source_digest="c" * 64,
            source_meta={"width": 1080, "height": 1920},
            source_duration_ticks=90_000 * 6,
            identity="cutconflict12345",
            start_seconds=0.0,
            end_seconds=2.0,
            source_start_seconds=0.0,
            source_end_seconds=2.0,
            layout_preset="pip_circle_tr",
            match_clip_id="seq_seg_1",
        )

    with pytest.raises(ValueError, match="match_clip_id"):
        build_insert_visual_ops(
            content,
            source_id=uuid4(),
            source_kind="video",
            source_digest="d" * 64,
            source_meta={"width": 1080, "height": 1920},
            source_duration_ticks=90_000 * 6,
            identity="missingclip12345",
            start_seconds=0.0,
            end_seconds=2.0,
            source_start_seconds=0.0,
            source_end_seconds=2.0,
            match_clip_id="nonexistent_clip",
        )


@pytest.mark.asyncio
async def test_batch_insert_visual_surfaces_still_warning_in_warnings_out():
    from types import SimpleNamespace
    from unittest.mock import AsyncMock, patch
    from app.chat.editor import _stage_track_items

    sid = uuid4()
    snap = SimpleNamespace(
        id=sid,
        kind="image",
        digest="a" * 64,
        duration_ticks=None,
        meta={"width": 1920, "height": 1080},
    )
    content = _empty_content(1920, 1080, fps=60)
    items = [
        InsertVisualArgs(
            clip_id="still_a",
            source_id=sid,
            start_seconds=0.0,
            end_seconds=7.0,
            layout_preset="fullscreen",
        ),
        InsertVisualArgs(
            clip_id="still_b",
            source_id=sid,
            start_seconds=7.0,
            end_seconds=14.0,
            layout_preset="fullscreen",
            motion_preset="ken_burns_in",
        ),
    ]
    async def _fake_source(_db, _project, _args, sources):
        sources[sid] = snap
        return snap

    warnings: list[dict] = []
    with patch("app.chat.editor._track_insert_source", side_effect=_fake_source):
        await _stage_track_items(
            None,
            SimpleNamespace(id=uuid4(), user_id=uuid4()),
            content,
            items,
            uuid4(),
            warnings_out=warnings,
        )
    assert len(warnings) == 1
    assert warnings[0]["index"] == 0
    assert warnings[0]["clip_id"] == "still_a"
    assert warnings[0]["kind"] == "still_warning"


def test_long_fullscreen_static_image_emits_nonblocking_still_warning():
    content = _empty_content(1920, 1080, fps=60)
    sid = uuid4()

    _, warn_extra = build_insert_visual_ops(
        content,
        source_id=sid,
        source_kind="image",
        source_digest="a" * 64,
        source_meta={"width": 1920, "height": 1080},
        source_duration_ticks=None,
        identity="stillwarn1234567",
        start_seconds=0.0,
        end_seconds=7.5,
        layout_preset="fullscreen",
        has_motion_preset=False,
    )
    assert "still_warning" in warn_extra
    assert "7.5s" in warn_extra["still_warning"]

    _, motion_extra = build_insert_visual_ops(
        content,
        source_id=sid,
        source_kind="image",
        source_digest="a" * 64,
        source_meta={"width": 1920, "height": 1080},
        source_duration_ticks=None,
        identity="stillok123456789",
        start_seconds=0.0,
        end_seconds=7.5,
        layout_preset="fullscreen",
        has_motion_preset=True,
    )
    assert "still_warning" not in motion_extra

    _, short_extra = build_insert_visual_ops(
        content,
        source_id=sid,
        source_kind="image",
        source_digest="a" * 64,
        source_meta={"width": 1920, "height": 1080},
        source_duration_ticks=None,
        identity="stillshort123456",
        start_seconds=0.0,
        end_seconds=3.0,
        layout_preset="fullscreen",
        has_motion_preset=False,
    )
    assert "still_warning" not in short_extra


def test_director_ledger_staging_mode_and_time_window_schema():
    from app.models.schemas import DirectorLedger, SceneMaterialPlan

    ledger = DirectorLedger(
        rhythm_axis="Story x Emotion arc: hook shock -> mechanism clarity -> earned quiet breath.",
        style_anchor="High-contrast editorial navy, warm paper, and clean live A-roll.",
        scene_material_plan=[
            SceneMaterialPlan(
                scene="01 Hook Reversal",
                time_window="0:00–0:06",
                staging_mode="high_impact",
                materials="In-place cutout swap onto deep navy backdrop with kinetic title behind shoulders.",
                transition="Hard cut + 0.2s J-cut",
            ),
            SceneMaterialPlan(
                scene="02 Mechanism",
                time_window="0:06–0:24",
                staging_mode="living_stage",
                materials="Live animated D3 curve + continuous steady soft-feathered PiP.",
            ),
            SceneMaterialPlan(
                scene="03 Sincere Close",
                time_window="0:24–0:32",
                staging_mode="quiet_breath",
                materials="Clean unadorned close-up A-roll with high-contrast subtitle strip.",
            ),
        ],
    )
    assert [s.staging_mode for s in ledger.scene_material_plan] == [
        "high_impact",
        "living_stage",
        "quiet_breath",
    ]
    assert ledger.scene_material_plan[0].time_window == "0:00–0:06"


