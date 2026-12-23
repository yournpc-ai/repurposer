"""Bounded, source-local evidence shared by project projection and explicit reads."""

from __future__ import annotations

import hashlib
from typing import Any
from uuid import UUID

from app.models.schemas import AssetStatus, AssetType
from app.models.tables import Asset, SourceSnapshot
from app.pipeline.assets import asset_text_content

DOCUMENTS = {AssetType.TRANSCRIPT, AssetType.PAST_MATERIAL, AssetType.SLIDES}
MEDIA = {AssetType.VIDEO, AssetType.AUDIO}
CATALOG_SIZE = 24


def accessible_asset(owner_id: UUID, project_id: UUID, *, library_ids):
    """Match the same project or explicitly selected library assets on every path."""
    library = Asset.id.in_(library_ids) & Asset.project_id.is_(None) & Asset.persona_id.is_(None)
    return (Asset.user_id == owner_id) & ((Asset.project_id == project_id) | library)


def _word_text(meta: dict) -> str:
    # Older snapshots freeze only the word axis. Never substitute a live asset's
    # transcript for the text of an immutable snapshot.
    words = meta.get("words") or []
    return "".join(str(w.get("word") or "") for w in words if isinstance(w, dict)).strip()


def _asset_text(asset: Asset) -> tuple[str, str]:
    text = asset_text_content(asset)
    if text.strip():
        return ("transcript" if asset.transcript else "extracted_text"), text
    meta = asset.meta or {}
    if asset.type in MEDIA:
        return "words", _word_text(meta)
    if asset.type in DOCUMENTS:
        for field in ("text", "content", "transcript"):
            value = meta.get(field)
            if isinstance(value, str) and value.strip():
                return field, value
        for field in ("slides", "segments"):
            items = (asset.slide_pages or meta.get(field)) if field == "slides" else meta.get(field)
            if isinstance(items, list):
                value = "\n".join(
                    str(item.get("text") or item.get("content") or "")
                    for item in items
                    if isinstance(item, dict)
                )
                if value.strip():
                    return field, value
    return "text", ""


def text_window(layer: str, text: str, limit: int, offset: int = 0) -> dict[str, Any]:
    if not text.strip():
        return {"status": "missing"}
    if offset >= len(text):
        raise ValueError("offset is outside this source text")
    end = min(len(text), offset + limit)
    return {
        "status": "available",
        "layer": layer,
        "text_sha256": hashlib.sha256(text.encode()).hexdigest(),
        "text": text[offset:end],
        "offset": offset,
        "total_chars": len(text),
        "truncated": offset > 0 or end < len(text),
        **({"next_offset": end} if end < len(text) else {}),
    }


def asset_record(asset: Asset, *, limit: int = 800, offset: int = 0, edited: bool = False) -> dict:
    meta = asset.meta or {}
    row = {
        "asset_id": str(asset.id),
        "type": str(asset.type),
        "name": asset.display_name,
        "status": str(asset.processing_status),
        "scope": "project" if asset.project_id else "library",
    }
    for key in ("language", "reference_role", "content_sha256"):
        if meta.get(key):
            row[key] = meta[key]
    if asset.duration_seconds is not None:
        row["duration_seconds"] = asset.duration_seconds
    if asset.type in MEDIA:
        row.update(audio_available_to_model=False, word_count=len(meta.get("words") or []))
    if asset.type == AssetType.WEB_PAGE and meta.get("capture_url"):
        row["url"] = meta["capture_url"]
    if asset.processing_status != AssetStatus.COMPLETED:
        row["evidence"] = {"status": row["status"]}
        return row
    if asset.type == AssetType.SLIDES and asset.slide_pages:
        row["page_count"] = len(asset.slide_pages)
    if asset.edited_transcript is not None:
        row["has_edited_text"] = True
    if asset.type in MEDIA | DOCUMENTS | {AssetType.WEB_PAGE}:
        layer, text = ("edited", asset.edited_transcript or "") if edited else _asset_text(asset)
        row["evidence"] = text_window(layer, text, limit, offset)
        if (
            not text
            and not edited
            and asset.type in DOCUMENTS
            and isinstance(meta.get("summary"), str)
        ):
            row["derived_summary"] = text_window("summary", meta["summary"], min(limit, 300))
    return row


def snapshot_evidence(snapshot: SourceSnapshot, *, limit: int = 800, offset: int = 0) -> dict:
    meta = snapshot.meta or {}
    if snapshot.kind == "web":
        from app.tools.video.preparation import frozen_source_lines

        return text_window(
            "citable_lines",
            "\n".join(line["text"] for line in frozen_source_lines(snapshot)),
            limit,
            offset,
        )
    if meta.get("transcript"):
        return text_window("transcript", meta["transcript"], limit, offset)
    return text_window("words", _word_text(meta), limit, offset)


def catalog(rows: list[dict]) -> list[dict]:
    """Divide the excerpt budget across sources, independently of their order."""
    count = sum(bool((row.get("evidence") or {}).get("text")) for row in rows)
    limit = min(800, 6000 // max(1, count))
    result = []
    for row in rows:
        entry = {
            k: row[k]
            for k in (
                "asset_id",
                "type",
                "name",
                "status",
                "scope",
                "reference_role",
                "content_sha256",
                "language",
                "duration_seconds",
                "word_count",
                "audio_available_to_model",
                "audio_profile",
                "page_count",
                "evidence",
                "has_edited_text",
                "text_snapshot_id",
                "url",
            )
            if row.get(k) is not None
        }
        evidence = row.get("evidence") or {}
        if len(evidence.get("text", "")) > limit:
            entry["evidence"] = {
                **evidence,
                "text": evidence["text"][:limit],
                "truncated": True,
                "next_offset": limit,
            }
        result.append(entry)
    return result


def word_window(snapshot: SourceSnapshot, offset: int = 0, limit: int = 600) -> dict:
    from app.editing.source_selection import source_sentences

    raw = (snapshot.meta or {}).get("words")
    if not raw:
        return {"available": False, "status": "missing", "words": []}
    try:
        sentences = source_sentences(raw, duration_ticks=snapshot.duration_ticks)
    except (TypeError, ValueError, OverflowError):
        return {"available": False, "status": "unusable", "words": []}
    words = [word for sentence in sentences for word in sentence.words]
    if offset >= len(words):
        raise ValueError("offset is outside the available word axis")
    end = min(len(words), offset + limit)
    return {
        "available": True,
        "clock": "source_seconds",
        "snapshot_id": str(snapshot.id),
        "provenance": snapshot.meta.get("word_provenance") or "unspecified",
        "scope": "Source word boundaries, not stress or film time. Check the selected take, trim, placement and rate. Approximate if unverified.",
        "words": words[offset:end],
        "offset": offset,
        "total_words": len(words),
        "truncated": bool(offset or end < len(words)),
        **({"next_offset": end} if end < len(words) else {}),
    }
