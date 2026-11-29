"""Author and verify one editable Remotion scene before the composition write."""
import json
from math import gcd, isfinite
import mimetypes
from typing import Any
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator
from sqlalchemy import select

from app.editing.edits import AddClip, AddTrack, BindSource, SetTrackOrder, UpdateClip
from app.editing.schemas import (
    Clip, GeneratorObject, LayoutBox, ProgramOutput, RemotionProjectSource,
    RemotionResource, RemotionSourceFile, TimeRange, Track,
)
from app.editing.timing import seconds_to_ticks, ticks_to_frames
from app.models.tables import Asset, SourceSnapshot
from app.tools.video import components


class ImageResource(BaseModel):
    model_config = ConfigDict(extra="forbid")
    path: str
    source_id: UUID


def _parse_json_object(value: Any) -> Any:
    if isinstance(value, str):
        try:
            parsed = json.loads(value)
        except json.JSONDecodeError:
            return value
        if isinstance(parsed, dict):
            return parsed
    return value


class ComponentSourceArgs(BaseModel):
    model_config = ConfigDict(extra="forbid", allow_inf_nan=False)
    code: str | None = Field(default=None, min_length=1, max_length=24000,
                             description="TSX module with imports and a default-exported scene receiving props.")
    files: list[RemotionSourceFile] | None = Field(default=None, min_length=2, max_length=24)
    props_schema: dict[str, Any] | None = None
    background: str | None = Field(default=None, pattern=r"^(transparent|#[0-9a-fA-F]{6})$")

    _coerce_props_schema = field_validator("props_schema", mode="before")(_parse_json_object)


class VisualComponentArgs(ComponentSourceArgs):
    entry: str = "src/Root.tsx"
    composition_id: str = "Scene"
    props: dict[str, Any] = Field(default_factory=dict)
    resources: list[ImageResource] = Field(default_factory=list, max_length=64)

    _coerce_props = field_validator("props", mode="before")(_parse_json_object)

    @model_validator(mode="after")
    def one_source(self):
        if getattr(self, "items", None):
            return self
        if (self.code is None) == (self.files is None):
            raise ValueError("Supply either code or a complete files project.")
        if self.code is not None:
            self.entry = "src/Root.tsx"
        return self


class InsertVisualComponentItem(VisualComponentArgs):
    start_seconds: float | None = Field(default=None, ge=0)
    end_seconds: float | None = Field(default=None, gt=0)
    replace_clip_id: str | None = Field(default=None, min_length=1)
    scene_id: str | None = None
    track_id: str | None = None

    @model_validator(mode="after")
    def bounded_scene(self):
        if getattr(self, "items", None):
            if self.model_fields_set != {"items"}:
                raise ValueError("Choose single-item fields or items.")
        elif self.start_seconds is None or self.end_seconds is None:
            if not self.replace_clip_id:
                raise ValueError("Supply both endpoints or a replace_clip_id.")
        elif not seconds_to_ticks(0.5) <= seconds_to_ticks(self.end_seconds) - seconds_to_ticks(self.start_seconds) <= seconds_to_ticks(15):
            raise ValueError("A visual component must span 0.5–15 seconds.")
        return self


class InsertVisualComponentArgs(InsertVisualComponentItem):
    items: list[InsertVisualComponentItem] | None = Field(default=None, min_length=1, max_length=8)


class UpdateVisualComponentArgs(ComponentSourceArgs):
    clip_id: str
    props_patch: dict[str, Any] | None = None
    resources: list[ImageResource] | None = Field(default=None, max_length=64)
    start_seconds: float | None = Field(default=None, ge=0)
    end_seconds: float | None = Field(default=None, gt=0)

    _coerce_props_patch = field_validator("props_patch", mode="before")(_parse_json_object)

    @model_validator(mode="after")
    def has_edit(self):
        if self.code is not None and self.files is not None:
            raise ValueError("Supply only one replacement source.")
        if not self.model_dump(exclude_none=True, exclude={"clip_id"}):
            raise ValueError("Specify a change to the visual component.")
        return self


def _coerce_prop(value: Any, prop_schema: Any) -> Any:
    if not (isinstance(value, str) and isinstance(prop_schema, dict)):
        return value
    expected = prop_schema.get("type")
    if expected not in ("number", "integer"):
        return value
    try:
        if expected == "integer":
            return int(value)
        num = float(value)
        return num if isfinite(num) else value
    except (ValueError, OverflowError):
        return value


def _inferred_schema(props):
    types = {str: "string", bool: "boolean", int: "number", float: "number",
             list: "array", dict: "object", type(None): "null"}
    return {"type": "object", "additionalProperties": False,
            "properties": {k: {"type": types[type(v)]} for k, v in props.items()}, "required": sorted(props)}


def _registration_header(output):
    return ('import React from "react";\n'
            'import { AbsoluteFill, Composition, registerRoot } from "remotion";\n'
            'import Scene from "./Scene";\n'
            f'const output = {output.model_dump_json()};')


def _scene_files(code, composition_id, output):
    root = f'''{_registration_header(output)}
const Root = () => <Composition id={{{json.dumps(composition_id)}}} component={{Scene}}
  width={{output.width}} height={{output.height}} fps={{output.fps}} durationInFrames={{output.duration_frames}} />;
registerRoot(Root);
'''
    return [RemotionSourceFile(path="src/Root.tsx", content=root),
            RemotionSourceFile(path="src/Scene.tsx", content=code)]


async def _resources(db, owner_id, project_id, inputs):
    ids = {item.source_id for item in inputs}
    if not ids:
        return [], {}
    legacy = select(Asset.id).where(Asset.project_id == project_id, Asset.user_id == owner_id)
    rows = await db.scalars(select(SourceSnapshot).where(
        SourceSnapshot.id.in_(ids), SourceSnapshot.owner_id == owner_id, SourceSnapshot.kind == "image",
        (SourceSnapshot.origin_project_id == project_id)
        | (SourceSnapshot.origin_project_id.is_(None) & SourceSnapshot.asset_id.in_(legacy))))
    images = {row.id: row for row in rows}
    if images.keys() != ids:
        raise ValueError("Choose fixed image snapshots available in this project.")
    resources = []
    for item in inputs:
        row = images[item.source_id]
        mime = (row.meta or {}).get("content_type") or mimetypes.guess_type(row.storage_key)[0]
        resources.append(RemotionResource(path=item.path, snapshot_id=row.id, snapshot_digest=row.digest, content_type=mime))
    return resources, {row.id: {"kind": row.kind, "digest": row.digest, "storage_key": row.storage_key}
                       for row in images.values()}


def _project(args, old, resources, output):
    previous = old.project if old else None
    if isinstance(args, UpdateVisualComponentArgs):
        props = {**(previous.props if previous else old.parameters), **(args.props_patch or {})}
        schema = args.props_schema
        if schema is None and previous is not None:
            schema = previous.props_schema
        entry, cid = (previous.entry, previous.composition_id) if previous else ("src/Root.tsx", "Scene")
    else:
        props, schema, entry, cid = args.props, args.props_schema, args.entry, args.composition_id

    if schema is None:
        schema = _inferred_schema(props)
    elif isinstance(schema, dict) and isinstance(schema.get("properties"), dict):
        # Accept standard JSON Schema property annotations (e.g. items/description)
        # and default to a closed object schema so omitted additionalProperties
        # does not bounce valid authoring calls.
        schema = {
            "type": "object",
            **schema,
            "additionalProperties": False,
            "properties": {
                k: {"type": v["type"]} if isinstance(v, dict) and isinstance(v.get("type"), str) else v
                for k, v in schema["properties"].items()
            },
        }
        props = {k: _coerce_prop(v, schema["properties"].get(k)) for k, v in props.items()}

    if args.code is not None:
        entry = "src/Root.tsx"
        files = _scene_files(args.code, cid, output)
    elif args.files is not None:
        files = args.files
    elif previous is not None:
        files = previous.files
        if output != old.output:
            # Only retime the host-owned registration. Custom roots retain their
            # own registration and receive the current clip scope at render time.
            old_header = _registration_header(old.output)
            files = [
                RemotionSourceFile(path=f.path, content=_registration_header(output) + f.content[len(old_header):])
                if f.path == entry and f.content.startswith(old_header) else f for f in files
            ]
    else:
        # Historical components received a parameters object and implicit imports.
        files = _scene_files('import React from "react";\nimport Original from "./Original";\n'
                             'export default props => <Original parameters={props} />;', cid, output)
        files.append(RemotionSourceFile(path="src/Original.tsx", content='import React from "react";\n'
                     'import { AbsoluteFill, Sequence, Series, useCurrentFrame, useVideoConfig, interpolate, spring, Easing, random } from "remotion";\n' + old.code))
    return RemotionProjectSource(entry=entry, composition_id=cid, files=files, props=props,
                                 props_schema=schema, resources=resources)


def _visual_track(content, span, clip_id, target, track_id, transparent):
    def overlaps(clip):
        return clip.range.start < span.end and span.start < clip.range.end

    tracks = [t for t in content.timeline.tracks if t.kind == "visual"]
    if target:
        track = next((t for t in tracks if target in t.clips), None)
        if (not track or track.role == "caption" or getattr(target.object, "caption", None)
                or track_id and track.track_id != track_id):
            raise ValueError("Select a visual clip outside the caption track.")
        return track, []
    role = "overlay" if transparent else "main"
    ceiling = min((t.order for t in tracks if t.role in {"title", "caption"}
                   or any(c.object.kind == "text" and overlaps(c) for c in t.clips)), default=float("inf"))
    floor = max((t.order for t in tracks if t.role == "main"), default=-1) if transparent else -1
    for track in sorted(tracks, key=lambda t: (t.track_id != "trk_main", t.order)):
        if (track.role == role and floor < track.order < ceiling and (not track_id or track_id == track.track_id)
                and not any(overlaps(c) for c in track.clips)):
            return track, []
    if not transparent or track_id or floor >= ceiling:
        raise ValueError("Choose a free visual track below native titles and captions.")
    order = floor + 1
    track = Track(track_id=f"trk_{clip_id}", kind="visual", role="overlay", order=order)
    ops = [SetTrackOrder(op="set_track_order", track_id=t.track_id, order=t.order + 1)
           for t in tracks if t.order >= order]
    return track, [*ops, AddTrack(op="add_track", track=track)]


async def visual_component_ops(db, *, owner_id, project_id, content, args, clip_id, scene_id=None, span=None, target=None):
    settings = content.settings
    rate = settings.timebase
    updating = isinstance(args, UpdateVisualComponentArgs)
    old = target.object if updating and target else None
    if updating and (not isinstance(old, GeneratorObject) or old.producer != "remotion-project"):
        raise ValueError("Select an existing remotion-project clip.")
    if span is None:
        span = TimeRange(start=seconds_to_ticks(args.start_seconds, rate) if args.start_seconds is not None else target.range.start,
                         end=seconds_to_ticks(args.end_seconds, rate) if args.end_seconds is not None else target.range.end)
    if not rate / 2 <= span.duration <= 15 * rate:
        raise ValueError("A visual component must span 0.5–15 seconds.")
    fps = old.output.fps if old else round(settings.fps.num / settings.fps.den)
    step = rate // gcd(rate, fps)
    # Preserve exact inherited range (e.g. voiceover-driven clips anchored by
    # transitions on both ends) instead of shifting cuts; quantize duration_frames
    # with the same ticks_to_frames law as compile_video_spec.
    if target and span == target.range:
        start, end = span.start, span.end
    else:
        anchor = 0
        if target:
            transitions = content.timeline.transitions
            keep_start = span.start == target.range.start and any(t.to_clip_id == clip_id for t in transitions)
            keep_end = span.end == target.range.end and any(t.from_clip_id == clip_id for t in transitions)
            if keep_end:
                anchor = span.end
            elif keep_start:
                anchor = span.start

        def snap(tick):
            return anchor + ((2 * (tick - anchor) + step) // (2 * step)) * step

        start, end = snap(span.start), snap(span.end)
    scene_id = target.scene_id if target else scene_id
    scene = next((s for s in content.scenes if s.scene_id == scene_id), None)
    if scene and not (target and span == target.range):
        start = max(start, anchor - ((anchor - scene.range.start) // step) * step)
        end = min(end, anchor + (scene.range.end - anchor) // step * step)
    span = TimeRange(start=start, end=end)
    if not rate / 2 <= span.duration <= 15 * rate:
        raise ValueError("The aligned scene must span 0.5–15 seconds.")
    duration_frames = (
        ticks_to_frames(span.end, rate, settings.fps.num, settings.fps.den)
        - ticks_to_frames(span.start, rate, settings.fps.num, settings.fps.den)
    )
    output = ProgramOutput(width=old.output.width if old else settings.width, height=old.output.height if old else settings.height,
                           fps=fps, duration_frames=duration_frames,
                           background=args.background or (old.output.background if old else settings.background))
    track, track_ops = _visual_track(content, span, clip_id, target, getattr(args, "track_id", None), output.background == "transparent")
    inputs = args.resources
    if inputs is None:
        inputs = [ImageResource(path=r.path, source_id=r.snapshot_id) for r in old.project.resources] if old.project else []
    resources, snapshots = await _resources(db, owner_id, project_id, inputs)
    if old and args.resources is None and old.project and old.project.resources != resources:
        raise ValueError("The pinned image resource differs from the saved project.")
    project = _project(args, old, resources, output)
    if old:
        obj = old.model_copy(update={"code": None, "parameters": {}, "project": project, "output": output})
        clip = target.model_copy(update={"object": obj, "range": span})
        write = UpdateClip(op="update_clip", clip_id=clip_id, object=obj, range=span)
    else:
        obj = GeneratorObject(kind="generator", object_id=target.object.object_id if target else clip_id.replace("clp_", "obj_", 1), producer="remotion-project",
                              project=project, output=output, layout=LayoutBox(x=0, y=0, width=settings.width, height=settings.height))
        clip = Clip(clip_id=clip_id, range=span, scene_id=scene_id, object=obj)
        write = (UpdateClip(op="update_clip", clip_id=clip_id, object=obj, source=None, animations=[], range=span)
                 if target else AddClip(op="add_clip", track_id=track.track_id, clip=clip))
    await components.validate_component_project(clip, snapshots=snapshots)
    bound = {b.snapshot_id for b in content.sources}
    ops = [BindSource(op="bind_source", snapshot_id=sid) for sid in snapshots if sid not in bound]
    return [*ops, *track_ops, write], {"clip_id": clip_id, "program_digest": obj.program_digest(), "props": project.props,
                           "validated": True}, {r.snapshot_id: r.snapshot_digest for r in resources}
