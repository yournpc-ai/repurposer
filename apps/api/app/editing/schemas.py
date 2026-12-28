"""CompositionVersion content schemas (VIDEO_PROJECT §2–§6).

The four JSONB columns of a ``composition_versions`` row (settings / sources
/ scenes / timeline) serialize from ``CompositionContent`` — this module is
the single shape law for what a version may carry. Current scope: Text /
Shape / Image / Video / Adjustment / Program / Audio / Speech objects over visual + audio
tracks; centered transitions connect adjacent opaque fixed-media clips.
Pending Speech carries its reviewed
script and voice, never fabricated source media.

Three time domains stay name-separated (§6.1):
- Output time:  ``Scene.range`` / ``Clip.range`` — ticks at ``settings.timebase``.
- Source time:  ``ClipSource.source_range`` — ticks at ``timing.SOURCE_TIMEBASE``.
- Clip-local:   ``Keyframe.at`` — ticks at ``settings.timebase``, zero at the
  clip's own start; it travels when the clip moves.
"""

from __future__ import annotations

import hashlib
import math
import re
from typing import TYPE_CHECKING, Annotated, Any, Literal, get_args
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field, StrictFloat, StrictInt, field_validator, model_validator
from typing_extensions import NotRequired, TypedDict

from app.editing.color_grades import ColorGrade
from app.editing.post_process import PostProcessStack
from app.editing.fonts import FONT_ID, FONT_SET_DIGEST, LAYOUT_VERSION, SEGMENTATION_VERSION
from app.editing.primitives import PathData
from app.editing.safe_zones import SafeZoneProfileId
from app.editing.styles import CompositionStyle
from app.editing.fonts import FontId
from app.editing.text_presets import TextBackgroundMode
from app.editing.timing import DEFAULT_TIMEBASE

if TYPE_CHECKING:
    from app.models.schemas import CreativeState

SCHEMA_VERSION = 1

_ID = Field(min_length=1, max_length=64)
_HEX_COLOR = Field(pattern=r"^#[0-9a-fA-F]{6}$")
_OPACITY = Field(
    default=1.0, ge=0, le=1,
    description="归一化透明度，范围 [0, 1]。0 为透明，1 为不透明，不使用百分比。",
)


def _list_wire(value: Any) -> Any:
    """Absorb empty/singleton/item-wrapped list dialect before element validation."""
    if value is None or value == "" or value == {}:
        return []
    if isinstance(value, dict) and set(value) == {"item"}:
        return _list_wire(value["item"])
    if isinstance(value, (dict, str)):
        return [value]
    return value


class Fps(BaseModel):
    """用有理数表示的帧率。新工程默认 60/1，也可表示 30000/1001。"""

    model_config = ConfigDict(extra="forbid")

    num: int = Field(default=60, gt=0)
    den: int = Field(default=1, gt=0)


class VersionSettings(BaseModel):
    """单个版本的制作设置快照（§2.1 settings）。"""

    model_config = ConfigDict(extra="forbid")

    width: int = Field(gt=0, description="画布宽度，单位为像素。")
    height: int = Field(gt=0, description="画布高度，单位为像素。")
    fps: Fps = Fps()
    timebase: int = Field(default=DEFAULT_TIMEBASE, gt=0, description="输出及片段局部时钟的每秒刻度数。相关时间均为整数刻度，不使用秒数或帧数。")
    sample_rate: int = Field(default=48000, gt=0)
    channels: int = Field(default=2, gt=0)
    background: str = Field(default="#000000", pattern=r"^#[0-9a-fA-F]{6}$")
    name: str | None = Field(default=None, min_length=1, max_length=120, exclude_if=lambda v: v is None)
    caption_font_id: FontId | None = Field(default=None, exclude_if=lambda v: v is None)
    safe_zone_profile: SafeZoneProfileId | None = Field(default=None, exclude_if=lambda v: v is None)
    style: CompositionStyle | None = Field(default=None, exclude_if=lambda v: v is None)
    color_grade: ColorGrade | None = Field(default=None, exclude_if=lambda v: v is None)
    post_process: PostProcessStack | None = Field(default=None, exclude_if=lambda v: v is None)


class TimeRange(BaseModel):
    """用整数刻度表示的左闭右开范围 [start, end)。具体字段决定采用哪种时钟，参见模块说明中的三个时间域。"""

    model_config = ConfigDict(extra="forbid")

    start: int = Field(ge=0, description="包含起点的整数刻度。具体字段决定这是成片、源素材还是片段局部时间。不要填秒数或帧数。")
    end: int = Field(gt=0, description="不包含终点的整数刻度，与 start 的时间域和时基一致。end 必须大于 start。")

    @model_validator(mode="after")
    def _half_open(self) -> TimeRange:
        if self.end <= self.start:
            raise ValueError("range end must be after start ([start, end))")
        return self

    @property
    def duration(self) -> int:
        return self.end - self.start


class SourceBinding(BaseModel):
    """此版本绑定的一个不可变 SourceSnapshot（§2.1 sources）。绑定时写入入口从快照记录解析摘要并固定在版本内。以后刷新素材会产生新快照，不改写已有绑定。"""

    model_config = ConfigDict(extra="forbid")

    snapshot_id: UUID
    snapshot_digest: str = Field(min_length=64, max_length=64)


class AudioOverride(SourceBinding):
    """Fixed replacement audio. Its trimmed frames play at 1× independently of the primary source."""
    start_frame: StrictInt | None = Field(default=None, ge=0, exclude_if=lambda v: v is None)
    end_frame: StrictInt | None = Field(default=None, gt=0, exclude_if=lambda v: v is None)

    @model_validator(mode="after")
    def _ordered_frames(self):
        if self.end_frame is not None and self.end_frame <= (self.start_frame or 0):
            raise ValueError("audio override end_frame must follow start_frame")
        return self


class ClipSource(BaseModel):
    """片段的媒体来源，包含一个已绑定快照和可选的源时间窗。只有音频或视频才有 source_range。图片、静态网页视图等静态来源不设源时间窗，显示时长由 Clip 自身的成片范围决定（§4.2）。"""

    model_config = ConfigDict(extra="forbid")

    snapshot_id: UUID
    snapshot_digest: str = Field(min_length=64, max_length=64)
    source_range: TimeRange | None = Field(default=None, description="可选，按 SOURCE_TIMEBASE 刻度表示的左闭右开源时间窗。填写源素材时间，不使用成片时间、片段局部时间或秒数。")


class LayoutBox(BaseModel):
    """布局在画布中的静态矩形框，单位为像素（§4.3）。"""

    model_config = ConfigDict(extra="forbid")

    x: float = Field(description="左边缘在画布中的像素位置。")
    y: float = Field(description="上边缘在画布中的像素位置。")
    width: float = Field(gt=0, description="框的宽度，单位为画布像素，不使用归一化比例。")
    height: float = Field(gt=0, description="框的高度，单位为画布像素，不使用归一化比例。")


CornerPoint = tuple[float, float]
CornerPin = tuple[CornerPoint, CornerPoint, CornerPoint, CornerPoint]


class Transform(BaseModel):
    """相对于布局框的变换，不另设第二套绝对位置（§4.3）。"""

    model_config = ConfigDict(extra="forbid")

    x: float = Field(default=0.0, description="相对于布局框的水平偏移，单位为画布像素。")
    y: float = Field(default=0.0, description="相对于布局框的垂直偏移，单位为画布像素。")
    z: float = Field(default=0.0, ge=-10000.0, le=10000.0, allow_inf_nan=False, exclude_if=lambda v: v == 0.0, description="Z-axis depth offset in px (+ closer to camera, - further back into 3D stage).")
    scale: float = Field(default=1.0, gt=0, description="正的缩放倍数。1 为原大小，2 为布局尺寸的两倍，不使用像素或百分比。")
    rotation: float = Field(default=0.0, description="绕指定原点旋转的角度，单位为度，不使用弧度。")
    rotate_x: float = Field(default=0.0, ge=-180, le=180, exclude_if=lambda v: v == 0)
    rotate_y: float = Field(default=0.0, ge=-180, le=180, exclude_if=lambda v: v == 0)
    perspective: float = Field(default=1200.0, ge=200, le=5000, exclude_if=lambda v: v == 1200)
    origin: Literal["center", "top_left"] = "center"
    flip_x: bool = Field(default=False, exclude_if=lambda v: not v)
    flip_y: bool = Field(default=False, exclude_if=lambda v: not v)
    corner_pin: CornerPin | None = Field(
        default=None,
        exclude_if=lambda v: v is None,
        description="可选四角 3D 透视贴屏坐标 [top_left, top_right, bottom_right, bottom_left]，归一化画布坐标 [-1, 2]。",
    )

    @model_validator(mode="after")
    def _validate_corner_pin(self) -> Transform:
        if self.corner_pin is not None:
            if self.rotate_x != 0 or self.rotate_y != 0:
                raise ValueError(
                    "corner_pin defines an explicit 3D perspective quad and cannot be combined with rotate_x/rotate_y"
                )
            for pt in self.corner_pin:
                if not (-1.0 <= pt[0] <= 2.0 and -1.0 <= pt[1] <= 2.0):
                    raise ValueError("corner_pin points must stay in [-1, 2] normalized canvas coordinates")
        return self


BlendMode = Literal["normal", "screen", "multiply", "overlay", "lighten"]
MaskShape = Literal["rect", "circle", "ellipse", "pill", "linear_wipe", "polygon", "matte"]
MatteMode = Literal["alpha", "luma", "alpha_inverted"]


class CropBox(BaseModel):
    """归一化源媒体裁切区域 [0, 1]，用于横转竖局部构图与分屏裁切。"""

    model_config = ConfigDict(extra="forbid")

    x: float = Field(default=0.0, ge=0.0, le=1.0, allow_inf_nan=False)
    y: float = Field(default=0.0, ge=0.0, le=1.0, allow_inf_nan=False)
    width: float = Field(default=1.0, gt=0.0, le=1.0, allow_inf_nan=False)
    height: float = Field(default=1.0, gt=0.0, le=1.0, allow_inf_nan=False)

    @model_validator(mode="after")
    def _within_source(self) -> CropBox:
        if self.x + self.width > 1.001 or self.y + self.height > 1.001:
            raise ValueError("crop box must stay inside [0, 1] source coordinates")
        return self


class VisualFrame(BaseModel):
    """画中画与媒体浮窗的结构化外框（圆角、边框、阴影、轮廓发光）。"""

    model_config = ConfigDict(extra="forbid")

    corner_radius: float = Field(default=0.0, ge=0.0, le=500.0, allow_inf_nan=False)
    border_color: str | None = Field(default=None, pattern=r"^#[0-9a-fA-F]{6}$", exclude_if=lambda v: v is None)
    border_width: float = Field(default=0.0, ge=0.0, le=32.0, allow_inf_nan=False, exclude_if=lambda v: v == 0.0)
    shadow: Literal["none", "soft", "elevated"] = Field(default="none", exclude_if=lambda v: v == "none")
    device_frame: Literal["none", "iphone", "browser"] = Field(default="none", exclude_if=lambda v: v == "none")
    glow_color: str | None = Field(default=None, pattern=r"^#[0-9a-fA-F]{6}$", exclude_if=lambda v: v is None)
    glow_px: float = Field(default=0.0, ge=0.0, le=120.0, allow_inf_nan=False, exclude_if=lambda v: v == 0.0)


class ChromaKey(BaseModel):
    """色键抠像参数（绿幕/蓝幕/自定义纯色底），在渲染端逐帧剔除背景并抑制溢色。"""

    model_config = ConfigDict(extra="forbid")

    color: str = _HEX_COLOR
    similarity: float = Field(default=0.3, ge=0.0, le=1.0, allow_inf_nan=False)
    smoothness: float = Field(default=0.1, ge=0.0, le=1.0, allow_inf_nan=False)
    spill: float = Field(default=0.3, ge=0.0, le=1.0, allow_inf_nan=False)


class LumaKey(BaseModel):
    """亮度键控抠像（黑底/白底特效素材剔底）。"""

    model_config = ConfigDict(extra="forbid")

    threshold: float = Field(default=0.12, ge=0.0, le=1.0, allow_inf_nan=False)
    smoothness: float = Field(default=0.08, ge=0.0, le=1.0, allow_inf_nan=False)
    invert: bool = Field(default=False, exclude_if=lambda v: not v)


class GradientMap(BaseModel):
    """Luminance-to-palette gradient map (2..5 hex stops from shadows 0.0 to highlights 1.0)."""

    model_config = ConfigDict(extra="forbid")

    stops: list[str] = Field(min_length=2, max_length=5)
    mix: float = Field(default=1.0, ge=0.0, le=1.0, allow_inf_nan=False)

    @model_validator(mode="after")
    def _valid_stops(self) -> GradientMap:
        for s in self.stops:
            if not isinstance(s, str) or len(s) != 7 or not s.startswith("#"):
                raise ValueError(f"gradient_map stop must be #RRGGBB hex, got {s!r}")
            try:
                int(s[1:], 16)
            except ValueError as exc:
                raise ValueError(f"gradient_map stop must be #RRGGBB hex, got {s!r}") from exc
        return self


class VisualFx(BaseModel):
    """单镜像素风格化、镜头畸变与键控特效，与纯调色（ColorGrade）和全片光学（PostProcessStack）正交。"""

    model_config = ConfigDict(extra="forbid")

    invert: float = Field(default=0.0, ge=0.0, le=1.0, allow_inf_nan=False, exclude_if=lambda v: v == 0.0)
    thermal: float = Field(default=0.0, ge=0.0, le=1.0, allow_inf_nan=False, exclude_if=lambda v: v == 0.0)
    gradient_map: GradientMap | None = Field(default=None, exclude_if=lambda v: v is None)
    posterize: int = Field(default=0, ge=0, le=16, exclude_if=lambda v: v == 0)
    hue_rotate: float = Field(default=0.0, ge=-360.0, le=360.0, allow_inf_nan=False, exclude_if=lambda v: v == 0.0)
    fisheye: float = Field(default=0.0, ge=-1.0, le=1.0, allow_inf_nan=False, exclude_if=lambda v: v == 0.0)
    chroma_key: ChromaKey | None = Field(default=None, exclude_if=lambda v: v is None)
    luma_key: LumaKey | None = Field(default=None, exclude_if=lambda v: v is None)

    @model_validator(mode="after")
    def _valid_posterize(self) -> VisualFx:
        if self.posterize not in (0,) and self.posterize < 2:
            raise ValueError("posterize must be 0 (off) or an integer in [2, 16]")
        return self


class VisualMask(BaseModel):
    """声明式几何蒙版，渲染端以按 clip_id 隔离的 SVG <mask>/<clipPath> 逐帧求值。"""

    model_config = ConfigDict(extra="forbid")

    shape: MaskShape
    center: tuple[float, float] = (0.5, 0.5)
    size: tuple[float, float] = (1.0, 1.0)
    corner_radius: float = Field(default=0.0, ge=0.0, le=500.0, allow_inf_nan=False, exclude_if=lambda v: v == 0.0)
    angle_deg: float = Field(default=0.0, ge=-360.0, le=360.0, allow_inf_nan=False, exclude_if=lambda v: v == 0.0)
    progress: float = Field(default=1.0, ge=0.0, le=1.0, allow_inf_nan=False, exclude_if=lambda v: v == 1.0)
    feather_px: float = Field(default=0.0, ge=0.0, le=400.0, allow_inf_nan=False, exclude_if=lambda v: v == 0.0)
    invert: bool = Field(default=False, exclude_if=lambda v: not v)
    points: list[tuple[float, float]] | None = Field(default=None, min_length=3, max_length=32, exclude_if=lambda v: v is None)
    matte_clip_id: str | None = Field(default=None, min_length=1, max_length=64, exclude_if=lambda v: v is None)
    matte_mode: MatteMode = Field(default="alpha", exclude_if=lambda v: v == "alpha")

    @model_validator(mode="after")
    def _validate_geometry(self) -> VisualMask:
        for val in (*self.center, *self.size):
            if not math.isfinite(val):
                raise ValueError("mask coordinates must be finite")
        if not (-0.5 <= self.center[0] <= 1.5 and -0.5 <= self.center[1] <= 1.5):
            raise ValueError("mask center must stay within [-0.5, 1.5]")
        if not (0.0 <= self.size[0] <= 2.0 and 0.0 <= self.size[1] <= 2.0):
            raise ValueError("mask size must stay within [0.0, 2.0]")
        if self.shape == "polygon":
            if not self.points or len(self.points) < 3:
                raise ValueError("polygon mask requires at least 3 normalized points")
            for px, py in self.points:
                if not (math.isfinite(px) and math.isfinite(py) and -0.5 <= px <= 1.5 and -0.5 <= py <= 1.5):
                    raise ValueError("polygon mask points must be finite coordinates in [-0.5, 1.5]")
        elif self.points is not None:
            raise ValueError("only polygon masks carry points")
        if self.shape == "matte" and not self.matte_clip_id:
            raise ValueError("matte mask requires matte_clip_id")
        return self


class FontRef(BaseModel):
    """不可变的字体集标识，编译器负责解析到具体文件。"""

    model_config = ConfigDict(extra="forbid")

    font_id: str = FONT_ID
    digest: str = FONT_SET_DIGEST


class TextBorder(BaseModel):
    """与渲染器无关的文字底块边框，宽度以画布像素计。"""

    model_config = ConfigDict(extra="forbid")

    color: str = _HEX_COLOR
    width: float = Field(ge=0.0, le=16.0, description="边框宽度，单位为画布像素。")


class TextStroke(BaseModel):
    """与渲染器无关的文字描边，宽度以画布像素计。"""

    model_config = ConfigDict(extra="forbid")

    color: str = _HEX_COLOR
    width: float = Field(strict=True, ge=0, le=64, description="描边宽度，单位为画布像素。")
    opacity: float = Field(default=1.0, strict=True, ge=0, le=1)


class TextShadow(BaseModel):
    """一项结构化的文字阴影，不接受任意 CSS 阴影列表。"""

    model_config = ConfigDict(extra="forbid", allow_inf_nan=False)

    color: str = _HEX_COLOR
    offset: tuple[StrictFloat, StrictFloat] = Field(description="阴影的 [x, y] 偏移，单位为画布像素。")
    blur: float = Field(strict=True, ge=0, le=100, description="阴影模糊半径，单位为画布像素。")
    opacity: float = Field(default=0.5, strict=True, ge=0, le=1)


_PADDING_PX = Annotated[float, Field(ge=0.0, le=120.0)]


class TextStyle(BaseModel):
    """使用封闭的文字样式集合，不接受自由 CSS（§11.1）。"""

    model_config = ConfigDict(extra="forbid")

    font_size: int = Field(gt=0, le=400, description="字号，单位为画布像素。")
    color: str = _HEX_COLOR
    background: str | None = Field(default=None, pattern=r"^#[0-9a-fA-F]{6}$")
    background_mode: TextBackgroundMode = Field(
        default="box", exclude_if=lambda v: v == "box"
    )
    background_opacity: float = Field(
        default=1.0, ge=0.0, le=1.0, exclude_if=lambda v: v == 1.0
    )
    background_padding: tuple[_PADDING_PX, _PADDING_PX] = Field(
        default=(0.0, 0.0), exclude_if=lambda v: v == (0.0, 0.0)
    )
    background_radius: float = Field(
        default=0.0, ge=0.0, le=999.0, exclude_if=lambda v: v == 0.0
    )
    border: TextBorder | None = Field(
        default=None, exclude_if=lambda v: v is None
    )
    weight: Literal[400, 500, 600, 700, 800, 900] = 600
    align: Literal["left", "center", "right"] = "left"
    line_height: float = Field(default=1.2, gt=0, description="相对字号的行高倍数，不使用像素。")
    letter_spacing: float = Field(
        default=0.0, ge=-0.2, le=0.5,
        description="相对字号的字间距，单位为 em，有效范围 [-0.2, 0.5]。不要填像素或未经换算的像素数。",
    )
    text_transform: Literal["none", "uppercase"] = Field(
        default="none", exclude_if=lambda v: v == "none"
    )
    secondary_line_scale: float = Field(
        default=1.0, ge=0.4, le=1.0, exclude_if=lambda v: v == 1.0
    )
    secondary_line_opacity: float = Field(
        default=1.0, ge=0.2, le=1.0, exclude_if=lambda v: v == 1.0
    )
    font: FontRef = FontRef()

    @field_validator("weight", mode="before")
    @classmethod
    def _weight_wire(cls, value: Any) -> Any:
        if isinstance(value, str) and re.fullmatch(r"[0-9]+", value.strip()):
            return int(value.strip())
        return value


def speech_text_digest(text: str) -> str:
    """Exact reviewed-text identity (whitespace is content, not normalized away)."""
    return hashlib.sha256(text.encode("utf-8")).hexdigest()


SubtitlePresetId = Literal[
    "clean",
    "outline",
    "yellow_pop",
    "glass",
    "subtitle_box",
    "label_strip",
]
SubtitlePosition = Literal["bottom", "center", "top"]
SubtitleRenderMode = Literal["builtin", "program"]


class SubtitleWord(BaseModel):
    model_config = ConfigDict(extra="forbid", allow_inf_nan=False)

    text: str = Field(min_length=1)
    start_s: float = Field(ge=0.0)
    end_s: float = Field(ge=0.0)

    @model_validator(mode="after")
    def _non_reversed(self) -> SubtitleWord:
        if self.end_s < self.start_s:
            raise ValueError("subtitle word end_s must be >= start_s")
        return self


class SubtitleCue(BaseModel):
    model_config = ConfigDict(extra="forbid", allow_inf_nan=False)

    cue_id: str = _ID
    start_s: float = Field(ge=0.0)
    end_s: float = Field(gt=0.0)
    text: str = Field(min_length=1)
    words: list[SubtitleWord] | None = Field(default=None, exclude_if=lambda v: v is None)

    @model_validator(mode="after")
    def _positive_span(self) -> SubtitleCue:
        if self.end_s <= self.start_s:
            raise ValueError("subtitle cue end_s must exceed start_s")
        return self


class SubtitleStyle(BaseModel):
    """Whole-film unified subtitle styling (orthogonal geometry & frosted glass)."""

    model_config = ConfigDict(extra="forbid", allow_inf_nan=False)

    preset: SubtitlePresetId = "clean"
    font_size: int = Field(default=40, gt=0, le=240)
    font: FontRef = FontRef()
    position: SubtitlePosition = "bottom"
    y_offset_px: float = Field(default=0.0, ge=-600.0, le=600.0)
    color: str = Field(default="#F8FAFC", pattern=r"^#[0-9a-fA-F]{6}$")
    highlight_color: str = Field(default="#FACC15", pattern=r"^#[0-9a-fA-F]{6}$")
    karaoke: bool = False
    weight: Literal[400, 500, 600, 700, 800, 900] = 600
    line_height: float = Field(default=1.22, gt=0)
    letter_spacing: float = Field(default=0.0, ge=-0.2, le=0.5)
    text_transform: Literal["none", "uppercase"] = "none"
    secondary_line_scale: float = Field(default=0.76, ge=0.4, le=1.0)
    secondary_line_opacity: float = Field(default=0.88, ge=0.2, le=1.0)
    background: str | None = Field(default=None, pattern=r"^#[0-9a-fA-F]{6}$")
    background_mode: Literal["box", "pill"] = "box"
    background_opacity: float = Field(default=1.0, ge=0.0, le=1.0)
    background_padding: tuple[float, float] = (0.0, 0.0)
    background_radius: float = Field(default=0.0, ge=0.0, le=999.0)
    border: TextBorder | None = None
    strokes: list[TextStroke] = Field(default_factory=list, max_length=8)
    shadows: list[TextShadow] = Field(default_factory=list, max_length=8)

    @field_validator("weight", mode="before")
    @classmethod
    def _weight_wire(cls, value: Any) -> Any:
        if isinstance(value, str) and re.fullmatch(r"[0-9]+", value.strip()):
            return int(value.strip())
        return value


class SubtitleTrack(BaseModel):
    """First-class whole-film structured subtitle layer (replaces per-cue TextObject clips)."""

    model_config = ConfigDict(extra="forbid")

    style: SubtitleStyle = Field(default_factory=SubtitleStyle)
    cues: list[SubtitleCue] = Field(default_factory=list)
    render_mode: SubtitleRenderMode = "builtin"

    @model_validator(mode="after")
    def _monotonic_non_overlapping(self) -> SubtitleTrack:
        for i in range(1, len(self.cues)):
            if self.cues[i].start_s < self.cues[i - 1].end_s - 1e-3:
                raise ValueError(
                    f"subtitle cue {i} ({self.cues[i].cue_id}) overlaps previous cue "
                    f"({self.cues[i].start_s:.3f}s < {self.cues[i - 1].end_s:.3f}s)"
                )
        return self


class ImageObject(BaseModel):
    model_config = ConfigDict(extra="forbid")

    kind: Literal["image"]
    object_id: str = _ID
    layout: LayoutBox
    fit: Literal["cover", "contain"] = "cover"
    transform: Transform = Transform()
    opacity: float = _OPACITY
    crop: CropBox | None = Field(default=None, exclude_if=lambda v: v is None)
    frame: VisualFrame | None = Field(default=None, exclude_if=lambda v: v is None)
    color_grade: ColorGrade | None = Field(default=None, exclude_if=lambda v: v is None)
    mask: VisualMask | None = Field(default=None, exclude_if=lambda v: v is None)
    visual_fx: VisualFx | None = Field(default=None, exclude_if=lambda v: v is None)
    blur_px: float | None = Field(default=None, ge=0.0, le=60.0, allow_inf_nan=False, exclude_if=lambda v: v is None)
    blend_mode: BlendMode = Field(default="normal", exclude_if=lambda v: v == "normal")
    post_process_bypass: bool = Field(default=False, exclude_if=lambda v: not v)


class VideoObject(BaseModel):
    """一个真实视频片段及其同步原声。画面和原声共用此 Clip 的源和成片时间窗，静音不会增删第二个音频片段。"""

    model_config = ConfigDict(extra="forbid")

    kind: Literal["video"]
    object_id: str = _ID
    layout: LayoutBox
    fit: Literal["cover", "contain"] = "contain"
    transform: Transform = Transform()
    opacity: float = _OPACITY
    gain_db: float = Field(default=0.0, ge=-60, le=12)
    muted: bool = False
    audio_lead_seconds: float = Field(default=0.0, ge=0.0, le=10.0, allow_inf_nan=False, exclude_if=lambda v: v == 0.0)
    audio_trail_seconds: float = Field(default=0.0, ge=0.0, le=10.0, allow_inf_nan=False, exclude_if=lambda v: v == 0.0)
    crop: CropBox | None = Field(default=None, exclude_if=lambda v: v is None)
    frame: VisualFrame | None = Field(default=None, exclude_if=lambda v: v is None)
    color_grade: ColorGrade | None = Field(default=None, exclude_if=lambda v: v is None)
    mask: VisualMask | None = Field(default=None, exclude_if=lambda v: v is None)
    visual_fx: VisualFx | None = Field(default=None, exclude_if=lambda v: v is None)
    blur_px: float | None = Field(default=None, ge=0.0, le=60.0, allow_inf_nan=False, exclude_if=lambda v: v is None)
    blend_mode: BlendMode = Field(default="normal", exclude_if=lambda v: v == "normal")
    post_process_bypass: bool = Field(default=False, exclude_if=lambda v: not v)


class AdjustmentObject(BaseModel):
    """FCP Adjustment Layer / DaVinci Resolve Power Window: grades & filters every visual layer underneath."""

    model_config = ConfigDict(extra="forbid")

    kind: Literal["adjustment"]
    object_id: str = _ID
    layout: LayoutBox
    transform: Transform = Transform()
    opacity: float = _OPACITY
    color_grade: ColorGrade | None = Field(default=None, exclude_if=lambda v: v is None)
    blur_px: float = Field(default=0.0, ge=0.0, le=60.0, allow_inf_nan=False, exclude_if=lambda v: v == 0.0)
    bloom: float = Field(default=0.0, ge=0.0, le=1.0, allow_inf_nan=False, exclude_if=lambda v: v == 0.0)
    mask: VisualMask | None = Field(default=None, exclude_if=lambda v: v is None)
    visual_fx: VisualFx | None = Field(default=None, exclude_if=lambda v: v is None)
    blend_mode: BlendMode = Field(default="normal", exclude_if=lambda v: v == "normal")


class ProgramVideoSlot(BaseModel):
    """Named video snapshot slot mounted frame-exact inside a ProgramObject."""

    model_config = ConfigDict(extra="forbid")

    name: str = Field(pattern=r"^[a-zA-Z0-9_-]{1,32}$")
    source_id: UUID
    start_seconds: float = Field(default=0.0, ge=0.0, allow_inf_nan=False)
    end_seconds: float | None = Field(default=None, gt=0.0, allow_inf_nan=False)
    playback_rate: float = Field(default=1.0, gt=0.0, le=8.0, allow_inf_nan=False)
    loop: bool = Field(default=False)

    @model_validator(mode="after")
    def _ordered_bounds(self) -> ProgramVideoSlot:
        if self.end_seconds is not None and self.end_seconds <= self.start_seconds:
            raise ValueError("video slot end_seconds must exceed start_seconds")
        return self


_TEMPLATE_VAR_KEY_RE = re.compile(r"^[a-zA-Z][a-zA-Z0-9_]{0,47}$")


def validate_template_vars_map(value: dict[str, str] | None) -> dict[str, str]:
    if not value:
        return {}
    if len(value) > 32:
        raise ValueError("template_vars supports at most 32 keys")
    cleaned: dict[str, str] = {}
    for raw_key, raw_val in value.items():
        if not isinstance(raw_key, str) or not _TEMPLATE_VAR_KEY_RE.fullmatch(raw_key):
            raise ValueError(
                f"Invalid template_vars key {raw_key!r}: use 1-48 ASCII letters, digits, or '_' starting with a letter."
            )
        if not isinstance(raw_val, str):
            raise ValueError(f"template_vars[{raw_key!r}] must be a string.")
        if len(raw_val) > 1000:
            raise ValueError(f"template_vars[{raw_key!r}] must be at most 1000 characters.")
        cleaned[raw_key] = raw_val
    return cleaned


class ProgramBeat(BaseModel):
    """Optional human-readable intra-clip choreography beat inside a ProgramObject."""

    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)

    at_s: float = Field(ge=0.0, allow_inf_nan=False, description="Beat offset in seconds relative to clip start.")
    label: str = Field(min_length=1, max_length=80, description="Plain-language choreography action at this beat.")
    kind: Literal["motion", "reveal", "accent", "camera", "transition"] = "motion"
    trigger_word: str | None = Field(default=None, min_length=1, max_length=32, exclude_if=lambda v: v is None)


class ProgramObject(BaseModel):
    """First-class unified HTML stage clip (DOM/CSS/Tailwind v4/SVG/D3/Canvas2D/WebGL Three.js)."""

    model_config = ConfigDict(extra="forbid")

    kind: Literal["program"]
    object_id: str = _ID
    label: str | None = Field(default=None, min_length=1, max_length=120, exclude_if=lambda v: v is None)
    source: str = Field(min_length=1, max_length=524288)
    sha256: str = Field(min_length=64, max_length=64)
    asset_ids: list[str] = Field(default_factory=list, max_length=24, exclude_if=lambda v: not v)
    video_slots: list[ProgramVideoSlot] = Field(default_factory=list, max_length=6, exclude_if=lambda v: not v)
    template_vars: dict[str, str] = Field(default_factory=dict, exclude_if=lambda v: not v)
    beats: list[ProgramBeat] = Field(default_factory=list, max_length=12, exclude_if=lambda v: not v)
    layout: LayoutBox
    transform: Transform = Transform()
    opacity: float = _OPACITY
    color_grade: ColorGrade | None = Field(default=None, exclude_if=lambda v: v is None)
    mask: VisualMask | None = Field(default=None, exclude_if=lambda v: v is None)
    visual_fx: VisualFx | None = Field(default=None, exclude_if=lambda v: v is None)
    blur_px: float | None = Field(default=None, ge=0.0, le=60.0, allow_inf_nan=False, exclude_if=lambda v: v is None)
    blend_mode: BlendMode = Field(default="normal", exclude_if=lambda v: v == "normal")
    post_process_bypass: bool = Field(default=False, exclude_if=lambda v: not v)

    @field_validator("template_vars")
    @classmethod
    def _validate_template_vars(cls, value: dict[str, str]) -> dict[str, str]:
        return validate_template_vars_map(value)


def captured_element_box(element: dict) -> list[float] | None:
    if any(element.get(key) is None for key in ("x", "y", "w", "h")):
        return None
    w, h = element["w"], element["h"]
    box = (element["x"] - w / 2, element["y"] - h / 2, w, h)
    return [round(min(1.0, max(0.0, coordinate)), 12) for coordinate in box]


class NarrationAlignmentRef(BaseModel):
    """固定词轨及音频字节身份，供已对齐的 speech 和 audio 共用。"""

    model_config = ConfigDict(extra="forbid")

    alignment_id: UUID
    content_digest: str = Field(min_length=64, max_length=64)
    audio_snapshot_id: UUID
    audio_digest: str = Field(min_length=64, max_length=64)


AudioTone = Literal["none", "muffled", "telephone", "warm", "crisp"]
AudioDuckMode = Literal["auto", "none"]
AudioFadeCurve = Literal["equal_power", "log", "s_curve", "linear", "exp"]
AudioVacuumMode = Literal["hard_stop_keep_tail", "full_vacuum", "lpf_dive"]


class AudioVacuumWindow(BaseModel):
    """Exact timeline silence / breath pocket carved deterministically post-mix."""

    model_config = ConfigDict(extra="forbid")

    start_s: float = Field(ge=0.0, allow_inf_nan=False)
    end_s: float = Field(gt=0.0, allow_inf_nan=False)
    mode: AudioVacuumMode = "hard_stop_keep_tail"
    tail_ms: int = Field(default=200, ge=40, le=1200)

    @model_validator(mode="after")
    def _valid_span(self) -> "AudioVacuumWindow":
        span = self.end_s - self.start_s
        if span < 0.04 or span > 15.0:
            raise ValueError("vacuum window duration must be between 0.04s and 15.0s")
        return self


class AudioObject(BaseModel):
    model_config = ConfigDict(extra="forbid")

    kind: Literal["audio"]
    object_id: str = _ID
    gain_db: float = Field(default=0.0, ge=-60, le=12)
    muted: bool = Field(default=False, exclude_if=lambda v: not v)
    loop: bool = Field(default=False, exclude_if=lambda v: not v)
    pan: float = Field(default=0.0, ge=-1.0, le=1.0, allow_inf_nan=False, exclude_if=lambda v: v == 0.0)
    pitch_semitones: float = Field(default=0.0, ge=-12.0, le=12.0, allow_inf_nan=False, exclude_if=lambda v: v == 0.0)
    tone: AudioTone = Field(default="none", exclude_if=lambda v: v == "none")
    duck_mode: AudioDuckMode | None = Field(default=None, exclude_if=lambda v: v is None)
    vacuum_windows: list[AudioVacuumWindow] = Field(
        default_factory=list,
        max_length=16,
        exclude_if=lambda v: not v,
    )
    fade_in_seconds: float | None = Field(
        default=None,
        ge=0.0,
        le=10.0,
        allow_inf_nan=False,
        exclude_if=lambda v: not v,
    )
    fade_out_seconds: float | None = Field(
        default=None,
        ge=0.0,
        le=10.0,
        allow_inf_nan=False,
        exclude_if=lambda v: not v,
    )
    fade_in_curve: AudioFadeCurve | None = Field(default=None, exclude_if=lambda v: v is None)
    fade_out_curve: AudioFadeCurve | None = Field(default=None, exclude_if=lambda v: v is None)
    tail_reverb_ms: int | None = Field(
        default=None,
        ge=100,
        le=2500,
        exclude_if=lambda v: not v,
    )
    alignment: NarrationAlignmentRef | None = Field(default=None, exclude_if=lambda value: value is None)


VoiceEmotion = Literal[
    "happy",
    "sad",
    "angry",
    "fearful",
    "disgusted",
    "surprised",
    "calm",
    "fluent",
]


class SpeechObject(BaseModel):
    """已审阅的旁白，制作时转换为普通音频。待合成的 Speech 需要 TTS 请求字段。已与源音频对齐的 Speech 使用固定音频来源，不启动新合成。"""

    model_config = ConfigDict(extra="forbid")

    kind: Literal["speech"]
    object_id: str = _ID
    text: str = Field(min_length=1, max_length=9000)
    provider: Literal["minimax"] | None = "minimax"
    model: Literal["speech-2.6-hd"] | None = "speech-2.6-hd"
    voice_id: str | None = Field(default=None, min_length=1, max_length=255)
    language: str | None = Field(default=None, min_length=2, max_length=16)
    speed: float = Field(default=1.0, ge=0.5, le=2.0, allow_inf_nan=False, exclude_if=lambda v: v == 1.0)
    emotion: VoiceEmotion | None = Field(default=None, exclude_if=lambda v: v is None)
    gain_db: float = Field(default=0.0, ge=-60, le=12)
    alignment: NarrationAlignmentRef | None = None

    @model_validator(mode="after")
    def _nonblank_script(self) -> SpeechObject:
        if not self.text.strip():
            raise ValueError("speech text must not be blank")
        if self.alignment is None and (
            self.provider is None
            or self.model is None
            or self.voice_id is None
            or self.language is None
        ):
            raise ValueError("pending speech needs provider, model, voice and language")
        if self.alignment is not None and (self.provider is not None or self.model is not None):
            raise ValueError("source-aligned speech does not carry a TTS provider request")
        return self


Object = Annotated[
    AdjustmentObject | ProgramObject | ImageObject | VideoObject
    | AudioObject | SpeechObject,
    Field(discriminator="kind"),
]


class SpringParams(BaseModel):
    model_config = ConfigDict(extra="forbid", allow_inf_nan=False)

    stiffness: float = Field(default=180.0, ge=1, le=2000)
    damping: float = Field(default=20.0, ge=0.1, le=500)
    mass: float = Field(default=1.0, ge=0.1, le=20)
    velocity: float = Field(default=0.0, ge=-100, le=100)


class WiggleParams(BaseModel):
    model_config = ConfigDict(extra="forbid", allow_inf_nan=False)

    seed: int = Field(default=1, ge=0, le=2147483647)
    frequency: float = Field(ge=0.05, le=30, description="Noise frequency in Hz.")
    amplitude: float = Field(ge=0, le=500, description="Peak deviation in property units, e.g. pixels for pan.")


class Easing(BaseModel):
    """分段缓动（§5.1），作用于当前关键帧至下一关键帧的区间。hold 将当前值保持至下一关键帧，再跳变。"""

    model_config = ConfigDict(extra="forbid")

    kind: Literal["linear", "hold", "cubic_bezier", "spring"] = "linear"
    spring: SpringParams | None = Field(default=None, exclude_if=lambda v: v is None)
    # Cubic-bezier control points (x1, y1, x2, y2); required iff kind asks.
    params: tuple[float, float, float, float] | None = None

    @field_validator("params", mode="before")
    @classmethod
    def _params_wire(cls, value: Any) -> Any:
        if isinstance(value, dict) and set(value) == {"item"}:
            return _list_wire(value["item"])
        return value

    @model_validator(mode="after")
    def _matching_parameters(self) -> Easing:
        if (self.kind == "spring") != (self.spring is not None):
            raise ValueError("spring easing requires spring parameters exclusively")
        if self.kind == "cubic_bezier" and self.params is None:
            raise ValueError("cubic_bezier easing requires params (x1, y1, x2, y2)")
        if self.kind != "cubic_bezier" and self.params is not None:
            raise ValueError(f"{self.kind} easing takes no params")
        if self.params is not None and not (0 <= self.params[0] <= 1 and 0 <= self.params[2] <= 1):
            raise ValueError("cubic_bezier x control points must stay in [0, 1]")
        return self


class Keyframe(BaseModel):
    """at 使用 Clip 局部整数刻度，时基为 settings.timebase，0 表示片段开始。"""

    model_config = ConfigDict(extra="forbid", allow_inf_nan=False)

    at: int = Field(ge=0, description="以 settings.timebase 表示的片段局部整数刻度。0 对应该 Clip 在成片中的起点，不使用秒数、帧数或绝对时间线时间。")
    value: float | tuple[float, float] | str = Field(description="单位由所属 Animation.property 决定：opacity 为 [0,1] 的归一化值，transform.scale 为倍数，transform.rotation 为度，transform.position 为画布像素偏移 [x,y]，filter.blur/text.stroke_width 为像素，text.letter_spacing 为 em，audio.gain 为线性倍数。仅 text.color/text.stroke_color 使用精确的 #RRGGBB 字符串。")
    easing: Easing = Easing()


AnimatableProperty = Literal[
    "opacity",
    "transform.position",
    "transform.z",
    "transform.scale",
    "transform.rotation",
    "transform.rotate_x",
    "transform.rotate_y",
    "transform.corner_tl",
    "transform.corner_tr",
    "transform.corner_br",
    "transform.corner_bl",
    "filter.blur",
    "filter.motion_blur",
    "filter.bloom",
    "filter.anamorphic_streak",
    "color_grade.intensity",
    "color_grade.saturation",
    "fx.invert",
    "fx.thermal",
    "fx.gradient_map_mix",
    "fx.posterize",
    "fx.hue_rotate",
    "fx.fisheye",
    "mask.center",
    "mask.size",
    "mask.progress",
    "mask.feather",
    "text.letter_spacing",
    "text.color",
    "text.stroke_color",
    "text.weight",
    "text.stroke_width",
    "audio.gain",
    "audio.pan",
]


CameraProperty = Literal["camera.zoom", "camera.pan", "camera.z", "camera.rotation", "camera.rotate_x", "camera.rotate_y"]


class TextPartTarget(BaseModel):
    """明确指定派生文字部分及片段局部的错峰刻度。ID 由内容和范围确定，不用数组下标。编辑文字若导致目标失效则拒绝修改，不静默改指其他动画目标。"""

    model_config = ConfigDict(extra="forbid")

    kind: Literal["line", "word", "grapheme"]
    part_ids: list[str] = Field(min_length=1)
    stagger: int = Field(default=0, ge=0, description="派生 TextParts 之间的片段局部延迟，单位为 settings.timebase 刻度，不使用秒数。")


class NarrationAnchor(BaseModel):
    """服务端解析的词级来源，用于片段局部动画。"""

    model_config = ConfigDict(extra="forbid")

    alignment_id: UUID
    content_digest: str = Field(min_length=64, max_length=64)
    speech_object_id: str = _ID
    word_id: str = _ID


class Animation(BaseModel):
    """一个对象或其派生 TextParts 上的一条属性动画轨迹。"""

    model_config = ConfigDict(extra="forbid")

    animation_id: str = _ID
    target_object_id: str = Field(..., description="该 Animation 所属 Clip 内的 object_id，不可跨片段指定目标。", min_length=1, max_length=64)
    text_part: TextPartTarget | None = None
    property: AnimatableProperty | CameraProperty
    keyframes: list[Keyframe] = Field(min_length=1)
    narration_anchor: NarrationAnchor | None = None
    wiggle: WiggleParams | None = Field(default=None, exclude_if=lambda v: v is None)
    # A cut through a spring or noise must keep sampling the original local clock.
    sample_offset: int | None = Field(default=None, exclude_if=lambda v: v is None)
    # Half-open local ticks, optional for delayed entrances and short handheld shots.
    wiggle_range: tuple[int, int] | None = Field(default=None, exclude_if=lambda v: v is None)

    @model_validator(mode="after")
    def _motion_values(self) -> Animation:
        if self.wiggle is not None and self.property in {"text.color", "text.stroke_color"}:
            raise ValueError("wiggle requires a numeric property")
        if self.wiggle_range is not None:
            start, end = self.wiggle_range
            if self.wiggle is None or not 0 <= start < end:
                raise ValueError("wiggle_range requires wiggle and a positive time window")
        if self.property.endswith((".rotate_x", ".rotate_y")) and any(
            not isinstance(k.value, float) or abs(k.value) > 180 for k in self.keyframes
        ):
            raise ValueError("tilt must stay in [-180, 180]")
        return self

    @model_validator(mode="before")
    @classmethod
    def _numeric_keyframe_strings(cls, value: Any) -> Any:
        # Keyframe.value also accepts color strings. Its parent property owns
        # the scalar interpretation; generic union coercion cannot decide it.
        if not isinstance(value, dict) or value.get("property") not in get_args(AnimatableProperty):
            return value
        frames = _list_wire(value.get("keyframes"))
        if not isinstance(frames, list):
            return value
        value = {**value, "keyframes": frames}
        if value.get("property") in {"text.color", "text.stroke_color"}:
            return {
                **value,
                "keyframes": [
                    {**frame, "easing": {"kind": "hold"}}
                    if isinstance(frame, dict) and (frame.get("easing") is None or frame.get("easing") == {})
                    else frame
                    for frame in frames
                ],
            }
        if value.get("property") in {
            "transform.position",
            "transform.corner_tl",
            "transform.corner_tr",
            "transform.corner_br",
            "transform.corner_bl",
            "mask.center",
            "mask.size",
        }:
            return value
        copied = []
        for frame in frames:
            if isinstance(frame, dict) and isinstance(frame.get("value"), str):
                text = frame["value"].strip()
                if len(text) > 128 or re.fullmatch(r"[+-]?(?:[0-9]+(?:\.[0-9]*)?|\.[0-9]+)(?:[eE][+-]?[0-9]+)?", text) is None:
                    copied.append(frame)
                    continue
                try:
                    number = float(text)
                except (ValueError, OverflowError):
                    pass
                else:
                    if math.isfinite(number):
                        frame = {**frame, "value": number}
            copied.append(frame)
        return {**value, "keyframes": copied}


class CameraTrack(BaseModel):
    """World-space curves in absolute composition ticks."""

    model_config = ConfigDict(extra="forbid")
    perspective: float = Field(default=1200.0, ge=200, le=5000)
    animations: list[Animation]

    @model_validator(mode="after")
    def _camera_targets(self) -> CameraTrack:
        seen = set()
        for a in self.animations:
            if (a.target_object_id != "camera" or not a.property.startswith("camera.")
                    or a.text_part is not None or a.narration_anchor is not None or a.property in seen):
                raise ValueError("expected a unique camera property targeting camera")
            seen.add(a.property)
            for k in a.keyframes:
                if a.property == "camera.pan":
                    if not isinstance(k.value, tuple):
                        raise ValueError("camera.pan requires a pixel offset [x, y]")
                elif not isinstance(k.value, float) or (a.property == "camera.zoom" and k.value <= 0):
                    raise ValueError("camera needs scalar angles and positive zoom")
                elif a.property == "camera.z" and abs(k.value) > 10000:
                    raise ValueError("camera.z must stay in [-10000, 10000]")
        return self


class _SpecRecord(TypedDict):
    """Closed JSON records shared with packages/video-spec/src/schema.ts."""

    __pydantic_config__ = ConfigDict(extra="forbid", allow_inf_nan=False)


_Unit = Annotated[StrictFloat, Field(ge=0, le=1)]
_Vector = tuple[StrictFloat, StrictFloat]
_Nonnegative = Annotated[StrictFloat, Field(ge=0)]
_Positive = Annotated[StrictFloat, Field(gt=0)]
_CurveTick = Annotated[StrictInt, Field(ge=0, le=2**53 - 1)]
_SvgPath = Annotated[str, Field(min_length=1, max_length=16384)]
_Samples = Annotated[StrictInt, Field(ge=1, le=64)]


class SourceTimePoint(_SpecRecord):
    out_frame: _CurveTick
    source_ticks: _CurveTick
    easing: NotRequired[Literal["linear", "ease_in", "ease_out", "ease_in_out"] | tuple[_Unit, _Unit, _Unit, _Unit]]


class IrisCircle(_SpecRecord):
    kind: Literal["iris_circle"]
    center: tuple[_Unit, _Unit]


class DiagonalWipe(_SpecRecord):
    kind: Literal["diagonal_wipe"]
    angle_deg: StrictFloat


class SteppedBlinds(_SpecRecord):
    kind: Literal["stepped_blinds"]
    bands: Annotated[StrictInt, Field(ge=1, le=256)]
    stagger: Annotated[StrictFloat, Field(ge=0, lt=1)]


class InsetPill(_SpecRecord):
    kind: Literal["inset_pill"]
    radius_px: _Nonnegative


class SvgPathMask(_SpecRecord):
    kind: Literal["svg_path_mask"]
    from_path: _SvgPath
    to_path: _SvgPath


class DirectionalBlur(_SpecRecord):
    kind: Literal["directional"]
    samples: _Samples
    velocity_px: _Vector
    shutter_angle_deg: Annotated[StrictFloat, Field(ge=0, le=360)]


class RadialBlur(_SpecRecord):
    kind: Literal["radial"]
    samples: _Samples
    center_px: _Vector
    strength: _Unit


class MirrorTile(_SpecRecord):
    translation_px: _Vector
    rotation_deg: StrictFloat
    scale: tuple[Annotated[StrictFloat, Field(ge=0.1)], Annotated[StrictFloat, Field(ge=0.1)]]
    expansion: Annotated[StrictFloat, Field(ge=1, le=4)]


class WordWindow(BaseModel):
    model_config = ConfigDict(extra="forbid", allow_inf_nan=False)

    start_s: _Nonnegative
    end_s: _Positive

    @model_validator(mode="after")
    def _positive_window(self):
        if self.end_s <= self.start_s:
            raise ValueError("word window end must exceed its start")
        return self


class Typography(_SpecRecord):
    position_px: tuple[_Vector, _Vector]
    wght: tuple[Annotated[StrictFloat, Field(ge=1, le=1000)], Annotated[StrictFloat, Field(ge=1, le=1000)]]
    letter_spacing_px: _Vector
    line_height: tuple[_Positive, _Positive]
    reveal: tuple[_Unit, _Unit]
    stroke_length_px: _Nonnegative
    word_windows: list[WordWindow]


class ParticleTransition(_SpecRecord):
    kind: Literal["particle_transition"]
    from_path: _SvgPath
    to_path: _SvgPath
    count: Annotated[StrictInt, Field(ge=1, le=65536)]
    seed: Annotated[StrictInt, Field(ge=0, le=4294967295)]
    turns: StrictFloat
    spread: _Nonnegative
    depth: _Nonnegative
    radius: _Positive
    focus_z: StrictFloat
    aperture: _Nonnegative
    color: NotRequired[Annotated[str, _HEX_COLOR]]


class ClipPrimitives(_SpecRecord, total=False):
    mask: Annotated[IrisCircle | DiagonalWipe | SteppedBlinds | InsetPill | SvgPathMask, Field(discriminator="kind")]
    mirror_tile: MirrorTile
    motion_blur: Annotated[DirectionalBlur | RadialBlur, Field(discriminator="kind")]
    typography: Typography
    particles: ParticleTransition


class Clip(BaseModel):
    """轨道上的统一剪辑单元，包括时间、来源和对象（§4.2）。"""

    model_config = ConfigDict(extra="forbid")

    clip_id: str = _ID
    range: TimeRange = Field(description="以 settings.timebase 整数刻度表示的左闭右开成片时间范围，不使用源时间、秒数或帧数。")
    scene_id: str | None = None
    linked_group_id: str | None = None
    parent_clip_id: str | None = Field(default=None, min_length=1, max_length=64, exclude_if=lambda v: v is None)
    velocity_blur: float = Field(default=0.0, ge=0, le=1, exclude_if=lambda v: v == 0)
    source: ClipSource | None = None
    audio_override: AudioOverride | None = Field(default=None, exclude_if=lambda v: v is None)
    object: Object
    animations: list[Animation] = Field(default_factory=list, description="动画放在这个完整 Clip 内。每个 target_object_id 都指向本 Clip 自身的对象。")
    primitives: ClipPrimitives | None = Field(default=None, exclude_if=lambda v: v is None)
    source_time_curve: list[SourceTimePoint] | None = Field(default=None, min_length=2, exclude_if=lambda v: v is None)
    playback_rate: float = Field(
        default=1.0, ge=0.25, le=4.0, allow_inf_nan=False,
        exclude_if=lambda v: v == 1.0,
        description="Clip 播放速率倍数，范围 [0.25, 4.0]，默认 1.0（原速）。",
    )
    preserve_pitch: bool = Field(
        default=True,
        exclude_if=lambda v: v is True,
        description="变速时是否保持原声/音频音高不变，默认 True。",
    )

    @field_validator("animations", mode="before")
    @classmethod
    def _animations_wire(cls, value: Any) -> Any:
        return _list_wire(value)

    @model_validator(mode="after")
    def _render_fields_match_object(self):
        kind = self.object.kind
        if kind in {"audio", "speech"} and (self.parent_clip_id or self.velocity_blur):
            raise ValueError("parenting and velocity blur require visual clips")
        if any(a.property.startswith("camera.") for a in self.animations):
            raise ValueError("camera animations belong on camera")
        if self.audio_override is not None and kind not in {"audio", "video"}:
            raise ValueError("audio override requires an audio or video clip")
        if self.primitives is not None:
            if (kind not in {"video", "image", "text", "program", "adjustment"}
                    or "typography" in self.primitives and kind != "text"
                    or "particles" in self.primitives and kind not in {"program", "adjustment"}
                    or {"mirror_tile", "motion_blur"} & self.primitives.keys() and kind not in {"video", "image"}):
                raise ValueError("visual primitives must match the target object kind")
        if self.source_time_curve is not None:
            if kind not in {"audio", "video"} or "playback_rate" in self.model_fields_set:
                raise ValueError("source curves require an audio or video clip without a playback rate")
            if self.source_time_curve[0]["out_frame"] != 0:
                raise ValueError("a source curve must begin at local frame zero")
            for previous, following in zip(self.source_time_curve, self.source_time_curve[1:]):
                if following["out_frame"] <= previous["out_frame"]:
                    raise ValueError("source curve frames must strictly increase")
        return self


TrackKind = Literal["visual", "audio"]
TrackRole = Literal["main", "overlay", "title", "caption", "dialogue", "music", "effect", "voice", "sfx", "foley", "ambience"]


class Track(BaseModel):
    """每条轨道贯穿整条时间线（§4.1）。视觉轨道以 order 决定叠放顺序，值越小越先绘制，位于底层。"""

    model_config = ConfigDict(extra="forbid")

    track_id: str = _ID
    kind: TrackKind
    role: TrackRole = Field(description="语义角色。多个轨道可共享角色，同时出现的视觉对象需要独立轨道。")
    order: int = Field(ge=0)
    # Authoring intent survives order shifts. Untagged overlays cannot safely be repacked.
    overlay_layer: Literal["above_main", "below_captions", "top"] | None = Field(default=None, exclude_if=lambda v: v is None)
    overlay_order: int | None = Field(default=None, ge=0, exclude_if=lambda v: v is None)
    clips: list[Clip] = Field(default_factory=list, description="一条时序轨道内各片段的范围不得重叠。要同时展示视觉对象，使用不同轨道并指定不同 order。")

    @field_validator("clips", mode="before")
    @classmethod
    def _clips_wire(cls, value: Any) -> Any:
        return _list_wire(value)


class Scene(BaseModel):
    """成片时间线上的叙事范围，不是 Track 的容器（§3.1）。"""

    model_config = ConfigDict(extra="forbid")

    scene_id: str = _ID
    derived: bool = Field(default=False, exclude_if=lambda v: not v)
    range: TimeRange = Field(description="以 settings.timebase 整数刻度表示的叙事成片范围。Scene 不持有 Track。")
    intent: str = ""
    visual_description: str | None = None
    speech_clip_ids: list[str] = []

    @field_validator("speech_clip_ids", mode="before")
    @classmethod
    def _speech_clip_ids_wire(cls, value: Any) -> Any:
        return _list_wire(value)


TransitionKind = Literal[
    "crossfade",
    "dip_to_black",
    "dip_to_white",
    "luma_fade",
    "whip_pan",
    "whip_pan_up",
    "zoom_through",
    "zoom_pull",
    "film_flash",
    "wipe_reveal",
    "split_open",
    "iris_focus",
    "glitch_slice",
]


class Transition(BaseModel):
    model_config = ConfigDict(extra="forbid")
    transition_id: str = _ID
    from_clip_id: str = _ID
    to_clip_id: str = _ID
    kind: TransitionKind = "crossfade"
    duration: int = Field(gt=0, description="转场时长，单位为 settings.timebase 的成片刻度，不使用秒数或帧数。")
    alignment: Literal["center"] = "center"


class Timeline(BaseModel):
    model_config = ConfigDict(extra="forbid")

    tracks: list[Track] = []
    transitions: list[Transition] = []
    subtitles: SubtitleTrack | None = Field(default=None, exclude_if=lambda v: v is None)

    @field_validator("transitions", mode="before")
    @classmethod
    def _transitions_wire(cls, value: Any) -> Any:
        return _list_wire(value)


class EditTarget(BaseModel):
    """A stable-id target set for the shared temporal editing algebra."""

    model_config = ConfigDict(extra="forbid")

    kind: Literal["clip", "scene", "track", "selection", "timeline"]
    id: str | None = Field(default=None, min_length=1, max_length=64)
    clip_ids: list[str] = Field(default_factory=list, max_length=256)
    scene_ids: list[str] = Field(default_factory=list, max_length=256)
    track_ids: list[str] = Field(default_factory=list, max_length=256)

    @model_validator(mode="after")
    def _address_matches_kind(self) -> EditTarget:
        if self.kind == "selection":
            if self.id is not None or not (self.clip_ids or self.scene_ids or self.track_ids):
                raise ValueError("a selection needs explicit clip/scene/track ids and no singular id")
        else:
            if self.clip_ids or self.scene_ids or self.track_ids:
                raise ValueError("selection id lists belong only to a selection target")
            if self.kind == "timeline":
                if self.id is not None:
                    raise ValueError("the timeline target takes no id")
            elif self.id is None:
                raise ValueError(f"{self.kind} target needs its stable id")
        return self


class CompositionContent(BaseModel):
    """The complete final content validated as a whole before an immutable
    CompositionVersion may be saved."""

    model_config = ConfigDict(extra="forbid")

    schema_version: int = SCHEMA_VERSION
    settings: VersionSettings
    creative_state: "CreativeState | None" = None
    sources: list[SourceBinding] = []
    scenes: list[Scene] = []
    timeline: Timeline = Timeline()
    camera: CameraTrack | None = Field(default=None, exclude_if=lambda v: v is None)
