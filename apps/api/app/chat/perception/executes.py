"""The perception family's read implementations (ADR-077 判词②, T2b).

只读纪律: this module holds ZERO write functions — every execute below only
reads (a SELECT, or the web pair's read-only fetch) and renders compact
model-facing text (the observation). The editor's writes use its native tools.

Every execute is tenant-scoped to the turn's project (the same ownership
check as the edit verbs' doors — a client-pinned id resolves only inside its
own project) and answers a MISS honestly (an empty observation the model
adapts to), never raises on content. Infrastructure failures (the DB
itself) propagate — the turn's honest terminal failure, never a fabricated
read (静默降级禁令).

Output budget: observations are model context, not user copy — each is
capped (see the per-tool caps) so a read never floods the loop.
"""


from uuid import UUID

from sqlalchemy.ext.asyncio import AsyncSession
from pydantic import BaseModel, Field

from app.catalog.search import CatalogFilters
from app.models.schemas import (
    GetVideoVersionParams,
    MaterialUnderstanding,
)
from app.models.tables import (
    Asset,
    Project,
)
from app.tools.research.web import FETCH_TEXT_CAP, fetch_text, web_search
from app.tools.world import page_reading_for_url, write_page_reading


# ---- params models (package-local, like tools/<pkg>/params.py) --------------
#
# Default pydantic config on purpose (no extra="forbid"): the loop boundary
# already pops the retired habit keys (type/kind/prose), and ignoring unknown
# extras here is the read-tolerant posture — a read call never dies on an
# extra key. Field descriptions ARE the model's parameter documentation
# (they compile into the tool's JSON schema).


class SearchMusicParams(CatalogFilters):
    ids: list[UUID] = Field(default=[], max_length=20, description="完整的 music_id UUID 列表，请从曲库回执中复制。")
    genre: str | None = None
    energy: str | None = None
    bpm: int | None = Field(default=None,gt=0)
    query: str | None = Field(
        default=None,
        description="用于匹配曲目标题、标签、情绪或提示词的关键词。null 或空字符串表示按复用优先级列出可用曲库。",
    )
    mood: str | None = Field(
        default=None,
        description="可选的曲目情绪标签（如 editorial-warm, tech-pulse, calm, cinematic）。",
    )
    tags: list[str] | None = Field(
        default=None,
        description="可选的配乐标签列表（如 ['piano', 'warm', 'modern']）。",
    )
    instrumental_only: bool = Field(
        default=True,
        description="默认 true（只搜索无人声纯音乐，避免与旁白打架）。",
    )
    voice_friendly: bool | None = Field(
        default=None,
        description="可选：true 仅筛选适合铺在口播/旁白下的清透中频曲目；false 筛选高能量/适合无旁白高燃段的曲目。",
    )
    texture_family: str | None = Field(
        default=None,
        description="可选音乐质感家族过滤（如 acoustic_organic, electronic_minimal, orchestral_cinematic, ambient_texture, rhythm_groove）。",
    )
    limit: int = Field(default=10, ge=1, le=50)


class SearchVoicesParams(CatalogFilters):
    pacing: str | None = None
    language: str | None = Field(
        default=None,
        description="目标配音语言代码（如 'en', 'zh', 'fr', 'de', 'es', 'it'）。",
    )
    tone: str | None = Field(
        default=None,
        description="可选音色气质标签（如 'warm', 'authoritative', 'crisp', 'founder', 'documentary'）。",
    )
    query: str | None = Field(
        default=None,
        description="自由关键词（匹配名称、描述、设计提示词或标签）。留空列出当前可用音色库。",
    )
    limit: int = Field(default=12, ge=1, le=50)


class GetWebPageParams(BaseModel):
    url: str = Field(
        description="从本轮或此前对话中逐字复制的完整网页 URL。返回的可读正文有长度上限。空结果表示无法访问、被拒绝或没有可读内容。"
    )
    refresh: bool = Field(
        default=False,
        description="false 表示有已存的页面读取结果时复用。仅当用户说页面已变更时才设为 true，重新抓取并替换原记录。",
    )


class SearchWebParams(BaseModel):
    query: str = Field(
        description="具体且独立完整的网页搜索问题。点明主题，不使用“上面的内容”等指代。"
    )


# ---- shared rendering helpers ------------------------------------------------

def _fmt_ts(seconds: float) -> str:
    """M:SS digest anchor (hours flatten into minutes — digest lines stay
    short)."""
    total = int(seconds)
    return f"{total // 60}:{total % 60:02d}"


def understanding_digest_lines(u: MaterialUnderstanding, assets: list[Asset]) -> list[str]:
    """Summarize the available analysis for the turn context."""
    from app.pipeline.assets import asset_text_content

    # Content-addressed analyses can originate in a different project. Only
    # reproduce quotations verifiable against this source in this project.
    sources = {str(a.id): asset_text_content(a) for a in assets if a.processing_status == "completed"}
    lines: list[str] = []
    if u.overall_summary:
        lines.append(f"- Summary: {u.overall_summary[:300]}")
    if u.core_thesis:
        lines.append(f"- Core thesis: {u.core_thesis[:200]}")
    if u.themes:
        lines.append(f"- Themes: {', '.join(u.themes[:8])}")
    if u.target_audience:
        lines.append(f"- Audience: {u.target_audience[:120]}")
    for quote in u.quotable_lines[:3]:
        if quote.text and quote.text in sources.get(quote.asset_id, ""):
            lines.append(f"- Quote ({quote.asset_id}): “{quote.text[:100]}{'…' if len(quote.text) > 100 else ''}”")
    if u.topic_boundaries:
        # Label-less beats drop BEFORE the cap, so "(+N more)" counts only
        # what the reader could have seen (test-locked semantics).
        labeled = [b for b in u.topic_boundaries if (b.label or "").strip()]
        beats: list[str] = []
        for b in labeled[:8]:
            label = (b.label or "").strip()[:40]
            if b.asset_id in sources and b.start is not None and b.end is not None:
                beats.append(f"{b.asset_id} {_fmt_ts(b.start)}-{_fmt_ts(b.end)} {label}")
            else:
                beats.append(label)
        if beats:
            more = len(labeled) - 8
            lines.append(
                "- Beats: "
                + "; ".join(beats)
                + (f" (+{more} more)" if more > 0 else "")
            )
    if u.climax_spans:
        climaxes: list[str] = []
        for c in u.climax_spans[:3]:
            text = (c.text or "").strip()
            if not text or text not in sources.get(c.asset_id, ""):
                continue
            anchor = (
                f"{_fmt_ts(c.start)}-{_fmt_ts(c.end)} "
                if c.start is not None and c.end is not None
                else ""
            )
            climaxes.append(f"{c.asset_id} {anchor}“{text[:60]}{'…' if len(text) > 60 else ''}”")
        if climaxes:
            lines.append("- Climaxes: " + "; ".join(climaxes))
    return lines


def speaker_form_lines(assets: list[Asset]) -> list[str]:
    """Project measured speakers and visible faces into the turn context."""
    out: list[str] = []
    for a in assets:
        speaker_map = (a.meta or {}).get("speaker_map") or {}
        form = speaker_map.get("form")
        turns = len(speaker_map.get("turns") or [])
        name = f"{a.display_name or a.title or '(video)'} [{a.id}]"
        if form == "interview":
            out.append(
                f"- Speaker form: {name} is a two-speaker interview — "
                f"{turns} attributed turns (who speaks when is known)"
            )
        elif form == "single":
            out.append(
                f"- Speaker form: {name} is a single-speaker recording — "
                f"{turns} turns, all attributed to the one speaker"
            )
        scan = (a.meta or {}).get("face_scan") or {}
        extra = len(scan.get("extra_people_spans") or [])
        free = len(scan.get("face_free_spans") or [])
        if extra or free:
            parts: list[str] = []
            if extra:
                parts.append(
                    f"{extra} stretch(es) with extra people in frame "
                    "(audience/reaction shots — cutaway candidates)"
                )
            if free:
                parts.append(f"{free} face-free stretch(es) (B-roll candidates)")
            out.append(f"- Footage scan: {name} has " + " and ".join(parts))
    return out


async def _recent_project_music_ids(db: AsyncSession, project: Project, *, max_projects: int = 3) -> list[UUID]:
    """Return music_ids used in the user's most recent other projects for cross-project diversity."""
    from sqlalchemy import select
    from app.models.tables import Composition, CompositionVersion, SourceSnapshot

    try:
        rows = list(
            await db.execute(
                select(Composition.origin_project_id, CompositionVersion.sources)
                .join(CompositionVersion, Composition.current_version_id == CompositionVersion.id)
                .where(
                    Composition.owner_id == project.user_id,
                    Composition.origin_project_id.is_not(None),
                    Composition.origin_project_id != project.id,
                )
                .order_by(CompositionVersion.created_at.desc())
                .limit(12)
            )
        )
        seen_projects: set[UUID] = set()
        snapshot_ids: list[UUID] = []
        for origin_pid, sources in rows:
            if origin_pid in seen_projects:
                continue
            seen_projects.add(origin_pid)
            for item in sources or []:
                sid = item.get("snapshot_id") if isinstance(item, dict) else None
                if not sid:
                    continue
                try:
                    snapshot_ids.append(UUID(str(sid)))
                except (TypeError, ValueError):
                    continue
            if len(seen_projects) >= max_projects:
                break
        if not snapshot_ids:
            return []
        snap_metas = list(
            await db.scalars(
                select(SourceSnapshot.meta).where(
                    SourceSnapshot.id.in_(snapshot_ids),
                    SourceSnapshot.kind == "audio",
                )
            )
        )
        music_ids: list[UUID] = []
        seen_music: set[UUID] = set()
        for meta in snap_metas:
            if not isinstance(meta, dict):
                continue
            mid = (meta.get("music") or {}).get("music_id") if isinstance(meta.get("music"), dict) else None
            if not mid:
                continue
            try:
                parsed = UUID(str(mid))
            except (TypeError, ValueError):
                continue
            if parsed not in seen_music:
                seen_music.add(parsed)
                music_ids.append(parsed)
        return music_ids
    except Exception:  # noqa: BLE001 — diversity hint must never break search_music
        return []


async def search_music(db: AsyncSession, project: Project, params: SearchMusicParams) -> str:
    """Reuse-first search over the permanent music library (platform + owner's tracks)."""
    from app.pipeline.music import list_music, search_music_library

    query = (getattr(params, "query", None) or "").strip()
    mood = (getattr(params, "mood", None) or "").strip() or None
    tags = getattr(params, "tags", None) or None
    instrumental_only = params.instrumental_only and (not params.ids or "instrumental_only" in params.model_fields_set)
    voice_friendly = getattr(params, "voice_friendly", None)
    texture_family = (getattr(params, "texture_family", None) or "").strip() or None
    exclude_recent_ids = (
        ()
        if params.ids
        else await _recent_project_music_ids(db, project, max_projects=3)
    )

    matches = await search_music_library(
        db,
        owner_id=project.user_id,
        mood=mood,
        tags=tags,
        query=query or None,
        instrumental_only=instrumental_only, genre=params.genre, energy=params.energy, bpm=params.bpm,
        voice_friendly=voice_friendly,
        texture_family=texture_family,
        exclude_recent_ids=exclude_recent_ids,
        limit=max(int(getattr(params, "limit", 10) or 10), len(params.ids)), queries=params.queries, categories=params.categories, ids=params.ids,
    )
    if not matches:
        catalog = await list_music(db, user_id=project.user_id)
        if not catalog:
            return "The music library is empty right now — call generate_music or ask the user to attach their own music."
        moods = ", ".join(sorted({m.mood for m in catalog})[:10])
        return (
            f"No track matches those filters. Available moods include: {moods}. "
            "Call with no filters to inspect all available tracks, call generate_music for a custom cue, or invite the user to upload their own music."
        )
    header = (
        f"Music library — {len(matches)} match(es)"
        if (query or mood or tags or texture_family or voice_friendly is not None)
        else f"Music library — {len(matches)} reusable track(s)"
    )
    lines = [header + ":"]
    for m in matches:
        meta = m.meta if isinstance(m.meta, dict) else {}
        duration = f"{m.duration_seconds}s" if m.duration_seconds else "?s"
        bpm_str = f" · {m.bpm} BPM" if m.bpm else ""
        fmt_str = f" · {meta['format_kind']}" if meta.get("format_kind") else ""
        cat_str = f" · category={meta['category']}" if meta.get("category") else ""
        fam_str = f" · family={meta['texture_family']}" if meta.get("texture_family") else ""
        vf_val = meta.get("voice_friendly")
        vf_str = f" · voice_friendly={'true' if vf_val else 'false'}" if isinstance(vf_val, bool) else ""
        tag_str = f" · tags={','.join(m.tags)}" if m.tags else ""
        style_str = f" · styles={','.join(m.compatible_styles)}" if m.compatible_styles else ""
        lufs_str = f" · {m.lufs:.1f} LUFS" if m.lufs is not None else ""
        sections = meta.get("sections") if isinstance(meta.get("sections"), list) else []
        rec_start = next(
            (
                s.get("start_seconds")
                for s in sections
                if isinstance(s, dict) and s.get("recommended") and s.get("start_seconds") is not None
            ),
            None,
        )
        rec_str = f" · recommended_start={rec_start:g}s" if rec_start is not None else ""
        sec_str = (
            " · sections="
            + ",".join(
                f"{'*' if s.get('recommended') else ''}{s.get('name')}({s.get('start_seconds'):g}-{s.get('end_seconds'):g}s{',no_vo' if s.get('voice_friendly') is False else ''})"
                for s in sections
                if isinstance(s, dict) and s.get("name") is not None and s.get("start_seconds") is not None and s.get("end_seconds") is not None
            )
            if sections
            else ""
        )
        title = f"{m.title} / {meta['title_zh']}" if meta.get("title_zh") else m.title
        summary = f" · {m.summary}" if m.summary else ""
        lines.append(
            f"- music_id={m.id} · {title}{summary} — mood: {m.mood} · {duration}{bpm_str}{fmt_str}{cat_str}{fam_str}{vf_str}{tag_str}{style_str}{lufs_str}{rec_str}{sec_str} · genre={m.genre} · energy={m.energy} · use_for={m.use_for} · avoid={m.avoid} · scope={m.scope} · status={m.status} · uses={int(m.use_count or 0)}"
        )
    return "\n".join(lines)


async def search_voices(db: AsyncSession, project: Project, params: SearchVoicesParams) -> str:
    """Reuse-first search over the permanent voiceprint library + verified stock voices."""
    from app.editing.catalog import VOICE_CATALOG
    from app.pipeline.voices import search_voices as query_voices

    language = (getattr(params, "language", None) or "").strip() or None
    tone = (getattr(params, "tone", None) or "").strip() or None
    query = (getattr(params, "query", None) or "").strip() or None
    limit = int(getattr(params, "limit", 12) or 12)

    library_rows = await query_voices(
        db,
        owner_id=project.user_id,
        language=language, pacing=params.pacing,
        tone=tone,
        query=query,
        limit=max(limit, len(params.ids)), queries=params.queries, categories=params.categories, ids=params.ids,
    )

    lines: list[str] = []
    if library_rows:
        lines.append(f"Permanent voice library — {len(library_rows)} match(es) (reuse-first):")
        for v in library_rows:
            langs = ",".join(v.languages or []) or "multi"
            tags = f" · tones={','.join(v.tone_tags)}" if v.tone_tags else ""
            styles = f" · styles={','.join(v.compatible_styles)}" if v.compatible_styles else ""
            lines.append(
                f"- {v.name} — voice_id={v.id} · provider_voice_id={v.provider_voice_id} · langs={langs} · scope={v.scope}{tags}{styles} · category={v.source_kind} · pacing={v.pacing} · description={v.description} · use_for={v.use_for} · avoid={v.avoid} · uses={int(v.use_count or 0)}"
            )
    else:
        lines.append("Permanent voice library — 0 saved custom/curated matches for these filters.")
    if not library_rows or params.ids:
        lang_norm = (language or "").lower()
        stock_matches = [
            item
            for item in VOICE_CATALOG
            if (not params.ids or item["voice_id"] in params.ids)
            and (not params.categories or "stock" in params.categories)
            and (not lang_norm or lang_norm in item["languages"])
            and (
                not (query or params.queries)
                or any(q.lower() in f"{item['voice_id']} {item['style']} {' '.join(item['languages'])}".lower()
                       for q in [query, *params.queries] if q)
            )
            and (not tone or tone.lower() in item["style"].lower())
        ]
        if stock_matches:
            lines.append("Verified stock voices:")
            for item in stock_matches[:max(6, len(params.ids))]:
                lines.append(
                    f"- {item['voice_id']} — langs={','.join(item['languages'])} · {item['style']}"
                )
    lines.append("Use the library for auditioning. Designing or recording a voice requires production authorization or a separate explicit commission.")
    return "\n".join(lines)


async def get_web_page(db: AsyncSession, project: Project, params: GetWebPageParams) -> str:
    """Read one web page's readable text. consult-first (world-seat 律):
    the project's stored reading (page_readings) answers when present —
    snapshot semantics, the capture stamp rides the observation; a fresh
    fetch happens only on a miss or an explicit ``refresh``, and writes
    back through the seat's own short session (the turn's transaction
    stays read-only). 「这个网站你看看？」's factual substrate: the link
    shared for discussion is never material, but it is always readable."""
    url = params.url.strip()
    if not params.refresh:
        stored = await page_reading_for_url(db, project.id, url)
        if stored is not None:
            when = stored.fetched_at.date().isoformat()
            return (
                f"The project's stored reading of {url} (captured {when} — "
                "if the user says the page has changed since, re-read with "
                f"refresh=true):\n\n{stored.text}"
            )
    text = await fetch_text(url)
    if not text:
        return (
            f"Nothing readable came back from {url} — the page was "
            "unreachable, refused the fetch, or carried no readable text."
        )
    await write_page_reading(project.id, url, text)
    return f"Readable text of {url} (capped at {FETCH_TEXT_CAP} chars):\n\n{text}"


_WEB_SNIPPET_CAP = 500


async def search_web(db: AsyncSession, project: Project, params: SearchWebParams) -> str:
    """Search the web (web_search — DDG zero-key, organic hits only)."""
    query = params.query.strip()
    hits = await web_search(query)
    if not hits:
        return f"The web search for \"{query}\" came back empty — the trail ran dry."
    lines = [f"Web results for \"{query}\":"]
    for h in hits:
        lines.append(f"- {h['title']} — {h['url']}")
        snippet = (h.get("snippet") or "")[:_WEB_SNIPPET_CAP]
        if snippet:
            lines.append(f"  {snippet}")
    return "\n".join(lines)


async def get_video_version(db: AsyncSession, project: Project, params: GetVideoVersionParams) -> str:
    """The video chain's explicit version read (ADR-145 §2.2): one
    Composition's current version or one exact version, with the canonical
    storyboard's full facts — the immutable version read and the
    answer seat for 'what does the storyboard look like now'."""
    from app.editing.service import (  # deferred: domain seat
        format_storyboard_text,
        video_version_read,
    )
    from app.editing.store import CompositionNotFound, PermissionDenied

    try:
        if params.purpose == "edit":
            from app.editing.store import content_of, get_video_version
            import json

            composition, version = await get_video_version(
                db, owner_id=project.user_id, composition_id=params.composition_id
            )
            content = content_of(version)
            clips = [
                clip for track in content.timeline.tracks for clip in track.clips
                if (params.clip_id is None or clip.clip_id == params.clip_id)
                and (params.scene_id is None or clip.scene_id == params.scene_id)
            ]
            read = {
                "base_ref": {
                    "composition_id": str(composition.id),
                    "composition_version_id": str(version.id),
                    "content_digest": version.content_digest,
                },
                "scenes": [
                    scene.model_dump(mode="json") for scene in content.scenes
                    if params.scene_id is None or scene.scene_id == params.scene_id
                ],
                "clips": [clip.model_dump(mode="json") for clip in clips],
            }
            observation = json.dumps(read, ensure_ascii=False)
            version_id, digest = str(version.id), version.content_digest
        else:
            read = await video_version_read(
                db,
                owner_id=project.user_id,
                version_id=params.version_id,
                composition_id=params.composition_id,
                output_id=params.output_id,
            )
            observation = format_storyboard_text(read)
            version_id = read.get("composition_version_id")
            digest = read.get("content_digest")
    except (CompositionNotFound, PermissionDenied):
        return (
            "No such video version in your works — name a version_id or "
            "composition_id from a storyboard card or an earlier read."
        )
    from app.agents.tool_loop import ToolObservation

    return ToolObservation(
        observation,
        context_lifetime="project",
        context_keys=(f"composition:{version_id}:{digest}",) if version_id and digest else (),
        project_text=(
            "The exact saved version is in CURRENT PROJECT EVIDENCE with its base_ref; "
            "recover this full observation by its context item id when needed."
        ),
    )
