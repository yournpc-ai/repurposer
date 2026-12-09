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
                key = (start, order, clip_id, ".".join(map(str, path)))
                grouped.setdefault(key, []).append((clip, path, kind, original))
    slots = []
    text_targets = []
    color_index = 0
    files: dict[str, bytes] = {}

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
            for target_clip, _, _, _ in targets:
                _numbered_text(target_clip, number, code)
                text_targets.append((slot, target_clip["clip_id"], target_clip["object"], "text"))
            continue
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
        size = dimensions_by_digest[ref["digest"]]
        width, height = _plate_size(size["width"], size["height"])
        key, digest = add_file(_plate(number, "image", width, height, color_index=color_index), "png")
        color_index += 1
        ratio = Fraction(width, height)
        slots.append({
            "slot_number": number, "code": code, "kind": "image", "clip_id": clip_id,
            "scene_id": scene_id, "slot_path": slot_path, "label_zh": f"图片 {code}", "label_en": f"Image {code}",
            "aspect_ratio": f"{ratio.numerator}:{ratio.denominator}", "dimensions": {"width":width, "height":height},
            "example_value":code, "preview_key":key, "png_sha256":digest, "media_key":key, "media_sha256":digest,
        })
        ref.update(url=key, digest=digest)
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
                   "duration_frames", "tracks", "fonts", "transitions", "scene_cuts", "scene_programs", "program_assets", "provenance"}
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


def _draft_for_template(version, blueprint, spec):
    refs = []
    for filename, obj in (("blueprint.json", blueprint), ("demo_video_spec.json", spec)):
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
    blueprint, spec = load_composition_template(version)
    try:
        timing = blueprint["edit_timing"]
        scenes = {s["scene_id"]: i for i, s in enumerate(timing["scenes"], 1)}
        clips = {c["clip_id"]: (t["role"], c) for t in timing["tracks"] for c in t["clips"]}
        clips.update({s["scene_id"] + ":program": ("program", s) for s in timing["scenes"]})
        slots = []
        for slot in blueprint["slots"]:
            role, clip = clips[slot["clip_id"]]
            # A timeline-level overlay may span several scenes. Its range is authoritative.
            scene_number = scenes[slot["scene_id"]] if slot["scene_id"] is not None else None
            slots.append({"code": slot["code"], "kind": slot["kind"], "role": role,
                          "scene": scene_number, "range": clip["range"],
                          "aspect_ratio": slot["aspect_ratio"], "label": slot["label_en"]})
        return {"version_id": str(version.id), "timebase": timing["timebase"], "fps": spec["fps"],
                "width": spec["width"], "height": spec["height"],
                "scenes": [s["range"] for s in timing["scenes"]], "slots": slots}
    except (KeyError, TypeError) as exc:
        raise ValueError("Incomplete template timing or slot reference") from exc


def load_composition_template(version) -> tuple[dict, dict]:
    """Read the two immutable references and bind every media URL to its reviewed package entry."""
    try:
        refs = {ref["path"]: ref for ref in version.references}
        names = ("references/blueprint.json", "references/demo_video_spec.json")
        if len(version.references) != 2 or canonical_json_hash([refs[name]["digest"] for name in names]) != version.source_hash:
            raise ValueError("Composition package references do not match its saved source hash")
        package = []
        for name in names:
            ref = refs[name]
            if hashlib.sha256(ref["text"].encode()).hexdigest() != ref["digest"]:
                raise ValueError(f"Template reference digest mismatch: {name}")
            package.append(json.loads(ref["text"]))
        blueprint, spec = package
        if (blueprint["format"] != COMPOSITION_TEMPLATE_CAPABILITY
                or blueprint["demo_video_spec"] != "demo_video_spec.json" or blueprint["public_eligible"] is not True
                or spec["family"] != "video" or spec["format"] != 1):
            raise ValueError("Composition template has no eligible fixed video specification")

        assets = {}
        for asset in blueprint["assets"]:
            path, digest = asset["path"], asset["sha256"]
            match = re.fullmatch(r"assets/([0-9a-f]{64})(?:\.[a-z0-9]+)?", path)
            if (not match or match[1] != digest or path in assets or type(asset["byte_size"]) is not int
                    or asset["byte_size"] <= 0 or not re.fullmatch(r"[a-zA-Z0-9.+_-]+/[a-zA-Z0-9.+_-]+", asset["mime_type"])
                    or asset["storage_key"] != f"template-media/{path.removeprefix('assets/')}"):
                raise ValueError("Invalid content-addressed template asset")
            assets[path] = asset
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
        return blueprint, spec
    except (KeyError, IndexError, TypeError, AttributeError) as exc:
        raise ValueError("Incomplete composition template package") from exc


def resolve_template_media(spec, assets):
    """Resolve transport URLs on a copy; the editing package always retains relative keys."""
    resolved = deepcopy(spec)
    urls = {asset["path"]: storage.public_url(asset["storage_key"]) for asset in assets}
    for _, ref in _media_refs(resolved):
        ref["url"] = urls[ref["url"]]
    return resolved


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
    await _collect_template_files(demo, files, facts, issues)
    eligible = not issues
    if issues and (publish_ready_check or save):
        raise HTTPException(422, {"public_eligible": False, "blocking_issues": issues})

    assets = [{"path": p, "sha256": hashlib.sha256(data).hexdigest(), "byte_size": len(data),
               "mime_type": mimetypes.guess_type(p)[0] or "application/octet-stream",
               "storage_key": f"template-media/{Path(p).name}"} for p, data in sorted(files.items())]
    blueprint = {"format": COMPOSITION_TEMPLATE_CAPABILITY, "demo_video_spec": "demo_video_spec.json",
                 "edit_timing": edit_timing(version), "slots": slots, "assets": assets,
                 "attributions": credits, "public_eligible": eligible}
    package_spec = demo
    # Relative paths survive in immutable references. A transport URL is resolved only after the public gate.
    if eligible and (resolve_asset_urls or save):
        for item in assets:
            await storage.save(item["storage_key"], files[item["path"]], content_type=item["mime_type"])
    version_id = None
    if save:
        draft = _draft_for_template(version, blueprint, package_spec)
        await db.execute(select(func.pg_advisory_xact_lock(func.hashtextextended(f"{owner_id}/{draft.name}", 0))))
        saved, _ = await import_external_skill(db, owner_id=owner_id, draft=draft)
        version_id = str(saved.id)
        await db.commit()
    if resolve_asset_urls and eligible:
        demo = resolve_template_media(package_spec, assets)
    return {"demo_video_spec": demo, "blueprint": blueprint, "slots": slots, "assets": assets, "attributions": credits,
            "public_eligible": eligible, "blocking_issues": issues, "skill_version_id": version_id}, files
