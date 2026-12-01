"""Owner-scoped Skill slot-preview & pinned static font routes (/api/v1/skills)."""

from __future__ import annotations

import base64
import hashlib
import re
from typing import Any, Literal
from uuid import NAMESPACE_URL, UUID, uuid5

import httpx
from fastapi import APIRouter, Depends, HTTPException, Query, Request, Response, status
from fastapi.responses import FileResponse
from pydantic import BaseModel, ConfigDict, Field

from app.config import settings
from app.dependencies import DBDep, get_current_user_required
from app.editing.catalog import build_sound_spec, sound_spec_digest
from app.editing.styles import StylePresetId
from app.editing.timing import SOURCE_TIMEBASE, seconds_to_ticks
from app.models.tables import User, UserSkill
from app.skills.blueprint import (
    BLUEPRINT_CAPABILITY,
    SkillBlueprintV1,
    load_blueprint_from_skill_version,
)
from app.skills.slot_preview import (
    ALLOWED_FONT_FILENAMES,
    FONTS_DIR,
    SlotManifestItem,
    build_slot_preview_video_spec,
    format_slot_checklist,
)
from app.skills.store import SkillNotFoundError, get_published_blueprint_version, get_skill_version
from app.skills.templatize import (
    COMPOSITION_TEMPLATE_CAPABILITY, load_composition_template, resolve_template_media, run_templatize,
)

skills_router = APIRouter()

_HEX_COLOR_RE = re.compile(r"^#[0-9a-fA-F]{6}$")


class SlotPreviewResponse(BaseModel):
    model_config = ConfigDict(extra="forbid")

    skill_version_id: UUID
    name: str
    duration_s: float
    style_preset: StylePresetId | None
    locale: Literal["zh", "en"]
    video_spec: dict[str, Any]
    slots: list[SlotManifestItem]
    copyable_checklist: str


class SlotPreviewExportRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    style_preset: StylePresetId | None = None
    accent_color: str | None = Field(default=None, pattern=r"^#[0-9a-fA-F]{6}$")
    locale: Literal["zh", "en"] = "zh"
    include_sfx: bool = True


def _font_media_type(filename: str) -> str:
    return "font/ttf" if filename.lower().endswith(".ttf") else "font/otf"


@skills_router.get("/fonts/{filename}")
async def get_pinned_font(filename: str) -> FileResponse:
    """Serve strictly allowlisted pinned font files for browser Remotion Player."""
    if filename not in ALLOWED_FONT_FILENAMES:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Font not found")
    path = (FONTS_DIR / filename).resolve()
    if path.parent != FONTS_DIR.resolve() or not path.is_file():
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Font not found")
    return FileResponse(
        path=path,
        media_type=_font_media_type(filename),
        headers={
            "Cache-Control": "public, max-age=31536000, immutable",
            "Access-Control-Allow-Origin": "*",
        },
    )


async def _load_blueprint(
    db: DBDep, *, owner_id: UUID, skill_version_id: UUID, allow_showcase: bool = False
) -> tuple[str, SkillBlueprintV1 | tuple[dict, dict]]:
    try:
        try:
            version = await get_skill_version(db, owner_id=owner_id, skill_version_id=skill_version_id)
        except SkillNotFoundError:
            if not allow_showcase:
                raise
            version = await get_published_blueprint_version(db, skill_version_id)
    except SkillNotFoundError as exc:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Skill version not found.",
        ) from exc

    supported = (version.capability_report or {}).get("supported") or []
    skill = await db.get(UserSkill, version.skill_id)
    try:
        if COMPOSITION_TEMPLATE_CAPABILITY in supported:
            return skill.name, load_composition_template(version)
        if BLUEPRINT_CAPABILITY in supported:
            return skill.name, load_blueprint_from_skill_version(version)
    except ValueError as exc:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, detail=str(exc)) from exc
    raise HTTPException(status.HTTP_400_BAD_REQUEST, detail="This Skill version cannot generate a slot preview.")


def _effective_preset_id(
    bp: SkillBlueprintV1, style_preset: StylePresetId | None
) -> StylePresetId:
    if style_preset is not None:
        return style_preset
    if bp.style is not None:
        return bp.style.preset_id
    return "institutional_dark"


@skills_router.get(
    "/{skill_version_id}/slot-preview",
    response_model=SlotPreviewResponse,
)
async def get_slot_preview(
    skill_version_id: UUID,
    style_preset: StylePresetId | None = Query(default=None),
    accent_color: str | None = Query(default=None),
    locale: Literal["zh", "en"] = Query(default="zh"),
    db: DBDep = None,
    current_user: User = Depends(get_current_user_required),
) -> SlotPreviewResponse:
    """Deterministically compile a numbered [01]..[N] slot preview VideoSpec."""
    clean_accent: str | None = None
    if accent_color is not None and accent_color.strip():
        clean_accent = accent_color.strip()
        if not _HEX_COLOR_RE.fullmatch(clean_accent):
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="accent_color must be a 6-digit hex color like #14B8A6.",
            )

    name, bp = await _load_blueprint(
        db, owner_id=current_user.id, skill_version_id=skill_version_id, allow_showcase=True
    )
    if isinstance(bp, SkillBlueprintV1):
        spec, slots, _, duration_s = build_slot_preview_video_spec(
            bp, skill_version_id=skill_version_id, style_preset=style_preset, accent_color=clean_accent,
            locale=locale, font_url_prefix="/api/v1/skills/fonts", inline_placeholders=True,
        )
        preset = _effective_preset_id(bp, style_preset)
    else:
        package, demo = bp
        spec = resolve_template_media(demo, package["assets"])
        duration_s = spec["duration_frames"] * spec["fps"]["den"] / spec["fps"]["num"]
        preset = spec["style"]["preset_id"] if "style" in spec else None
        objects = {c["clip_id"]: c["object"] for t in spec["tracks"] for c in t["clips"]}
        for cid, obj in tuple(objects.items()):
            if ":cue:" in cid:
                objects.setdefault(cid.rsplit(":cue:", 1)[0], obj)
        scenes = {scene["scene_id"]: index for index, scene in enumerate(package["edit_timing"]["scenes"])}
        slots = []
        for item in package["slots"]:
            obj = objects[item["clip_id"]]
            group = item["scene_id"] or item["clip_id"]
            slots.append(SlotManifestItem(
                **{k: item[k] for k in ("slot_number", "code", "kind", "label_zh", "label_en", "aspect_ratio", "example_value")},
                act_index=scenes.setdefault(group, len(scenes)), act_id=group,
                block_id=obj.get("block_id", obj["kind"]), slot_key=item["slot_path"],
            ))
    checklist = format_slot_checklist(slots, locale=locale, template_name=name)
    return SlotPreviewResponse(
        skill_version_id=skill_version_id,
        name=name,
        duration_s=duration_s,
        style_preset=preset,
        locale=locale,
        video_spec=spec,
        slots=slots,
        copyable_checklist=checklist,
    )


async def _synthesize_blueprint_sfx_inline(
    bp: SkillBlueprintV1,
    *,
    render_root: str,
) -> dict[str, tuple[UUID, str, int, str]]:
    """Synthesize unique blueprint SFX cues via apps/render into data:audio/wav URLs."""
    if not bp.sfx_cues:
        return {}
    endpoint = f"{render_root}/synthesize-sfx"
    cache: dict[str, tuple[UUID, str, int, str]] = {}
    out: dict[str, tuple[UUID, str, int, str]] = {}
    try:
        async with httpx.AsyncClient(timeout=30.0, trust_env=False) as client:
            for cue in bp.sfx_cues:
                sound_spec = build_sound_spec(
                    cue.recipe_id, params=cue.params, seed=cue.seed,
                    tune=cue.tune.model_dump(exclude_none=True) if cue.tune else None,
                )
                spec_hash = sound_spec_digest(sound_spec)
                if spec_hash not in cache:
                    resp = await client.post(
                        endpoint,
                        json={
                            "recipe_id": sound_spec["recipe_id"],
                            "params": sound_spec["params"],
                            "tune": sound_spec["tune"],
                            "seed": sound_spec["seed"],
                        },
                    )
                    if resp.status_code != 200:
                        raise HTTPException(
                            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
                            detail=f"Render SFX synthesis unavailable (status {resp.status_code}).",
                        )
                    payload = resp.json()
                    wav_b64 = payload["wav_base64"]
                    wav_bytes = base64.b64decode(wav_b64)
                    wav_digest = hashlib.sha256(wav_bytes).hexdigest()
                    dur_ms = float((payload.get("acoustics") or {}).get("duration_ms") or 350.0)
                    dur_ticks = max(1, seconds_to_ticks(dur_ms / 1000.0, SOURCE_TIMEBASE))
                    snap_id = uuid5(NAMESPACE_URL, f"slot-sfx-v2:{spec_hash}:{wav_digest}")
                    data_url = f"data:audio/wav;base64,{wav_b64}"
                    cache[spec_hash] = (snap_id, wav_digest, dur_ticks, data_url)
                out[cue.cue_id] = cache[spec_hash]
    except HTTPException:
        raise
    except Exception as exc:  # noqa: BLE001
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail=f"Render service is unavailable for SFX synthesis: {type(exc).__name__}",
        ) from exc
    return out


@skills_router.post("/{skill_version_id}/slot-preview/export")
async def export_slot_preview_mp4(
    skill_version_id: UUID,
    body: SlotPreviewExportRequest,
    request: Request,
    db: DBDep = None,
    current_user: User = Depends(get_current_user_required),
) -> Response:
    """Render and return a 1080p MP4 numbered slot promo via the render service."""
    name, bp = await _load_blueprint(
        db, owner_id=current_user.id, skill_version_id=skill_version_id
    )
    render_root = settings.render_url.removesuffix("/render").rstrip("/")

    if isinstance(bp, SkillBlueprintV1):
        sfx_snapshots: dict[str, tuple[UUID, str, int, str]] | None = None
        if body.include_sfx and bp.sfx_cues:
            sfx_snapshots = await _synthesize_blueprint_sfx_inline(
                bp, render_root=render_root
            )

        api_base = str(request.base_url).rstrip("/")
        spec, _, _, _ = build_slot_preview_video_spec(
            bp,
            skill_version_id=skill_version_id,
            style_preset=body.style_preset,
            accent_color=body.accent_color,
            locale=body.locale,
            font_url_prefix=f"{api_base}/api/v1/skills/fonts",
            inline_placeholders=True,
            sfx_snapshots=sfx_snapshots,
        )
        preset_id = _effective_preset_id(bp, body.style_preset)
    else:
        package, demo = bp
        spec = resolve_template_media(demo, package["assets"])
        preset_id = "composition"

    endpoint = f"{render_root}/render-mp4"
    try:
        async with httpx.AsyncClient(
            timeout=max(120.0, float(settings.render_timeout_seconds)),
            trust_env=False,
        ) as client:
            resp = await client.post(endpoint, json={"spec": spec})
    except Exception as exc:  # noqa: BLE001
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail=f"Video render service is currently unavailable: {type(exc).__name__}",
        ) from exc

    if resp.status_code != 200:
        detail = "Video render service failed to export slot preview."
        try:
            err_body = resp.json()
            if isinstance(err_body, dict) and err_body.get("error"):
                detail = str(err_body["error"])
        except Exception:  # noqa: BLE001
            pass
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail=detail,
        )

    safe_slug = re.sub(r"[^a-zA-Z0-9_-]+", "-", name).strip("-") or "template"
    filename = f"{safe_slug}-{preset_id}-{body.locale}-slot-promo.mp4"
    return Response(
        content=resp.content,
        media_type="video/mp4",
        headers={
            "Content-Disposition": f'attachment; filename="{filename}"',
            "Cache-Control": "no-store",
        },
    )


class TemplatizeRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    composition_version_id: UUID
    publish_ready_check: bool = True
    save: bool = False


@skills_router.post("/templatize")
async def templatize_version(body: TemplatizeRequest, db: DBDep,
                             current_user: User = Depends(get_current_user_required)):
    result, _ = await run_templatize(db, owner_id=current_user.id, **body.model_dump())
    return result
