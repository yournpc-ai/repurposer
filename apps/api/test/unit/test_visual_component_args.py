import pytest
from pydantic import ValidationError

from app.chat.editor import InsertVisualComponentArgs
from app.chat.editor_create import FirstShot


def test_modular_scene_limit_at_both_authoring_entry_points():
    source = {"code": "export default () => <svg/>"}
    for duration in (0.5, 15):
        InsertVisualComponentArgs(**source, start_seconds=1, end_seconds=1 + duration)
        FirstShot(visual_component=source, duration_seconds=duration)
    for duration in (0.25, 15.01, 45):
        with pytest.raises(ValidationError, match="0.5–15"):
            InsertVisualComponentArgs(**source, start_seconds=1, end_seconds=1 + duration)
        with pytest.raises(ValidationError, match="0.5–15"):
            FirstShot(visual_component=source, duration_seconds=duration)


async def test_component_replacement_overlay_and_compilation(monkeypatch):
    import json
    from uuid import uuid4
    from unittest.mock import AsyncMock
    from app.chat.visual_components import visual_component_ops
    from app.editing.edits import UpdateClip, apply_ops
    from app.editing.schemas import CompositionContent, RemotionResource
    from app.editing.video_spec import compile_video_spec
    from app.tools.video import components
    from app.pipeline import rendering

    source = {"code": "export default () => <svg/>"}
    main = {"track_id": "main", "kind": "visual", "role": "main", "order": 0,
            "clips": [{"clip_id": str(i), "range": {"start": i*90000, "end": (i+1)*90000},
                       "scene_id": "one", "object": {"kind": "image", "object_id": f"img{i}",
                       "layout": {"x": 0, "y": 0, "width": 64, "height": 64}}} for i in range(2)]}
    content = CompositionContent.model_validate({"settings": {"width": 64, "height": 64},
        "scenes": [{"scene_id":"one","range":{"start":0,"end":180000}}],
        "timeline": {"tracks": [main, {"track_id":"titles","kind":"visual","role":"title","order":1}],
                     "transitions": [{"transition_id":"cut","kind":"crossfade","from_clip_id":"0","to_clip_id":"1","duration":12000}]}})
    original = content.timeline.transitions.copy()
    validate = AsyncMock()
    monkeypatch.setattr(components, "validate_component_project", validate)
    batch = InsertVisualComponentArgs(items=[{**source, "replace_clip_id":"0"}, {**source, "replace_clip_id":"1"},
        {**source, "start_seconds":0.019, "end_seconds":0.923, "background":"transparent"}])
    for i, item in enumerate(batch.items):
        cid = item.replace_clip_id or "overlay"
        target = next((c for c in content.timeline.tracks[0].clips if c.clip_id == cid), None)
        ops, receipt, digests = await visual_component_ops(None, owner_id=None, project_id=None, content=content,
                                                          args=item, clip_id=cid, target=target)
        if target:
            assert len(ops) == 1 and isinstance(ops[0], UpdateClip) and ops[0].range == target.range
        assert receipt["validated"] and "cache_hit" not in receipt
        content = apply_ops(content, ops, digests)
    assert validate.await_count == 3 and content.timeline.transitions == original
    main, overlay, titles = sorted(content.timeline.tracks,key=lambda t:t.order)
    assert main.clips[0].scene_id == "one" and overlay.role == "overlay" and titles.role == "title"
    assert (overlay.clips[0].range.start, overlay.clips[0].range.end) == (3000,84000)
    sid = uuid4()
    resource = RemotionResource(path="logo.png", snapshot_id=sid, snapshot_digest="f"*64, content_type="image/png")
    overlay.clips[0].object.project.resources = [resource]
    facts = {sid: {"digest":"f"*64,"storage_key":"images/logo.png","kind":"image"}}
    spec = compile_video_spec(content,facts,composition_id=uuid4(),version_id=uuid4(),content_digest="a"*64)
    assert "export default" not in json.dumps(spec)
    monkeypatch.setattr(rendering, "public_url", lambda key: "https://storage.example/" + key)
    rendering.absolutize_video(spec)
    objects = [c["object"] for t in spec["tracks"] for c in t["clips"]]
    assert all(o["kind"] == "custom_component" for o in objects)
    assert objects[-1]["resources"][0]["url"] == "https://storage.example/images/logo.png"
    bundles = components.collect_component_sources(content)
    assert len(bundles) == 2 and set(bundles) == {o["program_digest"] for o in objects}
    assert source["code"] in str(bundles)


async def test_replace_clip_between_two_transitions_with_fractional_frame_duration(monkeypatch):
    from unittest.mock import AsyncMock
    from uuid import uuid4
    from app.chat.visual_components import visual_component_ops
    from app.editing.edits import apply_ops
    from app.editing.schemas import CompositionContent
    from app.editing.validators import validate_content
    from app.editing.video_spec import compile_video_spec
    from app.tools.video import components

    monkeypatch.setattr(components, "validate_component_project", AsyncMock())
    # Mirrors real TTS-driven timelines: clip 1 spans 1.500s–7.383s (529,470 ticks, non-multiple of 3000)
    # with centered transitions on BOTH cuts.
    content = CompositionContent.model_validate({
        "settings": {"width": 1920, "height": 1080},
        "scenes": [
            {"scene_id": "s0", "range": {"start": 0, "end": 135000}},
            {"scene_id": "s1", "range": {"start": 135000, "end": 664470}},
            {"scene_id": "s2", "range": {"start": 664470, "end": 1211760}},
        ],
        "timeline": {
            "tracks": [{
                "track_id": "trk_main", "kind": "visual", "role": "main", "order": 0,
                "clips": [
                    {"clip_id": "c0", "range": {"start": 0, "end": 135000}, "scene_id": "s0",
                     "object": {"kind": "motion_block", "object_id": "o0", "block_id": "statement_hook",
                                "props": {"headline": "A", "show_backdrop": True}, "fit": "cover",
                                "layout": {"x": 0, "y": 0, "width": 1920, "height": 1080}}},
                    {"clip_id": "c1", "range": {"start": 135000, "end": 664470}, "scene_id": "s1",
                     "object": {"kind": "motion_block", "object_id": "o1", "block_id": "statement_hook",
                                "props": {"headline": "B", "show_backdrop": True}, "fit": "cover",
                                "layout": {"x": 0, "y": 0, "width": 1920, "height": 1080}}},
                    {"clip_id": "c2", "range": {"start": 664470, "end": 1211760}, "scene_id": "s2",
                     "object": {"kind": "motion_block", "object_id": "o2", "block_id": "statement_hook",
                                "props": {"headline": "C", "show_backdrop": True}, "fit": "cover",
                                "layout": {"x": 0, "y": 0, "width": 1920, "height": 1080}}},
                ],
            }],
            "transitions": [
                {"transition_id": "t0", "kind": "crossfade", "from_clip_id": "c0", "to_clip_id": "c1", "duration": 24000},
                {"transition_id": "t1", "kind": "crossfade", "from_clip_id": "c1", "to_clip_id": "c2", "duration": 24000},
            ],
        },
    })
    target = content.timeline.tracks[0].clips[1]
    args = InsertVisualComponentArgs(replace_clip_id="c1", code="export default () => <svg/>")
    ops, receipt, digests = await visual_component_ops(
        None, owner_id=None, project_id=None, content=content, args=args, clip_id="c1", target=target,
    )
    updated = apply_ops(content, ops, digests)
    validate_content(updated, {})
    assert len(updated.timeline.transitions) == 2
    assert updated.timeline.tracks[0].clips[1].range == target.range
    spec = compile_video_spec(updated, {}, composition_id=uuid4(), version_id=uuid4(), content_digest="a" * 64)
    c1_spec = spec["tracks"][0]["clips"][1]
    assert c1_spec["object"]["kind"] == "custom_component"
    assert len(spec["transitions"]) == 2
    assert receipt["validated"] is True


async def test_component_props_schema_stringified_and_auto_closed(monkeypatch):
    import json
    from unittest.mock import AsyncMock
    from app.chat.visual_components import visual_component_ops
    from app.editing.schemas import CompositionContent
    from app.tools.video import components

    monkeypatch.setattr(components, "validate_component_project", AsyncMock())
    content = CompositionContent.model_validate({
        "settings": {"width": 1920, "height": 1080},
        "scenes": [{"scene_id": "s0", "range": {"start": 0, "end": 180000}}],
        "timeline": {"tracks": [{"track_id": "trk_main", "kind": "visual", "role": "main", "order": 0, "clips": []}]},
    })
    args = InsertVisualComponentArgs(
        start_seconds=0,
        end_seconds=2,
        code="export default ({ title, count }) => <svg/>",
        props=json.dumps({"title": "OxValue", "count": "3"}),
        props_schema=json.dumps({
            "type": "object",
            "properties": {
                "title": {"type": "string", "description": "Headline"},
                "count": {"type": "integer"},
            },
            "required": ["title"],
        }),
    )
    ops, receipt, _ = await visual_component_ops(
        None, owner_id=None, project_id=None, content=content, args=args, clip_id="clp_norm", scene_id="s0",
    )
    project = ops[-1].clip.object.project
    assert project.props_schema["additionalProperties"] is False
    assert project.props == {"title": "OxValue", "count": 3}
    assert receipt["validated"] is True
