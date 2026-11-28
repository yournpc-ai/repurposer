"""Author and verify one editable Remotion scene before the composition write."""
import json
import mimetypes
from typing import Any
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field, model_validator
from sqlalchemy import select

from app.editing.edits import AddClip, BindSource, UpdateClip
from app.editing.schemas import (
    Clip, GeneratorObject, LayoutBox, ProgramOutput, RemotionProjectSource,
    RemotionResource, RemotionSourceFile, TimeRange,
)
from app.editing.timing import seconds_to_ticks
from app.models.tables import Asset, SourceSnapshot
from app.tools.video import components


class ImageResource(BaseModel):
    model_config = ConfigDict(extra="forbid")
    path: str
    source_id: UUID


class ComponentSourceArgs(BaseModel):
    model_config = ConfigDict(extra="forbid", allow_inf_nan=False)
    code: str | None = Field(default=None, min_length=1, max_length=24000,
                             description="TSX module with imports and a default-exported scene receiving props.")
    files: list[RemotionSourceFile] | None = Field(default=None, min_length=2, max_length=24)
    props_schema: dict[str, Any] | None = None
    background: str | None = Field(default=None, pattern=r"^#[0-9a-fA-F]{6}$")


class VisualComponentArgs(ComponentSourceArgs):
    entry: str = "src/Root.tsx"
    composition_id: str = "Scene"
    props: dict[str, Any] = Field(default_factory=dict)
    resources: list[ImageResource] = Field(default_factory=list, max_length=64)

    @model_validator(mode="after")
    def one_source(self):
        if (self.code is None) == (self.files is None):
            raise ValueError("Supply either code or a complete files project.")
        if self.code is not None and self.entry != "src/Root.tsx":
            raise ValueError("Single-component code uses src/Root.tsx as its entry.")
        return self


class InsertVisualComponentArgs(VisualComponentArgs):
    start_seconds: float = Field(ge=0)
    end_seconds: float = Field(gt=0, description="Exclusive end. One scene lasts 0.5–15 seconds, usually 2–8.")
    scene_id: str | None = None
    track_id: str | None = None

    @model_validator(mode="after")
    def bounded_scene(self):
        if not 0.5 <= self.end_seconds - self.start_seconds <= 15:
            raise ValueError("A visual component must span 0.5–15 seconds.")
        return self


class UpdateVisualComponentArgs(ComponentSourceArgs):
    clip_id: str
    props_patch: dict[str, Any] | None = None
    resources: list[ImageResource] | None = Field(default=None, max_length=64)
    start_seconds: float | None = Field(default=None, ge=0)
    end_seconds: float | None = Field(default=None, gt=0)

    @model_validator(mode="after")
    def has_edit(self):
        if self.code is not None and self.files is not None:
            raise ValueError("Supply only one replacement source.")
        if not self.model_dump(exclude_none=True, exclude={"clip_id"}):
            raise ValueError("Specify a change to the visual component.")
        return self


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


def _scene_files(code, composition_id, props, schema, output):
    # Authored prop names must start with a letter. Keep the registration's
    # schema available in defaultProps without shadowing a user's scene prop.
    defaults = {**props, "__project": {"props_schema": schema}}
    root = f'''{_registration_header(output)}
const Baked = ({{__project, ...props}}) => <AbsoluteFill style={{{{ background: output.background }}}}><Scene {{...props}} /></AbsoluteFill>;
const Root = () => <Composition id={{{json.dumps(composition_id)}}} component={{Baked}}
  width={{output.width}} height={{output.height}} fps={{output.fps}} durationInFrames={{output.duration_frames}}
  defaultProps={{{json.dumps(defaults, sort_keys=True, allow_nan=False)}}} />;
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

    if args.code is not None:
        entry = "src/Root.tsx"
        files = _scene_files(args.code, cid, props, schema, output)
    elif args.files is not None:
        files = args.files
    elif previous is not None:
        files = previous.files
        if output != old.output:
            # Only retime the host-owned registration. Custom roots retain their
            # own registration and are checked against output by the worker.
            old_header = _registration_header(old.output)
            files = [
                RemotionSourceFile(path=f.path, content=_registration_header(output) + f.content[len(old_header):])
                if f.path == entry and f.content.startswith(old_header) else f for f in files
            ]
    else:
        # Historical components received a parameters object and implicit imports.
        files = _scene_files('import React from "react";\nimport Original from "./Original";\n'
                             'export default props => <Original parameters={props} />;', cid, props, schema, output)
        files.append(RemotionSourceFile(path="src/Original.tsx", content='import React from "react";\n'
                     'import { AbsoluteFill, Sequence, Series, useCurrentFrame, useVideoConfig, interpolate, spring, Easing, random } from "remotion";\n' + old.code))
    return RemotionProjectSource(entry=entry, composition_id=cid, files=files, props=props,
                                 props_schema=schema, resources=resources)


def _visual_track(content, span, clip_id, target, track_id):
    def overlaps(clip):
        return clip.range.start < span.end and span.start < clip.range.end

    tracks = [t for t in content.timeline.tracks if t.kind == "visual"]
    text_orders = [t.order for t in tracks if t.role in {"title", "caption"}
                   or any(c.object.kind == "text" and overlaps(c) for c in t.clips)]
    candidates = sorted((t for t in tracks if t.role == "main"), key=lambda t: (t.track_id != "trk_main", t.order))
    for track in candidates:
        if track_id is not None and track.track_id != track_id:
            continue
        if target and not any(c.clip_id == clip_id for c in track.clips):
            continue
        if text_orders and track.order >= min(text_orders):
            continue
        if all(c.clip_id == clip_id or not overlaps(c) for c in track.clips):
            return track
    raise ValueError("Choose a free window on a main visual track below native titles and captions.")


async def visual_component_ops(db, *, owner_id, project_id, content, args, clip_id, scene_id=None, span=None, target=None):
    settings = content.settings
    rate = settings.timebase
    old = target.object if target else None
    if isinstance(args, UpdateVisualComponentArgs) and (
        not isinstance(old, GeneratorObject) or old.producer != "remotion-project"
    ):
        raise ValueError("Select an existing remotion-project clip.")
    if span is None:
        span = TimeRange(start=seconds_to_ticks(args.start_seconds, rate) if args.start_seconds is not None else target.range.start,
                         end=seconds_to_ticks(args.end_seconds, rate) if args.end_seconds is not None else target.range.end)
    if not rate / 2 <= span.duration <= 15 * rate:
        raise ValueError("A visual component must span 0.5–15 seconds.")
    fps = old.output.fps if old else round(settings.fps.num / settings.fps.den)
    frames, remainder = divmod(span.duration * fps, rate)
    if remainder:
        raise ValueError(f"Choose a duration aligned to a whole number of frames at {fps} fps.")
    output = ProgramOutput(width=old.output.width if old else settings.width, height=old.output.height if old else settings.height,
                           fps=fps, duration_frames=frames, background=args.background or (old.output.background if old else settings.background))
    track = _visual_track(content, span, clip_id, target, getattr(args, "track_id", None))
    inputs = args.resources
    if inputs is None:
        inputs = [ImageResource(path=r.path, source_id=r.snapshot_id) for r in old.project.resources] if old.project else []
    resources, snapshots = await _resources(db, owner_id, project_id, inputs)
    if args.resources is None and old.project and old.project.resources != resources:
        raise ValueError("The pinned image resource differs from the saved project.")
    project = _project(args, old, resources, output)
    if old:
        obj = old.model_copy(update={"code": None, "parameters": {}, "project": project, "output": output})
        clip = target.model_copy(update={"object": obj, "range": span})
        write = UpdateClip(op="update_clip", clip_id=clip_id, object=obj, range=span)
    else:
        obj = GeneratorObject(kind="generator", object_id=clip_id.replace("clp_", "obj_", 1), producer="remotion-project",
                              project=project, output=output, layout=LayoutBox(x=0, y=0, width=settings.width, height=settings.height))
        clip = Clip(clip_id=clip_id, range=span, scene_id=scene_id, object=obj)
        write = AddClip(op="add_clip", track_id=track.track_id, clip=clip)
    try:
        await components.assert_component_bake_available()
        reuse = []
        await components.ensure_component_clip(clip, snapshots=snapshots, on_reuse=reuse.append)
    except components.ComponentError as exc:
        if exc.clip_id is not None:
            raise
        raise exc.at_clip(clip, obj) from exc
    bound = {b.snapshot_id for b in content.sources}
    ops = [BindSource(op="bind_source", snapshot_id=sid) for sid in snapshots if sid not in bound]
    return [*ops, write], {"clip_id": clip_id, "program_digest": obj.program_digest(), "props": project.props,
                           "cache_hit": reuse[0]}, {r.snapshot_id: r.snapshot_digest for r in resources}
