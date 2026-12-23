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
