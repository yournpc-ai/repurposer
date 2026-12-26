"""Unit tests for SearchMusicParams.limit and bounded-concurrency web snapshot / upload I/O."""

from __future__ import annotations

import asyncio
import hashlib
import io
from datetime import UTC, datetime
from types import SimpleNamespace
from unittest.mock import AsyncMock, MagicMock
from uuid import uuid4, uuid5

import pytest
from PIL import Image
from pydantic import ValidationError

from app.chat.perception.executes import SearchMusicParams, search_music
from app.models.schemas import AssetType
from app.models.tables import Asset, SourceSnapshot
from app.pipeline import web_capture as web_capture_mod
from app.tools.research import capture as capture_mod
from app.tools.video import preparation as prep_mod


def _png_bytes(width: int, height: int, color: str = "#336699") -> bytes:
    buf = io.BytesIO()
    Image.new("RGB", (width, height), color).save(buf, format="PNG")
    return buf.getvalue()


# ---------------------------------------------------------------------------
# 1. SearchMusicParams.limit validation & forwarding
# ---------------------------------------------------------------------------


def test_search_music_params_limit_validation():
    default_params = SearchMusicParams()
    assert default_params.limit == 12

    valid = SearchMusicParams(query="warm", limit=8)
    assert valid.query == "warm"
    assert valid.limit == 8

    assert SearchMusicParams(limit=1).limit == 1
    assert SearchMusicParams(limit=50).limit == 50

    with pytest.raises(ValidationError):
        SearchMusicParams(query="warm", limit=0)

    with pytest.raises(ValidationError):
        SearchMusicParams(query="warm", limit=51)


@pytest.mark.asyncio
async def test_search_music_forwards_limit_and_honors_ids_floor(monkeypatch):
    from app.pipeline import music as music_mod

    captured_calls: list[dict] = []

    async def fake_search_music_library(db, **kwargs):
        captured_calls.append(kwargs)
        return []

    monkeypatch.setattr(music_mod, "search_music_library", fake_search_music_library)
    monkeypatch.setattr(music_mod, "list_music", AsyncMock(return_value=[]))

    db = MagicMock()
    project = SimpleNamespace(id=uuid4(), user_id=uuid4())

    await search_music(db, project, SearchMusicParams(query="warm", limit=8))
    assert captured_calls[-1]["limit"] == 8
    assert captured_calls[-1]["query"] == "warm"

    # When explicit ids exceed limit, limit expands to cover all requested ids.
    ids = [uuid4() for _ in range(5)]
    await search_music(db, project, SearchMusicParams(ids=ids, limit=3))
    assert captured_calls[-1]["limit"] == 5


# ---------------------------------------------------------------------------
# 2. _freeze_pngs_concurrent concurrency bound, dedupe, deterministic order
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_freeze_pngs_concurrent_bounds_in_flight_and_dedupes(monkeypatch):
    in_flight = 0
    max_in_flight = 0
    seen_calls: list[str] = []

    async def fake_freeze_png(source_key: str, directory: str):
        nonlocal in_flight, max_in_flight
        seen_calls.append(source_key)
        in_flight += 1
        max_in_flight = max(max_in_flight, in_flight)
        try:
            # Vary sleep so later keys finish earlier than earlier keys.
            idx = int(source_key.rsplit("-", 1)[-1])
            await asyncio.sleep(0.015 if idx % 2 == 0 else 0.005)
            return {
                "storage_key": f"{directory}/{source_key}.png",
                "digest": hashlib.sha256(source_key.encode()).hexdigest(),
                "width": 100 + idx,
                "height": 80 + idx,
            }
        finally:
            in_flight -= 1

    monkeypatch.setattr(prep_mod, "_freeze_png", fake_freeze_png)

    assert await prep_mod._freeze_pngs_concurrent([], "snap-dir") == {}

    keys = [f"k-{i}" for i in range(10)] + ["k-2", "k-0", "k-9"]
    result = await prep_mod._freeze_pngs_concurrent(keys, "snap-dir", concurrency=4)

    # Deduplicated: only 10 unique keys called once each.
    assert len(seen_calls) == 10
    assert list(result.keys()) == [f"k-{i}" for i in range(10)]
    # Concurrent execution within semaphore bound.
    assert max_in_flight > 1
    assert max_in_flight <= 4
    for i in range(10):
        assert result[f"k-{i}"]["width"] == 100 + i


# ---------------------------------------------------------------------------
# 3. snapshot_web_native_media & snapshot_web_asset concurrency + DB safety
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_snapshot_web_native_media_freezes_concurrently_and_registers_serially(monkeypatch):
    owner_id = uuid4()
    asset_id = uuid4()
    web_snap_id = uuid4()
    captured_at = datetime.now(UTC)

    rows = []
    digest_by_key: dict[str, str] = {}
    for i in range(6):
        key = f"raw/native-{i}.png"
        digest = hashlib.sha256(f"img-{i}".encode()).hexdigest()
        digest_by_key[key] = digest
        rows.append({
            "media_id": f"m-{i}",
            "role": "hero" if i == 0 else "product",
            "title": f"Image {i}",
            "has_alpha": i % 2 == 0,
            "source_url": f"https://example.com/img-{i}.png",
            "key": key,
            "digest": digest,
        })

    asset = Asset(
        id=asset_id,
        user_id=owner_id,
        project_id=uuid4(),
        type=AssetType.WEB_PAGE,
        meta={"native_media": rows},
        created_at=captured_at,
    )
    web_snapshot = SourceSnapshot(
        id=web_snap_id,
        owner_id=owner_id,
        asset_id=asset_id,
        kind="web",
        storage_key="snap/manifest.json",
        digest="a" * 64,
        meta={},
        captured_at=captured_at,
    )

    freeze_in_flight = 0
    max_freeze_in_flight = 0
    db_in_flight = 0
    max_db_in_flight = 0
    registered_media_ids: list[str] = []

    async def fake_freeze_png(source_key: str, directory: str):
        nonlocal freeze_in_flight, max_freeze_in_flight
        freeze_in_flight += 1
        max_freeze_in_flight = max(max_freeze_in_flight, freeze_in_flight)
        try:
            idx = int(source_key.rsplit("-", 1)[-1].removesuffix(".png"))
            # Earlier rows sleep longer to prove output order is preserved.
            await asyncio.sleep(0.025 - idx * 0.003)
            digest = digest_by_key[source_key]
            return {
                "storage_key": f"{directory}/{digest}.png",
                "digest": digest,
                "width": 320 + idx,
                "height": 240 + idx,
            }
        finally:
            freeze_in_flight -= 1

    async def fake_register_snapshot(db, **kwargs):
        nonlocal db_in_flight, max_db_in_flight
        db_in_flight += 1
        max_db_in_flight = max(max_db_in_flight, db_in_flight)
        try:
            await asyncio.sleep(0.005)
            registered_media_ids.append(kwargs["meta"]["media_id"])
            return SimpleNamespace(
                id=kwargs["identity"],
                storage_key=kwargs["storage_key"],
                digest=kwargs["digest"],
                meta=kwargs["meta"],
            )
        finally:
            db_in_flight -= 1

    monkeypatch.setattr(prep_mod, "_freeze_png", fake_freeze_png)
    monkeypatch.setattr(prep_mod, "register_snapshot", fake_register_snapshot)

    snapshots = await prep_mod.snapshot_web_native_media(
        MagicMock(), asset, web_snapshot, owner_id=owner_id
    )

    assert max_freeze_in_flight > 1
    assert max_db_in_flight == 1
    assert registered_media_ids == [f"m-{i}" for i in range(6)]
    assert [s.id for s in snapshots] == [uuid5(web_snap_id, f"m-{i}") for i in range(6)]
    assert [s.meta["width"] for s in snapshots] == [320 + i for i in range(6)]

    # Digest mismatch still raises honestly.
    rows[2]["digest"] = "0" * 64
    with pytest.raises(ValueError, match="Native image bytes differ from the capture"):
        await prep_mod.snapshot_web_native_media(
            MagicMock(), asset, web_snapshot, owner_id=owner_id
        )


@pytest.mark.asyncio
async def test_snapshot_web_asset_freezes_concurrently_preserves_order_and_validates_first(
    monkeypatch,
):
    owner_id = uuid4()
    asset_id = uuid4()
    captured_at = datetime.now(UTC)

    shots = [
        {
            "view_id": f"view-{i}",
            "key": f"raw/shot-{i}.png",
            "y": i * 800,
            "heading": f"Section {i}",
            "elements": [
                {"id": f"el-{i}-a", "kind": "card", "image_key": f"raw/el-{i}-a.png"},
                {"id": f"el-{i}-b", "kind": "text"},
            ],
        }
        for i in range(4)
    ]
    asset = Asset(
        id=asset_id,
        user_id=owner_id,
        project_id=uuid4(),
        type=AssetType.WEB_PAGE,
        meta={
            "capture_url": "https://example.com/",
            "shots": shots,
            "page": {"key": "raw/page.png", "css_width": 1280, "css_height": 3200},
            "research": {"title": "Example"},
        },
        created_at=captured_at,
    )

    freeze_in_flight = 0
    max_freeze_in_flight = 0
    db_in_flight = 0
    max_db_in_flight = 0

    async def fake_freeze_png(source_key: str, directory: str):
        nonlocal freeze_in_flight, max_freeze_in_flight
        freeze_in_flight += 1
        max_freeze_in_flight = max(max_freeze_in_flight, freeze_in_flight)
        try:
            await asyncio.sleep(0.015)
            digest = hashlib.sha256(source_key.encode()).hexdigest()
            return {
                "storage_key": f"{directory}/{digest}.png",
                "digest": digest,
                "width": 640,
                "height": 480,
            }
        finally:
            freeze_in_flight -= 1

    async def fake_store_source_bytes(
        data: bytes, suffix: str, content_type: str, *, directory: str
    ):
        digest = hashlib.sha256(data).hexdigest()
        return f"{directory}/{digest}{suffix}", digest

    captured_manifest: dict = {}

    async def fake_register_snapshot(db, **kwargs):
        nonlocal db_in_flight, max_db_in_flight
        db_in_flight += 1
        max_db_in_flight = max(max_db_in_flight, db_in_flight)
        try:
            captured_manifest.update(kwargs["meta"])
            return SimpleNamespace(id=uuid4(), meta=kwargs["meta"], digest=kwargs["digest"])
        finally:
            db_in_flight -= 1

    monkeypatch.setattr(prep_mod, "_freeze_png", fake_freeze_png)
    monkeypatch.setattr(prep_mod, "store_source_bytes", fake_store_source_bytes)
    monkeypatch.setattr(prep_mod, "register_snapshot", fake_register_snapshot)

    await prep_mod.snapshot_web_asset(MagicMock(), asset, owner_id=owner_id)

    assert max_freeze_in_flight > 1
    assert max_db_in_flight == 1
    assert [v["view_id"] for v in captured_manifest["views"]] == [f"view-{i}" for i in range(4)]
    for i, view in enumerate(captured_manifest["views"]):
        expected_shot_digest = hashlib.sha256(f"raw/shot-{i}.png".encode()).hexdigest()
        assert view["digest"] == expected_shot_digest
        assert [e["id"] for e in view["elements"]] == [f"el-{i}-a", f"el-{i}-b"]
        expected_el_digest = hashlib.sha256(f"raw/el-{i}-a.png".encode()).hexdigest()
        assert view["elements"][0]["digest"] == expected_el_digest
        assert "image_key" not in view["elements"][0]
        assert "digest" not in view["elements"][1]
    assert captured_manifest["page"]["digest"] == hashlib.sha256(b"raw/page.png").hexdigest()

    # Invalid / duplicate view_id or missing key fails BEFORE any _freeze_png I/O.
    freeze_spy = AsyncMock(side_effect=AssertionError("should not freeze on invalid shots"))
    monkeypatch.setattr(prep_mod, "_freeze_png", freeze_spy)

    dup_asset = Asset(
        id=uuid4(),
        user_id=owner_id,
        project_id=uuid4(),
        type=AssetType.WEB_PAGE,
        meta={
            "capture_url": "https://example.com/",
            "shots": [
                {"view_id": "dup", "key": "raw/a.png"},
                {"view_id": "dup", "key": "raw/b.png"},
            ],
        },
        created_at=captured_at,
    )
    with pytest.raises(ValueError, match="invalid or duplicate web view id"):
        await prep_mod.snapshot_web_asset(MagicMock(), dup_asset, owner_id=owner_id)
    freeze_spy.assert_not_awaited()

    missing_key_asset = Asset(
        id=uuid4(),
        user_id=owner_id,
        project_id=uuid4(),
        type=AssetType.WEB_PAGE,
        meta={
            "capture_url": "https://example.com/",
            "shots": [
                {"view_id": "ok", "key": "raw/a.png"},
                {"view_id": "broken"},
            ],
        },
        created_at=captured_at,
    )
    with pytest.raises(ValueError, match="has no captured image"):
        await prep_mod.snapshot_web_asset(MagicMock(), missing_key_asset, owner_id=owner_id)
    freeze_spy.assert_not_awaited()


# ---------------------------------------------------------------------------
# 4. web_capture_processor concurrent uploads, budget, and deterministic order
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_web_capture_processor_uploads_concurrently_with_deterministic_order(monkeypatch):
    url = "https://example.com/"
    shots = [
        capture_mod.ShotCapture(
            y=i * 600,
            heading=f"Shot {i}",
            png=_png_bytes(120 + i, 90 + i, color=f"#{i + 1}0{i + 2}0{i + 3}0"),
            elements=[
                {"id": f"elem-{i}", "kind": "card", "x": 0.5, "y": 0.5, "w": 0.3, "h": 0.3},
            ],
            view_id=f"view-{i}",
            artifact_role="view",
        )
        for i in range(6)
    ]
    element_images = {
        f"elem-{i}": _png_bytes(40 + i, 30 + i, color=f"#0{i + 1}55aa")
        for i in range(6)
    }
    native_media = [
        capture_mod.NativeMediaAsset(
            media_id=f"native-{i}",
            role="product",
            title=f"Native {i}",
            png=_png_bytes(64 + i, 64 + i, color=f"#aa{i + 1}055"),
            width=64 + i,
            height=64 + i,
            has_alpha=False,
            source_url=f"https://example.com/native-{i}.png",
        )
        for i in range(6)
    ]
    outcome = capture_mod.CaptureOutcome(
        research=capture_mod.extract_research("<title>Example</title>", url),
        text="Example",
        screenshot=shots[0].png,
        final_url=url,
        shots=shots,
        element_images=element_images,
        native_media=native_media,
    )

    in_flight = 0
    max_shots_in_flight = 0
    max_native_in_flight = 0
    saved_keys: list[str] = []

    async def fake_save(key: str, data: bytes, *, content_type: str = ""):
        nonlocal in_flight, max_shots_in_flight, max_native_in_flight
        saved_keys.append(key)
        in_flight += 1
        if "/web-native/" in key:
            max_native_in_flight = max(max_native_in_flight, in_flight)
        elif "-s" in key or "-elem-" in key:
            max_shots_in_flight = max(max_shots_in_flight, in_flight)
        try:
            # Reverse sleep jitter by hash byte so completion order is scrambled.
            delay = 0.005 + (hashlib.sha256(key.encode()).digest()[0] % 5) * 0.005
            await asyncio.sleep(delay)
        finally:
            in_flight -= 1

    monkeypatch.setattr(web_capture_mod, "capture_page", AsyncMock(return_value=outcome))
    monkeypatch.setattr(web_capture_mod, "save", fake_save)

    asset = Asset(
        id=uuid4(),
        user_id=uuid4(),
        project_id=uuid4(),
        type=AssetType.WEB_PAGE,
        meta={"capture_url": url},
    )

    result = await web_capture_mod.web_capture_processor(asset, None)

    assert max_shots_in_flight > 1
    assert max_shots_in_flight <= web_capture_mod._UPLOAD_CONCURRENCY
    assert max_native_in_flight > 1
    assert max_native_in_flight <= web_capture_mod._UPLOAD_CONCURRENCY

    # Exact deterministic output ordering despite scrambled completion order.
    assert [s["view_id"] for s in result.meta["shots"]] == [f"view-{i}" for i in range(6)]
    for i, shot_meta in enumerate(result.meta["shots"]):
        elem = shot_meta["elements"][0]
        assert elem["id"] == f"elem-{i}"
        assert elem["image_key"].endswith(f"-elem-{i}.png")
        assert (elem["image_width"], elem["image_height"]) == (40 + i, 30 + i)
    assert [m["media_id"] for m in result.meta["native_media"]] == [f"native-{i}" for i in range(6)]


@pytest.mark.asyncio
async def test_web_capture_processor_enforces_budget_and_handles_partial_failures(monkeypatch):
    url = "https://example.com/"
    shot_pngs = [_png_bytes(100, 100, color=f"#{i + 1}12233") for i in range(3)]
    elem_png = _png_bytes(50, 50, color="#445566")
    native_pngs = [_png_bytes(70, 70, color=f"#77{i + 1}899") for i in range(3)]

    shots = [
        capture_mod.ShotCapture(
            y=i * 600,
            heading=f"Shot {i}",
            png=shot_pngs[i],
            elements=[{"id": f"e-{i}", "kind": "card", "x": 0.5, "y": 0.5, "w": 0.2, "h": 0.2}],
            view_id=f"v-{i}",
            artifact_role="view",
        )
        for i in range(3)
    ]
    native_media = [
        capture_mod.NativeMediaAsset(
            media_id=f"nm-{i}",
            role="product",
            title=f"NM {i}",
            png=native_pngs[i],
            width=70,
            height=70,
            has_alpha=False,
            source_url=f"https://example.com/nm-{i}.png",
        )
        for i in range(3)
    ]

    # Budget allows shot 0 + elem 0 + shot 1 + elem 1 + native 0 + native 1,
    # while rejecting shot 2 (and its elem 2) and native 2.
    # Wait: let's size budget so shot 0, elem 0, shot 1, native 0, native 1 fit,
    # elem 1 exceeds budget, shot 2 exceeds budget, and native 2 exceeds budget!
    # Check sizes:
    # shot 0 + elem 0 + shot 1 + native 0 + native 1 -> fits if shot_pngs > native_pngs?
    # Better: make elem_png small and shot 2 large so ordering is crystal clear!
    large_shot_2 = _png_bytes(400, 400, color="#991122")
    shots[2].png = large_shot_2
    budget = (
        len(shot_pngs[0])
        + len(elem_png)
        + len(shot_pngs[1])
        + len(elem_png)
        + len(native_pngs[0])
        + len(native_pngs[1])
    )
    # Ensure shot 2 does not fit in remaining budget (remaining = len(native_0) + len(native_1)).
    assert len(large_shot_2) > len(native_pngs[0]) + len(native_pngs[1])

    outcome = capture_mod.CaptureOutcome(
        research=capture_mod.extract_research("<title>Budget</title>", url),
        text="Budget",
        screenshot=shots[0].png,
        final_url=url,
        shots=shots,
        element_images={"e-0": elem_png, "e-1": elem_png, "e-2": elem_png},
        native_media=native_media,
    )

    uploaded_keys: list[str] = []
    failing_native_digest = hashlib.sha256(native_pngs[0]).hexdigest()

    async def fake_save(key: str, data: bytes, *, content_type: str = ""):
        uploaded_keys.append(key)
        await asyncio.sleep(0.005)
        if key.endswith(f"/{failing_native_digest}.png"):
            raise OSError("transient native upload failure")

    monkeypatch.setattr(web_capture_mod, "capture_page", AsyncMock(return_value=outcome))
    monkeypatch.setattr(web_capture_mod, "save", fake_save)
    monkeypatch.setattr(web_capture_mod.settings, "web_capture_max_bytes", budget)

    asset = Asset(
        id=uuid4(),
        user_id=uuid4(),
        project_id=uuid4(),
        type=AssetType.WEB_PAGE,
        meta={"capture_url": url},
    )

    result = await web_capture_mod.web_capture_processor(asset, None)

    # Shot 2 was rejected by budget BEFORE upload (never sent to save).
    assert [s["view_id"] for s in result.meta["shots"]] == ["v-0", "v-1"]
    assert not any(k.endswith("-s2.png") or k.endswith("-e-2.png") for k in uploaded_keys)

    # Native 2 was rejected by budget BEFORE upload; native 0 failed save and was skipped;
    # native 1 succeeded and is preserved in order.
    native_2_digest = hashlib.sha256(native_pngs[2]).hexdigest()
    assert not any(k.endswith(f"/{native_2_digest}.png") for k in uploaded_keys)
    assert [m["media_id"] for m in result.meta["native_media"]] == ["nm-1"]
