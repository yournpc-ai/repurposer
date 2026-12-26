"""Unit tests for bounded website route discovery, depth/subpage budgets,
URL extraction with adjacent CJK text, and clear non-restrictive web tool contracts."""

from __future__ import annotations

from contextlib import asynccontextmanager
from datetime import UTC, datetime
import json
from types import SimpleNamespace
from unittest.mock import AsyncMock, MagicMock
from uuid import uuid4

import pytest

from app.agents.tool_loop import ContextSnapshot
from app.chat.perception import PERCEPTION_TOOLS
from app.chat.prompts import assemble_video_round
from app.chat.readiness import canonical_origin, canonical_url, urls_from_text
from app.chat.turn_tools import _video_material_tools
from app.config import settings
from app.models.schemas import AssetStatus, AssetType, PrepareVideoMaterialsArgs
from app.models.tables import Asset
from app.pipeline import asset_processing
from app.pipeline import assets as assets_mod
from app.pipeline import web_capture as web_capture_mod
from app.tools.project_context import source_context
from app.tools.research import capture as capture_module
from app.tools.research.capture import CaptureBlocked, _choose_stops, extract_research
from app.tools.video import design as design_mod
from app.tools.video import preparation as prep_mod


def test_urls_from_text_stops_at_adjacent_cjk_and_handles_parens():
    assert urls_from_text("给https://huggingface.co/制作一个宣传片") == [
        "https://huggingface.co/"
    ]
    assert urls_from_text("看这个（https://example.com/brand?ref=nav#top）做一条片子") == [
        "https://example.com/brand?ref=nav#top"
    ]
    assert urls_from_text("See (https://en.wikipedia.org/wiki/AI_(film)).") == [
        "https://en.wikipedia.org/wiki/AI_(film)"
    ]
    assert canonical_origin("https://www.HuggingFace.co/brand") == "https://huggingface.co"
    assert canonical_origin("https://huggingface.co/models") == "https://huggingface.co"


def test_choose_stops_adds_bottom_view_when_long_page_leaves_tail_and_has_budget():
    anchors = [
        {"y": 1541, "text": "The Home of Machine Learning"},
        {"y": 2671, "text": "Accelerate your ML"},
        {"y": 3362, "text": "Inference Providers"},
        {"y": 4380, "text": "Our Open Source"},
    ]
    stops = _choose_stops(anchors, page_height=5986, viewport_height=810)
    assert stops[0] == (0, "(top)")
    assert stops[-1] == (5986 - 810, "(bottom)")
    assert len(stops) == 6


def test_web_capture_defaults_are_bounded_and_no_blind_auto_discover():
    assert settings.web_capture_max_depth == 1
    assert settings.web_capture_max_subpages_per_origin == 4
    assert settings.web_capture_auto_discover is False


@pytest.mark.skipif(
    not capture_module.resolve_chrome_path(),
    reason="local Chrome required for offline DOM route extraction",
)
@pytest.mark.asyncio
async def test_capture_page_extracts_balanced_site_routes_and_respects_collect_routes(monkeypatch):
    from playwright.async_api import Page

    url = "https://huggingface.co/"
    html = """<!doctype html><html><head><title>Hugging Face</title></head><body>
    <header><nav>
      <a href="/models">Models</a>
      <a href="/datasets">Datasets</a>
      <a href="/spaces">Spaces</a>
      <a href="/pricing">Pricing</a>
      <a href="/login">Log In</a>
    </nav></header>
    <main>
      <h1>The AI community building the future.</h1>
      <a href="/enterprise">Team &amp; Enterprise</a>
      <a href="https://external.example.com/other">External</a>
    </main>
    <footer>
      <a href="/brand">Brand assets</a>
      <a href="/huggingface">About</a>
      <a href="/inference-endpoints">Inference Endpoints</a>
      <a href="/chat">HuggingChat</a>
      <a href="/privacy">Privacy</a>
      <a href="/terms">Terms of service</a>
      <a href="/press-kit.pdf">Press PDF</a>
    </footer></body></html>"""

    async def respond(route):
        if route.request.url == url:
            await route.fulfill(content_type="text/html", body=html)
        else:
            await route.abort()

    orig_goto = Page.goto

    async def offline_goto(page, *args, **kwargs):
        await page.route("**/*", respond)
        return await orig_goto(page, *args, **kwargs)

    monkeypatch.setattr(capture_module, "_fetch_html", AsyncMock(return_value=(html, url)))
    monkeypatch.setattr(capture_module._PolicyProxy, "_dial", AsyncMock(side_effect=CaptureBlocked("offline")))
    monkeypatch.setattr(Page, "goto", offline_goto)

    entry = await capture_module.capture_page(url, collect_routes=True)
    by_path = {r["path"]: r for r in entry.site_routes}
    assert "/models" in by_path and by_path["/models"]["area"] == "header"
    assert "/datasets" in by_path and "/spaces" in by_path
    assert "/brand" in by_path
    assert by_path["/brand"]["area"] == "footer"
    assert by_path["/brand"]["hint"] == "brand"
    assert "/inference-endpoints" in by_path
    assert "/chat" in by_path
    assert "/login" not in by_path
    assert "/privacy" not in by_path
    assert "/terms" not in by_path
    assert "/press-kit.pdf" not in by_path
    assert all(r["url"].startswith("https://huggingface.co/") for r in entry.site_routes)

    leaf = await capture_module.capture_page(url, collect_routes=False)
    assert leaf.site_routes == []
    assert leaf.discovered == []


@pytest.mark.asyncio
async def test_web_capture_processor_respects_depth_and_disables_auto_discover(monkeypatch):
    captured_kwargs: list[dict] = []

    async def fake_capture_page(url: str, **kwargs):
        captured_kwargs.append({"url": url, **kwargs})
        return capture_module.CaptureOutcome(
            research=extract_research("<title>Subpage</title>", url),
            text="Subpage",
            screenshot=None,
            final_url=url,
            shots=[],
            discovered=["https://example.com/should-not-spawn"],
            site_routes=[{"url": "https://example.com/deep", "path": "/deep", "label": "Deep", "area": "main"}],
        )

    monkeypatch.setattr(web_capture_mod, "capture_page", fake_capture_page)
    monkeypatch.setattr(settings, "web_capture_max_depth", 1)
    monkeypatch.setattr(settings, "web_capture_auto_discover", False)

    # Depth 0 collects routes, does not emit auto-spawn discovered_urls when auto_discover=False.
    root_asset = Asset(
        id=uuid4(),
        user_id=uuid4(),
        project_id=uuid4(),
        type=AssetType.WEB_PAGE,
        meta={"capture_url": "https://example.com/", "capture_depth": 0},
    )
    root_res = await web_capture_mod.web_capture_processor(root_asset, None)
    assert root_res.meta["capture_depth"] == 0
    assert len(root_res.meta["site_routes"]) == 1
    assert root_res.discovered_urls == []
    assert "collect_routes" not in captured_kwargs[-1]

    # Depth 1 (leaf at max_depth=1) disables route collection completely.
    leaf_asset = Asset(
        id=uuid4(),
        user_id=uuid4(),
        project_id=uuid4(),
        type=AssetType.WEB_PAGE,
        meta={"capture_url": "https://example.com/brand", "capture_depth": 1, "parent_asset_id": str(root_asset.id)},
    )
    leaf_res = await web_capture_mod.web_capture_processor(leaf_asset, None)
    assert captured_kwargs[-1].get("collect_routes") is False
    assert leaf_res.meta["capture_depth"] == 1
    assert "site_routes" not in leaf_res.meta
    assert leaf_res.discovered_urls == []


@pytest.mark.asyncio
async def test_committed_url_creation_enforces_max_depth_and_subpage_budget(monkeypatch):
    project_id = uuid4()
    user_id = uuid4()
    root_id = uuid4()
    sub1_id = uuid4()

    stored_rows: list[Asset] = [
        Asset(
            id=root_id,
            user_id=user_id,
            project_id=project_id,
            type=AssetType.WEB_PAGE,
            processing_status=AssetStatus.COMPLETED,
            meta={
                "capture_url": "https://huggingface.co/",
                "capture_depth": 0,
                "shots": [{"key": "k0"}],
                "site_routes": [
                    {"url": "https://huggingface.co/brand", "path": "/brand", "label": "Brand assets", "area": "footer"},
                    {"url": "https://huggingface.co/models", "path": "/models", "label": "Models", "area": "header"},
                    {"url": "https://huggingface.co/spaces", "path": "/spaces", "label": "Spaces", "area": "header"},
                ],
            },
        ),
        Asset(
            id=sub1_id,
            user_id=user_id,
            project_id=project_id,
            type=AssetType.WEB_PAGE,
            processing_status=AssetStatus.COMPLETED,
            meta={
                "capture_url": "https://huggingface.co/brand",
                "capture_depth": 1,
                "parent_asset_id": str(root_id),
                "shots": [{"key": "k1"}],
                "site_routes": [
                    {"url": "https://huggingface.co/brand/guidelines", "path": "/brand/guidelines", "label": "Guidelines", "area": "main"},
                ],
            },
        ),
    ]

    class _Scalars:
        def __init__(self, rows):
            self._rows = rows

        def all(self):
            return list(self._rows)

    class _Result:
        def __init__(self, rows):
            self._rows = rows

        def scalars(self):
            return _Scalars(self._rows)

    class _FakeSession:
        async def execute(self, _stmt):
            return _Result(stored_rows)

        def add(self, row):
            if row.id is None:
                row.id = uuid4()
            stored_rows.append(row)

        async def flush(self):
            return None

        async def commit(self):
            return None

    @asynccontextmanager
    async def _fake_session_local():
        yield _FakeSession()

    from app.models import database as db_mod

    monkeypatch.setattr(db_mod, "AsyncSessionLocal", _fake_session_local)
    monkeypatch.setattr(settings, "web_capture_max_depth", 1)
    monkeypatch.setattr(settings, "web_capture_max_subpages_per_origin", 2)

    # 1) /brand/guidelines only appears in depth-1's site_routes -> depth 2 > max_depth(1) -> skipped!
    # 2) /models appears in depth-0's site_routes -> depth 1, subpage #2 -> accepted!
    # 3) /spaces -> depth 1, would be subpage #3 > budget(2) -> skipped!
    skipped: list[dict[str, str]] = []
    created = await assets_mod.create_web_page_assets_committed_from_urls(
        project_id,
        user_id,
        [
            "https://huggingface.co/brand/guidelines",
            "https://huggingface.co/models",
            "https://huggingface.co/spaces",
        ],
        skipped_out=skipped,
    )
    assert len(created) == 1
    created_row = next(r for r in stored_rows if r.id == created[0])
    assert created_row.meta["capture_url"] == "https://huggingface.co/models"
    assert created_row.meta["capture_depth"] == 1
    assert created_row.meta["parent_asset_id"] == str(root_id)

    skipped_by_url = {item["url"]: item["reason"] for item in skipped}
    assert skipped_by_url == {
        "https://huggingface.co/brand/guidelines": "max_depth_reached",
        "https://huggingface.co/spaces": "subpage_budget_reached",
    }

    # Re-capturing an ALREADY captured URL (/brand) at a new portrait viewport reuses its depth & does NOT consume budget.
    skipped_vp: list[dict[str, str]] = []
    created_vp = await assets_mod.create_web_page_assets_committed_from_urls(
        project_id,
        user_id,
        ["https://huggingface.co/brand"],
        viewport={"width": 640, "height": 1138},
        skipped_out=skipped_vp,
    )
    assert len(created_vp) == 1
    assert skipped_vp == []
    vp_row = next(r for r in stored_rows if r.id == created_vp[0])
    assert vp_row.meta["capture_depth"] == 1


def test_prompts_keeps_same_origin_subpages_and_site_routes_visible():
    root_asset_id = str(uuid4())
    sub_asset_id = str(uuid4())
    other_asset_id = str(uuid4())
    root_snap_id = str(uuid4())
    sub_snap_id = str(uuid4())

    root_snap = SimpleNamespace(
        id=root_snap_id,
        asset_id=root_asset_id,
        origin_project_id=uuid4(),
        kind="web",
        digest="a" * 64,
        duration_ticks=None,
        captured_at=datetime.now(UTC),
        meta={
            "canonical_url": "https://huggingface.co/",
            "capture_depth": 0,
            "site_routes": [
                {"url": "https://huggingface.co/brand", "path": "/brand", "label": "Brand assets", "area": "footer", "hint": "brand"}
            ],
            "views": [],
            "lines": [{"line_id": "line_0000", "kind": "title", "text": "Hugging Face"}],
        },
    )
    sub_snap = SimpleNamespace(
        id=sub_snap_id,
        asset_id=sub_asset_id,
        origin_project_id=root_snap.origin_project_id,
        kind="web",
        digest="b" * 64,
        duration_ticks=None,
        captured_at=datetime.now(UTC),
        meta={
            "canonical_url": "https://huggingface.co/brand",
            "capture_depth": 1,
            "views": [],
            "lines": [{"line_id": "line_0000", "kind": "title", "text": "Brand Assets"}],
        },
    )
    resources = [
        ("project:1", {"kind": "project", "project_id": "1", "title": "HF", "user_stated_constraints": [], "resource_counts": {}}),
        ("asset:root", {"kind": "asset", "asset_id": root_asset_id, "type": "web_page", "name": "huggingface.co", "status": "completed", "url": "https://huggingface.co/"}),
        ("asset:sub", {"kind": "asset", "asset_id": sub_asset_id, "type": "web_page", "name": "huggingface.co/brand", "status": "completed", "url": "https://huggingface.co/brand"}),
        ("asset:other", {"kind": "asset", "asset_id": other_asset_id, "type": "web_page", "name": "other.com", "status": "completed", "url": "https://other.com/"}),
        (f"snapshot:{root_snap_id}", source_context(root_snap)),
        (f"snapshot:{sub_snap_id}", source_context(sub_snap)),
    ]
    asm = assemble_video_round({
        "snapshot": ContextSnapshot(text="", keys=frozenset(), resources=tuple(resources)),
        "user_text": "给https://huggingface.co/制作一个宣传片",
        "tools": [],
    })
    ctx = json.loads(asm.context)
    assert ctx["source_readiness"]["urls"] == ["https://huggingface.co/"]
    visible_asset_urls = {a["url"] for a in ctx["assets"]}
    assert visible_asset_urls == {"https://huggingface.co/", "https://huggingface.co/brand"}
    by_url = {s["canonical_url"]: s for s in ctx["available_sources"] if s.get("kind") == "web"}
    assert "https://huggingface.co/" in by_url
    assert "https://huggingface.co/brand" in by_url
    assert by_url["https://huggingface.co/"]["site_routes"][0]["url"] == "https://huggingface.co/brand"
    assert "site_routes" not in by_url["https://huggingface.co/brand"]


@pytest.mark.asyncio
async def test_prepare_video_materials_allows_explicit_web_view_material_targets(monkeypatch):
    owner_id = uuid4()
    project_id = uuid4()
    view_snap = SimpleNamespace(
        id=uuid4(),
        owner_id=owner_id,
        origin_project_id=project_id,
        asset_id=None,
        kind="image",
        digest="c" * 64,
        storage_key="s/view-1.png",
        duration_ticks=None,
        captured_at=datetime.now(UTC),
        meta={"origin": "web_view", "web_snapshot_id": str(uuid4()), "view_id": "view-1", "width": 2880, "height": 1620},
    )

    class _FakeScalars:
        def all(self):
            return [view_snap]

    class _FakeDB:
        async def scalars(self, _stmt):
            return _FakeScalars()

        async def commit(self):
            return None

    @asynccontextmanager
    async def _fake_session():
        yield _FakeDB()

    fixed_seen: list[list] = []

    async def fake_fixed(snaps, **kwargs):
        fixed_seen.append(list(snaps))
        return [{"fake_image": str(s.id)} for s in snaps]

    monkeypatch.setattr(design_mod, "AsyncSessionLocal", _fake_session)
    monkeypatch.setattr(design_mod, "_fixed_media_inputs", fake_fixed)
    monkeypatch.setattr(design_mod, "_view_media_inputs", AsyncMock(return_value=[]))
    monkeypatch.setattr(prep_mod, "canonical_resource", lambda snap, target=None: {"snapshot_id": str(snap.id), "kind": snap.kind})

    args = SimpleNamespace(
        material_reads=None,
        asset_offset=None,
        material_asset_ids=[],
        material_urls=[],
        material_output_ids=[],
        material_music_ids=[],
        material_targets=[SimpleNamespace(snapshot_id=view_snap.id, view_id=None, element_id=None)],
        viewport=None,
        video_observation="representative_frames",
    )
    facts, images = await design_mod.prepare_video_materials(
        owner_id=owner_id, project_id=project_id, args=args,
    )
    assert len(fixed_seen) == 1 and [s.id for s in fixed_seen[0]] == [view_snap.id]
    assert len(images) == 1
    assert facts["media_files"] == 1


@pytest.mark.asyncio
async def test_worker_claims_and_runs_multiple_assets_concurrently(monkeypatch):
    import asyncio
    from app import worker as worker_mod

    @asynccontextmanager
    async def _noop_session():
        yield object()

    queued = [(uuid4(), uuid4()) for _ in range(4)]
    claimed: list = []
    started = asyncio.Event()
    release = asyncio.Event()
    active = 0
    peak = 0

    async def fake_claim(_db):
        if not queued:
            return None
        item = queued.pop(0)
        claimed.append(item[0])
        return item

    async def fake_process(asset_id, token):
        nonlocal active, peak
        active += 1
        peak = max(peak, active)
        if active == 3:
            started.set()
        await release.wait()
        active -= 1

    monkeypatch.setattr(worker_mod, "AsyncSessionLocal", _noop_session)
    monkeypatch.setattr(worker_mod, "claim_due_publication", AsyncMock(return_value=None))
    monkeypatch.setattr(worker_mod, "flag_stale_webhook_events", AsyncMock(return_value=False))
    monkeypatch.setattr(worker_mod, "claim_payment_alert", AsyncMock(return_value=None))
    monkeypatch.setattr(worker_mod, "claim_pending_asset", fake_claim)
    monkeypatch.setattr(worker_mod, "process_asset", fake_process)
    monkeypatch.setattr(worker_mod, "reap_stale_alignments", AsyncMock(return_value=None))
    monkeypatch.setattr(worker_mod, "claim_pending_alignment", AsyncMock(return_value=None))
    monkeypatch.setattr(worker_mod, "claim_media", AsyncMock(return_value=None))
    monkeypatch.setattr(worker_mod, "claim_export", AsyncMock(return_value=None))
    monkeypatch.setattr(worker_mod, "_schedule_staging_reap", lambda _now: False)
    monkeypatch.setattr("app.chat.editor_recovery.resume_job_receipts", AsyncMock(return_value=None))
    monkeypatch.setattr(settings, "resend_api_key", "")
    monkeypatch.setattr(settings, "asset_concurrency", 3)

    worker_mod._running_asset_tasks.clear()
    did_work = await worker_mod._tick()
    assert did_work is True
    assert len(claimed) == 3
    assert len(worker_mod._running_asset_tasks) == 3
    assert len(queued) == 1

    await asyncio.wait_for(started.wait(), timeout=2.0)
    assert peak == 3

    release.set()
    await asyncio.gather(*list(worker_mod._running_asset_tasks))
    await asyncio.sleep(0)
    assert len(worker_mod._running_asset_tasks) == 0

    # Next tick claims the remaining 4th asset.
    did_work_2 = await worker_mod._tick()
    assert did_work_2 is True
    assert len(claimed) == 4
    await asyncio.gather(*list(worker_mod._running_asset_tasks))
    await asyncio.sleep(0)
    assert len(worker_mod._running_asset_tasks) == 0

