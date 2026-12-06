"""Audio-first timelines must still lock SceneProgram scenes with program_surface."""
import hashlib
from uuid import uuid4

import pytest

from app.chat.editor import _ensure_program_surface, _main_visual_end, _stage_scene_program
from app.editing.scenes import derive_scenes
from app.editing.schemas import (
    AudioObject,
    Clip,
    CompositionContent,
    LayoutBox,
    ShapeObject,
    TimeRange,
    Timeline,
    Track,
    VersionSettings,
)
from app.tools.video.programs import SceneProgramArgs

_SOURCE = "export function render({root}){root.replaceChildren()}"


def _audio_first_content(duration_seconds: float = 27.6) -> CompositionContent:
    content = CompositionContent(settings=VersionSettings(width=1920, height=1080))
    end_ticks = round(duration_seconds * content.settings.timebase)
    content.timeline = Timeline(tracks=[
        Track(
            track_id="dialogue_0",
            kind="audio",
            role="dialogue",
            order=0,
            clips=[
                Clip(
                    clip_id="clp_voice",
                    range=TimeRange(start=0, end=end_ticks),
                    object=AudioObject(
                        kind="audio",
                        object_id="obj_voice",
                    ),
                )
            ],
        )
    ])
    derive_scenes(content)
    return content


def _add_overlay_shape(content: CompositionContent, start_sec: float, end_sec: float) -> None:
    rate = content.settings.timebase
    content.timeline.tracks.append(
        Track(
            track_id=f"overlay_{uuid4().hex[:6]}",
            kind="visual",
            role="overlay",
            order=max((t.order for t in content.timeline.tracks if t.kind == "visual"), default=-1) + 1,
            clips=[
                Clip(
                    clip_id=f"clp_shape_{uuid4().hex[:6]}",
                    range=TimeRange(start=round(start_sec * rate), end=round(end_sec * rate)),
                    object=ShapeObject(
                        kind="shape",
                        shape="rect",
                        object_id=f"obj_shape_{uuid4().hex[:6]}",
                        layout=LayoutBox(x=100, y=100, width=200, height=12),
                    ),
                )
            ],
        )
    )
    derive_scenes(content)


@pytest.fixture
def fake_audit(monkeypatch):
    async def audit(args):
        return {
            "scene_id": args.scene_id,
            "module": f"authored-{args.kind}",
            "params": {"source": args.source},
            "sha256": hashlib.sha256(args.source.encode()).hexdigest(),
        }

    monkeypatch.setattr("app.chat.editor.audited_program", audit)


@pytest.mark.asyncio
@pytest.mark.parametrize("pass_window", [True, False])
async def test_audio_first_scene_program_survives_later_overlay_shapes(fake_audit, pass_window):
    content = _audio_first_content(27.6)
    args = SceneProgramArgs(
        kind="canvas2d",
        source=_SOURCE,
        start_seconds=0.0 if pass_window else None,
        end_seconds=27.6 if pass_window else None,
    )
    summary = await _stage_scene_program(content, args, "insert_scene_program", uuid4(), replay=False)
    assert summary["window_seconds"] == [0.0, 27.6]
    assert any(t.track_id == "program_surface" and t.role == "main" and t.order == 0 for t in content.timeline.tracks)

    # Adding a 0.25s decorative underline bar must NOT split or shrink the full-film SceneProgram.
    _add_overlay_shape(content, 0.25, 2.0)
    _add_overlay_shape(content, 4.5, 8.0)
    assert len(content.scenes) == 1
    assert content.scenes[0].scene_id == "timeline"
    assert content.scenes[0].range.start == 0
    assert content.scenes[0].range.end == round(27.6 * content.settings.timebase)
    assert content.timeline.scene_programs and content.timeline.scene_programs[0]["scene_id"] == "timeline"


@pytest.mark.asyncio
async def test_audio_first_multi_scene_program_batch_pins_all_windows(fake_audit):
    content = _audio_first_content(27.6)
    rate = content.settings.timebase
    windows = [(0.0, 10.0), (10.0, 27.6)]
    ids = [uuid4(), uuid4()]
    main_end = _main_visual_end(content)
    for (start_s, end_s), ident in zip(windows, ids, strict=True):
        s_ticks, e_ticks = round(start_s * rate), round(end_s * rate)
        assert s_ticks >= main_end
        _ensure_program_surface(content, start=s_ticks, end=e_ticks, identity=ident)
        main_end = max(main_end, e_ticks)

    summaries = []
    for (start_s, end_s), ident in zip(windows, ids, strict=True):
        args = SceneProgramArgs(kind="canvas2d", source=_SOURCE, start_seconds=start_s, end_seconds=end_s)
        summaries.append(
            await _stage_scene_program(
                content, args, "insert_scene_program", ident, replay=False, surface_prepinned=True
            )
        )
    assert [s["window_seconds"] for s in summaries] == [[0.0, 10.0], [10.0, 27.6]]
    _add_overlay_shape(content, 0.25, 3.0)
    assert len(content.scenes) == 2
    assert [p["scene_id"] for p in content.timeline.scene_programs or []] == [s.scene_id for s in content.scenes]
