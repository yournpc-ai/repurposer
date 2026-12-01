"""Display numbered slots from a composition template."""
from pathlib import Path
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field

FONTS_DIR = Path(__file__).resolve().parents[2] / "assets" / "fonts"
FONT_BOLD_PATH = FONTS_DIR / "NotoSansSC-Bold.otf"


class SlotManifestItem(BaseModel):
    """One sequential numbered replaceable slot inside a template blueprint."""

    model_config = ConfigDict(extra="forbid")

    slot_number: int = Field(ge=1)
    code: str = Field(min_length=4, max_length=8)
    act_index: int = Field(ge=0)
    act_id: str = Field(min_length=1, max_length=64)
    block_id: Literal["video", "image", "text", "web", "custom_component"]
    slot_key: str = Field(min_length=1, max_length=64)
    kind: Literal["text", "video", "image"]
    label_zh: str = Field(min_length=1, max_length=120)
    label_en: str = Field(min_length=1, max_length=120)
    example_value: str = Field(min_length=1, max_length=320)
    aspect_ratio: str | None = None


def format_slot_checklist(
    slots: list[SlotManifestItem],
    locale: Literal["zh", "en"] = "zh",
    *,
    template_name: str | None = None,
) -> str:
    """Format a ready-to-paste social media / user checklist for [01]..[N] slots."""
    is_zh = locale == "zh"
    header = (
        f"🎬 模板槽位清单（共 {len(slots)} 个可替换槽位）"
        if is_zh
        else f"🎬 Template Slot Checklist ({len(slots)} replaceable slots)"
    )
    if template_name:
        header = f"{header} · {template_name}"
    lines = [header, ""]
    current_act: int | None = None
    for item in slots:
        if item.act_index != current_act:
            current_act = item.act_index
            act_heading = f"── {item.act_id} ──"
            if len(lines) > 2:
                lines.append("")
            lines.append(act_heading)
        label = item.label_zh if is_zh else item.label_en
        ratio_tag = f" [{item.aspect_ratio}]" if item.aspect_ratio else ""
        lines.append(f"{label}{ratio_tag}" if item.code in label else f"{item.code} {label}{ratio_tag}")
    return "\n".join(lines)
