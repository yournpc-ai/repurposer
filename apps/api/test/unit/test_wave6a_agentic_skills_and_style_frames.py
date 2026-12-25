"""Unit contracts for Wave 6 Track A: agentic internal craft skills, batch load_skill, style frame anti-copying, and preset cleanup."""

from __future__ import annotations

import hashlib
import json
import re
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import AsyncMock, patch
from uuid import uuid4

import pytest
from pydantic import ValidationError

from app.chat.perception.executes import SearchMusicParams, SearchVoicesParams
from app.chat.style_frames import execute_style_frame
from app.chat.video_turn_seats import load_skill_seat
from app.editing.catalog import editor_catalog_guidance
from app.models.schemas import (
    BuiltInSkillReference,
    LoadSkillArgs,
    ShowMusicCandidatesArgs,
    ShowVoiceCandidatesArgs,
)
from app.skills import SKILL_REGISTRY
from app.skills.resolution import INTERNAL_CRAFT_SKILLS, is_internal_craft_skill
from app.tools.video.style_frames import ReadStyleFrameArgs, StyleFrameArgs

_EXPECTED_LINES_1_68_SHA256 = (
    "e79717d609d5a8591eb874c199357e9cb002c300052fc278480728ccc08a44fa"
)
_EXPECTED_CINEMA_MOTION_TASTE_SHA256 = (
    "bec4a10759abce0276e69cbd7ead59860cb4eb20ec20e70d46343b8aee15c809"
)
_API_ROOT = Path(__file__).resolve().parents[2]


def test_new_internal_craft_skills_concise_and_zero_hardcoded_coords():
    for retired in (
        "feed-and-talking-head-craft",
        "feed-performance-ad-craft",
        "narration-and-evidence-craft",
        "editorial-art-direction-craft",
        "christmas-cinema",
    ):
        assert retired not in SKILL_REGISTRY
        assert retired not in INTERNAL_CRAFT_SKILLS

    expected = {
        "talking-head-craft": 38,
        "visual-acting-and-spatial-craft": 30,
    }
    forbidden_tokens = (
        'y="37%"',
        "width:475",
        "width: 475",
        'y="46%"',
        "三态轮换",
        "横屏放左下",
        "竖屏放右上",
        "可直接发布",
        "海外",
        "小Lin",
        "Zymix",
        "OxValue",
        "轻悬浮",
        "生活意象",
    )
    for skill_id, max_lines in expected.items():
        assert skill_id in SKILL_REGISTRY
        assert skill_id in INTERNAL_CRAFT_SKILLS
        assert is_internal_craft_skill(skill_id) is True
        pack = SKILL_REGISTRY[skill_id]
        assert pack.metadata.get("visibility") == "internal"
        skill_path = _API_ROOT / "app" / "skills" / skill_id / "SKILL.md"
        text = skill_path.read_text(encoding="utf-8")
        lines = text.splitlines()
        assert len(lines) <= max_lines, f"{skill_id} too long: {len(lines)} lines"
        for bad in forbidden_tokens:
            assert bad not in text, f"{skill_id} contains forbidden token: {bad}"


def test_load_skill_args_single_batch_dedup_and_bounds():
    with pytest.raises(ValidationError):
        LoadSkillArgs()

    single = LoadSkillArgs(skill_id="talking-head-craft")
    assert single.resolved_skill_ids() == ["talking-head-craft"]

    batch = LoadSkillArgs(
        skill_ids=["talking-head-craft", "visual-acting-and-spatial-craft", "talking-head-craft"]
    )
    assert batch.resolved_skill_ids() == ["talking-head-craft", "visual-acting-and-spatial-craft"]

    with pytest.raises(ValidationError):
        LoadSkillArgs(skill_ids=[f"skill-{i}" for i in range(7)])

    combined = LoadSkillArgs(
        skill_id="talking-head-craft",
        skill_ids=["a", "b", "c", "d", "e"],
    )
    assert len(combined.resolved_skill_ids()) == 6

    with pytest.raises(ValidationError):
        LoadSkillArgs(
            skill_id="talking-head-craft",
            skill_ids=["a", "b", "c", "d", "e", "f"],
        )


@pytest.mark.asyncio
async def test_load_skill_seat_batch_preserves_explicit_turn_skill():
    explicit_ref = BuiltInSkillReference(kind="builtin", skill_id="beat-vlog", version="1.0.0")
    project = SimpleNamespace(id=uuid4(), user_id=uuid4())
    turn = SimpleNamespace(
        explicit_skill=explicit_ref,
        skill=explicit_ref,
        _skill_package_sessions={},
        skill_creative_contexts={},
        _conversation_context=SimpleNamespace(skill_reference=explicit_ref.model_dump(mode="json")),
    )

    obs = await load_skill_seat(
        None,
        project,
        turn,
        LoadSkillArgs(skill_ids=["talking-head-craft", "visual-acting-and-spatial-craft", "talking-head-craft"]),
    )
    assert obs.ok is True
    payload = json.loads(obs.text)
    assert [s["skill_id"] for s in payload["skills"]] == [
        "talking-head-craft",
        "visual-acting-and-spatial-craft",
    ]
    assert "=== talking-head-craft" in payload["instructions"]
    assert "=== visual-acting-and-spatial-craft" in payload["instructions"]
    assert turn.skill == explicit_ref


@pytest.mark.asyncio
async def test_style_frame_receipts_block_layout_copying_and_raise_asset_limit():
    assert StyleFrameArgs.model_fields["asset_ids"].metadata
    # Verify max_length is 24 via validation.
    sid_list = [uuid4() for _ in range(24)]
    source = "export function render(ctx){ return `" + " ".join(str(s) for s in sid_list) + "`; }"
    ok_args = StyleFrameArgs(
        width=1280,
        height=720,
        at_seconds=2.0,
        intent="00:02 · Opening proof",
        source=source,
        asset_ids=sid_list,
    )
    assert len(ok_args.asset_ids) == 24

    snap_id = uuid4()
    work_id = uuid4()
    snap = SimpleNamespace(
        id=snap_id,
        meta={"proposal_frame": {"work_id": str(work_id)}},
    )
    drawing = StyleFrameArgs(
        width=1280,
        height=720,
        at_seconds=3.0,
        intent="00:03 · Hero metric",
        source="export function render(ctx){ return '<div class=\"secret-layout-shell\">x</div>'; }",
        asset_ids=[],
    )
    fake_img = SimpleNamespace(caption="")
    turn = SimpleNamespace(
        db=None,
        project=SimpleNamespace(id=uuid4(), user_id=uuid4()),
        conversation_id=uuid4(),
        creative_review=SimpleNamespace(basis=SimpleNamespace(work_id=work_id)),
    )

    with (
        patch("app.chat.style_frames.presented_frame", new=AsyncMock(return_value=(snap, None, drawing))),
        patch("app.chat.style_frames.png_bytes", new=AsyncMock(return_value=b"png")),
        patch("app.chat.style_frames.inspect_png", return_value=fake_img),
    ):
        obs = await execute_style_frame(turn, ReadStyleFrameArgs(snapshot_id=snap_id))

    assert obs.ok is True
    data = json.loads(obs.text)
    assert data["reference_only"] == str(snap_id)
    assert "drawing" not in data
    assert "secret-layout-shell" not in obs.text
    assert "Do not copy its HTML/layout shell" in data["note"]

    fake_frame = SimpleNamespace(
        snapshot_id=snap_id,
        kind="illustration",
        intent="00:03 · Hero metric",
    )
    with (
        patch("app.chat.style_frames._draw", new=AsyncMock(return_value=(fake_frame, fake_img))),
    ):
        render_obs = await execute_style_frame(turn, drawing)

    assert render_obs.ok is True
    render_data = json.loads(render_obs.text)
    assert "never copy its layout shell across acts" in render_data["delivery"]


def test_search_params_and_catalog_drop_style_preset():
    assert "style_preset" not in SearchMusicParams.model_fields
    assert "style_preset" not in SearchVoicesParams.model_fields
    assert "style_preset" not in ShowMusicCandidatesArgs.model_fields
    assert "style_preset" not in ShowVoiceCandidatesArgs.model_fields
    assert "style_presets" not in editor_catalog_guidance()


def test_video_editor_protected_blocks_sha256_intact():
    prompt_path = _API_ROOT / "app" / "prompts" / "chat" / "video_editor.j2"
    text = prompt_path.read_text(encoding="utf-8")
    lines = text.splitlines(keepends=True)
    lines_1_68_sha = hashlib.sha256("".join(lines[:68]).encode("utf-8")).hexdigest()
    assert lines_1_68_sha == _EXPECTED_LINES_1_68_SHA256

    match = re.search(r"<cinema_motion_taste>.*?</cinema_motion_taste>", text, flags=re.DOTALL)
    assert match is not None
    cinema_sha = hashlib.sha256(match.group(0).encode("utf-8")).hexdigest()
    assert cinema_sha == _EXPECTED_CINEMA_MOTION_TASTE_SHA256


def test_batch_load_skill_active_skills_and_visibility():
    from app.chat.conversation_context import _method_visible, loaded_skill_ids
    from app.chat.rewind import _rewind_context

    batch_item = {
        "id": "call-1",
        "turn_id": "turn-1",
        "tool": "load_skill",
        "ok": True,
        "arguments": {"skill_ids": ["talking-head-craft", "visual-acting-and-spatial-craft", "missing"]},
        "text": json.dumps({
            "skills": [
                {"skill_id": "talking-head-craft"},
                {"skill_id": "visual-acting-and-spatial-craft"},
            ],
            "unavailable_skill_ids": ["missing"],
        }),
    }
    assert loaded_skill_ids(batch_item["arguments"], batch_item["text"]) == [
        "talking-head-craft",
        "visual-acting-and-spatial-craft",
    ]
    assert loaded_skill_ids({"skill_ids": ["talking-head-craft"]}, "plain") == ["talking-head-craft"]
    assert loaded_skill_ids({"skill_id": "talking-head-craft"}, None) == ["talking-head-craft"]
    assert _method_visible(batch_item, None, active_skills=["visual-acting-and-spatial-craft"]) is True
    assert _method_visible(batch_item, None, active_skills=["other"]) is False

    pruned = _rewind_context(
        {"items": [batch_item], "working_context": {"active_skills": []}},
        rows=[],
        start=999,
    )
    assert pruned["working_context"]["active_skills"] == [
        "talking-head-craft",
        "visual-acting-and-spatial-craft",
    ]


def test_extract_subject_still_frame_allowed_pre_approval():
    from app.chat.creative_review import production_error
    from app.chat.editor import ExtractSubjectArgs

    turn = SimpleNamespace(
        creative_review=SimpleNamespace(
            status="pending",
            basis=SimpleNamespace(limit="script"),
            can_make=False,
            version_id=None,
            composition_id=None,
            decision=None,
            single_operation=None,
        ),
        _video_base_ref=None,
        text="出风格帧",
        guard_statements=(),
        pending_q=None,
    )
    still_args = ExtractSubjectArgs(source_id=uuid4(), at_seconds=56.0, tight_crop=True)
    assert production_error(turn, "extract_subject", still_args) is None

    windowed_args = ExtractSubjectArgs(source_id=uuid4(), start_seconds=0.0, end_seconds=12.0)
    assert production_error(turn, "extract_subject", windowed_args) is not None


def test_canvas_box_bare_numeric_strings_and_vec2_coercion():
    from app.editing.advanced_ops import _coerce_vec2
    from app.editing.canvas import CanvasBoxArg, resolve_canvas_box

    box = CanvasBoxArg(x="340", y="-12.5", width="400px", height="50%")
    resolved = resolve_canvas_box(box, 1080, 1920)
    assert resolved.x == 340.0
    assert resolved.y == -12.5
    assert resolved.width == 400.0
    assert resolved.height == 960.0

    assert _coerce_vec2([-370, 187.25]) == (-370.0, 187.25)
    assert _coerce_vec2({"x": 10, "y": -20}) == (10.0, -20.0)
    assert _coerce_vec2("[12, 34.5]") == (12.0, 34.5)
    assert _coerce_vec2("<item>-370</item><item>187.25</item>") == (-370.0, 187.25)
    assert _coerce_vec2("123") is None
    assert _coerce_vec2([1, 2, 3]) is None


def test_short_subframe_fade_in_out_never_collapses_at_24fps():
    from app.editing.revisions import build_audio_gain_animation

    # 32.095s dialogue clip at 24fps (1 frame = 41.67ms) with 20ms fade_in & 20ms fade_out.
    # Previously fade_in=0.02s quantized to frame 0 and collapsed, creating a 32-second linear fade-in!
    anim = build_audio_gain_animation(
        object_id="obj_dialogue",
        clip_start_ticks=90000,
        clip_end_ticks=2978592,
        timebase=90000,
        fps_num=24,
        fps_den=1,
        fade_in_seconds=0.02,
        fade_out_seconds=0.02,
    )
    assert anim is not None
    kfs = anim["keyframes"]
    assert len(kfs) == 4
    assert kfs[0]["at"] == 0 and kfs[0]["value"] == 0.0
    assert kfs[1]["at"] == 3750 and kfs[1]["value"] == 1.0  # frame 1 (41.67ms), full volume!
    assert kfs[2]["value"] == 1.0 and kfs[2]["at"] > 2800000
    assert kfs[3]["value"] == 0.0


def test_wave7b_tailwind_default_and_talking_head_craft_defaults():
    from app.tools.video.programs import ProgramArgs

    src_desc = ProgramArgs.model_fields["source"].description or ""
    assert "offline Tailwind CSS v4" in src_desc
    assert "bg-bg" in src_desc and "text-accent" in src_desc

    th = (_API_ROOT / "app" / "skills" / "talking-head-craft" / "SKILL.md").read_text(encoding="utf-8")
    assert "纯人声优先" in th
    assert "故事推进 × 情绪弧线" in th
    assert "A/B-Roll" in th
    assert "J-Cut" in th and "L-Cut" in th
    assert "拉帘揭幕" in th and "跨层轨道遮罩" in th
    assert "正圆窗" in th and "破框圆窗" in th
    assert "独立海报封面" in th
    assert "轻悬浮" not in th
    assert "export_video(" not in th

    va = (_API_ROOT / "app" / "skills" / "visual-acting-and-spatial-craft" / "SKILL.md").read_text(
        encoding="utf-8"
    )
    assert "跨源美术统筹" in va
    assert "生活意象" not in va

    ad = (_API_ROOT / "app" / "skills" / "minimalist-product-ad" / "SKILL.md").read_text(encoding="utf-8")
    assert "56–72px" in ad
    assert "talking-head-craft" in ad

    assert "勿每帧用 `ctx.root.innerHTML` 重建槽位" not in th
    assert "fixed integer seed" in src_desc and "roughjs" in src_desc


@pytest.mark.asyncio
async def test_style_frame_passes_optional_theme_style_into_video_spec():
    from app.editing.styles import CompositionStyle
    from app.tools.video.style_frames import render_png

    args = StyleFrameArgs(
        width=1280,
        height=720,
        at_seconds=2.0,
        intent="00:02 · Warm paper diagram",
        source="export function render(ctx){ return `<div class='w-full h-full bg-bg text-ink'>ok</div>`; }",
        style=CompositionStyle(theme="light", canvas_bg="#F7F1E3", accent_color="#C84B31"),
    )
    captured: dict = {}

    class _FakeResp:
        def raise_for_status(self):
            return None

        def json(self):
            return {"frames": [{"frame": 0, "png": "AA=="}]}

    class _FakeClient:
        async def __aenter__(self):
            return self

        async def __aexit__(self, *exc):
            return False

        async def post(self, url, *, json, headers):
            captured["spec"] = json["spec"]
            return _FakeResp()

    with (
        patch("app.tools.video.style_frames.audited_program", new=AsyncMock(return_value={"sha256": "a" * 64})),
        patch("app.tools.video.style_frames.ensure_font_resources", new=AsyncMock()),
        patch("app.tools.video.style_frames.httpx.AsyncClient", return_value=_FakeClient()),
    ):
        await render_png(args, {}, uuid4(), uuid4())

    assert captured["spec"]["background"] == "#F7F1E3"
    assert captured["spec"]["style"]["theme"] == "light"
    assert captured["spec"]["style"]["canvas_bg"] == "#F7F1E3"
    assert captured["spec"]["style"]["accent"] == "#C84B31"


def test_insert_audio_accepts_alignment_without_source_id_and_record_decision_batchable():
    from app.chat.editor import InsertAudioArgs

    aligned = InsertAudioArgs(
        narration_alignment_id=uuid4(),
        role="dialogue",
        captions=True,
        start_seconds=0.0,
    )
    assert aligned.source_id is None and aligned.narration_alignment_id is not None

    # Verify record_creative_decision is batchable so approval + configure_timeline run cleanly in one batch.
    import inspect
    from app.chat import turn_tools as tt
    src = inspect.getsource(tt)
    assert 'name="record_creative_decision", terminal=False, batchable=True' in src


@pytest.mark.asyncio
async def test_export_video_cover_frame_contract_and_custom_poster_preservation():
    from app.chat.editor import ExportCoverFrameArg, ExportVideoArgs
    from app.pipeline.output_posters import ensure_output_poster

    sid = uuid4()
    valid = ExportVideoArgs(
        cover_frame=ExportCoverFrameArg(
            source=f"export function render(ctx){{ ctx.root.innerHTML = `<img src='${{ctx.assets['{sid}']}}' class='w-full h-full object-cover'/>`; }}",
            asset_ids=[sid],
        )
    )
    assert valid.cover_frame is not None and valid.cover_snapshot_id is None

    with pytest.raises(ValidationError):
        ExportVideoArgs(
            cover_frame=ExportCoverFrameArg(source="export function render(ctx){}"),
            cover_snapshot_id=sid,
        )

    with pytest.raises(ValidationError):
        ExportCoverFrameArg(
            source="export function render(ctx){}",
            asset_ids=[sid],  # not referenced verbatim in source
        )

    fake_output = SimpleNamespace(
        id=uuid4(),
        project_id=uuid4(),
        render_status="completed",
        files={"video": "users/u/p/v.mp4", "poster": "users/u/p/covers/cover-1234.png"},
        publishing={"cover_image_url": "users/u/p/covers/cover-1234.png"},
    )
    with patch("app.pipeline.output_posters.storage.exists", new=AsyncMock(return_value=True)):
        key = await ensure_output_poster(fake_output, uuid4())
    assert key == "users/u/p/covers/cover-1234.png"


def test_orthogonal_visual_medium_ssot_and_layer_hygiene():
    import hashlib
    import re
    from app.tools.video.programs import PROGRAM_STAGE_MEDIUM_CONTRACT, ProgramArgs
    from app.tools.video.style_frames import StyleFrameArgs, StyleFrameItem

    # 1. SSOT: ProgramArgs, StyleFrameArgs, and StyleFrameItem share the exact medium & runtime contract.
    for model in (ProgramArgs, StyleFrameArgs, StyleFrameItem):
        desc = model.model_fields["source"].description or ""
        assert PROGRAM_STAGE_MEDIUM_CONTRACT in desc
        assert "ctx.getThreeRenderer(canvas?, opts?) -> THREE.WebGLRenderer" in desc

    # 2. L4 Skill hygiene: zero runtime API signatures and zero numeric 3D quotas across all 9 orthogonal skills.
    skills_root = _API_ROOT / "app" / "skills"
    skill_files = sorted(skills_root.glob("*/SKILL.md"))
    assert len(skill_files) == 9
    forbidden_skill_tokens = (
        "ctx.getThreeRenderer",
        "ctx.createStudioEnv",
        "new THREE.",
        "1–2 个高价值时刻",
        "1-2 个高价值时刻",
    )
    for sf in skill_files:
        text = sf.read_text(encoding="utf-8")
        for token in forbidden_skill_tokens:
            assert token not in text, f"Forbidden token {token!r} leaked into {sf}"

    # 3. L3 System Prompt hygiene: no genre-to-Three.js hard binding, no copied runtime API calls,
    # and both SHA-256 locked sections remain byte-for-byte intact.
    ve = (_API_ROOT / "app" / "prompts" / "chat" / "video_editor.j2").read_text(encoding="utf-8")
    assert "凡立体微缩" not in ve
    assert "ctx.getThreeRenderer" not in ve
    assert "ctx.createStudioEnv" not in ve
    h1 = hashlib.sha256("".join(ve.splitlines(keepends=True)[:68]).encode("utf-8")).hexdigest()
    m = re.search(r"<cinema_motion_taste>.*?</cinema_motion_taste>", ve, re.S)
    assert m is not None
    h2 = hashlib.sha256(m.group(0).encode("utf-8")).hexdigest()
    assert h1 == "e79717d609d5a8591eb874c199357e9cb002c300052fc278480728ccc08a44fa"
    assert h2 == "bec4a10759abce0276e69cbd7ead59860cb4eb20ec20e70d46343b8aee15c809"


def test_measure_style_frame_telemetry_merges_dom_and_dark_void_cleanly():
    import io
    from PIL import Image
    from app.tools.video.style_frames import measure_style_frame_telemetry

    def _png(rgb: tuple[int, int, int]) -> bytes:
        buf = io.BytesIO()
        Image.new("RGB", (64, 64), rgb).save(buf, format="PNG")
        return buf.getvalue()

    # Clean bright frame + empty DOM findings -> None (zero noise).
    clean_dom = {
        "tiny_text_nodes": [],
        "clipped_text_nodes": [],
        "text_overlap_pairs": [],
        "foreground_coverage_ratio": 0.45,
    }
    assert measure_style_frame_telemetry(_png((220, 210, 195)), clean_dom) is None

    # Dark frame + portrait bottom-zone text + overlap -> surfaces objective findings.
    defect_dom = {
        "tiny_text_nodes": [],
        "clipped_text_nodes": [{"text": "DELIVER", "edge": "right"}],
        "text_overlap_pairs": [{"a": "DELIVER", "b": "WORK ORDER", "overlap_pct": 42.5}],
        "bottom_zone_text_nodes": [{"text": "Footer", "top_pct": 85.0, "bottom_pct": 91.0}],
        "foreground_coverage_ratio": 0.32,
    }
    found = measure_style_frame_telemetry(_png((8, 8, 10)), defect_dom)
    assert found is not None
    assert found["text_overlap_pairs"][0]["a"] == "DELIVER"
    assert found["bottom_zone_text_nodes"][0]["text"] == "Footer"
    assert found["dark_pixel_ratio"] == 1.0



