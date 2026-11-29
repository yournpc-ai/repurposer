import pytest
from pydantic import ValidationError

from app.chat.editor import MoveClipArgs, TemporalTargetArgs, TrimClipArgs
from app.editing.edits import TemporalEdit
from app.editing.schemas import EditTarget, TimeRange
from app.editing.temporal import apply_temporal_edit
from app.editing.timing import SOURCE_TIMEBASE
from test.support.composition_fixtures import valid_content


def test_edit_targets_and_legacy_arguments():
    assert TemporalTargetArgs(clip_id="c").edit_target() == EditTarget(kind="clip", id="c")
    assert TemporalTargetArgs(scene_id="s").edit_target() == EditTarget(kind="scene", id="s")
    assert TemporalTargetArgs(scene_ids=["s"], clip_ids=["c"]).edit_target() == EditTarget(
        kind="selection", scene_ids=["s"], clip_ids=["c"])
    with pytest.raises(ValidationError):
        TemporalTargetArgs(clip_ids=[])
    legacy = MoveClipArgs(clip_id="c", time=2)
    assert MoveClipArgs(clip_id="c", start_seconds=2) == legacy
    assert legacy.model_dump() == {"clip_id": "c", "time": 2}
    assert TrimClipArgs(clip_id="c", end=2).ripple == "none"


def test_ripple_trim_fits_global_music_source_and_terminal_scene():
    content = valid_content()
    main, title, music = content.timeline.tracks
    title.clips = []
    target = main.clips[0]
    end = 2 * SOURCE_TIMEBASE
    music.clips[0].source.source_range = TimeRange(start=123, end=123 + 4 * SOURCE_TIMEBASE)
    edit = TemporalEdit(op="temporal_edit", action="trim", target=EditTarget(kind="clip", id=target.clip_id),
                        start=0, end=end, ripple="forward", source_policy="crop_1x")
    shortened = apply_temporal_edit(content, edit)
    bed, = shortened.timeline.tracks[-1].clips
    assert bed.range == shortened.scenes[0].range == TimeRange(start=0, end=end)
    assert bed.source.source_range == TimeRange(start=123, end=123 + end)
    assert music.clips[0].range.end == 4 * SOURCE_TIMEBASE


def test_ripple_keeps_a_looped_music_bed_contiguous():
    from app.editing.schemas import Scene

    content = valid_content()
    main, title, music = content.timeline.tracks
    title.clips = []
    step = SOURCE_TIMEBASE
    window = lambda a, b: TimeRange(start=a * step, end=b * step)
    image = main.clips[0]
    content.scenes = [Scene(scene_id=f"s{i}", range=window(i, i + 1)) for i in range(4)]
    main.clips = [image.model_copy(update={"clip_id": f"v{i}", "scene_id": scene.scene_id,
                                          "range": scene.range, "object": image.object.model_copy(
                                              update={"object_id": f"o{i}"})})
                  for i, scene in enumerate(content.scenes)]
    bed = music.clips[0]
    bed.range = bed.source.source_range = window(0, 2)
    music.clips.append(bed.model_copy(deep=True, update={"clip_id": "loop", "range": window(2, 4),
                                                        "object": bed.object.model_copy(update={"object_id": "loop_audio"})}))
    edit = TemporalEdit(op="temporal_edit", action="delete", target=EditTarget(kind="scene", id="s1"),
                        ripple="forward")
    after = apply_temporal_edit(content, edit)
    first, last = after.timeline.tracks[-1].clips
    assert first.range == window(0, 2) and last.range == window(2, 3)
    assert last.source.source_range == window(0, 1)
