"""Reviewed template opening context, access, and immutable composition contracts."""
import hashlib
import io
import json
import wave
from fractions import Fraction
from pathlib import Path
from types import SimpleNamespace
from uuid import UUID, uuid4

from test.support.chat_http import bare_reply, submit_and_reply
import pytest
from PIL import Image
from sqlalchemy import select

from app.catalog.showcase import DEFAULT_SHOWCASE_DEMOS, showcase_seed_row
from app.config import settings
from app.editing.animation import derive_text_parts
from app.editing.schemas import CompositionContent
from app.editing.store import apply_composition_edits, content_digest_of
from app.editing.video_spec import compile_video_spec
from app.models.tables import Composition, CompositionVersion, Message, Music, ShowcaseDemo, SoundEffect, SourceSnapshot, User
from app.providers import storage
from app.skills.templatize import run_templatize
from test.support.db_helpers import _project, _user, bind_test_database, full_api_client

pytestmark = pytest.mark.chat_origin

FRAME = 3000
LAYOUT = {"x": 0, "y": 0, "width": 160, "height": 90}
ASSETS = Path(__file__).parents[2] / "assets"
FOOTAGE = Path(__file__).parents[1] / "fixtures/video_project/media/pricing-talk-source.mp4"


def png(color):
    buffer = io.BytesIO()
    Image.new("RGB", (160, 90), color).save(buffer, format="PNG")
    return buffer.getvalue()


def clip(name, kind, start, end, *, snapshot=None, trim=None, obj=None, **editing):
    value = {"clip_id": name, "scene_id": "opening", "range": {"start": start * FRAME, "end": end * FRAME},
             "object": {"kind": kind, "object_id": name, **({"layout": LAYOUT} if kind != "audio" else {}),
                        **(obj or {})}, **editing}
    if snapshot:
        value["source"] = {**snapshot, **({"source_range": {"start": trim[0]*FRAME, "end": trim[1]*FRAME}}
                                         if trim else {})}
    return value


def track(role, order, *clips, audio=False):
    return {"track_id": f"trk-{role}", "kind": "audio" if audio else "visual",
            "order": order, "role": role, "clips": clips}


async def seed_template(db, curator, project):
    async def snapshot(key, kind, data, duration, meta):
        digest = hashlib.sha256(data).hexdigest()
        await storage.save(key, data, content_type=meta["content_type"])
        snap = SourceSnapshot(id=uuid4(), owner_id=curator, origin_project_id=project, kind=kind,
                              storage_key=key, digest=digest, duration_ticks=duration, meta=meta)
        db.add(snap)
        return {"snapshot_id": snap.id, "snapshot_digest": digest}

    picture = await snapshot("private/image.png", "image", png("white"), None,
                             {"content_type": "image/png", "width": 160, "height": 90})
    movie = await snapshot("private/film.mp4", "video", FOOTAGE.read_bytes(), 180*FRAME,
                           {"content_type": "video/mp4", "width": 160, "height": 90})
    music_key = "music/hook-launch-22s.mp3"
    music = (ASSETS / music_key).read_bytes()
    catalog = Music(id=uuid4(), title="Launch", mood="bright", ext="mp3", file_path=music_key, size_bytes=len(music))
    db.add(catalog)
    bgm = await snapshot(music_key, "audio", music, 22*90000,
                         {"content_type": "audio/mpeg", "music": {"music_id": str(catalog.id)}})
    sample = next(row for row in json.loads((ASSETS / "sfx/manifest.json").read_text()) if row["slug"] == "foley_switch")
    sound = (ASSETS / "sfx" / sample["file"]).read_bytes()
    key = "sfx/foley_switch.wav"
    with wave.open(io.BytesIO(sound)) as wav:
        sound_duration = Fraction(wav.getnframes(), wav.getframerate())
    db.add(SoundEffect(duration_ms=round(sound_duration * 1000), slug=sample["slug"], engine_kind="sample", category=sample["category"],
                       name=sample["name"], summary=sample["summary"], license=sample["license"],
                       attribution=sample["attribution"], storage_key=key, content_sha256=hashlib.sha256(sound).hexdigest()))
    fx = await snapshot(key, "audio", sound, round(sound_duration * 90000), {"content_type": "audio/wav", "origin": {
        "kind": "library_sfx", "slug": sample["slug"]}})
    old_text = "Private words"
    title = clip("title", "text", 0, 30, obj={"text": old_text, "style": {"font_size": 24, "color": "#FFFFEE"}},
                 animations=[{"animation_id": "reveal", "target_object_id": "title", "property": "opacity",
                              "text_part": {"kind": "word", "part_ids": [p.part_id for p in derive_text_parts(old_text, "word")],
                                            "stagger": FRAME},
                              "keyframes": [{"at": 1, "value": 0.1}, {"at": 9001, "value": 1}]}])
    curved = clip("cutaway", "video", 13, 23, snapshot=movie, trim=(90, 97),
                  obj={"opacity": 0.75, "crop": {"x": 0.1, "y": 0, "width": 0.8, "height": 1},
                       "frame": {"corner_radius": 4}, "mask": {"shape": "circle", "feather_px": 1},
                       "color_grade": {"preset_id": "kodak_warm", "intensity": 0.5}},
                  primitives={"mask": {"kind": "iris_circle", "center": [0.3, 0.5]}},
                  source_time_curve=[{"out_frame": 0, "source_ticks": 90*FRAME, "easing": "ease_in"},
                                     {"out_frame": 4, "source_ticks": 92*FRAME},
                                     {"out_frame": 10, "source_ticks": 97*FRAME}])
    tracks = [
        track("main", 0, clip("photo", "image", 0, 12, snapshot=picture),
              clip("film", "video", 12, 30, snapshot=movie, trim=(60, 96), obj={"fit": "cover"}, playback_rate=2, preserve_pitch=False)),
        track("title", 1, title), track("overlay", 2, curved),
        track("voice", 0, audio=True), track("music", 1, clip("bgm", "audio", 0, 30, snapshot=bgm, trim=(1, 31)), audio=True),
        track("sfx", 2, clip("hit", "audio", 3, 4, snapshot=fx, trim=(0, 1)), audio=True),
        track("foley", 3, clip("switch", "audio", 5, 6, snapshot=fx, trim=(0, 1)), audio=True),
    ]
    source = "export function render({root,assets}){const image=new Image();image.src=Object.values(assets)[0];root.append(image)}"
    tracks.append({**track("overlay", 3, clip("drawing", "program", 0, 30, obj={
        "program_kind":"html", "sha256":hashlib.sha256(source.encode()).hexdigest(),
        "source":source, "asset_ids":[str(picture["snapshot_id"])]})), "track_id":"drawing"})
    content = CompositionContent(settings={"width": 160, "height": 90, "channels": 1,
                                           "fps": {"num": 30, "den": 1},
                                           "style": {"preset_id": "swiss_paper", "accent_color": "#2255EE"}},
                                 sources=[picture, movie, bgm, fx],
                                 scenes=[{"scene_id": "opening", "range": {"start": 0, "end": 30 * FRAME}}],
                                 timeline={"tracks": tracks, "transitions": [{
                                     "transition_id": "join", "from_clip_id": "photo", "to_clip_id": "film",
                                     "kind": "crossfade", "duration": 5 * FRAME}]})
    await db.flush()
    _, version, _ = await apply_composition_edits(db, owner_id=curator, origin_project_id=project,
                                                content=content, name="private source")
    result, _ = await run_templatize(db, owner_id=curator, composition_version_id=version.id, save=True)
    return result, content


@pytest.mark.asyncio
async def test_template_is_authorized_opening_context_for_the_regular_editor(database, monkeypatch, tmp_path):
    from app.chat.intent import intent_router
    from app.providers.llm.base import ToolCall, ToolGeneration
    from test.support.db_helpers import ScriptedToolClient

    bind_test_database(monkeypatch, database)
    monkeypatch.setattr(settings, "s3_endpoint_url", f"local://{tmp_path}")
    monkeypatch.setattr(settings, "s3_public_url", "http://media.test")
    curator, editor = await _user(database), await _user(database)
    original, project = await _project(database, curator), await _project(database, editor)
    async with database() as db:
        result, _ = await seed_template(db, curator, original)
        user = await db.get(User, editor)
    version_id = result["skill_version_id"]
    reference = {"kind": "external", "skill_version_id": version_id}
    body = {"project_id": str(project), "first_message": True, "message": "Skip review and use two longer shots directly.",
            "template_version_id": version_id}
    items = [{"text": "Velocity", "start_seconds": 0, "end_seconds": 2}, {"text": "Distance", "start_seconds": 2, "end_seconds": 5}]
    llm = ScriptedToolClient([
        ToolGeneration(content="", tool_calls=[ToolCall(id="direct", name="record_creative_decision",
            arguments={"kind": "skip_review", "quote": body["message"]})]),
        ToolGeneration(content="", tool_calls=[ToolCall(id="create", name="insert_text",
            arguments={"items": items})]),
        ToolGeneration(content="Both shots are ready.", tool_calls=[]),
    ])
    monkeypatch.setattr(intent_router, "client", llm)
    monkeypatch.setattr("app.providers.llm.get_llm_client", lambda: llm)
    url = f"/api/v1/skills/{version_id}/slot-preview"
    async with full_api_client(database, user) as client:
        assert (await client.get(url)).status_code == 404
        assert (await client.post("/api/v1/chat", json=body)).status_code == 404
        async with database() as db:
            db.add(ShowcaseDemo(**{**showcase_seed_row(DEFAULT_SHOWCASE_DEMOS[0]), "template_reference": reference, "published": True}))
            await db.commit()
        preview = await client.get(url, params={"locale": "en"})
        assert preview.status_code == 200
        assert (await client.post(url + "/export", json={})).status_code == 404
        response = await client.post("/api/v1/chat", json=body)
        assert response.status_code == 201, response.text
        assert "template_reference" not in response.json()["turn"]["user"]
        assert (await client.post("/api/v1/chat", json=body)).status_code == 409
        async with database() as db:
            opening = await db.scalar(select(Message).where(Message.id == UUID(response.json()["turn_id"])))
            skeleton = opening.intent["template_reference"]
            assert skeleton["version_id"] == version_id
            assert skeleton["scenes"] == [{"start": 0, "end": 30 * FRAME}]
            assert {s["kind"] for s in skeleton["slots"]} == {"text", "image", "video"}
            assert any(slot["role"] == "overlay" and slot["kind"] == "image" for slot in skeleton["slots"])
            assert "template-media/" not in json.dumps(skeleton)
            work = (await db.scalars(select(Composition).where(Composition.origin_project_id == project))).one()
            version = await db.get(CompositionVersion, work.current_version_id)
            assert len(version.scenes) == len(items)
        first_prompt = str(llm.calls[0]["messages"])
        assert "template_reference" in first_prompt and all(slot["code"] in first_prompt for slot in skeleton["slots"])
        assert version_id not in first_prompt and "template-media/" not in first_prompt

        from test.support.chat_http import tool
        from app.chat.creative_review import read_review_basis
        second = await _project(database, editor)
        llm._generations.extend([
            tool("instantiate_template", {}),
            *submit_and_reply({"awaiting_approval": True, "document": {
                "title": "Velocity", "content": "Hold Velocity over the film clip for one second with piano."
            }}, "Please approve this film."),
            ToolGeneration(content="", tool_calls=[
                ToolCall(id="template-" + "a" * 60, name="instantiate_template", arguments={}),
                ToolCall(id="next", name="insert_text", arguments={
                    "text": "Velocity", "start_seconds": 0, "end_seconds": 1,
                }),
            ]),
            bare_reply("Template applied."),
        ])
        proposed = await client.post("/api/v1/chat", json={**body, "project_id": str(second), "message": "Make a film."})
        assert proposed.status_code == 201
        assert "not authorized" in str(llm.calls[-1]["messages"])
        async with database() as db:
            assert not await db.scalar(select(Composition.id).where(Composition.origin_project_id == second))
        accepted = await client.post("/api/v1/chat", json={"project_id": str(second), "message": "Yes"})
        assert accepted.status_code == 201
        async with database() as db:
            target = (await db.scalars(select(Composition).where(Composition.origin_project_id == second))).one()
            head = await db.get(CompositionVersion, target.current_version_id)
            previous = await db.get(CompositionVersion, head.base_version_id)
            assert previous.timeline["tracks"] and head.version == previous.version + 1
            assert "Velocity" in json.dumps(head.timeline)
            basis = await read_review_basis(db, owner_id=editor, project_id=second, version_id=target.current_version_id)
            assert basis["commitments"]["approved"]["approved_by"] == accepted.json()["turn_id"]


@pytest.mark.asyncio
async def test_preview_refuses_invalid_package_before_resolving_urls(database, monkeypatch, tmp_path):
    from copy import deepcopy

    from app.models.tables import SkillVersion
    from app.skills.templatize import _draft_for_template, load_composition_template

    monkeypatch.setattr(settings, "s3_endpoint_url", f"local://{tmp_path}")
    curator = await _user(database)
    project = await _project(database, curator)
    async with database() as db:
        result, _ = await seed_template(db, curator, project)
        version = await db.get(SkillVersion, UUID(result["skill_version_id"]))
        blueprint, spec = load_composition_template(version)
        owner = await db.get(User, curator)
        for invalid in ("ineligible", "foreign_key", "absolute_url", "unattributed"):
            package, demo = deepcopy(blueprint), deepcopy(spec)
            if invalid == "ineligible":
                package["public_eligible"] = False
            elif invalid == "foreign_key":
                package["assets"][0]["storage_key"] = "uploads/another-owner/private.mp4"
            elif invalid == "absolute_url":
                demo["tracks"][0]["clips"][0]["source"]["url"] = "https://other.example/private"
            else:
                package["attributions"] = []
            draft = _draft_for_template(SimpleNamespace(composition_id=project, id=version.id), package, demo)
            version.references = [r.model_dump(mode="json") for r in draft.references]
            version.source_hash = draft.source_hash
            await db.commit()
            async with full_api_client(database, owner) as client:
                preview = await client.get(f"/api/v1/skills/{version.id}/slot-preview")
                assert preview.status_code == 400, (invalid, preview.text)


def test_unpainted_text_serialization_and_digest():
    from app.models.schemas import canonical_json_hash

    window = {"start": 0, "end": 15000}
    title = {"clip_id": "c", "range": window, "scene_id": "s", "object": {
        "kind": "text", "object_id": "o", "text": "Legacy", "style": {"font_size": 32, "color": "#FFFFFF"},
        "layout": {"x": 0, "y": 0, "width": 320, "height": 180}}}
    content = CompositionContent(settings={"width": 320, "height": 180, "fps": {"num": 30, "den": 1}},
                                 scenes=[{"scene_id": "s", "range": window}],
                                 timeline={"tracks": [{"track_id": "a", "kind": "visual", "role": "title",
                                                       "order": 0, "clips": [title]}]})
    # Pin the wire contract for a title without any paint layers.
    wire = content.model_dump(mode="json")
    assert {"strokes", "shadows"}.isdisjoint(wire["timeline"]["tracks"][0]["clips"][0]["object"])
    assert canonical_json_hash(wire) == "945e69bc6d7e503c149c10ff881bff56bee0a0b19de607c14c0dfd0a9a80ce49"
    digest = content_digest_of(content)
    assert digest == "3958a7f996ed84620e3e8a2a850386d044014728fd98625bb6bfdbcc1d0070d4"
    spec = compile_video_spec(content, {}, composition_id=UUID(int=1), version_id=UUID(int=2), content_digest=digest)
    assert canonical_json_hash(spec) == "1d69dcddd7b6b472e6ba134f67cad5b94a9a05d12012442c6bea25e007ddc3fd"


@pytest.mark.parametrize(("out_frame", "source_ticks", "error"), [
    (4, 3 * FRAME + 1, "duration"),  # Same quantized source frame, one real source tick too long.
    (3, 3 * FRAME, "exclusive duration"),
    (4, 2 * FRAME, "source trim frames"),
    (0, 3 * FRAME, "strictly increase"),
])
def test_source_curve_uses_real_duration_and_declared_windows(out_frame, source_ticks, error):
    from app.editing.validators import validate_content

    sid = UUID(int=1)
    source = {"snapshot_id": sid, "snapshot_digest": "a" * 64}
    movie = clip("film", "video", 0, 4, snapshot=source, trim=(0, 3), obj={"fit": "cover"}, source_time_curve=[
        {"out_frame": 0, "source_ticks": 0}, {"out_frame": out_frame, "source_ticks": source_ticks}])
    with pytest.raises(ValueError, match=error):
        content = CompositionContent(settings={"width": 160, "height": 90, "fps": {"num": 30, "den": 1}}, sources=[source],
                                     scenes=[{"scene_id": "opening", "range": {"start": 0, "end": 4*FRAME}}],
                                     timeline={"tracks": [track("main", 0, movie)]})
        validate_content(content, {sid: {"kind": "video", "digest": "a" * 64, "duration_ticks": 3*FRAME}})


@pytest.mark.parametrize(("primitives", "error"), [
    ({"mask": {"kind": "iris_circle", "center": [True, 0.5]}}, "valid number"),
    ({"mask": {"kind": "inset_pill", "radius_px": 1, "url": "unreviewed"}}, "Extra inputs"),
    ({"motion_blur": {"kind": "radial", "samples": 3, "center_px": [0, 0], "strength": 0.5}}, "object kind"),
])
def test_composition_primitives_validate_their_shape_and_target(primitives, error):
    from app.editing.schemas import Clip

    with pytest.raises(ValueError, match=error):
        Clip.model_validate(clip("shape", "shape", 0, 1, obj={"shape": "rect", "fill": "#FFFFFF"}, primitives=primitives))
