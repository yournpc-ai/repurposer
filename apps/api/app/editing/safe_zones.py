"""Single-source platform safe-zone profiles shared across timeline settings,
subtitle positioning, ProgramObject ctx.safeArea, and preview layout checks.

Keep margin ratios aligned 1:1 with ``apps/web/src/lib/platformSafeZones.ts``
and ``apps/render/src/html-runtime/subtitle-layer.ts``.
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import Literal

SafeZoneProfileId = Literal[
    "auto",
    "clean",
    "tiktok",
    "instagram_reels",
    "youtube_shorts",
    "douyin",
    "xiaohongshu",
    "channels",
]


@dataclass(frozen=True)
class SafeZoneMargins:
    top_ratio: float
    bottom_ratio: float
    right_ratio: float
    left_ratio: float
    subtitle_bottom_ratio: float
    subtitle_side_ratio: float
    right_rail_start_y_ratio: float = 0.48
    has_feed_chrome: bool = True


PORTRAIT_SAFE_ZONES: dict[SafeZoneProfileId, SafeZoneMargins] = {
    # Channel-neutral default for portrait social video (backward-compatible).
    "auto": SafeZoneMargins(
        top_ratio=0.115,
        bottom_ratio=0.215,
        right_ratio=0.125,
        left_ratio=0.06,
        subtitle_bottom_ratio=0.225,
        subtitle_side_ratio=0.14,
        right_rail_start_y_ratio=0.48,
        has_feed_chrome=True,
    ),
    # Clean full-bleed canvas (Instagram Feed / gallery / web embed / no HUD).
    "clean": SafeZoneMargins(
        top_ratio=0.055,
        bottom_ratio=0.06,
        right_ratio=0.055,
        left_ratio=0.055,
        subtitle_bottom_ratio=0.08,
        subtitle_side_ratio=0.08,
        right_rail_start_y_ratio=1.0,
        has_feed_chrome=False,
    ),
    "tiktok": SafeZoneMargins(
        top_ratio=0.115,
        bottom_ratio=0.24,
        right_ratio=0.15,
        left_ratio=0.05,
        subtitle_bottom_ratio=0.25,
        subtitle_side_ratio=0.15,
        right_rail_start_y_ratio=0.44,
        has_feed_chrome=True,
    ),
    "instagram_reels": SafeZoneMargins(
        top_ratio=0.11,
        bottom_ratio=0.22,
        right_ratio=0.14,
        left_ratio=0.05,
        subtitle_bottom_ratio=0.23,
        subtitle_side_ratio=0.14,
        right_rail_start_y_ratio=0.50,
        has_feed_chrome=True,
    ),
    "youtube_shorts": SafeZoneMargins(
        top_ratio=0.10,
        bottom_ratio=0.21,
        right_ratio=0.14,
        left_ratio=0.05,
        subtitle_bottom_ratio=0.22,
        subtitle_side_ratio=0.14,
        right_rail_start_y_ratio=0.48,
        has_feed_chrome=True,
    ),
    "douyin": SafeZoneMargins(
        top_ratio=0.12,
        bottom_ratio=0.24,
        right_ratio=0.16,
        left_ratio=0.05,
        subtitle_bottom_ratio=0.25,
        subtitle_side_ratio=0.16,
        right_rail_start_y_ratio=0.44,
        has_feed_chrome=True,
    ),
    "xiaohongshu": SafeZoneMargins(
        top_ratio=0.10,
        bottom_ratio=0.17,
        right_ratio=0.13,
        left_ratio=0.05,
        subtitle_bottom_ratio=0.18,
        subtitle_side_ratio=0.12,
        right_rail_start_y_ratio=0.54,
        has_feed_chrome=True,
    ),
    "channels": SafeZoneMargins(
        top_ratio=0.10,
        bottom_ratio=0.21,
        right_ratio=0.14,
        left_ratio=0.05,
        subtitle_bottom_ratio=0.22,
        subtitle_side_ratio=0.14,
        right_rail_start_y_ratio=0.52,
        has_feed_chrome=True,
    ),
}

LANDSCAPE_SAFE_ZONE = SafeZoneMargins(
    top_ratio=0.06,
    bottom_ratio=0.08,
    right_ratio=0.06,
    left_ratio=0.06,
    subtitle_bottom_ratio=0.08,
    subtitle_side_ratio=0.10,
    right_rail_start_y_ratio=1.0,
    has_feed_chrome=False,
)


def resolve_safe_zone(profile: str | None, *, portrait: bool) -> SafeZoneMargins:
    if not portrait:
        return LANDSCAPE_SAFE_ZONE
    if profile and profile in PORTRAIT_SAFE_ZONES:
        return PORTRAIT_SAFE_ZONES[profile]  # type: ignore[index]
    return PORTRAIT_SAFE_ZONES["auto"]
