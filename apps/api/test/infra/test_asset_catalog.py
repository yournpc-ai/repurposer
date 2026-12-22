"""Catalog synchronization, tenant visibility and deterministic SQL projections."""

import json
from pathlib import Path

import pytest
from sqlalchemy import delete, func, select, update

from app.catalog.search import SearchArgs, search_catalog
from app.catalog.sfx_ingest import Recording, ingest_recording
from app.config import settings
from app.catalog.sync import ensure_builtin_catalog, sync_builtin_catalog
from app.editing.text_presets import TEXT_STYLE_PRESET_CATALOG
from app.editing.catalog import SOUND_ACOUSTICS
from app.models.tables import SoundEffect, User, VisualPreset
from test.support.db_helpers import _user, full_api_client

pytestmark = [pytest.mark.infra, pytest.mark.asyncio]


async def test_catalog_sync_visibility_and_gallery(database):
    owner, outsider = await _user(database), await _user(database)
    async with database.begin() as db:
        await sync_builtin_catalog(db)
        row = await db.scalar(select(VisualPreset).where(VisualPreset.preset_id == "clean"))
        row.use_count = 42
        await db.flush()
        await sync_builtin_catalog(db)
        await db.refresh(row)
        assert row.use_count == 42
        assert dict(
            (
                await db.execute(
                    select(VisualPreset.asset_kind, func.count()).group_by(VisualPreset.asset_kind)
                )
            ).all()
        ) == {"text_preset": len(TEXT_STYLE_PRESET_CATALOG), "color_grade": 10}
        assert await db.scalar(select(func.count()).select_from(SoundEffect)) == 80
        assert not await db.scalar(select(func.count()).select_from(SoundEffect).where(
            SoundEffect.engine_kind == "dsp_recipe", func.jsonb_array_length(SoundEffect.waveform_peaks) != 0))
        db.add_all(
            [
                VisualPreset(
                    preset_id=slug,
                    asset_kind="text_preset",
                    domain="product",
                    category="private",
                    scope="user",
                    owner_id=owner,
                    status=status,
                    name="Private",
                    summary="Tenant-owned",
                )
                for slug, status in (("own", "ready"), ("hidden", "archived"))
            ]
        )
        await db.flush()
        assert (await search_catalog(db, owner, "text_preset", SearchArgs(ids=["own", "hidden"])))["items"][0][
            "id"
        ] == "own"
        assert not (await search_catalog(db, outsider, "text_preset", SearchArgs(ids=["own", "hidden"])))["items"]
        assert not (await search_catalog(db, outsider, "text_preset", SearchArgs(category="private")))[
            "items"
        ]
        hidden = SoundEffect(
            slug="private_take",
            engine_kind="sample",
            name="Private take",
            category="private",
            summary="Owner's recording",
            duration_ms=230,
            scope="user",
            owner_id=owner,
            status="ready",
        )
        db.add(hidden)
        await db.flush()
        assert not (await search_catalog(db, outsider, "sfx", SearchArgs(ids=[hidden.slug])))["items"]
        assert not (await search_catalog(db, outsider, "sfx", SearchArgs(query=hidden.slug)))[
            "items"
        ]
        assert (await search_catalog(db, owner, "sfx", SearchArgs(ids=[hidden.slug])))["items"][0][
            "storage_ready"
        ] is False
        for kind, args in (("color_grade", SearchArgs(query="kodak_warm")), ("text_preset", SearchArgs(query="clean"))):
            outline = (await search_catalog(db, owner, kind, args, gallery=False))["items"][0]
            assert outline["id"] == args.query
            assert "preview_spec" not in outline and outline["props_schema"] and outline["example_props"]
        user = await db.get(User, owner)
    async with full_api_client(database, user) as client:
        for path, key in (
            ("color-grades", "kodak_warm"),
            ("text-presets", "clean"),
            ("sfx", "dsp_deep_hit"),
        ):
            r = await client.get(f"/api/v1/catalog/{path}", params={"query": key, "limit": 1})
            assert r.status_code == 200 and r.json()["items"][0]["id"] == key
            item = r.json()["items"][0]
            assert {"example_props", "props_schema", "params_schema"}.isdisjoint(item)
            if path == "sfx":
                assert "preview_spec" not in item
                assert item["waveform_peaks"] == SOUND_ACOUSTICS[item["recipe_id"]]["waveform_peaks"]
            else:
                assert item["name_zh"] and "preview_spec" not in item
        assert (await client.get("/api/v1/catalog/blocks")).status_code == 404
        r = await client.get("/api/v1/catalog/text-presets", params={"category": "private"})
        assert [row["id"] for row in r.json()["items"]] == ["own"]
        fonts_resp = await client.get("/api/v1/catalog/fonts")
        assert fonts_resp.status_code == 200
        font_items = fonts_resp.json()["items"]
        assert len(font_items) == 11
        assert any(f["id"] == "smiley-sans" and f["file_url"] == "/api/v1/catalog/fonts/smiley-sans/file" for f in font_items)
        font_bin = await client.get("/api/v1/catalog/fonts/bebas-neue/file")
        assert font_bin.status_code == 200 and len(font_bin.content) > 10_000


async def test_recorded_switch_waveform_reaches_sound_gallery(database, monkeypatch, tmp_path):
    monkeypatch.setattr(settings, "s3_endpoint_url", f"local://{tmp_path}")
    pack = Path(__file__).resolve().parents[2] / "assets/sfx"
    entry = next(e for e in json.loads((pack / "manifest.json").read_bytes()) if e["file"] == "switch.wav")
    owner_id = await _user(database)
    async with database.begin() as db:
        await ingest_recording(db, Recording.model_validate(entry), pack)
    async with database() as db:
        user = await db.get(User, owner_id)
        sample = await db.scalar(select(SoundEffect).where(SoundEffect.slug == entry["slug"]))
        peaks = sample.waveform_peaks
        assert len(peaks) == 32 and max(peaks) == pytest.approx(1.0)
        assert min(peaks) < max(peaks)
        assert all(0 <= p <= 1 and p == round(p, 3) for p in peaks)
    async with full_api_client(database, user) as client:
        response = await client.get("/api/v1/catalog/sfx", params={"domain": "interface", "query": entry["slug"]})
        assert response.status_code == 200
        match = next(row for row in response.json()["items"] if row["id"] == entry["slug"])
        assert match["engine_kind"] == "sample" and match["waveform_peaks"] == peaks


async def test_first_catalog_read_removes_retired_builtins_including_archives(database):
    owner = await _user(database)
    async with database() as db:
        await sync_builtin_catalog(db)
        db.add_all([VisualPreset(
            asset_kind="text_preset", preset_id=slug, name=slug, summary="Retired", domain="video",
            category="test", scope=scope, owner_id=owner if scope == "user" else None,
            status="archived", is_builtin=builtin,
        ) for slug, scope, builtin in [
            ("retired_fixture", "platform", True), ("private_fixture", "user", False),
            ("curator_fixture", "platform", False),
        ]])
        await db.commit()
        await ensure_builtin_catalog(db)
        remaining = await db.scalars(select(VisualPreset.preset_id).where(
            VisualPreset.preset_id.in_(["retired_fixture", "private_fixture", "curator_fixture"]),
        ))
        assert set(remaining) == {"private_fixture", "curator_fixture"}


async def test_ensure_builtin_catalog_backfills_sounds_when_visual_catalog_exists(database):
    async with database.begin() as db:
        await sync_builtin_catalog(db)
        await db.execute(delete(SoundEffect).where(SoundEffect.slug != "dsp_click"))
        await db.execute(update(SoundEffect).values(domain="video"))

    async with database() as db:
        await ensure_builtin_catalog(db)

    async with database() as db:
        sounds = dict((await db.execute(
            select(SoundEffect.slug, SoundEffect.domain).where(SoundEffect.engine_kind == "dsp_recipe")
        )).all())
        assert len(sounds) == 80
        assert sounds["dsp_click"] == "interface"
        assert sounds["dsp_tension_radar"] == "video"


def _write_test_mp3(path: Path, seconds: int = 3) -> bytes:
    """Encode a deterministic short stereo MP3 via PyAV for catalog import tests."""
    import av
    import numpy as np

    sample_rate = 44100
    t = np.linspace(0, seconds, sample_rate * seconds, endpoint=False, dtype=np.float32)
    # Rhythmic pulse so BeatGrid and waveform peaks are non-trivial.
    envelope = (0.35 + 0.65 * (np.sin(2 * np.pi * 2.0 * t) > 0).astype(np.float32))
    wave = (0.3 * envelope * np.sin(2 * np.pi * 220.0 * t)).astype(np.float32)
    stereo = np.stack([wave, wave], axis=0)
    with av.open(str(path), mode="w", format="mp3") as container:
        stream = container.add_stream("mp3", rate=sample_rate, layout="stereo")
        frame = av.AudioFrame.from_ndarray(stereo, format="fltp", layout="stereo")
        frame.sample_rate = sample_rate
        for packet in stream.encode(frame):
            container.mux(packet)
        for packet in stream.encode():
            container.mux(packet)
    return path.read_bytes()


async def test_selective_music_import_reconciles_searchable_recording(database, monkeypatch, tmp_path):
    from app.models.tables import Output
    from app.pipeline.music import MusicInUseError, delete_music, search_music_library, seed_default_music
    from app.providers import storage
    from app.tools.video.preparation import snapshot_music_track
    from scripts.import_library_music import _main
    from test.support.db_helpers import _project

    monkeypatch.setattr(settings, "s3_endpoint_url", f"local://{tmp_path / 'storage'}")
    music_dir = tmp_path / "music_src"
    music_dir.mkdir()
    sample_bytes = _write_test_mp3(music_dir / "vlog-nagoya-citypop.mp3", seconds=12)
    assert await _main(music_dir, ["vlog-nagoya-citypop"]) == 0
    assert await _main(music_dir, ["vlog-nagoya-citypop"]) == 0
    async with database() as db:
        created = await seed_default_music(db)
        assert [row.mood for row in created] == ["vlog-nagoya-citypop"]
        track, = await search_music_library(db, genre="city pop", queries=["Sojourn", "ambient"],
                                            categories=["vlog", "cinema"], ids=[str(created[0].id)])
        assert track.id == created[0].id
        assert (tmp_path / "storage" / track.file_path).read_bytes() == sample_bytes
        assert track.meta["category"] == "vlog"
        assert track.meta["format_kind"] == "arc_90s"
        assert len(track.meta["sections"]) == 4
        assert len(track.meta["waveform_peaks"]) == 72
        assert track.meta["beat_grid"]["origin"] == "curated_guided"
        assert track.meta["beat_grid"]["analyzer_version"] == 2
        assert track.meta["beat_grid"]["beats"]
        assert "beats" not in track.meta and "bpm" not in track.meta

        owner = await _user(database)
        project = await _project(database, owner)
        snapshot = await snapshot_music_track(db, track, owner_id=owner)
        assert snapshot.meta["music"]["music_id"] == str(track.id)
        assert snapshot.storage_key != track.file_path

        output = Output(project_id=project, type="clip", render_spec={"music": {"music_id": str(track.id)}})
        db.add(output)
        await db.commit()
        with pytest.raises(MusicInUseError) as blocked:
            await delete_music(db, track.id)
        assert blocked.value.count == 1
        assert await storage.read(track.file_path) == sample_bytes

        await db.delete(output)
        await db.flush()
        await delete_music(db, track.id)
        assert not await storage.exists(track.file_path)
        assert await storage.read(snapshot.storage_key) == sample_bytes


async def test_music_clips_for_window_source_start_offset_and_wrap():
    from uuid import uuid4

    from app.editing.schemas import VersionSettings
    from app.editing.timing import SOURCE_TIMEBASE
    from app.editing.revisions import music_clips_for_window

    settings_obj = VersionSettings(width=1920, height=1080, timebase=3000)
    src_id = uuid4()
    digest = "a" * 64
    # 120s source, start at 30s for a 45s video -> single clip [30s, 75s] without looping
    clips = music_clips_for_window(
        settings=settings_obj,
        start=0,
        end=45 * 3000,
        source_id=src_id,
        digest=digest,
        source_ticks=120 * SOURCE_TIMEBASE,
        id_stem="promo_mid",
        gain_db=-16.0,
        fade_in_seconds=0.8,
        fade_out_seconds=1.5,
        source_start_ticks=30 * SOURCE_TIMEBASE,
    )
    assert len(clips) == 1
    assert clips[0].source.source_range.start == 30 * SOURCE_TIMEBASE
    assert clips[0].source.source_range.end == 75 * SOURCE_TIMEBASE

    # 120s source, start at 100s for a 45s video -> single looping clip [100s, 120s]
    wrapped = music_clips_for_window(
        settings=settings_obj,
        start=0,
        end=45 * 3000,
        source_id=src_id,
        digest=digest,
        source_ticks=120 * SOURCE_TIMEBASE,
        id_stem="promo_wrap",
        gain_db=-16.0,
        fade_in_seconds=0.5,
        fade_out_seconds=1.0,
        source_start_ticks=100 * SOURCE_TIMEBASE,
    )
    assert len(wrapped) == 1
    assert wrapped[0].object.loop is True
    assert wrapped[0].range.start == 0
    assert wrapped[0].range.end == 45 * 3000
    assert wrapped[0].source.source_range.start == 100 * SOURCE_TIMEBASE
    assert wrapped[0].source.source_range.end == 120 * SOURCE_TIMEBASE
