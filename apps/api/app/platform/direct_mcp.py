"""Direct account and project editing. Never delegate to Chat or dispatch paid jobs."""

import json
from uuid import UUID, uuid5

import structlog
from pydantic import BaseModel, ConfigDict, Field, StrictFloat, ValidationError
from sqlalchemy import select

from app.agents.tool_loop import compact_json_schema
from app.editing.replace_source import (
    project_recordings,
    project_version,
    replace_recording,
    target_range,
    version_ref,
    video_candidates,
)
from app.editing.store import (
    CompositionNotFound,
    ContentDigestMismatch,
    EditingError,
    PermissionDenied,
    RequestMismatch,
    StaleBase,
    content_of,
    get_video_version,
)
from app.editing.timing import SOURCE_TIMEBASE
from app.models.schemas import VideoVersionRef
from app.models.tables import Asset, Composition, Project, SourceSnapshot
from app.platform import draft_images, draft_mcp, editor_mcp_bridge, studio_mcp, timeline_mcp

logger = structlog.get_logger()


class Inspect(BaseModel):
    model_config = ConfigDict(extra="forbid")
    composition_id: UUID | None = None


class Swap(BaseModel):
    model_config = ConfigDict(extra="forbid")
    base_ref: VideoVersionRef
    clip_id: str = Field(min_length=1, max_length=64)
    source_id: UUID
    source_start_ticks: int | None = Field(default=None, ge=0, strict=True)
    request_id: UUID


class Preview(BaseModel):
    model_config = ConfigDict(extra="forbid")
    version_ref: VideoVersionRef
    clip_id: str = Field(min_length=1, max_length=64)
    frame_seconds: list[StrictFloat] = Field(min_length=1)


INSPECT = "rookie_inspect_recordings"
SWAP = "rookie_replace_recording"
PREVIEW = "rookie_preview_recording"
_INPUTS = {INSPECT: Inspect, SWAP: Swap, PREVIEW: Preview}
TOOLS = [
    {
        "name": INSPECT,
        "description": "Read this project's current version, replaceable video clips and "
        "prepared recordings. If multiple works are listed, select a composition_id.",
        "annotations": {"readOnlyHint": True},
    },
    {
        "name": SWAP,
        "description": "Replace one isolated muted recording in place at zero credits. "
        "Pass base_ref, clip_id and replacement source_id. Specify source_start_ticks "
        "for longer sources. Reuse the request UUID only for retries. Reinspect on conflict.",
        "annotations": {"destructiveHint": False, "idempotentHint": True},
    },
    {
        "name": PREVIEW,
        "description": "Render a continuous A/V window with up to two seconds on each side "
        "of the clip. Request distinct absolute frame_seconds inside the half-open window. "
        "Images follow the sample list in order. Zero credits.",
        "annotations": {"destructiveHint": False},
    },
]
for tool in TOOLS:
    tool["inputSchema"] = compact_json_schema(_INPUTS[tool["name"]].model_json_schema())


async def inspect_recordings(db, owner, project, args):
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
    work_id = args.composition_id
    if not work_id and len(works) != 1:
        return {"works": [{"composition_id": str(w.id), "name": w.name} for w in works]}
    work_id = work_id or works[0].id
    if not any(w.id == work_id for w in works):
        raise PermissionDenied("Work unavailable")
    _, version = await get_video_version(db, owner_id=owner, composition_id=work_id)
    content = content_of(version)
    clips = video_candidates(content)
    query = (
        project_recordings(owner, project)
        .add_columns(Asset.title)
        .outerjoin(
            Asset,
            (SourceSnapshot.asset_id == Asset.id)
            & (Asset.user_id == owner)
            & (Asset.project_id == project),
        )
        .order_by(SourceSnapshot.id)
    )
    recordings = (await db.execute(query)).all()
    return {
        "base_ref": version_ref(version),
        "version": version.version,
        "source_ticks_per_second": SOURCE_TIMEBASE,
        "clips": [
            {
                "clip_id": c.clip_id,
                "object_id": c.object.object_id,
                "source_id": str(c.source.snapshot_id),
                "range": target_range(content, c),
            }
            for c in clips.values()
        ],
        "recordings": [
            {
                "source_id": str(s.id),
                "title": title or (s.meta or {}).get("title"),
                "duration_ticks": s.duration_ticks,
                "digest": s.digest,
            }
            for s, title in recordings
        ],
    }


def reply(payload, images=(), *, error=False):
    return {
        "content": [{"type": "text", "text": json.dumps(payload, ensure_ascii=False)}, *images],
        "isError": error,
    }


def _catalog(key):
    tools = (
        timeline_mcp.TOOLS
        + studio_mcp.TOOLS
        + editor_mcp_bridge.TOOLS
        + TOOLS
        + draft_images.MEDIA_TOOLS
    )
    inputs = (
        timeline_mcp.INPUTS
        | studio_mcp.INPUTS
        | editor_mcp_bridge.INPUTS
        | _INPUTS
        | draft_images.MEDIA_INPUTS
    )
    if key.key_prefix.startswith(draft_mcp.KEY_PREFIX):
        tools += draft_mcp.TOOLS
        inputs |= draft_mcp.INPUTS
    if key.key_prefix.startswith(draft_images.KEY_PREFIX):
        tools += draft_images.TOOLS
        inputs |= draft_images.INPUTS
    return tools, inputs


def tools_for(key):
    return _catalog(key)[0]


def account_tools():
    # api_keys._MCP_TOOLS already defines account-wide rookie_list_outputs.
    # Avoid duplicate tool names when concatenating _MCP_TOOLS + account_tools().
    studio_account_tools = [t for t in studio_mcp.TOOLS if t["name"] != studio_mcp.LIST_OUTPUTS]
    result = []
    for tool in (
        timeline_mcp.TOOLS
        + studio_account_tools
        + editor_mcp_bridge.TOOLS
        + TOOLS
        + draft_images.MEDIA_TOOLS
    ):
        schema = tool["inputSchema"]
        result.append(
            {
                **tool,
                "inputSchema": {
                    **schema,
                    "properties": {
                        "project_id": {"type": "string", "format": "uuid"},
                        **schema["properties"],
                    },
                    "required": ["project_id", *schema.get("required", [])],
                },
            }
        )
    return result


async def dispatch(db, key, name, arguments, web_origin, *, owner_id=None):
    if owner_id is None:
        owner, project, key_id = key.user_id, key.mcp_project_id, key.id
        _, inputs = _catalog(key)
    else:
        inputs = (
            timeline_mcp.INPUTS
            | {k: v for k, v in studio_mcp.INPUTS.items() if k != studio_mcp.LIST_OUTPUTS}
            | editor_mcp_bridge.INPUTS
            | _INPUTS
            | draft_images.MEDIA_INPUTS
        )
        arguments = dict(arguments)
        try:
            project = UUID(str(arguments.pop("project_id", "")))
        except ValueError:
            return reply({"error": "project_id required"}, error=True)
        owner, key_id = owner_id, key.id if key else owner_id
    if name not in inputs:
        return reply({"error": "not_authorized"}, error=True)
    try:
        args = inputs[name].model_validate(arguments)
        if not project or not await db.scalar(
            select(Project.id).where(
                Project.id == project,
                Project.user_id == owner,
            )
        ):
            raise PermissionDenied("Project unavailable")
        images = []
        if name == timeline_mcp.READ:
            result = await timeline_mcp.read(db, owner, project, args)
        elif name == timeline_mcp.MEDIA:
            result, images = await timeline_mcp.media(db, owner, project, args)
        elif name == timeline_mcp.SCHEMA:
            result = timeline_mcp.schema(args)
        elif name == timeline_mcp.WRITE:
            result = await timeline_mcp.write(
                db, owner, project, args, "timeline:" + str(uuid5(key_id, str(args.request_id)))
            )
        elif name in draft_images.INPUTS or name in draft_images.MEDIA_INPUTS:
            result = await draft_images.upload(db, owner, project, key_id, args)
        elif name == draft_mcp.READ:
            result, images = await draft_mcp.read(db, owner, project, args)
        elif name in (draft_mcp.CREATE, draft_mcp.REVISE):
            result = await draft_mcp.save(
                db, owner, project, args, "draft:" + str(uuid5(key_id, str(args.request_id)))
            )
        elif name in studio_mcp.INPUTS:
            result, images = await studio_mcp.dispatch_studio_tool(db, owner, project, name, args)
        elif name in editor_mcp_bridge.INPUTS:
            result, images = await editor_mcp_bridge.dispatch_editor_bridge(db, owner, project, name, args)
        elif name == INSPECT:
            result = await inspect_recordings(db, owner, project, args)
        elif name == SWAP:
            result = await replace_recording(
                db,
                owner_id=owner,
                project_id=project,
                request_id="swap:" + str(uuid5(key_id, str(args.request_id))),
                **args.model_dump(exclude={"request_id", "base_ref"}),
                base_ref=args.base_ref,
            )
        else:
            from app.tools.video.recording_preview import playback, recording_window

            if len(set(args.frame_seconds)) != len(args.frame_seconds):
                raise EditingError("Use distinct sample times")
            version = await project_version(db, owner, project, args.version_ref)
            if name == timeline_mcp.PREVIEW:
                preview = await timeline_mcp.window(db, owner, project, version, args)
            elif name == draft_mcp.PREVIEW:
                preview = await draft_mcp.window(db, owner, project, version, args.frame_seconds)
            else:
                preview = await recording_window(
                    db, version, args.clip_id, args.frame_seconds, owner
                )
            await db.commit()
            result, images = await playback(
                preview,
                args.frame_seconds,
                owner,
                project,
                version.id,
            )
            result.update(version_ref=version_ref(version), preview_remaining=None)
        studio_url = f"{web_origin}/projects/{project}"
        ref = result.get("version_ref") or result.get("base_ref")
        if ref:
            studio_url += "#workbench:version/" + ref["composition_version_id"]
            start = (result.get("window") or {}).get("start")
            if start:
                studio_url += f"?t={start:.9f}".rstrip("0").rstrip(".")
        return reply(
            {
                **result,
                "project_id": str(project),
                "studio_url": studio_url,
                "credits_charged": 0,
            },
            images,
        )
    except (PermissionDenied, CompositionNotFound):
        return reply({"error": "PermissionDenied"}, error=True)
    except (ContentDigestMismatch, StaleBase, RequestMismatch) as exc:
        return reply({"error": type(exc).__name__}, error=True)
    except ValidationError as exc:
        await db.rollback()
        return reply(
            {
                "error": "invalid_arguments",
                "details": exc.errors(
                    include_input=False, include_context=False, include_url=False
                )[:8],
            },
            error=True,
        )
    except ValueError as exc:
        await db.rollback()
        return reply({"error": str(exc)[:1600]}, error=True)
    except Exception as exc:
        await db.rollback()
        logger.warning("direct_mcp_failed", tool=name, error_type=type(exc).__name__, error=str(exc)[:300])
        return reply({"error": "operation_failed"}, error=True)
