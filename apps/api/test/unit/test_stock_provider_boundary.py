"""Exercise provider records and every outbound hop without a network service."""
import socket
import subprocess
from dataclasses import asdict
from hashlib import sha256
from unittest.mock import AsyncMock
from uuid import uuid4

import httpx
import imageio_ffmpeg
import pytest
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
        assert request.headers["host"] == "upload.wikimedia.org"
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
        await stock._fetch("wikimedia", "https://upload.wikimedia.org/test.jpg",
                           purpose="media", limit=4)
    assert len(requests) == (0 if failure == "private DNS" else 1)


def archive_record(license_url, rights=None):
    return {
        "metadata": {"identifier": "harbor", "creator": "Archive donor", "mediatype": "movies",
                     "title": "Harbor", "licenseurl": license_url, "rights": rights},
        "files": [{"name": "harbor scene.mp4", "size": "200"}],
    }


@pytest.mark.parametrize("where, license_url, rights", [
    ("item", "https://creativecommons.org/licenses/by-nc/4.0/", None),
    ("item", "https://creativecommons.org/licenses/by/4.0/", "All rights reserved"),
    ("file", "https://creativecommons.org/licenses/by/4.0/", "Non-commercial use only"),
    ("file", "https://creativecommons.org/licenses/by-sa/4.0/", None),
])
def test_archive_checks_item_and_file_rights(where, license_url, rights):
    record = archive_record("https://creativecommons.org/licenses/by/4.0/")
    target = record["metadata"] if where == "item" else record["files"][0]
    target.update(licenseurl=license_url, rights=rights)
    with pytest.raises(stock.StockMediaError):
        stock._archive_member(record, "video")


def test_archive_freezes_specific_file_and_explicit_public_domain():
    member = stock._archive_member(archive_record(None, "Public Domain"), "video")
    assert member.license == "Public Domain"
    assert member.provider_id == "harbor/harbor scene.mp4"
    assert member.media_url.endswith("/harbor/harbor%20scene.mp4")


def test_commons_and_pexels_keep_distinct_licenses():
    page = {"pageid": 4, "title": "File:Scene.png", "imageinfo": [{
        "descriptionurl": "https://commons.wikimedia.org/wiki/File:Scene.png",
        "url": "https://upload.wikimedia.org/scene.png",
        "extmetadata": {"Artist": {"value": "<b>Susan</b>"},
                        "LicenseShortName": {"value": "CC BY 4.0"},
                        "LicenseUrl": {"value": "http://creativecommons.org/licenses/by/4.0/"}},
    }]}
    member = stock._commons_member(page)
    assert (member.license, member.author) == ("CC-BY 4.0", "Susan")
    page["imageinfo"][0]["extmetadata"]["LicenseShortName"]["value"] = "CC BY-SA 4.0"
    with pytest.raises(stock.StockMediaError):
        stock._commons_member(page)
    pexels = stock._pexels_member({
        "id": 7, "url": "https://www.pexels.com/video/7/", "user": {"name": "A. Author"},
        "video_files": [{"file_type": "video/mp4", "width": 1280,
                         "link": "https://videos.pexels.com/7.mp4"}],
    }, "video")
    assert pexels.license == "Pexels License"
    assert pexels.source_url in pexels.attribution


@pytest.mark.asyncio
async def test_pexels_missing_key_skips_requests(monkeypatch, tmp_path):
    env_file = tmp_path / ".env"
    monkeypatch.setitem(settings.model_config, "env_file", env_file)
    monkeypatch.delenv("PEXELS_API_KEY", raising=False)
    with pytest.raises(stock.StockMediaError, match="PEXELS_API_KEY"):
        await stock._search("pexels", "estuary", "video")
    env_file.write_text("PEXELS_API_KEY=test-fixture\n", encoding="utf-8")
    assert stock._pexels_key() == "test-fixture"
    monkeypatch.setenv("PEXELS_API_KEY", "")
    with pytest.raises(stock.StockMediaError, match="PEXELS_API_KEY"):
        stock._pexels_key()


def test_html_and_playlists_are_not_visual_stock():
    with pytest.raises(stock.StockMediaError):
        _media_format(b"<html>download temporarily unavailable</html>", "image")
    with pytest.raises(stock.StockMediaError):
        _media_format(b"#EXTM3U\n#EXT-X-TARGETDURATION:3\n#EXTINF:3,\npart.ts\n", "video")


@pytest.mark.parametrize("change", ["signature", "file", "rendition", "credit", "id"])
async def test_pexels_refresh_rechecks_the_rendition(monkeypatch, change):
    link = "https://player.vimeo.com/external/7.mp4?s=old&profile_id=5"
    row = {"id": 7, "url": "https://www.pexels.com/video/7/", "user": {"name": "Author"},
           "video_files": [{"file_type": "video/mp4", "width": 1280, "link": link}]}
    selected = stock._pexels_member(row, "video")
    refreshed = link.replace("s=old", "s=new")
    if change == "file":
        refreshed = refreshed.replace("/7.mp4", "/8.mp4")
    if change == "rendition":
        refreshed = refreshed.replace("profile_id=5", "profile_id=6")
    if change == "credit":
        row["user"]["name"] = "Another author"
    if change == "id":
        row["id"] = 8
    row["video_files"][0]["link"] = refreshed
    monkeypatch.setenv("PEXELS_API_KEY", "fixture")
    monkeypatch.setattr(stock, "_json", AsyncMock(return_value=row))
    if change == "signature":
        assert (await stock.refresh_candidate(selected)).media_url == refreshed
    else:
        with pytest.raises(stock.StockMediaError, match="changed"):
            await stock.refresh_candidate(selected)


def test_real_mp4_detected_by_bytes(tmp_path):
    from test.support.media_helpers import encode_mp4

    path = encode_mp4(tmp_path / "test.mp4", width=64, height=48, frames=3)
    assert _media_format(path.read_bytes(), "video") == (".mp4", "video/mp4")


@pytest.mark.parametrize("suffix,codec,mime", [
    (".webm", "libvpx", "video/webm"), (".ogv", "libtheora", "video/ogg"),
])
async def test_commons_video_snapshot(tmp_path, monkeypatch, suffix, codec, mime):
    path = tmp_path / f"scene{suffix}"
    subprocess.run([imageio_ffmpeg.get_ffmpeg_exe(), "-loglevel", "error", "-f", "lavfi",
                    "-i", "testsrc2=size=64x48:rate=5", "-t", "1", "-c:v", codec, str(path)],
                   check=True)
    data = path.read_bytes()
    member = stock.StockCandidate(
        "wikimedia", "301", "video", "Scene", "Owner",
        "https://commons.wikimedia.org/wiki/File:Scene" + suffix,
        "https://upload.wikimedia.org/Scene" + suffix,
        "CC0", "https://creativecommons.org/publicdomain/zero/1.0/",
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
    assert snapshot.storage_key == f"{project.user_id}/projects/{project.id}/snapshots/{digest}{suffix}"
    assert await storage.read(snapshot.storage_key) == data
    assert facts["duration_seconds"] == pytest.approx(1, abs=0.2)
    assert (snapshot.meta["media"]["width"], snapshot.meta["media"]["height"]) == (64, 48)
    assert [call.kwargs["content_type"] for call in save.await_args_list] == [mime, mime]


def test_commons_quality_and_orientation_filter():
    def _page(pageid, w, h, *, thumb=None):
        info = {
            "descriptionurl": f"https://commons.wikimedia.org/wiki/File:P{pageid}.jpg",
            "url": f"https://upload.wikimedia.org/wikipedia/commons/p{pageid}.jpg",
            "width": w,
            "height": h,
            "extmetadata": {
                "Artist": {"value": "Photographer"},
                "LicenseShortName": {"value": "CC0"},
                "LicenseUrl": {"value": "http://creativecommons.org/publicdomain/zero/1.0/deed.en"},
            },
        }
        if thumb:
            info["thumburl"] = thumb
        return {"pageid": pageid, "title": f"File:P{pageid} (Unsplash).jpg", "imageinfo": [info]}

    wide = stock._commons_member(
        _page(1, 3000, 2000, thumb="https://upload.wikimedia.org/wikipedia/commons/thumb/p1/1920px-p1.jpg"),
        orientation="landscape",
        enforce_quality=True,
    )
    assert wide.media_url.endswith("/1920px-p1.jpg")
    assert stock._wikimedia_thumb_url(wide.media_url).endswith("/480px-p1.jpg")

    with pytest.raises(stock.StockMediaError):
        stock._commons_member(_page(2, 1080, 1920), orientation="landscape", enforce_quality=True)
    with pytest.raises(stock.StockMediaError):
        stock._commons_member(_page(3, 640, 400), orientation="landscape", enforce_quality=True)

    tall = stock._commons_member(_page(4, 1080, 1920), orientation="portrait", enforce_quality=True)
    assert tall.provider_id == "4"


@pytest.mark.asyncio
async def test_commons_search_prioritizes_unsplash_cc0_and_builds_contact_sheet(monkeypatch):
    import io
    from PIL import Image

    def _page(pageid, title):
        return {
            "pageid": pageid,
            "title": title,
            "imageinfo": [{
                "descriptionurl": f"https://commons.wikimedia.org/wiki/File:P{pageid}.jpg",
                "url": f"https://upload.wikimedia.org/wikipedia/commons/p{pageid}.jpg",
                "thumburl": f"https://upload.wikimedia.org/wikipedia/commons/thumb/p{pageid}/1920px-p{pageid}.jpg",
                "width": 2400,
                "height": 1600,
                "extmetadata": {
                    "Artist": {"value": "Unsplash Author"},
                    "LicenseShortName": {"value": "CC0"},
                    "LicenseUrl": {"value": "https://creativecommons.org/publicdomain/zero/1.0/"},
                },
            }],
        }

    queries = []

    async def fake_commons_pages(**params):
        queries.append(params["gsrsearch"])
        if params["gsrsearch"].startswith("Unsplash "):
            return [_page(10, "File:Golden Sunset (Unsplash).jpg"), _page(11, "File:Forest Road (Unsplash).jpg")]
        return [_page(10, "File:Golden Sunset (Unsplash).jpg"), _page(12, "File:Mountain Dawn.jpg")]

    monkeypatch.setattr(stock, "_commons_pages", fake_commons_pages)
    members = await stock._search("wikimedia", "autumn sunset", "image", orientation="landscape")
    assert queries[0].startswith("Unsplash autumn sunset")
    assert [m.provider_id for m in members] == ["10", "11", "12"]

    buf = io.BytesIO()
    Image.new("RGB", (320, 180), (180, 110, 60)).save(buf, format="JPEG")
    sample_jpeg = buf.getvalue()
    monkeypatch.setattr(stock, "fetch_candidate_thumbnail", AsyncMock(return_value=sample_jpeg))
    rows = [{**asdict(m), "member_index": i, "attribution": m.attribution} for i, m in enumerate(members)]
    sheets = await imports.build_stock_contact_sheet(rows, topic="autumn sunset", orientation="landscape")
    assert len(sheets) == 1
    assert sheets[0].data_url.startswith("data:image/jpeg;base64,")
    assert "#0, #1, #2" in sheets[0].caption
