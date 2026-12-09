"""Verify first-class ProgramObject and AdjustmentObject support in templatize."""

from __future__ import annotations

import hashlib
import io
import json
from types import SimpleNamespace
from uuid import uuid4

from PIL import Image

from app.editing.schemas import CompositionContent
from app.editing.video_spec import compile_video_spec
from app.models.schemas import canonical_json_hash
from app.skills.templatize import (
    COMPOSITION_TEMPLATE_CAPABILITY,
    _collect_template_files,
    audit_template,
    build_template,
    edit_timing,
    load_composition_template,
    template_reference_context,
)


def _png_bytes(width: int = 160, height: int = 90) -> bytes:
    buf = io.BytesIO()
    Image.new("RGB", (width, height), "#223344").save(buf, format="PNG")
    return buf.getvalue()


def _make_version_and_spec(*, include_program_asset: bool = True):
    img_bytes = _png_bytes()
    img_digest = hashlib.sha256(img_bytes).hexdigest()
    snap_id = uuid4()
    binding = {"snapshot_id": snap_id, "snapshot_digest": img_digest}
    facts = {
        snap_id: {
            "owner_id": uuid4(),
            "kind": "image",
            "storage_key": f"uploads/{snap_id}.png",
            "digest": img_digest,
            "duration_ticks": None,
            "meta": {"content_type": "image/png", "width": 160, "height": 90},
            "asset_id": uuid4(),
        }
    }
    program_source = (
        "export function render({ root }) { root.innerHTML = '<div data-snow=\"1\"></div>'; }"
    )
    program_sha = hashlib.sha256(program_source.encode()).hexdigest()

    layout = {"x": 0, "y": 0, "width": 160, "height": 90}
    window = {"start": 0, "end": 90000}
    content = CompositionContent(
        settings={"width": 160, "height": 90},
        sources=[binding],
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
                            "clip_id": "photo_1",
                            "scene_id": "act1",
                            "range": window,
                            "source": binding,
                            "object": {"kind": "image", "object_id": "obj_photo_1", "layout": layout},
                        }
                    ],
                },
                {
                    "track_id": "trk_fx",
                    "kind": "visual",
                    "role": "overlay",
                    "order": 1,
                    "clips": [
                        {
                            "clip_id": "snow_fx",
                            "scene_id": "act1",
                            "range": window,
                            "object": {
                                "kind": "program",
                                "object_id": "obj_snow_fx",
                                "program_kind": "html",
                                "source": program_source,
                                "sha256": program_sha,
                                "asset_ids": [str(snap_id)] if include_program_asset else [],
                                "layout": layout,
                                "blend_mode": "screen",
                                "opacity": 0.9,
                            },
                        }
                    ],
                },
                {
                    "track_id": "trk_adj",
                    "kind": "visual",
                    "role": "overlay",
                    "order": 2,
                    "clips": [
                        {
                            "clip_id": "spot_adj",
                            "scene_id": "act1",
                            "range": window,
                            "object": {
                                "kind": "adjustment",
                                "object_id": "obj_spot_adj",
                                "layout": layout,
                                "opacity": 0.85,
                                "blur_px": 4.0,
                                "bloom": 0.25,
                                "color_grade": {
                                    "preset_id": "kodak_warm",
                                    "intensity": 0.8,
                                    "halation": 0.35,
                                },
                                "mask": {
                                    "shape": "ellipse",
                                    "center": [0.5, 0.5],
                                    "size": [0.6, 0.6],
                                    "feather_px": 24,
                                },
                            },
                        }
                    ],
                },
            ]
        },
    )
    comp_id = uuid4()
    version_id = uuid4()
    content_digest = "a" * 64
    spec = compile_video_spec(
        content,
        facts,
        composition_id=comp_id,
        version_id=version_id,
        content_digest=content_digest,
    )
    version = SimpleNamespace(
        id=version_id,
        composition_id=comp_id,
        content_digest=content_digest,
        settings=content.settings.model_dump(mode="json"),
        scenes=[s.model_dump(mode="json") for s in content.scenes],
        timeline=content.timeline.model_dump(mode="json"),
    )
    return content, spec, facts, version


import pytest


@pytest.mark.asyncio
async def test_templatize_allows_first_class_program_and_adjustment_clips():
    content, spec, facts, version = _make_version_and_spec(include_program_asset=True)
    demo, slots, files = build_template(content, spec, facts, source_digest=version.content_digest)
    issues, credits = audit_template(demo, slots, files, facts)
    await _collect_template_files(demo, files, facts, issues)
    assert issues == [], f"Unexpected blocking issues: {issues}"
    assert credits == []

    # Expect 2 image slots: photo_1 and the program_assets image bound to snow_fx
    assert len(slots) == 2
    assert slots[0]["clip_id"] == "photo_1"
    assert slots[1]["clip_id"] == "snow_fx"
    assert slots[1]["slot_path"].startswith("program_assets.")

    import mimetypes
    from pathlib import Path

    assets = [
        {
            "path": path,
            "sha256": hashlib.sha256(data).hexdigest(),
            "byte_size": len(data),
            "mime_type": mimetypes.guess_type(path)[0] or "application/octet-stream",
            "storage_key": f"template-media/{Path(path).name}",
        }
        for path, data in sorted(files.items())
    ]
    blueprint = {
        "format": COMPOSITION_TEMPLATE_CAPABILITY,
        "demo_video_spec": "demo_video_spec.json",
        "edit_timing": edit_timing(version),
        "slots": slots,
        "assets": assets,
        "attributions": credits,
        "public_eligible": True,
    }
    refs = []
    for filename, payload in (("blueprint.json", blueprint), ("demo_video_spec.json", demo)):
        text = json.dumps(payload, sort_keys=True, ensure_ascii=False, separators=(",", ":"))
        refs.append(
            {
                "path": f"references/{filename}",
                "digest": hashlib.sha256(text.encode()).hexdigest(),
                "text": text,
            }
        )
    skill_version = SimpleNamespace(
        id=uuid4(),
        references=refs,
        source_hash=canonical_json_hash([r["digest"] for r in refs]),
    )
    loaded_bp, loaded_spec = load_composition_template(skill_version)
    assert len(loaded_bp["slots"]) == 2
    assert any(c["object"]["kind"] == "program" for t in loaded_spec["tracks"] for c in t["clips"])
    assert any(c["object"]["kind"] == "adjustment" for t in loaded_spec["tracks"] for c in t["clips"])

    ctx = template_reference_context(skill_version)
    assert [s["code"] for s in ctx["slots"]] == ["[01]", "[02]"]
    assert ctx["slots"][1]["role"] == "overlay"


def test_templatize_rejects_tampered_program_clip_digest():
    content, spec, facts, version = _make_version_and_spec(include_program_asset=False)
    demo, slots, files = build_template(content, spec, facts, source_digest=version.content_digest)
    for track in demo["tracks"]:
        for clip in track["clips"]:
            if clip["object"]["kind"] == "program":
                clip["object"]["source"] += " // tampered"
    issues, _ = audit_template(demo, slots, files, facts)
    assert any(i["category"] == "unverified_program" and i["clip_id"] == "snow_fx" for i in issues)
