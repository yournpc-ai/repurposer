"""Authenticated studio catalog outlines and bundled open-source font files."""

from pathlib import Path

from fastapi import APIRouter, Depends, HTTPException, Query, Response
from fastapi.responses import FileResponse

from app.catalog.search import SearchArgs, SoundArgs, search_catalog
from app.catalog.showcase import list_showcase_demos, published_showcase_demo, serialize_showcase_demo
from app.catalog.sync import ensure_builtin_catalog
from app.config import settings
from app.providers.llm.base import ChatModel
from app.dependencies import DBDep, get_current_user_required
from app.editing.fonts import TOP_FONTS_CATALOG, font_file_for_id
from app.models.tables import User

router = APIRouter()
_FONTS_DIR = Path(__file__).resolve().parents[2] / "assets" / "fonts"


def outline_endpoint(kind):
    async def outlines(
        db: DBDep,
        filters: SearchArgs = Depends(SoundArgs if kind == "sfx" else SearchArgs),
        offset: int = Query(default=0, ge=0),
        user: User = Depends(get_current_user_required),
    ):
        await ensure_builtin_catalog(db)
        return await search_catalog(db, user.id, kind, filters, offset=offset, gallery=True)

    return outlines


for path, kind in (("text-presets", "text_preset"), ("color-grades", "color_grade"), ("sfx", "sfx")):
    router.add_api_route(
        "/" + path, outline_endpoint(kind), methods=["GET"], name="catalog_" + kind
    )


@router.get("/transitions")
async def list_transitions(
    filters: SearchArgs = Depends(SearchArgs),
    offset: int = Query(default=0, ge=0),
    user: User = Depends(get_current_user_required),
):
    """Return the curated 13 Golden Transitions (Final Cut Pro / Montage 80/20 library)."""
    del user
    from app.editing.transitions import search_transition_catalog

    return search_transition_catalog(
        query=filters.query,
        queries=filters.queries,
        category=filters.category,
        categories=filters.categories,
        mood=filters.mood,
        energy=filters.energy,
        ids=filters.ids,
        limit=max(filters.limit, 20),
        offset=offset,
        gallery=True,
    )


@router.get("/motions")
async def list_motions(
    filters: SearchArgs = Depends(SearchArgs),
    offset: int = Query(default=0, ge=0),
    user: User = Depends(get_current_user_required),
):
    """Return the curated Golden Motion & Speed Ramp Presets (compiled into standard editable keyframes/mask/curves)."""
    del user
    from app.editing.motion_presets import search_motion_preset_catalog

    return search_motion_preset_catalog(
        query=filters.query,
        queries=filters.queries,
        category=filters.category,
        categories=filters.categories,
        mood=filters.mood,
        energy=filters.energy,
        ids=filters.ids,
        limit=max(filters.limit, 20),
        offset=offset,
        gallery=True,
    )


@router.get("/fonts")
async def list_fonts(user: User = Depends(get_current_user_required)):
    """Return the curated Top 10 independent open-source fonts."""
    del user
    return {
        "items": [
            {**entry, "file_url": f"/api/v1/catalog/fonts/{entry['id']}/file"}
            for entry in TOP_FONTS_CATALOG
        ]
    }


@router.get("/fonts/{font_id}/file")
async def get_font_file(font_id: str):
    """Serve a bundled open-source font binary with immutable caching."""
    try:
        filename, media_type = font_file_for_id(font_id)
    except KeyError as exc:
        raise HTTPException(status_code=404, detail="Font not found") from exc
    font_path = _FONTS_DIR / filename
    if not font_path.is_file():
        raise HTTPException(status_code=404, detail="Font binary missing")
    return FileResponse(
        font_path,
        media_type=media_type,
        headers={"Cache-Control": "public, max-age=31536000, immutable"},
    )


@router.get("/composer-models")
async def composer_models(db: DBDep):
    from app.platform.billing import credits_at_ratio
    from app.platform.configs import get_config
    from app.providers.llm.minimax import price_tokens
    from app.pipeline.music import USER_MODEL
    from app.providers.voice import tts_model

    models: tuple[ChatModel, ...] = ("MiniMax-M4", "DeepSeek-Flash")
    enabled = settings.llm_provider == "minimax"
    default_model = (
        settings.minimax_model if settings.minimax_model in models else "DeepSeek-Flash"
    )
    usd_per_million = (
        {model: price_tokens(0, 1_000_000, model=model) for model in models} if enabled else {}
    )
    ratio = await get_config(db, "credits.per_cost_usd") if enabled else 0
    multiplier = float(await get_config(db, "credits.chat_token_multiplier")) if enabled else 0.0
    credits_per_million = (
        {
            model: (credits_at_ratio(usd * multiplier, ratio) if multiplier > 0 else 0)
            for model, usd in usd_per_million.items()
        }
        if enabled
        else {}
    )
    return {
        "models": models if enabled else [],
        "default_model": default_model if enabled else None,
        "output_usd_per_million": usd_per_million,
        "output_credits_per_million": credits_per_million,
        "media": {"music": USER_MODEL, "video": settings.minimax_video_model,
                 "voice": tts_model(), "image": "image-01"},
    }


@router.get("/showcase-demos")
async def get_showcase_demos(db: DBDep, response: Response):
    """Return published Home showcase demos ordered by DB sort_order."""
    response.headers["Cache-Control"] = "no-cache"
    return {"items": await list_showcase_demos(db)}


@router.get("/showcase-demos/{slug}")
async def showcase_demo(slug: str, db: DBDep, response: Response):
    row = await published_showcase_demo(db, slug)
    if row is None:
        raise HTTPException(404, "Showcase video not found")
    response.headers["Cache-Control"] = "no-cache"
    return serialize_showcase_demo(row)
