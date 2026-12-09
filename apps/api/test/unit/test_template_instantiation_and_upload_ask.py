"""Unit tests for single-source template composition snapshot, sticker retention, and polymorphic upload ask_user."""

from __future__ import annotations

import hashlib
import io
import json
from types import SimpleNamespace
from uuid import UUID, uuid4

from PIL import Image
from pydantic import TypeAdapter

from app.chat.intent import intent_router
from app.chat.turn_projection import action_label, question_pairs
from app.chat.turn_tools import tools_for_bound_skill
from app.editing.schemas import CompositionContent
from app.editing.video_spec import compile_video_spec
from app.models.schemas import (
    AnswerRequest,
    Brief,
    BriefAnswerItem,
    BriefQuestionItem,
    PlanAskArgs,
    missing_brief_question_items,
)
from app.skills.templatize import (
    COMPOSITION_TEMPLATE_CAPABILITY,
    _collect_template_files,
    _draft_for_template,
    audit_template,
    build_template,
    build_template_composition,
    edit_timing,
    load_composition_template_content,
    template_reference_context,
)


def _png_bytes(color: str = "#223344", size: tuple[int, int] = (160, 90)) -> bytes:
    buf = io.BytesIO()
    Image.new("RGBA", size, color).save(buf, format="PNG")
    return buf.getvalue()


def test_polymorphic_upload_ask_user_and_answer_schemas():
    # Single upload question auto-normalizes input_kind from upload spec
    ask = PlanAskArgs.model_validate({
        "question": "Drop 6–12 photos from your year",
        "upload": {"accept": "image", "max_files": 12, "recommended_count": 8, "hint": "Photos fill each seasonal spread"},
        "options": [{"id": "stock", "label": "Fill gaps with free stock photos"}],
    })
    assert ask.input_kind == "upload"
    assert ask.upload is not None and ask.upload.recommended_count == 8

    # Group item with input_kind='upload' passes missing_brief_question_items even when options=[] and allow_freeform=False
    item = BriefQuestionItem.model_validate({
        "slot": "missing_photos",
        "question": "Upload your favorite photos",
        "input_kind": "upload",
        "allow_freeform": False,
        "required": True,
    })
    assert item.upload is not None and item.upload.accept == "image"
    missing = missing_brief_question_items([item], Brief())
    assert len(missing) == 1 and missing[0].input_kind == "upload"

    # AnswerRequest discriminated union accepts UploadAnswerRequest and group upload items
    aid = uuid4()
    adapter = TypeAdapter(AnswerRequest)
    single_ans = adapter.validate_python({"kind": "upload", "asset_ids": [str(aid)], "text": "Here are 4 photos"})
    assert single_ans.kind == "upload" and single_ans.asset_ids == [aid]

    group_item_ans = BriefAnswerItem.model_validate({
        "slot": "missing_photos",
        "kind": "upload",
        "asset_ids": [str(aid)],
    })
    assert group_item_ans.kind == "upload" and group_item_ans.asset_ids == [aid]

    # question_pairs projects upload answer text cleanly
    pairs = question_pairs(
        {"items": [{"slot": "missing_photos", "question": "Upload photos", "options": []}]},
        {"kind": "group", "answers": [{"slot": "missing_photos", "kind": "upload", "text": "Uploaded 3 files: a.jpg, b.jpg, c.jpg"}]},
    )
    assert pairs == [{"question": "Upload photos", "answer": "Uploaded 3 files: a.jpg, b.jpg, c.jpg", "muted": False}]


def test_instantiate_template_tool_gated_on_template_presence():
    without_tpl = {t.name for t in tools_for_bound_skill(intent_router.tools, None, has_template=False)}
    with_tpl = {t.name for t in tools_for_bound_skill(intent_router.tools, None, has_template=True)}
    assert "instantiate_template" not in without_tpl
    assert "instantiate_template" in with_tpl
    assert action_label("instantiate_template", True) == "载入模板"
    assert action_label("instantiate_template", False) == "Apply template"


async def test_template_retains_public_stickers_links_source_groups_and_rewrites_program_uuids(monkeypatch):
    photo_bytes = _png_bytes("#884422", (160, 90))
    photo_digest = hashlib.sha256(photo_bytes).hexdigest()
    photo_sid = uuid4()

    sticker_bytes = _png_bytes("#FFDD44", (64, 64))
    sticker_digest = hashlib.sha256(sticker_bytes).hexdigest()
    sticker_sid = uuid4()
    sticker_origin = {
        "kind": "sticker",
        "sticker_id": "doodle:sparkle_burst",
        "style": "doodle",
        "license": "CC0-1.0 (Built-in Doodle)",
        "outline_px": 0,
    }
    sticker_key = f"library/{sticker_sid}.png"

    async def fake_read(key: str) -> bytes:
        assert key == sticker_key
        return sticker_bytes

    from app.providers import storage
    monkeypatch.setattr(storage, "read", fake_read)

    facts = {
        photo_sid: {
            "owner_id": uuid4(),
            "kind": "image",
            "storage_key": f"uploads/{photo_sid}.png",
            "digest": photo_digest,
            "duration_ticks": None,
            "meta": {"content_type": "image/png", "width": 160, "height": 90},
            "asset_id": uuid4(),
        },
        sticker_sid: {
            "owner_id": uuid4(),
            "kind": "image",
            "storage_key": f"library/{sticker_sid}.png",
            "digest": sticker_digest,
            "duration_ticks": None,
            "meta": {"content_type": "image/png", "width": 64, "height": 64, "has_alpha": True, "origin": sticker_origin},
            "asset_id": uuid4(),
            "asset_origin": sticker_origin,
            "asset_digest": sticker_digest,
        },
    }

    program_source = f"export function render(ctx) {{ return ctx.assets['{photo_sid}']; }}"
    program_sha = hashlib.sha256(program_source.encode()).hexdigest()
    window = {"start": 0, "end": 90000}
    layout = {"x": 0, "y": 0, "width": 160, "height": 90}

    content = CompositionContent(
        settings={"width": 160, "height": 90},
        sources=[
            {"snapshot_id": photo_sid, "snapshot_digest": photo_digest},
            {"snapshot_id": sticker_sid, "snapshot_digest": sticker_digest},
        ],
        scenes=[{"scene_id": "act1", "range": window}],
        timeline={
            "tracks": [
                {
                    "track_id": "trk_main",
                    "kind": "visual",
                    "role": "main",
                    "order": 0,
                    "clips": [
                        {
                            "clip_id": "hero_photo",
                            "scene_id": "act1",
                            "range": window,
                            "source": {"snapshot_id": photo_sid, "snapshot_digest": photo_digest},
                            "object": {"kind": "image", "object_id": "obj_hero", "layout": layout},
                        }
                    ],
                },
                {
                    "track_id": "trk_sticker",
                    "kind": "visual",
                    "role": "overlay",
                    "order": 1,
                    "clips": [
                        {
                            "clip_id": "sparkle_sticker",
                            "scene_id": "act1",
                            "range": window,
                            "source": {"snapshot_id": sticker_sid, "snapshot_digest": sticker_digest},
                            "object": {"kind": "image", "object_id": "obj_sticker", "layout": {"x": 10, "y": 10, "width": 32, "height": 32}},
                        }
                    ],
                },
                {
                    "track_id": "trk_prog",
                    "kind": "visual",
                    "role": "overlay",
                    "order": 2,
                    "clips": [
                        {
                            "clip_id": "cover_prog",
                            "scene_id": "act1",
                            "range": window,
                            "object": {
                                "kind": "program",
                                "object_id": "obj_prog",
                                "program_kind": "html",
                                "source": program_source,
                                "sha256": program_sha,
                                "asset_ids": [str(photo_sid)],
                                "layout": layout,
                            },
                        }
                    ],
                },
            ]
        },
    )
    comp_id = uuid4()
    ver_id = uuid4()
    digest = "b" * 64
    spec = compile_video_spec(content, facts, composition_id=comp_id, version_id=ver_id, content_digest=digest)
    spec["rhythm"] = {"bpm": 97.4, "beats_s": [0.1, 0.7], "onsets_s": [0.4]}

    demo, slots, files = build_template(content, spec, facts, source_digest=digest)
    # Sticker was retained (NOT turned into a slot); photo + program tile share one source_group
    assert {s["clip_id"] for s in slots} == {"hero_photo", "cover_prog"}
    assert slots[0]["source_group"] == slots[1]["source_group"] == "media_01"

    issues, credits = audit_template(demo, slots, files, facts)
    assert issues == []
    assert any(c["category"] == "sticker" and "doodle:sparkle_burst" in c["attribution"] for c in credits)

    retained_paths = await _collect_template_files(demo, files, facts, issues)
    assert issues == []
    assert (sticker_key, sticker_digest) in retained_paths

    template_comp, template_sources = build_template_composition(content, slots, files, facts, retained_paths)
    # Private photo UUID must NOT leak anywhere in template_composition.json
    dumped = json.dumps(template_comp)
    assert str(photo_sid) not in dumped
    assert str(sticker_sid) not in dumped
    # Program source had its UUID rewritten cleanly to template_program_asset_id and sha256 updated
    prog_clip = next(c for t in template_comp["timeline"]["tracks"] for c in t["clips"] if c["clip_id"] == "cover_prog")
    tpl_prog_sid = slots[1]["template_program_asset_id"]
    assert prog_clip["object"]["asset_ids"] == [tpl_prog_sid]
    assert tpl_prog_sid in prog_clip["object"]["source"]
    assert prog_clip["object"]["sha256"] == hashlib.sha256(prog_clip["object"]["source"].encode()).hexdigest()

    # Round-trip through _draft_for_template + load_composition_template_content + template_reference_context
    version_stub = SimpleNamespace(
        id=ver_id,
        composition_id=comp_id,
        content_digest=digest,
        settings=content.settings.model_dump(mode="json"),
        scenes=[s.model_dump(mode="json") for s in content.scenes],
        timeline=content.timeline.model_dump(mode="json"),
    )
    assets = [
        {"path": p, "sha256": hashlib.sha256(d).hexdigest(), "byte_size": len(d),
         "mime_type": "image/png", "storage_key": f"template-media/{p.removeprefix('assets/')}"}
        for p, d in sorted(files.items())
    ]
    blueprint = {
        "format": COMPOSITION_TEMPLATE_CAPABILITY,
        "demo_video_spec": "demo_video_spec.json",
        "template_composition": "template_composition.json",
        "template_sources": template_sources,
        "edit_timing": edit_timing(version_stub),
        "slots": slots,
        "assets": assets,
        "attributions": credits,
        "public_eligible": True,
    }
    draft = _draft_for_template(version_stub, blueprint, demo, template_composition=template_comp)
    skill_ver = SimpleNamespace(
        id=uuid4(),
        references=[r.model_dump(mode="json") for r in draft.references],
        source_hash=draft.source_hash,
    )
    bp_loaded, spec_loaded, comp_loaded = load_composition_template_content(skill_ver)
    assert comp_loaded is not None and len(bp_loaded["template_sources"]) == len(template_sources)
    ctx = template_reference_context(skill_ver)
    assert ctx["has_editable_composition"] is True
    assert ctx["unique_media_groups"] == 1
    assert ctx["retained_stickers"] == 1


def test_first_class_template_page_grouping_and_sample_text_privacy():
    from app.templates.service import _enrich_slot_semantics_and_pages, template_context_for_chat

    # Two distinct interior spreads plus a spanning ProgramObject background tile — must stay 2 pages (no transitive merge)
    raw_content = {
        "settings": {"timebase": 600},
        "timeline": {
            "tracks": [
                {
                    "order": 0,
                    "role": "overlay",
                    "clips": [
                        {
                            "clip_id": "bg_prog",
                            "range": {"start": 0, "end": 3600},
                            "object": {"kind": "program", "layout": {"width": 1920, "height": 1080}},
                        }
                    ],
                },
                {
                    "order": 1,
                    "role": "main",
                    "clips": [
                        {
                            "clip_id": "cover_photo",
                            "range": {"start": 0, "end": 1800},
                            "object": {"kind": "image", "layout": {"width": 800, "height": 800}},
                        },
                        {
                            "clip_id": "spread_photo",
                            "range": {"start": 1800, "end": 3600},
                            "object": {"kind": "image", "layout": {"width": 900, "height": 600}},
                        },
                    ],
                },
                {
                    "order": 2,
                    "role": "text",
                    "clips": [
                        {
                            "clip_id": "cover_title",
                            "range": {"start": 0, "end": 1800},
                            "object": {"kind": "text", "text": "2026 Memories", "style": {"font_size": 84}},
                        },
                        {
                            "clip_id": "spread_caption",
                            "range": {"start": 1800, "end": 3600},
                            "object": {"kind": "text", "text": "Autumn in Vienna", "style": {"font_size": 36}},
                        },
                    ],
                },
            ],
        }
    }
    spec = {"width": 1920, "height": 1080, "duration_frames": 180, "fps": {"num": 30, "den": 1}}
    base_slots = [
        {"code": "P01", "kind": "image", "clip_id": "cover_photo", "slot_path": "source", "source_group": "media_01", "aspect_ratio": "1:1", "label_en": "Cover photo"},
        {"code": "P02", "kind": "image", "clip_id": "spread_photo", "slot_path": "source", "source_group": "media_02", "aspect_ratio": "3:2", "label_en": "Spread photo"},
        {"code": "P03", "kind": "image", "clip_id": "bg_prog", "slot_path": "program_assets.0", "source_group": "media_03", "aspect_ratio": "16:9", "label_en": "Background tile"},
        {"code": "T01", "kind": "text", "clip_id": "cover_title", "slot_path": "text", "char_count": 13, "aspect_ratio": "16:9", "label_en": "Cover title"},
        {"code": "T02", "kind": "text", "clip_id": "spread_caption", "slot_path": "text", "char_count": 16, "aspect_ratio": "16:9", "label_en": "Spread caption"},
    ]

    # Private template: sample_text must NOT be included
    private_slots = [dict(s) for s in base_slots]
    private_pages = _enrich_slot_semantics_and_pages(
        raw_content, spec, private_slots, include_public_sample_copy=False
    )
    assert len(private_pages) == 2
    assert all("sample_text" not in s for s in private_slots)

    # Public template: sample_text IS included and pages remain cleanly separated
    public_slots = [dict(s) for s in base_slots]
    public_pages = _enrich_slot_semantics_and_pages(
        raw_content, spec, public_slots, include_public_sample_copy=True
    )
    assert len(public_pages) == 2
    assert public_slots[3]["sample_text"] == "2026 Memories"
    assert public_slots[4]["sample_text"] == "Autumn in Vienna"
    tpl_stub = SimpleNamespace(
        id=uuid4(),
        slug="test-journal",
        name="Test Journal",
        name_zh=None,
        description="A test journal template",
        aspect="16:9",
        duration_seconds=6.0,
        demo_video_spec=spec,
        template_composition=raw_content,
        blueprint={"slots": public_slots, "pages": public_pages, "attributions": []},
    )
    ctx_first_class = template_context_for_chat(tpl_stub)
    assert ctx_first_class["has_editable_composition"] is True
    assert len(ctx_first_class["pages"]) == 2
    assert ctx_first_class["unique_media_groups"] == 3
