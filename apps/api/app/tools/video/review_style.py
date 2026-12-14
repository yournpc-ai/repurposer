"""Version-bound visual references for the independent reviewer. No proposal creation."""

from __future__ import annotations

import asyncio
import base64
import hashlib
import io
import re
from typing import Literal
from uuid import UUID

from PIL import Image
from pydantic import BaseModel, ConfigDict, Field

from app.models.schemas import MediaInput
from app.models.tables import Message, Project

MAX_REFERENCES = 2
MAX_PNG_BYTES = 2 * 1024 * 1024


class StyleComparison(BaseModel):
    model_config = ConfigDict(extra="forbid")

    style_id: str
    result: Literal["retained", "departure", "unknown", "waived"]
    frame_id: str | None = None
    match_reason: str = Field(default="", max_length=300)
    observation: str = Field(default="", max_length=400)
    waiver_message_id: str | None = None
    waiver_quote: str = Field(default="", max_length=400)


def _bounded_png(data, drawing):
    """Prefer the exact approved bytes. Bound both transmitted dimensions and size."""
    with Image.open(io.BytesIO(data), formats=["PNG"]) as image:
        if image.size != (drawing.width, drawing.height) or image.is_animated:
            raise ValueError("Invalid still")
        image.load()
        if max(image.size) <= 1280 and len(data) <= MAX_PNG_BYTES:
            return data
        image.thumbnail((704, 704), Image.Resampling.LANCZOS)
        buf = io.BytesIO()
        image.convert("RGBA").save(buf, "PNG")
        if buf.tell() > MAX_PNG_BYTES:
            raise ValueError("Oversized reference")
        return buf.getvalue()


async def load_references(db, owner_id, dossier, *, supports_images=True):
    """Only C's resolved, approved document can nominate a frame. Never search latest."""
    from app.chat.style_frames import presented_frame
    from app.tools.video.style_frames import png_bytes

    basis = dossier.get("commitments") or {}
    key = "approved" if (basis.get("approved") or {}).get("frames") else "style"
    ref = basis.get(key) or {}
    frames = ref.get("frames") or []
    if not frames:
        return []
    project = await db.get(Project, UUID(dossier["target"]["project_id"]))
    if not project or project.user_id != owner_id:
        raise ValueError("Unrelated project.")
    proposal = await db.get(Message, UUID(ref["message_id"]))
    quotes = ref["document"].get("frame_quotes") or []
    selected = [0] if len(frames) == 1 else [0, len(frames) - 1]
    rows = dossier["style_references"] = []
    images = []
    for i, frame in enumerate(frames):
        sid = frame["snapshot_id"]
        row = {
            "style_id": f"R{i + 1:02d}",
            "scope": key,
            "snapshot_id": sid,
            "approved_by": ref["approved_by"],
            "proposal_message_id": ref["message_id"],
            "original_sha256": frame["digest"],
            "planned_seconds": frame["at_seconds"],
            "document_frame_index": i,
            "status": "omitted",
        }
        rows.append(row)
        if i not in selected[:MAX_REFERENCES]:
            continue
        row["status"] = "unavailable"
        if not supports_images or not proposal or not ref.get("approved_by"):
            continue
        try:
            snap, opening, drawing = await presented_frame(
                db, project, UUID(sid), conversation_id=proposal.conversation_id
            )
            meta = snap.meta["proposal_frame"]
            if (
                proposal.turn_id != opening.id
                or meta["work_id"] != basis["work_id"]
                or meta["base_version_id"] != ref["base_version_id"]
                or meta["frame"] != frame
                or ref["document"]["frames"][i] != frame
                or sid not in (opening.intent or {}).get("frame_views", {})
            ):
                continue
            data = await asyncio.to_thread(_bounded_png, await png_bytes(snap), drawing)
        except (ValueError, OSError, KeyError, IndexError, TypeError, Image.DecompressionBombError):
            # Never replace an inaccessible or corrupt approved image with another proposal.
            continue
        row.update(status="attached", sent_sha256=hashlib.sha256(data).hexdigest())
        if i < len(quotes):
            row["quote_index"] = i
        images.append(
            MediaInput(
                type="image",
                mime="image/png",
                data_url="data:image/png;base64," + base64.b64encode(data).decode(),
                caption=(
                    f"{row['style_id']} APPROVED VISUAL REFERENCE ONLY · {key} · snapshot {sid} "
                    f"· proposed t≈{frame['at_seconds']:g}s · neither source nor film frame"
                ),
            )
        )
    return images


def _normalize(text):
    return re.sub(r"[\W_]+", "", text.casefold())


def _locate(row, dossier, execution, spec):
    """Propose a narrative position, never infer that a bound subject is actually visible."""
    ref = dossier["commitments"][row["scope"]]
    i = row["document_frame_index"]
    frame = ref["frames"][i]
    quote = ref["document"]["frame_quotes"][i] if "quote_index" in row else ""
    phrase = _normalize(quote + " " + frame["intent"])
    sources = set(frame["sources"])
    planned = row["planned_seconds"]
    candidates = []
    for clip in execution.get("executed_clips", []):
        if clip["kind"] in ("speech", "audio"):
            continue
        text = _normalize(clip.get("screen_text", ""))
        bound = sources.intersection([clip.get("snapshot_id"), *clip.get("program_sources", [])])
        if bound or (len(text) >= 2 and text in phrase):
            candidates.append(
                (3 if bound else 2, *clip["seconds"], "shared_source" if bound else "screen_text")
            )
    for word, start, end, _, timing in execution.get("words", []):
        token = _normalize(word)
        if (
            timing != "interpolated"
            and len(token) >= 2
            and token in phrase
            and token
            not in {
                "the",
                "and",
                "in",
                "to",
                "of",
                "is",
                "it",
                "for",
                "you",
                "your",
            }
        ):
            candidates.append((1, start, end, "spoken_word"))
    fps = spec["fps"]["num"] / spec["fps"]["den"]
    duration = spec["duration_frames"] / fps
    if candidates:
        _, start, end, reason = max(
            candidates, key=lambda c: (c[0], -abs((c[1] + c[2]) / 2 - planned))
        )
        t = (start + end) / 2
    elif 0 <= planned < duration:
        t, start, end, reason = (
            planned,
            max(0, planned - 0.25),
            min(duration, planned + 0.25),
            "time_only",
        )
    else:
        return None
    return {"basis": reason, "window_s": [start, end], "target_s": min(t, duration - 1 / fps)}


def style_times(dossier, execution, spec):
    for row in dossier.get("style_references", []):
        if row["status"] == "attached" and (hint := _locate(row, dossier, execution, spec)):
            yield hint["target_s"]


def append_references(media, images, dossier, execution, spec, index):
    """F numbering belongs exclusively to actual samples. R never enters the film index."""
    actual = list(media)
    if not dossier.get("style_references"):
        return actual, {}
    refs = []
    for raw in dossier["style_references"]:
        row = dict(raw)
        refs.append(row)
        if row["status"] != "attached":
            continue
        if hint := _locate(row, dossier, execution, spec):
            lo, hi = hint["window_s"]
            hint["candidate_frames"] = [
                fid
                for fid, point in index.items()
                if fid != "VIDEO" and lo <= point["time_seconds"] < hi
            ]
            row["locator"] = hint
    scope = {"film_attachment_count": len(actual), "style_references": refs}
    attached = [r for r in refs if r["status"] == "attached"]
    for n, (row, image) in enumerate(zip(attached, images, strict=True), 1):
        data = base64.b64decode(image.data_url.partition(",")[2], validate=True)
        if hashlib.sha256(data).hexdigest() != row["sent_sha256"] or not (
            image.caption or ""
        ).startswith(row["style_id"] + " "):
            raise ValueError("Reference attachment mismatch.")
        row["attachment_number"] = len(actual) + n
    actual.extend(images)
    return actual, scope


def assessed_styles(answer, access, index, dossier):
    """Fail closed on missing images, invented sample ids and unsupported equivalence."""
    by_id = {item.style_id: item for item in answer.style_comparisons}
    entries = ((dossier or {}).get("commitments") or {}).get("user_history", [])
    history = [e["id"] for e in entries]
    results = {}
    for ref in access.get("style_references", []):
        sid = ref["style_id"]
        item = by_id.get(sid)
        results[sid] = {"style_id": sid, "result": "unknown"}
        if not item:
            continue
        if item.result == "waived":
            if (
                item.waiver_message_id in history
                and ref["approved_by"] in history
                and history.index(item.waiver_message_id) > history.index(ref["approved_by"])
                and item.waiver_quote.strip()
                and item.waiver_quote in entries[history.index(item.waiver_message_id)]["text"]
            ):
                results[sid] = {
                    "style_id": sid,
                    "result": "waived",
                    "waiver_message_id": item.waiver_message_id,
                }
            continue
        if (
            ref["status"] == "attached"
            and item.result in {"retained", "departure"}
            and item.frame_id in index
            and item.frame_id != "VIDEO"
            and item.match_reason.strip()
            and item.observation.strip()
        ):
            results[sid] = item.model_dump(exclude={"waiver_message_id", "waiver_quote"})
    return results
