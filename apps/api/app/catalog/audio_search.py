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
    query: str | None = None,
    limit: int = 12,
    language: str | None = None,
    gender: str | None = None,
    pacing: str | None = None,
    tone: str | None = None,
    mood: str | None = None,
    tags: Sequence[str] | None = None,
    genre: str | None = None,
    energy: str | None = None,
    bpm_min: int | None = None,
    bpm_max: int | None = None,
    instrumental_only: bool = False,
    platform_catalog: bool = False,
    voice_friendly: bool | None = None,
    texture_family: str | None = None,
    exclude_recent_ids: Sequence[UUID] = (),
    ids: Sequence[UUID | str] = (),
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
            id_strings = [str(item) for item in ids]
            stmt = stmt.where(or_(cast(Voice.id, String).in_(id_strings), Voice.provider_voice_id.in_(id_strings)))
    if platform_catalog:
        stmt = stmt.where(Music.scope == "platform", Music.is_public.is_(True), Music.status == "curated")
    if music:
        for field, value in (("energy", energy), ("genre", genre)):
            if value is not None:
                stmt = stmt.where(getattr(Music, field) == value)
        if bpm_min is not None:
            stmt = stmt.where(Music.bpm.is_not(None), Music.bpm >= bpm_min)
        if bpm_max is not None:
            stmt = stmt.where(Music.bpm.is_not(None), Music.bpm <= bpm_max)
        if instrumental_only:
            stmt = stmt.where(Music.instrumental.is_(True))
        if texture_family:
            stmt = stmt.where(Music.meta["texture_family"].astext == texture_family)
    else:
        if gender:
            stmt = stmt.where(Voice.gender == gender)
        if pacing:
            stmt = stmt.where(Voice.pacing == pacing)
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
    # Zero use_count Matthew Effect on both libraries; prioritize the user's own saved voiceprints.
    if music:
        has_filters = any((
            query, mood, tags, genre, energy, bpm_min is not None, bpm_max is not None,
            texture_family, voice_friendly is not None,
        ))
        score = literal(0.0) if has_filters else case((Music.scope == "platform", 1.0), else_=0.0)
    else:
        score = case((Voice.scope == "user", 3.0), else_=0.0)

    if music and voice_friendly is True:
        vf_text = Music.meta["voice_friendly"].astext
        stmt = stmt.where(or_(vf_text == "true", vf_text.is_(None)))
        score += case((vf_text == "true", 3.0), else_=0.0)
    elif music and voice_friendly is False:
        stmt = stmt.where(Music.meta["voice_friendly"].astext == "false")

    if tone and not music:
        hit = Voice.tone_tags.contains([tone.lower()])
        stmt = stmt.where(or_(hit, doc.icontains(tone, autoescape=True)))
        score += case((hit, 4.0), else_=2.0)

    if music and mood:
        hit = Music.mood.ilike(mood)
        stmt = stmt.where(or_(hit, doc.icontains(mood, autoescape=True)))
        score += case((hit, 5.0), else_=3.0)

    if music and tags:
        terms = [doc.icontains(t, autoescape=True) for t in tags if t.strip()]
        if terms:
            stmt = stmt.where(or_(*terms))
            score += sum(case((hit, 4.0), else_=0.0) for hit in terms)

    seen_tokens: set[str] = set()
    if query and query.strip():
        phrase = query.strip()
        terms = [doc.icontains(t, autoescape=True) for t in phrase.split()]
        stmt = stmt.where(or_(doc.op("%")(phrase), *terms))
        score += 2.5 * func.similarity(doc, phrase) + sum(case((hit, 3.0), else_=0.0) for hit in terms)
        if music:
            for token in phrase.split():
                tok = token.strip().lower()
                if len(tok) >= 2:
                    seen_tokens.add(tok)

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
