"""Exercise the opt-in MCP HTTP surface and the actual pending-asset selection."""

import asyncio
import hashlib
import io
import json
from unittest.mock import AsyncMock
from urllib.parse import urlsplit
from uuid import uuid4

import httpx
from PIL import Image
from sqlalchemy import func, select

from app.config import settings
from app.main import app
from app.models.schemas import AssetStatus, AssetType
from app.models.tables import Asset, CreditTransaction, Output, SourceSnapshot
from app.pipeline import asset_processing, understanding
from app.platform import draft_images, draft_mcp
from app.platform.auth import create_access_token
from app.providers import storage
from test.support.db_helpers import _project, _user


async def test_snapshot_only_images(database, monkeypatch, tmp_path):
    owner = await _user(database)
    project = await _project(database, owner)
    other = await _project(database, owner)
    monkeypatch.setattr(settings, "s3_endpoint_url", "local://" + str(tmp_path))
    monkeypatch.setattr(settings, "s3_public_url", "http://local.test")
    monkeypatch.setattr("app.dependencies.AsyncSessionLocal", database)
    monkeypatch.setattr("app.dependencies.auth.AsyncSessionLocal", database)
    monkeypatch.setattr(understanding, "AsyncSessionLocal", database)
    model = AsyncMock(side_effect=AssertionError("unexpected material analysis"))
    monkeypatch.setattr(understanding, "_materialize_understanding", model)
    session = {"Authorization": "Bearer " + create_access_token(owner)}
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app), base_url="http://testserver"
    ) as c:

        async def mint(pid, upload=True, draft=True):
            return await c.post(
                "/api/v1/api-keys",
                headers=session,
                json={
                    "name": "upload",
                    "mcp_project_id": str(pid),
                    "mcp_draft": draft,
                    "mcp_draft_upload": upload,
                },
            )

        assert (await mint(project, draft=False)).status_code == 422
        old = (await mint(project, False)).json()["api_key"]
        key = (await mint(project)).json()
        assert key["mcp_draft"] and key["mcp_draft_upload"]
        token = key["api_key"]
        foreign = (await mint(other)).json()["api_key"]

        async def rpc(method, bearer=token, **params):
            r = await c.post(
                "/api/v1/mcp",
                headers={"Authorization": "Bearer " + bearer},
                json=dict(id=1, jsonrpc="2.0", method=method, params=params),
            )
            return r.json()["result"]

        async def call(tool, bearer=token, error=None, **args):
            r = await rpc("tools/call", bearer, name=tool, arguments=args)
            data = json.loads(r["content"][0]["text"])
            assert r["isError"] == bool(error), data
            if error:
                assert data["error"] == error
            else:
                assert data["credits_charged"] == 0
            return data, r["content"][1:]

        catalog = {t["name"] for t in (await rpc("tools/list"))["tools"]}
        assert catalog >= set(draft_mcp.INPUTS) | set(draft_images.INPUTS)
        await call(draft_images.PRESIGN, old, error="not_authorized")
        await call("rookie_send_instruction", error="not_authorized")
        await call("rookie_register_uploaded_asset", error="not_authorized")
        req = dict(request_id=str(uuid4()), format="png")
        await call(draft_images.PRESIGN, error="invalid_arguments", **req, project_id=str(other))
        upload, _ = await call(draft_images.PRESIGN, **req)
        assert upload["headers"] == {"Content-Type": "image/png", "If-None-Match": "*"}
        path = urlsplit(upload["upload_url"]).path.lstrip("/")
        data = io.BytesIO()
        Image.new("RGB", (1440, 810), "blue").save(data, format="PNG")
        await storage.save(path, data.getvalue(), create_only=True)
        args = dict(**req, title="calendar.png", sha256=hashlib.sha256(data.getvalue()).hexdigest())
        await call(
            draft_images.REGISTER, foreign, error="Missing upload or image exceeds 12 MiB", **args
        )
        await call(
            draft_images.REGISTER,
            error="Check image size and SHA-256",
            **{**args, "sha256": "0" * 64},
        )
        a, b = await asyncio.gather(*(call(draft_images.REGISTER, **args) for _ in range(2)))
        assert a == b
        await call(draft_images.REGISTER, error="RequestMismatch", **{**args, "title": "changed"})
        meta, pics = await call(draft_mcp.READ, image_ids=[])
        assert not pics and len(meta["images"]) == 1
        draft, pics = await call(draft_mcp.READ)
        assert len(pics) == 1
        assert draft["image_geometry"] == [
            dict(id=a[0]["image_id"], source_px=[1440, 810], thumbnail_px=[1280, 720])
        ]
        bad = dict(request_id=str(uuid4()), format="png")
        invalid, _ = await call(draft_images.PRESIGN, **bad)
        await storage.save(
            urlsplit(invalid["upload_url"]).path.lstrip("/"), b"bad", create_only=True
        )
        await call(
            draft_images.REGISTER,
            **bad,
            title="bad",
            sha256=hashlib.sha256(b"bad").hexdigest(),
            error="Invalid screenshot for requested format",
        )
    async with database() as db:
        assert await asset_processing.claim_pending_asset(db) is None
        asset = (await db.scalars(select(Asset))).one()
        snapshot = (await db.scalars(select(SourceSnapshot))).one()
        assert snapshot.asset_id == asset.id and asset.processing_status == AssetStatus.COMPLETED
        assert asset.processing_requested_at is None and asset.attempt == 0
        assert await db.scalar(select(func.count()).select_from(CreditTransaction)) == 0
        assert await db.scalar(select(func.count()).select_from(Output)) == 0
    await understanding.warm_understanding(project)
    model.assert_not_awaited()
    # A later native upload may warm its own material, never the private screenshot.
    async with database.begin() as db:
        native = Asset(
            user_id=owner,
            project_id=project,
            type=AssetType.IMAGE,
            file_url="ordinary.png",
            processing_status=AssetStatus.COMPLETED,
            meta={"content_sha256": "1" * 64},
        )
        db.add(native)
    await understanding.warm_understanding(project)
    model.assert_awaited_once()
    assert [item.id for item in model.await_args.args[1]] == [native.id]
