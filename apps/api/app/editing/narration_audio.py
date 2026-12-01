"""Ordinary dialogue audio and native captions from a fixed narration word axis."""
from __future__ import annotations

from typing import Any
from uuid import UUID

from app.editing.alignment import NarrationPayload, narration_words, project_word_timings
from app.editing.caption_timing import chunk_timed_words
from app.editing.source_captions import source_caption_clips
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


def narration_audio_ops(
    content: CompositionContent,
    *,
    scene_id: str,
    snapshot_id: UUID,
    snapshot_digest: str,
    alignment: Any,
) -> list[Op]:
    scene = next((item for item in content.scenes if item.scene_id == scene_id), None)
    if scene is None:
        raise ValueError(f"dialogue scene {scene_id!r} does not exist")
    if alignment.audio_snapshot_id != snapshot_id or alignment.audio_digest != snapshot_digest:
        raise ValueError("narration alignment and frozen audio identities differ")
    if alignment.status not in {"READY", "ALIGNED"} or not alignment.content_digest:
        raise ValueError("narration has no fixed word axis")
    payload = NarrationPayload.model_validate(alignment.payload)
    output_duration = source_ticks_to_output_ticks(payload.duration_ticks, content.settings.timebase)
    if output_duration > scene.range.duration:
        raise ValueError("Aligned narration exceeds its Scene; retime the Scene instead of trimming audio")
    duration = payload.duration_ticks
    ops: list[Op] = []
    if snapshot_id not in {binding.snapshot_id for binding in content.sources}:
        ops.append(BindSource(op="bind_source", snapshot_id=snapshot_id))
    dialogue_track = next(
        (track for track in content.timeline.tracks if track.kind == "audio" and track.role == "dialogue"),
        None,
    )
    if dialogue_track is None:
        dialogue_track = Track(
            track_id="trk_dialogue",
            kind="audio",
            role="dialogue",
            order=max((track.order for track in content.timeline.tracks if track.kind == "audio"), default=-1) + 1,
            clips=[],
        )
        ops.append(AddTrack(op="add_track", track=dialogue_track))
    if any(clip.clip_id == f"clp_dialogue_{scene_id}" for track in content.timeline.tracks for clip in track.clips):
        raise ValueError("this exact dialogue clip already exists")
    ops.append(AddClip(
        op="add_clip",
        track_id=dialogue_track.track_id,
        clip=Clip(
            clip_id=f"clp_dialogue_{scene_id}",
            range=TimeRange(start=scene.range.start, end=scene.range.start + output_duration),
            scene_id=scene_id,
            source={
                "snapshot_id": snapshot_id,
                "snapshot_digest": snapshot_digest,
                "source_range": {"start": 0, "end": duration},
            },
            object=AudioObject(kind="audio", object_id=f"obj_dialogue_{scene_id}", gain_db=0),
            animations=[],
        ),
    ))

    caption_track_id = f"trk_narration_caption_{scene_id}"
    if any(track.track_id == caption_track_id for track in content.timeline.tracks):
        raise ValueError(f"caption track {caption_track_id!r} already exists")
    ops.append(AddTrack(
        op="add_track",
        track=Track(
            track_id=caption_track_id, kind="visual", role="caption",
            order=max((track.order for track in content.timeline.tracks if track.kind == "visual"), default=-1) + 1,
            clips=[],
        ),
    ))
    for sentence in payload.sentences:
        clips = source_caption_clips(
            content, scene=scene, source_range=TimeRange(start=0, end=duration), sentence_id=sentence.sentence_id,
            phrases=chunk_timed_words(narration_words(sentence), verbatim=True), prefix="narration_caption",
            snapshot_id=snapshot_id, snapshot_digest=snapshot_digest, alignment=alignment.algorithm,
            narration_alignment_id=alignment.id, narration_content_digest=alignment.content_digest,
        )
        ops.extend(AddClip(op="add_clip", track_id=caption_track_id, clip=clip) for clip in clips)
    return ops


def aligned_caption_cues(clip: Clip, ruler: dict, *, timebase: int, alignment=None) -> list[dict]:
    """Create native subtitle cues from the same absolute word edges exposed to the editor."""
    cues = []
    for sentence in ruler["sentences"]:
        words = sentence["words"]
        first = 0
        # Keep long acoustic gaps clear even inside one grammatical sentence.
        boundaries = [i for i in range(1, len(words)) if words[i]["gap_before_s"] >= 1.0]
        for boundary in [*boundaries, len(words)]:
            for phrase in chunk_timed_words(words[first:boundary], verbatim=True):
                count = len(phrase.word_timings)
                tokens = words[first:first + count]
                first += count
                raw = "".join(w["text"] for w in tokens)
                leading = len(raw) - len(raw.lstrip())
                text_start = tokens[0]["text_offset"] + leading
                start = seconds_to_ticks(tokens[0]["start_s"], timebase)
                end = seconds_to_ticks(max(w["end_s"] for w in tokens), timebase)
                if end <= start or not phrase.text:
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
                        source_text_digest=speech_text_digest(phrase.text),
                    )
                timings = []
                for word in tokens:
                    token = word["text"]
                    offset = word["text_offset"] - text_start
                    timings.append({
                        "start_s": (seconds_to_ticks(word["start_s"], timebase) - start) / timebase,
                        "end_s": (seconds_to_ticks(word["end_s"], timebase) - start) / timebase,
                        "text_start": offset + len(token) - len(token.lstrip()),
                        "text_end": offset + len(token.rstrip()),
                    })
                cues.append({"sentence_id": sentence["sentence_id"], "text": phrase.text, "output_start": start,
                             "output_end": end, "caption": derivation, "word_timings": timings})
    return cues


def aligned_dialogue_ops(
    content: CompositionContent, *, clip_id: str, snapshot_id: UUID, snapshot_digest: str,
    alignment, start_ticks: int, end_ticks: int, source_start_ticks: int = 0,
    gain_db: float = 0, captions: bool = False,
) -> list[Op]:
    from app.editing.revisions import insert_aligned_captions_ops
    from app.editing.temporal import timeline_duration

    if alignment.audio_snapshot_id != snapshot_id or alignment.audio_digest != snapshot_digest:
        raise ValueError("Narration alignment and fixed audio snapshot differ.")
    if alignment.status not in {"READY", "ALIGNED"} or not alignment.content_digest:
        raise ValueError("Narration requires a fixed READY/ALIGNED word axis.")
    payload = NarrationPayload.model_validate(alignment.payload)
    if payload.source_timebase != SOURCE_TIMEBASE:
        raise ValueError("Expected a 90 kHz narration word axis.")
    if not 0 <= start_ticks < end_ticks <= timeline_duration(content):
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
    clip = Clip(
        clip_id=clip_id, range=TimeRange(start=start_ticks, end=end_ticks), scene_id=None,
        source=dict(snapshot_id=snapshot_id, snapshot_digest=snapshot_digest,
                    source_range=TimeRange(start=source_start_ticks, end=source_start_ticks + source_length)),
        object=AudioObject(kind="audio", object_id=f"obj_{clip_id.removeprefix('clp_')}", gain_db=gain_db,
                           alignment=NarrationAlignmentRef(alignment_id=alignment.id, content_digest=alignment.content_digest,
                                                           audio_snapshot_id=snapshot_id, audio_digest=snapshot_digest)),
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
        cues = aligned_caption_cues(clip, ruler, timebase=rate, alignment=alignment)
        if cues:
            caption_ops, _ = insert_aligned_captions_ops(
                content, audio_clip=clip, cues=cues, id_prefix=clip_id.removeprefix("clp_"), preset_id="karaoke_focus",
            )
            ops.extend(caption_ops)
    return ops
