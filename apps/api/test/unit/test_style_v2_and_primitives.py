import json
import math
import subprocess
from pathlib import Path

import pytest
from pydantic import ValidationError

from app.editing.primitives import (
    BentoLayoutPrimitive,
    CameraTraversePrimitive,
    MaskPrimitive,
    MatchCutPrimitive,
    MirrorTilePrimitive,
    MotionBlurPrimitive,
    ParticleTransitionPrimitive,
    TypographyPrimitive,
)
from app.editing.style_v2 import StyleGuideV2, upgrade_legacy_composition_style
from app.editing.styles import STYLE_PRESETS, CompositionStyle, resolve_style_tokens

PACKAGE = Path(__file__).resolve().parents[4] / "packages" / "motion-math"
SOURCE = "M 0 0 H 20 V 12 H 0 Z"
TARGET = "M 3 1 H 23 V 13 H 3 Z"
TYPOGRAPHY = {
    "position_px": [[-3, 0], [8, 100]],
    "wght": [300, 700],
    "letter_spacing_px": [-2, 4],
    "line_height": [1.2, 1.5],
    "reveal": [0, 1],
    "stroke_length_px": 72,
    "word_windows": [{"start_s": 0.0, "end_s": 0.2}, {"start_s": 0.2, "end_s": 0.9}],
}
MIRROR = {
    "canvas": [1920, 1080],
    "translation_px": [0, 0],
    "rotation_deg": 0,
    "scale": [1, 1],
    "expansion": 1,
}
PARTICLE = {
    "kind": "particle_transition",
    "from_path": SOURCE,
    "to_path": TARGET,
    "count": 8,
    "seed": 97,
    "turns": 1.5,
    "spread": 20,
    "depth": 15,
    "radius": 1.25,
    "focus_z": -0.5,
    "aperture": 0.05,
}


@pytest.mark.parametrize("preset", STYLE_PRESETS)
def test_lossless_upgrade_reads_all_legacy_overrides(preset):
    raw = {
        "preset_id": preset,
        "canvas_bg": "#0f1829",
        "accent_color": "#9cadbf",
        "theme": "light",
        "backdrop_style": "clean",
    }
    legacy = CompositionStyle.model_validate(raw)
    tokens = resolve_style_tokens(legacy)
    guide = upgrade_legacy_composition_style(legacy)
    assert guide == upgrade_legacy_composition_style(raw)
    assert guide.theme == tokens["theme"]
    assert guide.palette == {
        role: tokens[role]
        for role in (
            "canvas_bg",
            "surface_bg",
            "ink",
            "secondary_ink",
            "line_color",
            "accent",
            "accent_secondary",
            "accent_ink",
            "accent_text",
        )
    }
    assert guide.texture == "clean"
    assert guide.mode == "custom"
    assert guide.legacy_source.model_dump() == raw
    assert guide.legacy_source is not legacy
    assert StyleGuideV2.model_validate_json(guide.model_dump_json()) == guide
    assert "preset_id" not in guide.model_dump()
    assert "default_transition" not in guide.model_dump()


def test_auto_and_reference_guidance_serialize_independently_of_composition():
    assert StyleGuideV2().mode == "auto"
    assert upgrade_legacy_composition_style(None) == StyleGuideV2()
    assert "preset_id" not in json.dumps(StyleGuideV2.model_json_schema())
    reference_id = "37d00118-a51c-4081-ab14-bb23233450b1"
    raw = {
        "mode": "custom",
        "palette": {"ink": "#ab1204"},
        "theme": "light",
        "font_families": ["Editorial"],
        "axis_ranges": {"wdth": {"minimum": 80, "maximum": 110}},
        "image_medium": "ink on paper",
        "lighting": "soft side light",
        "texture": "linen",
        "motion_curve": {"x1": 0.2, "y1": -0.1, "x2": 0.7, "y2": 1.2},
        "reference_asset_ids": [reference_id],
    }
    assert StyleGuideV2.model_validate(raw).model_dump(mode="json") == raw


@pytest.mark.parametrize(
    ("model", "wire"),
    [
        (StyleGuideV2, {"mode": "preset"}),
        (StyleGuideV2, {"preset_id": "kinetic_anime"}),
        (StyleGuideV2, {"default_transition": "wipe"}),
        (StyleGuideV2, {"palette": {"ink": "#XYZ123"}}),
        (StyleGuideV2, {"reference_asset_ids": ["typo"]}),
        (StyleGuideV2, {"axis_ranges": {"wdth": {"minimum": 59, "maximum": 58}}}),
        (StyleGuideV2, {"motion_curve": {"x1": 2, "y1": 0, "x2": 1, "y2": 1}}),
        (TypographyPrimitive, {**TYPOGRAPHY, "wght": [True, 400]}),
        (TypographyPrimitive, {**TYPOGRAPHY, "word_windows": [{"start_s": 0.2, "end_s": 0.2}]}),
        (TypographyPrimitive, {**TYPOGRAPHY, "will_change": "transform"}),
        (MaskPrimitive, {"kind": "iris_circle", "center": [1.1, 0], "canvas": [100, 100]}),
        (MaskPrimitive, {"kind": "stepped_blinds", "canvas": [10, 10], "bands": 0, "stagger": 0}),
        (MaskPrimitive, {"kind": "svg_path_mask", "from_path": "<svg/>", "to_path": TARGET}),
        (MirrorTilePrimitive, {**MIRROR, "scale": [1, 0]}),
        (
            MotionBlurPrimitive,
            {
                "kind": "directional",
                "samples": 8,
                "shutter_angle_deg": 180,
                "angle_deg": 30,
                "velocity_px": [1, 4],
                "speed_px": 2,
            },
        ),
        (
            MotionBlurPrimitive,
            {"kind": "radial", "samples": 3, "center_px": [0, 0], "strength": -1},
        ),
        (ParticleTransitionPrimitive, {**PARTICLE, "seed": -1}),
        (ParticleTransitionPrimitive, {**PARTICLE, "aperture": "2"}),
        (MatchCutPrimitive, {"from_origin": [0, 0], "to_origin": [math.inf, 2]}),
        (CameraTraversePrimitive, {"axis": [0, 0, 0], "from_distance": 0, "to_distance": 5}),
        (BentoLayoutPrimitive, {"from_rects": [[0, 0, 5, 6]], "to_rects": []}),
        (BentoLayoutPrimitive, {"from_rects": [[0, 0, 0, 6]], "to_rects": [[0, 0, 5, 6]]}),
        (BentoLayoutPrimitive, {"from_rects": [[2**53 - 1, 0, 1, 1]], "to_rects": [[0, 0, 1, 1]]}),
    ],
)
def test_fail_closed_boundary(model, wire):
    with pytest.raises(ValidationError):
        model.model_validate(wire)


@pytest.mark.parametrize(
    "wire",
    [
        {"kind": "iris_circle", "canvas": [640, 320], "center": [0.5, 0.5]},
        {"kind": "diagonal_wipe", "canvas": [640, 320], "angle_deg": -32},
        {"kind": "stepped_blinds", "canvas": [640, 320], "bands": 8, "stagger": 0.3},
        {"kind": "inset_pill", "canvas": [640, 320], "radius_px": 48},
        {"kind": "svg_path_mask", "from_path": SOURCE, "to_path": TARGET},
    ],
)
def test_all_mask_inputs_round_trip(wire):
    assert MaskPrimitive.model_validate(wire).model_dump(mode="json") == wire


@pytest.mark.parametrize(
    "broken",
    [
        "M0 0L",
        "M0 0 A1 1 0 2 9 0 0",
        "M12z",
        "M0 0z 1 2",
        "M0 0L2,",
        "M0 0a-3 4 5 00 2 3",
        "M1e999 0L1 2",
        "M0 0 C1 2 3 4 5",
    ],
)
def test_svg_wire_rejects_incomplete_arguments_and_invalid_flags(broken):
    with pytest.raises(ValidationError):
        ParticleTransitionPrimitive.model_validate({**PARTICLE, "from_path": broken})


def test_svg_wire_allows_implicit_groups_compact_flags_and_original_spelling():
    path = "  m.1.2 5-4 a3 4 0 011.2-.4 2 4 0 10-3 6 T1e2 3. H4V8z  "
    assert (
        ParticleTransitionPrimitive.model_validate({**PARTICLE, "from_path": path}).from_path
        == path
    )


@pytest.mark.parity
def test_node_consumes_validated_wire_and_matches_independent_python_geometry(capsys):
    progress = 0.375
    point = [13.25, -7.5]
    guide = StyleGuideV2(motion_curve={"x1": 0.2, "y1": -0.1, "x2": 0.85, "y2": 1.3})
    curve = guide.motion_curve
    t = 0.42

    def bezier_value(a, b):
        return 3 * (1 - t) ** 2 * t * a + 3 * (1 - t) * t**2 * b + t**3

    inputs = {
        "directional": MotionBlurPrimitive.model_validate(
            {
                "kind": "directional",
                "samples": 5,
                "shutter_angle_deg": 180,
                "angle_deg": 27,
                "speed_px": 5,
            }
        ),
        "radial": MotionBlurPrimitive.model_validate(
            {
                "kind": "radial",
                "samples": 4,
                "center_px": [-4, 2],
                "strength": 0.45,
            }
        ),
        "mirror": MirrorTilePrimitive.model_validate(MIRROR),
        "camera": CameraTraversePrimitive(axis=[2, -1, 3], from_distance=-3, to_distance=17),
        "bento": BentoLayoutPrimitive(from_rects=[[-6, 7, 60, 25]], to_rects=[[19, 1, 77, 48]]),
        "match": MatchCutPrimitive(from_origin=[-3, 10], to_origin=[7, 80]),
        "type": TypographyPrimitive.model_validate(TYPOGRAPHY),
        "mask": MaskPrimitive.model_validate(
            {
                "kind": "svg_path_mask",
                "from_path": SOURCE,
                "to_path": TARGET,
            }
        ),
        "particle": ParticleTransitionPrimitive.model_validate(PARTICLE),
        "curve": curve,
    }
    wire = {name: obj.model_dump(mode="json") for name, obj in inputs.items()}
    ts = """
import {readFileSync} from "node:fs";
import * as m from "./src/index.ts";
const {w, p, point, x} = JSON.parse(readFileSync(0, "utf8"));
const title = m.typographyAt(0.2, p, w.type);
const particle = w.particle;
const a = m.sampleShapePoints(particle.from_path, particle.count, particle.seed);
const b = m.sampleShapePoints(particle.to_path, particle.count, particle.seed);
const endpoint = m.evaluateSpiralParticles(a, b, 1, particle);
const {x1,y1,x2,y2} = w.curve;
process.stdout.write(JSON.stringify({
  n: [m.speedGraph(x,x1,y1,x2,y2), ...m.motionBlurKernel(w.directional,point).offsets_px.flat(),
      ...m.motionBlurKernel(w.radial,point).offsets_px.flat(), ...m.cameraTraverseAt(p,w.camera),
      ...m.bentoLayoutAt(p,w.bento).flat(), ...m.matchCutAt(p,w.match).origin,
      ...m.mirrorTile(w.mirror).uv_matrix, title.left_px, title.top_px, title.wght,
      title.letter_spacing_px, title.line_height, title.stroke_dashoffset],
  words: title.active_words, clip: title.clip_path, mask: m.maskAt(1,w.mask),
  particleEndpoint: Array.from(endpoint.position), target: Array.from(b),
}));
"""
    result = subprocess.run(
        ["node", "--experimental-strip-types", "--input-type=module", "-e", ts],
        cwd=PACKAGE,
        input=json.dumps(
            {
                "w": wire,
                "p": progress,
                "point": point,
                "x": bezier_value(curve.x1, curve.x2),
            }
        ),
        capture_output=True,
        text=True,
    )
    assert result.returncode == 0, result.stderr
    actual = json.loads(result.stdout)
    assert actual["words"] == [1]
    assert actual["clip"] == "inset(0 62.5% 0 0)"
    assert actual["mask"] == TARGET
    assert len(actual["target"]) == 3 * PARTICLE["count"]
    assert actual["particleEndpoint"] == actual["target"]

    def lerp(a, b):
        return a + progress * (b - a)

    def rounded_edge(a, b):
        return math.floor(lerp(a, b) + 0.5)

    expected = [bezier_value(curve.y1, curve.y2)]
    theta = math.radians(27)
    for samples, dx, dy in [
        (5, 2.5 * math.cos(theta), 2.5 * math.sin(theta)),
        (4, (point[0] + 4) * 0.45, (point[1] - 2) * 0.45),
    ]:
        for i in range(samples):
            expected.extend([d * (i / (samples - 1) - 0.5) for d in (dx, dy)])
    travel = lerp(-3, 17)
    expected.extend([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0])
    expected.extend([-v * travel / math.sqrt(14) for v in [2, -1, 3]])
    left, top = rounded_edge(-6, 19), rounded_edge(7, 1)
    expected.extend(
        [
            1,
            left,
            top,
            rounded_edge(54, 96) - left,
            rounded_edge(32, 49) - top,
            lerp(-3, 7),
            lerp(10, 80),
            1 / 1920,
            0,
            0,
            1 / 1080,
            0,
            0,
            rounded_edge(-3, 8),
            rounded_edge(0, 100),
            lerp(300, 700),
            lerp(-2, 4),
            lerp(1.2, 1.5),
            72 * (1 - progress),
        ]
    )
    errors = [abs(a - b) for a, b in zip(actual["n"], expected, strict=True)]
    assert max(errors) < 1e-6
    with capsys.disabled():
        print(f"\nPy↔TS independent values={len(errors)} max_abs_error={max(errors):.12g}")
