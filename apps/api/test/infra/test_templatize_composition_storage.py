"""Exercise the owner and public-rights boundaries through the mounted HTTP API."""

import hashlib
import io
import json
import wave
from pathlib import Path
from uuid import UUID, uuid4

import pytest
from sqlalchemy import func, select

from app.config import settings
from app.editing.schemas import CompositionContent
from app.editing.store import apply_composition_edits, snapshot_facts
from app.editing.video_spec import compile_video_spec
from app.models.schemas import RenderStatus
from app.models.tables import Asset, Output, SkillVersion, SourceSnapshot, User
from app.providers import storage
from test.support.db_helpers import _project, _user, full_api_client

ROUTE = "/api/v1/skills/templatize"


async def _seed_version(database, *, voice=False):
    owner_id = await _user(database)
    project_id = await _project(database, owner_id)
    layout = {"x": 0, "y": 0, "width": 320, "height": 180}
    window = {"start": 0, "end": 18001}  # One tick after the six-frame boundary.
    fixture = Path(__file__).parents[1] / "fixtures/video_project/media/pricing-talk-source.mp4"
    objects = [("footage", "video", "main", fixture.read_bytes())]
    if voice:
        recording = io.BytesIO()
        with wave.open(recording, "wb") as wav:
            wav.setparams((1, 2, 48000, 0, "NONE", ""))
            wav.writeframes(bytes(19200))
        objects.append(("voice", "audio", "dialogue", recording.getvalue()))

    tracks, sources = [], []
    async with database() as db:
        for clip_id, kind, role, data in objects:
            key = f"{owner_id}/uploads/projects/{project_id}/{clip_id}"
            asset = Asset(user_id=owner_id, project_id=project_id, type=kind, file_url=key)
            db.add(asset)
            await db.flush()
            digest = hashlib.sha256(data).hexdigest()
            snap = SourceSnapshot(
                id=uuid4(),
                asset_id=asset.id,
                owner_id=owner_id,
                origin_project_id=project_id,
                kind=kind,
                storage_key=key,
                digest=digest,
                duration_ticks=90000,
                meta={
                    "width": 320,
                    "height": 180,
                    "content_type": "video/mp4" if kind == "video" else "audio/wav",
                },
            )
            db.add(snap)
            await storage.save(key, data, content_type=snap.meta["content_type"])
            binding = {"snapshot_id": snap.id, "snapshot_digest": digest}
            sources.append(binding)
            tracks.append(
                {
                    "track_id": "trk_" + clip_id,
                    "role": role,
                    "order": 0,
                    "kind": "visual" if kind == "video" else "audio",
                    "clips": [
                        {
                            "clip_id": clip_id,
                            "range": window,
                            "scene_id": "scene",
                            "source": {**binding, "source_range": window},
                            "object": {
                                "object_id": "obj_" + clip_id,
                                "kind": kind,
                                **({"layout": layout} if kind == "video" else {}),
                            },
                        }
                    ],
                }
            )
        await db.flush()
        content = CompositionContent(
            settings={"width": 320, "height": 180},
            sources=sources,
            scenes=[{"scene_id": "scene", "range": window, "intent": "confidential client brief"}],
            timeline={"tracks": tracks},
        )
        comp, version, _ = await apply_composition_edits(
            db,
            owner_id=owner_id,
            origin_project_id=project_id,
            name="private source",
            content=content.model_dump(mode="json"),
        )
        if not voice:
            # These exact-version render fields exist in Zod before the Python authoring schema.
            spec = compile_video_spec(
                content,
                await snapshot_facts(db, {s["snapshot_id"] for s in sources}),
                composition_id=comp.id,
                version_id=version.id,
                content_digest=version.content_digest,
            )
            spec["tracks"][0]["clips"][0]["source_time_curve"] = [
                {"out_frame": 0, "source_ticks": 0, "easing": "ease_in"},
                {"out_frame": 6, "source_ticks": 18000},
            ]
            db.add(
                Output(
                    project_id=project_id,
                    type="video",
                    work_id=comp.id,
                    composition_id=comp.id,
                    composition_version_id=version.id,
                    payload={"composition_digest": version.content_digest},
                    render_status=RenderStatus.COMPLETED,
                    files={"video": "test/completed.mp4"},
                    render_spec=spec,
                )
            )
            await db.commit()
        return await db.get(User, owner_id), version.id, asset.id


@pytest.fixture(autouse=True)
def local_media(monkeypatch, tmp_path):
    monkeypatch.setattr(settings, "s3_endpoint_url", f"local://{tmp_path}")
    monkeypatch.setattr(settings, "s3_public_url", "http://media.test")


@pytest.mark.asyncio
async def test_save_owner_isolation_and_immutable_readback(database):
    owner, version_id, _ = await _seed_version(database)
    foreign_id = await _user(database)
    async with database() as db:
        other = await db.get(User, foreign_id)
    body = {"composition_version_id": str(version_id), "save": True, "publish_ready_check": True}
    async with full_api_client(database, other) as client:
        assert (await client.post(ROUTE, json=body)).status_code == 404
    async with full_api_client(database, owner) as client:
        response = await client.post(ROUTE, json=body)
        assert response.status_code == 200, response.text
        result = response.json()
        assert result["public_eligible"] and result["blocking_issues"] == []
        assert result["blueprint"]["slots"][0]["kind"] == "video"
        timing = result["blueprint"]["edit_timing"]
        expected_range = {"start": 0, "end": 18001}
        assert timing["scenes"] == [{"scene_id": "scene", "range": expected_range}]
        timing_clip = timing["tracks"][0]["clips"][0]
        assert timing_clip["range"] == timing_clip["source_range"] == expected_range
        clip = result["demo_video_spec"]["tracks"][0]["clips"][0]
        assert clip["object"]["muted"] and clip["source_time_curve"][0]["easing"] == "ease_in"
        assert (
            "confidential client brief" not in response.text
            and "/uploads/projects/" not in response.text
        )
        repeat = await client.post(ROUTE, json=body)
        assert (
            repeat.status_code == 200
            and repeat.json()["skill_version_id"] == result["skill_version_id"]
        )

    async with database() as db:
        saved = await db.get(SkillVersion, UUID(result["skill_version_id"]))
        refs = {ref["path"]: json.loads(ref["text"]) for ref in saved.references}
        assert refs["references/blueprint.json"] == result["blueprint"]
        pinned = refs["references/demo_video_spec.json"]["tracks"][0]["clips"][0]
        assert pinned["source_time_curve"] == clip["source_time_curve"]
        assert pinned["source"]["digest"] == clip["source"]["digest"]
        for asset in result["assets"]:
            data = await storage.read(asset["storage_key"])
            assert len(data) == asset["byte_size"]
            assert hashlib.sha256(data).hexdigest() == asset["sha256"]
        assert saved.owner_id == owner.id
        assert await db.scalar(select(func.count()).select_from(SkillVersion)) == 1


@pytest.mark.asyncio
async def test_private_voice_blocks_publish_before_saving(database):
    owner, version_id, asset_id = await _seed_version(database, voice=True)
    async with full_api_client(database, owner) as client:
        body = {"composition_version_id": str(version_id), "save": True}
        response = await client.post(ROUTE, json=body)
        assert response.status_code == 422, response.text
        detail = response.json()["detail"]
        assert detail["public_eligible"] is False
        issue = next(item for item in detail["blocking_issues"] if item["clip_id"] == "voice")
        assert issue["asset_id"] == str(asset_id) and issue["category"] and issue["reason"]
        bypass = await client.post(ROUTE, json={**body, "publish_ready_check": False})
        assert bypass.status_code == 422 and bypass.json()["detail"] == detail
        report = await client.post(
            ROUTE, json={**body, "publish_ready_check": False, "save": False}
        )
        assert report.status_code == 200 and not report.json()["public_eligible"]
        assert report.json()["blocking_issues"] == detail["blocking_issues"]
    async with database() as db:
        assert await db.scalar(select(func.count()).select_from(SkillVersion)) == 0


@pytest.mark.parametrize(("targets", "timed_words"), [
    (("word",), False), (("line",), False), ((), True), (("word", "line"), True),
    (("grapheme", "line"), True),
])
@pytest.mark.asyncio
async def test_numbered_text_keeps_its_public_word_and_animation_clocks(database, targets, timed_words):
    from app.editing.animation import derive_text_parts
    from app.skills.templatize import load_composition_template, run_templatize

    original = "  Source\tco-op!\r\n\nWord  👩‍💻"
    words = derive_text_parts(original, "word")
    windows = [{"start_s": i / 10, "end_s": (i + 1) / 10} for i in range(len(words))]
    animations = [{
        "animation_id": kind, "target_object_id": "title", "property": prop,
        "text_part": {"kind": kind, "part_ids": [p.part_id for p in derive_text_parts(original, kind)],
                      "stagger": 3000},
        "keyframes": [{"at": 0, "value": values[0]}, {"at": 3000, "value": values[1]}],
    } for kind, prop, values in (
        ("word", "opacity", (0.3, 1)), ("line", "transform.position", ([0, 4], [0, 0])),
        ("grapheme", "text.color", ("#001122", "#334455")),
    ) if kind in targets]
    clip = {"clip_id": "title", "range": {"start": 0, "end": 180000}, "animations": animations,
            "object": {"kind": "text", "object_id": "title", "text": original,
                       "layout": {"x": 0, "y": 0, "width": 320, "height": 180},
                       "style": {"color": "#223344", "font_size": 20}}}
    if timed_words:
        clip["primitives"] = {"typography": {
            "word_windows": windows, "position_px": [[0, 0], [0, 0]], "wght": [400, 700],
            "letter_spacing_px": [0, 0], "line_height": [1, 1], "reveal": [0, 1], "stroke_length_px": 0,
        }}
    content = CompositionContent(settings={"width": 320, "height": 180}, timeline={"tracks": [
        {"kind": "visual", "track_id": "type", "role": "title", "order": 0, "clips": [clip]},
    ]})
    owner = await _user(database)
    project = await _project(database, owner)
    async with database() as db:
        comp, version, _ = await apply_composition_edits(
            db, owner_id=owner, origin_project_id=project, name="numbered edit", content=content,
        )
        source = compile_video_spec(content, {}, composition_id=comp.id, version_id=version.id,
                                    content_digest=version.content_digest)["tracks"][0]["clips"][0]
        result, _ = await run_templatize(db, owner_id=owner, composition_version_id=version.id,
                                         save=True, publish_ready_check=True, resolve_asset_urls=False)
        skill = await db.get(SkillVersion, UUID(result["skill_version_id"]))
        bp, spec = load_composition_template(skill)
    assert result["public_eligible"] and result["blocking_issues"] == []
    redacted = spec["tracks"][0]["clips"][0]
    obj = redacted["object"]
    if "grapheme" in targets:
        assert "·" in obj["text"] and "[" not in obj["text"] and "]" not in obj["text"]
        assert len(derive_text_parts(obj["text"], "grapheme")) == len(derive_text_parts(original, "grapheme"))
        assert obj["text"].startswith("  ") and "\t" in obj["text"] and "\r\n\n" in obj["text"]
    else:
        marker = "\u2060" if timed_words else ""
        assert obj["text"] == f"  [01]\t[01]{marker}\r\n\n[01]  [01]"
    for animation, updated in zip(source["animations"], redacted["animations"], strict=True):
        old_part = next(p for p in source["object"]["parts"] if p["part_id"] == animation["target_text_part_id"])
        new_part = next(p for p in obj["parts"] if p["part_id"] == updated["target_text_part_id"])
        assert old_part["kind"] == new_part["kind"] and updated["keyframes"] == animation["keyframes"]
        before = [p for p in source["object"]["parts"] if p["kind"] == old_part["kind"]]
        after = [p for p in obj["parts"] if p["kind"] == new_part["kind"]]
        assert before.index(old_part) == after.index(new_part)
        if old_part["kind"] == "grapheme" and old_part["text"] in {"!", "👩‍💻"}:
            assert new_part["text"] == "·"
        assert updated["animation_id"].endswith(":" + new_part["part_id"])
        start, end = new_part["text_range"]["start"], new_part["text_range"]["end"]
        assert obj["text"][start:end] == new_part["text"]
    if timed_words:
        parts = [p for p in obj["parts"] if p["kind"] == "word"]
        assert len(parts) == len(windows)
        if "grapheme" not in targets:
            assert [p["text"] for p in parts] == ["[01]", "[01]", "\u2060", "[01]", "[01]"]
        assert redacted["primitives"]["typography"]["word_windows"] == windows

@pytest.mark.parametrize(("family", "timed"), [("line", False), ("word", False), (None, True), ("word", True)])
def test_two_visible_numbers_preserve_punctuation_targets_and_windows(family, timed):
    from app.editing.animation import derive_text_part_families, derive_text_parts
    from app.skills.templatize import _numbered_text

    original = "Hello, world!"
    kinds = {"line"} | ({family} if family else set())
    old_parts = derive_text_part_families(original, kinds)
    selected = []
    if family == "word":
        selected = derive_text_parts(original, "word")[1:3]  # comma and "world"
    elif family == "line":
        selected = derive_text_parts(original, "line")
    keys = [{"at": 0, "value": 0.0}, {"at": 3000, "value": 1.0}]
    animations = [{"animation_id": "reveal:" + part.part_id, "property": "opacity",
                   "keyframes": keys, "target_text_part_id": part.part_id} for part in selected]
    clip = {"object": {"text": original, "parts": [part.model_dump() for part in old_parts]},
            "animations": animations}
    windows = [{"start_s": i / 4, "end_s": (i + 1) / 4} for i in range(4)]
    if timed:
        clip["primitives"] = {"typography": {"word_windows": windows}}
    _numbered_text(clip, 3, "[03]")
    assert clip["object"]["text"] == "[03] [03]"
    words = [p for p in clip["object"]["parts"] if p["kind"] == "word"]
    if family == "word" or timed:
        assert [p["text"] for p in words] == ["[03]", " " if timed else "", "[03]", ""]
        assert len({part["part_id"] for part in words}) == 4
    if timed:
        assert clip["primitives"]["typography"]["word_windows"] == windows
    if family:
        assert [a["keyframes"] for a in clip["animations"]] == [keys] * len(selected)


def test_repeated_punctuation_and_standalone_emoji_keep_distinct_clocks():
    from app.skills.templatize import _numbered_words

    text, parts = _numbered_words("Hi!!! 👩‍💻?", "[03]", {"line", "word"}, timed=True)
    words = [p for p in parts if p.kind == "word"]
    assert text.replace("\u2060", "") == "[03] [03]"
    assert len(words) == len({p.part_id for p in words}) == 6
    assert [p.text for p in words if p.text == "[03]"] == ["[03]", "[03]"]
    assert all(p.text_range.end > p.text_range.start for p in words[:-1])


@pytest.mark.parametrize("targeted", [False, True])
def test_numbered_rich_title_replaces_every_private_run_and_keeps_its_paint(targeted):
    from app.editing.animation import derive_text_part_families
    from app.skills.templatize import _is_numbered_text, _numbered_text

    original = "Private\nSubtitle"
    parts = [p.model_dump() for p in derive_text_part_families(original, {"word", "line"})]
    word = next(p for p in parts if p["kind"] == "word")
    clip = {"object": {"text": original, "parts": parts, "spans": [
        {"text": "Private", "weight": 700}, {"text": "\nSubtitle", "color": "#22aacc"},
    ]}, "animations": [{"animation_id": "reveal", "target_text_part_id": word["part_id"]}] if targeted else []}
    _numbered_text(clip, 2, "[02]")
    obj = clip["object"]
    assert _is_numbered_text(obj["text"], "[02]")
    assert "".join(s["text"] for s in obj["spans"]) == obj["text"]
    assert obj["spans"][0]["weight"] == 700 and obj["spans"][1]["color"] == "#22aacc"
    assert obj["spans"][1]["text"].startswith("\n")


def test_template_opening_keeps_global_slot_range(monkeypatch):
    from types import SimpleNamespace
    from app.skills import templatize

    window = {"start": 45000, "end": 135000}
    blueprint = {"edit_timing": {"timebase": 90000, "scenes": [
        {"scene_id": "opening", "range": {"start": 0, "end": 90000}},
        {"scene_id": "closing", "range": {"start": 90000, "end": 180000}},
    ], "tracks": [{"role": "title", "clips": [{"clip_id": "overlay", "range": window}]}]},
        "slots": [{"clip_id": "overlay", "code": "[01]", "kind": "text", "scene_id": None,
                   "aspect_ratio": "16:9", "label_en": "Title"}]}
    spec = {"width": 1920, "height": 1080, "fps": {"num": 30, "den": 1}, "duration_frames": 60}
    monkeypatch.setattr(templatize, "load_composition_template_content", lambda version: (blueprint, spec, None))
    slot, = templatize.template_reference_context(SimpleNamespace(id="version"))["slots"]
    assert slot["scene"] is None and slot["range"] == window


@pytest.mark.parametrize(("size", "label"), [
    ((319, 180), "16:9"), ((181, 320), "9:16"), ((403, 301), "4:3"), ((301, 401), "3:4"),
    ((301, 200), "3:2"), ((201, 300), "2:3"), ((159, 201), "4:5"), ((253, 200), "5:4"),
    ((103, 101), "1:1"), ((463, 200), "21:9"), ((193, 101), "21:11"),
    ((328, 180), "16:9"),  # inclusive 2.5% boundary
])
def test_only_printed_plate_ratio_is_normalized(size, label, monkeypatch):
    from PIL import Image, ImageDraw

    from app.skills.templatize import _plate, _plate_size

    labels = []
    paint = ImageDraw.ImageDraw.text

    def capture(draw, position, text, *args, **kwargs):
        labels.append(text)
        return paint(draw, position, text, *args, **kwargs)

    monkeypatch.setattr(ImageDraw.ImageDraw, "text", capture)
    assert _plate_size(*size) == size
    with Image.open(io.BytesIO(_plate(3, "image", *size))) as plate:
        plate.load()
        assert plate.size == size
    assert labels == ["03", "IMAGE   /   " + label]


def test_numbered_text_gate_rejects_stray_closing_bracket():
    from app.skills.templatize import _is_numbered_text

    assert _is_numbered_text("[03] [03]", "[03]")
    assert _is_numbered_text("0303· 0303·", "[03]")
    assert not _is_numbered_text("0303] 0303]", "[03]")
