"""Direct operations on the saved work selected in this Chat round."""

import json
import re
from fractions import Fraction
from typing import Annotated, Any, Generic, Literal, TypeVar
from uuid import UUID, uuid5

from pydantic import AliasChoices, StringConstraints, WithJsonSchema, BaseModel, ConfigDict, Field, RootModel, field_validator, model_validator
from sqlalchemy import func, select

from app.agents.tool_loop import ChatTool, ToolObservation, ToolPresentation
from app.agents.tool_progress import current_call_id, current_group_id
from app.chat.editor_create import CreateVideoArgs
from app.editing.revisions import music_clips_for_window
from app.editing.sources import snapshot_accessible_in_project
from app.editing.catalog import SoundRecipeId, SoundTuneArgs
from app.editing.color_grades import ColorGradePresetId
from app.editing.edits import apply_op_in_place, AddClip, AddTrack, BindSource, SetTransition, SplitClip, TemporalEdit, UpdateClip, UpdateScene
from app.editing.revisions import TextPosition
from app.editing.schemas import (
    Animation,
    AudioObject,
    BlendMode,
    Clip,
    ClipSource,
    LayoutBox,
    ShapeGeometry,
    ShapePatch,
    ShapeObject,
    TextTreatment,
    EditTarget,
    SpeechObject,
    TimeRange,
    Transition,
    TransitionKind,
    VideoObject,
    VoiceEmotion,
)
from app.editing.fonts import FontId
from app.editing.styles import BackdropStyle, StylePresetId, resolve_style_tokens
from app.editing.text_presets import TextBackgroundMode, TextStylePresetId, canonical_text_preset_id
from app.editing.store import (
    RequestMismatch,
    StaleBase,
    apply_composition_edits,
    content_of,
    get_video_version,
)
from app.editing.temporal import resolve_temporal_target, timeline_duration
from app.editing.timing import SOURCE_TIMEBASE, seconds_to_ticks, ticks_to_frames
from app.models.database import AsyncSessionLocal
from app.models.schemas import VideoRangeScrubTarget, canonical_json_hash
from app.tools.video.programs import SceneProgramArgs, audited_program
from app.models.tables import CompositionVersion, Message


class ExportVideoArgs(BaseModel):
    model_config = ConfigDict(extra="forbid")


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
        if getattr(self, "from_audio_clip_id", None):
            if self.audio_clip_id:
                raise ValueError("Derived captions use their recording's word times.")
            return self
        if (self.start_seconds is None) == (self.start_onset_index is None):
            raise ValueError("Choose exactly one of start_seconds and start_onset_index.")
        if isinstance(self, InsertAudioArgs):
            if self.end_onset_index is not None and self.duration_seconds is not None:
                raise ValueError("Choose end_onset_index or duration_seconds.")
        elif (self.end_seconds is None) == (self.end_onset_index is None):
            raise ValueError("Choose exactly one of end_seconds and end_onset_index.")
        return self


class InsertAudioArgs(OnsetWindow):
    model_config = ConfigDict(extra="forbid")
    source_id: UUID | None = Field(default=None, description="Owned fixed audio snapshot.")
    role: Literal["music"] | None = Field(default=None, exclude_if=lambda value: value is None,
        description="Use an uploaded audio snapshot as a music bed with looping, fades and dialogue ducking.")
    sfx_slug: str | None = Field(default=None, min_length=1, max_length=120, description="Permanent sample slug from search_sfx_library.")

    narration_alignment_id: UUID | None = Field(default=None, exclude_if=lambda value: value is None,
        description="Pin this fixed READY/ALIGNED word axis and place its recording on the global dialogue track.")
    captions: bool = Field(default=False, exclude_if=lambda value: not value,
        description="Add word-synced captions for this aligned dialogue placement.")

    @model_validator(mode="after")
    def one_audio_source(self):
        if (self.source_id is None) == (self.sfx_slug is None):
            raise ValueError("Specify exactly one source_id or sfx_slug")
        if self.narration_alignment_id and (not self.source_id or self.fade_in_seconds is not None or self.fade_out_seconds is not None):
            raise ValueError("Aligned dialogue requires a fixed source_id and does not support music insertion fades.")
        if self.role == "music" and (self.sfx_slug or self.narration_alignment_id):
            raise ValueError("A music bed requires an audio source without narration alignment.")
        if self.captions and not self.narration_alignment_id:
            raise ValueError("captions requires narration_alignment_id")
        return self

    start_seconds: float | None = Field(None, ge=0, allow_inf_nan=False, description="Start on the composition timeline.")
    source_start_seconds: float = Field(
        default=0.0,
        ge=0,
        allow_inf_nan=False,
        description="Offset inside the audio recording (seconds) to start playback from (e.g. jump directly to a BGM track's recommended groove/highlight section).",
    )
    duration_seconds: float | None = Field(default=None, gt=0, allow_inf_nan=False,
                                           description="With role=music the default covers the rest of the composition, looping as needed. Other roles default to the remaining recording.")
    gain_db: float = Field(default=0, ge=-60, le=12, description="Clip gain in decibels.")
    fade_in_seconds: float | None = Field(default=None, ge=0, le=10, description="Music entrance fade.")
    fade_out_seconds: float | None = Field(default=None, ge=0, le=10, description="Music ending fade.")


class NormalizedBoxArg(BaseModel):
    model_config = ConfigDict(extra="forbid")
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


class InsertShapeArgs(BaseModel):
    model_config = ConfigDict(extra="forbid")
    geometry: ShapeGeometry
    layout: LayoutBox
    start_seconds: float = Field(ge=0, allow_inf_nan=False)
    end_seconds: float = Field(gt=0, allow_inf_nan=False)
    layer: Literal["above_main", "below_captions", "top"] = "below_captions"


class EditShapeArgs(BaseModel):
    model_config = ConfigDict(extra="forbid")
    clip_id: str = Field(min_length=1, max_length=64)
    geometry: ShapePatch | None = Field(default=None, description="Supply changed geometry or paint fields. Pass null for rough or svg_icon to remove it.")
    layout: LayoutBox | None = None


class InsertVisualArgs(OnsetWindow):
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
                               description="Fraction of canvas width; preserves media proportions.")
    layout_preset: VisualLayoutPreset | None = Field(
        default=None,
        description="Layout preset: fullscreen, pip_top_right/left, pip_bottom_right/left, split_left/right/top/bottom, or custom.",
    )
    box: NormalizedBoxArg | None = Field(default=None, description="Normalized [0..1] box when layout_preset='custom'.")
    fit: Literal["cover", "contain"] | None = None
    crop: NormalizedBoxArg | None = Field(default=None, description="Optional normalized [0..1] source crop.")
    corner_radius: float | None = Field(default=None, ge=0.0, le=500.0, allow_inf_nan=False)
    border_color: str | None = Field(default=None, pattern=r"^#[0-9a-fA-F]{6}$")
    border_width: float | None = Field(default=None, ge=0.0, le=32.0, allow_inf_nan=False)
    shadow: Literal["none", "soft", "elevated"] | None = None
    blend_mode: BlendMode = "normal"
    flip_x: bool = False
    flip_y: bool = False
    opacity: float = Field(default=1.0, ge=0.0, le=1.0, allow_inf_nan=False)
    layer: Literal["above_main", "below_captions", "top"] = "below_captions"
    source_start_seconds: float | None = Field(default=None, ge=0.0, allow_inf_nan=False, description="Video source in-point in seconds. Defaults to zero with end_onset_index.")
    source_end_seconds: float | None = Field(default=None, gt=0.0, allow_inf_nan=False, description="Video source out-point in seconds. Omit when end_onset_index determines the source duration.")
    muted: bool = Field(default=True, description="For video overlays: mute embedded audio by default.")
    gain_db: float = Field(default=0.0, ge=-60.0, le=12.0, allow_inf_nan=False)
    playback_rate: float = Field(default=1.0, ge=0.25, le=4.0, allow_inf_nan=False)
    preserve_pitch: bool = True


class UpdateVisualArgs(BaseModel):
    model_config = ConfigDict(extra="forbid")
    clip_id: str = Field(min_length=1, max_length=64)
    layout_preset: VisualLayoutPreset | None = None
    box: NormalizedBoxArg | None = None
    fit: Literal["cover", "contain"] | None = None
    crop: NormalizedBoxArg | None = None
    clear_crop: bool = False
    corner_radius: float | None = Field(default=None, ge=0.0, le=500.0, allow_inf_nan=False)
    border_color: str | None = Field(default=None, pattern=r"^#[0-9a-fA-F]{6}$")
    border_width: float | None = Field(default=None, ge=0.0, le=32.0, allow_inf_nan=False)
    shadow: Literal["none", "soft", "elevated"] | None = None
    clear_frame: bool = False
    blend_mode: BlendMode | None = None
    flip_x: bool | None = None
    flip_y: bool | None = None
    opacity: float | None = Field(default=None, ge=0.0, le=1.0, allow_inf_nan=False)
    muted: bool | None = None
    gain_db: float | None = Field(default=None, ge=-60.0, le=12.0, allow_inf_nan=False)


class SetLayerOrderArgs(BaseModel):
    model_config = ConfigDict(extra="forbid")
    clip_id: str = Field(min_length=1, max_length=64)
    position: Literal["above", "below", "to_back", "below_captions"]
    reference_clip_id: str | None = Field(default=None, min_length=1, max_length=64)


class AnimateKeyframeArg(BaseModel):
    model_config = ConfigDict(extra="forbid")
    at_seconds: float = Field(ge=0.0, allow_inf_nan=False, description="Clip-local timestamp in seconds (0 = clip start).")
    value: float | tuple[float, float] = Field(description="Target value: [dx, dy] canvas px for transform.position, [x, y] normalized for mask.center/mask.size, scalar for all other properties.")
    easing: Literal["linear", "ease_in", "ease_out", "ease_in_out", "spring_soft", "hold"] | tuple[float, float, float, float] = "ease_out"


ObjectAnimatableProperty = Literal[
    "transform.position",
    "transform.scale",
    "transform.rotation",
    "opacity",
    "filter.blur",
    "filter.motion_blur",
    "filter.bloom",
    "color_grade.intensity",
    "color_grade.saturation",
    "mask.progress",
    "mask.center",
    "mask.size",
    "mask.feather",
    "audio.gain",
]


class AnimateObjectArgs(BaseModel):
    model_config = ConfigDict(extra="forbid")
    clip_id: str = Field(min_length=1, max_length=64)
    property: ObjectAnimatableProperty
    mode: Literal["replace", "upsert", "clear"] = "replace"
    keyframes: list[AnimateKeyframeArg] = Field(default_factory=list, max_length=64)


class SetMaskArgs(BaseModel):
    model_config = ConfigDict(extra="forbid")
    clip_id: str = Field(min_length=1, max_length=64)
    shape: Literal["rect", "circle", "ellipse", "pill", "linear_wipe", "polygon", "none"]
    center: tuple[float, float] | None = Field(default=None, description="Normalized [x, y] center (0.5, 0.5 = canvas center).")
    size: tuple[float, float] | None = Field(default=None, description="Normalized [w, h] mask size in [0.0, 2.0] (2.0 covers full canvas).")
    corner_radius: float | None = Field(default=None, ge=0.0, le=500.0, allow_inf_nan=False)
    angle_deg: float | None = Field(default=None, ge=-360.0, le=360.0, allow_inf_nan=False)
    progress: float | None = Field(default=None, ge=0.0, le=1.0, allow_inf_nan=False)
    feather_px: float | None = Field(default=None, ge=0.0, le=200.0, allow_inf_nan=False)
    invert: bool | None = None
    points: list[tuple[float, float]] | None = Field(default=None, min_length=3, max_length=32)
    wipe_in_seconds: float | None = Field(default=None, ge=0.0, le=10.0, allow_inf_nan=False, description="Auto-compile mask.progress 0->1 wipe-in keyframes.")
    wipe_out_seconds: float | None = Field(default=None, ge=0.0, le=10.0, allow_inf_nan=False, description="Auto-compile mask.progress 1->0 wipe-out keyframes.")


class SetClipSpeedArgs(BaseModel):
    model_config = ConfigDict(extra="forbid")
    clip_id: str = Field(min_length=1, max_length=64)
    playback_rate: float = Field(ge=0.25, le=4.0, allow_inf_nan=False, description="Speed multiplier [0.25..4.0]. 0.5 = half-speed slow motion, 2.0 = double speed.")
    preserve_pitch: bool | None = Field(default=None, description="Keep audio pitch unchanged when speeding/slowing (default true).")
    ripple: bool = Field(default=False, description="Shift downstream clips on the same track to close or open the duration delta.")


class SetColorGradeArgs(BaseModel):
    model_config = ConfigDict(extra="forbid")
    scope: Literal["composition", "clip"] = "composition"
    clip_id: str | None = Field(default=None, min_length=1, max_length=64)
    preset_id: ColorGradePresetId | None = Field(default=None, description="Optional Top 10 preset from search_color_grades.")
    intensity: float | None = Field(default=None, ge=0.0, le=1.0, allow_inf_nan=False)
    exposure: float | None = Field(default=None, ge=-1.0, le=1.0, allow_inf_nan=False)
    contrast: float | None = Field(default=None, ge=-1.0, le=1.0, allow_inf_nan=False)
    saturation: float | None = Field(default=None, ge=-1.0, le=1.0, allow_inf_nan=False)
    temperature: float | None = Field(default=None, ge=-1.0, le=1.0, allow_inf_nan=False)
    tint: float | None = Field(default=None, ge=-1.0, le=1.0, allow_inf_nan=False)
    vignette: float | None = Field(default=None, ge=0.0, le=1.0, allow_inf_nan=False)
    grain: float | None = Field(default=None, ge=0.0, le=1.0, allow_inf_nan=False)
    clear: bool = False


class InspectSourceFramesArgs(BaseModel):
    model_config = ConfigDict(extra="forbid")
    source_id: UUID = Field(description="Prepared video snapshot_id returned by prepare_video_materials.")
    timestamps_seconds: list[float] | None = Field(
        default=None,
        min_length=1,
        max_length=6,
        description="Optional specific timestamps in seconds (up to 6). Omit to sample 4–5 evenly spaced frames with normalized coordinate grid.",
    )


class VisualShot(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)
    subject: str = Field(min_length=1, max_length=650, description="Subject, action, setting and any spoken words.")
    style: str = Field(min_length=1, max_length=180, description="Apply the work's visual style to this shot.")
    framing: str = Field(min_length=1, max_length=180)
    lighting: str = Field(min_length=1, max_length=180)
    material: str = Field(min_length=1, max_length=180)
    camera: str = Field(min_length=1, max_length=260, description="Camera position, trajectory and end framing.")

    def constructed_prompt(self) -> str:
        return "\n".join((self.subject, self.style, self.framing, self.lighting, self.material, self.camera))


class ImageShot(VisualShot):
    svg: str | None = Field(default=None, min_length=1, max_length=20000)
    evidence_snapshot_id: UUID | None = Field(default=None, description="Verified project webpage for brand facts.")


class VideoShot(VisualShot):
    duration: Literal[5, 6] = 5
    first_frame_id: UUID | None = Field(default=None, description="Owned first-frame image snapshot.")
    last_frame_id: UUID | None = Field(default=None, description="Owned last-frame image snapshot.")
    generate_audio: bool = False
    ratio: Literal["16:9", "9:16", "1:1"] = "16:9"

    @model_validator(mode="after")
    def check_frames(self):
        if self.last_frame_id and not self.first_frame_id:
            raise ValueError("Select a first frame before the last frame.")
        return self


class ExtractSubjectArgs(BaseModel):
    model_config = ConfigDict(extra="forbid")
    source_id: UUID | None = Field(default=None, description="Fixed image or video snapshot.")
    clip_id: str | None = Field(default=None, min_length=1, max_length=128,
                                description="Visual clip whose full underlying source to extract.")

    @model_validator(mode="after")
    def one_source(self):
        if (self.source_id is None) == (self.clip_id is None):
            raise ValueError("Specify exactly one source_id or clip_id.")
        return self


class GenerateImageArgs(BaseModel):
    model_config = ConfigDict(extra="forbid")
    shots: list[ImageShot] = Field(min_length=1, max_length=4)


class GenerateVideoArgs(BaseModel):
    model_config = ConfigDict(extra="forbid")
    shots: list[VideoShot] = Field(min_length=1, max_length=4)


class GenerateVoiceArgs(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)
    text: str = Field(
        min_length=1,
        max_length=9000,
        description=(
            "Complete, natural, well-structured spoken script with full sentences and smooth transitions between ideas. "
            "Must read smoothly aloud on its own without visuals—never write telegraphic noun lists, comma-separated UI "
            "labels, or literal translations. Supports MiniMax pause tags like '<#0.3#>' and restrained '(breath)' tags."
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
    recipe_id: SoundRecipeId | None = Field(
        default=None,
        description="Recipe ID from search_sfx_library. Omit to inherit the recipe from base_clip_id.",
    )
    params: dict[str, float | int] | None = Field(
        default=None,
        description="Overrides declared by search_sfx_library, merged over recipe defaults or base_clip_id.",
    )
    base_clip_id: str | None = Field(
        default=None, min_length=1, max_length=64,
        description="Existing SFX clip_id whose recipe, params, and seed to inherit before applying params overrides.",
    )
    seed: int | None = Field(default=None, ge=0, le=0xFFFFFFFF)
    place_at_seconds: float | None = Field(
        default=None, ge=0, allow_inf_nan=False,
        description="Optional timeline start in seconds to place this synthesized SFX immediately onto the effect audio track when a composition exists.",
    )
    gain_db: float | None = Field(
        default=None, ge=-48.0, le=6.0, allow_inf_nan=False,
        description="Optional clip gain in dB when placing the SFX onto the timeline (defaults to -14.5 dB; prefer -17 to -13 dB under narration).",
    )

    sfx_id: str | None = Field(default=None, max_length=84, description="Permanent dsp_ ID from search_sfx_library.")
    tune: SoundTuneArgs | None = None
    target_duration_ms: int | None = Field(default=None, ge=40, le=12000,
        description="Target duration in milliseconds. Explicit tune.length_scale takes precedence.")
    align_peak_at_seconds: float | None = Field(default=None, ge=0, allow_inf_nan=False,
        description="Place the measured energy peak on this timeline time in seconds.")

    @model_validator(mode="after")
    def check_sound_selection(self):
        if self.sfx_id is not None:
            from app.editing.catalog import SOUND_RECIPE_CATALOG

            recipe = self.sfx_id.removeprefix("dsp_")
            if not self.sfx_id.startswith("dsp_") or recipe not in SOUND_RECIPE_CATALOG:
                raise ValueError("Select a DSP recipe from search_sfx_library. Place recordings with insert_audio.")
            if self.recipe_id and self.recipe_id != recipe:
                raise ValueError("sfx_id and recipe_id must select the same recipe.")
            self.recipe_id = recipe
        if self.recipe_id is None and self.base_clip_id is None:
            raise ValueError("Specify a sound recipe_id, sfx_id or a base_clip_id to revise.")
        if self.align_peak_at_seconds is not None and self.place_at_seconds is not None:
            raise ValueError("Choose one placement anchor.")
        return self


class AudioDuckWindowArgs(BaseModel):
    model_config = ConfigDict(extra="forbid")
    start_seconds: float = Field(ge=0, allow_inf_nan=False, description="Duck start in composition timeline seconds.")
    end_seconds: float = Field(gt=0, allow_inf_nan=False, description="Duck end in composition timeline seconds.")
    duck_db: float = Field(default=-6.0, ge=-24.0, le=0.0, allow_inf_nan=False, description="Relative attenuation in dB during this window.")
    ramp_seconds: float = Field(default=0.25, ge=0.05, le=1.5, allow_inf_nan=False, description="Smooth ramp-in/out duration.")

    @model_validator(mode="after")
    def check_window(self):
        if self.end_seconds <= self.start_seconds:
            raise ValueError("duck window end_seconds must exceed start_seconds.")
        return self


class EditAudioClipArgs(BaseModel):
    model_config = ConfigDict(extra="forbid")
    clip_id: str = Field(min_length=1, max_length=64)
    gain_db: float | None = Field(
        default=None, ge=-60, le=12, allow_inf_nan=False,
        description="Updated base clip gain in decibels for this single clip.",
    )
    source_id: UUID | None = Field(
        default=None,
        description="Replacement fixed audio snapshot ID for this clip only; preserves object_id and other instances.",
    )
    fade_in_seconds: float | None = Field(
        default=None, ge=0.0, le=10.0, allow_inf_nan=False,
        description="Smooth audio fade-in duration from clip start (0 removes fade-in).",
    )
    fade_out_seconds: float | None = Field(
        default=None, ge=0.0, le=10.0, allow_inf_nan=False,
        description="Smooth audio fade-out duration into clip end (0 removes fade-out).",
    )
    duck_windows: list[AudioDuckWindowArgs] | None = Field(
        default=None, max_length=16,
        description="Optional timeline-second attenuation windows (e.g. duck BGM cleanly under voice segments).",
    )

    @model_validator(mode="after")
    def check_change(self):
        if (
            self.gain_db is None
            and self.source_id is None
            and self.fade_in_seconds is None
            and self.fade_out_seconds is None
            and self.duck_windows is None
        ):
            raise ValueError("Provide gain_db, source_id, fade_in_seconds, fade_out_seconds, or duck_windows.")
        return self


class TransitionPatch(BaseModel):
    model_config = ConfigDict(extra="forbid")
    from_clip_id: str = Field(min_length=1, max_length=64, description="Outgoing clip_id on the visual track.")
    to_clip_id: str = Field(min_length=1, max_length=64, description="Adjacent incoming clip_id on the same visual track.")
    kind: TransitionKind = Field(
        default="crossfade",
        description="Transition style: 'crossfade', 'whip_pan', 'wipe_reveal', 'zoom_through', or 'iris_focus'.",
    )
    duration_seconds: float = Field(
        default=0.4, ge=0.1, le=2.0, allow_inf_nan=False,
        description="Centered transition overlap duration in seconds (typically 0.35-0.5s).",
    )


class SetTransitionArgs(BaseModel):
    model_config = ConfigDict(extra="forbid")
    from_clip_id: str | None = Field(default=None, min_length=1, max_length=64, description="Outgoing clip_id for a single transition.")
    to_clip_id: str | None = Field(default=None, min_length=1, max_length=64, description="Adjacent incoming clip_id for a single transition.")
    kind: TransitionKind = Field(
        default="crossfade",
        description="Transition style: 'crossfade', 'whip_pan', 'wipe_reveal', 'zoom_through', or 'iris_focus'.",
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


class PreviewRangeArgs(BaseModel):
    model_config = ConfigDict(extra="forbid")
    kind: Literal["range"] = "range"
    start_seconds: float | None = Field(default=None, ge=0, allow_inf_nan=False, description="Inclusive start time (seconds) for a single preview window.")
    end_seconds: float | None = Field(default=None, gt=0, allow_inf_nan=False, description="Exclusive end time (seconds) for a single preview window (up to 12s).")
    ranges: list[VideoRangeScrubTarget] | None = Field(
        default=None,
        min_length=1,
        max_length=4,
        description="Optional batch of 1-4 preview windows (each up to 12s) to render and inspect in a single call instead of serial preview_range calls.",
    )

    @model_validator(mode="after")
    def _validate_windows(self):
        if self.ranges:
            return self
        if self.start_seconds is None or self.end_seconds is None:
            raise ValueError("Provide either (start_seconds and end_seconds) or a non-empty ranges list.")
        if not 0 < self.end_seconds - self.start_seconds <= 12:
            raise ValueError("Choose a positive preview window of up to 12 seconds.")
        return self


class SetCompositionStyleArgs(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)
    preset_id: StylePresetId = Field(
        description="First-class orthogonal visual style preset: institutional_dark, swiss_paper, vox_editorial, or kinetic_anime."
    )
    accent_color: str | None = Field(
        default=None,
        pattern=r"^#[0-9a-fA-F]{6}$",
        description="Optional hex accent color override (contrast-checked automatically against canvas/surface).",
    )
    canvas_bg: str | None = Field(
        default=None,
        pattern=r"^#[0-9a-fA-F]{6}$",
        description="Optional hex brand canvas background color override (e.g. from website CSS css_facts.canvas_bg); light/dark theme and ink contrast adapt automatically.",
    )
    backdrop_style: BackdropStyle | None = Field(
        default=None,
        description="Optional backdrop texture override (ambient_mesh, architectural_grid, editorial_paper, kinetic_diagonal, clean).",
    )
    theme: Literal["dark", "light"] | None = Field(
        default=None,
        description="Optional light/dark polarity override on top of the preset.",
    )
    update_captions: bool = Field(
        default=True,
        description="When true (default), update derived captions to match the style's caption tokens while preserving independent user-edited captions and non-caption text.",
    )
    update_transitions: bool = Field(
        default=False,
        description="When true, also switch existing adjacent scene transitions to the preset's default_transition. Defaults to false.",
    )


class InsertTextArgs(OnsetWindow, TextTreatment):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)
    text: Annotated[str, StringConstraints(strip_whitespace=False)] | None = Field(
        default=None, min_length=1, max_length=600,
        description="Direct text content (supports '\\n' for single-clip bilingual subtitles). Mutually exclusive with from_audio_clip_id.",
    )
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
    role: Literal["title", "caption"] = Field(
        default="title",
        description="Visual track role in direct text mode ('title' or 'caption'). Always 'caption' in from_audio_clip_id mode.",
    )
    position: TextPosition | None = Field(
        default=None,
        description="Safe-area placement ('bottom', 'top', 'center', 'bottom_left', 'top_left', 'bottom_right', 'top_right'). Defaults to 'bottom' for captions, 'bottom_left' for lower_third_tag, 'center' for titles.",
    )
    preset_id: Annotated[TextStylePresetId, WithJsonSchema({"type": "string"})] | None = Field(
        default=None,
        description="Text style ID selected with search_text_presets (Top 10 styles).",
    )
    font_id: FontId | None = Field(
        default=None,
        description="Optional independent font family ID (Top 10 curated fonts: noto-sans-sc, noto-serif-sc, lxgw-wenkai, smiley-sans, inter, montserrat, bebas-neue, oswald, playfair-display, jetbrains-mono).",
    )

    @field_validator("preset_id", mode="before")
    @classmethod
    def _normalize_preset_id(cls, value: Any) -> Any:
        if isinstance(value, str):
            return canonical_text_preset_id(value)
        return value
    font_size: int | None = Field(default=None, gt=0, le=400, description="Optional font size in canvas pixels.")
    color: str | None = Field(default=None, pattern=r"^#[0-9a-fA-F]{6}$", description="Optional text fill hex color override.")
    highlight_color: str | None = Field(
        default=None, pattern=r"^#[0-9a-fA-F]{6}$",
        description="Optional active-word highlight hex color for karaoke_focus (defaults to style accent or #FACC15).",
    )
    background: str | None = Field(default=None, pattern=r"^#[0-9a-fA-F]{6}$", description="Optional pill/chip background hex color.")
    background_mode: TextBackgroundMode | None = Field(default=None, description="Backplate shape. Use line for individual caption lines or tape, slant or brush for a cut edge.")
    background_opacity: float | None = Field(default=None, ge=0.0, le=1.0, description="Optional background opacity in [0, 1].")
    align: Literal["left", "center", "right"] | None = Field(default=None, description="Optional horizontal text alignment.")
    secondary_line_scale: float | None = Field(
        default=None, ge=0.4, le=1.0,
        description="Optional scale factor for line 2+ in single-clip bilingual subtitles (e.g. 0.72).",
    )

    @model_validator(mode="after")
    def _validate_mode(self):
        has_text = self.text is not None
        has_audio = self.from_audio_clip_id is not None
        if self.spans and (not has_text or "".join(span.text for span in self.spans) != self.text):
            raise ValueError("Spans require direct text and must reproduce it exactly.")
        if has_text == has_audio:
            raise ValueError("Provide either direct text (with start_seconds/end_seconds) or from_audio_clip_id, not both.")
        if has_text:
            if self.end_seconds is not None and self.start_seconds is not None and self.end_seconds <= self.start_seconds:
                raise ValueError("end_seconds must exceed start_seconds.")
        else:
            if self.start_seconds is not None or self.end_seconds is not None:
                raise ValueError("from_audio_clip_id mode derives cue timings automatically; omit start_seconds/end_seconds.")
        return self


class EditTextArgs(TextTreatment):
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
        description="Optional updated text content (scope='clip' only; supports '\\n' for bilingual subtitles). Automatically rebuilds karaoke word animations if active.",
    )
    keep_derived: bool = Field(
        default=False,
        description="When editing text on a derived caption, set false (default) to promote it to independent (protecting manual edits), or true to keep it derived (e.g. appending a bilingual translation line that still follows style switches).",
    )
    preset_id: Annotated[TextStylePresetId, WithJsonSchema({"type": "string"})] | None = Field(
        default=None,
        description="Text style ID selected with search_text_presets (Top 10 styles).",
    )
    font_id: FontId | None = Field(
        default=None,
        description="Optional independent font family ID (Top 10 curated fonts: noto-sans-sc, noto-serif-sc, lxgw-wenkai, smiley-sans, inter, montserrat, bebas-neue, oswald, playfair-display, jetbrains-mono).",
    )

    @field_validator("preset_id", mode="before")
    @classmethod
    def _normalize_preset_id(cls, value: Any) -> Any:
        if isinstance(value, str):
            return canonical_text_preset_id(value)
        return value
    color: str | None = Field(
        default=None, pattern=r"^#[0-9a-fA-F]{6}$",
        description="Optional text fill hex color override.",
    )
    highlight_color: str | None = Field(
        default=None, pattern=r"^#[0-9a-fA-F]{6}$",
        description="Optional active-word highlight hex color for karaoke_focus (defaults to current style accent or #FACC15).",
    )
    font_size: int | None = Field(
        default=None, gt=0, le=400,
        description="Optional font size override in canvas pixels.",
    )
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
        description="Backplate shape: box, pill, line, tape, slant or brush.",
    )
    background_opacity: float | None = Field(
        default=None, ge=0.0, le=1.0,
        description="Optional background opacity in [0, 1].",
    )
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

    @model_validator(mode="after")
    def _validate_edit(self):
        if self.spans and self.scope != "clip":
            raise ValueError("Spans require one target clip.")
        if self.text is not None and self.scope != "clip":
            raise ValueError("Editing text content requires scope='clip'.")
        if self.clear_background and self.background is not None:
            raise ValueError("Provide either background or clear_background=True, not both.")
        return self


class InspectTimelineArgs(BaseModel):
    model_config = ConfigDict(extra="forbid")
    offset: int = Field(default=0, ge=0, description="First clip index, starting at zero.")


class ClipArgs(BaseModel):
    model_config = ConfigDict(extra="forbid")
    clip_id: str = Field(min_length=1, max_length=64)


class InspectClipArgs(ClipArgs):
    clip_id: str = Field(min_length=1, max_length=72)
    audio_start_s: float | None = Field(default=None, ge=0, allow_inf_nan=False,
        description="Optional inclusive source-second start for measured audio events inside this clip.")
    audio_end_s: float | None = Field(default=None, gt=0, allow_inf_nan=False,
        description="Optional exclusive source-second end for measured audio events inside this clip.")
    include_word_timings: bool = Field(default=False,
        description="Read absolute composition seconds for every audible ASR or aligned narration word, gaps and speaking intervals.")


class ExtendStillArgs(ClipArgs):
    seconds: float = Field(gt=0, allow_inf_nan=False, description="Additional seconds of the final still.")


class BindClipSourceArgs(ClipArgs):
    source_id: UUID = Field(description="Fixed project snapshot to bind to this pending media clip.")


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


class ObjectArgs(BaseModel):
    model_config = ConfigDict(extra="forbid")
    id: str = Field(
        min_length=1, max_length=64, description="Visual object_id returned by inspection."
    )


class TranslateArgs(ObjectArgs):
    x: float = Field(
        allow_inf_nan=False,
        description="Absolute offset of the layout box in canvas pixels, positive right. 0 restores its layout x.",
    )
    y: float = Field(
        allow_inf_nan=False,
        description="Absolute offset of the layout box in canvas pixels, positive down. 0 restores its layout y.",
    )


class ScaleArgs(ObjectArgs):
    value: float = Field(
        gt=0,
        allow_inf_nan=False,
        description="Absolute scale relative to layout size, 1 = original. Preserve origin and position.",
    )


KeyframeNumber = Annotated[float, Field(strict=True, allow_inf_nan=False)]


class SetKeyframeArgs(ClipArgs):
    animation_id: str = Field(min_length=1, max_length=64)
    at: int = Field(ge=0, strict=True, description="Existing clip-local tick from inspect_clip.")
    value: KeyframeNumber | tuple[KeyframeNumber, KeyframeNumber] = Field(
        description="Absolute scale multiplier or animated [x, y] offset added to the static transform. "
                    "In canvas pixels, positive x moves the object right and positive y moves it down."
    )


_MILESTONE_SPEECH_EDITOR_TOOLS = frozenset({"export_video"})


EditItem = TypeVar("EditItem", bound=BaseModel)
MAX_TRACK_EDIT_ITEMS = 64


class TrackEditItems(BaseModel, Generic[EditItem]):
    model_config = ConfigDict(extra="forbid")
    items: list[EditItem] = Field(min_length=1, max_length=MAX_TRACK_EDIT_ITEMS,
        description="Edits in one call, committed atomically when placed on the timeline.")


class TrackEdit(RootModel[EditItem | TrackEditItems[EditItem]], Generic[EditItem]):
    model_config = ConfigDict(json_schema_extra={"type": "object"})


def _editor_tool(name, description, args, key, *, receipt_kind=None):
    if issubclass(args, TrackEdit):
        description += f" Supply one edit or an items array (1–{MAX_TRACK_EDIT_ITEMS}) for one atomic version. Inspect the saved timeline for individual clip handles."
    return ChatTool(
        name,
        description,
        args,
        terminal=False,
        batchable=True,
        quiet_interim=name not in _MILESTONE_SPEECH_EDITOR_TOOLS,
        independent_media=name in {"extract_subject", "generate_voice", "generate_video", "generate_image"},
        snapshot_read=name in {"inspect_timeline", "inspect_clip"},
        presentation=ToolPresentation(
            kind="read",
            active_key="chat.activity." + key,
            done_key="chat.activity." + key + "Done",
            receipt_kind=receipt_kind,
        ),
    )


EDITOR_TOOLS = (
    _editor_tool(
        "create_video",
        "Create the first editable draft. In shots, arrange fixed media and editable titles in playback order. Any shot may be silent. Add one aligned dialogue track across shots with insert_audio.",
        CreateVideoArgs, "createVideo",
    ),
    _editor_tool(
        "extend_still", "Extend the closing static image, shape or title by additional seconds. Other tracks retain their duration.",
        ExtendStillArgs, "extendStill",
    ),
    _editor_tool(
        "export_video", "Export the selected, previewed version as a formal 1080p MP4 and automatically deliver it directly to Chat.",
        ExportVideoArgs, "exportVideo",
    ),
    _editor_tool("bind_clip_source", "Bind a verified aligned recording to its pending speech clip. Inspect the saved version before export.",
                 BindClipSourceArgs, "bindClipSource"),
    _editor_tool("insert_scene_program", "Add a transparent motion graphics layer to a scene with footage or an editable title and no program. Inspect its scene_id and frame clock first.",
                 SceneProgramArgs, "insertSceneProgram"),
    _editor_tool("update_scene_program", "Replace the complete drawing on an existing scene program. Read its source with inspect_clip using the program clip_id.",
                 SceneProgramArgs, "updateSceneProgram"),
    _editor_tool("insert_shape", "Place a vector annotation or Lucide sticker in a canvas-pixel box. Set rough for seeded hand drawing. Path coordinates are local pixels.",
                 TrackEdit[InsertShapeArgs], "insertShape"),
    _editor_tool("edit_shape", "Patch a shape or sticker in place. Omitted geometry, paint and layout are preserved.",
                 EditShapeArgs, "editShape"),
    _editor_tool(
        "insert_visual",
        "Place a fixed project image OR video snapshot above existing footage for a timeline window (supports PiP presets, split-screen, custom normalized box, source crop, rounded corners/border/shadow, blend_mode, mirror flip, video source window and playback_rate). Use the returned clip_id for later update_visual, animate_object, or set_mask refinements.",
        TrackEdit[InsertVisualArgs], "insertVisual",
    ),
    _editor_tool(
        "update_visual",
        "Patch appearance on one existing visual clip in place (layout_preset/box, crop, corner_radius, border, shadow, blend_mode, flip_x/flip_y, opacity, fit, or video muted/gain_db) without touching untouched fields, keyframes, or clip_id.",
        TrackEdit[UpdateVisualArgs], "updateVisual",
    ),
    _editor_tool(
        "set_layer_order",
        "Move a visual clip's stacking layer ('above'/'below' a reference_clip_id, 'to_back', or 'below_captions'), splitting its track automatically when needed while protecting subtitles.",
        TrackEdit[SetLayerOrderArgs], "setLayerOrder",
    ),
    _editor_tool(
        "animate_object",
        "Create, update, or clear clip-local second-based keyframes on any visual/audio property (transform.position relative offset px, transform.scale/rotation absolute, opacity, filter.blur/motion_blur/bloom, color_grade.intensity/saturation, mask.progress/center/size/feather, audio.gain) with easing presets or cubic-bezier curves. Preserves other animated properties on the clip.",
        TrackEdit[AnimateObjectArgs], "animateObject",
    ),
    _editor_tool(
        "set_mask",
        "Apply or clear a declarative geometric mask (rect, circle, ellipse, pill, linear_wipe, polygon, or none) with normalized center/size, feather_px, angle_deg, invert, and optional wipe_in_seconds/wipe_out_seconds compiled into standard mask.progress keyframes.",
        TrackEdit[SetMaskArgs], "setMask",
    ),
    _editor_tool(
        "set_clip_speed",
        "Change a clip's playback_rate (0.25x slow-motion to 4.0x fast-forward) with preserve_pitch (default true) and optional ripple shift. Works uniformly across video, audio, text, image and shape clips while scaling clip keyframes.",
        SetClipSpeedArgs, "setClipSpeed",
    ),
    _editor_tool(
        "set_color_grade",
        "Apply, fine-tune, or clear parameterized film/cinematic color grading across the whole composition (scope='composition') or a single video/image clip (scope='clip'). Pass preset_id from search_color_grades and/or individual parameter tweaks (intensity, exposure, contrast, saturation, temperature, tint, vignette, grain) without overwriting untouched fields.",
        SetColorGradeArgs, "setColorGrade",
    ),
    _editor_tool(
        "inspect_source_frames",
        "Sample up to 6 real frames with a normalized (0.25 / 0.5 / 0.75) coordinate grid from an uploaded project video asset or prepared video snapshot so you can inspect framing, subject centers (e.g. circular match-cut alignment), and bad takes before cutting.",
        InspectSourceFramesArgs, "inspectSourceFrames",
    ),
    _editor_tool(
        "insert_audio", "Place fixed audio on the current timeline at original speed. Use narration_alignment_id for cross-scene dialogue, optionally with synced captions.",
        TrackEdit[InsertAudioArgs], "insertAudio",
    ),
    _editor_tool(
        "edit_audio_clip",
        "Update absolute gain_db (e.g. -24 to -26 dB for BGM under narration, -17 to -13 dB for SFX accents), replace source_id, and/or set smooth fade_in_seconds, fade_out_seconds, or duck_windows (compiled to audio.gain keyframes) on one existing audio clip only, preserving object_id and all other clips. "
        "For relative gain requests (e.g. '-3 dB'), compute once from the pre-turn clip gain_db and check already_saved_this_turn so the delta is never applied twice.",
        EditAudioClipArgs, "editAudioClip",
    ),
    _editor_tool(
        "generate_sfx",
        "Synthesize a deterministic stereo sound effect using the recipe and parameters returned by search_sfx_library. "
        "When a composition already exists, pass either place_at_seconds for onset or align_peak_at_seconds for a cut (and optional gain_db) to synthesize and place onto the effect track in one atomic step. "
        "Use target_duration_ms to fit a shot or tune to transpose, shape the envelope, and adjust the room. Pass base_clip_id to revise an existing SFX clip while inheriting its recipe and seed. Returns acoustic metrics (duration_ms, peak_offset_ms, spectral_centroid_hz, peak_dbfs); align peak_offset_ms with visual sync cues (typical peak ~-2 dBFS; place at -14 to -10 dB under narration).",
        TrackEdit[GenerateSfxArgs], "generateSfx",
    ),
    _editor_tool(
        "set_composition_style",
        "Atomically apply a first-class orthogonal visual style preset (institutional_dark, swiss_paper, vox_editorial, kinetic_anime) across the entire composition — updating canvas background, derived captions (never touching independent captions or non-caption text), and optional transitions while leaving all audio tracks untouched.",
        SetCompositionStyleArgs, "setCompositionStyle",
    ),
    _editor_tool(
        "insert_text",
        "Insert timed native text or derive captions from aligned audio. Direct spans must concatenate to text. Combine strokes (outer to inner, widths in pixels per band), shadows, gradient, background, SVG path and staggered motion.",
        TrackEdit[InsertTextArgs], "insertText",
    ),
    _editor_tool(
        "edit_text",
        "Edit native text or styling atomically. Spans and copy target a single clip. Omit treatment fields to keep them, pass null to clear. all_derived_captions preserves independent captions.",
        TrackEdit[EditTextArgs], "editText",
    ),
    _editor_tool(
        "set_transition",
        "Add or update a centered transition ('crossfade', 'whip_pan', 'wipe_reveal', 'zoom_through', or 'iris_focus') between two adjacent full-canvas opaque clips on the same visual track.",
        SetTransitionArgs, "setTransition",
    ),
    _editor_tool(
        "extract_subject",
        "Extract people from a full fixed portrait image or video locally for zero credits. "
        "Returns a transparent, silent library source (asset_id, snapshot_id, digest, dimensions). "
        "Use insert_visual to place it. A clip selects its original source before edits.",
        ExtractSubjectArgs, "extractSubject",
    ),
    _editor_tool(
        "generate_image", "Compose and quote up to four stills for approval. Saves reusable image assets and fixed sources.",
        GenerateImageArgs, "visualAssets",
    ),
    _editor_tool("generate_video", "Compose and quote up to four 5–6 second H3 shots with optional first and last frames. Returns reusable library sources.", GenerateVideoArgs, "generateVideo"),
    _editor_tool(
        "generate_voice",
        "Record one standalone narration clip using a permanent library voice_id (from search_voices/design_voice). Use one continuous recording for cross-scene speech, or synthesize individual spoken shots with create_video.",
        GenerateVoiceArgs,
        "recordVoice",
    ),
    _editor_tool(
        "design_voice",
        "Design a new custom MiniMax voiceprint via /voice_design and persist it permanently into the user's voices library with reference audio backup. Call search_voices first and reuse an existing voice whenever suitable.",
        DesignVoiceArgs,
        "recordVoice",
    ),
    _editor_tool(
        "inspect_timeline",
        "Read scenes with stable scene IDs and time windows, clips in timeline order, their tracks, scene numbers, source windows and spatial object IDs.",
        InspectTimelineArgs,
        "inspectClips",
    ),
    _editor_tool(
        "inspect_clip",
        "Inspect one clip, its layout, transform, whole-object scale and position keyframes (clip-local ticks) and same-track neighbors on the current version. Bound audio/video clips include measured onsets and quiet intervals in source seconds.",
        InspectClipArgs,
        "inspectClip",
    ),
    _editor_tool(
        "remove_clip",
        "Remove clips or whole scenes in one version. Use scene_ids for complete acts and ripple='forward' "
        "to close the gaps. Other clips keep their positions by default. Preview first when asked.",
        TemporalTargetArgs, "removeClip",
    ),
    _editor_tool(
        "split_clip",
        "Split a clip and its linked media at a clip-local second. Save one version.",
        TrackEdit[SplitClipArgs],
        "splitClip",
    ),
    _editor_tool(
        "trim_clip",
        "Keep a subrange measured from this clip's start. Crop linked fixed sources at 1x. Use ripple='forward' to shift following clips. Reject broken transitions or loss of a linked member.",
        TrimClipArgs,
        "trimClip",
    ),
    _editor_tool(
        "move_clip",
        "Move a clip, complete scene, or selection to start_seconds as one unit. Preserve relative timing, linked media and valid cuts. Use ripple='forward' to shift downstream content.",
        MoveClipArgs,
        "moveClip",
    ),
    _editor_tool(
        "set_keyframe",
        "Change the value of one existing whole-object scale or position keyframe on the inspected clip. "
        "Inspect its animation ID and local tick first. Preview the affected motion before and after adjusting it.",
        SetKeyframeArgs, "setKeyframe",
    ),
    _editor_tool(
        "translate",
        "Set one visual object's static offset relative to its layout box. Preserve other objects and time. Reject an animated position.",
        TranslateArgs,
        "translate",
    ),
    _editor_tool(
        "scale",
        "Set one visual object's static scale around its existing origin. Preserve other objects, including subtitles. Reject animated scale.",
        ScaleArgs,
        "scale",
    ),
    _editor_tool(
        "preview_range",
        "Play the current draft across all tracks and publish the selected window(s) in Chat with sampled visual frames plus audio_windows and masking_warnings. Pass either (start_seconds, end_seconds) for one window or ranges=[...] (up to 4 windows, each <= 12s) to show several excerpts together. The final reply presents the windows from the last successful preview call on the saved version.",
        PreviewRangeArgs,
        "previewRange",
    ),
)
EDITOR_NAMES = frozenset(tool.name for tool in EDITOR_TOOLS)
WRITE_TOOLS = {
    t.name: t
    for t in EDITOR_TOOLS
    if t.name == "remove_clip" or (issubclass(t.params_model, TrackEdit) and t.name != "generate_sfx") or t.params_model in (
        TrimClipArgs, MoveClipArgs, TranslateArgs, ScaleArgs, SetKeyframeArgs,
        SceneProgramArgs, InsertShapeArgs, EditShapeArgs, UpdateVisualArgs, SetLayerOrderArgs,
        SetClipSpeedArgs, SetColorGradeArgs,
        EditAudioClipArgs,
        SetCompositionStyleArgs, EditTextArgs, SetTransitionArgs, ExtendStillArgs, BindClipSourceArgs,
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
    if "audio_profile" not in meta:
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
        **audio_profile_summary(meta["audio_profile"], start, end, limit=MAX_TRACK_EDIT_ITEMS),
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


async def _resolve_aligned_caption_cues(db, project, content, audio_clip) -> list[dict[str, Any]]:
    from app.editing.narration_audio import aligned_caption_cues

    ruler, row = await _clip_word_ruler(db, project, content, audio_clip)
    return aligned_caption_cues(audio_clip, ruler, timebase=content.settings.timebase, alignment=row)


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
        text_fields = {
            "text": obj.text[:400],
            "treatment": obj.model_dump(mode="json", include=set(TextTreatment.model_fields), exclude_none=True),
            "style": {
                "font_size": obj.style.font_size,
                "color": obj.style.color,
                "weight": obj.style.weight,
                "align": obj.style.align,
                "background": obj.style.background,
                "background_mode": obj.style.background_mode,
                "background_opacity": obj.style.background_opacity,
                "secondary_line_scale": obj.style.secondary_line_scale,
                "has_stroke": obj.style.stroke is not None and obj.style.stroke.width > 0,
                "has_shadow": obj.style.shadow is not None,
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
        "start_seconds": clip.range.start / rate,
        "end_seconds": clip.range.end / rate,
        "source": clip.source.model_dump(mode="json") if clip.source else None,
        "layout": obj.layout.model_dump() if getattr(obj, "layout", None) else None,
        "transform": transform.model_dump() if transform else None,
        **({"fit": obj.fit} if hasattr(obj, "fit") else {}),
        **({"playback_rate": clip.playback_rate, **({"preserve_pitch": clip.preserve_pitch} if not clip.preserve_pitch else {})} if clip.playback_rate != 1.0 else {}),
        **({"crop": obj.crop.model_dump(mode="json")} if getattr(obj, "crop", None) is not None else {}),
        **({"frame": obj.frame.model_dump(mode="json")} if getattr(obj, "frame", None) is not None else {}),
        **({"mask": obj.mask.model_dump(mode="json")} if getattr(obj, "mask", None) is not None else {}),
        **({"color_grade": obj.color_grade.model_dump(mode="json")} if getattr(obj, "color_grade", None) is not None else {}),
        **({"blend_mode": obj.blend_mode} if getattr(obj, "blend_mode", "normal") != "normal" else {}),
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
        **({"geometry": obj.model_dump(mode="json", include=set(ShapeGeometry.model_fields))} if isinstance(obj, ShapeObject) else {}),
        **({"text": obj.text, "language": obj.language, "voice_id": obj.voice_id,
            "alignment_id": str(obj.alignment.alignment_id) if obj.alignment else None}
           if obj.kind == "speech" else {}),
    }


class _IdempotentNoOpEdit(Exception):
    """Raised when an edit request already matches the current clip state."""


async def _track_insert_source(db, project, args, sources):
    """Pin a repeated asset or library sample only once during this call."""
    from app.models.tables import SourceSnapshot

    is_visual = isinstance(args, InsertVisualArgs)
    reference = args.asset_id if is_visual else args.sfx_slug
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
    else:
        from app.tools.video.library_sfx import freeze_library_sfx
        source = (await freeze_library_sfx(db, project, args.sfx_slug) if args.sfx_slug
                  else await db.get(SourceSnapshot, args.source_id))
        if not snapshot_accessible_in_project(source, owner_id=project.user_id, project_id=project.id) or source.kind != "audio" or not source.duration_ticks:
            raise ValueError("Select a fixed audio source from the current project.")
    sources[key] = source
    return source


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
            args.blend_mode != "normal",
            args.flip_x,
            args.flip_y,
            args.opacity != 1.0,
            args.layer != "below_captions",
            args.source_start_seconds is not None,
            args.source_end_seconds is not None,
        ])
        if not has_advanced:
            start = _ticks(args.start_seconds, rate)
            end = _ticks(args.end_seconds, rate)
            if not start < end <= timeline_duration(content):
                raise ValueError("The visual window must fit inside the composition.")
            scene = next((s for s in content.scenes if s.range.start <= start and end <= s.range.end), None)
            fact = {"kind": source.kind, "digest": source.digest, "meta": source.meta or {}}
            margin = min(content.settings.height * 0.04, content.settings.width * (1 - args.width_ratio) / 2)
            ops = fixed_visual_ops(content, fact, source_id=source.id, identity=identity.hex,
                                   scene_id=scene.scene_id if scene else None, start=start, end=end,
                                   position=args.position, width_ratio=args.width_ratio, margin_px=margin)
        else:
            source_in, source_out = args.source_start_seconds, args.source_end_seconds
            if source.kind == "video" and args.end_onset_index is not None:
                source_in = source_in or 0
                if source_out is None:
                    source_out = source_in + (args.end_seconds - args.start_seconds) * args.playback_rate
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
                box=args.box.model_dump() if args.box else None,
                position=args.position,
                width_ratio=args.width_ratio,
                fit=args.fit,
                crop=args.crop.model_dump() if args.crop else None,
                corner_radius=args.corner_radius,
                border_color=args.border_color,
                border_width=args.border_width,
                shadow=args.shadow,
                blend_mode=args.blend_mode,
                flip_x=args.flip_x,
                flip_y=args.flip_y,
                opacity=args.opacity,
                layer=args.layer,
                source_start_seconds=source_in,
                source_end_seconds=source_out,
                muted=args.muted,
                gain_db=args.gain_db,
                playback_rate=args.playback_rate,
                preserve_pitch=args.preserve_pitch,
            )
            if args.end_onset_index is not None and ops[-1].clip.range.end != _ticks(args.end_seconds, rate):
                raise ValueError("The video source window must fit the indexed end frame.")
            extra.update(visual_extra)
    elif isinstance(args, InsertAudioArgs):
        from app.editing.revisions import fixed_audio_ops
        from app.editing.timing import output_ticks_to_source_ticks, source_ticks_to_output_ticks

        snapshot = await _track_insert_source(db, project, args, sources)
        start = _ticks(args.start_seconds, rate)
        source_start = (seconds_to_ticks(args.source_start_seconds) if args.narration_alignment_id
                        else output_ticks_to_source_ticks(_ticks(args.source_start_seconds, rate), rate))
        if source_start >= snapshot.duration_ticks:
            raise ValueError("source_start_seconds must be within the audio recording duration.")
        remaining_source_ticks = snapshot.duration_ticks - source_start
        requested_source_ticks = (
            remaining_source_ticks
            if args.duration_seconds is None
            else output_ticks_to_source_ticks(_ticks(args.duration_seconds, rate), rate)
        )
        source_end = source_start + requested_source_ticks
        end = start + source_ticks_to_output_ticks(requested_source_ticks, rate)
        limit = max([c.range.end for _, c in entries] + [scene.range.end for scene in content.scenes] + [0])
        if args.role == "music" and args.duration_seconds is None:
            end = limit
        if not start < end <= limit:
            raise ValueError("The audio must fit the source and the current composition duration.")
        meta = snapshot.meta or {}
        origin = meta.get("origin") if isinstance(meta.get("origin"), dict) else {}
        is_music = (
            origin.get("kind") in {"programmatic_score", "library_music"}
            or bool(meta.get("music")) or args.role == "music"
        )
        role = "music" if is_music else (
            "dialogue" if origin.get("video_narration_hash") else "effect"
        )
        if args.narration_alignment_id:
            role = "dialogue"
        if role != "music" and (source_end > snapshot.duration_ticks or args.fade_in_seconds is not None
                                or args.fade_out_seconds is not None):
            raise ValueError("Only music can loop or use insertion fades.")
        if role == "effect":
            def _overlaps(t):
                return any(c.range.start < end and start < c.range.end for c in t.clips)

            existing_effects = sorted(
                (t for t in content.timeline.tracks if t.kind == "audio" and t.role == "effect"),
                key=lambda t: t.order,
            )
            free_track = next((t for t in existing_effects if not _overlaps(t)), None)
            if free_track is not None:
                track_id = free_track.track_id
            else:
                used_ids = {t.track_id for t in content.timeline.tracks}
                track_id = "trk_editor_effect"
                idx = 2
                while track_id in used_ids:
                    track_id = f"trk_editor_effect_{idx}"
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
            )
        elif role == "music":
            music = music_clips_for_window(
                settings=content.settings, start=start, end=end, source_id=snapshot.id, digest=snapshot.digest,
                source_ticks=snapshot.duration_ticks, id_stem=identity.hex, gain_db=args.gain_db,
                fade_in_seconds=0.8 if args.fade_in_seconds is None else args.fade_in_seconds,
                fade_out_seconds=1.5 if args.fade_out_seconds is None else args.fade_out_seconds,
                source_start_ticks=source_start,
            )
            if snapshot.id not in {source.snapshot_id for source in content.sources}:
                ops.append(BindSource(op="bind_source", snapshot_id=snapshot.id))
            if track is None:
                order = max((t.order for t in content.timeline.tracks if t.kind == "audio"), default=-1) + 1
                ops.append(AddTrack(op="add_track", track={
                    "track_id": track_id, "kind": "audio", "role": role, "order": order, "clips": [],
                }))
            ops.extend(AddClip(op="add_clip", track_id=track_id, clip=clip) for clip in music)
        else:
            ops = fixed_audio_ops(content, source_id=snapshot.id, source_digest=snapshot.digest,
                                  track_id=track_id, role=role, clip_id=f"clp_{identity.hex}",
                                  object_id=f"obj_{identity.hex}", scene_id=None, start=start, end=end,
                                  source_start=source_start, source_end=source_end, gain_db=args.gain_db)
    elif isinstance(args, InsertTextArgs):
        from app.editing.revisions import insert_aligned_captions_ops, insert_text_ops

        if args.from_audio_clip_id is not None:
            audio_target = clips.get(args.from_audio_clip_id)
            if audio_target is None:
                raise ValueError(f"Audio clip {args.from_audio_clip_id!r} does not exist in this version.")
            cues = await _resolve_aligned_caption_cues(db, project, content, audio_target)
            ops, summary = insert_aligned_captions_ops(
                content,
                audio_clip=audio_target,
                cues=cues,
                id_prefix=identity.hex[:10],
                treatment=args.treatment_patch(),
                position=args.position,
                preset_id=args.preset_id,
                font_id=args.font_id,
                font_size=args.font_size,
                color=args.color,
                highlight_color=args.highlight_color,
                background=args.background,
                background_mode=args.background_mode,
                background_opacity=args.background_opacity,
                align=args.align,
                secondary_line_scale=args.secondary_line_scale,
            )
            extra["text_summary"] = summary
        else:
            assert args.text is not None and args.start_seconds is not None and args.end_seconds is not None
            start = _ticks(args.start_seconds, rate)
            end = _ticks(args.end_seconds, rate)
            duration = timeline_duration(content)
            if duration > 0 and not (start < end <= duration):
                raise ValueError("The text window must fit inside the composition's current duration.")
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
                preset_id=args.preset_id,
                font_id=args.font_id,
                font_size=args.font_size,
                color=args.color,
                highlight_color=args.highlight_color,
                background=args.background,
                background_mode=args.background_mode,
                background_opacity=args.background_opacity,
                align=args.align,
                secondary_line_scale=args.secondary_line_scale,
            )
            extra["text_summary"] = summary
    elif isinstance(args, AnimateObjectArgs):
        from app.editing.advanced_ops import build_animate_object_ops

        target = clips.get(args.clip_id)
        if target is None:
            raise ValueError(f"Clip {args.clip_id!r} was not found in the current version.")
        ops, anim_extra = build_animate_object_ops(
            content,
            target,
            prop=args.property,
            mode=args.mode,
            keyframes=[kf.model_dump() for kf in args.keyframes],
        )
        extra.update(anim_extra)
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
            wipe_in_seconds=args.wipe_in_seconds,
            wipe_out_seconds=args.wipe_out_seconds,
        )
        extra.update(mask_extra)
    elif isinstance(args, InsertShapeArgs):
        from app.editing.advanced_ops import choose_visual_track_and_order

        start, end = _ticks(args.start_seconds, rate), _ticks(args.end_seconds, rate)
        if not start < end <= timeline_duration(content):
            raise ValueError("The shape window must fit inside the composition.")
        scene = next((s for s in content.scenes if s.range.start <= start and end <= s.range.end), None)
        track_id, ops = choose_visual_track_and_order(content, start=start, end=end, layer=args.layer, identity=identity.hex)
        obj = ShapeObject(kind="shape", object_id=f"obj_shape_{identity.hex[:12]}", layout=args.layout,
                          **args.geometry.model_dump())
        ops.append(AddClip(op="add_clip", track_id=track_id, clip=Clip(
            clip_id=f"clp_shape_{identity.hex[:12]}", range=TimeRange(start=start, end=end),
            scene_id=scene.scene_id if scene else None, object=obj)))
    elif isinstance(args, UpdateVisualArgs):
        from app.editing.advanced_ops import build_update_visual_ops

        target = clips.get(args.clip_id)
        if target is None:
            raise ValueError(f"Clip {args.clip_id!r} was not found in the current version.")
        ops, extra_patch = build_update_visual_ops(
            content,
            target,
            layout_preset=args.layout_preset,
            box=args.box.model_dump() if args.box else None,
            fit=args.fit,
            crop=args.crop.model_dump() if args.crop else None,
            clear_crop=args.clear_crop,
            corner_radius=args.corner_radius,
            border_color=args.border_color,
            border_width=args.border_width,
            shadow=args.shadow,
            clear_frame=args.clear_frame,
            blend_mode=args.blend_mode,
            flip_x=args.flip_x,
            flip_y=args.flip_y,
            opacity=args.opacity,
            muted=args.muted,
            gain_db=args.gain_db,
        )
        extra.update(extra_patch)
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

        ops, summary = edit_text_ops(
            content,
            scope=args.scope,
            clip_id=args.clip_id,
            clip_ids=args.clip_ids,
            scene_ids=args.scene_ids,
            track_id=args.track_id,
            text=args.text,
            keep_derived=args.keep_derived,
            treatment=args.treatment_patch(),
            preset_id=args.preset_id,
            font_id=args.font_id,
            color=args.color,
            highlight_color=args.highlight_color,
            font_size=args.font_size,
            background=args.background,
            clear_background=args.clear_background,
            background_mode=args.background_mode,
            background_opacity=args.background_opacity,
            align=args.align,
            secondary_line_scale=args.secondary_line_scale,
            position=args.position,
        )
        if not ops:
            raise ValueError("The target text already has these exact values.")
        extra["text_summary"] = summary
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


async def edit_clip(
    db, *, name, project, opening_id, conversation_id, call_id, base, args, inspected_version=None, observed_preview=None
):
    from app.chat.service import TurnStopped, _lock_turn_for_transcript_write

    opening = await _lock_turn_for_transcript_write(db, opening_id)
    if opening.conversation_id != conversation_id or opening.role != "user":
        raise ValueError("The editing request is unavailable.")
    if name == "remove_clip" and type(args) is ClipArgs:
        args = TemporalTargetArgs(clip_id=args.clip_id)
    tool = WRITE_TOOLS.get(name)
    if tool and issubclass(tool.params_model, TrackEdit):
        args = tool.params_model.model_validate(args).root
    elif not tool or not isinstance(args, tool.params_model):
        raise ValueError("Arguments do not match this editor operation.")
    identity = uuid5(opening_id, call_id)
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
    content = content_of(version)
    entries = [(track, clip) for track in content.timeline.tracks for clip in track.clips]
    clips = {clip.clip_id: clip for _, clip in entries}
    commits = (opening.intent or {}).get("editor_commits", [])
    prior = next((c for c in commits if c["request"] == str(identity)), None)
    wire_args = args.model_dump(mode="json")
    if isinstance(args, EditShapeArgs) and args.geometry is not None:
        patch = args.geometry.model_dump(mode="json", exclude_unset=True)
        wire_args["geometry"] = {key: patch.get(key) for key in args.geometry.model_fields_set}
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
    if isinstance(args, TrackEditItems):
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
    elif isinstance(args, SceneProgramArgs):
        scene = next((scene for scene in content.scenes if scene.scene_id == args.scene_id), None)
        if scene is None or not any(t.kind == "visual" and t.role in {"main", "title"}
                                    and c.scene_id == args.scene_id for t, c in entries):
            raise ValueError("Select an inspected scene with main footage or titles.")
        programs = content.timeline.scene_programs or []
        exists = any(p["scene_id"] == args.scene_id for p in programs)
        if exists != (name == "update_scene_program"):
            raise ValueError("Select insert for an empty scene or update for an existing program.")
        if previous:
            if not prior:
                raise RequestMismatch("The committed batch has no matching request receipt.")
            candidate = content_of(previous)
        else:
            program = await audited_program(args)
            candidate = content.model_copy(deep=True)
            candidate.timeline.scene_programs = [p for p in programs if p["scene_id"] != args.scene_id] + [program]
            next(s for s in candidate.scenes if s.scene_id == args.scene_id).visual_description = None
        extra["scene_program"] = {"scene_id": args.scene_id, "kind": args.kind,
                                  "clip_id": args.scene_id + ":program",
                                  "window_seconds": [scene.range.start / rate, scene.range.end / rate]}
    elif isinstance(args, BindClipSourceArgs):
        from app.tools.video.export import bind_clip_source_ops

        target = clips.get(args.clip_id)
        ops = await bind_clip_source_ops(db, project, content, target, args.source_id)
    elif isinstance(args, EditShapeArgs):
        target = clips.get(args.clip_id)
        if target is None or not isinstance(target.object, ShapeObject):
            raise ValueError("Select an existing native shape or sticker.")
        updated = ShapeObject.model_validate({
            **target.object.model_dump(), **(wire_args["geometry"] or {}),
            "layout": args.layout or target.object.layout,
        })
        if updated == target.object:
            raise ValueError("The selected shape already has these values.")
        ops = [UpdateClip(op="update_clip", clip_id=target.clip_id, object=updated)]
    elif isinstance(args, SetClipSpeedArgs):
        from app.editing.advanced_ops import build_set_clip_speed_ops

        target = clips.get(args.clip_id)
        if target is None:
            raise ValueError(f"Clip {args.clip_id!r} was not found in the current version.")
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
                "vignette": args.vignette,
                "grain": args.grain,
            },
        )
        extra.update(grade_extra)
    elif isinstance(args, EditAudioClipArgs):
        from app.editing.revisions import build_audio_gain_animation
        from app.editing.timing import source_ticks_to_output_ticks
        from app.models.tables import SourceSnapshot

        target = clips.get(args.clip_id)
        if target is None or target.object.kind != "audio":
            raise ValueError("Select an existing audio clip to edit.")
        updated_obj = (
            target.object.model_copy(update={"gain_db": args.gain_db})
            if args.gain_db is not None
            else target.object
        )
        old_source_id = str(target.source.snapshot_id) if target.source else None
        new_source_id = str(args.source_id) if args.source_id is not None else old_source_id
        update_fields: dict[str, Any] = {}
        if args.gain_db is not None and updated_obj.gain_db != target.object.gain_db:
            update_fields["object"] = updated_obj
        effective_range = target.range
        if args.source_id is not None and new_source_id != old_source_id:

            snapshot = await db.get(SourceSnapshot, args.source_id)
            if (
                not snapshot_accessible_in_project(
                    snapshot, owner_id=project.user_id, project_id=project.id, kind="audio"
                )
                or not snapshot.duration_ticks
            ):
                raise ValueError("Select a fixed audio source from the current project.")
            if snapshot.id not in {b.snapshot_id for b in content.sources}:
                ops.append(BindSource(op="bind_source", snapshot_id=snapshot.id))
            limit = max([c.range.end for _, c in entries] + [scene.range.end for scene in content.scenes] + [0])
            new_out_dur = source_ticks_to_output_ticks(snapshot.duration_ticks, rate)
            new_end = min(limit, target.range.start + new_out_dur)
            if new_end <= target.range.start:
                raise ValueError("The replacement audio does not fit at this clip's start time.")
            from app.editing.timing import output_ticks_to_source_ticks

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
            or args.duck_windows is not None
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
                duck_windows=[w.model_dump() for w in args.duck_windows] if args.duck_windows else None,
            )
            kept = [a for a in target.animations if a.property != "audio.gain"]
            new_animations = [*kept, Animation.model_validate(gain_anim_dict)] if gain_anim_dict else kept
            if [a.model_dump(mode="json") for a in new_animations] != [a.model_dump(mode="json") for a in target.animations]:
                update_fields["animations"] = new_animations
                extra["audio_gain_keyframes"] = len(gain_anim_dict["keyframes"]) if gain_anim_dict else 0
                extra["fade_in_seconds"] = args.fade_in_seconds
                extra["fade_out_seconds"] = args.fade_out_seconds
        if not update_fields:
            raise ValueError("The audio clip already has these settings.")
        extra["gain_db_before"] = target.object.gain_db
        extra["gain_db_after"] = updated_obj.gain_db
        extra["source_before"] = old_source_id
        extra["source_after"] = new_source_id
        ops.append(UpdateClip(op="update_clip", clip_id=target.clip_id, **update_fields))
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
        for idx, item in enumerate(items):
            if item.from_clip_id not in clips or item.to_clip_id not in clips:
                raise ValueError(
                    f"Both from_clip_id ({item.from_clip_id!r}) and to_clip_id ({item.to_clip_id!r}) must exist on the current timeline."
                )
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
    elif isinstance(args, SetCompositionStyleArgs):
        from app.editing.revisions import set_composition_style_ops

        ops, summary = set_composition_style_ops(
            content,
            preset_id=args.preset_id,
            accent_color=args.accent_color,
            canvas_bg=args.canvas_bg,
            backdrop_style=args.backdrop_style,
            theme=args.theme,
            update_captions=args.update_captions,
            update_transitions=args.update_transitions,
        )
        if not ops:
            raise ValueError("The composition already uses this exact visual style.")
        extra["style_summary"] = summary
        extra["style"] = summary["style"]
    elif isinstance(args, TemporalTargetArgs):
        edit_target = args.edit_target()
        action = "move" if name == "move_clip" else "delete"
        related = resolve_temporal_target(content, edit_target, action=action)
        target_range = related.range
        extra["target_before_seconds"] = [target_range.start / rate, target_range.end / rate]
        if action == "move":
            start = _ticks(args.time, rate)
            if start == target_range.start:
                raise ValueError("The selection is already at that start time.")
            op = TemporalEdit(op="temporal_edit", action="move", target=edit_target,
                              ripple=args.ripple, start=start)
        elif edit_target.kind == "clip" and args.ripple == "none":
            # Preserve the single-clip safety contract and the original revision digest on replay.
            from app.editing.revisions import RemoveClipOp, expand_revision_op

            if related.clip_ids != {args.clip_id}:
                raise ValueError("Removing this clip would also remove linked clips or derived captions.")
            ops = expand_revision_op(RemoveClipOp(op="remove_clip", clip_id=args.clip_id), content, facts={})
            remaining_end = max((c.range.end for _, c in entries if c.clip_id != args.clip_id), default=0)
            for scene in content.scenes:
                if scene.range.start < remaining_end < scene.range.end:
                    ops.append(UpdateScene(op="update_scene", scene_id=scene.scene_id,
                                           range=TimeRange(start=scene.range.start, end=remaining_end)))
        else:
            op = TemporalEdit(op="temporal_edit", action="delete", target=edit_target, ripple=args.ripple)
        if action == "delete" and edit_target.kind == "clip":
            extra["removed_clip_id"] = args.clip_id
    elif isinstance(args, ObjectArgs):
        target = next((clip for _, clip in entries if clip.object.object_id == args.id), None)
        if target is None or not getattr(target.object, "transform", None):
            raise ValueError("Select a visual object with an editable transform.")
        prop = "transform.scale" if name == "scale" else "transform.position"
        if any(a.property == prop and a.text_part is None for a in target.animations):
            raise ValueError(
                "Keyframes control this property. Its static transform cannot make this edit."
            )
        updates = {"scale": args.value} if name == "scale" else {"x": args.x, "y": args.y}
        transform = target.object.transform.model_copy(update=updates)
        extra["transform_before"] = target.object.transform.model_dump()
        extra["transform_after"] = transform.model_dump()
        if transform == target.object.transform:
            raise ValueError("The object already has this transform.")
        op = UpdateClip(
            op="update_clip",
            clip_id=target.clip_id,
            object=target.object.model_copy(update={"transform": transform}),
        )
    else:
        target = clips.get(args.clip_id)
        if target is None:
            raise ValueError("The selected clip does not exist in this version.")
        if isinstance(args, SetKeyframeArgs):
            animations = list(target.animations)
            animation = next((a for a in animations if a.animation_id == args.animation_id), None)
            if (animation is None or animation.target_object_id != target.object.object_id
                    or animation.text_part is not None
                    or animation.property not in {"transform.scale", "transform.position"}):
                raise ValueError("Select a whole-object scale or position animation from this clip.")
            frames = list(animation.keyframes)
            frame = next((f for f in frames if f.at == args.at), None)
            if frame is None:
                raise ValueError("Select an existing keyframe tick from this animation.")
            if frame.value == args.value:
                raise ValueError("The keyframe already has this value.")
            frames[frames.index(frame)] = frame.model_copy(update={"value": args.value})
            animations[animations.index(animation)] = animation.model_copy(update={"keyframes": frames})
            op = UpdateClip(op="update_clip", clip_id=target.clip_id, animations=animations)
            extra["keyframe"] = {"animation_id": animation.animation_id, "property": animation.property,
                                 "at": frame.at, "before": frame.value, "after": args.value}
            extra["transform_animations"] = _transform_animations(animations)
        elif isinstance(args, ExtendStillArgs):
            if (target.object.kind not in {"text", "image", "shape"} or target.animations
                    or target.linked_group_id or getattr(target.object, "caption", None)
                    or (target.source and target.source.source_range)
                    or target.range.end != timeline_duration(content)):
                raise ValueError("Select an unanimated, unlinked closing still or title at the end of this work.")
            end = target.range.end + _ticks(args.seconds, rate)
            scene = next((s for s in content.scenes if s.scene_id == target.scene_id), None)
            if scene:
                ops.append(UpdateScene(op="update_scene", scene_id=scene.scene_id,
                                       range=TimeRange(start=scene.range.start, end=end)))
            ops.append(UpdateClip(op="update_clip", clip_id=target.clip_id,
                                  range=TimeRange(start=target.range.start, end=end)))
        elif name == "trim_clip":
            start = target.range.start + _ticks(args.start or 0, rate)
            end = (
                target.range.start + _ticks(args.end, rate)
                if args.end is not None
                else target.range.end
            )
            if (start, end) == (target.range.start, target.range.end):
                raise ValueError("The requested window already covers this clip.")
            op = TemporalEdit(
                op="temporal_edit",
                action="trim",
                target=EditTarget(kind="clip", id=target.clip_id),
                start=start,
                end=end,
                source_policy="crop_1x", ripple=args.ripple,
            )
    if previous is None:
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
            "fingerprint": fingerprint,
            "activity_row": str(active) if active else None,
        }
        opening.intent = {**(opening.intent or {}), "editor_commits": [*commits, marker]}
    _, saved, replayed = await apply_composition_edits(
        db,
        owner_id=project.user_id,
        composition_id=composition.id,
        base_version_id=version.id,
        base_digest=version.content_digest,
        request_id=str(identity),
        skill_provenance=version.skill_provenance,
        content=candidate,
        ops=None if candidate is not None else ops or [op],
    )
    saved_content = content_of(saved)
    if name in {"remove_clip", "trim_clip"}:
        remaining = {c.clip_id for t in saved_content.timeline.tracks for c in t.clips}
        extra["removed_clip_ids"] = sorted(clips.keys() - remaining)
    # Stacking edits change the owning track or its order without changing the Clip.
    old_layers = {c.clip_id: (t.track_id, t.order) for t, c in entries} if name == "set_layer_order" else {}
    changed_entries = [
        (t, c) for t in saved_content.timeline.tracks for c in t.clips
        if c != clips.get(c.clip_id) or (old_layers and old_layers.get(c.clip_id) != (t.track_id, t.order))
    ]
    saved_clips = [c for _, c in changed_entries]
    if isinstance(args, TrackEditItems):
        changed = [{"clip_id": c.clip_id, "object_id": c.object.object_id, "kind": c.object.kind,
                    "start_seconds": c.range.start / rate, "end_seconds": c.range.end / rate}
                   for c in saved_clips]
        extra["batch_summary"] = {
            "items": len(args.items),
            "changed_clips": len(changed),
            "added_clips": sum(c.clip_id not in clips for c in saved_clips),
            "window_seconds": [min(c.range.start for c in saved_clips) / rate,
                               max(c.range.end for c in saved_clips) / rate] if saved_clips else None,
        }
    else:
        origins = await _load_snapshot_origins(db, saved_clips)
        changed = [
            _clip_facts(t, c, saved_content, origins)
            for t, c in changed_entries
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
        "added_clips": [c["clip_id"] for c in changed if c["clip_id"] not in clips],
    }


def project_editor_reply(text, labels, user_text):
    if not text or not labels:
        return text
    zh = any("\u4e00" <= c <= "\u9fff" for c in user_text)
    keys = "|".join(re.escape(key) for key in sorted(labels, key=len, reverse=True))
    # Preserve internal #workbench:<kind>/<id> deep-link targets untouched while
    # still replacing raw IDs in user-visible prose.
    pattern = rf"(#workbench:[^\s)\]]+)|(?<![\w-])`?({keys})`?(?![\w-])"
    return re.sub(
        pattern,
        lambda m: m[1] if m[1] is not None else labels[m[2]][0 if zh else 1],
        text,
        flags=re.ASCII,
    )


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
    from app.chat.conversation_context import lock_context, working_context, store_working_context
    from app.chat.service import _lock_turn_for_transcript_write

    await _lock_turn_for_transcript_write(db, turn.turn_id, require_in_flight=True)
    conversation = await lock_context(db, turn.conversation_id)
    working = working_context(conversation)
    preview = {key: turn._editor_last_preview[key] for key in ("composition_version_id", "content_digest", "mp4_sha256")}
    working["latest_preview"] = turn.working["latest_preview"] = preview
    store_working_context(conversation, working)
    await db.commit()


async def execute_editor(turn, name, args, *, statements=()):
    from app.chat.editor_media import media_scope_error

    if isinstance(args, TrackEdit):
        args = args.root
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
                    "preview_url": f"/api/v1/voices/{voice_row.id}/audio",
                    "saved_to_library": True,
                }
            )
        )
    if name == "inspect_source_frames":
        import base64

        from app.editing.advanced_ops import extract_source_frames_with_grid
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
                return ToolObservation("Select an accessible prepared video snapshot.", ok=False)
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
            extracted = await extract_source_frames_with_grid(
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
                caption=f"Source frame at t={ts:.2f}s (grid lines at 0.25 / 0.50 / 0.75)",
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
            "duration_seconds": duration_s,
            "width": probed_width,
            "height": probed_height,
            "orientation": orientation,
            "sampled_timestamps_seconds": [ts for ts, _ in extracted],
            "coordinate_grid": "Normalized [0, 1] x [0, 1] lines at 0.25, 0.50 (red center crosshair), and 0.75.",
        }
        return ToolObservation(
            json.dumps(payload, ensure_ascii=False),
            images=images,
            project_text=json.dumps(
                {
                    **payload,
                    "frames_omitted": True,
                    "note": "The sampled images were compacted. The timestamps and coordinate grid describe the previous observation.",
                },
                ensure_ascii=False,
            ),
        )
    if name == "create_video":
        from contextlib import nullcontext
        from app.chat.editor_create import create_video
        from app.chat.editor_recovery import editor_lock_key

        if not turn.project or not turn.turn_id or not current_call_id():
            return ToolObservation("A project and persisted opening are required.", ok=False)
        with getattr(turn.db, "no_autoflush", nullcontext()):
            await turn.db.execute(select(func.pg_advisory_xact_lock(editor_lock_key(turn.turn_id))))
        async with AsyncSessionLocal() as db:
            try:
                result = await create_video(db, turn, args, statements=statements)
                return ToolObservation(json.dumps(result), version_saved=True)
            except ValueError as exc:
                return ToolObservation(str(exc), ok=False, user_error=str(exc))
    if not base and turn.project is not None and name == "generate_sfx":
        from app.chat.editor_media import execute_generate_sfx

        try:
            return await execute_generate_sfx(turn, args, None, None)
        except (ValueError, PermissionError) as exc:
            return ToolObservation(str(exc), ok=False, user_error=str(exc))
    if not base and turn.project is not None and name in {"extract_subject", "generate_voice", "generate_video", "generate_image"}:
        from app.chat.editor_media import generate_media

        try:
            return await generate_media(turn, name, args, None, None, statements=statements)
        except (ValueError, PermissionError) as exc:
            return ToolObservation(str(exc), ok=False)
    if not base or turn.project is None:
        return ToolObservation(
            "Select a current saved work first. If there is no composition yet, call create_video.", ok=False
        )
    async with AsyncSessionLocal() as db:
        try:
            if name in WRITE_TOOLS:
                group = current_group_id()
                items = args.items if isinstance(args, TrackEditItems) else [args]
                if group and any(isinstance(item, (InsertAudioArgs, InsertVisualArgs, BindClipSourceArgs)) and
                                 getattr(turn, "_generated_in_response", {}).get(str(item.source_id)) == group
                                 for item in items):
                    raise ValueError("Use the fixed source returned by generation in the next response.")
                previous_write = getattr(turn, "_batch_commit", None)
                if group and previous_write and previous_write[0] == group:
                    base = previous_write[1]
                    target_ids = {getattr(item, "clip_id", None) or getattr(item, "id", None) for item in items}
                    target_ids.update(getattr(item, "from_audio_clip_id", None) for item in items)
                    target_ids.update(getattr(item, "audio_clip_id", None) for item in items)
                    if isinstance(args, TemporalTargetArgs):
                        target_ids.update(args.clip_ids or [])
                    if target_ids.intersection(previous_write[2]):
                        raise ValueError("Observe the saved split before addressing the new clip or object.")
                if not turn.turn_id or not current_call_id():
                    raise ValueError("A persisted turn and native call identity are required.")
                from contextlib import nullcontext
                from app.chat.editor_recovery import editor_lock_key

                with getattr(turn.db, "no_autoflush", nullcontext()):
                    await turn.db.execute(
                        select(func.pg_advisory_xact_lock(editor_lock_key(turn.turn_id)))
                    )
                try:
                    result = await edit_clip(
                        db,
                        name=name,
                        project=turn.project,
                        opening_id=turn.turn_id,
                        conversation_id=turn.conversation_id,
                        call_id=current_call_id(),
                        base=base,
                        args=args,
                        observed_preview=getattr(turn, "_editor_last_preview", None),
                        inspected_version=(base["composition_version_id"] if group and previous_write and previous_write[0] == group
                                           else getattr(turn, "_inspected_version", None)),
                    )
                except _IdempotentNoOpEdit as noop:
                    return ToolObservation(
                        json.dumps({
                            "status": "unchanged",
                            "composition_id": base["composition_id"],
                            "version_id": base["composition_version_id"],
                            "note": f"{noop} No change needed.",
                        }),
                        ok=True,
                    )
                _remember_labels(
                    turn,
                    result["changed_clips"],
                    result["version_id"],
                    result["content_digest"],
                    result["version"],
                    composition_id=result["composition_id"],
                )
                if summary := result.get("scene_program"):
                    turn._editor_labels[summary["clip_id"]] = ("场景动效", "the scene graphics")
                    turn._editor_labels[summary["scene_id"]] = ("选中的幕", "the selected scene")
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
                if name == "set_keyframe":
                    focused[args.clip_id]["transform_animations"] = result["transform_animations"]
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
                           {"arguments": args.model_dump(mode="json", exclude_none=True)}),
                    }
                    if "batch_summary" not in result and name in {"split_clip", "trim_clip", "move_clip", "extend_still", "remove_clip"}:
                        receipt["target_before_seconds"] = result["target_before_seconds"]
                        receipt["target_after_seconds"] = {
                            c["clip_id"]: [c["start_seconds"], c["end_seconds"]]
                            for c in result["changed_clips"]
                        }
                    if name in {"translate", "scale"}:
                        receipt.update(transform_before=result["transform_before"], transform_after=result["transform_after"])
                    if name == "edit_audio_clip":
                        g_before = result["gain_db_before"]
                        g_after = result["gain_db_after"]
                        receipt.update(
                            clip_id=args.clip_id,
                            gain_db_before=g_before,
                            gain_db_after=g_after,
                            gain_delta_db=round(g_after - g_before, 2),
                            source_before=result["source_before"],
                            source_after=result["source_after"],
                        )
                        if "audio_gain_keyframes" in result:
                            receipt["audio_gain_keyframes"] = result["audio_gain_keyframes"]
                            receipt["fade_in_seconds"] = result.get("fade_in_seconds")
                            receipt["fade_out_seconds"] = result.get("fade_out_seconds")
                    if name == "set_composition_style":
                        receipt["style_summary"] = result["style_summary"]
                    if "scene_program" in result:
                        receipt["scene_program"] = result["scene_program"]
                    if "text_summary" in result:
                        receipt["text_summary"] = result["text_summary"]
                    if name == "set_transition":
                        if "transition" in result:
                            receipt["transition"] = result["transition"]
                        else:
                            receipt["transitions"] = result.get("transitions", [])
                    if "right_clip_id" in result:
                        receipt["right_clip_id"] = result["right_clip_id"]
                    before = getattr(turn, "_editor_last_preview", None)
                    if before and before["version_id"] == result["base_version_id"] and before.get("window_seconds") is not None:
                        receipt["previewed_before_edit"] = before["window_seconds"]
                    applied.append(receipt)
                turn._editor_recent = {
                    "composition_id": result["composition_id"],
                    "version_id": result["version_id"],
                    "clips": dict(list(focused.items())[-24:]),
                    "applied": applied,
                }
                if group:
                    new_ids = set(result["added_clips"])
                    new_ids.update(c["object_id"] for c in result["changed_clips"] if c["clip_id"] in new_ids)
                    if previous_write and previous_write[0] == group:
                        new_ids.update(previous_write[2])
                    turn._batch_commit = (group, {**base, "composition_version_id": result["version_id"],
                                                  "content_digest": result["content_digest"]}, new_ids)
                turn._inspected_version = result["version_id"]
                if getattr(turn, "_editor_output_pin", None):
                    turn._editor_output_pin["version_id"] = result["version_id"]
                turn._video_presentation_pending = None
                if "batch_summary" in result:
                    result = {k: v for k, v in result.items() if k not in {"changed_clips", "added_clips", "target_before_seconds"}}
                return ToolObservation(json.dumps(result), version_saved=True)
            # The round snapshot predates writes in this native call group.
            # Inspect, preview and place synthesized audio on that group’s latest committed version.
            batch_commit = getattr(turn, "_batch_commit", None)
            if (
                name in {"preview_range", "inspect_timeline", "inspect_clip", "generate_sfx"}
                and batch_commit
                and batch_commit[0] == current_group_id()
            ):
                base = batch_commit[1]
            composition, version = await get_video_version(
                db,
                owner_id=turn.project.user_id,
                version_id=UUID(base["composition_version_id"]),
            )
            if (
                composition.origin_project_id != turn.project.id
                or version.content_digest != base["content_digest"]
                or str(composition.id) != base["composition_id"]
            ):
                raise ValueError("This version is outside the selected project.")
            version_key = f"composition:{version.id}:{version.content_digest}"
            if name in {"inspect_timeline", "inspect_clip"}:
                turn._inspected_version = str(version.id)
                content = content_of(version)
                clips = sorted(
                    ((track, c) for track in content.timeline.tracks for c in track.clips),
                    key=lambda pair: (pair[1].range.start, pair[0].order, pair[1].clip_id),
                )
                programs = {p["scene_id"] + ":program": p for p in content.timeline.scene_programs or []}
                if name == "inspect_clip" and args.clip_id in programs:
                    page = []
                    scope = {"target_clip_id": args.clip_id, "scene_program": programs[args.clip_id]}
                elif name == "inspect_clip":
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
                        "scene_programs": [{"scene_id": p["scene_id"], "clip_id": cid, "module": p["module"]}
                                           for cid, p in programs.items()],
                        "fps": content.settings.fps.model_dump(),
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
                for cid, program in programs.items():
                    turn._editor_labels[cid] = ("场景动效", "the scene graphics")
                    turn._editor_labels[program["scene_id"]] = ("选中的幕", "the selected scene")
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
                            "timebase": content.settings.timebase,
                            "source_timebase": SOURCE_TIMEBASE,
                            "clips": facts,
                        }
                    ),
                    valid_for_key=version_key,
                )
            if name == "generate_sfx":
                from app.chat.editor_media import execute_generate_sfx

                await db.close()
                return await execute_generate_sfx(turn, args, composition, version)
            if name in {"extract_subject", "export_video", "generate_voice", "generate_video", "generate_image"}:
                from app.chat.editor_media import generate_media

                # Submission rechecks ownership and head in its own transaction.
                await db.close()
                return await generate_media(turn, name, args, composition, version, statements=statements)
            if name != "preview_range":
                raise ValueError("Unknown editor operation.")
            from app.editing.service import storyboard_block, video_version_read
            from app.providers.storage import get_project_output_dir
            from app.tools.video.preview import (
                enrich_video_scrub,
                saved_preview_media,
                snap_preview_range_to_transitions,
                source_framing,
            )

            playback_prefix = f"{get_project_output_dir(turn.project.id, turn.project.user_id)}/previews"
            requested_windows = (
                list(args.ranges)
                if getattr(args, "ranges", None)
                else [
                    VideoRangeScrubTarget(
                        kind="range",
                        start_seconds=args.start_seconds,
                        end_seconds=args.end_seconds,
                    )
                ]
            )
            if len(requested_windows) > 1:
                comp_content_obj = content_of(version)
                read_base = await video_version_read(
                    db, owner_id=turn.project.user_id, version_id=version.id
                )
                prepared_items: list[tuple[VideoRangeScrubTarget, bool, dict[str, Any]]] = []
                for req_win in requested_windows:
                    eff_t, adj = snap_preview_range_to_transitions(comp_content_obj, req_win)
                    r_win = await enrich_video_scrub(
                        db, dict(read_base), owner_id=turn.project.user_id, target=eff_t
                    )
                    pv = r_win["video_preview"]
                    if pv["status"] != "ready":
                        reason = pv.get("reason") or pv["status"]
                        if pv.get("detail"):
                            reason += f": {pv['detail']}"
                        elif pv["status"] == "pending_media" and pv.get("pending"):
                            items_desc = ", ".join(
                                f"{item.get('clip_id')}[{item.get('kind')}]"
                                for item in pv["pending"][:6]
                            )
                            reason += f": unready clips in this window ({items_desc}). Generate/bind or remove them before previewing this window."
                        raise ValueError(reason)
                    prepared_items.append((req_win, adj, r_win))
                await db.close()
                combined_media: list[Any] = []
                window_evidences: list[dict[str, Any]] = []
                all_windows: list[Any] = []
                last_read = prepared_items[-1][2]
                version_id_str = str(version.id)
                blocks = []
                for req_win, adj, r_win in prepared_items:
                    pv = r_win["video_preview"]
                    m_items, ev = await saved_preview_media(
                        pv, version.id, playback_prefix=playback_prefix
                    )
                    if adj:
                        ev["requested_range_seconds"] = {
                            "start": req_win.start_seconds,
                            "end": req_win.end_seconds,
                        }
                        ev["transition_boundary_adjusted"] = True
                    combined_media.extend(m_items)
                    win = pv["scope"]["source_range_seconds"]
                    all_windows.append(win)
                    window_evidences.append(ev)
                    blk = storyboard_block(r_win)
                    if ev.get("playback_url"):
                        blk["playback_url"] = ev["playback_url"]
                    if not any(existing["scrub"] == blk["scrub"] for existing in blocks):
                        blocks.append(blk)
                if not combined_media:
                    raise ValueError("The configured model cannot receive visual evidence for these windows.")
                last_ev = window_evidences[-1]
                turn._editor_last_preview = {
                    **base,
                    "version_id": version_id_str,
                    "mp4_sha256": last_ev["mp4_sha256"],
                    "decision": current_group_id(),
                    "window_seconds": all_windows[-1],
                    "windows": all_windows,
                    "sample_seconds": last_ev["sample_seconds"],
                    "model_media": [item.type for item in combined_media],
                    "audio_available_to_model": last_ev["audio_available_to_model"],
                }
                await _save_preview_fingerprint(db, turn)
                turn._video_presentation_pending = {**last_read, "range_blocks": blocks}
                batch_payload = {
                    **base,
                    "window_count": len(window_evidences),
                    "windows": window_evidences,
                    "audio_available_to_model": last_ev["audio_available_to_model"],
                    "coverage": "Batch preview of all requested windows on this version across all tracks.",
                }
                return ToolObservation(
                    json.dumps(batch_payload),
                    images=tuple(combined_media),
                    valid_for_key=version_key,
                    project_text=json.dumps(
                        {
                            "windows": all_windows,
                            "observed_on_version": version_id_str,
                            "frames_omitted": True,
                        },
                        ensure_ascii=False,
                    ),
                )

            single_target = requested_windows[0]
            effective_target, boundary_adjusted = snap_preview_range_to_transitions(
                content_of(version), single_target
            )
            read = await video_version_read(
                db, owner_id=turn.project.user_id, version_id=version.id
            )
            read = await enrich_video_scrub(
                db, read, owner_id=turn.project.user_id, target=effective_target
            )
            preview = read["video_preview"]
            if preview["status"] != "ready":
                reason = preview.get("reason") or preview["status"]
                if preview.get("detail"):
                    reason += f": {preview['detail']}"
                elif preview["status"] == "pending_media" and preview.get("pending"):
                    items_desc = ", ".join(
                        f"{item.get('clip_id')}[{item.get('kind')}]"
                        for item in preview["pending"][:6]
                    )
                    reason += f": unready clips in this window ({items_desc}). Generate/bind or remove them before previewing this window."
                raise ValueError(reason)
            # The renderer consumes the prepared immutable specification.
            await db.close()
            media, evidence = await saved_preview_media(
                preview, version.id, playback_prefix=playback_prefix
            )
            if boundary_adjusted:
                evidence["requested_range_seconds"] = {
                    "start": single_target.start_seconds,
                    "end": single_target.end_seconds,
                }
                evidence["transition_boundary_adjusted"] = True
            covered = set(preview["scope"]["clip_ids"])
            sources = {
                (str(clip.source.snapshot_id), clip.source.snapshot_digest)
                for track in content_of(version).timeline.tracks for clip in track.clips
                if clip.clip_id in covered and clip.source
            }
            evidence.update(base, sources=[
                {"snapshot_id": sid, "digest": digest} for sid, digest in sorted(sources)
            ])
            if not media:
                raise ValueError("The configured model cannot receive visual evidence for this window.")
            previous = getattr(turn, "_editor_last_preview", {}) or {}
            windows = list(previous.get("windows", [])) if previous.get("version_id") == str(version.id) else []
            window = preview["scope"]["source_range_seconds"]
            if window not in windows:
                windows.append(window)
            # Keep one decoded contact sheet across a version change, only for
            # the same work, observation window and actual sample times.
            current_sheet = next((item for item in media if item.type == "image"), None)
            prior_sheet = getattr(turn, "_editor_comparison_sheet", None)
            sample_key = (str(composition.id), window, evidence["sample_seconds"])
            if current_sheet is not None:
                if prior_sheet and prior_sheet[0] == sample_key and prior_sheet[1] != version.id:
                    historical = prior_sheet[2].model_copy(update={
                        "caption": f"Earlier observation, version {prior_sheet[1]}. Compare the matching times with the current frames."
                    })
                    evidence["comparison"] = {
                        "earlier_version_id": str(prior_sheet[1]), "earlier_mp4_sha256": prior_sheet[3],
                        "current_version_id": str(version.id), "sample_seconds": evidence["sample_seconds"],
                    }
                    media = (historical, *media)
                turn._editor_comparison_sheet = (sample_key, version.id, current_sheet, evidence["mp4_sha256"])
            if current_sheet is not None and evidence.get("sample_seconds"):
                framing, source_frame = await source_framing(
                    db, turn.project.user_id, content_of(version), covered, evidence["sample_seconds"][0]
                )
                if framing:
                    evidence["source_framing"] = framing
                if source_frame:
                    media = (*media, source_frame)
            evidence["model_media"] = [item.type for item in media]
            turn._editor_last_preview = {
                **base, "version_id": str(version.id), "mp4_sha256": evidence["mp4_sha256"],
                "decision": current_group_id(), "window_seconds": window, "windows": windows,
                "sample_seconds": evidence["sample_seconds"],
                "model_media": evidence["model_media"],
                "audio_available_to_model": evidence["audio_available_to_model"],
            }
            await _save_preview_fingerprint(db, turn)
            block = storyboard_block(read)
            if evidence.get("playback_url"):
                block["playback_url"] = evidence["playback_url"]
            turn._video_presentation_pending = {**read, "range_blocks": [block]}
            evidence["coverage"] = (
                "Exact requested window of this version, across all tracks. Reuse for this window until the work changes."
            )
            return ToolObservation(
                json.dumps(evidence),
                images=media,
                valid_for_key=version_key,
                project_text=json.dumps(
                    {
                        "window_seconds": window,
                        "observed_on_version": str(version.id),
                        "frames_omitted": True,
                        "note": "Preview frames omitted after a newer version was saved; only re-preview this window if clips inside it changed.",
                    },
                    ensure_ascii=False,
                ),
            )
        except StaleBase:
            return ToolObservation(
                f"Version conflict. This call checked base {base['composition_version_id']}, "
                "which is no longer current. This call made no change. "
                "If the user asked to stop on conflict, report it now and do not retry. "
                "Otherwise inspect the new version before choosing another edit.",
                ok=False,
                user_error="Another edit changed the saved work. This change was not applied.",
            )
        except ValueError as exc:
            if isinstance(args, TrackEditItems):
                return ToolObservation(str(exc), ok=False, user_error="The timeline edits could not be saved. No items were applied.")
            return ToolObservation(str(exc), ok=False, user_error=str(exc))
