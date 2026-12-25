"""Layer 0 pure contracts: 4 CompositionStyle presets, WCAG contrast, and Py<->TS parity."""

from __future__ import annotations
import pytest

import json


import subprocess


from pathlib import Path




from uuid import uuid4


import pytest




from app.editing.catalog import catalog_prompt_index


from app.editing.edits import apply_ops
from app.editing.revisions import composition_style_ops


def apply_composition_style(content, **kwargs):
    ops, summary = composition_style_ops(content, **kwargs)
    return apply_ops(content, ops, {}), summary


from app.editing.schemas import (
    AudioObject,
    Clip,
    ClipSource,
    CompositionContent,
    LayoutBox,
    SourceBinding,
    TimeRange,
    Timeline,
    Track,
    VersionSettings,
    speech_text_digest,
)


from app.editing.store import (
    content_digest_of,
)


from app.editing.styles import (
    STYLE_PRESETS,
    CompositionStyle,
    contrast_ratio,
    resolve_style_tokens,
)


from app.editing.video_spec import compile_video_spec








REPO_ROOT = Path(__file__).resolve().parents[4]


BOX = LayoutBox(x=0, y=0, width=1920, height=1080)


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
def test_python_and_ts_style_presets_and_contrast_algorithm_zero_drift():
    cases = [
        {"preset_id": "institutional_dark"},
        {"preset_id": "swiss_paper"},
        {"preset_id": "vox_editorial"},
        {"preset_id": "kinetic_anime"},
        {"preset_id": "institutional_dark", "backdrop_style": "studio_spotlight"},
        {"preset_id": "institutional_dark", "backdrop_style": "warm_obsidian"},
        {"preset_id": "swiss_paper", "backdrop_style": "editorial_studio"},
        # Custom accent colors including bright yellow, neon green, deep navy, royal blue
        {"preset_id": "vox_editorial", "accent_color": "#facc15"},
        {"preset_id": "swiss_paper", "accent_color": "#00FF00"},
        {"preset_id": "institutional_dark", "accent_color": "#1E3A8A"},
        {"preset_id": "kinetic_anime", "accent_color": "#FFE600"},
        {"preset_id": "vox_editorial", "theme": "dark", "accent_color": "#2563EB"},
        {"preset_id": "institutional_dark", "theme": "light", "backdrop_style": "architectural_grid"},
        {"preset_id": "swiss_paper", "backdrop_style": "clean", "accent_color": "#0D9488"},
        # Custom brand CSS canvas_bg overrides (light brand bg & dark brand bg)
        {"preset_id": "swiss_paper", "canvas_bg": "#F8FAFC", "accent_color": "#0EA5A4"},
        {"preset_id": "institutional_dark", "canvas_bg": "#F8FAFC", "accent_color": "#0EA5A4"},
        {"preset_id": "swiss_paper", "canvas_bg": "#0B1220", "accent_color": "#38BDF8"},
    ]

    py_results = [
        resolve_style_tokens(CompositionStyle.model_validate(case))
        for case in cases
    ]

    ts_script = """
import { readFileSync } from "node:fs";
import { STYLE_PRESETS, resolveStyleTokens } from "./src/styles.ts";
const { cases } = JSON.parse(readFileSync(0, "utf8"));
const results = cases.map((c) => resolveStyleTokens(c));
process.stdout.write(JSON.stringify({ presets: STYLE_PRESETS, results }));
"""
    ts_out = _node_eval_ts(ts_script, {"cases": cases})

    assert ts_out["presets"] == STYLE_PRESETS
    assert ts_out["results"] == py_results

    # Verify WCAG contrast guardrails across every resolved style token set
    for case, tokens in zip(cases, py_results):
        min_fill_ratio = 4.2 if case.get("accent_color") else 3.5
        assert contrast_ratio(tokens["accent"], tokens["accent_ink"]) >= min_fill_ratio
        assert contrast_ratio(tokens["accent_text"], tokens["canvas_bg"]) >= 4.5
        assert contrast_ratio(tokens["accent_text"], tokens["surface_bg"]) >= 4.5
        assert contrast_ratio(tokens["ink"], tokens["canvas_bg"]) >= 7.0
        assert contrast_ratio(tokens["ink"], tokens["surface_bg"]) >= 7.0
    assert contrast_ratio(STYLE_PRESETS["vox_editorial"]["accent"], STYLE_PRESETS["vox_editorial"]["accent_ink"]) >= 12.0
    assert contrast_ratio(STYLE_PRESETS["institutional_dark"]["accent"], STYLE_PRESETS["institutional_dark"]["accent_ink"]) >= 7.0

    # Verify preset-level accent_ink & caption background laws
    assert STYLE_PRESETS["institutional_dark"]["caption_style"]["background"] is None
    assert STYLE_PRESETS["swiss_paper"]["caption_style"]["background"] is None
    assert STYLE_PRESETS["swiss_paper"]["caption_style"]["shadows"] == []
    assert STYLE_PRESETS["kinetic_anime"]["caption_style"]["background"] is None
    assert STYLE_PRESETS["vox_editorial"]["caption_style"]["background"] == "#FEF08A"
    assert STYLE_PRESETS["vox_editorial"]["caption_style"]["color"] == "#141413"


@pytest.mark.parity
def test_custom_palettes_match_schema_and_wcag_on_both_surfaces():
    cases = [{}, {"theme": "light"}, {"preset_id": "custom"}] + [
        {"preset_id": "custom", "canvas_bg": canvas, "accent_color": accent,
         "theme": theme, "backdrop_style": backdrop}
        for canvas in ["#000000", "#747474", "#757575", "#777777", "#F2FFFE", "#f040a0"]
        for accent in ["#777777", canvas, "#11Fe30"]
        for theme, backdrop in [("light", "architectural_grid"), ("dark", "clean")]
    ]
    results = _node_eval_ts("""
import { readFileSync } from "node:fs";
import { videoStyleSchema } from "./src/schema.ts";
import { resolveStyleTokens } from "./src/styles.ts";
const cases = JSON.parse(readFileSync(0, "utf8"));
process.stdout.write(JSON.stringify(cases.map(input => videoStyleSchema.parse(resolveStyleTokens(input)))));
""", cases)
    for case, ts_tokens in zip(cases, results, strict=True):
        tokens = resolve_style_tokens(CompositionStyle.model_validate(case))
        assert tokens == ts_tokens
        assert tokens["preset_id"] == "custom"
        assert tokens["backdrop_style"] == case.get("backdrop_style", "clean")
        assert contrast_ratio(tokens["accent"], tokens["accent_ink"]) >= 4.5
        for background in [tokens["canvas_bg"], tokens["surface_bg"]]:
            for ink in [tokens["ink"], tokens["secondary_ink"], tokens["accent_text"], tokens["caption_style"]["color"]]:
                assert contrast_ratio(ink, background) >= 4.5




def test_catalog_prompt_index_omits_legacy_style_presets():
    index = catalog_prompt_index()
    assert "style_presets" not in index



