"""Dialogue audio placement and unified multi-clip word-axis subtitle alignment."""
from __future__ import annotations

from difflib import SequenceMatcher
import re
from typing import Any, Sequence
from uuid import UUID

from app.editing.alignment import NarrationPayload, clip_time_at_source_tick, project_word_timings
from app.editing.caption_timing import chunk_timed_words, detect_text_language, format_caption_punctuation
from app.editing.edits import AddClip, AddTrack, BindSource, Op
from app.editing.schemas import (
    AudioObject,
    Clip,
    CompositionContent,
    NarrationAlignmentRef,
    SpeechObject,
    SubtitleCue,
    SubtitleWord,
    TimeRange,
    Track,
)
from app.editing.timing import SOURCE_TIMEBASE, output_ticks_to_source_ticks, source_ticks_to_output_ticks

_SMALL_NUMBER_WORDS: dict[str, str] = {
    "0": "zero", "1": "one", "2": "two", "3": "three", "4": "four",
    "5": "five", "6": "six", "7": "seven", "8": "eight", "9": "nine",
    "10": "ten", "11": "eleven", "12": "twelve", "13": "thirteen",
    "14": "fourteen", "15": "fifteen", "16": "sixteen", "17": "seventeen",
    "18": "eighteen", "19": "nineteen", "20": "twenty",
}
_ALIGN_TOKEN_RE = re.compile(r"[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff]|[a-z0-9]+|[^\W\d_]+", re.UNICODE)
_INLINE_HIGHLIGHT_RE = re.compile(r"\*\*([^*]+)\*\*")


def strip_inline_highlight(text: str) -> str:
    """Strip inline **keyword** emphasis markers without changing underlying words."""
    return _INLINE_HIGHLIGHT_RE.sub(r"\1", text)


def _tokenize_for_alignment(text: str) -> list[str]:
    """Tokenize spoken or subtitle text into normalized Latin words, CJK chars, and small numbers."""
    plain = strip_inline_highlight(text)
    lowered = re.sub(r"(?<=\w)['’](?=\w)", "", plain.lower())
    return [_SMALL_NUMBER_WORDS.get(tok, tok) for tok in _ALIGN_TOKEN_RE.findall(lowered)]


def _extract_timeline_words(
    clip: Clip,
    ruler: dict[str, Any],
    *,
    timebase: int,
) -> list[dict[str, Any]]:
    """Project a single dialogue clip's ruler sentences into absolute timeline seconds."""
    clip_start_s = float(clip.range.start) / float(timebase)
    clip_end_s = float(clip.range.end) / float(timebase)
    out: list[dict[str, Any]] = []
    for sentence in ruler.get("sentences") or []:
        for w in sentence.get("words") or []:
            txt = str(w.get("text") or "").strip()
            if not txt:
                continue
            if not isinstance(clip.object, SpeechObject) and clip.source and clip.source.source_range:
                win = clip.source.source_range
                src_s = int(w.get("source_start_tick", win.start))
                src_e = int(w.get("source_end_tick", src_s))
                if src_e <= win.start or src_s >= win.end:
                    continue
                src_s = max(win.start, min(win.end, src_s))
                src_e = max(src_s, min(win.end, src_e))
                start_s = float(clip_time_at_source_tick(clip, src_s, timebase)) / float(timebase)
                end_s = float(clip_time_at_source_tick(clip, src_e, timebase)) / float(timebase)
            else:
                start_s = float(w.get("start_s", clip_start_s))
                end_s = float(w.get("end_s", start_s))
            start_s = max(clip_start_s, min(clip_end_s, start_s))
            end_s = max(start_s, min(clip_end_s, end_s))
            if end_s <= start_s:
                end_s = min(clip_end_s, start_s + 0.04)
            if end_s > start_s:
                out.append({"text": txt, "start_s": round(start_s, 4), "end_s": round(end_s, 4)})
    return out


def align_subtitle_cues_across_dialogue(
    dialogue_rulers: Sequence[tuple[Clip, dict[str, Any]]],
    *,
    timebase: int,
    lines: Sequence[str] | None = None,
    portrait: bool = False,
) -> list[SubtitleCue]:
    """Build strictly monotonic, non-overlapping SubtitleCues aligned across 1..N dialogue clips.

    - When ``lines`` is omitted, automatically chunks the unified word axis into crisp cues.
    - When ``lines`` is provided (single-line or bilingual ``EN\\n中文`` with optional ``**keyword**``),
      aligns each line's primary line monotonically against the unified word axis via SequenceMatcher,
      interpolates any unmatched spans proportionally, preserves ``**keyword**`` in ``cue.text``,
      and attaches real line-1 ``words`` for optional karaoke highlighting.
    """
    ordered = sorted(dialogue_rulers, key=lambda pair: (pair[0].range.start, pair[0].clip_id))
    unified_words: list[dict[str, Any]] = []
    for clip, ruler in ordered:
        unified_words.extend(_extract_timeline_words(clip, ruler, timebase=timebase))
    unified_words.sort(key=lambda w: (w["start_s"], w["end_s"]))

    if not unified_words:
        raise ValueError("Dialogue clips have no word timings available for subtitle alignment.")

    global_start_s = unified_words[0]["start_s"]
    global_end_s = max(w["end_s"] for w in unified_words)

    if lines is None:
        raw_text = " ".join(w["text"] for w in unified_words)
        language = detect_text_language(raw_text)
        phrases = chunk_timed_words(
            unified_words,
            language=language,
            max_chars=28 if portrait else 42,
            max_words=5 if portrait else 8,
            max_cjk_chars=11 if portrait else 19,
        )
        cues: list[SubtitleCue] = []
        prev_end = 0.0
        cursor = 0
        for idx, phrase in enumerate(phrases):
            count = len(phrase.word_timings)
            if count <= 0:
                continue
            chunk_words = unified_words[cursor : cursor + count]
            cursor += count
            if not chunk_words:
                continue
            s_val = max(prev_end, round(float(chunk_words[0]["start_s"]), 4))
            e_val = round(max(float(w["end_s"]) for w in chunk_words), 4)
            if e_val <= s_val:
                e_val = round(s_val + 0.05, 4)
            raw_chunk = str(phrase.text or "").strip()
            displayed = (format_caption_punctuation(raw_chunk) or raw_chunk).strip()
            if not displayed:
                continue
            sub_words = [
                SubtitleWord(
                    text=(format_caption_punctuation(str(w["text"]).strip()) or str(w["text"]).strip()),
                    start_s=max(s_val, round(float(w["start_s"]), 4)),
                    end_s=max(s_val, min(e_val, round(float(w["end_s"]), 4))),
                )
                for w in chunk_words
                if str(w.get("text") or "").strip()
            ]
            cues.append(
                SubtitleCue(
                    cue_id=f"sub_{idx + 1:03d}",
                    start_s=s_val,
                    end_s=e_val,
                    text=displayed,
                    words=sub_words or None,
                )
            )
            prev_end = e_val
        if not cues:
            raise ValueError("Auto subtitle chunking produced zero cues.")
        return cues

    cleaned_lines = [line.strip() for line in lines if isinstance(line, str) and line.strip()]
    if not cleaned_lines:
        raise ValueError("lines must contain at least one non-empty subtitle line.")

    flat_tokens: list[tuple[str, int]] = []
    for wi, w in enumerate(unified_words):
        for tok in _tokenize_for_alignment(w["text"]):
            flat_tokens.append((tok, wi))

    primary_lines: list[str] = []
    line_tokens: list[tuple[str, int]] = []
    for li, raw_line in enumerate(cleaned_lines):
        first_line = raw_line.splitlines()[0].strip() if raw_line else ""
        primary = first_line or raw_line.strip()
        primary_lines.append(primary)
        for tok in _tokenize_for_alignment(primary):
            line_tokens.append((tok, li))

    matched_word_idxs: list[list[int]] = [[] for _ in cleaned_lines]
    if line_tokens and flat_tokens:
        sm = SequenceMatcher(
            None,
            [t for t, _ in line_tokens],
            [t for t, _ in flat_tokens],
            autojunk=False,
        )
        for ai, bj, size in sm.get_matching_blocks():
            if size == 0:
                continue
            for offset in range(size):
                li = line_tokens[ai + offset][1]
                wi = flat_tokens[bj + offset][1]
                matched_word_idxs[li].append(wi)

    slices: list[tuple[int, int] | None] = [None] * len(cleaned_lines)
    prev_end_idx = -1
    for i, idxs in enumerate(matched_word_idxs):
        if not idxs:
            continue
        s_idx = min(idxs)
        e_idx = max(idxs)
        if e_idx <= prev_end_idx:
            continue
        if s_idx <= prev_end_idx:
            s_idx = prev_end_idx + 1
        slices[i] = (s_idx, e_idx)
        prev_end_idx = e_idx

    starts: list[float | None] = [None] * len(cleaned_lines)
    ends: list[float | None] = [None] * len(cleaned_lines)
    for i, slc in enumerate(slices):
        if slc is None:
            continue
        s_idx, e_idx = slc
        out_s = unified_words[s_idx]["start_s"]
        out_e = max(unified_words[k]["end_s"] for k in range(s_idx, e_idx + 1))
        if out_e > out_s:
            starts[i] = out_s
            ends[i] = out_e
        else:
            slices[i] = None

    # Interpolate unmatched lines proportionally between nearest matched neighbors.
    i = 0
    while i < len(cleaned_lines):
        if starts[i] is not None:
            i += 1
            continue
        run_end = i
        while run_end + 1 < len(cleaned_lines) and starts[run_end + 1] is None:
            run_end += 1
        left = ends[i - 1] if i > 0 and ends[i - 1] is not None else global_start_s
        right = starts[run_end + 1] if run_end + 1 < len(cleaned_lines) and starts[run_end + 1] is not None else global_end_s
        if right <= left:
            right = max(global_end_s, left + 0.1 * (run_end - i + 1))
        weights = [max(1, len(strip_inline_highlight(primary_lines[k]))) for k in range(i, run_end + 1)]
        total_w = sum(weights)
        span = right - left
        cursor = left
        for offset, _w in enumerate(weights):
            idx = i + offset
            is_last = offset == len(weights) - 1
            seg_end = right if is_last else left + span * (sum(weights[: offset + 1]) / total_w)
            seg_end = max(cursor + 0.05, min(right, seg_end)) if span >= 0.05 * len(weights) else cursor + 0.05
            starts[idx] = cursor
            ends[idx] = seg_end
            cursor = seg_end
        i = run_end + 1

    cues: list[SubtitleCue] = []
    prev_out_end = 0.0
    for idx, raw_line in enumerate(cleaned_lines):
        out_s = round(max(prev_out_end, starts[idx] if starts[idx] is not None else prev_out_end), 3)
        out_e = round(ends[idx] if ends[idx] is not None else out_s + 0.2, 3)
        if out_e <= out_s:
            out_e = round(out_s + 0.05, 3)
        slc = slices[idx]
        sub_words: list[SubtitleWord] | None = None
        if slc is not None:
            s_idx, e_idx = slc
            sub_words = [
                SubtitleWord(
                    text=unified_words[k]["text"],
                    start_s=max(out_s, round(unified_words[k]["start_s"], 3)),
                    end_s=max(out_s, min(out_e, round(unified_words[k]["end_s"], 3))),
                )
                for k in range(s_idx, e_idx + 1)
            ]
        cues.append(
            SubtitleCue(
                cue_id=f"sub_{idx + 1:03d}",
                start_s=out_s,
                end_s=out_e,
                text=raw_line,
                words=sub_words,
            )
        )
        prev_out_end = out_e
    return cues


def aligned_dialogue_ops(
    content: CompositionContent, *, clip_id: str, snapshot_id: UUID, snapshot_digest: str,
    alignment, start_ticks: int, end_ticks: int, source_start_ticks: int = 0,
    gain_db: float = 0, captions: bool = False,
    fade_in_seconds: float | None = None, fade_out_seconds: float | None = None,
) -> list[Op]:
    from app.editing.revisions import build_audio_gain_animation, set_subtitles_ops

    if alignment.audio_snapshot_id != snapshot_id or alignment.audio_digest != snapshot_digest:
        raise ValueError("Narration alignment and fixed audio snapshot differ.")
    if alignment.status not in {"READY", "ALIGNED"} or not alignment.content_digest:
        raise ValueError("Narration requires a fixed READY/ALIGNED word axis.")
    payload = NarrationPayload.model_validate(alignment.payload)
    if payload.source_timebase != SOURCE_TIMEBASE:
        raise ValueError("Expected a 90 kHz narration word axis.")
    if not 0 <= start_ticks < end_ticks:
        raise ValueError("Dialogue must fit the current timeline.")
    rate = content.settings.timebase
    remaining = payload.duration_ticks - source_start_ticks
    if remaining <= 0 or source_start_ticks < 0:
        raise ValueError("Dialogue offset is outside the recording.")
    duration = end_ticks - start_ticks
    source_length = (remaining if duration == source_ticks_to_output_ticks(remaining, rate)
                     else output_ticks_to_source_ticks(duration, rate))
    if source_length > remaining or source_ticks_to_output_ticks(source_length, rate) != duration:
        raise ValueError("Dialogue window must fit the recording at original speed.")
    obj_id = f"obj_{clip_id.removeprefix('clp_')}"
    gain_anim = (
        build_audio_gain_animation(
            object_id=obj_id,
            clip_start_ticks=start_ticks,
            clip_end_ticks=end_ticks,
            timebase=rate,
            fps_num=content.settings.fps.num,
            fps_den=content.settings.fps.den,
            fade_in_seconds=fade_in_seconds,
            fade_out_seconds=fade_out_seconds,
        )
        if (fade_in_seconds is not None or fade_out_seconds is not None)
        else None
    )
    clip = Clip(
        clip_id=clip_id, range=TimeRange(start=start_ticks, end=end_ticks), scene_id=None,
        source=dict(snapshot_id=snapshot_id, snapshot_digest=snapshot_digest,
                    source_range=TimeRange(start=source_start_ticks, end=source_start_ticks + source_length)),
        object=AudioObject(kind="audio", object_id=obj_id, gain_db=gain_db,
                           alignment=NarrationAlignmentRef(alignment_id=alignment.id, content_digest=alignment.content_digest,
                                                           audio_snapshot_id=snapshot_id, audio_digest=snapshot_digest)),
        animations=[gain_anim] if gain_anim else [],
    )
    ops: list[Op] = []
    if all(source.snapshot_id != snapshot_id for source in content.sources):
        ops.append(BindSource(op="bind_source", snapshot_id=snapshot_id))
    track = next((t for t in content.timeline.tracks if t.track_id == "trk_dialogue"), None)
    if track is None:
        order = max((t.order for t in content.timeline.tracks if t.kind == "audio"), default=-1) + 1
        ops.append(AddTrack(op="add_track", track=Track(track_id="trk_dialogue", kind="audio",
                                                        role="dialogue", order=order, clips=[])))
    elif (track.kind, track.role) != ("audio", "dialogue"):
        raise ValueError("trk_dialogue must be an audio dialogue track.")
    ops.append(AddClip(op="add_clip", track_id="trk_dialogue", clip=clip))
    if captions:
        ruler = project_word_timings(clip, payload.sentences, timebase=rate)
        cues = align_subtitle_cues_across_dialogue(
            [(clip, ruler)],
            timebase=rate,
            portrait=content.settings.height > content.settings.width,
        )
        if cues:
            sub_ops, _ = set_subtitles_ops(content, cues=cues)
            ops.extend(sub_ops)
    return ops
