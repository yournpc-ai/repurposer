"""Native text, caption defaults and the shared Python/TypeScript token contract."""

from __future__ import annotations

import json
import subprocess
from pathlib import Path
from typing import get_args
from uuid import uuid4

import pytest
from pydantic import ValidationError

from app.chat.editor import EditTextArgs, InsertTextArgs
from app.editing.catalog import catalog_prompt_index
from app.editing.edits import apply_ops
from app.editing.revisions import composition_style_ops, edit_text_ops, insert_text_ops
from app.editing.schemas import (
    Clip, CompositionContent, LayoutBox, TextObject, TextStyle, TimeRange, Timeline,
    Track, VersionSettings,
)
from app.editing.store import content_digest_of
from app.editing.styles import STYLE_PRESETS, CompositionStyle, resolve_style_tokens
from app.editing.text_presets import (
    TEXT_STYLE_PRESETS, TextStylePresetId, resolve_text_preset_token,
)
from app.editing.video_spec import compile_video_spec

REPO_ROOT = Path(__file__).resolve().parents[4]


def edit_text(content, **kwargs):
    ops, summary = edit_text_ops(content, **kwargs)
    return apply_ops(content, ops, {}), summary


def _node_eval_ts(code: str, payload: dict) -> dict:
    proc = subprocess.run(
        ["node", "--import", "tsx", "--input-type=module", "-e", code],
        input=json.dumps(payload),
        text=True,
        capture_output=True,
        cwd=str(REPO_ROOT / "packages" / "video-spec"),
        check=True,
    )
    return json.loads(proc.stdout)


@pytest.mark.parity
def test_all_presets_and_themes_match_the_video_schema_and_style_defaults():
    ids = ["clean", "outline", "yellow_pop", "glass", "subtitle_box", "label_strip"]
    assert list(get_args(TextStylePresetId)) == list(TEXT_STYLE_PRESETS) == ids
    cases = [(key, theme) for key in ids for theme in ("dark", "light")]
    ts = _node_eval_ts("""
import { readFileSync } from "node:fs";
import { TEXT_STYLE_PRESETS, resolveTextPresetToken } from "./src/textPresets.ts";
import { videoCaptionStyleSchema } from "./src/schema.ts";
import { STYLE_PRESETS } from "./src/styles.ts";
const { cases } = JSON.parse(readFileSync(0, "utf8"));
const resolved = cases.map(([id, theme]) => videoCaptionStyleSchema.parse(resolveTextPresetToken(id, theme)));
process.stdout.write(JSON.stringify({ presets: TEXT_STYLE_PRESETS, styles: STYLE_PRESETS, resolved }));
""", {"cases": cases})
    assert ts["presets"] == TEXT_STYLE_PRESETS
    assert ts["styles"] == STYLE_PRESETS
    assert ts["resolved"] == [resolve_text_preset_token(key, theme) for key, theme in cases]

    assert STYLE_PRESETS["institutional_dark"]["caption_style"] == TEXT_STYLE_PRESETS["clean"]
    assert STYLE_PRESETS["swiss_paper"]["caption_style"] == resolve_text_preset_token("clean", "light")
    assert STYLE_PRESETS["kinetic_anime"]["caption_style"] == TEXT_STYLE_PRESETS["outline"]
    assert STYLE_PRESETS["vox_editorial"]["caption_style"] == resolve_text_preset_token("label_strip", "light")
    for theme in ("light", "dark"):
        custom = resolve_style_tokens(CompositionStyle(theme=theme))
        assert custom["caption_style"] == resolve_text_preset_token("clean", theme)
    for model in (InsertTextArgs, EditTextArgs):
        fields = model.model_json_schema()["properties"]
        assert fields["preset_id"]["anyOf"][0]["enum"] == ids
        assert all(f"'{key}'" in fields["preset_id"]["description"] for key in ids)
        assert fields["karaoke"]["default"] is None
        for prop in ("shadows", "strokes"):
            assert fields[prop]["anyOf"][0]["minItems"] == 0
    with pytest.raises(ValidationError):
        InsertTextArgs(text="Hi", preset_id="unknown")
    with pytest.raises(ValueError, match="unsupported text preset"):
        resolve_text_preset_token("unknown")


def _insert(*, canvas="#000000", style=None, **fields):
    content = CompositionContent(settings=VersionSettings(width=1920, height=1080, background=canvas, style=style))
    ops, _ = insert_text_ops(content, text="One more take", start=0, end=180000,
                             clip_id="caption", object_id="ink", role="caption", **fields)
    return apply_ops(content, ops, {})


def test_clean_layers_default_to_the_canvas_and_reset_on_preset_change():
    dark = _insert().timeline.tracks[0].clips[0].object
    assert dark.style.color == "#F8FAFC"
    assert dark.strokes[0].model_dump() == {"color": "#000000", "width": 0.6, "opacity": 0.3}
    assert dark.shadows[0].model_dump(mode="json") == {
        "color": "#000000", "offset": [0, 2], "blur": 8, "opacity": 0.45,
    }
    light = _insert(canvas="#FFFFFF", preset_id="outline")
    outlined = light.timeline.tracks[0].clips[0].object
    assert outlined.style.color == "#FFFFFF" and outlined.strokes[0].width == 3
    updated, _ = edit_text(light, scope="clip", clip_id="caption", preset_id="clean")
    ink = updated.timeline.tracks[0].clips[0].object
    assert ink == _insert(canvas="#FFFFFF").timeline.tracks[0].clips[0].object
    assert ink.style.color == "#18181B" and ink.strokes is ink.shadows is None
    assert not {"strokes", "shadows"} & ink.model_dump(mode="json").keys()


def test_actual_canvas_controls_custom_captions_and_preserves_readable_outlines():
    custom = CompositionStyle(theme="dark", canvas_bg="#FFFFFF")
    clean = _insert(style=custom).timeline.tracks[0].clips[0].object
    assert clean.style.color == "#18181B" and clean.strokes is clean.shadows is None
    glass = _insert(style=custom, preset_id="glass").timeline.tracks[0].clips[0].object
    assert glass.style.background == "#FFFFFF"
    outlined = _insert(preset_id="outline")
    ops, _ = composition_style_ops(outlined, preset_id="swiss_paper")
    changed = apply_ops(outlined, ops, {})
    assert changed.timeline.tracks == outlined.timeline.tracks


def test_yellow_on_yellow_can_be_recolored_without_losing_the_active_word():
    content = _insert(preset_id="yellow_pop", karaoke=True)
    edited, _ = edit_text(content, scope="clip", clip_id="caption", karaoke=True, highlight_color="#FF0033")
    colors = [a for a in edited.timeline.tracks[0].clips[0].animations if a.property == "text.color"]
    assert [[key.value for key in a.keyframes] for a in colors] == [
        ["#FF0033", "#FACC15"],
        ["#FACC15", "#FF0033", "#FACC15"],
        ["#FACC15", "#FF0033", "#FACC15"],
    ]


def test_explicit_layers_win_and_dark_ink_drops_only_implicit_dark_shadows():
    shadow = {"color": "#000000", "offset": [-2, 1], "blur": 8, "opacity": 0.3}
    halo = {**shadow, "color": "#F8FAFC"}
    dark = _insert(color="#222222").timeline.tracks[0].clips[0].object
    assert dark.shadows is None
    explicit = _insert(color="#222222", treatment={"shadows": [shadow], "strokes": []})
    painted = explicit.timeline.tracks[0].clips[0].object
    assert painted.shadows[0].model_dump(mode="json") == shadow and painted.strokes is None

    content = _insert(preset_id="glass", treatment={"shadows": [shadow, halo]})
    def edit(**fields):
        updated, _ = edit_text(content, scope="clip", clip_id="caption", **fields)
        return updated.timeline.tracks[0].clips[0].object

    assert edit(treatment={"shadows": []}).shadows is None
    assert edit(color="#141413").shadows[0].model_dump(mode="json") == halo
    assert len(edit(color="#BDBDBD").shadows) == 2
    assert edit(color="#18181B", treatment={"shadows": [shadow]}).shadows[0].color == "#000000"
    assert edit(color="#18181B", preset_id="outline").shadows[0].opacity == 0.35
    cleared = edit(preset_id="outline", treatment={"strokes": [], "shadows": []})
    assert cleared.shadows is cleared.strokes is None


@pytest.mark.parametrize("preset_id", [*TEXT_STYLE_PRESETS, None])
def test_karaoke_is_independent_of_appearance_and_preserves_measured_edges(preset_id):
    fields = {"preset_id": preset_id} if preset_id else {"color": "#10B981", "weight": 900}
    content = _insert(**fields, karaoke=True, highlight_color="#55aaff",
                      word_timings=[(0, 0.2), (0.3, 0.9), (1.25, 2)])
    clip = content.timeline.tracks[0].clips[0]
    colors = [a for a in clip.animations if a.property == "text.color"]
    assert colors[1].keyframes[1].at == 27000
    assert colors[1].keyframes[1].value == "#55AAFF"
    switched, _ = edit_text(content, scope="clip", clip_id="caption", preset_id="glass")
    recolored = [a for a in switched.timeline.tracks[0].clips[0].animations if a.property == "text.color"]
    assert recolored[1].keyframes[1] == colors[1].keyframes[1]
    assert recolored[1].keyframes[0].value == "#F8FAFC"
    silent, _ = edit_text(content, scope="clip", clip_id="caption", karaoke=False)
    assert silent.timeline.tracks[0].clips[0].object == clip.object
    assert silent.timeline.tracks[0].clips[0].animations == []
    enabled, _ = edit_text(silent, scope="clip", clip_id="caption", karaoke=True)
    active = enabled.timeline.tracks[0].clips[0]
    assert active.object == clip.object
    assert active.animations[0].keyframes[0].value == "#FACC15"


def test_default_text_style_round_trip_and_zod_validation():
    default_style = TextStyle(
        font_size=42,
        color="#FFFFFF",
        background=None,
        weight=600,
        align="center",
        line_height=1.3,
    )
    dumped = default_style.model_dump(mode="json")
    for omitted_key in (
        "background_mode",
        "background_opacity",
        "background_padding",
        "background_radius",
        "border",
        "text_transform",
        "secondary_line_scale",
        "secondary_line_opacity",
    ):
        assert omitted_key not in dumped

    content = CompositionContent(
        settings=VersionSettings(width=1920, height=1080, background="#000000"),
        timeline=Timeline(
            tracks=[
                Track(
                    track_id="trk_cap",
                    kind="visual",
                    role="caption",
                    order=0,
                    clips=[
                        Clip(
                            clip_id="clp_caption",
                            range=TimeRange(start=0, end=180000),
                            object=TextObject(
                                kind="text",
                                object_id="obj_caption",
                                text="Default caption style",
                                layout=LayoutBox(x=160, y=900, width=1600, height=120),
                                style=default_style,
                            ),
                        )
                    ],
                )
            ]
        ),
    )
    digest_before = content_digest_of(content)
    reloaded = CompositionContent.model_validate(content.model_dump(mode="json"))
    assert content_digest_of(reloaded) == digest_before

    spec = compile_video_spec(
        content,
        {},
        composition_id=uuid4(),
        version_id=uuid4(),
        content_digest=digest_before,
    )
    compiled_style = spec["tracks"][0]["clips"][0]["object"]["style"]
    assert "background_mode" not in compiled_style

    zod_script = """
import { readFileSync } from "node:fs";
import { videoSpecSchema } from "./src/schema.ts";
const { spec } = JSON.parse(readFileSync(0, "utf8"));
const parsed = videoSpecSchema.parse(spec);
const st = parsed.tracks[0].clips[0].object.style;
process.stdout.write(JSON.stringify({
  background_mode: st.background_mode,
  background_opacity: st.background_opacity,
  background_padding: st.background_padding,
  background_radius: st.background_radius,
  border: st.border,
  text_transform: st.text_transform,
  secondary_line_scale: st.secondary_line_scale,
  secondary_line_opacity: st.secondary_line_opacity,
}));
"""
    parsed = _node_eval_ts(zod_script, {"spec": spec})
    assert parsed == {
        "background_mode": "box",
        "background_opacity": 1,
        "background_padding": [0, 0],
        "background_radius": 0,
        "border": None,
        "text_transform": "none",
        "secondary_line_scale": 1,
        "secondary_line_opacity": 1,
    }


def test_catalog_prompt_index_exposes_six_text_presets_and_bundled_fonts():
    import hashlib
    from pathlib import Path
    from app.editing.fonts import DISPLAY_FONTS, TOP_FONTS_CATALOG, font_file_for_id

    index = catalog_prompt_index()
    ids = [item["id"] for item in index["text_style_presets"]]
    assert len(ids) == 6
    assert ids == list(TEXT_STYLE_PRESETS.keys())
    for item in index["text_style_presets"]:
        assert item["name"]
        assert item["use_for"]
        assert item["visual_signature"]

    assert len(TOP_FONTS_CATALOG) == 11
    fonts_dir = Path(__file__).resolve().parents[2] / "assets" / "fonts"
    for entry in TOP_FONTS_CATALOG:
        filename, _ = font_file_for_id(entry["id"])
        font_path = fonts_dir / filename
        assert font_path.is_file(), f"Missing bundled font binary: {filename}"
        if entry["id"] in DISPLAY_FONTS:
            assert hashlib.sha256(font_path.read_bytes()).hexdigest() == DISPLAY_FONTS[entry["id"]]["digest"]


def test_pinned_font_resources_include_requested_faces_and_emoji():
    from app.editing.fonts import FONT_FAMILY, FONT_ID, font_ref_for_id, font_resources

    digest = font_ref_for_id(FONT_ID)["digest"]
    requested = font_resources(FONT_ID, digest, {500, 800, 900})
    assert {f["weight"] for f in requested if f["family"] == FONT_FAMILY} == {400, 700, 900}
    emoji, = (f for f in requested if f["family"] == "Noto Emoji")
    assert "U+1F000-1FAFF" in emoji["unicode_range"]
    assert all(f["font_set_digest"] == digest for f in requested)
    with pytest.raises(ValueError, match="unsupported font resource"):
        font_resources(FONT_ID, "0" * 64, {400})


def test_presets_preserve_independent_fonts_and_explicit_background_controls():
    def _make_content(style: CompositionStyle | None) -> CompositionContent:
        bg = resolve_style_tokens(style)["canvas_bg"] if style else "#0A0F16"
        return CompositionContent(
            settings=VersionSettings(width=1920, height=1080, background=bg, style=style),
            timeline=Timeline(tracks=[Track(track_id="trk_main", kind="visual", role="main", order=0, clips=[])]),
        )

    # An explicit font selection survives style edits.
    base = _make_content(CompositionStyle(preset_id="swiss_paper"))
    ops, _ = insert_text_ops(
        base,
        text="双语字幕清晰可读\nCrisp bilingual captions",
        start=0,
        end=180000,
        clip_id="clp_bi",
        object_id="obj_bi",
        role="caption",
        preset_id="glass",
        font_id="smiley-sans",
    )
    updated = apply_ops(base, ops, {})
    st = next(c for t in updated.timeline.tracks for c in t.clips if c.clip_id == "clp_bi").object.style
    assert st.color == "#141418"
    assert st.background == "#FFFFFF"
    assert st.background_mode == "pill"
    assert st.background_opacity == 0.80
    assert st.background_radius == 999
    assert st.border.color == "#D4D4D8"
    assert st.secondary_line_scale == 0.76
    assert st.font.font_id == "smiley-sans"

    # Switching style preset preserves the independently chosen font_id!
    re_styled, _ = edit_text(updated, scope="clip", clip_id="clp_bi", preset_id="clean")
    st2 = next(c for t in re_styled.timeline.tracks for c in t.clips if c.clip_id == "clp_bi").object.style
    assert st2.background is None
    assert st2.color == "#18181B"
    assert st2.font.font_id == "smiley-sans"

    # Explicit font_id edit updates font without disturbing style
    re_font, _ = edit_text(re_styled, scope="clip", clip_id="clp_bi", font_id="lxgw-wenkai")
    st3 = next(c for t in re_font.timeline.tracks for c in t.clips if c.clip_id == "clp_bi").object.style
    assert st3.font.font_id == "lxgw-wenkai"
    assert st3.color == "#18181B"

    # 2. Guardrail: setting background on a box clip auto-upgrades to tight pill
    base_dark = _make_content(CompositionStyle(preset_id="institutional_dark"))
    ins_ops, _ = insert_text_ops(
        base_dark,
        text="Clean caption with auto-upgraded pill",
        start=0,
        end=180000,
        clip_id="clp_guard_ins",
        object_id="obj_guard_ins",
        role="caption",
        preset_id="clean",
        background="#000000",
    )
    ins_updated = apply_ops(base_dark, ins_ops, {})
    ins_style = next(c for t in ins_updated.timeline.tracks for c in t.clips if c.clip_id == "clp_guard_ins").object.style
    assert ins_style.background == "#000000"
    assert ins_style.background_mode == "pill"
    assert ins_style.background_padding == (20.0, 10.0)
    assert ins_style.background_radius == 10.0
    assert ins_style.background_opacity == 0.78

    # Explicit background_mode='box' is still respected on single-clip edits
    edited_box, _ = edit_text(
        ins_updated, scope="clip", clip_id="clp_guard_ins", background="#111318", background_mode="box"
    )
    box_style = next(c for t in edited_box.timeline.tracks for c in t.clips if c.clip_id == "clp_guard_ins").object.style
    assert box_style.background_mode == "box"

    box_ops, _ = insert_text_ops(base_dark, text="Handwritten box", start=0, end=180000,
                                 clip_id="box", object_id="ink", role="title", font_id="caveat",
                                 preset_id="clean", background="#FFFFFF", background_mode="box")
    explicit = next(op.clip.object for op in box_ops if op.op == "add_clip")
    assert explicit.style.background_padding == (18.0, 10.0)
    assert explicit.style.font.font_id == "caveat"
