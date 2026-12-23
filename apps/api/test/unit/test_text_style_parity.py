"""Subtitle style presets, dark/light auto-adaptation, and Python/TS contract parity."""
from __future__ import annotations

import json
import subprocess
from pathlib import Path
from typing import get_args

import pytest
from pydantic import ValidationError

from app.chat.editor import SetSubtitlesArgs
from app.editing.edits import apply_ops
from app.editing.revisions import composition_style_ops, resolve_subtitle_style, set_subtitles_ops
from app.editing.schemas import CompositionContent, SubtitleCue, VersionSettings
from app.editing.styles import STYLE_PRESETS, CompositionStyle, resolve_style_tokens
from app.editing.text_presets import (
    TEXT_STYLE_PRESETS,
    TextStylePresetId,
    resolve_text_preset_token,
)

REPO_ROOT = Path(__file__).resolve().parents[4]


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

    # dark.glass uses box (rounded frosted rectangle), decoupled from pill.
    assert TEXT_STYLE_PRESETS["glass"]["background_mode"] == "box"
    assert TEXT_STYLE_PRESETS["glass"]["background_opacity"] == 0.7

    assert STYLE_PRESETS["institutional_dark"]["caption_style"] == TEXT_STYLE_PRESETS["clean"]
    assert STYLE_PRESETS["swiss_paper"]["caption_style"] == resolve_text_preset_token("clean", "light")
    assert STYLE_PRESETS["kinetic_anime"]["caption_style"] == TEXT_STYLE_PRESETS["outline"]
    assert STYLE_PRESETS["vox_editorial"]["caption_style"] == resolve_text_preset_token("label_strip", "light")
    for theme in ("light", "dark"):
        custom = resolve_style_tokens(CompositionStyle(theme=theme))
        assert custom["caption_style"] == resolve_text_preset_token("clean", theme)

    fields = SetSubtitlesArgs.model_json_schema()["properties"]
    assert fields["preset_id"]["anyOf"][0]["enum"] == ids
    assert all(f"'{key}'" in fields["preset_id"]["description"] for key in ids)
    assert fields["karaoke"]["default"] is None
    with pytest.raises(ValidationError):
        SetSubtitlesArgs(preset_id="unknown")
    with pytest.raises(ValueError, match="unsupported text preset"):
        resolve_text_preset_token("unknown")


def test_resolve_subtitle_style_adapts_to_canvas_brightness_and_composition_style():
    dark_settings = VersionSettings(width=1080, height=1920, background="#0B0F17")
    dark_clean = resolve_subtitle_style(dark_settings, preset_id="clean")
    assert dark_clean.color == "#F8FAFC"
    assert dark_clean.font_size == 52  # portrait default

    light_settings = VersionSettings(width=1920, height=1080, background="#FFFFFF")
    light_clean = resolve_subtitle_style(light_settings, preset_id="clean")
    assert light_clean.color == "#18181B"
    assert light_clean.font_size == 40  # landscape default

    # Switching from dark canvas to swiss_paper updates timeline.subtitles style cleanly.
    content = CompositionContent(settings=dark_settings)
    ops, _ = set_subtitles_ops(
        content,
        cues=[SubtitleCue(cue_id="sub_001", start_s=0.0, end_s=2.0, text="Hello world")],
        preset_id="clean",
    )
    content = apply_ops(content, ops, {})
    assert content.timeline.subtitles is not None
    assert content.timeline.subtitles.style.color == "#F8FAFC"

    style_ops, _ = composition_style_ops(content, preset_id="swiss_paper")
    updated = apply_ops(content, style_ops, {})
    assert updated.timeline.subtitles is not None
    assert updated.timeline.subtitles.style.color == "#18181B"
