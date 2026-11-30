"""Authenticated studio catalog outlines and bundled open-source font files."""

from pathlib import Path

from fastapi import APIRouter, Depends, HTTPException, Query, Response
from fastapi.responses import FileResponse

from app.catalog.search import SearchArgs, SoundArgs, search_catalog
from app.catalog.showcase import list_showcase_demos
from app.catalog.sync import ensure_builtin_catalog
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


for path, kind in (("blocks", "block"), ("text-presets", "text_preset"), ("color-grades", "color_grade"), ("sfx", "sfx")):
    router.add_api_route(
        "/" + path, outline_endpoint(kind), methods=["GET"], name="catalog_" + kind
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


@router.get("/showcase-demos")
async def get_showcase_demos(db: DBDep, response: Response):
    """Return published Home showcase demos ordered by DB sort_order."""
    response.headers["Cache-Control"] = "no-cache"
    return {"items": await list_showcase_demos(db)}
