"""Exercise direct editing through HTTP with real uploaded audio and video."""

import hashlib
import io
import json
import wave
from unittest.mock import AsyncMock, Mock
from urllib.parse import urlsplit
from uuid import uuid4

import httpx
from sqlalchemy import func, select

from app.config import settings
from app.main import app
from app.models.tables import ConversationUsage, CreditTransaction, ExportJob, MediaJob, Message
from app.pipeline import asset_processing
from app.platform.auth import create_access_token
from app.providers import storage
from test.support.db_helpers import _project, _user
from test.unit.test_recording_preview import recording


async def test_native_timeline(database, monkeypatch, tmp_path):
    owner = await _user(database)
    other = await _project(database, owner)
    monkeypatch.setattr(settings, "s3_endpoint_url", "local://" + str(tmp_path))
    monkeypatch.setattr(settings, "s3_public_url", "http://local.test")
    monkeypatch.setattr("app.dependencies.AsyncSessionLocal", database)
    monkeypatch.setattr("app.dependencies.auth.AsyncSessionLocal", database)
    asr = Mock(side_effect=AssertionError("Unexpected transcription"))
    monkeypatch.setattr("app.providers.asr.transcribe", asr)
    session = {"Authorization": "Bearer " + create_access_token(owner)}
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app), base_url="http://testserver"
    ) as c:

        async def mint(**args):
            response = await c.post(
                "/api/v1/api-keys", headers=session, json=dict(name="direct", **args)
            )
            return response.json()["api_key"]

        personal = await mint()
        created = await c.post(
            "/api/v1/mcp",
            headers={"Authorization": "Bearer " + personal},
            json=dict(
                id=1,
                jsonrpc="2.0",
                method="tools/call",
                params=dict(name="rookie_create_project", arguments={"title": "Footage"}),
            ),
        )
        project = json.loads(created.json()["result"]["content"][0]["text"])["project_id"]
        key = await mint(mcp_project_id=project)

        async def call(tool, bearer=key, error=None, **args):
            response = await c.post(
                "/api/v1/mcp",
                headers={"Authorization": "Bearer " + bearer},
                json=dict(
                    id=1,
                    jsonrpc="2.0",
                    method="tools/call",
                    params=dict(name="rookie_" + tool, arguments=args),
                ),
            )
            r = response.json()["result"]
            data = json.loads(r["content"][0]["text"])
            assert r["isError"] == bool(error), data
            if error:
                assert data["error"] == error, data
            else:
                assert data["credits_charged"] == 0
            return data, r["content"][1:]

        async def upload(fmt, data):
            req = dict(request_id=str(uuid4()), format=fmt)
            url, _ = await call("create_media_upload", **req)
            await storage.save(urlsplit(url["upload_url"]).path.lstrip("/"), data, create_only=True)
            reg = dict(**req, title="example." + fmt, sha256=hashlib.sha256(data).hexdigest())
            item, _ = await call("register_media", **reg)
            assert (await call("register_media", **reg))[0] == item
            return item

        assert (await call("read_timeline"))[0]["works"] == []
        video = await upload("mp4", recording())
        info, images = await call("read_media", asset_id=video["asset_id"], frame_seconds=[0, 0.5])
        assert info["source_id"] == video["source_id"]
        assert len(images) == 2 and images[0] != images[1]
        wav = io.BytesIO()
        with wave.open(wav, "wb") as out:
            out.setparams((1, 2, 48000, 0, "NONE", ""))
            out.writeframes(b"\x01\x01" * 48000)
        audio = await upload("wav", wav.getvalue())
        meta, _ = await call("read_media", source_id=audio["source_id"])
        assert meta["kind"] == "audio" and meta["download_url"]
        await call(
            "read_media",
            personal,
            project_id=str(other),
            source_id=audio["source_id"],
            error="PermissionDenied",
        )
        schema, _ = await call("editor_schema", types=["UpdateClip", "ProgramObject"])
        assert "source" in schema["schemas"]["UpdateClip"]["properties"]

        def clip(kind, item, end):
            obj = dict(kind=kind, object_id=kind + "-obj")
            if kind == "video":
                obj.update(layout=dict(x=0, y=0, width=640, height=360), muted=True)
            return dict(
                clip_id=kind,
                range=dict(start=end - 45000, end=end),
                object=obj,
                source=dict(snapshot_id=item["source_id"], source_range=dict(start=0, end=45000)),
            )

        content = dict(
            settings=dict(width=640, height=360, fps=dict(num=30, den=1)),
            timeline=dict(
                tracks=[
                    dict(
                        track_id="footage",
                        order=0,
                        kind="visual",
                        role="overlay",
                        clips=[clip("video", video, 2700000)],
                    ),
                    dict(
                        track_id="music",
                        order=1,
                        kind="audio",
                        role="music",
                        clips=[clip("audio", audio, 45000)],
                    ),
                ]
            ),
        )
        change = dict(name="A new film", request_id=str(uuid4()), content=content)
        await call(
            "write_timeline", personal, project_id=str(other), error="PermissionDenied", **change
        )
        saved, _ = await call("write_timeline", personal, project_id=str(project), **change)
        assert (await call("write_timeline", personal, project_id=str(project), **change))[0][
            "replayed"
        ]
        base = saved["version_ref"]
        assert (await call("read_timeline"))[0]["base_ref"] == base
        swapped, _ = await call(
            "replace_recording",
            base_ref=base,
            request_id=str(uuid4()),
            clip_id="video",
            source_id=video["source_id"],
            source_start_ticks=45000,
        )
        args = dict(
            base_ref=swapped["version_ref"],
            request_id=str(uuid4()),
            ops=[dict(op="update_clip", clip_id="video", range=dict(start=2652000, end=2697000))],
        )
        updated, _ = await call("write_timeline", **args)
        assert [c["clip_id"] for c in updated["changed_clips"]] == ["video"]
        assert updated["changed_clips"][0]["before"]["end_seconds"] == 30
        await call("write_timeline", error="StaleBase", **{**args, "request_id": str(uuid4())})
        audit = AsyncMock(side_effect=ValueError("Rejected drawing"))
        monkeypatch.setattr("app.tools.video.programs.audited_program", audit)
        obj = dict(
            kind="program",
            object_id="draw",
            program_kind="canvas2d",
            source="function render(ctx) {}",
            layout=dict(x=0, y=0, width=640, height=360),
        )
        await call(
            "write_timeline",
            base_ref=updated["version_ref"],
            request_id=str(uuid4()),
            ops=[
                dict(
                    op="add_clip",
                    track_id="footage",
                    clip=dict(clip_id="program", range=dict(start=0, end=90000), object=obj),
                )
            ],
            error="Rejected drawing",
        )
        audit.assert_awaited_once()
        assert (await call("read_timeline"))[0]["base_ref"] == updated["version_ref"]
    asr.assert_not_called()
    async with database() as db:
        assert await asset_processing.claim_pending_asset(db) is None
        for table in (CreditTransaction, ConversationUsage, Message, MediaJob, ExportJob):
            assert await db.scalar(select(func.count()).select_from(table)) == 0
