"""Unit tests for Batch P0 pipeline performance fixes:
1. Chat turn entry no longer auto-primes WEB_PAGE captures from raw user text.
2. Asset processing skips warm_understanding for WEB_PAGE while keeping it for non-web assets.
"""

from __future__ import annotations

import asyncio
from contextlib import asynccontextmanager
from datetime import UTC, datetime
from types import SimpleNamespace
from unittest.mock import AsyncMock, MagicMock
from uuid import uuid4

import pytest

from app.chat import plan_turn as plan_turn_mod
from app.models.schemas import AssetStatus, AssetType, ChatRequest
from app.models.tables import Asset
from app.pipeline import asset_processing
from app.pipeline import assets as assets_mod
from app.pipeline import understanding as understanding_mod


def test_priming_helpers_removed_from_assets_and_plan_turn():
    assert not hasattr(assets_mod, "prime_web_page_captures_from_text")
    assert not hasattr(assets_mod, "urls_in_text")
    assert not hasattr(plan_turn_mod, "prime_web_page_captures_from_text")


@pytest.mark.asyncio
async def test_plan_turn_assemble_does_not_auto_prime_web_pages(monkeypatch):
    project_id = uuid4()
    user_id = uuid4()
    conversation_id = uuid4()

    create_committed = AsyncMock(
        side_effect=AssertionError("auto-priming must not run on turn entry")
    )
    create_single = AsyncMock(
        side_effect=AssertionError("auto-priming must not run on turn entry")
    )
    monkeypatch.setattr(assets_mod, "create_web_page_assets_committed_from_urls", create_committed)
    monkeypatch.setattr(assets_mod, "create_web_page_asset_from_url", create_single)
    monkeypatch.setattr(
        plan_turn_mod, "create_web_page_assets_committed_from_urls", create_committed
    )
    monkeypatch.setattr(plan_turn_mod, "latest_pending_question", AsyncMock(return_value=None))
    monkeypatch.setattr(plan_turn_mod, "has_any_text_material", AsyncMock(return_value=False))
    monkeypatch.setattr(plan_turn_mod, "resolve_default_persona", AsyncMock(return_value=None))
    monkeypatch.setattr(
        "app.chat.video_turn_seats.video_context_lines",
        AsyncMock(return_value=[]),
    )

    class _EmptyScalars:
        def all(self):
            return []

    class _EmptyResult:
        def scalars(self):
            return _EmptyScalars()

        def scalar_one_or_none(self):
            return None

    db = MagicMock()
    db.execute = AsyncMock(return_value=_EmptyResult())
    db.get = AsyncMock(return_value=None)

    project = SimpleNamespace(
        id=project_id,
        user_id=user_id,
        pending_brief=None,
        persona_id=None,
    )
    conversation = SimpleNamespace(id=conversation_id, context=None)
    request = ChatRequest(
        project_id=project_id,
        message=(
            "Make a 45s launch film for https://example.com and "
            "https://docs.example.com/features."
        ),
    )

    turn = plan_turn_mod.PlanTurn(db, user_id, conversation, project, request)
    await turn.assemble(recent=None)

    assert turn.assets == []
    create_committed.assert_not_awaited()
    create_single.assert_not_awaited()


async def _run_process_asset(
    monkeypatch,
    asset: Asset,
    *,
    result: asset_processing.ProcessResult | None = None,
) -> AsyncMock:
    token = uuid4()
    asset_id = asset.id
    warm_mock = AsyncMock()
    monkeypatch.setattr(understanding_mod, "warm_understanding", warm_mock)

    db = MagicMock()
    db.commit = AsyncMock()
    db.rollback = AsyncMock()

    @asynccontextmanager
    async def _fake_session():
        yield db

    async def _fake_processor(_asset, _prior):
        meta = {"capture_url": "https://example.com/"} if _asset.type == AssetType.WEB_PAGE else {}
        return result or asset_processing.ProcessResult(
            extracted_text="hello world",
            meta=meta,
        )

    monkeypatch.setattr(asset_processing, "AsyncSessionLocal", _fake_session)
    monkeypatch.setattr(asset_processing, "_owned_asset", AsyncMock(return_value=asset))
    monkeypatch.setattr(asset_processing, "download_to_cache", AsyncMock(return_value=None))
    monkeypatch.setattr(asset_processing, "_record_reading_activity", AsyncMock())
    monkeypatch.setattr(asset_processing, "upsert_page_reading", AsyncMock())
    monkeypatch.setattr(asset_processing, "_spawn_discovered_pages", AsyncMock())
    monkeypatch.setitem(asset_processing.PROCESSORS, asset.type, [_fake_processor])

    await asset_processing._process_asset(asset_id, token)
    if asset_processing._warm_tasks:
        await asyncio.gather(*list(asset_processing._warm_tasks))
    return warm_mock


@pytest.mark.asyncio
async def test_process_asset_skips_warm_understanding_for_web_page(monkeypatch):
    project_id = uuid4()
    asset = Asset(
        id=uuid4(),
        user_id=uuid4(),
        project_id=project_id,
        type=AssetType.WEB_PAGE,
        file_url=None,
        processing_status=AssetStatus.PROCESSING,
        processing_requested_at=datetime.now(UTC),
        meta={"capture_url": "https://example.com/"},
    )

    warm_mock = await _run_process_asset(monkeypatch, asset)

    assert asset.processing_status == AssetStatus.COMPLETED
    warm_mock.assert_not_awaited()


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "asset_type",
    [AssetType.VIDEO, AssetType.AUDIO, AssetType.TRANSCRIPT, AssetType.IMAGE],
)
async def test_process_asset_calls_warm_understanding_for_non_web_assets(monkeypatch, asset_type):
    project_id = uuid4()
    asset = Asset(
        id=uuid4(),
        user_id=uuid4(),
        project_id=project_id,
        type=asset_type,
        file_url=None,
        processing_status=AssetStatus.PROCESSING,
        processing_requested_at=datetime.now(UTC),
        meta={},
    )

    warm_mock = await _run_process_asset(monkeypatch, asset)

    assert asset.processing_status == AssetStatus.COMPLETED
    warm_mock.assert_awaited_once_with(project_id)


@pytest.mark.asyncio
async def test_process_asset_skips_warm_understanding_for_persona_bound_asset(monkeypatch):
    asset = Asset(
        id=uuid4(),
        user_id=uuid4(),
        project_id=None,
        type=AssetType.IMAGE,
        file_url=None,
        processing_status=AssetStatus.PROCESSING,
        processing_requested_at=datetime.now(UTC),
        meta={},
    )

    warm_mock = await _run_process_asset(monkeypatch, asset)

    assert asset.processing_status == AssetStatus.COMPLETED
    warm_mock.assert_not_awaited()
