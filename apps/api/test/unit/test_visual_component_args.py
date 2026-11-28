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


async def test_concurrent_bakes_return_the_same_published_media(tmp_path, monkeypatch):
    import asyncio
    from app.config import settings
    from app.editing.schemas import Clip
    from app.tools.video import components

    monkeypatch.setattr(settings, "s3_endpoint_url", f"local://{tmp_path}")
    ready = asyncio.Event()
    calls = []

    async def bake(obj, *, snapshots):
        index = len(calls)
        calls.append(index)
        if len(calls) == 2:
            ready.set()
        await asyncio.wait_for(ready.wait(), timeout=3)
        return f"video-{index}".encode(), b"same preview", {}

    monkeypatch.setattr(components, "_bake", bake)
    clip = Clip.model_validate({"clip_id": "clip_test", "range": {"start": 0, "end": 90000},
        "object": {"kind": "generator", "object_id": "obj_test", "producer": "remotion-project",
                   "code": "export default () => null", "layout": {"x": 0, "y": 0, "width": 64, "height": 64},
                   "output": {"width": 64, "height": 64, "fps": 30, "duration_frames": 30, "background": "#000000"}}})
    first, second = await asyncio.gather(components.ensure_component_clip(clip), components.ensure_component_clip(clip))
    assert first == second == await components.ensure_component_clip(clip)
    assert len(calls) == 2
