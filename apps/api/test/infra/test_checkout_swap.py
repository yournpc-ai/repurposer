"""Five-second handoff through the shared writer and the project-only HTTP gateway."""

import asyncio
import json
from uuid import UUID, uuid4

import httpx
import pytest
from sqlalchemy import func, select

from app.editing.edits import UpdateClip
from app.editing.replace_source import replace_recording, version_ref
from app.editing.schemas import ClipSource, CompositionContent
from app.editing.store import (
    EditingError,
    PermissionDenied,
    StaleBase,
    apply_composition_edits,
    content_of,
)
from app.editing.timing import seconds_to_ticks
from app.main import app
from app.models.schemas import VideoVersionRef
from app.models.tables import (
    CompositionVersion,
    ConversationUsage,
    CreditTransaction,
    ExportJob,
    MediaJob,
    Message,
    SourceSnapshot,
)
from app.platform.auth import create_access_token
from app.platform.direct_mcp import INSPECT, PREVIEW, SWAP
from test.support.db_helpers import _project, _user


def window(start, end):
    return {"start": seconds_to_ticks(start), "end": seconds_to_ticks(end)}


@pytest.fixture
async def checkout(database):
    owner = await _user(database)
    project = await _project(database, owner)
    async with database() as db:

        def source(name, kind, duration):
            snapshot = SourceSnapshot(
                id=uuid4(),
                owner_id=owner,
                origin_project_id=project,
                kind=kind,
                storage_key=name,
                digest=uuid4().hex * 2,
                duration_ticks=seconds_to_ticks(duration),
            )
            db.add(snapshot)
            return {"snapshot_id": snapshot.id, "snapshot_digest": snapshot.digest}

        old = source("old.mp4", "video", 5)
        new = source("new.mp4", "video", 5)
        voice = source("voice.wav", "audio", 30)
        await db.flush()
        tracks = [
            dict(
                track_id="screen",
                kind="visual",
                role="overlay",
                order=0,
                clips=[
                    dict(
                        clip_id="payment",
                        range=window(8, 13),
                        source={**old, "source_range": window(0, 5)},
                        object=dict(
                            kind="video",
                            object_id="recording",
                            muted=True,
                            layout=dict(x=0, y=0, width=640, height=360),
                        ),
                    )
                ],
            ),
            dict(
                track_id="heading",
                kind="visual",
                role="title",
                order=1,
                clips=[
                    dict(
                        clip_id="title",
                        range=window(0, 30),
                        object=dict(
                            kind="text",
                            object_id="label",
                            text="Checkout",
                            layout=dict(x=220, y=8, width=200, height=52),
                            style=dict(font_size=18, color="#FFFFFF"),
                        ),
                    )
                ],
            ),
            dict(
                track_id="voice",
                kind="audio",
                role="dialogue",
                order=0,
                clips=[
                    dict(
                        clip_id="original",
                        range=window(0, 30),
                        source={**voice, "source_range": window(0, 30)},
                        object=dict(kind="audio", object_id="speech"),
                    )
                ],
            ),
        ]
        content = CompositionContent(
            settings=dict(width=640, height=360, fps=dict(num=24, den=1)),
            sources=[old, voice],
            timeline=dict(tracks=tracks),
        )
        comp, first, _ = await apply_composition_edits(
            db,
            owner_id=owner,
            origin_project_id=project,
            content=content,
        )
        title = content.timeline.tracks[1].clips[0].object
        title.style.font_size = 26
        _, base, _ = await apply_composition_edits(
            db,
            owner_id=owner,
            composition_id=comp.id,
            base_version_id=first.id,
            base_digest=first.content_digest,
            ops=[UpdateClip(op="update_clip", clip_id="title", object=title)],
        )
        return owner, project, first, base, old, new


async def test_checkout_swap_preserves_user_edit_and_replays_once(database, checkout):
    owner, project, first, base, old, new = checkout
    change = dict(
        owner_id=owner,
        project_id=project,
        clip_id="payment",
        source_id=new["snapshot_id"],
        request_id="swap",
    )
    ref = VideoVersionRef(**version_ref(base))
    async with database() as db:
        with pytest.raises(StaleBase):
            await replace_recording(db, **change, base_ref=VideoVersionRef(**version_ref(first)))
        with pytest.raises(EditingError):
            await replace_recording(db, **change, base_ref=ref, source_start_ticks=1)
        with pytest.raises(PermissionDenied):
            await replace_recording(db, **{**change, "project_id": uuid4()}, base_ref=ref)
        with pytest.raises(EditingError):
            await replace_recording(db, **{**change, "clip_id": "title"}, base_ref=ref)
        await replace_recording(db, **change, base_ref=ref, commit=False)
        await db.rollback()

    async def write():
        async with database() as db:
            return await replace_recording(db, **change, base_ref=ref)

    results = await asyncio.gather(write(), write())
    assert sorted(r["replayed"] for r in results) == [False, True]
    assert results[0]["version_ref"] == results[1]["version_ref"]
    assert results[0]["changed_range"] == dict(
        start_seconds=8, end_seconds=13, start_frame=192, end_frame_exclusive=312
    )
    assert results[0]["audio_changed"] is False
    async with database() as db:
        revised = await db.get(
            CompositionVersion, UUID(results[0]["version_ref"]["composition_version_id"])
        )
        expected = content_of(base).timeline.model_copy(deep=True)
        expected.tracks[0].clips[0].source = ClipSource(**new, source_range=window(0, 5))
        assert content_of(revised).timeline == expected
        assert expected.tracks[1].clips[0].object.style.font_size == 26
        assert await db.scalar(select(func.count(CompositionVersion.id))) == 3
        assert await db.scalar(select(func.count(CreditTransaction.id))) == 0
        prior = await db.get(CompositionVersion, base.id)
        assert (
            content_of(prior).timeline.tracks[0].clips[0].source.snapshot_id == old["snapshot_id"]
        )


async def test_scoped_mcp_zero_budget(database, checkout, monkeypatch):
    owner, project, first, base, _, new = checkout
    other = await _project(database, owner)
    foreign = await _project(database, await _user(database))
    async with database() as db:
        source = SourceSnapshot(
            id=uuid4(),
            owner_id=owner,
            origin_project_id=other,
            kind="video",
            storage_key="elsewhere",
            digest=uuid4().hex * 2,
            duration_ticks=seconds_to_ticks(5),
        )
        db.add(source)
        await db.commit()
    monkeypatch.setattr("app.dependencies.AsyncSessionLocal", database)
    monkeypatch.setattr("app.dependencies.auth.AsyncSessionLocal", database)
    calls = []

    async def playback(preview, requested, user, pid, vid):
        calls.append(requested)
        return {"window": preview["scope"]["source_range_seconds"]}, []

    monkeypatch.setattr("app.tools.video.recording_preview.playback", playback)
    keys = "/api/v1/api-keys"
    mcp = "/api/v1/mcp"

    def auth(token):
        return {"Authorization": f"Bearer {token}"}

    session = auth(create_access_token(owner))
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app), base_url="http://testserver"
    ) as client:

        async def mint(pid):
            return await client.post(
                keys,
                json={"name": "test", "mcp_project_id": str(pid) if pid else None},
                headers=session,
            )

        assert (await mint(foreign)).status_code == 404
        created = (await mint(project)).json()
        restricted = auth(created["api_key"])
        regular = auth((await mint(None)).json()["api_key"])
        for path in [keys, "/api/v1/wallet"]:
            assert (await client.get(path, headers=restricted)).status_code in (401, 403)
        assert (await client.post(keys, json={"name": "no"}, headers=restricted)).status_code in (
            401,
            403,
        )

        async def rpc(headers, method, **params):
            return await client.post(
                mcp,
                headers=headers,
                json={"id": 1, "jsonrpc": "2.0", "method": method, "params": params},
            )

        async def catalog(headers):
            res = await rpc(headers, "tools/list")
            return {t["name"] for t in res.json()["result"]["tools"]}

        native = {
            INSPECT,
            SWAP,
            PREVIEW,
            "rookie_read_media",
            "rookie_write_timeline",
            "rookie_preview_timeline",
        }
        assert await catalog(restricted) >= native
        assert await catalog(regular) >= native | {"rookie_send_instruction"}

        async def call(name, args, headers=restricted, error=False):
            result = (await rpc(headers, "tools/call", name=name, arguments=args)).json()["result"]
            assert result["isError"] == error, result
            return json.loads(result["content"][0]["text"])

        for name in ("rookie_send_instruction", "rookie_create_project", "rookie_get_wallet"):
            assert (await call(name, {}, error=True))["error"] == "not_authorized"
        snap = await call(INSPECT, {})
        assert snap["base_ref"] == version_ref(base)
        assert len(snap["recordings"]) == 2 and len(snap["clips"]) == 1
        args = dict(
            request_id=str(uuid4()),
            base_ref=snap["base_ref"],
            clip_id="payment",
            source_id=str(new["snapshot_id"]),
        )
        denied = await rpc(regular, "tools/call", name=SWAP, arguments=args)
        assert denied.json()["result"]["isError"]
        for override, expected in [
            (dict(source_id=str(source.id)), "PermissionDenied"),
            (dict(base_ref=version_ref(first)), "StaleBase"),
            (
                dict(base_ref={**args["base_ref"], "content_digest": "0" * 64}),
                "ContentDigestMismatch",
            ),
            (dict(project_id=str(other)), "invalid_arguments"),
        ]:
            assert (await call(SWAP, {**args, **override}, error=True))["error"] == expected
        changed = await call(SWAP, args)
        assert changed["version"] == 3 and changed["credits_charged"] == 0
        assert (await call(SWAP, args))["replayed"]
        altered = {**args, "base_ref": version_ref(first)}
        assert (await call(SWAP, altered, error=True))["error"] == "RequestMismatch"
        preview = dict(clip_id="payment", version_ref=changed["version_ref"])
        for invalid in ([15], [8, 8], [], [True]):
            await call(PREVIEW, dict(**preview, frame_seconds=invalid), error=True)
        good = dict(**preview, frame_seconds=[7.5, 13])
        shown = await call(PREVIEW, good)
        assert shown["preview_remaining"] is None and shown["window"] == dict(start=6, end=15)
        assert (await call(PREVIEW, good))["window"] == shown["window"]
        assert calls == [[7.5, 13], [7.5, 13]]
        assert (await client.delete(keys + "/" + created["id"], headers=session)).is_success
        assert (await rpc(restricted, "tools/list")).status_code == 401
    async with database() as db:
        for table in (CreditTransaction, ConversationUsage, Message, MediaJob, ExportJob):
            assert await db.scalar(select(func.count()).select_from(table)) == 0
        assert await db.scalar(select(func.count(CompositionVersion.id))) == 3


async def test_longer_recording_needs_explicit_trim(database, checkout):
    owner, project, _, base, _, _ = checkout
    async with database() as db:
        longer = SourceSnapshot(
            id=uuid4(),
            owner_id=owner,
            origin_project_id=project,
            kind="video",
            storage_key="long.mp4",
            digest=uuid4().hex * 2,
            duration_ticks=seconds_to_ticks(9),
        )
        db.add(longer)
        await db.commit()
        args = dict(
            owner_id=owner,
            project_id=project,
            clip_id="payment",
            base_ref=VideoVersionRef(**version_ref(base)),
            source_id=longer.id,
            request_id="longer",
        )
        with pytest.raises(EditingError, match="Specify"):
            await replace_recording(db, **args)
        result = await replace_recording(db, **args, source_start_ticks=seconds_to_ticks(4))
        version = await db.get(
            CompositionVersion, UUID(result["version_ref"]["composition_version_id"])
        )
        clip = content_of(version).timeline.tracks[0].clips[0]
        assert clip.range.model_dump() == window(8, 13)
        assert clip.source.source_range.model_dump() == window(4, 9)
