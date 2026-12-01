"""Art direction for a composition, independent of its shots, cuts and word timing."""

from typing import Annotated, Literal, Self
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field, model_validator


Text = Annotated[str, Field(min_length=1)]
HexColor = Annotated[str, Field(pattern=r"^#[0-9a-fA-F]{6}$")]
AxisTag = Annotated[str, Field(pattern=r"^[A-Za-z0-9 ]{4}$")]
Unit = Annotated[float, Field(ge=0, le=1)]


class _StyleFields(BaseModel):
    model_config = ConfigDict(
        extra="forbid", strict=True, allow_inf_nan=False, str_strip_whitespace=True
    )


class AxisRange(_StyleFields):
    minimum: float
    maximum: float

    @model_validator(mode="after")
    def check_order(self) -> Self:
        if self.minimum > self.maximum:
            raise ValueError("axis minimum must be at most maximum")
        return self


class MotionCurve(_StyleFields):
    """CSS cubic Bézier control points in the order accepted by speedGraph."""

    x1: Unit
    y1: float
    x2: Unit
    y2: float


class StyleGuideV2(_StyleFields):
    mode: Literal["auto", "custom"] = "auto"
    palette: dict[Text, HexColor] = Field(default_factory=dict)
    theme: Literal["dark", "light"] | None = None
    font_families: list[Text] = Field(default_factory=list)
    axis_ranges: dict[AxisTag, AxisRange] = Field(default_factory=dict)
    image_medium: Text | None = None
    lighting: Text | None = None
    texture: Text | None = None
    motion_curve: MotionCurve | None = None
    reference_asset_ids: list[Annotated[UUID, Field(strict=False)]] = Field(default_factory=list)
