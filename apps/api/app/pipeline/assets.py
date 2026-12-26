"""Asset creation helpers for non-route callers.

The upload routes own the client-driven creation path; this module is the
seat for server-originated assets — chat-declared source text promoted to a
first-class transcript asset, and user-named URLs promoted to WEB_PAGE
assets (the capture half of the "URL → asset" recipe).
"""

import hashlib
from typing import Any
from urllib.parse import urlparse
from uuid import UUID

import structlog
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.schemas import AssetStatus, AssetType
from app.models.tables import Asset, now_utc
from app.providers.storage import get_upload_path, save

logger = structlog.get_logger()


def _material_title(text: str) -> str:
    """Derive a human title from the pasted text: first non-empty line,
    truncated. Never the fake "prompt.txt" of the retired composer shim."""
    first_line = next(
        (line.strip() for line in text.splitlines() if line.strip()), ""
    )
    return (first_line[:40] + "…") if len(first_line) > 40 else (first_line or "transcript")


def asset_text_content(asset: Asset) -> str:
    """The asset's text content — ONE seat (ADR-113 §1): ``transcript`` (ASR
    yield) before ``extracted_text`` (extraction/paste yield). Every reader
    (processing chain / prompt assembly / display derivation) funnels
    through here; the two opposite fallback orders that grew across the
    codebase are retired."""
    return (asset.transcript or asset.extracted_text) or ""


async def create_transcript_asset_from_text(
    db: AsyncSession,
    project_id: UUID,
    user_id: UUID,
    text: str,
) -> Asset:
    """Persist user-declared material text as a TRANSCRIPT asset.

    The bytes land in object storage like any upload (the key passes the same
    project+user prefix check), and ``extracted_text`` is set directly with
    status COMPLETED — the text is already here, so there is nothing for the
    worker to extract. Flush-only: the caller commits with its turn.
    """
    key = await get_upload_path(project_id, user_id, "transcript.txt")
    payload = text.encode("utf-8")
    await save(key, payload, content_type="text/plain")
    asset = Asset(
        user_id=user_id,
        project_id=project_id,
        type=AssetType.TRANSCRIPT,
        file_url=key,
        title=_material_title(text),
        extracted_text=text,
        processing_status=AssetStatus.COMPLETED,
        # Stamped at creation (this path bypasses the worker): the content-
        # addressing key the understanding digest builds on (期 1 前移).
        meta={"content_sha256": hashlib.sha256(payload).hexdigest()},
    )
    db.add(asset)
    await db.flush()
    return asset


def _url_title(url: str) -> str:
    """The birth title derived from the URL itself (host + path, truncated)
    — the page's own title lands in ``meta.research.title`` only after
    capture, and the birth title never retro-mutates (a stable label beats
    a stale card)."""
    parsed = urlparse(url)
    host = parsed.hostname or ""
    path = parsed.path if parsed.path not in ("", "/") else ""
    base = host + path
    return (base[:60] + "…") if len(base) > 60 else (base or url[:60])


async def create_web_page_asset_from_url(
    db: AsyncSession,
    project_id: UUID,
    user_id: UUID,
    url: str,
    *,
    turn_id: UUID | None = None,
    viewport: dict[str, int] | None = None,
    capture_depth: int = 0,
    parent_asset_id: str | None = None,
) -> Asset:
    """Persist a user-named URL as a WEB_PAGE asset (网页采集资产化).

    Same seat as :func:`create_transcript_asset_from_text` — but where the
    transcript's content is already in hand (born COMPLETED), capture is
    heavy (fetch + headless Chrome) and rides the queue: born PENDING with
    ``processing_requested_at`` stamped (the explicit URL IS the read
    request — 无休眠), so the worker's claim loop picks it up. No bytes
    exist at birth: ``file_url`` stays None; the screenshot lands in
    ``meta.screenshot_key`` at processing.

    The static SSRF gate runs at birth (CaptureBlocked propagates — an
    obviously-internal URL is refused at creation, not at processing); DNS
    and browser-level checks run in the capture chain.
    """
    from app.tools.research.capture import WINDOW_HEIGHT, WINDOW_WIDTH, check_url_policy  # deferred: tool seam

    check_url_policy(url)
    meta: dict[str, Any] = {
        "capture_url": url,
        "capture_depth": max(0, int(capture_depth)),
    }
    if parent_asset_id:
        meta["parent_asset_id"] = str(parent_asset_id)
    if turn_id:
        meta["turn_id"] = str(turn_id)
    if viewport is not None:
        w, h = int(viewport["width"]), int(viewport["height"])
        if (w, h) != (WINDOW_WIDTH, WINDOW_HEIGHT):
            meta["capture_viewport"] = {"width": w, "height": h}
    asset = Asset(
        user_id=user_id,
        project_id=project_id,
        type=AssetType.WEB_PAGE,
        file_url=None,
        title=_url_title(url),
        processing_status=AssetStatus.PENDING,
        processing_requested_at=now_utc(),
        meta=meta,
    )
    db.add(asset)
    await db.flush()
    return asset


async def create_web_page_assets_from_urls(
    db: AsyncSession,
    project_id: UUID,
    user_id: UUID,
    urls: list[str],
    *,
    turn_id: UUID | None = None,
) -> list[Asset]:
    """Explicit multi-URL entry: N URLs → N assets through the singular
    seat (同一 processor 循环, 零新机制). Sub-page auto-discovery (ADR-121
    B4) births through this same seat too — from the processing chain
    (``asset_processing._spawn_discovered_pages``), never from chat."""
    return [
        await create_web_page_asset_from_url(db, project_id, user_id, url, turn_id=turn_id)
        for url in urls
    ]


def web_page_capture_known(status: AssetStatus, meta: dict | None) -> bool:
    """The dedup law for a same-URL sibling: is the page genuinely KNOWN?

    - In-flight rows (PENDING/PROCESSING) count — the capture is running.
    - FAILED rows never counted — re-sending re-arms them below.
    - A COMPLETED row WITHOUT captured page views lost its browser half
      (``screenshot_failed`` — the text half alone is not the film's raw
      material, and the design preflight will reject it on
      INSUFFICIENT_VIEWS). It counts as UNKNOWN too: re-sending the link
      re-arms it through the same reset seat instead of bouncing off a
      hollow capture forever (the 2026-10-18 snappify dead-end).
    """
    if status in (AssetStatus.PENDING, AssetStatus.PROCESSING):
        return True
    if status == AssetStatus.FAILED:
        return False
    return bool((meta or {}).get("shots"))


async def create_web_page_assets_committed_from_urls(
    project_id: UUID,
    user_id: UUID,
    urls: list[str],
    *,
    turn_id: UUID | None = None,
    viewport: dict[str, int] | None = None,
    skipped_out: list[dict[str, str]] | None = None,
) -> list[UUID]:
    """Commit user-named or route-selected URL assets in their OWN transaction
    and return the newborn ids (existing captures dedupe to no id).

    Enforces configurable crawl depth (``web_capture_max_depth``) and per-site
    subpage budget (``web_capture_max_subpages_per_origin``) so model-selected
    subpage exploration stays bounded and never drills down indefinitely.
    """
    from app.chat.readiness import canonical_origin, canonical_url
    from app.config import settings
    from app.models.database import AsyncSessionLocal  # deferred: worker seat
    from app.tools.research.capture import WINDOW_HEIGHT, WINDOW_WIDTH

    def _meta_viewport(meta: dict | None) -> tuple[int, int]:
        raw = (meta or {}).get("capture_viewport")
        if isinstance(raw, dict) and raw.get("width") and raw.get("height"):
            return (int(raw["width"]), int(raw["height"]))
        return (WINDOW_WIDTH, WINDOW_HEIGHT)

    def _asset_depth(meta: dict | None) -> int:
        raw = (meta or {}).get("capture_depth")
        if isinstance(raw, int) and raw >= 0:
            return raw
        return 1 if (meta or {}).get("discovered_from") else 0

    target_vp = (
        (int(viewport["width"]), int(viewport["height"]))
        if viewport is not None
        else (WINDOW_WIDTH, WINDOW_HEIGHT)
    )

    wanted = list(dict.fromkeys(u.strip() for u in urls if u and u.strip()))
    if not wanted:
        return []
    async with AsyncSessionLocal() as session:
        rows = list(
            (
                await session.execute(
                    select(Asset).where(
                        Asset.project_id == project_id,
                        Asset.type == AssetType.WEB_PAGE,
                    )
                )
            )
            .scalars()
            .all()
        )
        known: dict[str, list[Asset]] = {}
        existing_origins: set[str] = set()
        known_depth_by_canon: dict[str, tuple[int, str | None]] = {}
        root_by_origin: dict[str, tuple[int, str]] = {}
        route_parent_by_canon: dict[str, tuple[int, str]] = {}
        subpage_canons_by_origin: dict[str, set[str]] = {}
        for a in rows:
            meta = a.meta or {}
            if meta.get("capture_plan"):
                continue
            raw_url = meta.get("capture_url")
            if not raw_url:
                continue
            canon = canonical_url(raw_url)
            if _meta_viewport(meta) == target_vp:
                known.setdefault(canon, []).append(a)
            if a.processing_status == AssetStatus.FAILED:
                continue
            orig = canonical_origin(raw_url)
            depth = _asset_depth(meta)
            parent_id = str(meta.get("parent_asset_id") or meta.get("discovered_from") or "") or None
            if orig:
                existing_origins.add(orig)
                prev_root = root_by_origin.get(orig)
                if prev_root is None or depth < prev_root[0]:
                    root_by_origin[orig] = (depth, str(a.id))
                if depth >= 1:
                    subpage_canons_by_origin.setdefault(orig, set()).add(canon)
            prev_known = known_depth_by_canon.get(canon)
            if prev_known is None or depth < prev_known[0]:
                known_depth_by_canon[canon] = (depth, parent_id)
            for route in meta.get("site_routes") or []:
                route_url = route.get("url") if isinstance(route, dict) else None
                if not isinstance(route_url, str) or not route_url:
                    continue
                route_canon = canonical_url(route_url)
                prev_parent = route_parent_by_canon.get(route_canon)
                if prev_parent is None or depth < prev_parent[0]:
                    route_parent_by_canon[route_canon] = (depth, str(a.id))

        created: list[UUID] = []
        for url in wanted:
            canon = canonical_url(url)
            siblings = known.pop(canon, [])
            if any(
                web_page_capture_known(a.processing_status, a.meta)
                for a in siblings
            ):
                continue  # live or genuinely captured — the URL is known
            if siblings:
                # A not-known capture (FAILED, or COMPLETED without page
                # views) is NOT "known": re-sending the link is the
                # documented recovery ("re-send the link to re-capture"), so
                # re-arm the dead row through the ONE reset seat (status +
                # counter + error move together — a status-only flip would
                # re-fail terminally on the next tick) instead of birthing a
                # duplicate row.
                from app.pipeline.asset_processing import reset_asset_processing

                for a in siblings:
                    reset_asset_processing(a)
                    if turn_id and not (a.meta or {}).get("turn_id"):
                        a.meta = {**(a.meta or {}), "turn_id": str(turn_id)}
                created.extend(UUID(str(a.id)) for a in siblings)
                continue

            orig = canonical_origin(url)
            if canon in known_depth_by_canon:
                # Viewport re-capture of an already-captured URL keeps its depth & budget.
                capture_depth, parent_asset_id = known_depth_by_canon[canon]
            elif not orig or orig not in existing_origins:
                # First capture(s) for this origin in the project are entry pages (depth 0).
                capture_depth, parent_asset_id = 0, None
            else:
                if canon in route_parent_by_canon:
                    parent_depth, parent_asset_id = route_parent_by_canon[canon]
                else:
                    parent_depth, parent_asset_id = root_by_origin[orig]
                capture_depth = parent_depth + 1
                if capture_depth > settings.web_capture_max_depth:
                    if skipped_out is not None:
                        skipped_out.append({
                            "url": url,
                            "reason": "max_depth_reached",
                            "error": (
                                f"capture depth {capture_depth} exceeds configured max depth "
                                f"({settings.web_capture_max_depth}); use already-captured views "
                                "or read_web_page for lightweight read-only text"
                            ),
                        })
                    continue
                origin_subpages = subpage_canons_by_origin.setdefault(orig, set())
                if (
                    canon not in origin_subpages
                    and len(origin_subpages) >= settings.web_capture_max_subpages_per_origin
                ):
                    if skipped_out is not None:
                        skipped_out.append({
                            "url": url,
                            "reason": "subpage_budget_reached",
                            "error": (
                                f"per-site subpage limit reached "
                                f"({settings.web_capture_max_subpages_per_origin} subpages for {orig}); "
                                "use already-captured pages or read_web_page for lightweight read-only text"
                            ),
                        })
                    continue
                origin_subpages.add(canon)

            asset = await create_web_page_asset_from_url(
                session,
                project_id,
                user_id,
                url,
                turn_id=turn_id,
                viewport=viewport,
                capture_depth=capture_depth,
                parent_asset_id=parent_asset_id,
            )
            known_depth_by_canon[canon] = (capture_depth, parent_asset_id)
            created.append(UUID(str(asset.id)))
        await session.commit()
    return created


async def create_capture_plan_asset_committed(
    project_id: UUID,
    user_id: UUID,
    plan: Any,
) -> UUID:
    """Reuse or overwrite the single per-URL capture_plan Asset slot in this project.

    The typed plan has already been bound to a reconnaissance snapshot. A
    matching in-flight/completed plan digest is reused as-is. Otherwise, an
    idle capture_plan Asset for the same capture_url in this project is
    overwritten in-place (creating a new Asset row only when none exists yet);
    prior SourceSnapshots remain immutable via content-addressed object keys.
    """
    from app.models.database import AsyncSessionLocal
    from app.tools.research.capture import capture_plan_digest

    digest = capture_plan_digest(plan)
    async with AsyncSessionLocal() as session:
        rows = list((await session.scalars(select(Asset).where(
            Asset.project_id == project_id,
            Asset.type == AssetType.WEB_PAGE,
        ))).all())
        siblings = [row for row in rows if (row.meta or {}).get("capture_plan_digest") == digest]
        for row in siblings:
            if row.processing_status in {AssetStatus.PENDING, AssetStatus.PROCESSING} or (
                row.processing_status == AssetStatus.COMPLETED
                and (row.meta or {}).get("shots")
            ):
                return UUID(str(row.id))
        url_slots = [
            row for row in rows
            if isinstance((row.meta or {}).get("origin"), dict)
            and (row.meta or {}).get("origin", {}).get("kind") == "capture_plan"
            and (row.meta or {}).get("capture_url") == plan.capture_url
            and row.processing_status not in {AssetStatus.PENDING, AssetStatus.PROCESSING}
        ]
        reusable = siblings[0] if siblings else (url_slots[0] if url_slots else None)
        if reusable is not None:
            from app.pipeline.asset_processing import reset_asset_processing

            asset = reusable
            reset_asset_processing(asset)
        else:
            asset = await create_web_page_asset_from_url(
                session, project_id, user_id, plan.capture_url
            )
        asset.meta = {
            "capture_url": plan.capture_url,
            "capture_plan": plan.model_dump(mode="json"),
            "capture_plan_digest": digest,
            "origin": {
                "kind": "capture_plan",
                "source_url": plan.source_url,
                "source_snapshot_id": str(plan.source_snapshot_id),
                "source_snapshot_digest": plan.source_snapshot_digest,
            },
        }
        asset_id = UUID(str(asset.id))
        await session.commit()
        return asset_id


async def project_source_language(db: AsyncSession, project) -> str | None:
    """Read the source language from existing asset facts, then the project."""
    assets = (
        await db.execute(select(Asset).where(Asset.project_id == project.id))
    ).scalars().all()
    for asset in assets:
        if asset.type in (AssetType.VIDEO, AssetType.AUDIO, AssetType.TRANSCRIPT):
            language = (asset.meta or {}).get("language")
            if language:
                return str(language)
    return project.language or None
