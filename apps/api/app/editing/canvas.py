"""Canvas coordinates accepted by editing tools, resolved once before storage."""

import math
import re
from collections.abc import Sequence
from typing import Annotated

from pydantic import AfterValidator, BaseModel, ConfigDict, WithJsonSchema, field_validator

from app.editing.schemas import CornerPin, LayoutBox

CanvasCoord = float | str


def _validate_corner_coord(value: float | str) -> float | str:
    if isinstance(value, bool):
        raise ValueError(
            "corner_pin coordinates must be normalized floats in [-1, 2], '25%', or '320px'."
        )
    if isinstance(value, str):
        stripped = value.strip()
        if not re.fullmatch(r"-?\d+(?:\.\d+)?(?:px|%)", stripped):
            raise ValueError(
                "Use normalized canvas floats in [-1, 2], explicit percentages ('25%'), "
                "or canvas pixels ('320px')."
            )
        return stripped
    val = float(value)
    if not math.isfinite(val):
        raise ValueError("corner_pin coordinates must be finite.")
    if not (-1.0 <= val <= 2.0):
        raise ValueError(
            "Bare numeric corner_pin coordinates are normalized canvas fractions in [-1, 2] "
            "(e.g. 0.25); append 'px' for canvas pixels (e.g. '320px') or '%' for percentages."
        )
    return val


CornerCoord = Annotated[float | str, AfterValidator(_validate_corner_coord)]
CornerPointArg = tuple[CornerCoord, CornerCoord]
CornerPinArg = Annotated[
    tuple[CornerPointArg, CornerPointArg, CornerPointArg, CornerPointArg],
    WithJsonSchema({
        "type": "array",
        "minItems": 4,
        "maxItems": 4,
        "items": {
            "type": "array",
            "minItems": 2,
            "maxItems": 2,
            "items": {"anyOf": [{"type": "number"}, {"type": "string"}]},
        },
    }),
]


class CanvasBoxArg(BaseModel):
    """Canvas pixels (120 or '120px') or explicit percentages ('40%') of each canvas axis."""

    model_config = ConfigDict(extra="forbid", strict=True, allow_inf_nan=False)
    x: CanvasCoord
    y: CanvasCoord
    width: CanvasCoord
    height: CanvasCoord

    @field_validator("x", "y", "width", "height")
    @classmethod
    def validate_unit(cls, value: CanvasCoord) -> CanvasCoord:
        if isinstance(value, str):
            value = value.strip()
            if not re.fullmatch(r"-?\d+(?:\.\d+)?(?:px|%)?", value):
                raise ValueError(
                    "Use canvas pixels (120 or '120px') or an explicit percentage ('40%')."
                )
        return value


def _pixels(value: CanvasCoord, axis: int) -> float:
    if not isinstance(value, str):
        return value
    if value.endswith("%"):
        pixels = float(value[:-1]) * axis / 100
    elif value.endswith("px"):
        pixels = float(value[:-2])
    else:
        pixels = float(value)
    if not math.isfinite(pixels):
        raise ValueError("Canvas coordinates must resolve to finite pixels.")
    return pixels


def _corner_norm(value: float | str, axis: int) -> float:
    checked = _validate_corner_coord(value)
    if isinstance(checked, str):
        norm = float(checked[:-1]) / 100.0 if checked.endswith("%") else float(checked[:-2]) / axis
    else:
        norm = float(checked)
    if not math.isfinite(norm) or not (-1.0 <= norm <= 2.0):
        raise ValueError("corner_pin points must stay in [-1, 2] normalized canvas coordinates")
    return norm


def resolve_corner_pin(
    pin: Sequence[Sequence[float | str]],
    canvas_width: int,
    canvas_height: int,
) -> CornerPin:
    """Resolve 4 [x, y] corner points (normalized [-1, 2], '25%', or '320px') to CornerPin."""
    if len(pin) != 4:
        raise ValueError(
            "corner_pin requires exactly 4 [x, y] points: "
            "[top_left, top_right, bottom_right, bottom_left]."
        )
    points = []
    for pt in pin:
        if len(pt) != 2:
            raise ValueError("Each corner_pin point must have exactly 2 coordinates [x, y].")
        points.append((_corner_norm(pt[0], canvas_width), _corner_norm(pt[1], canvas_height)))
    return (points[0], points[1], points[2], points[3])


def resolve_canvas_box(
    box: CanvasBoxArg | dict, canvas_width: int, canvas_height: int
) -> LayoutBox:
    box = CanvasBoxArg.model_validate(box)
    if (
        min(canvas_width, canvas_height) >= 300
        and isinstance(box.width, (int, float))
        and isinstance(box.height, (int, float))
        and 0 < box.width <= 1
        and 0 < box.height <= 1
    ):
        raise ValueError(
            "Layout box uses canvas pixels (e.g. width=480) or explicit percentage strings "
            "(e.g. width='40%'), never bare [0..1] fractions."
        )
    return LayoutBox(
        x=_pixels(box.x, canvas_width),
        y=_pixels(box.y, canvas_height),
        width=_pixels(box.width, canvas_width),
        height=_pixels(box.height, canvas_height),
    )
