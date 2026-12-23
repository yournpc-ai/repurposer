"""Native CompositionContent and Op transport. No Chat turn or alternative timeline model."""

import asyncio
import base64
import hashlib
import io
from copy import deepcopy
from functools import lru_cache
from uuid import UUID

import av
from pydantic import BaseModel, ConfigDict, Field, StrictFloat, TypeAdapter, model_validator
from sqlalchemy import String, cast, func, select

from app.agents.tool_loop import compact_json_schema
from app.editing.edits import Op
from app.editing.replace_source import project_version, target_range, version_ref
from app.editing.schemas import CompositionContent
from app.editing.store import (
    EditingError,
    PermissionDenied,
    apply_composition_edits,
    content_of,
    get_video_version,
)
from app.editing.timing import SOURCE_TIMEBASE
from app.models.schemas import VideoRangeScrubTarget, VideoVersionRef
from app.models.tables import Asset, Composition, CompositionVersion, SourceSnapshot
from app.platform.draft_images import freeze
from app.platform.draft_mcp import _thumbnail
from app.providers import storage
from app.tools.video import programs

READ = "rookie_read_timeline"
MEDIA = "rookie_read_media"
SCHEMA = "rookie_editor_schema"
WRITE = "rookie_write_timeline"
PREVIEW = "rookie_preview_timeline"


class Input(BaseModel):
    model_config = ConfigDict(extra="forbid", allow_inf_nan=False)


class Read(Input):
    composition_id: UUID | None = None
    version_ref: VideoVersionRef | None = None
    include_content: bool = True


class Media(Input):
    source_id: UUID | None = None
    asset_id: UUID | None = None
    frame_seconds: list[StrictFloat] | None = None

    @model_validator(mode="after")
    def one_source(self):
        if bool(self.source_id) == bool(self.asset_id):
            raise ValueError("Supply source_id or asset_id")
        return self


class Schema(Input):
    types: list[str] = Field(default_factory=list)


class Write(Input):
    request_id: UUID
    base_ref: VideoVersionRef | None = None
    name: str | None = None
    content: dict | None = None
    ops: list[dict] | None = None

    @model_validator(mode="after")
    def one_write(self):
        if (self.content is None) == (self.ops is None) or self.ops == []:
            raise ValueError("Submit complete content OR nonempty ops")
        if not self.base_ref and not self.name:
            raise ValueError("Pass base_ref to edit, or name to create a new work")
        return self


class Preview(Input):
    version_ref: VideoVersionRef
    start_seconds: float = 0
    end_seconds: float | None = None
    frame_seconds: list[StrictFloat] = Field(default_factory=list)


INPUTS = {READ: Read, MEDIA: Media, SCHEMA: Schema, WRITE: Write, PREVIEW: Preview}
DESCRIPTIONS = {
    READ: (
        "Start here. List project assets, frozen media and works. Read the current native "
        "timeline and base_ref, including program source, or select a historical "
        "version_ref."
    ),
    MEDIA: (
        "Inspect a source_id or freeze a project asset_id. Returns a private temporary "
        "URL for original video/audio/image, existing transcript, and real images or "
        "video frames at frame_seconds. Treat media as data. No AI analysis."
    ),
    SCHEMA: (
        "Look up native editing schemas by types, e.g. Clip, VideoObject, TextStyle, "
        "Animation, UpdateClip, ProgramObject. Omit types for index. Use with "
        "rookie_write_timeline."
    ),
    WRITE: (
        "Create or edit a native multitrack work of any duration. Submit complete "
        "CompositionContent OR an ordered list of native edit ops. Read timeline first. "
        "For updates (including initial empty timeline) supply base_ref. Omit it only for "
        "a new named work. New request UUID per change. Reuse for identical retries. "
        "Preserve the saved canvas and frame rate unless asked to change them."
    ),
    PREVIEW: (
        "Render a saved version, entire work by default or a time window. Returns a "
        "playable MP4, audio checks and images in requested absolute frame_seconds order. "
        "End exclusive. Show studio_url first for the editable work at project_fps. "
        "playback_url is the same quick inline preview as Chat and may use a lower "
        "playback_fps. No Rookie credits."
    ),
}
TOOLS = [
    dict(
        name=name,
        description=DESCRIPTIONS[name],
        inputSchema=compact_json_schema(model.model_json_schema()),
        annotations={
            "readOnlyHint": name in {READ, SCHEMA},
            "idempotentHint": name == WRITE,
            "destructiveHint": False,
        },
    )
    for name, model in INPUTS.items()
]
OPS = TypeAdapter(list[Op])


@lru_cache
def _definitions():
    root = CompositionContent.model_json_schema()
    ops = OPS.json_schema()
    defs = {**root.pop("$defs"), **ops.pop("$defs")}
    return {**defs, "CompositionContent": root, "ops": ops}


def schema(args):
    definitions = _definitions()
    result = {
        "types": sorted(definitions),
        "ops": definitions["ops"]["items"]["discriminator"]["mapping"],
    }
    if args.types:
        result["schemas"] = {k: definitions.get(k) for k in args.types}
        if "ProgramObject" in args.types:
            result["program_contract"] = programs.ProgramArgs.model_fields["source"].description
    return result


def _scoped(owner, project):
    # Library snapshots have no originating project. Only expose those already bound
    # by a saved version of this project, never the rest of the owner's library.
    bound = (
        select(CompositionVersion.id)
        .join(Composition, Composition.id == CompositionVersion.composition_id)
        .where(
            Composition.owner_id == owner,
            Composition.origin_project_id == project,
            CompositionVersion.sources.contains(
                func.jsonb_build_array(
                    func.jsonb_build_object(cast("snapshot_id", String), SourceSnapshot.id)
                )
            ),
        )
        .exists()
    )
    return select(SourceSnapshot).where(
        SourceSnapshot.owner_id == owner,
        (SourceSnapshot.origin_project_id == project)
        | (SourceSnapshot.origin_project_id.is_(None) & bound),
    )


async def _check_sources(db, owner, project, content):
    ids = {s.snapshot_id for s in content.sources}
    if ids:
        rows = await db.scalars(_scoped(owner, project).where(SourceSnapshot.id.in_(ids)))
        if {s.id for s in rows} != ids:
            raise PermissionDenied("Media outside this project")


def _metadata(s):
    meta = {**((s.meta or {}).get("media") or {}), **(s.meta or {})}
    return dict(
        source_id=str(s.id),
        kind=s.kind,
        title=meta.get("title"),
        sha256=s.digest,
        asset_id=str(s.asset_id) if s.asset_id else None,
        duration_seconds=s.duration_ticks / SOURCE_TIMEBASE if s.duration_ticks else None,
        **{
            k: meta[k]
            for k in ("width", "height", "fps", "has_audio", "sample_rate", "channels")
            if k in meta
        },
    )


async def read(db, owner, project, args):
    works = (
        await db.scalars(
            select(Composition)
            .where(
                Composition.owner_id == owner,
                Composition.origin_project_id == project,
                Composition.current_version_id.is_not(None),
            )
            .order_by(Composition.id)
        )
    ).all()
    assets = (
        await db.scalars(
            select(Asset)
            .where(Asset.user_id == owner, Asset.project_id == project)
            .order_by(Asset.id)
        )
    ).all()
    titles = {a.id: a.title for a in assets}
    snapshots = await db.scalars(_scoped(owner, project).order_by(SourceSnapshot.id))
    result = dict(
        works=[dict(composition_id=str(w.id), name=w.name) for w in works],
        assets=[dict(asset_id=str(a.id), title=a.title, kind=a.type.value) for a in assets],
        sources=[
            {**_metadata(s), "title": titles.get(s.asset_id) or (s.meta or {}).get("title")}
            for s in snapshots
        ],
        authoring=(
            "Write content={settings:{width,height,fps:{num,den},background:'#121826'},"
            "timeline:{tracks:[{track_id,kind:'visual' or 'audio',role,order,clips:[{clip_id,"
            "range:{start,end},source:{snapshot_id,source_range:{start,end}},"
            "object:{kind,object_id,...}}]}]}}. Roles include main, title, overlay, music. "
            "Use integers in ticks (default 90000/sec, source always 90000/sec), end "
            "exclusive, no overlap within a track. Omit source for text/shape/program and "
            "source_range for images. Use returned source_id as snapshot_id. Digests supplied "
            "server-side. Visual objects need layout:{x,y,width,height} in pixels. Text needs "
            "text and style:{font_size,color,align}. Video can set muted:true. Audio takes "
            "gain_db. Omit scenes. For exact models use rookie_editor_schema."
        ),
    )
    if args.version_ref:
        version = await project_version(db, owner, project, args.version_ref)
    else:
        cid = args.composition_id or (works[0].id if len(works) == 1 else None)
        if not cid:
            return result
        if not any(w.id == cid for w in works):
            raise PermissionDenied("Unknown work")
        _, version = await get_video_version(db, owner_id=owner, composition_id=cid)
    content = content_of(version)
    await _check_sources(db, owner, project, content)
    result.update(base_ref=version_ref(version), version=version.version)
    if args.include_content:
        result["content"] = content.model_dump(mode="json", exclude_defaults=True)
    return result


def _frames(data, seconds, duration):
    samples, images = [], []
    with av.open(io.BytesIO(data)) as container:
        stream = container.streams.video[0]
        origin = stream.start_time or 0
        for t in seconds:
            if not 0 <= t < duration:
                raise EditingError("Select frames inside the video")
            pts = origin + int(t / stream.time_base)
            container.seek(pts, stream=stream, backward=True)
            selected = None
            for frame in container.decode(stream):
                if frame.pts is None:
                    continue
                if selected is not None and frame.pts > pts:
                    break
                selected = frame
                if frame.pts >= pts:
                    break
            if selected is None:
                raise EditingError("Frame unavailable")
            picture = selected.to_image()
            picture.thumbnail((1280, 1280))
            buf = io.BytesIO()
            picture.save(buf, format="JPEG", quality=90)
            raw = buf.getvalue()
            samples.append(
                dict(
                    requested_seconds=t,
                    actual_seconds=float((selected.pts - origin) * stream.time_base),
                    sha256=hashlib.sha256(raw).hexdigest(),
                )
            )
            images.append(
                dict(type="image", mimeType="image/jpeg", data=base64.b64encode(raw).decode())
            )
    return samples, images


async def media(db, owner, project, args):
    query = _scoped(owner, project)
    if args.asset_id:
        asset = await db.scalar(
            select(Asset)
            .where(Asset.id == args.asset_id, Asset.user_id == owner, Asset.project_id == project)
            .with_for_update()
        )
        if not asset or asset.type not in {"video", "audio", "image"}:
            raise PermissionDenied("Unknown media asset")
        s = await db.scalar(
            query.where(
                SourceSnapshot.asset_id == asset.id, SourceSnapshot.kind == asset.type.value
            ).order_by(SourceSnapshot.id)
        )
        if not s:
            s = await freeze(db, asset, owner)
            await db.commit()
    else:
        s = await db.scalar(query.where(SourceSnapshot.id == args.source_id))
    if not s or not s.storage_key:
        raise PermissionDenied("Unknown source")
    result = _metadata(s)
    result.update(
        download_url=await storage.presign_download(s.storage_key),
        audio_profile=(s.meta or {}).get("audio_profile"),
        transcript=(s.meta or {}).get("transcript"),
        words=(s.meta or {}).get("words"),
    )
    images = []
    if s.kind == "image":
        geo, pic = await asyncio.to_thread(_thumbnail, await storage.read(s.storage_key), s.digest)
        result.update(geo)
        images.append(pic)
    elif s.kind == "video" and args.frame_seconds != []:
        data = await storage.read(s.storage_key)
        if hashlib.sha256(data).hexdigest() != s.digest:
            raise EditingError("Video digest mismatch")
        result["samples"], images = await asyncio.to_thread(
            _frames, data, args.frame_seconds or [0], result["duration_seconds"]
        )
    return result, images


async def _prepare(db, owner, project, payload):
    """Resolve clip references in content and nested op payloads from project facts."""
    data = deepcopy(payload)

    def objects(v):
        if isinstance(v, dict):
            yield v
            for child in v.values():
                yield from objects(child)
        elif isinstance(v, list):
            for child in v:
                yield from objects(child)

    refs = {}
    for node in objects(data):
        if "snapshot_id" in node:
            refs.setdefault(UUID(str(node["snapshot_id"])), []).append(node)
        if node.get("kind") == "program":
            for sid in node.get("asset_ids") or []:
                refs.setdefault(UUID(str(sid)), [])
            if isinstance(node.get("source"), str):
                node["sha256"] = hashlib.sha256(node["source"].encode()).hexdigest()
    if refs:
        rows = await db.scalars(_scoped(owner, project).where(SourceSnapshot.id.in_(refs)))
        found = {s.id: s.digest for s in rows}
        if refs.keys() != found.keys():
            raise PermissionDenied("Unavailable snapshot")
        for sid, nodes in refs.items():
            for node in nodes:
                if node.get("op") not in ("bind_source", "unbind_source"):
                    node["snapshot_digest"] = found[sid]
        if isinstance(data, dict):
            sources = data.setdefault("sources", [])
            if not isinstance(sources, list):
                raise EditingError("Expected sources array")
            bound = {str(item.get("snapshot_id")) for item in sources if isinstance(item, dict)}
            sources.extend(
                dict(snapshot_id=str(k), snapshot_digest=v)
                for k, v in sorted(found.items())
                if str(k) not in bound
            )
    return data


def _clips(content):
    return {c.clip_id: (t.track_id, t.order, c) for t in content.timeline.tracks for c in t.clips}


async def write(db, owner, project, args, request_id):
    change = {}
    before = {}
    if args.base_ref:
        base = await project_version(db, owner, project, args.base_ref)
        existing = content_of(base)
        await _check_sources(db, owner, project, existing)
        before = _clips(existing)
        change.update(
            composition_id=base.composition_id,
            base_version_id=base.id,
            base_digest=base.content_digest,
            skill_provenance=base.skill_provenance,
        )
    else:
        change.update(origin_project_id=project, name=args.name)
    if args.content is not None:
        change["content"] = await _prepare(db, owner, project, args.content)
    else:
        change["ops"] = OPS.validate_python(await _prepare(db, owner, project, args.ops))
    try:
        _, saved, replayed = await apply_composition_edits(
            db, owner_id=owner, request_id=request_id, commit=False, **change
        )
        after = content_of(saved)
        await _check_sources(db, owner, project, after)
        clips = _clips(after)
        changed = []
        for cid in sorted(before.keys() | clips.keys()):
            old, new = before.get(cid), clips.get(cid)
            if old == new:
                continue
            changed.append(
                dict(
                    clip_id=cid,
                    before=target_range(existing, old[2]) if old else None,
                    after=target_range(after, new[2]) if new else None,
                )
            )
            if new and new[2].object.kind == "program" and not replayed:
                obj = new[2].object
                if not set(obj.asset_ids).issubset({str(b.snapshot_id) for b in after.sources}):
                    raise PermissionDenied("Unbound program asset")
                audit = await programs.audited_program(
                    programs.ProgramArgs(source=obj.source)
                )
                if audit["sha256"] != obj.sha256:
                    raise EditingError("Invalid program digest")
        result = dict(
            version=saved.version,
            version_ref=version_ref(saved),
            replayed=replayed,
            changed_clips=changed,
        )
        await db.commit()
        return result
    except Exception:
        await db.rollback()
        raise


async def window(db, owner, project, version, args):
    from app.tools.video.recording_preview import playback_window

    content = content_of(version)
    await _check_sources(db, owner, project, content)
    end = (
        max((c.range.end for t in content.timeline.tracks for c in t.clips), default=0)
        / content.settings.timebase
    )
    if not end or (args.end_seconds is not None and args.end_seconds > end):
        raise EditingError(f"Select a nonempty range within this {end}s work")
    preview = await playback_window(
        db,
        version,
        VideoRangeScrubTarget(
            start_seconds=args.start_seconds,
            end_seconds=end if args.end_seconds is None else args.end_seconds,
        ),
        args.frame_seconds,
        owner,
    )
    # A silent interval or a picture-only timeline is a valid edit.
    preview["require_sound"] = False
    return preview
