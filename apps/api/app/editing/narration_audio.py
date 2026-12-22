"""Ordinary dialogue audio and native captions from a fixed narration word axis."""
from __future__ import annotations

from difflib import SequenceMatcher
from fractions import Fraction
import re
from typing import Any
from uuid import UUID

from app.editing.alignment import NarrationPayload, clip_time_at_source_tick, narration_words, project_word_timings
from app.editing.caption_timing import chunk_timed_words, detect_text_language, format_caption_punctuation
from app.editing.edits import AddClip, AddTrack, BindSource, Op
from app.editing.schemas import (
    AudioObject,
    CaptionDerivation,
    Clip,
    CompositionContent,
    NarrationAlignmentRef,
    SourceCaptionDerivation,
    SpeechObject,
    TimeRange,
    speech_text_digest,
    Track,
)
from app.editing.timing import SOURCE_TIMEBASE, output_ticks_to_source_ticks, seconds_to_ticks, source_ticks_to_output_ticks

_SMALL_NUMBER_WORDS: dict[str, str] = {
    "0": "zero", "1": "one", "2": "two", "3": "three", "4": "four",
    "5": "five", "6": "six", "7": "seven", "8": "eight", "9": "nine",
    "10": "ten", "11": "eleven", "12": "twelve", "13": "thirteen",
    "14": "fourteen", "15": "fifteen", "16": "sixteen", "17": "seventeen",
    "18": "eighteen", "19": "nineteen", "20": "twenty",
}
_ALIGN_TOKEN_RE = re.compile(r"[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff]|[a-z0-9]+|[^\W\d_]+", re.UNICODE)


def _tokenize_for_alignment(text: str) -> list[str]:
    """Tokenize spoken or caption text into normalized Latin words, CJK chars, and small numbers."""
    lowered = re.sub(r"(?<=\w)['’](?=\w)", "", text.lower())
    return [_SMALL_NUMBER_WORDS.get(tok, tok) for tok in _ALIGN_TOKEN_RE.findall(lowered)]


def _output_tick_to_clamped_source_tick(clip: Clip, output_tick: int, timebase: int) -> int:
    """Inverse of clip_time_at_source_tick, clamped inside the clip's source_range."""
    window = clip.source.source_range
    if isinstance(clip.object, SpeechObject):
        delta_out = max(0, output_tick - clip.range.start)
        src = window.start + output_ticks_to_source_ticks(delta_out, timebase)
    else:
        delta_out = max(0, output_tick - clip.range.start)
        src_delta = round(Fraction(delta_out * SOURCE_TIMEBASE, timebase) * Fraction(str(clip.playback_rate)))
        src = window.start + src_delta
    return max(window.start, min(window.end, int(src)))


def _align_word_timings_to_display(
    tokens: list[dict[str, Any]],
    display_text: str,
    *,
    start: int,
    timebase: int,
    language: str,
) -> list[dict[str, Any]]:
    """Map acoustic word edges onto character offsets in the broadcast-formatted caption."""
    timings: list[dict[str, Any]] = []
    cursor = 0
    length = len(display_text)
    for word in tokens:
        cleaned_tok = format_caption_punctuation(word["text"], language=language).strip()
        if not cleaned_tok:
            continue
        while cursor < length and display_text[cursor].isspace():
            cursor += 1
        at = display_text.find(cleaned_tok, cursor)
        if at < 0:
            lowered_display = display_text.lower()
            lowered_tok = cleaned_tok.lower()
            if len(lowered_display) == length and len(lowered_tok) == len(cleaned_tok):
                at = lowered_display.find(lowered_tok, cursor)
        if at >= 0:
            t_start, t_end = at, at + len(cleaned_tok)
        else:
            visible = [ch for ch in cleaned_tok if not ch.isspace()]
            first_pos: int | None = None
            scan = cursor
            for ch in visible:
                pos = display_text.find(ch, scan)
                if pos < 0:
                    first_pos = None
                    break
                if first_pos is None:
                    first_pos = pos
                scan = pos + 1
            if first_pos is None:
                continue
            t_start, t_end = first_pos, scan
        cursor = t_end
        timings.append({
            "start_s": (seconds_to_ticks(word["start_s"], timebase) - start) / timebase,
            "end_s": (seconds_to_ticks(word["end_s"], timebase) - start) / timebase,
            "text_start": t_start,
            "text_end": t_end,
        })
    return timings


def aligned_caption_cues(
    clip: Clip, ruler: dict, *, timebase: int, alignment=None, portrait: bool = False,
) -> list[dict]:
    """Create native subtitle cues from the same absolute word edges exposed to the editor."""
    cues = []
    chunk_kwargs = (
        {"max_chars": 24, "max_words": 4, "max_cjk_chars": 11, "verbatim": True}
        if portrait
        else {"verbatim": True}
    )
    for sentence in ruler["sentences"]:
        words = sentence["words"]
        first = 0
        # Keep long acoustic gaps clear even inside one grammatical sentence.
        boundaries = [i for i in range(1, len(words)) if words[i]["gap_before_s"] >= 1.0]
        for boundary in [*boundaries, len(words)]:
            for phrase in chunk_timed_words(words[first:boundary], **chunk_kwargs):
                count = len(phrase.word_timings)
                tokens = words[first:first + count]
                first += count
                raw = "".join(w["text"] for w in tokens)
                leading = len(raw) - len(raw.lstrip())
                text_start = tokens[0]["text_offset"] + leading
                start = seconds_to_ticks(tokens[0]["start_s"], timebase)
                end = seconds_to_ticks(max(w["end_s"] for w in tokens), timebase)
                lang = detect_text_language(phrase.text)
                display_text = format_caption_punctuation(phrase.text, language=lang)
                if end <= start or not display_text:
                    continue
                common = dict(
                    alignment=alignment.algorithm if alignment else "faster-whisper-source-v1",
                    narration_alignment_id=alignment.id if alignment else None,
                    narration_content_digest=alignment.content_digest if alignment else None,
                    sentence_id=sentence["sentence_id"],
                )
                if isinstance(clip.object, SpeechObject):
                    whole = phrase.text == clip.object.text and (start, end) == (clip.range.start, clip.range.end)
                    derivation = CaptionDerivation(
                        **common, speech_object_id=clip.object.object_id,
                        source_text_digest=speech_text_digest(clip.object.text),
                        text_start=None if whole else text_start,
                        text_end=None if whole else text_start + len(phrase.text),
                    )
                else:
                    derivation = SourceCaptionDerivation(
                        **common, snapshot_id=clip.source.snapshot_id, snapshot_digest=clip.source.snapshot_digest,
                        source_range=TimeRange(start=tokens[0]["source_start_tick"],
                                               end=max(w["source_end_tick"] for w in tokens)),
                        source_text_digest=speech_text_digest(display_text),
                    )
                timings = _align_word_timings_to_display(
                    tokens, display_text, start=start, timebase=timebase, language=lang,
                )
                cues.append({"sentence_id": sentence["sentence_id"], "text": display_text, "output_start": start,
                             "output_end": end, "caption": derivation, "word_timings": timings})
    return cues


def align_custom_caption_lines(
    clip: Clip, ruler: dict, lines: list[Any], *, timebase: int, alignment=None,
) -> list[dict]:
    """Align director-segmented or bilingual caption lines monotonically to a clip's measured word axis."""
    flat_words: list[tuple[str, dict[str, Any]]] = []
    flat_tokens: list[tuple[str, int]] = []
    for sentence in ruler["sentences"]:
        sid = sentence["sentence_id"]
        for word in sentence["words"]:
            word_idx = len(flat_words)
            flat_words.append((sid, word))
            for tok in _tokenize_for_alignment(word["text"]):
                flat_tokens.append((tok, word_idx))
    if not flat_words:
        raise ValueError("Audio clip has no timed words to align custom caption lines.")

    primary_lines: list[str] = []
    line_tokens: list[tuple[str, int]] = []
    for line_idx, line in enumerate(lines):
        raw_text = line.text
        first_line = raw_text.splitlines()[0].strip() if raw_text else ""
        primary = first_line or raw_text.strip()
        primary_lines.append(primary)
        for tok in _tokenize_for_alignment(primary):
            line_tokens.append((tok, line_idx))

    matched_word_idxs: list[list[int]] = [[] for _ in lines]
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

    # Convert matched word sets into strictly monotonic, non-overlapping [start_idx, end_idx] slices.
    slices: list[tuple[int, int] | None] = [None] * len(lines)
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

    # Compute initial [start, end] output tick bounds for matched lines.
    clip_start = clip.range.start
    clip_end = clip.range.end
    starts: list[int | None] = [None] * len(lines)
    ends: list[int | None] = [None] * len(lines)
    for i, slc in enumerate(slices):
        if slc is None:
            continue
        s_idx, e_idx = slc
        tokens = [flat_words[k][1] for k in range(s_idx, e_idx + 1)]
        if not isinstance(clip.object, SpeechObject) and clip.source and clip.source.source_range:
            win = clip.source.source_range
            src_s = max(win.start, min(win.end, tokens[0]["source_start_tick"]))
            src_e = max(src_s, min(win.end, max(w["source_end_tick"] for w in tokens)))
            out_s = clip_time_at_source_tick(clip, src_s, timebase)
            out_e = clip_time_at_source_tick(clip, src_e, timebase)
        else:
            out_s = max(clip_start, min(clip_end, seconds_to_ticks(tokens[0]["start_s"], timebase)))
            out_e = max(out_s, min(clip_end, seconds_to_ticks(max(w["end_s"] for w in tokens), timebase)))
        if out_e > out_s:
            starts[i] = out_s
            ends[i] = out_e
        else:
            slices[i] = None

    # Interpolate any unmatched lines proportionally between nearest matched neighbors.
    i = 0
    while i < len(lines):
        if starts[i] is not None:
            i += 1
            continue
        run_end = i
        while run_end + 1 < len(lines) and starts[run_end + 1] is None:
            run_end += 1
        left = ends[i - 1] if i > 0 and ends[i - 1] is not None else clip_start
        right = starts[run_end + 1] if run_end + 1 < len(lines) and starts[run_end + 1] is not None else clip_end
        if right <= left:
            # Degenerate zero-gap region: ensure a minimal valid sequential window within the clip bounds.
            count = run_end - i + 1
            right = min(clip_end, left + count)
            if right - left < count:
                left = max(clip_start, right - count)
        weights = [max(1, len(primary_lines[k])) for k in range(i, run_end + 1)]
        total_w = sum(weights)
        span = right - left
        cursor = left
        for offset, w in enumerate(weights):
            idx = i + offset
            is_last = offset == len(weights) - 1
            seg_end = right if is_last else left + round(span * sum(weights[:offset + 1]) / total_w)
            seg_end = max(cursor + 1, min(right, seg_end)) if span >= len(weights) else min(clip_end, cursor + 1)
            starts[idx] = cursor
            ends[idx] = seg_end
            cursor = seg_end
        i = run_end + 1

    # Final pass ensuring strict non-overlapping sequential ranges inside [clip_start, clip_end].
    prev_out_end = clip_start
    cues: list[dict] = []
    for idx, line in enumerate(lines):
        out_s = int(starts[idx] if starts[idx] is not None else prev_out_end)
        out_e = int(ends[idx] if ends[idx] is not None else out_s + 1)
        out_s = max(clip_start, prev_out_end, out_s)
        out_e = min(clip_end, out_e)
        if out_e <= out_s:
            out_e = min(clip_end, out_s + 1)
            if out_e <= out_s:
                out_s = max(clip_start, clip_end - 1)
                out_e = clip_end
        slc = slices[idx]
        if slc is not None:
            s_idx, e_idx = slc
            matched_tokens = [flat_words[k][1] for k in range(s_idx, e_idx + 1)]
            sentence_id = flat_words[s_idx][0]
        else:
            matched_tokens = []
            sentence_id = flat_words[0][0]

        common = dict(
            alignment=alignment.algorithm if alignment else "faster-whisper-source-v1",
            narration_alignment_id=alignment.id if alignment else None,
            narration_content_digest=alignment.content_digest if alignment else None,
            sentence_id=sentence_id,
        )
        primary = primary_lines[idx]
        if isinstance(clip.object, SpeechObject):
            raw_joined = "".join(w["text"] for w in matched_tokens)
            leading = len(raw_joined) - len(raw_joined.lstrip())
            if matched_tokens:
                text_start = matched_tokens[0]["text_offset"] + leading
                text_end = text_start + len(raw_joined.strip())
                if text_end <= text_start:
                    text_start = None
                    text_end = None
            else:
                text_start = None
                text_end = None
            whole = (
                primary == clip.object.text
                and (out_s, out_e) == (clip.range.start, clip.range.end)
            )
            exact_match = False
            if whole:
                exact_match = True
            elif text_start is not None and text_end is not None and text_end <= len(clip.object.text):
                expected_span = clip.object.text[text_start:text_end]
                first_raw = line.text.split("\n", 1)[0]
                allowed = {expected_span, format_caption_punctuation(expected_span)}
                exact_match = line.text in allowed or first_raw in allowed
            derivation = CaptionDerivation(
                **common,
                speech_object_id=clip.object.object_id,
                source_text_digest=speech_text_digest(clip.object.text),
                state="derived" if exact_match else "independent",
                text_start=None if whole else text_start,
                text_end=None if whole else text_end,
            )
        else:
            win = clip.source.source_range
            if matched_tokens:
                src_s = max(win.start, min(win.end, matched_tokens[0]["source_start_tick"]))
                src_e = max(src_s + 1, min(win.end, max(w["source_end_tick"] for w in matched_tokens)))
            else:
                src_s = _output_tick_to_clamped_source_tick(clip, out_s, timebase)
                src_e = _output_tick_to_clamped_source_tick(clip, out_e, timebase)
                if src_e <= src_s:
                    src_e = min(win.end, src_s + 1)
                    if src_e <= src_s:
                        src_s = max(win.start, win.end - 1)
                        src_e = win.end
            out_s = clip_time_at_source_tick(clip, src_s, timebase)
            out_e = clip_time_at_source_tick(clip, src_e, timebase)
            if out_e <= out_s:
                out_e = min(clip_end, out_s + 1)
            derivation = SourceCaptionDerivation(
                **common,
                snapshot_id=clip.source.snapshot_id,
                snapshot_digest=clip.source.snapshot_digest,
                source_range=TimeRange(start=src_s, end=src_e),
                source_text_digest=speech_text_digest(line.text),
            )
        timings = (
            _align_word_timings_to_display(
                matched_tokens, primary, start=out_s, timebase=timebase, language=detect_text_language(primary),
            )
            if matched_tokens
            else []
        )
        cues.append({
            "sentence_id": sentence_id,
            "text": line.text,
            "output_start": out_s,
            "output_end": out_e,
            "caption": derivation,
            "word_timings": timings,
            "spans": getattr(line, "spans", None),
        })
        prev_out_end = out_e
    return cues


def aligned_dialogue_ops(
    content: CompositionContent, *, clip_id: str, snapshot_id: UUID, snapshot_digest: str,
    alignment, start_ticks: int, end_ticks: int, source_start_ticks: int = 0,
    gain_db: float = 0, captions: bool = False,
    fade_in_seconds: float | None = None, fade_out_seconds: float | None = None,
) -> list[Op]:
    from app.editing.revisions import build_audio_gain_animation, insert_aligned_captions_ops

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
        cues = aligned_caption_cues(
            clip,
            ruler,
            timebase=rate,
            alignment=alignment,
            portrait=content.settings.height > content.settings.width,
        )
        if cues:
            caption_ops, _ = insert_aligned_captions_ops(
                content, audio_clip=clip, cues=cues, id_prefix=clip_id.removeprefix("clp_"),
            )
            ops.extend(caption_ops)
    return ops
