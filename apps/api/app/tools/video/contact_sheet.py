"""Paginate decoded review evidence into uncropped, labelled JPEG contact sheets."""
from __future__ import annotations

import io
from dataclasses import dataclass
from functools import lru_cache
from pathlib import Path
from typing import TYPE_CHECKING

import av
from PIL import Image, ImageDraw, ImageFont, ImageOps

if TYPE_CHECKING:
    from app.tools.video.review import ReviewFrame


@dataclass(frozen=True)
class SheetPage:
    page_index: int
    frame_ids: list[str]
    jpeg: bytes


@lru_cache(maxsize=1)
def _label_font() -> ImageFont.FreeTypeFont:
    path = Path(__file__).resolve().parents[3] / "assets/fonts/NotoSansSC-Regular.otf"
    return ImageFont.truetype(str(path), 20)


def _label_lines(label: str, width: int, font: ImageFont.FreeTypeFont) -> list[str]:
    if font.getlength(label) <= width:
        return [label]
    lines = []
    current = ""
    for char in label:
        if current and font.getlength(current + char) > width:
            lines.append(current)
            current = ""
        current += char
    return [*lines, current]


def _cell_size(width: int, height: int) -> tuple[int, int]:
    return (768, 432) if width >= height else (432, 768)


def sheet_sample(frame: av.VideoFrame) -> av.VideoFrame:
    """Scale the undecorated picture once in the decoder's color conversion."""
    width, height = _cell_size(frame.width, frame.height)
    ratio = min(1, width / frame.width, (height - 40) / frame.height)
    return frame.reformat(width=max(1, round(frame.width * ratio)),
                          height=max(1, round(frame.height * ratio)),
                          format="rgb24", interpolation="AREA")


def _labelled_page(
    cells: list[tuple[ReviewFrame, str]], *, cell_size: tuple[int, int],
    columns: int, rows: int, page_index: int,
) -> SheetPage:
    cell_width, cell_height = cell_size
    font = _label_font()
    labels = [_label_lines(label, cell_width - 16, font) for _, label in cells]
    band = 12 + 28 * max(map(len, labels))
    if band >= cell_height:
        raise ValueError("the label exceeds the contact sheet cell height")
    page = Image.new("RGB", (columns * cell_width, rows * cell_height), "#17191d")
    draw = ImageDraw.Draw(page)
    for index, ((frame, _), lines) in enumerate(zip(cells, labels, strict=True)):
        x = (index % columns) * cell_width
        y = (index // columns) * cell_height
        with Image.open(io.BytesIO(frame.jpeg)) as original:
            picture = ImageOps.contain(original, (cell_width, cell_height - band),
                                       Image.Resampling.LANCZOS)
            page.paste(picture, (x + (cell_width - picture.width) // 2,
                                 y + band + (cell_height - band - picture.height) // 2))
        for row, line in enumerate(lines):
            draw.text((x + 8, y + 5 + 28 * row), line, font=font, fill="white", anchor="lt")
    encoded = io.BytesIO()
    page.save(encoded, "JPEG", quality=90)
    return SheetPage(page_index, [frame.frame_id for frame, _ in cells], encoded.getvalue())


def build_contact_sheets(frames: list[ReviewFrame], *, width: int, height: int) -> list[SheetPage]:
    pages = []
    for start in range(0, len(frames), 9):
        cells = [(f, f"{f.frame_id} · {f.scene_id or '—'} · {f.time_seconds:.2f}s")
                 for f in frames[start:start + 9]]
        pages.append(_labelled_page(cells, cell_size=_cell_size(width, height), columns=3,
                                    rows=3, page_index=len(pages) + 1))
    return pages


def build_comparison_sheet(
    pairs: list[tuple[ReviewFrame, ReviewFrame]], *, width: int, height: int,
    labels: tuple[str, str] = ("Before", "After"),
) -> list[SheetPage]:
    """Keep both sides of each comparison on the same row and page."""
    pages = []
    for start in range(0, len(pairs), 3):
        rows = pairs[start:start + 3]
        cells = [(frame, f"{label} · {frame.frame_id} · {frame.time_seconds:.3f}s")
                 for pair in rows for label, frame in zip(labels, pair, strict=True)]
        pages.append(_labelled_page(cells, cell_size=_cell_size(width, height), columns=2,
                                    rows=len(rows), page_index=len(pages) + 1))
    return pages
