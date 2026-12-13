"""Short drafts use the real HTTP gateway, project scope and shared immutable store."""

import base64
import hashlib
import io
import json
from uuid import uuid4

import httpx
import pytest
from PIL import Image
from sqlalchemy import func, select

from app.editing.store import content_of
from app.editing.timing import seconds_to_ticks
from app.main import app, request_logger
from app.models.tables import (
    CompositionVersion,
    ConversationUsage,
    CreditTransaction,
    ExportJob,
    MediaJob,
    Message,
    SourceSnapshot,
    Wallet,
)
from app.platform import direct_mcp, draft_mcp
from app.platform.auth import create_access_token
from test.support.db_helpers import _project, _user


@pytest.mark.parametrize("from_studio", [True, False])
async def test_project_draft_round_trip(database, monkeypatch, from_studio):
    logs = []
    monkeypatch.setattr(request_logger, "info", lambda event, **kw: logs.append(kw))
    owner = await _user(database)
    project = await _project(database, owner)
    other = await _project(database, owner)
    if from_studio:
        from app.editing.store import project_timeline
        from app.models.tables import Project

        async with database() as db:
            await project_timeline(db, await db.get(Project, project))
            await db.commit()
    data = io.BytesIO()
    Image.new("RGB", (16, 9), "blue").save(data, format="PNG")
    digest = hashlib.sha256(data.getvalue()).hexdigest()

    def snapshot(pid, kind):
        return SourceSnapshot(
            id=uuid4(),
            owner_id=owner,
            origin_project_id=pid,
            kind=kind,
            storage_key=kind,
            digest=digest,
            meta={"width": 16, "height": 9} if kind == "image" else {},
            duration_ticks=seconds_to_ticks(0.3) if kind == "audio" else None,
        )

    image, foreign, sound = (
        snapshot(project, "image"),
        snapshot(other, "image"),
        snapshot(project, "audio"),
    )
    async with database() as db:
        db.add_all([image, foreign, sound, Wallet(user_id=owner, balance=0)])
        await db.commit()

    async def read(key):
        assert key == "image"
        return data.getvalue()

    async def synthesize(**kw):
        assert kw["owner_id"] == owner and kw["project_id"] == project
        return {"audio_snapshot_id": str(sound.id), "audio_digest": digest}

    async def audit(args):
        if args.source == "bad":
            raise ValueError("rejected")
        return {"sha256": hashlib.sha256(args.source.encode()).hexdigest()}

    async def playback(preview, requested, user, pid, vid):
        assert user == owner and pid == project
        return {"times": requested, "window": preview["scope"]["source_range_seconds"]}, []

    monkeypatch.setattr("app.dependencies.AsyncSessionLocal", database)
    monkeypatch.setattr("app.dependencies.auth.AsyncSessionLocal", database)
    monkeypatch.setattr(draft_mcp.storage, "read", read)
    monkeypatch.setattr(draft_mcp.sfx_synthesis, "synthesize_project_sfx", synthesize)
    monkeypatch.setattr(draft_mcp.programs, "audited_program", audit)
    monkeypatch.setattr("app.tools.video.recording_preview.playback", playback)
    session = {"Authorization": "Bearer " + create_access_token(owner)}
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app), base_url="http://testserver"
    ) as c:

        async def mint(pid, draft):
            return await c.post(
                "/api/v1/api-keys",
                headers=session,
                json={
                    "name": "draft test",
                    "mcp_draft": draft,
                    "mcp_project_id": str(pid) if pid else None,
                },
            )

        assert (await mint(None, True)).status_code == 422
        key = (await mint(project, True)).json()
        assert key["mcp_draft"]
        token = key["api_key"]
        legacy = (await mint(project, False)).json()["api_key"]
        other_key = (await mint(other, True)).json()["api_key"]
        assert (
            await c.get("/api/v1/wallet", headers={"Authorization": "Bearer " + token})
        ).status_code in (401, 403)

        async def rpc(method, bearer=token, **params):
            r = await c.post(
                "/api/v1/mcp",
                headers={"Authorization": "Bearer " + bearer},
                json=dict(id=1, jsonrpc="2.0", method=method, params=params),
            )
            return r.json()["result"]

        async def call(tool, *, bearer=token, error=None, **args):
            r = await rpc("tools/call", bearer, name=tool, arguments=args)
            payload = json.loads(r["content"][0]["text"])
            assert r["isError"] == bool(error), payload
            if error:
                assert payload["error"] == error
            else:
                assert payload["credits_charged"] == 0
                if tool == draft_mcp.READ:
                    assert payload["image_ids"] == [str(image.id)]
                    assert len(r["content"]) == 2
                    assert base64.b64decode(r["content"][1]["data"]) == data.getvalue()
            return payload

        assert {t["name"] for t in (await rpc("tools/list"))["tools"]} >= set(draft_mcp.INPUTS)
        await call(draft_mcp.READ, bearer=legacy, error="not_authorized")
        await call(direct_mcp.SWAP, error="invalid_arguments")
        await call("rookie_send_instruction", error="not_authorized")
        await call(draft_mcp.READ, image_ids=[str(foreign.id)], error="PermissionDenied")
        initial = await call(draft_mcp.READ)
        assert not initial["works"] and len(initial["images"]) == 1
        args = dict(
            name="Demo",
            source="white",
            request_id=str(uuid4()),
            image_ids=initial["image_ids"],
            cues=[dict(recipe="tap_soft", at_seconds=2)],
        )
        listed = await c.get("/api/v1/projects", headers=session)
        assert listed.json() == []
        if from_studio:
            args.update(
                empty_ref=initial["empty_ref"],
                end_title=dict(text="Luma", font_size=96, color="#2549EB"),
            )
        await call(draft_mcp.CREATE, bearer=other_key, error="PermissionDenied", **args)
        await call(draft_mcp.CREATE, error="rejected", **{**args, "source": "bad"})
        created = await call(draft_mcp.CREATE, **args)
        assert (await call(draft_mcp.CREATE, **args))["replayed"]
        first = created["version_ref"]
        work = first["composition_id"]
        if from_studio:
            assert work == initial["empty_ref"]["composition_id"]
            assert created["version"] == 2
        assert created["studio_url"].endswith(
            "#workbench:version/" + first["composition_version_id"]
        )
        listed = await c.get("/api/v1/projects?include_thumbnail=false", headers=session)
        assert [row["id"] for row in listed.json()] == [str(project)]
        draft = await call(draft_mcp.READ, composition_id=work)
        assert draft["base_ref"] == first and draft["programs"][0]["source"] == "white"
        change = dict(
            base_ref=first, clip_id=created["clip_id"], source="blue", request_id=str(uuid4())
        )
        await call(draft_mcp.REVISE, bearer=other_key, error="PermissionDenied", **change)
        saved = await call(draft_mcp.REVISE, **change)
        assert (await call(draft_mcp.REVISE, **change))["replayed"]
        change["source"] = "red"
        await call(draft_mcp.REVISE, error="RequestMismatch", **change)
        change["request_id"] = str(uuid4())
        await call(draft_mcp.REVISE, error="StaleBase", **change)
        now = await call(draft_mcp.READ, composition_id=work)
        assert now["base_ref"] == saved["version_ref"] and now["programs"][0]["source"] == "blue"
        studio = await c.get(f"/api/v1/projects/{project}/workbench", headers=session)
        assert studio.is_success
        (composition,) = studio.json()["compositions"]
        assert composition["composition_id"] == work
        assert composition["current_version_id"] == now["base_ref"]["composition_version_id"]
        assert [v["content_digest"] for v in composition["versions"]] == [
            now["base_ref"]["content_digest"],
            first["content_digest"],
            *([initial["empty_ref"]["content_digest"]] if from_studio else []),
        ]
        for times in ([8], [2, 2], [-1]):
            await call(
                draft_mcp.PREVIEW,
                version_ref=first,
                frame_seconds=times,
                error="Use distinct sample times"
                if len(times) == 2
                else "Sample times must be inside the playback window",
            )
        p = await call(draft_mcp.PREVIEW, version_ref=first, frame_seconds=[2, 7])
        assert p["version_ref"] == first and p["window"] == dict(start=0, end=8)
        assert p["studio_url"] == created["studio_url"]
        assert p["preview_remaining"] is None
        await call(
            draft_mcp.PREVIEW,
            version_ref=first,
            frame_seconds=[1],
        )

    async with database() as db:
        requests = [r for r in logs if r.get("path") == "/api/v1/mcp"]
        assert requests
        assert all(r["request_body"] is None and r["response_body"] is None for r in requests)
        *earlier, a, b = (
            await db.scalars(select(CompositionVersion).order_by(CompositionVersion.version))
        ).all()
        left, right = content_of(a), content_of(b)
        assert len(earlier) == int(from_studio)
        if from_studio:
            assert left.timeline.tracks[1].clips[0].object.style.font_size == 96
        assert left.timeline.tracks[0].clips[0].object.source == "white"
        left.timeline.tracks[0].clips[0].object.source = "blue"
        left.timeline.tracks[0].clips[0].object.sha256 = hashlib.sha256(b"blue").hexdigest()
        assert left == right
        for table in (Message, ConversationUsage, MediaJob, ExportJob, CreditTransaction):
            assert await db.scalar(select(func.count()).select_from(table)) == 0
        assert await db.scalar(select(Wallet.balance)) == 0
