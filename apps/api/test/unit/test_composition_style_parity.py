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
def test_python_and_ts_style_tokens_and_contrast_algorithm_zero_drift():
    cases = [
        {},
        {"theme": "dark"},
        {"theme": "light"},
        {"theme": "dark", "accent_color": "#2563EB"},
        {"theme": "light", "accent_color": "#0D9488"},
        {"accent_color": "#facc15"},
        {"accent_color": "#00FF00"},
        {"accent_color": "#1E3A8A"},
        {"canvas_bg": "#F8FAFC", "accent_color": "#0EA5A4"},
        {"canvas_bg": "#0B1220", "accent_color": "#38BDF8"},
    ]

    py_results = [
        resolve_style_tokens(CompositionStyle.model_validate(case))
        for case in cases
    ]

    ts_script = """
import { readFileSync } from "node:fs";
import { resolveStyleTokens } from "./src/styles.ts";
const { cases } = JSON.parse(readFileSync(0, "utf8"));
const results = cases.map((c) => resolveStyleTokens(c));
process.stdout.write(JSON.stringify({ results }));
"""
    ts_out = _node_eval_ts(ts_script, {"cases": cases})

    assert ts_out["results"] == py_results

    for case, tokens in zip(cases, py_results):
        min_fill_ratio = 4.2 if case.get("accent_color") else 3.5
        assert contrast_ratio(tokens["accent"], tokens["accent_ink"]) >= min_fill_ratio
        assert contrast_ratio(tokens["accent_text"], tokens["canvas_bg"]) >= 4.5
        assert contrast_ratio(tokens["accent_text"], tokens["surface_bg"]) >= 4.5
        assert contrast_ratio(tokens["ink"], tokens["canvas_bg"]) >= 7.0
        assert contrast_ratio(tokens["ink"], tokens["surface_bg"]) >= 7.0


@pytest.mark.parity
def test_custom_palettes_match_schema_and_wcag_on_both_surfaces():
    cases = [{}, {"theme": "light"}, {"theme": "dark"}] + [
        {"canvas_bg": canvas, "accent_color": accent, "theme": theme}
        for canvas in ["#000000", "#747474", "#757575", "#777777", "#F2FFFE", "#f040a0"]
        for accent in ["#777777", canvas, "#11Fe30"]
        for theme in ("light", "dark")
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
        assert contrast_ratio(tokens["accent"], tokens["accent_ink"]) >= 4.5
        for background in [tokens["canvas_bg"], tokens["surface_bg"]]:
            for ink in [tokens["ink"], tokens["secondary_ink"], tokens["accent_text"], tokens["caption_style"]["color"]]:
                assert contrast_ratio(ink, background) >= 4.5




def test_catalog_prompt_index_omits_legacy_style_presets():
    index = catalog_prompt_index()
    assert "style_presets" not in index



