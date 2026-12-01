"""Real owner/showcase template fill from numbered media to a compilable Workbench version."""
import hashlib
import io
import json
import subprocess
import wave
from fractions import Fraction
from pathlib import Path
from types import SimpleNamespace
from uuid import UUID, uuid4

import pytest
from PIL import Image
from sqlalchemy import func, select

from app.catalog.showcase import DEFAULT_SHOWCASE_DEMOS
from app.config import settings
from app.editing.animation import derive_text_parts
from app.editing.schemas import CompositionContent
from app.editing.store import RequestMismatch, apply_composition_edits, content_digest_of, content_of, snapshot_facts
from app.editing.video_spec import compile_video_spec
from app.models.tables import Composition, CompositionVersion, Message, Music, ShowcaseDemo, SoundEffect, SourceSnapshot, User
from app.providers import storage
from app.skills.resolution import list_available_skills
from app.skills.slot_fill import CompositionFill, instantiate_composition_template
from app.skills.templatize import _still_movie, run_templatize
from test.support.db_helpers import _project, _user, bind_test_database, full_api_client

pytestmark = pytest.mark.chat_origin

FRAME = 3000
LAYOUT = {"x": 0, "y": 0, "width": 160, "height": 90}
SCENE_PROGRAM = {"scene_id": "opening", "module": "grid", "params": {"color": "#334477", "spacing_px": 20}}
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
    content = CompositionContent(settings={"width": 160, "height": 90, "channels": 1,
                                           "style": {"preset_id": "swiss_paper", "accent_color": "#2255EE"}},
                                 sources=[picture, movie, bgm, fx],
                                 scenes=[{"scene_id": "opening", "range": {"start": 0, "end": 30 * FRAME}}],
                                 timeline={"tracks": tracks, "scene_programs": [SCENE_PROGRAM], "transitions": [{
                                     "transition_id": "join", "from_clip_id": "photo", "to_clip_id": "film",
                                     "kind": "crossfade", "duration": 5 * FRAME}]})
    await db.flush()
    _, version, _ = await apply_composition_edits(db, owner_id=curator, origin_project_id=project,
                                                content=content, name="private source")
    result, _ = await run_templatize(db, owner_id=curator, composition_version_id=version.id, save=True)
    return result, content


async def upload(client, project, kind, name, data):
    response = await client.post(f"/api/v1/projects/{project}/assets/upload", data={"type": kind},
                                 files={"file": (name, data)})
    assert response.status_code == 201, response.text
    return {"asset_id": response.json()["id"]}


@pytest.mark.asyncio
async def test_owner_and_showcase_fill_to_workbench(database, monkeypatch, tmp_path):
    bind_test_database(monkeypatch, database)

    def unexpected_llm_path(**kwargs):
        pytest.fail("A filled template reached the LLM preparation path")

    monkeypatch.setattr("app.chat.video_turn_seats.prepare_bound_skill_context", unexpected_llm_path)
    monkeypatch.setattr(settings, "s3_endpoint_url", f"local://{tmp_path}")
    monkeypatch.setattr(settings, "s3_public_url", "http://media.test")
    curator, editor = await _user(database), await _user(database)
    original = await _project(database, curator)
    project, other = await _project(database, editor), await _project(database, editor)
    async with database() as db:
        result, source = await seed_template(db, curator, original)
        owner, user = await db.get(User, curator), await db.get(User, editor)
        skill_id = result["skill_version_id"]
        reference = {"kind": "external", "skill_version_id": skill_id}
        assert all(s.reference.model_dump(mode="json") != reference for s in
                   await list_available_skills(db, owner_id=curator, methods_only=True))

    url = f"/api/v1/skills/{skill_id}/slot-preview"
    body = {"project_id": str(project), "first_message": True, "message": "Apply the template", "skill": reference}
    codes = {s["clip_id"]: s["code"] for s in result["slots"]}
    assert set(codes) == {"title", "film", "photo", "cutaway"}
    movie, image = FOOTAGE.read_bytes(), png("tomato")
    async with full_api_client(database, owner) as client:
        assert (await client.get(url)).status_code == 200
        private = await _project(database, curator)
        # The incoming 2x clip needs precisely 36 source frames plus its four-frame head handle.
        own_video = await upload(client, private, "video", "boundary.mp4", _still_movie(image, 40, Fraction(30)))
        own_image = await upload(client, private, "image", "editor.png", image)
        fields = {codes["film"]: own_video, codes["cutaway"]: own_video, codes["photo"]: own_image,
                  codes["title"]: {"text": "Made by owner"}}
        response = await client.post("/api/v1/chat", json={**body, "project_id": str(private), "template_slots": fields})
        assert response.status_code == 201, response.text
    async with full_api_client(database, user) as client:
        assert (await client.get(url)).status_code == 404
        async with database() as db:
            demo = ShowcaseDemo(**{**DEFAULT_SHOWCASE_DEMOS[0], "template_reference": reference, "published": True})
            db.add(demo)
            await db.commit()
        preview = await client.get(url, params={"locale": "en"})
        assert preview.status_code == 200, preview.text
        view = preview.json()
        assert {s["kind"] for s in view["slots"]} == {"text", "image", "video"}
        assert all(s["aspect_ratio"] and s["example_value"] and s["label_zh"] and s["label_en"]
                   and s["code"] in view["copyable_checklist"] for s in view["slots"])
        assert view["style_preset"] == "swiss_paper"
        for t in view["video_spec"]["tracks"]:
            for c in t["clips"]:
                if c["source"]:
                    assert c["source"]["url"].startswith("http://media.test/template-media/")
        assert (await client.post(url + "/export", json={})).status_code == 404
        assert (await client.post("/api/v1/chat", json=body)).status_code == 404
        video = await upload(client, project, "video", "editor.mp4", movie)
        picture = await upload(client, project, "image", "editor.png", image)
        foreign = await upload(client, other, "image", "other.png", image)
        short = await upload(client, project, "video", "brief.mp4", _still_movie(image, 39, Fraction(30)))
        bad_image = await upload(client, project, "image", "broken.png", b"invalid image")
        bad_video = await upload(client, project, "video", "broken.mp4", b"invalid video")
        new_text = "Fresh new words"
        slots = {codes["film"]: video, codes["cutaway"]: video, codes["photo"]: picture, codes["title"]: {"text": new_text}}

        async def send(values):
            return await client.post("/api/v1/chat", json={**body, "template_slots": values})

        for invalid in ({k: v for k, v in slots.items() if k != codes["photo"]},
                        {**slots, "[99]": picture}, {**slots, codes["title"]: video},
                        {**slots, codes["title"]: {"text": "extra", "value": "10"}},
                        *({**slots, codes["photo"]: value} for value in (video, foreign, own_image, bad_image)),
                        {**slots, codes["film"]: bad_video}):
            res = await send(invalid)
            assert res.status_code == 422, res.text
        res = await send({**slots, codes["film"]: short})
        assert res.status_code == 422 and codes["film"] in res.text and "1.33" in res.text, res.text
        bgm_key = next(a["storage_key"] for a in result["assets"] if a["mime_type"] == "audio/mpeg")
        original_bytes = await storage.read(bgm_key)
        await storage.save(bgm_key, b"corrupted", content_type="audio/mpeg")
        assert (await send(slots)).status_code == 422
        await storage.delete_file(bgm_key)
        assert (await send(slots)).status_code == 422
        await storage.save(bgm_key, original_bytes, content_type="audio/mpeg")
        res = await send(slots)
        assert res.status_code == 201, res.text
        async with database() as db:
            composition = await db.scalar(select(Composition).where(Composition.origin_project_id == project))
            saved = await db.get(CompositionVersion, composition.current_version_id)
            content = content_of(saved)
            assert saved.version == 1 and saved.content_digest == content_digest_of(content, skill_provenance=saved.skill_provenance)
            opening = await db.scalar(select(Message).where(Message.intent["editor_commits"][0]["request"].astext == saved.request_id))
            args = CompositionFill.model_validate(opening.intent["composition_fill"])
            turn = SimpleNamespace(turn_id=opening.id, conversation_id=opening.conversation_id,
                                   project=SimpleNamespace(id=project, user_id=editor))
            replay = await instantiate_composition_template(turn=turn, args=args, call_id="showcase-template")
            assert replay["version_id"] == str(saved.id) and replay["content_digest"] == saved.content_digest
            changed = args.model_copy(update={"texts": {codes["title"]: "different content"}})
            with pytest.raises(RequestMismatch):
                await instantiate_composition_template(turn=turn, args=changed, call_id="showcase-template")
            assert await db.scalar(select(func.count()).select_from(CompositionVersion).where(
                CompositionVersion.composition_id == composition.id)) == 1
            assert content.timeline.transitions == source.timeline.transitions and content.scenes == source.scenes
            assert content.settings == source.settings
            assert [(t.track_id, t.kind, t.role, t.order) for t in content.timeline.tracks] == [
                (t.track_id, t.kind, t.role, t.order) for t in source.timeline.tracks]
            clips = {c.clip_id: c for t in content.timeline.tracks for c in t.clips}
            originals = {c.clip_id: c for t in source.timeline.tracks for c in t.clips}
            assert all(c.range == originals[c.clip_id].range for c in clips.values())
            assert clips["film"].source.source_range.model_dump() == {"start": 4*FRAME, "end": 40*FRAME}
            assert clips["film"].playback_rate == 2 and not clips["film"].preserve_pitch
            assert clips["cutaway"].object == originals["cutaway"].object
            assert clips["cutaway"].primitives == originals["cutaway"].primitives
            assert [p["source_ticks"] for p in clips["cutaway"].source_time_curve] == [0, 2*FRAME, 7*FRAME]
            assert clips["title"].object.text == new_text
            reveal = clips["title"].animations[0]
            assert reveal.keyframes == originals["title"].animations[0].keyframes and reveal.text_part.stagger == FRAME
            assert reveal.text_part.part_ids == [p.part_id for p in derive_text_parts(new_text, "word")]
            facts = await snapshot_facts(db, {s.snapshot_id for s in content.sources})
            placeholders = {s[key] for s in result["slots"] for key in ("media_sha256", "png_sha256") if key in s}
            assert not placeholders.intersection(f["digest"] for f in facts.values())
            assert not any(code in json.dumps(saved.timeline) for code in codes.values())
            for snap_id, fact in facts.items():
                snap = await db.get(SourceSnapshot, snap_id)
                assert snap.owner_id == editor and snap.origin_project_id == project
                assert hashlib.sha256(await storage.read(fact["storage_key"])).hexdigest() == fact["digest"]
            assert clips["bgm"].source.snapshot_digest == hashlib.sha256(original_bytes).hexdigest()
            assert clips["film"].source.snapshot_digest == hashlib.sha256(movie).hexdigest()
            assert clips["photo"].source.snapshot_digest == hashlib.sha256(image).hexdigest()
            spec = compile_video_spec(content, facts, composition_id=composition.id, version_id=saved.id,
                                      content_digest=saved.content_digest)
            spec_file = tmp_path / "filled-video-spec.json"
            spec_file.write_text(json.dumps(spec))
            root = ASSETS.parents[2]
            subprocess.run([root / "packages/video-spec/node_modules/.bin/tsx", "-e",
                            "import {readFileSync} from 'node:fs';"
                            "import {videoSpecSchema} from './packages/video-spec/src/schema.ts';"
                            "videoSpecSchema.parse(JSON.parse(readFileSync(process.argv[1], 'utf8')));", str(spec_file)],
                           cwd=root, check=True)
            assert spec["scene_programs"] == [SCENE_PROGRAM] and spec["transitions"][0]["cut_frame"] == 12
            assert [p["text"] for t in spec["tracks"] for c in t["clips"] if c["clip_id"] == "title"
                    for p in c["object"]["parts"] if p["kind"] == "word"] == new_text.split()
            assert not any(code in json.dumps(spec) for code in codes.values())
            row = await db.get(ShowcaseDemo, demo.id)
            row.published = False
            await db.commit()
        bench = await client.get(f"/api/v1/projects/{project}/workbench")
        assert bench.status_code == 200, bench.text
        head = bench.json()["compositions"][0]["versions"][0]
        assert head["supports_html_runtime"] is True and head["content_digest"] == saved.content_digest
        assert (await client.get(url)).status_code == 404
        assert (await client.post("/api/v1/chat", json={**body, "project_id": str(other), "template_slots": slots})).status_code == 404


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


def test_historical_composition_serialization_and_digest():
    from app.models.schemas import canonical_json_hash

    window = {"start": 0, "end": 15000}
    title = {"clip_id": "c", "range": window, "scene_id": "s", "object": {
        "kind": "text", "object_id": "o", "text": "Legacy", "style": {"font_size": 32, "color": "#FFFFFF"},
        "layout": {"x": 0, "y": 0, "width": 320, "height": 180}}}
    content = CompositionContent(settings={"width": 320, "height": 180}, scenes=[{"scene_id": "s", "range": window}],
                                 timeline={"tracks": [{"track_id": "a", "kind": "visual", "role": "title",
                                                       "order": 0, "clips": [title]}]})
    # All three hashes were captured from feat/next@3991b2df.
    assert canonical_json_hash(content.model_dump(mode="json")) == "3dbd70cdee9ae622cb0d6c50ca375172ce67ac9a07a0993fd624e5856d5a631a"
    digest = content_digest_of(content)
    assert digest == "7cc15980996e9128271fa0e2df04b75e2681e31876a9a975b82cf231db2da9fc"
    spec = compile_video_spec(content, {}, composition_id=UUID(int=1), version_id=UUID(int=2), content_digest=digest)
    assert canonical_json_hash(spec) == "466a405b187ebf50221e8880a2ec0105b11486ab25a6452b3917083a1636bf18"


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
        content = CompositionContent(settings={"width": 160, "height": 90}, sources=[source],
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


@pytest.mark.asyncio
async def test_older_package_with_render_only_foley_and_caption_cues(database, monkeypatch, tmp_path):
    from copy import deepcopy

    from app.models.tables import SkillVersion
    from app.pipeline.rendering import absolutize_video
    from app.skills.store import import_external_skill
    from app.skills.templatize import _draft_for_template, load_composition_template

    bind_test_database(monkeypatch, database)
    monkeypatch.setattr(settings, "s3_endpoint_url", f"local://{tmp_path}")
    curator = await _user(database)
    source_project, project = await _project(database, curator), await _project(database, curator)
    async with database() as db:
        result, _ = await seed_template(db, curator, source_project)
        current = await db.get(SkillVersion, UUID(result["skill_version_id"]))
        blueprint, demo = load_composition_template(current)
        timing = blueprint["edit_timing"]
        del timing["settings"]
        timing["tracks"] = [t for t in timing["tracks"] if t["role"] != "foley"]
        for t in timing["tracks"]:
            for c in t["clips"]:
                c.pop("muted", None)
            if t["role"] == "sfx":
                t["role"] = "effect"
        slots = {s["clip_id"]: s for s in blueprint["slots"]}
        title_track = next(t for t in demo["tracks"] if t["role"] == "title")
        (title,) = title_track["clips"]
        title_track["clips"] = []
        text_hash = slots["title"]["replacement_sha256"].pop("title")
        for index, (start, end) in enumerate(((2, 12), (16, 28))):
            cue = deepcopy(title)
            cid = f"title:cue:{index}"
            cue.update(clip_id=cid, start_frame=start, end_frame=end, animations=[])
            cue["object"]["object_id"] = cid
            cue["primitives"] = {"typography": {
                "position_px": [[0, 0], [2, 0]], "wght": [400, 700], "letter_spacing_px": [0, 1],
                "line_height": [1, 1], "reveal": [0, 1], "stroke_length_px": 0,
                "word_windows": [{"start_s": 0.1, "end_s": 0.2}, {"start_s": 0.3, "end_s": 0.5}]}}
            slots["title"]["replacement_sha256"][cid] = text_hash
            title_track["clips"].append(cue)

        # Historical imports could pin audio without a filename extension.
        foley = next(t for t in demo["tracks"] if t["role"] == "foley")["clips"][0]
        bgm = next(t for t in demo["tracks"] if t["role"] == "music")["clips"][0]["source"]
        foley["audio_override"] = {"url": bgm["url"], "digest": bgm["digest"], "start_frame": 4, "end_frame": 5}
        old_path = foley["source"]["url"]
        asset = next(a for a in blueprint["assets"] if a["path"] == old_path)
        data = await storage.read(asset["storage_key"])
        asset.update(path=f"assets/{asset['sha256']}", storage_key=f"template-media/{asset['sha256']}",
                     mime_type="application/octet-stream")
        await storage.save(asset["storage_key"], data, content_type=asset["mime_type"])
        for t in demo["tracks"]:
            for c in t["clips"]:
                if c["source"] and c["source"]["url"] == old_path:
                    c["source"]["url"] = asset["path"]
        original = await db.get(CompositionVersion, UUID(demo["provenance"]["composition_version_id"]))
        legacy, _ = await import_external_skill(db, owner_id=curator, draft=_draft_for_template(original, blueprint, demo))
        await db.commit()
        owner = await db.get(User, curator)

    async with full_api_client(database, owner) as client:
        video = await upload(client, project, "video", "editor.mp4", FOOTAGE.read_bytes())
        image = await upload(client, project, "image", "editor.png", png("gold"))
        fields = {slots[k]["code"]: v for k, v in {
            "photo": image, "film": video, "cutaway": video, "title": {"text": "One two three"}}.items()}
        response = await client.post("/api/v1/chat", json={"project_id": str(project), "first_message": True,
            "message": "Apply", "skill": {"kind": "external", "skill_version_id": str(legacy.id)}, "template_slots": fields})
        assert response.status_code == 201, response.text
    async with database() as db:
        comp = await db.scalar(select(Composition).where(Composition.origin_project_id == project))
        saved = await db.get(CompositionVersion, comp.current_version_id)
        content = content_of(saved)
        facts = await snapshot_facts(db, {s.snapshot_id for s in content.sources})
        spec = compile_video_spec(content, facts, composition_id=comp.id, version_id=saved.id, content_digest=saved.content_digest)
        assert spec["style"] == demo["style"]
        assert {t.role for t in content.timeline.tracks if t.kind == "audio"} == {"voice", "music", "sfx", "foley"}
        restored = next(t for t in content.timeline.tracks if t.role == "foley").clips[0]
        assert restored.range.start == 5 * FRAME and restored.source.snapshot_digest == asset["sha256"]
        assert facts[restored.source.snapshot_id]["storage_key"].endswith(".wav")
        assert restored.audio_override.snapshot_id != restored.source.snapshot_id
        override = next(t for t in spec["tracks"] if t["role"] == "foley")["clips"][0]["audio_override"]
        assert override == {"url": facts[restored.audio_override.snapshot_id]["storage_key"],
                            "digest": bgm["digest"], "start_frame": 4, "end_frame": 5}
        from app.editing.validators import validate_content

        for changes, error in (({"snapshot_digest": "0" * 64}, "exact bound audio"),
                               ({"end_frame": 10000}, "measured source duration")):
            broken = content.model_copy(deep=True)
            sidecar_clip = next(t for t in broken.timeline.tracks if t.role == "foley").clips[0]
            sidecar_clip.audio_override = sidecar_clip.audio_override.model_copy(update=changes)
            with pytest.raises(ValueError, match=error):
                validate_content(broken, facts)
        transported = absolutize_video(deepcopy(spec))
        attached = next(t for t in transported["tracks"] if t["role"] == "foley")["clips"][0]
        for field in ("source", "audio_override"):
            pinned = next(t for t in spec["tracks"] if t["role"] == "foley")["clips"][0][field]
            assert attached[field] == {**pinned, "url": storage.public_url(pinned["url"])}
        cues = next(t for t in spec["tracks"] if t["role"] == "title")["clips"]
        assert [(c["clip_id"], c["start_frame"], c["end_frame"]) for c in cues] == [
            ("title:cue:0", 2, 12), ("title:cue:1", 16, 28)]
        for c in cues:
            assert c["object"]["text"] == "One two three"
            windows = c["primitives"]["typography"]["word_windows"]
            assert len(windows) == 3 and all(w["end_s"] > w["start_s"] for w in windows)
            assert windows[0]["start_s"] == 0.1 and windows[-1]["end_s"] == 0.5
