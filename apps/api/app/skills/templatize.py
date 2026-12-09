"""Build a numbered Composition template from the fixed, compiled render input."""

from __future__ import annotations

import asyncio
import hashlib
import io
import json
import math
import mimetypes
import re
import unicodedata
from copy import deepcopy
from datetime import datetime, timezone
from fractions import Fraction
from functools import cache
from pathlib import Path
from uuid import UUID, uuid5

import av
from botocore.exceptions import BotoCoreError, ClientError
from fastapi import HTTPException
from PIL import Image, ImageDraw, ImageFont
from sqlalchemy import func, select

from app.editing.animation import _part, derive_text_part_families, derive_text_parts
from app.editing.catalog import build_sound_spec, sound_spec_digest
from app.editing.fonts import DISPLAY_FONTS, FONT_FILES, font_resources, font_storage_key
from app.editing.schemas import (
    AdjustmentObject,
    AudioObject,
    CompositionContent,
    ImageObject,
    ProgramObject,
    ShapeObject,
    TextObject,
    VersionSettings,
    VideoObject,
    WebObject,
)
from app.editing.store import CompositionNotFound, PermissionDenied, content_of, get_video_version
from app.editing.timing import DEFAULT_TIMEBASE, SOURCE_TIMEBASE
from app.editing.video_spec import compile_video_spec
from app.models.schemas import RenderStatus, canonical_json_hash
from app.models.tables import Asset, Music, Output, Project, SoundEffect, SourceSnapshot
from app.providers import storage
from app.providers.stock_media import StockCandidate, StockMediaError
from app.skills.external import SkillCapabilityReport, SkillDraft, SkillSource
from app.skills.slot_preview import FONT_BOLD_PATH, FONTS_DIR
from app.skills.store import import_external_skill

COMPOSITION_TEMPLATE_CAPABILITY = "composition_template_v1"
_TEMPLATE_ASSET_NAMESPACE = UUID("6f3e4b2c-9d1a-4c7e-8b5a-1d2e3f4a5b6c")


def _template_snapshot_id(path: str) -> str:
    return str(uuid5(_TEMPLATE_ASSET_NAMESPACE, f"rookie-template-asset:{path}"))


def _is_retained_sticker(fact: dict | None) -> bool:
    if not fact or fact.get("kind") != "image":
        return False
    credit = _source_credit(fact)
    return bool(credit and credit.get("category") == "sticker")

# Each plate uses its own paired ink so the corner legend remains legible.
_MORANDI = (
    ("#B4BFAD", "#303D32"), ("#CEB8AC", "#49372F"), ("#ABBDCA", "#283C49"),
    ("#CABFCF", "#423447"), ("#CBC4A8", "#413D2D"), ("#ABBEB9", "#293F3A"),
    ("#C7B0B2", "#493237"), ("#B7BBC8", "#343947"),
)
_ROLES = {"video": ("视频", "Video"), "image": ("图片", "Image"), "text": ("文字", "Text")}


def _plate_size(width, height) -> tuple[int, int]:
    # Fraction preserves fractional CSS layout boxes and integer source ratios.
    if width <= 0 or height <= 0:
        raise ValueError("Slot dimensions must be positive")
    ratio = Fraction(str(width)) / Fraction(str(height))
    if isinstance(width, float) or isinstance(height, float):
        # Arithmetic layout boxes (e.g. canvas_width / 3) can carry one last-bit
        # rounding error. Recover the rational only within floating point precision.
        simple = ratio.limit_denominator(16384)
        if simple > 0 and abs(float(simple) - float(ratio)) <= math.ulp(float(ratio)):
            ratio = simple
    w, h = ratio.numerator, ratio.denominator
    # Prefer actual pixels, scaling large frames by whole multiples of the ratio.
    # A prime-width photo may need more than 4K even at the smallest exact size.
    if max(w, h) > 16384 or w * h > 24_000_000:
        raise ValueError(f"Exact slot aspect ratio {w}:{h} exceeds supported media dimensions")
    scale = min(max(1, round(Fraction(str(width)) / w)), max(1, 4096 // max(w, h)))
    return w * scale, h * scale


def _plate_aspect_label(width, height):
    ratio = Fraction(width, height)
    for w, h in ((16, 9), (9, 16), (4, 3), (3, 4), (3, 2), (2, 3), (4, 5), (5, 4), (1, 1), (21, 9)):
        if abs(ratio / Fraction(w, h) - 1) <= Fraction(1, 40):
            return f"{w}:{h}"
    approximate = ratio.limit_denominator(16) or ratio
    return f"{approximate.numerator}:{approximate.denominator}"


def _plate(number: int, kind: str, width: int, height: int, *, color_index: int | None = None) -> bytes:
    bg, ink = _MORANDI[(number - 1 if color_index is None else color_index) % len(_MORANDI)]
    image = Image.new("RGB", (width, height), bg)
    draw = ImageDraw.Draw(image)
    short = min(width, height)
    inset = short // 24
    draw.rectangle((inset, inset, width - 1 - inset, height - 1 - inset),
                   outline=ink, width=max(1, short // 650))
    code = f"{number:02d}"
    font = ImageFont.truetype(str(FONT_BOLD_PATH), max(1, int(short * .54)))
    box = font.getbbox(code)
    if box[2] - box[0] > width * .82:
        font = font.font_variant(size=max(1, int(font.size * width * .82 / (box[2] - box[0]))))
        box = font.getbbox(code)
    draw.text(((width - box[0] - box[2]) / 2, (height - box[1] - box[3]) / 2),
              code, font=font, fill=ink)
    corner = f"{_ROLES[kind][1].upper()}   /   {_plate_aspect_label(width, height)}"
    small = font.font_variant(size=max(1, round(short * .032)))
    draw.text((2 * inset, height - 2 * inset), corner, font=small, fill=ink, anchor="ls")
    stream = io.BytesIO()
    image.save(stream, format="PNG", compress_level=9)
    return stream.getvalue()


def _still_movie(png: bytes, frames: int, fps: Fraction) -> bytes:
    """One H.264 sample whose declared duration spans the whole source window."""
    buffer = io.BytesIO()
    with Image.open(io.BytesIO(png)) as image, av.open(buffer, "w", format="mp4") as out:
        stream = out.add_stream("libx264", rate=fps)
        stream.width, stream.height = image.size
        if image.width % 2 or image.height % 2:
            # YUV420 needs even dimensions. Use the nearest smaller even multiple
            # of the same ratio; irreducible odd sizes need the first even multiple.
            units = math.gcd(image.width, image.height)
            even_units = max(2, units - 1)
            stream.width = image.width // units * even_units
            stream.height = image.height // units * even_units
        stream.pix_fmt = "yuv420p"
        stream.codec_context.thread_count = 1
        stream.options = {"preset": "veryfast", "crf": "15", "tune": "stillimage", "bf": "0"}
        frame = av.VideoFrame.from_image(image)
        frame.pts, frame.time_base = 0, 1 / fps
        for packet in [*stream.encode(frame), *stream.encode()]:
            packet.duration = frames
            out.mux(packet)
    return buffer.getvalue()


def _size_for(clip, source, dimensions_by_digest, original) -> tuple[int, int]:
    dimensions = dimensions_by_digest.get((source or {}).get("digest"))
    if not dimensions and original:
        dimensions = original["object"].get("output")
    if not dimensions or not dimensions.get("width") or not dimensions.get("height"):
        dimensions = clip["object"]["layout"]
    return _plate_size(dimensions["width"], dimensions["height"])


def _movie_frames(clip, source, fps):
    duration = clip["end_frame"] - clip["start_frame"]
    if "source_time_curve" in clip:
        last_tick = clip["source_time_curve"][-1]["source_ticks"]
        return max(source.get("end_frame", 1), math.ceil(last_tick * fps / SOURCE_TIMEBASE), 1)
    start = source.get("start_frame", source.get("source_start_frame", 0))
    rate = source.get("playback_rate", clip.get("playback_rate", 1))
    return max(source.get("end_frame", source.get("source_end_frame", 1)),
               start + math.ceil(duration * Fraction(str(rate))))


def _slot_paths(clip):
    obj = clip["object"]
    kind = obj["kind"]
    if kind in {"video", "image", "web"}:
        yield ("source",), "video" if kind == "video" else "image"
    elif kind == "text":
        yield ("object", "text"), "text"


def _numbered_words(original, code, kinds, *, timed=False, source_positions=None):
    words = derive_text_parts(original, "word")
    visible = [not all(unicodedata.category(c).startswith("P") for c in word.text) for word in words]
    if words and not any(visible):
        visible[0] = True
    last_visible = max((i for i, show in enumerate(visible) if show), default=-1)
    keep_words = "word" in kinds
    pieces, spans, empty_positions = [], [], set()
    cursor = length = 0
    previous_code = False
    for i, word in enumerate(words):
        start, end = word.text_range.start, word.text_range.end
        gap = original[cursor:start]
        pieces.append(gap)
        if source_positions is not None:
            source_positions.extend(range(cursor, start))
        length += len(gap)
        if gap:
            previous_code = False
        cursor = end
        replacement = ""
        if visible[i]:
            if previous_code:
                pieces.append(" ")
                if source_positions is not None:
                    source_positions.append(start)
                length += 1
            replacement = code
            previous_code = True
        elif keep_words:
            # HTML increments its word-window cursor only for a nonempty span.
            # Reuse a separator if one follows the punctuation, leaving the
            # printed string exactly "[03] [03]" for "Hello, world!".
            if timed and i < last_visible:
                following = original[end:end + 1]
                if following.isspace() and following not in {"\r", "\n"}:
                    replacement = following
                    cursor += 1
                    previous_code = False
                elif previous_code and visible[i + 1] and not following.isspace():
                    replacement = " "
                    previous_code = False
                else:
                    replacement = "\u2060"
            # An empty target preserves the original ordinal and its keyframes.
            # Consecutive empty ranges need distinct, content-derived part IDs.
            if not replacement:
                if length in empty_positions:
                    replacement = "\u2060"
                else:
                    empty_positions.add(length)
        pieces.append(replacement)
        if source_positions is not None:
            source_positions.extend(start + i * (end - start) // len(replacement) for i in range(len(replacement)))
        spans.append((length, length + len(replacement)))
        length += len(replacement)
    pieces.append(original[cursor:])
    if source_positions is not None:
        source_positions.extend(range(cursor, len(original)))
    text = "".join(pieces)
    parts = derive_text_part_families(text, kinds - {"word"})
    if keep_words:
        chars = list(text)
        lines = {old.text_range.start: new.text_range for old, new in zip(
            derive_text_parts(original, "line"), derive_text_parts(text, "line"), strict=True)}
        parts.extend(_part("word", chars, start, end, lines[word.layout_range.start])
                     for word, (start, end) in zip(words, spans, strict=True))
    return text, parts


def _numbered_text(clip, number, code):
    obj = clip["object"]
    rich_spans = obj.get("spans")
    source_positions = [] if rich_spans else None
    old = obj["parts"]
    old_kinds = {part["part_id"]: part["kind"] for part in old}
    targeted = {old_kinds[a["target_text_part_id"]] for a in clip["animations"] if a.get("target_text_part_id")}
    kinds = set(old_kinds.values())
    windows = (clip.get("primitives") or {}).get("typography", {}).get("word_windows")
    if windows:
        kinds.add("word")
    original = obj["text"]
    if "grapheme" in targeted or (rich_spans and not (targeted or windows)):
        # Preserve every grapheme as well as any simultaneous word/line targets.
        # Replacing an internal hyphen with a digit keeps its enclosing word whole.
        words = derive_text_parts(original, "word")
        digits, pieces, cursor, wi = f"{number:02d}", [], 0, 0
        for i, grapheme in enumerate(derive_text_parts(original, "grapheme")):
            start, end = grapheme.text_range.start, grapheme.text_range.end
            pieces.append(original[cursor:start])
            if source_positions is not None:
                source_positions.extend(range(cursor, start))
            while wi < len(words) and words[wi].text_range.end <= start:
                wi += 1
            inside = wi < len(words) and words[wi].text_range.start < start < words[wi].text_range.end
            if grapheme.text.isspace():
                replacement = grapheme.text
            elif inside or all(unicodedata.category(c)[0] in "LNM" for c in grapheme.text):
                replacement = digits[i % len(digits)]
            else:
                replacement = "·"
            pieces.append(replacement)
            if source_positions is not None:
                source_positions.extend([start] * len(replacement))
            cursor = end
        pieces.append(original[cursor:])
        if source_positions is not None:
            source_positions.extend(range(cursor, len(original)))
        text = "".join(pieces)
        parts = derive_text_part_families(text, kinds)
    elif targeted or windows:
        text, parts = _numbered_words(original, code, kinds, timed=bool(windows), source_positions=source_positions)
    else:
        text = code
        parts = derive_text_part_families(text, kinds)
    if rich_spans:
        # Assign each public character its original run's paint, replacing every private string.
        from bisect import bisect_left
        if "".join(span["text"] for span in rich_spans) != original or len(source_positions) != len(text):
            raise ValueError("Rich text ranges do not cover the template title.")
        public_spans, original_end, left = [], 0, 0
        for span in rich_spans:
            original_end += len(span["text"])
            right = bisect_left(source_positions, original_end, lo=left)
            if right > left:
                public_spans.append({**span, "text": text[left:right]})
            left = right
        obj["spans"] = public_spans
    remap = {}
    for kind in targeted:
        before = [part["part_id"] for part in old if part["kind"] == kind]
        after = [part.part_id for part in parts if part.kind == kind]
        remap.update(zip(before, after, strict=True))
    for animation in clip["animations"]:
        if target := animation.get("target_text_part_id"):
            animation["target_text_part_id"] = remap[target]
            suffix = ":" + target
            if animation["animation_id"].endswith(suffix):
                animation["animation_id"] = animation["animation_id"][:-len(suffix)] + ":" + remap[target]
    obj.update(text=text, parts=[part.model_dump(mode="json") for part in parts])


def _program_images(spec):
    """Each shared image is a single fill slot at its first scene or first-class program clip."""
    seen = set()
    for program in spec.get("scene_programs") or []:
        for sid in program["params"].get("asset_ids", []):
            if sid not in seen:
                seen.add(sid)
                yield program["scene_id"] + ":program", program["scene_id"], f"program_assets.{sid}", spec["program_assets"][sid]
    for track in spec.get("tracks") or []:
        for clip in track.get("clips") or []:
            obj = clip.get("object") or {}
            if obj.get("kind") != "program":
                continue
            for sid in obj.get("asset_ids") or []:
                if sid not in seen:
                    seen.add(sid)
                    yield clip["clip_id"], clip["scene_id"], f"program_assets.{sid}", spec["program_assets"][sid]


def build_template(content: CompositionContent | dict, spec: dict, facts: dict, *, source_digest=None):
    """Return (sanitized video-spec, slot manifest, content-addressed generated bytes).

    The caller resolves access and the fixed render spec before entering here.
    No storage writes, source downloads, program execution or provider calls.
    """
    raw = content.model_dump(mode="json") if isinstance(content, CompositionContent) else content
    if source_digest is not None and spec["provenance"]["content_digest"] != source_digest:
        raise ValueError("The render spec does not belong to this CompositionVersion digest")
    originals = {
        c["clip_id"]: (c, track["order"])
        for track in raw["timeline"]["tracks"] for c in track["clips"]
    }
    by_media = {(f["storage_key"], f["digest"]): f for f in facts.values()}
    snapshot_digest_by_id = {str(sid): f["digest"] for sid, f in facts.items()}
    canvas_area = max(1, int(spec.get("width") or 1920) * int(spec.get("height") or 1080))
    dimensions_by_digest = {}
    for fact in facts.values():
        meta = fact.get("meta") or {}
        dimensions_by_digest[fact["digest"]] = meta.get("media") or meta
        for view in meta.get("views") or []:
            dimensions_by_digest[view["digest"]] = view
    demo = deepcopy(spec)
    fps = Fraction(spec["fps"]["num"], spec["fps"]["den"])
    grouped = {}
    for track in demo["tracks"]:
        for clip in track["clips"]:
            clip_id = clip["clip_id"]
            if clip_id not in originals and ":cue:" in clip_id:
                clip_id = clip_id.rsplit(":cue:", 1)[0]
            original, order = originals.get(clip_id, (None, track["order"]))
            start = (original["range"]["start"] if original else
                     Fraction(clip["start_frame"] * raw["settings"].get("timebase", DEFAULT_TIMEBASE), fps))
            for path, kind in _slot_paths(clip):
                if kind == "image":
                    media = clip.get("source") or {}
                    fact = by_media.get((media.get("url"), media.get("digest")))
                    if _is_retained_sticker(fact):
                        continue
                key = (start, order, clip_id, ".".join(map(str, path)))
                grouped.setdefault(key, []).append((clip, path, kind, original))
    slots = []
    text_targets = []
    color_index = 0
    files: dict[str, bytes] = {}
    source_group_by_digest: dict[str, str] = {}
    pending_cutout_parents: list[tuple[dict, str]] = []

    def group_for_digest(digest_val: str | None) -> str | None:
        if not digest_val:
            return None
        return source_group_by_digest.setdefault(digest_val, f"media_{len(source_group_by_digest) + 1:02d}")

    def add_file(data: bytes, suffix: str):
        digest = hashlib.sha256(data).hexdigest()
        key = f"assets/{digest}.{suffix}"
        files[key] = data
        return key, digest

    for number, ((_, _, clip_id, slot_path), targets) in enumerate(sorted(grouped.items()), 1):
        clip, path, kind, original = targets[0]
        code = f"[{number:02d}]"
        zh, en = _ROLES[kind]
        media = clip.get("source")
        width, height = _size_for(clip, media if kind != "text" else None, dimensions_by_digest, original)
        ratio = Fraction(width, height)
        slot = {
            "slot_number": number, "code": code, "kind": kind, "clip_id": clip_id,
            "scene_id": clip["scene_id"], "slot_path": slot_path,
            "label_zh": f"{zh} {code}", "label_en": f"{en} {code}",
            "aspect_ratio": f"{ratio.numerator}:{ratio.denominator}",
            "dimensions": {"width": width, "height": height}, "example_value": code,
        }
        slots.append(slot)
        if kind == "text":
            orig_text = clip["object"].get("text") or ""
            font_size = float((clip["object"].get("style") or {}).get("font_size") or 36)
            slot["char_count"] = len(orig_text)
            slot["role_hint"] = (
                "hero_title" if font_size >= 64 else ("section_heading" if font_size >= 36 else "caption")
            )
            for target_clip, _, _, _ in targets:
                _numbered_text(target_clip, number, code)
                text_targets.append((slot, target_clip["clip_id"], target_clip["object"], "text"))
            continue
        orig_digest = (media or {}).get("digest")
        orig_fact = by_media.get(((media or {}).get("url"), orig_digest))
        orig_origin = ((orig_fact or {}).get("meta") or {}).get("origin") or {}
        if grp := group_for_digest(orig_digest):
            slot["source_group"] = grp
        if isinstance(orig_origin, dict) and orig_origin.get("kind") == "extract_subject":
            slot["role_hint"] = "cutout_accent"
            parent_sid = orig_origin.get("parent_snapshot_id")
            if isinstance(parent_sid, str) and parent_sid in snapshot_digest_by_id:
                pending_cutout_parents.append((slot, snapshot_digest_by_id[parent_sid]))
        else:
            lay = (clip.get("object") or {}).get("layout") or {}
            area_ratio = (float(lay.get("width") or 0) * float(lay.get("height") or 0)) / canvas_area
            if kind == "video":
                slot["role_hint"] = "hero_video" if area_ratio >= 0.35 else "inset_video"
            elif area_ratio >= 0.35:
                slot["role_hint"] = "hero_photo"
            elif area_ratio >= 0.08:
                slot["role_hint"] = "collage_photo"
            else:
                slot["role_hint"] = "thumbnail"
        png = _plate(number, kind, width, height, color_index=color_index)
        color_index += 1
        key, digest = add_file(png, "png")
        slot.update(preview_key=key, png_sha256=digest)
        if kind == "video":
            frames = _movie_frames(clip, media, fps)
            key, digest = add_file(_still_movie(png, frames, fps), "mp4")
        slot.update(media_key=key, media_sha256=digest)
        media.update(url=key, digest=digest)
        clip.pop("audio_override", None)
        if kind == "video":
            clip["object"]["muted"] = True
        elif clip["object"]["kind"] == "web":
            clip["object"]["view_id"] = f"view-{number:02d}"
    for clip_id, scene_id, slot_path, ref in _program_images(demo):
        number = len(slots) + 1
        code = f"[{number:02d}]"
        orig_digest = ref["digest"]
        size = dimensions_by_digest[orig_digest]
        width, height = _plate_size(size["width"], size["height"])
        key, digest = add_file(_plate(number, "image", width, height, color_index=color_index), "png")
        color_index += 1
        ratio = Fraction(width, height)
        pslot = {
            "slot_number": number, "code": code, "kind": "image", "clip_id": clip_id,
            "scene_id": scene_id, "slot_path": slot_path, "label_zh": f"图片 {code}", "label_en": f"Image {code}",
            "aspect_ratio": f"{ratio.numerator}:{ratio.denominator}", "dimensions": {"width":width, "height":height},
            "example_value":code, "preview_key":key, "png_sha256":digest, "media_key":key, "media_sha256":digest,
            "role_hint": "program_tile",
            "template_program_asset_id": _template_snapshot_id(key),
        }
        if grp := group_for_digest(orig_digest):
            pslot["source_group"] = grp
        slots.append(pslot)
        ref.update(url=key, digest=digest)
    for slot, parent_digest in pending_cutout_parents:
        if parent_group := source_group_by_digest.get(parent_digest):
            slot["cutout_of_group"] = parent_group
    for slot, compiled_id, parent, key in text_targets:
        digest = hashlib.sha256(str(parent[key]).encode()).hexdigest()
        slot.setdefault("replacement_sha256", {})[compiled_id] = digest
    return demo, slots, files


def edit_timing(version) -> dict:
    """Exact editing clocks that the compiled, integer-frame spec cannot reconstruct."""
    def fields(record, *keys):
        return {key: record[key] for key in keys if key in record and record[key] is not None}

    timeline, scenes = version.timeline, version.scenes
    if not scenes:
        projected = content_of(version, project_scenes=True)
        timeline = projected.timeline.model_dump(mode="json")
        scenes = [s.model_dump(mode="json") for s in projected.scenes]
    tracks = []
    for track in timeline["tracks"]:
        clips = []
        for clip in track["clips"]:
            item = fields(clip, "clip_id", "scene_id", "linked_group_id", "playback_rate", "preserve_pitch",
                          "source_time_curve")
            item["object_id"] = clip["object"]["object_id"]
            if clip["object"]["kind"] == "video":
                item["muted"] = clip["object"].get("muted", False)
            item["range"] = fields(clip["range"], "start", "end")
            source_range = (clip.get("source") or {}).get("source_range")
            if source_range:
                item["source_range"] = fields(source_range, "start", "end")
            animations = []
            for animation in clip.get("animations", []):
                timing = fields(animation, "animation_id", "property")
                timing["keyframes"] = [fields(frame, "at") for frame in animation["keyframes"]]
                if part := animation.get("text_part"):
                    timing["text_part"] = fields(part, "kind", "stagger")
                animations.append(timing)
            item["animations"] = animations
            clips.append(item)
        tracks.append({**fields(track, "track_id", "kind", "role", "order"), "clips": clips})
    return {
        "settings": VersionSettings.model_validate(version.settings).model_dump(mode="json"),
        "timebase": version.settings.get("timebase", DEFAULT_TIMEBASE),
        "fps": version.settings.get("fps", {"num": 30, "den": 1}),
        "scenes": [{"scene_id": scene["scene_id"], "range": fields(scene["range"], "start", "end")}
                   for scene in scenes],
        "tracks": tracks,
        "transitions": [fields(t, "transition_id", "from_clip_id", "to_clip_id", "kind", "duration", "alignment")
                        for t in version.timeline.get("transitions", [])],
    }


def _issue(clip_id, category, reason, *, asset_id=None, slot_code=None):
    return {"clip_id": clip_id, "category": category, "reason": reason,
            **({"asset_id": str(asset_id)} if asset_id else {}),
            **({"slot_code": slot_code} if slot_code else {})}


@cache
def _bundled_foley():
    directory = FONTS_DIR.parent / "sfx"
    recordings = {}
    for entry in json.loads((directory / "manifest.json").read_bytes()):
        if entry["license"] in {"CC0", "CC0-1.0"}:
            path = directory / entry["file"]
            key = f"sfx/{entry['slug']}{path.suffix.lower()}"
            digest = hashlib.sha256(path.read_bytes()).hexdigest()
            recordings[(entry["slug"], key, digest)] = entry["attribution"]
    return recordings


def _source_credit(fact):
    """Return the credit for an independently evidenced source, or None to block."""
    key, digest, kind = fact["storage_key"], fact["digest"], fact["kind"]
    meta = fact.get("meta") or {}
    origin = meta.get("origin") if isinstance(meta.get("origin"), dict) else {}
    music = fact.get("music_row") or {}
    if (kind == "audio" and music and str(music["id"]) == (meta.get("music") or {}).get("music_id")
            and music["scope"] == "platform" and music["status"] == "curated" and music["is_public"]
            and music["file_path"].startswith("music/") and music["digest"] == digest):
        return {"category": "platform_music", "attribution": music.get("attribution") or "Repurposer"}
    sfx = fact.get("sfx_row") or {}
    if (kind == "audio" and origin.get("kind") == "library_sfx" and sfx and sfx["slug"] == origin.get("slug")
            and sfx["scope"] == "platform" and sfx["status"] in {"curated", "ready"} and sfx["license"] in {"CC0", "CC0-1.0"}
            and sfx["key"] == key and sfx["digest"] == digest):
        credit = _bundled_foley().get((sfx["slug"], key, digest))
        if credit:
            return {"category": "library_foley", "license": "CC0", "attribution": credit}
    if kind == "audio" and origin.get("kind") == "sound_recipe" and not fact.get("asset_id"):
        try:
            spec = build_sound_spec(origin["recipe_id"], params=origin["params"], tune=origin["tune"], seed=origin["seed"])
        except (KeyError, TypeError, ValueError):
            return None
        if (all(spec[k] == origin.get(k) for k in ("engine", "engine_version", "recipe_version"))
                and sound_spec_digest(spec) == origin.get("spec_sha256") and digest == origin.get("wav_digest")):
            return {"category": "sound_recipe", "attribution": "@rookie/sound-engine"}
    if (kind in {"image", "video"} and origin.get("kind") == "stock_media" and origin.get("media_kind") == kind
            and origin.get("sha256") == digest == fact.get("asset_digest") and origin == fact.get("asset_origin")):
        try:
            member = StockCandidate(**{k: kind if k == "kind" else origin[k] for k in StockCandidate.__dataclass_fields__})
        except (KeyError, TypeError, StockMediaError):
            return None
        if (member.license in {"Public Domain", "CC0"} or member.license.startswith("CC-BY ")) and member.attribution == origin.get("attribution"):
            return {"category": "stock_media", "license": member.license, "license_url": member.license_url,
                    "attribution": member.attribution, "source_url": member.source_url}
    if (kind == "image" and origin.get("kind") == "sticker"
            and fact.get("asset_digest") == digest and origin == fact.get("asset_origin")):
        from app.tools.video.stickers import STICKERS_BY_ID
        entry = STICKERS_BY_ID.get(origin.get("sticker_id"))
        if entry and origin.get("license") == entry.license_name:
            return {
                "category": "sticker",
                "license": entry.license_name,
                "attribution": f"{entry.title} ({entry.sticker_id})",
            }
    return None


def _media_refs(spec):
    for sid, ref in (spec.get("program_assets") or {}).items():
        yield f"@program:{sid}", ref
    for font in spec.get("fonts", []):
        yield "@fonts", font
    for track in spec["tracks"]:
        for clip in track["clips"]:
            for ref in (clip.get("source"), clip.get("audio_override")):
                if ref:
                    yield clip["clip_id"], ref


_FONTS = {f["digest"]: f for f in (*FONT_FILES, *DISPLAY_FONTS.values())}
def _strings(value, path=""):
    if isinstance(value, str):
        yield path, value
    if isinstance(value, list):
        for i, item in enumerate(value):
            yield from _strings(item, f"{path}.{i}")
    if isinstance(value, dict):
        for key, item in value.items():
            yield from _strings(item, f"{path}.{key}")


def _scene_program_allowed(program):
    # The HTML runtime registry pins these in-repo modules. All parameters are geometric or colors.
    name, params = program.get("module"), program.get("params")
    if name in {"authored-html", "authored-svg", "authored-canvas2d", "authored-webgl"}:
        if not isinstance(params, dict) or params.keys() - {"source", "asset_ids"}:
            return False
        source, ids = params.get("source"), params.get("asset_ids", [])
        return (isinstance(source, str) and 0 < len(source) <= 32768 and
                hashlib.sha256(source.encode()).hexdigest() == program.get("sha256") and
                isinstance(ids, list) and len(ids) <= 8 and all(isinstance(sid, str) for sid in ids))
    registry = {
        "canvas2d": "b5f0999759edb3ea12861a9ad2b3b017e9f8512e84fb76eab4132e1aded83813",
        "grid": "23250beef257bb53c7b44f52f13fb8e055c0f9803eb81322ea98021268d75b21",
        "svg": "327c3a771fa50193fb39afa393d36ad33eac08858760eafca354997013d858c7",
        "webgl": "3412981bc12dde90bad7a72db70099692fc5208e17b75901b6d9b84a4a2c6c76",
    }
    if name not in registry or program.get("sha256", registry[name]) != registry[name] or not isinstance(params, dict):
        return False
    allowed = {"color", "spacing_px", "speed_px"} if name == "grid" else {"color", "period_frames"}
    if name in {"svg", "canvas2d"}:
        allowed.add("accent")
    checks = {
        "color": lambda v: isinstance(v, str) and re.fullmatch(r"#[0-9a-fA-F]{6}", v),
        "accent": lambda v: isinstance(v, str) and re.fullmatch(r"#[0-9a-fA-F]{6}", v),
        "spacing_px": lambda v: type(v) is int and 4 <= v <= 512,
        "speed_px": lambda v: type(v) in {int, float} and -256 <= v <= 256,
        "period_frames": lambda v: type(v) is int and v > 0,
    }
    return all(k in allowed and checks[k](v) for k, v in params.items())


def audit_template(spec, slots, files, facts):
    """Check every retained byte reference against frozen server evidence, never a name prefix alone."""
    root_fields = {"family", "format", "width", "height", "fps", "background", "color_grade", "post_process", "style", "sample_rate",
                   "duration_frames", "tracks", "fonts", "transitions", "scene_cuts", "scene_programs", "program_assets", "provenance", "rhythm"}
    clip_fields = {"clip_id", "scene_id", "start_frame", "end_frame", "source", "object", "animations", "primitives",
                   "playback_rate", "preserve_pitch", "source_time_curve", "audio_override"}
    native = {k: model for k, model in (("text", TextObject), ("video", VideoObject), ("image", ImageObject),
                                        ("shape", ShapeObject), ("web", WebObject), ("audio", AudioObject),
                                        ("adjustment", AdjustmentObject), ("program", ProgramObject))}
    by_media = {(f["storage_key"], f["digest"]): f for f in facts.values()}
    slot_by_clip = {}
    for slot in slots:
        slot_by_clip.setdefault(slot["clip_id"], []).append(slot)
    issues, credits = [], {}
    if spec.keys() - root_fields:
        issues.append(_issue("@composition", "unreviewed_field", "The fixed render spec contains unknown top-level fields."))
    if "rhythm" in spec and spec["rhythm"] is not None:
        rhythm = spec["rhythm"]
        rhythm_ok = (
            isinstance(rhythm, dict)
            and not (set(rhythm.keys()) - {"bpm", "beats_s", "onsets_s"})
            and (rhythm.get("bpm") is None or (type(rhythm["bpm"]) in {int, float}))
            and all(
                rhythm.get(k) is None or (isinstance(rhythm[k], list) and all(type(v) in {int, float} for v in rhythm[k]))
                for k in ("beats_s", "onsets_s")
            )
        )
        if not rhythm_ok:
            issues.append(_issue("@composition", "unreviewed_field", "The retained rhythm metadata contains invalid values."))
    for clip_id, ref in _media_refs(spec):
        key, digest = ref.get("url"), ref.get("digest")
        if ref.get("storage_key", key) != key:
            issues.append(_issue(clip_id, "unverified_source_key", "The render URL and its stored media key disagree."))
        if clip_id == "@fonts":
            try:
                pinned = font_resources(ref["font_id"], ref["font_set_digest"], {ref["weight"]})
            except (ValueError, KeyError):
                pinned = []
            if ref not in pinned:
                issues.append(_issue(clip_id, "unverified_font", "Font is outside the pinned repository font set."))
            continue
        if key in files and hashlib.sha256(files[key]).hexdigest() == digest:
            continue
        fact = by_media.get((key, digest))
        credit = _source_credit(fact) if fact else None
        if credit:
            credits[digest] = {"sha256": digest, **credit}
        else:
            asset_id = fact.get("asset_id") if fact else None
            origin = (fact.get("meta") or {}).get("origin") or {} if fact else {}
            category = "private_upload" if asset_id and not origin else "unverified_license"
            reason = ("Private upload has no public redistribution grant." if category == "private_upload"
                      else "Retained media does not match a verified public catalog or license record.")
            code = next((s["code"] for s in slot_by_clip.get(clip_id, [])), None)
            issues.append(_issue(clip_id, category, reason,
                                 asset_id=asset_id, slot_code=code))
    for track in spec["tracks"]:
        for clip in track["clips"]:
            cid, obj = clip["clip_id"], clip["object"]
            if track.keys() - {"track_id", "kind", "role", "order", "clips"} or clip.keys() - clip_fields:
                issues.append(_issue(cid, "unreviewed_field", "The retained track or clip contains unreviewed fields."))
            kind = obj["kind"]
            if kind in native:
                checked = {k: v for k, v in obj.items() if k != "parts" or kind != "text"}
                try:
                    native[kind].model_validate(checked)
                except ValueError:
                    issues.append(_issue(cid, "unreviewed_object", "The native object contains unreviewed properties."))
                if kind == "text" and "caption" in obj:
                    issues.append(_issue(cid, "private_text", "Compiled text retains a private caption binding."))
                if kind == "program":
                    source = obj.get("source")
                    asset_ids = obj.get("asset_ids") or []
                    if (not isinstance(source, str)
                            or hashlib.sha256(source.encode()).hexdigest() != obj.get("sha256")
                            or any(sid not in (spec.get("program_assets") or {}) for sid in asset_ids)):
                        issues.append(_issue(cid, "unverified_program",
                                             "Program clip source digest or asset references failed verification."))
            else:
                issues.append(_issue(cid, "unreviewed_object", "This object kind has no public review policy."))
            for path, value in _strings(clip.get("primitives") or {}):
                key = path.rsplit(".", 1)[-1]
                if (key == "kind" and value in {"iris_circle", "diagonal_wipe", "stepped_blinds", "inset_pill",
                                                "svg_path_mask", "directional", "radial", "particle_transition"}
                        or key in {"from_path", "to_path"} and re.fullmatch(r"[AaCcHhLlMmQqSsTtVvZzEe0-9+.,\s-]+", value)
                        or key == "color" and re.fullmatch(r"#[0-9A-Fa-f]{6}", value)):
                    continue
                issues.append(_issue(cid, "unverified_primitive", "A retained primitive has unreviewed string data."))
            clip_slots = slot_by_clip.get(cid, slot_by_clip.get(cid.rsplit(":cue:", 1)[0], []))
            text_slots = {s["slot_path"]: s for s in clip_slots if s["kind"] == "text"}
            for path, slot in text_slots.items():
                value = clip
                for k in path.split("."):
                    value = value[int(k)] if isinstance(value, list) else value[k]
                digest = hashlib.sha256(str(value).encode()).hexdigest()
                if (slot.get("replacement_sha256") or {}).get(cid) != digest:
                    issues.append(_issue(cid, "private_text", f"Text at {path} differs from its generated replacement.",
                                         slot_code=slot["code"]))
            codes = {path: slot["code"] for path, slot in text_slots.items()}
            if obj["kind"] == "text":
                text = obj["text"]
                if ("object.text" not in codes or not _is_numbered_text(text, codes["object.text"])
                        or (obj.get("spans") and "".join(s["text"] for s in obj["spans"]) != text)
                        or any(p["text"] not in text for p in obj.get("parts", []))):
                    issues.append(_issue(cid, "private_text", "Retained text or text parts are missing a numbered replacement.",
                                         slot_code=codes.get("object.text")))
    for program in spec.get("scene_programs", []):
        if not _scene_program_allowed(program) or any(
            sid not in (spec.get("program_assets") or {}) for sid in program["params"].get("asset_ids", [])
        ):
            ids = [c["clip_id"] for t in spec["tracks"] for c in t["clips"] if c["scene_id"] == program["scene_id"]]
            for cid in ids or ["@scene_programs"]:
                issues.append(_issue(cid, "unverified_program", "Scene program or parameters lack a reviewed public implementation."))
    return issues, [credits[k] for k in sorted(credits)]


def _is_numbered_text(value, code):
    return bool(code and isinstance(value, str) and value.replace("\u2060", "").strip()
                and re.fullmatch(r"[\d\s\[\]·\u2060]+", value)
                and "]" not in re.sub(r"\[\d+\]", "", value))


async def _owned_facts(db, owner_id, version):
    bindings = {UUID(str(b["snapshot_id"])): b["snapshot_digest"] for b in version.sources}
    for track in version.timeline["tracks"]:
        for clip in track["clips"]:
            for ref in (clip.get("source"), clip.get("audio_override")):
                if ref and bindings.get(UUID(str(ref["snapshot_id"]))) != ref["snapshot_digest"]:
                    raise HTTPException(404, "Composition source unavailable.")
    rows = (await db.execute(
        select(SourceSnapshot, Asset).outerjoin(Asset, SourceSnapshot.asset_id == Asset.id)
        .where(SourceSnapshot.id.in_(bindings), SourceSnapshot.owner_id == owner_id)
    )).all() if bindings else []
    facts = {}
    for snap, asset in rows:
        if bindings[snap.id] != snap.digest or asset and asset.user_id != owner_id:
            raise HTTPException(404, "Composition source unavailable.")
        meta = snap.meta or {}
        fact = {"owner_id": owner_id, "kind": snap.kind, "storage_key": snap.storage_key,
                "digest": snap.digest, "duration_ticks": snap.duration_ticks, "meta": meta, "asset_id": snap.asset_id}
        if asset:
            source_meta = asset.meta or {}
            origin = source_meta.get("origin") if isinstance(source_meta.get("origin"), dict) else {}
            if (origin.get("kind") == "stock_media" and asset.project_id
                    and snap.origin_project_id == asset.project_id and asset.id == uuid5(
                        asset.project_id, f"stock:{origin.get('candidate_set_id')}:{origin.get('member_index')}")):
                fact.update(asset_origin=origin, asset_digest=source_meta.get("content_sha256"))
            elif origin.get("kind") == "sticker" and origin.get("sticker_id"):
                from app.tools.video.stickers import STICKERS_BY_ID
                if origin["sticker_id"] in STICKERS_BY_ID:
                    fact.update(asset_origin=origin, asset_digest=source_meta.get("content_sha256"))
        facts[snap.id] = fact
    if facts.keys() != bindings.keys():
        raise HTTPException(404, "Composition source unavailable.")
    return facts


async def _catalog_evidence(db, fact):
    meta = fact["meta"]
    music_id = (meta.get("music") or {}).get("music_id")
    if music_id and fact["kind"] == "audio" and not fact["asset_id"]:
        try:
            identifier = UUID(music_id)
        except (ValueError, TypeError, AttributeError):
            return
        music = await db.get(Music, identifier)
        if (music and music.scope == "platform" and music.status == "curated" and music.is_public
                and music.file_path.startswith("music/")):
            digest = (music.meta or {}).get("content_sha256")
            if not digest:
                try:
                    digest = hashlib.sha256(await storage.read(music.file_path)).hexdigest()
                except (OSError, ClientError, BotoCoreError):
                    return
            fact["music_row"] = {"id": str(music.id), "file_path": music.file_path, "scope": music.scope,
                                 "status": music.status, "is_public": music.is_public, "digest": digest,
                                 "attribution": music.attribution}
    origin = meta.get("origin") if isinstance(meta.get("origin"), dict) else {}
    if origin.get("kind") == "library_sfx" and not fact["asset_id"]:
        row = await db.scalar(select(SoundEffect).where(SoundEffect.slug == origin.get("slug"),
                                   SoundEffect.engine_kind == "sample", SoundEffect.scope == "platform",
                                   SoundEffect.owner_id.is_(None)))
        if row:
            fact["sfx_row"] = {"slug": row.slug, "scope": row.scope, "status": row.status,
                               "license": row.license, "key": row.storage_key, "digest": row.content_sha256,
                               "attribution": row.attribution}


async def _fixed_template_input(db, owner_id, composition, version, facts):
    # Completed Outputs may carry richer renderer fields than the editing model (e.g. Foley or time curves).
    provenance = {"composition_id": str(composition.id), "composition_version_id": str(version.id),
                  "content_digest": version.content_digest}
    exports = (await db.scalars(
        select(Output).join(Project, Output.project_id == Project.id).where(
            Project.user_id == owner_id, Output.composition_id == composition.id, Output.composition_version_id == version.id,
            Output.type == "video", Output.render_status == RenderStatus.COMPLETED
        ).order_by(Output.id)
    )).all()
    if exports:
        spec = exports[0].render_spec
        for output in exports:
            if (not isinstance(output.render_spec, dict) or output.render_spec != spec
                    or spec.get("provenance") != provenance or spec.get("family") != "video" or spec.get("format") != 1
                    or (output.payload or {}).get("composition_digest") != version.content_digest
                    or not (output.files or {}).get("video")):
                raise ValueError("Completed outputs disagree with the fixed version or its delivery record.")
        return {"timeline": version.timeline, "settings": version.settings}, spec
    content = content_of(version, project_scenes=True)
    if any(c.object.kind == "speech" for t in content.timeline.tracks for c in t.clips):
        from app.tools.video.export import fixed_export_spec
        project = await db.get(Project, composition.origin_project_id) if composition.origin_project_id else None
        if project:
            spec, missing = await fixed_export_spec(db, project, composition, version)
            if missing:
                issues = [_issue(m["clip_id"], "unfixed_media", "This clip requires fixed speech media.")
                          for m in missing]
                raise HTTPException(422, {"public_eligible": False, "blocking_issues": issues})
            return content, spec
    return content, compile_video_spec(content, facts, composition_id=composition.id,
                                       version_id=version.id, content_digest=version.content_digest)


async def _collect_template_files(spec, files, facts, issues):
    # Only approved media with an exact (key, digest) grant can enter distributable files.
    allowed = {(f["storage_key"], f["digest"]) for f in facts.values() if _source_credit(f)}
    replacements = {}
    for cid, ref in _media_refs(spec):
        key, digest = ref["url"], ref.get("digest")
        if key in files or (key, digest) in replacements:
            continue
        font = _FONTS.get(digest) if cid == "@fonts" else None
        if font and key == font_storage_key(font["filename"], digest):
            name = font["filename"]
            data = await asyncio.to_thread((FONTS_DIR / name).read_bytes)
        elif (key, digest) in allowed:
            name = key
            try:
                data = await storage.read(key)
            except (OSError, ClientError, BotoCoreError):
                issues.append(_issue(cid, "missing_media", "Approved fixed source bytes are unavailable."))
                continue
        else:
            continue
        if hashlib.sha256(data).hexdigest() != digest:
            issues.append(_issue(cid, "digest_mismatch", "Retained bytes differ from their frozen SHA-256."))
            continue
        target = f"assets/{digest}{Path(name).suffix.lower()}"
        files[target] = data
        replacements[(key, digest)] = target
    for _, ref in _media_refs(spec):
        target = replacements.get((ref["url"], ref.get("digest")))
        if target:
            ref["url"] = target
            if "storage_key" in ref:
                ref["storage_key"] = ref["url"]
    return replacements


def _sanitize_editing_text(clip: dict, number: int, code: str) -> None:
    """Replace private text on an editing-model clip with its numbered placeholder code."""
    obj = clip["object"]
    obj.pop("caption", None)
    original = obj.get("text") or ""
    anims = clip.get("animations") or []
    targeted = {a["text_part"]["kind"] for a in anims if isinstance(a.get("text_part"), dict) and a["text_part"].get("kind")}
    rich_spans = obj.get("spans")
    source_positions = [] if rich_spans else None
    if "grapheme" in targeted or (rich_spans and not targeted):
        words = derive_text_parts(original, "word")
        digits, pieces, cursor, wi = f"{number:02d}", [], 0, 0
        for i, grapheme in enumerate(derive_text_parts(original, "grapheme")):
            start, end = grapheme.text_range.start, grapheme.text_range.end
            pieces.append(original[cursor:start])
            if source_positions is not None:
                source_positions.extend(range(cursor, start))
            while wi < len(words) and words[wi].text_range.end <= start:
                wi += 1
            inside = wi < len(words) and words[wi].text_range.start < start < words[wi].text_range.end
            if grapheme.text.isspace():
                replacement = grapheme.text
            elif inside or all(unicodedata.category(c)[0] in "LNM" for c in grapheme.text):
                replacement = digits[i % len(digits)]
            else:
                replacement = "·"
            pieces.append(replacement)
            if source_positions is not None:
                source_positions.extend([start] * len(replacement))
            cursor = end
        pieces.append(original[cursor:])
        if source_positions is not None:
            source_positions.extend(range(cursor, len(original)))
        text = "".join(pieces)
    elif targeted:
        text, _ = _numbered_words(original, code, set(targeted), timed=False, source_positions=source_positions)
    else:
        text = code
    if rich_spans:
        from bisect import bisect_left
        if "".join(span["text"] for span in rich_spans) == original and len(source_positions) == len(text):
            public_spans, original_end, left = [], 0, 0
            for span in rich_spans:
                original_end += len(span["text"])
                right = bisect_left(source_positions, original_end, lo=left)
                if right > left:
                    public_spans.append({**span, "text": text[left:right]})
                left = right
            obj["spans"] = public_spans
        else:
            obj.pop("spans", None)
    obj["text"] = text
    for anim in anims:
        tp = anim.get("text_part")
        if isinstance(tp, dict) and tp.get("kind"):
            tp["part_ids"] = [p.part_id for p in derive_text_parts(text, tp["kind"])]


def _safe_public_source_meta(fact: dict) -> dict:
    """Project only privacy-safe, public metadata for a retained template source."""
    meta = fact.get("meta") or {}
    out: dict = {}
    for key in ("width", "height", "has_audio", "has_alpha", "content_type"):
        if key in meta and meta[key] is not None:
            out[key] = meta[key]
    if isinstance(meta.get("media"), dict):
        media = {k: meta["media"][k] for k in ("width", "height", "has_audio", "has_alpha") if k in meta["media"]}
        if media:
            out["media"] = media
    if isinstance(meta.get("beat_analysis"), dict):
        ba = meta["beat_analysis"]
        safe_ba = {k: ba[k] for k in ("bpm", "beats_s", "onsets_s") if k in ba}
        if safe_ba:
            out["beat_analysis"] = safe_ba
    origin = meta.get("origin")
    if isinstance(origin, dict) and origin.get("kind") in {"sticker", "sound_recipe", "library_sfx"}:
        out["origin"] = deepcopy(origin)
    return out


def build_template_composition(
    raw_content: CompositionContent | dict,
    slots: list[dict],
    files: dict[str, bytes],
    facts: dict,
    retained_paths: dict[tuple[str, str], str],
) -> tuple[dict, list[dict]]:
    """Build a schema-valid, privacy-sanitized CompositionContent from the same audited source."""
    raw = raw_content.model_dump(mode="json") if isinstance(raw_content, CompositionContent) else deepcopy(raw_content)
    raw.pop("creative_state", None)
    facts_by_sid = {str(sid): fact for sid, fact in facts.items()}
    slot_by_clip_path = {(s["clip_id"], s["slot_path"]): s for s in slots}
    program_slot_by_orig_sid = {
        s["slot_path"].removeprefix("program_assets."): s
        for s in slots
        if s["slot_path"].startswith("program_assets.")
    }

    bindings: dict[str, dict] = {}
    template_sources: dict[str, dict] = {}

    def reg_source(path: str, kind: str, *, duration_ticks: int | None = None, meta: dict | None = None) -> tuple[str, str]:
        digest = hashlib.sha256(files[path]).hexdigest()
        sid = _template_snapshot_id(path)
        bindings[sid] = {"snapshot_id": sid, "snapshot_digest": digest}
        if sid not in template_sources:
            template_sources[sid] = {
                "snapshot_id": sid,
                "path": path,
                "sha256": digest,
                "kind": kind,
                "duration_ticks": duration_ticks,
                "meta": meta or {},
            }
        elif duration_ticks is not None and template_sources[sid]["duration_ticks"] is None:
            template_sources[sid]["duration_ticks"] = duration_ticks
        return sid, digest

    def rewrite_program_assets(asset_ids: list[str] | None, source_code: str | None) -> tuple[list[str] | None, str | None, str | None]:
        if not asset_ids:
            return asset_ids, source_code, None
        new_ids: list[str] = []
        new_source = source_code
        for orig_sid in asset_ids:
            slot = program_slot_by_orig_sid.get(orig_sid)
            if slot is None:
                raise ValueError(f"Unmapped program asset {orig_sid} during template composition build")
            path = slot["media_key"]
            dims = slot.get("dimensions") or {}
            new_sid, _ = reg_source(
                path,
                "image",
                meta={"width": dims.get("width"), "height": dims.get("height"), "content_type": "image/png"},
            )
            slot["template_program_asset_id"] = new_sid
            if new_sid not in new_ids:
                new_ids.append(new_sid)
            if isinstance(new_source, str) and orig_sid in new_source:
                new_source = new_source.replace(orig_sid, new_sid)
        new_sha = hashlib.sha256(new_source.encode()).hexdigest() if isinstance(new_source, str) else None
        return new_ids, new_source, new_sha

    for track in raw["timeline"]["tracks"]:
        for clip in track["clips"]:
            cid = clip["clip_id"]
            obj = clip["object"]
            kind = obj["kind"]
            if kind == "text":
                slot = slot_by_clip_path.get((cid, "object.text"))
                if slot is None:
                    raise ValueError(f"Text clip {cid} is missing a template slot")
                _sanitize_editing_text(clip, slot["slot_number"], slot["code"])
                continue
            if kind == "program":
                new_ids, new_src, new_sha = rewrite_program_assets(obj.get("asset_ids"), obj.get("source"))
                if new_ids is not None:
                    obj["asset_ids"] = new_ids
                if new_src is not None and new_sha is not None:
                    obj["source"] = new_src
                    obj["sha256"] = new_sha
                continue
            src = clip.get("source")
            if not src:
                continue
            orig_sid = str(src["snapshot_id"])
            orig_fact = facts_by_sid.get(orig_sid)
            slot = slot_by_clip_path.get((cid, "source"))
            if slot is not None:
                path = slot["media_key"]
                dims = slot.get("dimensions") or {}
                clip.pop("audio_override", None)
                if kind == "video":
                    src_kind = "video"
                    dur = (orig_fact or {}).get("duration_ticks")
                    if dur is None:
                        sr = src.get("source_range") or clip["range"]
                        dur = max(1, int(sr["end"]))
                    meta = {"width": dims.get("width"), "height": dims.get("height"), "content_type": "video/mp4", "has_audio": False}
                    obj["muted"] = True
                elif kind == "web":
                    src_kind = "web"
                    dur = None
                    view_id = f"view-{slot['slot_number']:02d}"
                    obj["view_id"] = view_id
                    meta = {
                        "views": [{
                            "view_id": view_id,
                            "width": dims.get("width"),
                            "height": dims.get("height"),
                            "storage_key": f"template-media/{Path(path).name}",
                            "digest": slot["media_sha256"],
                        }],
                    }
                else:
                    src_kind = "image"
                    dur = None
                    meta = {"width": dims.get("width"), "height": dims.get("height"), "content_type": "image/png"}
                new_sid, new_digest = reg_source(path, src_kind, duration_ticks=dur, meta=meta)
                src["snapshot_id"] = new_sid
                src["snapshot_digest"] = new_digest
                continue
            # Retained public asset (sticker, curated music, library SFX, sound_recipe)
            if orig_fact is None:
                raise ValueError(f"Missing fact for retained clip {cid}")
            pkg_path = retained_paths.get((orig_fact["storage_key"], orig_fact["digest"]))
            if not pkg_path or pkg_path not in files:
                raise ValueError(f"Retained asset for clip {cid} was not collected into template files")
            new_sid, new_digest = reg_source(
                pkg_path,
                orig_fact["kind"],
                duration_ticks=orig_fact.get("duration_ticks"),
                meta=_safe_public_source_meta(orig_fact),
            )
            src["snapshot_id"] = new_sid
            src["snapshot_digest"] = new_digest
            clip.pop("audio_override", None)

    for program in raw["timeline"].get("scene_programs") or []:
        params = program.get("params") or {}
        if params.get("asset_ids"):
            new_ids, new_src, new_sha = rewrite_program_assets(params.get("asset_ids"), params.get("source"))
            params["asset_ids"] = new_ids
            if new_src is not None:
                params["source"] = new_src
                program["sha256"] = new_sha

    raw["sources"] = [bindings[k] for k in sorted(bindings)]
    validated = CompositionContent.model_validate(raw).model_dump(mode="json")
    return validated, [template_sources[k] for k in sorted(template_sources)]


def _draft_for_template(version, blueprint, spec, template_composition=None):
    items = [("blueprint.json", blueprint), ("demo_video_spec.json", spec)]
    if template_composition is not None:
        items.append(("template_composition.json", template_composition))
    refs = []
    for filename, obj in items:
        value = json.dumps(obj, sort_keys=True, ensure_ascii=False, separators=(",", ":"))
        refs.append(SkillSource(path=f"references/{filename}", role="reference",
                                digest=hashlib.sha256(value.encode()).hexdigest(), text=value))
    return SkillDraft(
        name=f"composition-{version.composition_id}", description="Numbered composition template",
        instructions="Use the numbered slots and the fixed demo video specification in references/.",
        references=refs, source_hash=canonical_json_hash([r.digest for r in refs]),
        source_uri=f"composition://{version.composition_id}", source_revision=str(version.id),
        capability_report=SkillCapabilityReport(supported=[COMPOSITION_TEMPLATE_CAPABILITY]),
    )


def template_reference_context(version) -> dict:
    """Opening context uses the reviewed shot/slot timing without granting access to template media."""
    blueprint, spec, template_comp = load_composition_template_content(version)
    try:
        timing = blueprint["edit_timing"]
        timebase = int(timing["timebase"]) or DEFAULT_TIMEBASE
        scenes = {s["scene_id"]: i for i, s in enumerate(timing["scenes"], 1)}
        clips = {c["clip_id"]: (t["role"], c) for t in timing["tracks"] for c in t["clips"]}
        clips.update({s["scene_id"] + ":program": ("program", s) for s in timing["scenes"]})
        slots = []
        media_groups: set[str] = set()
        text_count = 0
        for slot in blueprint["slots"]:
            role, clip = clips[slot["clip_id"]]
            scene_number = scenes[slot["scene_id"]] if slot["scene_id"] is not None else None
            rng = clip["range"]
            entry = {
                "code": slot["code"],
                "kind": slot["kind"],
                "role": role,
                "scene": scene_number,
                "range": rng,
                "time_seconds": [round(rng["start"] / timebase, 2), round(rng["end"] / timebase, 2)],
                "aspect_ratio": slot["aspect_ratio"],
                "label": slot["label_en"],
            }
            for opt_key in ("role_hint", "source_group", "cutout_of_group", "char_count"):
                if slot.get(opt_key) is not None:
                    entry[opt_key] = slot[opt_key]
            if slot["kind"] == "text":
                text_count += 1
            elif slot.get("source_group"):
                media_groups.add(slot["source_group"])
            slots.append(entry)
        retained_stickers = sum(1 for a in blueprint.get("attributions") or [] if a.get("category") == "sticker")
        return {
            "version_id": str(version.id),
            "timebase": timebase,
            "fps": spec["fps"],
            "width": spec["width"],
            "height": spec["height"],
            "duration_seconds": round(spec["duration_frames"] * spec["fps"]["den"] / spec["fps"]["num"], 2),
            "has_editable_composition": template_comp is not None,
            "unique_media_groups": len(media_groups),
            "text_slot_count": text_count,
            "retained_stickers": retained_stickers,
            "scenes": [s["range"] for s in timing["scenes"]],
            "slots": slots,
        }
    except (KeyError, TypeError) as exc:
        raise ValueError("Incomplete template timing or slot reference") from exc


def load_composition_template_content(version) -> tuple[dict, dict, dict | None]:
    """Read immutable template references (blueprint, demo VideoSpec, and optional sanitized CompositionContent)."""
    try:
        refs = {ref["path"]: ref for ref in version.references}
        base_names = ("references/blueprint.json", "references/demo_video_spec.json")
        has_comp_ref = "references/template_composition.json" in refs
        names = (*base_names, "references/template_composition.json") if has_comp_ref else base_names
        if len(version.references) != len(names) or canonical_json_hash([refs[name]["digest"] for name in names]) != version.source_hash:
            raise ValueError("Composition package references do not match its saved source hash")
        package = []
        for name in names:
            ref = refs[name]
            if hashlib.sha256(ref["text"].encode()).hexdigest() != ref["digest"]:
                raise ValueError(f"Template reference digest mismatch: {name}")
            package.append(json.loads(ref["text"]))
        blueprint, spec = package[0], package[1]
        template_comp = package[2] if has_comp_ref else None
        if (blueprint["format"] != COMPOSITION_TEMPLATE_CAPABILITY
                or blueprint["demo_video_spec"] != "demo_video_spec.json" or blueprint["public_eligible"] is not True
                or spec["family"] != "video" or spec["format"] != 1):
            raise ValueError("Composition template has no eligible fixed video specification")
        if blueprint.get("template_composition") == "template_composition.json" and template_comp is None:
            raise ValueError("Template declares template_composition.json but reference is missing")
        if template_comp is not None:
            CompositionContent.model_validate(template_comp)

        assets = {}
        for asset in blueprint["assets"]:
            path, digest = asset["path"], asset["sha256"]
            match = re.fullmatch(r"assets/([0-9a-f]{64})(?:\.[a-z0-9]+)?", path)
            if (not match or match[1] != digest or path in assets or type(asset["byte_size"]) is not int
                    or asset["byte_size"] <= 0 or not re.fullmatch(r"[a-zA-Z0-9.+_-]+/[a-zA-Z0-9.+_-]+", asset["mime_type"])
                    or asset["storage_key"] != f"template-media/{path.removeprefix('assets/')}"):
                raise ValueError("Invalid content-addressed template asset")
            assets[path] = asset
        if template_comp is not None:
            for item in blueprint.get("template_sources") or []:
                path = item["path"]
                if path not in assets or item["sha256"] != assets[path]["sha256"]:
                    raise ValueError("Template editable source does not match asset manifest")
        slots = {}
        for index, slot in enumerate(blueprint["slots"], 1):
            target = (slot["clip_id"], slot["slot_path"])
            if (slot["code"] != f"[{index:02d}]" or slot["slot_number"] != index
                    or target in slots or slot["kind"] not in _ROLES):
                raise ValueError("Invalid numbered template slot")
            if slot["kind"] != "text":
                for key, sha in (("preview_key", "png_sha256"), ("media_key", "media_sha256")):
                    if assets[slot[key]]["sha256"] != slot[sha]:
                        raise ValueError(f"{slot['code']}: invalid placeholder asset")
            slots[target] = slot
        credits = {item["sha256"] for item in blueprint["attributions"]}
        placeholder_paths = {s[key] for s in slots.values() if s["kind"] != "text" for key in ("media_key", "preview_key")}
        used_paths = set(placeholder_paths)
        for location, ref in _media_refs(spec):
            path = ref["url"]
            if path not in assets or ref["digest"] != assets[path]["sha256"] or ref.get("storage_key", path) != path:
                raise ValueError("Template media reference does not match the asset manifest")
            if location == "@fonts":
                if ref["digest"] not in _FONTS:
                    raise ValueError("Template uses an unregistered font")
            elif path not in placeholder_paths and ref["digest"] not in credits:
                raise ValueError("Retained template media has no public attribution")
            used_paths.add(path)
        if used_paths != assets.keys():
            raise ValueError("Template manifest includes unreferenced media")
        found = set()
        for clip_id, scene_id, slot_path, ref in _program_images(spec):
            target = (clip_id, slot_path)
            slot = slots[target]
            if slot["scene_id"] != scene_id or slot["kind"] != "image" or ref["url"] != slot["media_key"]:
                raise ValueError("Program image differs from its template slot")
            found.add(target)
        for track in spec["tracks"]:
            for clip in track["clips"]:
                cid = clip["clip_id"]
                for path, kind in _slot_paths(clip):
                    target = (cid, ".".join(map(str, path)))
                    if target not in slots and ":cue:" in cid:
                        target = (cid.rsplit(":cue:", 1)[0], target[1])
                    value = clip
                    for key in path:
                        value = value[key]
                    if target not in slots and kind != "text" and value["digest"] in credits:
                        continue
                    slot = slots[target]
                    if slot["kind"] != kind or slot["scene_id"] != clip["scene_id"]:
                        raise ValueError(f"{slot['code']}: mismatched template slot")
                    if kind == "text":
                        if hashlib.sha256(str(value).encode()).hexdigest() != slot["replacement_sha256"][cid]:
                            raise ValueError(f"{slot['code']}: mismatched example text")
                    elif value["url"] != slot["media_key"]:
                        raise ValueError(f"{slot['code']}: mismatched placeholder")
                    found.add(target)
        if slots.keys() != found:
            raise ValueError("Template contains unused slot targets")
        return blueprint, spec, template_comp
    except (KeyError, IndexError, TypeError, AttributeError) as exc:
        raise ValueError("Incomplete composition template package") from exc


def load_composition_template(version) -> tuple[dict, dict]:
    """Read the immutable blueprint and demo VideoSpec."""
    blueprint, spec, _ = load_composition_template_content(version)
    return blueprint, spec


def resolve_template_media(spec, assets):
    """Resolve transport URLs on a copy; the editing package always retains relative keys."""
    resolved = deepcopy(spec)
    urls = {asset["path"]: storage.public_url(asset["storage_key"]) for asset in assets}
    for _, ref in _media_refs(resolved):
        ref["url"] = urls[ref["url"]]
    return resolved


async def _resolve_user_visual_snapshot(db, *, owner_id: UUID, project_id: UUID, source_id: str | None, asset_id: str | None) -> SourceSnapshot:
    from app.editing.sources import snapshot_accessible_in_project
    from app.tools.video.preparation import snapshot_image_asset, snapshot_video_asset

    if asset_id:
        asset = await db.get(Asset, UUID(str(asset_id)))
        if (asset is None or asset.user_id != owner_id or asset.project_id not in (None, project_id)
                or asset.persona_id is not None or asset.type not in {"image", "video"}):
            raise ValueError(f"Asset {asset_id} is not an accessible visual asset in this project.")
        source = await db.scalar(select(SourceSnapshot).where(
            SourceSnapshot.asset_id == asset.id, SourceSnapshot.owner_id == owner_id,
            SourceSnapshot.kind == asset.type, SourceSnapshot.digest == (asset.meta or {}).get("content_sha256"),
        ).order_by(SourceSnapshot.captured_at, SourceSnapshot.id).limit(1))
        if source is None:
            freeze = snapshot_image_asset if asset.type == "image" else snapshot_video_asset
            source = await freeze(db, asset, owner_id=owner_id)
    elif source_id:
        source = await db.get(SourceSnapshot, UUID(str(source_id)))
    else:
        raise ValueError("Media slot binding requires source_id or asset_id.")
    if (not snapshot_accessible_in_project(source, owner_id=owner_id, project_id=project_id)
            or source.kind not in {"image", "video"} or not source.storage_key):
        raise ValueError(f"Source {source_id or asset_id} is not accessible in this project.")
    return source


def _apply_user_text_to_clip(clip: dict, new_text: str) -> None:
    obj = clip["object"]
    obj["text"] = new_text
    obj.pop("spans", None)
    obj.pop("caption", None)
    for anim in clip.get("animations") or []:
        tp = anim.get("text_part")
        if isinstance(tp, dict) and tp.get("kind"):
            tp["part_ids"] = [p.part_id for p in derive_text_parts(new_text, tp["kind"])]


def _apply_user_media_to_clip(clip: dict, snapshot: SourceSnapshot) -> None:
    obj = clip["object"]
    cur_kind = obj["kind"]
    new_src = {"snapshot_id": str(snapshot.id), "snapshot_digest": snapshot.digest}
    if snapshot.kind == "image":
        if cur_kind == "video":
            keep = {k: obj[k] for k in ("object_id", "layout", "transform", "opacity", "fit", "crop", "frame",
                                        "mask", "blend_mode", "color_grade", "visual_fx", "post_process_bypass") if k in obj}
            clip["object"] = {"kind": "image", **keep}
            clip.pop("playback_rate", None)
            clip.pop("preserve_pitch", None)
            clip.pop("source_time_curve", None)
        elif cur_kind == "web":
            keep = {k: obj[k] for k in ("object_id", "layout", "transform", "opacity", "fit", "crop", "frame",
                                        "mask", "blend_mode", "color_grade", "visual_fx", "post_process_bypass") if k in obj}
            clip["object"] = {"kind": "image", **keep}
        clip["source"] = new_src
        clip.pop("audio_override", None)
    else:
        dur_ticks = max(1, int(snapshot.duration_ticks or 1))
        clip_dur = max(1, int(clip["range"]["end"]) - int(clip["range"]["start"]))
        if cur_kind != "video":
            keep = {k: obj[k] for k in ("object_id", "layout", "transform", "opacity", "fit", "crop", "frame",
                                        "mask", "blend_mode", "color_grade", "visual_fx", "post_process_bypass") if k in obj}
            clip["object"] = {"kind": "video", "muted": True, **keep}
            new_src["source_range"] = {"start": 0, "end": min(clip_dur, dur_ticks)}
        else:
            sr = (clip.get("source") or {}).get("source_range")
            if sr:
                s_start = min(max(0, int(sr["start"])), max(0, dur_ticks - 1))
                s_end = min(max(s_start + 1, int(sr["end"])), dur_ticks)
                new_src["source_range"] = {"start": s_start, "end": s_end}
            else:
                new_src["source_range"] = {"start": 0, "end": min(clip_dur, dur_ticks)}
            clip.pop("source_time_curve", None)
        clip["source"] = new_src


async def instantiate_composition_template(
    db,
    *,
    owner_id: UUID,
    project: Project,
    template_version,
    composition_id: UUID | None = None,
    base_version_id: UUID | None = None,
    name: str | None = None,
    slot_bindings: list[dict] | None = None,
    propagate_shared: bool = True,
) -> dict:
    """Instantiate an audited composition template into a real editable CompositionVersion in one atomic commit."""
    from app.editing.sources import register_snapshot
    from app.editing.store import apply_composition_edits
    from app.models.tables import Composition

    blueprint, spec, template_comp = load_composition_template_content(template_version)
    if template_comp is None:
        raise ValueError("This legacy template does not include an editable composition snapshot.")

    hydrated = deepcopy(template_comp)
    slots: list[dict] = blueprint["slots"]
    assets_by_path = {a["path"]: a for a in blueprint["assets"]}
    tsources_by_sid = {item["snapshot_id"]: item for item in (blueprint.get("template_sources") or [])}

    # Index slots by code ("[01]" & "01"), clip_id, and source_group
    slots_by_code = {s["code"]: s for s in slots}
    slots_by_num = {f"{s['slot_number']:02d}": s for s in slots}
    slots_by_clip = {}
    for s in slots:
        slots_by_clip.setdefault(s["clip_id"], []).append(s)
    slots_by_group: dict[str, list[dict]] = {}
    for s in slots:
        if grp := s.get("source_group"):
            slots_by_group.setdefault(grp, []).append(s)

    # Resolve requested slot bindings into exact per-slot operations
    ops_by_code: dict[str, dict] = {}
    group_media_bindings: dict[str, dict] = {}
    for item in (slot_bindings or []):
        target = str(item.get("slot") or "").strip()
        if not target:
            raise ValueError("Each slot binding must specify a non-empty 'slot' code, clip_id, or source_group.")
        if target in slots_by_code:
            matched = [slots_by_code[target]]
        elif target in slots_by_num:
            matched = [slots_by_num[target]]
        elif target in slots_by_group:
            matched = list(slots_by_group[target])
        elif target in slots_by_clip:
            matched = list(slots_by_clip[target])
        else:
            raise ValueError(f"Unknown template slot {target!r}.")
        for slot in matched:
            ops_by_code[slot["code"]] = item
            if (propagate_shared and slot["kind"] != "text" and not item.get("remove")
                    and (item.get("source_id") or item.get("asset_id")) and slot.get("source_group")):
                group_media_bindings.setdefault(slot["source_group"], item)

    # Propagate shared media bindings to any unbound slots sharing the same source_group
    if propagate_shared:
        for grp, binding in group_media_bindings.items():
            for sibling in slots_by_group.get(grp, []):
                if sibling["code"] not in ops_by_code:
                    ops_by_code[sibling["code"]] = binding

    # Resolve all user visual snapshots once (owner-checked)
    resolved_user_snaps: dict[tuple[str | None, str | None], SourceSnapshot] = {}
    for code, item in ops_by_code.items():
        slot = slots_by_code[code]
        if item.get("remove") or slot["kind"] == "text":
            continue
        key = (str(item["source_id"]) if item.get("source_id") else None,
               str(item["asset_id"]) if item.get("asset_id") else None)
        if key not in resolved_user_snaps:
            resolved_user_snaps[key] = await _resolve_user_visual_snapshot(
                db, owner_id=owner_id, project_id=project.id, source_id=key[0], asset_id=key[1]
            )

    # Apply text, media, program_asset, and removal operations onto hydrated composition
    removed_clip_ids: set[str] = set()
    filled_codes: set[str] = set()
    program_sid_remap: dict[str, SourceSnapshot] = {}

    for slot in slots:
        op = ops_by_code.get(slot["code"])
        if not op:
            continue
        if slot["slot_path"].startswith("program_assets."):
            if op.get("remove"):
                continue
            key = (str(op["source_id"]) if op.get("source_id") else None,
                   str(op["asset_id"]) if op.get("asset_id") else None)
            tpl_sid = slot.get("template_program_asset_id")
            if tpl_sid and key in resolved_user_snaps:
                program_sid_remap[tpl_sid] = resolved_user_snaps[key]
                filled_codes.add(slot["code"])

    clips_by_id = {c["clip_id"]: c for t in hydrated["timeline"]["tracks"] for c in t["clips"]}
    for slot in slots:
        op = ops_by_code.get(slot["code"])
        if not op or slot["slot_path"].startswith("program_assets."):
            continue
        clip = clips_by_id.get(slot["clip_id"])
        if clip is None:
            continue
        if op.get("remove"):
            removed_clip_ids.add(slot["clip_id"])
            filled_codes.add(slot["code"])
            continue
        if slot["kind"] == "text":
            new_text = op.get("text")
            if not isinstance(new_text, str) or not new_text.strip():
                raise ValueError(f"Text slot {slot['code']} requires non-empty 'text'.")
            _apply_user_text_to_clip(clip, new_text)
            filled_codes.add(slot["code"])
        else:
            key = (str(op["source_id"]) if op.get("source_id") else None,
                   str(op["asset_id"]) if op.get("asset_id") else None)
            _apply_user_media_to_clip(clip, resolved_user_snaps[key])
            filled_codes.add(slot["code"])

    if removed_clip_ids:
        for track in hydrated["timeline"]["tracks"]:
            track["clips"] = [c for c in track["clips"] if c["clip_id"] not in removed_clip_ids]
        hydrated["timeline"]["transitions"] = [
            tr for tr in (hydrated["timeline"].get("transitions") or [])
            if tr.get("from_clip_id") not in removed_clip_ids and tr.get("to_clip_id") not in removed_clip_ids
        ]

    # Remap any bound ProgramObject / scene_programs asset_ids and inline source UUIDs
    def remap_program(asset_ids: list[str] | None, source_code: str | None) -> tuple[list[str] | None, str | None, str | None]:
        if not asset_ids or not program_sid_remap:
            return asset_ids, source_code, None
        new_ids: list[str] = []
        new_src = source_code
        changed = False
        for sid in asset_ids:
            if sid in program_sid_remap:
                user_sid = str(program_sid_remap[sid].id)
                changed = True
                if user_sid not in new_ids:
                    new_ids.append(user_sid)
                if isinstance(new_src, str) and sid in new_src:
                    new_src = new_src.replace(sid, user_sid)
            else:
                if sid not in new_ids:
                    new_ids.append(sid)
        if not changed:
            return asset_ids, source_code, None
        new_sha = hashlib.sha256(new_src.encode()).hexdigest() if isinstance(new_src, str) else None
        return new_ids, new_src, new_sha

    for track in hydrated["timeline"]["tracks"]:
        for clip in track["clips"]:
            obj = clip["object"]
            if obj["kind"] == "program" and obj.get("asset_ids"):
                new_ids, new_src, new_sha = remap_program(obj.get("asset_ids"), obj.get("source"))
                if new_sha is not None:
                    obj["asset_ids"] = new_ids
                    obj["source"] = new_src
                    obj["sha256"] = new_sha
    for program in hydrated["timeline"].get("scene_programs") or []:
        params = program.get("params") or {}
        if params.get("asset_ids"):
            new_ids, new_src, new_sha = remap_program(params.get("asset_ids"), params.get("source"))
            if new_sha is not None:
                params["asset_ids"] = new_ids
                params["source"] = new_src
                program["sha256"] = new_sha

    # Collect all still-referenced snapshot IDs and materialize owner-scoped snapshots for template-packaged media
    needed_sids: set[str] = set()
    for track in hydrated["timeline"]["tracks"]:
        for clip in track["clips"]:
            if src := clip.get("source"):
                needed_sids.add(str(src["snapshot_id"]))
            if ao := clip.get("audio_override"):
                needed_sids.add(str(ao["snapshot_id"]))
            if clip["object"]["kind"] == "program":
                for sid in clip["object"].get("asset_ids") or []:
                    needed_sids.add(str(sid))
    for program in hydrated["timeline"].get("scene_programs") or []:
        for sid in (program.get("params") or {}).get("asset_ids") or []:
            needed_sids.add(str(sid))

    now = datetime.now(timezone.utc)
    template_sid_to_real: dict[str, SourceSnapshot] = {}
    tpl_items = [(tpl_sid, tsources_by_sid[tpl_sid]) for tpl_sid in sorted(needed_sids) if tpl_sid in tsources_by_sid]
    unique_keys = list(dict.fromkeys(assets_by_path[item["path"]]["storage_key"] for _, item in tpl_items))
    fetched_bytes = dict(zip(unique_keys, await asyncio.gather(*(storage.read(k) for k in unique_keys)), strict=True)) if unique_keys else {}
    for tpl_sid, item in tpl_items:
        asset_entry = assets_by_path[item["path"]]
        data = fetched_bytes[asset_entry["storage_key"]]
        if hashlib.sha256(data).hexdigest() != asset_entry["sha256"]:
            raise ValueError(f"Template asset digest mismatch for {item['path']}")
        snap = await register_snapshot(
            db,
            owner_id=owner_id,
            asset=None,
            kind=item["kind"],
            storage_key=asset_entry["storage_key"],
            digest=asset_entry["sha256"],
            duration_ticks=item.get("duration_ticks"),
            meta=deepcopy(item.get("meta") or {}),
            captured_at=now,
            identity=uuid5(owner_id, f"template:{template_version.id}:{project.id}:{item['path']}"),
            origin_project_id=project.id,
        )
        template_sid_to_real[tpl_sid] = snap

    # Rewrite remaining template snapshot IDs to the materialized owner-scoped SourceSnapshot IDs
    def swap_tpl_sid(sid: str) -> tuple[str, str | None]:
        if sid in template_sid_to_real:
            snap = template_sid_to_real[sid]
            return str(snap.id), snap.digest
        return sid, None

    final_bindings: dict[str, str] = {}
    user_snap_by_id = {str(s.id): s for s in resolved_user_snaps.values()}

    for track in hydrated["timeline"]["tracks"]:
        for clip in track["clips"]:
            if src := clip.get("source"):
                sid, dig = swap_tpl_sid(str(src["snapshot_id"]))
                src["snapshot_id"] = sid
                if dig is not None:
                    src["snapshot_digest"] = dig
                final_bindings[sid] = src["snapshot_digest"]
            if clip["object"]["kind"] == "program" and clip["object"].get("asset_ids"):
                obj = clip["object"]
                new_ids = []
                new_src = obj.get("source")
                for sid in obj["asset_ids"]:
                    real_sid, dig = swap_tpl_sid(str(sid))
                    if real_sid not in new_ids:
                        new_ids.append(real_sid)
                    if isinstance(new_src, str) and sid != real_sid and sid in new_src:
                        new_src = new_src.replace(sid, real_sid)
                    if dig is not None:
                        final_bindings[real_sid] = dig
                    elif real_sid in user_snap_by_id:
                        final_bindings[real_sid] = user_snap_by_id[real_sid].digest
                obj["asset_ids"] = new_ids
                if isinstance(new_src, str):
                    obj["source"] = new_src
                    obj["sha256"] = hashlib.sha256(new_src.encode()).hexdigest()

    for program in hydrated["timeline"].get("scene_programs") or []:
        params = program.get("params") or {}
        if params.get("asset_ids"):
            new_ids = []
            new_src = params.get("source")
            for sid in params["asset_ids"]:
                real_sid, dig = swap_tpl_sid(str(sid))
                if real_sid not in new_ids:
                    new_ids.append(real_sid)
                if isinstance(new_src, str) and sid != real_sid and sid in new_src:
                    new_src = new_src.replace(sid, real_sid)
                if dig is not None:
                    final_bindings[real_sid] = dig
                elif real_sid in user_snap_by_id:
                    final_bindings[real_sid] = user_snap_by_id[real_sid].digest
            params["asset_ids"] = new_ids
            if isinstance(new_src, str):
                params["source"] = new_src
                program["sha256"] = hashlib.sha256(new_src.encode()).hexdigest()

    hydrated["sources"] = [{"snapshot_id": sid, "snapshot_digest": final_bindings[sid]} for sid in sorted(final_bindings)]
    content_model = CompositionContent.model_validate(hydrated)
    resolved_base_version_id = base_version_id
    if composition_id is not None and resolved_base_version_id is None:
        existing_comp = await db.get(Composition, composition_id)
        if existing_comp is not None:
            resolved_base_version_id = existing_comp.current_version_id
    composition, version, _ = await apply_composition_edits(
        db,
        owner_id=owner_id,
        origin_project_id=project.id,
        composition_id=composition_id,
        base_version_id=resolved_base_version_id,
        content=content_model,
        name=name or project.title or "Template Edit",
    )

    filled_slots = []
    unfilled_slots = []
    for slot in slots:
        info = {
            "code": slot["code"],
            "clip_id": slot["clip_id"],
            "kind": slot["kind"],
            **({k: slot[k] for k in ("source_group", "role_hint", "aspect_ratio") if slot.get(k) is not None}),
        }
        if slot["code"] in filled_codes:
            filled_slots.append(info)
        else:
            unfilled_slots.append(info)

    clip_count = sum(len(t.clips) for t in content_model.timeline.tracks)
    return {
        "composition_id": str(composition.id),
        "version_id": str(version.id),
        "version": version.version,
        "duration_seconds": round(spec["duration_frames"] * spec["fps"]["den"] / spec["fps"]["num"], 2),
        "clip_count": clip_count,
        "scene_count": len(content_model.scenes),
        "filled_slot_count": len(filled_slots),
        "unfilled_slot_count": len(unfilled_slots),
        "filled_slots": filled_slots,
        "unfilled_slots": unfilled_slots,
        "retained_template_assets": len(template_sid_to_real),
    }


async def run_templatize(db, *, owner_id: UUID, composition_version_id: UUID,
                         publish_ready_check=True, save=False, resolve_asset_urls=True):
    """One owner-checked execution path for the route and CLI. Files are named by content."""
    try:
        composition, version = await get_video_version(db, owner_id=owner_id, version_id=composition_version_id)
    except (PermissionDenied, CompositionNotFound) as exc:
        raise HTTPException(404, "Composition version not found.") from exc
    facts = await _owned_facts(db, owner_id, version)
    try:
        content, source_spec = await _fixed_template_input(db, owner_id, composition, version, facts)
        demo, slots, files = await asyncio.to_thread(build_template, content, source_spec, facts,
                                                     source_digest=version.content_digest)
    except ValueError as exc:
        raise HTTPException(422, {"public_eligible": False, "blocking_issues": [
            _issue("@composition", "invalid_fixed_version", str(exc))]}) from exc
    retained = {(ref["url"], ref.get("digest")) for _, ref in _media_refs(demo)}
    for fact in facts.values():
        if (fact["storage_key"], fact["digest"]) in retained:
            await _catalog_evidence(db, fact)
    issues, credits = audit_template(demo, slots, files, facts)
    retained_paths = await _collect_template_files(demo, files, facts, issues)
    eligible = not issues
    if issues and (publish_ready_check or save):
        raise HTTPException(422, {"public_eligible": False, "blocking_issues": issues})

    template_comp = None
    template_sources = []
    if eligible:
        editable_source = content_of(version, project_scenes=True)
        template_comp, template_sources = await asyncio.to_thread(
            build_template_composition, editable_source, slots, files, facts, retained_paths
        )

    assets = [{"path": p, "sha256": hashlib.sha256(data).hexdigest(), "byte_size": len(data),
               "mime_type": mimetypes.guess_type(p)[0] or "application/octet-stream",
               "storage_key": f"template-media/{Path(p).name}"} for p, data in sorted(files.items())]
    blueprint = {
        "format": COMPOSITION_TEMPLATE_CAPABILITY,
        "demo_video_spec": "demo_video_spec.json",
        **({"template_composition": "template_composition.json", "template_sources": template_sources}
           if template_comp is not None else {}),
        "edit_timing": edit_timing(version),
        "slots": slots,
        "assets": assets,
        "attributions": credits,
        "public_eligible": eligible,
    }
    package_spec = demo
    # Relative paths survive in immutable references. A transport URL is resolved only after the public gate.
    if eligible and (resolve_asset_urls or save):
        for item in assets:
            await storage.save(item["storage_key"], files[item["path"]], content_type=item["mime_type"])
    version_id = None
    if save:
        draft = _draft_for_template(version, blueprint, package_spec, template_composition=template_comp)
        await db.execute(select(func.pg_advisory_xact_lock(func.hashtextextended(f"{owner_id}/{draft.name}", 0))))
        saved, _ = await import_external_skill(db, owner_id=owner_id, draft=draft)
        version_id = str(saved.id)
        await db.commit()
    if resolve_asset_urls and eligible:
        demo = resolve_template_media(package_spec, assets)
    return {"demo_video_spec": demo, "blueprint": blueprint, "slots": slots, "assets": assets, "attributions": credits,
            "public_eligible": eligible, "blocking_issues": issues, "skill_version_id": version_id}, files
