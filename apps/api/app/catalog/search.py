"""Visibility, ranking and bounded projections shared by the gallery and editor."""

import re
from typing import Annotated, Literal
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy import case, func, or_, select

from app.catalog import Energy
from app.editing.catalog import SOUND_ACOUSTICS, TUNE_SCHEMA
from app.models.tables import SoundEffect, VisualPreset


class CatalogFilters(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)
    queries: list[Annotated[str, Field(min_length=1, max_length=160)]] = Field(default=[], max_length=16)
    categories: list[Annotated[str, Field(min_length=1, max_length=64)]] = Field(default=[], max_length=16)
    ids: list[Annotated[str, Field(min_length=1, max_length=120)]] = Field(default=[], max_length=20)


class SearchArgs(CatalogFilters):
    query: str | None = Field(default=None, max_length=160)
    category: str | None = Field(default=None, max_length=48)
    mood: str | None = Field(default=None, max_length=64)
    energy: Energy | None = None
    limit: int = Field(default=10, ge=1, le=20)


class SoundArgs(SearchArgs):
    domain: Literal["interface", "video"] | None = None
    sync_cue: Literal["onset", "energy_peak", "end_peak"] | None = None
    max_duration_ms: int | None = Field(default=None, gt=0)


TOOLS = {
    "search_text_presets": ("text_preset", SearchArgs),
    "search_color_grades": ("color_grade", SearchArgs),
    "search_transitions": ("transition", SearchArgs),
    "search_motion_presets": ("motion_preset", SearchArgs),
    "search_sfx_library": ("sfx", SoundArgs),
}


def visible(model, owner_id: UUID):
    return model.status.in_(("curated", "ready")) & (
        (model.scope == "platform") | (model.owner_id == owner_id)
    )


def _projection(kind, owner_id):
    sound = kind == "sfx"
    model = SoundEffect if sound else VisualPreset
    key = model.slug if sound else model.preset_id
    cols = [
        key.label("id"),
        model.category,
        model.name,
        model.moods,
        model.energy,
        model.summary,
        model.use_for,
        model.avoid,
    ]
    cols += [model.domain, model.duration_ms, model.peak_offset_ms, model.sync_cue] if sound else [model.slot_summary]
    stmt = select(*cols).where(visible(model, owner_id))
    if not sound:
        stmt = stmt.where(model.asset_kind == kind)
    return model, key, stmt


async def search_catalog(db, owner_id, kind, args, *, offset=0, gallery=False):
    if kind == "transition":
        from app.editing.transitions import search_transition_catalog

        return search_transition_catalog(
            query=args.query,
            queries=args.queries,
            category=args.category,
            categories=args.categories,
            mood=args.mood,
            energy=args.energy,
            ids=args.ids,
            limit=args.limit,
            offset=offset,
            gallery=gallery,
        )
    if kind == "motion_preset":
        from app.editing.motion_presets import search_motion_preset_catalog

        return search_motion_preset_catalog(
            query=args.query,
            queries=args.queries,
            category=args.category,
            categories=args.categories,
            mood=args.mood,
            energy=args.energy,
            ids=args.ids,
            limit=args.limit,
            offset=offset,
            gallery=gallery,
        )
    model, key, stmt = _projection(kind, owner_id)
    categories = [*args.categories, *([args.category] if args.category else [])]
    if categories:
        stmt = stmt.where(model.category.in_(categories))
    if args.ids:
        stmt = stmt.where(key.in_(args.ids))
    for field in ("energy", "sync_cue", "domain"):
        if value := getattr(args, field, None):
            stmt = stmt.where(getattr(model, field) == value)
    if isinstance(args, SoundArgs) and args.max_duration_ms:
        stmt = stmt.where(model.duration_ms <= args.max_duration_ms)
    score = 0.3 * func.ln(1 + model.use_count)
    if args.mood:
        match = or_(model.moods.contains([args.mood]), model.tags.contains([args.mood]))
        stmt = stmt.where(match)
        score += case((match, 4.0), else_=0.0)
    tokens = list(dict.fromkeys(re.findall(r"\w+", " ".join([args.query or "", *args.queries]).lower())))
    if tokens:
        text = model.search_text
        matches = []
        for token in tokens:
            literal = text.icontains(token, autoescape=True)
            exact = or_(model.tags.contains([token]), model.moods.contains([token]))
            hit = or_(literal, exact)
            matches.append(hit)
            score += (case((hit, 3.0), else_=0.0) + case((literal, 2.0), else_=0.0)
                      + case((exact, 4.0), else_=0.0) + 2.5 * func.similarity(text, token))
        if len(tokens) == 1:
            matches.extend([text.op("%")(tokens[0]), text.op("%>")(tokens[0])])
        stmt = stmt.where(or_(*matches))
    if gallery and kind == "sfx":
        stmt = stmt.add_columns(model.name_zh, model.engine_kind, model.recipe_id, model.storage_key, model.waveform_peaks)
    elif gallery:
        stmt = stmt.add_columns(model.name_zh)
    elif kind == "sfx":
        stmt = stmt.add_columns(model.engine_kind, model.mix_hint, model.lufs, model.recipe_id,
                                model.recipe_version, model.params_schema, model.storage_key)
    else:
        stmt = stmt.add_columns(model.props_schema, model.example_props, model.director_notes, model.recommended_sfx)
    rows = await db.execute(
        stmt.order_by(score.desc(), model.id.asc()).offset(offset).limit(max(args.limit, len(args.ids)))
    )
    items = [dict(row) for row in rows.mappings()]
    if not items:
        return {"items": [], "hint": "请放宽关键词或移除筛选条件。"}
    if args.ids:
        by_id = {item["id"]: item for item in items}
        items = [by_id[key] for key in dict.fromkeys(args.ids) if key in by_id]
    if kind == "sfx":
        from app.providers import storage

        for item in items:
            key = item.pop("storage_key")
            if gallery:
                item["audio_url"] = storage.public_url(key) if key else None
                if item["engine_kind"] == "dsp_recipe":
                    item["waveform_peaks"] = SOUND_ACOUSTICS.get(item["recipe_id"], {}).get("waveform_peaks", [])
            elif item["engine_kind"] == "sample":
                item["storage_ready"] = bool(key and await storage.exists(key))
                for field in ("recipe_id", "recipe_version", "params_schema"):
                    item.pop(field)
            else:
                item.update(tune_schema=TUNE_SCHEMA, base_duration_ms=item["duration_ms"])
    return {"items": items}
