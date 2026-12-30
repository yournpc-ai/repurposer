"""Direct operations on the saved work selected in this Chat round."""

import difflib
import json
import re
from fractions import Fraction
from typing import Annotated, Any, Generic, Literal, TypeVar
from uuid import UUID, uuid5

from pydantic import AliasChoices, StringConstraints, BaseModel, ConfigDict, Field, RootModel, field_validator, model_validator
from pydantic.json_schema import SkipJsonSchema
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
from app.editing.post_process import PostProcessCaptionScope, SurfaceTextureKind
from app.editing.edits import apply_op_in_place, AddClip, AddTrack, BindSource, SetCamera, SetSubtitles, SetTransition, SplitClip, TemporalEdit, UpdateClip, UpdateScene
from app.editing.schemas import (
    AdjustmentObject,
    Animation,
    AnimatableProperty,
    AudioDuckMode,
    AudioFadeCurve,
    AudioTone,
    AudioVacuumWindow,
    SpringParams,
    WiggleParams,
    AudioObject,
    BlendMode,
    Clip,
    ClipSource,
    CropBox,
    LayoutBox,
    MatteMode,
    ProgramObject,
    ProgramVideoSlot,
    SubtitleCue,
    SubtitlePosition,
    SubtitleRenderMode,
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
from app.editing.safe_zones import SafeZoneProfileId
from app.editing.motion_presets import MOTION_PRESET_DESCRIPTION, MotionPresetId, SpeedRampPresetId
from app.editing.styles import resolve_style_tokens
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
from app.tools.music.score import ArrangeMusicArgs, GenerateMusicArgs
from app.tools.video.programs import ProgramArgs, audited_program
from app.models.tables import CompositionVersion, Message


class ExportCoverFrameArg(BaseModel):
    model_config = ConfigDict(extra="forbid")

    source: str = Field(
        min_length=1,
        max_length=32768,
        description=(
            "Self-contained unified HTML stage export function render(ctx) posed at t=0 for the standalone poster/cover PNG "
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
    sfx_slug: SkipJsonSchema[str | None] = Field(default=None, min_length=1, max_length=120)

    narration_alignment_id: UUID | None = Field(default=None, validation_alias=AliasChoices("narration_alignment_id", "alignment_id"), exclude_if=lambda value: value is None,
        description="Pin READY/ALIGNED word axis on global dialogue track.")
    captions: SkipJsonSchema[bool] = Field(default=False, exclude_if=lambda value: not value)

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

    start_seconds: float | None = Field(None, ge=0, allow_inf_nan=False, description="Timeline start (s).")
    source_start_seconds: float = Field(default=0.0, ge=0, allow_inf_nan=False, description="Source in-point (s).")
    start_section: str | None = Field(default=None, min_length=1, max_length=64, exclude_if=lambda v: v is None, description="Named music section from search_music.")
    align_section_at: AlignSectionAtArgs | None = Field(default=None, exclude_if=lambda v: v is None, description="Land a named BGM section on a timeline second (auto beat-snapped).")
    duration_seconds: float | None = Field(default=None, gt=0, allow_inf_nan=False, description="Defaults to rest of composition for music/ambience (looping), else remaining recording.")
    gain_db: float = Field(default=0.0, ge=-60, le=12, description="Creative trim in dB around four-bus auto-calibrated 0.0 dB baseline.")
    loop: bool | None = Field(default=None, exclude_if=lambda v: v is None, description="Seamless loop (defaults true for music/ambience).")
    pan: float = Field(default=0.0, ge=-1.0, le=1.0, allow_inf_nan=False, description="Stereo pan [-1 left, 1 right].")
    pitch_semitones: float = Field(default=0.0, ge=-12.0, le=12.0, allow_inf_nan=False)
    tone: AudioTone = Field(default="none", description="Tonal preset: none, muffled, telephone, warm, crisp.")
    duck_mode: AudioDuckMode | None = Field(default=None, exclude_if=lambda v: v is None, description="'auto' (default for music/ambience) or 'none'.")
    vacuum_windows: list[AudioVacuumWindow] | None = Field(
        default=None,
        max_length=16,
        exclude_if=lambda v: not v,
        description="Optional 0ms breath/silence pockets carved deterministically at exact timeline seconds (hard_stop_keep_tail keeps a warm reverb tail; full_vacuum cuts to silence; lpf_dive muffles underwater).",
    )
    playback_rate: float = Field(default=1.0, ge=0.25, le=4.0, allow_inf_nan=False)
    preserve_pitch: bool = Field(default=True)
    fade_in_seconds: float | None = Field(default=None, ge=0, le=10)
    fade_out_seconds: float | None = Field(default=None, ge=0, le=10)
    fade_in_curve: AudioFadeCurve | None = Field(
        default=None,
        exclude_if=lambda v: v is None,
        description="Optional fade-in curve ('equal_power' [default], 'log', 's_curve', 'linear', 'exp').",
    )
    fade_out_curve: AudioFadeCurve | None = Field(
        default=None,
        exclude_if=lambda v: v is None,
        description="Optional fade-out curve ('log' [default smooth fade to silence], 'equal_power' [constant-power overlap/crossfade], 's_curve', 'linear', 'exp').",
    )
    tail_reverb_ms: int | None = Field(
        default=None,
        ge=100,
        le=2500,
        exclude_if=lambda v: not v,
        description="Optional warm damped release reverb tail extending past clip end (100–2500 ms) so sustained strings/synths decay organically into silence or the next scene.",
    )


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
    "pip_circle_tr",
    "pip_circle_tl",
    "pip_circle_br",
    "pip_circle_bl",
    "pip_soft_tr",
    "pip_soft_tl",
    "pip_soft_br",
    "pip_soft_bl",
    "split_left",
    "split_right",
    "split_top",
    "split_bottom",
    "custom",
]


class StageRevealArg(BaseModel):
    model_config = ConfigDict(extra="forbid")
    kind: Literal["wipe_diagonal", "wipe_left", "wipe_right", "iris_open", "blinds", "fade", "slide_up", "scale_pop"] = Field(
        description="Declarative entrance/exit transition compiled deterministically onto this visual or program clip. 'scale_pop' animates snappy spring scale + opacity without touching mask (composes cleanly with pip_circle_*/pip_soft_* and masks)."
    )
    duration_seconds: float = Field(default=0.35, gt=0.05, le=3.0, allow_inf_nan=False)
    angle_deg: float | None = Field(default=None, ge=-360.0, le=360.0, allow_inf_nan=False)


class SequenceTransitionArg(BaseModel):
    model_config = ConfigDict(extra="forbid")
    kind: TransitionKind = "crossfade"
    duration_s: float = Field(default=0.35, gt=0.05, le=2.0, allow_inf_nan=False)


class SequenceSegmentArg(BaseModel):
    model_config = ConfigDict(extra="forbid")
    clip_id: str | None = Field(
        default=None, min_length=1, max_length=64, exclude_if=lambda v: v is None,
        description="Optional semantic clip_id (usable in the same turn by set_mask/set_transition/animate_object).",
    )
    source_id: UUID = Field(description="Fixed project video or image snapshot ID.")
    in_s: float = Field(default=0.0, ge=0.0, allow_inf_nan=False, description="Source in-point in seconds (video).")
    out_s: float | None = Field(default=None, gt=0.0, allow_inf_nan=False, description="Source out-point in seconds (video).")
    duration_s: float | None = Field(default=None, gt=0.0, allow_inf_nan=False, description="Explicit clip duration in seconds (for still images).")
    scale: float = Field(default=1.0, ge=0.5, le=3.0, allow_inf_nan=False, description="Same-camera punch-in scale (e.g. 1.0 / 1.14 / 1.26 for perceptible framing shifts); L1 auto-compensates eye-line Y.")
    crop: CropBoxArg | None = Field(default=None, exclude_if=lambda v: v is None, description="Optional normalized [0..1] source crop applied cleanly before scale/eye-line compensation (e.g. trim ceiling clutter or reframe head-and-shoulders).")
    speed: float = Field(default=1.0, ge=0.25, le=4.0, allow_inf_nan=False, description="Playback speed multiplier.")
    muted: bool = Field(default=False, description="Keep original speech/audio by default (false).")
    gain_db: float = Field(default=0.0, ge=-60.0, le=12.0, allow_inf_nan=False)
    j_cut_s: float = Field(default=0.0, ge=0.0, le=5.0, allow_inf_nan=False, description="J-Cut across distinct camera/B-roll cuts: start this segment's audio up to 5s before the visual cut. Keep 0.0 on continuous single-camera same-speaker cuts (for single-camera talking-head J/L-cuts, offset overlay B-roll/program start/end by 0.2–0.4s across speech boundaries instead).")
    l_cut_s: float = Field(default=0.0, ge=0.0, le=5.0, allow_inf_nan=False, description="L-Cut across distinct camera/B-roll cuts: trail this segment's audio up to 5s past the visual cut. Keep 0.0 on continuous single-camera same-speaker cuts.")
    transition_in: SequenceTransitionArg | None = Field(default=None, description="Optional centered transition from the preceding segment.")

    @model_validator(mode="after")
    def _valid_window(self):
        if self.out_s is not None and self.out_s <= self.in_s:
            raise ValueError("out_s must exceed in_s.")
        return self


class SetSequenceArgs(BaseModel):
    model_config = ConfigDict(extra="forbid")
    segments: list[SequenceSegmentArg] = Field(min_length=1, max_length=64, description="Ordered kept footage segments packed gaplessly onto the main visual track.")
    snap_to_valleys: bool = Field(
        default=True,
        description="When true (default), guard video in_s/out_s against mid-word cuts using measured ASR word boundaries (45ms head / 70ms tail buffer); no-op when a source has no word axis.",
    )
    start_seconds: float = Field(default=0.0, ge=0.0, allow_inf_nan=False, description="Timeline start offset in seconds (default 0.0).")
    replace_main: bool = Field(default=True, description="Replace existing main-track clips idempotently while keeping overlays, music, SFX, and subtitles.")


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


class ProgramBeatArg(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)

    at_s: float = Field(ge=0.0, allow_inf_nan=False, description="Beat offset in seconds relative to clip start.")
    label: str = Field(min_length=1, max_length=80, description="Plain-language motion/visual action at this beat.")
    kind: Literal["motion", "reveal", "accent", "camera", "transition"] = "motion"
    trigger_word: str | None = Field(default=None, min_length=1, max_length=32, exclude_if=lambda v: v is None)


class InsertProgramArgs(ProgramArgs):
    beats: list[ProgramBeatArg] | None = Field(
        default=None,
        max_length=12,
        exclude_if=lambda v: not v,
        description="Optional 2-4 plain-language choreography beats inside this ProgramObject (offset from clip start) for LiveBench Director's Score.",
    )
    z: float | None = Field(default=None, ge=-10000.0, le=10000.0, allow_inf_nan=False, exclude_if=lambda v: v is None, description="Optional 3D stage depth offset in px (+ closer to camera, - further back; enables true preserve-3d parallax).")
    blur_px: float | None = Field(default=None, ge=0.0, le=60.0, allow_inf_nan=False, exclude_if=lambda v: v is None, description="Optional 2D Gaussian blur in px (0..60) over this entire layer (animatable via filter.blur). Blurs every pixel in the layer—including any subject still in the frame—with no background inpainting.")
    rotate_x: float | None = Field(default=None, ge=-180, le=180, exclude_if=lambda v: v is None, description="Pitch in degrees. Mutually exclusive with corner_pin.")
    rotate_y: float | None = Field(default=None, ge=-180, le=180, exclude_if=lambda v: v is None, description="Yaw in degrees. Mutually exclusive with corner_pin.")
    perspective: float | None = Field(default=None, ge=200, le=5000, exclude_if=lambda v: v is None, description="Perspective distance in px.")
    corner_pin: CornerPinArg | None = Field(
        default=None,
        exclude_if=lambda v: v is None,
        description="Optional 3D four-corner perspective pin [top_left, top_right, bottom_right, bottom_left] in normalized [-1, 2], '25%', or '320px'. Mutually exclusive with non-zero rotate_x/rotate_y.",
    )
    clear_corner_pin: bool = Field(default=False, exclude_if=lambda v: not v)
    enter: StageRevealArg | None = Field(default=None, exclude_if=lambda v: v is None, description="Optional declarative entrance reveal (scale_pop, wipe_diagonal, wipe_left/right, iris_open, blinds, fade, slide_up).")
    exit: StageRevealArg | None = Field(default=None, exclude_if=lambda v: v is None, description="Optional declarative exit reveal (scale_pop, wipe_diagonal, wipe_left/right, iris_open, blinds, fade, slide_up).")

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
    """Inline mask spec (same fields as set_mask)."""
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
    to_points: list[tuple[float, float]] | None = Field(default=None, min_length=3, max_length=32)
    bands: int | None = Field(default=None, ge=1, le=256)
    stagger: float | None = Field(default=None, ge=0.0, lt=1.0, allow_inf_nan=False)
    from_path: str | None = Field(default=None, min_length=1, max_length=16384)
    to_path: str | None = Field(default=None, min_length=1, max_length=16384)
    matte_clip_id: str | None = Field(default=None, min_length=1, max_length=64, description="Track matte source clip_id (shape='matte').")
    matte_mode: MatteMode | None = None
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
    clip_id: str | None = Field(
        default=None, min_length=1, max_length=64, exclude_if=lambda v: v is None,
        description="Optional semantic clip_id when creating (usable in the same turn by set_mask/set_transition/animate_object/parent_clip_id).",
    )
    source_id: UUID | None = Field(default=None, description="An owned project or library visual snapshot.")
    asset_id: UUID | None = Field(default=None, exclude_if=lambda value: value is None, description="An owned library or project image/video asset.")

    @model_validator(mode="after")
    def check_source(self):
        if (self.source_id is None) == (self.asset_id is None):
            raise ValueError("Select exactly one asset_id or source_id.")
        if self.match_clip_id is not None and (
            self.box is not None or (self.layout_preset is not None and self.layout_preset != "fullscreen")
        ):
            raise ValueError(
                "match_clip_id already locks full-frame geometry to the target clip; omit box and any PiP/split layout_preset."
            )
        return self

    start_seconds: float | None = Field(None, ge=0, allow_inf_nan=False, description="Inclusive composition time. Offset 0.2–0.4s across speech boundaries on overlays for J/L-cut overlaps.")
    end_seconds: float | None = Field(None, gt=0, allow_inf_nan=False, description="Exclusive composition time (for videos, derived from source window / playback_rate if omitted or matched).")
    position: SkipJsonSchema[Literal["top_left", "top_right", "bottom_left", "bottom_right"]] = "top_right"
    width_ratio: SkipJsonSchema[float] = Field(default=0.25, gt=0.05, le=1, allow_inf_nan=False)
    layout_preset: VisualLayoutPreset | None = Field(
        default=None,
        description="Layout preset: fullscreen, pip_circle_tr/tl/br/bl (exact pixel square circle with head-shoulder crop & subtle 2px ring — pass original live video so the speaker keeps their natural background; pass border_width=0 for borderless), pip_soft_tr/tl/br/bl (borderless radial-feathered circle blending original video organically into canvas), pip_top_right/left, pip_bottom_right/left, split_left/right/top/bottom, or custom. Span one continuous overlay clip across consecutive B-roll beats for flicker-free steady PiP; use transparent extract_subject cutouts as frameless composited layers directly over scenes (or over a circular backdrop for break-frame PiP).",
    )
    box: CanvasBoxArg | None = Field(default=None, description="Canvas px or explicit '%' strings. Overrides layout_preset.")
    match_clip_id: str | None = Field(
        default=None,
        min_length=1,
        max_length=64,
        exclude_if=lambda v: v is None,
        description=(
            "Optional existing visual clip_id (e.g. a set_sequence A-roll segment) whose exact layout, crop, "
            "scale/eye-line/flip/rotation transform, and fit='cover' this overlay inherits for 0px-jump in-place cutout swaps. "
            "Use with full-frame (tight_crop=false) extract_subject cutouts; do not combine with box or PiP/split layout_preset."
        ),
    )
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
    blur_px: float | None = Field(default=None, ge=0.0, le=60.0, allow_inf_nan=False, exclude_if=lambda v: v is None, description="Optional 2D Gaussian blur in px (0..60) over this entire layer (animatable via filter.blur). Blurs every pixel in the layer—including any subject still in the frame—with no background inpainting.")
    opacity: float = Field(default=1.0, ge=0.0, le=1.0, allow_inf_nan=False)
    layer: Literal["main", "overlay", "above_main", "below_captions", "top"] = "below_captions"
    source_start_seconds: float | None = Field(default=None, ge=0.0, allow_inf_nan=False, description="Video source in-point in seconds. Auto-defaults to 0.0 on extract_subject cutouts.")
    source_end_seconds: float | None = Field(default=None, gt=0.0, allow_inf_nan=False, description="Video source out-point in seconds. Omit when end_onset_index determines the source duration.")
    muted: bool = Field(default=True, description="For video overlays: mute embedded audio by default (always muted on extract_subject cutouts).")
    gain_db: float = Field(default=0.0, ge=-60.0, le=12.0, allow_inf_nan=False)
    audio_lead_seconds: float = Field(default=0.0, ge=0.0, le=5.0, allow_inf_nan=False, description="J-Cut on synced-audio video cuts: start this clip's audio up to 5s before the visual cut.")
    audio_trail_seconds: float = Field(default=0.0, ge=0.0, le=5.0, allow_inf_nan=False, description="L-Cut on synced-audio video cuts: trail this clip's audio up to 5s past the visual cut.")
    playback_rate: float = Field(default=1.0, ge=0.25, le=4.0, allow_inf_nan=False)
    preserve_pitch: bool = True
    enter: StageRevealArg | None = Field(default=None, exclude_if=lambda v: v is None, description="Optional declarative entrance reveal (scale_pop, wipe_diagonal, wipe_left/right, iris_open, blinds, fade, slide_up).")
    exit: StageRevealArg | None = Field(default=None, exclude_if=lambda v: v is None, description="Optional declarative exit reveal (scale_pop, wipe_diagonal, wipe_left/right, iris_open, blinds, fade, slide_up).")
    mask: SkipJsonSchema[InlineMaskArg | None] = Field(default=None)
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
    match_clip_id: str | None = Field(
        default=None,
        min_length=1,
        max_length=64,
        exclude_if=lambda v: v is None,
        description=(
            "Optional existing visual clip_id (e.g. a set_sequence A-roll segment) whose exact layout, crop, "
            "scale/eye-line/flip/rotation transform, and fit='cover' this overlay inherits for 0px-jump in-place cutout swaps. "
            "Use with full-frame (tight_crop=false) extract_subject cutouts; do not combine with box or PiP/split layout_preset."
        ),
    )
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
    blur_px: float | None = Field(default=None, ge=0.0, le=60.0, allow_inf_nan=False, exclude_if=lambda v: v is None, description="Optional 2D Gaussian blur in px (0..60) over this entire layer (animatable via filter.blur). Blurs every pixel in the layer—including any subject still in the frame—with no background inpainting.")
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


_RETIRED_ANIMATABLE_PROPS = frozenset({
    "text.color",
    "text.stroke_color",
    "text.font_size",
    "text.letter_spacing",
    "path.reveal",
})


def _prune_retired_animatable_props(schema: dict[str, Any]) -> None:
    """Exclude retired TextObject/ShapeObject animatable properties from LLM tool schemas."""
    props = schema.get("properties")
    if not isinstance(props, dict):
        return
    prop_schema = props.get("property")
    if not isinstance(prop_schema, dict):
        return
    for branch in [prop_schema, *(prop_schema.get("anyOf") or [])]:
        if isinstance(branch, dict) and isinstance(branch.get("enum"), list):
            branch["enum"] = [v for v in branch["enum"] if v not in _RETIRED_ANIMATABLE_PROPS]


class AnimateObjectArgs(BaseModel):
    model_config = ConfigDict(extra="forbid", json_schema_extra=_prune_retired_animatable_props)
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
            "transform.rotation, transform.rotate_x, transform.rotate_y, transform.z, filter.blur, opacity, "
            "audio.gain, or audio.pan. audio.gain takes a linear amplitude multiplier in [0, 4], NOT dB; "
            "audio.pan takes stereo pan in [-1.0, 1.0]."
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
        "Geometric spotlight (iris_circle, inset_pill, circle, ellipse, rect, pill), animated reveal "
        "(diagonal_wipe, linear_wipe, iris_circle, stepped_blinds + wipe_in_seconds), cross-layer Track Matte "
        "(matte + matte_clip_id), morph (polygon+to_points, svg_path_morph), or clear (none)."
    ))
    center: tuple[float, float] | None = Field(default=None, description="Normalized [x, y] inside clip box (0.5, 0.5 = center).")
    size: tuple[float, float] | None = Field(default=None, description="Normalized [w, h] in [0..2] relative to clip box. For circular PiP, shrink box first and use corner_radius=500 or size=[1,1].")
    corner_radius: float | None = Field(default=None, ge=0.0, le=500.0, allow_inf_nan=False)
    angle_deg: float | None = Field(default=None, ge=-360.0, le=360.0, allow_inf_nan=False)
    progress: float | None = Field(default=None, ge=0.0, le=1.0, allow_inf_nan=False)
    feather_px: float | None = Field(default=None, ge=0.0, le=400.0, allow_inf_nan=False)
    invert: bool | None = None
    points: list[tuple[float, float]] | None = Field(default=None, min_length=3, max_length=32)
    to_points: list[tuple[float, float]] | None = Field(default=None, min_length=3, max_length=32, description="Target polygon vertices for mask.progress morph.")
    bands: int | None = Field(default=None, ge=1, le=256)
    stagger: float | None = Field(default=None, ge=0.0, lt=1.0, allow_inf_nan=False)
    from_path: str | None = Field(default=None, min_length=1, max_length=16384, description="Start SVG path in clip px (svg_path_morph).")
    to_path: str | None = Field(default=None, min_length=1, max_length=16384, description="End SVG path in clip px (svg_path_morph).")
    matte_clip_id: str | None = Field(default=None, min_length=1, max_length=64, description="Required for shape='matte': visual/ProgramObject clip_id used as Track Matte (auto-hidden).")
    matte_mode: MatteMode | None = Field(default=None, description="'alpha', 'luma', or 'alpha_inverted'.")
    wipe_in_seconds: float | None = Field(default=None, ge=0.0, le=10.0, allow_inf_nan=False, description="Auto-compile mask.progress 0->1.")
    wipe_out_seconds: float | None = Field(default=None, ge=0.0, le=10.0, allow_inf_nan=False, description="Auto-compile mask.progress 1->0.")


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
    at_seconds: float | None = Field(default=None, ge=0.0, allow_inf_nan=False, description="Single source timestamp in seconds to freeze into a reusable PNG snapshot.")
    timestamps_seconds: list[Annotated[float, Field(ge=0.0, allow_inf_nan=False)]] | None = Field(
        default=None,
        min_length=1,
        max_length=8,
        description="Batch mode: 1–8 source timestamps in seconds to freeze concurrently in one call (mutually exclusive with at_seconds). Prefer this over multiple extract_frame calls.",
    )

    @model_validator(mode="after")
    def _one_source(self):
        if (self.source_id is None) == (self.clip_id is None):
            raise ValueError("Specify exactly one source_id or clip_id.")
        if (self.at_seconds is None) == (self.timestamps_seconds is None):
            raise ValueError("Specify either at_seconds or timestamps_seconds, not both.")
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
        description="'any' (default), 'illustrated' (OpenMoji illustrated color stickers), or 'doodle' (built-in hand-drawn comic/scrapbook doodles).",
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


class Search3DModelsArgs(BaseModel):
    model_config = ConfigDict(extra="forbid")
    query: str | None = Field(
        default=None,
        min_length=1,
        max_length=120,
        description="Keywords to search real CC0/CC glTF/GLB 3D models (Poly Haven studio-scanned PBR models, plus Poly Pizza / Sketchfab when configured; e.g. 'vintage camera', 'coffee cup', 'desk lamp', 'potted plant', 'marble statue'). Returns a numbered visual contact sheet (#0..#7). Omit when importing a specific model_id.",
    )
    category: str | None = Field(
        default=None,
        min_length=1,
        max_length=48,
        description="Optional category filter (e.g. 'electronics', 'props', 'furniture', 'nature', 'architecture', 'industrial', 'decor').",
    )
    limit: int = Field(default=8, ge=1, le=8)
    import_model_id: str | None = Field(
        default=None,
        min_length=3,
        max_length=120,
        description="Exact model_id returned by a previous search_3d_models browse call (e.g. 'polyhaven:Camera_01') to pack and save as a self-contained .glb snapshot in the project asset library (reusable across style frames and main timeline via ctx.models[snapshot_id].clone(targetSize)).",
    )

    @model_validator(mode="after")
    def _browse_or_import(self):
        if not self.query and not self.import_model_id:
            raise ValueError("Provide either query (to browse 3D models with a contact sheet) or import_model_id (to import a chosen .glb model).")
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
    intensity: float | None = Field(default=None, ge=0.0, le=1.0, allow_inf_nan=False, description="Master post-processing mix [0..1].")
    bloom: float | None = Field(default=None, ge=0.0, le=1.0, allow_inf_nan=False, description="Luminance-threshold dual-scale highlight bloom [0..1] (screen-blended, zero dark washout).")
    bloom_threshold: float | None = Field(default=None, ge=0.30, le=0.98, allow_inf_nan=False, description="Rec.709 luminance threshold for bloom [0.30..0.98], default 0.72.")
    anamorphic_streak: float | None = Field(default=None, ge=0.0, le=1.0, allow_inf_nan=False, description="Horizontal optical anamorphic streak strictly on super-bright peaks (>=0.88 luma) [0..1].")
    anamorphic_tint: str | None = Field(default=None, pattern=r"^#[0-9a-fA-F]{6}$", description="Optional hex tint for anamorphic streaks (e.g. #FFE299 or #7CC8FF).")
    halation: float | None = Field(default=None, ge=0.0, le=1.0, allow_inf_nan=False, description="Luminance-gated warm red-orange film halation [0..1].")
    chromatic_aberration: float | None = Field(default=None, ge=0.0, le=1.0, allow_inf_nan=False, description="Optical RGB edge fringing [0..1].")
    vignette: float | None = Field(default=None, ge=0.0, le=1.0, allow_inf_nan=False, description="Optical edge falloff vignette [0..1].")
    grain: float | None = Field(default=None, ge=0.0, le=1.0, allow_inf_nan=False, description="Deterministic silver-halide film grain (soft-light blend) [0..1].")
    surface_texture: SurfaceTextureKind | None = Field(default=None, description="Optional full-canvas physical substrate overlay across world layers: 'none', 'warm_paper', 'rice_paper', 'newsprint' (multiply), or 'film_matte' (soft-light). Use only when the film's physical world calls for an analog paper or matte emulsion surface.")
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
    """Structured six-facet visual brief.

    Keep all 6 fields combined concise (<= ~1400 chars total for image generation,
    as MiniMax image-01 enforces a strict 1500-char combined prompt limit).
    """

    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)
    subject: str = Field(min_length=1, max_length=1200, description="Subject, action, setting and any spoken words. Keep all 6 fields combined <= ~1400 chars for generate_image.")
    style: str = Field(min_length=1, max_length=1000, description="Visual style and color/film direction for this shot.")
    framing: str = Field(min_length=1, max_length=1000)
    lighting: str = Field(min_length=1, max_length=1000)
    material: str = Field(min_length=1, max_length=1000)
    camera: str = Field(min_length=1, max_length=1000, description="Camera position, trajectory and end framing.")

    def constructed_prompt(self, *, max_chars: int | None = None) -> str:
        parts = [" ".join(p.split()) for p in (self.subject, self.style, self.framing, self.lighting, self.material, self.camera)]
        joined = "\n".join(parts)
        if max_chars is None or len(joined) <= max_chars:
            return joined
        # Proportionally trim the longest facets at word/clause boundaries so every
        # facet survives while honoring strict provider caps (e.g. MiniMax <1500 chars).
        budget = max(60, max_chars - (len(parts) - 1))
        lengths = [len(p) for p in parts]
        total = sum(lengths)
        floor = min(80, budget // len(parts))
        targets = [min(l, max(floor, int(budget * (l / total)))) for l in lengths]
        # Distribute any spare budget back to uncut facets, or shave excess from longest.
        while sum(targets) > budget:
            idx = max(range(len(targets)), key=lambda i: targets[i])
            if targets[idx] <= 1:
                break
            targets[idx] -= 1
        trimmed: list[str] = []
        for text, cap in zip(parts, targets):
            if len(text) <= cap:
                trimmed.append(text)
            else:
                cut = text[:cap]
                for sep in (". ", "; ", ", ", " "):
                    pos = cut.rfind(sep)
                    if pos >= int(cap * 0.65):
                        cut = cut[:pos].rstrip(" ,;.")
                        break
                trimmed.append(cut.strip())
        return "\n".join(trimmed)[:max_chars]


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
        description=f"Batch of 1..{MAX_EXTRACT_SUBJECT_BATCH} extractions (omit top-level fields when using items).",
    )
    source_id: UUID | None = Field(default=None, description="Single-item mode: see ExtractSubjectItem.")
    clip_id: str | None = Field(default=None, min_length=1, max_length=128)
    at_seconds: float | None = Field(default=None, ge=0.0, allow_inf_nan=False)
    start_seconds: float | None = Field(default=None, ge=0.0, allow_inf_nan=False)
    end_seconds: float | None = Field(default=None, gt=0.0, allow_inf_nan=False)
    subject_mode: Literal["auto", "portrait", "object"] = "auto"
    output_style: Literal["alpha", "silhouette"] = "alpha"
    silhouette_color: str = Field(default="#FFFFFF", pattern=r"^#[0-9a-fA-F]{6}$")
    outline_px: int = Field(default=0, ge=0, le=32)
    tight_crop: bool = False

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
        description="Discovery tone tags describing vocal character (e.g. ['conversational', 'energetic', 'calm']).",
    )
    compatible_styles: list[str] = Field(
        default_factory=list,
        max_length=8,
        description="Optional mood or genre tags suited to this voice.",
    )
    gender: str | None = Field(default=None, max_length=24)
    age_band: str | None = Field(default=None, max_length=32)
    description: str | None = Field(default=None, max_length=500)


class GenerateSfxArgs(BaseModel):
    model_config = ConfigDict(extra="forbid")
    sfx_id: str | None = Field(
        default=None,
        max_length=120,
        description="Permanent foley_*/sample slug or dsp_* preset from search_sfx_library. Prefer stock presets & real CC0 Foley untouched.",
    )
    recipe_id: str | None = Field(
        default=None,
        max_length=84,
        description="Optional DSP preset ID from search_sfx_library (alias for sfx_id without 'dsp_' prefix).",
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
        ge=-4.0,
        le=4.0,
        allow_inf_nan=False,
        description="Optional subtle pitch variation in [-4, 4] semitones (for anti-repetition on repeated cues). Leave unset by default so presets keep their natural timbre.",
    )
    tone: AudioTone = Field(
        default="none",
        description="One-knob tonal filter preset ('none', 'muffled', 'telephone', 'warm', 'crisp').",
    )
    # Blind LLM DSP tuning (raw synth graphs, recipe params, 8-axis tune) is pruned from
    # the model JSON schema so presets stay crisp and organic; retained in Python validation
    # for explicit SoundLab panel user citations and deterministic tests.
    params: SkipJsonSchema[dict[str, float | int] | None] = Field(
        default=None,
        description="Internal/user-cited DSP preset overrides.",
    )
    base_clip_id: SkipJsonSchema[str | None] = Field(
        default=None, min_length=1, max_length=64,
        description="Existing SFX clip_id to inherit from.",
    )
    seed: SkipJsonSchema[int | None] = Field(default=None, ge=0, le=0xFFFFFFFF)
    gain_db: float | None = Field(
        default=None, ge=-48.0, le=12.0, allow_inf_nan=False,
        description="Relative creative trim in dB around the auto-calibrated bus baseline (default 0.0 dB; do not subtract -14.5 dB manually).",
    )
    graph: SkipJsonSchema[dict[str, Any] | None] = Field(
        default=None,
        description="Internal custom SoundGraph synthesis (hidden from LLM to avoid harsh electronic artifacts).",
    )
    label: SkipJsonSchema[str | None] = Field(default=None, max_length=64)
    tune: SkipJsonSchema[SoundTuneArgs | None] = None
    target_duration_ms: int | None = Field(
        default=None,
        ge=40,
        le=60000,
        description="Optional target duration in ms for continuous risers/whooshes/ambience only. Omit for clicks/hits/pops so short transients stay crisp.",
    )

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
    vacuum_windows: list[AudioVacuumWindow] | None = Field(
        default=None,
        max_length=16,
        description="Set 0ms timeline silence/breath pockets (hard_stop_keep_tail, full_vacuum, or lpf_dive). Replaces existing vacuum_windows on this clip.",
    )
    clear_vacuum_windows: bool = Field(
        default=False,
        description="Set true to remove all vacuum_windows from this clip.",
    )
    fade_in_seconds: float | None = Field(
        default=None, ge=0.0, le=10.0, allow_inf_nan=False,
        description="Smooth audio fade-in duration from clip start (0 removes fade-in).",
    )
    fade_out_seconds: float | None = Field(
        default=None, ge=0.0, le=10.0, allow_inf_nan=False,
        description="Smooth audio fade-out duration into clip end (0 removes fade-out).",
    )
    fade_in_curve: AudioFadeCurve | None = Field(
        default=None,
        description="Fade-in curve shape ('equal_power', 'log', 's_curve', 'linear', 'exp').",
    )
    fade_out_curve: AudioFadeCurve | None = Field(
        default=None,
        description="Fade-out curve shape ('equal_power', 'log', 's_curve', 'linear', 'exp').",
    )
    tail_reverb_ms: int | None = Field(
        default=None,
        ge=0,
        le=2500,
        description="Warm release reverb tail past clip end in ms (100–2500 ms; pass 0 to clear).",
    )

    @model_validator(mode="after")
    def check_change(self):
        if self.clear_vacuum_windows and self.vacuum_windows is not None:
            raise ValueError("Provide either vacuum_windows or clear_vacuum_windows=True, not both.")
        if self.tail_reverb_ms is not None and 0 < self.tail_reverb_ms < 100:
            raise ValueError("tail_reverb_ms must be 0 (clear) or between 100 and 2500 ms.")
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
                self.vacuum_windows,
                self.fade_in_seconds,
                self.fade_out_seconds,
                self.fade_in_curve,
                self.fade_out_curve,
                self.tail_reverb_ms,
            )
        ) and not self.clear_vacuum_windows:
            raise ValueError("Provide at least one audio property, vacuum_windows, or fade to edit.")
        return self


_TRANSITION_DESCRIPTION = (
    "Cut on rhythm with whip_pan, whip_pan_up, zoom_through, zoom_pull or glitch_slice. "
    "Dissolve for mood with luma_fade, dip_to_black, dip_to_white, film_flash or crossfade (avoid alpha crossfade across talking-head faces or still-photo↔webcam cuts where it creates muddy ghosting; prefer hard cut + J/L-cut, luma_fade, wipe_reveal, zoom_through, or scale_pop). "
    "Reveal geometry with wipe_reveal, split_open or iris_focus. "
    "For a fade to black at the final cut, prefer dip_to_black over animating a black rectangle."
)


class TransitionPatch(BaseModel):
    model_config = ConfigDict(extra="forbid")
    from_clip_id: str = Field(min_length=1, max_length=64, description="Outgoing visual or audio clip_id.")
    to_clip_id: str = Field(min_length=1, max_length=64, description="Incoming visual or audio clip_id meeting from_clip_id at the cut.")
    kind: TransitionKind = Field(default="crossfade", description="Transition kind (for audio clip pairs, use 'crossfade' for equal-power audio crossfade).")
    duration_seconds: float = Field(default=0.4, ge=0.1, le=2.0, allow_inf_nan=False)


class SetTransitionArgs(BaseModel):
    model_config = ConfigDict(extra="forbid")
    from_clip_id: str | None = Field(default=None, min_length=1, max_length=64, description="Outgoing visual or audio clip_id (same or cross track as long as clips meet at the cut).")
    to_clip_id: str | None = Field(default=None, min_length=1, max_length=64, description="Incoming visual or audio clip_id meeting from_clip_id at the cut.")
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
    inspect_seconds: list[float] | None = Field(default=None, min_length=1, max_length=6,
        description="Exact timeline timestamps (1–6 seconds) to capture as crisp 1280px individual microscope frames without re-encoding full MP4 (ideal for checking rigid collisions, typography edges, or dense charts).")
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
    safe_zone_profile: SafeZoneProfileId | None = Field(
        default=None,
        description=(
            "Optional safe-zone profile for vertical framing, subtitle placement, and ctx.safeArea: "
            "'auto' (default channel-neutral portrait feed margin), 'clean' (full-bleed edge-to-edge canvas with no platform HUD chrome—ideal for Instagram Feed, web showcase, or gallery playback), "
            "or a specific platform ('tiktok', 'instagram_reels', 'youtube_shorts', 'douyin', 'xiaohongshu', 'channels')."
        ),
    )
    accent_color: str | None = Field(
        default=None,
        pattern=r"^#[0-9a-fA-F]{6}$",
        description="Optional hex accent color override (contrast-checked automatically against canvas/surface).",
    )
    accent_secondary: str | None = Field(
        default=None,
        pattern=r"^#[0-9a-fA-F]{6}$",
        description="Optional secondary accent hex color for visual contrast & dual-series comparisons.",
    )
    canvas_bg: str | None = Field(
        default=None, validation_alias=AliasChoices("canvas_bg", "background"),
        pattern=r"^#[0-9a-fA-F]{6}$",
        description="Optional hex brand canvas background color override (e.g. from website CSS css_facts.canvas_bg); light/dark theme and ink contrast adapt automatically.",
    )
    theme: Literal["dark", "light"] | None = Field(
        default=None,
        description="Optional light/dark polarity override.",
    )
    look_id: str | None = Field(
        default=None,
        min_length=1,
        max_length=64,
        description="Optional curated look_id (from search_visual_looks) to deterministically seed timeline palette, ColorGrade, PostProcessStack, and default caption_font_id matching approved style frames.",
    )
    update_captions: bool = Field(
        default=True,
        description="When true (default), update derived captions to match the timeline's caption tokens while preserving independent user-edited captions and non-caption text.",
    )

    @model_validator(mode="after")
    def _validate_look_id(self) -> "ConfigureTimelineArgs":
        if self.look_id is not None:
            from app.catalog.visual_looks import get_visual_look

            if get_visual_look(self.look_id) is None:
                raise ValueError(f"Unknown curated look_id '{self.look_id}'. Call search_visual_looks first.")
        return self


def _build_configure_timeline_ops(
    content: Any,
    args: ConfigureTimelineArgs,
    *,
    composition_name: str | None = None,
    previous_settings_name: str | None = None,
    has_previous: bool = False,
) -> tuple[list[Any], dict[str, Any]]:
    from app.catalog.visual_looks import get_visual_look
    from app.editing.edits import SetSettings
    from app.editing.revisions import composition_style_ops
    from app.editing.schemas import Fps

    ops: list[Any] = []
    extra: dict[str, Any] = {}
    settings = content.settings
    look = get_visual_look(args.look_id) if args.look_id else None
    style_fields = {"accent_color", "accent_secondary", "canvas_bg", "theme"}
    requested_style = args.model_fields_set & (style_fields | {"update_captions"})
    if requested_style == {"canvas_bg"} and args.canvas_bg == settings.background:
        requested_style.clear()
    if look is not None or requested_style:
        style = settings.style.model_dump(exclude_none=True) if settings.style else {"canvas_bg": settings.background}
        if look is not None:
            style.update(look.to_composition_style().model_dump(exclude_none=True))
        if requested_style & {"canvas_bg", "theme"}:
            if (
                look is None
                or (args.canvas_bg and args.canvas_bg.upper() != look.recipe.palette.canvas_bg.upper())
                or (args.theme and args.theme != look.recipe.palette.theme)
            ):
                style.pop("surface_bg", None)
                style.pop("ink", None)
        style.update(args.model_dump(include=style_fields, exclude_none=True))
        ops, summary = composition_style_ops(content, **style, update_captions=args.update_captions)
        extra.update(style=summary["style"], style_summary=summary)
        if ops and isinstance(ops[0], SetSettings):
            settings = ops.pop(0).settings
    updates = args.model_dump(include={"name", "caption_font_id", "safe_zone_profile"}, exclude_none=True)
    if look is not None:
        if "caption_font_id" not in updates:
            updates["caption_font_id"] = look.recipe.typography.subtitle_font
        look_grade = look.recipe.optics.build_color_grade()
        if look_grade is not None:
            updates["color_grade"] = look_grade
        look_pp = look.recipe.optics.build_post_process()
        if look_pp is not None:
            updates["post_process"] = look_pp
        extra["look_id"] = look.look_id
    same_unversioned_name = (previous_settings_name is None if has_previous else args.name == composition_name)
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
    return ops, extra


class SubtitleCueInput(BaseModel):
    model_config = ConfigDict(extra="forbid")
    start_s: float = Field(ge=0.0, allow_inf_nan=False, description="Cue start in absolute timeline seconds.")
    end_s: float = Field(gt=0.0, allow_inf_nan=False, description="Cue exclusive end in absolute timeline seconds.")
    text: Annotated[str, StringConstraints(strip_whitespace=False)] = Field(
        min_length=1,
        max_length=600,
        description="Cue text. Use a real newline '\\n' for bilingual subtitles. Plain text is the default baseline; optional **keyword** emphasis is available sparingly when genuinely needed (not every cue).",
    )

    @model_validator(mode="after")
    def _validate_range(self):
        if self.end_s <= self.start_s:
            raise ValueError("Cue end_s must exceed start_s.")
        return self


class SetSubtitlesArgs(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)

    clear: bool = Field(
        default=False,
        description="Set true to remove the whole-film subtitle track cleanly.",
    )
    lines: list[Annotated[str, StringConstraints(strip_whitespace=False)]] | None = Field(
        default=None,
        min_length=1,
        max_length=160,
        description=(
            "Optional ordered subtitle lines aligned monotonically across dialogue clips' measured word axes. "
            "Use a real newline '\\n' for bilingual subtitles (line 1 = spoken language matching audio, line 2 = translation). "
            "Keep most cues clean unhighlighted text by default; optional **double asterisks** highlight a word in highlight_color only for high-energy formats or 1–2 rare emotional turning points (never on every line). "
            "Omit to auto-chunk from the word axis (or to update style/render_mode in place when subtitles already exist)."
        ),
    )
    cues: list[SubtitleCueInput] | None = Field(
        default=None,
        min_length=1,
        max_length=160,
        description=(
            "Optional explicit timed cues [{start_s, end_s, text}] for silent/music-only videos with no dialogue track. "
            "Mutually exclusive with lines and dialogue_clip_ids."
        ),
    )
    dialogue_clip_ids: list[str] | None = Field(
        default=None,
        min_length=1,
        max_length=32,
        description=(
            "Optional explicit dialogue/voice clip IDs to align against. "
            "Defaults automatically to ALL dialogue/voice clips on the timeline in chronological order."
        ),
    )
    render_mode: SubtitleRenderMode | None = Field(
        default=None,
        description=(
            "'builtin' (default: deterministic renderer in symmetric safe zone with fit-content frosted glass/clean box) "
            "or 'program' (hide built-in renderer and expose ctx.subtitles to ProgramObject HTML/Canvas/WebGL scenes for bespoke kinetic/3D subtitles)."
        ),
    )
    preset_id: TextStylePresetId | None = Field(
        default=None,
        description=(
            "Optional curated subtitle preset (auto-adapts light/dark, freely overridable): "
            "'subtitle_box' (translucent dark bar — top contrast choice for live-action talking-head / mixed light-dark footage), "
            "'glass' (frosted backdrop-blur box), "
            "'outline' (bold white + crisp dark stroke for busy footage), "
            "'yellow_pop' (bold yellow + dark stroke), "
            "'label_strip' (compact solid-bar strip), "
            "'clean' (borderless soft shadow — reserve for uniformly dark high-contrast stages)."
        ),
    )
    font_id: FontId | None = Field(
        default=None,
        description="Optional font family ID for the whole subtitle track.",
    )
    font_size: int | None = Field(
        default=None, gt=0, le=120,
        description="Uniform whole-film subtitle font size in canvas pixels (all cues share this exact size).",
    )
    position: SubtitlePosition | None = Field(
        default=None,
        description="Symmetric safe-zone anchor: 'bottom' (default), 'center', or 'top'.",
    )
    y_offset_px: float | None = Field(
        default=None, ge=-400.0, le=400.0, allow_inf_nan=False,
        description="Optional vertical nudge in canvas pixels (+ down, - up) from the safe-zone anchor.",
    )
    color: str | None = Field(default=None, pattern=r"^#[0-9a-fA-F]{6}$", description="Primary subtitle fill hex color.")
    highlight_color: str | None = Field(
        default=None, pattern=r"^#[0-9a-fA-F]{6}$",
        description="Optional accent hex color used only when a cue explicitly contains **keyword** emphasis or karaoke is enabled.",
    )
    karaoke: bool | None = Field(
        default=None,
        description="Enable or disable word-by-word active color highlight on line 1.",
    )
    weight: Literal[400, 500, 600, 700, 800, 900] | None = None
    line_height: float | None = Field(default=None, gt=0.8, le=2.5, allow_inf_nan=False)
    letter_spacing: _Tracking
    text_transform: Literal["none", "uppercase"] | None = None
    secondary_line_scale: float | None = Field(
        default=None, ge=0.4, le=1.0, allow_inf_nan=False,
        description="Scale factor for line 2+ in bilingual subtitles (default 0.90; use 0.92–1.0 for near-equal visual size).",
    )
    secondary_line_opacity: float | None = Field(
        default=None, ge=0.2, le=1.0, allow_inf_nan=False,
        description="Opacity multiplier for line 2+ in bilingual subtitles (default 1.0 so both languages match in color without graying).",
    )
    background: str | None = Field(default=None, pattern=r"^#[0-9a-fA-F]{6}$", description="Backplate fill hex color.")
    clear_background: bool = Field(default=False, description="Set true to remove the subtitle backplate.")
    background_mode: TextBackgroundMode | None = Field(default=None, description="Backplate shape: 'box' or 'pill'.")
    background_opacity: float | None = Field(default=None, ge=0.0, le=1.0, allow_inf_nan=False)
    background_padding: tuple[float, float] | None = Field(default=None, description="Optional [pad_x, pad_y] in px.")
    background_radius: float | None = Field(default=None, ge=0.0, le=999.0, allow_inf_nan=False)
    border_color: str | None = Field(default=None, pattern=r"^#[0-9a-fA-F]{6}$")
    border_width: float | None = Field(default=None, ge=0.0, le=8.0, allow_inf_nan=False)
    clear_border: bool = Field(default=False, description="Set true to remove the backplate hairline border.")

    @model_validator(mode="after")
    def _validate_args(self):
        if self.clear and (self.lines is not None or self.cues is not None):
            raise ValueError("Do not pass lines or cues when clear=True.")
        if self.lines is not None and self.cues is not None:
            raise ValueError("Provide either lines (aligned to dialogue) or explicit cues, not both.")
        if self.cues is not None and self.dialogue_clip_ids is not None:
            raise ValueError("dialogue_clip_ids cannot be combined with explicit cues.")
        if self.clear_background and self.background is not None:
            raise ValueError("Provide either background or clear_background=True, not both.")
        if self.clear_border and (self.border_color is not None or self.border_width is not None):
            raise ValueError("Provide either border_color/border_width or clear_border=True, not both.")
        return self


class InspectTimelineArgs(BaseModel):
    model_config = ConfigDict(extra="forbid")
    offset: int = Field(default=0, ge=0, description="First clip index, starting at zero.")
    version_id: UUID | None = Field(default=None, description="Optional specific saved composition_version_id to inspect instead of the current head.")


class ClipArgs(BaseModel):
    model_config = ConfigDict(extra="forbid")
    clip_id: str = Field(min_length=1, max_length=64)


class InspectClipArgs(BaseModel):
    model_config = ConfigDict(extra="forbid")
    clip_id: str | None = Field(default=None, min_length=1, max_length=72, description="Single clip_id to inspect.")
    clip_ids: list[str] | None = Field(
        default=None, min_length=1, max_length=24,
        description="Batch list of clip_ids to inspect in one tool call (e.g. checking multiple ProgramObjects or audio clips together).",
    )
    audio_start_s: float | None = Field(default=None, ge=0, allow_inf_nan=False,
        description="Optional inclusive source-second start for lossless measured audio events inside this clip.")
    audio_end_s: float | None = Field(default=None, gt=0, allow_inf_nan=False,
        description="Optional exclusive source-second end for lossless measured audio events inside this clip.")
    min_onset_strength: float | None = Field(default=None, ge=0.0, le=1.0, allow_inf_nan=False,
        description="Optional minimum onset strength [0..1] filter when reading audio onsets.")
    include_word_timings: bool = Field(default=False,
        description="Read absolute composition seconds for every audible ASR or aligned narration word, gaps and speaking intervals.")

    @model_validator(mode="after")
    def _require_clip_target(self):
        if not self.clip_id and not self.clip_ids:
            raise ValueError("Specify clip_id or clip_ids.")
        return self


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
        batchable=name not in {"export_video", "export_platform_variants"},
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
        description="Slot code ('[01]'), clip_id, shared media source_group ('media_01'), declarative ProgramObject text var_name ('prompt', 'left_badge'), or qualified 'clip_id.var_name' / 'clip_id.video_slot'.",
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
        max_length=1000,
        description="Replacement copy for a text slot or ProgramObject template_vars slot.",
    )
    font_family: str | None = Field(
        default=None,
        max_length=80,
        description="Optional font_family override for a legacy text slot (e.g. 'Noto Serif SC' or 'LXGW WenKai').",
    )
    muted: bool | None = Field(
        default=None,
        description="Optional audio mute override for a bound video slot (defaults to template audio_carrier: unmuted for hero audio slots, muted for rough/background slots).",
    )
    remove: bool = Field(
        default=False,
        description="Set true to cleanly remove an optional clip/video slot or blank an optional template_vars text slot.",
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
        description="List of slot, var_name, or source_group replacements applied atomically during instantiation (photos/videos via asset_id or source_id, text/ProgramObject template_vars via text, or remove=true).",
    )
    propagate_shared: bool = Field(
        default=True,
        description="When true (default), binding a media slot automatically propagates to sibling slots sharing the same source_group unless overridden.",
    )
    sync_duration_to: str | None = Field(
        default=None,
        max_length=80,
        description="Optional duration sync target: pass a video slot (clip_id/code/source_group) or 'auto' to stretch/shrink wrapper shell clips to the bound video's true duration, or 'none' to keep fixed template timing. Defaults to the template's declared duration_sync_slot if any.",
    )


class PlatformVariantTargetArg(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)

    platform: Literal[
        "douyin",
        "xiaohongshu",
        "channels",
        "bilibili",
        "youtube_shorts",
        "youtube",
        "instagram_reels",
        "tiktok",
        "x",
    ] = Field(..., description="Target domestic or global distribution platform.")
    mode: Literal["exact", "subtle_dedup", "reframe_pad", "reframe_crop"] | None = Field(
        default=None,
        description=(
            "Adaptation mode: 'exact' (bit-exact fast stream copy), 'subtle_dedup' (imperceptible micro-zoom/color/trim "
            "fresh encode for cross-platform dedup), 'reframe_pad' (16:9<->9:16<->3:4 with blurred ambient backdrop), "
            "or 'reframe_crop' (full-bleed center crop). Defaults to platform recommended mode."
        ),
    )
    target_aspect: Literal["source", "9:16", "16:9", "3:4", "1:1"] | None = Field(
        default=None,
        description="Optional output aspect ratio override (defaults to source for exact/subtle_dedup or platform default for reframe).",
    )
    copy_title: str | None = Field(
        default=None,
        max_length=300,
        description="Optional ready-to-post platform title synced to Rookie Mobile so the creator can publish with zero typing.",
    )
    copy_body: str | None = Field(
        default=None,
        max_length=6000,
        description="Optional ready-to-post platform caption/body synced to Rookie Mobile.",
    )
    copy_tags: list[str] | None = Field(
        default=None,
        max_length=20,
        description="Optional platform hashtags (without #) synced to Rookie Mobile.",
    )


class ExportPlatformVariantsArgs(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)

    output_id: str | None = Field(
        default=None,
        max_length=80,
        description="Optional completed master Output UUID. Omit to automatically use the latest exported video in this project.",
    )
    targets: list[PlatformVariantTargetArg] = Field(
        ...,
        min_length=1,
        max_length=9,
        description="List of target platforms and adaptation modes to fast-export from the master video.",
    )


EDITOR_TOOLS = (
    _editor_tool(
        "export_video",
        "Deliver the selected previewed version as a 1080p MP4 in Chat. Approved new films include export unless limited to a draft. "
        "By default, attach a bespoke standalone poster/cover PNG via cover_frame (HTML + Tailwind v4 + global @theme tokens + crisp speaker/product image + bold hook headline, no dialogue captions) "
        "so the delivered card, share preview, downloadable cover PNG, and MP4 file thumbnail (attached_pic) look Instagram/YouTube-ready without altering 0:00 playback. Billing follows user settings.",
        ExportVideoArgs, "exportVideo",
    ),
    _editor_tool(
        "export_platform_variants",
        "Fast-export global multi-platform variants (Douyin, Xiaohongshu, WeChat Channels, Bilibili, YouTube Shorts, YouTube, Instagram Reels, TikTok, X) "
        "directly from an already exported complete master MP4 in seconds — use this instead of re-running export_video when the user asks for platform dedup or 16:9<->9:16<->3:4 reframing. "
        "Supports 4 modes: 'exact' (unchanged stream copy), 'subtle_dedup' (imperceptible micro-variation per platform), 'reframe_pad' (blurred backdrop), and 'reframe_crop' (full-bleed crop). "
        "Omit output_id to automatically use the project's latest master export (derived variants are skipped to avoid re-encoding a variant).",
        ExportPlatformVariantsArgs, "exportPlatformVariants",
    ),
    _editor_tool(
        "set_sequence",
        "Assemble a continuous primary footage storyline (talking-head cuts, interviews, Vlogs, documentary A-roll) onto the main visual track in one atomic call. Compiles kept source segments gaplessly with word-boundary breath guard (snap_to_valleys=true default), per-segment crop + automatic eye-line Y compensation on same-camera scale punch-ins, cross-source J/L-cut overlaps (j_cut_s/l_cut_s), and cut transitions, returning an exact source_s -> timeline_s map for zero-math overlay alignment. Skip for pure 2D/3D/motion-graphics films without a continuous footage spine; layer side accents/evidence stages via insert_program, steady circular/soft-feathered PiP/B-roll/cutouts via insert_visual, and captions via set_subtitles.",
        SetSequenceArgs, "setSequence",
    ),
    _editor_tool(
        "insert_program",
        "Create or replace a unified HTML/2D/3D stage clip in place — full-canvas living concept/evidence stage or bold local visual acting prop/component (layout in px or '%', optional parent_clip_id, optional enter/exit declarative reveal including scale_pop). Supports auto-bound asset_ids and frame-synced video_slots / <div data-video-slot>. Pass a semantic clip_id to enable same-turn set_mask/set_transition/animate_object, or pass an existing clip_id / matching layer+window (±2f) to update in place. Offset start/end 0.2–0.4s across speech cuts for J/L-cut overlaps.",
        TrackEdit[InsertProgramArgs], "insertProgram",
    ),
    _editor_tool(
        "insert_visual",
        "Place a fixed project image or video snapshot on main/overlay/top layers (fullscreen, pip_circle_tr/tl/br/bl, pip_soft_tr/tl/br/bl radial-feathered blend, pip/split/custom box, match_clip_id for 0px-jump in-place cutout alignment inheriting set_sequence crop/scale/eye-line, crop, borders/device_frame/glow, 3D rotate/corner_pin, optional enter/exit reveal including scale_pop, inline mask, motion_preset, color_grade, and J/L-cut audio_lead/trail_seconds on synced-audio video). Auto-defaults fit='contain', muted=true, and source_start=0.0 on extract_subject cutouts (unless match_clip_id inherits fit='cover'). Pass a semantic clip_id for same-turn set_mask/set_transition/animate_object.",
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
        "Apply, fine-tune, or clear composition-wide camera optics & physical substrate post-processing using direct physical controls (blowout-safe screen bloom, >=0.88 anamorphic_streak, halation, chromatic_aberration, vignette, soft-light grain, optional surface_texture, caption_scope). Orthogonal to set_color_grade; omit when crisp 1px UI or dense data sharpness is desired.",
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
        "Place continuous audio tracks (role='dialogue', 'music', or 'ambience') from a fixed snapshot or library music_id. 'music' and 'ambience' support seamless looping, automatic multi-lane overlapping clips, selectable fade_in_curve/fade_out_curve ('equal_power', 'log', 's_curve', 'linear', 'exp'), tail_reverb_ms natural release tails, automatic four-bus ducking (gain_db=0 baseline), and start_section / align_section_at choreography. Use insert_sfx for discrete SFX/Foley cues.",
        TrackEdit[InsertAudioArgs], "insertAudio",
    ),
    _editor_tool(
        "edit_audio_clip",
        "Update gain_db, muted, loop, pan, pitch_semitones, tone, duck_mode, replace source_id, fade_in_seconds/fade_out_seconds, fade_in_curve/fade_out_curve ('equal_power', 'log', 's_curve', 'linear', 'exp'), tail_reverb_ms (natural release reverb tail), and/or vacuum_windows on existing audio clips (routine speech ducking is automatic via four-bus-v2).",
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
        "Configure project name, aspect, fps, optional safe_zone_profile ('auto', 'clean', 'tiktok', 'instagram_reels', 'youtube_shorts', 'douyin', 'xiaohongshu', 'channels'), and direct atomic visual tone (canvas_bg, accent_color, theme, caption_font_id). Omitted settings are preserved.",
        ConfigureTimelineArgs, "configureTimeline",
    ),
    _editor_tool(
        "set_subtitles",
        "Set, restyle, or clear the whole-film structured SubtitleTrack in one atomic call. Automatically aligns single-language or bilingual ('EN\\n中文') lines across ALL dialogue clips' measured word axes with uniform font_size, symmetric safe-zone framing, fit-content frosted glass/clean backplate, optional sparse **keyword** emphasis, and optional karaoke. Set render_mode='program' to expose ctx.subtitles to ProgramObject scenes for custom kinetic/3D subtitles.",
        SetSubtitlesArgs, "setSubtitles",
    ),
    _editor_tool(
        "set_transition",
        "Add or update centered transitions (crossfade, dip_to_black, dip_to_white, luma_fade, whip_pan, whip_pan_up, zoom_through, zoom_pull, film_flash, wipe_reveal, split_open, iris_focus, glitch_slice) between two adjacent visual clips, OR equal-power audio crossfade (kind='crossfade') between two adjacent audio/music clips meeting at a cut. For overlay stage entrances/exits without an outgoing clip, use enter/exit on insert_program or insert_visual.",
        SetTransitionArgs, "setTransition",
    ),
    _editor_tool(
        "extract_frame",
        "Freeze one timestamp (at_seconds) or a batch of 1–8 timestamps (timestamps_seconds=[...]) from a video snapshot or clip into reusable, zero-credit PNG snapshots in the project asset library (for style frames, freeze-frame teasers, still plates, or WebGL programs).",
        ExtractFrameArgs, "extractFrame",
    ),
    _editor_tool(
        "extract_subject",
        "Zero-credit local foreground cutout (MODNet portrait / IS-Net salient object, single or batch items[1..16]) returning alpha PNG (at_seconds, ideal for break-frame style frames or freeze callouts) or silent WebM starting at 0.0s (start_seconds/end_seconds, auto-handled as 0.0s/muted/contain by insert_visual), plus measured subject_bbox coordinates so background graphics and typography can stage cleanly around or behind the subject. Supports tight_crop=true and output_style='silhouette' (+ silhouette_color/outline_px). Physical boundary: no background inpainting; soft hair/glasses retain slight original-bg spill, so composite over matching-exposure footage or graphic stages.",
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
        "search_3d_models",
        "Browse real CC0/CC studio-scanned PBR 3D models (glTF/GLB from Poly Haven, plus Poly Pizza / Sketchfab when configured) with a numbered visual contact sheet, or import a chosen model_id into the shared project asset library as a self-contained .glb snapshot for render_style_frames and insert_program (load auto-normalized via ctx.models[snapshot_id].clone(targetSize)). Zero credits; usable pre-approval.",
        Search3DModelsArgs, "search3DModels",
    ),
    _editor_tool(
        "generate_image",
        (
            f"Generate up to {MAX_SHOTS_PER_BATCH} still pixel plates in one batch. "
            "Excels at photoreal photography, tactile handcrafted/macro textures, organic characters, and atmospheric environments where code primitives look synthetic; "
            "keep exact text/numbers on deterministic insert_program or set_subtitles layers rather than baking text into generated pixels. "
            "Saves reusable image assets and fixed sources."
        ),
        GenerateImageArgs, "visualAssets",
    ),
    _editor_tool(
        "generate_video",
        (
            f"Generate up to {MAX_SHOTS_PER_BATCH} 5–6 second video plates in one batch with optional first and last frames. "
            "Post-approval production only (not available during pre-approval style-frame prep — use generate_image for pre-approval still plates). "
            "Excels at organic motion, cinematic live-action/macro lighting, and physical world shots; overlay exact copy/UI via deterministic insert_program or set_subtitles. "
            "Returns reusable library sources."
        ),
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
        "Reuse search_music first. When the permanent music library lacks the exact mood, genre, or instrumentation needed, generate a bespoke studio instrumental BGM track (via ACE-Step 1.5 with automatic 4-stem separation, optional keyscale and per-act stem choreography `acts`; or 0-credit minimal_bed) and save it into the permanent music library for reuse.",
        GenerateMusicArgs,
        "generateMusic",
    ),
    _editor_tool(
        "arrange_music",
        "Deterministically re-arrange any generated or curated library music track via 0ms 4-stem faders (drums/bass/melodic per act, e.g. mute drums during opening narration or finale resolve). Separates stems once on demand (0 credits) and caches them permanently; pass `clip_id` to atomically update an existing timeline music clip in place while preserving its source start offset. For 0ms timeline breath/silence pockets, use `vacuum_windows` on `insert_audio` or `edit_audio_clip`.",
        ArrangeMusicArgs,
        "arrangeMusic",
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
        "Inspect one clip (clip_id) or a batch of clips (clip_ids=[...]) in a single call: layout, transform, animations, ProgramObject source, and same-track neighbors. Bound audio/video clips include measured onsets, quiet intervals, and optional word_timings.",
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
        TrimClipArgs, MoveClipArgs, ConfigureTimelineArgs, SetSequenceArgs, SetSubtitlesArgs, SetTransitionArgs, SetCameraArgs, SetPostProcessArgs, InsertBurstMontageArgs,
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
        "theme": tokens["theme"],
        "accent": tokens["accent"],
        "canvas_bg": tokens["canvas_bg"],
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
    if not ref and snapshot.kind == "audio" and not (snapshot.meta or {}).get("words"):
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
            **({"video_slots": [s.model_dump(mode="json") for s in obj.video_slots]} if obj.video_slots else {}),
            **({"template_vars": dict(obj.template_vars)} if obj.template_vars else {})}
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
    profile_meta = meta.get("audio_profile") if isinstance(meta.get("audio_profile"), dict) else {}
    raw_sections = music_meta.get("sections") or meta.get("sections") or profile_meta.get("sections") or []

    def _sec_start(sec: dict[str, Any]) -> float | None:
        for key in ("start_seconds", "start_s", "start"):
            val = sec.get(key)
            if isinstance(val, (int, float)) and not isinstance(val, bool):
                return float(val)
        return None

    sections = [s for s in raw_sections if isinstance(s, dict) and _sec_start(s) is not None]
    target_name = (start_section if start_section is not None else align_section_at.section).strip().lower()
    matched = next(
        (
            s for s in sections
            if any(
                str(s.get(k) or "").strip().lower() == target_name
                for k in ("name", "label", "role")
            )
        ),
        None,
    )
    if matched is None:
        available = [
            str(s.get("name") or s.get("label") or s.get("role"))
            for s in sections
            if s.get("name") or s.get("label") or s.get("role")
        ]
        raise ValueError(
            f"Unknown music section '{target_name}'. Available sections: {', '.join(available) or 'none'}."
        )
    section_start = _sec_start(matched)
    assert section_start is not None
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
        src_origin = (source.meta or {}).get("origin")
        is_cutout_source = (src_origin.get("kind") if isinstance(src_origin, dict) else src_origin) == "extract_subject"
        has_advanced = any([
            source.kind == "video",
            is_cutout_source,
            args.clip_id is not None,
            args.layout_preset is not None,
            args.box is not None,
            args.match_clip_id is not None,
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
            args.enter is not None,
            args.exit is not None,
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
                if is_cutout_source and source_in is None:
                    source_in = 0.0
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
                clip_id=args.clip_id,
                match_clip_id=args.match_clip_id,
                has_motion_preset=args.motion_preset is not None,
            )
            if args.end_onset_index is not None and ops[-1].clip.range.end != _ticks(args.end_seconds, rate):
                raise ValueError("The video source window must fit the indexed end frame.")
            if ops and isinstance(ops[-1], AddClip) and (args.color_grade or args.mask or args.motion_preset or args.enter or args.exit):
                new_clip = ops[-1].clip
                if args.color_grade is not None:
                    from app.editing.color_grades import color_grade_from_preset

                    new_clip = new_clip.model_copy(
                        update={"object": new_clip.object.model_copy(update={"color_grade": color_grade_from_preset(args.color_grade)})}
                    )
                if args.enter or args.exit:
                    from app.editing.advanced_ops import apply_stage_reveal

                    new_clip = apply_stage_reveal(
                        content,
                        new_clip,
                        enter=args.enter.model_dump() if args.enter else None,
                        exit_spec=args.exit.model_dump() if args.exit else None,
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
        if role in {"music", "effect", "sfx", "foley", "ambience"}:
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
                fade_in_curve=args.fade_in_curve,
                fade_out_curve=args.fade_out_curve,
                tail_reverb_ms=args.tail_reverb_ms,
                source_start_ticks=source_start,
                loop=True,
                pan=args.pan,
                pitch_semitones=args.pitch_semitones,
                tone=args.tone,
                duck_mode=args.duck_mode,
                vacuum_windows=args.vacuum_windows,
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
                fade_in_curve=args.fade_in_curve, fade_out_curve=args.fade_out_curve,
                tail_reverb_ms=args.tail_reverb_ms,
                loop=effective_loop, pan=args.pan, pitch_semitones=args.pitch_semitones,
                tone=args.tone, duck_mode=args.duck_mode,
                vacuum_windows=args.vacuum_windows,
                playback_rate=args.playback_rate, preserve_pitch=args.preserve_pitch,
            )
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
        from app.editing.timing import output_ticks_to_source_ticks, source_ticks_to_output_ticks
        from app.models.tables import SourceSnapshot

        target = clips.get(args.clip_id)
        if target is None or target.object.kind != "audio":
            raise ValueError("Select an existing audio clip to edit.")
        obj_patch: dict[str, Any] = {}
        for field_name in ("gain_db", "muted", "loop", "pan", "pitch_semitones", "tone", "duck_mode", "fade_in_curve", "fade_out_curve"):
            val = getattr(args, field_name)
            if val is not None:
                obj_patch[field_name] = val
        if args.fade_in_seconds is not None:
            obj_patch["fade_in_seconds"] = float(args.fade_in_seconds) if args.fade_in_seconds > 0 else None
        if args.fade_out_seconds is not None:
            obj_patch["fade_out_seconds"] = float(args.fade_out_seconds) if args.fade_out_seconds > 0 else None
        if args.tail_reverb_ms is not None:
            obj_patch["tail_reverb_ms"] = int(args.tail_reverb_ms) if args.tail_reverb_ms > 0 else None
        if args.clear_vacuum_windows:
            obj_patch["vacuum_windows"] = []
        elif args.vacuum_windows is not None:
            obj_patch["vacuum_windows"] = list(args.vacuum_windows)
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
            # Fades live on AudioObject and multiply cleanly with any audio.gain automation.
            # Strip only legacy auto-generated fade animations (`anim_gain_*`) to avoid double-fading.
            kept = [
                a for a in target.animations
                if not (a.property == "audio.gain" and a.animation_id.startswith("anim_gain_"))
            ]
            if len(kept) != len(target.animations):
                update_fields["animations"] = kept
            extra["fade_in_seconds"] = updated_obj.fade_in_seconds
            extra["fade_out_seconds"] = updated_obj.fade_out_seconds
        extra["gain_db_before"] = target.object.gain_db
        extra["gain_db_after"] = updated_obj.gain_db
        extra["source_before"] = old_source_id
        if args.clear_vacuum_windows or args.vacuum_windows is not None:
            extra["vacuum_windows"] = [w.model_dump(mode="json") for w in updated_obj.vacuum_windows]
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


async def _stage_track_items(db, project, content, items, identity, warnings_out: list[dict[str, Any]] | None = None):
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
            item_ops, item_extra, _ = await _track_item_ops(
                db, project, candidate, item, uuid5(identity, str(index)), sources,
            )
            if warnings_out is not None and isinstance(item_extra, dict):
                for key in ("still_warning", "crop_warning"):
                    if msg := item_extra.get(key):
                        warnings_out.append({
                            "index": index,
                            **({"clip_id": item_extra["clip_id"]} if item_extra.get("clip_id") else {}),
                            "kind": key,
                            "message": msg,
                        })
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
    explicit_new_clip_id: str | None = None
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
            if item.start_seconds is not None and item.end_seconds is not None:
                # Creating a brand-new ProgramObject with a caller-declared semantic clip_id
                # (enabling same-turn set_mask / set_transition / animate_object / parent_clip_id).
                existing_any = any(
                    c.clip_id == item.clip_id
                    for t in content.timeline.tracks
                    for c in t.clips
                )
                if existing_any:
                    raise ValueError(f"clip_id {item.clip_id!r} already belongs to another clip.")
                explicit_new_clip_id = item.clip_id
            else:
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

    raw_layer = item.layer or "main"
    resolved_layer = "below_captions" if raw_layer == "overlay" else raw_layer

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
            if item.template_vars is not None:
                existing_clip.object.template_vars = dict(item.template_vars)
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
            if getattr(item, "enter", None) or getattr(item, "exit", None):
                from app.editing.advanced_ops import apply_stage_reveal

                revealed = apply_stage_reveal(
                    content,
                    existing_clip,
                    enter=item.enter.model_dump() if item.enter else None,
                    exit_spec=item.exit.model_dump() if item.exit else None,
                )
                existing_clip.object = revealed.object
                existing_clip.primitives = revealed.primitives
                existing_clip.animations = revealed.animations
            derive_scenes(content)
        return {
            "clip_id": clip_id,
            "object_id": object_id,
            "kind": "program",
            "updated_in_place": True,
            "window_seconds": [existing_clip.range.start / rate, existing_clip.range.end / rate],
        }

    clip_id = explicit_new_clip_id or f"prog_{identity.hex[:12]}"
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
        from app.editing.schemas import ProgramBeat

        parsed_beats = [
            ProgramBeat.model_validate(b.model_dump(exclude_none=True))
            for b in (getattr(item, "beats", None) or [])
        ]
        obj = ProgramObject(
            kind="program",
            object_id=object_id,
            label=item.label,
            source=item.source,
            sha256=program["sha256"],
            asset_ids=[str(sid) for sid in (item.asset_ids or [])],
            video_slots=parsed_slots,
            template_vars=dict(item.template_vars or {}),
            beats=parsed_beats,
            layout=layout or LayoutBox(x=0, y=0, width=settings.width, height=settings.height),
            transform=prog_transform,
            opacity=item.opacity if item.opacity is not None else 1.0,
            blur_px=item.blur_px if getattr(item, "blur_px", None) else None,
            blend_mode=item.blend_mode or "normal",
            post_process_bypass=bool(item.post_process_bypass),
        )
        new_prog_clip = Clip(
            clip_id=clip_id,
            range=TimeRange(start=start, end=end),
            scene_id=scene.scene_id if scene else None,
            parent_clip_id=item.parent_clip_id,
            object=obj,
        )
        if getattr(item, "enter", None) or getattr(item, "exit", None):
            from app.editing.advanced_ops import apply_stage_reveal

            new_prog_clip = apply_stage_reveal(
                content,
                new_prog_clip,
                enter=item.enter.model_dump() if item.enter else None,
                exit_spec=item.exit.model_dump() if item.exit else None,
            )
        apply_op_in_place(
            content,
            AddClip(
                op="add_clip",
                track_id=track_id,
                clip=new_prog_clip,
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

                    effective_asset_ids = list(item.asset_ids) if item.asset_ids is not None else []
                    if item.asset_ids is None and item.source:
                        # Auto-bind any accessible project image SourceSnapshot UUIDs referenced in source.
                        seen_auto: set[UUID] = set()
                        for raw_uuid in re.findall(
                            r"[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}",
                            item.source,
                        ):
                            try:
                                cand_id = UUID(raw_uuid)
                            except ValueError:
                                continue
                            if cand_id in seen_auto:
                                continue
                            seen_auto.add(cand_id)
                            snap = await db.get(SourceSnapshot, cand_id)
                            if (
                                snapshot_accessible_in_project(
                                    snap, owner_id=project.user_id, project_id=project.id, kind=("image", "model_3d")
                                )
                                and snap.storage_key
                            ):
                                effective_asset_ids.append(cand_id)
                        if effective_asset_ids:
                            item = item.model_copy(update={"asset_ids": effective_asset_ids})
                    for sid in effective_asset_ids:
                        snapshot = await db.get(SourceSnapshot, sid)
                        if not snapshot_accessible_in_project(snapshot, owner_id=project.user_id, project_id=project.id,
                                                              kind=("image", "model_3d")) or not snapshot.storage_key:
                            raise ValueError("Select a fixed image or 3D model snapshot accessible to this project.")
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
            batch_warnings: list[dict[str, Any]] = []
            candidate = await _stage_track_items(db, project, content, args.items, identity, warnings_out=batch_warnings)
            if batch_warnings:
                extra["warnings"] = batch_warnings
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
                # Close sub-2-frame rounding gaps between adjacent visual or audio clips.
                from_track = next((t for t in content.timeline.tracks if any(c.clip_id == from_c.clip_id for c in t.clips)), None)
                to_track = next((t for t in content.timeline.tracks if any(c.clip_id == to_c.clip_id for c in t.clips)), None)
                if from_track is not None and to_track is not None and from_track.kind == to_track.kind and from_track.kind in {"visual", "audio"}:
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
            return {
                "composition_id": str(composition.id),
                "base_version_id": str(version.id),
                "version_id": str(version.id),
                "version": version.version,
                "content_digest": version.content_digest,
                "target_before_seconds": None,
                "unchanged": True,
                "note": "Transition(s) already matched these settings.",
                "replayed": True,
                "changed_clips": [],
                "clip_count": sum(len(t.clips) for t in content.timeline.tracks),
                "added_clips": [],
            }
        if len(applied_transitions) == 1:
            extra["transition"] = applied_transitions[0]
        else:
            extra["transitions"] = applied_transitions
    elif isinstance(args, SetPostProcessArgs):
        from app.editing.advanced_ops import build_set_post_process_ops

        ops, post_extra = build_set_post_process_ops(
            content,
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
        cfg_ops, cfg_extra = _build_configure_timeline_ops(
            content,
            args,
            composition_name=composition.name,
            previous_settings_name=previous.settings.get("name") if previous else None,
            has_previous=previous is not None,
        )
        ops.extend(cfg_ops)
        extra.update(cfg_extra)
    elif isinstance(args, SetSequenceArgs):
        if previous:
            candidate = content_of(previous)
            extra["sequence"] = {"replayed": True}
        else:
            from app.editing.advanced_ops import choose_visual_track_and_order
            from app.editing.scenes import derive_scenes
            from app.editing.source_selection import source_sentences
            from app.models.tables import SourceSnapshot

            candidate = content.model_copy(deep=True)
            settings = candidate.settings
            fps_num, fps_den = settings.fps.num, settings.fps.den
            # 1. Idempotently clear existing main visual track(s) and their transitions if replace_main=True.
            if args.replace_main:
                removed_ids: set[str] = set()
                for tr in candidate.timeline.tracks:
                    if tr.kind == "visual" and tr.role == "main":
                        removed_ids.update(c.clip_id for c in tr.clips)
                        tr.clips = []
                if removed_ids:
                    candidate.timeline.transitions = [
                        t
                        for t in candidate.timeline.transitions
                        if t.from_clip_id not in removed_ids and t.to_clip_id not in removed_ids
                    ]

            # 2. Load and validate all referenced snapshots.
            snap_cache: dict[UUID, SourceSnapshot] = {}
            word_spans_cache: dict[UUID, list[tuple[float, float]]] = {}
            for idx, seg in enumerate(args.segments):
                if seg.source_id not in snap_cache:
                    snap = await db.get(SourceSnapshot, seg.source_id)
                    if (
                        not snapshot_accessible_in_project(
                            snap, owner_id=project.user_id, project_id=project.id
                        )
                        or snap.kind not in {"video", "image"}
                        or not snap.storage_key
                    ):
                        raise ValueError(
                            f"segments[{idx}]: source_id must be a fixed project video or image snapshot."
                        )
                    snap_cache[seg.source_id] = snap
                    if seg.source_id not in {b.snapshot_id for b in candidate.sources}:
                        apply_op_in_place(
                            candidate,
                            BindSource(op="bind_source", snapshot_id=seg.source_id),
                            {seg.source_id: snap.digest},
                        )
                    raw_words = (snap.meta or {}).get("words") if snap.kind == "video" else None
                    if args.snap_to_valleys and raw_words and snap.duration_ticks:
                        try:
                            sents = source_sentences(raw_words, duration_ticks=snap.duration_ticks)
                            word_spans_cache[seg.source_id] = [
                                (float(w.start_s), float(w.end_s))
                                for sent in sents
                                for w in sent.words
                                if getattr(w, "end_s", 0) > getattr(w, "start_s", 0)
                            ]
                        except Exception:
                            word_spans_cache[seg.source_id] = []

            # 3. Pack segments gaplessly onto the main visual track.
            main_track = next(
                (t for t in candidate.timeline.tracks if t.kind == "visual" and t.role == "main"),
                None,
            )
            if main_track is None:
                main_track_id, track_ops = choose_visual_track_and_order(
                    candidate, start=0, end=max(1, rate), layer="main", identity=identity.hex
                )
                for top in track_ops:
                    apply_op_in_place(candidate, top, {})
            else:
                main_track_id = main_track.track_id

            existing_clip_ids = {c.clip_id for t in candidate.timeline.tracks for c in t.clips}
            cursor = frames_to_ticks(
                ticks_to_frames(_ticks(args.start_seconds, rate), rate, fps_num, fps_den),
                rate, fps_num, fps_den,
            )
            full_canvas = LayoutBox(x=0.0, y=0.0, width=float(settings.width), height=float(settings.height))
            seq_clips_summary: list[dict[str, Any]] = []
            prev_clip_id: str | None = None
            transitions_added = 0

            for idx, seg in enumerate(args.segments):
                snap = snap_cache[seg.source_id]
                seg_ident = uuid5(identity, f"seq:{idx}").hex
                cid = (seg.clip_id or "").strip() or f"seq_{seg_ident[:12]}"
                if cid in existing_clip_ids:
                    raise ValueError(f"segments[{idx}]: duplicate clip_id {cid!r}.")
                existing_clip_ids.add(cid)
                oid = f"obj_seq_{seg_ident[:12]}"

                if snap.kind == "video":
                    src_dur_s = (snap.duration_ticks / SOURCE_TIMEBASE) if snap.duration_ticks else None
                    in_s = float(seg.in_s)
                    if seg.out_s is not None:
                        out_s = float(seg.out_s)
                    elif seg.duration_s is not None:
                        out_s = in_s + float(seg.duration_s) * float(seg.speed)
                    elif src_dur_s is not None:
                        out_s = src_dur_s
                    else:
                        raise ValueError(f"segments[{idx}]: specify out_s for video source.")
                    if src_dur_s is not None:
                        out_s = min(out_s, src_dur_s)
                    if args.snap_to_valleys and word_spans_cache.get(seg.source_id):
                        spans = word_spans_cache[seg.source_id]
                        for ws, we in spans:
                            if ws < in_s < we:
                                in_s = max(0.0, ws - 0.045)
                                break
                        for ws, we in spans:
                            if ws < out_s < we:
                                out_s = min(src_dur_s if src_dur_s is not None else we + 0.07, we + 0.07)
                                break
                    if out_s <= in_s:
                        raise ValueError(f"segments[{idx}]: out_s ({out_s:.3f}) must exceed in_s ({in_s:.3f}).")
                    out_dur_s = (out_s - in_s) / float(seg.speed)
                    out_ticks = frames_to_ticks(
                        max(1, ticks_to_frames(_ticks(out_dur_s, rate), rate, fps_num, fps_den)),
                        rate, fps_num, fps_den,
                    )
                    src_start_ticks = seconds_to_ticks(in_s)
                    if abs(float(seg.speed) - 1.0) < 1e-6:
                        # Lock 1x source_range duration to the exact quantized frame-grid output
                        # window so 60fps tick rounding never trips the 1x source/output parity check.
                        expected_src_span = round(out_ticks * SOURCE_TIMEBASE / rate)
                        if snap.duration_ticks is not None and src_start_ticks + expected_src_span > snap.duration_ticks:
                            avail_ticks = max(1, snap.duration_ticks - src_start_ticks)
                            max_frames = max(
                                1,
                                ticks_to_frames(
                                    round(avail_ticks * rate / SOURCE_TIMEBASE),
                                    rate, fps_num, fps_den,
                                ),
                            )
                            out_ticks = frames_to_ticks(max_frames, rate, fps_num, fps_den)
                            expected_src_span = round(out_ticks * SOURCE_TIMEBASE / rate)
                            if src_start_ticks + expected_src_span > snap.duration_ticks and max_frames > 1:
                                out_ticks = frames_to_ticks(max_frames - 1, rate, fps_num, fps_den)
                                expected_src_span = round(out_ticks * SOURCE_TIMEBASE / rate)
                        src_end_ticks = max(src_start_ticks + 1, src_start_ticks + expected_src_span)
                        out_s = src_end_ticks / SOURCE_TIMEBASE
                    else:
                        src_end_ticks = max(src_start_ticks + 1, seconds_to_ticks(out_s))
                    clip_source = ClipSource(
                        snapshot_id=snap.id,
                        snapshot_digest=snap.digest,
                        source_range=TimeRange(start=src_start_ticks, end=src_end_ticks),
                    )
                else:
                    if seg.duration_s is not None:
                        out_dur_s = float(seg.duration_s)
                    elif seg.out_s is not None:
                        out_dur_s = float(seg.out_s) - float(seg.in_s)
                    else:
                        out_dur_s = 3.0
                    in_s, out_s = 0.0, out_dur_s
                    out_ticks = frames_to_ticks(
                        max(1, ticks_to_frames(_ticks(out_dur_s, rate), rate, fps_num, fps_den)),
                        rate, fps_num, fps_den,
                    )
                    clip_source = ClipSource(snapshot_id=snap.id, snapshot_digest=snap.digest)

                # Automatic upper-third eye-line Y compensation when punching in on same camera.
                eye_y = round(settings.height * 0.16 * (float(seg.scale) - 1.0), 2) if seg.scale > 1.0 else 0.0
                tf = Transform(scale=float(seg.scale), y=eye_y)
                seg_crop = CropBox(**seg.crop.model_dump()) if seg.crop is not None else None
                if snap.kind == "video":
                    obj: VideoObject | ImageObject = VideoObject(
                        kind="video",
                        object_id=oid,
                        layout=full_canvas,
                        fit="cover",
                        crop=seg_crop,
                        transform=tf,
                        muted=bool(seg.muted),
                        gain_db=float(seg.gain_db),
                        audio_lead_seconds=float(seg.j_cut_s),
                        audio_trail_seconds=float(seg.l_cut_s),
                    )
                else:
                    obj = ImageObject(
                        kind="image",
                        object_id=oid,
                        layout=full_canvas,
                        fit="cover",
                        crop=seg_crop,
                        transform=tf,
                    )
                seg_start = cursor
                seg_end = cursor + out_ticks
                apply_op_in_place(
                    candidate,
                    AddClip(
                        op="add_clip",
                        track_id=main_track_id,
                        clip=Clip(
                            clip_id=cid,
                            range=TimeRange(start=seg_start, end=seg_end),
                            source=clip_source,
                            object=obj,
                            playback_rate=float(seg.speed) if snap.kind == "video" else 1.0,
                        ),
                    ),
                    {snap.id: snap.digest},
                )
                if seg.transition_in is not None and prev_clip_id is not None:
                    tr_ticks = frames_to_ticks(
                        max(1, ticks_to_frames(_ticks(seg.transition_in.duration_s, rate), rate, fps_num, fps_den)),
                        rate, fps_num, fps_den,
                    )
                    candidate.timeline.transitions.append(
                        Transition(
                            transition_id=f"tr_{seg_ident[:12]}",
                            from_clip_id=prev_clip_id,
                            to_clip_id=cid,
                            kind=seg.transition_in.kind,
                            duration=tr_ticks,
                        )
                    )
                    transitions_added += 1
                seq_clips_summary.append(
                    {
                        "clip_id": cid,
                        "src": [round(in_s, 3), round(out_s, 3)],
                        "tl": [round(seg_start / rate, 3), round(seg_end / rate, 3)],
                        "scale": float(seg.scale),
                        **({"j_cut_s": float(seg.j_cut_s)} if seg.j_cut_s > 0 else {}),
                        **({"l_cut_s": float(seg.l_cut_s)} if seg.l_cut_s > 0 else {}),
                    }
                )
                prev_clip_id = cid
                cursor = seg_end

            derive_scenes(candidate)
            extra["sequence"] = {
                "total_duration_s": round(cursor / rate, 3),
                "segment_count": len(seq_clips_summary),
                "transitions_added": transitions_added,
                "clips": seq_clips_summary,
            }
    elif isinstance(args, SetSubtitlesArgs):
        from app.editing.narration_audio import align_subtitle_cues_across_dialogue
        from app.editing.revisions import set_subtitles_ops

        if args.clear:
            ops, summary = set_subtitles_ops(content, clear=True)
            if content.timeline.subtitles is None:
                ops = []
        else:
            aligned_cues: list[SubtitleCue] | None = None
            if args.cues is not None:
                aligned_cues = [
                    SubtitleCue(
                        cue_id=f"sub_{idx + 1:03d}",
                        start_s=round(float(item.start_s), 4),
                        end_s=round(float(item.end_s), 4),
                        text=item.text,
                    )
                    for idx, item in enumerate(args.cues)
                ]
            elif (
                args.lines is not None
                or args.dialogue_clip_ids is not None
                or content.timeline.subtitles is None
            ):
                if args.dialogue_clip_ids is not None:
                    dialogue_clips: list[Clip] = []
                    for cid in args.dialogue_clip_ids:
                        found = clips.get(cid)
                        if found is None:
                            raise ValueError(f"Dialogue clip {cid!r} does not exist in this version.")
                        dialogue_clips.append(found)
                else:
                    dialogue_clips = [
                        clip
                        for track, clip in entries
                        if track.role in {"dialogue", "voice"} or isinstance(clip.object, SpeechObject)
                    ]
                    if not dialogue_clips:
                        dialogue_clips = [
                            clip
                            for _, clip in entries
                            if isinstance(clip.object, VideoObject) and not clip.object.muted and clip.source is not None
                        ]
                dialogue_clips.sort(key=lambda c: (c.range.start, c.clip_id))
                if not dialogue_clips:
                    raise ValueError(
                        "No dialogue/voice clips found on the timeline to align subtitles against. "
                        "Insert dialogue audio first, or pass explicit cues=[{start_s, end_s, text}]."
                    )
                dialogue_rulers: list[tuple[Clip, dict[str, Any]]] = []
                for dclip in dialogue_clips:
                    ruler, _ = await _clip_word_ruler(db, project, content, dclip)
                    dialogue_rulers.append((dclip, ruler))
                aligned_cues = align_subtitle_cues_across_dialogue(
                    dialogue_rulers,
                    timebase=content.settings.timebase,
                    lines=args.lines,
                    portrait=content.settings.height > content.settings.width,
                )
            ops, summary = set_subtitles_ops(
                content,
                clear=False,
                cues=aligned_cues,
                render_mode=args.render_mode,
                preset_id=args.preset_id,
                font_id=args.font_id,
                font_size=args.font_size,
                position=args.position,
                y_offset_px=args.y_offset_px,
                color=args.color,
                highlight_color=args.highlight_color,
                karaoke=args.karaoke,
                weight=args.weight,
                line_height=args.line_height,
                letter_spacing=args.letter_spacing,
                text_transform=args.text_transform,
                secondary_line_scale=args.secondary_line_scale,
                secondary_line_opacity=args.secondary_line_opacity,
                background=args.background,
                clear_background=args.clear_background,
                background_mode=args.background_mode,
                background_opacity=args.background_opacity,
                background_padding=args.background_padding,
                background_radius=args.background_radius,
                border_color=args.border_color,
                border_width=args.border_width,
                clear_border=args.clear_border,
            )
            if ops and content.timeline.subtitles == ops[0].subtitles:
                ops = []
        extra["subtitles_summary"] = summary
    else:
        raise ValueError(f"Unsupported editor operation {name!r}.")
    attribute_edit = isinstance(args, (
        SetSubtitlesArgs, EditAudioClipArgs, ConfigureTimelineArgs, SetCameraArgs, SetColorGradeArgs, SetPostProcessArgs, SetVisualFxArgs,
    ))
    unchanged_batch = isinstance(args, TrackEdit) and name in {
        "edit_audio_clip", "set_color_grade", "set_visual_fx",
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
        voice_preview_url = (
            f"/api/v1/voices/{voice_row.id}/audio"
            if getattr(voice_row, "scope", None) == "user"
            else ((storage.public_url(voice_key) if voice_key else None) or f"/api/v1/voices/{voice_row.id}/audio")
        )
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
        batch_mode = args.timestamps_seconds is not None
        requested_ts = [float(t) for t in args.timestamps_seconds] if batch_mode else [float(args.at_seconds)]
        local_path = None
        extracted: list[tuple[float, bytes, str, int, int]] = []
        try:
            local_path = await storage.download_to_temp(parent_key)
            if local_path is None:
                raise ValueError("Video source bytes could not be downloaded.")

            def _decode_one(ts_val: float) -> tuple[float, bytes, str, int, int]:
                rgb = extract_video_frame_rgb(local_path, ts_val)
                buf = io.BytesIO()
                Image.fromarray(rgb).save(buf, format="PNG")
                raw_png = buf.getvalue()
                return ts_val, raw_png, hashlib.sha256(raw_png).hexdigest(), int(rgb.shape[1]), int(rgb.shape[0])

            extracted = list(await asyncio.gather(*(asyncio.to_thread(_decode_one, ts_val) for ts_val in requested_ts)))
        except Exception as exc:
            return ToolObservation(f"Could not extract frame: {exc}", ok=False)
        finally:
            if local_path is not None:
                try:
                    local_path.unlink(missing_ok=True)
                except OSError:
                    pass
        zh = (turn.project.language or "").startswith("zh")
        base_title = parent_meta.get("title") or ("视频" if zh else "Video")
        frame_records: list[dict[str, Any]] = []
        async with AsyncSessionLocal() as db:
            for ts_val, png_bytes, digest, width, height in extracted:
                asset_id = uuid5(parent_id, f"extract_frame:{parent_digest}:{ts_val:.6f}")
                key = storage.library_key(turn.project.user_id, asset_id, f"{digest}.png")
                try:
                    await storage.save(key, io.BytesIO(png_bytes), "image/png", create_only=True)
                except FileExistsError:
                    pass
                title = f"{base_title[:220]} · {ts_val:.2f}s"
                origin = {"kind": "extract_frame", "parent_snapshot_id": str(parent_id), "at_seconds": ts_val}
                media = {"width": width, "height": height, "has_audio": False, "has_alpha": False}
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
                frame_records.append(
                    {
                        "status": "available",
                        "role": "still_frame",
                        "kind": "image",
                        "asset_id": str(asset_id),
                        "snapshot_id": str(snap.id),
                        "digest": digest,
                        "parent_snapshot_id": str(parent_id),
                        "at_seconds": ts_val,
                        "dimensions": [width, height],
                        "note": "Frozen still PNG saved to library; pass snapshot_id to render_style_frames, insert_visual, extract_subject, or insert_program.",
                    }
                )
            await db.commit()
        if batch_mode:
            return ToolObservation(
                json.dumps(
                    {
                        "status": "available",
                        "role": "still_frame",
                        "count": len(frame_records),
                        "parent_snapshot_id": str(parent_id),
                        "frames": frame_records,
                    },
                    ensure_ascii=False,
                )
            )
        return ToolObservation(json.dumps(frame_records[0], ensure_ascii=False))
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
    if name == "search_3d_models":
        from datetime import UTC, datetime

        from app.editing.sources import register_snapshot
        from app.models.schemas import MediaInput, MediaInputType
        from app.providers import storage
        from app.tools.video.models3d import (
            bytes_sha256,
            contact_sheet_data_url,
            download_3d_model_glb,
            search_3d_model_candidates,
        )

        if args.import_model_id:
            if not turn.project:
                return ToolObservation("A project is required to import a 3D model.", ok=False)
            try:
                provider, title, license_name, glb_bytes = await download_3d_model_glb(args.import_model_id)
            except Exception as exc:  # noqa: BLE001
                return ToolObservation(f"3D model import failed: {exc}", ok=False)
            digest = bytes_sha256(glb_bytes)
            safe_key = re.sub(r"[^a-zA-Z0-9._-]+", "_", args.import_model_id)[:80]
            key = f"{turn.project.user_id}/library/models3d/{safe_key}/{digest}.glb"
            try:
                await storage.save(key, glb_bytes, "model/gltf-binary", create_only=True)
            except FileExistsError:
                pass
            origin = {
                "kind": "model_3d",
                "provider": provider,
                "model_id": args.import_model_id,
                "license": license_name,
            }
            identity = uuid5(turn.project.user_id, f"model_3d:{args.import_model_id}:{digest[:16]}")
            async with AsyncSessionLocal() as db:
                snap = await register_snapshot(
                    db,
                    owner_id=turn.project.user_id,
                    asset=None,
                    kind="model_3d",
                    storage_key=key,
                    digest=digest,
                    duration_ticks=None,
                    origin_project_id=turn.project.id,
                    identity=identity,
                    captured_at=datetime.now(UTC),
                    meta={
                        "title": title,
                        "origin": origin,
                        "content_sha256": digest,
                        "size_bytes": len(glb_bytes),
                        "format": "glb",
                    },
                )
                await db.commit()
                snap_id = str(snap.id)
            return ToolObservation(
                json.dumps(
                    {
                        "status": "available",
                        "role": "model_3d",
                        "kind": "model_3d",
                        "model_id": args.import_model_id,
                        "provider": provider,
                        "title": title,
                        "license": license_name,
                        "snapshot_id": snap_id,
                        "digest": digest,
                        "size_bytes": len(glb_bytes),
                        "usage_hint": (
                            f"Self-contained .glb saved to the project asset library. "
                            f"Pass asset_ids=['{snap_id}'] to render_style_frames or insert_program, "
                            f"then instantiate with `const obj = ctx.models['{snap_id}'].clone(1.4)` "
                            "(auto-normalized to targetSize units, centered X/Z, resting cleanly on y=0, with shadows enabled)."
                        ),
                    },
                    ensure_ascii=False,
                )
            )
        try:
            items, sheet_jpeg = await search_3d_model_candidates(
                query=args.query or "",
                category=args.category,
                limit=args.limit,
            )
        except Exception as exc:  # noqa: BLE001
            return ToolObservation(f"3D model search failed: {exc}", ok=False)
        images = (
            (
                MediaInput(
                    type=MediaInputType.IMAGE,
                    mime="image/jpeg",
                    data_url=contact_sheet_data_url(sheet_jpeg),
                    caption="3D model candidates (#0..#N) — inspect silhouette, material detail, and style visually, then call search_3d_models(import_model_id='<chosen>') to save as a reusable .glb snapshot.",
                ),
            )
            if sheet_jpeg
            else ()
        )
        return ToolObservation(
            json.dumps(
                {
                    "query": args.query,
                    "category": args.category,
                    "candidates": items,
                    "next_step": "Inspect the attached visual contact sheet and call search_3d_models(import_model_id='<chosen>') to import the .glb model into the project asset library.",
                },
                ensure_ascii=False,
            ),
            images=images,
        )
    if name == "export_platform_variants":
        from sqlalchemy import select as sa_select
        from app.models.schemas import RenderStatus
        from app.models.tables import Output
        from app.pipeline.outputs import is_delivered_output
        from app.pipeline.platform_variants import (
            VariantTargetRequest,
            dedupe_variant_targets,
            export_platform_variants_for_output,
        )
        from app.platform.project_context import get_output_for_user

        if not turn.project:
            return ToolObservation("A project with an exported video is required to export platform variants.", ok=False)

        async with AsyncSessionLocal() as db:
            owner_id = turn.project.user_id
            source_output: Output | None = None
            if args.output_id:
                try:
                    candidate = await get_output_for_user(db, UUID(args.output_id), owner_id)
                except Exception:
                    return ToolObservation(f"Exported output '{args.output_id}' not found.", ok=False)
                if candidate.archived_at is not None or getattr(candidate.render_status, "value", candidate.render_status) != RenderStatus.COMPLETED.value:
                    return ToolObservation(f"Output '{args.output_id}' is not an active completed MP4 export.", ok=False)
                source_output = candidate
            else:
                candidates = list(
                    await db.scalars(
                        sa_select(Output)
                        .where(
                            Output.project_id == turn.project.id,
                            Output.type == "video",
                            Output.archived_at.is_(None),
                            Output.render_status == RenderStatus.COMPLETED,
                        )
                        .order_by(Output.created_at.desc())
                        .limit(25)
                    )
                )
                # Prefer the latest master (non-variant) delivered export so repeated calls never nest variants.
                source_output = (
                    next((o for o in candidates if is_delivered_output(o) and not (o.payload or {}).get("parent_output_id")), None)
                    or next((o for o in candidates if not (o.payload or {}).get("parent_output_id")), None)
                    or (candidates[0] if candidates else None)
                )
            if source_output is None:
                return ToolObservation(
                    "No completed MP4 export exists in this project yet. Call export_video first, then call export_platform_variants.",
                    ok=False,
                )
            parsed_targets = dedupe_variant_targets(
                [
                    VariantTargetRequest(
                        platform=t.platform,
                        mode=t.mode,
                        target_aspect=t.target_aspect,
                        copy_title=t.copy_title,
                        copy_body=t.copy_body,
                        copy_tags=t.copy_tags,
                    )
                    for t in args.targets
                ]
            )
            try:
                exported = await export_platform_variants_for_output(
                    db,
                    owner_id=owner_id,
                    source_output=source_output,
                    targets=parsed_targets,
                )
            except Exception as exc:
                return ToolObservation(f"Multi-platform variant export failed: {exc}", ok=False)

        return ToolObservation(
            json.dumps(
                {
                    "source_output_id": str(source_output.id),
                    "exported_count": len(exported),
                    "variants": [
                        {
                            "output_id": str(v.output_id),
                            "platform": v.platform,
                            "platform_label": v.platform_label,
                            "mode": v.mode,
                            "aspect": v.aspect,
                            "width": v.width,
                            "height": v.height,
                            "title": v.title,
                            "video_url": v.video_url,
                            "poster_url": v.poster_url,
                            "sha256": v.sha256[:12],
                        }
                        for v in exported
                    ],
                },
                ensure_ascii=False,
            )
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
                        sync_duration_to=args.sync_duration_to,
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
                        sync_duration_to=args.sync_duration_to,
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
    if not base and turn.project is not None and name == "arrange_music" and not getattr(args, "clip_id", None):
        from app.tools.video.music_preparation import arrange_existing_music

        try:
            if not args.music_id:
                raise ValueError("Provide music_id when arranging music before a timeline exists.")
            arranged = await arrange_existing_music(
                project=turn.project,
                music_id=UUID(args.music_id),
                acts=args.acts,
                mute_vocals=args.mute_vocals,
                fade_out_seconds=args.fade_out_seconds,
                title=args.title,
            )
            return ToolObservation(json.dumps(arranged, ensure_ascii=False))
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
                    explicit_ids: set[str] = set()
                    if isinstance(args, SetSequenceArgs):
                        explicit_ids.update(
                            seg.clip_id.strip() for seg in args.segments if getattr(seg, "clip_id", None)
                        )
                    else:
                        for item in items:
                            cid_val = getattr(item, "clip_id", None)
                            if isinstance(cid_val, str) and cid_val.strip():
                                explicit_ids.add(cid_val.strip())
                    # Only guard auto-generated IDs (e.g. split_clip) against blind same-turn guessing;
                    # allow same-turn chaining (set_mask/set_transition/animate_object/parent_clip_id)
                    # on caller-declared semantic clip_ids!
                    new_ids = {cid for cid in result["added_clips"] if cid not in explicit_ids}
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
                    "arrange_music",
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
                    requested_ids = list(dict.fromkeys(
                        ([args.clip_id] if args.clip_id else []) + (args.clip_ids or [])
                    ))
                    is_batch = args.clip_ids is not None
                    if not is_batch:
                        target_id = requested_ids[0]
                        target = next((item for item in clips if item[1].clip_id == target_id), None)
                        if target is None:
                            raise ValueError("The selected clip does not exist in this version.")
                        neighbors = [item for item in clips if item[0].track_id == target[0].track_id]
                        index = neighbors.index(target)
                        page = neighbors[max(0, index - 1) : index + 2]
                        scope = {
                            "target_clip_id": target_id,
                            "transform_animations": _transform_animations(target[1].animations),
                            "object_animations": _object_animations(target[1].animations, content.settings.timebase),
                            **({"program_source": target[1].object.source} if isinstance(target[1].object, ProgramObject) else {}),
                            **({"template_vars": dict(target[1].object.template_vars)} if isinstance(target[1].object, ProgramObject) and target[1].object.template_vars else {}),
                        }
                        profile = await _inspect_clip_audio(db, turn.project, content, target[1], args)
                        if profile is not None:
                            scope["audio_profile"] = profile
                        if getattr(args, "include_word_timings", False):
                            scope["word_timings"], _ = await _clip_word_ruler(db, turn.project, content, target[1])
                    else:
                        by_id = {c.clip_id: (tr, c) for tr, c in clips}
                        missing_ids = [cid for cid in requested_ids if cid not in by_id]
                        if missing_ids:
                            raise ValueError(f"Clip(s) not found in this version: {', '.join(missing_ids)}.")
                        page = [by_id[cid] for cid in requested_ids]
                        inspected_items = []
                        for cid in requested_ids:
                            tr, c = by_id[cid]
                            neighbors = [item for item in clips if item[0].track_id == tr.track_id]
                            idx = neighbors.index((tr, c))
                            item_detail: dict[str, Any] = {
                                "clip_id": cid,
                                "neighbor_clip_ids": [
                                    n[1].clip_id
                                    for n in neighbors[max(0, idx - 1) : idx + 2]
                                    if n[1].clip_id != cid
                                ],
                                "transform_animations": _transform_animations(c.animations),
                                "object_animations": _object_animations(c.animations, content.settings.timebase),
                                **({"program_source": c.object.source} if isinstance(c.object, ProgramObject) else {}),
                                **({"template_vars": dict(c.object.template_vars)} if isinstance(c.object, ProgramObject) and c.object.template_vars else {}),
                            }
                            profile = await _inspect_clip_audio(db, turn.project, content, c, args)
                            if profile is not None:
                                item_detail["audio_profile"] = profile
                            if getattr(args, "include_word_timings", False):
                                item_detail["word_timings"], _ = await _clip_word_ruler(db, turn.project, content, c)
                            inspected_items.append(item_detail)
                        scope = {
                            "target_clip_ids": requested_ids,
                            "inspected_clips": inspected_items,
                        }
                else:
                    page = clips[args.offset : args.offset + 24]
                    next_offset = args.offset + len(page)
                    sub = content.timeline.subtitles
                    scope = {
                        "settings": content.settings.model_dump(mode="json"),
                        "tracks": [t.model_dump(exclude={"clips"}) for t in content.timeline.tracks],
                        "fps": content.settings.fps.model_dump(),
                        **({"camera": {
                            "perspective": content.camera.perspective,
                            "animations": _object_animations(content.camera.animations, content.settings.timebase),
                        }} if content.camera else {}),
                        **({"subtitles": {
                            "render_mode": sub.render_mode,
                            "cue_count": len(sub.cues),
                            "range_seconds": [sub.cues[0].start_s, sub.cues[-1].end_s] if sub.cues else None,
                            "style": sub.style.model_dump(mode="json", exclude_none=True),
                            "sample_cues": [
                                {"cue_id": c.cue_id, "start_s": c.start_s, "end_s": c.end_s, "text": c.text}
                                for c in sub.cues[:4]
                            ],
                        }} if sub is not None else {}),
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
                raise ValueError("The timeline is empty. Insert audio, a visual, or a program before preview or export.")
            if name == "insert_sfx":
                from app.chat.editor_media import execute_generate_sfx

                await db.close()
                return await execute_generate_sfx(turn, args, composition, version)
            if name == "arrange_music":
                from app.models.tables import SourceSnapshot
                from app.tools.video.music_preparation import arrange_existing_music

                content = content_of(version, project_scenes=True)
                target_clip = None
                target_snap_meta: dict[str, Any] = {}
                resolved_music_id = UUID(args.music_id) if args.music_id else None
                if args.clip_id:
                    target_clip = next(
                        (c for t in content.timeline.tracks for c in t.clips if c.clip_id == args.clip_id),
                        None,
                    )
                    if target_clip is None or target_clip.object.kind != "audio":
                        raise ValueError(f"Audio clip {args.clip_id!r} was not found in the current version.")
                    if target_clip.source is not None:
                        snap = await db.get(SourceSnapshot, target_clip.source.snapshot_id)
                        target_snap_meta = (snap.meta or {}) if snap else {}
                        if resolved_music_id is None:
                            raw_mid = (
                                (target_snap_meta.get("music") or {}).get("music_id")
                                or (target_snap_meta.get("origin") or {}).get("music_id")
                            )
                            if raw_mid:
                                resolved_music_id = UUID(str(raw_mid))
                if resolved_music_id is None:
                    raise ValueError("Could not resolve a music_id from clip_id; pass music_id explicitly.")

                rate = content.settings.timebase
                orig_src_start = (
                    target_clip.source.source_range.start
                    if target_clip is not None
                    and target_clip.source is not None
                    and target_clip.source.source_range is not None
                    else 0
                )
                snap_origin = (
                    target_snap_meta.get("origin")
                    if isinstance(target_snap_meta.get("origin"), dict)
                    else {}
                )
                prior_arranged_offset_s = (
                    float(snap_origin["source_start_s"])
                    if snap_origin.get("kind") == "arranged_music"
                    and isinstance(snap_origin.get("source_start_s"), (int, float))
                    else 0.0
                )
                orig_src_start_s = prior_arranged_offset_s + (orig_src_start / SOURCE_TIMEBASE)

                effective_acts = list(args.acts or [])
                acts_derived_from_arc = False
                if not effective_acts:
                    from app.tools.music.stems import derive_default_music_acts

                    raw_plan_beats: list[dict[str, Any]] = []
                    cs = version.creative_state if isinstance(version.creative_state, dict) else {}
                    ledger_plans = ((cs.get("director_ledger") or {}).get("scene_material_plan") or [])
                    if isinstance(ledger_plans, list) and ledger_plans:
                        raw_plan_beats = [p for p in ledger_plans if isinstance(p, dict)]
                    if not raw_plan_beats:
                        cfacts = getattr(turn, "creative_facts", None)
                        if isinstance(cfacts, dict):
                            for k in ("approved", "pending"):
                                doc = (cfacts.get(k) or {}).get("document") if isinstance(cfacts.get(k), dict) else None
                                if isinstance(doc, dict) and isinstance(doc.get("arc_beats"), list) and doc["arc_beats"]:
                                    raw_plan_beats = [b for b in doc["arc_beats"] if isinstance(b, dict)]
                                    break
                    fallback_dur = (
                        (target_clip.range.end - target_clip.range.start) / rate
                        if target_clip is not None
                        else max((c.range.end for t in content.timeline.tracks for c in t.clips), default=0) / rate
                    )
                    effective_acts = derive_default_music_acts(raw_plan_beats, fallback_dur or None)
                    if not effective_acts:
                        raise ValueError(
                            "Pass acts=[...] or freeze a director ledger / approved arc_beats before auto-arranging stems."
                        )
                    acts_derived_from_arc = True

                arrange_source_start_s = 0.0
                arrange_target_duration_s: float | None = None
                if target_clip is not None:
                    clip_start_s = target_clip.range.start / rate
                    clip_dur_s = max(0.1, (target_clip.range.end - target_clip.range.start) / rate)
                    arrange_source_start_s = orig_src_start_s
                    arrange_target_duration_s = clip_dur_s
                    # When arranging a timeline clip_id, acts are unconditionally in timeline seconds;
                    # map cleanly into clip-local [0, clip_dur_s] with zero ambiguous heuristic.
                    local_acts = []
                    for act in effective_acts:
                        s0 = max(0.0, act.start_s - clip_start_s)
                        s1 = min(clip_dur_s, act.end_s - clip_start_s)
                        if s1 > s0 + 0.01:
                            local_acts.append(
                                act.model_copy(update={"start_s": round(s0, 4), "end_s": round(s1, 4)})
                            )
                    if local_acts:
                        effective_acts = local_acts

                arranged = await arrange_existing_music(
                    project=turn.project,
                    music_id=resolved_music_id,
                    acts=effective_acts,
                    mute_vocals=args.mute_vocals,
                    fade_out_seconds=args.fade_out_seconds,
                    title=args.title,
                    source_start_s=arrange_source_start_s,
                    target_duration_s=arrange_target_duration_s,
                )
                if acts_derived_from_arc:
                    arranged["acts_source"] = "derived_from_arc"
                    arranged["derived_acts"] = [a.model_dump(mode="json") for a in effective_acts]
                if target_clip is not None:
                    from app.editing.timing import output_ticks_to_source_ticks

                    new_snap = await db.get(
                        SourceSnapshot,
                        UUID(arranged["snapshot_id"]),
                        populate_existing=True,
                    )
                    if new_snap is None:
                        raise ValueError("Arranged audio snapshot was not found.")
                    arr_ops: list[Op] = []
                    if new_snap.id not in {b.snapshot_id for b in content.sources}:
                        arr_ops.append(BindSource(op="bind_source", snapshot_id=new_snap.id))
                    out_dur = target_clip.range.end - target_clip.range.start
                    used_src_end = min(
                        new_snap.duration_ticks,
                        output_ticks_to_source_ticks(out_dur, rate),
                    )
                    update_kwargs: dict[str, Any] = {
                        "source": ClipSource(
                            snapshot_id=new_snap.id,
                            snapshot_digest=new_snap.digest,
                            source_range=TimeRange(
                                start=0,
                                end=max(1, used_src_end),
                            ),
                        ),
                    }
                    if target_clip.object.loop:
                        update_kwargs["object"] = target_clip.object.model_copy(update={"loop": False})
                    arr_ops.append(
                        UpdateClip(
                            op="update_clip",
                            clip_id=target_clip.clip_id,
                            **update_kwargs,
                        )
                    )
                    _, saved, _ = await apply_composition_edits(
                        db,
                        owner_id=turn.project.user_id,
                        composition_id=composition.id,
                        base_version_id=version.id,
                        base_digest=version.content_digest,
                        ops=arr_ops,
                        commit=True,
                    )
                    new_base = {
                        "composition_id": str(composition.id),
                        "composition_version_id": str(saved.id),
                        "content_digest": saved.content_digest,
                    }
                    turn._video_base_ref = new_base
                    recent = getattr(turn, "_editor_recent", None) or {}
                    turn._editor_recent = {
                        "clips": {},
                        **recent,
                        "composition_id": str(composition.id),
                        "version_id": str(saved.id),
                        "applied": [
                            *recent.get("applied", [])[-11:],
                            {"tool": "arrange_music", "version": saved.version, "clip_id": target_clip.clip_id},
                        ],
                    }
                    turn._inspected_version = str(saved.id)
                    turn._video_presentation_pending = None
                    if pin := getattr(turn, "_editor_output_pin", None):
                        pin["version_id"] = str(saved.id)
                    if group := current_group_id():
                        ids = {target_clip.clip_id}
                        previous = getattr(turn, "_batch_commit", None)
                        if previous and previous[0] == group:
                            ids.update(previous[2])
                        turn._batch_commit = (group, new_base, ids)
                    arranged["replaced_clip_id"] = target_clip.clip_id
                    arranged["version"] = saved.version
                    arranged["composition_version_id"] = str(saved.id)
                    return ToolObservation(json.dumps(arranged, ensure_ascii=False), version_saved=True)
                return ToolObservation(json.dumps(arranged, ensure_ascii=False))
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
