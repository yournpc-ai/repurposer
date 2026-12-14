"""Message-borne visual stock candidates and immutable project imports."""
from __future__ import annotations

import asyncio
import base64
import hashlib
import inspect
import io
from dataclasses import asdict
from datetime import UTC, datetime
from uuid import UUID, uuid4, uuid5

import av
from PIL import Image, ImageDraw
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.chat.service import _lock_turn_for_transcript_write, record_candidates_log
from app.editing.timing import SOURCE_TIMEBASE
from app.models.schemas import AssetStatus, AssetType, MediaInput, MediaInputType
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
        Message.turn_state.is_distinct_from("retracted"),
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
    media_type: str = "any", orientation: str = "any", turn_id: UUID | None = None,
) -> dict:
    """Commit before returning so the very next tool call can resolve this set."""
    query = query.strip()
    scope = await db.scalar(select(Conversation.id).where(
        Conversation.id == conversation_id, Conversation.project_id == project.id,
        Conversation.user_id == project.user_id,
    ))
    if scope is None:
        raise StockMediaError("stock search requires an owned project conversation")
    key_tail = f":{orientation}" if orientation != "any" else ""
    set_id = uuid5(scope, f"stock:{turn_id}:{media_type}{key_tail}:{query}") if turn_id else uuid4()
    await _lock(db, set_id)
    existing = await db.scalar(_set_query(project, conversation_id, set_id))
    if existing:
        await db.commit()
        return existing["events"][0]
    sig = inspect.signature(stock_media.search_media)
    if "orientation" in sig.parameters:
        members, unavailable = await stock_media.search_media(query, media_type, orientation=orientation)
    else:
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


def _render_stock_contact_sheet_jpeg(
    tiles: list[tuple[int, str, bytes]], *, orientation: str = "any",
) -> bytes | None:
    """Compose up to 8 numbered preview tiles into a compact JPEG contact sheet."""
    decoded: list[tuple[int, str, Image.Image]] = []
    for idx, label, raw in tiles[:8]:
        try:
            with Image.open(io.BytesIO(raw)) as pic:
                if pic.width * pic.height > 24_000_000:
                    continue
                decoded.append((idx, label, pic.convert("RGB")))
        except Exception:
            continue
    if not decoded:
        return None
    if orientation == "portrait":
        tw, th = 225, 400
    elif orientation == "square":
        tw, th = 300, 300
    else:
        tw, th = 400, 225
    cols = min(4, len(decoded))
    rows = (len(decoded) + cols - 1) // cols
    gutter = 6
    canvas = Image.new(
        "RGB",
        (cols * tw + (cols + 1) * gutter, rows * th + (rows + 1) * gutter),
        (14, 14, 16),
    )
    draw = ImageDraw.Draw(canvas)
    target_ratio = tw / th
    for pos, (member_idx, label, im) in enumerate(decoded):
        w, h = im.size
        if w / max(h, 1) > target_ratio:
            nw = max(1, int(h * target_ratio))
            im = im.crop(((w - nw) // 2, 0, (w + nw) // 2, h))
        else:
            nh = max(1, int(w / target_ratio))
            im = im.crop((0, (h - nh) // 2, w, (h + nh) // 2))
        im = im.resize((tw, th), Image.Resampling.LANCZOS)
        x = gutter + (pos % cols) * (tw + gutter)
        y = gutter + (pos // cols) * (th + gutter)
        canvas.paste(im, (x, y))
        tag = f"#{member_idx} {label[:28]}"
        badge_w = min(tw - 12, max(54, len(tag) * 7 + 14))
        draw.rectangle([x + 6, y + 6, x + 6 + badge_w, y + 26], fill=(10, 10, 12))
        draw.text((x + 12, y + 10), tag, fill=(255, 255, 255))
    buf = io.BytesIO()
    canvas.save(buf, format="JPEG", quality=82, optimize=True)
    return buf.getvalue()


async def build_stock_contact_sheet(
    members: list[dict], *, topic: str = "", orientation: str = "any",
) -> tuple[MediaInput, ...]:
    """Best-effort visual contact sheet for image candidates so the model picks by eye."""
    image_rows = [m for m in members if m.get("kind") == "image" and m.get("media_url")][:8]
    if not image_rows:
        return ()
    candidates: list[tuple[int, str, StockCandidate]] = []
    for row in image_rows:
        try:
            cand = StockCandidate(**{key: row[key] for key in StockCandidate.__dataclass_fields__})
            clean_title = cand.title.removeprefix("File:").rsplit(".", 1)[0]
            candidates.append((int(row["member_index"]), clean_title, cand))
        except Exception:
            continue
    if not candidates:
        return ()
    fetched = await asyncio.gather(
        *(stock_media.fetch_candidate_thumbnail(cand) for _, _, cand in candidates),
        return_exceptions=True,
    )
    tiles: list[tuple[int, str, bytes]] = []
    for (idx, label, _), raw in zip(candidates, fetched, strict=True):
        if isinstance(raw, (bytes, bytearray)) and raw:
            tiles.append((idx, label, bytes(raw)))
    if not tiles:
        return ()
    jpeg = await asyncio.to_thread(_render_stock_contact_sheet_jpeg, tiles, orientation=orientation)
    if not jpeg:
        return ()
    shown = ", ".join(f"#{idx}" for idx, _, _ in tiles)
    caption = (
        f"Visual contact sheet for stock search '{topic}' ({shown}). "
        "Inspect composition, lighting, watermark cleanliness, and subject fit visually, "
        "then pass the chosen member_index to import_stock_media."
    )
    return (
        MediaInput(
            type=MediaInputType.IMAGE,
            mime="image/jpeg",
            caption=caption,
            data_url="data:image/jpeg;base64," + base64.b64encode(jpeg).decode("ascii"),
        ),
    )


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
    _prefetched: tuple[bytes, str, str] | None = None,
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

    if _prefetched is not None:
        data, suffix, mime = _prefetched
    else:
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


async def import_stock_candidates_batch(
    db: AsyncSession, *, project: Project, conversation_id: UUID, candidate_set_id: UUID,
    member_indices: list[int], turn_id: UUID | None = None,
) -> dict:
    """Concurrently download & decode multiple stock members from one saved set, then persist."""
    unique_indices = list(dict.fromkeys(member_indices))
    archive = await db.scalar(_set_query(project, conversation_id, candidate_set_id))
    if not archive:
        raise StockMediaError("no persisted stock candidate set in this project conversation")
    event = archive["events"][0]

    # Resolve all requested members upfront; skip network download for already-imported assets.
    resolved: list[tuple[int, StockCandidate, bool]] = []
    for idx in unique_indices:
        member = _resolve_member(event, candidate_set_id, idx)
        asset_id = uuid5(project.id, f"stock:{candidate_set_id}:{idx}")
        already_exists = (await db.get(Asset, asset_id)) is not None
        resolved.append((idx, member, already_exists))

    sem = asyncio.Semaphore(6)

    async def _prefetch(idx: int, member: StockCandidate) -> tuple[int, tuple[bytes, str, str] | Exception]:
        async with sem:
            try:
                current = await stock_media.refresh_candidate(member)
                data = await stock_media.download_candidate(current)
                suffix, mime = await asyncio.to_thread(_media_format, data, member.kind)
                return idx, (data, suffix, mime)
            except Exception as exc:  # noqa: BLE001
                return idx, exc

    prefetch_tasks = [_prefetch(idx, member) for idx, member, exists in resolved if not exists]
    prefetched_map: dict[int, tuple[bytes, str, str] | Exception] = {}
    if prefetch_tasks:
        for idx, res in await asyncio.gather(*prefetch_tasks):
            prefetched_map[idx] = res

    imported: list[dict] = []
    failed: list[dict] = []
    for idx, _member, exists in resolved:
        pf = prefetched_map.get(idx)
        if isinstance(pf, Exception):
            failed.append({"member_index": idx, "error": str(pf) or type(pf).__name__})
            continue
        try:
            facts = await import_stock_candidate(
                db, project=project, conversation_id=conversation_id,
                candidate_set_id=candidate_set_id, member_index=idx, turn_id=turn_id,
                _prefetched=None if exists else pf,
            )
            imported.append(facts)
        except StockMediaError as exc:
            failed.append({"member_index": idx, "error": str(exc)})
    if not imported and failed:
        raise StockMediaError(f"batch stock import failed: {failed[0]['error']}")
    return {
        "candidate_set_id": str(candidate_set_id),
        "imported": imported,
        **({"failed": failed} if failed else {}),
    }
