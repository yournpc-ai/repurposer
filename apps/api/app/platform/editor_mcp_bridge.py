"""Thin zero-credit MCP bridge over Rookie's canonical editor and material tools.

Single source of truth:
- Dynamically exposes all zero-credit EDITOR_TOOLS (`rookie_<name>`) by routing
  directly into `app.chat.editor.execute_editor` through a lightweight stateless
  turn adapter (no cloud Chat turn row, no LLM calls, no credit charges).
- Exposes deterministic zero-credit material & quote tools (`rookie_capture_web`,
  `rookie_search_sfx_library`, `rookie_search_voices`, `rookie_probe_reference_video`,
  `rookie_quote_export`).
- Strictly excludes paid/queued media-generation & export tools so an MCP client
  can NEVER silently deduct Rookie credits.
"""

from __future__ import annotations

import json
import uuid
from typing import Any, Literal
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy import select

from app.agents.tool_loop import ToolObservation, compact_json_schema
from app.agents.tool_progress import bind_progress
from app.catalog.search import SoundArgs
from app.chat.editor import EDITOR_TOOLS, WRITE_TOOLS, execute_editor
from app.editing.replace_source import version_ref
from app.editing.store import PermissionDenied, get_video_version
from app.models.schemas import ProbeReferenceVideoArgs
from app.models.tables import Composition, CompositionVersion, Project
from app.providers import storage
from app.tools.research.capture import CaptureRequest

# Paid / queued / cloud-chat-bound / duplicated tools strictly excluded from silent MCP execution.
EXCLUDED_EDITOR_TOOLS: frozenset[str] = frozenset(
    {
        "export_video",
        "export_platform_variants",
        "generate_image",
        "generate_video",
        "generate_voice",
        "design_voice",
        "extract_subject",
        "generate_music",
        "insert_sfx",
        "instantiate_template",
        "search_stickers",  # Exposed as rookie_search_stickers in studio_mcp
    }
)

CAPTURE_WEB = "rookie_capture_web"
SEARCH_SFX_LIBRARY = "rookie_search_sfx_library"
SEARCH_VOICES = "rookie_search_voices"
PROBE_REFERENCE_VIDEO = "rookie_probe_reference_video"
QUOTE_EXPORT = "rookie_quote_export"


class SearchVoicesArgs(BaseModel):
    model_config = ConfigDict(extra="forbid")
    query: str | None = Field(default=None, max_length=160)
    language: str | None = Field(default=None, max_length=32)
    gender: Literal["male", "female"] | None = Field(default=None)
    pacing: Literal["slow", "measured", "moderate", "brisk"] | None = Field(default=None)
    limit: int = Field(default=12, ge=1, le=20)


class QuoteExportArgs(BaseModel):
    model_config = ConfigDict(extra="forbid")
    composition_id: UUID | None = None
    version_id: UUID | None = None


def _build_editor_catalog() -> tuple[list[dict[str, Any]], dict[str, type[BaseModel]], dict[str, str]]:
    tools: list[dict[str, Any]] = []
    inputs: dict[str, type[BaseModel]] = {}
    mcp_to_editor: dict[str, str] = {}

    for tool in EDITOR_TOOLS:
        if tool.name in EXCLUDED_EDITOR_TOOLS:
            continue
        mcp_name = f"rookie_{tool.name}"
        is_write = tool.name in WRITE_TOOLS
        schema = compact_json_schema(tool.params_model.model_json_schema())
        desc = (tool.description or "").strip()
        desc = f"{desc} Zero credits." if desc else f"Rookie editor tool `{tool.name}`. Zero credits."
        tools.append(
            {
                "name": mcp_name,
                "description": desc,
                "inputSchema": schema,
                "annotations": {
                    "readOnlyHint": not is_write,
                    "destructiveHint": tool.name == "remove_clip",
                },
            }
        )
        inputs[mcp_name] = tool.params_model
        mcp_to_editor[mcp_name] = tool.name

    extra_specs: list[tuple[str, str, type[BaseModel], dict[str, bool]]] = [
        (
            CAPTURE_WEB,
            "Capture a live webpage screenshot, DOM regions, or smooth scrolling video recording "
            "into this project's prepared media snapshots (Playwright 60fps capture). Zero credits.",
            CaptureRequest,
            {"readOnlyHint": False, "destructiveHint": False},
        ),
        (
            SEARCH_SFX_LIBRARY,
            "Search Rookie's curated sound effects catalog by query, category, mood, energy, or sync cue. "
            "Pass any returned engine_kind=\"sample\" Foley item's `id` to rookie_insert_audio(sfx_slug=...); "
            "`dsp_*` procedural synth recipes are synthesized via Chat `insert_sfx`. Zero credits.",
            SoundArgs,
            {"readOnlyHint": True, "destructiveHint": False},
        ),
        (
            SEARCH_VOICES,
            "Search Rookie's permanent voice library by language, tone, pacing, or query. "
            "Returns voice IDs and preview URLs. Zero credits.",
            SearchVoicesArgs,
            {"readOnlyHint": True, "destructiveHint": False},
        ),
        (
            PROBE_REFERENCE_VIDEO,
            "Analyze a prepared video snapshot in this project: extracts structured pacing, shot cuts, "
            "audio profile, ASR transcript, and key reference frames. Zero credits.",
            ProbeReferenceVideoArgs,
            {"readOnlyHint": True, "destructiveHint": False},
        ),
        (
            QUOTE_EXPORT,
            "Compute an exact credit quote and readiness check for exporting the current composition to MP4. "
            "NEVER charges credits or triggers rendering; share the quote and Studio URL so the user can confirm Export.",
            QuoteExportArgs,
            {"readOnlyHint": True, "destructiveHint": False},
        ),
    ]

    for name, desc, model, annotations in extra_specs:
        tools.append(
            {
                "name": name,
                "description": desc,
                "inputSchema": compact_json_schema(model.model_json_schema()),
                "annotations": annotations,
            }
        )
        inputs[name] = model

    return tools, inputs, mcp_to_editor


TOOLS, INPUTS, MCP_TO_EDITOR_NAME = _build_editor_catalog()


class _McpTurnAdapter:
    """Minimal stateless turn context for calling `execute_editor` from MCP without a Chat turn row."""

    _mcp_stateless = True

    def __init__(self, db: Any, project: Project, base_ref: dict[str, str] | None):
        self.db = db
        self.project = project
        self.user_id = project.user_id
        self.turn_id = None
        self.conversation_id = None
        self.text = ""
        self.working: dict[str, Any] = {}
        self.observed_videos: set[Any] = set()
        self._video_base_ref = dict(base_ref) if base_ref else None
        self._editor_labels: dict[str, tuple[str, str]] = {}
        self._editor_recent: dict[str, Any] = {}
        self._editor_output_pin: dict[str, Any] = {}
        self._editor_last_preview: dict[str, Any] | None = None
        self._inspected_version: str | None = None
        self._generated_in_response: dict[str, Any] = {}


async def _resolve_project_base_ref(db: Any, owner: UUID, project_id: UUID) -> dict[str, str] | None:
    comp = await db.scalar(
        select(Composition)
        .where(
            Composition.owner_id == owner,
            Composition.origin_project_id == project_id,
            Composition.current_version_id.is_not(None),
        )
        .order_by(Composition.created_at.desc())
        .limit(1)
    )
    if comp is None or comp.current_version_id is None:
        return None
    ver = await db.get(CompositionVersion, comp.current_version_id)
    if ver is None:
        return None
    return version_ref(ver)


def _observation_to_mcp(obs: ToolObservation, adapter: _McpTurnAdapter | None = None) -> tuple[dict[str, Any], list[dict[str, Any]]]:
    raw_text = (obs.text or "").strip()
    payload: dict[str, Any]
    if raw_text:
        try:
            parsed = json.loads(raw_text)
            payload = parsed if isinstance(parsed, dict) else {"result": parsed}
        except Exception:
            payload = {"message": raw_text}
    else:
        payload = {"ok": bool(obs.ok)}

    if not obs.ok:
        raise ValueError(obs.user_error or payload.get("message") or raw_text or "Editor operation failed")

    # Ensure Desktop's LocalMcpBridge always sees a normalized version_ref for Studio live hot-reload.
    if "version_ref" not in payload:
        if adapter is not None and adapter._video_base_ref:
            payload["version_ref"] = dict(adapter._video_base_ref)
        elif payload.get("composition_id") and payload.get("version_id") and payload.get("content_digest"):
            payload["version_ref"] = {
                "composition_id": str(payload["composition_id"]),
                "composition_version_id": str(payload["version_id"]),
                "content_digest": str(payload["content_digest"]),
            }

    images: list[dict[str, Any]] = []
    for item in getattr(obs, "images", ()) or ():
        data_url = getattr(item, "data_url", None) or ""
        mime = getattr(item, "mime", None) or "image/jpeg"
        if not mime.startswith("image/"):
            continue
        if data_url.startswith("data:") and ";base64," in data_url:
            b64 = data_url.split(";base64,", 1)[1]
            images.append({"type": "image", "mimeType": mime, "data": b64})
    return payload, images


async def _dispatch_quote_export(
    db: Any, owner: UUID, project: Project, args: QuoteExportArgs
) -> dict[str, Any]:
    from app.tools.video.export import export_quote, fixed_export_spec

    if args.version_id is not None:
        comp, version = await get_video_version(db, owner_id=owner, version_id=args.version_id)
    elif args.composition_id is not None:
        comp, version = await get_video_version(db, owner_id=owner, composition_id=args.composition_id)
    else:
        base = await _resolve_project_base_ref(db, owner, project.id)
        if base is None:
            raise ValueError("This project has no saved composition yet.")
        comp, version = await get_video_version(
            db, owner_id=owner, version_id=UUID(base["composition_version_id"])
        )

    if comp.origin_project_id != project.id:
        raise PermissionDenied("Composition does not belong to this project.")

    spec, missing = await fixed_export_spec(db, project, comp, version)
    ref = version_ref(version)
    if missing:
        return {
            "ready_to_export": False,
            "version_ref": ref,
            "missing_media": missing,
            "note": "Resolve the missing media items before exporting.",
        }
    estimate = await export_quote(db, spec)
    duration_seconds = round(spec["duration_frames"] * spec["fps"]["den"] / spec["fps"]["num"], 3)
    return {
        "ready_to_export": True,
        "version_ref": ref,
        "duration_seconds": duration_seconds,
        "credits_required": estimate.total[1],
        "note": (
            "Export has NOT started and 0 credits were charged. "
            "Ask the user to click Export in Rookie Studio to confirm and render the MP4."
        ),
    }


async def dispatch_editor_bridge(
    db: Any,
    owner: UUID,
    project_id: UUID,
    name: str,
    args: BaseModel,
) -> tuple[dict[str, Any], list[dict[str, Any]]]:
    project = await db.get(Project, project_id)
    if project is None or project.user_id != owner:
        raise PermissionDenied("Project unavailable")

    if name == QUOTE_EXPORT:
        assert isinstance(args, QuoteExportArgs)
        return await _dispatch_quote_export(db, owner, project, args), []

    if name == SEARCH_VOICES:
        from app.pipeline.voices import search_voices

        assert isinstance(args, SearchVoicesArgs)
        rows = await search_voices(
            db,
            owner_id=owner,
            query=args.query,
            language=args.language,
            gender=args.gender,
            pacing=args.pacing,
            limit=args.limit,
        )
        items = [
            {
                "voice_id": str(v.id),
                "name": v.name,
                "languages": list(v.languages or []),
                "tone_tags": list(v.tone_tags or []),
                "gender": v.gender,
                "age_band": v.age_band,
                "description": v.description,
                "preview_url": (
                    f"/api/v1/voices/{v.id}/audio"
                    if getattr(v, "scope", None) == "user"
                    else storage.public_url(voice_key)
                )
                if (voice_key := getattr(v, "preview_audio_key", None) or getattr(v, "reference_audio_key", None))
                else None,
            }
            for v in rows
        ]
        return {"voices": items}, []

    if name == SEARCH_SFX_LIBRARY:
        from app.chat.video_turn_seats import catalog_seat

        obs = await catalog_seat(project, "search_sfx_library", args)
        return _observation_to_mcp(obs)

    if name == CAPTURE_WEB:
        from app.chat.video_turn_seats import capture_web_seat

        obs = await capture_web_seat(project=project, args=args)
        return _observation_to_mcp(obs)

    if name == PROBE_REFERENCE_VIDEO:
        from app.chat.video_turn_seats import probe_reference_seat

        assert isinstance(args, ProbeReferenceVideoArgs)
        obs = await probe_reference_seat(db, project, args)
        return _observation_to_mcp(obs)

    editor_name = MCP_TO_EDITOR_NAME.get(name)
    if editor_name is None:
        raise ValueError(f"Unknown editor bridge tool: {name}")

    base_ref = await _resolve_project_base_ref(db, owner, project_id)
    adapter = _McpTurnAdapter(db, project, base_ref)
    call_id = f"mcp_{uuid.uuid4().hex[:16]}"
    with bind_progress(call_id, None):
        obs = await execute_editor(adapter, editor_name, args)
    return _observation_to_mcp(obs, adapter)
