"""Editing splits and authoring — unit contracts."""
from __future__ import annotations

import json
from copy import deepcopy
from hashlib import sha256
from types import SimpleNamespace
from uuid import uuid4

import pytest

from app.editing.revisions import fixed_visual_ops
from app.skills.package_session import SkillPackageSession
from test.support.revision_fixtures import (
    VIDEO_ID,
    revision_content,
    snapshot_facts,
)

pytestmark = pytest.mark.unit


def test_native_create_and_high_level_revision_wires_stay_closed():
    from app.chat.editor import ConfigureTimelineArgs

    assert ConfigureTimelineArgs.model_json_schema()["additionalProperties"] is False


def test_text_tool_schemas_request_actual_line_breaks():
    from app.chat.editor import EditTextArgs, InsertTextArgs

    for model in (InsertTextArgs, EditTextArgs):
        schema = model.model_json_schema()
        assert r"\\n" not in json.dumps(schema)
        assert "actual line breaks" in schema["properties"]["text"]["description"]
        assert "Tracking in em (range -0.2 to 0.5" in schema["properties"]["letter_spacing"]["description"]


def test_animation_schema_names_full_properties_and_linear_gain_units():
    from app.chat.editor import AnimateObjectArgs

    fields = AnimateObjectArgs.model_json_schema()["properties"]
    target = fields["property"]["description"]
    for name in ("transform.position", "transform.scale", "transform.rotation",
                 "transform.rotate_x", "transform.rotate_y", "opacity", "audio.gain"):
        assert name in target
    assert "linear amplitude multiplier" in target and "[0, 4]" in target and "NOT dB" in target
    values = fields["keyframes"]["description"]
    assert "audio.gain" in values and "0.25" in values and "-12 dB" in values
    assert "edit_audio_clip(gain_db=" in values


@pytest.mark.asyncio
async def test_settled_skill_text_receipts_restore_only_same_owner_version_and_digest(tmp_path):
    from app.models.schemas import BuiltInSkillReference
    from app.skills.package_reader import SkillPackageReader

    skill = BuiltInSkillReference(kind="builtin", skill_id="promo-video", version="1.0.0")
    owner = uuid4()
    source_package = SkillPackageSession(SkillPackageReader(root=tmp_path))
    paths = [
        "references/sequences/product-evidence.md",
        "references/shots/opening/brand-emergence.md",
        "references/shots/camera/evidence-push.md",
        "references/shots/outro/next-step-lockup.md",
    ]
    for path in paths:
        file = tmp_path / path
        file.parent.mkdir(parents=True, exist_ok=True)
        file.write_text(f"# {path}")
    reads = []
    for path in paths:
        source = await source_package.reader.read_text(path)
        reads.append({
            "path": path,
            "digest": source.digest,
            "kind": "reference",
            "offset": 0,
            "truncated": False,
        })
    package = SkillPackageSession(SkillPackageReader(root=tmp_path))
    receipt = {
        "package_identity": package.receipt_identity(skill),
        "skill_reference": skill.model_dump(mode="json"),
        "owner_id": str(owner),
        "reads": reads,
        "preview_checks": [{"shot_id": "evidence-push", "available": True}],
        "media_files": 1,
    }
    assert await package.restore_text_reads(receipt, skill=skill, owner_id=owner) == 4
    assert {(item["path"], item["digest"]) for item in package.reads} == {
        (item["path"], item["digest"]) for item in reads
    }
    assert package.provenance["preview_checks"] == []
    assert package.media_files == 0 and not package._media_cache

    changed_version = skill.model_copy(update={"version": "2.0.0"})
    other = SkillPackageSession(SkillPackageReader(root=tmp_path))
    assert await other.restore_text_reads(receipt, skill=changed_version, owner_id=owner) == 0
    foreign = SkillPackageSession(SkillPackageReader(root=tmp_path))
    assert await foreign.restore_text_reads(receipt, skill=skill, owner_id=uuid4()) == 0

    changed_reads = deepcopy(reads)
    changed_reads[2]["digest"] = "f" * 64
    stale = SkillPackageSession(SkillPackageReader(root=tmp_path))
    assert await stale.restore_text_reads(
        {**receipt, "reads": changed_reads}, skill=skill, owner_id=owner
    ) == 3
    assert changed_reads[2]["digest"] not in {item["digest"] for item in stale.reads}


def test_video_overlay_checks_the_source_window_and_aspect_before_adding_any_ops():
    content = revision_content()
    fact = snapshot_facts(uuid4())[VIDEO_ID]
    args = dict(source_id=VIDEO_ID, identity=uuid4().hex, scene_id="proof", start=360000,
                end=540000, position="bottom_right", width_ratio=0.28, margin_px=48)
    with pytest.raises(ValueError, match="real duration"):
        fixed_visual_ops(content, {**fact, "duration_ticks": 90000}, **args)
    with pytest.raises(ValueError, match="aspect"):
        fixed_visual_ops(content, fact, **{**args, "width_ratio": 0.95})
    assert content == revision_content()




def test_editor_does_not_silently_rebind_an_old_or_inaccessible_output():
    from app.agents.tool_loop import ContextSnapshot
    from app.chat.intent import intent_router
    from app.chat.prompts import assemble_video_round

    base = {"composition_id": str(uuid4()), "composition_version_id": str(uuid4()), "content_digest": "a"*64}
    work = {"kind": "composition", "base_ref": base, "composition_id": base["composition_id"],
            "version_id": base["composition_version_id"]}
    for hint in [{"unavailable": True}, {"composition_id": str(uuid4())},
                 {"composition_id": base["composition_id"], "version_id": str(uuid4())}]:
        assembly = assemble_video_round({"snapshot": ContextSnapshot("saved", resources=(("work", work),)),
                                         "tools": intent_router.tools, "mode": "plan", "target_hint": hint})
        assert assembly.caller_state["video_target"] is None


def test_default_frame_and_shape_paint_preserve_compiled_digest():
    from app.editing.schemas import Clip, ImageObject, LayoutBox, ShapeObject, TimeRange, VisualFrame
    from app.editing.video_spec import _compile_object

    layout = LayoutBox(x=10, y=20, width=320, height=180)
    shape = ShapeObject(kind="shape", object_id="card", shape="rect", layout=layout)
    image = ImageObject(kind="image", object_id="photo", frame=VisualFrame(corner_radius=24), layout=layout)

    def digest(*objects):
        payload = [_compile_object(Clip(clip_id=obj.object_id, object=obj, range=TimeRange(start=0, end=90000)))
                   for obj in objects]
        return sha256(json.dumps(payload, sort_keys=True, separators=(",", ":")).encode()).hexdigest()

    # Frozen from the compiled objects before introducing device frames and shape paint.
    expected = "c51a073a6f423baab3abb576ee9764e1ce3710ff2837a2bb03e60e967d79dc38"
    assert digest(shape, image) == expected
    explicit = ShapeObject(**shape.model_dump(), fill_opacity=1, stroke_opacity=1, shadow="none", backdrop_blur=0)
    image.frame = VisualFrame(corner_radius=24, device_frame="none")
    assert digest(explicit, image) == expected
    assert explicit.model_dump() == shape.model_dump()
    assert image.frame.model_dump() == {"corner_radius": 24}


@pytest.mark.asyncio
async def test_overlay_slots_survive_reload_and_isolate_program_inserts_and_upserts(monkeypatch):
    from app.chat.editor import InsertShapeArgs, InsertTextArgs, _stage_program, _stage_track_items
    from app.editing.schemas import CompositionContent
    from app.tools.video.programs import ProgramArgs

    async def audit(item):
        return {"sha256": sha256(item.source.encode()).hexdigest()}

    monkeypatch.setattr("app.chat.editor.audited_program", audit)

    def card(layer, start, order=None):
        return InsertShapeArgs(geometry={"shape": "rect"}, layout={"x": 0, "y": 0, "width": 100, "height": 60},
                               layer=layer, layer_order=order, start_seconds=start, end_seconds=start + 1)

    content = await _stage_track_items(None, None, revision_content(), [card("above_main", 0)], uuid4())
    content = CompositionContent.model_validate_json(content.model_dump_json())
    low = next(t for t in content.timeline.tracks if t.role == "overlay")

    async def insert(layer):
        return await _stage_program(content, ProgramArgs(
            kind="canvas2d", layer=layer, start_seconds=2, end_seconds=3,
            source="export function render() {}",
        ), uuid4(), replay=False)

    top = await insert("top")
    high = next(t for t in content.timeline.tracks if any(c.clip_id == top["clip_id"] for c in t.clips))
    assert high.order > low.order and high.track_id != low.track_id
    assert (await insert("above_main"))["clip_id"] != top["clip_id"]
    assert (await insert("top"))["clip_id"] == top["clip_id"]
    assert [c.object.kind for c in low.clips] == ["shape", "program"]

    content = await _stage_track_items(None, None, content, [
        card("below_captions", 4), card("above_main", 5, low.order), card("above_main", 6, low.order),
        InsertTextArgs(text="Headline", role="title", start_seconds=7, end_seconds=8),
        InsertTextArgs(text="Subtitle", role="caption", start_seconds=7, end_seconds=8),
    ], uuid4())
    assert {t.role for t in content.timeline.tracks if any(c.object.kind == "text" for c in t.clips)} == {"title", "caption"}
    overlays = sorted((t for t in content.timeline.tracks if t.role == "overlay"), key=lambda t: t.order)
    assert [(t.overlay_layer, t.overlay_order, len(t.clips)) for t in overlays] == [
        ("above_main", low.order, 2), ("above_main", None, 2), ("below_captions", None, 1), ("top", None, 1),
    ]


@pytest.mark.asyncio
async def test_editor_inserts_and_resets_paint_and_device_frames(monkeypatch):
    from app.chat.editor import EditShapeArgs, InsertShapeArgs, InsertVisualArgs, UpdateVisualArgs, _stage_track_items
    from app.editing.video_spec import _compile_object

    async def source(db, project, args, sources):
        image = SimpleNamespace(id=args.source_id, kind="image", digest="b" * 64, duration_ticks=None,
                                meta={"width": 300, "height": 600})
        sources[image.id] = image
        return image

    monkeypatch.setattr("app.chat.editor._track_insert_source", source)
    paint = {"fill_opacity": 0.4, "stroke_opacity": 0.2, "shadow": "soft", "backdrop_blur": 12}
    content = await _stage_track_items(None, None, revision_content(), [
        InsertShapeArgs(geometry={"shape": "rect", **paint}, layout={"x": 0, "y": 0, "width": 100, "height": 60},
                        start_seconds=0, end_seconds=1),
        InsertVisualArgs(source_id=uuid4(), device_frame="iphone", start_seconds=0, end_seconds=1),
    ], uuid4())

    def clips():
        return {c.object.kind: c for t in content.timeline.tracks for c in t.clips}

    shape, image = clips()["shape"], clips()["image"]
    assert _compile_object(shape).items() >= paint.items()
    assert _compile_object(image)["frame"]["device_frame"] == "iphone"
    content = await _stage_track_items(None, None, content, [
        EditShapeArgs(clip_id=shape.clip_id, geometry={
            "fill_opacity": 1, "stroke_opacity": 1, "shadow": "none", "backdrop_blur": 0,
        }),
        UpdateVisualArgs(clip_id=image.clip_id, device_frame="browser"),
    ], uuid4())
    assert not paint.keys() & _compile_object(clips()["shape"]).keys()
    assert _compile_object(clips()["image"])["frame"]["device_frame"] == "browser"
