"""Message-borne visual stock candidates and immutable project imports."""
from __future__ import annotations

import asyncio
import hashlib
import io
from dataclasses import asdict
from datetime import UTC, datetime
from uuid import UUID, uuid4, uuid5

import av
from PIL import Image
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.chat.service import _lock_turn_for_transcript_write, record_candidates_log
from app.editing.timing import SOURCE_TIMEBASE
from app.models.schemas import AssetStatus, AssetType
from app.models.tables import Asset, Conversation, Message, Project, SourceSnapshot
from app.providers import stock_media, storage
from app.providers.stock_media import StockCandidate, StockMediaError
from app.tools.video.preparation import (
    snapshot_image_asset,
    snapshot_video_asset,
    store_source_bytes,
)


def _set_query(project, conversation_id, set_id):
    return select(Message.intent).join(Conversation).where(
        Conversation.id == conversation_id, Conversation.project_id == project.id,
        Conversation.user_id == project.user_id, Message.role == "assistant",
        Message.intent["type"].astext == "candidates_log",
        Message.intent["ref"].astext == f"stock:{set_id}",
    )


async def _lock(db, identifier):
    await db.execute(select(func.pg_advisory_xact_lock(
        int.from_bytes(identifier.bytes[:8], "big", signed=True),
    )))


async def _fence_turn(db, turn_id, conversation_id):
    if turn_id is not None:
        opening = await _lock_turn_for_transcript_write(db, turn_id)
        if opening.conversation_id != conversation_id or opening.role != "user":
            raise StockMediaError("stock write is outside the current opening")


async def search_stock_candidates(
    db: AsyncSession, *, project: Project, conversation_id: UUID, query: str,
    media_type: str = "any", turn_id: UUID | None = None,
) -> dict:
    """Commit before returning so the very next tool call can resolve this set."""
    query = query.strip()
    scope = await db.scalar(select(Conversation.id).where(
        Conversation.id == conversation_id, Conversation.project_id == project.id,
        Conversation.user_id == project.user_id,
    ))
    if scope is None:
        raise StockMediaError("stock search requires an owned project conversation")
    set_id = uuid5(scope, f"stock:{turn_id}:{media_type}:{query}") if turn_id else uuid4()
    await _lock(db, set_id)
    existing = await db.scalar(_set_query(project, conversation_id, set_id))
    if existing:
        await db.commit()
        return existing["events"][0]
    members, unavailable = await stock_media.search_media(query, media_type)
    payload = {
        "kind": "stock_set", "candidate_set_id": str(set_id), "topic": query, "asset_id": None,
        "members": [{**asdict(m), "member_index": i, "attribution": m.attribution}
                    for i, m in enumerate(members)],
        "unavailable_providers": unavailable,
    }
    await _fence_turn(db, turn_id, conversation_id)
    await record_candidates_log(db, conversation_id, [payload], ref=f"stock:{set_id}",
                                turn_id=turn_id)
    await db.commit()
    return payload


def _resolve_member(event, set_id, index) -> StockCandidate:
    if (event.get("kind") != "stock_set" or event.get("candidate_set_id") != str(set_id)
            or type(index) is not int or not isinstance(event.get("members"), list)
            or not 0 <= index < len(event["members"])):
        raise StockMediaError("stock candidate member does not exist")
    row = event["members"][index]
    try:
        member = StockCandidate(**{key: row[key] for key in StockCandidate.__dataclass_fields__})
    except (TypeError, KeyError) as exc:
        raise StockMediaError("malformed persisted visual stock member") from exc
    if row.get("member_index") != index or row.get("attribution") != member.attribution:
        raise StockMediaError("inconsistent persisted visual stock member")
    return member


def _media_format(data: bytes, kind: str) -> tuple[str, str]:
    """Identify and decode the actual media in memory, with external protocols disabled."""
    try:
        if kind == "image":
            formats = {"JPEG": (".jpg", "image/jpeg"), "PNG": (".png", "image/png"),
                       "WEBP": (".webp", "image/webp")}
            with Image.open(io.BytesIO(data), formats=list(formats)) as pic:
                if pic.width * pic.height > 24_000_000:
                    raise StockMediaError("stock image exceeds pixel limit")
                pic.load()
                return formats[pic.format]
        with av.open(io.BytesIO(data), options={
            "format_whitelist": "mov,matroska,webm,ogg", "protocol_whitelist": "",
        }) as container:
            if not container.streams.video:
                raise StockMediaError("stock video has no video stream")
            stream = container.streams.video[0]
            if not 0 < stream.width * stream.height <= 24_000_000:
                raise StockMediaError("stock video has invalid dimensions")
            if next(container.decode(stream), None) is None:
                raise StockMediaError("stock video has no decodable frame")
            names = container.format.name.split(",")
            if "mov" in names:
                if data[8:12] == b"qt  ":
                    return ".mov", "video/quicktime"
                return ".mp4", "video/mp4"
            if "ogg" in names:
                return ".ogv", "video/ogg"
            return ".webm", "video/webm"
    except (OSError, Image.DecompressionBombError, av.error.FFmpegError) as exc:
        raise StockMediaError("stock bytes cannot be decoded as the selected media") from exc


def _import_facts(asset, snapshot):
    duration = snapshot.duration_ticks
    return {
        "asset_id": str(asset.id), "snapshot_id": str(snapshot.id), "kind": snapshot.kind,
        "title": asset.title, "snapshot_digest": snapshot.digest, "sha256": snapshot.digest,
        "duration_seconds": duration / SOURCE_TIMEBASE if duration else None,
        "origin": snapshot.meta["origin"],
    }


async def import_stock_candidate(
    db: AsyncSession, *, project: Project, conversation_id: UUID, candidate_set_id: UUID,
    member_index: int, turn_id: UUID | None = None,
) -> dict:
    archive = await db.scalar(_set_query(project, conversation_id, candidate_set_id))
    if not archive:
        raise StockMediaError("no persisted stock candidate set in this project conversation")
    member = _resolve_member(archive["events"][0], candidate_set_id, member_index)
    asset_id = uuid5(project.id, f"stock:{candidate_set_id}:{member_index}")
    origin = {**asdict(member), "kind": "stock_media", "media_kind": member.kind,
              "attribution": member.attribution, "candidate_set_id": str(candidate_set_id),
              "member_index": member_index}
    await _lock(db, asset_id)
    asset = await db.get(Asset, asset_id)
    if asset is not None:
        snapshot = await db.scalar(select(SourceSnapshot).where(
            SourceSnapshot.asset_id == asset.id, SourceSnapshot.owner_id == project.user_id,
            SourceSnapshot.origin_project_id == project.id, SourceSnapshot.kind == member.kind,
        ))
        if (snapshot is None or asset.user_id != project.user_id or asset.project_id != project.id
                or asset.type != member.kind or asset.processing_status != AssetStatus.COMPLETED):
            raise StockMediaError("stock asset identity has conflicting project or media facts")
        expected = {**origin, "sha256": snapshot.digest}
        suffix = snapshot.storage_key.rpartition(".")[2]
        upload = f"{project.user_id}/projects/{project.id}/uploads/stock-{asset_id}"
        if (snapshot.meta.get("origin") != expected or asset.meta.get("origin") != expected
                or asset.meta.get("content_sha256") != snapshot.digest
                or snapshot.storage_key != f"{storage.snapshot_dir(project.user_id, project.id)}/{snapshot.digest}.{suffix}"
                or asset.file_url != f"{upload}-{snapshot.digest}.{suffix}"):
            raise StockMediaError("stored stock provenance differs from the selected member")
        for key in (asset.file_url, snapshot.storage_key):
            if hashlib.sha256(await storage.read(key)).hexdigest() != snapshot.digest:
                raise StockMediaError("stored visual stock bytes differ from their frozen SHA-256")
        facts = _import_facts(asset, snapshot)
        await db.commit()
        return facts

    current = await stock_media.refresh_candidate(member)
    data = await stock_media.download_candidate(current)
    suffix, mime = await asyncio.to_thread(_media_format, data, member.kind)
    await _fence_turn(db, turn_id, conversation_id)
    digest = hashlib.sha256(data).hexdigest()
    origin["sha256"] = digest
    key = f"{project.user_id}/projects/{project.id}/uploads/stock-{asset_id}-{digest}{suffix}"
    await storage.save(key, data, content_type=mime)
    asset = Asset(id=asset_id, user_id=project.user_id, project_id=project.id,
                  type=AssetType(member.kind), title=member.title[:255], file_url=key,
                  processing_status=AssetStatus.COMPLETED, processed_at=datetime.now(UTC),
                  meta={"content_sha256": digest, "content_type": mime,
                        "size_bytes": len(data), "origin": origin})
    db.add(asset)
    await db.flush()
    if member.kind == "image":
        snapshot = await snapshot_image_asset(db, asset, owner_id=project.user_id)
    else:
        # Pin the actual MIME for Commons WebM/Ogg before the video preparation seam.
        if suffix in {".webm", ".ogv"}:
            await store_source_bytes(data, suffix, mime, directory=storage.snapshot_dir(project.user_id, project.id))
        snapshot = await snapshot_video_asset(db, asset, owner_id=project.user_id)
        asset.duration_seconds = round(snapshot.duration_ticks / SOURCE_TIMEBASE)
    if snapshot.digest != digest:
        raise StockMediaError("stored stock media differs from downloaded bytes")
    facts = _import_facts(asset, snapshot)
    await db.commit()
    return facts
