"""Direct operations on the saved work selected in this Chat round."""

import difflib
import json
import re
from fractions import Fraction
from typing import Annotated, Any, Generic, Literal, TypeVar
from uuid import UUID, uuid5

from pydantic import AliasChoices, StringConstraints, BaseModel, ConfigDict, Field, RootModel, field_validator, model_validator
from pydantic_core import to_jsonable_python
from sqlalchemy import func, select

from app.agents.tool_loop import ChatTool, ToolObservation, ToolPresentation
from app.agents.tool_progress import current_call_id, current_group_id
from app.platform.billing import CreditsInsufficientError
from app.editing.canvas import CanvasBoxArg, CornerPinArg, resolve_canvas_box, resolve_corner_pin
from app.editing.revisions import music_clips_for_window
from app.editing.sources import snapshot_accessible_in_project, video_has_audio_stream
from app.editing.catalog import SoundTuneArgs
from app.editing.color_grades import ColorGradePresetId
from app.editing.post_process import PostProcessCaptionScope, PostProcessPresetId, SurfaceTextureKind
from app.editing.edits import apply_op_in_place, AddClip, AddTrack, BindSource, SetCamera, SetTransition, SplitClip, TemporalEdit, UpdateClip, UpdateScene
from app.editing.revisions import TextPosition
from app.editing.schemas import (
    AdjustmentObject,
    Animation,
    AnimatableProperty,
    AudioDuckMode,
    AudioTone,
    SpringParams,
    WiggleParams,
    AudioObject,
    BlendMode,
    Clip,
    ClipSource,
    LayoutBox,
    MatteMode,
    ProgramObject,
    ProgramVideoSlot,
    TextObject,
    TextSpan,
    TextTreatment,
    EditTarget,
    SpeechObject,
    TimeRange,
    Transform,
    Transition,
    TransitionKind,
    VideoObject,
    VoiceEmotion,
)
from app.editing.fonts import FontId
from app.editing.motion_presets import MOTION_PRESET_DESCRIPTION, MotionPresetId, SpeedRampPresetId
from app.editing.styles import BackdropStyle, StylePresetId, resolve_style_tokens
from app.editing.text_presets import TextBackgroundMode, TextStylePresetId
from app.editing.store import (
    RequestMismatch,
    StaleBase,
    apply_composition_edits,
    content_of,
    get_video_version,
)
from app.editing.temporal import resolve_temporal_target, timeline_duration
from app.editing.timing import SOURCE_TIMEBASE, frames_to_ticks, seconds_to_ticks, ticks_to_frames
from app.models.database import AsyncSessionLocal
from app.models.schemas import CreativeState, PreviewWindow, VideoRangeScrubTarget, canonical_json_hash
from app.pipeline.media_jobs import MAX_SHOTS_PER_BATCH
from app.tools.music.score import GenerateMusicArgs
from app.tools.video.programs import ProgramArgs, audited_program
from app.models.tables import CompositionVersion, Message


class ExportCoverFrameArg(BaseModel):
    model_config = ConfigDict(extra="forbid")

    source: str = Field(
        min_length=1,
        max_length=32768,
        description=(
            "Self-contained unified HTML stage export function render(ctx) posed at t=0 for the standalone editorial cover PNG "
            "(Instagram/YouTube/Douyin poster quality: crisp subject/product visual + bold hook headline + optional key badge, "
            "zero messy dialogue captions). Inherits the composition's exact width, height, fonts, and @theme tokens "
            "(bg-bg, bg-surface, text-ink, text-muted, text-accent, border-line, font-display, font-sans)."
        ),
    )
    asset_ids: list[UUID] = Field(
        default_factory=list,
        max_length=16,
        description="Fixed image snapshot IDs referenced verbatim in source (e.g. extracted speaker frame/cutout, product visual, logo).",
    )

    @model_validator(mode="after")
    def _validate_cover_assets(self) -> "ExportCoverFrameArg":
        if len(set(self.asset_ids)) != len(self.asset_ids) or any(
            str(sid) not in self.source for sid in self.asset_ids
        ):
            raise ValueError("Use each listed cover asset_id verbatim in cover_frame.source.")
        return self


class ExportVideoArgs(BaseModel):
    model_config = ConfigDict(extra="forbid")

    cover_frame: ExportCoverFrameArg | None = Field(
        default=None,
        exclude_if=lambda v: v is None,
        description=(
            "Recommended: bespoke standalone cover/poster PNG rendered at the exact video dimensions using HTML + Tailwind v4 "
            "and embedded into the MP4 header (attached_pic, zero playback flash) plus saved as the downloadable poster PNG."
        ),
    )
    cover_snapshot_id: UUID | None = Field(
        default=None,
        exclude_if=lambda v: v is None,
        description="Optional existing project image snapshot ID to use as the video's cover PNG. Mutually exclusive with cover_frame.",
    )

    @model_validator(mode="after")
    def _exclusive_cover(self) -> "ExportVideoArgs":
        if self.cover_frame is not None and self.cover_snapshot_id is not None:
            raise ValueError("Provide either cover_frame or cover_snapshot_id, not both.")
        return self


class OnsetAnchor(BaseModel):
    audio_clip_id: str | None = Field(None, min_length=1, max_length=128, exclude_if=lambda v: v is None,
        description="Bound clip supplying the measured audio_profile.onsets indices.")

    @model_validator(mode="after")
    def validate_anchor(self):
        indices = ("start_onset_index", "end_onset_index", "onset_index")
        if bool(self.audio_clip_id) != any(getattr(self, key, None) is not None for key in indices):
            raise ValueError("Specify audio_clip_id together with the measured onset index.")
        return self


OnsetIndex = Annotated[int, Field(strict=True, ge=0)]


class OnsetWindow(OnsetAnchor):
    start_onset_index: OnsetIndex | None = Field(None, exclude_if=lambda v: v is None, description="Measured idx on audio_clip_id, instead of start_seconds.")
    end_onset_index: OnsetIndex | None = Field(None, exclude_if=lambda v: v is None, description="Measured idx for the exclusive end, instead of end_seconds or duration_seconds.")

    @model_validator(mode="after")
    def validate_window(self):
        if getattr(self, "lines", None) is not None and not getattr(self, "from_audio_clip_id", None):
            raise ValueError("lines requires from_audio_clip_id.")
        if getattr(self, "from_audio_clip_id", None):
            if self.audio_clip_id:
                raise ValueError("Derived captions use their recording's word times.")
            return self
        if isinstance(self, InsertAudioArgs) and self.start_seconds is None and self.start_onset_index is None:
            if self.role == "music" or self.music_id is not None:
                self.start_seconds = 0.0
        if (self.start_seconds is None) == (self.start_onset_index is None):
            raise ValueError("Choose exactly one of start_seconds and start_onset_index.")
        if isinstance(self, InsertAudioArgs):
            if self.end_onset_index is not None and self.duration_seconds is not None:
                raise ValueError("Choose end_onset_index or duration_seconds.")
        elif (self.end_seconds is None) == (self.end_onset_index is None):
            raise ValueError("Choose exactly one of end_seconds and end_onset_index.")
        return self


class AlignSectionAtArgs(BaseModel):
    model_config = ConfigDict(extra="forbid")
    section: str = Field(
        min_length=1,
        max_length=64,
        description="Named section from search_music (e.g. 'groove', 'highlight', 'peak', 'drop', 'intro').",
    )
    timeline_seconds: float = Field(
        ge=0,
        allow_inf_nan=False,
        description="Composition timeline second where that music section should land (source_start_seconds is back-calculated and beat-snapped within 0.35s).",
    )


class InsertAudioArgs(OnsetWindow):
    model_config = ConfigDict(extra="forbid")
    source_id: UUID | None = Field(default=None, validation_alias=AliasChoices("source_id", "snapshot_id"), description="Accessible audio snapshot or video snapshot with a measured audio stream.")
    music_id: UUID | None = Field(default=None, exclude_if=lambda v: v is None)
    role: Literal["music", "dialogue", "ambience", "foley", "sfx"] | None = Field(
        default=None,
        exclude_if=lambda value: value is None,
        description="Audio bus role ('music', 'dialogue', 'ambience', 'foley', or 'sfx'). 'music' and 'ambience' default to seamless looping and automatic ducking.",
    )
    sfx_slug: str | None = Field(default=None, min_length=1, max_length=120, description="Permanent sample slug from search_sfx_library.")

    narration_alignment_id: UUID | None = Field(default=None, validation_alias=AliasChoices("narration_alignment_id", "alignment_id"), exclude_if=lambda value: value is None,
        description="Pin this fixed READY/ALIGNED word axis and place its recording on the global dialogue track.")
    captions: bool = Field(default=False, exclude_if=lambda value: not value,
        description="Add word-synced captions for this aligned dialogue placement.")

    @model_validator(mode="after")
    def one_audio_source(self):
        has_recording = self.source_id is not None or self.narration_alignment_id is not None
        if sum(bool(value) for value in (has_recording, self.music_id is not None, self.sfx_slug is not None)) != 1:
            raise ValueError("Specify exactly one source_id (or narration_alignment_id), music_id or sfx_slug")
        if self.role == "dialogue" and not has_recording:
            raise ValueError("Dialogue requires a recording source_id or narration_alignment_id")
        if self.role in {"music", "ambience"} and self.narration_alignment_id:
            raise ValueError(f"An {self.role} bed requires an audio source without narration alignment.")
        if self.role == "music" and self.sfx_slug:
            raise ValueError("A music bed requires a music_id or audio source_id, not sfx_slug.")
        if self.captions and not self.narration_alignment_id:
            raise ValueError("captions requires narration_alignment_id")
        has_explicit_src_start = self.source_start_seconds != 0.0
        if sum(bool(v) for v in (self.start_section is not None, self.align_section_at is not None, has_explicit_src_start)) > 1:
            raise ValueError("Specify at most one of source_start_seconds (non-zero), start_section, or align_section_at.")
        return self

    start_seconds: float | None = Field(None, ge=0, allow_inf_nan=False, description="Start on the composition timeline.")
    source_start_seconds: float = Field(
        default=0.0,
        ge=0,
        allow_inf_nan=False,
        description="Offset inside the audio recording (seconds) to start playback from (e.g. jump directly to a BGM track's recommended groove/highlight section).",
    )
    start_section: str | None = Field(
        default=None,
        min_length=1,
        max_length=64,
        exclude_if=lambda v: v is None,
        description="Jump directly to this named section from Music.meta['sections'] (returned by search_music).",
    )
    align_section_at: AlignSectionAtArgs | None = Field(
        default=None,
        exclude_if=lambda v: v is None,
        description="Align a named BGM section onto a specific composition timeline second (server back-calculates source_start_seconds and snaps to nearest beat within 0.35s).",
    )
    duration_seconds: float | None = Field(default=None, gt=0, allow_inf_nan=False,
                                           description="With role='music' or 'ambience' the default covers the rest of the composition, looping seamlessly as a single clip. Other roles default to the remaining recording.")
    gain_db: float = Field(
        default=0.0,
        ge=-60,
        le=12,
        description="Relative creative trim in dB around the auto-calibrated bus baseline (default 0.0 dB is already balanced for voice/music/ambience/sfx; use ±3..6 dB only for intentional emphasis).",
    )
    loop: bool | None = Field(
        default=None,
        exclude_if=lambda v: v is None,
        description="Seamless single-clip looping (defaults to true for music and ambience, false otherwise).",
    )
    pan: float = Field(
        default=0.0,
        ge=-1.0,
        le=1.0,
        allow_inf_nan=False,
        description="Stereo pan in [-1.0 (left), 1.0 (right)], default 0.0 (center).",
    )
    pitch_semitones: float = Field(
        default=0.0,
        ge=-12.0,
        le=12.0,
        allow_inf_nan=False,
        description="Pitch shift in semitones [-12, 12], default 0.0.",
    )
    tone: AudioTone = Field(
        default="none",
        description="One-knob tonal filter preset ('none', 'muffled', 'telephone', 'warm', 'crisp').",
    )
    duck_mode: AudioDuckMode | None = Field(
        default=None,
        exclude_if=lambda v: v is None,
        description="Auto-ducking mode ('auto' or 'none'); defaults to automatic for music/ambience via four-bus-v2.",
    )
    playback_rate: float = Field(
        default=1.0,
        ge=0.25,
        le=4.0,
        allow_inf_nan=False,
        description="Playback rate multiplier [0.25, 4.0], default 1.0.",
    )
    preserve_pitch: bool = Field(
        default=True,
        description="Preserve original pitch when playback_rate != 1.0 (default true).",
    )
    fade_in_seconds: float | None = Field(default=None, ge=0, le=10, description="Audio fade-in duration in seconds, including aligned dialogue.")
    fade_out_seconds: float | None = Field(default=None, ge=0, le=10, description="Audio fade-out duration in seconds, including aligned dialogue.")


class CropBoxArg(BaseModel):
    """Normalized [0..1] source crop."""

    model_config = ConfigDict(extra="forbid", strict=True)
    x: float = Field(ge=0.0, le=1.0, allow_inf_nan=False)
    y: float = Field(ge=0.0, le=1.0, allow_inf_nan=False)
    width: float = Field(gt=0.0, le=1.0, allow_inf_nan=False)
    height: float = Field(gt=0.0, le=1.0, allow_inf_nan=False)


VisualLayoutPreset = Literal[
    "fullscreen",
    "pip_top_right",
    "pip_top_left",
    "pip_bottom_right",
    "pip_bottom_left",
    "split_left",
    "split_right",
    "split_top",
    "split_bottom",
    "custom",
]


class _ParentLayer(BaseModel):
    parent_clip_id: str | None = Field(default=None, min_length=1, max_length=64,
        description="Follow this visual clip's movement, scale and angles while keeping canvas layout.")


class _SpatialLayer(_ParentLayer):
    z: float = Field(default=0.0, ge=-10000.0, le=10000.0, allow_inf_nan=False, description="Optional 3D stage depth offset in px (+ closer to camera, - further back in 3D space; enables true preserve-3d parallax).")
    rotate_x: float = Field(default=0, ge=-180, le=180, description="Pitch in degrees. Use with rotate_y for a tilted card. Mutually exclusive with corner_pin.")
    rotate_y: float = Field(default=0, ge=-180, le=180, description="Yaw in degrees. Mutually exclusive with corner_pin.")
    perspective: float = Field(default=1200, ge=200, le=5000, description="Perspective distance in px. Smaller exaggerates depth.")
    corner_pin: CornerPinArg | None = Field(
        default=None,
        exclude_if=lambda v: v is None,
        description="Optional 3D four-corner perspective pin [top_left, top_right, bottom_right, bottom_left]. Each coordinate accepts normalized canvas floats in [-1, 2] (e.g. from track_motion), explicit percentages ('25%'), or canvas pixels ('320px'). Mutually exclusive with non-zero rotate_x/rotate_y.",
    )

    @model_validator(mode="after")
    def _check_spatial_3d(self):
        if self.corner_pin is not None and (self.rotate_x != 0 or self.rotate_y != 0):
            raise ValueError(
                "corner_pin defines an explicit 3D perspective quad and cannot be combined with rotate_x/rotate_y"
            )
        return self


_EditParent = Annotated[str, Field(max_length=64, description="Follow a visual clip by ID. Pass an empty string to detach.")]
_BlurAmount = Annotated[float, Field(ge=0, le=1, description="Velocity blur during fast moves. Try 0.35–0.7, or 0 for sharp motion.")]


class InsertProgramArgs(ProgramArgs):
    z: float | None = Field(default=None, ge=-10000.0, le=10000.0, allow_inf_nan=False, exclude_if=lambda v: v is None, description="Optional 3D stage depth offset in px (+ closer to camera, - further back; enables true preserve-3d parallax).")
    blur_px: float | None = Field(default=None, ge=0.0, le=60.0, allow_inf_nan=False, exclude_if=lambda v: v is None, description="Optional Gaussian focus blur in px (0..60); animatable via animate_object(property='filter.blur') for cinematic rack-focus.")
    rotate_x: float | None = Field(default=None, ge=-180, le=180, exclude_if=lambda v: v is None, description="Pitch in degrees. Mutually exclusive with corner_pin.")
    rotate_y: float | None = Field(default=None, ge=-180, le=180, exclude_if=lambda v: v is None, description="Yaw in degrees. Mutually exclusive with corner_pin.")
    perspective: float | None = Field(default=None, ge=200, le=5000, exclude_if=lambda v: v is None, description="Perspective distance in px.")
    corner_pin: CornerPinArg | None = Field(
        default=None,
        exclude_if=lambda v: v is None,
        description="Optional 3D four-corner perspective pin [top_left, top_right, bottom_right, bottom_left] in normalized [-1, 2], '25%', or '320px'. Mutually exclusive with non-zero rotate_x/rotate_y.",
    )
    clear_corner_pin: bool = Field(default=False, exclude_if=lambda v: not v)

    @model_validator(mode="after")
    def _check_program_3d(self):
        if self.clear_corner_pin and self.corner_pin is not None:
            raise ValueError("Provide either corner_pin or clear_corner_pin=True, not both.")
        if self.corner_pin is not None and ((self.rotate_x or 0) != 0 or (self.rotate_y or 0) != 0):
            raise ValueError(
                "corner_pin defines an explicit 3D perspective quad and cannot be combined with rotate_x/rotate_y"
            )
        return self


class InlineMaskArg(BaseModel):
    model_config = ConfigDict(extra="forbid")
    shape: Literal[
        "rect", "circle", "ellipse", "pill", "linear_wipe", "polygon", "matte",
        "stepped_blinds", "diagonal_wipe", "iris_circle", "inset_pill", "svg_path_morph",
    ]
    center: tuple[float, float] | None = None
    size: tuple[float, float] | None = None
    corner_radius: float | None = Field(default=None, ge=0.0, le=500.0, allow_inf_nan=False)
    angle_deg: float | None = Field(default=None, ge=-360.0, le=360.0, allow_inf_nan=False)
    progress: float | None = Field(default=None, ge=0.0, le=1.0, allow_inf_nan=False)
    feather_px: float | None = Field(default=None, ge=0.0, le=400.0, allow_inf_nan=False)
    invert: bool | None = None
    points: list[tuple[float, float]] | None = Field(default=None, min_length=3, max_length=32)
    to_points: list[tuple[float, float]] | None = Field(default=None, min_length=3, max_length=32, description="Optional target polygon vertices for smooth vertex-to-vertex morphing driven by mask.progress.")
    bands: int | None = Field(default=None, ge=1, le=256, description="Band count for shape='stepped_blinds'.")
    stagger: float | None = Field(default=None, ge=0.0, lt=1.0, allow_inf_nan=False, description="Per-band stagger [0..1) for shape='stepped_blinds'.")
    from_path: str | None = Field(default=None, min_length=1, max_length=16384, description="Start SVG path in clip pixels for shape='svg_path_morph'.")
    to_path: str | None = Field(default=None, min_length=1, max_length=16384, description="End SVG path in clip pixels for shape='svg_path_morph'.")
    matte_clip_id: str | None = Field(default=None, min_length=1, max_length=64, description="Required when shape='matte': visual clip_id used as AE Track Matte source (auto-hidden from direct stage).")
    matte_mode: MatteMode | None = Field(default=None, description="Matte channel when shape='matte': 'alpha', 'luma', or 'alpha_inverted'.")
    wipe_in_seconds: float | None = Field(default=None, ge=0.0, le=10.0, allow_inf_nan=False)
    wipe_out_seconds: float | None = Field(default=None, ge=0.0, le=10.0, allow_inf_nan=False)


_DeviceFrame = Annotated[Literal["none", "iphone", "browser"] | None, Field(
    default=None, exclude_if=lambda v: v is None,
    description='Optional clean CSS hardware bezel ("iphone" titanium phone frame or "browser" minimal window frame) wrapping the media tightly.',
)]
_Tracking = Annotated[float | None, Field(
    default=None, ge=-0.2, le=0.5, allow_inf_nan=False,
    description="Tracking in em (range -0.2 to 0.5; e.g. -0.03 for display headlines, 0.12 for uppercase eyebrows).",
)]


class InsertVisualArgs(OnsetWindow, _SpatialLayer):
    velocity_blur: _BlurAmount | None = None
    model_config = ConfigDict(extra="forbid")
    source_id: UUID | None = Field(default=None, description="An owned project or library visual snapshot.")
    asset_id: UUID | None = Field(default=None, exclude_if=lambda value: value is None, description="An owned library or project image/video asset.")

    @model_validator(mode="after")
    def check_source(self):
        if (self.source_id is None) == (self.asset_id is None):
            raise ValueError("Select exactly one asset_id or source_id.")
        return self

    start_seconds: float | None = Field(None, ge=0, allow_inf_nan=False, description="Inclusive composition time.")
    end_seconds: float | None = Field(None, gt=0, allow_inf_nan=False, description="Exclusive composition time (for videos, derived from source window / playback_rate if omitted or matched).")
    position: Literal["top_left", "top_right", "bottom_left", "bottom_right"] = "top_right"
    width_ratio: float = Field(default=0.25, gt=0.05, le=1, allow_inf_nan=False,
                               description="PiP width as a fraction of canvas width when box is omitted. Preserves media proportions.")
    layout_preset: VisualLayoutPreset | None = Field(
        default=None,
        description="Layout preset: fullscreen, pip_top_right/left, pip_bottom_right/left, split_left/right/top/bottom, or custom.",
    )
    box: CanvasBoxArg | None = Field(default=None, description="Canvas px or explicit '%' strings. Overrides layout_preset.")
    fit: Literal["cover", "contain"] | None = None
    crop: CropBoxArg | None = Field(default=None, description="Optional normalized [0..1] source crop.")
    corner_radius: float | None = Field(default=None, ge=0.0, le=500.0, allow_inf_nan=False)
    border_color: str | None = Field(default=None, pattern=r"^#[0-9a-fA-F]{6}$")
    border_width: float | None = Field(default=None, ge=0.0, le=32.0, allow_inf_nan=False)
    shadow: Literal["none", "soft", "elevated"] | None = None
    device_frame: _DeviceFrame
    glow_color: str | None = Field(
        default=None,
        pattern=r"^#[0-9a-fA-F]{6}$",
        exclude_if=lambda v: v is None,
        description="Alpha-following contour glow hex color (#RRGGBB) for cutouts and transparent media.",
    )
    glow_px: float | None = Field(
        default=None,
        ge=0.0,
        le=120.0,
        allow_inf_nan=False,
        exclude_if=lambda v: v is None,
        description="Alpha-following contour glow radius in px (0..120). Combine with glow_color.",
    )
    blend_mode: BlendMode = "normal"
    flip_x: bool = False
    flip_y: bool = False
    rotation: float = Field(default=0.0, ge=-360.0, le=360.0, allow_inf_nan=False, description="Static transform rotation in degrees.")
    blur_px: float | None = Field(default=None, ge=0.0, le=60.0, allow_inf_nan=False, exclude_if=lambda v: v is None, description="Optional Gaussian focus blur in px (0..60); animatable via animate_object(property='filter.blur') for cinematic rack-focus.")
    opacity: float = Field(default=1.0, ge=0.0, le=1.0, allow_inf_nan=False)
    layer: Literal["above_main", "below_captions", "top"] = "below_captions"
    source_start_seconds: float | None = Field(default=None, ge=0.0, allow_inf_nan=False, description="Video source in-point in seconds. Defaults to zero with end_onset_index.")
    source_end_seconds: float | None = Field(default=None, gt=0.0, allow_inf_nan=False, description="Video source out-point in seconds. Omit when end_onset_index determines the source duration.")
    muted: bool = Field(default=True, description="For video overlays: mute embedded audio by default.")
    gain_db: float = Field(default=0.0, ge=-60.0, le=12.0, allow_inf_nan=False)
    audio_lead_seconds: float = Field(default=0.0, ge=0.0, le=5.0, allow_inf_nan=False, description="J-Cut: start this video clip's audio up to 5s before the visual cut.")
    audio_trail_seconds: float = Field(default=0.0, ge=0.0, le=5.0, allow_inf_nan=False, description="L-Cut: trail this video clip's audio up to 5s past the visual cut.")
    playback_rate: float = Field(default=1.0, ge=0.25, le=4.0, allow_inf_nan=False)
    preserve_pitch: bool = True
    mask: InlineMaskArg | None = Field(default=None, description="Optional inline geometric mask applied on insert.")
    motion_preset: MotionPresetId | None = Field(default=None, description=MOTION_PRESET_DESCRIPTION)
    motion_intensity: float = Field(default=1.0, ge=0.2, le=2.0, allow_inf_nan=False)
    color_grade: ColorGradePresetId | None = Field(default=None, description="Optional inline color grade preset applied on insert.")
    post_process_bypass: bool = Field(
        default=False,
        description="Set true ONLY for topmost overlays (logos, UI callouts) that should sit on the HUD stage above all world-stage clips and stay immune to global bloom, grain, paper texture, and vignette. Never set true on mid-stack graphic borders/dividers that higher clips need to cover.",
    )


class UpdateVisualArgs(BaseModel):
    parent_clip_id: _EditParent | None = None
    velocity_blur: _BlurAmount | None = None
    rotate_x: float | None = Field(default=None, ge=-180, le=180, description="Pitch in degrees.")
    rotate_y: float | None = Field(default=None, ge=-180, le=180, description="Yaw in degrees.")
    perspective: float | None = Field(default=None, ge=200, le=5000, description="Perspective distance in px.")
    model_config = ConfigDict(extra="forbid")
    clip_id: str = Field(min_length=1, max_length=64)
    layout_preset: VisualLayoutPreset | None = None
    box: CanvasBoxArg | None = Field(default=None, description="Canvas px or explicit '%' strings. Overrides layout_preset.")
    fit: Literal["cover", "contain"] | None = None
    crop: CropBoxArg | None = None
    clear_crop: bool = False
    corner_radius: float | None = Field(default=None, ge=0.0, le=500.0, allow_inf_nan=False)
    border_color: str | None = Field(default=None, pattern=r"^#[0-9a-fA-F]{6}$")
    border_width: float | None = Field(default=None, ge=0.0, le=32.0, allow_inf_nan=False)
    shadow: Literal["none", "soft", "elevated"] | None = None
    device_frame: _DeviceFrame
    glow_color: str | None = Field(
        default=None,
        pattern=r"^#[0-9a-fA-F]{6}$",
        exclude_if=lambda v: v is None,
        description="Alpha-following contour glow hex color (#RRGGBB) for cutouts and transparent media.",
    )
    glow_px: float | None = Field(
        default=None,
        ge=0.0,
        le=120.0,
        allow_inf_nan=False,
        exclude_if=lambda v: v is None,
        description="Alpha-following contour glow radius in px (0..120). Combine with glow_color.",
    )
    clear_frame: bool = False
    blend_mode: BlendMode | None = None
    x: float | None = Field(default=None, allow_inf_nan=False, description="Static transform X offset in canvas px.")
    y: float | None = Field(default=None, allow_inf_nan=False, description="Static transform Y offset in canvas px.")
    z: float | None = Field(default=None, ge=-10000.0, le=10000.0, allow_inf_nan=False, exclude_if=lambda v: v is None, description="Static transform Z depth offset in px (+ closer, - further back in 3D space).")
    blur_px: float | None = Field(default=None, ge=0.0, le=60.0, allow_inf_nan=False, exclude_if=lambda v: v is None, description="Optional Gaussian focus blur in px (0..60); animatable via animate_object(property='filter.blur') for cinematic rack-focus.")
    scale: float | None = Field(default=None, gt=0.0, le=20.0, allow_inf_nan=False, description="Static transform scale multiplier (1.0 = original).")
    rotation: float | None = Field(default=None, ge=-360.0, le=360.0, allow_inf_nan=False, description="Static transform rotation in degrees.")
    flip_x: bool | None = None
    flip_y: bool | None = None
    corner_pin: CornerPinArg | None = Field(
        default=None,
        description="Set 3D four-corner perspective pin [top_left, top_right, bottom_right, bottom_left]. Each coordinate accepts normalized canvas floats in [-1, 2], explicit percentages ('25%'), or canvas pixels ('320px'). Mutually exclusive with non-zero rotate_x/rotate_y.",
    )
    clear_corner_pin: bool = False
    opacity: float | None = Field(default=None, ge=0.0, le=1.0, allow_inf_nan=False)
    muted: bool | None = None
    gain_db: float | None = Field(default=None, ge=-60.0, le=12.0, allow_inf_nan=False)
    audio_lead_seconds: float | None = Field(default=None, ge=0.0, le=5.0, allow_inf_nan=False, description="J-Cut: start this video clip's audio before the visual cut.")
    audio_trail_seconds: float | None = Field(default=None, ge=0.0, le=5.0, allow_inf_nan=False, description="L-Cut: trail this video clip's audio past the visual cut.")
    post_process_bypass: bool | None = Field(
        default=None,
        description="Toggle HUD-stage post-processing bypass on this clip (true lifts this clip onto the topmost HUD stage above all non-bypass world-stage clips).",
    )

    @model_validator(mode="after")
    def _check_update_3d(self):
        if self.clear_corner_pin and self.corner_pin is not None:
            raise ValueError("Provide either corner_pin or clear_corner_pin=True, not both.")
        if self.corner_pin is not None and ((self.rotate_x or 0) != 0 or (self.rotate_y or 0) != 0):
            raise ValueError(
                "corner_pin defines an explicit 3D perspective quad and cannot be combined with rotate_x/rotate_y"
            )
        return self


class SetLayerOrderArgs(BaseModel):
    model_config = ConfigDict(extra="forbid")
    clip_id: str = Field(min_length=1, max_length=64)
    position: Literal["above", "below", "to_back", "below_captions"]
    reference_clip_id: str | None = Field(default=None, min_length=1, max_length=64)


class _EasedPoint(BaseModel):
    model_config = ConfigDict(extra="forbid", allow_inf_nan=False)
    easing: Literal["linear", "hold", "ease_out", "ease_in", "ease_in_out", "spring",
                    "spring_snappy", "spring_smooth", "spring_bouncy"] | tuple[float, float, float, float] = Field(
        default="ease_out", description="Curve from this key to the next. Use snappy for stops, smooth for cameras, bouncy for pops."
    )
    bezier: tuple[float, float, float, float] | None = Field(default=None, description="Custom [x1,y1,x2,y2] curve.")
    spring_params: SpringParams | None = Field(default=None, description="Custom physical spring in place of a named easing.")

    @model_validator(mode="after")
    def _one_curve(self):
        if self.bezier and self.spring_params:
            raise ValueError("Choose one custom curve.")
        if isinstance(self.easing, tuple) and (self.bezier or self.spring_params):
            raise ValueError("Use only one custom easing.")
        return self


class AnimateKeyframeArg(_EasedPoint):
    at_seconds: float = Field(ge=0.0, description="Clip-local seconds before stagger.")
    value: float | str | tuple[float, float] = Field(
        description="Pixel offset [dx,dy] for position, normalized pairs for corners and masks, degrees for rotation/tilt, #RRGGBB for colors."
    )


_Focus = Annotated[float, Field(ge=0, le=1)]


class CameraShot(_EasedPoint):
    at_seconds: float = Field(ge=0, description="Absolute timeline seconds. A later first shot starts from the default wide frame at 0.")
    zoom: float | None = Field(default=None, gt=0, description="1 shows the canvas, 1.8 pushes into detail.")
    focus_xy: tuple[_Focus, _Focus] | None = Field(default=None, description="Normalized [x,y] to center. Top left is [0,0]. Mutually exclusive with focus_clip_id.")
    focus_clip_id: str | None = Field(
        default=None,
        min_length=1,
        max_length=64,
        exclude_if=lambda v: v is None,
        description="Optional visual clip_id whose canvas center becomes the focal point. Mutually exclusive with focus_xy.",
    )
    pan_px: tuple[float, float] | None = Field(
        default=None,
        exclude_if=lambda v: v is None,
        description="Optional unclamped 3D camera truck [dx, dy] in world pixels. Mutually exclusive with focus_xy and focus_clip_id.",
    )
    z: float | None = Field(
        default=None,
        ge=-10000.0,
        le=10000.0,
        allow_inf_nan=False,
        exclude_if=lambda v: v is None,
        description="Camera dolly depth in px (+ pushes forward into 3D space, - pulls back to reveal wider 3D gallery).",
    )
    rotation: float | None = Field(default=None, description="Roll in degrees.")
    rotate_x: float | None = Field(default=None, ge=-180, le=180)
    rotate_y: float | None = Field(default=None, ge=-180, le=180)

    @model_validator(mode="after")
    def _one_focus(self):
        if self.focus_xy is not None and self.focus_clip_id is not None and self.pan_px is None:
            raise ValueError("Provide either focus_xy or focus_clip_id, not both.")
        if sum(x is not None for x in (self.focus_xy, self.focus_clip_id, self.pan_px)) > 1:
            raise ValueError("Provide at most one of focus_xy, focus_clip_id, or pan_px.")
        return self


class SetCameraArgs(BaseModel):
    model_config = ConfigDict(extra="forbid", allow_inf_nan=False)
    clear: bool = Field(default=False, description="Remove camera motion and restore the default wide view.")
    shots: list[CameraShot] = Field(default_factory=list, max_length=256,
        validation_alias=AliasChoices("shots", "keyframes"),
        description="Replace the world camera track. Omitted coordinates carry forward from the last shot.")
    perspective: float = Field(default=1200, ge=200, le=5000)
    wiggle: WiggleParams | None = Field(default=None, description="Handheld pan noise in canvas pixels over the film or a time window.")
    wiggle_seconds: tuple[float, float] | None = Field(default=None, description="Optional [start,end) in absolute seconds for handheld noise.")

    @model_validator(mode="after")
    def _check_camera(self):
        if self.clear == bool(self.shots or self.wiggle):
            raise ValueError("Supply shots or wiggle, or use clear alone.")
        if self.wiggle_seconds and (not self.wiggle or not 0 <= self.wiggle_seconds[0] < self.wiggle_seconds[1]):
            raise ValueError("wiggle_seconds needs wiggle and an increasing nonnegative time window.")
        return self


class AnimateObjectArgs(BaseModel):
    model_config = ConfigDict(extra="forbid")
    clip_id: str | None = Field(default=None, min_length=1, max_length=64)
    clip_ids: list[Annotated[str, Field(min_length=1, max_length=64)]] | None = Field(
        default=None, min_length=2, max_length=32, description="Ordered visual or audio targets instead of clip_id.")
    stagger_seconds: float = Field(default=0, ge=0, le=5, description="Delay each successive target by this many seconds.")
    wiggle: WiggleParams | None = Field(default=None, description="Add seeded motion to a numeric property, with or without keyframes.")
    velocity_blur: _BlurAmount | None = None
    preset_id: MotionPresetId | None = Field(default=None, description=MOTION_PRESET_DESCRIPTION)
    intensity: float = Field(
        default=1.0, ge=0.2, le=2.0, allow_inf_nan=False,
        description="Optional preset intensity multiplier in [0.2, 2.0] when preset_id is provided.",
    )
    duration_seconds: float | None = Field(
        default=None, ge=0.08, le=30.0, allow_inf_nan=False,
        description="Optional preset duration override in seconds when preset_id is provided.",
    )
    property: AnimatableProperty | None = Field(
        default=None,
        description=(
            "Use the full property name for custom keyframes, e.g. transform.position, transform.scale, "
            "transform.rotation, transform.rotate_x, transform.rotate_y, transform.z, filter.blur, opacity or audio.gain. "
            "audio.gain takes a linear amplitude multiplier in [0, 4], NOT dB."
        ),
    )
    mode: Literal["replace", "upsert", "clear"] = "replace"
    keyframes: list[AnimateKeyframeArg] = Field(
        default_factory=list, max_length=64,
        description=(
            "For audio.gain, use linear values from 0 to 4 (0.0 silent, 1.0 original clip level, "
            "0.25 ≈ -12 dB). For static gain in dB use edit_audio_clip(gain_db=...)."
        ),
    )

    @model_validator(mode="after")
    def _validate_motion_target(self):
        if bool(self.clip_id) == bool(self.clip_ids):
            raise ValueError("Provide exactly one of clip_id or clip_ids.")
        if self.clip_ids and len(set(self.clip_ids)) != len(self.clip_ids):
            raise ValueError("clip_ids must be distinct.")
        if self.stagger_seconds and (not self.clip_ids or self.mode == "clear"):
            raise ValueError("Stagger requires an ordered batch of animations.")
        if self.preset_id and (self.property or self.keyframes or self.wiggle or self.mode != "replace"):
            raise ValueError("Choose either a preset or a custom property animation.")
        if not self.preset_id and not self.property and (
            self.velocity_blur is None or self.keyframes or self.wiggle or self.stagger_seconds or self.mode != "replace"
        ):
            raise ValueError("Provide a preset, an animated property or velocity_blur.")
        if self.wiggle and (self.property in {"text.color", "text.stroke_color"} or self.mode == "clear"):
            raise ValueError("wiggle requires a numeric property animation.")
        return self


class SetMaskArgs(BaseModel):
    model_config = ConfigDict(extra="forbid")
    clip_id: str = Field(min_length=1, max_length=64)
    shape: Literal[
        "rect", "circle", "ellipse", "pill", "linear_wipe", "polygon", "matte",
        "stepped_blinds", "diagonal_wipe", "iris_circle", "inset_pill", "svg_path_morph", "none",
    ] = Field(description=(
        "Spotlight a detail with iris_circle, inset_pill, circle, ellipse, rect or pill. "
        "Reveal motion cleanly (instead of plain opacity fades) with diagonal_wipe, linear_wipe, iris_circle or stepped_blinds + wipe_in_seconds (auto-generates mask.progress keyframes). "
        "Cut through another layer with a text or object matte. Morph with polygon or svg_path_morph. Clear with none."
    ))
    center: tuple[float, float] | None = Field(default=None, description="Normalized [x, y] center inside this clip's own layout box (0.5, 0.5 = box center).")
    size: tuple[float, float] | None = Field(default=None, description="Normalized [w, h] mask size relative to this clip's own layout box in [0.0, 2.0]. For circular portrait PiP, shrink the clip box first and use corner_radius=500 or center=[0.5,0.5], size=[1.0,1.0]—never punch a small circle hole in a fullscreen video.")
    corner_radius: float | None = Field(default=None, ge=0.0, le=500.0, allow_inf_nan=False)
    angle_deg: float | None = Field(default=None, ge=-360.0, le=360.0, allow_inf_nan=False)
    progress: float | None = Field(default=None, ge=0.0, le=1.0, allow_inf_nan=False)
    feather_px: float | None = Field(default=None, ge=0.0, le=400.0, allow_inf_nan=False)
    invert: bool | None = None
    points: list[tuple[float, float]] | None = Field(default=None, min_length=3, max_length=32)
    to_points: list[tuple[float, float]] | None = Field(default=None, min_length=3, max_length=32, description="Optional target polygon vertices for smooth vertex-to-vertex morphing driven by mask.progress (or wipe_in_seconds).")
    bands: int | None = Field(default=None, ge=1, le=256, description="Number of venetian strips for shape='stepped_blinds'.")
    stagger: float | None = Field(default=None, ge=0.0, lt=1.0, allow_inf_nan=False, description="Per-band stagger [0..1) for shape='stepped_blinds'.")
    from_path: str | None = Field(default=None, min_length=1, max_length=16384, description="Start SVG path in clip pixels for shape='svg_path_morph'.")
    to_path: str | None = Field(default=None, min_length=1, max_length=16384, description="End SVG path in clip pixels for shape='svg_path_morph'.")
    matte_clip_id: str | None = Field(default=None, min_length=1, max_length=64, description="Required when shape='matte': another visual clip_id (e.g. bold title text or shape) used as an AE Track Matte.")
    matte_mode: MatteMode | None = Field(default=None, description="Matte channel when shape='matte': 'alpha', 'luma', or 'alpha_inverted'.")
    wipe_in_seconds: float | None = Field(default=None, ge=0.0, le=10.0, allow_inf_nan=False, description="Auto-compile mask.progress 0->1 wipe-in keyframes.")
    wipe_out_seconds: float | None = Field(default=None, ge=0.0, le=10.0, allow_inf_nan=False, description="Auto-compile mask.progress 1->0 wipe-out keyframes.")


class ChromaKeyArg(BaseModel):
    model_config = ConfigDict(extra="forbid")
    color: str = Field(pattern=r"^#[0-9a-fA-F]{6}$", description="Key color hex, e.g. '#00FF00' for green screen.")
    similarity: float = Field(default=0.3, ge=0.0, le=1.0, allow_inf_nan=False)
    smoothness: float = Field(default=0.1, ge=0.0, le=1.0, allow_inf_nan=False)
    spill: float = Field(default=0.3, ge=0.0, le=1.0, allow_inf_nan=False)


class LumaKeyArg(BaseModel):
    model_config = ConfigDict(extra="forbid")
    threshold: float = Field(default=0.12, ge=0.0, le=1.0, allow_inf_nan=False)
    smoothness: float = Field(default=0.08, ge=0.0, le=1.0, allow_inf_nan=False)
    invert: bool = False


class MirrorTileArg(BaseModel):
    model_config = ConfigDict(extra="forbid")
    translation_px: tuple[float, float] = (0.0, 0.0)
    rotation_deg: float = Field(default=0.0, ge=-360.0, le=360.0, allow_inf_nan=False)
    scale: tuple[float, float] = (1.0, 1.0)
    expansion: float = Field(default=2.0, ge=1.0, le=4.0, allow_inf_nan=False)


class MotionBlurPrimitiveArg(BaseModel):
    model_config = ConfigDict(extra="forbid")
    kind: Literal["radial", "directional"]
    samples: int = Field(default=9, ge=1, le=64)
    center: tuple[float, float] = Field(default=(0.5, 0.5), description="Normalized [x, y] center for kind='radial'.")
    strength: float = Field(default=0.25, ge=0.0, le=1.0, allow_inf_nan=False, description="Zoom blur strength [0..1] for kind='radial'.")
    velocity_px: tuple[float, float] = Field(default=(24.0, 0.0), description="Blur vector in pixels for kind='directional'.")
    shutter_angle_deg: float = Field(default=180.0, ge=0.0, le=360.0, allow_inf_nan=False, description="Shutter angle for kind='directional'.")


class GradientMapArg(BaseModel):
    model_config = ConfigDict(extra="forbid")
    stops: list[str] = Field(
        min_length=2,
        max_length=5,
        description="2 to 5 #RRGGBB hex color stops mapped evenly from shadow luminance (0.0) to highlight luminance (1.0), e.g. ['#161618', '#EAE3D5'] for duotone or ['#161618', '#1D4E9E', '#EAE3D5', '#D94626'] for 4-ink risograph.",
    )
    mix: float = Field(default=1.0, ge=0.0, le=1.0, allow_inf_nan=False, description="Gradient map blend strength [0..1] (0=original, 1=full palette map).")

    @model_validator(mode="after")
    def _valid_stops(self) -> "GradientMapArg":
        for s in self.stops:
            if not isinstance(s, str) or len(s) != 7 or not s.startswith("#"):
                raise ValueError(f"gradient_map stop must be #RRGGBB hex, got {s!r}")
            try:
                int(s[1:], 16)
            except ValueError as exc:
                raise ValueError(f"gradient_map stop must be #RRGGBB hex, got {s!r}") from exc
        return self


class SetVisualFxArgs(BaseModel):
    model_config = ConfigDict(extra="forbid")
    clip_id: str = Field(min_length=1, max_length=64)
    clear: bool = Field(default=False, description="Clear all visual FX, keying, mirror_tile, and motion_blur primitives on this clip.")
    invert: float | None = Field(default=None, ge=0.0, le=1.0, allow_inf_nan=False, description="Negative color inversion [0..1].")
    thermal: float | None = Field(default=None, ge=0.0, le=1.0, allow_inf_nan=False, description="False-color thermal/infrared palette blend [0..1].")
    gradient_map: GradientMapArg | None = Field(default=None, description="Alpha-preserving N-stop luminance-to-palette gradient map (duotone / risograph / ink remap) with 2..5 #RRGGBB stops and mix [0..1].")
    clear_gradient_map: bool = False
    posterize: int | None = Field(default=None, ge=0, le=16, description="Pop-art / comic color quantization levels (0=off, or 2..16).")
    hue_rotate: float | None = Field(default=None, ge=-360.0, le=360.0, allow_inf_nan=False, description="Hue rotation in degrees [-360..360].")
    fisheye: float | None = Field(default=None, ge=-1.0, le=1.0, allow_inf_nan=False, description="Radial lens distortion [-1..1] (positive=barrel/fisheye, negative=pincushion).")
    chroma_key: ChromaKeyArg | None = Field(default=None, description="Chroma key background removal (green/blue/custom screen) with spill suppression.")
    clear_chroma_key: bool = False
    luma_key: LumaKeyArg | None = Field(default=None, description="Luminance key background removal (e.g. black or white backdrop footage).")
    clear_luma_key: bool = False
    mirror_tile: MirrorTileArg | None = Field(default=None, description="Seamless kaleidoscope / mirror tiling across the clip.")
    clear_mirror_tile: bool = False
    motion_blur: MotionBlurPrimitiveArg | None = Field(default=None, description="Radial zoom blur or directional shutter motion blur.")
    clear_motion_blur: bool = False


class BurstSourceItem(BaseModel):
    model_config = ConfigDict(extra="forbid")
    source_id: UUID | None = None
    asset_id: UUID | None = None
    source_start_seconds: float | None = Field(
        default=None,
        ge=0.0,
        allow_inf_nan=False,
        description="Optional source start second (video snapshots only; omit for still images).",
    )
    fit: Literal["cover", "contain"] | None = None
    crop: CropBoxArg | None = None

    @model_validator(mode="after")
    def _one_ref(self):
        if (self.source_id is None) == (self.asset_id is None):
            raise ValueError("Specify exactly one source_id or asset_id per burst source.")
        return self


class InsertBurstMontageArgs(OnsetWindow):
    model_config = ConfigDict(extra="forbid")
    start_seconds: float | None = Field(default=None, ge=0.0, allow_inf_nan=False)
    end_seconds: float | None = Field(default=None, gt=0.0, allow_inf_nan=False)
    pacing_mode: Literal["frames", "sub_beat", "onsets"] = Field(
        default="frames",
        description="'frames': cut every step_frames (e.g. 2–4 frames for rapid flashes); 'sub_beat': subdivide onset/beat intervals by subdivisions; 'onsets': cut on measured onsets inside the window.",
    )
    step_frames: int = Field(default=3, ge=1, le=120, description="Frame step per cut when pacing_mode='frames'.")
    subdivisions: int = Field(default=2, ge=1, le=8, description="Sub-slices per beat/onset interval when pacing_mode='sub_beat'.")
    onset_indices: list[OnsetIndex] | None = Field(default=None, max_length=128, description="Optional explicit onset indices on audio_clip_id when pacing_mode='onsets'.")
    min_onset_strength: float = Field(default=0.15, ge=0.0, le=1.0, allow_inf_nan=False, description="Minimum onset strength when auto-selecting measured onsets in the window.")
    sources: list[BurstSourceItem] = Field(min_length=1, max_length=64, description="Ordered visual sources to cut across the burst window.")
    cycle_sources: bool = Field(default=True, description="Loop through sources if there are more cuts than sources.")
    layout_preset: VisualLayoutPreset | None = Field(default="fullscreen")
    box: CanvasBoxArg | None = Field(default=None, description="Canvas px or explicit '%' strings. Overrides layout_preset.")
    layer: Literal["above_main", "below_captions", "top"] = "below_captions"
    corner_radius: float | None = Field(default=None, ge=0.0, le=500.0, allow_inf_nan=False)
    border_color: str | None = Field(default=None, pattern=r"^#[0-9a-fA-F]{6}$")
    border_width: float | None = Field(default=None, ge=0.0, le=32.0, allow_inf_nan=False)
    mask: InlineMaskArg | None = None
    color_grade: ColorGradePresetId | None = None
    muted: bool = True
    strobe_every: int | None = Field(default=None, ge=2, le=32, description="Optional: apply strobe_fx on every Nth burst cut (e.g. every 3rd or 4th flash).")
    strobe_fx: Literal["invert", "thermal", "posterize", "flash_white"] | None = Field(default=None, description="Effect applied to strobe cuts when strobe_every is set.")


class ExtractFrameArgs(BaseModel):
    model_config = ConfigDict(extra="forbid")
    source_id: UUID | None = Field(default=None, description="Fixed video snapshot ID.")
    clip_id: str | None = Field(default=None, min_length=1, max_length=128, description="Video clip ID whose underlying source to sample.")
    at_seconds: float = Field(ge=0.0, allow_inf_nan=False, description="Exact source timestamp in seconds to freeze into a reusable PNG snapshot.")

    @model_validator(mode="after")
    def _one_source(self):
        if (self.source_id is None) == (self.clip_id is None):
            raise ValueError("Specify exactly one source_id or clip_id.")
        return self


class TrackMotionArgs(BaseModel):
    model_config = ConfigDict(extra="forbid")
    source_id: UUID | None = Field(default=None, description="Fixed video snapshot ID to track.")
    clip_id: str | None = Field(default=None, min_length=1, max_length=128, description="Saved video clip ID whose source window to track.")
    mode: Literal["point", "planar"] = Field(
        default="point",
        description="'point': track one moving anchor [x, y] and output ready-to-use transform.position keyframes; 'planar': track a 4-corner moving plane/screen [tl, tr, br, bl] and output transform.corner_tl/tr/br/bl keyframes.",
    )
    anchor_xy: tuple[float, float] | None = Field(
        default=None,
        description="Required for mode='point': normalized [x, y] anchor in [0..1] at start of window.",
    )
    initial_corners: tuple[
        tuple[float, float], tuple[float, float], tuple[float, float], tuple[float, float]
    ] | None = Field(
        default=None,
        description="Required for mode='planar': initial 4-corner quad [top_left, top_right, bottom_right, bottom_left] in normalized [0..1] coordinates.",
    )
    start_seconds: float | None = Field(default=None, ge=0.0, allow_inf_nan=False, description="Source start second (defaults to clip's source in-point when clip_id is given, else 0).")
    end_seconds: float | None = Field(default=None, gt=0.0, allow_inf_nan=False, description="Source end second (defaults to clip's source out-point when clip_id is given).")
    sample_fps: float = Field(default=10.0, ge=2.0, le=24.0, allow_inf_nan=False)

    @model_validator(mode="after")
    def _validate_target(self):
        if (self.source_id is None) == (self.clip_id is None):
            raise ValueError("Specify exactly one source_id or clip_id.")
        if self.mode == "point" and self.anchor_xy is None:
            raise ValueError("mode='point' requires anchor_xy=[x, y] in [0, 1].")
        if self.mode == "planar" and self.initial_corners is None:
            raise ValueError("mode='planar' requires initial_corners=[tl, tr, br, bl] in [0, 1].")
        if self.start_seconds is not None and self.end_seconds is not None and self.end_seconds <= self.start_seconds:
            raise ValueError("end_seconds must exceed start_seconds.")
        return self


class SearchStickersArgs(BaseModel):
    model_config = ConfigDict(extra="forbid")
    query: str | None = Field(
        default=None,
        min_length=1,
        max_length=120,
        description="Keywords to browse expressive illustrated/doodle stickers (e.g. 'sparkle', 'travel plane', 'coffee', 'lightning', 'crown'). Returns a numbered visual contact sheet (#0..#7). Omit when importing a specific sticker_id.",
    )
    style: Literal["any", "illustrated", "doodle"] = Field(
        default="any",
        description="'any' (default), 'illustrated' (OpenMoji editorial color stickers), or 'doodle' (built-in hand-drawn comic/scrapbook doodles).",
    )
    limit: int = Field(default=8, ge=1, le=8)
    import_sticker_id: str | None = Field(
        default=None,
        min_length=3,
        max_length=80,
        description="Exact sticker_id returned by a previous search_stickers browse call (e.g. 'doodle:sparkle_burst' or 'openmoji:1F680') to save as a transparent PNG snapshot in the library.",
    )
    outline_px: int = Field(
        default=0,
        ge=0,
        le=24,
        description="Optional crisp white/colored die-cut sticker border thickness in pixels when importing.",
    )
    outline_color: str = Field(
        default="#FFFFFF",
        pattern=r"^#[0-9a-fA-F]{6}$",
        description="Die-cut border color hex when outline_px > 0.",
    )

    @model_validator(mode="after")
    def _browse_or_import(self):
        if not self.query and not self.import_sticker_id:
            raise ValueError("Provide either query (to browse with a contact sheet) or import_sticker_id (to save a chosen sticker).")
        return self


class SpeedCurvePointArg(BaseModel):
    model_config = ConfigDict(extra="forbid")
    output_progress: float = Field(ge=0.0, le=1.0, allow_inf_nan=False, description="Normalized clip output timeline progress [0..1].")
    source_progress: float = Field(ge=0.0, le=1.0, allow_inf_nan=False, description="Normalized source window progress [0..1] (may decrease for reverse/boomerang curves).")
    easing: Literal["linear", "ease_in", "ease_out", "ease_in_out"] = "ease_in_out"


class SetClipSpeedArgs(BaseModel):
    model_config = ConfigDict(extra="forbid")
    clip_id: str = Field(min_length=1, max_length=64)
    playback_rate: float | None = Field(
        default=None, ge=0.25, le=4.0, allow_inf_nan=False,
        description="Uniform speed multiplier [0.25..4.0]. Omit when using ramp_preset, curve, or reverse.",
    )
    reverse: bool = Field(
        default=False,
        description="Set true to play the clip's source window in reverse (end -> start) while keeping timeline duration.",
    )
    ramp_preset: SpeedRampPresetId | None = Field(
        default=None,
        description="Optional speed ramp preset ('ramp_in_slow', 'ramp_beat_dip', 'ramp_whip_out').",
    )
    curve: list[SpeedCurvePointArg] | None = Field(
        default=None, min_length=2, max_length=16,
        description="Optional custom normalized speed curve waypoints [{output_progress, source_progress, easing}] compiled into source_time_curve (supports reverse and boomerang).",
    )
    intensity: float = Field(
        default=1.0, ge=0.5, le=1.5, allow_inf_nan=False,
        description="Optional curve intensity multiplier [0.5..1.5] when ramp_preset is provided.",
    )
    preserve_pitch: bool | None = Field(default=None, description="Keep audio pitch unchanged when speeding/slowing (default true).")
    ripple: bool = Field(default=False, description="Shift downstream clips on the same track (uniform playback_rate only).")

    @model_validator(mode="after")
    def _validate_speed_mode(self):
        modes = sum(bool(v) for v in (self.playback_rate is not None, self.ramp_preset is not None, self.curve is not None, self.reverse))
        if modes != 1:
            raise ValueError("Provide exactly one of playback_rate, reverse=true, ramp_preset, or curve.")
        return self


_LEGACY_COLOR_GRADE_OPTIC_FIELDS = frozenset({
    "halation",
    "chromatic_aberration",
    "vignette",
    "grain",
    "bloom",
    "bloom_threshold",
    "anamorphic_streak",
    "anamorphic_tint",
    "surface_texture",
    "surface_opacity",
    "caption_scope",
})


def _prune_legacy_grade_optics_schema(schema: dict[str, Any]) -> None:
    """Keep SetColorGradeArgs pure color-only in LLM tool schema while still accepting legacy skill calls."""
    props = schema.get("properties")
    if isinstance(props, dict):
        for field in _LEGACY_COLOR_GRADE_OPTIC_FIELDS:
            props.pop(field, None)


class SetColorGradeArgs(BaseModel):
    model_config = ConfigDict(extra="forbid", json_schema_extra=_prune_legacy_grade_optics_schema)
    scope: Literal["composition", "clip"] = "composition"
    clip_id: str | None = Field(default=None, min_length=1, max_length=64)
    preset_id: ColorGradePresetId | None = Field(default=None, description="Optional color LUT preset (pure color & tone; does not overwrite set_post_process).")
    intensity: float | None = Field(default=None, ge=0.0, le=1.0, allow_inf_nan=False)
    exposure: float | None = Field(default=None, ge=-1.0, le=1.0, allow_inf_nan=False)
    contrast: float | None = Field(default=None, ge=-1.0, le=1.0, allow_inf_nan=False)
    saturation: float | None = Field(default=None, ge=-1.0, le=1.0, allow_inf_nan=False)
    temperature: float | None = Field(default=None, ge=-1.0, le=1.0, allow_inf_nan=False)
    tint: float | None = Field(default=None, ge=-1.0, le=1.0, allow_inf_nan=False)
    s_curve: float | None = Field(default=None, ge=0.0, le=1.0, allow_inf_nan=False, description="Filmic toe/shoulder S-curve roll-off [0..1].")
    shadows_tint: str | None = Field(default=None, pattern=r"^#[0-9a-fA-F]{6}$", description="3-way split-toning shadow tint hex (e.g. #103A4A).")
    highlights_tint: str | None = Field(default=None, pattern=r"^#[0-9a-fA-F]{6}$", description="3-way split-toning highlight tint hex (e.g. #FFE8CC).")
    # Legacy optics fields retained for backward-compatible validation (pruned from LLM schema above).
    halation: float | None = Field(default=None, ge=0.0, le=1.0, allow_inf_nan=False)
    chromatic_aberration: float | None = Field(default=None, ge=0.0, le=1.0, allow_inf_nan=False)
    bloom: float | None = Field(default=None, ge=0.0, le=1.0, allow_inf_nan=False)
    bloom_threshold: float | None = Field(default=None, ge=0.30, le=0.98, allow_inf_nan=False)
    anamorphic_streak: float | None = Field(default=None, ge=0.0, le=1.0, allow_inf_nan=False)
    anamorphic_tint: str | None = Field(default=None, pattern=r"^#[0-9a-fA-F]{6}$")
    surface_texture: SurfaceTextureKind | None = Field(default=None)
    surface_opacity: float | None = Field(default=None, ge=0.0, le=0.5, allow_inf_nan=False)
    caption_scope: PostProcessCaptionScope | None = Field(default=None)
    vignette: float | None = Field(default=None, ge=0.0, le=1.0, allow_inf_nan=False)
    grain: float | None = Field(default=None, ge=0.0, le=1.0, allow_inf_nan=False)
    clear: bool = False


class SetPostProcessArgs(BaseModel):
    model_config = ConfigDict(extra="forbid")
    preset_id: PostProcessPresetId | None = Field(
        default=None,
        description="Optional orthogonal optical/substrate preset: 'cinema_anamorphic', 'film_35mm', 'tactile_paper' (bloom=0), 'ink_rice_paper' (bloom=0), or 'vintage_analog'.",
    )
    intensity: float | None = Field(default=None, ge=0.0, le=1.0, allow_inf_nan=False, description="Master post-processing mix [0..1].")
    bloom: float | None = Field(default=None, ge=0.0, le=1.0, allow_inf_nan=False, description="Luminance-threshold dual-scale highlight bloom [0..1] (screen-blended, zero dark washout).")
    bloom_threshold: float | None = Field(default=None, ge=0.30, le=0.98, allow_inf_nan=False, description="Rec.709 luminance threshold for bloom [0.30..0.98], default 0.72.")
    anamorphic_streak: float | None = Field(default=None, ge=0.0, le=1.0, allow_inf_nan=False, description="Horizontal optical anamorphic streak strictly on super-bright peaks (>=0.88 luma) [0..1].")
    anamorphic_tint: str | None = Field(default=None, pattern=r"^#[0-9a-fA-F]{6}$", description="Optional hex tint for anamorphic streaks (e.g. #FFE299 or #7CC8FF).")
    halation: float | None = Field(default=None, ge=0.0, le=1.0, allow_inf_nan=False, description="Luminance-gated warm red-orange film halation [0..1].")
    chromatic_aberration: float | None = Field(default=None, ge=0.0, le=1.0, allow_inf_nan=False, description="Optical RGB edge fringing [0..1].")
    vignette: float | None = Field(default=None, ge=0.0, le=1.0, allow_inf_nan=False, description="Optical edge falloff vignette [0..1].")
    grain: float | None = Field(default=None, ge=0.0, le=1.0, allow_inf_nan=False, description="Deterministic silver-halide film grain (soft-light blend) [0..1].")
    surface_texture: SurfaceTextureKind | None = Field(default=None, description="Unified physical substrate across world layers: 'none', 'warm_paper', 'rice_paper', 'newsprint' (multiply), or 'film_matte' (soft-light).")
    surface_opacity: float | None = Field(default=None, ge=0.0, le=0.5, allow_inf_nan=False, description="Surface substrate strength [0..0.5]; defaults to 0.18 when surface_texture is set.")
    caption_scope: PostProcessCaptionScope | None = Field(default=None, description="Caption routing: 'exempt_captions' (default, keeps caption tracks sharp on HUD) or 'include_all'.")
    clear: bool = Field(default=False, description="Set true to clear all global post-processing back to razor-sharp pass-through without affecting color_grade.")


class InsertAdjustmentArgs(OnsetWindow):
    model_config = ConfigDict(extra="forbid")
    start_seconds: float | None = Field(default=None, ge=0, allow_inf_nan=False)
    end_seconds: float | None = Field(default=None, gt=0, allow_inf_nan=False)
    preset_id: ColorGradePresetId | None = Field(default=None, description="Optional color grade/optics preset applied to all layers below.")
    intensity: float | None = Field(default=None, ge=0.0, le=1.0, allow_inf_nan=False)
    exposure: float | None = Field(default=None, ge=-1.0, le=1.0, allow_inf_nan=False)
    contrast: float | None = Field(default=None, ge=-1.0, le=1.0, allow_inf_nan=False)
    saturation: float | None = Field(default=None, ge=-1.0, le=1.0, allow_inf_nan=False)
    temperature: float | None = Field(default=None, ge=-1.0, le=1.0, allow_inf_nan=False)
    tint: float | None = Field(default=None, ge=-1.0, le=1.0, allow_inf_nan=False)
    s_curve: float | None = Field(default=None, ge=0.0, le=1.0, allow_inf_nan=False)
    shadows_tint: str | None = Field(default=None, pattern=r"^#[0-9a-fA-F]{6}$")
    highlights_tint: str | None = Field(default=None, pattern=r"^#[0-9a-fA-F]{6}$")
    halation: float | None = Field(default=None, ge=0.0, le=1.0, allow_inf_nan=False)
    chromatic_aberration: float | None = Field(default=None, ge=0.0, le=1.0, allow_inf_nan=False)
    bloom_threshold: float | None = Field(default=None, ge=0.30, le=0.98, allow_inf_nan=False)
    anamorphic_streak: float | None = Field(default=None, ge=0.0, le=1.0, allow_inf_nan=False)
    anamorphic_tint: str | None = Field(default=None, pattern=r"^#[0-9a-fA-F]{6}$")
    surface_texture: SurfaceTextureKind | None = Field(default=None)
    surface_opacity: float | None = Field(default=None, ge=0.0, le=0.5, allow_inf_nan=False)
    vignette: float | None = Field(default=None, ge=0.0, le=1.0, allow_inf_nan=False)
    grain: float | None = Field(default=None, ge=0.0, le=1.0, allow_inf_nan=False)
    blur_px: float = Field(default=0.0, ge=0.0, le=60.0, allow_inf_nan=False, description="Backdrop Gaussian blur in px (e.g. frosted glass or blurred background behind titles).")
    bloom: float = Field(default=0.0, ge=0.0, le=1.0, allow_inf_nan=False)
    mask: InlineMaskArg | None = Field(default=None, description="Optional mask to turn this adjustment layer into a Resolve Power Window (e.g. feathered oval spotlight).")
    opacity: float = Field(default=1.0, ge=0.0, le=1.0, allow_inf_nan=False)
    blend_mode: BlendMode = "normal"
    layer: Literal["above_main", "below_captions", "top"] = "below_captions"
    layer_order: int | None = Field(default=None, ge=0)


class InspectSourceFramesArgs(BaseModel):
    model_config = ConfigDict(extra="forbid")
    source_id: UUID = Field(description="Prepared video snapshot_id returned by prepare_video_materials.")
    recheck_reason: str | None = Field(default=None, min_length=1, max_length=240,
        description="For the same frames, state the unresolved detail or new comparison that needs the pixels again.")
    timestamps_seconds: list[float] | None = Field(
        default=None,
        min_length=1,
        max_length=6,
        description="Optional specific timestamps in seconds (up to 6). Omit to sample 4–5 evenly spaced frames without overlays.",
    )


class VisualShot(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)
    subject: str = Field(min_length=1, max_length=1200, description="Subject, action, setting and any spoken words.")
    style: str = Field(min_length=1, max_length=1000, description="Visual style and color/film direction for this shot.")
    framing: str = Field(min_length=1, max_length=1000)
    lighting: str = Field(min_length=1, max_length=1000)
    material: str = Field(min_length=1, max_length=1000)
    camera: str = Field(min_length=1, max_length=1000, description="Camera position, trajectory and end framing.")

    def constructed_prompt(self) -> str:
        return "\n".join((self.subject, self.style, self.framing, self.lighting, self.material, self.camera))


class ImageShot(VisualShot):
    svg: str | None = Field(default=None, min_length=1, max_length=20000)
    evidence_snapshot_id: UUID | None = Field(default=None, description="Verified project webpage for brand facts.")
    ratio: Literal["16:9", "9:16", "1:1", "3:4", "4:3"] = "16:9"
    subject_reference_id: UUID | None = Field(
        default=None,
        description="Optional owned portrait/character image snapshot for face-preserving AI styling (MiniMax subject_reference).",
    )


class VideoShot(VisualShot):
    duration: Literal[4, 5, 6, 8] = 5
    first_frame_id: UUID | None = Field(default=None, description="Owned first-frame image snapshot.")
    last_frame_id: UUID | None = Field(default=None, description="Owned last-frame image snapshot.")
    generate_audio: bool = False
    ratio: Literal["16:9", "9:16", "1:1"] = "16:9"

    @model_validator(mode="after")
    def check_frames(self):
        if self.last_frame_id and not self.first_frame_id:
            raise ValueError("Select a first frame before the last frame.")
        return self


MAX_EXTRACT_SUBJECT_BATCH = 16


class ExtractSubjectItem(BaseModel):
    model_config = ConfigDict(extra="forbid")
    source_id: UUID | None = Field(default=None, description="Fixed image or video snapshot.")
    clip_id: str | None = Field(default=None, min_length=1, max_length=128,
                                description="Visual clip whose underlying source to extract.")
    at_seconds: float | None = Field(
        default=None, ge=0.0, allow_inf_nan=False,
        description="Optional single timestamp (video only) to extract one crisp still-frame transparent PNG or silhouette without processing the full video.",
    )
    start_seconds: float | None = Field(
        default=None, ge=0.0, allow_inf_nan=False,
        description="Optional source start second for extracting only a short window (video only).",
    )
    end_seconds: float | None = Field(
        default=None, gt=0.0, allow_inf_nan=False,
        description="Optional exclusive source end second for window extraction (video only).",
    )
    subject_mode: Literal["auto", "portrait", "object"] = Field(
        default="auto",
        description="'auto' (default): tries portrait matting first and automatically falls back to general salient object segmentation for non-human items; 'portrait': strictly isolate human portraits/hair; 'object': isolate any salient object (products, hardware, cups, vehicles, buildings, animals, collage props).",
    )
    output_style: Literal["alpha", "silhouette"] = Field(
        default="alpha",
        description="'alpha': transparent foreground cutout; 'silhouette': solid color subject silhouette (ideal for freeze-frame teasers).",
    )
    silhouette_color: str = Field(
        default="#FFFFFF", pattern=r"^#[0-9a-fA-F]{6}$",
        description="Fill color for output_style='silhouette' (or outline color when outline_px > 0).",
    )
    outline_px: int = Field(
        default=0, ge=0, le=32,
        description="Optional crisp sticker/cutout outline thickness in pixels.",
    )
    tight_crop: bool = Field(
        default=False,
        description="For still PNG cutouts or silhouettes, tightly crop the output to the isolated subject's alpha bounding box (+margin) so small or off-center subjects center and scale cleanly on canvas.",
    )

    @model_validator(mode="after")
    def one_source(self):
        if (self.source_id is None) == (self.clip_id is None):
            raise ValueError("Specify exactly one source_id or clip_id.")
        if self.at_seconds is not None and (self.start_seconds is not None or self.end_seconds is not None):
            raise ValueError("Choose either at_seconds (still frame) or start_seconds/end_seconds (video window), not both.")
        if self.start_seconds is not None and self.end_seconds is not None and self.end_seconds <= self.start_seconds:
            raise ValueError("end_seconds must exceed start_seconds.")
        return self


class ExtractSubjectArgs(BaseModel):
    model_config = ConfigDict(extra="forbid")
    items: list[ExtractSubjectItem] | None = Field(
        default=None,
        min_length=1,
        max_length=MAX_EXTRACT_SUBJECT_BATCH,
        description=f"Optional batch of 1..{MAX_EXTRACT_SUBJECT_BATCH} foreground extraction requests to run locally for zero credits. When provided, omit top-level source_id/clip_id.",
    )
    source_id: UUID | None = Field(default=None, description="Fixed image or video snapshot (single-item mode).")
    clip_id: str | None = Field(default=None, min_length=1, max_length=128,
                                description="Visual clip whose underlying source to extract (single-item mode).")
    at_seconds: float | None = Field(
        default=None, ge=0.0, allow_inf_nan=False,
        description="Optional single timestamp (video only) to extract one crisp still-frame transparent PNG or silhouette without processing the full video.",
    )
    start_seconds: float | None = Field(
        default=None, ge=0.0, allow_inf_nan=False,
        description="Optional source start second for extracting only a short window (video only).",
    )
    end_seconds: float | None = Field(
        default=None, gt=0.0, allow_inf_nan=False,
        description="Optional exclusive source end second for window extraction (video only).",
    )
    subject_mode: Literal["auto", "portrait", "object"] = Field(
        default="auto",
        description="'auto' (default): tries portrait matting first and automatically falls back to general salient object segmentation for non-human items; 'portrait': strictly isolate human portraits/hair; 'object': isolate any salient object (products, hardware, cups, vehicles, buildings, animals, collage props).",
    )
    output_style: Literal["alpha", "silhouette"] = Field(
        default="alpha",
        description="'alpha': transparent foreground cutout; 'silhouette': solid color subject silhouette (ideal for freeze-frame teasers).",
    )
    silhouette_color: str = Field(
        default="#FFFFFF", pattern=r"^#[0-9a-fA-F]{6}$",
        description="Fill color for output_style='silhouette' (or outline color when outline_px > 0).",
    )
    outline_px: int = Field(
        default=0, ge=0, le=32,
        description="Optional crisp sticker/cutout outline thickness in pixels.",
    )
    tight_crop: bool = Field(
        default=False,
        description="For still PNG cutouts or silhouettes, tightly crop the output to the isolated subject's alpha bounding box (+margin) so small or off-center subjects center and scale cleanly on canvas.",
    )

    @model_validator(mode="after")
    def validate_single_or_batch(self):
        if self.items is not None:
            if self.source_id is not None or self.clip_id is not None:
                raise ValueError("Specify either items (batch) or top-level source_id/clip_id (single), not both.")
            return self
        if (self.source_id is None) == (self.clip_id is None):
            raise ValueError("Specify exactly one source_id or clip_id (or pass items for batch extraction).")
        if self.at_seconds is not None and (self.start_seconds is not None or self.end_seconds is not None):
            raise ValueError("Choose either at_seconds (still frame) or start_seconds/end_seconds (video window), not both.")
        if self.start_seconds is not None and self.end_seconds is not None and self.end_seconds <= self.start_seconds:
            raise ValueError("end_seconds must exceed start_seconds.")
        return self

    def resolved_items(self) -> list[ExtractSubjectItem]:
        if self.items is not None:
            return list(self.items)
        return [
            ExtractSubjectItem(
                source_id=self.source_id,
                clip_id=self.clip_id,
                at_seconds=self.at_seconds,
                start_seconds=self.start_seconds,
                end_seconds=self.end_seconds,
                subject_mode=self.subject_mode,
                output_style=self.output_style,
                silhouette_color=self.silhouette_color,
                outline_px=self.outline_px,
                tight_crop=self.tight_crop,
            )
        ]


class GenerateImageArgs(BaseModel):
    model_config = ConfigDict(extra="forbid")
    shots: list[ImageShot] = Field(min_length=1, max_length=MAX_SHOTS_PER_BATCH)


class GenerateVideoArgs(BaseModel):
    model_config = ConfigDict(extra="forbid")
    shots: list[VideoShot] = Field(min_length=1, max_length=MAX_SHOTS_PER_BATCH)


class GenerateVoiceArgs(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)
    text: str = Field(
        min_length=1,
        max_length=9000,
        description=(
            "Complete, natural, well-structured spoken script with full sentences and smooth transitions between ideas. "
            "For a single-voice short film (up to ~60s), prefer recording the whole narration in ONE continuous take "
            "using MiniMax pause tags like '<#0.35#>' / '<#0.6#>' between beats rather than splitting into many "
            "one-sentence calls—this keeps cadence cohesive, gives one unified word axis, and avoids multi-clip seams. "
            "Split into separate calls only when changing voice/speed/emotion or leaving a long music-only break. "
            "Must read smoothly aloud on its own without visuals—never write telegraphic noun lists, comma-separated UI "
            "labels, or literal translations."
        ),
    )
    speed: float = Field(default=1.0, ge=0.5, le=2.0, exclude_if=lambda v: v == 1.0)
    emotion: VoiceEmotion | None = Field(default=None, exclude_if=lambda v: v is None)
    language: Literal["en", "zh", "fr", "de", "es", "it"]
    voice_id: str = Field(
        default="presenter_male",
        min_length=1,
        max_length=120,
        description="Permanent library voice_id UUID (from search_voices/design_voice), provider_voice_id, or verified stock voice ID.",
    )


class DesignVoiceArgs(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)
    name: str = Field(min_length=1, max_length=160, description="Reusable display name for this custom voiceprint.")
    prompt: str = Field(
        min_length=4,
        max_length=2000,
        description="Detailed acoustic/timbre description for MiniMax /voice_design (age, gender, cadence, warmth, register).",
    )
    preview_text: str = Field(
        min_length=4,
        max_length=500,
        description="Short natural preview sentence spoken to synthesize and persist the permanent reference audio.",
    )
    languages: list[str] = Field(
        default_factory=lambda: ["en"],
        min_length=1,
        max_length=8,
        description="Supported ISO language codes (e.g. ['en'], ['zh'], ['en', 'zh']).",
    )
    tone_tags: list[str] = Field(
        default_factory=list,
        max_length=12,
        description="Discovery tone tags (e.g. ['warm', 'founder', 'editorial']).",
    )
    compatible_styles: list[str] = Field(
        default_factory=list,
        max_length=8,
        description="Compatible CompositionStyle presets (e.g. ['vox_editorial', 'institutional_dark']).",
    )
    gender: str | None = Field(default=None, max_length=24)
    age_band: str | None = Field(default=None, max_length=32)
    description: str | None = Field(default=None, max_length=500)


class GenerateSfxArgs(BaseModel):
    model_config = ConfigDict(extra="forbid")
    sfx_id: str | None = Field(
        default=None,
        max_length=120,
        description="Permanent dsp_* recipe OR foley_*/sample slug from search_sfx_library (omit when using freeform `graph`).",
    )
    recipe_id: str | None = Field(
        default=None,
        max_length=84,
        description="Optional DSP recipe ID from search_sfx_library (alias for sfx_id without 'dsp_' prefix).",
    )
    at_seconds: float | None = Field(
        default=None,
        ge=0,
        allow_inf_nan=False,
        description="Timeline target timestamp in seconds. By default (anchor='auto'), onset sounds start here while risers/whooshes/swells automatically align their energy peak here.",
    )
    anchor: Literal["auto", "onset", "peak", "end"] = Field(
        default="auto",
        description="Placement anchor for at_seconds: 'auto' (default, follows catalog sync_cue), 'onset', 'peak', or 'end'.",
    )
    role: Literal["sfx", "foley", "ambience"] | None = Field(
        default=None,
        exclude_if=lambda v: v is None,
        description="Optional bus override ('sfx', 'foley', or 'ambience'). Auto-routes samples to 'foley' and ambience/looped sounds to 'ambience'.",
    )
    loop: bool | None = Field(
        default=None,
        exclude_if=lambda v: v is None,
        description="Seamless loop (auto-routes to ambience bus).",
    )
    pan: float = Field(
        default=0.0,
        ge=-1.0,
        le=1.0,
        allow_inf_nan=False,
        description="Stereo pan in [-1.0, 1.0], default 0.0.",
    )
    pitch_semitones: float | None = Field(
        default=None,
        ge=-12.0,
        le=12.0,
        allow_inf_nan=False,
        description="Optional pitch shift in semitones [-12, 12]. Leave unset for automatic micro-variation on repeated cues.",
    )
    tone: AudioTone = Field(
        default="none",
        description="One-knob tonal filter preset ('none', 'muffled', 'telephone', 'warm', 'crisp').",
    )
    params: dict[str, float | int] | None = Field(
        default=None,
        description="Preset overrides declared by search_sfx_library (used with DSP recipe_id/sfx_id, not custom graph).",
    )
    base_clip_id: str | None = Field(
        default=None, min_length=1, max_length=64,
        description="Existing SFX clip_id whose recipe, params, and seed to inherit before applying params overrides.",
    )
    seed: int | None = Field(default=None, ge=0, le=0xFFFFFFFF)
    gain_db: float | None = Field(
        default=None, ge=-48.0, le=12.0, allow_inf_nan=False,
        description="Relative creative trim in dB around the auto-calibrated bus baseline (default 0.0 dB; do not subtract -14.5 dB manually).",
    )
    graph: dict[str, Any] | None = Field(
        default=None,
        description=(
            "Freeform declarative SoundGraph DSP synthesis: {durationMs (25..60000), loopable?: boolean, layers (1..8 items of "
            "kind='oscillator'|'noise'|'fm'|'pluck'|'modal' with gain, envelope:{attackMs,decayMs,...}, optional filter/pan/startMs/durationMs; "
            "modal takes freqStart, ratios:[1,2.76,5.4], amps?, decaysMs?, strike?), optional drive, reverb, echo, reflections, glitch, width, highpass, lowpass}. "
            "Oscillator requires waveform (sine/triangle/sawtooth/square) and freqStart in Hz. "
            "reverb:{predelayMs:0..120,decaySec:0.05..4,dampHz:400..18000,mix:0..1}, "
            "echo:{delayMs,feedback,dampHz,mix}, reflections:{amount,taps:[{channel:0|1,delayMs,gain}]}. "
            "Omit unused fields."
        ),
    )
    label: str | None = Field(default=None, max_length=64, description="Optional short human label for custom graph SFX.")
    tune: SoundTuneArgs | None = None
    target_duration_ms: int | None = Field(default=None, ge=40, le=60000,
        description="Target duration in milliseconds. Explicit tune.length_scale takes precedence.")

    @model_validator(mode="after")
    def check_sound_selection(self):
        from app.editing.catalog import SOUND_RECIPE_CATALOG

        if self.recipe_id is not None:
            raw_recipe = self.recipe_id.removeprefix("dsp_")
            if raw_recipe not in SOUND_RECIPE_CATALOG:
                close = difflib.get_close_matches(raw_recipe, sorted(SOUND_RECIPE_CATALOG), n=3, cutoff=0.45)
                hint = f" Did you mean: {', '.join(close)}?" if close else ""
                raise ValueError(
                    f"Unknown sfx_id '{self.recipe_id}'.{hint} Call search_sfx_library first."
                )
            self.recipe_id = raw_recipe
        if self.sfx_id is not None:
            if self.sfx_id.startswith("dsp_"):
                recipe = self.sfx_id.removeprefix("dsp_")
                if recipe not in SOUND_RECIPE_CATALOG:
                    close = difflib.get_close_matches(recipe, sorted(SOUND_RECIPE_CATALOG), n=3, cutoff=0.45)
                    hint = f" Did you mean: {', '.join(close)}?" if close else ""
                    raise ValueError(
                        f"Unknown sfx_id '{self.sfx_id}'.{hint} Call search_sfx_library first."
                    )
                if self.recipe_id and self.recipe_id != recipe:
                    raise ValueError("sfx_id and recipe_id must select the same recipe.")
                self.recipe_id = recipe
            elif self.sfx_id in SOUND_RECIPE_CATALOG:
                # Allow bare DSP recipe name in sfx_id seamlessly.
                if self.recipe_id and self.recipe_id != self.sfx_id:
                    raise ValueError("sfx_id and recipe_id must select the same recipe.")
                self.recipe_id = self.sfx_id
            elif self.recipe_id is not None:
                raise ValueError("sfx_id and recipe_id must select the same sound.")
        if self.graph is not None and (self.recipe_id is not None or self.sfx_id is not None):
            raise ValueError("Choose either a preset (recipe_id/sfx_id) or a freeform SoundGraph (graph), not both.")
        if self.recipe_id is None and self.sfx_id is None and self.graph is None and self.base_clip_id is None:
            raise ValueError("Specify a sound sfx_id, recipe_id, freeform graph, or base_clip_id to revise.")
        return self


class EditAudioClipArgs(BaseModel):
    model_config = ConfigDict(extra="forbid")
    clip_id: str = Field(min_length=1, max_length=64)
    gain_db: float | None = Field(
        default=None, ge=-60, le=12, allow_inf_nan=False,
        description="Relative creative trim in dB around the auto-calibrated bus baseline (default 0.0 dB).",
    )
    source_id: UUID | None = Field(
        default=None,
        description="Replacement fixed audio snapshot ID for this clip only; preserves object_id and other instances.",
    )
    muted: bool | None = Field(default=None, description="Mute or unmute this audio clip.")
    loop: bool | None = Field(default=None, description="Enable or disable seamless single-clip looping.")
    pan: float | None = Field(default=None, ge=-1.0, le=1.0, allow_inf_nan=False, description="Stereo pan in [-1.0, 1.0].")
    pitch_semitones: float | None = Field(default=None, ge=-12.0, le=12.0, allow_inf_nan=False, description="Pitch shift in semitones [-12, 12].")
    tone: AudioTone | None = Field(default=None, description="One-knob tonal filter preset ('none', 'muffled', 'telephone', 'warm', 'crisp').")
    duck_mode: AudioDuckMode | None = Field(default=None, description="Auto-ducking override ('auto' or 'none').")
    fade_in_seconds: float | None = Field(
        default=None, ge=0.0, le=10.0, allow_inf_nan=False,
        description="Smooth audio fade-in duration from clip start (0 removes fade-in).",
    )
    fade_out_seconds: float | None = Field(
        default=None, ge=0.0, le=10.0, allow_inf_nan=False,
        description="Smooth audio fade-out duration into clip end (0 removes fade-out).",
    )

    @model_validator(mode="after")
    def check_change(self):
        if all(
            v is None
            for v in (
                self.gain_db,
                self.source_id,
                self.muted,
                self.loop,
                self.pan,
                self.pitch_semitones,
                self.tone,
                self.duck_mode,
                self.fade_in_seconds,
                self.fade_out_seconds,
            )
        ):
            raise ValueError("Provide at least one audio property or fade to edit.")
        return self


_TRANSITION_DESCRIPTION = (
    "Cut on rhythm with whip_pan, whip_pan_up, zoom_through, zoom_pull or glitch_slice. "
    "Dissolve for mood with crossfade, luma_fade, dip_to_black, dip_to_white or film_flash. "
    "Reveal geometry with wipe_reveal, split_open or iris_focus. "
    "For a fade to black at the final cut, prefer dip_to_black over animating a black rectangle."
)


class TransitionPatch(BaseModel):
    model_config = ConfigDict(extra="forbid")
    from_clip_id: str = Field(min_length=1, max_length=64, description="Outgoing clip_id on the visual track.")
    to_clip_id: str = Field(min_length=1, max_length=64, description="Adjacent incoming clip_id on the same visual track.")
    kind: TransitionKind = Field(
        default="crossfade",
        description=_TRANSITION_DESCRIPTION,
    )
    duration_seconds: float = Field(
        default=0.4, ge=0.1, le=2.0, allow_inf_nan=False,
        description="Centered transition overlap duration in seconds (typically 0.35-0.5s).",
    )


class SetTransitionArgs(BaseModel):
    model_config = ConfigDict(extra="forbid")
    from_clip_id: str | None = Field(default=None, min_length=1, max_length=64, description="Outgoing visual clip_id (may be on a different visual track from to_clip_id as long as they meet at the cut).")
    to_clip_id: str | None = Field(default=None, min_length=1, max_length=64, description="Adjacent incoming visual clip_id meeting from_clip_id at the cut.")
    kind: TransitionKind = Field(
        default="crossfade",
        description=_TRANSITION_DESCRIPTION,
    )
    duration_seconds: float = Field(
        default=0.4, ge=0.1, le=2.0, allow_inf_nan=False,
        description="Centered transition overlap duration in seconds (typically 0.35-0.5s).",
    )
    transitions: list[TransitionPatch] | None = Field(
        default=None,
        min_length=1,
        max_length=20,
        description="Batch list of transitions to apply atomically in one version instead of calling set_transition repeatedly.",
    )

    @model_validator(mode="after")
    def _validate_target(self):
        if self.transitions:
            return self
        if not self.from_clip_id or not self.to_clip_id:
            raise ValueError("Provide either (from_clip_id and to_clip_id) or a non-empty transitions list.")
        return self


class PreviewArgs(BaseModel):
    model_config = ConfigDict(extra="forbid")
    ranges: list[PreviewWindow] | None = Field(default=None, min_length=1,
        description="Omit to watch the entire saved film (recommended before export). Supply a 1–4s window to inspect fast motion at native full frame rate (1280px), or when the user asks to play an excerpt in Chat.")
    inspect_seconds: list[float] | None = Field(default=None, min_length=1, max_length=4,
        description="Exact timeline timestamps (1–4 seconds) to capture as crisp 1280px individual microscope frames without re-encoding full MP4 (ideal for checking rigid collisions, typography edges, or dense charts).")
    emit_clip: bool = Field(default=False, description="Publish playable MP4 in Chat when the user asks for inline playback.")


PreviewRangeArgs = PreviewArgs


class ConfigureTimelineArgs(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)
    name: str | None = Field(default=None, min_length=1, max_length=120)
    aspect: Literal["16:9", "9:16", "1:1", "3:4"] | None = None
    fps: int | None = Field(
        default=None, ge=1, le=120,
        description="Timeline frame rate. Default 60 for silky UI motion, typography, and ads; "
                    "use 24 for cinematic/brand storytelling; use 30 only when matching 30fps live footage or requested by the user.",
    )
    caption_font_id: FontId | None = None
    accent_color: str | None = Field(
        default=None,
        pattern=r"^#[0-9a-fA-F]{6}$",
        description="Optional hex accent color override (contrast-checked automatically against canvas/surface).",
    )
    canvas_bg: str | None = Field(
        default=None, validation_alias=AliasChoices("canvas_bg", "background"),
        pattern=r"^#[0-9a-fA-F]{6}$",
        description="Optional hex brand canvas background color override (e.g. from website CSS css_facts.canvas_bg); light/dark theme and ink contrast adapt automatically.",
    )
    backdrop_style: BackdropStyle | None = Field(
        default=None,
        description="Optional backdrop texture. Use clean for a flat canvas.",
    )
    theme: Literal["dark", "light"] | None = Field(
        default=None,
        description="Optional light/dark polarity override.",
    )
    update_captions: bool = Field(
        default=True,
        description="When true (default), update derived captions to match the timeline's caption tokens while preserving independent user-edited captions and non-caption text.",
    )


def _repair_text_spans(text, spans):
    from app.editing.schemas import TextSpan

    joined = "".join(span.text for span in spans)
    if joined == text:
        return spans
    repaired = []
    cursor = 0
    for index, span in enumerate(spans):
        start = text.find(span.text, cursor)
        gap = text[cursor:start]
        if start < 0 or (gap and not gap.isspace()):
            raise ValueError(f"Span {index} at character {cursor}: expected {text!r}, joined {joined!r}")
        if gap:
            repaired.append(TextSpan(text=gap))
        repaired.append(span)
        cursor = start + len(span.text)
    tail = text[cursor:]
    if tail and not tail.isspace():
        raise ValueError(f"Spans ended at character {cursor}: expected {text!r}, joined {joined!r}")
    return repaired + ([TextSpan(text=tail)] if tail else [])


class _EditorTextTreatment(TextTreatment):
    preset_id: TextStylePresetId | None = Field(
        default=None,
        description=(
            "Optional curated caption preset (auto-adapts light/dark, freely overridable): "
            "'clean' (borderless: soft shadow on dark, zero-shadow ink on light), "
            "'outline' (bold white + crisp dark stroke for busy footage), "
            "'yellow_pop' (bold yellow + dark stroke for shorts/hooks), "
            "'glass' (frosted backdrop-blur pill), 'subtitle_box' (classic translucent dark bar), "
            "'label_strip' (tight per-line editorial/highlighter strip). Omit to hand-style freely."
        ),
    )
    karaoke: bool | None = Field(
        default=None,
        description="Enable or disable word-by-word active highlight animation on derived captions, orthogonal to any preset or custom styling.",
    )
    highlight_color: str | None = Field(
        default=None, pattern=r"^#[0-9a-fA-F]{6}$",
        description="Active word color for karaoke=true. Defaults to the current style accent or #FACC15.",
    )

    @field_validator("spans", mode="before")
    @classmethod
    def _plain_spans(cls, value):
        if isinstance(value, list):
            return [{"text": span} if isinstance(span, str) else span for span in value]
        return value


class AlignedCaptionLineArgs(BaseModel):
    model_config = ConfigDict(extra="forbid")

    text: Annotated[str, StringConstraints(strip_whitespace=False)] = Field(
        min_length=1,
        max_length=600,
        description="Caption text for one cue. Use actual line breaks for bilingual subtitles (line 1 = spoken language matching audio, line 2 = translation), never literal backslash-n.",
    )
    spans: list[TextSpan] | None = Field(
        default=None,
        max_length=32,
        description="Optional inline spans for highlighting keywords (e.g. yellow emphasis on key terms) within this cue.",
    )

    @field_validator("spans", mode="before")
    @classmethod
    def _plain_spans(cls, value):
        if isinstance(value, list):
            return [{"text": span} if isinstance(span, str) else span for span in value]
        return value

    @model_validator(mode="after")
    def _validate_spans(self):
        if self.spans:
            self.spans = _repair_text_spans(self.text, self.spans)
        return self


class InsertTextArgs(OnsetWindow, _EditorTextTreatment, _SpatialLayer):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)
    text: Annotated[str, StringConstraints(strip_whitespace=False)] | None = Field(
        default=None, min_length=1, max_length=600,
        description=(
            "Direct text content. Use actual line breaks for multi-line titles or bilingual subtitles, "
            "never literal backslash-n. Mutually exclusive with from_audio_clip_id."
        ),
    )

    @field_validator("text", mode="before")
    @classmethod
    def _coerce_scalar_text(cls, value: Any) -> Any:
        if isinstance(value, (int, float)) and not isinstance(value, bool):
            return str(value)
        return value
    start_seconds: float | None = Field(
        default=None, ge=0, allow_inf_nan=False,
        description="Required in direct text mode: inclusive start time on timeline.",
    )
    end_seconds: float | None = Field(
        default=None, gt=0, allow_inf_nan=False,
        description="Required in direct text mode: exclusive end time on timeline.",
    )
    from_audio_clip_id: str | None = Field(
        default=None, min_length=1, max_length=64,
        description="Narration-aligned caption mode: existing audio/speech/video clip_id with READY/ALIGNED narration alignment or ASR words to generate a full derived caption track. Mutually exclusive with text.",
    )
    lines: list[AlignedCaptionLineArgs] | None = Field(
        default=None, min_length=1, max_length=120,
        description="Optional director-segmented or bilingual caption lines aligned monotonically against from_audio_clip_id's measured word axis. Shares one unified base font_size/preset/box across the film while preserving per-line keyword spans.",
    )
    role: Literal["title", "caption"] = Field(
        default="title",
        description="Visual track role in direct text mode ('title' or 'caption'). Always 'caption' in from_audio_clip_id mode.",
    )
    position: TextPosition | None = Field(
        default=None,
        description="Safe-area placement ('bottom', 'top', 'center', 'bottom_left', 'top_left', 'bottom_right', 'top_right'). Defaults to 'bottom' for captions and 'center' for titles.",
    )
    box: CanvasBoxArg | None = Field(
        default=None,
        description="Canvas px or explicit '%' strings for x, y, width, height. Overrides position.",
    )
    rotation: float | None = Field(
        default=None,
        ge=-180.0,
        le=180.0,
        allow_inf_nan=False,
        description="Optional static text tilt/rotation in degrees (e.g. -6 for playful handwritten vlog titles).",
    )
    font_id: FontId | None = Field(
        default=None,
        description="Optional independent font family ID (including caveat for Latin handwriting and lxgw-wenkai for Chinese).",
    )
    font_size: int | None = Field(default=None, gt=0, le=400, description="Optional font size in canvas pixels.")
    weight: Literal[400, 500, 600, 700, 800, 900] | None = Field(default=None, description="Optional font weight (400..900).")
    letter_spacing: _Tracking
    line_height: float | None = Field(default=None, gt=0.5, le=3.0, allow_inf_nan=False, description="Optional line-height multiplier (e.g. 1.15).")
    text_transform: Literal["none", "uppercase"] | None = None
    color: str | None = Field(default=None, pattern=r"^#[0-9a-fA-F]{6}$", description="Optional text fill hex color override.")
    background: str | None = Field(default=None, pattern=r"^#[0-9a-fA-F]{6}$", description="Optional pill/chip background hex color.")
    background_mode: TextBackgroundMode | None = Field(default=None, description="Backplate shape: box or pill.")
    background_opacity: float | None = Field(default=None, ge=0.0, le=1.0, description="Optional background opacity in [0, 1].")
    background_radius: float | None = Field(default=None, ge=0.0, le=999.0, allow_inf_nan=False, description="Optional background corner radius in px.")
    background_padding: tuple[float, float] | None = Field(default=None, description="Optional [px_x, px_y] background padding.")
    align: Literal["left", "center", "right"] | None = Field(default=None, description="Optional horizontal text alignment.")
    secondary_line_scale: float | None = Field(
        default=None, ge=0.4, le=1.0,
        description="Optional scale factor for line 2+ in single-clip bilingual subtitles (e.g. 0.72).",
    )
    post_process_bypass: bool = Field(
        default=False,
        description="Set true ONLY for topmost text overlays on the HUD stage above all world-stage clips (immune to global post-processing; captions are already exempt by default).",
    )
    blur_px: float | None = Field(default=None, ge=0.0, le=60.0, allow_inf_nan=False, exclude_if=lambda v: v is None, description="Optional Gaussian focus blur in px (0..60); animatable via animate_object(property='filter.blur') for cinematic rack-focus.")

    @model_validator(mode="after")
    def _validate_mode(self):
        if self.spans and self.text is None:
            self.text = "".join(span.text for span in self.spans)
        has_text = self.text is not None
        has_audio = self.from_audio_clip_id is not None
        if self.lines is not None and not has_audio:
            raise ValueError("lines requires from_audio_clip_id.")
        if self.spans:
            if not has_text:
                raise ValueError("Spans require direct text.")
            self.spans = _repair_text_spans(self.text, self.spans)
        if has_text == has_audio:
            raise ValueError("Provide either direct text (with start_seconds/end_seconds) or from_audio_clip_id, not both.")
        if has_text:
            if self.end_seconds is not None and self.start_seconds is not None and self.end_seconds <= self.start_seconds:
                raise ValueError("end_seconds must exceed start_seconds.")
        else:
            if self.start_seconds is not None or self.end_seconds is not None:
                raise ValueError("from_audio_clip_id mode derives cue timings automatically; omit start_seconds/end_seconds.")
        return self


class EditTextArgs(_EditorTextTreatment):
    parent_clip_id: _EditParent | None = None
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)
    scope: Literal["clip", "clips", "scenes", "track", "all_derived_captions"] = Field(
        description="Target scope: 'clip' (single clip_id), 'clips' (batch clip_ids array), 'scenes' (all text/captions in scene_ids array), 'track' (all TextObjects on track_id), or 'all_derived_captions' (all derived captions only)."
    )
    clip_id: str | None = Field(
        default=None, min_length=1, max_length=64,
        description="Required when scope='clip'. Exact TextObject clip ID.",
    )
    clip_ids: list[str] | None = Field(
        default=None, min_length=1, max_length=64,
        description="Required when scope='clips'. Batch list of TextObject clip IDs updated atomically in one version.",
    )
    scene_ids: list[str] | None = Field(
        default=None, min_length=1, max_length=32,
        description="Required when scope='scenes'. Batch list of scene IDs whose captions/text are updated atomically in one version.",
    )
    track_id: str | None = Field(
        default=None, min_length=1, max_length=64,
        description="Required when scope='track'. Exact visual track ID.",
    )
    text: Annotated[str, StringConstraints(strip_whitespace=False)] | None = Field(
        default=None, min_length=1, max_length=600,
        description=(
            "Optional updated text content (scope='clip' only). Use actual line breaks for multi-line titles "
            "or bilingual subtitles, never literal backslash-n. Automatically rebuilds karaoke word animations if active."
        ),
    )

    @field_validator("text", mode="before")
    @classmethod
    def _coerce_scalar_text(cls, value: Any) -> Any:
        if isinstance(value, (int, float)) and not isinstance(value, bool):
            return str(value)
        return value
    keep_derived: bool = Field(
        default=False,
        description="When editing text on a derived caption, set false (default) to promote it to independent (protecting manual edits), or true to keep it derived (e.g. appending a bilingual translation line that still follows style switches).",
    )
    font_id: FontId | None = Field(
        default=None,
        description="Optional independent font family ID (including caveat for Latin handwriting and lxgw-wenkai for Chinese).",
    )
    color: str | None = Field(
        default=None, pattern=r"^#[0-9a-fA-F]{6}$",
        description="Optional text fill hex color override.",
    )
    font_size: int | None = Field(
        default=None, gt=0, le=400,
        description="Optional font size override in canvas pixels.",
    )
    weight: Literal[400, 500, 600, 700, 800, 900] | None = None
    letter_spacing: _Tracking
    line_height: float | None = Field(default=None, gt=0.5, le=3.0, allow_inf_nan=False)
    text_transform: Literal["none", "uppercase"] | None = None
    background: str | None = Field(
        default=None, pattern=r"^#[0-9a-fA-F]{6}$",
        description="Optional background pill/chip hex color override.",
    )
    clear_background: bool = Field(
        default=False,
        description="Set true to clear background fill, padding, radius, and border back to transparent defaults.",
    )
    background_mode: TextBackgroundMode | None = Field(
        default=None,
        description="Backplate shape: box or pill.",
    )
    background_opacity: float | None = Field(
        default=None, ge=0.0, le=1.0,
        description="Optional background opacity in [0, 1].",
    )
    background_radius: float | None = Field(default=None, ge=0.0, le=999.0, allow_inf_nan=False)
    background_padding: tuple[float, float] | None = None
    align: Literal["left", "center", "right"] | None = Field(
        default=None,
        description="Optional horizontal text alignment override.",
    )
    secondary_line_scale: float | None = Field(
        default=None, ge=0.4, le=1.0,
        description="Optional scale factor for line 2+ in single-clip bilingual subtitles (e.g. 0.72).",
    )
    position: TextPosition | None = Field(
        default=None,
        description="Optional safe-area position update ('bottom', 'top', 'center', 'bottom_left', 'top_left', 'bottom_right', 'top_right'); updates LayoutBox and resets static transform x/y to 0.",
    )
    box: CanvasBoxArg | None = Field(
        default=None,
        description="Canvas px or explicit '%' strings for x, y, width, height. Overrides position.",
    )
    rotation: float | None = Field(
        default=None,
        ge=-180.0,
        le=180.0,
        allow_inf_nan=False,
        description="Optional static text tilt/rotation in degrees.",
    )
    rotate_x: float | None = Field(default=None, ge=-180, le=180, exclude_if=lambda v: v is None, description="Pitch in degrees. Mutually exclusive with corner_pin.")
    rotate_y: float | None = Field(default=None, ge=-180, le=180, exclude_if=lambda v: v is None, description="Yaw in degrees. Mutually exclusive with corner_pin.")
    perspective: float | None = Field(default=None, ge=200, le=5000, exclude_if=lambda v: v is None, description="Perspective distance in px.")
    z: float | None = Field(default=None, ge=-10000.0, le=10000.0, allow_inf_nan=False, exclude_if=lambda v: v is None, description="Static transform Z depth offset in px (+ closer, - further back in 3D space).")
    blur_px: float | None = Field(default=None, ge=0.0, le=60.0, allow_inf_nan=False, exclude_if=lambda v: v is None, description="Optional Gaussian focus blur in px (0..60); animatable via animate_object(property='filter.blur') for cinematic rack-focus.")
    corner_pin: CornerPinArg | None = Field(
        default=None,
        exclude_if=lambda v: v is None,
        description="Set 3D four-corner perspective pin [top_left, top_right, bottom_right, bottom_left] in normalized [-1, 2], '25%', or '320px'. Mutually exclusive with non-zero rotate_x/rotate_y.",
    )
    clear_corner_pin: bool = Field(default=False, exclude_if=lambda v: not v)
    post_process_bypass: bool | None = Field(
        default=None,
        description="Toggle HUD-stage post-processing bypass on targeted text clips.",
    )

    @model_validator(mode="after")
    def _validate_edit(self):
        if self.spans and self.scope != "clip":
            raise ValueError("Spans require one target clip.")
        if self.text is not None and self.scope != "clip":
            raise ValueError("Editing text content requires scope='clip'.")
        if self.spans and self.text is not None:
            self.spans = _repair_text_spans(self.text, self.spans)
        if self.clear_background and self.background is not None:
            raise ValueError("Provide either background or clear_background=True, not both.")
        if self.clear_corner_pin and self.corner_pin is not None:
            raise ValueError("Provide either corner_pin or clear_corner_pin=True, not both.")
        if self.corner_pin is not None and ((self.rotate_x or 0) != 0 or (self.rotate_y or 0) != 0):
            raise ValueError(
                "corner_pin defines an explicit 3D perspective quad and cannot be combined with rotate_x/rotate_y"
            )
        return self


class InspectTimelineArgs(BaseModel):
    model_config = ConfigDict(extra="forbid")
    offset: int = Field(default=0, ge=0, description="First clip index, starting at zero.")
    version_id: UUID | None = Field(default=None, description="Optional specific saved composition_version_id to inspect instead of the current head.")


class ClipArgs(BaseModel):
    model_config = ConfigDict(extra="forbid")
    clip_id: str = Field(min_length=1, max_length=64)


class InspectClipArgs(ClipArgs):
    clip_id: str = Field(min_length=1, max_length=72)
    audio_start_s: float | None = Field(default=None, ge=0, allow_inf_nan=False,
        description="Optional inclusive source-second start for lossless measured audio events inside this clip.")
    audio_end_s: float | None = Field(default=None, gt=0, allow_inf_nan=False,
        description="Optional exclusive source-second end for lossless measured audio events inside this clip.")
    min_onset_strength: float | None = Field(default=None, ge=0.0, le=1.0, allow_inf_nan=False,
        description="Optional minimum onset strength [0..1] filter when reading audio onsets.")
    include_word_timings: bool = Field(default=False,
        description="Read absolute composition seconds for every audible ASR or aligned narration word, gaps and speaking intervals.")


class SplitClipArgs(ClipArgs, OnsetAnchor):
    onset_index: OnsetIndex | None = Field(None, exclude_if=lambda v: v is None)

    @model_validator(mode="after")
    def one_cut(self):
        if (self.time is None) == (self.onset_index is None):
            raise ValueError("Choose a clip-local time or an onset_index.")
        return self

    time: float | None = Field(
        None, gt=0, allow_inf_nan=False, description="Seconds from the start of this clip."
    )


class TemporalTargetArgs(BaseModel):
    model_config = ConfigDict(extra="forbid")
    clip_id: str | None = Field(None, min_length=1, max_length=64, exclude_if=lambda v: v is None)
    scene_id: str | None = Field(None, min_length=1, max_length=64, exclude_if=lambda v: v is None)
    clip_ids: list[str] | None = Field(None, max_length=256, exclude_if=lambda v: v is None)
    scene_ids: list[str] | None = Field(None, max_length=256, exclude_if=lambda v: v is None)
    ripple: Literal["none", "forward"] = Field("none", exclude_if=lambda v: v == "none")

    @model_validator(mode="after")
    def require_target(self):
        if not (self.clip_id or self.scene_id or self.clip_ids or self.scene_ids):
            raise ValueError("Specify at least one clip or scene ID.")
        return self

    def edit_target(self) -> EditTarget:
        if not (self.clip_ids or self.scene_ids):
            if self.clip_id and not self.scene_id:
                return EditTarget(kind="clip", id=self.clip_id)
            if self.scene_id and not self.clip_id:
                return EditTarget(kind="scene", id=self.scene_id)
        return EditTarget(kind="selection",
                          clip_ids=([self.clip_id] if self.clip_id else []) + (self.clip_ids or []),
                          scene_ids=([self.scene_id] if self.scene_id else []) + (self.scene_ids or []))


class TrimClipArgs(ClipArgs):
    ripple: Literal["none", "forward"] = Field("none", exclude_if=lambda v: v == "none")
    start: float | None = Field(
        None,
        ge=0,
        allow_inf_nan=False,
        description="First clip-local second to keep. Defaults to zero.",
    )
    end: float | None = Field(
        None,
        gt=0,
        allow_inf_nan=False,
        description="Exclusive clip-local end to keep. Defaults to the clip duration.",
    )

    @model_validator(mode="after")
    def check_window(self):
        if self.start is None and self.end is None:
            raise ValueError("Specify a boundary to trim.")
        if self.end is not None and self.end <= (self.start or 0):
            raise ValueError("The retained window must have a positive duration.")
        return self


class MoveClipArgs(TemporalTargetArgs):
    time: float = Field(
        ge=0, allow_inf_nan=False, validation_alias=AliasChoices("start_seconds", "time"),
        description="New absolute start of the earliest target in composition seconds."
    )


EditItem = TypeVar("EditItem", bound=BaseModel)
MAX_TRACK_EDIT_ITEMS = 128


class TrackEdit(BaseModel, Generic[EditItem]):
    """Unified single-or-batch edit wrapper with a flat single-branch JSON schema."""

    model_config = ConfigDict(extra="forbid")
    items: list[EditItem] = Field(
        min_length=1,
        max_length=MAX_TRACK_EDIT_ITEMS,
        description=f"1–{MAX_TRACK_EDIT_ITEMS} edits committed atomically in one version (a single flat edit object is also accepted).",
    )

    @model_validator(mode="before")
    @classmethod
    def _parse_single_or_batch(cls, value):
        if isinstance(value, dict) and "items" not in value:
            return {"items": [value]}
        if isinstance(value, BaseModel) and not isinstance(value, TrackEdit):
            return {"items": [value]}
        return value


TrackEditItems = TrackEdit


def _editor_tool(name, description, args, key, *, receipt_kind=None):
    if issubclass(args, TrackEdit):
        description += f" Accepts a single edit or items[1..{MAX_TRACK_EDIT_ITEMS}] in one atomic version."
    return ChatTool(
        name,
        description,
        args,
        terminal=False,
        batchable=name != "export_video",
        independent_media=name in {"extract_subject", "generate_voice", "generate_music", "generate_video", "generate_image"},
        snapshot_read=name in {"inspect_timeline", "inspect_clip"},
        presentation=ToolPresentation(
            kind="read",
            active_key="chat.activity." + key,
            done_key="chat.activity." + key + "Done",
            receipt_kind=receipt_kind,
        ),
    )


class TemplateSlotBinding(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)

    slot: str = Field(
        min_length=1,
        max_length=80,
        description="Slot code ('[01]'), clip_id, or shared media source_group ('media_01'). Binding a source_group updates every linked slot sharing that photo (e.g. cover mosaic, seasonal spread, and finale filmstrip).",
    )
    asset_id: UUID | None = Field(
        default=None,
        description="Uploaded project/library visual Asset ID to bind into this media slot.",
    )
    source_id: UUID | None = Field(
        default=None,
        description="Prepared SourceSnapshot ID to bind into this media slot (from fixed_media, import_stock_media, or extract_subject).",
    )
    text: str | None = Field(
        default=None,
        max_length=400,
        description="Replacement copy for a text slot.",
    )
    font_family: str | None = Field(
        default=None,
        max_length=80,
        description="Optional font_family override for a text slot (e.g. 'Noto Serif SC' or 'LXGW WenKai' when replacing English copy with Chinese).",
    )
    remove: bool = Field(
        default=False,
        description="Set true to cleanly remove an optional clip slot instead of keeping its placeholder.",
    )


class InstantiateTemplateArgs(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)

    name: str | None = Field(
        default=None,
        max_length=120,
        description="Optional title for the instantiated composition.",
    )
    slot_bindings: list[TemplateSlotBinding] = Field(
        default_factory=list,
        max_length=120,
        description="List of slot or source_group replacements applied atomically during instantiation (photos/videos via asset_id or source_id, text via text, or remove=true).",
    )
    propagate_shared: bool = Field(
        default=True,
        description="When true (default), binding a media slot automatically propagates to sibling slots sharing the same source_group unless overridden.",
    )


EDITOR_TOOLS = (
    _editor_tool(
        "export_video",
        "Deliver the selected previewed version as a 1080p MP4 in Chat. Approved new films include export unless limited to a draft. "
        "By default, attach a bespoke standalone editorial cover PNG via cover_frame (HTML + Tailwind v4 + global @theme tokens + crisp speaker/product image + bold hook headline, no dialogue captions) "
        "so the delivered card, share preview, downloadable cover PNG, and MP4 file thumbnail (attached_pic) look Instagram/YouTube-ready without altering 0:00 playback. Billing follows user settings.",
        ExportVideoArgs, "exportVideo",
    ),
    _editor_tool(
        "insert_program",
        "Create or replace a unified HTML stage clip (DOM/CSS/CSS 3D/Tailwind v4 @theme/inline <svg>/d3/rough/<canvas> 2D/WebGL Three.js with ctx.libs.THREE, ctx.libs.RoomEnvironment, ctx.getThreeRenderer, ctx.createStudioEnv) in place — either a full-canvas scene stage (omit layout) or a clickable local component (layout in canvas px or '%', optional parent_clip_id). Supports asset_ids and frame-synced video_slots / <div data-video-slot>. Pass clip_id or match the same layer and [start_seconds, end_seconds] window (±2f) to update in place.",
        TrackEdit[InsertProgramArgs], "insertProgram",
    ),
    _editor_tool(
        "insert_visual",
        "Place a fixed project image OR video snapshot for a timeline window (PiP/split/fullscreen/custom box, crop, rounded corners/border/shadow/device_frame/glow_color+glow_px, blend_mode, flip, 3D rotate_x/rotate_y or corner_pin, playback_rate, post_process_bypass, plus optional inline mask, motion_preset, color_grade).",
        TrackEdit[InsertVisualArgs], "insertVisual",
    ),
    _editor_tool(
        "insert_burst_montage",
        "Expand a list of visual sources across a timeline window (seconds or onset indices) into contiguous rapid cuts driven by fixed frame steps (e.g. 2–4 frames per flash), sub-beat divisions, or measured onsets—with optional layout box, polygon/blinds mask, and periodic visual FX strobes. Compiles into ordinary editable clips.",
        InsertBurstMontageArgs, "insertBurstMontage",
    ),
    _editor_tool(
        "update_visual",
        "Patch appearance or static transform (layout_preset/box, x/y/scale/rotation, rotate_x/rotate_y/perspective or corner_pin, flip_x/flip_y, opacity, blend_mode, parent_clip_id, velocity_blur, post_process_bypass on any visual clip; plus crop, corner_radius/border/shadow/device_frame/glow_color+glow_px, fit, or video muted/gain_db on media clips) in place.",
        TrackEdit[UpdateVisualArgs], "updateVisual",
    ),
    _editor_tool(
        "set_layer_order",
        "Move a visual clip's stacking layer ('above'/'below' a reference_clip_id, 'to_back', or 'below_captions'), protecting subtitles.",
        TrackEdit[SetLayerOrderArgs], "setLayerOrder",
    ),
    _editor_tool(
        "animate_object",
        "Animate one clip or cascade clip_ids with stagger_seconds. Use a preset, custom keys (spring/Bezier), seeded wiggle, or velocity_blur; pass mode='upsert' to add exit or mid-clip keyframes without replacing existing animations.",
        TrackEdit[AnimateObjectArgs], "animateObject",
    ),
    _editor_tool(
        "set_camera",
        "Pan, zoom, dolly (z), roll or tilt the world around normalized focus_xy points, focus_clip_id, or unclamped 3D pan_px. Captions and HUD stay fixed. Use shots in timeline seconds, optional handheld wiggle, or clear.",
        SetCameraArgs, "setCamera",
    ),
    _editor_tool(
        "set_mask",
        "Apply or clear a declarative geometric mask (rect, circle, ellipse, pill, linear_wipe, polygon with optional to_points vertex morph, stepped_blinds, diagonal_wipe, iris_circle, inset_pill, svg_path_morph, none) OR cross-layer AE Track Matte (shape='matte', matte_clip_id, matte_mode='alpha'|'luma'|'alpha_inverted').",
        TrackEdit[SetMaskArgs], "setMask",
    ),
    _editor_tool(
        "set_visual_fx",
        "Apply, fine-tune, or clear orthogonal per-clip pixel FX, keying, and optical distortion: invert, thermal false-color, gradient_map (alpha-preserving N-stop luminance-to-palette map for duotone/risograph), posterize, hue_rotate, fisheye lens warp, chroma_key/luma_key background removal, mirror_tile, and radial/directional motion_blur. Orthogonal to set_color_grade and set_post_process.",
        TrackEdit[SetVisualFxArgs], "setVisualFx",
    ),
    _editor_tool(
        "set_clip_speed",
        "Apply uniform playback_rate (0.25x–4.0x, optional ripple), reverse=true, a speed ramp preset ('ramp_in_slow', 'ramp_beat_dip', 'ramp_whip_out'), or a custom normalized speed curve (including reverse and boomerang) without shifting clip duration.",
        TrackEdit[SetClipSpeedArgs], "setClipSpeed",
    ),
    _editor_tool(
        "set_color_grade",
        "Apply, fine-tune, or clear pure color & tone grading (LUT preset_id, exposure, contrast, saturation, temperature, tint, filmic s_curve, 3-way split-tone) across the composition or clips. Orthogonal to set_post_process.",
        TrackEdit[SetColorGradeArgs], "setColorGrade",
    ),
    _editor_tool(
        "set_post_process",
        "Apply, fine-tune, or clear composition-wide camera optics & physical substrate post-processing (blowout-safe screen bloom, >=0.88 anamorphic_streak, halation, chromatic_aberration, vignette, soft-light grain, multiply paper surface_texture, caption_scope). Orthogonal to set_color_grade; omit for Swiss minimalist / SaaS UI sharpness.",
        SetPostProcessArgs, "setPostProcess",
    ),
    _editor_tool(
        "insert_adjustment",
        "Insert a timed Post-Processing / Adjustment Layer spanning shots below it (grade, luminance bloom, anamorphic_streak, halation, grain, surface_texture, backdrop blur). Combine with mask (feathered circle/ellipse) for a Power Window spotlight or animate opacity/filter.bloom for beat pulses.",
        TrackEdit[InsertAdjustmentArgs], "insertAdjustment",
    ),
    _editor_tool(
        "inspect_source_frames",
        "Sample up to 6 real frames without overlays from a prepared video snapshot.",
        InspectSourceFramesArgs, "inspectSourceFrames", receipt_kind="source_frames",
    ),
    _editor_tool(
        "insert_audio",
        "Place audio from a fixed audio/video snapshot, library music_id, or sfx_slug. role='music' and role='ambience' default to seamless single-clip looping with automatic ducking. Supports declarative start_section / align_section_at for BGM choreography, plus pan, pitch_semitones, tone, duck_mode, playback_rate, and preserve_pitch.",
        TrackEdit[InsertAudioArgs], "insertAudio",
    ),
    _editor_tool(
        "edit_audio_clip",
        "Update gain_db, muted, loop, pan, pitch_semitones, tone, duck_mode, replace source_id, and/or set fade_in_seconds / fade_out_seconds on existing audio clips (routine speech ducking is automatic via four-bus-v2).",
        TrackEdit[EditAudioClipArgs], "editAudioClip",
    ),
    _editor_tool(
        "insert_sfx",
        "Place ANY permanent SFX or CC0 Foley sound by sfx_id (dsp_* recipe OR foley_*/sample slug) or custom SoundGraph `graph`. Use at_seconds + anchor='auto' (default) to onset-align taps or peak-align swells/whooshes automatically; batch via items. Default gain_db=0.0 dB is auto-calibrated by four-bus-v2, and repeated identical cues get automatic micro-variation unless seed/pitch_semitones is set.",
        TrackEdit[GenerateSfxArgs], "insertSfx",
    ),
    _editor_tool(
        "instantiate_template",
        "Instantiate the conversation's bound composition template into a real editable timeline in one atomic version, preserving all ProgramObjects, decorative stickers, music, SFX, post-processing, transitions, and keyframes while mapping user photos/videos (by slot code or shared source_group) and text copy via slot_bindings.",
        InstantiateTemplateArgs, "instantiateTemplate",
    ),
    _editor_tool(
        "configure_timeline",
        "Configure project name, aspect, fps, and direct atomic visual tone (canvas_bg, accent_color, backdrop_style, theme, caption_font_id). Omitted settings are preserved.",
        ConfigureTimelineArgs, "configureTimeline",
    ),
    _editor_tool(
        "insert_text",
        "Insert timed native text (spans auto-derive text if omitted) or derive captions from aligned audio. Text box uses canvas px or explicit percentages (x=120, y='40%', width='80%', height=200), font_size in px, letter_spacing in em (e.g. -0.02). No layer field.",
        TrackEdit[InsertTextArgs], "insertText",
    ),
    _editor_tool(
        "edit_text",
        "Edit native text or styling atomically across a clip, clip list, scenes, track, or all_derived_captions.",
        TrackEdit[EditTextArgs], "editText",
    ),
    _editor_tool(
        "set_transition",
        "Add or update centered transitions (crossfade, dip_to_black, dip_to_white, luma_fade, whip_pan, whip_pan_up, zoom_through, zoom_pull, film_flash, wipe_reveal, split_open, iris_focus, glitch_slice) between adjacent clips on the same visual track.",
        SetTransitionArgs, "setTransition",
    ),
    _editor_tool(
        "extract_frame",
        "Freeze one exact timestamp from a video snapshot or clip into a reusable, zero-credit PNG snapshot in the library (for freeze-frame teasers, still plates, silhouettes, or WebGL programs).",
        ExtractFrameArgs, "extractFrame",
    ),
    _editor_tool(
        "extract_subject",
        "Extract foreground portraits OR general objects (products, hardware, cups, props, animals, vehicles) locally for zero credits and report normalized subject_bbox (supports single flat args or batch items[1..16]). Use subject_mode='auto' (default), 'portrait', or 'object'; pass at_seconds on video for a single crisp still PNG, start_seconds/end_seconds for a video window, tight_crop=true on still PNGs to trim empty margins, or output_style='silhouette' (+ silhouette_color / outline_px) for solid teasers or die-cut sticker outlines. Extracted video WebMs always start at their own 0.0s (pass source_start_seconds=0.0 in insert_visual), use fit='contain', and omit border_width/corner_radius.",
        ExtractSubjectArgs, "extractSubject",
    ),
    _editor_tool(
        "track_motion",
        "Track a moving subject point (mode='point') or a moving 4-corner plane/screen (mode='planar') locally in OpenCV for zero credits. Returns simplified transform.position or transform.corner_tl/tr/br/bl keyframes ready to pass directly into animate_object.",
        TrackMotionArgs, "trackMotion",
    ),
    _editor_tool(
        "search_stickers",
        "Browse expressive illustrated & hand-drawn doodle stickers (strictly separate from UI icons) with a numbered visual contact sheet, or import a chosen sticker_id (optionally with die-cut outline_px) into the library as a transparent PNG snapshot for insert_visual.",
        SearchStickersArgs, "searchStickers",
    ),
    _editor_tool(
        "generate_image",
        f"Generate up to {MAX_SHOTS_PER_BATCH} still images in one batch. Saves reusable image assets and fixed sources.",
        GenerateImageArgs, "visualAssets",
    ),
    _editor_tool(
        "generate_video",
        f"Generate up to {MAX_SHOTS_PER_BATCH} 5–6 second video shots in one batch with optional first and last frames. Returns reusable library sources.",
        GenerateVideoArgs, "generateVideo",
    ),
    _editor_tool(
        "generate_voice",
        "Record one narration clip with word-level alignment using a permanent library voice_id (from search_voices/design_voice). Prefer ONE continuous take with '<#0.35#>' pause tags for a single-voice short film instead of splitting sentence-by-sentence. Place with insert_audio(role='dialogue').",
        GenerateVoiceArgs,
        "recordVoice",
    ),
    _editor_tool(
        "generate_music",
        "Reuse search_music first. When the permanent music library lacks the exact mood, genre, or instrumentation needed, generate a bespoke instrumental BGM track (via MiniMax or programmatic synth) and save it into the permanent music library for reuse across projects.",
        GenerateMusicArgs,
        "generateMusic",
    ),
    _editor_tool(
        "design_voice",
        "Design a new custom MiniMax voiceprint via /voice_design and persist it permanently into the user's voices library. Call search_voices first to reuse existing voices.",
        DesignVoiceArgs,
        "designVoice",
    ),
    _editor_tool(
        "inspect_timeline",
        "Read scenes, clips in timeline order, tracks, source windows and spatial object IDs on the current head (or optional version_id).",
        InspectTimelineArgs,
        "inspectClips",
    ),
    _editor_tool(
        "inspect_clip",
        "Inspect one clip, its layout, transform, animations (clip-local ticks/seconds) and same-track neighbors. Bound audio/video clips include measured onsets and quiet intervals.",
        InspectClipArgs,
        "inspectClip",
    ),
    _editor_tool(
        "remove_clip",
        "Remove one or more clips or whole scenes in one version (pass items for batch removal). Use ripple='forward' to close gaps.",
        TrackEdit[TemporalTargetArgs], "removeClip",
    ),
    _editor_tool(
        "split_clip",
        "Split clips and linked media at clip-local seconds or onset_index in one version.",
        TrackEdit[SplitClipArgs],
        "splitClip",
    ),
    _editor_tool(
        "trim_clip",
        "Trim clip(s) to [start, end] clip-local seconds (or extend unanimated still/text/shape/program/adjustment clips past their current duration). Use ripple='forward' to shift downstream clips.",
        TrackEdit[TrimClipArgs],
        "trimClip",
    ),
    _editor_tool(
        "move_clip",
        "Move one or more clips, scenes, or selections to start_seconds in one version (pass items for batch moves). Use ripple='forward' to shift downstream content.",
        TrackEdit[MoveClipArgs],
        "moveClip",
    ),
    _editor_tool(
        "preview",
        "Watch the entire saved film (native video stream + layout_checks, av_sync_deltas, rhythm_summary, and 4-bus audio diagnostics) to review story, motion, sync, and mix. Omit ranges/inspect_seconds for full-film review; pass inspect_seconds=[t1,...] (1–4 timestamps) for crisp 1280px microscope frames, or a 1–4s range for native full-fps inspection. Set emit_clip=true only when the user requests playback in Chat.",
        PreviewArgs,
        "previewRange",
        receipt_kind="preview",
    ),
)
EDITOR_NAMES = frozenset(tool.name for tool in EDITOR_TOOLS)
WRITE_TOOLS = {
    t.name: t
    for t in EDITOR_TOOLS
    if t.name == "remove_clip" or (issubclass(t.params_model, TrackEdit) and t.name != "insert_sfx") or t.params_model in (
        TrimClipArgs, MoveClipArgs, ConfigureTimelineArgs, SetTransitionArgs, SetCameraArgs, SetPostProcessArgs, InsertBurstMontageArgs,
    )
}


def _ticks(seconds, timebase):
    return seconds_to_ticks(seconds, timebase)


def _transform_animations(animations):
    return [a.model_dump(mode="json") for a in animations
            if a.text_part is None and a.property in {"transform.scale", "transform.position"}]


def _object_animations(animations, timebase: int):
    out = []
    for anim in animations:
        if anim.text_part is not None:
            continue
        out.append({
            "animation_id": anim.animation_id,
            **anim.model_dump(mode="json", include={"wiggle", "wiggle_range", "sample_offset"}),
            "property": anim.property,
            "keyframes": [
                {
                    "at": kf.at,
                    "at_seconds": round(kf.at / timebase, 4),
                    "value": list(kf.value) if isinstance(kf.value, tuple) else kf.value,
                    "easing": kf.easing.model_dump(mode="json"),
                }
                for kf in anim.keyframes
            ],
        })
    return out


async def _load_snapshot_origins(db, clips) -> dict[UUID, dict[str, Any]]:
    from app.models.tables import SourceSnapshot

    ids = {
        c.source.snapshot_id
        for c in clips
        if c.object.kind == "audio" and c.source is not None
    }
    if not ids:
        return {}
    rows = await db.scalars(select(SourceSnapshot).where(SourceSnapshot.id.in_(ids)))
    out: dict[UUID, dict[str, Any]] = {}
    for snap in rows:
        meta = snap.meta or {}
        origin = meta.get("origin") or {}
        if origin.get("kind") == "sound_recipe":
            out[snap.id] = {
                "recipe_id": origin.get("recipe_id"),
                "recipe_version": origin.get("recipe_version"),
                "params": origin.get("params"),
                **({"tune": origin["tune"]} if "tune" in origin else {}),
                "seed": origin.get("seed"),
                "acoustics": origin.get("acoustics"),
            }
    return out


def _composition_style_summary(content) -> dict[str, Any] | None:
    if content.settings.style is None:
        return None
    tokens = resolve_style_tokens(content.settings.style)
    return {
        "preset_id": tokens["preset_id"],
        "theme": tokens["theme"],
        "backdrop_style": tokens["backdrop_style"],
        "accent": tokens["accent"],
        "canvas_bg": tokens["canvas_bg"],
        "default_transition": tokens["default_transition"],
    }


def _audio_source_window(content, clip):
    binding = clip.audio_override or clip.source
    if clip.audio_override:
        settings = content.settings
        fps = settings.fps
        def frame(ticks):
            return ticks_to_frames(ticks, settings.timebase, fps.num, fps.den)
        head = sum(frame(t.duration) // 2 for t in content.timeline.transitions if t.to_clip_id == clip.clip_id)
        first = (binding.start_frame or 0) + head
        last = first + frame(clip.range.end) - frame(clip.range.start)
        if binding.end_frame is not None:
            last = min(last, binding.end_frame)
        start, end = Fraction(first * fps.den, fps.num), Fraction(last * fps.den, fps.num)
    elif binding.source_range is not None:
        start = Fraction(binding.source_range.start, SOURCE_TIMEBASE)
        end = Fraction(binding.source_range.end, SOURCE_TIMEBASE)
    else:
        raise ValueError("Recording has no source range.")
    return start, end


async def _inspect_clip_audio(db, project, content, clip, args):
    from app.editing.timing import ticks_to_frames
    from app.models.tables import SourceSnapshot
    from app.tools.music.beats import audio_profile_summary

    if clip.object.kind not in {"audio", "video", "speech"}:
        return None
    binding = clip.audio_override or clip.source
    if binding is None:
        return {"status": "unavailable"}
    snap = await db.get(SourceSnapshot, binding.snapshot_id)
    if snap is None or snap.owner_id != project.user_id or snap.digest != binding.snapshot_digest:
        raise ValueError("The bound recording is unavailable.")
    meta = snap.meta or {}
    if not meta.get("audio_profile"):
        if (meta.get("media") or {}).get("has_audio") is False:
            return {"status": "no_audio_stream"}
        return {"status": "unavailable"}

    start, end = _audio_source_window(content, clip)
    start, end = float(start), float(end)
    source_in = start
    start = max(start, args.audio_start_s or 0)
    if args.audio_end_s is not None:
        end = min(end, args.audio_end_s)
    if start >= end:
        raise ValueError("Choose an audio window inside the clip's source range.")
    return {
        **audio_profile_summary(
            meta["audio_profile"],
            start,
            end,
            limit=256,
            min_strength=float(args.min_onset_strength or 0.0),
        ),
        "source": "audio_override" if clip.audio_override else "clip_source",
        "source_window": [start, end],
        "source_in_seconds": source_in, "clip_start_seconds": clip.range.start / content.settings.timebase,
        "playback_rate": 1 if clip.audio_override else clip.playback_rate,
        "indexed_placement": bool(clip.audio_override or not clip.source_time_curve),
    }


async def _clip_word_ruler(db, project, content, clip):
    from app.editing.alignment import project_word_timings
    from app.editing.source_selection import source_sentences
    from app.editing.validators import source_caption_matches_clip
    from app.models.tables import NarrationAlignment, SourceSnapshot
    from app.tools.video.alignment_store import ready_alignment

    if not isinstance(clip.object, (AudioObject, SpeechObject, VideoObject)):
        raise ValueError("Choose an audio, speech, or video clip.")
    src = clip.source
    if src is None or src.source_range is None:
        raise ValueError("Clip has no bound source window. Call align_recording first.")
    snapshot = await db.get(SourceSnapshot, src.snapshot_id)
    if not snapshot_accessible_in_project(snapshot, owner_id=project.user_id, project_id=project.id) or snapshot.digest != src.snapshot_digest:
        raise ValueError("The clip recording is unavailable in this project.")
    ref = getattr(clip.object, "alignment", None)
    alignment_id = ref.alignment_id if ref else None
    digest = ref.content_digest if ref else None
    if isinstance(clip.object, SpeechObject) and ref is None:
        raise ValueError("Speech has no fixed word axis. Call align_recording first.")
    if not ref and snapshot.kind == "audio":
        # Old ordinary dialogue clips can already pin a specific word axis through their subtitles.
        pins = {(c.object.caption.narration_alignment_id, c.object.caption.narration_content_digest)
                for track in content.timeline.tracks if track.role == "caption" for c in track.clips
                if source_caption_matches_clip(clip, c, content.settings.timebase)
                and c.object.caption.narration_alignment_id}
        if len(pins) > 1:
            raise ValueError("This recording references multiple word axes. Select a pinned dialogue placement.")
        if pins:
            alignment_id, digest = pins.pop()
        elif not (snapshot.meta or {}).get("words"):
            alignment_id = await db.scalar(select(NarrationAlignment.id).where(
                NarrationAlignment.owner_id == project.user_id, NarrationAlignment.audio_snapshot_id == snapshot.id,
                NarrationAlignment.status.in_(("READY", "ALIGNED")),
            ).order_by((NarrationAlignment.status == "READY").desc(), NarrationAlignment.created_at.desc(),
                       NarrationAlignment.id).limit(1))
    row = None
    if alignment_id:
        row, audio, payload = await ready_alignment(db, owner_id=project.user_id, alignment_id=alignment_id)
        if audio.id != snapshot.id or (digest and digest != row.content_digest) or payload.source_timebase != SOURCE_TIMEBASE:
            raise ValueError("The pinned word axis does not match the saved recording.")
        sentences = payload.sentences
    else:
        words = (snapshot.meta or {}).get("words")
        if not words or not snapshot.duration_ticks:
            raise ValueError("Clip has no READY/ALIGNED word axis or ASR transcript. Call align_recording first.")
        sentences = source_sentences(words, duration_ticks=snapshot.duration_ticks)
    return project_word_timings(clip, sentences, timebase=content.settings.timebase), row


async def _resolve_aligned_caption_cues(
    db, project, content, audio_clip, *, lines: list[AlignedCaptionLineArgs] | None = None,
) -> list[dict[str, Any]]:
    from app.editing.narration_audio import align_custom_caption_lines, aligned_caption_cues

    ruler, row = await _clip_word_ruler(db, project, content, audio_clip)
    if lines is not None:
        return align_custom_caption_lines(
            audio_clip,
            ruler,
            lines,
            timebase=content.settings.timebase,
            alignment=row,
        )
    return aligned_caption_cues(
        audio_clip,
        ruler,
        timebase=content.settings.timebase,
        alignment=row,
        portrait=content.settings.height > content.settings.width,
    )


async def _caption_edit_timings(db, project, content, entries, args: EditTextArgs, text: str | None):
    """Recover measured word edges when enabling karaoke, without storing a second word axis."""
    from app.editing.validators import source_caption_matches_clip
    from app.models.tables import SourceSnapshot

    if args.karaoke is False or (not args.karaoke and text is None):
        return {}
    sources = [c for _, c in entries if c.source and isinstance(c.object, (SpeechObject, AudioObject, VideoObject))]
    scenes = [s for s in content.scenes if s.scene_id in (args.scene_ids or [])]
    by_source = {}
    timings = {}
    for track, clip in entries:
        caption = getattr(clip.object, "caption", None)
        if not caption or caption.state != "derived":
            continue
        if args.scope in ("clip", "clips") and clip.clip_id not in (args.clip_ids or [args.clip_id]):
            continue
        if args.scope == "track" and track.track_id != args.track_id:
            continue
        if args.scope == "scenes" and not any(
            s.scene_id == clip.scene_id or s.range.start < clip.range.end and clip.range.start < s.range.end
            for s in scenes
        ):
            continue
        active = any(a.animation_id.startswith("karaoke_") for a in clip.animations)
        if active and (text is None or text == clip.object.text):
            continue
        if not active and not args.karaoke:
            continue
        source = next((c for c in sources if (
            c.object.object_id == getattr(caption, "speech_object_id", None)
            or source_caption_matches_clip(c, clip, content.settings.timebase, derived_scenes=True)
        )), None)
        if source is None:
            continue
        if source.clip_id not in by_source:
            if not caption.narration_alignment_id:
                snapshot = await db.get(SourceSnapshot, source.source.snapshot_id)
                if not snapshot or not (snapshot.meta or {}).get("words"):
                    by_source[source.clip_id] = {}
                    continue
            cues = await _resolve_aligned_caption_cues(db, project, content, source)
            by_source[source.clip_id] = {
                (cue["output_start"], cue["output_end"], cue["text"]): cue["word_timings"] for cue in cues
            }
        # A translation can change independently. Never reuse stale offsets for rewritten words.
        primary = (text or clip.object.text).partition("\n")[0]
        edges = by_source[source.clip_id].get((clip.range.start, clip.range.end, primary))
        if edges:
            timings[clip.clip_id] = edges
    return timings


def _clip_facts(track, clip, content, snapshot_origins: dict[UUID, dict[str, Any]] | None = None):
    rate = content.settings.timebase
    obj = clip.object
    transform = getattr(obj, "transform", None)
    scene_number = next(
        (i for i, scene in enumerate(content.scenes, 1) if scene.scene_id == clip.scene_id), None
    )
    sound_recipe = (
        (snapshot_origins or {}).get(clip.source.snapshot_id)
        if obj.kind == "audio" and clip.source is not None
        else None
    )
    text_fields: dict[str, Any] = {}
    if obj.kind == "text":
        treatment = obj.model_dump(mode="json", include=set(TextTreatment.model_fields), exclude_none=True)
        text_fields = {
            "text": obj.text[:400],
            "treatment": treatment,
            "style": {
                "font_size": obj.style.font_size,
                "color": obj.style.color,
                "weight": obj.style.weight,
                "align": obj.style.align,
                "background": obj.style.background,
                "background_mode": obj.style.background_mode,
                "background_opacity": obj.style.background_opacity,
                "secondary_line_scale": obj.style.secondary_line_scale,
                "strokes": treatment.get("strokes", []),
                "shadows": treatment.get("shadows", []),
                "has_border": obj.style.border is not None and obj.style.border.width > 0,
            },
            "caption_state": obj.caption.state if obj.caption is not None else None,
            "karaoke_active": any(a.animation_id.startswith("karaoke_") for a in clip.animations),
        }
    return {
        "clip_id": clip.clip_id,
        "object_id": obj.object_id,
        "kind": obj.kind,
        "track_id": track.track_id,
        "track_role": track.role,
        "track_order": track.order,
        "scene_id": clip.scene_id,
        "scene_number": scene_number,
        "linked_group_id": clip.linked_group_id,
        **clip.model_dump(mode="json", include={"parent_clip_id", "velocity_blur"}),
        "start_seconds": clip.range.start / rate,
        "end_seconds": clip.range.end / rate,
        "source": clip.source.model_dump(mode="json") if clip.source else None,
        "layout": obj.layout.model_dump() if getattr(obj, "layout", None) else None,
        "transform": transform.model_dump() if transform else None,
        **({"fit": obj.fit} if hasattr(obj, "fit") else {}),
        **({"playback_rate": clip.playback_rate, **({"preserve_pitch": clip.preserve_pitch} if not clip.preserve_pitch else {})} if clip.playback_rate != 1.0 else {}),
        **({"has_speed_ramp": True, "source_time_curve_points": len(clip.source_time_curve)} if clip.source_time_curve else {}),
        **({"crop": obj.crop.model_dump(mode="json")} if getattr(obj, "crop", None) is not None else {}),
        **({"frame": obj.frame.model_dump(mode="json")} if getattr(obj, "frame", None) is not None else {}),
        **({"mask": obj.mask.model_dump(mode="json")} if getattr(obj, "mask", None) is not None else {}),
        **({"color_grade": obj.color_grade.model_dump(mode="json")} if getattr(obj, "color_grade", None) is not None else {}),
        **({"post_process_bypass": True} if getattr(obj, "post_process_bypass", False) else {}),
        **({"blur_px": obj.blur_px} if not isinstance(obj, AdjustmentObject) and getattr(obj, "blur_px", None) else {}),
        **({"blend_mode": obj.blend_mode} if getattr(obj, "blend_mode", "normal") != "normal" else {}),
        **({"audio_lead_seconds": obj.audio_lead_seconds} if isinstance(obj, VideoObject) and obj.audio_lead_seconds else {}),
        **({"audio_trail_seconds": obj.audio_trail_seconds} if isinstance(obj, VideoObject) and obj.audio_trail_seconds else {}),
        **(
            {
                "blur_px": getattr(obj, "blur_px", 0),
                "bloom": getattr(obj, "bloom", 0),
                **({"anamorphic_streak": getattr(obj, "anamorphic_streak", 0)} if getattr(obj, "anamorphic_streak", 0) else {}),
            }
            if isinstance(obj, AdjustmentObject)
            else {}
        ),
        **({"asset_ids": obj.asset_ids, "sha256": obj.sha256,
            **({"video_slots": [s.model_dump(mode="json") for s in obj.video_slots]} if obj.video_slots else {})}
           if isinstance(obj, ProgramObject) else {}),
        "animated_properties": sorted({a.property for a in clip.animations if a.text_part is None}),
        **(
            {
                "gain_db": obj.gain_db,
                "has_gain_automation": any(a.property == "audio.gain" for a in clip.animations),
            }
            if obj.kind == "audio"
            else {}
        ),
        **({"sound_recipe": sound_recipe} if sound_recipe else {}),
        **text_fields,
        **({"text": obj.text, "language": obj.language, "voice_id": obj.voice_id,
            "alignment_id": str(obj.alignment.alignment_id) if obj.alignment else None}
           if obj.kind == "speech" else {}),
    }


def _require_audio_source(source, project):
    if not snapshot_accessible_in_project(source, owner_id=project.user_id, project_id=project.id):
        raise ValueError("Audio source not found in the current project or your library.")
    if source.kind == "video" and not video_has_audio_stream(source.meta):
        raise ValueError("The selected video has no confirmed audio stream.")
    if source.kind not in {"audio", "video"} or not source.storage_key or (source.duration_ticks or 0) <= 0:
        raise ValueError("Select prepared audio or video with a measured duration.")


async def _track_insert_source(db, project, args, sources):
    """Pin a repeated asset or library sample only once during this call."""
    from app.models.tables import SourceSnapshot

    is_visual = isinstance(args, (InsertVisualArgs, BurstSourceItem))
    reference = args.asset_id if is_visual else (args.music_id or args.sfx_slug or args.narration_alignment_id)
    key = (type(args), args.source_id, reference)
    if key in sources:
        return sources[key]
    if is_visual:
        if args.asset_id:
            from app.models.tables import Asset
            from app.tools.video.preparation import snapshot_image_asset, snapshot_video_asset

            asset = await db.get(Asset, args.asset_id)
            if (asset is None or asset.user_id != project.user_id or asset.project_id not in (None, project.id)
                    or asset.persona_id is not None or asset.type not in {"image", "video"}):
                raise ValueError("Select an accessible library or project visual asset.")
            source = await db.scalar(select(SourceSnapshot).where(
                SourceSnapshot.asset_id == asset.id, SourceSnapshot.owner_id == project.user_id,
                SourceSnapshot.kind == asset.type, SourceSnapshot.digest == (asset.meta or {}).get("content_sha256"),
            ).order_by(SourceSnapshot.captured_at, SourceSnapshot.id).limit(1))
            if source is None:
                freeze = snapshot_image_asset if asset.type == "image" else snapshot_video_asset
                source = await freeze(db, asset, owner_id=project.user_id)
        else:
            source = await db.get(SourceSnapshot, args.source_id)
        if (not snapshot_accessible_in_project(source, owner_id=project.user_id, project_id=project.id)
                or source.kind not in {"image", "video"} or not source.storage_key):
            raise ValueError("Select a fixed image or video from this project or your library.")
    elif args.music_id:
        from app.models.tables import Music
        from app.tools.video.preparation import snapshot_music_track

        track = await db.get(Music, args.music_id)
        if track is None or track.status == "archived" or not (
            track.is_public or track.scope == "platform" or track.generated_by_user_id == project.user_id
        ):
            raise ValueError("Select an accessible library music_id.")
        source = await snapshot_music_track(db, track, owner_id=project.user_id)
    else:
        from app.tools.video.library_sfx import freeze_library_sfx
        if args.sfx_slug:
            source = await freeze_library_sfx(db, project, args.sfx_slug)
        elif args.source_id is not None:
            source = await db.get(SourceSnapshot, args.source_id)
        elif args.narration_alignment_id is not None:
            from app.tools.video.alignment_store import ready_alignment
            _, source, _ = await ready_alignment(
                db, owner_id=project.user_id, alignment_id=args.narration_alignment_id
            )
        else:
            source = None
        _require_audio_source(source, project)
    sources[key] = source
    return source


def _resolve_music_section_start(
    meta: dict[str, Any],
    *,
    start_section: str | None,
    align_section_at: AlignSectionAtArgs | None,
    clip_start_seconds: float,
    duration_seconds: float,
) -> float:
    """Resolve declarative BGM section selection into source_start_seconds."""
    music_meta = meta.get("music") if isinstance(meta.get("music"), dict) else {}
    sections = music_meta.get("sections") or meta.get("sections") or []
    sections = [s for s in sections if isinstance(s, dict) and s.get("start_seconds") is not None]
    target_name = (start_section if start_section is not None else align_section_at.section).strip().lower()
    matched = next(
        (
            s for s in sections
            if str(s.get("name") or "").strip().lower() == target_name
            or str(s.get("label") or "").strip().lower() == target_name
        ),
        None,
    )
    if matched is None:
        available = [str(s.get("name") or s.get("label")) for s in sections if s.get("name") or s.get("label")]
        raise ValueError(
            f"Unknown music section '{target_name}'. Available sections: {', '.join(available) or 'none'}."
        )
    section_start = float(matched["start_seconds"])
    if start_section is not None:
        src_start = max(0.0, section_start)
    else:
        assert align_section_at is not None
        raw_offset = section_start - (float(align_section_at.timeline_seconds) - float(clip_start_seconds))
        src_start = max(0.0, raw_offset)
        beat_grid = meta.get("beat_grid") if isinstance(meta.get("beat_grid"), dict) else {}
        beats_raw = beat_grid.get("beats") or []
        tb = beat_grid.get("source_timebase")
        beats: list[float] = []
        for b in beats_raw:
            if isinstance(b, (int, float)) and not isinstance(b, bool):
                beats.append(float(b) / float(SOURCE_TIMEBASE) if tb == SOURCE_TIMEBASE else float(b))
        if beats:
            nearest = min(beats, key=lambda bt: abs(bt - src_start))
            if abs(nearest - src_start) <= 0.35:
                src_start = max(0.0, nearest)
    return min(src_start, max(0.0, duration_seconds - 0.1))


async def _track_item_ops(db, project, content, args, identity, sources, *, historical_split=False):
    rate = content.settings.timebase
    entries = [(track, clip) for track in content.timeline.tracks for clip in track.clips]
    clips = {clip.clip_id: clip for _, clip in entries}
    ops = []
    extra = {}
    target = None
    if isinstance(args, InsertVisualArgs):
        from app.editing.advanced_ops import build_insert_visual_ops
        from app.editing.revisions import fixed_visual_ops

        source = await _track_insert_source(db, project, args, sources)
        has_advanced = any([
            source.kind == "video",
            args.layout_preset is not None,
            args.box is not None,
            args.fit is not None,
            args.crop is not None,
            args.corner_radius is not None,
            args.border_color is not None,
            args.border_width is not None,
            args.shadow is not None,
            args.device_frame not in (None, "none"),
            args.glow_color is not None,
            args.glow_px is not None,
            args.blend_mode != "normal",
            args.flip_x,
            args.flip_y,
            args.corner_pin is not None,
            args.rotation, args.z, args.rotate_x, args.rotate_y, args.perspective != 1200,
            args.parent_clip_id, args.velocity_blur, args.blur_px is not None, args.post_process_bypass,
            args.opacity != 1.0,
            args.layer != "below_captions",
            args.source_start_seconds is not None,
            args.source_end_seconds is not None,
            args.mask is not None,
            args.motion_preset is not None,
            args.color_grade is not None,
        ])
        if not has_advanced:
            start = _ticks(args.start_seconds, rate)
            end = _ticks(args.end_seconds, rate)
            if end <= start:
                raise ValueError("The visual window must end after it starts.")
            scene = next((s for s in content.scenes if s.range.start <= start and end <= s.range.end), None)
            fact = {"kind": source.kind, "digest": source.digest, "meta": source.meta or {}, "duration_ticks": source.duration_ticks}
            margin = min(content.settings.height * 0.04, content.settings.width * (1 - args.width_ratio) / 2)
            ops = fixed_visual_ops(content, fact, source_id=source.id, identity=identity.hex,
                                   scene_id=scene.scene_id if scene else None, start=start, end=end,
                                   position=args.position, width_ratio=args.width_ratio, margin_px=margin)
        else:
            source_in, source_out = args.source_start_seconds, args.source_end_seconds
            if source.kind == "video":
                clip_need = max(1.0 / 60.0, (args.end_seconds - args.start_seconds) * args.playback_rate)
                video_dur = (source.duration_ticks / SOURCE_TIMEBASE) if source.duration_ticks else None
                if source_in is None and source_out is None:
                    source_in = 0.0
                    source_out = round(min(video_dur, clip_need), 4) if video_dur else round(clip_need, 4)
                elif source_in is not None and source_out is None:
                    target_out = source_in + clip_need
                    source_out = round(min(video_dur, target_out), 4) if video_dur else round(target_out, 4)
            ops, visual_extra = build_insert_visual_ops(
                content,
                source_id=source.id,
                source_kind=source.kind,
                source_digest=source.digest,
                source_meta=source.meta or {},
                source_duration_ticks=source.duration_ticks,
                identity=identity.hex,
                start_seconds=args.start_seconds,
                end_seconds=args.end_seconds,
                layout_preset=args.layout_preset,
                box=args.box,
                position=args.position,
                width_ratio=args.width_ratio,
                fit=args.fit,
                crop=args.crop.model_dump() if args.crop else None,
                corner_radius=args.corner_radius,
                border_color=args.border_color,
                border_width=args.border_width,
                shadow=args.shadow,
                device_frame=args.device_frame,
                glow_color=args.glow_color,
                glow_px=args.glow_px,
                blend_mode=args.blend_mode,
                flip_x=args.flip_x,
                flip_y=args.flip_y,
                corner_pin=args.corner_pin,
                rotation=args.rotation, z=args.z, rotate_x=args.rotate_x, rotate_y=args.rotate_y, perspective=args.perspective,
                parent_clip_id=args.parent_clip_id, velocity_blur=args.velocity_blur or 0.0,
                blur_px=args.blur_px,
                opacity=args.opacity,
                layer=args.layer,
                source_start_seconds=source_in,
                source_end_seconds=source_out,
                muted=args.muted,
                gain_db=args.gain_db,
                audio_lead_seconds=args.audio_lead_seconds,
                audio_trail_seconds=args.audio_trail_seconds,
                playback_rate=args.playback_rate,
                preserve_pitch=args.preserve_pitch,
                post_process_bypass=args.post_process_bypass,
            )
            if args.end_onset_index is not None and ops[-1].clip.range.end != _ticks(args.end_seconds, rate):
                raise ValueError("The video source window must fit the indexed end frame.")
            if ops and isinstance(ops[-1], AddClip) and (args.color_grade or args.mask or args.motion_preset):
                new_clip = ops[-1].clip
                if args.color_grade is not None:
                    from app.editing.color_grades import color_grade_from_preset

                    new_clip = new_clip.model_copy(
                        update={"object": new_clip.object.model_copy(update={"color_grade": color_grade_from_preset(args.color_grade)})}
                    )
                if args.mask is not None:
                    from app.editing.advanced_ops import build_set_mask_ops

                    mask_ops, mask_extra = build_set_mask_ops(
                        content,
                        new_clip,
                        shape=args.mask.shape,
                        center=args.mask.center,
                        size=args.mask.size,
                        corner_radius=args.mask.corner_radius,
                        angle_deg=args.mask.angle_deg,
                        progress=args.mask.progress,
                        feather_px=args.mask.feather_px,
                        invert=args.mask.invert,
                        points=args.mask.points,
                        to_points=args.mask.to_points,
                        bands=args.mask.bands,
                        stagger=args.mask.stagger,
                        from_path=args.mask.from_path,
                        to_path=args.mask.to_path,
                        matte_clip_id=args.mask.matte_clip_id,
                        matte_mode=args.mask.matte_mode,
                        wipe_in_seconds=args.mask.wipe_in_seconds,
                        wipe_out_seconds=args.mask.wipe_out_seconds,
                    )
                    if mask_ops and isinstance(mask_ops[0], UpdateClip):
                        upd = mask_ops[0]
                        new_clip = new_clip.model_copy(update={
                            **({"object": upd.object} if upd.object is not None else {}),
                            **({"primitives": upd.primitives} if "primitives" in upd.model_fields_set else {}),
                            **({"animations": upd.animations} if upd.animations is not None else {}),
                        })
                    visual_extra["mask"] = mask_extra.get("mask")
                if args.motion_preset is not None:
                    from app.editing.motion_presets import compile_motion_preset_ops

                    mp_ops, mp_extra = compile_motion_preset_ops(
                        content,
                        new_clip,
                        preset_id=args.motion_preset,
                        intensity=args.motion_intensity,
                        velocity_blur=args.velocity_blur,
                    )
                    if mp_ops and isinstance(mp_ops[0], UpdateClip):
                        upd = mp_ops[0]
                        new_clip = new_clip.model_copy(update={
                            **({"velocity_blur": upd.velocity_blur} if upd.velocity_blur is not None else {}),
                            **({"object": upd.object} if upd.object is not None else {}),
                            **({"animations": upd.animations} if upd.animations is not None else {}),
                        })
                    visual_extra["motion_preset"] = mp_extra.get("preset_id")
                ops[-1] = AddClip(op="add_clip", track_id=ops[-1].track_id, clip=new_clip)
            extra.update(visual_extra)
    elif isinstance(args, InsertAudioArgs):
        from app.editing.revisions import fixed_audio_ops
        from app.editing.timing import output_ticks_to_source_ticks, source_ticks_to_output_ticks

        snapshot = await _track_insert_source(db, project, args, sources)
        meta = snapshot.meta or {}
        origin = meta.get("origin") if isinstance(meta.get("origin"), dict) else {}
        start = _ticks(args.start_seconds, rate)
        effective_source_start_s = args.source_start_seconds
        if args.start_section is not None or args.align_section_at is not None:
            effective_source_start_s = _resolve_music_section_start(
                meta,
                start_section=args.start_section,
                align_section_at=args.align_section_at,
                clip_start_seconds=args.start_seconds,
                duration_seconds=snapshot.duration_ticks / SOURCE_TIMEBASE,
            )
        source_start = (seconds_to_ticks(effective_source_start_s) if args.narration_alignment_id
                        else output_ticks_to_source_ticks(_ticks(effective_source_start_s, rate), rate))
        if source_start >= snapshot.duration_ticks:
            raise ValueError("source_start_seconds must be within the audio recording duration.")
        remaining_source_ticks = snapshot.duration_ticks - source_start
        if args.duration_seconds is None:
            requested_source_ticks = remaining_source_ticks
            requested_out_ticks = source_ticks_to_output_ticks(
                round(remaining_source_ticks / args.playback_rate) if args.playback_rate != 1.0 else remaining_source_ticks,
                rate,
            )
        else:
            requested_out_ticks = _ticks(args.duration_seconds, rate)
            requested_source_ticks = (
                output_ticks_to_source_ticks(round(requested_out_ticks * args.playback_rate), rate)
                if args.playback_rate != 1.0
                else output_ticks_to_source_ticks(requested_out_ticks, rate)
            )
        source_end = source_start + requested_source_ticks
        end = start + requested_out_ticks
        limit = max([c.range.end for _, c in entries] + [scene.range.end for scene in content.scenes] + [0])
        is_music = (
            origin.get("kind") in {"programmatic_score", "library_music"}
            or bool(meta.get("music")) or args.role == "music"
        )
        if args.role is not None:
            role = args.role
        elif args.narration_alignment_id:
            role = "dialogue"
        elif is_music:
            role = "music"
        elif origin.get("video_narration_hash"):
            role = "dialogue"
        elif args.loop is True:
            role = "ambience"
        elif args.sfx_slug:
            role = "foley"
        else:
            role = "effect"
        effective_loop = args.loop if args.loop is not None else (role in {"music", "ambience"})
        if (role in {"music", "ambience"} or args.music_id) and args.duration_seconds is None and limit > start:
            end = limit
        if end <= start:
            raise ValueError("The audio must span a positive duration.")
        if not effective_loop and source_end > snapshot.duration_ticks:
            raise ValueError("Only looping audio (music/ambience or loop=true) can extend beyond its recording duration.")
        track = None
        if role in {"effect", "sfx", "foley", "ambience"}:
            def _overlaps(t):
                return any(c.range.start < end and start < c.range.end for c in t.clips)

            existing_role_tracks = sorted(
                (t for t in content.timeline.tracks if t.kind == "audio" and t.role == role),
                key=lambda t: t.order,
            )
            free_track = next((t for t in existing_role_tracks if not _overlaps(t)), None)
            if free_track is not None:
                track_id = free_track.track_id
                track = free_track
            else:
                used_ids = {t.track_id for t in content.timeline.tracks}
                track_id = f"trk_editor_{role}"
                idx = 2
                while track_id in used_ids:
                    track_id = f"trk_editor_{role}_{idx}"
                    idx += 1
        elif not args.narration_alignment_id:
            track_id = f"trk_editor_{role}"
            track = next((t for t in content.timeline.tracks if t.track_id == track_id), None)
            if track and (track.kind != "audio" or track.role != role):
                raise ValueError("The destination track has a different role.")
        if args.narration_alignment_id:
            from app.editing.narration_audio import aligned_dialogue_ops
            from app.tools.video.alignment_store import ready_alignment

            row, _, _ = await ready_alignment(db, owner_id=project.user_id, alignment_id=args.narration_alignment_id)
            ops = aligned_dialogue_ops(
                content, clip_id=f"clp_{identity.hex}", snapshot_id=snapshot.id, snapshot_digest=snapshot.digest,
                alignment=row, start_ticks=start, end_ticks=end, source_start_ticks=source_start,
                gain_db=args.gain_db, captions=args.captions,
                fade_in_seconds=args.fade_in_seconds, fade_out_seconds=args.fade_out_seconds,
            )
        elif role in {"music", "ambience"} and effective_loop:
            default_fade_in = 0.8 if role == "music" else 0.4
            default_fade_out = 1.5 if role == "music" else 0.6
            bed_clips = music_clips_for_window(
                settings=content.settings, start=start, end=end, source_id=snapshot.id, digest=snapshot.digest,
                source_ticks=snapshot.duration_ticks, id_stem=identity.hex, gain_db=args.gain_db,
                fade_in_seconds=default_fade_in if args.fade_in_seconds is None else args.fade_in_seconds,
                fade_out_seconds=default_fade_out if args.fade_out_seconds is None else args.fade_out_seconds,
                source_start_ticks=source_start,
                loop=True,
                pan=args.pan,
                pitch_semitones=args.pitch_semitones,
                tone=args.tone,
                duck_mode=args.duck_mode,
            )
            if snapshot.id not in {source.snapshot_id for source in content.sources}:
                ops.append(BindSource(op="bind_source", snapshot_id=snapshot.id))
            if track is None:
                order = max((t.order for t in content.timeline.tracks if t.kind == "audio"), default=-1) + 1
                ops.append(AddTrack(op="add_track", track={
                    "track_id": track_id, "kind": "audio", "role": role, "order": order, "clips": [],
                }))
            ops.extend(AddClip(op="add_clip", track_id=track_id, clip=clip) for clip in bed_clips)
        else:
            ops = fixed_audio_ops(
                content, source_id=snapshot.id, source_digest=snapshot.digest,
                track_id=track_id, role=role, clip_id=f"clp_{identity.hex}",
                object_id=f"obj_{identity.hex}", scene_id=None, start=start, end=end,
                source_start=source_start, source_end=min(snapshot.duration_ticks, source_end),
                gain_db=args.gain_db,
                fade_in_seconds=args.fade_in_seconds, fade_out_seconds=args.fade_out_seconds,
                loop=effective_loop, pan=args.pan, pitch_semitones=args.pitch_semitones,
                tone=args.tone, duck_mode=args.duck_mode,
                playback_rate=args.playback_rate, preserve_pitch=args.preserve_pitch,
            )
    elif isinstance(args, InsertTextArgs):
        from app.editing.revisions import insert_aligned_captions_ops, insert_text_ops

        layout = resolve_canvas_box(args.box, content.settings.width, content.settings.height) if args.box else None
        if args.from_audio_clip_id is not None:
            audio_target = clips.get(args.from_audio_clip_id)
            if audio_target is None:
                raise ValueError(f"Audio clip {args.from_audio_clip_id!r} does not exist in this version.")
            cues = await _resolve_aligned_caption_cues(db, project, content, audio_target, lines=args.lines)
            ops, summary = insert_aligned_captions_ops(
                content,
                audio_clip=audio_target,
                cues=cues,
                id_prefix=identity.hex[:10],
                treatment=args.treatment_patch(),
                position=args.position,
                box=layout,
                rotation=args.rotation,
                z=args.z, rotate_x=args.rotate_x, rotate_y=args.rotate_y, perspective=args.perspective,
                blur_px=args.blur_px,
                parent_clip_id=args.parent_clip_id,
                preset_id=args.preset_id,
                font_id=args.font_id,
                font_size=args.font_size,
                weight=args.weight,
                letter_spacing=args.letter_spacing,
                line_height=args.line_height,
                text_transform=args.text_transform,
                color=args.color,
                karaoke=args.karaoke,
                highlight_color=args.highlight_color,
                background=args.background,
                background_mode=args.background_mode,
                background_opacity=args.background_opacity,
                background_radius=args.background_radius,
                background_padding=args.background_padding,
                align=args.align,
                secondary_line_scale=args.secondary_line_scale,
                post_process_bypass=args.post_process_bypass,
            )
        else:
            assert args.text is not None and args.start_seconds is not None and args.end_seconds is not None
            start = _ticks(args.start_seconds, rate)
            end = _ticks(args.end_seconds, rate)
            scene = next(
                (s for s in content.scenes if s.range.start <= start and end <= s.range.end), None
            )
            ops, summary = insert_text_ops(
                content,
                text=args.text,
                start=start,
                end=end,
                clip_id=f"clp_txt_{identity.hex[:12]}",
                object_id=f"obj_txt_{identity.hex[:12]}",
                scene_id=scene.scene_id if scene else None,
                role=args.role,
                treatment=args.treatment_patch(),
                position=args.position,
                box=layout,
                rotation=args.rotation,
                z=args.z, rotate_x=args.rotate_x, rotate_y=args.rotate_y, perspective=args.perspective,
                blur_px=args.blur_px,
                parent_clip_id=args.parent_clip_id,
                preset_id=args.preset_id,
                font_id=args.font_id,
                font_size=args.font_size,
                weight=args.weight,
                letter_spacing=args.letter_spacing,
                line_height=args.line_height,
                text_transform=args.text_transform,
                color=args.color,
                karaoke=args.karaoke,
                highlight_color=args.highlight_color,
                background=args.background,
                background_mode=args.background_mode,
                background_opacity=args.background_opacity,
                background_radius=args.background_radius,
                background_padding=args.background_padding,
                align=args.align,
                secondary_line_scale=args.secondary_line_scale,
                post_process_bypass=args.post_process_bypass,
            )
        if args.corner_pin is not None:
            resolved_pin = resolve_corner_pin(args.corner_pin, content.settings.width, content.settings.height)
            ops = [
                AddClip(
                    op="add_clip",
                    track_id=op.track_id,
                    clip=op.clip.model_copy(
                        update={
                            "object": op.clip.object.model_copy(
                                update={
                                    "transform": Transform.model_validate(
                                        {**op.clip.object.transform.model_dump(), "corner_pin": resolved_pin}
                                    )
                                }
                            )
                        }
                    ),
                )
                if isinstance(op, AddClip)
                else op
                for op in ops
            ]
        extra["text_summary"] = summary
    elif isinstance(args, AnimateObjectArgs):
        from app.editing.advanced_ops import build_animate_object_ops
        from app.editing.motion_presets import compile_motion_preset_ops

        summaries = []
        for index, clip_id in enumerate(args.clip_ids or [args.clip_id]):
            target = clips.get(clip_id)
            if target is None:
                raise ValueError(f"Clip {clip_id!r} was not found in the current version.")
            delay = index * args.stagger_seconds
            if args.preset_id:
                updates, summary = compile_motion_preset_ops(
                    content, target, preset_id=args.preset_id, intensity=args.intensity,
                    duration_seconds=args.duration_seconds, delay_seconds=delay, velocity_blur=args.velocity_blur,
                )
            elif args.property:
                updates, summary = build_animate_object_ops(
                    content, target, prop=args.property, mode=args.mode,
                    keyframes=[kf.model_dump() for kf in args.keyframes],
                    delay_seconds=delay, wiggle=args.wiggle, velocity_blur=args.velocity_blur,
                )
            else:
                updates = [UpdateClip(op="update_clip", clip_id=clip_id, velocity_blur=args.velocity_blur)]
                summary = {"clip_id": clip_id, "velocity_blur": args.velocity_blur}
            ops.extend(updates)
            summaries.append(summary)
        extra.update(summaries[0] if args.clip_id else {"animations": summaries})
    elif isinstance(args, SetMaskArgs):
        from app.editing.advanced_ops import build_set_mask_ops

        target = clips.get(args.clip_id)
        if target is None:
            raise ValueError(f"Clip {args.clip_id!r} was not found in the current version.")
        ops, mask_extra = build_set_mask_ops(
            content,
            target,
            shape=args.shape,
            center=args.center,
            size=args.size,
            corner_radius=args.corner_radius,
            angle_deg=args.angle_deg,
            progress=args.progress,
            feather_px=args.feather_px,
            invert=args.invert,
            points=args.points,
            to_points=args.to_points,
            bands=args.bands,
            stagger=args.stagger,
            from_path=args.from_path,
            to_path=args.to_path,
            matte_clip_id=args.matte_clip_id,
            matte_mode=args.matte_mode,
            wipe_in_seconds=args.wipe_in_seconds,
            wipe_out_seconds=args.wipe_out_seconds,
        )
        extra.update(mask_extra)
    elif isinstance(args, SetVisualFxArgs):
        from app.editing.advanced_ops import build_set_visual_fx_ops

        target = clips.get(args.clip_id)
        if target is None:
            raise ValueError(f"Clip {args.clip_id!r} was not found in the current version.")
        ops, fx_extra = build_set_visual_fx_ops(
            content,
            target,
            clear=args.clear,
            invert=args.invert,
            thermal=args.thermal,
            gradient_map=args.gradient_map.model_dump() if args.gradient_map is not None else None,
            clear_gradient_map=args.clear_gradient_map,
            posterize=args.posterize,
            hue_rotate=args.hue_rotate,
            fisheye=args.fisheye,
            chroma_key=args.chroma_key.model_dump() if args.chroma_key is not None else None,
            clear_chroma_key=args.clear_chroma_key,
            luma_key=args.luma_key.model_dump() if args.luma_key is not None else None,
            clear_luma_key=args.clear_luma_key,
            mirror_tile=args.mirror_tile.model_dump() if args.mirror_tile is not None else None,
            clear_mirror_tile=args.clear_mirror_tile,
            motion_blur=args.motion_blur.model_dump() if args.motion_blur is not None else None,
            clear_motion_blur=args.clear_motion_blur,
        )
        extra.update(fx_extra)
    elif isinstance(args, UpdateVisualArgs):
        from app.editing.advanced_ops import build_update_visual_ops

        target = clips.get(args.clip_id)
        if target is None:
            raise ValueError(f"Clip {args.clip_id!r} was not found in the current version.")
        ops, extra_patch = build_update_visual_ops(
            content,
            target,
            layout_preset=args.layout_preset,
            box=args.box,
            fit=args.fit,
            crop=args.crop.model_dump() if args.crop else None,
            clear_crop=args.clear_crop,
            corner_radius=args.corner_radius,
            border_color=args.border_color,
            border_width=args.border_width,
            shadow=args.shadow,
            device_frame=args.device_frame,
            glow_color=args.glow_color,
            glow_px=args.glow_px,
            clear_frame=args.clear_frame,
            blend_mode=args.blend_mode,
            x=args.x,
            y=args.y,
            z=args.z,
            scale=args.scale,
            rotation=args.rotation,
            flip_x=args.flip_x,
            flip_y=args.flip_y,
            corner_pin=args.corner_pin,
            clear_corner_pin=args.clear_corner_pin,
            rotate_x=args.rotate_x, rotate_y=args.rotate_y, perspective=args.perspective,
            parent_clip_id=args.parent_clip_id, velocity_blur=args.velocity_blur,
            blur_px=args.blur_px,
            opacity=args.opacity,
            muted=args.muted,
            gain_db=args.gain_db,
            audio_lead_seconds=args.audio_lead_seconds,
            audio_trail_seconds=args.audio_trail_seconds,
            post_process_bypass=args.post_process_bypass,
        )
        extra.update(extra_patch)
    elif isinstance(args, SetClipSpeedArgs):
        target = clips.get(args.clip_id)
        if target is None:
            raise ValueError(f"Clip {args.clip_id!r} was not found in the current version.")
        if args.ramp_preset is not None:
            from app.editing.motion_presets import compile_speed_ramp_ops

            ops, speed_extra = compile_speed_ramp_ops(
                content,
                target,
                ramp_preset=args.ramp_preset,
                intensity=args.intensity,
                preserve_pitch=args.preserve_pitch,
            )
        elif args.reverse:
            from app.editing.motion_presets import compile_reverse_clip_ops

            ops, speed_extra = compile_reverse_clip_ops(
                content,
                target,
                preserve_pitch=args.preserve_pitch,
            )
        elif args.curve is not None:
            from app.editing.motion_presets import compile_custom_speed_curve_ops

            ops, speed_extra = compile_custom_speed_curve_ops(
                content,
                target,
                curve_points=[pt.model_dump() for pt in args.curve],
                preserve_pitch=args.preserve_pitch,
            )
        else:
            from app.editing.advanced_ops import build_set_clip_speed_ops

            assert args.playback_rate is not None
            ops, speed_extra = build_set_clip_speed_ops(
                content,
                target,
                playback_rate=args.playback_rate,
                preserve_pitch=args.preserve_pitch,
                ripple=args.ripple,
            )
        extra.update(speed_extra)
    elif isinstance(args, SetColorGradeArgs):
        from app.editing.advanced_ops import build_set_color_grade_ops

        target = clips.get(args.clip_id) if args.clip_id else None
        if args.scope == "clip" and target is None:
            raise ValueError("scope='clip' requires an existing clip_id.")
        ops, grade_extra = build_set_color_grade_ops(
            content,
            scope=args.scope,
            clip=target,
            preset_id=args.preset_id,
            clear=args.clear,
            overrides={
                "intensity": args.intensity,
                "exposure": args.exposure,
                "contrast": args.contrast,
                "saturation": args.saturation,
                "temperature": args.temperature,
                "tint": args.tint,
                "s_curve": args.s_curve,
                "shadows_tint": args.shadows_tint,
                "highlights_tint": args.highlights_tint,
                "halation": args.halation,
                "chromatic_aberration": args.chromatic_aberration,
                "bloom": args.bloom,
                "bloom_threshold": args.bloom_threshold,
                "anamorphic_streak": args.anamorphic_streak,
                "anamorphic_tint": args.anamorphic_tint,
                "surface_texture": args.surface_texture,
                "surface_opacity": args.surface_opacity,
                "caption_scope": args.caption_scope,
                "vignette": args.vignette,
                "grain": args.grain,
            },
        )
        extra.update(grade_extra)
    elif isinstance(args, InsertAdjustmentArgs):
        from app.editing.advanced_ops import build_insert_adjustment_ops, build_set_mask_ops

        ops, adj_extra = build_insert_adjustment_ops(
            content,
            identity=identity.hex,
            start_seconds=args.start_seconds,
            end_seconds=args.end_seconds,
            preset_id=args.preset_id,
            grade_overrides={
                "intensity": args.intensity,
                "exposure": args.exposure,
                "contrast": args.contrast,
                "saturation": args.saturation,
                "temperature": args.temperature,
                "tint": args.tint,
                "s_curve": args.s_curve,
                "shadows_tint": args.shadows_tint,
                "highlights_tint": args.highlights_tint,
                "halation": args.halation,
                "chromatic_aberration": args.chromatic_aberration,
                "bloom_threshold": args.bloom_threshold,
                "anamorphic_streak": args.anamorphic_streak,
                "anamorphic_tint": args.anamorphic_tint,
                "surface_texture": args.surface_texture,
                "surface_opacity": args.surface_opacity,
                "vignette": args.vignette,
                "grain": args.grain,
            },
            blur_px=args.blur_px,
            bloom=args.bloom,
            opacity=args.opacity,
            blend_mode=args.blend_mode,
            layer=args.layer,
            layer_order=args.layer_order,
        )
        if args.mask is not None and ops and isinstance(ops[-1], AddClip):
            new_clip = ops[-1].clip
            mask_ops, mask_extra = build_set_mask_ops(
                content,
                new_clip,
                shape=args.mask.shape,
                center=args.mask.center,
                size=args.mask.size,
                corner_radius=args.mask.corner_radius,
                angle_deg=args.mask.angle_deg,
                progress=args.mask.progress,
                feather_px=args.mask.feather_px,
                invert=args.mask.invert,
                points=args.mask.points,
                matte_clip_id=args.mask.matte_clip_id,
                matte_mode=args.mask.matte_mode,
                wipe_in_seconds=args.mask.wipe_in_seconds,
                wipe_out_seconds=args.mask.wipe_out_seconds,
            )
            if mask_ops and isinstance(mask_ops[0], UpdateClip):
                upd = mask_ops[0]
                new_clip = new_clip.model_copy(update={
                    **({"object": upd.object} if upd.object is not None else {}),
                    **({"animations": upd.animations} if upd.animations is not None else {}),
                })
                ops[-1] = AddClip(op="add_clip", track_id=ops[-1].track_id, clip=new_clip)
            adj_extra["mask"] = mask_extra.get("mask")
        extra.update(adj_extra)
    elif isinstance(args, EditAudioClipArgs):
        from app.editing.revisions import build_audio_gain_animation
        from app.editing.timing import output_ticks_to_source_ticks, source_ticks_to_output_ticks
        from app.models.tables import SourceSnapshot

        target = clips.get(args.clip_id)
        if target is None or target.object.kind != "audio":
            raise ValueError("Select an existing audio clip to edit.")
        obj_patch: dict[str, Any] = {}
        for field_name in ("gain_db", "muted", "loop", "pan", "pitch_semitones", "tone", "duck_mode"):
            val = getattr(args, field_name)
            if val is not None:
                obj_patch[field_name] = val
        updated_obj = target.object.model_copy(update=obj_patch) if obj_patch else target.object
        old_source_id = str(target.source.snapshot_id) if target.source else None
        new_source_id = str(args.source_id) if args.source_id is not None else old_source_id
        update_fields: dict[str, Any] = {}
        if updated_obj != target.object:
            update_fields["object"] = updated_obj
        effective_range = target.range
        if args.source_id is not None and new_source_id != old_source_id:
            snapshot = await db.get(SourceSnapshot, args.source_id)
            _require_audio_source(snapshot, project)
            sources[snapshot.id] = snapshot
            if snapshot.id not in {b.snapshot_id for b in content.sources}:
                ops.append(BindSource(op="bind_source", snapshot_id=snapshot.id))
            limit = max([c.range.end for _, c in entries] + [scene.range.end for scene in content.scenes] + [0])
            new_out_dur = source_ticks_to_output_ticks(snapshot.duration_ticks, rate)
            new_end = min(limit, target.range.start + new_out_dur)
            if new_end <= target.range.start:
                raise ValueError("The replacement audio does not fit at this clip's start time.")
            used_source_end = min(
                snapshot.duration_ticks,
                output_ticks_to_source_ticks(new_end - target.range.start, rate),
            )
            update_fields["source"] = ClipSource(
                snapshot_id=snapshot.id,
                snapshot_digest=snapshot.digest,
                source_range=TimeRange(start=0, end=used_source_end),
            )
            if new_end != target.range.end:
                effective_range = TimeRange(start=target.range.start, end=new_end)
                update_fields["range"] = effective_range
        envelope_requested = (
            args.fade_in_seconds is not None
            or args.fade_out_seconds is not None
        )
        if envelope_requested:
            gain_anim_dict = build_audio_gain_animation(
                object_id=target.object.object_id,
                clip_start_ticks=effective_range.start,
                clip_end_ticks=effective_range.end,
                timebase=rate,
                fps_num=content.settings.fps.num,
                fps_den=content.settings.fps.den,
                fade_in_seconds=args.fade_in_seconds,
                fade_out_seconds=args.fade_out_seconds,
            )
            kept = [a for a in target.animations if a.property != "audio.gain"]
            new_animations = [*kept, Animation.model_validate(gain_anim_dict)] if gain_anim_dict else kept
            if [a.model_dump(mode="json") for a in new_animations] != [a.model_dump(mode="json") for a in target.animations]:
                update_fields["animations"] = new_animations
                extra["audio_gain_keyframes"] = len(gain_anim_dict["keyframes"]) if gain_anim_dict else 0
                extra["fade_in_seconds"] = args.fade_in_seconds
                extra["fade_out_seconds"] = args.fade_out_seconds
        extra["gain_db_before"] = target.object.gain_db
        extra["gain_db_after"] = updated_obj.gain_db
        extra["source_before"] = old_source_id
        extra["source_after"] = new_source_id
        if update_fields:
            ops.append(UpdateClip(op="update_clip", clip_id=target.clip_id, **update_fields))
    elif isinstance(args, SetLayerOrderArgs):
        from app.editing.advanced_ops import build_set_layer_order_ops

        target = clips.get(args.clip_id)
        if target is None:
            raise ValueError(f"Clip {args.clip_id!r} was not found in the current version.")
        ops, order_extra = build_set_layer_order_ops(
            content,
            clip_id=args.clip_id,
            position=args.position,
            reference_clip_id=args.reference_clip_id,
            identity=identity.hex,
        )
        extra.update(order_extra)
    elif isinstance(args, EditTextArgs):
        from app.editing.revisions import edit_text_ops

        treatment = args.treatment_patch()
        target = clips.get(args.clip_id)
        effective_text = args.text
        if args.spans and args.text is None and target and target.object.kind == "text":
            joined_spans = "".join(s.text for s in args.spans)
            # Styling spans can omit separators. Preserve the saved line whenever
            # it can be reconstructed by filling whitespace alone.
            try:
                treatment["spans"] = _repair_text_spans(target.object.text, args.spans)
            except ValueError:
                if args.scope != "clip":
                    raise
                effective_text = joined_spans
                treatment["spans"] = args.spans
        has_3d_patch = any(
            v is not None for v in (args.z, args.rotate_x, args.rotate_y, args.perspective, args.corner_pin)
        ) or args.clear_corner_pin
        has_core_text_patch = (
            effective_text is not None
            or bool(treatment)
            or args.clear_background
            or any(
                getattr(args, field) is not None
                for field in (
                    "preset_id", "font_id", "color", "karaoke", "highlight_color", "font_size", "weight",
                    "letter_spacing", "line_height", "text_transform", "background",
                    "background_mode", "background_opacity", "background_radius",
                    "background_padding", "align", "secondary_line_scale",
                    "position", "box", "rotation", "parent_clip_id", "post_process_bypass", "blur_px",
                )
            )
        )
        if (
            args.scope == "clip"
            and target is not None
            and target.object.kind == "text"
            and args.text is not None
            and args.text == target.object.text
            and not treatment
            and not has_3d_patch
            and all(
                getattr(args, field) is None
                for field in (
                    "preset_id", "font_id", "color", "karaoke", "highlight_color", "font_size", "weight",
                    "letter_spacing", "line_height", "text_transform", "background",
                    "background_mode", "background_opacity", "background_radius",
                    "background_padding", "align", "secondary_line_scale",
                    "position", "box", "rotation",
                )
            )
            and not args.clear_background
            and args.blur_px is None
        ):
            hint = (
                " Note: JSON tool calls strip leading zeros from bare numbers (e.g. '000' becomes 0 -> '0'); "
                "use a prefix like 'IDX 000' or draw numeric telemetry inside SVG/Canvas2D."
                if args.text.isdigit()
                else ""
            )
            raise ValueError(f"Clip {args.clip_id} already has text {args.text!r}; no change applied.{hint}")
        tf_3d_updates: dict[str, Any] = {
            k: v
            for k, v in (
                ("z", args.z),
                ("rotate_x", args.rotate_x),
                ("rotate_y", args.rotate_y),
                ("perspective", args.perspective),
            )
            if v is not None
        }
        if args.clear_corner_pin:
            tf_3d_updates["corner_pin"] = None
        elif args.corner_pin is not None:
            tf_3d_updates["corner_pin"] = resolve_corner_pin(
                args.corner_pin, content.settings.width, content.settings.height
            )
        if has_core_text_patch or not has_3d_patch:
            layout = resolve_canvas_box(args.box, content.settings.width, content.settings.height) if args.box else None
            ops, summary = edit_text_ops(
                content,
                scope=args.scope,
                clip_id=args.clip_id,
                clip_ids=args.clip_ids,
                scene_ids=args.scene_ids,
                track_id=args.track_id,
                text=effective_text,
                keep_derived=args.keep_derived,
                word_timings_by_clip=await _caption_edit_timings(db, project, content, entries, args, effective_text),
                treatment=treatment,
                preset_id=args.preset_id,
                font_id=args.font_id,
                color=args.color,
                karaoke=args.karaoke,
                highlight_color=args.highlight_color,
                font_size=args.font_size,
                weight=args.weight,
                letter_spacing=args.letter_spacing,
                line_height=args.line_height,
                text_transform=args.text_transform,
                background=args.background,
                clear_background=args.clear_background,
                background_mode=args.background_mode,
                background_opacity=args.background_opacity,
                background_radius=args.background_radius,
                background_padding=args.background_padding,
                align=args.align,
                secondary_line_scale=args.secondary_line_scale,
                position=args.position,
                box=layout,
                rotation=args.rotation,
                parent_clip_id=args.parent_clip_id,
                post_process_bypass=args.post_process_bypass,
                blur_px=args.blur_px,
            )
            if tf_3d_updates:
                ops = [
                    op.model_copy(
                        update={
                            "object": op.object.model_copy(
                                update={
                                    "transform": Transform.model_validate(
                                        {**op.object.transform.model_dump(), **tf_3d_updates}
                                    )
                                }
                            )
                        }
                    )
                    if isinstance(op, UpdateClip) and isinstance(op.object, TextObject)
                    else op
                    for op in ops
                ]
        else:
            effective_scope = "clips" if args.scope == "clip" and not args.clip_id and args.clip_ids else args.scope
            matched: list[Clip] = []
            if effective_scope == "clip":
                if not args.clip_id or args.clip_id not in clips or not isinstance(clips[args.clip_id].object, TextObject):
                    raise ValueError(f"Text clip {args.clip_id!r} was not found.")
                matched = [clips[args.clip_id]]
            elif effective_scope == "clips":
                for cid in args.clip_ids or []:
                    if cid not in clips or not isinstance(clips[cid].object, TextObject):
                        raise ValueError(f"Text clip {cid!r} was not found.")
                    matched.append(clips[cid])
            elif effective_scope == "scenes":
                scene_set = set(args.scene_ids or [])
                matched = [c for _, c in entries if isinstance(c.object, TextObject) and c.scene_id in scene_set]
            elif effective_scope == "track":
                matched = [c for t, c in entries if t.track_id == args.track_id and isinstance(c.object, TextObject)]
            elif effective_scope == "all_derived_captions":
                matched = [
                    c for t, c in entries
                    if t.role == "caption" and isinstance(c.object, TextObject)
                    and c.object.caption is not None and c.object.caption.state == "derived"
                ]
            if not matched:
                raise ValueError(f"No matching text clips found for scope={effective_scope!r}.")
            ops = [
                UpdateClip(
                    op="update_clip",
                    clip_id=c.clip_id,
                    object=c.object.model_copy(
                        update={
                            "transform": Transform.model_validate({**c.object.transform.model_dump(), **tf_3d_updates})
                        }
                    ),
                )
                for c in matched
            ]
            summary = {"scope": effective_scope, "updated_clip_ids": [c.clip_id for c in matched]}
        target = clips.get(args.clip_id)
        extra["text_summary"] = summary
    elif isinstance(args, TrimClipArgs):
        target = clips.get(args.clip_id)
        if target is None:
            raise ValueError("The selected clip does not exist in this version.")
        extra["target_before_seconds"] = [target.range.start / rate, target.range.end / rate]
        start = target.range.start + _ticks(args.start or 0, rate)
        end = (
            target.range.start + _ticks(args.end, rate)
            if args.end is not None
            else target.range.end
        )
        if (start, end) == (target.range.start, target.range.end):
            raise ValueError("The requested window already covers this clip.")
        if (
            end > target.range.end
            and start == target.range.start
            and target.object.kind in {"text", "image", "shape", "program", "adjustment"}
            and not target.animations
            and not target.linked_group_id
            and not getattr(target.object, "caption", None)
            and not (target.source and target.source.source_range)
            and args.ripple == "none"
        ):
            scene = next((s for s in content.scenes if s.scene_id == target.scene_id), None)
            if scene and end > scene.range.end:
                ops.append(UpdateScene(op="update_scene", scene_id=scene.scene_id,
                                       range=TimeRange(start=scene.range.start, end=end)))
            ops.append(UpdateClip(op="update_clip", clip_id=target.clip_id,
                                  range=TimeRange(start=start, end=end)))
        else:
            ops = [TemporalEdit(
                op="temporal_edit",
                action="trim",
                target=EditTarget(kind="clip", id=target.clip_id),
                start=start,
                end=end,
                source_policy="crop_1x", ripple=args.ripple,
            )]
    elif isinstance(args, SplitClipArgs):
        target = clips.get(args.clip_id)
        if target is None:
            raise ValueError("The selected clip does not exist in this version.")
        cut = target.range.start + _ticks(args.time, rate)
        if not target.range.start < cut < target.range.end:
            raise ValueError("The cut must be strictly inside the selected clip.")
        # A short stable native id is also a useful handle in a later round.
        # Historical requests must reproduce their original store digest.
        right = target.clip_id[:56] + "_right"
        if right in clips or historical_split:
            right = f"clp_{identity.hex}"
        ops = [SplitClip(
            op="split_clip",
            clip_id=target.clip_id,
            at=cut,
            new_clip_id=right,
            new_object_id=f"obj_{identity.hex}",
        )]
        extra = {
            "left_clip_id": target.clip_id,
            "right_clip_id": right,
            "cut_seconds": cut / rate,
        }
    elif isinstance(args, MoveClipArgs):
        edit_target = args.edit_target()
        related = resolve_temporal_target(content, edit_target, action="move")
        target_range = related.range
        extra["target_before_seconds"] = [target_range.start / rate, target_range.end / rate]
        start = _ticks(args.time, rate)
        if start == target_range.start:
            raise ValueError("The selection is already at that start time.")
        ops = [TemporalEdit(op="temporal_edit", action="move", target=edit_target,
                            ripple=args.ripple, start=start)]
    elif isinstance(args, TemporalTargetArgs):
        edit_target = args.edit_target()
        related = resolve_temporal_target(content, edit_target, action="delete")
        target_range = related.range
        extra["target_before_seconds"] = [target_range.start / rate, target_range.end / rate]
        if edit_target.kind == "clip" and args.ripple == "none":
            from app.editing.edits import RemoveClip

            if related.clip_ids != {args.clip_id}:
                raise ValueError("Removing this clip would also remove linked clips or derived captions.")
            if sum(len(track.clips) for track in content.timeline.tracks) == 1:
                raise ValueError("delete_clip cannot remove the version's only Clip.")
            ops = [RemoveClip(op="remove_clip", clip_id=args.clip_id)]
            remaining_end = max((c.range.end for _, c in entries if c.clip_id != args.clip_id), default=0)
            for scene in content.scenes:
                if scene.range.start < remaining_end < scene.range.end:
                    ops.append(UpdateScene(op="update_scene", scene_id=scene.scene_id,
                                           range=TimeRange(start=scene.range.start, end=remaining_end)))
        else:
            ops = [TemporalEdit(op="temporal_edit", action="delete", target=edit_target, ripple=args.ripple)]
        if edit_target.kind == "clip":
            extra["removed_clip_id"] = args.clip_id
        extra["media_preserved"] = True
        extra["note"] = (
            "Timeline clip(s) removed; underlying project assets and SourceSnapshots remain intact "
            "and available for reuse without re-fetching or regenerating."
        )
    return ops, extra, target


async def _resolve_onset_item(db, project, content, item, anchors):
    from app.editing.timing import frames_to_ticks
    from app.models.tables import SourceSnapshot

    anchor_id = getattr(item, "audio_clip_id", None)
    if not anchor_id:
        return item
    if anchor_id not in anchors:
        clip = next((c for t in content.timeline.tracks for c in t.clips if c.clip_id == anchor_id), None)
        if clip is None or clip.object.kind not in {"audio", "speech", "video"}:
            raise ValueError("Select a bound recording in the inspected timeline.")
        binding = clip.audio_override or clip.source
        if not binding or (clip.source_time_curve and not clip.audio_override):
            raise ValueError("Indexed placement requires a fixed, constant-rate recording.")
        snap = await db.get(SourceSnapshot, binding.snapshot_id)
        if snap is None or snap.owner_id != project.user_id or snap.digest != binding.snapshot_digest:
            raise ValueError("The bound recording is unavailable.")
        profile = (snap.meta or {}).get("audio_profile")
        if not profile:
            raise ValueError("The recording has no measured onset profile.")
        anchors[anchor_id] = (clip, profile["onsets"], _audio_source_window(content, clip))
    clip, points, (start, end) = anchors[anchor_id]
    settings = content.settings
    rate = settings.timebase
    speed = Fraction(str(1 if clip.audio_override else clip.playback_rate))
    fps = settings.fps

    def position(index):
        if index >= len(points):
            raise ValueError("Onset index exceeds this recording's measured event count.")
        measured = Fraction(str(points[index]["t"]))
        if not start <= measured < end:
            raise ValueError("Onset index is outside the bound clip's source window.")
        delta = (measured - start) / speed
        ticks = clip.range.start + delta * rate
        if not clip.range.start <= ticks < clip.range.end:
            raise ValueError("Onset lies outside the bound clip's timeline window.")
        frame = ticks_to_frames(ticks.numerator, rate * ticks.denominator, fps.num, fps.den)
        return frames_to_ticks(frame, rate, fps.num, fps.den)

    if isinstance(item, SplitClipArgs):
        target = next((c for t in content.timeline.tracks for c in t.clips if c.clip_id == item.clip_id), None)
        if target is None:
            raise ValueError("Select a clip in the inspected version.")
        return item.model_copy(update={"time": (position(item.onset_index) - target.range.start) / rate})
    start_seconds = (position(item.start_onset_index) / rate
                     if item.start_onset_index is not None else item.start_seconds)
    updates = {"start_seconds": start_seconds}
    if item.end_onset_index is not None:
        end_ticks = position(item.end_onset_index)
        if isinstance(item, InsertAudioArgs):
            updates["duration_seconds"] = (end_ticks - _ticks(start_seconds, rate)) / rate
        else:
            updates["end_seconds"] = end_ticks / rate
    return item.model_copy(update=updates)


async def _stage_track_items(db, project, content, items, identity):
    candidate = content.model_copy(deep=True)
    settings = candidate.settings
    frame_clock = (settings.timebase, settings.fps.num, settings.fps.den)
    sources = {}
    anchors = {}
    indexed_items = []
    for index, item in enumerate(items):
        try:
            indexed_items.append((index, await _resolve_onset_item(db, project, content, item, anchors)))
        except ValueError as exc:
            raise ValueError(f"items[{index}]: {exc}") from exc
    if isinstance(items[0], SplitClipArgs):
        original_clips = {clip.clip_id for track in content.timeline.tracks for clip in track.clips}
        for index, item in indexed_items:
            if item.clip_id not in original_clips:
                raise ValueError(f"items[{index}]: Select a clip in the inspected version.")
        # Every offset addresses the original clip. Cutting the tail
        # first leaves the original handle on the uncut prefix.
        indexed_items.sort(key=lambda pair: pair[1].time, reverse=True)
    elif isinstance(items[0], InsertAudioArgs):
        # Stage dialogue/SFX before open-ended music beds so music resolves its
        # default end to the batch's actual duration even on an empty timeline.
        indexed_items.sort(
            key=lambda pair: (pair[1].role == "music" or pair[1].music_id is not None)
            and pair[1].duration_seconds is None
        )
    for index, item in indexed_items:
        try:
            item_ops, _, _ = await _track_item_ops(
                db, project, candidate, item, uuid5(identity, str(index)), sources,
            )
            digests = {source.id: source.digest for source in sources.values()}
            for operation in item_ops:
                if isinstance(operation, AddClip):
                    window = operation.clip.range
                    if ticks_to_frames(window.start, *frame_clock) >= ticks_to_frames(window.end, *frame_clock):
                        raise ValueError("Each inserted clip must span at least one output frame.")
                apply_op_in_place(candidate, operation, digests)
        except ValueError as exc:
            raise ValueError(f"items[{index}]: {exc}") from exc
    return candidate


async def timeline_write_context(db, turn, version):
    provenance = version.skill_provenance
    creative_state = version.creative_state
    if turn is not None:
        from app.chat.readiness import creative_state_for_pending
        from app.models.schemas import BuiltInSkillReference, ExternalSkillReference, ProjectBrief
        from app.skills.loading import load_skill_creative_context

        pending = getattr(turn.project, "pending_brief", None)
        current_state = creative_state_for_pending(ProjectBrief.model_validate(pending)) if pending else None
        from app.chat.creative_review import scoped_state
        from app.models.schemas import CreativeState
        current_state = scoped_state(getattr(turn, "creative_review", None), current_state,
                                     CreativeState.model_validate(creative_state) if creative_state else None)
        if current_state:
            creative_state = current_state.model_dump(mode="json")
        reference = getattr(turn, "skill", None)
        if isinstance(reference, BuiltInSkillReference):
            provenance = {"skill_version": reference.version, "skill_reference": reference.model_dump(mode="json")}
        elif isinstance(reference, ExternalSkillReference):
            skill = getattr(turn, "skill_creative_contexts", {}).get(reference.skill_version_id)
            if skill is None:
                skill = await load_skill_creative_context(db, owner_id=turn.project.user_id, skill_version_id=reference.skill_version_id)
            provenance = {"skill_reference": reference.model_dump(mode="json"), "external_skill": skill.provenance}
    return provenance, creative_state


async def _stage_program(content, item, identity, *, replay, skip_match_ids=()):
    from app.editing.advanced_ops import choose_visual_track_and_order, matches_visual_layer
    from app.editing.scenes import derive_scenes

    rate = content.settings.timebase
    settings = content.settings
    snap_tol = frames_to_ticks(2, rate, settings.fps.num, settings.fps.den)
    existing_clip = None
    if item.clip_id is not None:
        existing_clip = next(
            (
                c
                for t in content.timeline.tracks
                if t.kind == "visual"
                for c in t.clips
                if c.clip_id == item.clip_id and isinstance(c.object, ProgramObject)
            ),
            None,
        )
        if existing_clip is None and not replay:
            raise ValueError(f"Program clip {item.clip_id!r} was not found.")
    if (item.start_seconds is None) != (item.end_seconds is None):
        raise ValueError("Specify both start_seconds and end_seconds to set a program clip window.")
    if item.start_seconds is not None and item.end_seconds is not None:
        raw_start = _ticks(item.start_seconds, rate)
        raw_end = _ticks(item.end_seconds, rate)
        start = frames_to_ticks(
            ticks_to_frames(raw_start, rate, settings.fps.num, settings.fps.den),
            rate, settings.fps.num, settings.fps.den,
        )
        end = frames_to_ticks(
            ticks_to_frames(raw_end, rate, settings.fps.num, settings.fps.den),
            rate, settings.fps.num, settings.fps.den,
        )
    elif existing_clip is not None:
        start, end = existing_clip.range.start, existing_clip.range.end
    elif item.scene_id is not None:
        scene = next((s for s in content.scenes if s.scene_id == item.scene_id), None)
        if scene is None:
            raise ValueError(f"Scene {item.scene_id!r} was not found.")
        start, end = scene.range.start, scene.range.end
    else:
        raise ValueError("A program clip requires start_seconds and end_seconds (or clip_id / scene_id).")
    if end <= start:
        raise ValueError("end_seconds must exceed start_seconds.")

    resolved_layer = item.layer or "main"

    layout = resolve_canvas_box(item.layout, settings.width, settings.height) if item.layout is not None else None
    full_canvas = LayoutBox(x=0, y=0, width=settings.width, height=settings.height)

    # Without an explicit clip_id, update an existing ProgramObject in place ONLY when
    # it is in the same layer slot AND aligned to the same [start, end) window (±2 frames)
    # and matches uniquely — never overwriting a sibling local card with a different box
    # or a clip just created earlier in the same batch.
    if existing_clip is None and not replay:
        same_layer_matches = [
            c
            for t in content.timeline.tracks
            if t.kind == "visual" and matches_visual_layer(t, resolved_layer)
            for c in t.clips
            if isinstance(c.object, ProgramObject)
            and c.clip_id not in skip_match_ids
            and abs(c.range.start - start) <= snap_tol
            and abs(c.range.end - end) <= snap_tol
            and (layout is None or c.object.layout == layout or c.object.layout == full_canvas)
        ]
        if len(same_layer_matches) == 1:
            existing_clip = same_layer_matches[0]

    if existing_clip is not None:
        clip_id = existing_clip.clip_id
        object_id = existing_clip.object.object_id
        if not replay:
            program = await audited_program(item)
            if layout is not None:
                existing_clip.object.layout = layout
            if item.parent_clip_id is not None:
                existing_clip.parent_clip_id = item.parent_clip_id
            if item.label is not None:
                existing_clip.object.label = item.label
            existing_clip.object.source = item.source
            existing_clip.object.sha256 = program["sha256"]
            if item.asset_ids is not None:
                existing_clip.object.asset_ids = [str(sid) for sid in item.asset_ids]
            if item.video_slots is not None:
                seen_slot_names: set[str] = set()
                parsed_slots: list[ProgramVideoSlot] = []
                for slot in item.video_slots:
                    if slot.name in seen_slot_names:
                        raise ValueError(f"Duplicate program video_slot name {slot.name!r}.")
                    seen_slot_names.add(slot.name)
                    parsed_slots.append(ProgramVideoSlot.model_validate(slot.model_dump()))
                existing_clip.object.video_slots = parsed_slots
            if item.opacity is not None:
                existing_clip.object.opacity = item.opacity
            if item.blend_mode is not None:
                existing_clip.object.blend_mode = item.blend_mode
            if item.post_process_bypass is not None:
                existing_clip.object.post_process_bypass = item.post_process_bypass
            if getattr(item, "blur_px", None) is not None:
                existing_clip.object.blur_px = item.blur_px if item.blur_px > 0 else None
            tf_updates: dict[str, Any] = {
                k: v
                for k, v in (
                    ("z", getattr(item, "z", None)),
                    ("rotate_x", getattr(item, "rotate_x", None)),
                    ("rotate_y", getattr(item, "rotate_y", None)),
                    ("perspective", getattr(item, "perspective", None)),
                )
                if v is not None
            }
            if getattr(item, "clear_corner_pin", False):
                tf_updates["corner_pin"] = None
            elif getattr(item, "corner_pin", None) is not None:
                tf_updates["corner_pin"] = resolve_corner_pin(
                    item.corner_pin, settings.width, settings.height
                )
            if tf_updates:
                existing_clip.object.transform = Transform.model_validate(
                    {**existing_clip.object.transform.model_dump(), **tf_updates}
                )
            if item.start_seconds is not None and item.end_seconds is not None:
                if abs(existing_clip.range.start - start) > snap_tol or abs(existing_clip.range.end - end) > snap_tol:
                    existing_clip.range = TimeRange(start=start, end=end)
            derive_scenes(content)
        return {
            "clip_id": clip_id,
            "object_id": object_id,
            "kind": "program",
            "updated_in_place": True,
            "window_seconds": [existing_clip.range.start / rate, existing_clip.range.end / rate],
        }

    clip_id = f"prog_{identity.hex[:12]}"
    object_id = f"obj_prog_{identity.hex[:12]}"
    if not replay:
        program = await audited_program(item)
        if resolved_layer == "main":
            for m_track in (t for t in content.timeline.tracks if t.kind == "visual" and t.role == "main"):
                for neighbor in m_track.clips:
                    if 0 < abs(start - neighbor.range.end) <= snap_tol and neighbor.range.end < end:
                        start = neighbor.range.end
                    if 0 < abs(end - neighbor.range.start) <= snap_tol and neighbor.range.start > start:
                        end = neighbor.range.start
        track_id, track_ops = choose_visual_track_and_order(
            content, start=start, end=end, layer=resolved_layer, identity=identity.hex
        )
        for op in track_ops:
            apply_op_in_place(content, op, {})
        scene = next((s for s in content.scenes if s.range.start <= start and end <= s.range.end), None)
        pin_tuple = (
            resolve_corner_pin(item.corner_pin, settings.width, settings.height)
            if getattr(item, "corner_pin", None) is not None
            else None
        )
        prog_transform = Transform(
            z=getattr(item, "z", None) or 0.0,
            rotate_x=getattr(item, "rotate_x", None) or 0.0,
            rotate_y=getattr(item, "rotate_y", None) or 0.0,
            perspective=getattr(item, "perspective", None) if getattr(item, "perspective", None) is not None else 1200.0,
            corner_pin=pin_tuple,
        )
        parsed_slots: list[ProgramVideoSlot] = []
        seen_slot_names: set[str] = set()
        for slot in item.video_slots or []:
            if slot.name in seen_slot_names:
                raise ValueError(f"Duplicate program video_slot name {slot.name!r}.")
            seen_slot_names.add(slot.name)
            parsed_slots.append(ProgramVideoSlot.model_validate(slot.model_dump()))
        obj = ProgramObject(
            kind="program",
            object_id=object_id,
            label=item.label,
            source=item.source,
            sha256=program["sha256"],
            asset_ids=[str(sid) for sid in (item.asset_ids or [])],
            video_slots=parsed_slots,
            layout=layout or LayoutBox(x=0, y=0, width=settings.width, height=settings.height),
            transform=prog_transform,
            opacity=item.opacity if item.opacity is not None else 1.0,
            blur_px=item.blur_px if getattr(item, "blur_px", None) else None,
            blend_mode=item.blend_mode or "normal",
            post_process_bypass=bool(item.post_process_bypass),
        )
        apply_op_in_place(
            content,
            AddClip(
                op="add_clip",
                track_id=track_id,
                clip=Clip(
                    clip_id=clip_id,
                    range=TimeRange(start=start, end=end),
                    scene_id=scene.scene_id if scene else None,
                    parent_clip_id=item.parent_clip_id,
                    object=obj,
                ),
            ),
            {},
        )
        derive_scenes(content)
    return {
        "clip_id": clip_id,
        "object_id": object_id,
        "kind": "program",
        "window_seconds": [start / rate, end / rate],
    }


async def edit_clip(
    db, *, name, project, opening_id, conversation_id, call_id, base, args, inspected_version=None, observed_preview=None, turn=None
):
    from app.chat.service import TurnStopped, _lock_turn_for_transcript_write

    opening = None
    if opening_id is not None:
        opening = await _lock_turn_for_transcript_write(db, opening_id)
        if opening.conversation_id != conversation_id or opening.role != "user":
            raise ValueError("The editing request is unavailable.")
    if name == "remove_clip" and type(args) is ClipArgs:
        args = TemporalTargetArgs(clip_id=args.clip_id)
    tool = WRITE_TOOLS.get(name)
    if tool and issubclass(tool.params_model, TrackEdit):
        validated = tool.params_model.model_validate(args)
        args = validated.items[0] if len(validated.items) == 1 else validated
    elif not tool or not isinstance(args, tool.params_model):
        raise ValueError("Arguments do not match this editor operation.")
    identity = uuid5(opening_id if opening_id is not None else project.id, str(call_id))
    if opening is not None:
        if str(identity) in (opening.intent or {}).get("media_replay_ids", {}) or await db.scalar(select(Message.id).where(
            Message.turn_id == opening_id, Message.intent["editor_media"].astext == str(identity),
        )):
            raise RequestMismatch("This call already belongs to a media request.")
    # A replay can arrive after the round reader has already observed our new
    # head. Reconstruct the original request against its immutable base and
    # let the store compare its digest before returning the committed row.
    previous = await db.scalar(
        select(CompositionVersion).where(
            CompositionVersion.request_id == str(identity),
            CompositionVersion.composition_id == UUID(base["composition_id"]),
        )
    )
    if previous is None:
        if opening is not None:
            from app.chat.creative_review import ensure_current_opening
            await ensure_current_opening(db, opening, call_identity=identity)
            if opening.turn_state != "in_flight":
                raise TurnStopped(str(opening_id))
        if inspected_version and inspected_version != base["composition_version_id"]:
            raise ValueError(
                "The timeline changed since inspection. Inspect the current clips again."
            )
    composition, version = await get_video_version(
        db,
        owner_id=project.user_id,
        version_id=previous.base_version_id if previous else UUID(base["composition_version_id"]),
    )
    if (
        str(composition.id) != base["composition_id"]
        or composition.origin_project_id != project.id
        or (not previous and version.content_digest != base["content_digest"])
    ):
        raise ValueError("The selected work or version changed.")
    content = content_of(version, project_scenes=True)
    entries = [(track, clip) for track in content.timeline.tracks for clip in track.clips]
    clips = {clip.clip_id: clip for _, clip in entries}
    commits = (opening.intent or {}).get("editor_commits", []) if opening is not None else []
    prior = next((c for c in commits if c["request"] == str(identity)), None)
    wire_args = args.model_dump(mode="json")
    if isinstance(args, EditTextArgs):
        wire_args.update({key: None for key, value in args.treatment_patch().items() if value is None})
    if isinstance(args, TrackEditItems):
        for item, wire in zip(args.items, wire_args["items"], strict=True):
            if isinstance(item, EditTextArgs):
                wire.update({key: None for key, value in item.treatment_patch().items() if value is None})
    if isinstance(args, InsertAudioArgs):
        # Preserve fingerprints of inserts committed before music fades were accepted.
        for field in ("fade_in_seconds", "fade_out_seconds", "sfx_slug"):
            if wire_args[field] is None:
                del wire_args[field]
    fingerprint = canonical_json_hash({"tool": name, "args": wire_args})
    if prior and prior["fingerprint"] != fingerprint:
        raise RequestMismatch("This native call already committed different parameters.")
    rate = content.settings.timebase
    extra = {}
    ops = []
    target = None
    candidate = None
    if name == "insert_program":
        items = args.items if isinstance(args, TrackEdit) else [args]
        candidate = content_of(previous) if previous else content.model_copy(deep=True)
        summaries = []
        batch_created_ids: set[str] = set()
        for index, item in enumerate(items):
            try:
                if not previous:
                    from app.models.tables import SourceSnapshot

                    for sid in item.asset_ids or []:
                        snapshot = await db.get(SourceSnapshot, sid)
                        if not snapshot_accessible_in_project(snapshot, owner_id=project.user_id, project_id=project.id,
                                                              kind="image") or not snapshot.storage_key:
                            raise ValueError("Select a fixed image snapshot accessible to this project.")
                        if sid not in {binding.snapshot_id for binding in candidate.sources}:
                            apply_op_in_place(candidate, BindSource(op="bind_source", snapshot_id=sid), {sid: snapshot.digest})
                    for slot in item.video_slots or []:
                        snapshot = await db.get(SourceSnapshot, slot.source_id)
                        if not snapshot_accessible_in_project(snapshot, owner_id=project.user_id, project_id=project.id,
                                                              kind="video") or not snapshot.storage_key:
                            raise ValueError(f"Video slot {slot.name!r}: select a fixed video snapshot accessible to this project.")
                        if slot.source_id not in {binding.snapshot_id for binding in candidate.sources}:
                            apply_op_in_place(candidate, BindSource(op="bind_source", snapshot_id=slot.source_id), {slot.source_id: snapshot.digest})
                summary = await _stage_program(
                    candidate, item, uuid5(identity, str(index)),
                    replay=bool(previous),
                    skip_match_ids=batch_created_ids,
                )
            except ValueError as exc:
                if isinstance(args, TrackEdit):
                    raise ValueError(f"items[{index}]: {exc}") from exc
                raise
            if not summary.get("updated_in_place"):
                batch_created_ids.add(summary["clip_id"])
            summaries.append(summary)
        if isinstance(args, TrackEdit):
            extra["programs"] = summaries
        else:
            extra["program"] = summaries[0]
    elif isinstance(args, TrackEdit):
        # Replaying a committed batch needs only the original fingerprint and
        # immutable versions, even when the underlying asset has since changed.
        if previous:
            if not prior:
                raise RequestMismatch("The committed batch has no matching request receipt.")
            candidate = content_of(previous)
        else:
            candidate = await _stage_track_items(db, project, content, args.items, identity)
    elif issubclass(tool.params_model, TrackEdit):
        args = await _resolve_onset_item(db, project, content, args, {})
        ops, extra, target = await _track_item_ops(
            db, project, content, args, identity, {}, historical_split=bool(previous and not prior),
        )
    elif isinstance(args, SetCameraArgs):
        from app.editing.advanced_ops import build_camera_track

        camera = None if args.clear else build_camera_track(
            content, [shot.model_dump() for shot in args.shots], perspective=args.perspective,
            wiggle=args.wiggle, wiggle_seconds=args.wiggle_seconds,
        )
        if camera != content.camera:
            ops.append(SetCamera(op="set_camera", camera=camera))
        extra["camera"] = {"cleared": args.clear, "shots": len(args.shots), "handheld": bool(args.wiggle)}
    elif isinstance(args, SetTransitionArgs):
        items = (
            list(args.transitions)
            if args.transitions
            else [
                TransitionPatch(
                    from_clip_id=args.from_clip_id or "",
                    to_clip_id=args.to_clip_id or "",
                    kind=args.kind,
                    duration_seconds=args.duration_seconds,
                )
            ]
        )
        applied_transitions: list[dict[str, Any]] = []
        snap_tol = frames_to_ticks(2, rate, content.settings.fps.num, content.settings.fps.den)
        snapped_ranges: dict[str, TimeRange] = {}
        for idx, item in enumerate(items):
            if item.from_clip_id not in clips or item.to_clip_id not in clips:
                raise ValueError(
                    f"Both from_clip_id ({item.from_clip_id!r}) and to_clip_id ({item.to_clip_id!r}) must exist on the current timeline."
                )
            from_c = clips[item.from_clip_id]
            to_c = clips[item.to_clip_id]
            from_end = snapped_ranges.get(from_c.clip_id, from_c.range).end
            to_rng = snapped_ranges.get(to_c.clip_id, to_c.range)
            delta = to_rng.start - from_end
            if delta != 0 and abs(delta) <= snap_tol and to_rng.end > from_end:
                # Close sub-2-frame rounding gaps between adjacent visual clips (same or cross-track).
                from_track = next((t for t in content.timeline.tracks if any(c.clip_id == from_c.clip_id for c in t.clips)), None)
                to_track = next((t for t in content.timeline.tracks if any(c.clip_id == to_c.clip_id for c in t.clips)), None)
                if from_track is not None and to_track is not None and from_track.kind == "visual" and to_track.kind == "visual":
                    new_to_rng = TimeRange(start=from_end, end=to_rng.end)
                    snapped_ranges[to_c.clip_id] = new_to_rng
                    snap_update: dict[str, Any] = {"range": new_to_rng}
                    if to_c.source is not None and to_c.source.source_range is not None:
                        from app.editing.timing import output_ticks_to_source_ticks

                        src_delta = output_ticks_to_source_ticks(delta, rate)
                        new_src_start = max(0, to_c.source.source_range.start - src_delta)
                        if new_src_start < to_c.source.source_range.end:
                            snap_update["source"] = to_c.source.model_copy(
                                update={"source_range": TimeRange(start=new_src_start, end=to_c.source.source_range.end)}
                            )
                    ops.append(UpdateClip(op="update_clip", clip_id=to_c.clip_id, **snap_update))
            existing = next(
                (
                    t for t in content.timeline.transitions
                    if t.from_clip_id == item.from_clip_id and t.to_clip_id == item.to_clip_id
                ),
                None,
            )
            duration_ticks = _ticks(item.duration_seconds, rate)
            transition_id = existing.transition_id if existing else f"trn_{identity.hex[:12]}_{idx}"
            transition = Transition(
                transition_id=transition_id,
                from_clip_id=item.from_clip_id,
                to_clip_id=item.to_clip_id,
                kind=item.kind,
                duration=duration_ticks,
                alignment="center",
            )
            if existing is not None and existing == transition:
                continue
            applied_transitions.append({
                "transition_id": transition_id,
                "from_clip_id": item.from_clip_id,
                "to_clip_id": item.to_clip_id,
                "kind": item.kind,
                "duration_seconds": duration_ticks / rate,
                "cut_seconds": clips[item.from_clip_id].range.end / rate,
            })
            ops.append(SetTransition(op="set_transition", transition=transition))
        if not ops:
            raise ValueError("This transition already has these settings.")
        if len(applied_transitions) == 1:
            extra["transition"] = applied_transitions[0]
        else:
            extra["transitions"] = applied_transitions
    elif isinstance(args, SetPostProcessArgs):
        from app.editing.advanced_ops import build_set_post_process_ops

        ops, post_extra = build_set_post_process_ops(
            content,
            preset_id=args.preset_id,
            clear=args.clear,
            overrides={
                "intensity": args.intensity,
                "bloom": args.bloom,
                "bloom_threshold": args.bloom_threshold,
                "anamorphic_streak": args.anamorphic_streak,
                "anamorphic_tint": args.anamorphic_tint,
                "halation": args.halation,
                "chromatic_aberration": args.chromatic_aberration,
                "vignette": args.vignette,
                "grain": args.grain,
                "surface_texture": args.surface_texture,
                "surface_opacity": args.surface_opacity,
                "caption_scope": args.caption_scope,
            },
        )
        extra.update(post_extra)
    elif isinstance(args, InsertBurstMontageArgs):
        from app.editing.advanced_ops import build_set_visual_fx_ops
        from app.editing.color_grades import ColorGrade

        anchors: dict[str, Any] = {}
        resolved_burst = await _resolve_onset_item(db, project, content, args, anchors)
        fps = content.settings.fps
        start_f = ticks_to_frames(_ticks(resolved_burst.start_seconds, rate), rate, fps.num, fps.den)
        end_f = ticks_to_frames(_ticks(resolved_burst.end_seconds, rate), rate, fps.num, fps.den)
        if end_f <= start_f:
            raise ValueError("Burst montage window must span at least one output frame.")

        cut_frames: list[int] = [start_f]
        if args.pacing_mode == "frames":
            f = start_f + args.step_frames
            while f < end_f:
                cut_frames.append(f)
                f += args.step_frames
            cut_frames.append(end_f)
        else:
            if not args.audio_clip_id:
                raise ValueError(f"pacing_mode={args.pacing_mode!r} requires audio_clip_id referencing a placed audio clip.")
            if args.audio_clip_id not in anchors:
                from app.models.tables import SourceSnapshot as _SourceSnapshot

                a_clip = next((c for t in content.timeline.tracks for c in t.clips if c.clip_id == args.audio_clip_id), None)
                if a_clip is None or a_clip.object.kind not in {"audio", "speech", "video"}:
                    raise ValueError("Select a bound recording in the inspected timeline.")
                a_binding = a_clip.audio_override or a_clip.source
                if not a_binding or (a_clip.source_time_curve and not a_clip.audio_override):
                    raise ValueError("Indexed placement requires a fixed, constant-rate recording.")
                a_snap = await db.get(_SourceSnapshot, a_binding.snapshot_id)
                if a_snap is None or a_snap.owner_id != project.user_id or a_snap.digest != a_binding.snapshot_digest:
                    raise ValueError("The bound recording is unavailable.")
                a_profile = (a_snap.meta or {}).get("audio_profile")
                if not a_profile:
                    raise ValueError("The recording has no measured onset profile.")
                anchors[args.audio_clip_id] = (a_clip, a_profile["onsets"], _audio_source_window(content, a_clip))
            audio_clip, a_points, (a_start, a_end) = anchors[args.audio_clip_id]
            a_speed = Fraction(str(1 if audio_clip.audio_override else audio_clip.playback_rate))
            def _onset_frame(idx: int) -> int:
                if idx >= len(a_points):
                    raise ValueError("Onset index exceeds this recording's measured event count.")
                measured = Fraction(str(a_points[idx]["t"]))
                delta = (measured - a_start) / a_speed
                ticks_val = audio_clip.range.start + delta * rate
                return ticks_to_frames(ticks_val.numerator, rate * ticks_val.denominator, fps.num, fps.den)

            anchor_frames: list[int] = [start_f]
            if args.pacing_mode == "onsets" and args.onset_indices:
                for idx in args.onset_indices:
                    af = _onset_frame(idx)
                    if start_f < af < end_f:
                        anchor_frames.append(af)
            else:
                for idx, pt in enumerate(a_points):
                    if float(pt.get("strength", 0.0)) < args.min_onset_strength:
                        continue
                    measured = Fraction(str(pt["t"]))
                    if not a_start <= measured < a_end:
                        continue
                    af = _onset_frame(idx)
                    if start_f < af < end_f:
                        anchor_frames.append(af)
            anchor_frames.append(end_f)
            anchor_frames = sorted(set(anchor_frames))
            if args.pacing_mode == "onsets":
                cut_frames = anchor_frames
            else:
                # Subdivide each beat/onset span into equal integer-frame pulses
                sub = args.subdivisions
                expanded = [start_f]
                for a_f, b_f in zip(anchor_frames, anchor_frames[1:]):
                    span_f = b_f - a_f
                    for s_i in range(1, sub):
                        sub_f = a_f + round(span_f * s_i / sub)
                        if expanded[-1] < sub_f < b_f:
                            expanded.append(sub_f)
                    if b_f > expanded[-1]:
                        expanded.append(b_f)
                cut_frames = expanded

        slice_count = len(cut_frames) - 1
        if slice_count <= 0:
            raise ValueError("Burst montage produced zero cuts.")
        if slice_count > MAX_TRACK_EDIT_ITEMS:
            raise ValueError(f"Burst montage expanded to {slice_count} cuts (max {MAX_TRACK_EDIT_ITEMS}). Narrow the window or increase step_frames.")
        if not args.cycle_sources and slice_count > len(args.sources):
            slice_count = len(args.sources)
            cut_frames = cut_frames[: slice_count + 1]

        burst_sources_cache: dict[tuple[str, Any], Any] = {}
        burst_items: list[InsertVisualArgs] = []
        for idx in range(slice_count):
            src_item = args.sources[idx % len(args.sources)]
            s_sec = frames_to_ticks(cut_frames[idx], rate, fps.num, fps.den) / rate
            e_sec = frames_to_ticks(cut_frames[idx + 1], rate, fps.num, fps.den) / rate
            snap = await _track_insert_source(db, project, src_item, burst_sources_cache)
            source_window_kwargs: dict[str, float] = {}
            if snap.kind == "video":
                slice_dur = max(1.0 / 60.0, e_sec - s_sec)
                video_dur = (snap.duration_ticks / SOURCE_TIMEBASE) if snap.duration_ticks else slice_dur
                src_start = float(src_item.source_start_seconds) if src_item.source_start_seconds is not None else 0.0
                if video_dur > 0 and src_start + slice_dur > video_dur:
                    src_start = max(0.0, video_dur - slice_dur)
                src_end = min(video_dur, src_start + slice_dur) if video_dur > 0 else src_start + slice_dur
                if src_end <= src_start:
                    src_start = 0.0
                    src_end = max(1.0 / 60.0, min(video_dur, slice_dur) if video_dur > 0 else slice_dur)
                source_window_kwargs = {
                    "source_start_seconds": round(src_start, 4),
                    "source_end_seconds": round(src_end, 4),
                }
            burst_items.append(
                InsertVisualArgs(
                    source_id=src_item.source_id,
                    asset_id=src_item.asset_id,
                    start_seconds=s_sec,
                    end_seconds=e_sec,
                    **source_window_kwargs,
                    fit=src_item.fit,
                    crop=src_item.crop,
                    layout_preset=args.layout_preset,
                    box=args.box,
                    layer=args.layer,
                    corner_radius=args.corner_radius,
                    border_color=args.border_color,
                    border_width=args.border_width,
                    mask=args.mask,
                    color_grade=args.color_grade,
                    muted=args.muted,
                )
            )

        candidate = await _stage_track_items(db, project, content, burst_items, identity)
        # Apply optional periodic strobe FX onto newly added burst clips
        before_ids = {c.clip_id for t in content.timeline.tracks for c in t.clips}
        added_clips = sorted(
            (c for t in candidate.timeline.tracks for c in t.clips if c.clip_id not in before_ids),
            key=lambda c: c.range.start,
        )
        strobe_applied: list[str] = []
        if args.strobe_every and args.strobe_fx:
            for idx, b_clip in enumerate(added_clips):
                if (idx + 1) % args.strobe_every != 0:
                    continue
                if args.strobe_fx in {"invert", "thermal", "posterize"}:
                    fx_kwargs: dict[str, Any] = (
                        {"invert": 1.0} if args.strobe_fx == "invert"
                        else {"thermal": 1.0} if args.strobe_fx == "thermal"
                        else {"posterize": 4}
                    )
                    fx_ops, _ = build_set_visual_fx_ops(candidate, b_clip, **fx_kwargs)
                    for fx_op in fx_ops:
                        apply_op_in_place(candidate, fx_op, {})
                    strobe_applied.append(b_clip.clip_id)
                elif args.strobe_fx == "flash_white":
                    flash_obj = b_clip.object.model_copy(
                        update={"color_grade": ColorGrade(exposure=1.0, contrast=-0.95, saturation=-1.0)}
                    )
                    apply_op_in_place(candidate, UpdateClip(op="update_clip", clip_id=b_clip.clip_id, object=flash_obj), {})
                    strobe_applied.append(b_clip.clip_id)
        extra["burst_summary"] = {
            "cut_count": len(added_clips),
            "pacing_mode": args.pacing_mode,
            "window_seconds": [round(frames_to_ticks(start_f, rate, fps.num, fps.den) / rate, 4),
                               round(frames_to_ticks(cut_frames[-1], rate, fps.num, fps.den) / rate, 4)],
            "strobe_clips": strobe_applied,
        }
        extra["created_clips"] = [
            {
                "clip_id": c.clip_id,
                "object_id": c.object.object_id,
                "kind": c.object.kind,
                "start_seconds": round(c.range.start / rate, 4),
                "end_seconds": round(c.range.end / rate, 4),
            }
            for c in added_clips
        ]
    elif isinstance(args, ConfigureTimelineArgs):
        from app.editing.edits import SetSettings
        from app.editing.revisions import composition_style_ops
        from app.editing.schemas import Fps

        settings = content.settings
        style_fields = {"accent_color", "canvas_bg", "backdrop_style", "theme"}
        requested_style = args.model_fields_set & (style_fields | {"update_captions"})
        if requested_style == {"canvas_bg"} and args.canvas_bg == settings.background:
            requested_style.clear()
        if requested_style:
            style = settings.style.model_dump(exclude_none=True) if settings.style else {"canvas_bg": settings.background}
            style.update(args.model_dump(include=style_fields, exclude_none=True))
            style["preset_id"] = "custom"
            ops, summary = composition_style_ops(content, **style, update_captions=args.update_captions,
                                                  update_transitions=False)
            extra.update(style=summary["style"], style_summary=summary)
            if ops and isinstance(ops[0], SetSettings):
                settings = ops.pop(0).settings
        updates = args.model_dump(include={"name", "caption_font_id"}, exclude_none=True)
        same_unversioned_name = (previous.settings.get("name") is None if previous else args.name == composition.name)
        if same_unversioned_name and settings.name is None:
            updates.pop("name", None)
        if args.aspect:
            width, height = {
                "16:9": (1920, 1080),
                "9:16": (1080, 1920),
                "1:1": (1080, 1080),
                "3:4": (1080, 1440),
            }[args.aspect]
            updates.update(width=width, height=height)
        if args.fps:
            updates["fps"] = Fps(num=args.fps)
        settings = settings.model_copy(update=updates)
        if settings != content.settings:
            ops.insert(0, SetSettings(op="set_settings", settings=settings))
        extra["settings"] = settings.model_dump(mode="json")
    else:
        raise ValueError(f"Unsupported editor operation {name!r}.")
    attribute_edit = isinstance(args, (
        EditTextArgs, EditAudioClipArgs, ConfigureTimelineArgs, SetCameraArgs, SetColorGradeArgs, SetPostProcessArgs, SetVisualFxArgs,
    ))
    unchanged_batch = isinstance(args, TrackEdit) and name in {
        "edit_text", "edit_audio_clip", "set_color_grade", "set_visual_fx",
    } and candidate == content
    if previous:
        provenance, creative_state = previous.skill_provenance, previous.creative_state
    else:
        provenance, creative_state = await timeline_write_context(db, turn, version)
    context_changed = (provenance, creative_state) != (version.skill_provenance, version.creative_state)
    unchanged = (attribute_edit and not ops) or unchanged_batch
    if not previous and unchanged and context_changed:
        # A fresh opening adds a user message even when the requested values
        # are already in force. That receipt alone must not advance the head.
        def authoring_context(raw):
            state = CreativeState.model_validate(raw or {})
            return state.model_dump(exclude={"content_digest", "commitments"})

        review = getattr(turn, "creative_review", None)
        if review and review.status not in {"approved", "direct"}:
            context_changed = (provenance != version.skill_provenance or
                               authoring_context(creative_state) != authoring_context(version.creative_state))
    if not previous and not context_changed and unchanged:
        await db.refresh(composition, attribute_names=["current_version_id"], with_for_update={"read": True})
        if composition.current_version_id != version.id:
            raise StaleBase("The timeline changed since inspection. Inspect the current version again.")
        if target is not None:
            track = next(t for t, c in entries if c.clip_id == target.clip_id)
            extra["current_clip"] = _clip_facts(track, target, content)
        return {
            "status": "unchanged", "noop": True, "note": "The requested values are already set. Continue with the next step.",
            "composition_id": str(composition.id), "version_id": str(version.id),
            "version": version.version, "content_digest": version.content_digest,
            "changed_clips": [], **extra,
        }
    if previous is None and opening is not None:
        # The pointer and the immutable version live in the same store transaction.
        # Neither becomes visible unless the version passes validation and CAS.
        active = await db.scalar(
            select(Message.id)
            .where(
                Message.turn_id == opening_id,
                Message.intent["frame"]["status"].astext == "active",
                Message.intent["frame"]["call_id"].astext == call_id,
            )
            .order_by(Message.seq.desc())
            .limit(1)
        )
        marker = {
            "request": str(identity),
            "tool": name,
            "native_call_id": call_id,
            "base_version_id": str(version.id),
            "composition_id": str(composition.id),
            "fingerprint": fingerprint,
            "activity_row": str(active) if active else None,
        }
        opening.intent = {**(opening.intent or {}), "editor_commits": [*commits, marker]}
    if name == "insert_audio" and not previous:
        from sqlalchemy import update
        from app.models.tables import Music

        for item in args.items if isinstance(args, TrackEditItems) else [args]:
            if item.music_id:
                await db.execute(update(Music).where(Music.id == item.music_id).values(use_count=Music.use_count + 1))
    if candidate is not None:
        from app.editing.scenes import derive_scenes

        derive_scenes(candidate)
        if creative_state:
            candidate.creative_state = CreativeState.model_validate(creative_state)
    _, saved, replayed = await apply_composition_edits(
        db,
        owner_id=project.user_id,
        composition_id=composition.id,
        base_version_id=version.id,
        base_digest=version.content_digest,
        request_id=str(identity),
        skill_provenance=provenance,
        creative_state=CreativeState.model_validate(creative_state) if creative_state and creative_state != version.creative_state else None,
        content=candidate,
        ops=None if candidate is not None else ops,
    )
    saved_content = content_of(saved)
    if name in {"remove_clip", "trim_clip"}:
        remaining = {c.clip_id for t in saved_content.timeline.tracks for c in t.clips}
        extra["removed_clip_ids"] = sorted(clips.keys() - remaining)
        if name == "remove_clip":
            extra["media_preserved"] = True
            extra.setdefault(
                "note",
                "Timeline clip(s) removed; underlying project assets and SourceSnapshots remain intact "
                "and available for reuse without re-fetching or regenerating.",
            )
    # Stacking edits change the owning track or its order without changing the Clip.
    old_layers = {c.clip_id: (t.track_id, t.order) for t, c in entries} if name == "set_layer_order" else {}
    changed_entries = [
        (t, c) for t in saved_content.timeline.tracks for c in t.clips
        if c != clips.get(c.clip_id) or (old_layers and old_layers.get(c.clip_id) != (t.track_id, t.order))
    ]
    saved_clips = [c for _, c in changed_entries]
    if isinstance(args, TrackEdit):
        changed = [{"clip_id": c.clip_id, "object_id": c.object.object_id, "track_id": t.track_id, "kind": c.object.kind,
                    "start_seconds": round(c.range.start / rate, 4), "end_seconds": round(c.range.end / rate, 4)}
                   for t, c in changed_entries]
        extra["batch_summary"] = {
            "items": len(args.items),
            "changed_clips": len(changed),
            "added_clips": sum(c.clip_id not in clips for c in saved_clips),
            "window_seconds": [round(min(c.range.start for c in saved_clips) / rate, 4),
                               round(max(c.range.end for c in saved_clips) / rate, 4)] if saved_clips else None,
        }
        created = [row for row in changed if row["clip_id"] not in clips]
        if created:
            extra["created_clips"] = created
        else:
            extra["updated_clips"] = [row["clip_id"] for row in changed]
    else:
        origins = await _load_snapshot_origins(db, saved_clips)
        changed = [
            _clip_facts(t, c, saved_content, origins)
            for t, c in changed_entries
        ]

    if name == "insert_audio":
        extra["audio_clips"] = [
            {"clip_id": c.clip_id, "audio_profile": await _inspect_clip_audio(
                db, project, saved_content, c, InspectClipArgs(clip_id=c.clip_id))}
            for t, c in changed_entries if t.kind == "audio" and c.clip_id not in clips
        ]
    return {
        "composition_id": str(composition.id),
        "base_version_id": str(version.id),
        "version_id": str(saved.id),
        "version": saved.version,
        "content_digest": saved.content_digest,
        "target_before_seconds": [target.range.start / rate, target.range.end / rate] if target else None,
        **extra,
        "replayed": replayed,
        "changed_clips": changed,
        "clip_count": sum(len(t.clips) for t in saved_content.timeline.tracks),
        "added_clips": [c["clip_id"] for c in changed if c["clip_id"] not in clips],
    }


def project_editor_reply(text, labels, user_text):
    if not text:
        return text
    zh = any("\u4e00" <= c <= "\u9fff" for c in user_text)
    keys = [re.escape(key) for key in sorted(labels, key=len, reverse=True)]
    keys.extend([r"[0-9a-fA-F]{8}(?:-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12}", r"[0-9a-fA-F]{32,64}",
                 r"(?:clp|obj|scn|trk|snap|comp|ver)_[A-Za-z0-9_-]+"])
    pattern = r"\]\(#+(workbench:[^\s)]*)|(?<![\w-])`?(" + "|".join(keys) + r")`?(?![\w-])"
    def replace_id(match):
        if match[1]:
            return f"](#{match[1]}"
        localized = labels.get(match[2], ("该项目", "this item"))
        return localized[0 if zh else 1]
    return re.sub(pattern, replace_id, text, flags=re.ASCII)


def _remember_labels(turn, facts, version_id, digest, number, composition_id=None):
    labels = turn.__dict__.setdefault("_editor_labels", {})
    if composition_id is not None:
        cid = str(composition_id)
        for token in (cid, cid[:8], cid[:12]):
            labels[token] = ("当前作品", "this composition")
    for identity in (str(version_id), digest):
        for token in (identity, identity[:8], identity[:12]):
            labels[token] = (f"第 {number} 版", f"version {number}")
    for item in facts:
        window = f"{item['start_seconds']:g}–{item['end_seconds']:g}"
        labels[item["clip_id"]] = (window + " 秒的片段", "the " + window + " s clip")
        labels[item["object_id"]] = (window + " 秒的对象", "the object at " + window + " s")


async def _save_preview_fingerprint(db, turn):
    if not getattr(turn, "turn_id", None) or not getattr(turn, "conversation_id", None):
        return
    from app.chat.conversation_context import lock_context, working_context, store_working_context
    from app.chat.service import _lock_turn_for_transcript_write

    await _lock_turn_for_transcript_write(db, turn.turn_id, require_in_flight=True)
    conversation = await lock_context(db, turn.conversation_id)
    working = working_context(conversation)
    preview = {key: turn._editor_last_preview[key] for key in ("composition_version_id", "content_digest", "sheet_sha256")}
    working["latest_preview"] = turn.working["latest_preview"] = preview
    store_working_context(conversation, working)
    await db.commit()


def _missing_video_snapshot(turn):
    candidates = ", ".join(sorted(map(str, getattr(turn, "observed_videos", ())))[:12])
    return ToolObservation(
        "Select an accessible prepared video snapshot. Copy the exact snapshot_id from the receipt."
        + (f" Already sampled here: {candidates}" if candidates else ""), ok=False,
    )


async def execute_editor(turn, name, args, *, statements=()):
    from app.chat.editor_media import media_scope_error

    if isinstance(args, TrackEdit) and len(args.items) == 1:
        args = args.items[0]
    text = getattr(turn, "text", "")
    if error := media_scope_error(name, text, statements):
        return ToolObservation(error, ok=False, user_error=error)
    base = getattr(turn, "_video_base_ref", None)
    pin = getattr(turn, "_editor_output_pin", None) or {}
    if pin.get("unavailable"):
        return ToolObservation("Select an accessible output before continuing.", ok=False)
    if pin.get("output_id") and not base:
        return ToolObservation("Choose an editable version before changing this historical Output.", ok=False)
    if name == "design_voice":
        from app.pipeline.voices import design_and_save_voice
        from app.providers.voice import VoiceError

        if not turn.project:
            return ToolObservation("A project is required to design and save a voice.", ok=False)
        async with AsyncSessionLocal() as db:
            try:
                from app.chat.creative_review import ensure_current_opening
                from app.chat.service import _lock_turn_for_transcript_write

                opening = await _lock_turn_for_transcript_write(db, turn.turn_id, require_in_flight=True)
                await ensure_current_opening(db, opening, call_identity=current_call_id())
                # Voice design calls the provider directly. Fence uncertain retries
                # before dispatch, without holding the Stop lock over network I/O.
                fingerprint = canonical_json_hash(args.model_dump(mode="json"))
                submitted = (opening.intent or {}).get("voice_design_requests", {})
                if current_call_id() in submitted or fingerprint in submitted.values():
                    return ToolObservation("Voice design already submitted. Check the voice library.", ok=False)
                opening.intent = {**opening.intent, "voice_design_requests": {**submitted, current_call_id(): fingerprint}}
                await db.commit()
                voice_row = await design_and_save_voice(
                    db,
                    owner_id=turn.project.user_id,
                    name=args.name,
                    prompt=args.prompt,
                    preview_text=args.preview_text,
                    languages=args.languages,
                    tone_tags=args.tone_tags,
                    compatible_styles=args.compatible_styles,
                    gender=args.gender,
                    age_band=args.age_band,
                    scope="user",
                    status="ready",
                    description=args.description,
                )
            except (ValueError, VoiceError) as exc:
                from app.pipeline.errors import user_error_line
                detail = user_error_line(exc, turn.project.language)
                return ToolObservation(detail, ok=False, user_error=detail)
        from app.providers import storage
        voice_key = voice_row.preview_audio_key or voice_row.reference_audio_key
        voice_preview_url = (storage.public_url(voice_key) if voice_key else None) or f"/api/v1/voices/{voice_row.id}/audio"
        return ToolObservation(
            json.dumps(
                {
                    "voice_id": str(voice_row.id),
                    "provider_voice_id": voice_row.provider_voice_id,
                    "name": voice_row.name,
                    "languages": list(voice_row.languages or []),
                    "tone_tags": list(voice_row.tone_tags or []),
                    "compatible_styles": list(voice_row.compatible_styles or []),
                    "scope": voice_row.scope,
                    "status": voice_row.status,
                    "preview_url": voice_preview_url,
                    "saved_to_library": True,
                }
            )
        )
    if name == "extract_frame":
        import asyncio
        import hashlib
        import io
        from PIL import Image
        from app.editing.sources import register_snapshot
        from app.models.schemas import AssetStatus, AssetType
        from app.models.tables import Asset, SourceSnapshot
        from app.pipeline.subject_matting import extract_video_frame_rgb
        from app.providers import storage

        if not turn.project:
            return ToolObservation("A project is required to extract a still frame.", ok=False)
        async with AsyncSessionLocal() as db:
            source_id = args.source_id
            pinned_digest = None
            if args.clip_id:
                if not base:
                    return ToolObservation("Inspect or save a timeline before addressing a clip_id.", ok=False)
                _, version = await get_video_version(
                    db, owner_id=turn.project.user_id, version_id=UUID(base["composition_version_id"])
                )
                tracks = content_of(version).timeline.tracks if version else []
                clip = next((c for t in tracks for c in t.clips if c.clip_id == args.clip_id), None)
                if clip is None or not clip.source or clip.object.kind != "video":
                    return ToolObservation("Select a saved video clip with a fixed source.", ok=False)
                source_id, pinned_digest = clip.source.snapshot_id, clip.source.snapshot_digest
            parent = await db.get(SourceSnapshot, source_id)
            if (
                not snapshot_accessible_in_project(parent, owner_id=turn.project.user_id, project_id=turn.project.id, kind="video")
                or not parent.storage_key
                or (pinned_digest is not None and parent.digest != pinned_digest)
            ):
                return _missing_video_snapshot(turn)
            parent_id, parent_key, parent_digest, parent_meta = parent.id, parent.storage_key, parent.digest, dict(parent.meta or {})
        local_path = None
        try:
            local_path = await storage.download_to_temp(parent_key)
            if local_path is None:
                raise ValueError("Video source bytes could not be downloaded.")
            rgb = await asyncio.to_thread(extract_video_frame_rgb, local_path, float(args.at_seconds))
            buf = io.BytesIO()
            Image.fromarray(rgb).save(buf, format="PNG")
            png_bytes = buf.getvalue()
            digest = hashlib.sha256(png_bytes).hexdigest()
            width, height = int(rgb.shape[1]), int(rgb.shape[0])
        except Exception as exc:
            return ToolObservation(f"Could not extract frame: {exc}", ok=False)
        finally:
            if local_path is not None:
                try:
                    local_path.unlink(missing_ok=True)
                except OSError:
                    pass
        asset_id = uuid5(parent_id, f"extract_frame:{parent_digest}:{float(args.at_seconds):.6f}")
        key = storage.library_key(turn.project.user_id, asset_id, f"{digest}.png")
        try:
            await storage.save(key, io.BytesIO(png_bytes), "image/png", create_only=True)
        except FileExistsError:
            pass
        zh = (turn.project.language or "").startswith("zh")
        base_title = parent_meta.get("title") or ("视频" if zh else "Video")
        title = f"{base_title[:220]} · {float(args.at_seconds):.2f}s"
        origin = {"kind": "extract_frame", "parent_snapshot_id": str(parent_id), "at_seconds": float(args.at_seconds)}
        media = {"width": width, "height": height, "has_audio": False, "has_alpha": False}
        async with AsyncSessionLocal() as db:
            asset = await db.get(Asset, asset_id)
            if asset is None:
                asset = Asset(
                    id=asset_id,
                    user_id=turn.project.user_id,
                    type=AssetType.IMAGE,
                    title=title,
                    file_url=key,
                    processing_status=AssetStatus.COMPLETED,
                    meta={"origin": origin, "content_sha256": digest, **media},
                )
                db.add(asset)
                await db.flush()
            snap = await register_snapshot(
                db,
                owner_id=turn.project.user_id,
                asset=asset,
                kind="image",
                storage_key=key,
                digest=digest,
                duration_ticks=None,
                origin_project_id=turn.project.id,
                identity=uuid5(asset_id, "still_frame"),
                captured_at=asset.created_at,
                meta={"title": title, "origin": origin, **media},
            )
            await db.commit()
            snap_id = str(snap.id)
        return ToolObservation(
            json.dumps(
                {
                    "status": "available",
                    "role": "still_frame",
                    "kind": "image",
                    "asset_id": str(asset_id),
                    "snapshot_id": snap_id,
                    "digest": digest,
                    "parent_snapshot_id": str(parent_id),
                    "at_seconds": float(args.at_seconds),
                    "dimensions": [width, height],
                    "note": "Frozen still PNG saved to library; pass snapshot_id to insert_visual, extract_subject, or insert_program.",
                },
                ensure_ascii=False,
            )
        )
    if name == "track_motion":
        import asyncio
        from app.models.tables import SourceSnapshot
        from app.pipeline.motion_tracking import track_planar_surface, track_point_motion
        from app.providers import storage

        if not turn.project:
            return ToolObservation("A project is required to run motion tracking.", ok=False)
        async with AsyncSessionLocal() as db:
            source_id = args.source_id
            pinned_digest = None
            start_s = args.start_seconds
            end_s = args.end_seconds
            canvas_w, canvas_h = 1920, 1080
            if base:
                _, cur_ver = await get_video_version(
                    db, owner_id=turn.project.user_id, version_id=UUID(base["composition_version_id"])
                )
                if cur_ver is not None:
                    cur_content = content_of(cur_ver)
                    canvas_w, canvas_h = cur_content.settings.width, cur_content.settings.height
                    if args.clip_id:
                        clip = next((c for t in cur_content.timeline.tracks for c in t.clips if c.clip_id == args.clip_id), None)
                        if clip is None or not clip.source or clip.object.kind != "video":
                            return ToolObservation("Select a saved video clip with a fixed source.", ok=False)
                        source_id, pinned_digest = clip.source.snapshot_id, clip.source.snapshot_digest
                        if clip.source.source_range is not None:
                            if start_s is None:
                                start_s = clip.source.source_range.start / SOURCE_TIMEBASE
                            if end_s is None:
                                end_s = clip.source.source_range.end / SOURCE_TIMEBASE
            elif args.clip_id:
                return ToolObservation("Save a timeline before tracking by clip_id.", ok=False)

            parent = await db.get(SourceSnapshot, source_id)
            if (
                not snapshot_accessible_in_project(parent, owner_id=turn.project.user_id, project_id=turn.project.id)
                or parent.kind != "video"
                or not parent.storage_key
                or (pinned_digest is not None and parent.digest != pinned_digest)
            ):
                return ToolObservation("Select an accessible fixed video snapshot for track_motion.", ok=False)
            dur_s = (parent.duration_ticks / SOURCE_TIMEBASE) if parent.duration_ticks else None
            if start_s is None:
                start_s = 0.0
            if end_s is None:
                end_s = min(start_s + 10.0, dur_s) if dur_s else start_s + 5.0
            storage_key = parent.storage_key

        local_path = await storage.download_to_cache(storage_key)
        if local_path is None:
            return ToolObservation("The video source could not be loaded for motion tracking.", ok=False)
        try:
            if args.mode == "planar":
                result = await asyncio.to_thread(
                    track_planar_surface,
                    local_path,
                    initial_corners=list(args.initial_corners),
                    start_seconds=float(start_s),
                    end_seconds=float(end_s),
                    sample_fps=float(args.sample_fps),
                )
            else:
                result = await asyncio.to_thread(
                    track_point_motion,
                    local_path,
                    anchor_xy=tuple(args.anchor_xy),
                    start_seconds=float(start_s),
                    end_seconds=float(end_s),
                    sample_fps=float(args.sample_fps),
                    canvas_width=int(canvas_w),
                    canvas_height=int(canvas_h),
                )
        except ValueError as exc:
            return ToolObservation(str(exc), ok=False, user_error=str(exc))
        return ToolObservation(json.dumps(result, ensure_ascii=False))
    if name == "search_stickers":
        from app.editing.sources import register_snapshot
        from app.models.schemas import AssetStatus, AssetType, MediaInput, MediaInputType
        from app.models.tables import Asset
        from app.providers import storage
        from app.tools.video.stickers import (
            bytes_sha256,
            contact_sheet_data_url,
            render_sticker_png,
            search_sticker_candidates,
        )

        if args.import_sticker_id:
            if not turn.project:
                return ToolObservation("A project is required to import a sticker.", ok=False)
            try:
                entry, png_bytes, width, height = await render_sticker_png(
                    args.import_sticker_id,
                    outline_px=args.outline_px,
                    outline_color=args.outline_color,
                )
            except Exception as exc:  # noqa: BLE001
                return ToolObservation(f"Sticker import failed: {exc}", ok=False)
            digest = bytes_sha256(png_bytes)
            asset_id = uuid5(
                turn.project.user_id,
                f"sticker:{entry.sticker_id}:{args.outline_px}:{args.outline_color}:{digest[:16]}",
            )
            key = storage.library_key(turn.project.user_id, asset_id, f"{digest}.png")
            try:
                await storage.save(key, png_bytes, "image/png", create_only=True)
            except FileExistsError:
                pass
            origin = {
                "kind": "sticker",
                "sticker_id": entry.sticker_id,
                "style": entry.style,
                "license": entry.license_name,
                "outline_px": args.outline_px,
            }
            media = {"width": width, "height": height, "has_audio": False, "has_alpha": True}
            async with AsyncSessionLocal() as db:
                asset = await db.get(Asset, asset_id)
                if asset is None:
                    asset = Asset(
                        id=asset_id,
                        user_id=turn.project.user_id,
                        type=AssetType.IMAGE,
                        title=entry.title,
                        file_url=key,
                        processing_status=AssetStatus.COMPLETED,
                        meta={"origin": origin, "content_sha256": digest, **media},
                    )
                    db.add(asset)
                    await db.flush()
                snap = await register_snapshot(
                    db,
                    owner_id=turn.project.user_id,
                    asset=asset,
                    kind="image",
                    storage_key=key,
                    digest=digest,
                    duration_ticks=None,
                    origin_project_id=turn.project.id,
                    identity=uuid5(asset_id, "sticker_snapshot"),
                    captured_at=asset.created_at,
                    meta={"title": entry.title, "origin": origin, **media},
                )
                await db.commit()
                snap_id = str(snap.id)
            return ToolObservation(
                json.dumps(
                    {
                        "status": "available",
                        "role": "sticker",
                        "kind": "image",
                        "sticker_id": entry.sticker_id,
                        "title": entry.title,
                        "license": entry.license_name,
                        "asset_id": str(asset_id),
                        "snapshot_id": snap_id,
                        "digest": digest,
                        "dimensions": [width, height],
                        "has_alpha": True,
                        "insert_hint": "Transparent sticker PNG saved to library; place with insert_visual(source_id=snapshot_id, fit='contain', layout_preset='custom', box={x: '10%', y: '20%', width: 240, height: 240}) in canvas px or '%' and animate with animate_object or track_motion.",
                    },
                    ensure_ascii=False,
                )
            )
        items, sheet_jpeg = await search_sticker_candidates(
            query=args.query or "",
            style=args.style,
            limit=args.limit,
        )
        images = (
            (
                MediaInput(
                    type=MediaInputType.IMAGE,
                    mime="image/jpeg",
                    data_url=contact_sheet_data_url(sheet_jpeg),
                    caption="Expressive sticker candidates (#0..#N) on checkerboard background — pick an exact sticker_id and call search_stickers(import_sticker_id=...).",
                ),
            )
            if sheet_jpeg
            else ()
        )
        return ToolObservation(
            json.dumps(
                {
                    "query": args.query,
                    "style": args.style,
                    "candidates": items,
                    "next_step": "Inspect the attached contact sheet and call search_stickers(import_sticker_id='<chosen>', outline_px=0..16) to save the sticker as a transparent PNG snapshot.",
                },
                ensure_ascii=False,
            ),
            images=images,
        )
    if name == "instantiate_template":
        from app.models.tables import Project
        from app.skills.store import SkillNotFoundError, get_fill_template_version
        from app.skills.templatize import instantiate_composition_template
        from app.templates.service import get_accessible_template, instantiate_template_record

        if not turn.project:
            return ToolObservation("A project is required to instantiate a template.", ok=False)
        tpl_ref = getattr(turn, "_template_reference", None) or {}
        tpl_id_raw = tpl_ref.get("template_id")
        tpl_version_raw = tpl_ref.get("version_id")
        if not tpl_id_raw and not tpl_version_raw:
            return ToolObservation("No composition template is bound to this conversation.", ok=False)
        async with AsyncSessionLocal() as db:
            project_row = await db.get(Project, turn.project.id)
            if project_row is None:
                return ToolObservation("Project not found.", ok=False)
            from app.chat.creative_review import scoped_state
            from app.chat.readiness import creative_state_for_pending

            review = getattr(turn, "creative_review", None)
            state = scoped_state(review, creative_state_for_pending(turn._current_pending())) if review else None
            request_id = str(uuid5(turn.turn_id, f"template:{current_call_id()}")) if current_call_id() else None
            existing_comp_id = None
            existing_ver_id = None
            base_ref = getattr(turn, "_video_base_ref", None) or {}
            if base_ref.get("composition_id"):
                try:
                    existing_comp_id = UUID(str(base_ref["composition_id"]))
                except ValueError:
                    existing_comp_id = None
            if base_ref.get("composition_version_id"):
                try:
                    existing_ver_id = UUID(str(base_ref["composition_version_id"]))
                except ValueError:
                    existing_ver_id = None
            try:
                from app.chat.service import _lock_turn_for_transcript_write
                from app.chat.creative_review import ensure_current_opening
                opening = await _lock_turn_for_transcript_write(db, turn.turn_id, require_in_flight=True)
                await ensure_current_opening(db, opening, call_identity=request_id)
                if not request_id:
                    return ToolObservation("A native template call identity is required.", ok=False)
                commits = (opening.intent or {}).get("editor_commits", [])
                prior = next((m for m in commits if m["request"] == request_id), None)
                fingerprint = canonical_json_hash({"template": tpl_ref, "args": args.model_dump(mode="json")})
                if prior:
                    if prior["fingerprint"] != fingerprint:
                        return ToolObservation("This call already applied a different template.", ok=False)
                    return ToolObservation("This template call was already saved. Inspect the current timeline.")
                activity = await db.scalar(select(Message.id).where(
                    Message.turn_id == opening.id, Message.intent["frame"]["call_id"].astext == current_call_id(),
                ).order_by(Message.seq.desc()).limit(1))
                marker = {"request": request_id, "tool": name, "native_call_id": current_call_id(),
                          "fingerprint": fingerprint,
                          "activity_row": str(activity) if activity else None}
                opening.intent = {**opening.intent, "editor_commits": [*commits, marker]}
                if tpl_id_raw:
                    template_row = await get_accessible_template(
                        db, owner_id=turn.project.user_id, template_id=UUID(str(tpl_id_raw))
                    )
                    if template_row is None:
                        return ToolObservation("Bound composition template is no longer accessible.", ok=False)
                    result = await instantiate_template_record(
                        db,
                        owner_id=turn.project.user_id,
                        project=project_row,
                        template=template_row,
                        composition_id=existing_comp_id,
                        base_version_id=existing_ver_id,
                        name=args.name,
                        slot_bindings=[b.model_dump(mode="json") for b in args.slot_bindings],
                        propagate_shared=args.propagate_shared,
                        creative_state=state, request_id=request_id,
                    )
                else:
                    try:
                        tpl_version = await get_fill_template_version(
                            db, owner_id=turn.project.user_id, skill_version_id=UUID(str(tpl_version_raw))
                        )
                    except SkillNotFoundError:
                        return ToolObservation("Bound composition template is no longer accessible.", ok=False)
                    result = await instantiate_composition_template(
                        db,
                        owner_id=turn.project.user_id,
                        project=project_row,
                        template_version=tpl_version,
                        composition_id=existing_comp_id,
                        base_version_id=existing_ver_id,
                        name=args.name,
                        slot_bindings=[b.model_dump(mode="json") for b in args.slot_bindings],
                        propagate_shared=args.propagate_shared,
                        creative_state=state, request_id=request_id,
                    )
                await db.commit()
            except ValueError as exc:
                return ToolObservation(str(exc), ok=False, user_error=str(exc))
        new_comp_id = result["composition_id"]
        new_ver_id = result["version_id"]
        turn._video_base_ref = {
            "composition_id": new_comp_id,
            "composition_version_id": new_ver_id,
            "content_digest": result["content_digest"],
            "version": result["version"],
        }
        if getattr(turn, "_editor_output_pin", None):
            turn._editor_output_pin["version_id"] = new_ver_id
        turn._inspected_version = new_ver_id
        turn._timeline_has_clips = result["clip_count"] > 0
        recent = getattr(turn, "_editor_recent", {})
        applied = list(recent.get("applied", [])) if recent.get("composition_id") == new_comp_id else []
        applied.append({
            "version": result["version"],
            "tool": "instantiate_template",
            "filled_slot_count": result["filled_slot_count"],
            "unfilled_slot_count": result["unfilled_slot_count"],
        })
        turn._editor_recent = {
            "composition_id": new_comp_id,
            "version_id": new_ver_id,
            "version": result["version"],
            "clips": {},
            "applied": applied[-12:],
        }
        group = current_group_id()
        if group:
            turn._batch_commit = (group, turn._video_base_ref, set())
        return ToolObservation(json.dumps(result, ensure_ascii=False), version_saved=True)
    if name == "inspect_source_frames":
        import base64

        from app.chat.activity_receipts import source_frames_receipt
        from app.editing.advanced_ops import extract_source_frames
        from app.models.schemas import MediaInput, MediaInputType
        from app.models.tables import SourceSnapshot
        from app.providers.storage import download_to_temp

        if not turn.project:
            return ToolObservation("A project is required to inspect source frames.", ok=False)
        async with AsyncSessionLocal() as db:
            snap = await db.get(SourceSnapshot, args.source_id)
            storage_key: str | None = None
            duration_s: float = 0.0
            meta: dict[str, Any] = {}
            resolved_kind = "snapshot"
            if snapshot_accessible_in_project(snap, owner_id=turn.project.user_id, project_id=turn.project.id, kind="video"):
                storage_key = snap.storage_key
                duration_s = float(snap.duration_ticks or 0) / SOURCE_TIMEBASE
                meta = snap.meta or {}
            else:
                return _missing_video_snapshot(turn)
        local_path = None
        try:
            local_path = await download_to_temp(storage_key)
            if local_path is None:
                raise ValueError("Video source bytes could not be downloaded.")
            probed_width = meta.get("width")
            probed_height = meta.get("height")
            if duration_s <= 0 or not probed_width or not probed_height:
                import av

                with av.open(str(local_path), mode="r") as container:
                    vstream = next((s for s in container.streams if s.type == "video"), None)
                    if vstream is not None:
                        probed_width = probed_width or int(vstream.width or 0) or None
                        probed_height = probed_height or int(vstream.height or 0) or None
                    if duration_s <= 0:
                        if container.duration:
                            duration_s = float(container.duration) / float(av.time_base)
                        elif vstream is not None and vstream.duration and vstream.time_base:
                            duration_s = float(vstream.duration * vstream.time_base)
            if duration_s <= 0:
                raise ValueError("Unable to probe duration for this video source.")
            extracted = await extract_source_frames(
                local_path, duration_s, args.timestamps_seconds
            )
        except Exception as exc:
            return ToolObservation(f"Could not extract source frames: {exc}", ok=False)
        finally:
            if local_path is not None:
                try:
                    local_path.unlink(missing_ok=True)
                except OSError:
                    pass
        images = tuple(
            MediaInput(
                type=MediaInputType.IMAGE,
                mime="image/jpeg",
                data_url=f"data:image/jpeg;base64,{base64.b64encode(raw).decode('ascii')}",
                caption=f"Source {args.source_id} · t={ts:.3f}s (source clock)",
            )
            for ts, raw in extracted
        )
        if not images:
            return ToolObservation("The requested window contained no decodable frames.", ok=False)
        turn.observed_windows.add((args.source_id, tuple(sorted(set(args.timestamps_seconds or [])))))
        orientation = None
        if probed_width and probed_height:
            orientation = (
                "portrait" if probed_height > probed_width
                else "landscape" if probed_width > probed_height
                else "square"
            )
        payload = {
            "source_id": str(args.source_id),
            "resolved_as": resolved_kind,
            "asset_id": str(snap.asset_id) if snap.asset_id else None,
            "digest": snap.digest,
            "name": meta.get("title"),
            "evidence": "Sampled source frames. Only captioned images are attached now. Earlier observations remain valid for this snapshot.",
            "recheck_reason": args.recheck_reason,
            "duration_seconds": duration_s,
            "width": probed_width,
            "height": probed_height,
            "orientation": orientation,
            "sampled_timestamps_seconds": [ts for ts, _ in extracted],
            "overlays_added": False,
        }
        return ToolObservation(
            json.dumps(payload, ensure_ascii=False),
            images=images,
            receipt=source_frames_receipt(payload["name"], payload["sampled_timestamps_seconds"]),
            retain_image_for=str(args.source_id),
            project_text=json.dumps(
                {
                    **payload,
                    "frames_omitted": True,
                    "note": "Prior samples, not unseen footage. Reuse the findings. Reinspect only for an unresolved detail or new purpose.",
                },
                ensure_ascii=False,
            ),
        )
    if not base and turn.project is not None and name == "insert_sfx":
        from app.chat.editor_media import execute_generate_sfx

        try:
            return await execute_generate_sfx(turn, args, None, None)
        except (ValueError, PermissionError) as exc:
            return ToolObservation(str(exc), ok=False, user_error=str(exc))
    if not base and turn.project is not None and name in {"extract_subject", "generate_voice", "generate_music", "generate_video", "generate_image"}:
        from app.chat.editor_media import generate_media

        try:
            return await generate_media(turn, name, args, None, None, statements=statements)
        except CreditsInsufficientError:
            raise
        except (ValueError, PermissionError) as exc:
            return ToolObservation(str(exc), ok=False)
    if turn.project is None:
        return ToolObservation("Open a project to edit its timeline.", ok=False)
    async with AsyncSessionLocal() as db:
        try:
            if not base:
                from app.editing.store import project_timeline

                if getattr(turn, "_mcp_stateless", False):
                    composition, version = await project_timeline(db, turn.project)
                else:
                    from app.chat.creative_review import ensure_current_opening, scoped_state
                    from app.chat.readiness import creative_state_for_pending
                    from app.chat.service import _lock_turn_for_transcript_write
                    opening = await _lock_turn_for_transcript_write(db, turn.turn_id, require_in_flight=True)
                    await ensure_current_opening(db, opening)
                    review = getattr(turn, "creative_review", None)
                    initial = scoped_state(review, creative_state_for_pending(turn._current_pending())) if review else None
                    composition, version = await project_timeline(db, turn.project, initial_state=initial, require_new=bool(review))
                turn._initialized_work = str(composition.id)
                await db.commit()
                base = turn._video_base_ref = {
                    "composition_id": str(composition.id), "composition_version_id": str(version.id),
                    "content_digest": version.content_digest,
                }
            if name in WRITE_TOOLS:
                group = current_group_id()
                items = args.items if isinstance(args, TrackEdit) else [args]
                if group and any(isinstance(item, (InsertAudioArgs, InsertVisualArgs)) and
                                 getattr(turn, "_generated_in_response", {}).get(str(item.source_id)) == group
                                 for item in items):
                    raise ValueError("Use the fixed source returned by generation in the next response.")
                previous_write = getattr(turn, "_batch_commit", None)
                if group and previous_write and previous_write[0] == group:
                    base = previous_write[1]
                    target_ids = {getattr(item, "clip_id", None) or getattr(item, "id", None) for item in items}
                    target_ids.update(getattr(item, "from_audio_clip_id", None) for item in items)
                    target_ids.update(getattr(item, "audio_clip_id", None) for item in items)
                    for item in items:
                        target_ids.add(getattr(item, "parent_clip_id", None))
                        if isinstance(item, (TemporalTargetArgs, AnimateObjectArgs)):
                            target_ids.update(item.clip_ids or [])
                    if target_ids.intersection(previous_write[2]):
                        raise ValueError("Observe the saved split before addressing the new clip or object.")
                stateless_mcp = bool(getattr(turn, "_mcp_stateless", False))
                if not current_call_id() or (not stateless_mcp and not turn.turn_id):
                    raise ValueError("A persisted turn and native call identity are required.")
                from contextlib import nullcontext
                from app.chat.editor_recovery import editor_lock_key

                lock_target = turn.project.id if stateless_mcp else turn.turn_id
                with getattr(turn.db, "no_autoflush", nullcontext()):
                    await turn.db.execute(
                        select(func.pg_advisory_xact_lock(editor_lock_key(lock_target)))
                    )
                result = await edit_clip(
                    db,
                    name=name,
                    project=turn.project,
                    opening_id=None if stateless_mcp else turn.turn_id,
                    conversation_id=None if stateless_mcp else turn.conversation_id,
                    call_id=current_call_id(),
                    base=base,
                    args=args,
                    turn=turn, observed_preview=getattr(turn, "_editor_last_preview", None),
                    inspected_version=(base["composition_version_id"] if group and previous_write and previous_write[0] == group
                                       else getattr(turn, "_inspected_version", None)),
                )
                if result.get("noop"):
                    return ToolObservation(json.dumps(result), ok=True)
                _remember_labels(
                    turn,
                    result["changed_clips"],
                    result["version_id"],
                    result["content_digest"],
                    result["version"],
                    composition_id=result["composition_id"],
                )
                for summary in result.get("programs", []) or ([result["program"]] if "program" in result else []):
                    turn._editor_labels[summary["clip_id"]] = ("场景动效", "the scene graphics")
                recent = getattr(turn, "_editor_recent", {})
                focused = (
                    dict(recent.get("clips", {}))
                    if recent.get("version_id") == result["base_version_id"]
                    else {}
                )
                for removed_id in result.get("removed_clip_ids", []):
                    focused.pop(removed_id, None)
                for clip in result["changed_clips"]:
                    if "batch_summary" in result:
                        focused.pop(clip["clip_id"], None)
                        continue
                    entry = {
                        k: clip[k]
                        for k in ("clip_id", "object_id", "kind", "start_seconds", "end_seconds")
                    }
                    if clip.get("kind") == "audio":
                        entry["gain_db"] = clip.get("gain_db")
                        entry["has_gain_automation"] = clip.get("has_gain_automation")
                        if clip.get("source"):
                            entry["source_snapshot_id"] = clip["source"].get("snapshot_id")
                    elif clip.get("kind") == "text":
                        entry["text"] = clip.get("text")
                        entry["style"] = clip.get("style")
                        entry["treatment"] = clip.get("treatment")
                        entry["caption_state"] = clip.get("caption_state")
                        entry["karaoke_active"] = clip.get("karaoke_active")
                    elif clip.get("kind") == "shape":
                        entry["geometry"] = clip["geometry"]
                    focused[clip["clip_id"]] = entry
                applied = (
                    list(recent.get("applied", []))
                    if recent.get("composition_id") == result["composition_id"]
                    else []
                )
                if not any(item["version"] == result["version"] for item in applied):
                    receipt = {
                        "version": result["version"],
                        "tool": name,
                        **({"batch_summary": result["batch_summary"]} if "batch_summary" in result else
                           {"changed_clip_ids": [c["clip_id"] for c in result["changed_clips"][:8]]}),
                    }
                    if "batch_summary" not in result and name in {"split_clip", "trim_clip", "move_clip", "remove_clip"}:
                        receipt["target_before_seconds"] = result["target_before_seconds"]
                        receipt["target_after_seconds"] = {
                            c["clip_id"]: [c["start_seconds"], c["end_seconds"]]
                            for c in result["changed_clips"]
                        }
                    if name == "edit_audio_clip" and "batch_summary" not in result:
                        g_before = result["gain_db_before"]
                        g_after = result["gain_db_after"]
                        receipt.update(
                            clip_id=args.clip_id,
                            gain_db_before=g_before,
                            gain_db_after=g_after,
                            gain_delta_db=round(g_after - g_before, 2),
                        )
                    if "style_summary" in result:
                        receipt["style"] = result["style_summary"].get("style")
                    if "program" in result:
                        receipt["program"] = result["program"]
                    if "programs" in result:
                        receipt["programs"] = [
                            {"clip_id": p["clip_id"]}
                            for p in result["programs"]
                        ]
                    if "created_clips" in result:
                        receipt["created_clip_ids"] = [c["clip_id"] for c in result["created_clips"][:12]]
                    if name == "set_transition":
                        if "transition" in result:
                            receipt["transition"] = result["transition"]
                        else:
                            receipt["transitions_count"] = len(result.get("transitions", []))
                    if "right_clip_id" in result:
                        receipt["right_clip_id"] = result["right_clip_id"]
                    before = getattr(turn, "_editor_last_preview", None)
                    before_vid = (before.get("version_id") or before.get("composition_version_id")) if isinstance(before, dict) else None
                    if before and before_vid == result["base_version_id"] and before.get("window_seconds") is not None:
                        receipt["previewed_before_edit"] = before["window_seconds"]
                    applied.append(receipt)
                    if len(applied) > 12:
                        applied = applied[-12:]
                turn._editor_recent = {
                    "composition_id": result["composition_id"],
                    "version_id": result["version_id"],
                    "clips": dict(list(focused.items())[-24:]),
                    "applied": applied,
                }
                # All later calls, including media authorization, must compare
                # against the version we just committed, not the round's input.
                turn._video_base_ref = {
                    "composition_id": result["composition_id"], "composition_version_id": result["version_id"],
                    "content_digest": result["content_digest"],
                }
                if group:
                    new_ids = set(result["added_clips"])
                    new_ids.update(c["object_id"] for c in result["changed_clips"] if c["clip_id"] in new_ids)
                    if previous_write and previous_write[0] == group:
                        new_ids.update(previous_write[2])
                    turn._batch_commit = (group, turn._video_base_ref, new_ids)
                turn._timeline_has_clips = bool(result["clip_count"])
                turn._inspected_version = result["version_id"]
                if getattr(turn, "_editor_output_pin", None):
                    turn._editor_output_pin["version_id"] = result["version_id"]
                turn._video_presentation_pending = None
                if "batch_summary" in result:
                    result = {k: v for k, v in result.items() if k not in {"changed_clips", "target_before_seconds"}}
                return ToolObservation(json.dumps(result), version_saved=True)
            # The round snapshot predates writes in this native call group.
            # Inspect, preview, and media tools must see that group's latest committed version.
            batch_commit = getattr(turn, "_batch_commit", None)
            if (
                name in {
                    "preview",
                    "inspect_timeline",
                    "inspect_clip",
                    "insert_sfx",
                    "extract_subject",
                    "export_video",
                    "generate_voice",
                    "generate_music",
                    "generate_video",
                    "generate_image",
                }
                and batch_commit
                and batch_commit[0] == current_group_id()
            ):
                base = batch_commit[1]
            inspect_version_id = (
                args.version_id
                if name == "inspect_timeline" and getattr(args, "version_id", None) is not None
                else UUID(base["composition_version_id"])
            )
            composition, version = await get_video_version(
                db,
                owner_id=turn.project.user_id,
                version_id=inspect_version_id,
            )
            if (
                composition.origin_project_id != turn.project.id
                or (inspect_version_id == UUID(base["composition_version_id"]) and version.content_digest != base["content_digest"])
                or str(composition.id) != base["composition_id"]
            ):
                raise ValueError("This version is outside the selected project.")
            version_key = f"composition:{version.id}:{version.content_digest}"
            if name in {"inspect_timeline", "inspect_clip"}:
                turn._inspected_version = str(version.id)
                content = content_of(version, project_scenes=True)
                clips = sorted(
                    ((track, c) for track in content.timeline.tracks for c in track.clips),
                    key=lambda pair: (pair[1].range.start, pair[0].order, pair[1].clip_id),
                )
                if name == "inspect_clip":
                    target = next((item for item in clips if item[1].clip_id == args.clip_id), None)
                    if target is None:
                        raise ValueError("The selected clip does not exist in this version.")
                    neighbors = [item for item in clips if item[0].track_id == target[0].track_id]
                    index = neighbors.index(target)
                    page = neighbors[max(0, index - 1) : index + 2]
                    scope = {
                        "target_clip_id": args.clip_id,
                        "transform_animations": _transform_animations(target[1].animations),
                        "object_animations": _object_animations(target[1].animations, content.settings.timebase),
                        **({"program_source": target[1].object.source} if isinstance(target[1].object, ProgramObject) else {}),
                    }
                    profile = await _inspect_clip_audio(db, turn.project, content, target[1], args)
                    if profile is not None:
                        scope["audio_profile"] = profile
                    if getattr(args, "include_word_timings", False):
                        scope["word_timings"], _ = await _clip_word_ruler(db, turn.project, content, target[1])
                else:
                    page = clips[args.offset : args.offset + 24]
                    next_offset = args.offset + len(page)
                    scope = {
                        "settings": content.settings.model_dump(mode="json"),
                        "tracks": [t.model_dump(exclude={"clips"}) for t in content.timeline.tracks],
                        "fps": content.settings.fps.model_dump(),
                        **({"camera": {
                            "perspective": content.camera.perspective,
                            "animations": _object_animations(content.camera.animations, content.settings.timebase),
                        }} if content.camera else {}),
                        "scenes": [
                            {"scene_id": scene.scene_id, "scene_number": number,
                             "start_seconds": scene.range.start / content.settings.timebase,
                             "end_seconds": scene.range.end / content.settings.timebase}
                            for number, scene in enumerate(content.scenes, 1)
                        ],
                        "offset": args.offset,
                        "next_offset": next_offset if next_offset < len(clips) else None,
                        "transitions": [
                            {
                                "transition_id": t.transition_id,
                                "from_clip_id": t.from_clip_id,
                                "to_clip_id": t.to_clip_id,
                                "kind": t.kind,
                                "duration_seconds": t.duration / content.settings.timebase,
                            }
                            for t in content.timeline.transitions
                        ],
                    }
                origins = await _load_snapshot_origins(db, [clip for _, clip in page])
                facts = [_clip_facts(track, clip, content, origins) for track, clip in page]
                _remember_labels(
                    turn, facts, version.id, version.content_digest, version.version,
                    composition_id=composition.id,
                )
                return ToolObservation(
                    json.dumps(
                        {
                            **base,
                            "version_id": str(version.id),
                            "count": len(clips),
                            **scope,
                            "canvas_px": [content.settings.width, content.settings.height],
                            "background": content.settings.background,
                            "composition_style": _composition_style_summary(content),
                            **(
                                {"composition_color_grade": content.settings.color_grade.model_dump(mode="json")}
                                if content.settings.color_grade is not None
                                else {}
                            ),
                            **(
                                {"composition_post_process": content.settings.post_process.model_dump(mode="json")}
                                if content.settings.post_process is not None
                                else {}
                            ),
                            "timebase": content.settings.timebase,
                            "source_timebase": SOURCE_TIMEBASE,
                            "clips": facts,
                        }
                    ),
                    valid_for_key=version_key,
                )
            if name in {"preview", "export_video"} and not any(t.clips for t in content_of(version).timeline.tracks):
                raise ValueError("The timeline is empty. Insert audio, a visual, a shape or text before preview or export.")
            if name == "insert_sfx":
                from app.chat.editor_media import execute_generate_sfx

                await db.close()
                return await execute_generate_sfx(turn, args, composition, version)
            if name in {"extract_subject", "export_video", "generate_voice", "generate_music", "generate_video", "generate_image"}:
                from app.chat.editor_media import generate_media

                # Submission rechecks ownership and head in its own transaction.
                await db.close()
                return await generate_media(turn, name, args, composition, version, statements=statements)
            if name != "preview":
                raise ValueError("Unknown editor operation.")
            import base64
            from app.editing.service import storyboard_block, video_version_read
            from app.providers.storage import get_project_output_dir
            from app.tools.video.preview import (
                composition_diagnostics,
                enrich_video_scrub,
                inspect_preview_frames,
                saved_preview_media,
                save_playback,
                snap_preview_range_to_transitions,
                source_framing,
            )

            content = content_of(version, project_scenes=True)
            end_tick = max((c.range.end for t in content.timeline.tracks for c in t.clips), default=0)
            if not end_tick:
                raise ValueError("The saved work has no previewable clips.")
            requested = args.ranges or [PreviewWindow(start_seconds=0, end_seconds=end_tick / content.settings.timebase)]
            read_base = await video_version_read(db, owner_id=turn.project.user_id, version_id=version.id)
            reads, adjusted = [], []
            for window in requested:
                if window.end_seconds > end_tick / content.settings.timebase:
                    raise ValueError(f"Preview must stay within composition seconds 0–{end_tick / content.settings.timebase:g}.")
                target, snapped = snap_preview_range_to_transitions(content, VideoRangeScrubTarget(**window.model_dump()))
                read = await enrich_video_scrub(db, read_base, owner_id=turn.project.user_id, target=target)
                preview = read["video_preview"]
                if preview["status"] != "ready":
                    detail = preview.get("detail") or ", ".join(
                        f"{item['clip_id']}[{item['kind']}]" for item in preview.get("pending", [])[:6]
                    )
                    return ToolObservation(f"{preview.get('reason') or preview['status']}: {detail}", ok=False,
                                           user_error="The selected portion of the saved work is not ready for review.")
                reads.append(read)
                adjusted.append(snapped)
            await db.close()
            previews = [read["video_preview"] for read in reads]
            if args.inspect_seconds and len(previews) == 1:
                max_s = end_tick / content.settings.timebase
                if any(ts < 0 or ts > max_s for ts in args.inspect_seconds):
                    raise ValueError(f"inspect_seconds must stay within composition seconds 0–{max_s:g}.")
                media, evidence = await inspect_preview_frames(previews[0], version.id, args.inspect_seconds)
            else:
                media, evidence = await saved_preview_media(previews, version.id)
            source_metas: dict[str, dict[str, Any]] = {}
            bound_ids = list({c.source.snapshot_id for t in content.timeline.tracks for c in t.clips if c.source})
            if bound_ids:
                from app.models.tables import SourceSnapshot as _PreviewSnapshot

                async with AsyncSessionLocal() as meta_db:
                    snap_rows = (
                        await meta_db.scalars(select(_PreviewSnapshot).where(_PreviewSnapshot.id.in_(bound_ids)))
                    ).all()
                    source_metas = {str(s.id): dict(s.meta or {}) for s in snap_rows}
            diagnostics = composition_diagnostics(
                content,
                previews[0]["video_spec"],
                source_metas=source_metas,
                pixel_checks=evidence.get("pixel_checks"),
            )
            evidence["layout_checks"] = diagnostics["layout_checks"]
            if "pixel_checks" in diagnostics:
                evidence["pixel_checks"] = diagnostics["pixel_checks"]
            evidence["diagnostics"] = diagnostics
            # Cache full-film preview artifacts on the turn so a follow-up review_video()
            # on the same version runs the independent Director Review with zero redundant render.
            if not args.inspect_seconds and not args.ranges and media:
                turn._editor_last_preview_bundle = {
                    "version_id": str(version.id),
                    "spec": previews[0]["video_spec"],
                    "diagnostics": diagnostics,
                    "media": media,
                    "content_digest": version.content_digest,
                    "evidence": evidence,
                }
            windows = [p["scope"]["source_range_seconds"] for p in previews]
            for i, snapped in enumerate(adjusted):
                if snapped:
                    evidence["windows"][i]["requested_range_seconds"] = requested[i].model_dump()
            if len(previews) == 1:
                covered = set(previews[0]["scope"]["clip_ids"])
                evidence["sources"] = [
                    {"snapshot_id": sid, "digest": digest} for sid, digest in sorted({
                        (str(c.source.snapshot_id), c.source.snapshot_digest)
                        for t in content.timeline.tracks for c in t.clips if c.clip_id in covered and c.source
                    })
                ]
            if args.ranges and len(previews) == 1:
                async with AsyncSessionLocal() as framing_db:
                    framing, source = await source_framing(
                        framing_db, turn.project.user_id, content, covered, evidence["sample_seconds"][0]
                    )
                if framing:
                    evidence["source_framing"] = framing
                if source:
                    media = (*media, source)
            blocks = []
            if args.emit_clip:
                prefix = f"{get_project_output_dir(turn.project.id, turn.project.user_id)}/previews"
                cached_mp4: bytes | None = None
                if len(reads) == 1 and media and media[0].mime == "video/mp4" and media[0].data_url.startswith("data:video/mp4;base64,"):
                    cached_mp4 = base64.b64decode(media[0].data_url.split(",", 1)[1])
                for idx, read in enumerate(reads):
                    block = storyboard_block(read)
                    block["playback_url"] = await save_playback(
                        read["video_preview"], version.id, prefix,
                        video_bytes=cached_mp4 if idx == 0 else None,
                    )
                    blocks.append(block)
            evidence.update(base, model_media=[item.type for item in media], playable_clips=len(blocks))
            previous = getattr(turn, "_editor_last_preview", {}) or {}
            observed = list(previous.get("windows", ())) if previous.get("version_id") == str(version.id) else []
            for window in windows:
                if window not in observed:
                    observed.append(window)
            av_deltas = diagnostics.get("av_sync_deltas") or []
            turn._editor_last_preview = {
                **base, "version_id": str(version.id), "sheet_sha256": evidence["sheet_sha256"],
                "decision": current_group_id(), "window_seconds": windows[-1], "windows": observed,
                "sample_seconds": evidence["sample_seconds"], "model_media": evidence["model_media"],
                "visual_evidence_mode": evidence.get("visual_evidence_mode"),
                "audio_available_to_model": evidence["audio_available_to_model"],
                "diagnostics_summary": {
                    "has_post_process": diagnostics.get("has_post_process"),
                    "optics_active": diagnostics.get("optics_active"),
                    "layout_checks_count": len(diagnostics.get("layout_checks") or []),
                    "av_sync_cuts": len(av_deltas),
                    "off_beat_cuts": sum(1 for row in av_deltas if isinstance(row, dict) and row.get("off_beat")),
                },
            }
            async with AsyncSessionLocal() as fp_db:
                await _save_preview_fingerprint(fp_db, turn)
            if blocks:
                turn._video_presentation_pending = {**reads[-1], "range_blocks": blocks}
            from app.chat.activity_receipts import PreviewReceipt

            receipt = PreviewReceipt(
                version=version.version,
                video="video" in evidence["model_media"],
                times=evidence["sample_seconds"][:12],
            )
            return ToolObservation(json.dumps(evidence), images=media, valid_for_key=version_key,
                receipt=receipt,
                project_text=json.dumps({"windows": windows, "observed_on_version": str(version.id), "frames_omitted": True}))
        except StaleBase:
            return ToolObservation(
                f"Version conflict. This call checked base {base['composition_version_id']}, "
                "which is no longer current. This call made no change. "
                "If the user asked to stop on conflict, report it now and do not retry. "
                "Otherwise inspect the new version before choosing another edit.",
                ok=False,
                user_error="Another edit changed the saved work. This change was not applied.",
            )
        except CreditsInsufficientError:
            raise
        except ValueError as exc:
            if isinstance(args, TrackEdit):
                return ToolObservation(str(exc), ok=False, user_error=f"Timeline edit failed ({str(exc)[:220]}). No items were applied.")
            return ToolObservation(str(exc), ok=False, user_error=str(exc))
