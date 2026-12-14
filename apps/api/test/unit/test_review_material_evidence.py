"""Native Chat binds the exact cut and the actual image dimensions to review evidence."""

import base64
import io
from types import SimpleNamespace
from unittest.mock import AsyncMock
from uuid import uuid4

import pytest
from PIL import Image

from app.agents.tool_loop import ToolObservation, observation_wire_content
from app.pipeline import step_context
from app.tools.video.design import _fixed_media_inputs
from app.tools.video.review import build_draft_review_dossier, build_source_materials_manifest


def image(title):
    return SimpleNamespace(
        id=uuid4(), asset_id=None, kind="image", meta={"title": title}, duration_ticks=None
    )


@pytest.mark.asyncio
@pytest.mark.parametrize("draft", [True, False])
async def test_review_separates_program_bindings_direct_clips_and_unused_sources(draft, monkeypatch):
    a, b, c, d = [image(name) for name in ("program", "direct", "both", "unused")]
    db = SimpleNamespace(scalars=AsyncMock(return_value=[a, b, c, d]))
    timeline = {
        "tracks": [
            {
                "clips": [
                    {
                        "object": {
                            "kind": "program",
                            "asset_ids": [str(a.id), str(c.id)],
                            "source": "const m = ctx.libs.motion; // unrelated private text",
                        }
                    },
                    {"source": {"snapshot_id": str(b.id)}},
                    {"source": {"snapshot_id": str(c.id)}},
                ]
            }
        ]
    }
    args = dict(db=db, project_id=uuid4(), owner_id=uuid4(), timeline=timeline)
    if draft:
        version_id = uuid4()
        db.get = AsyncMock(return_value=SimpleNamespace(timeline=timeline))
        pins = []
        for snap in [a, b, c, d]:
            snap.owner_id = args["owner_id"]
            snap.origin_project_id = args["project_id"]
            snap.digest = "d" * 64
            pins.append({"snapshot_id": str(snap.id), "snapshot_digest": snap.digest})
        basis = AsyncMock(return_value={
            "project_id": str(args["project_id"]), "version_id": str(version_id),
            "content_digest": "a" * 64, "composition_id": str(uuid4()), "sources": pins,
            "commitments": None, "director_choices": {"style_anchor": "Unapproved"},
        })
        monkeypatch.setattr("app.chat.creative_review.read_review_basis", basis)
        args.pop("timeline")
        req, result = await build_draft_review_dossier(
            **args, version_id=version_id, current_request="使用Motion库"
        )
        assert req["commitments"] is None and "Unapproved" not in str(req)
        basis.assert_awaited_once_with(db, owner_id=args["owner_id"], project_id=args["project_id"], version_id=version_id)
    else:
        result = await build_source_materials_manifest(**args, requirements="使用 Motion 库")
    assert result["raw_used"] == 3
    assert result["raw_unused_titles"] == ["unused"]
    program, direct, both, unused = result["materials"]
    assert program["program_bound"] and not program["direct_clip"]
    assert both["program_bound"] and both["direct_clip"]
    assert direct["used_in_cut"] and "program_bound" not in direct
    assert not unused["used_in_cut"]
    assert result["motion_source_hints"] == ["libs.motion"]
    assert "private text" not in str(result)


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("source", "brief", "expected"),
    [
        ("import { spring } from 'motion';", "使用 Motion", ["import from motion"]),
        ("import { spring } from 'motion';", "制作一条宣传片", None),
        ("const ease=x=>x*x", "使用 Motion", None),
    ],
)
async def test_bound_image_is_not_proof_of_drawing_or_library_execution(source, brief, expected):
    snap = image("possibly invisible")
    timeline = {
        "tracks": [
            {
                "clips": [
                    {
                        "object": {
                            "kind": "program",
                            "source": source,
                            "asset_ids": [str(snap.id)],
                        }
                    }
                ]
            }
        ]
    }
    db = SimpleNamespace(scalars=AsyncMock(return_value=[snap]))
    result = await build_source_materials_manifest(
        db,
        project_id=uuid4(),
        owner_id=uuid4(),
        timeline=timeline,
        requirements=brief,
    )
    assert result.get("motion_source_hints") == expected
    assert result["materials"][0]["program_bound"]
    assert not result["materials"][0]["direct_clip"]


@pytest.mark.asyncio
@pytest.mark.parametrize("size", [(1440, 810), (777, 1999), (320, 123)])
async def test_prepared_caption_matches_actual_jpeg(tmp_path, monkeypatch, size):
    path = tmp_path / "material.png"
    Image.new("RGB", size).save(path)
    monkeypatch.setattr(step_context, "download_to_temp", AsyncMock(return_value=path))
    snap = SimpleNamespace(kind="image", id=uuid4(), storage_key="fixed", digest="abc")
    images = await _fixed_media_inputs([snap], omitted=[], evidence={})
    parts = observation_wire_content(ToolObservation("ready", images=images))
    data = base64.b64decode(parts[1]["image_url"]["url"].split(",", 1)[1])
    with Image.open(io.BytesIO(data)) as jpeg:
        w, h = jpeg.size
    assert f"source_px={size[0]}x{size[1]}, thumbnail_px={w}x{h}" in parts[2]["text"]
    assert str(snap.id) in parts[2]["text"]
    assert max(w, h) == min(1280, max(size))


def test_reviewer_bounds_technical_claims_only_when_relevant():
    from app.agents.base import jinja_env
    from app.tools.video.agents import _assemble_review

    def render(brief, material):
        args, _ = _assemble_review(
            requirements=brief,
            source_materials=material,
            output_facts="{}",
            storyboard="[]",
            frame_facts="[]",
            deterministic_checks="{}",
            presentation_mode="native_video_stream",
            editorial_rhythm="{}",
            motion_review="{}",
            previous_review_facts="[]",
        )
        return jinja_env.get_template("video/reviewer.j2").render(**args)

    ordinary = render("做一条宣传片", "{}")
    assert "motion_source_hints" not in ordinary and "program_bound" not in ordinary
    directed = render("使用 Motion", '{"program_bound":true}')
    assert "引用也不证明执行" in directed and "程序绑定" in directed
