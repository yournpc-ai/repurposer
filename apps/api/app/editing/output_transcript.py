"""Word positions in a delivered MP4, using its frozen render spec and audio digests."""

from sqlalchemy import select

from app.editing.caption_timing import is_cjk_char, measured_narration_cues
from app.editing.timing import SOURCE_TIMEBASE
from app.models.tables import SourceSnapshot, VideoNarration


def _cue_words(cues, duration):
    words = []
    for cue in cues or []:
        if not cue.get("words"):
            continue
        try:
            measured, = measured_narration_cues([cue], duration)
        except ValueError:
            continue
        phrase = []
        for word in measured["words"]:
            token = word["word"]
            start, end = word["time_begin"] / 1000, word["time_end"] / 1000
            # Provider subwords keep their original whitespace (e.g. "B", "ill", "ions ").
            if phrase and not phrase[-1][0][-1].isspace() and not token[0].isspace() and (
                not is_cjk_char(phrase[-1][0][-1]) and not is_cjk_char(token[0])
            ):
                prev, begin, _ = phrase[-1]
                phrase[-1] = (prev + token, begin, end)
            else:
                phrase.append((token, start, end))
        words.extend(phrase)
    return words


async def output_words(db, owner_id, spec):
    clips = [
        clip for track in (spec or {}).get("tracks", []) for clip in track["clips"]
        if (clip.get("source") or {}).get("digest")
        and (track["role"] == "dialogue" or (clip["object"]["kind"] == "video" and not clip["object"].get("muted")))
    ]
    if not clips:
        return []
    digests = {clip["source"]["digest"] for clip in clips}
    by_digest = {}
    for digest, cues, duration in await db.execute(select(
        VideoNarration.audio_digest, VideoNarration.subtitles, VideoNarration.duration_s,
    ).where(VideoNarration.user_id == owner_id, VideoNarration.audio_digest.in_(digests))):
        words = _cue_words(cues, duration)
        if words:
            by_digest[digest] = words
    missing = digests - by_digest.keys()
    if missing:
        for digest, meta, duration in await db.execute(select(
            SourceSnapshot.digest, SourceSnapshot.meta, SourceSnapshot.duration_ticks,
        ).where(SourceSnapshot.owner_id == owner_id, SourceSnapshot.digest.in_(missing))):
            meta = meta or {}
            words = _cue_words(meta.get("cues"), (duration or 0) / SOURCE_TIMEBASE)
            if not words:
                words = [(w["word"], w["start"], w["end"]) for w in meta.get("words") or []
                         if w.get("word") and isinstance(w.get("start"), (int, float)) and isinstance(w.get("end"), (int, float))]
            if words:
                by_digest[digest] = words

    fps = spec["fps"]["num"] / spec["fps"]["den"]
    result = []
    for clip in clips:
        src = clip["source"]
        offset = (src.get("start_frame") or 0) / fps
        rate = clip.get("playback_rate", 1)
        start, end = clip["start_frame"] / fps, clip["end_frame"] / fps
        source_end = src.get("end_frame")
        for token, a, b in by_digest.get(src["digest"], []):
            if source_end is not None:
                b = min(b, source_end / fps)
            a = max(start, start + (a - offset) / rate)
            b = min(end, start + (b - offset) / rate)
            if b > a:
                result.append({"text": token, "start": a, "end": b, "clip_id": clip["clip_id"]})
    return sorted(result, key=lambda word: word["start"])
