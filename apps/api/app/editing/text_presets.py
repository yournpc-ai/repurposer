"""Curated Top 10 text style presets (Final Cut Pro / Montage / CapCut essentials).

Typography is orthogonal to fonts: styles define fill, weight, backing, stroke,
shadow, and bilingual line hierarchy, while fonts (`font_id`) are chosen
independently.
"""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, Literal
from typing_extensions import NotRequired, TypedDict

if TYPE_CHECKING:
    from app.editing.schemas import FontRef, TextStyle, VersionSettings

TextStylePresetId = Literal[
    "cinema_clean",
    "minimal_ink",
    "minimal_ivory",
    "cinema_glass",
    "editorial_callout",
    "karaoke_focus",
    "vox_highlighter",
    "vox_label",
    "lower_third_tag",
    "bold_impact",
    "launch_accent",
    "editorial_card_headline",
    "vertical_quote_stack",
    "feed_stroke",
]

TextBackgroundMode = Literal["box", "pill", "line", "tape", "slant", "brush"]
TextTransform = Literal["none", "uppercase"]

KARAOKE_DEFAULT_HIGHLIGHT_COLOR = "#FACC15"
KARAOKE_ACTIVE_SCALE = 1.08

class TextBorderToken(TypedDict):
    color: str
    width: float


class TextStrokeToken(TypedDict):
    color: str
    width: float


class TextShadowToken(TypedDict):
    color: str
    offset: list[float]
    blur: float


class TextStylePresetToken(TypedDict):
    finish: NotRequired[Literal["chrome", "outline", "gradient_pill", "split_ink", "neon"]]
    color: str
    weight: Literal[400, 500, 600, 700, 800, 900]
    background: str | None
    background_mode: TextBackgroundMode
    background_opacity: float
    background_padding: list[float]
    background_radius: float
    border: TextBorderToken | None
    stroke: TextStrokeToken | None
    shadow: TextShadowToken | None
    text_transform: TextTransform
    secondary_line_scale: float
    secondary_line_opacity: float


# Closed deterministic table (mirrors packages/video-spec/src/textPresets.ts).
TEXT_STYLE_PRESETS: dict[TextStylePresetId, TextStylePresetToken] = {
    "cinema_clean": {
        "color": "#FFFFFF",
        "weight": 600,
        "background": None,
        "background_mode": "box",
        "background_opacity": 1.0,
        "background_padding": [0.0, 0.0],
        "background_radius": 0.0,
        "border": None,
        "stroke": None,
        "shadow": {"color": "#000000", "offset": [0.0, 2.0], "blur": 12.0},
        "text_transform": "none",
        "secondary_line_scale": 0.76,
        "secondary_line_opacity": 0.88,
    },
    "minimal_ink": {
        "color": "#161B22",
        "weight": 600,
        "background": None,
        "background_mode": "box",
        "background_opacity": 1.0,
        "background_padding": [0.0, 0.0],
        "background_radius": 0.0,
        "border": None,
        "stroke": None,
        "shadow": None,
        "text_transform": "none",
        "secondary_line_scale": 0.76,
        "secondary_line_opacity": 0.84,
    },
    "minimal_ivory": {
        "color": "#F5F7FA",
        "weight": 600,
        "background": None,
        "background_mode": "box",
        "background_opacity": 1.0,
        "background_padding": [0.0, 0.0],
        "background_radius": 0.0,
        "border": None,
        "stroke": None,
        "shadow": {"color": "#000000", "offset": [0.0, 1.0], "blur": 6.0},
        "text_transform": "none",
        "secondary_line_scale": 0.76,
        "secondary_line_opacity": 0.86,
    },
    "cinema_glass": {
        "color": "#F8FAFC",
        "weight": 600,
        "background": "#0B1016",
        "background_mode": "pill",
        "background_opacity": 0.74,
        "background_padding": [26.0, 10.0],
        "background_radius": 12.0,
        "border": {"color": "#334155", "width": 1.0},
        "stroke": None,
        "shadow": None,
        "text_transform": "none",
        "secondary_line_scale": 0.76,
        "secondary_line_opacity": 0.86,
    },
    "editorial_callout": {
        "color": "#111820",
        "weight": 600,
        "background": "#FFFFFF",
        "background_mode": "pill",
        "background_opacity": 0.94,
        "background_padding": [22.0, 9.0],
        "background_radius": 10.0,
        "border": {"color": "#CBD3DA", "width": 1.0},
        "stroke": None,
        "shadow": None,
        "text_transform": "none",
        "secondary_line_scale": 0.8,
        "secondary_line_opacity": 0.86,
    },
    "karaoke_focus": {
        "color": "#FFFFFF",
        "weight": 700,
        "background": None,
        "background_mode": "box",
        "background_opacity": 1.0,
        "background_padding": [0.0, 0.0],
        "background_radius": 0.0,
        "border": None,
        "stroke": None,
        "shadow": {"color": "#000000", "offset": [0.0, 2.0], "blur": 10.0},
        "text_transform": "none",
        "secondary_line_scale": 0.76,
        "secondary_line_opacity": 0.86,
    },
    "vox_highlighter": {
        "color": "#141413",
        "weight": 900,
        "background": "#FACC15",
        "background_mode": "line",
        "background_opacity": 1.0,
        "background_padding": [20.0, 8.0],
        "background_radius": 4.0,
        "border": {"color": "#141413", "width": 2.0},
        "stroke": None,
        "shadow": None,
        "text_transform": "none",
        "secondary_line_scale": 1.0,
        "secondary_line_opacity": 1.0,
    },
    "vox_label": {
        "color": "#FFFDF7",
        "weight": 700,
        "background": "#141413",
        "background_mode": "line",
        "background_opacity": 1.0,
        "background_padding": [20.0, 8.0],
        "background_radius": 4.0,
        "border": None,
        "stroke": None,
        "shadow": None,
        "text_transform": "none",
        "secondary_line_scale": 1.0,
        "secondary_line_opacity": 1.0,
    },
    "lower_third_tag": {
        "color": "#F8FAFC",
        "weight": 700,
        "background": "#0B1016",
        "background_mode": "pill",
        "background_opacity": 0.86,
        "background_padding": [24.0, 10.0],
        "background_radius": 8.0,
        "border": {"color": "#14B8A6", "width": 2.0},
        "stroke": None,
        "shadow": None,
        "text_transform": "none",
        "secondary_line_scale": 0.82,
        "secondary_line_opacity": 0.84,
    },
    "bold_impact": {
        "finish": "split_ink",
        "color": "#FFFFFF",
        "weight": 900,
        "background": None,
        "background_mode": "box",
        "background_opacity": 1.0,
        "background_padding": [0.0, 0.0],
        "background_radius": 0.0,
        "border": None,
        "stroke": None,
        "shadow": {"color": "#000000", "offset": [0.0, 4.0], "blur": 14.0},
        "text_transform": "none",
        "secondary_line_scale": 0.85,
        "secondary_line_opacity": 0.9,
    },
    "launch_accent": {
        "color": "#F8FAFC",
        "weight": 800,
        "background": None,
        "background_mode": "box",
        "background_opacity": 1.0,
        "background_padding": [0.0, 0.0],
        "background_radius": 0.0,
        "border": None,
        "stroke": None,
        "shadow": {"color": "#000000", "offset": [0.0, 3.0], "blur": 16.0},
        "text_transform": "none",
        "secondary_line_scale": 0.68,
        "secondary_line_opacity": 0.82,
    },
    "editorial_card_headline": {
        "color": "#111318",
        "weight": 800,
        "background": None,
        "background_mode": "box",
        "background_opacity": 1.0,
        "background_padding": [0.0, 0.0],
        "background_radius": 0.0,
        "border": None,
        "stroke": None,
        "shadow": None,
        "text_transform": "none",
        "secondary_line_scale": 0.72,
        "secondary_line_opacity": 0.78,
    },
    "vertical_quote_stack": {
        "color": "#FFFFFF",
        "weight": 700,
        "background": None,
        "background_mode": "box",
        "background_opacity": 1.0,
        "background_padding": [0.0, 0.0],
        "background_radius": 0.0,
        "border": None,
        "stroke": None,
        "shadow": {"color": "#000000", "offset": [0.0, 2.0], "blur": 8.0},
        "text_transform": "none",
        "secondary_line_scale": 0.92,
        "secondary_line_opacity": 0.95,
    },
    "feed_stroke": {
        "color": "#FFFFFF",
        "weight": 800,
        "background": None,
        "background_mode": "box",
        "background_opacity": 1.0,
        "background_padding": [0.0, 0.0],
        "background_radius": 0.0,
        "border": None,
        "stroke": {"color": "#111318", "width": 3.5},
        "shadow": {"color": "#000000", "offset": [0.0, 2.0], "blur": 6.0},
        "text_transform": "none",
        "secondary_line_scale": 0.82,
        "secondary_line_opacity": 0.92,
    },
}


# Discovery metadata projected into visual_presets (never enters content_digest).
TEXT_STYLE_PRESET_CATALOG: dict[TextStylePresetId, dict[str, Any]] = {
    "cinema_clean": {
        "id": "cinema_clean",
        "name": "Cinema Clean",
        "name_zh": "电影净字幕",
        "category": "spoken",
        "moods": ["cinematic", "clean", "natural"],
        "energy": "subtle",
        "visual_signature": "Borderless white typography with a subtle 1px contour and soft cinema drop shadow.",
        "use_for": ["Cinematic spoken subtitles", "Bilingual captions without a box"],
        "avoid": ["Avoid stacking extra heavy strokes on top"],
    },
    "minimal_ink": {
        "id": "minimal_ink",
        "name": "Minimal Ink",
        "name_zh": "极简深墨字",
        "category": "spoken",
        "moods": ["minimal", "editorial", "calm"],
        "energy": "subtle",
        "visual_signature": "Pure deep-ink typography with zero box or outline for restrained editorial clarity.",
        "use_for": ["Clean product films", "Minimalist titles and captions"],
        "avoid": ["Avoid placing directly over dark shadows without contrast"],
    },
    "minimal_ivory": {
        "id": "minimal_ivory",
        "name": "Minimal Ivory",
        "name_zh": "极简柔白字",
        "category": "spoken",
        "moods": ["minimal", "cinematic", "calm"],
        "energy": "subtle",
        "visual_signature": "Soft ivory borderless typography with a whisper-light shadow.",
        "use_for": ["Restrained studio narration", "Minimal dark-canvas captions"],
        "avoid": ["Avoid placing over bright white backgrounds"],
    },
    "cinema_glass": {
        "id": "cinema_glass",
        "name": "Cinema Glass",
        "name_zh": "磨砂黑胶囊",
        "category": "spoken",
        "moods": ["modern", "cinematic", "crisp"],
        "energy": "subtle",
        "visual_signature": "Frosted translucent dark ink capsule with a 1px edge and automatic bilingual line hierarchy.",
        "use_for": ["Spoken subtitles over busy footage", "Bilingual captions"],
        "avoid": ["Avoid full-width banners; stays a tight pill"],
    },
    "editorial_callout": {
        "id": "editorial_callout",
        "name": "Editorial Callout",
        "name_zh": "通透白胶囊",
        "category": "annotation",
        "moods": ["editorial", "clean", "product"],
        "energy": "subtle",
        "visual_signature": "Translucent crisp white capsule with a 1px hairline border and deep ink text.",
        "use_for": ["Interface callouts", "Clean light-card captions and notes"],
        "avoid": ["Avoid overly long paragraphs inside a single pill"],
    },
    "karaoke_focus": {
        "id": "karaoke_focus",
        "name": "Karaoke Focus",
        "name_zh": "逐词弹跳高亮",
        "category": "spoken",
        "moods": ["energetic", "rhythmic", "social"],
        "energy": "high",
        "visual_signature": "Clean heavy white text with crisp fine edge and active-word accent scale pop.",
        "use_for": ["Word-by-word speaking rhythm", "Short-form hooks and energetic commentary"],
        "avoid": ["Avoid slow meditative passages"],
    },
    "vox_highlighter": {
        "id": "vox_highlighter",
        "name": "Vox Highlighter",
        "name_zh": "荧光笔划重点",
        "category": "headline",
        "moods": ["editorial", "bold", "explainer"],
        "energy": "high",
        "visual_signature": "Heavy ink typography mounted on a bright highlighter yellow per-line strip.",
        "use_for": ["Key takeaways and thesis quotes", "Knowledge explainer callouts"],
        "avoid": ["Avoid applying to every continuous caption line"],
    },
    "vox_label": {
        "id": "vox_label",
        "name": "Vox Label",
        "name_zh": "纪实黑条标签",
        "category": "annotation",
        "moods": ["documentary", "editorial", "sharp"],
        "energy": "medium",
        "visual_signature": "Warm off-white bold lettering set on tight charcoal per-line strips.",
        "use_for": ["Documentary labels and scene markers", "Clean journalistic captions"],
        "avoid": ["Avoid pairing with decorative drop shadows"],
    },
    "lower_third_tag": {
        "id": "lower_third_tag",
        "name": "Lower Third Tag",
        "name_zh": "人名/章节题签",
        "category": "annotation",
        "moods": ["broadcast", "polished", "structured"],
        "energy": "medium",
        "visual_signature": "Structured dark pill framed with a 2px brand-accent border for speaker or chapter IDs.",
        "use_for": ["Speaker names and titles", "Chapter and location identifiers"],
        "avoid": ["Avoid center-screen headline placement"],
    },
    "bold_impact": {
        "id": "bold_impact",
        "name": "Bold Impact",
        "name_zh": "海报冲击大字",
        "category": "headline",
        "moods": ["bold", "cinematic", "kinetic"],
        "energy": "high",
        "visual_signature": "900-weight split-ink poster headline with deep directional shadow.",
        "use_for": ["Opening hooks and beat-synced hero titles", "Chapter title cards"],
        "avoid": ["Avoid multi-line spoken body subtitles"],
    },
    "launch_accent": {
        "id": "launch_accent",
        "name": "Launch Accent",
        "name_zh": "发布会无框主标题",
        "category": "headline",
        "moods": ["modern", "clean", "product", "launch"],
        "energy": "medium",
        "visual_signature": "Crisp 800-weight borderless white hero headline with airy subhead hierarchy and soft ambient lift.",
        "use_for": ["Product launch films and Apple/Linear-style hero statements", "Dark-mode title cards without heavy boxes"],
        "avoid": ["Avoid over bright white backgrounds without darkening the backdrop"],
    },
    "editorial_card_headline": {
        "id": "editorial_card_headline",
        "name": "Editorial Card Headline",
        "name_zh": "杂志白底黑标题",
        "category": "headline",
        "moods": ["editorial", "minimal", "social", "clean"],
        "energy": "medium",
        "visual_signature": "High-contrast 800-weight pure ink typography with zero box or shadow for crisp editorial cards.",
        "use_for": ["Light-mode editorial cards, Xiaohongshu knowledge covers, and Swiss layouts", "Clean typographic slides"],
        "avoid": ["Avoid placing directly on dark photography"],
    },
    "vertical_quote_stack": {
        "id": "vertical_quote_stack",
        "name": "Vertical Quote Stack",
        "name_zh": "竖屏金句叠排",
        "category": "spoken",
        "moods": ["social", "narrative", "crisp", "vertical"],
        "energy": "medium",
        "visual_signature": "Balanced 700-weight borderless white stacked lines with tight optical shadow for vertical speaker quotes.",
        "use_for": ["Portrait founder interviews and Xiaohongshu/Reels stacked quote rhythms", "Clean multi-line commentary"],
        "avoid": ["Avoid wide single-line lower thirds across 16:9 widescreen"],
    },
    "feed_stroke": {
        "id": "feed_stroke",
        "name": "Feed Stroke",
        "name_zh": "网感描边白字",
        "category": "spoken",
        "moods": ["social", "energetic", "talking_head", "vertical"],
        "energy": "high",
        "visual_signature": "Heavy 800-weight white lettering locked with a crisp 3.5px charcoal outline so subtitles pop cleanly over bright walls, clothes, or outdoor footage.",
        "use_for": ["Talking-head feed captions over bright or busy real-camera footage", "Short-form commercial ads where instant legibility matters"],
        "avoid": ["Avoid quiet minimalist art films where borderless typography fits better"],
    },
}


def canonical_text_preset_id(preset_id: str) -> TextStylePresetId:
    """Resolve a preset ID against the curated Top 10 IDs."""
    if preset_id in TEXT_STYLE_PRESETS:
        return preset_id  # type: ignore[return-value]
    raise ValueError(f"unsupported text preset: {preset_id!r}")


def copy_text_preset_token(token: TextStylePresetToken) -> TextStylePresetToken:
    """Return a deep copy of a preset token dictionary."""
    return {
        **token,
        "color": token["color"],
        "weight": token["weight"],
        "background": token["background"],
        "background_mode": token["background_mode"],
        "background_opacity": token["background_opacity"],
        "background_padding": list(token["background_padding"]),
        "background_radius": token["background_radius"],
        "border": dict(token["border"]) if token["border"] is not None else None,
        "stroke": dict(token["stroke"]) if token["stroke"] is not None else None,
        "shadow": (
            {
                "color": token["shadow"]["color"],
                "offset": list(token["shadow"]["offset"]),
                "blur": token["shadow"]["blur"],
            }
            if token["shadow"] is not None
            else None
        ),
        "text_transform": token["text_transform"],
        "secondary_line_scale": token["secondary_line_scale"],
        "secondary_line_opacity": token["secondary_line_opacity"],
    }


def resolve_text_preset_token(
    preset_id: str,
    style_tokens: dict[str, Any] | None = None,
) -> TextStylePresetToken:
    """Expand a static text preset with optional accent awareness."""
    canonical = canonical_text_preset_id(preset_id)
    token = copy_text_preset_token(TEXT_STYLE_PRESETS[canonical])
    if style_tokens is None:
        return token
    if canonical == "lower_third_tag" and token["border"] is not None:
        token["border"]["color"] = style_tokens["accent"]
    if canonical == "karaoke_focus" and style_tokens.get("theme") == "light":
        token["color"] = "#161B22"
        token["stroke"] = None
        token["shadow"] = None
    return token


def text_style_updates_from_token(token: TextStylePresetToken) -> dict[str, Any]:
    """Convert a style token to updates while preserving the independently chosen font."""
    from app.editing.schemas import TextBorder, TextShadow, TextStroke

    return {
        "finish": token.get("finish"),
        "color": token["color"],
        "weight": token["weight"],
        "background": token["background"],
        "background_mode": token["background_mode"],
        "background_opacity": token["background_opacity"],
        "background_padding": (float(token["background_padding"][0]), float(token["background_padding"][1])),
        "background_radius": float(token["background_radius"]),
        "border": (
            TextBorder(color=token["border"]["color"], width=float(token["border"]["width"]))
            if token["border"] is not None
            else None
        ),
        "stroke": (
            TextStroke(color=token["stroke"]["color"], width=float(token["stroke"]["width"]))
            if token["stroke"] is not None
            else None
        ),
        "shadow": (
            TextShadow(
                color=token["shadow"]["color"],
                offset=(float(token["shadow"]["offset"][0]), float(token["shadow"]["offset"][1])),
                blur=float(token["shadow"]["blur"]),
            )
            if token["shadow"] is not None
            else None
        ),
        "text_transform": token["text_transform"],
        "secondary_line_scale": float(token["secondary_line_scale"]),
        "secondary_line_opacity": float(token["secondary_line_opacity"]),
    }


def text_style_from_token(
    token: TextStylePresetToken,
    *,
    font_size: int,
    align: Literal["left", "center", "right"] = "center",
    line_height: float = 1.3,
    letter_spacing: float = 0.0,
    font: FontRef | None = None,
) -> TextStyle:
    """Build a complete TextStyle instance from a canonical preset or caption token."""
    from app.editing.schemas import TextStyle as _TextStyle

    updates = text_style_updates_from_token(token)
    if font is not None:
        updates["font"] = font

    return _TextStyle(
        font_size=font_size,
        align=align,
        line_height=line_height,
        letter_spacing=letter_spacing,
        **updates,
    )


def default_caption_text_style(
    settings: VersionSettings,
    *,
    font_size: int | None = None,
    align: Literal["left", "center", "right"] = "center",
    line_height: float = 1.3,
    font: FontRef | None = None,
) -> TextStyle:
    """Resolve the default caption TextStyle from settings.style or cinema_clean."""
    from app.editing.styles import resolve_style_tokens

    resolved_size = font_size if font_size is not None else (
        max(36, round(settings.width * 50 / 1080))
        if settings.height > settings.width
        else max(28, round(settings.width * 38 / 1920))
    )
    if settings.style is not None:
        token = resolve_style_tokens(settings.style)["caption_style"]
    else:
        token = TEXT_STYLE_PRESETS["cinema_clean"]
    return text_style_from_token(
        token,
        font_size=resolved_size,
        align=align,
        line_height=line_height,
        font=font,
    )
