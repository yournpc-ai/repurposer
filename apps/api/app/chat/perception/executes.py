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


import asyncio
import base64
from typing import Literal
from uuid import UUID

from sqlalchemy.ext.asyncio import AsyncSession
from pydantic import BaseModel, Field

from app.agents.tool_loop import ToolObservation
from app.models.schemas import (
    GetVideoVersionParams,
    MaterialUnderstanding,
    MediaInput,
    MediaInputType,
)
from app.models.tables import (
    Asset,
    Project,
)
from app.tools.research.web import FETCH_TEXT_CAP, fetch_text, screenshot_web_page, web_search
from app.tools.world import page_reading_for_url, write_page_reading


# ---- params models (package-local, like tools/<pkg>/params.py) --------------
#
# Default pydantic config on purpose (no extra="forbid"): the loop boundary
# already pops the retired habit keys (type/kind/prose), and ignoring unknown
# extras here is the read-tolerant posture — a read call never dies on an
# extra key. Field descriptions ARE the model's parameter documentation
# (they compile into the tool's JSON schema).


MusicEnergy = Literal["calm", "medium", "energetic", "dramatic"]
MusicTextureFamily = Literal[
    "chamber_piano",
    "warm_rhodes",
    "curious_pluck",
    "acoustic_warm",
    "minimal_pulse",
    "doc_tension",
    "atmospheric_ambient",
    "east_minimal",
    "minimal_groove",
    "indie_funk",
    "city_pop",
    "live_band",
    "kinetic_percussion",
    "sculptural_idm",
    "dark_impact",
    "cinematic_swell",
]
VoiceGender = Literal["male", "female"]
VoicePacing = Literal["slow", "measured", "moderate", "brisk"]
VisualLookPolarity = Literal["dark", "light", "warm", "high_contrast"]
VisualLookMedium = Literal[
    "editorial_print",
    "retro_display",
    "mixed_collage",
    "cinema_film",
    "studio_3d",
    "minimal_graphic",
    "handcrafted_doodle",
]


class SearchVisualLooksParams(BaseModel):
    ids: list[str] = Field(
        default_factory=list,
        max_length=16,
        description="按精确 look_id 读取指定策展视觉参考。",
    )
    query: str | None = Field(
        default=None,
        max_length=160,
        description="自由视觉气质、色彩氛围、材质肌理或叙事题材关键词（中英文均可）；留空返回跨明暗与媒介的多样化参考样本。",
    )
    polarity: VisualLookPolarity | None = Field(
        default=None,
        description="可选明暗与色温极性筛选：dark / light / warm / high_contrast。",
    )
    medium: VisualLookMedium | None = Field(
        default=None,
        description="可选视觉媒介筛选：editorial_print / retro_display / mixed_collage / cinema_film / studio_3d / minimal_graphic / handcrafted_doodle。",
    )
    limit: int = Field(default=8, ge=1, le=20)


class SearchMusicParams(BaseModel):
    ids: list[UUID] = Field(
        default_factory=list,
        max_length=20,
        description="按精确 music_id UUID 读取指定曲目。",
    )
    query: str | None = Field(
        default=None,
        max_length=160,
        description="自由声学或情绪关键词（匹配曲名、配器、听感与适用叙事场景）；留空列出可用曲库。",
    )
    voice_friendly: bool | None = Field(
        default=None,
        description="可选：true 仅筛选中频留空、适合压在口播/旁白下的曲目；false 筛选高能无旁白切镜曲目。",
    )
    energy: MusicEnergy | None = Field(
        default=None,
        description="可选能量档位：calm / medium / energetic / dramatic。",
    )
    texture_family: MusicTextureFamily | None = Field(
        default=None,
        description="可选配器与质感家族（与曲库实存枚举一致）。",
    )
    bpm_min: int | None = Field(default=None, gt=0, le=300, description="可选最低 BPM。")
    bpm_max: int | None = Field(default=None, gt=0, le=300, description="可选最高 BPM。")
    instrumental_only: bool = Field(
        default=True,
        description="默认 true（只搜纯器乐，避免人声打架）。",
    )
    limit: int = Field(default=12, ge=1, le=50)


class SearchVoicesParams(BaseModel):
    ids: list[str] = Field(
        default_factory=list,
        max_length=20,
        description="按精确 voice_id 读取指定音色。",
    )
    language: str | None = Field(
        default=None,
        max_length=32,
        description="可选配音语言代码（如 'zh', 'en', 'ja', 'ko', 'fr', 'de', 'es', 'it'）；平台音色全语种通用（声学质感与语种完全解耦），仅作筛选参考。",
    )
    gender: VoiceGender | None = Field(
        default=None,
        description="可选性别筛选：male 或 female。",
    )
    pacing: VoicePacing | None = Field(
        default=None,
        description="可选语速档位：slow / measured / moderate / brisk。",
    )
    query: str | None = Field(
        default=None,
        max_length=160,
        description="自由声线质感关键词（如低沉、磁性、温润、清脆、松弛、干练、气声）；留空列出可用音色样本。",
    )
    limit: int = Field(default=12, ge=1, le=50)


class ReadWebPageParams(BaseModel):
    url: str = Field(
        description="Any public http(s) URL (from search_web results, user messages, or discovered site_routes). Internal/private hosts are rejected."
    )
    visual: bool = Field(
        default=False,
        description="Set true to also attach one read-only viewport screenshot (JPEG) so you can inspect layout, palette, typography, charts, or visual craft directly. Never creates project assets.",
    )
    viewport: Literal["desktop", "mobile"] = Field(
        default="desktop",
        description="Viewport preset when visual=true ('desktop' 1280x800 or 'mobile' 430x932).",
    )
    refresh: bool = Field(
        default=False,
        description="Set true to bypass any cached text reading for this URL and fetch fresh content.",
    )


class SearchWebParams(BaseModel):
    query: str = Field(
        description="Self-contained web search query (supports English, Chinese, and site: filters)."
    )
    max_results: int = Field(
        default=6,
        ge=1,
        le=10,
        description="Number of ranked organic web results to return (1..10, default 6).",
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
    """Reuse-first acoustic search over the permanent music library (platform + owner's tracks)."""
    from app.pipeline.music import list_music, search_music_library

    query = (params.query or "").strip()
    instrumental_only = params.instrumental_only and (not params.ids or "instrumental_only" in params.model_fields_set)
    exclude_recent_ids = (
        ()
        if params.ids
        else await _recent_project_music_ids(db, project, max_projects=3)
    )

    matches = await search_music_library(
        db,
        owner_id=project.user_id,
        query=query or None,
        instrumental_only=instrumental_only,
        energy=params.energy,
        bpm_min=params.bpm_min,
        bpm_max=params.bpm_max,
        voice_friendly=params.voice_friendly,
        texture_family=params.texture_family,
        exclude_recent_ids=exclude_recent_ids,
        limit=max(int(params.limit or 12), len(params.ids)),
        ids=params.ids,
    )
    if not matches:
        catalog = await list_music(db, user_id=project.user_id)
        if not catalog:
            return "The music library is empty right now — call generate_music or ask the user to attach their own music."
        families = ", ".join(
            sorted({
                str(m.meta.get("texture_family"))
                for m in catalog
                if isinstance(m.meta, dict) and m.meta.get("texture_family")
            })[:14]
        )
        return (
            f"No track matches those filters. Available texture families: {families}. "
            "Call with fewer/no filters to inspect all tracks, or recommend generate_music for a bespoke score."
        )
    has_filters = any((
        query, params.energy, params.texture_family, params.voice_friendly is not None,
        params.bpm_min is not None, params.bpm_max is not None,
    ))
    header = (
        f"Music library — {len(matches)} match(es)"
        if has_filters
        else f"Music library — {len(matches)} reusable track(s)"
    )
    lines = [header + ":"]
    for m in matches:
        meta = m.meta if isinstance(m.meta, dict) else {}
        badge = "[user_track]" if m.scope == "user" else "[curated]"
        duration = f"{m.duration_seconds}s" if m.duration_seconds else "?s"
        bpm_str = f" · {m.bpm} BPM" if m.bpm else ""
        fam_str = f" · family={meta['texture_family']}" if meta.get("texture_family") else ""
        vf_val = meta.get("voice_friendly")
        vf_str = f" · voice_friendly={'true' if vf_val else 'false'}" if isinstance(vf_val, bool) else ""
        lufs_str = f" · {m.lufs:.1f} LUFS" if m.lufs is not None else ""
        stems_str = " · stems=ready" if isinstance(meta.get("stems"), dict) and meta["stems"] else " · stems=on_demand"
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
            f"- {badge} {title} (music_id={m.id}) | {duration}{bpm_str} · energy={m.energy}{vf_str}{fam_str}{lufs_str}{stems_str}{rec_str}{sec_str}{summary}"
        )
    return "\n".join(lines)


async def search_visual_looks(db: AsyncSession, project: Project, params: SearchVisualLooksParams) -> str:
    """Zero-credit curated visual look catalog lookup (symmetric with search_music / search_voices)."""
    from app.catalog.visual_looks import (
        format_look_style_anchor,
        list_visual_looks,
        search_visual_looks as query_visual_looks,
    )

    _ = (db, project)
    query = (params.query or "").strip() or None
    matches = query_visual_looks(
        query=query,
        polarity=params.polarity,
        medium=params.medium,
        ids=params.ids or None,
        limit=params.limit,
    )
    if not matches:
        all_looks = list_visual_looks()
        mediums = ", ".join(sorted({item.medium for item in all_looks}))
        return (
            f"No curated look matches those filters. Available mediums: {mediums}. "
            "Call with fewer/no filters to inspect the full curated look spectrum, or propose an original visual world directly."
        )

    has_filters = any((query, params.polarity, params.medium, params.ids))
    header = (
        f"Curated Visual Looks — {len(matches)} match(es)"
        if has_filters
        else f"Curated Visual Looks — {len(matches)} cross-spectrum reference look(s)"
    )
    lines = [
        header
        + " (pass look_ref={id: look_id} inside an ask_user item with input_kind='look' alongside an equal 'original visual world' option; "
        + "once selected, pass look_id to render_style_frames and preserve its recipe in DirectorLedger.style_anchor):"
    ]
    for item in matches:
        pal = item.recipe.palette
        typo = item.recipe.typography
        opt = item.recipe.optics
        pp_bits = ", ".join(
            f"{k}={v}" for k, v in opt.post_process.items() if v not in (None, 0, 0.0, "none")
        ) or "none"
        invariants = " ; ".join(item.recipe.cross_scene_invariants)
        lines.append(
            f"- {item.title_zh} / {item.title} (look_id={item.look_id}) | medium={item.medium} · polarity={item.polarity} · "
            f"palette=[{pal.theme} bg={pal.canvas_bg} surface={pal.surface_bg} ink={pal.ink} accent={pal.accent}"
            + (f"/{pal.accent_secondary}" if pal.accent_secondary else "")
            + f"] · fonts=[display={typo.display_font}, body={typo.body_font}, subtitle={typo.subtitle_preset}/{typo.subtitle_font}] · "
            + f"optics=[grade={opt.color_grade_preset or 'custom'}, post_process={pp_bits}] · "
            + f"summary: {item.summary_zh} | composition: {item.recipe.material_and_composition} | "
            + f"motion: {item.recipe.motion_damping} | invariants: {invariants} | "
            + f"style_anchor: {format_look_style_anchor(item)}"
        )
    return "\n".join(lines)


async def search_voices(db: AsyncSession, project: Project, params: SearchVoicesParams) -> str:
    """Reuse-first vocal search over the permanent voiceprint library + verified stock voices."""
    from app.editing.catalog import VOICE_CATALOG
    from app.pipeline.voices import search_voices as query_voices

    language = (params.language or "").strip() or None
    query = (params.query or "").strip() or None
    limit = int(params.limit or 12)

    library_rows = await query_voices(
        db,
        owner_id=project.user_id,
        language=language,
        gender=params.gender,
        pacing=params.pacing,
        query=query,
        limit=max(limit, len(params.ids)),
        ids=params.ids,
    )

    lines: list[str] = []
    if library_rows:
        lines.append(f"Voice library — {len(library_rows)} match(es) (user voices first):")
        for v in library_rows:
            badge = "[user_voice]" if v.scope == "user" else "[platform]"
            langs = ",".join(v.languages or []) or "multi"
            meta_parts = [langs]
            if v.gender:
                meta_parts.append(v.gender)
            if v.age_band:
                meta_parts.append(v.age_band)
            if v.pacing:
                meta_parts.append(f"pacing={v.pacing}")
            tones = f" · tones={','.join(v.tone_tags)}" if v.tone_tags else ""
            desc = f" · {v.description}" if v.description else ""
            lines.append(
                f"- {badge} {v.name} (voice_id={v.id}) | {' · '.join(meta_parts)}{tones}{desc}"
            )
    else:
        lines.append("Voice library — 0 matches for these filters.")
    if not library_rows or params.ids:
        lang_norm = (language or "").lower()
        stock_matches = [
            item
            for item in VOICE_CATALOG
            if (not params.ids or item["voice_id"] in params.ids)
            and (not lang_norm or lang_norm in item["languages"])
            and (
                not query
                or query.lower() in f"{item['voice_id']} {item['style']} {' '.join(item['languages'])}".lower()
            )
        ]
        if stock_matches:
            lines.append("Verified stock voices:")
            for item in stock_matches[:max(6, len(params.ids))]:
                lines.append(
                    f"- [stock] {item['voice_id']} | {','.join(item['languages'])} · {item['style']}"
                )
    lines.append("Use these IDs in ask_user(input_kind='voice') for waveform auditioning, or offer live mic cloning / custom voice design.")
    return "\n".join(lines)


async def read_web_page(
    db: AsyncSession, project: Project, params: ReadWebPageParams
) -> ToolObservation | str:
    """Read any public web page as clean Markdown text, optionally with one
    ephemeral read-only viewport screenshot (never stored as a SourceSnapshot)."""
    url = params.url.strip()

    async def _load_text() -> tuple[str, bool]:
        if not params.refresh:
            stored = await page_reading_for_url(db, project.id, url)
            if stored is not None:
                when = stored.fetched_at.date().isoformat()
                return (
                    f"The project's stored reading of {url} (captured {when} — "
                    "re-read with refresh=true if the page changed):\n\n"
                    f"{stored.text}",
                    True,
                )
        text = await fetch_text(url)
        if not text:
            return (
                f"Nothing readable came back from {url} — the page was "
                "unreachable, refused the fetch, or carried no readable text.",
                False,
            )
        await write_page_reading(project.id, url, text)
        return f"Readable text of {url} (capped at {FETCH_TEXT_CAP} chars):\n\n{text}", True

    if not params.visual:
        body, _ = await _load_text()
        return body

    (body, _), shot_bytes = await asyncio.gather(
        _load_text(),
        screenshot_web_page(url, viewport=params.viewport),
    )
    if shot_bytes:
        media = MediaInput(
            type=MediaInputType.IMAGE,
            mime="image/jpeg",
            data_url="data:image/jpeg;base64," + base64.b64encode(shot_bytes).decode("ascii"),
            caption=f"Read-only page preview ({params.viewport}) · {url}",
        )
        return ToolObservation(text=body, images=(media,), persist=False)
    return ToolObservation(
        text=body + "\n\n[Note: read-only viewport screenshot was unavailable for this URL.]",
        persist=False,
    )


_WEB_SNIPPET_CAP = 500


async def search_web(db: AsyncSession, project: Project, params: SearchWebParams) -> str:
    """Search the live web via the selected search engine (MiniMax / DeepSeek, fallback DDG)."""
    query = params.query.strip()
    hits = await web_search(query, max_results=params.max_results)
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
