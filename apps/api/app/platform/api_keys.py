"""Personal API keys, public agent SKILL.md, and Streamable HTTP MCP gateway."""

from __future__ import annotations

import hashlib
import json
import secrets
from datetime import datetime, timedelta
from typing import Any
from uuid import UUID

import structlog
from fastapi import APIRouter, Depends, Header, HTTPException, Request, Response, status
from fastapi.responses import PlainTextResponse
from pydantic import BaseModel, Field
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.config import settings as app_settings
from app.dependencies import DBDep, get_current_user_required
from app.models.schemas import AssetStatus, AssetType, ChatRequest, ProjectStatus
from app.models.tables import ApiKey, Asset, Output, Project, User, now_utc
from app.platform.billing import get_or_create_wallet, held
from app.providers.storage import (
    exists as storage_exists,
    get_project_upload_dir,
    get_upload_path,
    presign_upload,
    public_url,
)

logger = structlog.get_logger()

API_KEY_PREFIX = "rookie_"
MAX_ACTIVE_KEYS_PER_USER = 20
_MCP_PROTOCOL_VERSION = "2025-03-26"

api_keys_router = APIRouter()
agent_gateway_router = APIRouter()


def hash_api_key(plaintext: str) -> str:
    """Return the SHA-256 hex digest of a plaintext API key."""
    return hashlib.sha256(plaintext.encode("utf-8")).hexdigest()


def generate_api_key() -> tuple[str, str, str]:
    """Generate a new (plaintext, prefix, sha256_hash) tuple."""
    plaintext = f"{API_KEY_PREFIX}{secrets.token_hex(16)}"
    return plaintext, plaintext[:16], hash_api_key(plaintext)


async def resolve_api_key_user(db: AsyncSession, token: str) -> User | None:
    """Resolve an active personal API key to its owning User."""
    if not token.startswith(API_KEY_PREFIX):
        return None
    digest = hash_api_key(token)
    result = await db.execute(
        select(ApiKey).where(
            ApiKey.key_hash == digest,
            ApiKey.revoked_at.is_(None),
        )
    )
    key = result.scalar_one_or_none()
    if key is None:
        return None
    user = await db.get(User, key.user_id)
    if user is None:
        return None
    now = now_utc()
    if key.last_used_at is None or now - key.last_used_at > timedelta(minutes=5):
        key.last_used_at = now
        await db.commit()
    return user


def _require_session_auth(authorization: str | None) -> None:
    """Prevent an API key from minting or revoking other API keys."""
    if not authorization:
        return
    parts = authorization.split(maxsplit=1)
    if len(parts) == 2 and parts[0].lower() == "bearer" and parts[1].startswith(API_KEY_PREFIX):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="API keys can only be managed from a signed-in Studio session.",
        )


class CreateApiKeyRequest(BaseModel):
    name: str = Field(..., min_length=1, max_length=80)


class ApiKeySummary(BaseModel):
    id: str
    name: str
    key_prefix: str
    created_at: datetime
    last_used_at: datetime | None = None


class ApiKeyListResponse(BaseModel):
    items: list[ApiKeySummary]


class CreateApiKeyResponse(ApiKeySummary):
    api_key: str


@api_keys_router.get("", response_model=ApiKeyListResponse)
async def list_api_keys(
    db: DBDep,
    current_user: User = Depends(get_current_user_required),
):
    """List active personal API keys for the signed-in user."""
    rows = (
        await db.execute(
            select(ApiKey)
            .where(ApiKey.user_id == current_user.id, ApiKey.revoked_at.is_(None))
            .order_by(ApiKey.created_at.desc())
        )
    ).scalars().all()
    return ApiKeyListResponse(
        items=[
            ApiKeySummary(
                id=str(row.id),
                name=row.name,
                key_prefix=row.key_prefix,
                created_at=row.created_at,
                last_used_at=row.last_used_at,
            )
            for row in rows
        ]
    )


@api_keys_router.post("", response_model=CreateApiKeyResponse, status_code=status.HTTP_201_CREATED)
async def create_api_key(
    body: CreateApiKeyRequest,
    db: DBDep,
    authorization: str | None = Header(None),
    current_user: User = Depends(get_current_user_required),
):
    """Create a new personal API key. Plaintext secret is returned once only."""
    _require_session_auth(authorization)
    name = body.name.strip()
    if not name:
        raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_ENTITY, detail="Key name is required")

    active_count = await db.scalar(
        select(func.count())
        .select_from(ApiKey)
        .where(ApiKey.user_id == current_user.id, ApiKey.revoked_at.is_(None))
    )
    if (active_count or 0) >= MAX_ACTIVE_KEYS_PER_USER:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f"Maximum of {MAX_ACTIVE_KEYS_PER_USER} active API keys reached.",
        )

    plaintext, prefix, digest = generate_api_key()
    record = ApiKey(
        user_id=current_user.id,
        name=name,
        key_prefix=prefix,
        key_hash=digest,
    )
    db.add(record)
    await db.commit()
    await db.refresh(record)
    logger.info("api_key_created", user_id=str(current_user.id), key_id=str(record.id), prefix=prefix)
    return CreateApiKeyResponse(
        id=str(record.id),
        name=record.name,
        key_prefix=record.key_prefix,
        api_key=plaintext,
        created_at=record.created_at,
        last_used_at=record.last_used_at,
    )


@api_keys_router.delete("/{key_id}", status_code=status.HTTP_204_NO_CONTENT)
async def revoke_api_key(
    key_id: UUID,
    db: DBDep,
    authorization: str | None = Header(None),
    current_user: User = Depends(get_current_user_required),
):
    """Revoke an active personal API key."""
    _require_session_auth(authorization)
    record = await db.get(ApiKey, key_id)
    if record is None or record.user_id != current_user.id or record.revoked_at is not None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="API key not found")
    record.revoked_at = now_utc()
    await db.commit()
    logger.info("api_key_revoked", user_id=str(current_user.id), key_id=str(record.id))
    return Response(status_code=status.HTTP_204_NO_CONTENT)


def _is_internal_origin(origin: str) -> bool:
    lower = origin.lower()
    return (
        not lower
        or "://api:" in lower
        or "://127.0.0.1" in lower
        or "://localhost" in lower
        or "://0.0.0.0" in lower
    )


def _public_api_origin(request: Request) -> str:
    configured = (app_settings.api_public_url or "").strip().rstrip("/")
    if configured and not _is_internal_origin(configured):
        return configured
    proto = request.headers.get("x-forwarded-proto") or request.url.scheme
    host = request.headers.get("x-forwarded-host") or request.headers.get("host") or request.url.netloc
    from_request = f"{proto}://{host}".rstrip("/")
    if not _is_internal_origin(from_request):
        return from_request
    web = _public_web_origin()
    if not _is_internal_origin(web):
        return web
    return from_request


def _public_web_origin() -> str:
    return (app_settings.web_public_url or "http://localhost:3000").strip().rstrip("/")


def render_public_skill_markdown(api_origin: str, web_origin: str) -> str:
    mcp_url = f"{api_origin}/api/v1/mcp"
    return f"""---
name: rookie-video-editor
description: Direct Rookie, an autonomous AI video editor, to create, revise, and export studio-grade product promos, motion design films, kinetic typography, explainers, and film-graded edits from URLs, scripts, or footage.
---

# Rookie — AI Video Editing Agent Skill

Use this skill when the user wants to create, edit, revise, or export a video using **Rookie** directly from an external AI agent (OpenClaw, Claude Code, Codex, WorkBuddy, Cursor, or any MCP-compatible host).

## Authentication

All requests require a personal Rookie API key (`rookie_...`) passed as a Bearer token:

```http
Authorization: Bearer $ROOKIE_API_KEY
```

Users can generate or revoke API keys inside Rookie Studio: `{web_origin}` → **Settings → API Keys**.

## Option 1: Remote MCP Server (Recommended)

Connect your MCP-compatible agent to:

- **Endpoint**: `{mcp_url}`
- **Transport**: Streamable HTTP (JSON-RPC 2.0 POST)
- **Header**: `Authorization: Bearer <ROOKIE_API_KEY>`

Available MCP tools:
1. `rookie_get_wallet` — check available and held credits.
2. `rookie_list_projects` — list recent video projects and Studio links.
3. `rookie_create_project` — create a new video project and get its `project_id` and `studio_url`.
4. `rookie_create_upload_url` — request a presigned S3 PUT URL to upload a local video, audio, image, or document file directly to Rookie storage.
5. `rookie_register_uploaded_asset` — register the uploaded storage `key` on a project so Rookie's worker probes/transcribes it automatically.
6. `rookie_list_assets` — check assets attached to a project and their processing status (`pending` / `ready`).
7. `rookie_send_instruction` — send a natural-language direction, website URL, or surgical revision to Rookie's editing agent and receive the settled reply, clarification prompts, or delivered MP4 URLs.
8. `rookie_list_outputs` — list rendered MP4 outputs and download links for a project.

## Uploading Local Media (Video / Audio / Images)

When the user wants to edit local files (e.g. `~/Desktop/clip.mp4`):
1. Call `rookie_create_upload_url(project_id, filename, content_type)` to get `upload_url` and `key`.
2. Upload the file directly with HTTP PUT:
```bash
curl -sS -X PUT "<upload_url>" -H "Content-Type: video/mp4" --data-binary "@/path/to/clip.mp4"
```
3. Call `rookie_register_uploaded_asset(project_id, key, type="video", title="clip.mp4")` (types: `video`, `audio`, `image`, `slides`, `transcript`).
4. Optionally check `rookie_list_assets(project_id)` until `processing_status` is `ready`, then call `rookie_send_instruction`.

## Option 2: Direct REST Workflow (Any Shell / Skill Agent)

1. **Create a project**:
```bash
curl -sS -X POST "{api_origin}/api/v1/projects" \\
  -H "Authorization: Bearer $ROOKIE_API_KEY" \\
  -H "Content-Type: application/json" \\
  -d '{{"title": "Launch Film"}}'
```

2. **Direct Rookie in Chat** (JSON mode returns the settled turn):
```bash
curl -sS -X POST "{api_origin}/api/v1/chat" \\
  -H "Authorization: Bearer $ROOKIE_API_KEY" \\
  -H "Content-Type: application/json" \\
  -d '{{"project_id": "<PROJECT_ID>", "message": "Make a 30s launch film for https://example.com and export directly."}}'
```

3. **List delivered MP4 outputs**:
```bash
curl -sS "{api_origin}/api/v1/projects/<PROJECT_ID>/chat/outputs" \\
  -H "Authorization: Bearer $ROOKIE_API_KEY"
```

4. **Check credit balance**:
```bash
curl -sS "{api_origin}/api/v1/wallet" \\
  -H "Authorization: Bearer $ROOKIE_API_KEY"
```

## Best Practices
- Always include the returned `studio_url` (`{web_origin}/projects/<project_id>`) when reporting back to the user so they can preview playback, inspect scenes, or top up credits in Rookie Studio.
- For surgical follow-up edits, pass the same `project_id` (and `conversation_id`) and specify the exact timestamp or change (e.g., "At 0:08 slow down onto the drum hit and add warm film halation").
- Never log or print the user's full `ROOKIE_API_KEY`.
"""


@agent_gateway_router.get("/agent/skill.md", response_class=PlainTextResponse)
async def get_public_agent_skill(request: Request):
    """Serve the public Rookie SKILL.md for external AI agents."""
    return PlainTextResponse(
        content=render_public_skill_markdown(_public_api_origin(request), _public_web_origin()),
        media_type="text/markdown; charset=utf-8",
    )


_MCP_TOOLS: list[dict[str, Any]] = [
    {
        "name": "rookie_get_wallet",
        "description": "Check the authenticated user's available and held Rookie credit balance.",
        "inputSchema": {
            "type": "object",
            "properties": {},
            "additionalProperties": False,
        },
    },
    {
        "name": "rookie_list_projects",
        "description": "List the user's recent Rookie video projects with their Studio URLs.",
        "inputSchema": {
            "type": "object",
            "properties": {
                "limit": {
                    "type": "integer",
                    "minimum": 1,
                    "maximum": 50,
                    "default": 15,
                }
            },
            "additionalProperties": False,
        },
    },
    {
        "name": "rookie_create_project",
        "description": "Create a new Rookie video project and return its project_id and studio_url.",
        "inputSchema": {
            "type": "object",
            "properties": {
                "title": {
                    "type": "string",
                    "description": "Short descriptive title for the video project.",
                },
                "language": {
                    "type": "string",
                    "enum": ["en", "zh"],
                    "default": "en",
                },
            },
            "required": ["title"],
            "additionalProperties": False,
        },
    },
    {
        "name": "rookie_create_upload_url",
        "description": (
            "Generate a presigned HTTP PUT URL so an agent or shell can upload a local video, "
            "audio, image, or document file directly into Rookie object storage for a project."
        ),
        "inputSchema": {
            "type": "object",
            "properties": {
                "project_id": {
                    "type": "string",
                    "description": "Target project UUID.",
                },
                "filename": {
                    "type": "string",
                    "description": "Original filename including extension, e.g. 'clip.mp4' or 'cover.png'.",
                },
                "content_type": {
                    "type": "string",
                    "description": "MIME type, e.g. 'video/mp4', 'image/png', 'audio/mpeg'.",
                    "default": "application/octet-stream",
                },
            },
            "required": ["project_id", "filename"],
            "additionalProperties": False,
        },
    },
    {
        "name": "rookie_register_uploaded_asset",
        "description": (
            "Register a file previously uploaded via rookie_create_upload_url onto the project "
            "so Rookie's worker probes and indexes it for editing."
        ),
        "inputSchema": {
            "type": "object",
            "properties": {
                "project_id": {
                    "type": "string",
                    "description": "Target project UUID.",
                },
                "key": {
                    "type": "string",
                    "description": "The exact storage key returned by rookie_create_upload_url.",
                },
                "type": {
                    "type": "string",
                    "enum": ["video", "audio", "image", "slides", "transcript"],
                    "description": "Asset media kind.",
                },
                "title": {
                    "type": "string",
                    "description": "Human-readable display name for the asset.",
                },
            },
            "required": ["project_id", "key", "type"],
            "additionalProperties": False,
        },
    },
    {
        "name": "rookie_list_assets",
        "description": "List assets attached to a Rookie project along with their processing status.",
        "inputSchema": {
            "type": "object",
            "properties": {
                "project_id": {
                    "type": "string",
                    "description": "Target project UUID.",
                }
            },
            "required": ["project_id"],
            "additionalProperties": False,
        },
    },
    {
        "name": "rookie_send_instruction",
        "description": (
            "Send a natural-language video creation, planning, revision, or export instruction "
            "to Rookie's autonomous editing agent inside a project."
        ),
        "inputSchema": {
            "type": "object",
            "properties": {
                "project_id": {
                    "type": "string",
                    "description": "Target project UUID (from rookie_create_project or rookie_list_projects).",
                },
                "message": {
                    "type": "string",
                    "description": "Natural-language creative direction, URL, or surgical revision request.",
                },
                "conversation_id": {
                    "type": "string",
                    "description": "Optional existing conversation UUID to continue.",
                },
            },
            "required": ["project_id", "message"],
            "additionalProperties": False,
        },
    },
    {
        "name": "rookie_list_outputs",
        "description": "List rendered video outputs and downloadable MP4 URLs for a Rookie project.",
        "inputSchema": {
            "type": "object",
            "properties": {
                "project_id": {
                    "type": "string",
                    "description": "Target project UUID.",
                }
            },
            "required": ["project_id"],
            "additionalProperties": False,
        },
    },
]


def _jsonrpc_result(req_id: Any, result: Any) -> dict[str, Any]:
    return {"jsonrpc": "2.0", "id": req_id, "result": result}


def _jsonrpc_error(req_id: Any, code: int, message: str) -> dict[str, Any]:
    return {"jsonrpc": "2.0", "id": req_id, "error": {"code": code, "message": message}}


def _mcp_tool_text(payload: Any, *, is_error: bool = False) -> dict[str, Any]:
    text = payload if isinstance(payload, str) else json.dumps(payload, ensure_ascii=False, indent=2)
    result: dict[str, Any] = {"content": [{"type": "text", "text": text}]}
    if is_error:
        result["isError"] = True
    return result


async def _dispatch_mcp_tool(
    db: AsyncSession,
    user: User,
    tool_name: str,
    arguments: dict[str, Any],
) -> dict[str, Any]:
    web_origin = _public_web_origin()
    user_id = UUID(str(user.id))

    if tool_name == "rookie_get_wallet":
        wallet = await get_or_create_wallet(db, user_id)
        held_amount = await held(db, user_id)
        return _mcp_tool_text(
            {
                "balance": wallet.balance,
                "held": held_amount,
                "available": wallet.balance - held_amount,
            }
        )

    if tool_name == "rookie_list_projects":
        limit = max(1, min(int(arguments.get("limit") or 15), 50))
        rows = (
            await db.execute(
                select(Project)
                .where(Project.user_id == user_id)
                .order_by(Project.updated_at.desc().nullslast(), Project.created_at.desc())
                .limit(limit)
            )
        ).scalars().all()
        return _mcp_tool_text(
            {
                "projects": [
                    {
                        "project_id": str(p.id),
                        "title": p.title,
                        "status": p.status.value if hasattr(p.status, "value") else str(p.status),
                        "language": p.language,
                        "updated_at": (p.updated_at or p.created_at).isoformat() if (p.updated_at or p.created_at) else None,
                        "studio_url": f"{web_origin}/projects/{p.id}",
                    }
                    for p in rows
                ]
            }
        )

    if tool_name == "rookie_create_project":
        title = str(arguments.get("title") or "").strip()[:255]
        if not title:
            return _mcp_tool_text("title is required", is_error=True)
        language = "zh" if arguments.get("language") == "zh" else "en"
        project = Project(
            user_id=user_id,
            title=title,
            title_user_edited=True,
            language=language,
            status=ProjectStatus.DRAFT,
        )
        db.add(project)
        await db.commit()
        await db.refresh(project)
        return _mcp_tool_text(
            {
                "project_id": str(project.id),
                "title": project.title,
                "language": project.language,
                "studio_url": f"{web_origin}/projects/{project.id}",
            }
        )

    if tool_name == "rookie_create_upload_url":
        raw_pid = str(arguments.get("project_id") or "").strip()
        filename = str(arguments.get("filename") or "").strip()
        content_type = str(arguments.get("content_type") or "application/octet-stream").strip()
        if not filename:
            return _mcp_tool_text("filename is required", is_error=True)
        try:
            project_id = UUID(raw_pid)
        except ValueError:
            return _mcp_tool_text("Invalid project_id UUID", is_error=True)
        project = await db.get(Project, project_id)
        if project is None or project.user_id != user_id:
            return _mcp_tool_text("Project not found", is_error=True)
        key = str(await get_upload_path(project_id, user_id, filename))
        upload_url = await presign_upload(key, content_type=content_type)
        if not upload_url:
            return _mcp_tool_text("Failed to generate presigned upload URL", is_error=True)
        return _mcp_tool_text(
            {
                "project_id": str(project_id),
                "key": key,
                "upload_url": upload_url,
                "content_type": content_type,
                "next_step": (
                    "Upload the file bytes with HTTP PUT to upload_url using the same Content-Type header, "
                    "then call rookie_register_uploaded_asset with this key."
                ),
            }
        )

    if tool_name == "rookie_register_uploaded_asset":
        raw_pid = str(arguments.get("project_id") or "").strip()
        key = str(arguments.get("key") or "").strip()
        raw_type = str(arguments.get("type") or "").strip().lower()
        title = str(arguments.get("title") or "").strip()[:255] or None
        try:
            project_id = UUID(raw_pid)
        except ValueError:
            return _mcp_tool_text("Invalid project_id UUID", is_error=True)
        try:
            asset_type = AssetType(raw_type)
        except ValueError:
            return _mcp_tool_text(f"Unsupported asset type: {raw_type}", is_error=True)
        if asset_type not in {AssetType.VIDEO, AssetType.AUDIO, AssetType.IMAGE, AssetType.SLIDES, AssetType.TRANSCRIPT}:
            return _mcp_tool_text(f"Unsupported upload asset type: {raw_type}", is_error=True)
        project = await db.get(Project, project_id)
        if project is None or project.user_id != user_id:
            return _mcp_tool_text("Project not found", is_error=True)
        expected_prefix = get_project_upload_dir(project_id, user_id)
        if not key.startswith(f"{expected_prefix}/"):
            return _mcp_tool_text("Invalid upload key for this project", is_error=True)
        if not await storage_exists(key):
            return _mcp_tool_text("Uploaded file not found in storage; PUT the file to upload_url first", is_error=True)
        asset = Asset(
            user_id=user_id,
            project_id=project_id,
            type=asset_type,
            file_url=key,
            title=title or key.rsplit("/", 1)[-1],
            processing_status=AssetStatus.PENDING,
            meta={},
        )
        db.add(asset)
        await db.commit()
        await db.refresh(asset)
        return _mcp_tool_text(
            {
                "asset_id": str(asset.id),
                "project_id": str(project_id),
                "type": asset.type.value if hasattr(asset.type, "value") else str(asset.type),
                "title": asset.title,
                "processing_status": asset.processing_status.value if hasattr(asset.processing_status, "value") else str(asset.processing_status),
                "studio_url": f"{web_origin}/projects/{project_id}",
            }
        )

    if tool_name == "rookie_list_assets":
        raw_pid = str(arguments.get("project_id") or "").strip()
        try:
            project_id = UUID(raw_pid)
        except ValueError:
            return _mcp_tool_text("Invalid project_id UUID", is_error=True)
        project = await db.get(Project, project_id)
        if project is None or project.user_id != user_id:
            return _mcp_tool_text("Project not found", is_error=True)
        assets = (
            await db.execute(
                select(Asset)
                .where(Asset.project_id == project_id)
                .order_by(Asset.created_at.desc())
                .limit(50)
            )
        ).scalars().all()
        return _mcp_tool_text(
            {
                "project_id": str(project_id),
                "assets": [
                    {
                        "asset_id": str(a.id),
                        "type": a.type.value if hasattr(a.type, "value") else str(a.type),
                        "title": a.title,
                        "processing_status": a.processing_status.value if hasattr(a.processing_status, "value") else str(a.processing_status),
                        "created_at": a.created_at.isoformat() if a.created_at else None,
                    }
                    for a in assets
                ],
            }
        )

    if tool_name == "rookie_list_outputs":
        raw_pid = str(arguments.get("project_id") or "").strip()
        try:
            project_id = UUID(raw_pid)
        except ValueError:
            return _mcp_tool_text("Invalid project_id UUID", is_error=True)
        project = await db.get(Project, project_id)
        if project is None or project.user_id != user_id:
            return _mcp_tool_text("Project not found", is_error=True)
        outputs = (
            await db.execute(
                select(Output)
                .where(Output.project_id == project_id)
                .order_by(Output.created_at.desc())
                .limit(30)
            )
        ).scalars().all()
        items = []
        for out in outputs:
            files = out.files if isinstance(out.files, dict) else {}
            video_key = files.get("video") or files.get("mp4")
            items.append(
                {
                    "output_id": str(out.id),
                    "type": out.type,
                    "status": out.status,
                    "render_status": out.render_status.value if out.render_status else None,
                    "video_url": public_url(video_key) if isinstance(video_key, str) and video_key else None,
                    "created_at": out.created_at.isoformat() if out.created_at else None,
                }
            )
        return _mcp_tool_text(
            {
                "project_id": str(project_id),
                "studio_url": f"{web_origin}/projects/{project_id}",
                "outputs": items,
            }
        )

    if tool_name == "rookie_send_instruction":
        raw_pid = str(arguments.get("project_id") or "").strip()
        message = str(arguments.get("message") or "").strip()
        if not message:
            return _mcp_tool_text("message is required", is_error=True)
        try:
            project_id = UUID(raw_pid)
        except ValueError:
            return _mcp_tool_text("Invalid project_id UUID", is_error=True)
        project = await db.get(Project, project_id)
        if project is None or project.user_id != user_id:
            return _mcp_tool_text("Project not found", is_error=True)
        raw_cid = arguments.get("conversation_id")
        conv_id: UUID | None = None
        if raw_cid:
            try:
                conv_id = UUID(str(raw_cid).strip())
            except ValueError:
                return _mcp_tool_text("Invalid conversation_id UUID", is_error=True)

        from app.chat.routes import _turn_envelope
        from app.chat.service import chat as run_chat_turn

        req = ChatRequest(
            project_id=project_id,
            conversation_id=conv_id,
            message=message,
        )
        opening = await run_chat_turn(db, user_id, req)
        envelope = await _turn_envelope(db, opening.conversation_id, opening.id)
        payload = envelope.model_dump(mode="json") if hasattr(envelope, "model_dump") else envelope
        if isinstance(payload, dict):
            payload["studio_url"] = f"{web_origin}/projects/{project_id}"
        return _mcp_tool_text(payload)

    return _mcp_tool_text(f"Unknown tool: {tool_name}", is_error=True)


@agent_gateway_router.post("/mcp")
async def mcp_endpoint(
    request: Request,
    db: DBDep,
    current_user: User = Depends(get_current_user_required),
):
    """Streamable HTTP JSON-RPC 2.0 MCP server authenticated via personal API key or JWT."""
    try:
        body = await request.json()
    except Exception:
        return _jsonrpc_error(None, -32700, "Parse error")

    if not isinstance(body, dict) or body.get("jsonrpc") != "2.0" or "method" not in body:
        return _jsonrpc_error(body.get("id") if isinstance(body, dict) else None, -32600, "Invalid Request")

    req_id = body.get("id")
    method = str(body.get("method") or "")
    params = body.get("params") if isinstance(body.get("params"), dict) else {}

    if method == "notifications/initialized":
        return Response(status_code=status.HTTP_202_ACCEPTED)
    if method == "ping":
        return _jsonrpc_result(req_id, {})
    if method == "initialize":
        return _jsonrpc_result(
            req_id,
            {
                "protocolVersion": _MCP_PROTOCOL_VERSION,
                "capabilities": {"tools": {}},
                "serverInfo": {"name": "rookie", "version": "0.1.0"},
            },
        )
    if method == "tools/list":
        return _jsonrpc_result(req_id, {"tools": _MCP_TOOLS})
    if method == "tools/call":
        tool_name = str(params.get("name") or "")
        arguments = params.get("arguments") if isinstance(params.get("arguments"), dict) else {}
        try:
            result = await _dispatch_mcp_tool(db, current_user, tool_name, arguments)
        except Exception as exc:
            logger.exception("mcp_tool_call_failed", tool=tool_name)
            result = _mcp_tool_text(f"Tool execution failed: {exc}", is_error=True)
        return _jsonrpc_result(req_id, result)

    return _jsonrpc_error(req_id, -32601, f"Method not found: {method}")
