"""Canvas coordinates accepted by editing tools, resolved once before storage."""

import math
import re

from pydantic import BaseModel, ConfigDict, field_validator

from app.editing.schemas import LayoutBox

CanvasCoord = float | str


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
            if not re.fullmatch(r"-?\d+(?:\.\d+)?(?:px|%)", value):
                raise ValueError("Use canvas pixels (120 or '120px') or an explicit percentage ('40%').")
        return value


def _pixels(value: CanvasCoord, axis: int) -> float:
    if not isinstance(value, str):
        return value
    pixels = float(value[:-1]) * axis / 100 if value.endswith("%") else float(value[:-2])
    if not math.isfinite(pixels):
        raise ValueError("Canvas coordinates must resolve to finite pixels.")
    return pixels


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
