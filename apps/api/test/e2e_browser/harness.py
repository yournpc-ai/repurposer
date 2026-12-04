"""Offline Studio stack. Only the LLM and email delivery are replaced."""
import asyncio
import base64
import hashlib
from collections import Counter
from contextlib import asynccontextmanager, contextmanager, ExitStack
from dataclasses import dataclass, field
import json
import os
from pathlib import Path
import shutil
import socket
import ssl
import subprocess
import sys
import time
from urllib.parse import urlsplit
from uuid import UUID, uuid4

from cryptography import x509
from cryptography.hazmat.primitives.serialization import Encoding, PublicFormat

from alembic import command
from alembic.config import Config
from fastapi.middleware.cors import CORSMiddleware
import httpx
from playwright.async_api import async_playwright, expect
import pytest
from sqlalchemy import select
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine
import uvicorn

from app.chat.intent import intent_router
from app.config import settings
from app.tools.video.preparation import ensure_font_resources
from app.main import app
from app.models import database as database_module
from app.models.tables import Conversation, Message
from app.platform.auth import create_verification_code
from test.support.db_helpers import ScriptedToolClient, _project, bind_test_database, disposable_postgres

ROOT = Path(__file__).resolve().parents[4]
HOST = "127.0.0.1"


def chrome_path(chromium):
    candidates = [os.environ.get("E2E_CHROME_PATH"), chromium.executable_path,
                  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
                  "/usr/bin/chromium"]
    for candidate in candidates:
        if candidate and Path(candidate).is_file() and os.access(candidate, os.X_OK):
            return str(candidate)
    pytest.fail(f"No local executable Chromium found. Checked {candidates}. Set E2E_CHROME_PATH.")


@contextmanager
def server_process(args, *, cwd, env, log):
    with log.open("w") as output:
        proc = subprocess.Popen(args, cwd=cwd, env=env, stdout=output, stderr=subprocess.STDOUT)
        try:
            yield proc
        finally:
            if proc.poll() is None:
                proc.terminate()
                try:
                    proc.wait(timeout=15)
                except subprocess.TimeoutExpired:
                    proc.kill()
                    proc.wait()


def unused_port():
    with socket.socket() as sock:
        sock.bind((HOST, 0))
        return sock.getsockname()[1]


@pytest.fixture(scope="session")
def studio_server(tmp_path_factory):
    # Vite's router plugin generates sources. Build a private copy of Studio.
    source = ROOT / "apps/web"
    workspace = tmp_path_factory.mktemp("studio")
    web = workspace / "apps" / "web"
    web.mkdir(parents=True)
    (workspace / "packages").symlink_to(ROOT / "packages", target_is_directory=True)
    for name in ("src", "public"):
        shutil.copytree(source / name, web / name)
    for name in (".gitignore", "vite.config.ts", "package.json", "tsconfig.json", "tsr.config.json"):
        shutil.copyfile(source / name, web / name)
    (web / "node_modules").symlink_to(source / "node_modules", target_is_directory=True)
    # The production Live runtime only accepts HTTPS media origins. Give the
    # private Studio one certificate, trusted only by this test's clients.
    cert, key = workspace / "studio.pem", workspace / "studio.key"
    subprocess.run(["openssl", "req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "1",
                    "-subj", "/CN=localhost", "-addext", f"subjectAltName=IP:{HOST}",
                    "-keyout", str(key), "-out", str(cert)], check=True, capture_output=True)
    public_key = x509.load_pem_x509_certificate(cert.read_bytes()).public_key()
    spki = public_key.public_bytes(Encoding.DER, PublicFormat.SubjectPublicKeyInfo)
    fingerprint = base64.b64encode(hashlib.sha256(spki).digest()).decode()
    trust = ssl.create_default_context(cafile=str(cert))
    with socket.socket() as api_socket, ExitStack() as stack:
        api_socket.bind((HOST, 0))
        web_port = unused_port()
        origin = f"https://{HOST}:{web_port}"
        api = f"https://{HOST}:{api_socket.getsockname()[1]}"
        script = """
            import { readFileSync } from 'node:fs';
            import { createBuilder, preview } from 'vite';
            await (await createBuilder({})).buildApp();
            await preview({ preview: {
              host: '127.0.0.1', port: Number(process.env.WEB_PORT), strictPort: true,
              https: { key: readFileSync(process.env.STUDIO_KEY), cert: readFileSync(process.env.STUDIO_CERT) },
              proxy: { '/api': process.env.API_TARGET, '/_local_storage': process.env.API_TARGET }
            } });
        """
        env = {**os.environ, "NODE_EXTRA_CA_CERTS": str(cert)}
        vite_process = stack.enter_context(server_process(
            ["node", "--input-type=module", "-e", script], cwd=web, log=web / "vite.log",
            env={**env, "WEB_PORT": str(web_port), "API_TARGET": api, "VITE_API_URL": origin,
                 "STUDIO_KEY": str(key), "STUDIO_CERT": str(cert)},
        ))
        with httpx.Client(trust_env=False, timeout=2, verify=trust) as client:
            deadline = time.monotonic() + 120
            while time.monotonic() < deadline and vite_process.poll() is None:
                try:
                    if client.get(origin).is_success:
                        break
                except httpx.TransportError:
                    pass
                time.sleep(.2)
            else:
                pytest.fail((web / "vite.log").read_text()[-3500:])
        yield origin, api, api_socket, cert, key, trust, fingerprint


@asynccontextmanager
async def backend(monkeypatch, tmp_path, sock, cert, key, studio_origin):
    with disposable_postgres() as (url, _):
        monkeypatch.setattr(settings, "database_url", url)
        media = tmp_path / "media"
        media.mkdir()
        monkeypatch.setattr(settings, "s3_endpoint_url", f"local://{media}")
        await ensure_font_resources()
        monkeypatch.setattr(settings, "minimax_warmup_enabled", False)
        monkeypatch.setattr(settings, "jwt_secret_key", uuid4().hex * 2)
        command.upgrade(Config("alembic.ini"), "head")
        engine = create_async_engine(url, pool_pre_ping=True)
        database = async_sessionmaker(engine, expire_on_commit=False)
        original = database_module.AsyncSessionLocal
        bind_test_database(monkeypatch, database)
        for module in list(sys.modules.values()):
            if (getattr(module, "__name__", "").startswith("app.")
                    and vars(module).get("AsyncSessionLocal") is original):
                monkeypatch.setattr(module, "AsyncSessionLocal", database)
        monkeypatch.setattr(database_module, "engine", engine)
        llm = ScriptedToolClient([], streaming=True)
        llm.provider = "scripted"
        monkeypatch.setattr(intent_router, "client", llm)
        monkeypatch.setattr("app.providers.llm.get_llm_client", lambda: llm)
        # The private object store permits this Studio origin to load its
        # cross-origin media, including fonts consumed by browser previews.
        local_app = CORSMiddleware(app, allow_origins=[studio_origin], allow_methods=["GET", "HEAD", "PUT"])
        server = uvicorn.Server(uvicorn.Config(local_app, log_level="warning", access_log=False,
                                               ssl_certfile=str(cert), ssl_keyfile=str(key)))
        task = asyncio.create_task(server.serve(sockets=[sock.dup()]))
        try:
            async with asyncio.timeout(30):
                while not server.started:
                    if task.done():
                        await task
                        pytest.fail("FastAPI startup failed")
                    await asyncio.sleep(.02)
            yield database, llm
        finally:
            server.should_exit = True
            await task
            await engine.dispose()


@dataclass
class Studio:
    page: object
    database: object
    project: UUID
    llm: ScriptedToolClient
    folder: Path
    report: dict = field(default_factory=lambda: {
        "dom": [], "pg": {}, "console": Counter(), "responses": Counter(), "errors": [],
    })

    def script(self, *generations):
        assert not self.llm._generations
        self.llm._generations.extend(generations)

    async def send(self, message):
        composer = self.page.get_by_role("textbox")
        await composer.fill(message)
        send = self.page.locator('[data-slot="chat-composer"]').get_by_role("button", name="Send", exact=True)
        await expect(send).to_be_enabled()
        async with self.page.expect_response(lambda r: r.url.endswith("/api/v1/chat")
                                            and r.request.method == "POST") as pending:
            await composer.press("Enter")
        response = await pending.value
        assert response.status == 200 and "text/event-stream" in response.headers["content-type"]
        return response

    async def messages(self):
        async with self.database() as db:
            rows = list(await db.scalars(select(Message).join(Conversation)
                                         .where(Conversation.project_id == self.project)
                                         .order_by(Message.seq)))
        self.report["pg"]["messages"] = len(rows)
        return rows

    async def capture(self, name, *locators):
        locators = tuple(self.page.locator("body") if loc is self.page else loc for loc in locators)
        for locator in locators:
            await expect(locator).to_be_visible(timeout=15000)
        await self.page.screenshot(path=self.folder / f"{name}.png", full_page=True, animations="disabled")
        self.report["dom"].append({"step": name, "visible": [
            (await loc.get_attribute("aria-label")) or (await loc.inner_text())[:240] or str(loc)
            for loc in locators
        ]})


@asynccontextmanager
async def renderer_for_case(origin, api_origin, cert, tmp_path, monkeypatch):
    render_port = unused_port()
    renderer = f"http://{HOST}:{render_port}"
    monkeypatch.setattr(settings, "render_url", renderer + "/render")
    monkeypatch.setenv("NODE_EXTRA_CA_CERTS", str(cert))
    # The API and its local media store are per-case. Keep the renderer and
    # staged media in the same lifetime so in-flight font reads finish or stop
    # before that case's API shuts down.
    render_tmp = tmp_path / "render-tmp"
    render_tmp.mkdir()
    with server_process(
        ["node", "--import", "tsx", "src/server.ts"], cwd=ROOT / "apps/render", log=tmp_path / "render.log",
        env={**os.environ, "RENDER_PORT": str(render_port), "TMPDIR": str(render_tmp),
             "ROOKIE_PREVIEW_PARENT_ORIGIN": origin, "ROOKIE_PREVIEW_MEDIA_ORIGINS": api_origin},
    ) as render_process:
        async with httpx.AsyncClient(trust_env=False, timeout=2) as client:
            deadline = time.monotonic() + 30
            while time.monotonic() < deadline and render_process.poll() is None:
                try:
                    if (await client.get(renderer + "/health")).is_success:
                        break
                except httpx.TransportError:
                    pass
                await asyncio.sleep(.05)
            else:
                pytest.fail((tmp_path / "render.log").read_text()[-1800:])
        yield


@pytest.fixture
async def studio(request, studio_server, tmp_path, monkeypatch):
    origin, api_origin, sock, cert, key, trust, fingerprint = studio_server
    monkeypatch.setattr(settings, "api_public_url", origin)
    # Render reads media directly from the local storage service, the same
    # path used in deployment by its object store. Studio keeps its own origin.
    monkeypatch.setattr(settings, "s3_public_url", api_origin + "/_local_storage")
    async with (
        backend(monkeypatch, tmp_path, sock, cert, key, origin) as (database, llm),
        renderer_for_case(origin, api_origin, cert, tmp_path, monkeypatch),
        async_playwright() as pw,
    ):
        # The Node SSR preview adapter expects an HTTP/1 ServerResponse.
        browser = await pw.chromium.launch(executable_path=chrome_path(pw.chromium), args=[
            "--disable-http2", f"--ignore-certificate-errors-spki-list={fingerprint}",
        ])
        try:
            email = f"{uuid4()}@example.test"
            async with database() as db:
                code = (await create_verification_code(db, email)).code
            async with httpx.AsyncClient(base_url=origin, trust_env=False, verify=trust) as client:
                response = await client.post("/api/v1/auth/verify-code", json={"email": email, "code": code})
                response.raise_for_status()
                auth = response.json()
            project = await _project(database, UUID(auth["user"]["id"]), "Launch studio", language="en")
            async with database() as db:
                db.add(Conversation(project_id=project, user_id=UUID(auth["user"]["id"]), ui_language="en"))
                await db.commit()
            context = await browser.new_context(locale="en-US", reduced_motion="reduce", viewport={"width": 1440, "height": 950},
                storage_state={"cookies": [], "origins": [{"origin": origin, "localStorage": [
                    {"name": "repurposer-token", "value": auth["token"]},
                    {"name": "repurposer-user", "value": json.dumps(auth["user"])},
                ]}]})
            await context.add_cookies([{"name": "repurposer-lang", "value": "en", "url": origin}])
            await context.tracing.start(screenshots=True, snapshots=True)
            page = await context.new_page()
            folder = ROOT / "scratch/e2e-audit" / request.node.name
            folder.mkdir(parents=True, exist_ok=True)
            for old in [*folder.glob("*.png"), folder / "trace.zip", folder / "failure.txt", folder / "report.json"]:
                old.unlink(missing_ok=True)
            case = Studio(page, database, project, llm, folder)
            report = case.report

            def on_response(response):
                report["responses"][response.status] += 1
                if response.status >= 400:
                    path = urlsplit(response.url).path
                    report.setdefault("http_errors", []).append([response.status, path])
                    if response.status >= 500 or response.request.resource_type == "stylesheet":
                        report["errors"].append(f"{response.status} {path}")

            page.on("response", on_response)
            page.on("pageerror", lambda error: report["errors"].append(str(error)))
            page.on("console", lambda msg: report["console"].update([msg.type]))
            try:
                await page.goto(f"{origin}/projects/{project}")
                await expect(page.get_by_role("textbox")).to_be_visible(timeout=30000)
                yield case
                assert not report["errors"], report["errors"]
            finally:
                failed = (not getattr(request.node, "call_passed", False) or bool(report["errors"]))
                report["outcome"] = "failed" if failed else "passed"
                if failed:
                    await page.screenshot(path=folder / "failure.png", full_page=True, animations="disabled")
                    (folder / "failure.txt").write_text(await page.locator("body").aria_snapshot())
                await context.tracing.stop(path=folder / "trace.zip" if failed else None)
                (folder / "report.json").write_text(json.dumps(report, ensure_ascii=False, indent=2))
                await context.close()
        finally:
            await browser.close()
