"""Offline website fixture through capture, snapshot binding, timeline compilation and CDP export."""
import asyncio
import hashlib
import io
import json
import os
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from threading import Thread
from types import SimpleNamespace
from unittest.mock import AsyncMock
from uuid import UUID

import av
import pytest

from app.config import settings
from app.editing.store import content_of, project_timeline, snapshot_facts
from app.editing.video_spec import compile_video_spec
from app.models.schemas import AssetType
from app.models.tables import Asset, CompositionVersion, Conversation, Message, Project
from app.pipeline.web_capture import web_capture_processor
from app.providers import storage
from app.tools.research import capture
from app.tools.video import preparation
from test.support.db_helpers import _project, _user, timeline_edit


@pytest.mark.infra
@pytest.mark.asyncio
async def test_web_recording_to_timeline_export(database, monkeypatch, tmp_path):
    chrome = os.environ.get("ROOKIE_CHROME") or capture.resolve_chrome_path()
    monkeypatch.setattr(settings, "chrome_path", chrome)
    monkeypatch.setattr(settings, "s3_endpoint_url", f"local://{tmp_path}")
    page = """<style>*{box-sizing:border-box} body{margin:0;height:400vh;background:linear-gradient(#fff,#167)}
        button{position:fixed;top:32px;left:32px;padding:28px}section{height:100vh;font:64px sans-serif}</style>
        <section>Distance and time</section><section>Position after one second</section>
        <button type="button" onclick="document.body.style.background='royalblue'">Overview</button>"""
    (tmp_path / "index.html").write_text(page)
    server = ThreadingHTTPServer(("127.0.0.1", 0), partial(SimpleHTTPRequestHandler, directory=str(tmp_path)))
    Thread(target=server.serve_forever, daemon=True).start()
    port = server.server_port
    url = f"http://demo.example:{port}/"
    # One known test hostname connects to the fixture through the production policy proxy.
    async def fixture_address(host):
        if host != "demo.example":
            raise capture.CaptureBlocked("external fixture request")
        return ["127.0.0.1"]

    monkeypatch.setattr(capture, "_resolve_verified_ips", fixture_address)
    # Keep the fixture on loopback even on hosts with a system HTTP proxy.
    monkeypatch.setattr(capture, "_resolve_upstream_http_proxy", lambda host: None)
    monkeypatch.setattr(capture, "_fetch_html", AsyncMock(return_value=(page, url)))
    owner = await _user(database)
    project_id = await _project(database, owner)
    try:
        async with database() as db:
            asset = Asset(project_id=project_id, user_id=owner, type=AssetType.WEB_PAGE, meta={"capture_url":url})
            db.add(asset)
            await db.flush()
            request = capture.CaptureRequest.model_validate({
                "source_url":url, "source_snapshot_id":asset.id, "states":[{"state_id":"home"}],
                "targets":[{"target_id":"tab", "element_id":"overview"}],
                "record_clips":[{"state_id":"home", "clip_id":"walkthrough", "duration_seconds":2,
                                 "actions":[{"kind":"scroll_to","y":810,"start_seconds":0,"end_seconds":1.5},
                                            {"kind":"click","target_id":"tab","start_seconds":1.5,"end_seconds":1.85}]}],
            })
            plan = capture.compile_capture_request(request, snapshots=[{
                "id":asset.id,"kind":"web","digest":"a"*64,"meta":{"canonical_url":url,
                "views":[{"elements":[{"id":"overview","selector":"button"}]}]},
            }])
            asset.meta = {"capture_url":url,"capture_plan":plan.model_dump(mode="json")}
            result = await web_capture_processor(asset, None)
            assert not result.meta["capture_issues"], result.meta["capture_issues"]
            asset.meta = result.meta
            web = await preparation.snapshot_web_asset(db, asset, owner_id=owner)
            video, = await preparation.snapshot_web_recordings(db, asset, web, owner_id=owner)
            assert video.kind == "video" and video.origin_project_id == project_id
            assert video.meta["origin"] == "web_recording" and video.meta["web_snapshot_id"] == str(web.id)
            assert video.meta["media"] == {"width":1440,"height":810,"fps":60,"codec":"h264",
                                           "duration_seconds":2.0,"has_audio":False}
            image = (await preparation.snapshot_web_image_resources(db, owner_id=owner, web_snapshot=web))[0]
            data = await storage.read(video.storage_key)
            with av.open(io.BytesIO(data)) as movie:
                stream = movie.streams.video[0]
                assert stream.frames == 120 and stream.format.name == "yuv420p"
                samples = [f.to_image().getpixel((800, 400)) for i,f in enumerate(movie.decode(stream)) if i in (0,80,119)]
                assert len(set(samples)) == 3
            (tmp_path / "recording.mp4").write_bytes(data)
            project = await db.get(Project, project_id)
            await project_timeline(db, project)
            chat = Conversation(user_id=owner, project_id=project_id)
            db.add(chat)
            await db.flush()
            opening = Message(conversation_id=chat.id, role="user", content="Draw over the walkthrough", turn_state="in_flight")
            db.add(opening)
            await db.commit()
            turn = SimpleNamespace(project=project, conversation_id=chat.id, turn_id=opening.id)
            await timeline_edit(db, turn, "configure_timeline", {"fps":60}, call_id="configure")
            await timeline_edit(db, turn, "insert_visual", {"source_id":str(video.id), "layout_preset":"fullscreen",
                                "start_seconds":0, "end_seconds":2, "source_start_seconds":0, "source_end_seconds":2},
                                call_id="footage")
            source = """export async function render({root, assets, frame, libs}) {
                const image = new Image(); image.crossOrigin = "anonymous";
                image.src = Object.values(assets)[0]; await image.decode();
                root.drawImage(image, 1420, 30, 450, 253);
                const x = libs.d3.scaleLinear().domain([0,119]).range([60,620])(frame);
                libs.rough.canvas(root.canvas).line(60,850,x,850,{seed:17,stroke:"navy",strokeWidth:5});
                root.font = "64px Caveat"; root.fillStyle = "navy"; root.fillText("Distance over time",60,940);
            }"""
            async def audit_reply(self, endpoint, *, json, headers):
                import httpx
                assert endpoint.endswith("/audit-program")
                return httpx.Response(200, request=httpx.Request("POST",endpoint),
                                      json={"sha256":hashlib.sha256(json["source"].encode()).hexdigest()})
            monkeypatch.setattr("httpx.AsyncClient.post", audit_reply)
            saved = await timeline_edit(db, turn, "insert_program", {
                "kind":"canvas2d","asset_ids":[str(image.id)],"source":source,
                "start_seconds":0,"end_seconds":2,"layer":"above_main"}, call_id="drawing")
            version = await db.get(CompositionVersion, UUID(saved["version_id"]))
            content = content_of(version, project_scenes=True)
            facts = await snapshot_facts(db, {binding.snapshot_id for binding in content.sources})
            spec = compile_video_spec(content, facts, composition_id=version.composition_id, version_id=version.id,
                                      content_digest=version.content_digest)
            await preparation.ensure_font_resources({f["digest"] for f in spec["fonts"]})
            refs = [*spec["fonts"], *spec["program_assets"].values(),
                    *(c["source"] for t in spec["tracks"] for c in t["clips"] if c.get("source"))]
            for ref in refs:
                ref["url"] = f"http://127.0.0.1:{port}/" + ref["url"]
            spec_path = tmp_path / "spec.json"
            spec_path.write_text(json.dumps(spec))

        renderer = await asyncio.create_subprocess_exec(
            "node", "--import", "tsx", "--input-type=module", "-e",
            "import {renderVideo} from './src/video/index.ts'; import fs from 'node:fs';"
            "await renderVideo(JSON.parse(fs.readFileSync(process.argv[1])),process.argv[2],'film');",
            str(spec_path), str(tmp_path), cwd=Path(__file__).resolve().parents[3] / "render",
        )
        assert await renderer.wait() == 0
        with av.open(str(tmp_path / "film.mp4")) as movie:
            stream = movie.streams.video[0]
            assert (stream.width,stream.height,stream.average_rate,stream.frames) == (1920,1080,60,120)
    finally:
        server.shutdown()
        server.server_close()
