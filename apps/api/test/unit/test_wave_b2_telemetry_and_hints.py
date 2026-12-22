"""Wave B2 unit tests: motion energy telemetry, focus_times prioritization,
contact sheet retention alongside VIDEO, draft version target hint fallback,
and PDF automatic page_snapshots in prepare_video_materials.
"""

from __future__ import annotations

import base64
import hashlib
import io
import json
from contextlib import asynccontextmanager
from datetime import UTC, datetime
from types import SimpleNamespace
from unittest.mock import AsyncMock
from uuid import uuid4

import av
import numpy as np
import pytest
from PIL import Image

from app.chat.video_turn_seats import (
    _review_saved_draft,
    video_context_lines,
    video_target_hint,
)
from app.editing.schemas import CompositionContent
from app.models.schemas import (
    AssetStatus,
    AssetType,
    MediaInput,
    MediaInputType,
    PrepareVideoMaterialsArgs,
    ReviewVideoArgs,
)
from app.tools.video import preview as preview_mod
from app.tools.video.review import ContentReviewAnswer, ReviewFinding, _judgment
from app.tools.video.review_evidence import focus_times


def _encode_synthetic_mp4(frame_fn, *, width: int = 160, height: int = 90, fps: int = 10, n_frames: int = 100) -> bytes:
    buf = io.BytesIO()
    with av.open(buf, mode="w", format="mp4") as container:
        stream = container.add_stream("libx264", rate=fps)
        stream.width = width
        stream.height = height
        stream.pix_fmt = "yuv420p"
        stream.options = {"preset": "ultrafast", "crf": "18", "bf": "0"}
        for idx in range(n_frames):
            arr = frame_fn(idx, width, height)
            frame = av.VideoFrame.from_ndarray(arr, format="rgb24")
            for packet in stream.encode(frame):
                container.mux(packet)
        for packet in stream.encode():
            container.mux(packet)
    return buf.getvalue()


def test_motion_energy_telemetry_detects_static_hold_near_blank_and_active_motion():
    fps = 10
    duration_frames = 100  # 10s total; body ends at 8.5s
    spec = {"width": 160, "height": 90, "fps": {"num": fps, "den": 1}, "duration_frames": duration_frames}

    # Static textured frame for 0..6s, active motion 6..10s
    rng = np.random.default_rng(7)
    base = rng.integers(30, 220, size=(90, 160, 3), dtype=np.uint8)

    def frame_static_then_move(idx, w, h):
        if idx < 60:
            return base.copy()
        shift = (idx - 60) * 6
        return np.roll(base, shift=shift, axis=1)

    mp4_hold = _encode_synthetic_mp4(frame_static_then_move, fps=fps, n_frames=duration_frames)
    tel_hold = preview_mod.motion_energy_telemetry(mp4_hold, spec)
    assert tel_hold["sample_count"] > 0
    assert tel_hold["static_hold_windows"], f"expected static hold window, got {tel_hold}"
    assert tel_hold["static_hold_windows"][0]["duration_seconds"] >= 3.5
    assert tel_hold["near_blank_timestamps"] == []

    # Solid black frame at t=0..2s -> near-blank timestamps
    def frame_blank_then_textured(idx, w, h):
        if idx < 20:
            return np.zeros((h, w, 3), dtype=np.uint8)
        return np.roll(base, shift=(idx - 20) * 5, axis=1)

    mp4_blank = _encode_synthetic_mp4(frame_blank_then_textured, fps=fps, n_frames=60)
    tel_blank = preview_mod.motion_energy_telemetry(mp4_blank, {**spec, "duration_frames": 60})
    assert tel_blank["near_blank_timestamps"], f"expected near-blank timestamps, got {tel_blank}"
    assert tel_blank["min_foreground_std"] < 4.0

    # Active rolling motion throughout -> high median motion ratio, no static holds
    mp4_active = _encode_synthetic_mp4(lambda idx, w, h: np.roll(base, shift=idx * 8, axis=1), fps=fps, n_frames=60)
    tel_active = preview_mod.motion_energy_telemetry(mp4_active, {**spec, "duration_frames": 60})
    assert tel_active["median_motion_ratio"] > 0.2
    assert tel_active["static_hold_windows"] == []

    # Flash cuts: two full-frame flips 0.2s apart
    def frame_flash(idx, w, h):
        if idx in (10, 11):
            return np.full((h, w, 3), 240, dtype=np.uint8)
        if idx == 12:
            return np.full((h, w, 3), 15, dtype=np.uint8)
        return base.copy()

    mp4_flash = _encode_synthetic_mp4(frame_flash, fps=fps, n_frames=60)
    tel_flash = preview_mod.motion_energy_telemetry(mp4_flash, {**spec, "duration_frames": 60})
    assert tel_flash["flash_cuts"], f"expected flash cut detection, got {tel_flash}"

    # Invalid bytes are handled gracefully
    assert preview_mod.motion_energy_telemetry(b"not-an-mp4", spec) == {}


def test_focus_times_prioritizes_telemetry_suspicious_timestamps():
    spec = {"fps": {"num": 30, "den": 1}, "duration_frames": 300}
    execution = {"words": [], "changes": {"clips": []}, "transitions": []}
    dossier = {"commitments": {}, "current_user_request": ""}
    telemetry = {
        "motion_telemetry": {
            "near_blank_timestamps": [1.0],
            "static_hold_windows": [{"start_seconds": 3.0, "end_seconds": 7.0, "duration_seconds": 4.0}],
        },
        "dom_telemetry": [
            {
                "seconds": 2.0,
                "tiny_text_nodes": [{"text": "fine print", "font_size_1080p": 10.0}],
                "clipped_text_nodes": [],
                "text_overlap_pairs": [],
            },
            {
                "seconds": 8.0,
                "tiny_text_nodes": [],
                "clipped_text_nodes": [],
                "text_overlap_pairs": [{"a": "A", "b": "B", "overlap_pct": 40.0}],
            },
        ],
    }
    pts = focus_times(spec, execution, dossier, previous=(), telemetry=telemetry)
    assert len(pts) <= 4
    assert 1.0 in pts
    assert 5.0 in pts  # midpoint of [3.0, 7.0]
    assert 2.0 in pts
    assert 8.0 in pts


@pytest.mark.asyncio
async def test_saved_preview_media_and_inspect_surface_dom_telemetry(monkeypatch):
    buf = io.BytesIO()
    Image.new("RGB", (64, 64), (20, 40, 60)).save(buf, format="PNG")
    png_bytes = buf.getvalue()
    dom = {
        "tiny_text_nodes": [{"text": "tiny", "font_size_1080p": 9.5}],
        "clipped_text_nodes": [],
        "text_overlap_pairs": [],
        "foreground_coverage_ratio": 0.005,
    }

    class _Resp:
        def __init__(self, payload):
            self._payload = payload

        def json(self):
            return self._payload

    async def fake_req(route, spec, **fields):
        assert route == "preview-frames"
        return _Resp({
            "frames": [
                {"frame": f, "png": base64.b64encode(png_bytes).decode(), "dom_telemetry": dom}
                for f in fields["frames"]
            ],
            "audio": {},
        })

    caps = SimpleNamespace(supports_tool_result_images=True, supports_video_input=False, understands_video_audio=False)
    monkeypatch.setattr("app.providers.llm.get_llm_client", lambda: SimpleNamespace(capabilities=caps))
    monkeypatch.setattr(preview_mod, "_preview_request", fake_req)

    spec = {"width": 1920, "height": 1080, "duration_frames": 90, "fps": {"num": 30, "den": 1}, "background": "#000000", "tracks": []}
    item = {"video_spec": spec, "scope": {"source_range_seconds": {"start": 0.0, "end": 3.0}}}
    vid = uuid4()

    _, sheet_ev = await preview_mod.saved_preview_media([item], vid)
    assert sheet_ev["dom_telemetry"]
    assert sheet_ev["dom_telemetry"][0]["tiny_text_nodes"][0]["text"] == "tiny"
    compact = preview_mod.summarize_dom_telemetry(sheet_ev["dom_telemetry"])
    assert len(compact) == len(sheet_ev["dom_telemetry"])
    assert compact[0]["foreground_coverage_ratio"] == 0.005

    _, micro_ev = await preview_mod.inspect_preview_frames(item, vid, [1.0])
    assert micro_ev["dom_telemetry"]
    assert micro_ev["dom_telemetry"][0]["tiny_text_nodes"][0]["font_size_1080p"] == 9.5


@pytest.mark.asyncio
async def test_review_saved_draft_retains_contact_sheet_alongside_video(monkeypatch):
    comp_id = uuid4()
    ver_id = uuid4()
    proj_id = uuid4()
    owner_id = uuid4()
    digest = "a" * 64

    content = CompositionContent.model_validate({
        "settings": {"width": 1920, "height": 1080, "fps": {"num": 30, "den": 1}, "timebase": 90000, "background": "#000000"},
        "sources": [],
        "scenes": [],
        "timeline": {
            "tracks": [{
                "track_id": "main",
                "kind": "visual",
                "role": "main",
                "order": 0,
                "clips": [{
                    "clip_id": "c1",
                    "range": {"start": 0, "end": 900000},
                    "object": {"object_id": "o1", "kind": "adjustment", "layout": {"x": 0, "y": 0, "width": 1920, "height": 1080}},
                }],
            }],
            "transitions": [],
        },
    })
    spec = {
        "width": 160,
        "height": 90,
        "fps": {"num": 10, "den": 1},
        "duration_frames": 60,
        "background": "#000000",
        "tracks": [],
    }
    work = SimpleNamespace(id=comp_id, origin_project_id=proj_id, current_version_id=ver_id)
    ver = SimpleNamespace(id=ver_id, composition_id=comp_id, content_digest=digest)

    class _FakeDb:
        async def scalars(self, _stmt):
            return SimpleNamespace(all=lambda: [])

    @asynccontextmanager
    async def fake_session():
        yield _FakeDb()

    sheet_media = MediaInput(
        type=MediaInputType.IMAGE,
        mime="image/png",
        caption="Saved composition, sampled at the labelled times.",
        data_url="data:image/png;base64," + base64.b64encode(b"sheet").decode(),
    )
    mp4_bytes = _encode_synthetic_mp4(
        lambda idx, w, h: np.full((h, w, 3), 20, dtype=np.uint8),
        fps=10,
        n_frames=60,
    )
    captured: dict = {}

    async def fake_run_review(**kwargs):
        captured.update(kwargs)
        return {
            "verdict": "ready",
            "findings": [],
            "evidence_scope": {"audio_available_to_model": False},
        }

    monkeypatch.setattr("app.models.database.AsyncSessionLocal", fake_session)
    monkeypatch.setattr("app.editing.store.get_video_version", AsyncMock(return_value=(work, ver)))
    monkeypatch.setattr("app.editing.store.content_of", lambda _v, project_scenes=True: content)
    monkeypatch.setattr("app.tools.video.review.build_draft_review_dossier", AsyncMock(return_value=({"commitments": {}}, {})))
    monkeypatch.setattr("app.editing.service.video_version_read", AsyncMock(return_value={}))
    monkeypatch.setattr(preview_mod, "enrich_video_scrub", AsyncMock(return_value={
        "video_preview": {"status": "ready", "video_spec": spec, "scope": {"source_range_seconds": {"start": 0.0, "end": 6.0}}},
    }))
    monkeypatch.setattr(preview_mod, "saved_preview_media", AsyncMock(return_value=(
        (sheet_media,),
        {
            "version_id": str(ver_id),
            "windows": [{"window_seconds": {"start": 0.0, "end": 6.0}, "sample_seconds": [0.5, 2.5, 5.5], "audio": {}}],
            "sample_seconds": [0.5, 2.5, 5.5],
            "sample_frames": [],
            "sheet_sha256": hashlib.sha256(b"sheet").hexdigest(),
            "visual_evidence_mode": "contact_sheet",
            "dom_telemetry": [{
                "frame": 25,
                "seconds": 2.5,
                "tiny_text_nodes": [{"text": "micro", "font_size_1080p": 10.0}],
                "clipped_text_nodes": [],
                "text_overlap_pairs": [],
            }],
        },
    )))
    monkeypatch.setattr(preview_mod, "render_preview", AsyncMock(return_value=mp4_bytes))
    monkeypatch.setattr(preview_mod, "inspect_preview_frames", AsyncMock(side_effect=preview_mod.ScrubTargetError("skip")))
    monkeypatch.setattr("app.tools.video.review.reviewer_supports_video", lambda: True)
    monkeypatch.setattr("app.tools.video.review.fit_review_video_bytes", lambda data, _max: data)
    monkeypatch.setattr("app.tools.video.review.run_preview_director_review", fake_run_review)
    monkeypatch.setattr("app.tools.video.review_evidence.execution_map", AsyncMock(return_value={"words": [], "transitions": []}))
    monkeypatch.setattr("app.chat.video_turn_seats._active_review_skills", AsyncMock(return_value=[]))
    monkeypatch.setattr("app.providers.llm.get_llm_client", lambda: SimpleNamespace(capabilities=SimpleNamespace(supports_tool_result_images=True)))

    turn = SimpleNamespace(
        _video_base_ref={"composition_id": str(comp_id), "composition_version_id": str(ver_id), "content_digest": digest},
        project=SimpleNamespace(user_id=owner_id, id=proj_id),
        request=SimpleNamespace(message="Review this cut"),
        turn_id=uuid4(),
    )
    obs = await _review_saved_draft(turn, ReviewVideoArgs())
    assert obs.ok

    # Both VIDEO and contact sheet image are preserved together!
    types = [m.type for m in captured["media"]]
    assert MediaInputType.VIDEO in types
    assert MediaInputType.IMAGE in types
    assert captured["visual_evidence_mode"] == "native_video_stream+contact_sheet"
    assert captured["sample_seconds"] == [0.5, 2.5, 5.5]
    assert captured["diagnostics"]["motion_telemetry"]["near_blank_timestamps"]
    assert captured["diagnostics"]["dom_telemetry"][0]["tiny_text_nodes"][0]["text"] == "micro"

    # Verify _judgment accepts both F01 and VIDEO citations cleanly under combined mode.
    answer = ContentReviewAnswer(
        verdict="needs_polish",
        summary="Checking both still and motion.",
        findings=[
            ReviewFinding(
                kind="observed_issue",
                category="upgrade",
                channel="pixels",
                frame_id="F01",
                observed="Small label on opening still.",
                suggestion="Increase label font size.",
            ),
            ReviewFinding(
                kind="observed_issue",
                category="upgrade",
                channel="video",
                frame_id="VIDEO",
                recheck_seconds=(1.0, 2.5),
                observed="Motion holds flat across 1-2.5s.",
                suggestion="Add camera push.",
            ),
        ],
    )
    index = {"F01": {"frame": 5, "time_seconds": 0.5}, "VIDEO": {}}
    access = {
        "video_attached": True,
        "audio_available_to_model": False,
        "audio_signal_checked": False,
        "word_count": 0,
        "visual_evidence_mode": "native_video_stream+contact_sheet",
    }
    judged = _judgment(answer, index, spec, access, review_round=1)
    assert [f["frame_id"] for f in judged["findings"]] == ["F01", "VIDEO"]
    assert all(f["category"] != "unknown" for f in judged["findings"])


@pytest.mark.asyncio
async def test_video_target_hint_falls_back_to_owned_draft_version(monkeypatch):
    proj = SimpleNamespace(id=uuid4(), user_id=uuid4(), pending_brief={})
    comp_id = uuid4()
    ver_id = uuid4()
    region = SimpleNamespace(model_dump=lambda mode="json": {"x": 0.1, "y": 0.2, "width": 0.3, "height": 0.4})
    mention = SimpleNamespace(type="output", id=str(ver_id), region=region)
    fake_ver = SimpleNamespace(id=ver_id, composition_id=comp_id, content_digest="c" * 64)

    monkeypatch.setattr("app.chat.video_turn_seats._owned_video_output", AsyncMock(return_value=None))
    monkeypatch.setattr("app.chat.video_turn_seats._owned_video_version", AsyncMock(return_value=fake_ver))

    hint = await video_target_hint(None, proj, [mention])
    assert hint == {
        "composition_id": str(comp_id),
        "version_id": str(ver_id),
        "selected_region": {"x": 0.1, "y": 0.2, "width": 0.3, "height": 0.4},
    }
    assert "output_id" not in hint

    # Also verify video_context_lines emits the draft preview line.
    class _ScalarResult:
        def scalars(self):
            return []

    class _FakeDb:
        async def execute(self, _stmt):
            return _ScalarResult()

    lines = await video_context_lines(_FakeDb(), proj, [mention])
    assert any("用户提到的实时草稿预览：" in line and str(ver_id) in line for line in lines)


@pytest.mark.asyncio
async def test_prepare_video_materials_auto_snapshots_pdf_pages_and_caches(monkeypatch):
    from app.tools.video import design as design_mod

    owner_id = uuid4()
    project_id = uuid4()
    asset_id = uuid4()
    pdf_digest = "d" * 64
    now = datetime.now(UTC)

    buf1 = io.BytesIO()
    Image.new("RGB", (200, 100), (10, 20, 30)).save(buf1, format="PNG")
    p1_bytes = buf1.getvalue()
    buf2 = io.BytesIO()
    Image.new("RGB", (200, 100), (40, 50, 60)).save(buf2, format="PNG")
    p2_bytes = buf2.getvalue()

    asset = SimpleNamespace(
        id=asset_id,
        user_id=owner_id,
        project_id=project_id,
        persona_id=None,
        type=AssetType.SLIDES,
        display_name="deck.pdf",
        file_url="uploads/deck.pdf",
        processing_status=AssetStatus.COMPLETED,
        processing_error=None,
        duration_seconds=None,
        transcript=None,
        extracted_text=None,
        edited_transcript=None,
        slide_pages=["slides/p1.png", "slides/p2.png", "slides/p3.png"],
        meta={"content_sha256": pdf_digest, "text": "Slide deck overview"},
        created_at=now,
    )

    stored_snaps: dict = {}
    read_calls: list[str] = []

    class _FakeDb:
        async def scalars(self, _stmt):
            return SimpleNamespace(all=lambda: list(stored_snaps.values()) if _stmt_is_snapshot(_stmt) else [asset])

        async def commit(self):
            return None

    def _stmt_is_snapshot(stmt) -> bool:
        return "source_snapshots" in str(stmt)

    @asynccontextmanager
    async def fake_session():
        yield _FakeDb()

    async def fake_read(key):
        read_calls.append(key)
        return p1_bytes if key.endswith("p1.png") else p2_bytes

    async def fake_store(data, suffix, content_type, *, directory):
        d = hashlib.sha256(data).hexdigest()
        return f"{directory}/{d}{suffix}", d

    async def fake_register(db, **kwargs):
        snap = SimpleNamespace(
            id=uuid4(),
            owner_id=kwargs["owner_id"],
            asset_id=kwargs["asset"].id,
            origin_project_id=kwargs["origin_project_id"],
            kind=kwargs["kind"],
            storage_key=kwargs["storage_key"],
            digest=kwargs["digest"],
            meta=kwargs["meta"],
        )
        stored_snaps[snap.id] = snap
        return snap

    monkeypatch.setattr(design_mod, "AsyncSessionLocal", fake_session)
    monkeypatch.setattr("app.providers.storage.read", fake_read)
    monkeypatch.setattr(design_mod, "store_source_bytes", fake_store)
    monkeypatch.setattr("app.editing.sources.register_snapshot", fake_register)

    args = PrepareVideoMaterialsArgs(material_asset_ids=[asset_id])
    facts1, _ = await design_mod.prepare_video_materials(owner_id=owner_id, project_id=project_id, args=args)
    doc1 = facts1["reference_documents"][0]
    assert [p["page"] for p in doc1["page_snapshots"]] == [1, 2]
    assert read_calls == ["slides/p1.png", "slides/p2.png"]

    # Second call reuses cached snapshots without re-reading storage.
    read_calls.clear()
    facts2, _ = await design_mod.prepare_video_materials(owner_id=owner_id, project_id=project_id, args=args)
    doc2 = facts2["reference_documents"][0]
    assert doc2["page_snapshots"] == doc1["page_snapshots"]
    assert read_calls == []

    # Graceful non-fatal failure when rendering/storage raises.
    stored_snaps.clear()
    monkeypatch.setattr("app.providers.storage.read", AsyncMock(side_effect=RuntimeError("render down")))
    facts3, _ = await design_mod.prepare_video_materials(owner_id=owner_id, project_id=project_id, args=args)
    doc3 = facts3["reference_documents"][0]
    assert "page_snapshots" not in doc3
