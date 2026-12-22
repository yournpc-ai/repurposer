"""PostgreSQL ranking for the permanent music and voice libraries."""

from collections.abc import Sequence
from uuid import UUID

from sqlalchemy import String, case, cast, func, literal, or_, select

from app.models.tables import Music, Voice


async def search_audio(
    db,
    model,
    owner_id,
    *,
    query,
    style,
    limit,
    mood=None,
    tags=None,
    language=None,
    tone=None,
    bpm=None,
    energy=None,
    genre=None,
    pacing=None,
    instrumental_only=False,
    platform_catalog=False,
    voice_friendly: bool | None = None,
    texture_family: str | None = None,
    exclude_recent_ids: Sequence[UUID] = (),
    queries=(),
    categories=(),
    ids=(),
):
    music = model is Music
    owner = model.generated_by_user_id if music else model.owner_id
    public = (
        or_(Music.scope == "platform", Music.is_public.is_(True))
        if music
        else model.scope == "platform"
    )
    stmt = select(model).where(
        model.status.in_(("curated", "ready")),
        or_(public, owner == owner_id) if owner_id else public,
    )
    if ids:
        if music:
            stmt = stmt.where(Music.id.in_(ids))
        else:
            stmt = stmt.where(or_(cast(Voice.id, String).in_(ids), Voice.provider_voice_id.in_(ids)))
    if categories:
        category = Music.meta["category"].astext if music else Voice.source_kind
        stmt = stmt.where(category.in_(categories))
    if platform_catalog:
        stmt = stmt.where(Music.scope == "platform", Music.is_public.is_(True), Music.status == "curated")
    for field, value in (("energy", energy), ("genre", genre), ("bpm", bpm), ("pacing", pacing)):
        if value is not None:
            stmt = stmt.where(getattr(model, field) == value)
    if instrumental_only:
        stmt = stmt.where(Music.instrumental.is_(True))
    if music and texture_family:
        stmt = stmt.where(Music.meta["texture_family"].astext == texture_family)
    if language:
        # Match both language codes and their region-specific variants.
        langs = func.jsonb_array_elements_text(Voice.languages).table_valued("value").alias("lang")
        stmt = stmt.where(
            select(1)
            .select_from(langs)
            .where(langs.c.value.istartswith(language, autoescape=True))
            .exists()
        )
    doc = model.search_text
    # Break the Matthew Effect monopoly on music: never boost by historical use_count.
    if music:
        if not (query or mood or tags or style or genre or energy or bpm or texture_family or voice_friendly is not None):
            score = case((Music.scope == "platform", 1.0), else_=0.0)
        else:
            score = literal(0.0)
    else:
        score = 0.3 * func.ln(1 + model.use_count)
    if music and voice_friendly is True:
        vf_text = Music.meta["voice_friendly"].astext
        stmt = stmt.where(or_(vf_text == "true", vf_text.is_(None)))
        score += case((vf_text == "true", 3.0), else_=0.0)
    elif music and voice_friendly is False:
        stmt = stmt.where(Music.meta["voice_friendly"].astext == "false")
    fields = model.tags if music else model.tone_tags
    for needle, column in ((style, model.compatible_styles), (tone, fields)):
        if needle:
            hit = column.contains([needle.lower()])
            stmt = stmt.where(or_(hit, doc.icontains(needle, autoescape=True)))
            score += case((hit, 4.0), else_=2.0)
    if mood:
        hit = Music.mood.ilike(mood)
        stmt = stmt.where(or_(hit, doc.icontains(mood, autoescape=True)))
        score += case((hit, 5.0), else_=3.0)
    if tags:
        terms = [doc.icontains(t, autoescape=True) for t in tags if t.strip()]
        if terms:
            stmt = stmt.where(or_(*terms))
            score += sum(case((hit, 4.0), else_=0.0) for hit in terms)
    matches = []
    seen_tokens: set[str] = set()
    for phrase in dict.fromkeys([query, *queries]):
        if phrase and phrase.strip():
            terms = [doc.icontains(t, autoescape=True) for t in phrase.split()]
            matches.extend([doc.op("%")(phrase), *terms])
            score += 2.5 * func.similarity(doc, phrase) + sum(case((hit, 3.0), else_=0.0) for hit in terms)
            if music:
                for token in phrase.split():
                    tok = token.strip().lower()
                    if len(tok) >= 2:
                        seen_tokens.add(tok)
    if matches:
        stmt = stmt.where(or_(*matches))
    if music and seen_tokens:
        avoid_text = cast(Music.avoid, String)
        for tok in seen_tokens:
            score -= case((avoid_text.icontains(tok, autoescape=True), 5.0), else_=0.0)
    if music and exclude_recent_ids:
        explicit_ids = {str(x) for x in (ids or ())}
        excluded_uuids: list[UUID] = []
        for rid in exclude_recent_ids:
            if str(rid) in explicit_ids:
                continue
            try:
                excluded_uuids.append(rid if isinstance(rid, UUID) else UUID(str(rid)))
            except (TypeError, ValueError):
                continue
        if excluded_uuids:
            score -= case((Music.id.in_(excluded_uuids), 2.5), else_=0.0)
    rows = await db.scalars(
        stmt.order_by(score.desc(), model.is_favorite.desc(), model.id.asc()).limit(
            max(1, min(100, limit))
        )
    )
    return list(rows)
