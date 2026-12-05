"""Keep implicit storyboard scenes synchronized with editorial cuts."""

from bisect import bisect_right
from hashlib import sha256

from app.editing.schemas import CompositionContent, Scene, TimeRange
from app.editing.timing import ticks_to_frames


def derive_scenes(content: CompositionContent) -> None:
    if any(not scene.derived for scene in content.scenes):
        return
    tracks = sorted(content.timeline.tracks, key=lambda t: t.order)
    clips = [clip for track in tracks for clip in track.clips]
    if not clips:
        content.scenes = []
        content.timeline.scene_programs = None
        return
    # Prefer the primary picture, then native titles, then the lowest visual layer.
    visuals = [
        track
        for track in tracks
        if track.kind == "visual" and track.role != "caption" and track.clips
    ]
    primary = next(
        (track for role in ("main", "title") for track in visuals if track.role == role),
        next(iter(visuals), None),
    )
    cuts = {0: "timeline"}
    # A timed drawing placed before the footage owns its cut even when the main
    # picture is subsequently replaced or covers several drawing windows.
    anchors = list(primary.clips) if primary else []
    for track in visuals:
        if track.track_id == "program_surface" and track is not primary:
            anchors.extend(track.clips)
    for clip in anchors:
        if clip.range.start:
            cuts[clip.range.start] = "cut_" + sha256(clip.clip_id.encode()).hexdigest()[:20]
    end = max(c.range.end for c in clips)
    fps = content.settings.fps

    def frame(tick: int) -> int:
        return ticks_to_frames(tick, content.settings.timebase, fps.num, fps.den)

    starts = [0]
    for tick in sorted(cuts)[1:]:
        if frame(starts[-1]) < frame(tick) < frame(end):
            starts.append(tick)
    content.scenes = [
        Scene(scene_id=cuts[start], derived=True, range=TimeRange(start=start, end=stop))
        for start, stop in zip(starts, [*starts[1:], end], strict=True)
    ]
    for track in tracks:
        for clip in track.clips:
            # Global sound and its derived captions keep their shared word ruler across cuts.
            clip.scene_id = (
                None
                if track.kind == "audio" or track.role == "caption"
                else cuts[starts[bisect_right(starts, clip.range.start) - 1]]
            )
    # Removing a cut removes its attached drawing, exactly as removing an explicit scene does.
    if content.timeline.scene_programs:
        ids = {scene.scene_id for scene in content.scenes}
        content.timeline.scene_programs = [
            p for p in content.timeline.scene_programs if p["scene_id"] in ids
        ] or None
