"""Keep implicit storyboard scenes synchronized with editorial cuts."""

from bisect import bisect_right
from hashlib import sha256

from app.editing.schemas import CompositionContent, Scene, TimeRange
from app.editing.timing import ticks_to_frames

_GAP_MIN_CLIP_SECONDS = 1.0
_GAP_SNAP_SECONDS = 0.5


def _merged_intervals(intervals: list[tuple[int, int]]) -> list[tuple[int, int]]:
    if not intervals:
        return []
    ordered = sorted(intervals)
    merged = [ordered[0]]
    for start, end in ordered[1:]:
        prev_start, prev_end = merged[-1]
        if start <= prev_end:
            merged[-1] = (prev_start, max(prev_end, end))
        else:
            merged.append((start, end))
    return merged


def _uncovered_gaps(covered: list[tuple[int, int]], total_end: int) -> list[tuple[int, int]]:
    gaps: list[tuple[int, int]] = []
    cursor = 0
    for start, end in covered:
        if start > cursor:
            gaps.append((cursor, min(start, total_end)))
        cursor = max(cursor, end)
    if cursor < total_end:
        gaps.append((cursor, total_end))
    return gaps


def _derive_cut_map(content: CompositionContent) -> tuple[list[int], dict[int, str], int]:
    tracks = sorted(content.timeline.tracks, key=lambda t: t.order)
    clips = [clip for track in tracks for clip in track.clips]
    if not clips:
        return [], {}, 0
    timebase = content.settings.timebase
    end = max(c.range.end for c in clips)
    fps = content.settings.fps

    def frame(tick: int) -> int:
        return ticks_to_frames(tick, timebase, fps.num, fps.den)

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
    cuts: dict[int, str] = {0: "timeline"}
    # A timed drawing placed before the footage owns its cut even when the main
    # picture is subsequently replaced or covers several drawing windows.
    anchors = list(primary.clips) if primary else []
    for track in visuals:
        if track.track_id == "program_surface" and track is not primary:
            anchors.extend(track.clips)
    for clip in anchors:
        if clip.range.start:
            cuts[clip.range.start] = "cut_" + sha256(clip.clip_id.encode()).hexdigest()[:20]

    anchor_starts = [0]
    for tick in sorted(cuts)[1:]:
        if frame(anchor_starts[-1]) < frame(tick) < frame(end):
            anchor_starts.append(tick)

    # Fill uncovered gaps on the primary plane using substantial visual clips
    # (e.g. multi-track overlay/program compositions where main has gaps).
    # Primary-covered intervals are untouched so titles/PiP never shatter a shot.
    min_clip_ticks = int(round(_GAP_MIN_CLIP_SECONDS * timebase))
    snap_ticks = int(round(_GAP_SNAP_SECONDS * timebase))
    covered = _merged_intervals([(c.range.start, c.range.end) for c in anchors])
    gaps = _uncovered_gaps(covered, end)
    gap_candidates: list[tuple[int, str]] = []
    if gaps:
        non_anchor_tracks = [
            track
            for track in visuals
            if track is not primary and track.track_id != "program_surface"
        ]
        for g_start, g_end in gaps:
            if g_end - g_start < min_clip_ticks:
                continue
            for track in non_anchor_tracks:
                for clip in track.clips:
                    if clip.range.end - clip.range.start < min_clip_ticks:
                        continue
                    if g_start <= clip.range.start < g_end:
                        gap_candidates.append(
                            (
                                clip.range.start,
                                "cut_" + sha256(clip.clip_id.encode()).hexdigest()[:20],
                            )
                        )

    starts = list(anchor_starts)
    for tick, scene_id in sorted(gap_candidates, key=lambda item: item[0]):
        if not (frame(0) < frame(tick) < frame(end)):
            continue
        if any(abs(tick - existing) <= snap_ticks for existing in starts):
            continue
        cuts[tick] = scene_id
        starts.append(tick)
    starts.sort()
    return starts, cuts, end


def compute_derived_scenes(content: CompositionContent) -> list[Scene]:
    """Pure read-only projection of implicit scenes without mutating content."""
    if any(not scene.derived for scene in content.scenes):
        return list(content.scenes)
    starts, cuts, end = _derive_cut_map(content)
    if not starts:
        return []
    return [
        Scene(scene_id=cuts[start], derived=True, range=TimeRange(start=start, end=stop))
        for start, stop in zip(starts, [*starts[1:], end], strict=True)
    ]


def derive_scenes(content: CompositionContent) -> None:
    if any(not scene.derived for scene in content.scenes):
        return
    tracks = sorted(content.timeline.tracks, key=lambda t: t.order)
    starts, cuts, end = _derive_cut_map(content)
    if not starts:
        content.scenes = []
        content.timeline.scene_programs = None
        return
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
