from hashlib import sha256
from uuid import uuid4

import pytest

from app.chat.editor import (
    EditShapeArgs,
    EditTextArgs,
    InsertShapeArgs,
    InsertTextArgs,
    UpdateVisualArgs,
    _stage_program,
    _stage_track_items,
)
from app.editing.canvas import CanvasBoxArg, resolve_canvas_box
from app.editing.schemas import LayoutBox
from app.editing.validators import ContentValidationError, validate_content
from app.tools.video.programs import ProgramArgs
from test.support.composition_fixtures import SNAPSHOT_FACTS, valid_content

CARD = {"x": 120, "y": 400, "width": 480, "height": 120}
FRACTIONS = {"x": 0.1, "y": 0.2, "width": 0.4, "height": 0.5}
MIXED = {"x": " -12.5% ", "y": "120px", "width": "50%", "height": 7.25}


def test_canvas_units_use_the_corresponding_axis_without_clamping():
    assert resolve_canvas_box(CARD, 1920, 1080) == LayoutBox(**CARD)
    assert resolve_canvas_box(CanvasBoxArg(**MIXED), 1080, 1920) == LayoutBox(
        x=-135, y=120, width=540, height=7.25,
    )
    assert resolve_canvas_box(
        {"x": 0.4, "y": "25%", "width": "110%", "height": " 0.25px "}, 1920, 1080,
    ) == LayoutBox(x=0.4, y=270, width=2112, height=0.25)


@pytest.mark.parametrize("bad", ["1em", "1 px", "1e2%", ".3%", "+5px", "1PX", "NaN",
                                 "9" * 320 + "px", True, None, float("inf"), float("nan")])
def test_invalid_canvas_coordinates(bad):
    with pytest.raises(ValueError):
        resolve_canvas_box({**CARD, "x": bad}, 1920, 1080)


def test_bare_numeric_string_resolves_as_canvas_pixels():
    assert resolve_canvas_box({**CARD, "x": "120", "y": "-12.5"}, 1920, 1080) == LayoutBox(
        x=120, y=-12.5, width=480, height=120,
    )


def test_invalid_box_dimensions_and_fraction_guard_boundaries():
    for patch in ({"width": 0}, {"height": "-1px"}, {"height": "0%"}, {"unknown": 5}):
        with pytest.raises(ValueError):
            resolve_canvas_box({**CARD, **patch}, 1920, 1080)
    for box in (FRACTIONS, {**CARD, "width": 1, "height": 1}):
        with pytest.raises(ValueError, match="canvas pixels.*'40%'.*never bare"):
            resolve_canvas_box(box, 300, 300)
    assert resolve_canvas_box(FRACTIONS, 299, 300) == LayoutBox(**FRACTIONS)
    assert resolve_canvas_box({**FRACTIONS, "height": 2}, 1920, 1080).width == 0.4
    assert resolve_canvas_box({**FRACTIONS, "width": "1px"}, 1920, 1080).height == 0.5


@pytest.mark.asyncio
async def test_edit_visual_keeps_crop_in_source_units():
    item = UpdateVisualArgs(clip_id="clp_bg", box=MIXED, crop=FRACTIONS)
    content = await _stage_track_items(None, None, valid_content(), [item], uuid4())
    image = content.timeline.tracks[0].clips[0].object
    assert image.layout == LayoutBox(x=-240, y=120, width=960, height=7.25)
    assert image.crop.model_dump() == FRACTIONS
    for bad in (CARD, MIXED, {**FRACTIONS, "height": True}, {**FRACTIONS, "x": 0.9}):
        with pytest.raises(ValueError):
            bad_item = UpdateVisualArgs(clip_id="clp_bg", crop=bad)
            await _stage_track_items(None, None, content, [bad_item], uuid4())


@pytest.mark.asyncio
async def test_text_and_shape_boxes_share_units_on_creation_and_edit():
    content = await _stage_track_items(None, None, valid_content(), [
        InsertShapeArgs(geometry={"shape": "rect"}, layout=MIXED, start_seconds=0, end_seconds=1),
        InsertTextArgs(text="Card", box=MIXED, start_seconds=0, end_seconds=1),
    ], uuid4())
    shape, title = [next(c for t in content.timeline.tracks for c in t.clips
                          if c.object.kind == kind and c.range.start == 0) for kind in ("shape", "text")]
    assert shape.object.layout == title.object.layout == LayoutBox(x=-240, y=120, width=960, height=7.25)
    updated = await _stage_track_items(None, None, content, [
        EditShapeArgs(clip_id=shape.clip_id, layout=CARD),
        EditTextArgs(scope="clip", clip_id=title.clip_id, box=CARD),
    ], uuid4())
    clips = {c.clip_id: c for t in updated.timeline.tracks for c in t.clips}
    assert clips[shape.clip_id].object.layout == clips[title.clip_id].object.layout == LayoutBox(**CARD)
    with pytest.raises(ValueError, match="never bare"):
        await _stage_track_items(None, None, content, [
            EditShapeArgs(clip_id=shape.clip_id, layout=FRACTIONS),
        ], uuid4())


@pytest.mark.asyncio
async def test_program_box_and_parent_survive_updates_and_validate_as_visual_clips(monkeypatch):
    async def audit(item):
        return {"sha256": sha256(item.source.encode()).hexdigest()}

    monkeypatch.setattr("app.chat.editor.audited_program", audit)
    content = valid_content()

    async def stage(**patch):
        args = ProgramArgs(source="export function render(){}", **patch)
        return await _stage_program(content, args, uuid4(), replay=False)

    timing = dict(kind="html", start_seconds=0, end_seconds=1, layer="top")
    result = await stage(**timing)
    clip_id = result["clip_id"]
    clip = next(c for t in content.timeline.tracks for c in t.clips if c.clip_id == clip_id)
    assert clip.object.layout == LayoutBox(x=0, y=0, width=1920, height=1080)
    assert (await stage(**timing, layout=CARD, parent_clip_id="clp_bg"))["updated_in_place"]
    await stage(clip_id=clip_id, label="Card")
    assert clip.object.layout == LayoutBox(**CARD)
    assert clip.parent_clip_id == "clp_bg"
    await stage(clip_id=clip_id, layout=MIXED, parent_clip_id="clp_title")
    assert clip.object.layout == LayoutBox(x=-240, y=120, width=960, height=7.25)
    validate_content(content, SNAPSHOT_FACTS)
    for parent in ("missing", clip_id, "clp_bed"):
        await stage(clip_id=clip_id, parent_clip_id=parent)
        with pytest.raises(ContentValidationError, match="parent_clip_id"):
            validate_content(content, SNAPSHOT_FACTS)
    await stage(clip_id=clip_id, parent_clip_id="clp_bg")
    content.timeline.tracks[0].clips[0].parent_clip_id = clip_id
    with pytest.raises(ContentValidationError, match="cycle or self-reference"):
        validate_content(content, SNAPSHOT_FACTS)
    content.timeline.tracks[0].clips[0].parent_clip_id = None

    # A second local card with a distinct layout box on the same layer/window must create
    # a sibling clip rather than silently overwriting the first local card.
    right_box = {"x": 1200, "y": 400, "width": 480, "height": 120}
    sibling = await stage(**timing, layout=right_box, label="Right Card")
    assert sibling.get("updated_in_place") is None
    assert sibling["clip_id"] != clip_id
    program_clips = [c for t in content.timeline.tracks for c in t.clips if c.object.kind == "program"]
    assert len(program_clips) == 2
    assert {c.clip_id for c in program_clips} == {clip_id, sibling["clip_id"]}
