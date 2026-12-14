from uuid import uuid4

from app.chat.script_pictures import match_pictures
from app.editing.storyboard import scene_dialogue


def test_picture_directions_follow_the_scene_not_the_planned_seconds():
    script = """
**00:00–00:05 · 开场**
（画面 · 灯光扫过杯沿。）
### 00:05–00:10 · 收尾
“A new day begins.”
（画面 · 杯子放到桌上。）
"""
    scenes = [
        {"scene_id": "a", "label": "新的一天"},
        {"scene_id": "b", "label": "亮灯"},
        {"scene_id": "c", "label": "新增镜头"},
    ]
    assert match_pictures(
        script, [{"scene": "00:00–00:05 · 亮灯"}], scenes, {"a": "A new day begins"}
    ) == {"a": "杯子放到桌上。", "b": "灯光扫过杯沿。"}
    assert match_pictures(script + script, [], scenes, {"a": "A new day begins"}) == {}
    merged = script.replace("（画面 · 灯光", "See the light.\n（画面 · 灯光")
    assert match_pictures(merged, [], scenes, {"a": "See the light.\nA new day begins."}) == {
        "a": "灯光扫过杯沿。 杯子放到桌上。"
    }


def test_one_script_beat_can_describe_two_successive_shots():
    script = """
00:00–00:05 · 开场
“Morning comes. A new day begins.”
（画面 · 前一句：灯光扫过杯沿。后一句：杯子放到桌上。）
"""
    scenes = [{"scene_id": "a"}, {"scene_id": "b"}]
    assert match_pictures(
        script, [], scenes, {"a": "Morning comes.", "b": "A new day begins."}
    ) == {"a": "灯光扫过杯沿。", "b": "杯子放到桌上。"}


def test_dialogue_requires_the_same_complete_recording_inside_the_scene():
    owner, snapshot = uuid4(), uuid4()
    source = {
        "snapshot_id": str(snapshot),
        "snapshot_digest": "digest",
        "source_range": {"start": 0, "end": 90_000},
    }
    fact = {
        "owner_id": owner,
        "digest": "digest",
        "duration_ticks": 90_000,
        "meta": {"transcript": "A new <#0.3#>day begins."},
    }
    clip = {
        "object_kind": "audio",
        "track_role": "dialogue",
        "range_seconds": {"start": 1, "end": 2},
        "range_ticks": {"start": 90_000},
        "clip": {"source": source},
    }
    scene = {"scene_id": "a", "clips": [clip], "range_seconds": {"start": 0, "end": 2}}
    assert scene_dialogue([scene], {snapshot: fact}, owner) == {"a": "A new day begins."}
    assert scene_dialogue([scene], {snapshot: fact}, uuid4()) == {}
    assert scene_dialogue([scene], {snapshot: dict(fact, digest="old")}, owner) == {}
    assert scene_dialogue([scene], {snapshot: dict(fact, duration_ticks=120_000)}, owner) == {}
    clip["range_seconds"]["end"] = 3
    assert scene_dialogue([scene], {snapshot: fact}, owner) == {}
