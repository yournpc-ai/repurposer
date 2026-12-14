"""Ordinary dialogue audio and native captions from a fixed narration word axis."""
from __future__ import annotations

from typing import Any
from uuid import UUID

from app.editing.alignment import NarrationPayload, narration_words, project_word_timings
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
