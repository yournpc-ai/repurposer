"""Composition-wide redaction against the actual video-spec and media decoders."""
from __future__ import annotations

import hashlib
import io
import json
import subprocess
from copy import deepcopy
from dataclasses import asdict, replace
from fractions import Fraction
from pathlib import Path
from uuid import UUID

import av
import pytest
from PIL import Image, ImageChops, ImageStat

from app.editing.animation import derive_text_parts
from app.editing.catalog import build_sound_spec, sound_spec_digest
from app.editing.schemas import Clip, CompositionContent, Track
from app.editing.video_spec import compile_video_spec
from app.providers.stock_media import StockCandidate
from app.skills.templatize import audit_template, build_template

ROOT = Path(__file__).resolve().parents[4]
CANVAS = {"x": 0, "y": 0, "width": 320, "height": 180}
FRAME = 3000  # 90 kHz content and source clocks, 30 fps


def digest(value):
    return hashlib.sha256(value).hexdigest()


def media(index, kind, path, *, meta=None, data=None):
    return UUID(int=index), {
        "kind": kind, "digest": digest(data if data is not None else path.encode()),
        "storage_key": path, "duration_ticks": 100 * FRAME, "meta": meta or {},
    }


def scene_clip(clip_id, start, end, kind, *, source=None, trim=None, animations=(), **obj):
    ref = None
    if source:
        sid, fact = source
        ref = {"snapshot_id": sid, "snapshot_digest": fact["digest"]}
        if trim:
            ref["source_range"] = {"start": trim[0] * FRAME, "end": trim[1] * FRAME}
    return Clip(
        clip_id=clip_id, scene_id="scene", range={"start": start * FRAME, "end": end * FRAME},
        source=ref, animations=list(animations),
        object={"kind": kind, "object_id": "obj_" + clip_id,
                **({"layout": CANVAS} if kind != "audio" else {}), **obj},
    )


def track(track_id, role, order, *clips, kind="visual"):
    return Track(track_id=track_id, kind=kind, role=role, order=order, clips=list(clips))


def animation(clip_id, prop):
    return {"animation_id": "key_" + clip_id, "target_object_id": "obj_" + clip_id,
            "property": prop, "keyframes": [
                {"at": 0, "value": 0.25}, {"at": 3 * FRAME, "value": 0.8},
            ]}


def by_clip(spec):
    return {clip["clip_id"]: clip for item in spec["tracks"] for clip in item["clips"]}


@pytest.fixture
def cut():
    footage = media(1, "video", "private/face.mp4", meta={"media": {"width": 256, "height": 144}})
    still = media(2, "image", "private/portrait.jpg", meta={"width": 90, "height": 160})
    web = media(3, "web", "private/capture", meta={"views": [
        {"view_id": "viewport", "width": 72, "height": 72,
         "storage_key": "private/page.png", "digest": digest(b"page")},
    ]})
    camera = scene_clip(
        "camera", 0, 9, "video", source=footage, trim=(6, 24), fit="cover",
        layout={"x": 8, "y": 6, "width": 120, "height": 96},
        transform={"flip_x": True, "flip_y": True, "rotation": 9}, opacity=0.7,
        crop={"x": 0.08, "y": 0.1, "width": 0.7, "height": 0.85},
        frame={"corner_radius": 8, "border_width": 2, "border_color": "#F9F3EE", "shadow": "elevated"},
        mask={"shape": "circle", "feather_px": 3}, blend_mode="screen",
        color_grade={"preset_id": "kodak_warm", "intensity": 0.76}, gain_db=-9.0,
        animations=[animation("camera", "opacity")],
    )
    camera.playback_rate = 2.0
    camera.preserve_pitch = False
    title = scene_clip("title", 0, 6, "text", text="Private client test",
                       style={"font_size": 12, "color": "#FDF2EA", "weight": 800},
                       animations=[animation("title", "opacity")])
    shape = scene_clip("ellipse", 0, 6, "shape", shape="ellipse", fill="#D2DCBC")
    grid = scene_clip("grid", 8, 18, "video", source=footage, trim=(2, 17), muted=False)
    grid.playback_rate = 1.5
    tracks = [
        track("captions", "title", 4, title), track("decoration", "overlay", 2, shape),
        track("grid_track", "overlay", 3, grid),
        track("overlay", "overlay", 1, camera),
        track("main", "main", 0,
              scene_clip("still", 8, 18, "image", source=still, fit="cover"),
              scene_clip("web", 0, 8, "web", view_id="viewport", source=web, fit="cover")),
    ]
    audio = []
    for index, (role, old_role) in enumerate(
        [("music", "music"), ("voice", "dialogue"), ("sfx", "effect"), ("foley", "effect")], start=1
    ):
        item = media(10 + index, "audio", f"audio/{role}.wav")
        audio.append(item)
        tracks.append(track(role, old_role, index,
                            scene_clip(role, 0, 8, "audio", source=item, trim=(3, 11), gain_db=-index,
                                       animations=[animation(role, "audio.gain")]), kind="audio"))
    facts = dict([footage, still, web, *audio])
    content = CompositionContent(
        settings={"width": 320, "height": 180, "color_grade": {"preset_id": "fuji_classic"}},
        sources=[{"snapshot_id": sid, "snapshot_digest": row["digest"]} for sid, row in facts.items()],
        scenes=[{"scene_id": "scene", "range": {"start": 0, "end": 18 * FRAME}}],
        timeline={"tracks": tracks, "transitions": [
            {"transition_id": "join", "from_clip_id": "web", "to_clip_id": "still",
             "duration": 4 * FRAME, "kind": "iris_focus"}]},
    )
    spec = compile_video_spec(content, facts, composition_id=UUID(int=900), version_id=UUID(int=901),
                              content_digest=digest(b"version"))
    # The frozen render spec carries fields newer than CompositionContent's Python schema.
    for t in spec["tracks"]:
        if t["kind"] == "audio":
            t["role"] = t["track_id"]
    by_clip(spec)["camera"]["primitives"] = {"mirror_tile": {
        "translation_px": [3, 8], "rotation_deg": 8, "scale": [1.2, 0.8], "expansion": 1.4}}
    by_clip(spec)["voice"]["source_time_curve"] = [
        {"out_frame": 0, "source_ticks": 3 * FRAME, "easing": "ease_in"},
        {"out_frame": 4, "source_ticks": 4 * FRAME},
        {"out_frame": 8, "source_ticks": 11 * FRAME},
    ]
    return content, spec, facts


def zod(spec):
    script = (
        "import {readFileSync} from 'node:fs';"
        "import {videoSpecSchema} from './packages/video-spec/src/schema.ts';"
        "videoSpecSchema.parse(JSON.parse(readFileSync(0,'utf8')));"
    )
    result = subprocess.run([ROOT / "packages/video-spec/node_modules/.bin/tsx", "-e", script], cwd=ROOT, input=json.dumps(spec),
                            text=True, capture_output=True, check=False)
    assert result.returncode == 0, result.stderr


def test_multitrack_slots_match_original_cuts_and_zod(cut):
    content, spec, facts = cut
    original = deepcopy(spec)
    original_content = content.model_dump()
    demo, slots, files = build_template(content, spec, facts)
    assert spec == original and content.model_dump() == original_content
    assert (demo, slots, files) == build_template(content, spec, dict(reversed(facts.items())))
    # The incoming still's compiled transition handle starts before the grid. They share the
    # same editorial cut, so track.order decides between them even if the handle changes.
    order = {c.clip_id: (c.range.start, t.order, c.clip_id) for t in content.timeline.tracks for c in t.clips}
    assert slots == sorted(slots, key=lambda s: (*order[s["clip_id"]], s["slot_path"]))
    assert [s["slot_number"] for s in slots] == list(range(1, len(slots) + 1))
    assert [s["code"] for s in slots] == [f"[{i:02d}]" for i in range(1, len(slots) + 1)]
    assert {s["clip_id"] for s in slots} == {"camera", "web", "title", "still", "grid"}
    assert all(s["label_zh"] and s["label_en"] and s["scene_id"] == "scene" for s in slots)
    assert all(s["kind"] in {"image", "video", "text"} for s in slots)
    assert all(s.keys() >= {"dimensions", "aspect_ratio"} for s in slots)
    raw = json.dumps([demo, slots], ensure_ascii=False)
    assert "private/" not in raw.lower() and "private " not in raw.lower()
    before, after = by_clip(original), by_clip(demo)
    assert [(t["track_id"], t["order"], t["role"]) for t in demo["tracks"]] == [
        (t["track_id"], t["order"], t["role"]) for t in original["tracks"]]
    assert {c: (v["start_frame"], v["end_frame"]) for c, v in before.items()} == {
        c: (v["start_frame"], v["end_frame"]) for c, v in after.items()}
    assert demo["transitions"] == original["transitions"] and demo["color_grade"] == original["color_grade"]
    assert after["ellipse"] == before["ellipse"]
    assert after["camera"]["object"] == {**before["camera"]["object"], "muted": True}
    for key in ["animations", "playback_rate", "preserve_pitch", "primitives"]:
        assert after["camera"][key] == before["camera"][key]
    assert after["camera"]["source"]["start_frame"] == 6 and after["camera"]["source"]["end_frame"] == 24
    assert after["title"]["object"]["style"] == before["title"]["object"]["style"]
    assert after["title"]["animations"] == before["title"]["animations"]
    assert next(s["code"] for s in slots if s["clip_id"] == "title") in after["title"]["object"]["text"]
    assert after["grid"]["object"]["muted"] is True
    assert (after["grid"]["source"]["start_frame"], after["grid"]["source"]["end_frame"]) == (2, 17)
    for role in ("voice", "music", "sfx", "foley"):
        assert after[role] == before[role]
    zod(demo)


def test_png_dimensions_and_silent_mp4_cover_actual_source_frames(cut):
    content, spec, facts = cut
    # Exercise the other time mapping on a visual clip as well, including a repeated source frame.
    camera = by_clip(spec)["camera"]
    del camera["playback_rate"]
    camera["source_time_curve"] = [
        {"out_frame": 0, "source_ticks": 6 * FRAME}, {"out_frame": 2, "source_ticks": 6 * FRAME},
        {"out_frame": 9, "source_ticks": 24 * FRAME, "easing": "ease_out"}]
    demo, slots, files = build_template(content, spec, facts)
    assert by_clip(demo)["camera"]["source_time_curve"] == camera["source_time_curve"]
    ratios = {"camera": Fraction(16, 9), "web": Fraction(1), "still": Fraction(9, 16), "grid": Fraction(16, 9)}
    backgrounds = []
    for slot in slots:
        if slot["kind"] == "text":
            continue
        png = files[slot["preview_key"]]
        assert digest(png) == slot["png_sha256"] == Path(slot["preview_key"]).stem
        with Image.open(io.BytesIO(png)) as decoded:
            decoded.load()
            assert decoded.format == "PNG"
            assert decoded.size == (slot["dimensions"]["width"], slot["dimensions"]["height"])
            assert Fraction(*decoded.size) == ratios[slot["clip_id"]]
            assert Fraction(slot["aspect_ratio"].replace(":", "/")) == Fraction(*decoded.size)
            assert len(decoded.convert("RGB").getcolors(1_000_000)) > 8
            backgrounds.append(decoded.getpixel((0, 0)))
            if slot["kind"] != "video":
                continue
            video = files[slot["media_key"]]
            assert digest(video) == slot["media_sha256"] == Path(slot["media_key"]).stem
            with av.open(io.BytesIO(video)) as container:
                assert len(container.streams.video) == 1 and len(container.streams.audio) == 0
                stream = container.streams.video[0]
                end = 24 if slot["clip_id"] == "camera" else 17
                assert stream.duration * stream.time_base >= Fraction(end, 30)
                for source_frame in (0, end - 1):
                    # A still may cover the whole source window with one held sample.
                    at = Fraction(source_frame, 30)
                    container.seek(int(at / stream.time_base), stream=stream, backward=True)
                    frame = next(container.decode(stream))
                    assert frame.pts * frame.time_base <= at
                    picture = frame.to_image().convert("RGB")
                    expected = decoded.convert("RGB").resize(picture.size)
                    assert max(ImageStat.Stat(ImageChops.difference(picture, expected)).mean) < 7
    assert all(left != right for left, right in zip(backgrounds, backgrounds[1:]))
    zod(demo)


@pytest.fixture
def licensed_mix():
    assets = ROOT / "apps/api/assets"
    music_key = "music/hook-launch-22s.mp3"
    music_id = str(UUID(int=1001))
    music = media(21, "audio", music_key, data=(assets / music_key).read_bytes(),
                  meta={"music": {"music_id": music_id}})
    music[1]["music_row"] = {"id": music_id, "file_path": music_key, "scope": "platform",
                             "status": "curated", "is_public": True, "digest": music[1]["digest"]}
    sound = build_sound_spec("impact", seed=714)
    wav = digest(b"frozen sound-engine wav")
    effect = media(22, "audio", f"source-snapshots/{wav}.wav", data=b"frozen sound-engine wav", meta={"origin": {
        **sound, "schema_version": 1, "kind": "sound_recipe", "spec_sha256": sound_spec_digest(sound),
        "wav_digest": wav,
    }})
    foley_manifest = json.loads((assets / "sfx/manifest.json").read_text())
    recording = next(item for item in foley_manifest if item["slug"] == "foley_switch")
    foley_key = f"sfx/{recording['slug']}.wav"
    foley = media(23, "audio", foley_key, data=(assets / "sfx" / recording["file"]).read_bytes(),
                  meta={"origin": {"kind": "library_sfx", "slug": recording["slug"]}})
    foley[1]["sfx_row"] = {"slug": recording["slug"], "scope": "platform", "status": "curated",
                           "license": recording["license"], "attribution": recording["attribution"],
                           "key": foley_key, "digest": foley[1]["digest"]}
    candidate = StockCandidate(
        provider="wikimedia", provider_id="234", kind="image", title="Mountain pass", author="Camera credit",
        source_url="https://commons.wikimedia.org/wiki/File:Mountain_pass.jpg",
        media_url="https://upload.wikimedia.org/wikipedia/commons/1/12/Mountain_pass.jpg",
        license="CC0", license_url="https://creativecommons.org/publicdomain/zero/1.0/",
    )
    stock_digest = digest(b"frozen stock")
    stock = media(24, "image", f"source-snapshots/{stock_digest}.jpg", data=b"frozen stock")
    origin = {**asdict(candidate), "kind": "stock_media", "media_kind": "image", "sha256": stock_digest,
              "attribution": candidate.attribution, "candidate_set_id": str(UUID(int=1002)), "member_index": 0}
    stock[1].update(meta={"origin": origin}, asset_id=UUID(int=700), asset_origin=dict(origin),
                    asset_digest=stock_digest)
    facts = dict([music, effect, foley, stock])
    tracks = [
        track("picture", "main", 0, scene_clip("broll", 0, 8, "image", source=stock)),
        *[track(name, role, i, scene_clip(name, 0, 8, "audio", source=src, trim=(0, 8)), kind="audio")
          for i, (name, role, src) in enumerate([("music", "music", music), ("sfx", "effect", effect),
                                                ("foley", "effect", foley)])],
    ]
    content = CompositionContent(
        settings={"width": 320, "height": 180},
        sources=[{"snapshot_id": sid, "snapshot_digest": row["digest"]} for sid, row in facts.items()],
        timeline={"tracks": tracks},
    )
    return (compile_video_spec(content, facts, composition_id=UUID(int=900), version_id=UUID(int=901),
                               content_digest=digest(b"mix")), facts, candidate)


@pytest.mark.parametrize(("license_name", "deed"), [
    ("CC0", "publicdomain/zero/1.0"), ("Public Domain", "publicdomain/mark/1.0"),
    ("CC-BY 4.0", "licenses/by/4.0"),
])
def test_public_mix_has_verified_catalog_audio_and_attributed_stock(licensed_mix, license_name, deed):
    spec, facts, candidate = licensed_mix
    candidate = replace(candidate, license=license_name, license_url=f"https://creativecommons.org/{deed}/")
    stock = facts[UUID(int=24)]
    stock["meta"]["origin"].update(license=license_name, license_url=candidate.license_url,
                                  attribution=candidate.attribution)
    stock["asset_origin"] = dict(stock["meta"]["origin"])
    issues, credits = audit_template(spec, [], {}, facts)
    assert issues == []
    assert candidate.attribution in json.dumps(credits, ensure_ascii=False)


@pytest.mark.parametrize("slug", ["operator_imported_foley", "foley_switch"])
def test_library_license_cannot_grant_non_bundled_recording(licensed_mix, slug):
    spec, facts, _ = licensed_mix
    fact = facts[UUID(int=23)]
    sha = digest(b"operator-imported audio claiming CC0")
    key = f"sfx/{slug}.wav"
    fact.update(storage_key=key, digest=sha, meta={"origin": {"kind": "library_sfx", "slug": slug}})
    fact["sfx_row"].update(slug=slug, key=key, digest=sha)
    clip = next(t["clips"][0] for t in spec["tracks"] if t["track_id"] == "foley")
    clip["source"].update(url=key, digest=sha)
    issues, _ = audit_template(spec, [], {}, facts)
    assert [(i["clip_id"], i["category"]) for i in issues] == [("foley", "unverified_license")]


def test_private_voice_and_unverified_source_block_individually(licensed_mix):
    spec, facts, _ = licensed_mix
    voice = media(25, "audio", "private/my-voice.wav")
    voice[1]["asset_id"] = UUID(int=701)
    facts[voice[0]] = voice[1]
    t = deepcopy(next(item for item in spec["tracks"] if item["track_id"] == "sfx"))
    t.update(track_id="narration", role="voice")
    c = t["clips"][0]
    c.update(clip_id="voiceover", source={**c["source"], "url": voice[1]["storage_key"], "digest": voice[1]["digest"]})
    spec["tracks"].append(t)
    facts[UUID(int=24)]["meta"]["origin"]["license_url"] = "https://example.org/claimed-cc0"
    issues, _ = audit_template(spec, [], {}, facts)
    assert {i["clip_id"] for i in issues} == {"voiceover", "broll"}
    for issue in issues:
        assert issue["category"] and issue["reason"]
        assert str(issue["asset_id"]) == str(UUID(int=701 if issue["clip_id"] == "voiceover" else 700))


@pytest.mark.parametrize(("sid", "tamper", "expected"), [
    (21, "music_row", "music"), (22, "wav_digest", "sfx"), (23, "digest", "foley"),
])
def test_path_and_origin_labels_alone_never_grant_public_rights(licensed_mix, sid, tamper, expected):
    spec, facts, _ = licensed_mix
    row = facts[UUID(int=sid)]
    if tamper == "music_row":
        del row["music_row"]
    elif tamper == "wav_digest":
        row["meta"]["origin"]["wav_digest"] = "0" * 64
    else:
        row["digest"] = "0" * 64
        by_clip(spec)[expected]["source"]["digest"] = row["digest"]
    issues, _ = audit_template(spec, [], {}, facts)
    assert {issue["clip_id"] for issue in issues} == {expected}


def test_pinned_animated_text_preserves_word_targets_and_timing():
    copy = "Private co-op\nRevenue 👩‍💻"
    targets = derive_text_parts(copy, "word")
    anim = {**animation("title", "opacity"),
            "text_part": {"kind": "word", "part_ids": [p.part_id for p in targets], "stagger": FRAME}}
    clip = scene_clip("title", 0, 18, "text", text=copy, style={"font_size": 24, "color": "#FFFEEE"},
                      animations=[anim])
    content = CompositionContent(settings={"width": 320, "height": 180},
                                 timeline={"tracks": [track("type", "main", 0, clip)]})
    frozen = compile_video_spec(content, {}, composition_id=UUID(int=91), version_id=UUID(int=92),
                                content_digest=digest(b"words"))
    demo, slots, files = build_template(content, frozen, {})
    obj = by_clip(demo)["title"]["object"]
    parts = {part["part_id"] for part in obj["parts"] if part["kind"] == "word"}
    old_anims, new_anims = by_clip(frozen)["title"]["animations"], by_clip(demo)["title"]["animations"]
    assert len(parts) == len(targets)
    assert [a["keyframes"] for a in new_anims] == [a["keyframes"] for a in old_anims]
    assert {a["target_text_part_id"] for a in new_anims} == parts
    assert "\n" in obj["text"] and "Private" not in json.dumps(demo)
    assert audit_template(demo, slots, files, {})[0] == []
    zod(demo)
    # Private numerals (e.g. a client telephone number) can pass a digits-only syntax check.
    # Keep the same word/grapheme topology, altering just the digits in the redacted object.
    obj["text"] = obj["text"].translate(str.maketrans("0123456789", "9876543210"))
    for part in obj["parts"]:
        part["text"] = part["text"].translate(str.maketrans("0123456789", "9876543210"))
    issues, _ = audit_template(demo, slots, files, {})
    assert any(i["category"] == "private_text" and i["slot_code"] == "[01]" for i in issues)


def test_derived_captions_share_one_number_and_auditable_source_clip(cut):
    content, frozen, facts = cut
    caption = by_clip(frozen)["title"]
    # The compiler expands a source caption into render clips with :cue:<index> IDs.
    frozen["tracks"] = [t for t in frozen["tracks"] if t["track_id"] == "captions"]
    frozen.pop("transitions")
    frozen["tracks"][0]["clips"] = [
        {**deepcopy(caption), "clip_id": f"title:cue:{i}", "start_frame": i * 3, "end_frame": (i + 1) * 3}
        for i in range(2)
    ]
    demo, slots, files = build_template(content, frozen, facts)
    assert [(s["clip_id"], s["code"]) for s in slots] == [("title", "[01]")]
    assert [c["object"]["text"] for c in demo["tracks"][0]["clips"]] == ["[01]", "[01]"]
    assert audit_template(demo, slots, files, facts)[0] == []


def test_program_gate_requires_reviewed_module_and_non_content_parameters(licensed_mix):
    spec, facts, _ = licensed_mix
    program = {"scene_id": "scene", "module": "canvas2d", "params": {"color": "#728A7F", "period_frames": 12}}
    spec["scene_programs"] = [program]
    assert audit_template(spec, [], {}, facts)[0] == []
    program["params"]["label"] = "Private client address"
    issues, _ = audit_template(spec, [], {}, facts)
    assert any(i["clip_id"] == "broll" and i["category"] == "unverified_program" for i in issues)


def test_fractional_layout_from_portrait_title_has_exact_ratio(cut):
    content, spec, facts = cut
    title = by_clip(spec)["title"]
    title["object"]["layout"].update(width=1080 * 0.84, height=576.0)
    _, slots, _ = build_template(content, spec, facts)
    slot = next(s for s in slots if s["clip_id"] == "title")
    assert slot["aspect_ratio"] == "63:40"
    assert Fraction(slot["dimensions"]["width"], slot["dimensions"]["height"]) == Fraction(63, 40)


def test_authored_template_pins_source_and_checks_every_program_image(licensed_mix):
    spec, facts, _ = licensed_mix
    image_id = UUID(int=24)
    fact = facts[image_id]
    source = "export function render({root,frame}) { root.style.opacity = frame % 2; }"
    program = {"scene_id":"scene", "module":"authored-html", "sha256":digest(source.encode()),
               "params":{"source":source, "asset_ids":[str(image_id)]}}
    spec["scene_programs"] = [program]
    spec["program_assets"] = {str(image_id):{"url":fact["storage_key"], "digest":fact["digest"]}}
    assert audit_template(spec, [], {}, facts)[0] == []
    program["params"]["source"] += " "
    assert any(issue["category"] == "unverified_program" for issue in audit_template(spec, [], {}, facts)[0])
    spec["program_assets"][str(image_id)]["digest"] = "f" * 64
    assert any(issue["category"] == "unverified_license" for issue in audit_template(spec, [], {}, facts)[0])
