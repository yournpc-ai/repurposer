"""JSON inputs for the absolute-time evaluators in @repurposer/motion-math.

Positions, velocities and sizes use pixels (velocities per frame), angles use degrees.
The wire boundary checks SVG argument syntax. Curve geometry lives in svg-path.ts.
"""

import math
import re
from typing import Annotated, Literal, Self

from pydantic import AfterValidator, BaseModel, ConfigDict, Field, RootModel, model_validator

NumberPair = Annotated[list[float], Field(min_length=2, max_length=2)]
Positive = Annotated[float, Field(gt=0)]
NonNegative = Annotated[float, Field(ge=0)]
Unit = Annotated[float, Field(ge=0, le=1)]
SafeInt = Annotated[int, Field(ge=-(2**53 - 1), le=2**53 - 1)]
PixelDimension = Annotated[int, Field(gt=0, le=2**53 - 1)]
Canvas = Annotated[list[PixelDimension], Field(min_length=2, max_length=2)]
PositivePair = Annotated[list[Positive], Field(min_length=2, max_length=2)]
UnitPair = Annotated[list[Unit], Field(min_length=2, max_length=2)]
# Each signature describes one repeatable argument group. Atomic number tokens enforce
# SVG maximal munch: "12" is one number, while ".1.2" and "1-2" encode two.
_SPACE = " \t\r\n"
_SEPARATOR = re.compile(r"(?>[ \t\r\n]*,?[ \t\r\n]*)")
_NUMBER = r"((?>[+-]?(?:[0-9]+(?:\.[0-9]*)?|\.[0-9]+)(?:[eE][+-]?[0-9]+)?))"
_SIGNATURES = {
    "m": "nn",
    "l": "nn",
    "h": "n",
    "v": "n",
    "c": "nnnnnn",
    "s": "nnnn",
    "q": "nnnn",
    "t": "nn",
    "a": "rrnffnn",
}
_ARGUMENTS = {
    op: re.compile(_SEPARATOR.pattern.join("([01])" if tag == "f" else _NUMBER for tag in tags))
    for op, tags in _SIGNATURES.items()
}


def _path_data(value: str) -> str:
    parts = re.split(r"([mlhvcsqtaz])", value.strip(_SPACE), flags=re.IGNORECASE | re.ASCII)
    if parts[0] or len(parts) == 1 or parts[1].lower() != "m":
        raise ValueError("SVG path must begin with moveto")
    for command, body in zip(parts[1::2], parts[2::2], strict=True):
        op, body = command.lower(), body.strip(_SPACE)
        if op == "z":
            if body:
                raise ValueError("closepath takes no coordinates")
            continue
        pos = 0
        while True:
            args = _ARGUMENTS[op].match(body, pos)
            if args is None:
                raise ValueError(f"invalid SVG {command} arguments at offset {pos}")
            numbers = map(float, args.groups())
            for tag, number in zip(_SIGNATURES[op], numbers, strict=True):
                if not math.isfinite(number) or (tag == "r" and number < 0):
                    raise ValueError(f"invalid SVG {command} coordinate or radius")
            if args.end() == len(body):
                break
            pos = _SEPARATOR.match(body, args.end()).end()
    return value


PathData = Annotated[str, AfterValidator(_path_data)]


class _Fields(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True, allow_inf_nan=False)


class WordWindow(_Fields):
    start_s: NonNegative
    end_s: Positive

    @model_validator(mode="after")
    def check_order(self) -> Self:
        if self.end_s <= self.start_s:
            raise ValueError("end_s must follow start_s")
        return self


class TypographyPrimitive(_Fields):
    position_px: Annotated[list[NumberPair], Field(min_length=2, max_length=2)]
    wght: Annotated[list[Annotated[float, Field(ge=1, le=1000)]], Field(min_length=2, max_length=2)]
    letter_spacing_px: NumberPair
    line_height: PositivePair
    reveal: UnitPair
    stroke_length_px: NonNegative
    word_windows: list[WordWindow]


class _CanvasMask(_Fields):
    canvas: Canvas


class IrisCircle(_CanvasMask):
    kind: Literal["iris_circle"]
    center: UnitPair


class DiagonalWipe(_CanvasMask):
    kind: Literal["diagonal_wipe"]
    angle_deg: float


class SteppedBlinds(_CanvasMask):
    kind: Literal["stepped_blinds"]
    bands: Annotated[int, Field(ge=1, le=256)]
    stagger: Annotated[float, Field(ge=0, lt=1)]


class InsetPill(_CanvasMask):
    kind: Literal["inset_pill"]
    radius_px: NonNegative


class SvgPathMask(_Fields):
    kind: Literal["svg_path_mask"]
    from_path: PathData
    to_path: PathData


class MaskPrimitive(
    RootModel[
        Annotated[
            IrisCircle | DiagonalWipe | SteppedBlinds | InsetPill | SvgPathMask,
            Field(discriminator="kind"),
        ]
    ]
):
    """The five independent mask geometries, serialized as flat objects."""


class MirrorTilePrimitive(_Fields):
    canvas: Canvas
    translation_px: NumberPair
    rotation_deg: float
    scale: PositivePair
    expansion: Annotated[float, Field(ge=1)]


class _BlurKernel(_Fields):
    samples: Annotated[int, Field(ge=1, le=255)]


class _DirectionalBlur(_BlurKernel):
    kind: Literal["directional"]
    shutter_angle_deg: Annotated[float, Field(ge=0, le=360)]


class _VectorBlur(_DirectionalBlur):
    velocity_px: NumberPair


class _PolarBlur(_DirectionalBlur):
    angle_deg: float
    speed_px: NonNegative


class _RadialBlur(_BlurKernel):
    kind: Literal["radial"]
    center_px: NumberPair
    strength: NonNegative


class MotionBlurPrimitive(RootModel[_VectorBlur | _PolarBlur | _RadialBlur]):
    """One velocity representation per directional kernel, or a radial field."""


class ParticleTransitionPrimitive(_Fields):
    kind: Literal["particle_transition"]
    from_path: PathData
    to_path: PathData
    count: PixelDimension
    seed: Annotated[int, Field(ge=0, le=0xFFFFFFFF)]
    turns: float
    spread: NonNegative
    depth: NonNegative
    radius: Positive
    focus_z: float
    aperture: NonNegative


class MatchCutPrimitive(_Fields):
    from_origin: NumberPair
    to_origin: NumberPair


class CameraTraversePrimitive(_Fields):
    axis: Annotated[list[float], Field(min_length=3, max_length=3)]
    from_distance: float
    to_distance: float

    @model_validator(mode="after")
    def check_axis(self) -> Self:
        if not any(self.axis):
            raise ValueError("camera axis must be nonzero")
        return self


PixelRect = Annotated[list[SafeInt], Field(min_length=4, max_length=4)]


class BentoLayoutPrimitive(_Fields):
    from_rects: Annotated[list[PixelRect], Field(min_length=1)]
    to_rects: Annotated[list[PixelRect], Field(min_length=1)]

    @model_validator(mode="after")
    def check_rectangles(self) -> Self:
        if len(self.from_rects) != len(self.to_rects):
            raise ValueError("Bento layout needs one target per source rectangle")
        for x, y, width, height in (*self.from_rects, *self.to_rects):
            if width <= 0 or height <= 0:
                raise ValueError("rectangle width and height must be positive")
            if x + width > 2**53 - 1 or y + height > 2**53 - 1:
                raise ValueError("rectangle edges must be exact JavaScript integers")
        return self
