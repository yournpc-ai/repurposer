"""Pinned text resources and layout identities for CompositionVersion.

The version carries the font-set digest, so changing a font file changes the
content identity instead of silently changing a later render. Object storage
keys are content-addressed; the renderer independently verifies every fetched
font against the per-file digest in video-spec.
"""

from __future__ import annotations

import hashlib
import json
from pathlib import Path
from typing import Any, Literal


FONT_ID = "noto-sans-sc"
FONT_FAMILY = "Noto Sans SC"
SEGMENTATION_VERSION = "scalar-grapheme-v1"
LAYOUT_VERSION = "explicit-line-inline-v1"

# The emoji face joins every text family stack as fallback coverage for emoji
# codepoints. Its build also contains Latin glyphs (with a broken space
# advance), so it must be fenced by unicode-range: without the fence Chromium
# matches it first (its family sorts ahead of "Noto Sans SC") and whole Latin
# lines render word-spread in the emoji face.
_EMOJI_UNICODE_RANGE = (
    "U+2190-21FF, U+2300-23FF, U+25A0-25FF, U+2600-27BF, "
    "U+2B00-2BFF, U+1F000-1FAFF, U+FE0F"
)

_REGULAR = {
    "family": FONT_FAMILY,
    "weight": 400,
    "filename": "NotoSansSC-Regular.otf",
    "format": "opentype",
    "digest": "faa6c9df652116dde789d351359f3d7e5d2285a2b2a1f04a2d7244df706d5ea9",
}
_BOLD = {
    "family": FONT_FAMILY,
    "weight": 700,
    "filename": "NotoSansSC-Bold.otf",
    "format": "opentype",
    "digest": "c6cb5a93abaa9edc8ee7463b7ebb7f42d618d40e6ed2f7a5371c97b0b64767c0",
}
# Unmodified NotoSansCJKsc-Black.otf from notofonts/noto-cjk (SIL OFL 1.1).
# FontFace registers the bytes under the same explicit CSS family alias as the
# other SC faces; only the storage filename is shortened.
_BLACK = {
    "family": FONT_FAMILY,
    "weight": 900,
    "filename": "NotoSansSC-Black.otf",
    "format": "opentype",
    "digest": "2267c4a0312d267dff8c0d1609948f7d949a3da8be3e126f5e2690cb9cc883b4",
}
_EMOJI = {
    "family": "Noto Emoji",
    "weight": 400,
    "filename": "NotoEmoji-Regular.ttf",
    "format": "truetype",
    "digest": "988621dc5c9a75eb6144f28faae30317a8e3421b68b28740747b3d739e2326b8",
    "unicode_range": _EMOJI_UNICODE_RANGE,
}

LEGACY_FONT_SET_DIGEST = "11c92f6b5efd1a6b91ed87e04d82ddbf961fd40a6d5d6be2e36d33b2e0d272b3"
_LEGACY_FONT_FILES = (_REGULAR, _BOLD, _EMOJI)
FONT_FILES = (_REGULAR, _BOLD, _BLACK, _EMOJI)


FontId = Literal[
    "noto-sans-sc",
    "noto-serif-sc",
    "lxgw-wenkai",
    "smiley-sans",
    "inter",
    "montserrat",
    "bebas-neue",
    "oswald",
    "playfair-display",
    "jetbrains-mono",
]

DISPLAY_FONTS: dict[str, dict[str, Any]] = {
    # Curated Top 10 display/editorial faces (SIL OFL 1.1; CJK auto-falls back to Noto Sans SC).
    "noto-serif-sc": {
        "filename": "NotoSerifSC-Variable.ttf",
        "family": "Noto Serif SC",
        "weight": 400,
        "format": "truetype",
        "digest": "050080d9255a86808f2945bffac582b31ef32bc36411ce29563b4961670c66f9",
    },
    "lxgw-wenkai": {
        "filename": "LXGWWenKaiLite-Medium.ttf",
        "family": "LXGW WenKai",
        "weight": 400,
        "format": "truetype",
        "digest": "9282063131640c9558a102560cf6d6f8ecc4bb441e74f2bcff032ce4786238d0",
    },
    "smiley-sans": {
        "filename": "SmileySans-Oblique.otf",
        "family": "Smiley Sans",
        "weight": 400,
        "format": "opentype",
        "digest": "139b5dcbe70d6d52de85a62d148784c6af4bd161e38fdb62ba0c1e7e5065fca6",
    },
    "inter": {
        "filename": "Inter-Variable.ttf",
        "family": "Inter",
        "weight": 400,
        "format": "truetype",
        "digest": "29160a80ff49ddcab2c97711247e08b1fab27a484a329ce8b813d820dc559031",
    },
    "montserrat": {
        "filename": "Montserrat-Variable.ttf",
        "family": "Montserrat",
        "weight": 400,
        "format": "truetype",
        "digest": "0f7b311b2f3279e4eef9b2f968bcdbab6e28f4daeb1f049f4f278a902bcd82f7",
    },
    "bebas-neue": {
        "filename": "BebasNeue-Regular.ttf",
        "family": "Bebas Neue",
        "weight": 400,
        "format": "truetype",
        "digest": "08e4623805102d819f58601e46e345648846075e363b2ceb23313c2d1c83ec73",
    },
    "oswald": {
        "filename": "Oswald-Variable.ttf",
        "family": "Oswald",
        "weight": 400,
        "format": "truetype",
        "digest": "5b38c246e255a12f5712d640d56bcced0472466fc68983d2d0410ec0457c2817",
    },
    "playfair-display": {
        "filename": "PlayfairDisplay-Variable.ttf",
        "family": "Playfair Display",
        "weight": 400,
        "format": "truetype",
        "digest": "c40f2293766a503bc70cce9e512ef844a4ccb7cbcde792fe2ea31d191917d8d6",
    },
    "jetbrains-mono": {
        "filename": "JetBrainsMono-Variable.ttf",
        "family": "JetBrains Mono",
        "weight": 400,
        "format": "truetype",
        "digest": "48715a42ec242c21e9f02692891e147d022299a52e48d5e413e1a942193ffeda",
    },
    # Legacy read-only faces kept intact so historical CompositionVersion digests never break.
    "editorial-serif": {
        "filename": "DejaVuSerif.ttf",
        "family": "DejaVu Serif",
        "weight": 400,
        "format": "truetype",
        "digest": "107244956e9962b9e96faccdc551825e0ae0898ae13737133e1b921a2fd35ffa",
    },
    "terminal-mono": {
        "filename": "DejaVuSansMono.ttf",
        "family": "DejaVu Sans Mono",
        "weight": 400,
        "format": "truetype",
        "digest": "602ec86b8948cfcd956482fe64f94c36c867770149ef2f791d4613f443bcecb3",
    },
}

# Curated Top 10 independent fonts (Final Cut Pro / Montage / CapCut essentials).
TOP_FONTS_CATALOG: tuple[dict[str, Any], ...] = (
    {
        "id": "noto-sans-sc",
        "name": "Noto Sans SC",
        "name_zh": "思源黑体",
        "family": FONT_FAMILY,
        "category": "sans",
        "summary": "Clean modern CJK + Latin sans across Regular, Bold, and Black weights.",
        "sample": "简洁有力 · Modern Clarity",
        "variable": False,
    },
    {
        "id": "noto-serif-sc",
        "name": "Noto Serif SC",
        "name_zh": "思源宋体",
        "family": "Noto Serif SC",
        "category": "serif",
        "summary": "Cinematic editorial serif for film titles, essays, and storytelling.",
        "sample": "光影叙事 · Editorial Film",
        "variable": True,
    },
    {
        "id": "lxgw-wenkai",
        "name": "LXGW WenKai",
        "name_zh": "霞鹜文楷",
        "family": "LXGW WenKai",
        "category": "handwritten",
        "summary": "Warm literary Chinese Kai script beloved in vlogs and lifestyle reels.",
        "sample": "温柔日常 · Quiet Moments",
        "variable": False,
    },
    {
        "id": "smiley-sans",
        "name": "Smiley Sans",
        "name_zh": "得意黑",
        "family": "Smiley Sans",
        "category": "display",
        "summary": "Dynamic slanted display sans made for punchy titles and fast cuts.",
        "sample": "节奏开场 · Kinetic Hook",
        "variable": False,
    },
    {
        "id": "inter",
        "name": "Inter",
        "name_zh": "Inter 无衬线",
        "family": "Inter",
        "category": "sans",
        "summary": "Crisp Swiss-Apple product sans tailored for UI, SaaS, and brand films.",
        "sample": "Designed for Precision 2026",
        "variable": True,
    },
    {
        "id": "montserrat",
        "name": "Montserrat",
        "name_zh": "Montserrat 几何黑",
        "family": "Montserrat",
        "category": "sans",
        "summary": "Geometric headline and creator sans popular across YouTube and CapCut.",
        "sample": "CREATE WITHOUT LIMITS",
        "variable": True,
    },
    {
        "id": "bebas-neue",
        "name": "Bebas Neue",
        "name_zh": "Bebas Neue 电影窄黑",
        "family": "Bebas Neue",
        "category": "display",
        "summary": "Iconic condensed all-caps trailer and poster title face.",
        "sample": "THE NEXT CHAPTER",
        "variable": False,
    },
    {
        "id": "oswald",
        "name": "Oswald",
        "name_zh": "Oswald 节奏窄体",
        "family": "Oswald",
        "category": "display",
        "summary": "Tight condensed grotesque for bold beats, sports, and fast montages.",
        "sample": "FAST CUTS · HIGH IMPACT",
        "variable": True,
    },
    {
        "id": "playfair-display",
        "name": "Playfair Display",
        "name_zh": "Playfair 杂志衬线",
        "family": "Playfair Display",
        "category": "serif",
        "summary": "High-contrast fashion and travel editorial display serif.",
        "sample": "A Study in Light",
        "variable": True,
    },
    {
        "id": "jetbrains-mono",
        "name": "JetBrains Mono",
        "name_zh": "JetBrains 等宽",
        "family": "JetBrains Mono",
        "category": "mono",
        "summary": "Sharp technical monospace for code, metrics, and timecode stamps.",
        "sample": "00:14:22 · 60 FPS",
        "variable": True,
    },
)


def _font_set_digest(files: tuple[dict[str, Any], ...], font_id: str = FONT_ID) -> str:
    identity = json.dumps(
        {"font_id": font_id, "files": files},
        ensure_ascii=False,
        sort_keys=True,
        separators=(",", ":"),
    ).encode("utf-8")
    return hashlib.sha256(identity).hexdigest()


FONT_SET_DIGEST = _font_set_digest(FONT_FILES)
DISPLAY_DIGESTS = {key: _font_set_digest((face, *FONT_FILES), key) for key, face in DISPLAY_FONTS.items()}
_FONT_SETS = {
    LEGACY_FONT_SET_DIGEST: _LEGACY_FONT_FILES,
    FONT_SET_DIGEST: FONT_FILES,
}


def font_storage_key(filename: str, digest: str) -> str:
    suffix = Path(filename).suffix.lower()
    return f"fonts/{FONT_ID}/{digest}{suffix}"


def font_resources(font_id: str, set_digest: str, weights: set[int]) -> list[dict[str, Any]]:
    """Resolve the immutable files needed by the requested CSS weights.

    Chromium's established matching law is explicit: 400/500 use Regular,
    600/700/800 use Bold, and 900 uses the pinned Black face. Historical
    font-set digests retain their original files and cannot silently acquire
    a face that did not exist when their versions were saved.
    """
    if font_id in DISPLAY_FONTS and set_digest == DISPLAY_DIGESTS[font_id]:
        files = (DISPLAY_FONTS[font_id], *FONT_FILES)
    elif font_id == FONT_ID and set_digest in _FONT_SETS:
        files = _FONT_SETS[set_digest]
    else:
        raise ValueError(f"unsupported font resource {font_id}:{set_digest}")
    if not weights <= {400, 500, 600, 700, 800, 900}:
        raise ValueError(f"unsupported font weights: {sorted(weights)}")
    wanted = {
        400 if weight in (400, 500) else 700 if weight in (600, 700, 800) else 900
        for weight in weights
    }
    available = {int(item["weight"]) for item in files if item["family"] == FONT_FAMILY}
    if not wanted <= available:
        raise ValueError(
            f"font set {set_digest} lacks requested weights: {sorted(wanted - available)}"
        )
    resources: list[dict[str, Any]] = []
    for item in files:
        weight = int(item["weight"])
        if item["family"] == FONT_FAMILY and weight not in wanted:
            continue
        filename = str(item["filename"])
        digest = str(item["digest"])
        resource: dict[str, Any] = {
            "font_id": font_id,
            "font_set_digest": set_digest,
            "family": item["family"],
            "weight": weight,
            "format": item["format"],
            "url": font_storage_key(filename, digest),
            "digest": digest,
        }
        if "unicode_range" in item:
            resource["unicode_range"] = item["unicode_range"]
        resources.append(resource)
    return resources


def font_ref_for_id(font_id: str) -> dict[str, str]:
    """Return FontRef fields (font_id, digest) for a known curated or legacy font id."""
    if font_id == FONT_ID:
        return {"font_id": FONT_ID, "digest": FONT_SET_DIGEST}
    if font_id in DISPLAY_DIGESTS:
        return {"font_id": font_id, "digest": DISPLAY_DIGESTS[font_id]}
    raise ValueError(f"unsupported font_id: {font_id!r}")


def font_file_for_id(font_id: str) -> tuple[str, str]:
    """Return (filename, media_type) for serving a bundled font face."""
    if font_id == FONT_ID:
        return _BOLD["filename"], "font/otf"
    face = DISPLAY_FONTS.get(font_id)
    if face is None:
        raise KeyError(font_id)
    media_type = "font/otf" if face["format"] == "opentype" else "font/ttf"
    return str(face["filename"]), media_type
