"""Direct operations on the saved work selected in this Chat round."""

import json
import re
from fractions import Fraction
from typing import Annotated, Any, Literal
from uuid import UUID, uuid5

from pydantic import AliasChoices, WithJsonSchema, BaseModel, ConfigDict, Field, field_validator, model_validator
from sqlalchemy import func, select

from app.agents.tool_loop import ChatTool, ToolObservation, ToolPresentation
from app.agents.tool_progress import current_call_id, current_group_id
from app.chat.editor_create import CreateVideoArgs, SelectedMotionBlock
from app.chat.visual_components import InsertVisualComponentArgs, UpdateVisualComponentArgs, visual_component_ops
from app.tools.video.components import ComponentError
from app.skills.blueprint import InstantiateSkillBlueprintArgs, music_clips_for_window
from app.editing.catalog import SoundRecipeId, SoundTuneArgs, VoiceId
from app.editing.color_grades import ColorGradePresetId
from app.editing.edits import AddClip, AddTrack, BindSource, SetTransition, SplitClip, TemporalEdit, UpdateClip, UpdateScene
from app.editing.revisions import TextPosition
from app.editing.schemas import (
    Animation,
    AudioObject,
    BlendMode,
    CaptionDerivation,
    ClipSource,
    EditTarget,
    MotionBlockObject,
    ProductShowcaseProps,
    SourceCaptionDerivation,
    SpeechObject,
    TimeRange,
    Transition,
    TransitionKind,
    VideoObject,
    VoiceEmotion,
    speech_text_digest,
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
from app.editing.timing import SOURCE_TIMEBASE, seconds_to_ticks
from app.models.database import AsyncSessionLocal
from app.models.schemas import VideoRangeScrubTarget, canonical_json_hash
from app.tools.music.score import GenerateMusicArgs
from app.models.tables import CompositionVersion, Message


class ExportVideoArgs(BaseModel):
    model_config = ConfigDict(extra="forbid")


class InsertAudioArgs(BaseModel):
    model_config = ConfigDict(extra="forbid")
    source_id: UUID | None = Field(default=None, description="Owned fixed audio snapshot.")
    sfx_slug: str | None = Field(default=None, min_length=1, max_length=120, description="Permanent sample slug from get_sfx.")

    @model_validator(mode="after")
    def one_audio_source(self):
        if (self.source_id is None) == (self.sfx_slug is None):
            raise ValueError("Specify exactly one source_id or sfx_slug")
        return self

    start_seconds: float = Field(ge=0, allow_inf_nan=False, description="Start on the composition timeline.")
    source_start_seconds: float = Field(
        default=0.0,
        ge=0,
        allow_inf_nan=False,
        description="Offset inside the audio recording (seconds) to start playback from (e.g. jump directly to a BGM track's recommended groove/highlight section).",
    )
    duration_seconds: float | None = Field(default=None, gt=0, allow_inf_nan=False,
                                           description="Use the remaining recording from source_start_seconds when omitted. Music loops to cover a longer requested duration.")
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


class InsertVisualArgs(BaseModel):
    model_config = ConfigDict(extra="forbid")
    source_id: UUID = Field(description="Fixed image or video snapshot returned by prepare_video_materials.")
    start_seconds: float = Field(ge=0, allow_inf_nan=False, description="Inclusive composition time.")
    end_seconds: float = Field(gt=0, allow_inf_nan=False, description="Exclusive composition time (for videos, derived from source window / playback_rate if omitted or matched).")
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
    source_start_seconds: float | None = Field(default=None, ge=0.0, allow_inf_nan=False, description="Required for video snapshots: source in-point in seconds.")
    source_end_seconds: float | None = Field(default=None, gt=0.0, allow_inf_nan=False, description="Required for video snapshots: source out-point in seconds.")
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
    source_id: UUID = Field(description="Uploaded video asset_id or prepared video snapshot_id from this project.")
    timestamps_seconds: list[float] | None = Field(
        default=None,
        min_length=1,
        max_length=6,
        description="Optional specific timestamps in seconds (up to 6). Omit to sample 4–5 evenly spaced frames with normalized coordinate grid.",
    )


class GenerateImageArgs(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)
    prompt: str = Field(min_length=1, max_length=2000, description="Describe the image and its narrative purpose.")
    svg: str | None = Field(default=None, min_length=1, max_length=20000,
                            description="For vector artwork only, an original self-contained SVG.")
    evidence_snapshot_id: UUID | None = Field(default=None, description="Verified project webpage for brand facts.")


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
        description="Recipe ID from get_sfx. Omit to inherit the recipe from base_clip_id.",
    )
    params: dict[str, float | int] | None = Field(
        default=None,
        description="Overrides declared by get_sfx, merged over recipe defaults or base_clip_id.",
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
                raise ValueError("Select a DSP recipe from get_sfx. Place recordings with insert_audio.")
            if self.recipe_id and self.recipe_id != recipe:
                raise ValueError("sfx_id and recipe_id must select the same recipe.")
            self.recipe_id = recipe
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


class InsertMotionBlockArgs(SelectedMotionBlock):
    start_seconds: float = Field(ge=0, allow_inf_nan=False, description="Inclusive start time on timeline.")
    end_seconds: float = Field(gt=0, allow_inf_nan=False, description="Exclusive end time on timeline.")
    resources: list[UUID] | None = Field(
        default=None, max_length=16,
        description="Ordered image or captured webpage snapshot IDs matching the slots returned by get_blocks.",
    )
    view_id: str | None = Field(
        default=None, max_length=120,
        description="Optional view_id when passing a webpage snapshot in resources.",
    )

    @model_validator(mode="after")
    def check_range(self):
        if self.end_seconds <= self.start_seconds:
            raise ValueError("end_seconds must exceed start_seconds.")
        return self


class MotionBlockPatch(BaseModel):
    model_config = ConfigDict(extra="forbid")
    clip_id: str = Field(min_length=1, max_length=64)
    props_patch: dict[str, Any] = Field(
        min_length=1,
        description="Partial props for the existing block. Inspect its schema with get_blocks.",
    )


class UpdateMotionBlockArgs(BaseModel):
    model_config = ConfigDict(extra="forbid")
    clip_id: str | None = Field(default=None, min_length=1, max_length=64, description="Target clip_id for a single update.")
    props_patch: dict[str, Any] | None = Field(
        default=None,
        min_length=1,
        description="Partial props for a single block update. Inspect its schema with get_blocks.",
    )
    patches: list[MotionBlockPatch] | None = Field(
        default=None,
        min_length=1,
        max_length=16,
        description="Batch list of {clip_id, props_patch} updates applied atomically in one version.",
    )

    @model_validator(mode="after")
    def _validate_patch(self):
        if self.patches:
            return self
        if not self.clip_id or not self.props_patch:
            raise ValueError("Provide either (clip_id and props_patch) or a non-empty patches list.")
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
    override_block_styles: bool = Field(
        default=True,
        description="When true (default), strip per-block theme/accent/backdrop overrides so all motion blocks inherit the new style uniformly. Set false to keep existing local per-block overrides.",
    )
    update_captions: bool = Field(
        default=True,
        description="When true (default), update derived captions to match the style's caption tokens while preserving independent user-edited captions and non-caption text.",
    )
    update_transitions: bool = Field(
        default=False,
        description="When true, also switch existing adjacent scene transitions to the preset's default_transition. Defaults to false.",
    )


class InsertTextArgs(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)
    text: str | None = Field(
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
    background_mode: TextBackgroundMode | None = Field(default=None, description="Optional background wrap mode ('pill' for tight text-hugging capsule, 'line' for per-line chips, 'box' for full safe-area banner — never use 'box' for captions).")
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
        if has_text == has_audio:
            raise ValueError("Provide either direct text (with start_seconds/end_seconds) or from_audio_clip_id, not both.")
        if has_text:
            if self.start_seconds is None or self.end_seconds is None:
                raise ValueError("Direct text mode requires both start_seconds and end_seconds.")
            if self.end_seconds <= self.start_seconds:
                raise ValueError("end_seconds must exceed start_seconds.")
        else:
            if self.start_seconds is not None or self.end_seconds is not None:
                raise ValueError("from_audio_clip_id mode derives cue timings automatically; omit start_seconds/end_seconds.")
        return self


class EditTextArgs(BaseModel):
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
    text: str | None = Field(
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
        description="Optional background wrap mode: 'pill' (recommended tight text-hugging rounded capsule), 'line' (per-line tight chips), or 'box' (fills entire layout safe-area box — never use 'box' for captions).",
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
        if self.text is not None and self.scope != "clip":
            raise ValueError("Editing text content requires scope='clip'.")
        if self.clear_background and self.background is not None:
            raise ValueError("Provide either background or clear_background=True, not both.")
        return self


class SaveCompositionAsSkillArgs(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)
    name: str = Field(
        min_length=2, max_length=64,
        description="Kebab-case Skill slug (e.g. 'oxvalue-promo-blueprint') shown in the / SkillPicker.",
    )
    description: str = Field(
        min_length=4, max_length=400,
        description="Short description of the multi-act style, pacing, and ideal remake use case.",
    )


class InspectTimelineArgs(BaseModel):
    model_config = ConfigDict(extra="forbid")
    offset: int = Field(default=0, ge=0, description="First clip index, starting at zero.")


class ClipArgs(BaseModel):
    model_config = ConfigDict(extra="forbid")
    clip_id: str = Field(min_length=1, max_length=64)


class ExtendStillArgs(ClipArgs):
    seconds: float = Field(gt=0, allow_inf_nan=False, description="Additional seconds of the final still.")


class BindClipSourceArgs(ClipArgs):
    source_id: UUID = Field(description="Fixed project snapshot to bind to this pending media clip.")


class SplitClipArgs(ClipArgs):
    time: float = Field(
        gt=0, allow_inf_nan=False, description="Seconds from the start of this clip."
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


def _editor_tool(name, description, args, key, *, receipt_kind=None):
    return ChatTool(
        name,
        description,
        args,
        terminal=False,
        batchable=True,
        quiet_interim=name not in _MILESTONE_SPEECH_EDITOR_TOOLS,
        independent_media=name in {"generate_voice", "generate_music", "generate_image", "generate_sfx"},
        snapshot_read=name in {"inspect_timeline", "inspect_clip"},
        presentation=ToolPresentation(
            kind="read",
            active_key="chat.activity." + key,
            done_key="chat.activity." + key + "Done",
            receipt_kind=receipt_kind,
        ),
    )


EDITOR_TOOLS = (
    _editor_tool("insert_visual_component", "Insert a 0.5–15s custom motion scene. Use replace_clip_id to preserve adjacent transitions, items for an atomic batch, or transparent background for an overlay. Use a default-exported TSX module or a complete registered project. Keep titles and captions native.",
                 InsertVisualComponentArgs, "insertVisualComponent"),
    _editor_tool("update_visual_component", "Update one custom motion scene. Use props_patch for copy, size or color. Replace the code or files for structural changes.",
                 UpdateVisualComponentArgs, "updateVisualComponent"),
    _editor_tool(
        "create_video",
        "Create the first editable draft. In shots, arrange custom TSX (visual_component), fixed media, titles and native blocks (block_id + props) in playback order. Native blocks support narration, resources and transitions to an adjacent native block.",
        CreateVideoArgs, "createVideo",
    ),
    _editor_tool(
        "instantiate_skill_blueprint",
        "Instantiate a bound slot_blueprint_v1 Skill into a fresh editable multi-act Composition by filling every act's replaceable slots (fresh copy, metrics, webpage/image resources, and per-act narration). Adapts act durations to measured narration + breathing room and re-anchors SFX automatically.",
        InstantiateSkillBlueprintArgs, "instantiateSkill",
    ),
    _editor_tool(
        "save_composition_as_skill",
        "Save the current multi-act Composition as an owner-scoped reusable Skill (SKILL.md + privacy-stripped references/blueprint.json) that appears immediately in the / SkillPicker for future remakes.",
        SaveCompositionAsSkillArgs, "saveSkill",
        receipt_kind="skill_saved",
    ),
    _editor_tool(
        "extend_still", "Extend the closing static image, shape or title by additional seconds. Other tracks retain their duration.",
        ExtendStillArgs, "extendStill",
    ),
    _editor_tool(
        "export_video", "Export the selected, previewed version as a formal 1080p MP4 and automatically deliver it directly to Chat.",
        ExportVideoArgs, "exportVideo",
    ),
    _editor_tool("bind_clip_source", "Bind a fixed project snapshot to a pending voice or image clip. Preserve timing and layout; inspect the saved version before export.",
                 BindClipSourceArgs, "bindClipSource"),
    _editor_tool(
        "insert_visual",
        "Place a fixed project image OR video snapshot above existing footage for a timeline window (supports PiP presets, split-screen, custom normalized box, source crop, rounded corners/border/shadow, blend_mode, mirror flip, video source window and playback_rate). Use the returned clip_id for later update_visual, animate_object, or set_mask refinements.",
        InsertVisualArgs, "insertVisual",
    ),
    _editor_tool(
        "update_visual",
        "Patch appearance on one existing visual clip in place (layout_preset/box, crop, corner_radius, border, shadow, blend_mode, flip_x/flip_y, opacity, fit, or video muted/gain_db) without touching untouched fields, keyframes, or clip_id.",
        UpdateVisualArgs, "updateVisual",
    ),
    _editor_tool(
        "set_layer_order",
        "Move a visual clip's stacking layer ('above'/'below' a reference_clip_id, 'to_back', or 'below_captions'), splitting its track automatically when needed while protecting subtitles.",
        SetLayerOrderArgs, "setLayerOrder",
    ),
    _editor_tool(
        "animate_object",
        "Create, update, or clear clip-local second-based keyframes on any visual/audio property (transform.position relative offset px, transform.scale/rotation absolute, opacity, filter.blur/motion_blur/bloom, color_grade.intensity/saturation, mask.progress/center/size/feather, audio.gain) with easing presets or cubic-bezier curves. Preserves other animated properties on the clip.",
        AnimateObjectArgs, "animateObject",
    ),
    _editor_tool(
        "set_mask",
        "Apply or clear a declarative geometric mask (rect, circle, ellipse, pill, linear_wipe, polygon, or none) with normalized center/size, feather_px, angle_deg, invert, and optional wipe_in_seconds/wipe_out_seconds compiled into standard mask.progress keyframes.",
        SetMaskArgs, "setMask",
    ),
    _editor_tool(
        "set_clip_speed",
        "Change a clip's playback_rate (0.25x slow-motion to 4.0x fast-forward) with preserve_pitch (default true) and optional ripple shift. Works uniformly across video, audio, text, image, shape, and motion blocks while scaling clip keyframes.",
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
        "insert_audio", "Place fixed audio on the current timeline at original speed. Set the level using gain_db.",
        InsertAudioArgs, "insertAudio",
    ),
    _editor_tool(
        "edit_audio_clip",
        "Update absolute gain_db (e.g. -24 to -26 dB for BGM under narration, -17 to -13 dB for SFX accents), replace source_id, and/or set smooth fade_in_seconds, fade_out_seconds, or duck_windows (compiled to audio.gain keyframes) on one existing audio clip only, preserving object_id and all other clips. "
        "For relative gain requests (e.g. '-3 dB'), compute once from the pre-turn clip gain_db and check already_saved_this_turn so the delta is never applied twice.",
        EditAudioClipArgs, "editAudioClip",
    ),
    _editor_tool(
        "generate_sfx",
        "Synthesize a deterministic stereo sound effect using the recipe and parameters returned by get_sfx. "
        "When a composition already exists, pass either place_at_seconds for onset or align_peak_at_seconds for a cut (and optional gain_db) to synthesize and place onto the effect track in one atomic step. "
        "Use target_duration_ms to fit a shot or tune to transpose, shape the envelope, and adjust the room. Pass base_clip_id to revise an existing SFX clip while inheriting its recipe and seed. Returns acoustic metrics (duration_ms, peak_offset_ms, spectral_centroid_hz, peak_dbfs); align peak_offset_ms with visual sync cues (typical peak ~-2 dBFS; place at -14 to -10 dB under narration).",
        GenerateSfxArgs, "generateSfx",
    ),
    _editor_tool(
        "insert_motion_block",
        "Insert the selected native motion block below captions using the validated props from get_blocks. "
        "Pass captured webpage or image snapshot IDs in resources for product_showcase, device_mockup (primary then mobile), optional chat result, or CTA logo.",
        InsertMotionBlockArgs, "insertMotionBlock",
    ),
    _editor_tool(
        "update_motion_block",
        "Patch declarative props on one existing motion_block clip only (e.g. entrance_duration_s, backdrop_style, camera_preset, callout_steps, cursor, highlight_at_s, items[].reveal_at_s, theme), leaving all other tracks and clips unchanged. Check already_saved_this_turn props_before/after before relative adjustments.",
        UpdateMotionBlockArgs, "updateMotionBlock",
    ),
    _editor_tool(
        "set_composition_style",
        "Atomically apply a first-class orthogonal visual style preset (institutional_dark, swiss_paper, vox_editorial, kinetic_anime) across the entire composition — updating canvas background, motion block inheritance, derived captions (never touching independent captions or non-caption text), and optional transitions while leaving all audio tracks untouched.",
        SetCompositionStyleArgs, "setCompositionStyle",
    ),
    _editor_tool(
        "insert_text",
        "Insert a native TextObject title/overlay/caption clip (direct text with start_seconds/end_seconds, supporting '\\n' bilingual lines) OR generate a full aligned derived caption track from an existing aligned audio/speech/video clip (from_audio_clip_id). Supports safe-area position presets and all registered presets in get_text_presets (including karaoke_focus with word-level timings).",
        InsertTextArgs, "insertText",
    ),
    _editor_tool(
        "edit_text",
        "Atomically edit native TextObject content (scope='clip'), safe-area position, and/or style/preset across scope='clip', 'track', or 'all_derived_captions' using the registered presets in get_text_presets. With scope='all_derived_captions', strictly preserves independent user-edited captions, non-caption text, and all audio tracks.",
        EditTextArgs, "editText",
    ),
    _editor_tool(
        "set_transition",
        "Add or update a centered transition ('crossfade', 'whip_pan', 'wipe_reveal', 'zoom_through', or 'iris_focus') between two adjacent full-canvas opaque clips (including opaque motion blocks with show_backdrop=True) on the same visual track.",
        SetTransitionArgs, "setTransition",
    ),
    _editor_tool(
        "generate_image", "Create and review one image. Returns the actual pixels and a fixed project source.",
        GenerateImageArgs, "visualAssets",
    ),
    _editor_tool(
        "generate_voice",
        "Record one standalone narration clip using a permanent library voice_id (from search_voices/design_voice). For new promos, let create_video synthesize scene voiceovers in one call instead of calling generate_voice first; use generate_voice only for re-recording an existing clip or when the user explicitly requests one continuous unsegmented voice track.",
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
        "generate_music",
        "Generate instrumental BGM (via MiniMax /music_generation when prompt is provided and MiniMax is configured, saving permanently into the music library with tags/style/BPM/LUFS, or local programmatic synth fallback). Call search_music first to reuse existing tracks.",
        GenerateMusicArgs,
        "musicPrepare",
    ),
    _editor_tool(
        "inspect_timeline",
        "Read scenes with stable scene IDs and time windows, clips in timeline order, their tracks, scene numbers, source windows and spatial object IDs.",
        InspectTimelineArgs,
        "inspectClips",
    ),
    _editor_tool(
        "inspect_clip",
        "Inspect one clip, its layout, transform, whole-object scale and position keyframes (clip-local ticks) and same-track neighbors on the current version.",
        ClipArgs,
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
        SplitClipArgs,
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
    if t.name == "remove_clip" or t.params_model in (
        SplitClipArgs, TrimClipArgs, MoveClipArgs, TranslateArgs, ScaleArgs, SetKeyframeArgs,
        InsertVisualArgs, UpdateVisualArgs, SetLayerOrderArgs, AnimateObjectArgs, SetMaskArgs,
        SetClipSpeedArgs, SetColorGradeArgs,
        InsertAudioArgs, EditAudioClipArgs, InsertMotionBlockArgs, UpdateMotionBlockArgs,
        InsertVisualComponentArgs, UpdateVisualComponentArgs,
        SetCompositionStyleArgs, InsertTextArgs, EditTextArgs, SetTransitionArgs, ExtendStillArgs, BindClipSourceArgs,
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


def validate_motion_block_translate(
    obj: MotionBlockObject, *, x: float, y: float, width: float, height: float
) -> None:
    """Keep region-select micro-adjustments working while preventing off-canvas clipping."""
    if abs(x) > width * 0.15 or abs(y) > height * 0.15:
        raise ValueError(
            "Translation would shift the full-frame motion_block outside safe canvas bounds."
        )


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


async def _resolve_aligned_caption_cues(db, project, content, audio_clip) -> list[dict[str, Any]]:
    """Resolve aligned sentence/word cues for insert_text(from_audio_clip_id=...)."""
    from app.editing.alignment import NarrationPayload, narration_words
    from app.editing.caption_timing import chunk_timed_words, words_in_window
    from app.editing.source_selection import source_sentences
    from app.editing.timing import seconds_to_ticks, source_ticks_to_output_ticks
    from app.models.tables import NarrationAlignment, SourceSnapshot

    obj = audio_clip.object
    if not isinstance(obj, (AudioObject, SpeechObject, VideoObject)):
        raise ValueError(
            f"Clip {audio_clip.clip_id!r} is not an audio, speech, or video clip."
        )
    if audio_clip.source is None or audio_clip.source.source_range is None:
        raise ValueError(
            f"Clip {audio_clip.clip_id!r} has no bound source media window. "
            "Align the recording first or pass direct text with start_seconds/end_seconds."
        )
    src = audio_clip.source
    sr = src.source_range
    timebase = content.settings.timebase

    def sentence_cues(sentence_id, words, *, alignment=None, script_offset=0):
        start_s, end_s = sr.start / SOURCE_TIMEBASE, sr.end / SOURCE_TIMEBASE
        script_offset += sum(len(w["text"]) for w in words if w["end_s"] <= start_s and w["start_s"] < start_s)
        visible = words_in_window(words, start_s, end_s)
        cues = []
        index = 0
        for phrase in chunk_timed_words(visible, verbatim=True):
            assert phrase.word_timings is not None
            tokens = visible[index:index + len(phrase.word_timings)]
            raw_text = "".join(w["text"] for w in tokens)
            leading = len(raw_text) - len(raw_text.lstrip())
            text_start = script_offset + leading
            source_start = seconds_to_ticks(phrase.time_begin_ms / 1000)
            source_end = seconds_to_ticks(phrase.time_end_ms / 1000)
            out_start = audio_clip.range.start + source_ticks_to_output_ticks(source_start - sr.start, timebase)
            out_end = audio_clip.range.start + source_ticks_to_output_ticks(source_end - sr.start, timebase)
            script_offset += len(raw_text)
            index += len(tokens)
            if out_end <= out_start:
                continue
            if isinstance(obj, SpeechObject):
                whole = phrase.text == obj.text and (out_start, out_end) == (audio_clip.range.start, audio_clip.range.end)
                caption = CaptionDerivation(
                    speech_object_id=obj.object_id, source_text_digest=speech_text_digest(obj.text),
                    alignment=alignment.algorithm, narration_alignment_id=alignment.id,
                    narration_content_digest=alignment.content_digest, sentence_id=sentence_id,
                    text_start=None if whole else text_start, text_end=None if whole else text_start + len(phrase.text),
                )
            else:
                caption = SourceCaptionDerivation(
                    snapshot_id=src.snapshot_id, snapshot_digest=src.snapshot_digest, sentence_id=sentence_id,
                    source_range=TimeRange(start=source_start, end=source_end),
                    source_text_digest=speech_text_digest(phrase.text),
                    alignment=alignment.algorithm if alignment else "faster-whisper-source-v1",
                    narration_alignment_id=alignment.id if alignment else None,
                    narration_content_digest=alignment.content_digest if alignment else None,
                )
            timings = []
            offset = -leading
            for word, (begin, end) in zip(tokens, phrase.word_timings, strict=True):
                token = word["text"]
                timings.append({
                    "start_s": begin, "end_s": end,
                    "text_start": offset + len(token) - len(token.lstrip()),
                    "text_end": offset + len(token.rstrip()),
                })
                offset += len(token)
            cues.append({
                "sentence_id": sentence_id, "text": phrase.text, "output_start": out_start,
                "output_end": out_end, "caption": caption, "word_timings": timings,
            })
        return cues

    def narration_cues(row):
        payload = NarrationPayload.model_validate(row.payload)
        return [
            cue for sentence in payload.sentences
            for cue in sentence_cues(
                sentence.sentence_id, narration_words(sentence), alignment=row,
                script_offset=0 if isinstance(obj, SpeechObject) and obj.text == sentence.text else sentence.text_start,
            )
        ]

    # 1. SpeechObject with explicit NarrationAlignmentRef
    if isinstance(obj, SpeechObject):
        if obj.alignment is None:
            raise ValueError(
                f"Speech clip {audio_clip.clip_id!r} has no narration alignment yet. "
                "Call align_recording first or pass direct text with start_seconds/end_seconds."
            )
        alignment_row = await db.scalar(
            select(NarrationAlignment).where(
                NarrationAlignment.id == obj.alignment.alignment_id,
                NarrationAlignment.owner_id == project.user_id,
                NarrationAlignment.status.in_(("READY", "ALIGNED")),
            )
        )
        if alignment_row is None or not alignment_row.payload:
            raise ValueError(
                f"Narration alignment for speech clip {audio_clip.clip_id!r} is not READY/ALIGNED yet."
            )
        return narration_cues(alignment_row)

    # 2. Audio/Video clip with a READY or ALIGNED NarrationAlignment row for its snapshot
    alignment_rows = list(
        await db.scalars(
            select(NarrationAlignment)
            .where(
                NarrationAlignment.owner_id == project.user_id,
                NarrationAlignment.audio_snapshot_id == src.snapshot_id,
                NarrationAlignment.status.in_(("READY", "ALIGNED")),
            )
            .order_by(NarrationAlignment.created_at.desc())
        )
    )
    alignment_row = next(
        (r for r in alignment_rows if r.status == "READY"),
        alignment_rows[0] if alignment_rows else None,
    )
    if alignment_row is not None and alignment_row.payload:
        cues = narration_cues(alignment_row)
        if cues:
            return cues

    # 3. Fallback: SourceSnapshot.meta ASR words (uploaded video/audio ASR)
    snapshot = await db.scalar(
        select(SourceSnapshot).where(
            SourceSnapshot.id == src.snapshot_id,
            SourceSnapshot.owner_id == project.user_id,
        )
    )
    raw_words = ((snapshot.meta or {}).get("words") if snapshot is not None else None) or []
    if snapshot is not None and raw_words and snapshot.duration_ticks:
        sentences = source_sentences(raw_words, duration_ticks=int(snapshot.duration_ticks))
        cues = [cue for sentence in sentences for cue in sentence_cues(sentence.sentence_id, sentence.words)]
        if cues:
            return cues

    raise ValueError(
        f"Clip {audio_clip.clip_id!r} has no READY/ALIGNED narration alignment or ASR word transcript. "
        "Call align_recording first, or call insert_text with direct text and start_seconds/end_seconds."
    )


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
        **({"block_id": obj.block_id, "block_version": obj.block_version, "props": obj.props,
            "resources": [r.model_dump(mode="json") for r in obj.resources]}
           if obj.kind == "motion_block" else {}),
        **({"producer": obj.producer, "program_digest": obj.program_digest(), "props": obj.project.props,
            "props_schema": obj.project.props_schema} if obj.kind == "generator" and obj.project else {}),
        **text_fields,
        **({"text": obj.text, "language": obj.language, "voice_id": obj.voice_id,
            "alignment_id": str(obj.alignment.alignment_id) if obj.alignment else None}
           if obj.kind == "speech" else {}),
    }


class _IdempotentNoOpEdit(Exception):
    """Raised when an edit request already matches the current clip state."""


async def edit_clip(
    db, *, name, project, opening_id, conversation_id, call_id, base, args, inspected_version=None, observed_preview=None
):
    from app.chat.service import TurnStopped, _lock_turn_for_transcript_write

    opening = await _lock_turn_for_transcript_write(db, opening_id)
    if opening.conversation_id != conversation_id or opening.role != "user":
        raise ValueError("The editing request is unavailable.")
    if name == "remove_clip" and type(args) is ClipArgs:
        args = TemporalTargetArgs(clip_id=args.clip_id)
    if name not in WRITE_TOOLS or not isinstance(args, WRITE_TOOLS[name].params_model):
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
    if isinstance(args, (InsertVisualComponentArgs, UpdateVisualComponentArgs)):
        from app.editing.edits import apply_ops

        items = args.items if isinstance(args, InsertVisualComponentArgs) and args.items else [args]
        candidate, receipts = content, []
        touched = set()
        for i, item in enumerate(items):
            target_id = item.clip_id if isinstance(item, UpdateVisualComponentArgs) else item.replace_clip_id
            if target_id and (target_id not in clips or target_id in touched):
                raise ValueError("Choose a distinct existing visual clip for each replacement.")
            clip_id = target_id or f"clp_{identity.hex}" + (f"_{i}" if i else "")
            touched.add(clip_id)
            writes, receipt, digests = await visual_component_ops(
                db, owner_id=project.user_id, project_id=project.id, content=candidate, args=item,
                clip_id=clip_id, scene_id=getattr(item, "scene_id", None), target=clips.get(target_id),
            )
            ops.extend(writes)
            receipts.append(receipt)
            if i + 1 < len(items):
                candidate = apply_ops(candidate, writes, digests)
        extra = {"items": receipts} if getattr(args, "items", None) else receipts[0]
    elif isinstance(args, BindClipSourceArgs):
        from app.tools.video.export import bind_clip_source_ops

        target = clips.get(args.clip_id)
        ops = await bind_clip_source_ops(db, project, content, target, args.source_id)
    elif isinstance(args, InsertVisualArgs):
        from app.editing.advanced_ops import build_insert_visual_ops
        from app.editing.revisions import fixed_visual_ops
        from app.models.tables import Asset, SourceSnapshot

        # Older upload snapshots record the owning Asset but have no birth-project field.
        legacy_asset = select(Asset.id).where(Asset.user_id == project.user_id, Asset.project_id == project.id)
        source = await db.scalar(select(SourceSnapshot).where(
            SourceSnapshot.id == args.source_id,
            SourceSnapshot.owner_id == project.user_id,
            SourceSnapshot.kind.in_(("image", "video")),
            (SourceSnapshot.origin_project_id == project.id)
            | (SourceSnapshot.origin_project_id.is_(None) & SourceSnapshot.asset_id.in_(legacy_asset)),
        ))
        if source is None or not source.storage_key:
            raise ValueError("Select a fixed image or video snapshot from this project.")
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
                source_start_seconds=args.source_start_seconds,
                source_end_seconds=args.source_end_seconds,
                muted=args.muted,
                gain_db=args.gain_db,
                playback_rate=args.playback_rate,
                preserve_pitch=args.preserve_pitch,
            )
            extra.update(visual_extra)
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
    elif isinstance(args, InsertAudioArgs):
        from app.editing.revisions import fixed_audio_ops
        from app.editing.sources import snapshot_accessible_in_project
        from app.editing.timing import output_ticks_to_source_ticks, source_ticks_to_output_ticks
        from app.models.tables import SourceSnapshot

        from app.tools.video.library_sfx import freeze_library_sfx
        snapshot = (await freeze_library_sfx(db, project, args.sfx_slug) if args.sfx_slug
                    else await db.get(SourceSnapshot, args.source_id))
        if (
            not snapshot_accessible_in_project(
                snapshot, owner_id=project.user_id, project_id=project.id, kind="audio"
            )
            or not snapshot.duration_ticks
        ):
            raise ValueError("Select a fixed audio source from the current project.")
        start = _ticks(args.start_seconds, rate)
        source_start = (
            output_ticks_to_source_ticks(_ticks(args.source_start_seconds, rate), rate)
            if args.source_start_seconds > 0
            else 0
        )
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
        if not start < end <= limit:
            raise ValueError("The audio must fit the source and the current composition duration.")
        meta = snapshot.meta or {}
        origin = meta.get("origin") or {}
        is_music = (
            origin.get("kind") in {"programmatic_score", "library_music"}
            or bool(meta.get("music"))
        )
        role = "music" if is_music else (
            "dialogue" if origin.get("video_narration_hash") else "effect"
        )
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
        else:
            track_id = f"trk_editor_{role}"
            track = next((t for t in content.timeline.tracks if t.track_id == track_id), None)
            if track and (track.kind != "audio" or track.role != role):
                raise ValueError("The destination track has a different role.")
        if role == "music":
            music = music_clips_for_window(
                settings=content.settings, start=start, end=end, source_id=snapshot.id, digest=snapshot.digest,
                source_ticks=snapshot.duration_ticks, id_stem=identity.hex, gain_db=args.gain_db,
                fade_in_seconds=args.fade_in_seconds, fade_out_seconds=args.fade_out_seconds,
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
            from app.editing.sources import snapshot_accessible_in_project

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
    elif isinstance(args, InsertMotionBlockArgs):
        from app.chat.editor_create import resolve_motion_block_resources
        from app.editing.edits import AddScene
        from app.editing.revisions import motion_block_ops
        from app.editing.schemas import Scene
        from app.editing.timing import seconds_to_ticks

        start = _ticks(args.start_seconds, rate)
        end = _ticks(args.end_seconds, rate)
        limit = max([c.range.end for _, c in entries] + [scene.range.end for scene in content.scenes] + [0])
        max_cap = seconds_to_ticks(180.0, rate)
        gap_cap = seconds_to_ticks(2.0, rate)
        if not (0 <= start < end <= max_cap):
            raise ValueError("The motion block window must stay within 0–180 seconds.")
        if limit > 0 and start > limit + gap_cap:
            raise ValueError(
                f"The motion block starts too far past the current timeline end ({limit / rate:g}s); "
                "keep empty gaps at most 2 seconds."
            )
        props, resolved_resources = await resolve_motion_block_resources(
            db,
            owner_id=project.user_id,
            project_id=project.id,
            block_id=args.block_id,
            props=args.props,
            resources=args.resources,
            view_id=args.view_id,
        )
        scene_ops = []
        scene_id = None
        if end > limit:
            if content.scenes:
                last_scene = max(content.scenes, key=lambda s: s.range.end)
                if start >= last_scene.range.end:
                    new_scene_id = f"scene_mg_{identity.hex[:8]}"
                    intent_label = str(
                        props.get("headline")
                        or props.get("title")
                        or props.get("brand_name")
                        or args.block_id
                    )[:120]
                    scene_ops.append(
                        AddScene(
                            op="add_scene",
                            scene=Scene(
                                scene_id=new_scene_id,
                                range=TimeRange(start=max(limit, last_scene.range.end), end=end),
                                intent=intent_label,
                            ),
                        )
                    )
                    scene_id = new_scene_id
                else:
                    scene_ops.append(
                        UpdateScene(
                            op="update_scene",
                            scene_id=last_scene.scene_id,
                            range=TimeRange(start=last_scene.range.start, end=end),
                        )
                    )
                    scene_id = last_scene.scene_id if last_scene.range.start <= start else None
        else:
            scene = next((s for s in content.scenes if s.range.start <= start and end <= s.range.end), None)
            scene_id = scene.scene_id if scene else None

        ops = [
            *scene_ops,
            *motion_block_ops(
                content,
                block_id=args.block_id,
                props=props,
                resources=resolved_resources,
                clip_id=f"clp_mg_{identity.hex}",
                object_id=f"obj_mg_{identity.hex}",
                scene_id=scene_id,
                start=start,
                end=end,
            ),
        ]
        extra["timeline_duration_seconds"] = max(limit, end) / rate
        if end > limit:
            extra["extended_timeline"] = True
    elif isinstance(args, SetCompositionStyleArgs):
        from app.editing.revisions import set_composition_style_ops

        ops, summary = set_composition_style_ops(
            content,
            preset_id=args.preset_id,
            accent_color=args.accent_color,
            canvas_bg=args.canvas_bg,
            backdrop_style=args.backdrop_style,
            theme=args.theme,
            override_block_styles=args.override_block_styles,
            update_captions=args.update_captions,
            update_transitions=args.update_transitions,
        )
        if not ops:
            raise ValueError("The composition already uses this exact visual style.")
        extra["style_summary"] = summary
        extra["style"] = summary["style"]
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
    elif isinstance(args, UpdateMotionBlockArgs):
        from app.chat.editor_create import resolve_motion_block_cue_phrases
        from app.editing.revisions import coerce_motion_block_props
        from app.editing.caption_timing import local_narration_window, measured_narration_cues
        from app.models.tables import SourceSnapshot
        from app.tools.video.narration import snapshot_narration_cues

        patch_items = (
            list(args.patches)
            if args.patches
            else [MotionBlockPatch(clip_id=args.clip_id or "", props_patch=args.props_patch or {})]
        )
        batch_changes: list[dict[str, Any]] = []
        for patch_item in patch_items:
            target = clips.get(patch_item.clip_id)
            if target is None or not isinstance(target.object, MotionBlockObject):
                raise ValueError(f"Select an existing motion_block clip to update ({patch_item.clip_id!r} not found).")
            merged_raw = {**target.object.props, **patch_item.props_patch}
            if {"headline", "words", "word_cues"} & patch_item.props_patch.keys() and "word_reveals_s" not in patch_item.props_patch:
                merged_raw.pop("word_reveals_s", None)
            # Resolve any authoring-time cue_phrase patches against overlapping narration cues.
            narration_text: str | None = None
            narration_cues: list[dict[str, Any]] | None = None
            narration_lead_s = 0.0
            spoken_seconds = None
            duration_s = (target.range.end - target.range.start) / rate
            for trk in content.timeline.tracks:
                if trk.kind != "audio" or trk.role != "dialogue":
                    continue
                for ac in trk.clips:
                    if ac.range.start < target.range.end and target.range.start < ac.range.end and ac.source:
                        snap = await db.get(SourceSnapshot, ac.source.snapshot_id)
                        if snap is None or snap.owner_id != project.user_id or snap.digest != ac.source.snapshot_digest:
                            raise ValueError("The dialogue source no longer matches the fixed recording.")
                        narration_text, narration_cues = await snapshot_narration_cues(db, snap)
                        source_start = ac.source.source_range.start / SOURCE_TIMEBASE if ac.source.source_range else 0
                        narration_lead_s = (ac.range.start - target.range.start) / rate - source_start
                        if ac.scene_id is None and narration_cues and all(c.get("words") for c in narration_cues):
                            measured = measured_narration_cues(narration_cues, snap.duration_ticks / SOURCE_TIMEBASE)
                            overlap_start = max(0, (ac.range.start - target.range.start) / rate)
                            overlap_end = (min(ac.range.end, target.range.end) - target.range.start) / rate
                            narration_text, narration_cues, narration_lead_s, spoken_seconds = local_narration_window(
                                measured, narration_lead_s - overlap_start, overlap_end - overlap_start,
                            )
                            narration_lead_s += overlap_start
                        break
                if narration_text:
                    break
            resolved_patch = resolve_motion_block_cue_phrases(
                target.object.block_id,
                merged_raw,
                narration=narration_text,
                cues=narration_cues,
                duration_s=duration_s,
                speech_lead_s=narration_lead_s,
                spoken_seconds=spoken_seconds,
                acoustic_edges=spoken_seconds is not None,
            )
            merged_props = coerce_motion_block_props(
                target.object.block_id,
                resolved_patch,
            )
            updated_obj = MotionBlockObject.model_validate({
                **target.object.model_dump(mode="json"),
                "props": merged_props,
            })
            if updated_obj.props == target.object.props:
                continue
            batch_changes.append({
                "clip_id": target.clip_id,
                "props_before": target.object.props,
                "props_after": updated_obj.props,
            })
            ops.append(UpdateClip(op="update_clip", clip_id=target.clip_id, object=updated_obj))
            owning_scene = next((s for s in content.scenes if s.scene_id == target.scene_id), None)
            if owning_scene and owning_scene.visual_description:
                ops.append(
                    UpdateScene(
                        op="update_scene",
                        scene_id=owning_scene.scene_id,
                        visual_description=owning_scene.visual_description,
                    )
                )
        if not ops:
            raise _IdempotentNoOpEdit("The motion block already has these prop values.")
        if len(batch_changes) == 1:
            extra["props_before"] = batch_changes[0]["props_before"]
            extra["props_after"] = batch_changes[0]["props_after"]
        else:
            extra["updated_blocks"] = [c["clip_id"] for c in batch_changes]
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
        if name == "translate" and isinstance(target.object, MotionBlockObject):
            validate_motion_block_translate(
                target.object,
                x=args.x,
                y=args.y,
                width=float(content.settings.width),
                height=float(content.settings.height),
            )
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
        elif name == "split_clip":
            cut = target.range.start + _ticks(args.time, rate)
            if not target.range.start < cut < target.range.end:
                raise ValueError("The cut must be strictly inside the selected clip.")
            # A short stable native id is also a useful handle in a later round.
            # Historical requests must reproduce their original store digest.
            right = target.clip_id[:56] + "_right"
            if right in clips or (previous and not prior):
                right = f"clp_{identity.hex}"
            op = SplitClip(
                op="split_clip",
                clip_id=target.clip_id,
                at=cut,
                new_clip_id=right,
                new_object_id=f"obj_{identity.hex}",
            )
            extra = {
                "left_clip_id": target.clip_id,
                "right_clip_id": right,
                "cut_seconds": cut / rate,
            }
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
        ops=ops or [op],
    )
    saved_content = content_of(saved)
    if name in {"remove_clip", "trim_clip"}:
        remaining = {c.clip_id for t in saved_content.timeline.tracks for c in t.clips}
        extra["removed_clip_ids"] = sorted(clips.keys() - remaining)
    saved_clips = [c for t in saved_content.timeline.tracks for c in t.clips if c != clips.get(c.clip_id)]
    origins = await _load_snapshot_origins(db, saved_clips)
    changed = [
        _clip_facts(t, c, saved_content, origins)
        for t in saved_content.timeline.tracks
        for c in t.clips
        if c != clips.get(c.clip_id)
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


def _component_error(exc):
    return ToolObservation(json.dumps({"error": str(exc), "source_repairable": exc.source_repairable,
                                       "clip_id": exc.clip_id, "program_digest": exc.program_digest}), ok=False)


async def execute_editor(turn, name, args, *, statements=()):
    from app.chat.editor_media import media_scope_error

    text = getattr(turn, "text", "")
    if error := media_scope_error(name, text, statements):
        return ToolObservation(error, ok=False, user_error=error)
    base = getattr(turn, "_video_base_ref", None)
    pin = getattr(turn, "_editor_output_pin", None) or {}
    if pin.get("unavailable"):
        return ToolObservation("Select an accessible output before continuing.", ok=False)
    if pin.get("output_id") and not base:
        return ToolObservation("Choose an editable version before changing this historical Output.", ok=False)
    if name == "instantiate_skill_blueprint":
        from app.models.schemas import ExternalSkillReference
        from app.skills.blueprint import instantiate_skill_blueprint

        bound = getattr(turn, "explicit_skill", None)
        if not isinstance(bound, ExternalSkillReference) or bound.skill_version_id != args.skill_version_id:
            return ToolObservation("Choose the blueprint from the bound external Skill version.", ok=False)

        if not turn.project or not turn.turn_id or not current_call_id():
            return ToolObservation("A project and persisted opening are required.", ok=False)
        try:
            result = await instantiate_skill_blueprint(
                turn=turn, args=args, call_id=current_call_id()
            )
            return ToolObservation(
                json.dumps(result),
                version_saved=True,
            )
        except ValueError as exc:
            return ToolObservation(str(exc), ok=False, user_error=str(exc))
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
        from app.models.schemas import AssetType, MediaInput, MediaInputType
        from app.models.tables import Asset, SourceSnapshot
        from app.providers.storage import download_to_temp

        if not turn.project:
            return ToolObservation("A project is required to inspect source frames.", ok=False)
        async with AsyncSessionLocal() as db:
            legacy_asset = select(Asset.id).where(
                Asset.user_id == turn.project.user_id,
                Asset.project_id == turn.project.id,
            )
            snap = await db.scalar(
                select(SourceSnapshot).where(
                    SourceSnapshot.id == args.source_id,
                    SourceSnapshot.owner_id == turn.project.user_id,
                    SourceSnapshot.kind == "video",
                    (SourceSnapshot.origin_project_id == turn.project.id)
                    | (SourceSnapshot.origin_project_id.is_(None) & SourceSnapshot.asset_id.in_(legacy_asset)),
                )
            )
            storage_key: str | None = None
            duration_s: float = 0.0
            meta: dict[str, Any] = {}
            resolved_kind = "snapshot"
            if snap is not None and snap.storage_key:
                storage_key = snap.storage_key
                duration_s = float(snap.duration_ticks or 0) / SOURCE_TIMEBASE
                meta = snap.meta or {}
            else:
                asset = await db.scalar(
                    select(Asset).where(
                        Asset.id == args.source_id,
                        Asset.user_id == turn.project.user_id,
                        Asset.project_id == turn.project.id,
                        Asset.type == AssetType.VIDEO,
                    )
                )
                if asset is None or not asset.file_url:
                    return ToolObservation(
                        "Select a video asset or prepared video snapshot from this project.",
                        ok=False,
                    )
                resolved_kind = "asset"
                storage_key = asset.file_url
                meta = asset.meta or {}
                duration_s = float(meta.get("duration") or meta.get("duration_seconds") or 0.0)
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
            "duration_seconds": round(duration_s, 3),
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
                    "note": "Source frames were already shown in an earlier round and compacted for context budget; do not re-inspect this unchanged source.",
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
            except ComponentError as exc:
                return _component_error(exc)
            except ValueError as exc:
                return ToolObservation(str(exc), ok=False, user_error=str(exc))
    if not base and turn.project is not None and name == "generate_sfx":
        from app.chat.editor_media import execute_generate_sfx

        try:
            return await execute_generate_sfx(turn, args, None, None)
        except (ValueError, PermissionError) as exc:
            return ToolObservation(str(exc), ok=False, user_error=str(exc))
    if not base and turn.project is not None and name in {"generate_music", "generate_voice", "generate_image"}:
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
                if (group and isinstance(args, (InsertAudioArgs, InsertVisualArgs, BindClipSourceArgs)) and
                        getattr(turn, "_generated_in_response", {}).get(str(args.source_id)) == group):
                    raise ValueError("Use the fixed source returned by generation in the next response.")
                previous_write = getattr(turn, "_batch_commit", None)
                if group and previous_write and previous_write[0] == group:
                    base = previous_write[1]
                    target_id = getattr(args, "clip_id", None) or getattr(args, "id", None)
                    target_ids = {target_id}
                    if isinstance(args, TemporalTargetArgs):
                        target_ids.update(args.clip_ids or [])
                    if isinstance(args, InsertVisualComponentArgs):
                        target_ids.update(item.replace_clip_id for item in args.items or [args])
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
                recent = getattr(turn, "_editor_recent", {})
                focused = (
                    dict(recent.get("clips", {}))
                    if recent.get("version_id") == result["base_version_id"]
                    else {}
                )
                for removed_id in result.get("removed_clip_ids", []):
                    focused.pop(removed_id, None)
                for clip in result["changed_clips"]:
                    entry = {
                        k: clip[k]
                        for k in ("clip_id", "object_id", "kind", "start_seconds", "end_seconds")
                    }
                    if clip.get("kind") == "motion_block":
                        entry["block_id"] = clip.get("block_id")
                        entry["props"] = clip.get("props")
                    elif clip.get("kind") == "audio":
                        entry["gain_db"] = clip.get("gain_db")
                        entry["has_gain_automation"] = clip.get("has_gain_automation")
                        if clip.get("source"):
                            entry["source_snapshot_id"] = clip["source"].get("snapshot_id")
                    elif clip.get("kind") == "text":
                        entry["text"] = clip.get("text")
                        entry["style"] = clip.get("style")
                        entry["caption_state"] = clip.get("caption_state")
                        entry["karaoke_active"] = clip.get("karaoke_active")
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
                        "arguments": args.model_dump(mode="json", exclude_none=True),
                    }
                    if isinstance(args, (InsertVisualComponentArgs, UpdateVisualComponentArgs)):
                        receipt["arguments"] = ({"items": [{k: r[k] for k in ("clip_id", "program_digest")} for r in result["items"]]}
                                                if "items" in result else {k: result[k] for k in ("clip_id", "program_digest")})
                    if name in {"split_clip", "trim_clip", "move_clip", "extend_still", "remove_clip"}:
                        receipt["target_before_seconds"] = result["target_before_seconds"]
                        receipt["target_after_seconds"] = {
                            c["clip_id"]: [c["start_seconds"], c["end_seconds"]]
                            for c in result["changed_clips"]
                        }
                    if name in {"translate", "scale"}:
                        receipt.update(transform_before=result["transform_before"], transform_after=result["transform_after"])
                    if name == "update_motion_block":
                        if "props_before" in result:
                            receipt.update(
                                clip_id=args.clip_id,
                                props_before=result["props_before"],
                                props_after=result["props_after"],
                            )
                        else:
                            receipt["updated_blocks"] = result.get("updated_blocks", [])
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
                    if name in {"insert_text", "edit_text"}:
                        receipt["text_summary"] = result["text_summary"]
                    if name == "set_transition":
                        if "transition" in result:
                            receipt["transition"] = result["transition"]
                        else:
                            receipt["transitions"] = result.get("transitions", [])
                    if name == "split_clip":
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
                return ToolObservation(json.dumps(result), version_saved=True)
            # The round snapshot predates writes in this native call group.
            # Keep same-batch inspection and preview aligned with the newly
            # committed head so a trailing inspect_clip never rewinds
            # turn._inspected_version back to the stale pre-batch version.
            batch_commit = getattr(turn, "_batch_commit", None)
            if (
                name in {"preview_range", "inspect_timeline", "inspect_clip"}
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
                    }
                else:
                    page = clips[args.offset : args.offset + 24]
                    next_offset = args.offset + len(page)
                    scope = {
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
                            "timebase": content.settings.timebase,
                            "source_timebase": SOURCE_TIMEBASE,
                            "clips": facts,
                        }
                    ),
                    valid_for_key=version_key,
                )
            if name == "save_composition_as_skill":
                from app.chat.activity_receipts import skill_saved_receipt
                from app.chat.editor_recovery import editor_lock_key
                from app.skills.blueprint import save_composition_as_skill

                if not turn.turn_id:
                    raise ValueError("A persisted turn is required.")
                await turn.db.execute(
                    select(func.pg_advisory_xact_lock(editor_lock_key(turn.turn_id)))
                )
                result = await save_composition_as_skill(
                    db,
                    owner_id=turn.project.user_id,
                    project_id=turn.project.id,
                    composition_id=composition.id,
                    version_id=version.id,
                    name=args.name,
                    description=args.description,
                    opening_id=turn.turn_id,
                    conversation_id=turn.conversation_id,
                    lock_on_session=False,
                )
                payload = dict(result)
                if payload.get("skill_version_id"):
                    payload["workbench_link"] = f"#workbench:skill/{payload['skill_version_id']}"
                return ToolObservation(
                    json.dumps(payload),
                    valid_for_key=version_key,
                    receipt=skill_saved_receipt(result),
                )
            if name == "generate_sfx":
                from app.chat.editor_media import execute_generate_sfx

                await db.close()
                return await execute_generate_sfx(turn, args, composition, version)
            if name in {"export_video", "generate_music", "generate_voice", "generate_image"}:
                from app.chat.editor_media import generate_media

                # Submission rechecks ownership and head in its own transaction.
                await db.close()
                return await generate_media(turn, name, args, composition, version, statements=statements)
            if name != "preview_range":
                raise ValueError("Unknown editor operation.")
            from app.editing.service import storyboard_block, video_version_read
            from app.providers.storage import get_project_upload_dir
            from app.tools.video.preview import (
                prepare_saved_video_scrub,
                saved_preview_media,
                snap_preview_range_to_transitions,
                source_framing,
            )

            playback_prefix = f"{get_project_upload_dir(turn.project.id, turn.project.user_id)}/previews"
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
                    r_win = await prepare_saved_video_scrub(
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
                        pv, version.id, content=comp_content_obj, playback_prefix=playback_prefix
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
            read = await prepare_saved_video_scrub(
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
                preview, version.id, content=content_of(version), playback_prefix=playback_prefix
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
        except ComponentError as exc:
            return _component_error(exc)
        except ValueError as exc:
            return ToolObservation(str(exc), ok=False, user_error=str(exc))
