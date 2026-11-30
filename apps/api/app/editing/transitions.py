"""Centered transitions over adjacent opaque media or opaque motion blocks, with real source handles."""
from app.editing.schemas import GeneratorObject, ImageObject, MotionBlockObject, Transform, VideoObject, WebObject
from app.editing.timing import SOURCE_TIMEBASE, ticks_to_frames


def transition_windows(content, snapshots):
    settings = content.settings
    frame = lambda ticks: ticks_to_frames(ticks, settings.timebase, settings.fps.num, settings.fps.den)
    rows = []
    used_pairs = set()
    for transition in content.timeline.transitions:
        track = next((track for track in content.timeline.tracks
                      if any(c.clip_id == transition.from_clip_id for c in track.clips)
                      and any(c.clip_id == transition.to_clip_id for c in track.clips)), None)
        if track is None or track.kind != "visual":
            raise ValueError("transition needs two clips on the same visual track")
        a = next(c for c in track.clips if c.clip_id == transition.from_clip_id)
        b = next(c for c in track.clips if c.clip_id == transition.to_clip_id)
        if a.range.end != b.range.start:
            raise ValueError("transition needs adjacent clips; it does not move their cut")
        cut, duration = frame(a.range.end), frame(transition.duration)
        if duration < 2:
            raise ValueError("transition needs at least two output frames")
        start, end = cut-duration//2, cut+(duration-duration//2)
        if start < frame(a.range.start) or end > frame(b.range.end):
            raise ValueError("transition window exceeds its adjacent clips")
        pair = (a.clip_id, b.clip_id)
        if pair in used_pairs:
            raise ValueError("one transition per adjacent pair")
        used_pairs.add(pair)
        for clip, before, after in ((a, 0, end-cut), (b, cut-start, 0)):
            obj = clip.object
            if isinstance(obj, MotionBlockObject):
                if not obj.opaque_backdrop:
                    raise ValueError(
                        "transition on motion_block requires an opaque full-canvas backdrop (show_backdrop=True)"
                    )
            elif not (isinstance(obj, (VideoObject, ImageObject, WebObject))
                      or isinstance(obj, GeneratorObject) and obj.producer == "remotion-project"
                      and obj.output.background != "transparent"):
                raise ValueError("transition currently consumes fixed image/web/video media or opaque visual components")
            box = obj.layout
            if (box.x, box.y, box.width, box.height) != (0, 0, settings.width, settings.height) or obj.fit != "cover":
                raise ValueError("transition requires full-canvas opaque media with cover fit")
            if obj.opacity != 1 or obj.transform != Transform() or any(
                animation.property != "audio.gain" for animation in clip.animations
            ):
                raise ValueError("transition requires opaque full-canvas media without external visual transforms or opacity animation")
            if clip.source and clip.source.source_range:
                src = clip.source.source_range
                total = snapshots[clip.source.snapshot_id].get("duration_ticks")
                source_frame = lambda ticks: ticks_to_frames(ticks, SOURCE_TIMEBASE, settings.fps.num, settings.fps.den)
                rate = clip.playback_rate
                before_src = max(1, round(before * rate)) if before else 0
                after_src = max(1, round(after * rate)) if after else 0
                if source_frame(src.start) < before_src or total is None or source_frame(src.end) + after_src > source_frame(total):
                    raise ValueError("transition needs real source handles; choose a shorter transition or a wider source window")
        if any(row["start_frame"] < end and start < row["end_frame"]
               and set(pair) & {row["from_clip_id"], row["to_clip_id"]} for row in rows):
            raise ValueError("transitions sharing a clip must not overlap")
        rows.append({"transition_id": transition.transition_id, "kind": transition.kind,
                     "from_clip_id": a.clip_id, "to_clip_id": b.clip_id,
                     "start_frame": start, "end_frame": end, "cut_frame": cut})
    return rows
