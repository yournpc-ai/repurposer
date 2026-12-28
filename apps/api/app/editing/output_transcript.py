"""Word positions in a delivered MP4 or live composition, prioritizing proofread subtitles."""

from __future__ import annotations

import re
from typing import Any
from uuid import UUID

from sqlalchemy import select

from app.editing.caption_timing import is_cjk_char, measured_narration_cues, strip_pause_tags
from app.editing.schemas import AudioObject, CompositionContent, SpeechObject, VideoObject
from app.editing.timing import SOURCE_TIMEBASE
from app.models.tables import SourceSnapshot, VideoNarration

_NORMALIZE_RE = re.compile(r"[\s*_~`\"'“”‘’，。！？,.!?;:：；、()（）【】\[\]-]+")
_TOKEN_RE = re.compile(r"[\u3040-\u30ff\u3400-\u9fff\uf900-\ufaff\uac00-\ud7af]|[A-Za-z0-9]+(?:['’-][A-Za-z0-9]+)*|[^\s]")


def _clean_caption_line(text: str) -> str:
    primary = strip_pause_tags(text).replace("**", "").split("\n", 1)[0]
    return re.sub(r"\s+", " ", primary).strip()


def _normalize_compare(text: str) -> str:
    return _NORMALIZE_RE.sub("", text).lower()


def _tokenize_for_timeline(text: str) -> list[str]:
    """Tokenize proofread text into crisp CJK chars / Latin words, attaching trailing punctuation cleanly."""
    raw_tokens = _TOKEN_RE.findall(text)
    if not raw_tokens:
        return []
    merged: list[str] = []
    for tok in raw_tokens:
        if merged and len(tok) == 1 and tok in ",.;:!?，。！？；：、）】》」”’\"')":
            merged[-1] += tok
        elif merged and len(merged[-1]) == 1 and merged[-1] in "（【《「“‘\"'(":
            merged[-1] += tok
        else:
            merged.append(tok)
    return merged


def _distribute_tokens(tokens: list[str], start_s: float, end_s: float, *, cue_id: str | None = None, clip_id: str | None = None) -> list[dict[str, Any]]:
    if not tokens or end_s <= start_s:
        return []
    weights = [max(1.0, len(tok) * (1.2 if any(is_cjk_char(ch) for ch in tok) else 0.7)) for tok in tokens]
    total_w = sum(weights) or float(len(tokens))
    span = end_s - start_s
    cursor = start_s
    out: list[dict[str, Any]] = []
    for tok, w in zip(tokens, weights):
        nxt = min(end_s, cursor + span * (w / total_w))
        item: dict[str, Any] = {
            "text": tok,
            "start": round(cursor, 3),
            "end": round(max(cursor + 0.01, nxt), 3),
        }
        if cue_id:
            item["cue_id"] = cue_id
        if clip_id:
            item["clip_id"] = clip_id
        out.append(item)
        cursor = nxt
    return out


def _extract_emphasis_mask(raw_line: str) -> tuple[str, list[bool]]:
    """Return normalized primary text and per-character emphasis flags from **keyword** spans."""
    primary = strip_pause_tags(raw_line).split("\n", 1)[0]
    chars: list[str] = []
    flags: list[bool] = []
    in_bold = False
    i = 0
    n = len(primary)
    while i < n:
        if i + 1 < n and primary[i] == "*" and primary[i + 1] == "*":
            in_bold = not in_bold
            i += 2
            continue
        norm_ch = _normalize_compare(primary[i])
        if norm_ch:
            for ch in norm_ch:
                chars.append(ch)
                flags.append(in_bold)
        i += 1
    return "".join(chars), flags


def _apply_emphasis_flags(tokens: list[dict[str, Any]], raw_cue_text: str) -> list[dict[str, Any]]:
    """Mark tokens falling inside **keyword** spans with ``emphasis: True`` without altering non-emphasized tokens."""
    if "**" not in raw_cue_text or not tokens:
        return tokens
    norm_line, flags = _extract_emphasis_mask(raw_cue_text)
    if not norm_line or not any(flags):
        return tokens
    cursor = 0
    total = len(norm_line)
    for item in tokens:
        tok_norm = _normalize_compare(item.get("text") or "")
        if not tok_norm:
            continue
        idx = norm_line.find(tok_norm, cursor)
        if idx < 0:
            continue
        end_idx = min(total, idx + len(tok_norm))
        if any(flags[idx:end_idx]):
            item["emphasis"] = True
        cursor = end_idx
    return tokens


def subtitle_words_from_content(content: CompositionContent) -> list[dict[str, Any]]:
    """Extract proofread word-level timeline from composition subtitles (priority 1 truth source)."""
    subtitles = content.timeline.subtitles
    if not subtitles or not subtitles.cues:
        return []
    result: list[dict[str, Any]] = []
    for cue in subtitles.cues:
        clean_text = _clean_caption_line(cue.text)
        if not clean_text:
            continue
        cue_words = cue.words or []
        if cue_words:
            joined_words = "".join(w.text for w in cue_words)
            if _normalize_compare(joined_words) == _normalize_compare(clean_text):
                phrase: list[dict[str, Any]] = []
                for w in cue_words:
                    raw_word = w.text
                    token = raw_word.replace("**", "").strip()
                    if not token:
                        continue
                    a = max(cue.start_s, float(w.start_s))
                    b = min(cue.end_s, max(a + 0.01, float(w.end_s)))
                    if (
                        phrase
                        and not raw_word[:1].isspace()
                        and not is_cjk_char(phrase[-1]["text"][-1])
                        and not is_cjk_char(token[0])
                        and len(token) == 1
                        and token in ",.;:!?，。！？；：、"
                    ):
                        phrase[-1]["text"] += token
                        phrase[-1]["end"] = round(b, 3)
                    else:
                        phrase.append({
                            "text": token,
                            "start": round(a, 3),
                            "end": round(b, 3),
                            "cue_id": cue.cue_id,
                        })
                if phrase:
                    result.extend(_apply_emphasis_flags(phrase, cue.text))
                    continue
        # Cue was proofread/edited or lacks per-word timings: align cleaned caption text cleanly across the cue span.
        tokens = _tokenize_for_timeline(clean_text)
        result.extend(_apply_emphasis_flags(_distribute_tokens(tokens, cue.start_s, cue.end_s, cue_id=cue.cue_id), cue.text))
    return sorted(result, key=lambda item: item["start"])


def composition_words(
    content: CompositionContent,
    facts: dict[UUID, dict[str, Any]],
    owner_id: UUID,
) -> list[dict[str, Any]]:
    """Extract word-level timeline for Live Draft and MP4 views: proofread subtitles first, then dialogue alignments."""
    sub_words = subtitle_words_from_content(content)
    if sub_words:
        return sub_words

    timebase = content.settings.timebase
    result: list[dict[str, Any]] = []
    for track in content.timeline.tracks:
        for clip in track.clips:
            if clip.range.end <= clip.range.start:
                continue
            is_dialogue = track.role in {"dialogue", "voice"} and isinstance(clip.object, (AudioObject, SpeechObject))
            is_spoken_video = isinstance(clip.object, VideoObject) and not clip.object.muted
            if not (is_dialogue or is_spoken_video):
                continue

            clip_start = clip.range.start / timebase
            clip_end = clip.range.end / timebase
            rate = float(getattr(clip, "playback_rate", 1.0) or 1.0)
            src_in = (
                clip.source.source_range.start / SOURCE_TIMEBASE
                if clip.source is not None and clip.source.source_range is not None
                else 0.0
            )
            src_out = (
                clip.source.source_range.end / SOURCE_TIMEBASE
                if clip.source is not None and clip.source.source_range is not None
                else None
            )

            fact = facts.get(clip.source.snapshot_id) if clip.source is not None else None
            raw_words: list[tuple[str, float, float]] = []
            if fact and fact["owner_id"] == owner_id:
                meta = fact.get("meta") or {}
                dur_s = (fact.get("duration_ticks") or 0) / SOURCE_TIMEBASE
                raw_words = _cue_words(meta.get("cues"), dur_s)
                if not raw_words:
                    raw_words = [
                        (str(w["word"]).strip(), float(w["start"]), float(w["end"]))
                        for w in (meta.get("words") or [])
                        if isinstance(w, dict)
                        and isinstance(w.get("word"), str)
                        and w["word"].strip()
                        and isinstance(w.get("start"), (int, float))
                        and isinstance(w.get("end"), (int, float))
                    ]

            if raw_words:
                for token, a, b in raw_words:
                    if src_out is not None:
                        b = min(b, src_out)
                    tl_a = max(clip_start, clip_start + (a - src_in) / rate)
                    tl_b = min(clip_end, clip_start + (b - src_in) / rate)
                    if tl_b > tl_a:
                        result.append({
                            "text": token.strip(),
                            "start": round(tl_a, 3),
                            "end": round(tl_b, 3),
                            "clip_id": clip.clip_id,
                        })
            elif isinstance(clip.object, SpeechObject) and clip.object.text.strip():
                clean_text = _clean_caption_line(clip.object.text)
                tokens = _tokenize_for_timeline(clean_text)
                result.extend(_distribute_tokens(tokens, clip_start, clip_end, clip_id=clip.clip_id))
            elif fact and fact["owner_id"] == owner_id:
                transcript_text = (fact.get("meta") or {}).get("transcript")
                if isinstance(transcript_text, str) and transcript_text.strip():
                    clean_text = _clean_caption_line(transcript_text)
                    tokens = _tokenize_for_timeline(clean_text)
                    result.extend(_distribute_tokens(tokens, clip_start, clip_end, clip_id=clip.clip_id))

    return sorted(result, key=lambda item: item["start"])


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
        and (
            track.get("role") in {"dialogue", "voice"}
            or (clip["object"]["kind"] == "video" and not clip["object"].get("muted"))
        )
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
            if not words and isinstance(meta.get("transcript"), str) and meta["transcript"].strip():
                dur_s = (duration or 0) / SOURCE_TIMEBASE
                if dur_s > 0:
                    clean_text = _clean_caption_line(meta["transcript"])
                    dist = _distribute_tokens(_tokenize_for_timeline(clean_text), 0.0, dur_s)
                    words = [(item["text"], item["start"], item["end"]) for item in dist]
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
