"""Owner-scoped immutable SourceSnapshot registration; no storage/provider IO.

The application preparation seam supplies pinned bytes/manifest facts.
Composition bindings are still written only by apply_composition_edits.
"""
from __future__ import annotations

from datetime import datetime
import re
from typing import Any
from uuid import UUID, uuid5

from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.ids import source_snapshot_id
from app.models.tables import Asset, SourceSnapshot


def video_has_audio_stream(meta: dict | None) -> bool:
    meta = meta or {}
    has_audio = (meta.get("media") or {}).get("has_audio", meta.get("has_audio"))
    if has_audio is not None:
        return has_audio is True
    profile = meta.get("audio_profile")
    return isinstance(profile, dict) and (profile.get("duration_s") or 0) > 0


def is_catalog_music_snapshot(snapshot: SourceSnapshot) -> bool:
    """Return True for asset-less library music snapshots (catalog-scoped, reusable across the owner's projects)."""
    if snapshot.asset_id is not None or snapshot.kind != "audio":
        return False
    music_meta = (snapshot.meta or {}).get("music")
    return isinstance(music_meta, dict) and bool(music_meta.get("music_id"))


def snapshot_accessible_in_project(
    snapshot: SourceSnapshot | None,
    *,
    owner_id: UUID,
    project_id: UUID,
    kind: str | tuple[str, ...] | set[str] | frozenset[str] | None = None,
) -> bool:
    """Authorize a SourceSnapshot for use in ``project_id``.

    Project-scoped media (uploaded assets and project-local derivatives) stay
    strictly isolated to ``origin_project_id == project_id``. Asset-less library
    music/3D model snapshots belong to the owner's reusable catalog, never a single project.
    """
    if snapshot is None or snapshot.owner_id != owner_id:
        return False
    if kind is not None:
        if isinstance(kind, str):
            if snapshot.kind != kind:
                return False
        elif snapshot.kind not in kind:
            return False
    if snapshot.origin_project_id == project_id:
        return True
    return (
        snapshot.asset_id is not None
        and snapshot.storage_key.startswith(f"{owner_id}/library/{snapshot.asset_id}/")
    ) or (
        snapshot.kind == "model_3d"
        and snapshot.storage_key.startswith(f"{owner_id}/library/models3d/")
    ) or is_catalog_music_snapshot(snapshot)


async def register_snapshot(
    db: AsyncSession,
    *,
    owner_id: UUID,
    asset: Asset | None,
    kind: str,
    storage_key: str,
    digest: str,
    duration_ticks: int | None,
    meta: dict[str, Any],
    captured_at: datetime,
    identity: UUID | None = None,
    origin_project_id: UUID | None = None,
) -> SourceSnapshot:
    """Pin source bytes and metadata. An explicit identity distinguishes derived captures of one asset."""
    if asset is not None and asset.user_id != owner_id:
        raise PermissionError("snapshot source belongs to another user")
    project_id = origin_project_id or (asset.project_id if asset is not None else None)
    anchor = identity or (asset.id if asset is not None else None)
    if anchor is None:
        raise ValueError("an asset-less snapshot requires a stable identity")
    snapshot_id = source_snapshot_id(owner_id, anchor, kind, digest)
    existing = await db.get(SourceSnapshot, snapshot_id)
    if existing is None:
        row = SourceSnapshot(
            id=snapshot_id, owner_id=owner_id, asset_id=asset.id if asset is not None else None,
            origin_project_id=project_id, kind=kind, storage_key=storage_key, digest=digest,
            duration_ticks=duration_ticks, meta=meta, captured_at=captured_at,
        )
        try:
            async with db.begin_nested():
                db.add(row)
                await db.flush()
            return row
        except IntegrityError as exc:
            if getattr(exc.orig, "sqlstate", None) != "23505":
                raise
            existing = await db.get(SourceSnapshot, snapshot_id)
            if existing is None:
                raise
    if (
        existing.owner_id != owner_id or existing.asset_id != (asset.id if asset is not None else None)
        or (asset is not None and existing.origin_project_id != project_id)
        or existing.kind != kind or existing.storage_key != storage_key or existing.digest != digest
        or existing.duration_ticks != duration_ticks or existing.meta != meta
    ):
        raise ValueError(f"source snapshot identity collision at {snapshot_id}")
    return existing


async def register_web_view_snapshot(
    db: AsyncSession,
    *,
    owner_id: UUID,
    web_snapshot: SourceSnapshot,
    view_id: str,
) -> SourceSnapshot:
    """Register one captured PNG view as an ordinary owner-scoped image.

    The view is resolved from the web snapshot itself; its existing storage key
    and byte digest are reused without storage IO, recapture or a second Asset.
    """
    if web_snapshot.owner_id != owner_id:
        raise PermissionError("web snapshot source belongs to another user")
    if web_snapshot.kind != "web":
        raise ValueError("web-view derivatives require a web SourceSnapshot")
    matches = [
        view for view in (web_snapshot.meta or {}).get("views") or []
        if view.get("view_id") == view_id
    ]
    if len(matches) != 1:
        raise ValueError(f"web snapshot must contain exactly one view {view_id!r}")
    view = matches[0]
    storage_key = view.get("storage_key")
    digest = view.get("digest")
    if not isinstance(storage_key, str) or not storage_key.strip():
        raise ValueError(f"web view {view_id!r} lacks immutable PNG storage")
    if not isinstance(digest, str) or not re.fullmatch(r"[0-9a-f]{64}", digest):
        raise ValueError(f"web view {view_id!r} lacks its exact PNG digest")
    dimensions = {}
    for key in ("width", "height"):
        value = view.get(key)
        if isinstance(value, bool) or not isinstance(value, int) or value <= 0:
            raise ValueError(f"web view {view_id!r} lacks positive pixel dimensions")
        dimensions[key] = value
    content_type = view.get("content_type") or "image/png"
    if content_type != "image/png":
        raise ValueError(f"web view {view_id!r} is not a captured PNG")
    meta = {
        "origin": "web_view",
        "web_snapshot_id": str(web_snapshot.id),
        "view_id": view_id,
        "state_id": view.get("state_id"),
        "output_id": view.get("output_id"),
        "artifact_role": view.get("artifact_role") or "view",
        "paired_view_id": view.get("paired_view_id"),
        "target_id": view.get("target_id"),
        "target_ids": view.get("target_ids"),
        "target_element_id": view.get("target_element_id"),
        "member_id": view.get("member_id"),
        "transparent": view.get("transparent"),
        "content_type": content_type,
        **dimensions,
    }
    if view.get("device_scale_factor") is not None:
        meta["device_scale_factor"] = view["device_scale_factor"]
    identity = uuid5(
        UUID(int=0),
        f"web-view:{web_snapshot.id}:{view_id}:{digest}",
    )
    return await register_snapshot(
        db,
        owner_id=owner_id,
        asset=None,
        origin_project_id=web_snapshot.origin_project_id,
        identity=identity,
        kind="image",
        storage_key=storage_key,
        digest=digest,
        duration_ticks=None,
        meta=meta,
        captured_at=web_snapshot.captured_at,
    )


