"""Unit tests for editable personal library Markdown documents (/api/v1/assets/library/docs)."""

from __future__ import annotations

import importlib
from datetime import datetime, timezone
from types import SimpleNamespace
from uuid import uuid4

import pytest

from app.models.schemas import AssetStatus, AssetType
from app.models.tables import Asset

lib_routes = importlib.import_module("app.pipeline.routes.library")


class _FakeDB:
    def __init__(self) -> None:
        self.rows: dict[object, Asset] = {}

    def add(self, obj: Asset) -> None:
        self.rows[obj.id] = obj

    async def commit(self) -> None:
        return None

    async def refresh(self, obj: Asset) -> None:
        if obj.created_at is None:
            obj.created_at = datetime.now(timezone.utc)

    async def scalar(self, stmt):
        # Single-doc lookup used by get/update
        if not self.rows:
            return None
        return next(iter(self.rows.values()))

    async def scalars(self, stmt):
        return SimpleNamespace(all=lambda: list(self.rows.values()), __iter__=lambda self_: iter(self.rows.values()))


@pytest.mark.asyncio
async def test_create_get_append_and_replace_library_doc(monkeypatch):
    saved_blobs: dict[str, bytes] = {}

    async def fake_save(key: str, data, content_type: str | None = None, create_only: bool = False):
        saved_blobs[key] = bytes(data)
        return key

    monkeypatch.setattr(lib_routes.storage, "save", fake_save)

    db = _FakeDB()
    user = SimpleNamespace(id=uuid4())

    created = await lib_routes.create_library_doc(
        lib_routes.CreateLibraryDocRequest(
            title="四维人格运营心法",
            content="# 核心定位\n\n星座 × MBTI × 依恋型 × 性格色彩。",
            tags=["#四维体系", "运营心法", "四维体系"],
            doc_kind="playbook",
        ),
        db=db,
        current_user=user,
    )
    assert created.title == "四维人格运营心法"
    assert created.doc_kind == "playbook"
    assert created.tags == ["四维体系", "运营心法"]
    assert "四维" not in created.content or "星座" in created.content
    assert len(saved_blobs) == 1

    # Append a scouted intel item cleanly
    appended = await lib_routes.update_library_doc(
        created.id,
        lib_routes.UpdateLibraryDocRequest(
            content="## 2026-12-29 搜推痛点\n\n- 天蝎男冷战怎么办",
            mode="append",
        ),
        db=db,
        current_user=user,
    )
    assert "---" in appended.content
    assert "核心定位" in appended.content
    assert "天蝎男冷战怎么办" in appended.content

    # Replace mode edits full document
    replaced = await lib_routes.update_library_doc(
        created.id,
        lib_routes.UpdateLibraryDocRequest(
            title="四维人格运营心法 v2",
            content="# v2\n\n30 秒强钩子 + 评论区观点对立。",
            mode="replace",
            doc_kind="topics",
        ),
        db=db,
        current_user=user,
    )
    assert replaced.title == "四维人格运营心法 v2"
    assert replaced.doc_kind == "topics"
    assert replaced.content == "# v2\n\n30 秒强钩子 + 评论区观点对立。"
    stored_key = next(iter(saved_blobs))
    assert saved_blobs[stored_key].decode("utf-8") == replaced.content


def test_create_library_doc_rejects_non_http_source_url():
    from pydantic import ValidationError

    with pytest.raises(ValidationError):
        lib_routes.CreateLibraryDocRequest(
            title="Bad Link",
            content="hello",
            source_url="javascript:alert(1)",
        )


@pytest.mark.asyncio
async def test_append_library_doc_preserves_storage_text_when_extracted_text_is_none(monkeypatch):
    owner_id = uuid4()
    asset_id = uuid4()
    valid_key = lib_routes.storage.library_key(owner_id, asset_id, "legacy.md")
    saved_blobs: dict[str, bytes] = {valid_key: b"# Legacy Content"}

    async def fake_read(key: str) -> bytes:
        return saved_blobs[key]

    async def fake_save(key: str, data, content_type: str | None = None, create_only: bool = False):
        saved_blobs[key] = bytes(data)
        return key

    monkeypatch.setattr(lib_routes.storage, "read", fake_read)
    monkeypatch.setattr(lib_routes.storage, "save", fake_save)

    db = _FakeDB()
    asset = Asset(
        id=asset_id,
        user_id=owner_id,
        type=AssetType.PAST_MATERIAL,
        file_url=valid_key,
        title="Legacy Doc",
        extracted_text=None,
        meta={"doc_kind": "note", "tags": []},
        processing_status=AssetStatus.COMPLETED,
    )
    db.add(asset)

    updated = await lib_routes.update_library_doc(
        asset_id,
        lib_routes.UpdateLibraryDocRequest(content="Appended section", mode="append"),
        db=db,
        current_user=SimpleNamespace(id=owner_id),
    )
    assert "# Legacy Content" in updated.content
    assert "Appended section" in updated.content
    assert saved_blobs[valid_key].decode("utf-8") == updated.content
