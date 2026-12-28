"""Unit tests for Curated Visual Looks, search_visual_looks, ask_user look hydration,
DirectorLedger.style_anchor / look_id, and render_style_frames look_id L1 propagation."""

from __future__ import annotations

import base64
import io
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import AsyncMock, patch
from uuid import uuid4

import pytest
from PIL import Image
from pydantic import ValidationError

from app.catalog.visual_looks import (
    CURATED_VISUAL_LOOKS,
    format_look_context_payload,
    format_look_style_anchor,
    get_visual_look,
    search_visual_looks,
)
from app.chat.context import _qa_line
from app.chat.perception import PERCEPTION_TOOLS
from app.chat.perception.executes import SearchVisualLooksParams, search_visual_looks as exec_search_visual_looks
from app.chat.plan_turn import PlanTurn
from app.chat.turn_projection import action_label, active_action_label, question_pairs
from app.chat.turn_tools import PLAN_READ_TOOLS
from app.models.schemas import (
    BriefQuestionItem,
    BriefQuestionOption,
    DirectorLedger,
    Option,
    OptionAudioRef,
    OptionLookRef,
    PlanAskArgs,
    SceneMaterialPlan,
)
from app.platform.studio_mcp import SEARCH_VISUAL_LOOKS, SearchVisualLooksArgs, dispatch_studio_tool
from app.tools.video.style_frames import RenderStyleFramesArgs, StyleFrameArgs, render_png_with_telemetry


def _repo_root() -> Path:
    return Path(__file__).resolve().parents[4]


def test_curated_looks_catalog_validates_l1_contracts_and_static_previews():
    assert len(CURATED_VISUAL_LOOKS) >= 8
    ids = [look.look_id for look in CURATED_VISUAL_LOOKS]
    assert len(ids) == len(set(ids))

    # Full-color-wheel spread: must span dark, light, warm, and high_contrast polarities.
    polarities = {look.polarity for look in CURATED_VISUAL_LOOKS}
    assert {"dark", "light", "warm", "high_contrast"}.issubset(polarities)

    public_dir = _repo_root() / "apps" / "web" / "public"
    for look in CURATED_VISUAL_LOOKS:
        # Valid L1 CompositionStyle & optics
        comp_style = look.to_composition_style()
        assert comp_style.canvas_bg == look.recipe.palette.canvas_bg
        assert comp_style.accent_color == look.recipe.palette.accent
        look.recipe.optics.build_color_grade()
        look.recipe.optics.build_post_process()

        # Compact deterministic anchor fits DirectorLedger.style_anchor (max_length=640)
        anchor = format_look_style_anchor(look)
        assert look.look_id in anchor
        assert len(anchor) <= 640

        # Static preview file exists on disk and is non-empty
        rel = look.preview_url.lstrip("/")
        asset_path = public_dir / rel
        assert asset_path.is_file(), f"Missing look preview asset: {asset_path}"
        assert asset_path.stat().st_size > 1024


def test_search_visual_looks_bilingual_filtering_and_unfiltered_diversity():
    # Unfiltered returns a diverse polarity spread in the top 3
    spread = search_visual_looks(limit=4)
    assert len(spread) == 4
    assert len({item.polarity for item in spread[:3]}) >= 3

    # Bilingual keyword searches hit expected looks
    assert search_visual_looks(query="孔版 拼贴")[0].look_id == "risograph-zine"
    assert search_visual_looks(query="crt terminal")[0].look_id == "crt-phosphor-terminal"
    assert search_visual_looks(query="喜茶 涂鸦")[0].look_id == "playful-doodle-collage"
    assert search_visual_looks(query="明信片 富士山")[0].look_id == "fine-art-postcard"
    assert search_visual_looks(query="胶片 35mm")[0].look_id == "kodak-golden-cinema"
    assert search_visual_looks(query="swiss grid")[0].look_id == "swiss-editorial-grid"

    # Polarity & medium filters work cleanly
    dark_looks = search_visual_looks(polarity="dark")
    assert dark_looks and all(item.polarity == "dark" for item in dark_looks)

    by_ids = search_visual_looks(ids=["fine-art-postcard", "obsidian-studio-optics"])
    assert [item.look_id for item in by_ids] == ["fine-art-postcard", "obsidian-studio-optics"]


@pytest.mark.asyncio
async def test_search_visual_looks_tool_registration_and_mcp_parity():
    assert "search_visual_looks" in PERCEPTION_TOOLS
    assert any(tool.name == "search_visual_looks" for tool in PLAN_READ_TOOLS)
    assert action_label("search_visual_looks", zh=True) == "检索视觉风格"
    assert action_label("search_visual_looks", zh=False) == "Find visual looks"
    assert "视觉风格" in active_action_label("search_visual_looks", zh=True)

    dummy_project = SimpleNamespace(id=uuid4(), user_id=uuid4())
    obs = await exec_search_visual_looks(None, dummy_project, SearchVisualLooksParams(query="明信片", limit=3))
    assert "fine-art-postcard" in obs
    assert "style_anchor:" in obs
    assert "invariants:" in obs

    payload, images = await dispatch_studio_tool(
        None,
        uuid4(),
        uuid4(),
        SEARCH_VISUAL_LOOKS,
        SearchVisualLooksArgs(query="crt", limit=3),
    )
    assert images == []
    assert payload["looks"][0]["look_id"] == "crt-phosphor-terminal"
    assert "style_anchor" in payload["looks"][0]


def test_hydrate_option_looks_isolation_and_peer_original_option():
    turn = object.__new__(PlanTurn)

    # 1. Valid input_kind='look' with 2 curated looks + equal non-look original option
    opts = [
        Option(
            id="zine",
            label="孔版蓝图拼贴",
            description="主体写实 + 钴蓝印刷场",
            look_ref=OptionLookRef(id="risograph-zine"),
        ),
        Option(
            id="crt",
            label="CRT 荧光复古终端",
            description="扫描线与单色终端浮窗",
            look_ref=OptionLookRef(id="crt-phosphor-terminal"),
        ),
        Option(
            id="original",
            label="由导演为你原创全新视觉世界",
            description="不套既有参考，按题材从零构建独一无二的美术语言",
        ),
    ]
    hydrated, err = turn._hydrate_option_looks(opts, input_kind="look")
    assert err is None
    assert len(hydrated) == 3
    assert hydrated[0].look is not None
    assert hydrated[0].look.id == "risograph-zine"
    assert hydrated[0].look.preview_url == "/looks/risograph-zine.webp"
    assert hydrated[0].look.palette_hexes == ["#F3EDE0", "#1D1B18", "#2151B5", "#C95A3B"]
    assert hydrated[1].look is not None and hydrated[1].look.id == "crt-phosphor-terminal"
    assert hydrated[2].look is None  # Equal non-look action option stays clean

    # 2. Mixing look_ref into choice / music / voice is rejected
    _, choice_err = turn._hydrate_option_looks(opts, input_kind="choice")
    assert choice_err is not None and "input_kind='look'" in choice_err

    _, music_err = turn._hydrate_option_looks(opts, input_kind="music")
    assert music_err is not None and "input_kind='look'" in music_err

    # 3. Unknown look_id returns actionable repair guidance
    bad_opts = [
        Option(id="bad", label="Unknown", look_ref=OptionLookRef(id="nonexistent-style")),
    ]
    _, bad_err = turn._hydrate_option_looks(bad_opts, input_kind="look")
    assert bad_err is not None and "search_visual_looks" in bad_err


@pytest.mark.asyncio
async def test_hydrate_option_audio_rejects_mixing_into_look():
    turn = object.__new__(PlanTurn)
    mixed = [
        Option(
            id="m1",
            label="Track",
            audio_ref=OptionAudioRef(kind="music", id=uuid4()),
        )
    ]
    _, err = await turn._hydrate_option_audio(mixed, input_kind="look")
    assert err is not None and "look" in err


def test_plan_ask_args_accepts_look_group_item_and_preserves_look_id_in_qa():
    args = PlanAskArgs(
        question="先选一个视觉世界方向",
        items=[
            BriefQuestionItem(
                slot="production_direction",
                question="先选一个视觉世界方向",
                input_kind="look",
                recommended_id="postcard",
                options=[
                    BriefQuestionOption(
                        id="postcard",
                        label="奶油高级感明信片",
                        value="fine-art-postcard",
                        description="干净通透的实景摄影配奶油留白与提取色卡",
                        look_ref=OptionLookRef(id="fine-art-postcard"),
                    ),
                    BriefQuestionOption(
                        id="original",
                        label="由导演为你原创全新视觉世界",
                        value="original",
                        description="按本片素材量身定制全新视觉语言",
                    ),
                ],
            )
        ],
    )
    assert args.items[0].input_kind == "look"

    # Simulate hydrated question payload + user picking the curated look
    question_dict = {
        "items": [
            {
                "slot": "production_direction",
                "question": "先选一个视觉世界方向",
                "input_kind": "look",
                "recommended_id": "postcard",
                "options": [
                    {
                        "id": "postcard",
                        "label": "奶油高级感明信片",
                        "look": {
                            "id": "fine-art-postcard",
                            "title": "Fine-Art Museum Postcard",
                            "preview_url": "/looks/fine-art-postcard.webp",
                        },
                    },
                    {
                        "id": "original",
                        "label": "由导演为你原创全新视觉世界",
                    },
                ],
            }
        ]
    }
    picked_answer = {
        "kind": "group",
        "answers": [{"slot": "production_direction", "kind": "option", "option_id": "postcard"}],
    }
    pairs = question_pairs(question_dict, picked_answer)
    assert pairs[0]["look_id"] == "fine-art-postcard"
    assert "[look_id=fine-art-postcard]" in _qa_line(pairs[0])

    # Bailing / skipping must NOT force a look_id
    bailed_pairs = question_pairs(question_dict, {"kind": "bail", "answers": []})
    assert bailed_pairs[0]["muted"] is True
    assert "look_id" not in bailed_pairs[0]

    # Context payload helper yields complete L1/L2 recipe
    look = get_visual_look("fine-art-postcard")
    assert look is not None
    ctx = format_look_context_payload(look)
    assert ctx["composition_style"]["canvas_bg"] == "#F7F3EA"
    assert ctx["optics"]["color_grade_preset"] == "fuji_classic"
    assert ctx["optics"]["post_process"]["surface_texture"] == "rice_paper"


def test_director_ledger_validates_optional_look_id():
    scene = SceneMaterialPlan(
        scene="act_1",
        time_window="0:00-0:08",
        materials="Full-bleed Mount Fuji opening with cream postcard frame and quiet serif title.",
    )
    look = get_visual_look("fine-art-postcard")
    assert look is not None

    ledger = DirectorLedger(
        rhythm_axis="Quiet contemplation opening into nostalgic emotional release.",
        style_anchor=format_look_style_anchor(look),
        look_id="fine-art-postcard",
        scene_material_plan=[scene],
    )
    assert ledger.look_id == "fine-art-postcard"

    # Bespoke original worlds omit look_id cleanly
    bespoke = DirectorLedger(
        rhythm_axis="Fast kinetic tension to crisp reveal.",
        style_anchor="Bespoke cobalt brutalism.",
        scene_material_plan=[scene],
    )
    assert bespoke.look_id is None

    with pytest.raises(ValidationError):
        DirectorLedger(
            rhythm_axis="Arc",
            style_anchor="Anchor",
            look_id="not-a-real-look",
            scene_material_plan=[scene],
        )


@pytest.mark.asyncio
async def test_render_style_frames_propagates_look_id_to_l1_spec():
    batch = RenderStyleFramesArgs(
        width=1280,
        height=720,
        look_id="risograph-zine",
        frames=[
            {
                "at_seconds": 0.0,
                "intent": "00:00 · 雕像与钴蓝蓝图拼贴开场",
                "source": "export function render(ctx) { ctx.root.textContent = 'hi'; }",
                "subtitle_lines": ["城市在纸纹里慢慢展开"],
            }
        ],
    )
    single_args = batch.to_single_args()
    assert len(single_args) == 1
    assert single_args[0].look_id == "risograph-zine"

    # Build a valid non-blank 1280x720 PNG payload for mock renderer response
    img = Image.new("RGB", (1280, 720), color=(243, 237, 224))
    img.putpixel((10, 10), (33, 81, 181))
    buf = io.BytesIO()
    img.save(buf, format="PNG")
    png_b64 = base64.b64encode(buf.getvalue()).decode("ascii")

    captured_spec: dict = {}

    class _FakeResponse:
        status_code = 200

        def raise_for_status(self):
            return None

        def json(self):
            return {"frames": [{"frame": 0, "png": png_b64, "dom_telemetry": None}]}

    class _FakeClient:
        def __init__(self, *args, **kwargs):
            pass

        async def __aenter__(self):
            return self

        async def __aexit__(self, *args):
            return False

        async def post(self, url, json=None, headers=None):
            captured_spec["payload"] = json
            return _FakeResponse()

    with (
        patch(
            "app.tools.video.style_frames.audited_program",
            new=AsyncMock(return_value={"sha256": "a" * 64}),
        ),
        patch("app.tools.video.style_frames.ensure_font_resources", new=AsyncMock()),
        patch("app.tools.video.style_frames.httpx.AsyncClient", _FakeClient),
    ):
        data, _ = await render_png_with_telemetry(
            single_args[0],
            {},
            uuid4(),
            uuid4(),
        )

    assert len(data) > 100
    spec = captured_spec["payload"]["spec"]
    assert spec["background"] == "#F3EDE0"
    assert spec["color_grade"]["preset_id"] == "editorial_mono"
    assert spec["post_process"]["surface_texture"] == "warm_paper"
    assert spec["post_process"]["surface_opacity"] == pytest.approx(0.24)
    # Subtitle defaults inherited from the Look's typography
    assert spec["subtitles"]["style"]["font"]["font_id"] == "noto-serif-sc"
    assert any(f["family"] == "Noto Serif SC" for f in spec["fonts"])


def test_style_frame_args_rejects_unknown_look_id():
    with pytest.raises(ValidationError):
        StyleFrameArgs(
            width=1280,
            height=720,
            at_seconds=0.0,
            intent="Bad look test",
            source="export function render(ctx) {}",
            look_id="does-not-exist",
        )


def test_prompt_and_tool_schemas_never_hardcode_curated_look_names():
    """Anti-lock-in invariant: neither video_editor.j2 nor tool schemas may enumerate
    concrete curated look IDs or style names (keeps looks an open reference pool, never a closed menu)."""
    import json

    prompt_text = (_repo_root() / "apps" / "api" / "app" / "prompts" / "chat" / "video_editor.j2").read_text(
        encoding="utf-8"
    )
    tool_desc = PERCEPTION_TOOLS["search_visual_looks"].description
    params_schema = json.dumps(SearchVisualLooksParams.model_json_schema(), ensure_ascii=False)
    ref_schema = json.dumps(OptionLookRef.model_json_schema(), ensure_ascii=False)
    combined = "\n".join([prompt_text, tool_desc, params_schema, ref_schema])

    # video_editor.j2 stays pure director prose — zero JSON field names for look protocol
    for protocol_token in ('input_kind="look"', "look_ref", "look_id"):
        assert protocol_token not in prompt_text

    # Neither prompt nor tool schemas may leak concrete curated look IDs or titles
    for look in CURATED_VISUAL_LOOKS:
        assert look.look_id not in combined, f"Hardcoded look_id leaked: {look.look_id}"
        assert look.title not in combined, f"Hardcoded look title leaked: {look.title}"
        assert look.title_zh not in combined, f"Hardcoded look title_zh leaked: {look.title_zh}"

