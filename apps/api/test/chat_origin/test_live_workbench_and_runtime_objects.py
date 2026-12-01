"""Live workbench ownership, preview resources and verified chat object references."""

from uuid import uuid4

import httpx
import pytest
from fastapi import FastAPI

from app.dependencies import get_db
from app.main import app
from app.models.tables import CompositionVersion
from app.pipeline.routes.projects import _runtime_render_client, router as projects_router
from app.platform.auth import create_access_token
from test.support.db_helpers import _create, _project, _snapshots, _user



pytestmark = pytest.mark.chat_origin


async def test_chat_runtime_selection_reaches_only_dynamic_context_and_replays(database, monkeypatch):
    import json

    from app.chat.intent import intent_router
    from app.models.tables import User
    from test.support.chat_http import post_chat, tool
    from test.support.db_helpers import ScriptedToolClient, bind_test_database, full_api_client

    bind_test_database(monkeypatch, database)
    owner = await _user(database)
    project = await _project(database, owner)
    await _snapshots(database, owner)
    composition, version, _ = await _create(database, owner, project)
    target = {"version_id": str(version.id), "content_digest": version.content_digest, "frame": 60,
              "scene_id": "scn_open", "clip_id": "clp_title", "object_id": "obj_title", "object_kind": "text",
              "bbox": {"x": 0.1, "y": 0.2, "width": 0.5, "height": 0.2}}
    background = {**target, "clip_id": "clp_bg", "object_id": "obj_bg", "object_kind": "image",
                  "bbox": {"x": 0, "y": 0, "width": 1, "height": 1}}
    prose = "Read the selected objects."
    selected = [target, background]
    body = prose + "\n\n" + json.dumps({"runtime_objects": selected}, separators=(",", ":"))
    verified = [{**hit, "composition_id": str(composition.id)} for hit in selected]
    llm = ScriptedToolClient([tool("answer", {}, "Ready."), tool("inspect_clip", {"clip_id": "clp_title"}),
                              tool("answer", {}, "The title is selected.")], streaming=True)
    monkeypatch.setattr(intent_router, "client", llm)
    monkeypatch.setattr("app.providers.llm.get_llm_client", lambda: llm)
    async with database() as db:
        user = await db.get(User, owner)
    async with full_api_client(database, user) as client:
        await post_chat(client, project, "Read this work.")
        frames = await post_chat(client, project, body)
        complete = frames[-1][1]
        user_message = complete["user_message"]
        assert user_message["content"] == prose
        assert user_message["intent"]["runtime_objects"] == verified
        history_url = f"/api/v1/chat/conversations/{complete['conversation_id']}/messages"
        history = await client.get(history_url)
        assert history.status_code == 200
        replay = next(m for m in history.json()["items"] if m["id"] == user_message["id"])
        assert replay["content"] == prose and replay["intent"]["runtime_objects"] == verified

        # Changing even one member rejects the entire selection before a visible opening exists.
        for invalid in ({"content_digest": "0" * 64}, {"scene_id": "elsewhere"}, {"clip_id": "clp_bg"},
                        {"object_id": "invented"}, {"object_kind": "shape"}, {"frame": 0}, {"frame": 9999},
                        {"bbox": {"x": 0.9, "y": 0, "width": 0.5, "height": 1}}):
            rejected = await client.post("/api/v1/chat", json={"project_id": str(project),
                "message": prose + "\n\n" + json.dumps({"runtime_objects": [background, {**target, **invalid}]})})
            assert rejected.status_code == 422, rejected.text
        same_owner_project = await _project(database, owner)
        cross = await client.post("/api/v1/chat", json={"project_id": str(same_owner_project), "message": body})
        assert cross.status_code == 404
        assert (await client.get(history_url)).json()["items"] == history.json()["items"]

    outsider = await _user(database)
    outsider_project = await _project(database, outsider)
    async with database() as db:
        other = await db.get(User, outsider)
    async with full_api_client(database, other) as client:
        cross = await client.post("/api/v1/chat", json={"project_id": str(outsider_project), "message": body})
        assert cross.status_code == 404

    assert len(llm.calls) == 3
    def prefix(call):
        return json.dumps([call["messages"][0], call["tools"]], ensure_ascii=False, separators=(",", ":")).encode()

    first, inspection, answer = llm.calls
    assert prefix(first) == prefix(inspection) == prefix(answer)
    assert "runtime_objects" not in json.loads(first["messages"][-1]["content"])
    for call in (inspection, answer):
        assert "runtime_objects" not in json.dumps(call["messages"][:-1])
        tail = json.loads(call["messages"][-1]["content"])
        assert tail["runtime_objects"] == verified and tail["selected"]["composition_version_id"] == str(version.id)
        assert tail["working_context"]["active_goal"]["request"] == prose
    evidence = next(m["content"] for m in answer["messages"] if m.get("name") == "inspect_clip")
    assert "clp_title" in evidence

@pytest.mark.asyncio
async def test_owned_runtime_publication_and_scoped_resource_proxy(database, monkeypatch):
    import hashlib
    import json
    from contextlib import AsyncExitStack
    from datetime import UTC, datetime, timedelta

    import jwt
    from app.config import settings
    from app.dependencies import auth

    monkeypatch.setattr(auth, "AsyncSessionLocal", database)
    owner, other = await _user(database), await _user(database)
    project_id, other_project = await _project(database, owner), await _project(database, owner)
    await _snapshots(database, owner)
    composition, version, _ = await _create(database, owner, project_id)
    base = f"/api/v1/projects/{project_id}/compositions/{version.id}/runtime-bundle"
    pkg = str(uuid4())
    policy = ("default-src 'none'; base-uri 'none'; object-src 'none'; form-action 'none'; "
              "connect-src 'none'; frame-src 'none'; worker-src 'none'; font-src 'self' data:; "
              "script-src 'self' 'unsafe-inline'; style-src 'unsafe-inline'; "
              "img-src 'self' data: blob: https://media.example; media-src 'self' data: blob: https://media.example")
    files = _preview_files()
    manifest = {
        "contract_version": 1, "mode": "preview_live", "entry": "index.html",
        "provenance": {"composition_id": str(composition.id), "version_id": str(version.id),
                       "content_digest": version.content_digest, "runtime_digest": "d" * 64},
        "assets": [{"path": name, "sha256": hashlib.sha256(body).hexdigest()} for name, (body, _) in files.items()],
        "output": {"width": 1920, "height": 1080, "fps": {"num": 30, "den": 1}, "timebase": 90_000},
        "duration_frames": 120, "scenes": [{"scene_id": "scn_open", "scene_digest": "e" * 64,
                                           "heavy_3d": False, "start_frame": 0, "end_frame": 120}],
        "audio_buses": [{"bus": bus, "fx_chain": {"version": 1, "nodes": []}}
                        for bus in ("voice", "music", "sfx", "foley")],
    }
    headers = {"Content-Security-Policy": policy, "Cache-Control": "no-store"}
    requests = []

    def render_upstream(req):
        requests.append(req)
        assert req.url.host == "render.internal"
        if req.method == "POST":
            spec = json.loads(req.content)["spec"]
            assert spec["provenance"]["composition_version_id"] == str(version.id)
            assert spec["provenance"]["content_digest"] == version.content_digest
            assert all(clip["source"]["url"].startswith(("https://", "http://")) for track in spec["tracks"]
                       for clip in track["clips"] if clip["source"])
            return httpx.Response(201, headers=headers, json={
                "manifest": manifest, "entry_url": f"/runtime-bundle/{pkg}/index.html", "audio_events": [],
            })
        path = req.url.path.removeprefix(f"/runtime-bundle/{pkg}/")
        if path not in files:
            return httpx.Response(404)
        data, media_type = files[path]
        served = {**headers, "Content-Type": media_type, "Access-Control-Allow-Origin": "*",
                  "X-Content-Type-Options": "nosniff", "Accept-Ranges": "bytes"}
        if path != manifest["entry"]:
            served["Content-Security-Policy"] += "; sandbox"
        status = 200
        if req.headers.get("range") == "bytes=1-3":
            status = 206
            served["Content-Range"] = f"bytes 1-3/{len(data)}"
            data = data[1:4]
        return httpx.Response(status, stream=httpx.ByteStream(data), headers=served)

    async def render():
        async with httpx.AsyncClient(base_url="https://render.internal", transport=httpx.MockTransport(render_upstream)) as client:
            yield client

    async def session():
        async with database() as db:
            yield db

    # A fresh router in a second worker can serve the ticket and entry cookie.
    worker = FastAPI()
    worker.include_router(projects_router, prefix="/api/v1/projects")
    for api in (worker, app):
        monkeypatch.setitem(api.dependency_overrides, get_db, session)
        monkeypatch.setitem(api.dependency_overrides, _runtime_render_client, render)

    def browser(api=app):
        return httpx.AsyncClient(transport=httpx.ASGITransport(app=api), base_url="https://testserver")

    bearer = {"Authorization": f"Bearer {create_access_token(owner)}"}
    foreign = {"Authorization": f"Bearer {create_access_token(other)}"}
    async with AsyncExitStack() as stack:
        first, second, anonymous = [await stack.enter_async_context(browser(api)) for api in (app, worker, app)]
        denied = await second.post(base, headers=foreign)
        assert denied.status_code == 404
        assert (await first.post(base.replace(str(project_id), str(other_project)), headers=bearer)).status_code == 404
        assert not requests
        workbench = await first.get(f"/api/v1/projects/{project_id}/workbench", headers=bearer)
        projected = workbench.json()["compositions"][0]["versions"][0]
        assert projected["content_digest"] == version.content_digest and projected["supports_html_runtime"] is True

        pub = await first.post(base, headers=bearer)
        assert pub.status_code == 201, pub.text
        bundle = pub.json()
        path = bundle["entry_url"]
        assert path.startswith(base + "/") and bundle == {"entry_url": path, "manifest": manifest, "audio_events": []}
        assert pub.headers["content-security-policy"] == policy and pub.headers["cache-control"] == "no-store"
        assert "HttpOnly" in pub.headers["set-cookie"] and f"Path={path}" in pub.headers["set-cookie"]
        await _check_browser_preview(base, bearer)
        prefix, entry = path.rsplit("/", 1)
        token = prefix.rsplit("/", 1)[-1]
        assert (await anonymous.get(path)).status_code == 404
        assert (await second.get(path, headers=foreign)).status_code == 404
        second.cookies.update(first.cookies)
        page = await second.get(path)
        assert page.status_code == 200 and page.content == files[entry][0]
        assert page.headers["Content-Security-Policy"] == policy and page.headers["Content-Type"] == files[entry][1]
        assert (await second.get(path, headers=foreign)).status_code == 404
        assert (await anonymous.get(path, headers=bearer)).status_code == 404

        for asset in ["assets/type.otf", "assets/bed.wav"]:
            resource = await anonymous.get(f"{prefix}/{asset}", headers={"Origin": "null"})
            assert resource.status_code == 200 and resource.content == files[asset][0]
            assert resource.headers["Content-Security-Policy"] == policy + "; sandbox"
            assert resource.headers["Content-Type"] == files[asset][1]
            assert resource.headers["Access-Control-Allow-Origin"] == "*"
            assert resource.headers["X-Content-Type-Options"] == "nosniff" and resource.headers["Cache-Control"] == "no-store"
        media = await anonymous.get(prefix + "/assets/film.mp4", headers={"Range": "bytes=1-3"})
        assert media.status_code == 206 and media.content == b"ide" and media.headers["Content-Range"] == "bytes 1-3/5"
        assert (await second.get(prefix + "/assets/type.otf", headers=foreign)).status_code == 404
        assert (await anonymous.get(prefix + "/assets/missing.mp4")).status_code == 404
        count = len(requests)
        for suffix in ["/assets/%2e%2e/index.html", "/assets/%252e%252e/index.html", "/ready", "/manifest.json"]:
            assert (await anonymous.get(prefix + suffix)).status_code == 404
        assert (await first.get(path.replace(str(project_id), str(other_project)), headers=bearer)).status_code == 404
        assert (await first.get(path.replace(str(version.id), str(uuid4())), headers=bearer)).status_code == 404
        assert (await anonymous.get(path.replace(token, token + "x"), headers=bearer)).status_code == 404
        claims = jwt.decode(token, settings.jwt_secret_key, algorithms=["HS256"], audience="runtime-bundle-v1")
        for change in [{"exp": datetime.now(UTC) - timedelta(seconds=1)}, {"digest": "f" * 64}]:
            invalid = jwt.encode({**claims, **change}, settings.jwt_secret_key, algorithm="HS256")
            assert (await anonymous.get(f"{prefix}/assets/bed.wav".replace(token, invalid))).status_code == 404
        assert len(requests) == count

        headers["Content-Security-Policy"] = "default-src *"
        assert (await first.get(path)).status_code == 502
        assert (await first.post(base, headers=bearer)).status_code == 502
        headers["Content-Security-Policy"] = policy
        manifest["provenance"]["content_digest"] = "0" * 64
        assert (await first.post(base, headers=bearer)).status_code == 502

        async with database() as db:
            kinds = [{"kind": "motion_block"}, {"kind": "generator", "producer": "remotion-project"},
                     {"kind": "generator", "runtime": "component-v1"}, {"kind": "custom_component"}]
            for number, obj in enumerate(kinds, 2):
                db.add(CompositionVersion(composition_id=composition.id, version=number, content_digest="f" * 64,
                    timeline={"tracks": [{"clips": [{"object": obj}]}]}))
            await db.commit()
        listed = (await first.get(f"/api/v1/projects/{project_id}/workbench", headers=bearer)).json()
        historical = [v for v in listed["compositions"][0]["versions"] if v["version"] > 1]
        assert len(historical) == len(kinds) and all(v["supports_html_runtime"] is False for v in historical)
        count = len(requests)
        for item in historical:
            assert (await first.post(base.replace(str(version.id), item["version_id"]), headers=bearer)).status_code == 422
        assert (await first.post("/api/v1/auth/logout", headers=bearer)).status_code == 204
        assert (await second.get(path)).status_code == 404
        assert (await anonymous.get(prefix + "/assets/bed.wav")).status_code == 404
        assert len(requests) == count


def _preview_files():
    import io
    import wave
    from pathlib import Path

    root = Path(__file__).resolve().parents[4]
    files = {"assets/film.mp4": (b"video", "video/mp4")}
    sound = io.BytesIO()
    with wave.open(sound, "wb") as wav:
        wav.setparams((1, 2, 48_000, 0, "NONE", "not compressed"))
        wav.writeframes(b"\x01\x00" * 4_800)
    files["assets/bed.wav"] = (sound.getvalue(), "audio/wav")
    files["assets/type.otf"] = ((root / "apps/api/assets/fonts/MotionPreviewLatin.otf").read_bytes(), "font/otf")
    files["index.html"] = (b"""<!doctype html><script>
        (async () => {
          const face = await new FontFace("Probe", "url(assets/type.otf)").load();
          document.fonts.add(face);
          const media = new Audio();
          media.crossOrigin = "anonymous";
          const loaded = new Promise((resolve, reject) => { media.onloadedmetadata = resolve; media.onerror = reject; });
          media.src = "assets/bed.wav";
          await loaded;
          parent.postMessage([face.status, media.duration], "*");
        })().catch(error => parent.postMessage(String(error), "*"));
        </script>""", "text/html; charset=utf-8")
    return files


async def _check_browser_preview(base, bearer):
    """Exercise cookie and anonymous CORS rules across two real loopback origins."""
    import asyncio
    import os
    import socket
    import subprocess
    from pathlib import Path

    import uvicorn
    from playwright.async_api import async_playwright
    from starlette.middleware.cors import CORSMiddleware
    from test.e2e_browser.harness import chrome_path

    root = Path(__file__).resolve().parents[4]
    source_js = subprocess.check_output(["node", "--input-type=module", "-e", """
        import { build } from "vite";
        const [bundle] = await build({ configFile: false, logLevel: "silent",
          build: { lib: { entry: "src/lib/fourBusWebAudio.ts", name: "RuntimeAudio", formats: ["iife"] }, write: false } });
        process.stdout.write(bundle.output[0].code);
    """], cwd=root / "apps/web", text=True)
    async def homepage(reader, writer):
        await reader.readuntil(b"\r\n\r\n")
        writer.write(b"HTTP/1.1 200 OK\r\nContent-Type: text/html\r\nConnection: close\r\n\r\n<!doctype html><body></body>")
        await writer.drain()
        writer.close()
        await writer.wait_closed()

    web = await asyncio.start_server(homepage, "127.0.0.1", 0)
    host = f"http://127.0.0.1:{web.sockets[0].getsockname()[1]}"
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        origin = f"http://127.0.0.1:{sock.getsockname()[1]}"
        api = CORSMiddleware(app, allow_origins=[host], allow_credentials=True, allow_methods=["*"], allow_headers=["*"])
        server = uvicorn.Server(uvicorn.Config(api, log_level="warning", access_log=False, lifespan="off", ws="none"))
        task = asyncio.create_task(server.serve(sockets=[sock]))
        try:
            async with asyncio.timeout(30), async_playwright() as pw:
                while not server.started:
                    if task.done():
                        await task
                        pytest.fail("The API stopped before Chromium could connect")
                    await asyncio.sleep(.01)
                chrome = os.getenv("ROOKIE_CHROME") or chrome_path(pw.chromium)
                browser = await pw.chromium.launch(executable_path=chrome)
                page = await browser.new_page()
                await page.goto(host)
                await page.add_script_tag(content=source_js)
                requests = []
                page.on("request", lambda request: requests.append(request))
                result = await page.evaluate("""async ([url, headers]) => {
                    const response = await fetch(url, {method:"POST", headers, credentials:"include"});
                    if (!response.ok) throw new Error("Publication failed: " + response.status);
                    const {entry_url, manifest} = await response.json();
                    const entry = new URL(entry_url, url).href;
                    const frame = document.createElement("iframe");
                    frame.sandbox = "allow-scripts"; frame.referrerPolicy = "origin";
                    const ready = new Promise(resolve => addEventListener("message", e => {
                      if (e.source === frame.contentWindow && e.origin === "null") resolve(e.data);
                    }));
                    frame.src = entry; document.body.append(frame);
                    const load = RuntimeAudio.packageAudioSourceLoader(entry, manifest.assets, manifest.entry);
                    const sha = manifest.assets.find(a => a.path === "assets/bed.wav").sha256;
                    const bytes = await load(sha, new AbortController().signal);
                    const decoded = await new OfflineAudioContext(1, 4800, 48000).decodeAudioData(bytes);
                    return [await ready, decoded.length];
                }""", [origin + base, bearer])
                assert result == [["loaded", 0.1], 4800]
                observed = [(r, await r.all_headers()) for r in requests if r.url.startswith(origin)]
                entry = next(h for r, h in observed if r.resource_type == "document")
                assert "runtime_entry=" in entry["cookie"] and "authorization" not in entry
                resources = [(r, h) for r, h in observed if "/assets/" in r.url]
                assert all("cookie" not in h and "authorization" not in h for _, h in resources)
                assert {(r.resource_type, h.get("origin")) for r, h in resources} >= {
                    ("font", "null"), ("media", "null"), ("fetch", host)}
                await browser.close()
        finally:
            web.close()
            await web.wait_closed()
            server.should_exit = True
            await task
