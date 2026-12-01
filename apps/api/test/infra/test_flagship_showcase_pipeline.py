"""Publication exercises the real template audit, immutable Skill store and local object store."""

import asyncio
import hashlib
import json
import subprocess
import sys
from pathlib import Path
from uuid import UUID

import pytest
from fastapi import HTTPException
from PIL import Image
from sqlalchemy import func, select

from app.catalog.showcase import (
    CATEGORY_FOR_SECTION,
    DEFAULT_SHOWCASE_DEMOS,
    SHOWCASE_PRESENTATION,
    ensure_showcase_demos,
)
from app.config import settings
from app.models.tables import ShowcaseDemo, SkillVersion, User
from app.providers import storage
from app.skills.templatize import load_composition_template, run_templatize
from scripts import produce_flagship_showcase as pipeline
from scripts.templatize_composition import write_bundle
from test.infra.test_templatize_composition_storage import _seed_version
from test.support.db_helpers import _user

pytestmark = pytest.mark.infra


def test_five_flagship_presentations_keep_historical_rows():
    assert len(DEFAULT_SHOWCASE_DEMOS) == 12
    assert not ({r["slug"] for r in DEFAULT_SHOWCASE_DEMOS} & pipeline.FLAGSHIP_ROWS.keys())
    assert {row[0] for row in pipeline.FLAGSHIP_ROWS.values()} == {
        "motion-design",
        "split-match",
        "everyday",
        "visual-talks",
        "product-launch",
    }
    assert {CATEGORY_FOR_SECTION[row[0]] for row in pipeline.FLAGSHIP_ROWS.values()} == {
        "vlog",
        "visual-craft",
        "product-promo",
        "explainers",
    }
    for slug, (
        section,
        aspect,
        title,
        title_zh,
        prompt,
        prompt_zh,
    ) in pipeline.FLAGSHIP_ROWS.items():
        tag, tag_zh, technique, technique_zh = SHOWCASE_PRESENTATION[slug]
        assert all((section, title, prompt, tag, technique))
        assert all(
            any("\u4e00" <= c <= "\u9fff" for c in field)
            for field in (title_zh, prompt_zh, tag_zh, technique_zh)
        )
        assert aspect in {"9:16", "16:9"}


def test_cc0_bell_stays_inside_its_decoded_template_source():
    # The catalog rounds this recording to 1.300 s. Its actual stream ends
    # just before frame 39, which matters when the public asset is rehydrated.
    record = (pipeline.API / "assets/sfx/small_bell.wav").read_bytes()
    ticks = pipeline._audio_edit_ticks(record, 117_000)
    assert ticks == 116_963
    assert pipeline._source_frame_count({"duration_ticks": ticks}) == 38


@pytest.fixture
def local_store(tmp_path, monkeypatch):
    root = tmp_path / "objects"
    monkeypatch.setattr(settings, "s3_endpoint_url", f"local://{root}")
    monkeypatch.setattr(settings, "s3_public_url", "http://localhost:9")
    return root


@pytest.mark.asyncio
async def test_audit_fails_for_retained_private_voice(database, local_store):
    owner, version_id, _ = await _seed_version(database, voice=True)
    async with database() as db:
        with pytest.raises(HTTPException) as failure:
            await run_templatize(
                db,
                owner_id=owner.id,
                composition_version_id=version_id,
                publish_ready_check=True,
                save=True,
                resolve_asset_urls=False,
            )
    assert failure.value.status_code == 422
    assert {i["category"] for i in failure.value.detail["blocking_issues"]} == {"private_upload"}
    assert not (local_store / "template-media").exists()


@pytest.mark.asyncio
async def test_dry_run_then_atomic_idempotent_publication(
    database, local_store, tmp_path, monkeypatch
):
    owner, version_id, _ = await _seed_version(database)
    async with database() as db:
        result, files = await run_templatize(
            db,
            owner_id=owner.id,
            composition_version_id=version_id,
            publish_ready_check=True,
            save=True,
            resolve_asset_urls=False,
        )
        assert result["public_eligible"] is True and result["blocking_issues"] == []
        assert result["slots"][0]["kind"] == "video"
        assert result["demo_video_spec"]["tracks"][0]["clips"][0]["object"]["muted"] is True
        await ensure_showcase_demos(db)
    source = Path(__file__).parents[1] / "fixtures/video_project/media/pricing-talk-source.mp4"
    root = tmp_path / "releases"
    for slug in pipeline.FLAGSHIP_ROWS:
        directory = root / slug
        bundle = directory / "template-bundle"
        bundle.mkdir(parents=True)
        write_bundle(bundle, result, files)
        (directory / "flagship.mp4").write_bytes(source.read_bytes())
        Image.open(next((bundle / "assets").glob("*.png"))).save(directory / "poster.webp")
        (directory / "specifications.json").write_text(
            json.dumps(
                {
                    "slug": slug,
                    "flagship": {"sha256": hashlib.sha256(source.read_bytes()).hexdigest()},
                    "poster_sha256": hashlib.sha256(
                        (directory / "poster.webp").read_bytes()
                    ).hexdigest(),
                }
            )
        )
        draft = pipeline._release_draft(slug, result["blueprint"], result["demo_video_spec"])
        (directory / "template-audit.json").write_text(
            json.dumps(
                {
                    "slug": slug,
                    "public_eligible": True,
                    "blocking_issues": [],
                    "source_hash": draft.source_hash,
                    "composition_version_id": str(version_id),
                }
            )
        )
    curator_id = await _user(database)
    async with database() as db:
        email = (await db.get(User, curator_id)).email
    # Both destination addresses deliberately fail. Dry-run must use local files only.
    monkeypatch.setenv("DATABASE_URL", "postgresql+asyncpg://localhost:9/no-target")
    monkeypatch.setenv("S3_ENDPOINT_URL", "http://localhost:9")
    cli = subprocess.run(
        [
            sys.executable,
            pipeline.__file__,
            "--publish",
            "--dry-run",
            "--bundle-dir",
            str(root),
            "--curator-email",
            email,
        ],
        capture_output=True,
        text=True,
        check=True,
    )
    assert '"dry_run"' in cli.stdout and "true" in cli.stdout
    plan = await pipeline.publish_flagships(root, email, dry_run=True)
    repeat_plan = await pipeline.publish_flagships(root, email, dry_run=True)
    assert plan == repeat_plan and plan["objects_uploaded"] == 0 and len(plan["films"]) == 5

    # A stale manifest in the last package must be rejected before writes for the first.
    last = next(reversed(pipeline.FLAGSHIP_ROWS))
    asset = root / last / "template-bundle" / result["assets"][0]["path"]
    original = asset.read_bytes()
    asset.write_bytes(b"invalid")
    with pytest.raises(ValueError, match="corrupted template asset"):
        await pipeline.publish_flagships(root, email, session_factory=database)
    assert not (local_store / "showcase").exists()
    asset.write_bytes(original)

    for name in ("flagship.mp4", "poster.webp"):
        media = root / last / name
        original = media.read_bytes()
        media.write_bytes(original + b"stale export")
        with pytest.raises(ValueError, match="differs from the inspected media specifications"):
            await pipeline.publish_flagships(root, email, session_factory=database)
        assert not (local_store / "showcase").exists()
        media.write_bytes(original)

    first, replay = await asyncio.gather(
        *(pipeline.publish_flagships(root, email, session_factory=database) for _ in range(2))
    )
    assert sorted((first["objects_uploaded"], replay["objects_uploaded"])) == [0, 10]
    assert first["films"].keys() == replay["films"].keys() == pipeline.FLAGSHIP_ROWS.keys()
    async with database() as db:
        assert await db.scalar(select(func.count()).select_from(ShowcaseDemo)) == 17
        assert (
            await db.scalar(
                select(func.count())
                .select_from(SkillVersion)
                .where(SkillVersion.owner_id == curator_id)
            )
            == 5
        )
        for slug, film in first["films"].items():
            previous = replay["films"][slug]
            assert film["skill_version_id"] == previous["skill_version_id"]
            assert film["showcase_id"] == previous["showcase_id"]
            version = await db.get(SkillVersion, UUID(film["skill_version_id"]))
            assert version.version == 1 and version.capability_report["supported"] == [
                "composition_template_v1"
            ]
            package, _ = load_composition_template(version)
            assert package["public_eligible"] and package["slots"] == result["slots"]
            row = await db.get(ShowcaseDemo, UUID(film["showcase_id"]))
            assert row.template_reference == {
                "kind": "external",
                "skill_version_id": str(version.id),
            }
            assert (
                row.featured is False
                and row.published
                and row.style_tag_zh == SHOWCASE_PRESENTATION[slug][1]
            )
            assert row.video_url == storage.public_url(film["flagship.mp4"])
            assert row.poster_url == storage.public_url(film["poster.webp"])
            assert (
                hashlib.sha256(await storage.read(film["flagship.mp4"])).hexdigest()
                in row.video_url
            )


@pytest.fixture
def native_composition_inputs(monkeypatch):
    """In-memory authoring facts and half-second grid, without media bytes or render claims."""
    from uuid import NAMESPACE_URL, uuid5

    from app.editing.timing import SOURCE_TIMEBASE

    def fact(key, kind):
        digest = hashlib.sha256(("model-fixture:" + key).encode()).hexdigest()
        return {
            "snapshot_id": uuid5(NAMESPACE_URL, key),
            "digest": digest,
            "kind": kind,
            "width": 1920,
            "height": 1080,
            "storage_key": f"fixture/{key}",
            "duration_ticks": 180 * SOURCE_TIMEBASE if kind != "image" else None,
        }

    media = {key: fact(key, pin[2]) for key, pin in pipeline._FLAGSHIP_STOCK.items()}
    media["product_detail"]["record_label"] = "Archive recording"
    media["talk"].update(
        film_title="What moves", film_note="A shifting field", film_conclusion="Watch it change"
    )
    media["product_hero"].update(
        film_title="Vinyl playback.", film_feature="The stylus in motion", film_figure="45 RPM"
    )
    audio = (
        *pipeline.MUSIC_NAMES,
        *(f"foley_{key}" for key in pipeline.FOLEY_NAMES),
        "swoosh_cut",
        "velvet_pass",
        "deep_hit",
    )
    sounds = {key: fact(key, "audio") for key in audio}
    for key in sounds.keys() - set(pipeline.MUSIC_NAMES):
        sounds[key]["duration_ticks"] = SOURCE_TIMEBASE // 2
    monkeypatch.setattr(pipeline, "_showcase_beats", lambda _: range(0, 180 * 30, 15))
    return media, sounds


@pytest.mark.parametrize(
    ("slug", "width", "height", "seconds", "slot_counts", "music"),
    [
        ("visual-craft-motion-showreel", 1920, 1080, 18, (3, 0, 3), "promo-hybrid-anthem"),
        ("visual-craft-split-match", 1920, 1080, 15, (3, 0, 2), "promo-keynote-percussion"),
        ("vlog-cafe-split", 1080, 1920, 15, (3, 2, 4), "promo-editorial-truth"),
        ("explainers-visual-talk", 1080, 1920, 15, (1, 1, 3), "promo-editorial-truth"),
        ("product-promo-flagship-launch", 1920, 1080, 15, (1, 2, 4), "hook-launch-22s"),
    ],
)
def test_native_flagship_score(
    slug, width, height, seconds, slot_counts, music, native_composition_inputs
):
    from collections import Counter
    from uuid import uuid4

    from app.editing.video_spec import compile_video_spec
    from app.skills.templatize import _scene_program_allowed, _slot_paths

    media, sounds = native_composition_inputs
    content = pipeline.build_flagship_content(slug, media, sounds)
    facts = {f["snapshot_id"]: f for f in (*media.values(), *sounds.values())}
    spec = compile_video_spec(
        content, facts, composition_id=uuid4(), version_id=uuid4(), content_digest="1" * 64
    )
    assert (
        spec["width"],
        spec["height"],
        spec["duration_frames"],
        spec["fps"],
        spec["sample_rate"],
    ) == (
        width,
        height,
        seconds * 30,
        {"num": 30, "den": 1},
        48000,
    )
    tracks = spec["tracks"]
    clips = [c for t in tracks for c in t["clips"]]
    assert {c["object"]["kind"] for c in clips} <= {"video", "image", "text", "shape", "audio"}
    assert {"music", "sfx", "foley"} <= {t["role"] for t in tracks if t["clips"]}
    assert [c["source"]["digest"] for t in tracks if t["role"] == "music" for c in t["clips"]] == [
        sounds[music]["digest"]
    ]
    # Match templatize's ordering keys to identify the first actual replaceable clip.
    slots = sorted(
        (c["start_frame"], t["order"], c["clip_id"], path, kind)
        for t in tracks
        for c in t["clips"]
        for path, kind in _slot_paths(c)
    )
    counts = Counter(slot[-1] for slot in slots)
    assert tuple(counts[k] for k in ("video", "image", "text")) == slot_counts
    speaker = slots[0][2] if slug == "explainers-visual-talk" else None
    if speaker:
        assert slots[0][-1] == "video"
    for track in content.timeline.tracks:
        for clip in track.clips:
            if clip.object.kind == "video":
                assert "muted" in clip.object.model_fields_set
                assert clip.object.muted is (clip.clip_id != speaker)
                assert clip.audio_override is None
                if clip.clip_id == speaker:
                    assert track.role == "main"
                    assert clip.source.snapshot_digest == media["talk"]["digest"]
    by_kind = {c["object"]["kind"] for c in clips if c.get("source_time_curve")}
    masks = {c["primitives"]["mask"]["kind"] for c in clips if "mask" in c.get("primitives", {})}
    if slug == "visual-craft-motion-showreel":
        assert {p["module"] for p in spec["scene_programs"]} == {"webgl", "grid"}
        assert all(_scene_program_allowed(p) for p in spec["scene_programs"])
        assert {"inset_pill", "diagonal_wipe"} <= masks
        assert any(
            c.get("primitives", {}).get("motion_blur", {}).get("kind") == "directional"
            for c in clips
        )
        assert any("typography" in c.get("primitives", {}) for c in clips)
    elif slug == "visual-craft-split-match":
        assert "video" in by_kind and {"iris_circle", "stepped_blinds"} <= masks
        # The pictures are explicitly silent. The sound-engine sweep is the
        # audible curve that makes the filled runtime compile a four-bus M4A.
        accelerated = [
            c
            for t in tracks
            if t["role"] == "sfx"
            for c in t["clips"]
            if c["object"]["kind"] == "audio" and c.get("source_time_curve")
        ]
        assert len(accelerated) == 1
        sweep = accelerated[0]
        assert sweep["source"]["digest"] == sounds["velvet_pass"]["digest"]
        assert sweep["object"]["gain_db"] > -40 and sweep["preserve_pitch"] is False
        assert not sweep.get("audio_override")
        curve = sweep["source_time_curve"]
        frames = sweep["end_frame"] - sweep["start_frame"]
        assert curve[0]["out_frame"] == 0 and curve[-1]["out_frame"] == frames
        first, last = curve[0]["source_ticks"], curve[-1]["source_ticks"]
        assert first < last and any(
            (p["source_ticks"] - first) * frames != p["out_frame"] * (last - first)
            for p in curve[1:-1]
        )
        assert any("mirror_tile" in c.get("primitives", {}) for c in clips)
        pictures = [c for c in clips if c["object"]["kind"] == "video"]
        assert all(
            c["object"]["color_grade"]["preset_id"] == "cinema_teal_orange" for c in pictures
        )
        assert all(
            c["object"]["layout"] == {"x": 0, "y": 0, "width": 1920, "height": 1080}
            for c in pictures
        )
        iris = next(
            c["primitives"]["mask"]
            for c in pictures
            if c.get("primitives", {}).get("mask", {}).get("kind") == "iris_circle"
        )
        assert iris["center"] == [0.5, 0.5]
    elif slug == "vlog-cafe-split":
        assert "video" in by_kind
        assert {"kodak_warm", "fuji_classic"} <= {
            (c["object"].get("color_grade") or {}).get("preset_id") for c in clips
        }
        assert any(a.get("target_text_part_id") for c in clips for a in c["animations"])
    elif slug == "explainers-visual-talk":
        assert any(
            a["property"] == "text.color" and a.get("target_text_part_id")
            for c in clips
            for a in c["animations"]
        )
    else:
        assert spec["style"]["preset_id"] == "institutional_dark" and "diagonal_wipe" in masks
        assert any(t["kind"] == "crossfade" for t in spec["transitions"])


@pytest.mark.parametrize(
    "replacement",
    [
        "Shift",
        "Look closer",
        "Therapy dogs bring patients and hospital staff a little more joy each day.",
    ],
)
def test_talk_refill_keeps_word_windows_and_unique_highlights(
    native_composition_inputs, replacement
):
    from types import SimpleNamespace
    from uuid import uuid4

    from app.editing.animation import derive_text_parts
    from app.editing.schemas import CompositionContent
    from app.editing.validators import validate_content
    from app.editing.video_spec import compile_video_spec
    from app.skills.slot_fill import _composition_content
    from app.skills.templatize import build_template, edit_timing

    media, sounds = native_composition_inputs
    media["talk"].update(pipeline._FLAGSHIP_EDITORIAL["talk"])
    talk = pipeline.build_flagship_content("explainers-visual-talk", media, sounds)
    titles = CompositionContent(
        settings=talk.settings,
        timeline={"tracks": [t for t in talk.timeline.tracks if t.role == "title"]},
    )
    source_spec = compile_video_spec(
        titles, {}, composition_id=uuid4(), version_id=uuid4(), content_digest="0" * 64
    )
    demo, slots, _ = build_template(titles, source_spec, {})
    timing = edit_timing(SimpleNamespace(**titles.model_dump(mode="json")))
    filled = _composition_content(
        {"slots": slots, "edit_timing": timing},
        demo,
        {slot["code"]: replacement for slot in slots},
        {},
    )
    # Independent per-word opacity or colour animations used to collide here
    # when several of the source words mapped to a single replacement word.
    validate_content(filled, {})
    filled_spec = compile_video_spec(
        filled, {}, composition_id=uuid4(), version_id=uuid4(), content_digest="1" * 64
    )
    original = {c["clip_id"]: c for t in demo["tracks"] for c in t["clips"]}
    clips = [c for t in filled_spec["tracks"] for c in t["clips"]]
    assert len(clips) == 3
    for clip in clips:
        old = original[clip["clip_id"]]["primitives"]["typography"]["word_windows"]
        new = clip["primitives"]["typography"]["word_windows"]
        assert len(new) == len(derive_text_parts(replacement, "word"))
        assert (new[0]["start_s"], new[-1]["end_s"]) == (old[0]["start_s"], old[-1]["end_s"])
        highlights = [
            a["target_text_part_id"] for a in clip["animations"] if a["property"] == "text.color"
        ]
        assert len(highlights) == len(set(highlights)) > 0


@pytest.mark.asyncio
async def test_template_reexport_replaces_whole_directory_after_success(
    database, local_store, tmp_path, monkeypatch
):
    """Use the real rights gate and package encoder; the HTTP render response is a test fixture."""
    import httpx

    owner, version_id, _ = await _seed_version(database)
    directory = tmp_path / "film"
    bundle = directory / "template-bundle"
    (bundle / "assets").mkdir(parents=True)
    obsolete = bundle / "assets/stale.png"
    obsolete.write_bytes(b"previous build")
    (directory / "template-audit.json").write_text("previous audit")
    # Simulate process death after moving aside the previous complete package.
    bundle.rename(directory / ".previous-template-bundle")
    fixture = Path(__file__).parents[1] / "fixtures/video_project/media/pricing-talk-source.mp4"
    status = 503

    def render(request):
        assert request.url.path == "/render-mp4" and json.loads(request.content)["engine"] == "html"
        return httpx.Response(
            status, content=fixture.read_bytes() if status == 200 else b"render unavailable"
        )

    real_client = httpx.AsyncClient
    monkeypatch.setattr(
        httpx, "AsyncClient", lambda **kw: real_client(transport=httpx.MockTransport(render), **kw)
    )
    async with database() as db:
        kwargs = dict(
            owner_id=owner.id,
            version_id=version_id,
            slug="visual-craft-motion-showreel",
            output_dir=directory,
            render_url="http://render.test/render",
        )
        with pytest.raises(ValueError, match="template render 503"):
            await pipeline.export_flagship_template(db, **kwargs)
        assert obsolete.read_bytes() == b"previous build"
        assert (directory / "template-audit.json").read_text() == "previous audit"
        status = 200
        result = await pipeline.export_flagship_template(db, **kwargs)
    assert result["public_eligible"] and not result["blocking_issues"]
    assert not obsolete.exists()
    assert (bundle / "demo.mp4").read_bytes() == fixture.read_bytes()
    assert {str(p.relative_to(bundle)) for p in (bundle / "assets").iterdir()} == {
        asset["path"] for asset in result["assets"]
    }
    assert not (directory / ".previous-template-bundle").exists()
    assert not list(directory.glob(".template-export-*"))
    # Simulate the other interruption boundary: new directory visible, old gate
    # still visible at the root. Even another failed render must finish that swap.
    audited = (directory / "template-audit.json").read_bytes()
    (directory / ".previous-template-bundle").mkdir()
    (bundle / ".pending-audit.json").write_bytes(audited)
    (directory / "template-audit.json").write_text("outdated gate")
    status = 503
    async with database() as db:
        with pytest.raises(ValueError, match="template render 503"):
            await pipeline.export_flagship_template(db, **kwargs)
    assert (directory / "template-audit.json").read_bytes() == audited
    assert not (directory / ".previous-template-bundle").exists()
    assert not (bundle / ".pending-audit.json").exists()
