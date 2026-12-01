"""Bind Home form values to the same numbered slots used by the preview."""
from __future__ import annotations

import asyncio
import hashlib
import io
import mimetypes
from collections import defaultdict
from copy import deepcopy
from datetime import UTC, datetime
from fractions import Fraction
from pathlib import Path
from typing import Any
from uuid import UUID, uuid5

import av
from botocore.exceptions import BotoCoreError, ClientError
from PIL import Image
from pydantic import BaseModel
from sqlalchemy import func, select

from app.editing.animation import derive_text_parts
from app.editing.schemas import CompositionContent
from app.editing.sources import register_snapshot
from app.editing.store import RequestMismatch, apply_composition_edits, content_of
from app.editing.timing import SOURCE_TIMEBASE, frames_to_ticks, output_ticks_to_source_ticks, quantize_ticks
from app.editing.validators import validate_content
from app.models.schemas import TemplateImageSlot, TemplateTextSlot, canonical_json_hash
from app.models.tables import Asset, Composition, CompositionVersion, Project, SourceSnapshot, UserSkill
from app.providers import storage
from app.skills.templatize import COMPOSITION_TEMPLATE_CAPABILITY, load_composition_template
from app.tools.video.preparation import snapshot_image_asset, snapshot_video_asset, store_source_bytes


class CompositionFill(BaseModel):
    """Compact opening receipt. Media IDs pin facts frozen at admission."""
    skill_version_id: UUID
    name: str
    texts: dict[str, str]
    media: dict[str, UUID]


async def _verified_bytes(asset):
    try:
        data = await storage.read(asset["storage_key"])
    except (OSError, ClientError, BotoCoreError) as exc:
        raise ValueError(f"Template asset {asset['path']} is unavailable") from exc
    if hashlib.sha256(data).hexdigest() != asset["sha256"]:
        raise ValueError(f"Template asset SHA-256 mismatch: {asset['path']}")
    return data


async def _freeze_public_media(db, kind, asset, data, *, owner_id, project_id):
    duration = None
    if kind == "image":
        with Image.open(io.BytesIO(data)) as image:
            media = {"width": image.width, "height": image.height}
            mime = Image.MIME[image.format]
            suffix = ".jpg" if image.format == "JPEG" else "." + image.format.lower()
            image.verify()
    elif kind in {"audio", "video"}:
        with av.open(io.BytesIO(data)) as container:
            streams = container.streams.audio if kind == "audio" else container.streams.video
            if not streams:
                raise ValueError(f"Template media has no {kind} stream")
            stream = streams[0]
            if stream.duration is not None and stream.time_base is not None:
                seconds = stream.duration * stream.time_base
            elif container.duration is not None:
                seconds = Fraction(container.duration, av.time_base)
            else:
                raise ValueError("Template media has no measurable duration")
            duration = quantize_ticks(seconds * SOURCE_TIMEBASE)
            # Early packages kept an upstream extensionless key. Recover its
            # container type from the verified bytes and its kind from the clip.
            suffix = Path(asset["path"]).suffix
            mime = asset["mime_type"]
            if not suffix or not mime.startswith(kind + "/"):
                fmt = container.format.name.split(",")[0]
                suffix = {"mov": ".m4a" if kind == "audio" else ".mp4", "matroska": ".webm"}.get(fmt, "." + fmt)
                mime = mimetypes.guess_type("media" + suffix)[0] or asset["mime_type"]
            media = ({"sample_rate": stream.rate, "channels": stream.channels} if kind == "audio"
                     else {"width": stream.width, "height": stream.height, "has_audio": bool(container.streams.audio)})
    else:
        raise ValueError(f"Unsupported retained media kind {kind}")
    key, digest = await store_source_bytes(data, suffix, mime)
    return await register_snapshot(
        db, owner_id=owner_id, asset=None, kind=kind, storage_key=key, digest=digest,
        duration_ticks=duration, meta={"media": media}, captured_at=datetime.now(UTC),
        identity=uuid5(project_id, f"template-media:{digest}"), origin_project_id=project_id,
    )


def _package_media_kinds(spec):
    kinds = {font["url"]: "font" for font in spec["fonts"]}
    for track in spec["tracks"]:
        for clip in track["clips"]:
            obj = clip["object"]
            if clip["source"]:
                kinds[clip["source"]["url"]] = "image" if obj["kind"] == "web" else obj["kind"]
            if clip.get("audio_override"):
                kinds[clip["audio_override"]["url"]] = "audio"
            for r in obj.get("resources", []):
                kinds[r["url"]] = r["content_type"].split("/", 1)[0]
    return kinds


def _decode_upload(data, kind):
    if kind == "image":
        with Image.open(io.BytesIO(data)) as image:
            image.load()
        return
    with av.open(io.BytesIO(data)) as container:
        stream = container.streams.video[0]
        stream.codec_context.options = {**stream.codec_context.options, "err_detect": "explode"}
        count = 0
        for frame in container.decode(stream):
            if frame.is_corrupt:
                raise ValueError("Corrupt video frame")
            count += 1
        if not count:
            raise ValueError("Video contains no decodable frames")


async def bind_template_slots(db, version, values, *, owner_id, project_id):
    bp, spec = load_composition_template(version)
    if values.keys() != {slot["code"] for slot in bp["slots"]}:
        raise ValueError("Slot numbers must match the selected template")
    skill = await db.get(UserSkill, version.skill_id)
    args = CompositionFill(skill_version_id=version.id, name=skill.name, texts={}, media={})
    snapshots = {}
    uploads = {}
    placeholders = {slot[k] for slot in bp["slots"] if slot["kind"] != "text" for k in ("preview_key", "media_key")}
    placeholder_digests = {s[k] for s in bp["slots"] if s["kind"] != "text" for k in ("png_sha256", "media_sha256")}
    for slot in bp["slots"]:
        code, kind = slot["code"], slot["kind"]
        field = values[code]
        if kind == "text":
            if not isinstance(field, TemplateTextSlot) or field.value is not None:
                raise ValueError(f"{code}: a single text value is required")
            args.texts[code] = field.text
            continue
        if not isinstance(field, TemplateImageSlot):
            raise ValueError(f"{code}: an uploaded {kind} is required")
        key = (field.asset_id, kind)
        if key not in uploads:
            asset = await db.scalar(select(Asset).where(
                Asset.id == field.asset_id, Asset.user_id == owner_id, Asset.project_id == project_id,
                Asset.type == kind,
            ))
            if asset is None:
                raise ValueError(f"{code}: {kind} unavailable in this project")
            freeze = snapshot_video_asset if kind == "video" else snapshot_image_asset
            try:
                snapshot = await freeze(db, asset, owner_id=owner_id)
                # Probe/verify establishes dimensions and clocks. Decode the pinned
                # bytes too: a readable container header can mask a broken payload.
                await asyncio.to_thread(_decode_upload, await storage.read(snapshot.storage_key), kind)
            except (av.FFmpegError, OSError, ValueError, SyntaxError, Image.DecompressionBombError, BotoCoreError, ClientError) as exc:
                raise ValueError(f"{code}: upload a readable {kind}") from exc
            if snapshot.digest in placeholder_digests:
                raise ValueError(f"{code}: replace the numbered template media")
            uploads[key] = snapshot
        snapshots[code] = uploads[key]

    assets = {a["path"]: a for a in bp["assets"]}
    for path, kind in _package_media_kinds(spec).items():
        if path in placeholders:
            continue
        asset = assets[path]
        data = await _verified_bytes(asset)
        if kind != "font":
            try:
                snapshots[path] = await _freeze_public_media(db, kind, asset, data, owner_id=owner_id, project_id=project_id)
            except (av.FFmpegError, OSError, SyntaxError, Image.DecompressionBombError) as exc:
                raise ValueError(f"Unreadable template media: {path}") from exc
    args.media = {key: snapshot.id for key, snapshot in snapshots.items()}
    # Reject invalid inputs before the first-message handoff is consumed. The
    # opening stores only per-slot text and immutable IDs for deterministic replay.
    content = _composition_content(bp, spec, args.texts, snapshots)
    facts = {s.id: {"digest": s.digest, "kind": s.kind, "duration_ticks": s.duration_ticks, "meta": s.meta,
                    "storage_key": s.storage_key, "owner_id": s.owner_id} for s in snapshots.values()}
    validate_content(content, facts)
    return args


def _remap_animation_targets(part, compiled, old_parts, new_text):
    old = [p["part_id"] for p in old_parts if p["kind"] == part["kind"]]
    new = derive_text_parts(new_text, part["kind"])
    if not new:
        raise ValueError(f"Replacement text needs at least one {part['kind']} for its animation")
    selected = {a["target_text_part_id"] for a in compiled}
    if selected == set(old):
        return [p.part_id for p in new]
    # Keep a partial selection at its relative position, including when a
    # replacement is too short to give every old part a distinct target.
    indexes = {round(i * (len(new) - 1) / max(1, len(old) - 1))
               for i, part_id in enumerate(old) if part_id in selected}
    return [new[i].part_id for i in sorted(indexes)]


def _editable_animations(timing, demo, obj):
    animations = []
    for anim in timing["animations"]:
        aid = anim["animation_id"]
        part = anim.get("text_part")
        if part:
            compiled = [a for a in demo["animations"] if a["target_text_part_id"] and a["animation_id"].rsplit(":", 4)[0] == aid]
        else:
            compiled = [a for a in demo["animations"] if a["animation_id"] == aid]
        if not compiled or len(compiled[0]["keyframes"]) != len(anim["keyframes"]):
            raise ValueError(f"Template animation {aid} does not match its editing clocks")
        keys = [{**kf, "at": t["at"]} for kf, t in zip(compiled[0]["keyframes"],
                sorted(anim["keyframes"], key=lambda k: k["at"]), strict=True)]
        result = {**anim, "target_object_id": obj["object_id"], "keyframes": keys}
        if part:
            ids = _remap_animation_targets(part, compiled, demo["object"]["parts"], obj["text"])
            stagger = part["stagger"]
            if len(ids) > 1:
                available = timing["range"]["end"] - timing["range"]["start"] - keys[-1]["at"]
                stagger = min(stagger, available // (len(ids) - 1))
            result["text_part"] = {**part, "part_ids": ids, "stagger": stagger}
        animations.append(result)
    return animations


def _source_handles(spec):
    handles = defaultdict(lambda: [0, 0])
    for t in spec.get("transitions", []):
        handles[t["from_clip_id"]][1] = t["end_frame"] - t["cut_frame"]
        handles[t["to_clip_id"]][0] = t["cut_frame"] - t["start_frame"]
    return handles


def _video_window(code, snapshot, window, handles, fps, rate, curve=None):
    before, after = (frames_to_ticks(max(1, round(n * rate)), SOURCE_TIMEBASE, fps["num"], fps["den"])
                     if n else 0 for n in handles)
    end = before + window["end"] - window["start"]
    minimum = end + after
    if curve:
        minimum = max(minimum, before + curve[-1]["source_ticks"] - window["start"])
    if snapshot.duration_ticks < minimum:
        raise ValueError(f"{code}: video must be at least {minimum / SOURCE_TIMEBASE:.6f} seconds")
    return {"start": before, "end": end}


def _editable_resource(code, resource, snap, fps, clip_frames):
    suffix = Path(snap.storage_key).suffix
    formats = {".jpg": "image/jpeg", ".png": "image/png", ".webp": "image/webp",
               ".mp4": "video/mp4", ".webm": "video/webm"}
    if suffix not in formats:
        raise ValueError(f"Unsupported component resource format {suffix}")
    result = {k: v for k, v in resource.items() if k in {"gain_db", "muted", "playback_rate", "source_start_frame", "source_end_frame"}}
    if code and snap.kind == "video":
        start = resource.get("source_start_frame", 0)
        frames = resource["source_end_frame"] - start if "source_end_frame" in resource else max(
            1, round(clip_frames * resource.get("playback_rate", 1)))
        _video_window(code, snap, {"start": 0, "end": frames_to_ticks(
            frames, SOURCE_TIMEBASE, fps["num"], fps["den"])}, (0, 0), fps, 1)
        result.update(source_start_frame=0, source_end_frame=frames)
    return {**result, "path": str(Path(resource["path"]).with_suffix(suffix)),
            "content_type": formats[suffix], "snapshot_id": snap.id, "snapshot_digest": snap.digest}


def _word_windows(windows, text):
    count = len(derive_text_parts(text, "word"))
    if not count:
        raise ValueError("Replacement text needs a word for its timed typography")
    if count == len(windows):
        return windows

    def time(index, fraction):
        start, end = windows[index]["start_s"], windows[index]["end_s"]
        return start + (end - start) * fraction / count

    # Divide the recorded windows across the new words, preserving the start
    # and finish of the phrase as well as gaps at original word boundaries.
    result = []
    for i in range(count):
        begin, finish = i * len(windows), (i + 1) * len(windows)
        first, last = begin // count, (finish - 1) // count
        result.append({"start_s": time(first, begin - first * count), "end_s": time(last, finish - last * count)})
    return result


def _editable_clip(timing, demo, slots, texts, snapshots, handles, settings):
    obj = deepcopy(demo["object"])
    obj["object_id"] = timing["object_id"]
    obj.pop("parts", None)  # compile_video_spec derives the new text's families.
    if obj["kind"] == "web":
        obj["kind"] = "image"
        del obj["view_id"]
    if "muted" in timing:
        obj["muted"] = timing["muted"]
    clip = {key: val for key, val in timing.items() if key not in {"source_range", "object_id", "muted", "animations"}}
    fps = settings["fps"]
    for prop in ("primitives", "source_time_curve"):
        if prop in demo:
            clip[prop] = demo[prop]
    if override := demo.get("audio_override"):
        snap = snapshots.get(override["url"])
        if snap is None or snap.kind != "audio":
            raise ValueError("Template audio override requires a retained audio asset")
        clip["audio_override"] = {"snapshot_id": snap.id, "snapshot_digest": snap.digest,
                                  **{k: override[k] for k in ("start_frame", "end_frame") if k in override}}
    source = None
    source_slot = None
    resource_slots = {}
    for slot in slots:
        path, code = slot["slot_path"], slot["code"]
        if path == "source":
            source_slot, source = code, snapshots[code]
        elif path == "object.text":
            obj["text"] = texts[code]
        else:
            index = int(path.rsplit(".", 1)[1])
            resource_slots[index] = code
    typography = (clip.get("primitives") or {}).get("typography")
    if typography and typography["word_windows"]:
        clip["primitives"] = {**clip["primitives"], "typography": {
            **typography, "word_windows": _word_windows(typography["word_windows"], obj["text"])}}
    for index, resource in enumerate(obj.get("resources", [])):
        code = resource_slots.get(index)
        obj["resources"][index] = _editable_resource(code, resource, snapshots[code or resource["url"]],
                                                     fps, demo["end_frame"] - demo["start_frame"])
    if source is None and demo["source"]:
        source = snapshots[demo["source"]["url"]]
    if source is not None:
        binding = {"snapshot_id": source.id, "snapshot_digest": source.digest}
        if source.kind in {"audio", "video"}:
            window = timing.get("source_range")
            if window is None:  # Fixed generator output has no original ClipSource.
                window = {"start": 0, "end": output_ticks_to_source_ticks(
                    timing["range"]["end"] - timing["range"]["start"], settings["timebase"])}
            if source_slot:
                curve = clip.get("source_time_curve")
                anchored = _video_window(source_slot, source, window, handles, fps, clip.get("playback_rate", 1), curve)
                if curve:
                    delta = anchored["start"] - window["start"]
                    clip["source_time_curve"] = [{**p, "source_ticks": p["source_ticks"] + delta} for p in curve]
                window = anchored
            binding["source_range"] = window
        clip["source"] = binding
    return {**clip, "object": obj, "animations": _editable_animations(timing, demo, obj)}


def _render_clocks(demo, handles, settings):
    """Public render-only Foley/caption clips have integral frame clocks."""
    before, after = handles
    fps = settings["fps"]

    def ticks(frame, rate=settings["timebase"]):
        return frames_to_ticks(frame, rate, fps["num"], fps["den"])

    timing = {k: demo[k] for k in ("clip_id", "scene_id", "playback_rate", "preserve_pitch") if k in demo}
    start, end = ticks(demo["start_frame"] + before), ticks(demo["end_frame"] - after)
    timing.update(object_id=demo["object"]["object_id"], range={"start": start, "end": end}, animations=[])
    source = demo["source"]
    if source and "start_frame" in source:
        rate = demo.get("playback_rate", 1)
        head = max(1, round(before * rate)) if before else 0
        tail = max(1, round(after * rate)) if after else 0
        src_start = ticks(source["start_frame"] + head, SOURCE_TIMEBASE)
        if rate == 1 and "source_time_curve" not in demo:
            src_end = src_start + output_ticks_to_source_ticks(end - start, settings["timebase"])
        else:
            src_end = ticks(source["end_frame"] - tail, SOURCE_TIMEBASE)
        timing["source_range"] = {"start": src_start, "end": src_end}
    groups = defaultdict(list)
    for a in demo["animations"]:
        aid = a["animation_id"].rsplit(":", 4)[0] if a["target_text_part_id"] else a["animation_id"]
        groups[aid].append(a)
    for aid, members in groups.items():
        first = members[0]
        anim = {"animation_id": aid, "property": first["property"],
                "keyframes": [{"at": ticks(k["at"] - before)} for k in first["keyframes"]]}
        if part := first["target_text_part_id"]:
            stagger = ticks(members[1]["keyframes"][0]["at"] - first["keyframes"][0]["at"]) if len(members) > 1 else 0
            anim["text_part"] = {"kind": part.split(":", 1)[0], "stagger": stagger}
        timing["animations"].append(anim)
    return timing


def _composition_content(bp, spec, texts, snapshots):
    timing = bp["edit_timing"]
    settings = timing["settings"]
    slots = defaultdict(list)
    for slot in bp["slots"]:
        slots[slot["clip_id"]].append(slot)
    exact = {c["clip_id"]: c for t in timing["tracks"] for c in t["clips"]}
    track_order = {t["track_id"]: i for i, t in enumerate(timing["tracks"])}
    clip_order = {c["clip_id"]: i for t in timing["tracks"] for i, c in enumerate(t["clips"])}
    handles = _source_handles(spec)
    tracks, seen = [], set()
    for track in spec["tracks"]:
        clips = []
        for demo in track["clips"]:
            cid = demo["clip_id"]
            original = cid if cid in exact else cid.rsplit(":cue:", 1)[0]
            item = exact.get(cid)
            if item is None:
                item = _render_clocks(demo, handles[cid], settings)
            clips.append(_editable_clip(item, demo, slots[original], texts, snapshots, handles[cid], settings))
            seen.add(original)
        clips.sort(key=lambda clip: clip_order.get(clip["clip_id"].rsplit(":cue:", 1)[0], len(exact)))
        tracks.append({**track, "clips": clips})
    if exact.keys() - seen:
        raise ValueError("Fixed template output is missing an editable clip")
    rendered_tracks = {t["track_id"] for t in tracks}
    tracks.extend(t for t in timing["tracks"] if not t["clips"] and t["track_id"] not in rendered_tracks)
    tracks.sort(key=lambda track: track_order.get(track["track_id"], len(track_order)))
    timeline = {"tracks": tracks, "transitions": timing["transitions"]}
    if "scene_programs" in spec:
        timeline["scene_programs"] = spec["scene_programs"]
    sources = {s.id: {"snapshot_id": s.id, "snapshot_digest": s.digest} for s in snapshots.values()}
    return CompositionContent(settings=settings, scenes=timing["scenes"], timeline=timeline, sources=list(sources.values()))


def _instantiate_result_from_version(
    *,
    turn: Any,
    saved: CompositionVersion,
    read: dict[str, Any],
) -> dict[str, Any]:
    saved_content = content_of(saved)
    tb = saved_content.settings.timebase
    main_clips = sorted(
        (
            c
            for t in saved_content.timeline.tracks
            if t.kind == "visual" and t.role == "main"
            for c in t.clips
        ),
        key=lambda c: c.range.start,
    )
    total_ticks = max((c.range.end for c in main_clips), default=0)
    sfx_count = sum(
        len(t.clips)
        for t in saved_content.timeline.tracks
        if t.kind == "audio" and t.role == "effect"
    )
    turn._video_presentation_pending = read
    from app.chat.editor import _remember_labels

    _remember_labels(
        turn, [], saved.id, saved.content_digest, saved.version, composition_id=saved.composition_id
    )
    return {
        "composition_id": str(saved.composition_id),
        "version_id": str(saved.id),
        "version": saved.version,
        "content_digest": saved.content_digest,
        "saved": True,
        "duration_seconds": round(total_ticks / tb, 3),
        "acts": [
            {
                "act_id": f"act_{i + 1}",
                "clip_id": c.clip_id,
                "block_id": c.object.kind,
                "start_seconds": round(c.range.start / tb, 3),
                "end_seconds": round(c.range.end / tb, 3),
            }
            for i, c in enumerate(main_clips)
        ],
        "transitions_count": len(saved_content.timeline.transitions),
        "sfx_clips_count": sfx_count,
    }


async def instantiate_composition_template(*, turn, args, call_id):
    from app.chat.editor_recovery import editor_lock_key
    from app.chat.service import TurnStopped, _lock_turn_for_transcript_write
    from app.editing.service import video_version_read
    from app.models.database import AsyncSessionLocal
    from app.skills.store import get_fill_template_version

    owner, project = turn.project.user_id, turn.project.id
    identity = str(uuid5(turn.turn_id, call_id))
    fingerprint = canonical_json_hash({"tool": COMPOSITION_TEMPLATE_CAPABILITY, "args": args.model_dump(mode="json")})
    async with AsyncSessionLocal() as db:
        await db.execute(select(func.pg_advisory_xact_lock(editor_lock_key(turn.turn_id))))
        opening = await _lock_turn_for_transcript_write(db, turn.turn_id)
        if opening.role != "user" or opening.conversation_id != turn.conversation_id:
            raise ValueError("The opening message is unavailable.")
        intent = opening.intent
        if intent.get("composition_fill") != args.model_dump(mode="json"):
            raise RequestMismatch("Template arguments differ from the opening.")
        markers = intent.get("editor_commits", [])
        marker = next((m for m in markers if m["request"] == identity), None)
        if marker:
            if marker["fingerprint"] != fingerprint:
                raise RequestMismatch("This call already saved different content.")
            saved = await db.scalar(select(CompositionVersion).join(
                Composition, Composition.id == CompositionVersion.composition_id).where(
                CompositionVersion.request_id == identity, Composition.owner_id == owner,
                Composition.origin_project_id == project))
            if saved is None:
                raise ValueError("The saved version is unavailable.")
        else:
            if opening.turn_state != "in_flight":
                raise TurnStopped(str(turn.turn_id))
            version = await get_fill_template_version(db, owner_id=owner, skill_version_id=args.skill_version_id)
            await db.execute(select(Project.id).where(Project.id == project, Project.user_id == owner)
                             .with_for_update(key_share=True))
            if await db.scalar(select(Composition.id).where(Composition.origin_project_id == project).limit(1)):
                raise ValueError("This project already has a saved work.")
            bp, spec = load_composition_template(version)
            rows = await db.scalars(select(SourceSnapshot).where(SourceSnapshot.id.in_(args.media.values()),
                                    SourceSnapshot.owner_id == owner, SourceSnapshot.origin_project_id == project))
            by_id = {s.id: s for s in rows}
            if set(by_id) != set(args.media.values()):
                raise ValueError("Bound template media unavailable in this project")
            content = _composition_content(bp, spec, args.texts, {key: by_id[sid] for key, sid in args.media.items()})
            opening.intent = {**intent, "editor_commits": [*markers, {
                "request": identity, "fingerprint": fingerprint, "tool": "instantiate_composition_template", "activity_row": None,
            }]}
            ref = {"kind": "external", "skill_version_id": str(version.id)}
            _, saved, _ = await apply_composition_edits(
                db, owner_id=owner, origin_project_id=project, name=args.name, content=content,
                request_id=identity, skill_provenance={"skill_reference": ref, COMPOSITION_TEMPLATE_CAPABILITY: {
                    "skill_version_id": str(version.id)}},
            )
        read = await video_version_read(db, owner_id=owner, version_id=saved.id)
    return _instantiate_result_from_version(turn=turn, saved=saved, read=read)
