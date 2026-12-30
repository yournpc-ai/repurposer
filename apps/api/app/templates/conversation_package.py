"""Conversation-to-Showcase auto-extraction and template packaging.

Reads a finished multi-turn Conversation (opening user prompt, original uploaded
raw footage / photos / PDF slides / website URLs, and latest delivered video
Output), recommends the best-fitting showcase wrapper template (S1–S7), and
auto-builds `slot_bindings` so creators can package any conversation into a
before/after or prompt-reveal showcase video without manually re-uploading
media or re-typing prompts.
"""

from __future__ import annotations

import hashlib
import re
from dataclasses import dataclass, field
from datetime import datetime, timezone
from typing import Any
from uuid import UUID, uuid5

from fastapi import HTTPException
from sqlalchemy import asc, desc, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.editing.sources import register_snapshot
from app.editing.timing import DEFAULT_TIMEBASE
from app.models.schemas import AssetType, ProjectStatus, RenderStatus
from app.models.tables import (
    Asset,
    CompositionTemplate,
    Conversation,
    Message,
    Output,
    PageReading,
    Project,
    SourceSnapshot,
)
from app.providers import storage
from app.templates.service import (
    _aspect_label,
    get_accessible_template,
    instantiate_template_record,
)

SHOWCASE_PKG_NAMESPACE = UUID("8b7d4c21-6e3f-4a19-9d04-5f12c8e7b3a1")

_URL_RE = re.compile(r"https?://[^\s<>\"'）】》]+", re.IGNORECASE)
_MENTION_TAG_RE = re.compile(r"@\[([^\]]+)\]\([^)]+\)")

SHOWCASE_TEMPLATE_SLUGS: dict[str, str] = {
    "S1": "tpl-s1-studio-split",
    "S2": "tpl-s2-clean-dual-compare",
    "S3": "tpl-s3-landscape-dual-frame",
    "S4": "tpl-s4-media-prompt-reveal",
    "S5": "tpl-s5-prompt-film-reveal",
    "S6": "tpl-s6-split-input-cta",
    "S7": "tpl-s7-vertical-prompt-reveal",
}


@dataclass(slots=True)
class ExtractedMediaItem:
    kind: str  # "video" | "image"
    asset_id: UUID | None = None
    snapshot_id: UUID | None = None
    title: str | None = None
    width: int | None = None
    height: int | None = None
    aspect: str | None = None
    duration_seconds: float | None = None

    def to_binding_ref(self) -> dict[str, str]:
        if self.snapshot_id is not None:
            return {"source_id": str(self.snapshot_id)}
        if self.asset_id is not None:
            return {"asset_id": str(self.asset_id)}
        return {}

    def to_dict(self) -> dict[str, Any]:
        return {
            "kind": self.kind,
            "asset_id": str(self.asset_id) if self.asset_id else None,
            "snapshot_id": str(self.snapshot_id) if self.snapshot_id else None,
            "title": self.title,
            "width": self.width,
            "height": self.height,
            "aspect": self.aspect,
            "duration_seconds": self.duration_seconds,
        }


@dataclass(slots=True)
class ExtractedFinalOutput:
    output_id: UUID
    video_storage_key: str
    title: str | None = None
    width: int = 1080
    height: int = 1920
    aspect: str = "9:16"
    duration_seconds: float | None = None
    snapshot_id: UUID | None = None

    def to_dict(self) -> dict[str, Any]:
        return {
            "output_id": str(self.output_id),
            "title": self.title,
            "width": self.width,
            "height": self.height,
            "aspect": self.aspect,
            "duration_seconds": self.duration_seconds,
            "snapshot_id": str(self.snapshot_id) if self.snapshot_id else None,
        }


@dataclass(slots=True)
class ConversationShowcaseContext:
    conversation_id: UUID
    project_id: UUID
    conversation_title: str | None
    initial_prompt: str
    raw_videos: list[ExtractedMediaItem] = field(default_factory=list)
    raw_images: list[ExtractedMediaItem] = field(default_factory=list)
    source_urls: list[str] = field(default_factory=list)
    final_output: ExtractedFinalOutput | None = None

    def to_dict(self) -> dict[str, Any]:
        return {
            "conversation_id": str(self.conversation_id),
            "project_id": str(self.project_id),
            "conversation_title": self.conversation_title,
            "initial_prompt": self.initial_prompt,
            "raw_videos": [v.to_dict() for v in self.raw_videos],
            "raw_images": [i.to_dict() for i in self.raw_images],
            "source_urls": list(self.source_urls),
            "final_output": self.final_output.to_dict() if self.final_output else None,
        }


@dataclass(slots=True)
class ShowcaseRecommendation:
    recommended_code: str
    recommended_slug: str
    reason: str
    candidates: list[str]

    def to_dict(self) -> dict[str, Any]:
        return {
            "recommended_code": self.recommended_code,
            "recommended_slug": self.recommended_slug,
            "reason": self.reason,
            "candidates": list(self.candidates),
        }


def clean_prompt_for_display(raw: str | None, *, max_len: int = 160) -> str:
    """Strip internal mention markdown and collapse whitespace for clean template cards."""
    if not raw:
        return ""
    text = _MENTION_TAG_RE.sub(r"\1", str(raw))
    text = re.sub(r"\s+", " ", text).strip()
    if len(text) > max_len:
        text = text[: max_len - 1].rstrip() + "…"
    return text


def _extract_urls_from_text(text: str) -> list[str]:
    seen: set[str] = set()
    urls: list[str] = []
    for match in _URL_RE.findall(text or ""):
        cleaned = match.rstrip(".,;:!?")
        if cleaned and cleaned not in seen:
            seen.add(cleaned)
            urls.append(cleaned)
    return urls


def _short_domain(url: str) -> str:
    stripped = re.sub(r"^https?://", "", url.strip(), flags=re.IGNORECASE)
    stripped = stripped.removeprefix("www.")
    return stripped.split("/", 1)[0]


def _dimensions_from_meta(meta: dict[str, Any] | None) -> tuple[int | None, int | None]:
    if not isinstance(meta, dict):
        return None, None
    media = meta.get("media") if isinstance(meta.get("media"), dict) else {}
    w = media.get("width") or meta.get("width")
    h = media.get("height") or meta.get("height")
    try:
        wi = int(w) if w is not None else None
        hi = int(h) if h is not None else None
        return (wi if wi and wi > 0 else None), (hi if hi and hi > 0 else None)
    except (TypeError, ValueError):
        return None, None


def _output_dimensions_and_duration(output: Output) -> tuple[int, int, float | None]:
    spec = output.render_spec if isinstance(output.render_spec, dict) else {}
    payload = output.payload if isinstance(output.payload, dict) else {}
    w = spec.get("width") or payload.get("width") or 1080
    h = spec.get("height") or payload.get("height") or 1920
    try:
        wi, hi = int(w), int(h)
    except (TypeError, ValueError):
        wi, hi = 1080, 1920

    dur_s: float | None = None
    if isinstance(spec.get("duration_frames"), (int, float)) and isinstance(spec.get("fps"), dict):
        fps = spec["fps"]
        num = float(fps.get("num") or 30)
        den = float(fps.get("den") or 1)
        if num > 0:
            dur_s = round(float(spec["duration_frames"]) * den / num, 2)
    if dur_s is None:
        raw_dur = payload.get("duration_seconds") or payload.get("duration")
        if isinstance(raw_dur, (int, float)) and raw_dur > 0:
            dur_s = round(float(raw_dur), 2)
    return wi, hi, dur_s


def recommend_showcase_template(
    ctx: ConversationShowcaseContext,
    *,
    has_workspace_recording: bool = False,
) -> ShowcaseRecommendation:
    """Choose the best-fitting S1–S7 showcase wrapper template from conversation facts."""
    aspect = ctx.final_output.aspect if ctx.final_output else "9:16"
    has_raw_video = len(ctx.raw_videos) > 0
    image_count = len(ctx.raw_images)

    if aspect == "16:9":
        if has_raw_video:
            return ShowcaseRecommendation(
                recommended_code="S3",
                recommended_slug=SHOWCASE_TEMPLATE_SLUGS["S3"],
                reason="16:9 final film with original uploaded video -> landscape Before vs Rookie split (S3).",
                candidates=[SHOWCASE_TEMPLATE_SLUGS["S3"], SHOWCASE_TEMPLATE_SLUGS["S5"]],
            )
        return ShowcaseRecommendation(
            recommended_code="S5",
            recommended_slug=SHOWCASE_TEMPLATE_SLUGS["S5"],
            reason="16:9 final film driven by prompt/URL/materials -> 9:16 vertical floating 16:9 film + Prompt Input Box (S5).",
            candidates=[SHOWCASE_TEMPLATE_SLUGS["S5"], SHOWCASE_TEMPLATE_SLUGS["S3"]],
        )

    # Vertical / 4:5 / 1:1 final output
    if has_raw_video:
        if has_workspace_recording:
            return ShowcaseRecommendation(
                recommended_code="S1",
                recommended_slug=SHOWCASE_TEMPLATE_SLUGS["S1"],
                reason="9:16 final film + original footage + workspace recording -> 3-zone Studio Split (S1).",
                candidates=[
                    SHOWCASE_TEMPLATE_SLUGS["S1"],
                    SHOWCASE_TEMPLATE_SLUGS["S6"],
                    SHOWCASE_TEMPLATE_SLUGS["S2"],
                ],
            )
        return ShowcaseRecommendation(
            recommended_code="S6",
            recommended_slug=SHOWCASE_TEMPLATE_SLUGS["S6"],
            reason="9:16 final film + original footage (add a workspace recording to upgrade to S1) -> Before/After + Input CTA (S6).",
            candidates=[
                SHOWCASE_TEMPLATE_SLUGS["S6"],
                SHOWCASE_TEMPLATE_SLUGS["S1"],
                SHOWCASE_TEMPLATE_SLUGS["S2"],
            ],
        )

    if image_count >= 2:
        return ShowcaseRecommendation(
            recommended_code="S4",
            recommended_slug=SHOWCASE_TEMPLATE_SLUGS["S4"],
            reason=f"9:16 final film created from {image_count} raw photos/docs -> Left raw assets fan vs Right hero film + Prompt Input Box (S4).",
            candidates=[
                SHOWCASE_TEMPLATE_SLUGS["S4"],
                SHOWCASE_TEMPLATE_SLUGS["S7"],
            ],
        )

    return ShowcaseRecommendation(
        recommended_code="S7",
        recommended_slug=SHOWCASE_TEMPLATE_SLUGS["S7"],
        reason="9:16 prompt-driven final film (zero raw video) -> Centered vertical hero film + Prompt Input Box (S7).",
        candidates=[
            SHOWCASE_TEMPLATE_SLUGS["S7"],
            SHOWCASE_TEMPLATE_SLUGS["S4"],
            SHOWCASE_TEMPLATE_SLUGS["S5"],
        ],
    )


def _infer_locale(text: str) -> str:
    return "zh" if re.search(r"[\u4e00-\u9fff]", text or "") else "en"


def build_conversation_slot_bindings(
    slots: list[dict[str, Any]],
    ctx: ConversationShowcaseContext,
    *,
    final_snapshot_id: UUID | None = None,
    workspace_source_id: UUID | None = None,
    workspace_asset_id: UUID | None = None,
    text_overrides: dict[str, str] | None = None,
    slot_overrides: list[dict[str, Any]] | None = None,
) -> list[dict[str, Any]]:
    """Map extracted conversation inputs & final film onto any S1–S7 (or compatible) template's slots."""
    bindings_by_slot: dict[str, dict[str, Any]] = {}
    prompt = ctx.initial_prompt or ctx.conversation_title or ""
    lang = _infer_locale(prompt)
    first_url = ctx.source_urls[0] if ctx.source_urls else None
    final_sid = final_snapshot_id or (ctx.final_output.snapshot_id if ctx.final_output else None)

    prompt_display = prompt
    if first_url and _short_domain(first_url) not in prompt_display:
        domain = _short_domain(first_url)
        prompt_display = f"{domain} — {prompt_display}" if prompt_display else domain

    image_cursor = 0
    for slot in slots:
        code = str(slot.get("code") or "")
        clip_id = str(slot.get("clip_id") or "")
        kind = str(slot.get("kind") or "")
        var_name = str(slot.get("var_name") or "")
        slot_path = str(slot.get("slot_path") or "")

        if kind == "video":
            if clip_id in {"final_video", "video_b"} and final_sid is not None:
                bindings_by_slot[code] = {"slot": code, "source_id": str(final_sid)}
            elif clip_id in {"rough_video", "video_a"} and ctx.raw_videos:
                ref = ctx.raw_videos[0].to_binding_ref()
                if ref:
                    bindings_by_slot[code] = {"slot": code, **ref}
            elif clip_id == "workspace_media":
                if workspace_source_id is not None:
                    bindings_by_slot[code] = {"slot": code, "source_id": str(workspace_source_id)}
                elif workspace_asset_id is not None:
                    bindings_by_slot[code] = {"slot": code, "asset_id": str(workspace_asset_id)}
            elif final_sid is not None and not ctx.raw_videos:
                # Generic single-video template fallback
                bindings_by_slot[code] = {"slot": code, "source_id": str(final_sid)}

        elif kind == "image" or slot_path.startswith("program_assets."):
            if clip_id == "workspace_media":
                if workspace_source_id is not None:
                    bindings_by_slot[code] = {"slot": code, "source_id": str(workspace_source_id)}
                elif workspace_asset_id is not None:
                    bindings_by_slot[code] = {"slot": code, "asset_id": str(workspace_asset_id)}
            elif ctx.raw_images:
                img = ctx.raw_images[image_cursor % len(ctx.raw_images)]
                image_cursor += 1
                ref = img.to_binding_ref()
                if ref:
                    bindings_by_slot[code] = {"slot": code, **ref}

        elif kind == "text":
            key = var_name or code
            auto_text: str | None = None
            if var_name in {"prompt", "input_text"}:
                if prompt_display:
                    auto_text = prompt_display
            elif var_name == "left_badge":
                if len(ctx.raw_images) >= 2 and not ctx.raw_videos:
                    auto_text = (
                        f"{len(ctx.raw_images)} 张原图" if lang == "zh" else f"{len(ctx.raw_images)} Raw Assets"
                    )
                else:
                    auto_text = "Before"
            elif var_name in {"right_badge", "badge"}:
                auto_text = "Rookie"
            elif var_name == "cta_line":
                auto_text = "Edit by Rookie"
            elif var_name == "sub_caption":
                if len(ctx.raw_images) >= 2 and not ctx.raw_videos:
                    auto_text = (
                        f"{len(ctx.raw_images)} 份素材 + 1 句提示词 · 同屏对比"
                        if lang == "zh"
                        else f"{len(ctx.raw_images)} raw assets + 1 prompt"
                    )
                elif ctx.raw_videos:
                    auto_text = "评论「原片」获取同款对比素材" if lang == "zh" else "Comment for the raw clip"
            elif var_name == "sub_note":
                if first_url:
                    auto_text = "1 个网址 · 0 外部素材" if lang == "zh" else "1 URL · Zero external footage"
                else:
                    auto_text = "1 句提示词 · 全程 AI 剪辑成片" if lang == "zh" else "1 prompt · Edited by Rookie"
            elif var_name == "caption":
                auto_text = (
                    "同一条原片，Rookie 一键精剪成片"
                    if lang == "zh"
                    else "Same raw footage, finished in Rookie."
                )

            if text_overrides and var_name and var_name in text_overrides:
                auto_text = text_overrides[var_name]
            elif text_overrides and key in text_overrides:
                auto_text = text_overrides[key]

            if auto_text is not None:
                bindings_by_slot[code] = {"slot": code, "text": auto_text}

    # Explicit per-slot overrides always win
    for override in slot_overrides or []:
        slot_key = str(override.get("slot") or "").strip()
        if not slot_key:
            continue
        # Match by code, var_name, or clip_id
        matched_code = slot_key
        for slot in slots:
            if slot_key in {slot.get("code"), slot.get("var_name"), slot.get("clip_id")}:
                matched_code = str(slot["code"])
                break
        entry = dict(override)
        entry["slot"] = matched_code
        bindings_by_slot[matched_code] = entry

    return list(bindings_by_slot.values())


async def _ensure_output_video_snapshot(
    db: AsyncSession,
    *,
    owner_id: UUID,
    project_id: UUID,
    final_output: ExtractedFinalOutput,
) -> SourceSnapshot:
    """Resolve or register a content-addressed SourceSnapshot for a rendered Output MP4."""
    existing = await db.scalar(
        select(SourceSnapshot)
        .where(
            SourceSnapshot.owner_id == owner_id,
            SourceSnapshot.kind == "video",
            SourceSnapshot.storage_key == final_output.video_storage_key,
        )
        .order_by(desc(SourceSnapshot.captured_at))
        .limit(1)
    )
    if existing is not None:
        return existing

    raw_bytes = await storage.read(final_output.video_storage_key)
    digest = hashlib.sha256(raw_bytes).hexdigest()
    duration_ticks = (
        max(1, int(round(final_output.duration_seconds * DEFAULT_TIMEBASE)))
        if final_output.duration_seconds and final_output.duration_seconds > 0
        else None
    )
    meta: dict[str, Any] = {
        "media": {
            "width": final_output.width,
            "height": final_output.height,
            "has_audio": True,
            **({"duration_seconds": final_output.duration_seconds} if final_output.duration_seconds else {}),
        },
        "source_output_id": str(final_output.output_id),
        "filename": f"output_{str(final_output.output_id)[:8]}.mp4",
    }
    return await register_snapshot(
        db,
        owner_id=owner_id,
        asset=None,
        kind="video",
        storage_key=final_output.video_storage_key,
        digest=digest,
        duration_ticks=duration_ticks,
        meta=meta,
        captured_at=datetime.now(timezone.utc),
        identity=uuid5(SHOWCASE_PKG_NAMESPACE, f"output-video:{owner_id}:{final_output.output_id}"),
        origin_project_id=project_id,
    )


async def extract_conversation_showcase_context(
    db: AsyncSession,
    *,
    owner_id: UUID,
    conversation_id: UUID,
    output_id: UUID | None = None,
) -> ConversationShowcaseContext:
    """Extract opening prompt, original uploaded assets, URLs, and delivered video from a conversation."""
    conv = await db.get(Conversation, conversation_id)
    if conv is None or conv.user_id != owner_id:
        raise HTTPException(status_code=404, detail="Conversation not found.")
    if conv.project_id is None:
        raise HTTPException(status_code=400, detail="Conversation is not linked to a video project.")

    # 1. Opening user prompt (earliest non-retracted user message with content)
    msgs = (
        await db.scalars(
            select(Message)
            .where(
                Message.conversation_id == conv.id,
                Message.role == "user",
            )
            .order_by(asc(Message.seq), asc(Message.created_at))
            .limit(20)
        )
    ).all()

    initial_prompt = ""
    urls: list[str] = []
    for msg in msgs:
        if msg.turn_state == "retracted":
            continue
        cleaned = clean_prompt_for_display(msg.content)
        if cleaned and not initial_prompt:
            initial_prompt = cleaned
        for u in _extract_urls_from_text(msg.content or ""):
            if u not in urls:
                urls.append(u)

    # 2. Original uploaded project assets + associated snapshots
    assets = (
        await db.scalars(
            select(Asset)
            .where(
                Asset.project_id == conv.project_id,
                Asset.user_id == owner_id,
            )
            .order_by(asc(Asset.created_at))
        )
    ).all()

    asset_ids = [a.id for a in assets]
    snap_by_asset: dict[UUID, SourceSnapshot] = {}
    if asset_ids:
        snaps = (
            await db.scalars(
                select(SourceSnapshot)
                .where(
                    SourceSnapshot.owner_id == owner_id,
                    SourceSnapshot.asset_id.in_(asset_ids),
                )
                .order_by(desc(SourceSnapshot.captured_at))
            )
        ).all()
        for snap in snaps:
            if snap.asset_id and snap.asset_id not in snap_by_asset:
                snap_by_asset[snap.asset_id] = snap

    raw_videos: list[ExtractedMediaItem] = []
    raw_images: list[ExtractedMediaItem] = []
    for asset in assets:
        snap = snap_by_asset.get(asset.id)
        meta = (snap.meta if snap else None) or asset.meta or {}
        w, h = _dimensions_from_meta(meta)
        aspect = _aspect_label(w, h) if (w and h) else None
        if asset.type == AssetType.VIDEO:
            dur = float(asset.duration_seconds) if asset.duration_seconds else None
            if dur is None and snap and snap.duration_ticks:
                dur = round(snap.duration_ticks / DEFAULT_TIMEBASE, 2)
            raw_videos.append(
                ExtractedMediaItem(
                    kind="video",
                    asset_id=asset.id,
                    snapshot_id=snap.id if snap else None,
                    title=asset.display_name,
                    width=w,
                    height=h,
                    aspect=aspect,
                    duration_seconds=dur,
                )
            )
        elif asset.type == AssetType.IMAGE:
            raw_images.append(
                ExtractedMediaItem(
                    kind="image",
                    asset_id=asset.id,
                    snapshot_id=snap.id if snap else None,
                    title=asset.display_name,
                    width=w,
                    height=h,
                    aspect=aspect,
                )
            )
        elif asset.type == AssetType.WEB_PAGE:
            raw_url = str((asset.meta or {}).get("url") or asset.file_url or "").strip()
            if raw_url.startswith(("http://", "https://")) and raw_url not in urls:
                urls.append(raw_url)

    # Also collect project-level PageReading URLs (for website-to-film conversations)
    readings = (
        await db.scalars(
            select(PageReading)
            .where(PageReading.project_id == conv.project_id)
            .order_by(asc(PageReading.fetched_at))
            .limit(5)
        )
    ).all()
    for rd in readings:
        if rd.url and rd.url not in urls:
            urls.append(rd.url)

    # Also check slide-page snapshots generated from uploaded PDFs/slides (if no raw photos yet)
    if len(raw_images) < 4:
        proj_img_snaps = (
            await db.scalars(
                select(SourceSnapshot)
                .where(
                    SourceSnapshot.owner_id == owner_id,
                    SourceSnapshot.origin_project_id == conv.project_id,
                    SourceSnapshot.kind == "image",
                )
                .order_by(asc(SourceSnapshot.captured_at))
                .limit(8)
            )
        ).all()
        known_snap_ids = {img.snapshot_id for img in raw_images if img.snapshot_id}
        for snap in proj_img_snaps:
            if snap.id in known_snap_ids:
                continue
            src_origin = str((snap.meta or {}).get("origin") or (snap.meta or {}).get("source") or "")
            # Prefer uploaded slide/page captures over AI-generated mid-production frames
            if src_origin in {"slide_page", "pdf_page", "web_screenshot", "upload"} or snap.asset_id is not None:
                w, h = _dimensions_from_meta(snap.meta)
                raw_images.append(
                    ExtractedMediaItem(
                        kind="image",
                        asset_id=snap.asset_id,
                        snapshot_id=snap.id,
                        title=(snap.meta or {}).get("filename"),
                        width=w,
                        height=h,
                        aspect=_aspect_label(w, h) if (w and h) else None,
                    )
                )
                known_snap_ids.add(snap.id)

    # 3. Delivered final video Output
    output_stmt = select(Output).where(
        Output.project_id == conv.project_id,
        Output.archived_at.is_(None),
        Output.render_status == RenderStatus.COMPLETED,
    )
    if output_id is not None:
        output_stmt = output_stmt.where(Output.id == output_id)
    else:
        output_stmt = output_stmt.order_by(desc(Output.created_at))

    outputs = (await db.scalars(output_stmt.limit(20))).all()
    # When no explicit output_id is given, prefer master exports over derived platform variants.
    ordered_outputs = (
        outputs
        if output_id is not None
        else [
            *[o for o in outputs if not (o.payload or {}).get("parent_output_id")],
            *[o for o in outputs if (o.payload or {}).get("parent_output_id")],
        ]
    )
    final_output: ExtractedFinalOutput | None = None
    for out in ordered_outputs:
        files = out.files if isinstance(out.files, dict) else {}
        video_key = files.get("video")
        if isinstance(video_key, str) and video_key.strip():
            wi, hi, dur_s = _output_dimensions_and_duration(out)
            pub = out.publishing if isinstance(out.publishing, dict) else {}
            existing_snap = await db.scalar(
                select(SourceSnapshot)
                .where(
                    SourceSnapshot.owner_id == owner_id,
                    SourceSnapshot.kind == "video",
                    SourceSnapshot.storage_key == video_key.strip(),
                )
                .order_by(desc(SourceSnapshot.captured_at))
                .limit(1)
            )
            final_output = ExtractedFinalOutput(
                output_id=out.id,
                video_storage_key=video_key.strip(),
                title=pub.get("title") or conv.title,
                width=wi,
                height=hi,
                aspect=_aspect_label(wi, hi),
                duration_seconds=dur_s,
                snapshot_id=existing_snap.id if existing_snap else None,
            )
            break

    return ConversationShowcaseContext(
        conversation_id=conv.id,
        project_id=conv.project_id,
        conversation_title=conv.title,
        initial_prompt=initial_prompt or (conv.title or ""),
        raw_videos=raw_videos,
        raw_images=raw_images,
        source_urls=urls,
        final_output=final_output,
    )


async def _resolve_template_for_packaging(
    db: AsyncSession,
    *,
    owner_id: UUID,
    template_id: UUID | None,
    template_slug: str | None,
    recommended_slug: str,
) -> CompositionTemplate:
    if template_id is not None:
        tpl = await get_accessible_template(db, owner_id=owner_id, template_id=template_id)
        if tpl is None:
            raise HTTPException(status_code=404, detail="Template not found.")
        return tpl

    slug = (template_slug or recommended_slug).strip()
    row = await db.scalar(
        select(CompositionTemplate)
        .where(
            CompositionTemplate.slug == slug,
            (CompositionTemplate.owner_id == owner_id) | (CompositionTemplate.visibility == "public"),
        )
        .limit(1)
    )
    if row is None:
        raise HTTPException(
            status_code=404,
            detail=f"Showcase template '{slug}' is not persisted yet. Run build_showcase_wrapper_templates.py --persist first.",
        )
    return row


async def package_conversation_with_template(
    db: AsyncSession,
    *,
    owner_id: UUID,
    conversation_id: UUID,
    template_id: UUID | None = None,
    template_slug: str | None = None,
    output_id: UUID | None = None,
    target_project_id: UUID | None = None,
    workspace_source_id: UUID | None = None,
    workspace_asset_id: UUID | None = None,
    text_overrides: dict[str, str] | None = None,
    slot_overrides: list[dict[str, Any]] | None = None,
    composition_name: str | None = None,
) -> dict[str, Any]:
    """Extract inputs + final film from a conversation and instantiate a showcase template in one call."""
    ctx = await extract_conversation_showcase_context(
        db,
        owner_id=owner_id,
        conversation_id=conversation_id,
        output_id=output_id,
    )
    if ctx.final_output is None:
        raise HTTPException(
            status_code=400,
            detail="This conversation has no completed video export yet. Export a video first before packaging.",
        )

    has_workspace = workspace_source_id is not None or workspace_asset_id is not None
    rec = recommend_showcase_template(ctx, has_workspace_recording=has_workspace)
    tpl = await _resolve_template_for_packaging(
        db,
        owner_id=owner_id,
        template_id=template_id,
        template_slug=template_slug,
        recommended_slug=rec.recommended_slug,
    )

    # Ensure a target project exists (defaults to creating a clean showcase packaging project)
    if target_project_id is not None:
        target_project = await db.get(Project, target_project_id)
        if target_project is None or target_project.user_id != owner_id:
            raise HTTPException(status_code=404, detail="Target project not found.")
    else:
        base_title = ctx.conversation_title or ctx.initial_prompt[:40] or "Showcase"
        target_project = Project(
            user_id=owner_id,
            title=f"展示包装 · {base_title}",
            title_user_edited=True,
            language=_infer_locale(base_title),
            status=ProjectStatus.DRAFT,
        )
        db.add(target_project)
        await db.flush()

    final_snap = await _ensure_output_video_snapshot(
        db,
        owner_id=owner_id,
        project_id=target_project.id,
        final_output=ctx.final_output,
    )
    ctx.final_output.snapshot_id = final_snap.id

    slots = list((tpl.blueprint or {}).get("slots") or [])
    bindings = build_conversation_slot_bindings(
        slots,
        ctx,
        final_snapshot_id=final_snap.id,
        workspace_source_id=workspace_source_id,
        workspace_asset_id=workspace_asset_id,
        text_overrides=text_overrides,
        slot_overrides=slot_overrides,
    )

    inst = await instantiate_template_record(
        db,
        owner_id=owner_id,
        project=target_project,
        template=tpl,
        name=composition_name or f"{tpl.name_zh or tpl.name} · {ctx.conversation_title or 'Showcase'}",
        slot_bindings=bindings,
        propagate_shared=True,
    )
    await db.commit()
    return {
        **inst,
        "project_id": str(target_project.id),
        "template_slug": tpl.slug,
        "recommendation": rec.to_dict(),
        "extracted": ctx.to_dict(),
        "applied_bindings": bindings,
    }
