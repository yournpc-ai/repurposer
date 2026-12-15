"""Caption tokens shared with video-spec. Fonts and word animation are independent."""

from __future__ import annotations

import json
from copy import deepcopy
from pathlib import Path
from typing import Annotated, Any, Literal

from pydantic import Field, StrictFloat, TypeAdapter
from typing_extensions import NotRequired, TypedDict

TextStylePresetId = Literal["clean", "outline", "yellow_pop", "glass", "subtitle_box", "label_strip"]
TextBackgroundMode = Literal["box", "pill", "line", "tape", "slant", "brush"]
TextTransform = Literal["none", "uppercase"]

KARAOKE_DEFAULT_HIGHLIGHT_COLOR = "#FACC15"
KARAOKE_ACTIVE_SCALE = 1.08

_HexColor = Annotated[str, Field(pattern=r"^#[0-9a-fA-F]{6}$")]
_Opacity = Annotated[StrictFloat, Field(ge=0, le=1)]
_Padding = Annotated[StrictFloat, Field(ge=0, le=120)]
_Offset = Annotated[StrictFloat, Field(allow_inf_nan=False)]


class TextBorderToken(TypedDict):
    color: _HexColor
    width: Annotated[StrictFloat, Field(ge=0, le=16)]


class TextStrokeToken(TypedDict):
    color: _HexColor
    width: Annotated[StrictFloat, Field(ge=0, le=64)]
    opacity: Annotated[_Opacity, Field(default=1.0)]


class TextShadowToken(TypedDict):
    color: _HexColor
    offset: Annotated[list[_Offset], Field(min_length=2, max_length=2)]
    blur: Annotated[StrictFloat, Field(ge=0, le=100)]
    opacity: Annotated[_Opacity, Field(default=0.5)]


class TextStylePresetToken(TypedDict):
    finish: NotRequired[Literal["chrome", "outline", "gradient_pill", "split_ink", "neon"]]
    color: _HexColor
    weight: Literal[400, 500, 600, 700, 800, 900]
    background: _HexColor | None
    background_mode: TextBackgroundMode
    background_opacity: _Opacity
    background_padding: Annotated[list[_Padding], Field(min_length=2, max_length=2)]
    background_radius: Annotated[StrictFloat, Field(ge=0, le=999)]
    border: TextBorderToken | None
    strokes: Annotated[list[TextStrokeToken], Field(max_length=8)]
    shadows: Annotated[list[TextShadowToken], Field(max_length=8)]
    text_transform: TextTransform
    secondary_line_scale: Annotated[StrictFloat, Field(ge=0.4, le=1)]
    secondary_line_opacity: Annotated[StrictFloat, Field(ge=0.2, le=1)]


# The same JSON ships with the self-contained API image and both TS consumers.
_data = json.loads(Path(__file__).with_suffix(".json").read_text(encoding="utf-8"))
_tokens = TypeAdapter(dict[TextStylePresetId, TextStylePresetToken])
TEXT_STYLE_PRESETS = _tokens.validate_python(_data["dark"])
_LIGHT_PRESETS = _tokens.validate_python({
    key: {**TEXT_STYLE_PRESETS[key], **patch} for key, patch in _data["light"].items()
})
STYLE_CAPTIONS = TypeAdapter(dict[str, TextStylePresetId]).validate_python(_data["captions"])


def resolve_text_preset_token(
    preset_id: TextStylePresetId, theme: Literal["dark", "light"] = "dark",
) -> TextStylePresetToken:
    if preset_id not in TEXT_STYLE_PRESETS:
        raise ValueError(f"unsupported text preset: {preset_id!r}")
    if theme == "light" and preset_id in _LIGHT_PRESETS:
        return deepcopy(_LIGHT_PRESETS[preset_id])
    return deepcopy(TEXT_STYLE_PRESETS[preset_id])


# Discovery metadata stays out of the composition and its content digest.
TEXT_STYLE_PRESET_CATALOG: dict[TextStylePresetId, dict[str, Any]] = {
    "clean": {
        "id": "clean", "name": "Clean", "name_zh": "净字幕",
        "category": "spoken", "moods": ["cinematic", "minimal"], "energy": "subtle",
        "visual_signature": "Soft white with a subtle shadow on dark scenes, clean ink on light scenes.",
        "use_for": ["Product films", "Cinematic dialogue"],
        "avoid": ["Fast changes in background contrast"],
    },
    "outline": {
        "id": "outline", "name": "Outline", "name_zh": "黑边白字",
        "category": "spoken", "moods": ["crisp", "talking_head"], "energy": "medium",
        "visual_signature": "Bold white text with a crisp dark outline that stays white on bright footage.",
        "use_for": ["Talking heads", "Busy moving footage"],
        "avoid": ["Delicate editorial typography"],
    },
    "yellow_pop": {
        "id": "yellow_pop", "name": "Yellow Pop", "name_zh": "黑边黄字",
        "category": "headline", "moods": ["bold", "social"], "energy": "high",
        "visual_signature": "Heavy yellow lettering with a dark outline for short, high-energy lines.",
        "use_for": ["Short-form hooks", "Emphatic phrases"],
        "avoid": ["Long passages of dialogue"],
    },
    "glass": {
        "id": "glass", "name": "Glass", "name_zh": "毛玻璃胶囊",
        "category": "spoken", "moods": ["modern", "product"], "energy": "subtle",
        "visual_signature": "A frosted dark or light capsule with a fine border and blurred backdrop.",
        "use_for": ["Product walkthroughs", "Bilingual captions"],
        "avoid": ["Covering important interface details"],
    },
    "subtitle_box": {
        "id": "subtitle_box", "name": "Subtitle Box", "name_zh": "半透黑底条",
        "category": "spoken", "moods": ["documentary", "classic"], "energy": "subtle",
        "visual_signature": "White subtitles on a translucent dark bar with gently rounded corners.",
        "use_for": ["Interviews", "Documentaries"],
        "avoid": ["Stacking multiple boxes over the subject"],
    },
    "label_strip": {
        "id": "label_strip", "name": "Label Strip", "name_zh": "行内贴纸条",
        "category": "annotation", "moods": ["editorial", "sharp"], "energy": "medium",
        "visual_signature": "Tight per-line strips in charcoal on dark scenes or highlighter yellow on light scenes.",
        "use_for": ["Editorial labels", "Key quotes"],
        "avoid": ["Long paragraphs"],
    },
}
