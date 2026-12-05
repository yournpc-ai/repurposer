"""Measured reference composition and immutable visual stock boundaries."""

import hashlib
import io
from dataclasses import asdict
from unittest.mock import AsyncMock
from uuid import uuid4

import av
import numpy as np
import pytest
from PIL import Image
from sqlalchemy.ext.asyncio import AsyncSession

from app.config import settings
from app.models.tables import Project
from app.providers import stock_media, storage
from app.providers.stock_media import StockCandidate, StockMediaError
from app.tools.video.reference_probe import _inspect
from app.tools.video.stock_media import import_stock_candidate
from test.support.media_helpers import encode_mp4


def test_reference_probe_aligns_sheet_and_cut_frames(tmp_path):
    path = tmp_path / "cut.mp4"
    with av.open(str(path), "w") as out:
        stream = out.add_stream("h264", rate=30)
        stream.width, stream.height, stream.pix_fmt = 90, 160, "yuv420p"
        for i in range(60):
            rgb = np.full((160, 90, 3), 225 if i >= 32 else 25, dtype=np.uint8)
            for packet in stream.encode(av.VideoFrame.from_ndarray(rgb, format="rgb24")):
                out.mux(packet)
        for packet in stream.encode():
            out.mux(packet)
    digest = hashlib.sha256(path.read_bytes()).hexdigest()
    report, images = _inspect(path, digest, {}, 180000)
    sheet, detail = images[0][1], images[-1][1]
    assert (report["aspect_ratio"], report["fps"], report["duration_seconds"]) == ("9:16", 30, 2)
    assert (report["width"], report["height"]) == (90, 160)
    (cut,) = report["rhythm"]["estimated_cut_windows"]
    assert cut["after_s"] < 32 / 30 <= cut["by_s"]
    assert report["audio_tracks"] == [] and report["audio_profile"] is None
    assert report["asr"]["available"] is False
    assert report["cut_frames"] == [{"seconds": pytest.approx(32 / 30, abs=1e-6), "sha256": hashlib.sha256(detail).hexdigest()}]
    page = report["contact_sheets"][0]
    assert hashlib.sha256(sheet).hexdigest() == page["sha256"]
    frames = page["frames"]
    assert frames[0]["seconds"] == 0
    with Image.open(io.BytesIO(sheet)) as im:
        assert im.format == "JPEG" and im.height > im.width
    with pytest.raises(ValueError, match="digest"):
        _inspect(path, "0" * 64, {}, 180000)


def test_reference_probe_measures_the_audio_stream(tmp_path):
    path = encode_mp4(
        tmp_path / "audio.mp4",
        width=160,
        height=90,
        fps=10,
        frames=20,
        audio=True,
        audio_rate=48000,
        tone_hz=220,
        fill_rgb=(40, 90, 150),
    )
    from app.tools.music.beats import analyze_audio_profile

    data = path.read_bytes()
    digest = hashlib.sha256(data).hexdigest()
    profile = analyze_audio_profile(data)
    words = [{"word": "first", "start": 0.1, "end": 0.3}, {"word": "next", "start": 1.0, "end": 1.4}]
    report, _ = _inspect(path, digest, {"audio_profile": profile, "words": words}, 180000, 0.8, 1.6)
    (stream,) = report["audio_tracks"]
    assert stream["codec"] == "aac" and stream["sample_rate_hz"] == 48000
    assert stream["duration_seconds"] == pytest.approx(2, abs=0.1)
    assert report["rhythm"]["estimated_cut_windows"] == []
    assert report["audio_profile"]["sections"]
    assert report["audio_profile"]["onsets"] == [{**p, "idx": i} for i, p in enumerate(profile["onsets"]) if .8 <= p["t"] < 1.6]
    assert report["asr"]["words"] == [{"text": "next", "start_s": 1, "end_s": 1.4}]
    assert all(.8 <= f["seconds"] < 1.6 for page in report["contact_sheets"] for f in page["frames"])
    with pytest.raises(ValueError, match="no measured audio profile"):
        _inspect(path, digest, {}, 180000)


@pytest.mark.asyncio
async def test_probe_rejects_foreign_snapshot_before_reading_storage(monkeypatch):
    from app.chat.video_turn_seats import probe_reference_seat
    from app.models.schemas import ProbeReferenceVideoArgs
    from app.models.tables import SourceSnapshot

    project = Project(id=uuid4(), user_id=uuid4())
    snapshot = SourceSnapshot(id=uuid4(), owner_id=uuid4(), origin_project_id=project.id, kind="video")
    db = AsyncMock(spec=AsyncSession)
    db.get.return_value = snapshot
    download = AsyncMock()
    monkeypatch.setattr(storage, "download_to_temp", download)
    result = await probe_reference_seat(db, project, ProbeReferenceVideoArgs(snapshot_id=snapshot.id))
    assert not result.ok and str(snapshot.id) not in result.text
    download.assert_not_awaited()


@pytest.mark.asyncio
async def test_probe_reuses_real_evidence_across_snapshots_but_isolates_windows_and_words(tmp_path, monkeypatch):
    from unittest.mock import Mock
    from app.models.tables import SourceSnapshot
    from app.tools.video import reference_probe

    monkeypatch.setattr(settings, "s3_endpoint_url", f"local://{tmp_path}")
    data = encode_mp4(tmp_path / "source.mp4", width=120, height=80, fps=12, frames=24).read_bytes()
    digest = hashlib.sha256(data).hexdigest()
    project = Project(id=uuid4(), user_id=uuid4())
    snap = SourceSnapshot(id=uuid4(), owner_id=project.user_id, origin_project_id=project.id,
                          digest=digest, storage_key="inputs/clip.mp4", duration_ticks=180000, kind="video", meta={})
    await storage.save(snap.storage_key, data)
    db = AsyncMock(spec=AsyncSession)
    db.get.return_value = snap
    inspect = Mock(wraps=_inspect)
    monkeypatch.setattr(reference_probe, "_inspect", inspect)
    cold, images = await reference_probe.probe_reference_video(db, project=project, snapshot_id=snap.id)
    snap.id = uuid4()
    warm = await reference_probe.probe_reference_video(db, project=project, snapshot_id=snap.id)
    assert warm == ({**cold, "snapshot_id": str(snap.id)}, images)
    inspect.assert_called_once()
    partial, _ = await reference_probe.probe_reference_video(db, project=project, snapshot_id=snap.id, end_seconds=1)
    assert partial["window_seconds"] == [0, 1]
    snap.meta = {"words": [{"word": "hello", "start": 0, "end": 0.5}]}
    revised, _ = await reference_probe.probe_reference_video(db, project=project, snapshot_id=snap.id)
    assert revised["asr"]["words"][0]["text"] == "hello" and inspect.call_count == 3


def _candidate():
    return StockCandidate(
        provider="wikimedia",
        provider_id="234",
        kind="image",
        title="Mountain pass",
        author="Photographer",
        source_url="https://commons.wikimedia.org/wiki/File:Mountain_pass.jpg",
        media_url="https://upload.wikimedia.org/wikipedia/commons/1/12/Mountain_pass.jpg",
        license="CC-BY 4.0",
        license_url="https://creativecommons.org/licenses/by/4.0/",
    )


@pytest.mark.parametrize(
    "override",
    [
        {"media_url": "https://169.254.169.254/latest/"},
        {"media_url": "https://upload.wikimedia.org@127.0.0.1/private"},
        {"license_url": "https://creativecommons.org/licenses/by-sa/4.0/"},
        {"license": "CC0"},
    ],
)
@pytest.mark.asyncio
async def test_import_rejects_persisted_unsafe_destination_or_license(override, monkeypatch):
    member = _candidate()
    archived = {**asdict(member), "member_index": 0, "attribution": member.attribution, **override}
    set_id = uuid4()
    db = AsyncMock(spec=AsyncSession)
    db.scalar.return_value = {
        "events": [{"kind": "stock_set", "candidate_set_id": str(set_id), "members": [archived]}]
    }
    fetch = AsyncMock()
    monkeypatch.setattr(stock_media, "refresh_candidate", fetch)
    with pytest.raises(StockMediaError):
        await import_stock_candidate(
            db,
            project=Project(id=uuid4(), user_id=uuid4()),
            conversation_id=uuid4(),
            candidate_set_id=set_id,
            member_index=0,
        )
    fetch.assert_not_called()


@pytest.mark.asyncio
async def test_import_fixes_real_stock_bytes_provenance_and_rejects_damaged_replay(
    tmp_path, monkeypatch
):
    monkeypatch.setattr(settings, "s3_endpoint_url", f"local://{tmp_path}")
    picture = io.BytesIO()
    Image.new("RGB", (10, 12), "olive").save(picture, format="PNG")
    data = picture.getvalue()
    sha = hashlib.sha256(data).hexdigest()
    member = _candidate()
    monkeypatch.setattr(stock_media, "refresh_candidate", AsyncMock(return_value=member))
    monkeypatch.setattr(stock_media, "download_candidate", AsyncMock(return_value=data))
    set_id = uuid4()
    project = Project(id=uuid4(), user_id=uuid4())
    args = dict(project=project, conversation_id=uuid4(), candidate_set_id=set_id, member_index=0)
    archive = {
        "events": [
            {
                "kind": "stock_set",
                "candidate_set_id": str(set_id),
                "members": [
                    {**asdict(member), "member_index": 0, "attribution": member.attribution}
                ],
            }
        ]
    }
    db = AsyncMock(spec=AsyncSession)
    db.get.return_value = None
    db.scalar.return_value = archive
    result = await import_stock_candidate(db, **args)
    asset, snapshot = (call.args[0] for call in db.add.call_args_list)
    assert snapshot.asset_id == asset.id and snapshot.origin_project_id == project.id
    assert result["sha256"] == result["snapshot_digest"] == snapshot.digest == sha
    assert result["origin"] == asset.meta["origin"] == snapshot.meta["origin"]
    assert {
        key: result["origin"][key]
        for key in ("source_url", "license", "provider", "attribution", "sha256")
    } == {
        "provider": member.provider,
        "source_url": member.source_url,
        "license": member.license,
        "attribution": member.attribution,
        "sha256": sha,
    }
    assert await storage.read(snapshot.storage_key) == data
    db.get.return_value = asset
    db.scalar.side_effect = [archive, snapshot, archive, snapshot]
    assert (await import_stock_candidate(db, **args)) == result
    storage.local_storage_path(snapshot.storage_key).write_bytes(b"damaged")
    with pytest.raises(StockMediaError, match="SHA-256"):
        await import_stock_candidate(db, **args)
    stock_media.download_candidate.assert_awaited_once()
