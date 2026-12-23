"""Exercise Pixabay stock provider records and every outbound hop without a network service."""
import io
import socket
import subprocess
from dataclasses import asdict
from hashlib import sha256
from unittest.mock import AsyncMock
from uuid import uuid4

import httpx
import imageio_ffmpeg
import pytest
from PIL import Image
from sqlalchemy.ext.asyncio import AsyncSession

from app.chat.service import TurnStopped
from app.config import settings
from app.models.tables import Project, SourceSnapshot
from app.providers import stock_media as stock
from app.providers import storage
from app.tools.video import stock_media as imports
from app.tools.video.stock_media import _media_format


@pytest.mark.asyncio
@pytest.mark.parametrize("failure", ["private DNS", "private redirect", "compressed", "oversize"])
async def test_stock_https_pins_host_and_checks_each_hop(monkeypatch, failure):
    import urllib.request

    monkeypatch.setattr(urllib.request, "getproxies", lambda: {})
    addresses = ["93.184.216.34"]
    if failure == "private DNS":
        addresses.append("127.0.0.1")
    monkeypatch.setattr(socket, "getaddrinfo", lambda *a, **kw: [
        (socket.AF_INET, socket.SOCK_STREAM, 6, "", (ip, 0)) for ip in addresses
    ])
    requests = []

    def handler(request):
        requests.append(request)
        assert request.url.host == "93.184.216.34"
        assert request.headers["host"] == "cdn.pixabay.com"
        assert request.extensions["sni_hostname"] == request.headers["host"]
        if failure == "private redirect":
            return httpx.Response(302, headers={"Location": "https://127.0.0.1/private"})
        if failure == "compressed":
            return httpx.Response(200, headers={"Content-Encoding": "br"},
                                  stream=httpx.ByteStream(b"x"))
        return httpx.Response(200, stream=httpx.ByteStream(b"12345"))

    client = httpx.AsyncClient
    monkeypatch.setattr(httpx, "AsyncClient", lambda **kw: client(
        transport=httpx.MockTransport(handler), **kw,
    ))
    with pytest.raises(stock.StockMediaError):
        await stock._fetch("pixabay", "https://cdn.pixabay.com/photo/test.jpg",
                           purpose="media", limit=4)
    assert len(requests) == (0 if failure == "private DNS" else 1)


def test_pixabay_image_and_video_members():
    image = stock._pixabay_member({
        "id": 195893,
        "pageURL": "https://pixabay.com/photos/flower-195893/",
        "tags": "blossom, bloom, flower",
        "largeImageURL": "https://pixabay.com/get/ed6a99fd0a76647_1280.jpg",
        "user": "Josch13",
    }, "image")
    assert image.provider == "pixabay"
    assert image.license == "Pixabay Content License"
    assert image.source_url in image.attribution
    assert image.media_url.endswith("_1280.jpg")

    video = stock._pixabay_member({
        "id": 125,
        "pageURL": "https://pixabay.com/videos/id-125/",
        "tags": "flowers, yellow, blossom",
        "user": "StudioClip",
        "videos": {
            "large": {
                "url": "https://cdn.pixabay.com/video/2015/08/08/125-135736646_large.mp4",
                "width": 1920,
                "height": 1080,
                "size": 6615235,
            },
            "medium": {
                "url": "https://cdn.pixabay.com/video/2015/08/08/125-135736646_medium.mp4",
                "width": 1280,
                "height": 720,
                "size": 3562083,
            },
        },
    }, "video")
    assert video.kind == "video"
    assert video.media_url.endswith("_large.mp4")

    # Rejects untrusted third-party domains.
    with pytest.raises(stock.StockMediaError):
        stock._pixabay_member({
            "id": 999,
            "pageURL": "https://pixabay.com/photos/x-999/",
            "tags": "evil",
            "largeImageURL": "https://evil.example/x.jpg",
            "user": "Bad",
        }, "image")


@pytest.mark.asyncio
async def test_pixabay_missing_key_skips_requests(monkeypatch, tmp_path):
    env_file = tmp_path / ".env"
    monkeypatch.setitem(settings.model_config, "env_file", env_file)
    monkeypatch.delenv("PIXABAY_API_KEY", raising=False)
    with pytest.raises(stock.StockMediaError, match="PIXABAY_API_KEY"):
        await stock._search("pixabay", "estuary", "video")
    env_file.write_text("PIXABAY_API_KEY=test-fixture\n", encoding="utf-8")
    assert stock._pixabay_key() == "test-fixture"
    monkeypatch.setenv("PIXABAY_API_KEY", "")
    with pytest.raises(stock.StockMediaError, match="PIXABAY_API_KEY"):
        stock._pixabay_key()


def test_html_and_playlists_are_not_visual_stock():
    with pytest.raises(stock.StockMediaError):
        _media_format(b"<html>download temporarily unavailable</html>", "image")
    with pytest.raises(stock.StockMediaError):
        _media_format(b"#EXTM3U\n#EXT-X-TARGETDURATION:3\n#EXTINF:3,\npart.ts\n", "video")


@pytest.mark.asyncio
@pytest.mark.parametrize("change", ["signature", "ephemeral_get", "file", "credit", "id"])
async def test_pixabay_refresh_rechecks_the_rendition(monkeypatch, change):
    if change == "ephemeral_get":
        link = "https://pixabay.com/get/aaa111_1280.jpg"
        row = {
            "id": 7,
            "pageURL": "https://pixabay.com/photos/sunset-7/",
            "tags": "sunset, ocean",
            "user": "Author",
            "largeImageURL": link,
        }
        selected = stock._pixabay_member(row, "image")
        refreshed = "https://pixabay.com/get/bbb222_1280.jpg"
        row["largeImageURL"] = refreshed
        monkeypatch.setenv("PIXABAY_API_KEY", "fixture")
        monkeypatch.setattr(stock, "_json", AsyncMock(return_value={"hits": [row]}))
        assert (await stock.refresh_candidate(selected)).media_url == refreshed
        return

    link = "https://cdn.pixabay.com/video/2024/01/01/7_large.mp4?s=old"
    row = {
        "id": 7,
        "pageURL": "https://pixabay.com/videos/id-7/",
        "tags": "ocean, waves",
        "user": "Author",
        "videos": {"large": {"url": link, "width": 1920, "height": 1080, "size": 1000}},
    }
    selected = stock._pixabay_member(row, "video")
    refreshed = link.replace("s=old", "s=new")
    if change == "file":
        refreshed = refreshed.replace("/7_large.mp4", "/8_large.mp4")
    if change == "credit":
        row["user"] = "Another author"
    if change == "id":
        row["id"] = 8
    row["videos"]["large"]["url"] = refreshed
    monkeypatch.setenv("PIXABAY_API_KEY", "fixture")
    monkeypatch.setattr(stock, "_json", AsyncMock(return_value={"hits": [row]}))
    if change == "signature":
        assert (await stock.refresh_candidate(selected)).media_url == refreshed
    else:
        with pytest.raises(stock.StockMediaError, match="changed"):
            await stock.refresh_candidate(selected)


def test_real_mp4_detected_by_bytes(tmp_path):
    from test.support.media_helpers import encode_mp4

    path = encode_mp4(tmp_path / "test.mp4", width=64, height=48, frames=3)
    assert _media_format(path.read_bytes(), "video") == (".mp4", "video/mp4")


@pytest.mark.asyncio
async def test_pixabay_video_snapshot_and_turn_fence(tmp_path, monkeypatch):
    path = tmp_path / "scene.mp4"
    subprocess.run([imageio_ffmpeg.get_ffmpeg_exe(), "-loglevel", "error", "-f", "lavfi",
                    "-i", "testsrc2=size=64x48:rate=5", "-t", "1", "-c:v", "libx264", str(path)],
                   check=True)
    data = path.read_bytes()
    member = stock.StockCandidate(
        "pixabay", "301", "video", "Ocean dusk", "Owner",
        "https://pixabay.com/videos/id-301/",
        "https://cdn.pixabay.com/video/2024/01/01/301_large.mp4",
        "Pixabay Content License", "https://pixabay.com/service/license-summary/",
    )
    set_id = uuid4()
    db = AsyncMock(spec=AsyncSession)
    db.get.return_value = None
    db.scalar.return_value = {"events": [{"kind": "stock_set", "candidate_set_id": str(set_id),
        "members": [{**asdict(member), "member_index": 0, "attribution": member.attribution}]}]}
    monkeypatch.setattr(settings, "s3_endpoint_url", f"local://{tmp_path}/objects")
    monkeypatch.setattr(stock, "refresh_candidate", AsyncMock(return_value=member))
    monkeypatch.setattr(stock, "download_candidate", AsyncMock(return_value=data))
    save = AsyncMock(wraps=storage.save)
    monkeypatch.setattr(storage, "save", save)
    project = Project(id=uuid4(), user_id=uuid4())
    args = dict(project=project, conversation_id=uuid4(), candidate_set_id=set_id, member_index=0)
    monkeypatch.setattr(imports, "_lock_turn_for_transcript_write",
                        AsyncMock(side_effect=TurnStopped))
    with pytest.raises(TurnStopped):
        await imports.import_stock_candidate(db, turn_id=uuid4(), **args)
    save.assert_not_awaited()
    facts = await imports.import_stock_candidate(db, **args)
    snapshot, = [call.args[0] for call in db.add.call_args_list
                 if isinstance(call.args[0], SourceSnapshot)]
    digest = sha256(data).hexdigest()
    assert facts["sha256"] == snapshot.digest == snapshot.meta["origin"]["sha256"] == digest
    assert snapshot.storage_key == f"{project.user_id}/projects/{project.id}/snapshots/{digest}.mp4"
    assert await storage.read(snapshot.storage_key) == data
    assert facts["duration_seconds"] == pytest.approx(1, abs=0.2)
    assert (snapshot.meta["media"]["width"], snapshot.meta["media"]["height"]) == (64, 48)


@pytest.mark.asyncio
async def test_pixabay_search_and_contact_sheet(monkeypatch):
    monkeypatch.setenv("PIXABAY_API_KEY", "fixture")
    seen_params = []

    async def fake_json(provider, url, **kwargs):
        seen_params.append((url, kwargs.get("params")))
        return {
            "hits": [
                {
                    "id": 10,
                    "pageURL": "https://pixabay.com/photos/lighthouse-10/",
                    "tags": "lighthouse, dusk, fog",
                    "user": "LensCraft",
                    "largeImageURL": "https://pixabay.com/get/lighthouse10_1280.jpg",
                },
                {
                    "id": 11,
                    "pageURL": "https://pixabay.com/photos/sea-11/",
                    "tags": "sea, mist",
                    "user": "SeaEye",
                    "largeImageURL": "https://pixabay.com/get/sea11_1280.jpg",
                },
            ]
        }

    monkeypatch.setattr(stock, "_json", fake_json)
    members, unavailable = await stock.search_media("lighthouse at dusk", "image", orientation="landscape")
    assert unavailable == {}
    assert [m.provider_id for m in members] == ["10", "11"]
    assert seen_params[0][1]["orientation"] == "horizontal"

    buf = io.BytesIO()
    Image.new("RGB", (320, 180), (180, 110, 60)).save(buf, format="JPEG")
    sample_jpeg = buf.getvalue()
    monkeypatch.setattr(stock, "fetch_candidate_thumbnail", AsyncMock(return_value=sample_jpeg))
    rows = [{**asdict(m), "member_index": i, "attribution": m.attribution} for i, m in enumerate(members)]
    sheets = await imports.build_stock_contact_sheet(rows, topic="lighthouse at dusk", orientation="landscape")
    assert len(sheets) == 1
    assert sheets[0].data_url.startswith("data:image/jpeg;base64,")
    assert "#0, #1" in sheets[0].caption
