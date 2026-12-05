"""Track-first editing from project creation through review and export admission."""

import json
from unittest.mock import AsyncMock
from uuid import UUID, uuid4

import pytest
from sqlalchemy import select

from app.chat import editor_media
from app.editing.service import video_version_read
from app.editing.store import content_of
from app.models.schemas import MediaInput
from app.models.tables import (
    Composition,
    CompositionVersion,
    ExportJob,
    Message,
    Project,
    SourceSnapshot,
    User,
)
from app.pipeline.export_jobs import _finish
from test.support.chat_http import scripted_chat, tool, tool_result
from test.support.db_helpers import _user, bind_test_database, full_api_client

pytestmark = [pytest.mark.chat_origin, pytest.mark.asyncio]


async def test_empty_project_to_reviewed_multitrack_export(database, monkeypatch):
    bind_test_database(monkeypatch, database)
    owner = await _user(database, settings={"confirm_execution": "auto", "confirm_credits": "auto"})
    async with database() as db:
        user = await db.get(User, owner)
    async with full_api_client(database, user) as api:
        response = await api.post("/api/v1/projects", json={"title": "Beat study"})
    assert response.status_code == 201, response.text
    project = UUID(response.json()["id"])
    async with database() as db:
        work = (
            await db.scalars(select(Composition).where(Composition.origin_project_id == project))
        ).one()
        version = await db.get(CompositionVersion, work.current_version_id)
        content = content_of(version)
        assert not (content.sources or content.scenes or content.timeline.tracks)
        assert (
            content.settings.width,
            content.settings.height,
            content.settings.fps.num,
            content.settings.background,
        ) == (1920, 1080, 30, "#000000")
    llm, _ = await scripted_chat(
        database,
        monkeypatch,
        owner,
        project,
        "Inspect, preview and export.",
        [
            tool("inspect_timeline", {}),
            tool("preview_range", {}),
            tool("export_video", {}),
            tool("answer", {}, "Empty."),
        ],
    )
    observations = {
        m["name"]: m["content"] for m in llm.calls[-1]["messages"] if m["role"] == "tool"
    }
    assert json.loads(observations["inspect_timeline"])["tracks"] == []
    assert "empty" in observations["preview_range"] and "empty" in observations["export_video"]

    async def edit(name, **args):
        result, _ = await tool_result(
            database,
            monkeypatch,
            owner,
            project,
            f"Apply {name}.",
            name,
            args,
            operation="app.chat.editor.edit_clip",
        )
        return result

    assert (await edit("configure_timeline", background="#000000", aspect="16:9", fps=30))["noop"]
    config = dict(
        aspect="16:9",
        fps=24,
        background="#FFFFFF",
        caption_preset="minimal_ink",
        caption_font_id="inter",
    )
    configured = await edit("configure_timeline", **config)
    assert (await edit("configure_timeline", **config))["version_id"] == configured["version_id"]
    recording, image = uuid4(), uuid4()
    async with database.begin() as db:
        db.add_all(
            [
                SourceSnapshot(
                    id=recording,
                    owner_id=owner,
                    origin_project_id=project,
                    kind="audio",
                    duration_ticks=360000,
                    digest="a" * 64,
                    storage_key="beat.wav",
                    meta={
                        "audio_profile": {
                            "duration_s": 4,
                            "onsets": [{"t": t, "strength": 1} for t in (0, 2, 3)],
                            "sections": [],
                            "valleys": [],
                            "silences": [],
                        }
                    },
                ),
                SourceSnapshot(
                    id=image,
                    owner_id=owner,
                    origin_project_id=project,
                    kind="image",
                    digest="b" * 64,
                    storage_key="frame.png",
                    meta={"media": {"width": 1920, "height": 1080}},
                ),
            ]
        )
    music = await edit("insert_audio", role="music", source_id=str(recording), start_seconds=0)
    (beat,) = music["audio_clips"]
    assert [point["idx"] for point in beat["audio_profile"]["onsets"]] == [0, 1, 2]
    await edit(
        "insert_shape",
        items=[
            {
                "layout": {"x": 0, "y": 0, "width": 1920, "height": 1080},
                "geometry": {"shape": "rect", "fill": color},
                "audio_clip_id": beat["clip_id"],
                "start_onset_index": i,
                "end_onset_index": i + 1,
                "layer_order": 0,
            }
            for i, color in enumerate(("#FF0000", "#FFFFFF"))
        ],
    )
    shots = await edit(
        "insert_visual",
        items=[
            {
                "source_id": str(image),
                "layout_preset": "fullscreen",
                "start_seconds": start,
                "end_seconds": end,
            }
            for start, end in [(0, 2), (2, 4)]
        ],
    )
    first, second = shots["added_clips"]
    pip = await edit(
        "insert_visual",
        source_id=str(image),
        layout_preset="pip_top_right",
        start_seconds=0,
        end_seconds=2,
    )
    await edit("set_mask", clip_id=pip["added_clips"][0], shape="rect", corner_radius=12)
    titles = await edit(
        "insert_text",
        items=[
            {
                "text": "Frame · Enrich",
                "role": "caption",
                "start_seconds": 0,
                "end_seconds": 1,
                "spans": [{"text": "Frame"}, {"text": "·", "color": "#FF0000"}, {"text": "Enrich"}],
            },
            *[
                {"text": "Cut", "font_id": font, "start_seconds": i / 8, "end_seconds": (i + 1) / 8}
                for i, font in enumerate(
                    (
                        "inter",
                        "montserrat",
                        "bebas-neue",
                        "oswald",
                        "playfair-display",
                        "jetbrains-mono",
                        "noto-sans-sc",
                        "noto-serif-sc",
                    )
                )
            ],
        ],
    )
    caption_id = titles["added_clips"][0]
    for patch in ({"text": "Frame and Enrich"}, {}):
        revised = await edit("edit_text", scope="clip", clip_id=caption_id, **patch,
                             spans=["Frame", {"text":"and", "color":"#FF0000"}, "Enrich"])
        async with database() as db:
            current = content_of(await db.get(CompositionVersion, UUID(revised["version_id"])))
            caption = next(c.object for track in current.timeline.tracks for c in track.clips if c.clip_id == caption_id)
            assert [span.text for span in caption.spans] == ["Frame", " ", "and", " ", "Enrich"]
    await edit("set_transition", from_clip_id=first, to_clip_id=second, duration_seconds=0.25)
    final = await edit(
        "animate_object",
        clip_id=titles["added_clips"][0],
        property="opacity",
        keyframes=[{"at_seconds": 0, "value": 0.3}, {"at_seconds": 0.08, "value": 1}],
    )
    async with database() as db:
        content = content_of(await db.get(CompositionVersion, UUID(final["version_id"])))
        (caption,) = [
            c.object for t in content.timeline.tracks if t.role == "caption" for c in t.clips
        ]
        assert (
            "".join(s.text for s in caption.spans) == caption.text
            and caption.style.font.font_id == "inter"
        )
        assert all(
            c.object.style.border is None and c.object.style.background is None
            for t in content.timeline.tracks
            for c in t.clips
            if c.object.kind == "text"
        )
        read = await video_version_read(db, owner_id=owner, version_id=UUID(final["version_id"]))
        assert len(read["storyboard"]["scenes"]) == 2 and not read["storyboard"]["unassigned_clips"]

    image_input = MediaInput(type="image", mime="image/png", data_url="data:image/png;base64,AA==")
    monkeypatch.setattr(
        "app.tools.video.preview.saved_preview_media",
        AsyncMock(
            return_value=(
                (image_input,),
                {
                    "sheet_sha256": "c" * 64,
                    "sample_seconds": [0],
                    "audio_available_to_model": False,
                },
            )
        ),
    )

    async def deliver(receipt, **kwargs):
        async with database.begin() as db:
            job = await db.get(ExportJob, UUID(receipt.intent["export_job"]))
            assert str(job.version_id) == final["version_id"]
            await _finish(
                db,
                job,
                await db.get(Project, project),
                "succeeded",
                files={"video": "local://cut.mp4", "video_sha256": "d" * 64},
                gate={"status": "passed", "video_sha256": "d" * 64},
            )
            return await db.get(Message, receipt.id, populate_existing=True)

    monkeypatch.setattr(editor_media, "wait_for_media_result", deliver)
    from app.tools.video.review import ContentReviewAnswer

    reviewer = AsyncMock(return_value=ContentReviewAnswer(summary="Checked sampled frames", findings=[]))
    monkeypatch.setattr("app.tools.video.agents.video_reviewer.call", reviewer)
    monkeypatch.setattr("app.tools.video.preview.save_playback", AsyncMock(return_value="/test/playback.mp4"))
    monkeypatch.setattr("app.tools.video.preview.source_framing", AsyncMock(return_value=(None, None)))
    for quick in ({"ranges": [{"start_seconds": 0, "end_seconds": 1}]}, {"emit_clip": True}):
        _, frames = await scripted_chat(database, monkeypatch, owner, project, "Preview the saved cut.", [
            tool("preview_range", quick), tool("answer", {}, "Preview ready."),
        ])
        assert frames[-1][1]["turn"]["status"] == "completed"
        reviewer.assert_not_awaited()
    llm, _ = await scripted_chat(
        database,
        monkeypatch,
        owner,
        project,
        "Review and export the MP4.",
        [tool("preview_range", {}), tool("export_video", {}), tool("answer", {}, "Delivered.")],
    )
    assert any(
        m.get("name") == "export_video" and "delivered_to_chat" in str(m["content"])
        for m in llm.calls[-1]["messages"]
    )
    reviewer.assert_awaited_once()
    assert reviewer.await_args.kwargs["frames"] == [image_input]
    assert any("independent_review" in str(m.get("content")) and "layout_checks" in str(m.get("content"))
               for call in llm.calls for m in call["messages"] if m.get("name") == "preview_range")
