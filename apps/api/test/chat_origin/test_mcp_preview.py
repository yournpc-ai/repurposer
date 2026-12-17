"""Compare native Chat playback with MCP against one saved work."""

import hashlib
import io
import json
from urllib.parse import urlsplit
from uuid import uuid4

import httpx
import pytest
from PIL import Image

from app.config import settings
from app.main import app
from app.platform.auth import create_access_token
from app.providers import storage
from app.tools.video import preview
from test.support import db_helpers
from test.support.chat_http import bare_reply, scripted_chat, tool
from test.support.db_helpers import _project, _user
from test.unit.test_recording_preview import recording


pytestmark = [pytest.mark.chat_origin, pytest.mark.asyncio]


async def test_same_version_window_and_inline_playback(database, monkeypatch, tmp_path):
    owner = await _user(database)
    project = await _project(database, owner)
    monkeypatch.setattr(settings, "s3_endpoint_url", "local://" + str(tmp_path))
    monkeypatch.setattr(settings, "s3_public_url", "http://local.test")
    monkeypatch.setattr("app.dependencies.AsyncSessionLocal", database)
    monkeypatch.setattr("app.dependencies.auth.AsyncSessionLocal", database)
    session = {"Authorization": "Bearer " + create_access_token(owner)}
    # Stub the renderer boundary only. Both routes must supply the same render spec.
    rendered = []

    async def render(route, spec, **kwargs):
        if route == "preview-frames":
            assert kwargs["frames"] == []
            return httpx.Response(200, json={"audio": {}})
        assert route == "preview"
        rendered.append(spec)
        return httpx.Response(200, content=recording(with_audio=False))

    monkeypatch.setattr(preview, "_preview_request", render)

    class MediaClient(db_helpers.ScriptedToolClient):
        def __init__(self, *args, **kwargs):
            super().__init__(*args, **kwargs)
            self.capabilities.supports_video_input = True
            self.capabilities.supports_tool_result_images = True

    monkeypatch.setattr(db_helpers, "ScriptedToolClient", MediaClient)
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app), base_url="http://testserver"
    ) as api:
        issued = await api.post(
            "/api/v1/api-keys",
            headers=session,
            json=dict(name="editor", mcp_project_id=str(project)),
        )

        async def call(tool_name, **args):
            resp = await api.post(
                "/api/v1/mcp",
                headers={"Authorization": "Bearer " + issued.json()["api_key"]},
                json=dict(
                    id=1,
                    jsonrpc="2.0",
                    method="tools/call",
                    params=dict(name=tool_name, arguments=args),
                ),
            )
            reply = resp.json()["result"]
            assert not reply["isError"], reply["content"][0]
            return json.loads(reply["content"][0]["text"])

        async def still(cid, start, color):
            buf = io.BytesIO()
            Image.new("RGB", (640, 360), color).save(buf, format="PNG")
            args = dict(request_id=str(uuid4()), format="png")
            target = await call("rookie_create_media_upload", **args)
            await storage.save(
                urlsplit(target["upload_url"]).path.lstrip("/"), buf.getvalue(), create_only=True
            )
            image = await call(
                "rookie_register_media",
                **args,
                title=cid + ".png",
                sha256=hashlib.sha256(buf.getvalue()).hexdigest(),
            )
            return dict(
                clip_id=cid,
                source=dict(snapshot_id=image["source_id"]),
                range=dict(start=start, end=start + 270000),
                object=dict(
                    object_id="obj_" + cid,
                    kind="image",
                    layout=dict(x=0, y=0, width=640, height=360),
                ),
            )

        saved = await call(
            "rookie_write_timeline",
            name="Review",
            request_id=str(uuid4()),
            content=dict(
                settings=dict(width=640, height=360, fps=dict(num=60, den=1)),
                timeline=dict(
                    tracks=[
                        dict(
                            track_id="main",
                            kind="visual",
                            role="main",
                            order=0,
                            clips=[
                                await still("left", 0, "#1188AA"),
                                await still("right", 270000, "#FFA622"),
                            ],
                        )
                    ],
                    transitions=[
                        dict(
                            transition_id="mix",
                            from_clip_id="left",
                            to_clip_id="right",
                            duration=42000,
                        )
                    ],
                ),
            ),
        )
        ref = saved["version_ref"]
        window = dict(start_seconds=3, end_seconds=3.75)
        direct = await call(
            "rookie_preview_timeline", version_ref=ref, frame_seconds=[3.1], **window
        )
        assert direct["studio_url"].endswith(
            "#workbench:version/" + ref["composition_version_id"] + "?t=2.75"
        )
        assert direct["project_fps"] == {"num": 60, "den": 1}
        assert direct["requested_range_seconds"] == window
        assert direct["window"] == dict(start=2.75, end=3.75)
    _, events = await scripted_chat(
        database,
        monkeypatch,
        owner,
        project,
        "Play the transition.",
        [
            tool("preview", {"ranges": [window], "emit_clip": True}),
            bare_reply("Here is that transition."),
        ],
    )
    (block,) = [b["block"] for b in events[-1][1]["turn"]["delivery"]["blocks"]]
    assert block["composition_version_id"] == ref["composition_version_id"]
    assert block["content_digest"] == ref["content_digest"]
    assert block["playback_url"] == direct["playback_url"]
    assert len(rendered) == 2 and rendered[0] == rendered[1]
