"""Synthetic evidence contracts. No provider network and no claims about taste."""

import hashlib
import io
from types import SimpleNamespace
from uuid import uuid4

import pytest
from PIL import Image
from pydantic import ValidationError

from app.chat.style_frames import check_receipt
from app.models.tables import SourceSnapshot
from app.tools.video.review import ContentReviewAnswer, _judgment
from app.tools.video.review_evidence import focus_times
from app.tools.video.review_style import append_references, load_references
from app.tools.video.style_frames import StyleFrameArgs, drawing_digest
from test.support.style_frames import drawing

SPEC = {"fps": {"num": 30, "den": 1}, "duration_frames": 300, "tracks": []}
INDEX = {"F01": {"time_seconds": 4, "frame": 120}, "VIDEO": {}}
REF = {
    "style_id": "R01",
    "status": "attached",
    "approved_by": "yes",
    "planned_seconds": 1,
    "scope": "approved",
    "document_frame_index": 0,
}
DOSSIER = {
    "commitments": {
        "user_history": [
            {"id": "initial", "text": "留白"},
            {"id": "yes", "text": "可以"},
            {"id": "later", "text": "放弃此前风格方向"},
        ],
        "approved": {"frames": [{"intent": "Wallet closeup", "sources": ["product"]}]},
    },
    "style_references": [REF],
}


@pytest.mark.parametrize(
    "status, result, fid, reason, expected",
    [
        ("attached", "departure", "F01", "Receipt appears at checkout", "needs_polish"),
        ("attached", "departure", "F88", "Invented frame", "ready"),
        ("attached", "departure", "VIDEO", "No timed shot", "ready"),
        ("attached", "departure", "F01", "", "ready"),
        ("unavailable", "departure", "F01", "Receipt appears at checkout", "ready"),
        ("omitted", "departure", "F01", "Receipt appears at checkout", "ready"),
        ("attached", "unknown", "F01", "Uncertain moment", "ready"),
        ("attached", "retained", "F01", "Changed angle, same hierarchy", "ready"),
        ("attached", "waived", "F01", "Explicit later direction", "ready"),
    ],
)
def test_style_defect_requires_observed_corresponding_shot(status, result, fid, reason, expected):
    answer = ContentReviewAnswer(
        verdict="blocked",
        style_comparisons=[
            {
                "style_id": "R01",
                "frame_id": fid,
                "result": result,
                "match_reason": reason,
                "observation": "The sale text fills the approved negative space.",
                "waiver_message_id": "later",
                "waiver_quote": "放弃此前风格方向",
            }
        ],
        findings=[
            {
                "kind": "observed_issue",
                "category": "commitment",
                "style_id": "R01",
                "frame_id": "F01",
                "observed": "Bright sale text overwhelms the receipt",
                "channel": "pixels",
                "requirement": "Keep left half open",
                "suggestion": "Remove the extra text",
            }
        ],
    )
    access = {"audio_available_to_model": False, "style_references": [dict(REF, status=status)]}
    report = _judgment(answer, INDEX, SPEC, access, dossier=DOSSIER)
    assert report["verdict"] == expected
    assert not report["hard_defects"]
    assert bool(report["director_upgrades"]) == (expected == "needs_polish")
    if result == "waived":
        assert report["style_comparisons"][0]["result"] == "waived"
        for author, quote in [("initial", "留白"), ("later", "keep it")]:
            answer.style_comparisons[0].waiver_message_id = author
            answer.style_comparisons[0].waiver_quote = quote
            assert (
                _judgment(answer, INDEX, SPEC, access, dossier=DOSSIER)["style_comparisons"][0][
                    "result"
                ]
                == "unknown"
            )


@pytest.mark.asyncio
async def test_short_titles_for_new_frames_preserve_existing_receipts():
    from app.tools.video.style_frames import RenderStyleFramesArgs

    raw_batch = drawing(intent="光" * 120).tool_calls[0].arguments
    args = RenderStyleFramesArgs.model_validate(raw_batch).to_single_args()[0]
    raw = args.model_dump(mode="json")
    legacy = {**raw, "intent": args.intent + "。"}
    with pytest.raises(ValidationError, match="intent"):
        StyleFrameArgs.model_validate(legacy)

    project = SimpleNamespace(id=uuid4(), user_id=uuid4())
    snap = SourceSnapshot(
        id=uuid4(), owner_id=project.user_id, origin_project_id=project.id,
        kind="image", digest="a" * 64,
    )
    original = args.model_copy(update={"intent": legacy["intent"]})
    frame = {
        "snapshot_id": str(snap.id), "digest": snap.digest, "kind": "illustration",
        "at_seconds": args.at_seconds, "intent": legacy["intent"],
        "input_digest": drawing_digest(original, {}),
    }
    snap.meta = {"proposal_frame": {"drawing": legacy, "frame": frame}}
    receipt, stored = await check_receipt(None, project, snap)
    assert receipt.intent == stored.intent == legacy["intent"]


def test_location_uses_execution_even_when_voice_competes_for_budget():
    evidence = {
        "words": [["wallet", 3, 3.4, "voice", "digest"], ["$24", 2, 2.5, "voice", "digest"]],
        "transitions": [],
        "executed_clips": [{"kind": "program", "program_sources": ["product"], "seconds": [7, 9]}],
    }
    points = focus_times(SPEC, evidence, DOSSIER)
    assert len(points) <= 4 and 8 in points and 1 not in points
    evidence["executed_clips"] = []
    assert 3.2 in focus_times(SPEC, evidence, DOSSIER)


@pytest.mark.asyncio
async def test_approval_budget_small_large_and_missing(monkeypatch):
    pid, owner, mid = uuid4(), uuid4(), uuid4()
    frames = []
    blobs = {}
    for width in [480, 500, 1920]:
        sid = str(uuid4())
        buf = io.BytesIO()
        Image.new("RGB", (width, 540), "teal").save(buf, "PNG")
        blobs[sid] = buf.getvalue()
        frames.append(
            {
                "snapshot_id": sid,
                "at_seconds": 1,
                "intent": "Product",
                "sources": [],
                "digest": hashlib.sha256(blobs[sid]).hexdigest(),
            }
        )
    ref = {
        "approved_by": "yes",
        "message_id": str(mid),
        "frames": frames,
        "document": {"frames": frames},
        "base_version_id": None,
    }
    dossier = {
        "target": {"project_id": str(pid)},
        "commitments": {"work_id": "work", "approved": ref},
    }

    async def get(_, key):
        return {
            pid: SimpleNamespace(user_id=owner),
            mid: SimpleNamespace(turn_id="turn", conversation_id="chat"),
        }[key]

    db = SimpleNamespace(get=get)

    async def read(db, project, sid, **kwargs):
        i = list(blobs).index(str(sid))
        meta = {"proposal_frame": {"work_id": "work", "base_version_id": None, "frame": frames[i]}}
        opening = SimpleNamespace(id="turn")
        return (
            SimpleNamespace(meta=meta, id=sid),
            opening,
            SimpleNamespace(width=[480, 500, 1920][i], height=540),
        )

    calls = []

    async def fetch(snap):
        calls.append(str(snap.id))
        return blobs[str(snap.id)]

    monkeypatch.setattr("app.chat.style_frames.presented_frame", read)
    monkeypatch.setattr("app.tools.video.style_frames.png_bytes", fetch)
    assert not await load_references(db, owner, {"commitments": None})
    assert not await load_references(db, owner, {"commitments": {"pending": ref}})
    assert not await load_references(
        db, owner, {"commitments": {"user_history": [{"text": "放弃此前风格方向"}]}}
    )
    assert not await load_references(db, owner, dossier, supports_images=False) and not calls
    media = await load_references(db, owner, dossier)
    assert len(media) == 2 and calls == list(blobs)[::2]
    rows = dossier["style_references"]
    assert rows[0]["sent_sha256"] == rows[0]["original_sha256"]
    assert rows[1]["status"] == "omitted" and rows[2]["sent_sha256"] != rows[2]["original_sha256"]
    with pytest.raises(ValueError, match="attachment mismatch"):
        append_references([], media[::-1], dossier, {}, SPEC, INDEX)
