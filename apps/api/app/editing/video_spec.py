"""Compile a CompositionVersion into a video-spec (VIDEO_PROJECT §11).

The spec is the immutable render input: JSON only, QUANTIZED integer frames,
resolved immutable source/font identities and per-file content digests. URL
absolutization remains the pipeline dispatch seam. TextParts and stagger are
expanded here, so the renderer never re-derives text identity or timing.
"""

from __future__ import annotations

import math
import re
from collections.abc import Iterator
from fractions import Fraction
from itertools import groupby
from typing import Any
from uuid import UUID

from app.editing.animation import derive_text_part_families, derive_text_parts
from app.editing.fonts import DISPLAY_DIGESTS, DISPLAY_FONTS, font_resources
from app.editing.schemas import (
    AdjustmentObject,
    Animation,
    AudioObject,
    CaptionDerivation,
    Clip,
    CompositionContent,
    Easing,
    ImageObject,
    ProgramObject,
    SpeechObject,
    TextObject,
    TextSpan,
    TextTreatment,
    VideoObject,
    speech_text_digest,
)
from app.editing.styles import resolve_style_tokens
from app.editing.timing import SOURCE_TIMEBASE, ticks_to_frames

SPEC_FORMAT = 1
# Current production policy, mirrored by apps/render's VIDEO_MAX_FRAMES.
# This is not a permanent Composition schema limit.
VIDEO_MAX_FRAMES = 18000


class CompileError(ValueError):
    """Content that passed validation but cannot compile is a contract bug."""


def _quantize_frames(ticks: int, content: CompositionContent) -> int:
    settings = content.settings
    return ticks_to_frames(ticks, settings.timebase, settings.fps.num, settings.fps.den)


def _compile_easing(easing: Easing) -> dict[str, Any]:
    out: dict[str, Any] = {"kind": easing.kind}
    if easing.params is not None:
        out["params"] = list(easing.params)
    if easing.spring is not None:
        out["spring"] = easing.spring.model_dump(mode="json")
    return out


def _compile_animation(
    anim: Animation,
    content: CompositionContent,
    *,
    text_part_id: str | None = None,
    shift: int = 0,
) -> dict[str, Any]:
    keyframes: list[dict[str, Any]] = []
    seen_frames: set[int] = set()
    for kf in sorted(anim.keyframes, key=lambda item: item.at):
        at = _quantize_frames(kf.at + shift, content)
        if at in seen_frames:
            raise CompileError(f"animation {anim.animation_id}: keyframes collapse at frame {at}")
        seen_frames.add(at)
        keyframes.append(
            {
                "at": at,
                "value": list(kf.value) if isinstance(kf.value, tuple) else kf.value,
                "easing": _compile_easing(kf.easing),
            }
        )
    offset = anim.sample_offset or 0
    offset_frames = _quantize_frames(abs(offset), content) * (-1 if offset < 0 else 1)
    animation_id = (
        anim.animation_id if text_part_id is None else f"{anim.animation_id}:{text_part_id}"
    )
    return {
        "animation_id": animation_id,
        "target_object_id": anim.target_object_id,
        "target_text_part_id": text_part_id,
        "property": anim.property,
        "keyframes": keyframes,
        **({"sample_offset": offset_frames} if offset_frames else {}),
        **({"wiggle": anim.wiggle.model_dump(mode="json")} if anim.wiggle else {}),
        **({"wiggle_range": [_quantize_frames(t + shift, content) for t in anim.wiggle_range]}
           if anim.wiggle_range else {}),
    }


def _compile_animations(clip: Clip, content: CompositionContent) -> list[dict[str, Any]]:
    compiled: list[dict[str, Any]] = []
    for anim in clip.animations:
        if anim.narration_anchor is not None:
            caption = clip.object.caption if isinstance(clip.object, TextObject) else None
            anchor = anim.narration_anchor
            if (
                not isinstance(caption, CaptionDerivation)
                or caption.state != "derived"
                or caption.narration_alignment_id != anchor.alignment_id
                or caption.narration_content_digest != anchor.content_digest
                or caption.speech_object_id != anchor.speech_object_id
            ):
                raise CompileError(
                    f"animation {anim.animation_id}: narration anchor provenance is stale"
                )
        if anim.text_part is None:
            compiled.append(_compile_animation(anim, content))
            continue
        if not isinstance(clip.object, TextObject):
            raise CompileError(f"animation {anim.animation_id}: TextPart target on non-text object")
        parts = {
            part.part_id: part for part in derive_text_parts(clip.object.text, anim.text_part.kind)
        }
        selected = [parts[part_id] for part_id in anim.text_part.part_ids]
        selected.sort(key=lambda part: part.text_range.start)
        for index, part in enumerate(selected):
            compiled.append(
                _compile_animation(
                    anim,
                    content,
                    text_part_id=part.part_id,
                    shift=index * anim.text_part.stagger,
                )
            )
    return compiled


def _visual_extras(obj: Any) -> dict[str, Any]:
    extras: dict[str, Any] = {}
    if getattr(obj, "crop", None) is not None:
        extras["crop"] = obj.crop.model_dump(mode="json")
    if getattr(obj, "frame", None) is not None:
        extras["frame"] = obj.frame.model_dump(mode="json")
    if getattr(obj, "color_grade", None) is not None:
        extras["color_grade"] = obj.color_grade.model_dump(mode="json")
    if getattr(obj, "mask", None) is not None:
        extras["mask"] = obj.mask.model_dump(mode="json")
    if getattr(obj, "visual_fx", None) is not None:
        dumped_fx = obj.visual_fx.model_dump(mode="json")
        if dumped_fx:
            extras["visual_fx"] = dumped_fx
    blur_px = getattr(obj, "blur_px", None)
    if blur_px is not None and blur_px > 0:
        extras["blur_px"] = blur_px
    if getattr(obj, "blend_mode", "normal") != "normal":
        extras["blend_mode"] = obj.blend_mode
    if getattr(obj, "post_process_bypass", False):
        extras["post_process_bypass"] = True
    return extras


def _compile_program_video_slots(
    clip: Clip,
    content: CompositionContent,
    snapshots: dict[UUID, dict],
) -> list[dict[str, Any]]:
    obj = clip.object
    assert isinstance(obj, ProgramObject)
    if not obj.video_slots:
        return []
    settings = content.settings
    bindings = {b.snapshot_id: b.snapshot_digest for b in content.sources}
    seen_names: set[str] = set()
    compiled: list[dict[str, Any]] = []
    for slot in obj.video_slots:
        if slot.name in seen_names:
            raise CompileError(f"Program clip {clip.clip_id} has duplicate video_slot {slot.name!r}")
        seen_names.add(slot.name)
        facts = snapshots.get(slot.source_id)
        if not facts or facts.get("kind") != "video" or not facts.get("storage_key") or not facts.get("digest"):
            raise CompileError(
                f"Program clip {clip.clip_id} video_slot {slot.name!r} has an unresolved video snapshot {slot.source_id}"
            )
        bound_digest = bindings.get(slot.source_id)
        if bound_digest is not None and bound_digest != facts["digest"]:
            raise CompileError(
                f"Program clip {clip.clip_id} video_slot {slot.name!r} digest does not match version binding"
            )
        start_ticks = round(slot.start_seconds * SOURCE_TIMEBASE)
        start_frame = ticks_to_frames(start_ticks, SOURCE_TIMEBASE, settings.fps.num, settings.fps.den)
        entry: dict[str, Any] = {
            "name": slot.name,
            "url": facts["storage_key"],
            "digest": facts["digest"],
            "start_frame": start_frame,
            "playback_rate": slot.playback_rate,
            "loop": slot.loop,
        }
        if slot.end_seconds is not None:
            end_ticks = round(slot.end_seconds * SOURCE_TIMEBASE)
            end_frame = ticks_to_frames(end_ticks, SOURCE_TIMEBASE, settings.fps.num, settings.fps.den)
            entry["end_frame"] = max(start_frame + 1, end_frame)
        compiled.append(entry)
    return compiled


_VALID_AUDIO_ENERGIES = frozenset({"subtle", "medium", "high", "explosive"})


def _compile_audio_object(obj: AudioObject) -> dict[str, Any]:
    out: dict[str, Any] = {"kind": "audio", "object_id": obj.object_id, "gain_db": obj.gain_db}
    if obj.muted:
        out["muted"] = True
    if obj.loop:
        out["loop"] = True
    if obj.pan != 0.0:
        out["pan"] = obj.pan
    if obj.pitch_semitones != 0.0:
        out["pitch_semitones"] = obj.pitch_semitones
    if obj.tone != "none":
        out["tone"] = obj.tone
    if obj.duck_mode is not None:
        out["duck_mode"] = obj.duck_mode
    return out


def _compile_source_acoustics(facts: dict[str, Any]) -> dict[str, Any] | None:
    meta = facts.get("meta") if isinstance(facts.get("meta"), dict) else {}
    origin = meta.get("origin") if isinstance(meta.get("origin"), dict) else {}
    raw = (
        meta.get("acoustics")
        or origin.get("acoustics")
        or meta.get("sfx")
        or meta.get("music")
        or {}
    )
    if not isinstance(raw, dict):
        return None
    out: dict[str, Any] = {}
    for key in ("lufs", "active_db_35ms"):
        val = raw.get(key)
        if isinstance(val, (int, float)) and not isinstance(val, bool) and math.isfinite(val):
            out[key] = float(val)
    peak = raw.get("peak_offset_ms")
    if isinstance(peak, (int, float)) and not isinstance(peak, bool) and math.isfinite(peak) and peak >= 0:
        out["peak_offset_ms"] = float(peak)
    energy = raw.get("energy")
    if isinstance(energy, str) and energy in _VALID_AUDIO_ENERGIES:
        out["energy"] = energy
    return out or None


def _compile_object(
    clip: Clip,
    content: CompositionContent | None = None,
    snapshots: dict[UUID, dict] | None = None,
) -> dict[str, Any]:
    obj = clip.object
    if isinstance(obj, TextObject):
        kinds = {anim.text_part.kind for anim in clip.animations if anim.text_part is not None}
        return {
            "kind": "text",
            "object_id": obj.object_id,
            "text": obj.text,
            "layout": obj.layout.model_dump(mode="json"),
            "style": obj.style.model_dump(mode="json"),
            "transform": obj.transform.model_dump(mode="json"),
            "opacity": obj.opacity,
            "segmentation_version": obj.segmentation_version,
            "layout_version": obj.layout_version,
            **obj.model_dump(mode="json", include=set(TextTreatment.model_fields), exclude_none=True),
            "parts": [
                part.model_dump(mode="json") for part in derive_text_part_families(obj.text, kinds)
            ],
            **_visual_extras(obj),
        }
    if isinstance(obj, ImageObject):
        return {
            "kind": "image",
            "object_id": obj.object_id,
            "layout": obj.layout.model_dump(mode="json"),
            "fit": obj.fit,
            "transform": obj.transform.model_dump(mode="json"),
            "opacity": obj.opacity,
            **_visual_extras(obj),
        }
    if isinstance(obj, AdjustmentObject):
        return {
            "kind": "adjustment",
            "object_id": obj.object_id,
            "layout": obj.layout.model_dump(mode="json"),
            "transform": obj.transform.model_dump(mode="json"),
            "opacity": obj.opacity,
            **({"blur_px": obj.blur_px} if obj.blur_px else {}),
            **({"bloom": obj.bloom} if obj.bloom else {}),
            **_visual_extras(obj),
        }
    if isinstance(obj, ProgramObject):
        video_slots = (
            _compile_program_video_slots(clip, content, snapshots)
            if obj.video_slots and content is not None and snapshots is not None
            else []
        )
        return {
            "kind": "program",
            "object_id": obj.object_id,
            "source": obj.source,
            "sha256": obj.sha256,
            **({"asset_ids": list(obj.asset_ids)} if obj.asset_ids else {}),
            **({"video_slots": video_slots} if video_slots else {}),
            "layout": obj.layout.model_dump(mode="json"),
            "transform": obj.transform.model_dump(mode="json"),
            "opacity": obj.opacity,
            **_visual_extras(obj),
        }
    if isinstance(obj, VideoObject):
        return {
            "kind": "video",
            "object_id": obj.object_id,
            "layout": obj.layout.model_dump(mode="json"),
            "fit": obj.fit,
            "transform": obj.transform.model_dump(mode="json"),
            "opacity": obj.opacity,
            "gain_db": obj.gain_db,
            "muted": obj.muted,
            **({"audio_lead_seconds": obj.audio_lead_seconds} if obj.audio_lead_seconds else {}),
            **({"audio_trail_seconds": obj.audio_trail_seconds} if obj.audio_trail_seconds else {}),
            **_visual_extras(obj),
        }
    if isinstance(obj, AudioObject):
        return _compile_audio_object(obj)
    raise CompileError(f"unsupported object kind {obj.kind!r}")


def _prepared_speech(clip: Clip, speech_media: dict[str, dict]) -> dict:
    speech = clip.object
    assert isinstance(speech, SpeechObject)
    prepared = speech_media.get(speech.object_id)
    if prepared is None:
        raise CompileError(f"clip {clip.clip_id}: speech audio is not prepared")
    request = prepared.get("request") or {}
    expected = {
        "speech_object_id": speech.object_id,
        "text_digest": speech_text_digest(speech.text),
        "provider": speech.provider,
        "model": speech.model,
        "voice_id": speech.voice_id,
        "language": speech.language,
        "gain_db": speech.gain_db,
        "window_ticks": clip.range.duration,
    }
    if any(request.get(key) != value for key, value in expected.items()):
        raise CompileError(f"clip {clip.clip_id}: prepared speech does not match the saved version")
    media = prepared.get("media") or {}
    if not media.get("storage_key") or len(str(media.get("digest") or "")) != 64:
        raise CompileError(f"clip {clip.clip_id}: prepared speech lacks immutable bytes")
    if float(prepared.get("duration_s") or 0) <= 0:
        raise CompileError(f"clip {clip.clip_id}: prepared speech has no decoded duration")
    return prepared


def _compile_speech_clip(
    clip: Clip, content: CompositionContent, speech_media: dict[str, dict]
) -> dict[str, Any]:
    speech = clip.object
    assert isinstance(speech, SpeechObject)
    prepared = _prepared_speech(clip, speech_media)
    settings = content.settings
    start = _quantize_frames(clip.range.start, content)
    reviewed_end = _quantize_frames(clip.range.end, content)
    audio_frames = max(
        1,
        math.ceil(
            float(prepared["duration_s"]) * settings.fps.num / settings.fps.den - 1e-9
        ),
    )
    if start + audio_frames > reviewed_end:
        raise CompileError(f"clip {clip.clip_id}: prepared audio exceeds its reviewed fixed window")
    return {
        "clip_id": clip.clip_id,
        "start_frame": start,
        "end_frame": start + audio_frames,
        "scene_id": clip.scene_id,
        "source": {
            "url": prepared["media"]["storage_key"],
            "digest": prepared["media"]["digest"],
            "start_frame": 0,
            "end_frame": audio_frames,
        },
        "object": {
            "kind": "audio",
            "object_id": speech.object_id,
            "gain_db": speech.gain_db,
        },
        "animations": _compile_animations(clip, content),
    }


def _compile_aligned_speech_clip(
    clip: Clip,
    content: CompositionContent,
    snapshots: dict[UUID, dict],
) -> dict[str, Any]:
    speech = clip.object
    assert isinstance(speech, SpeechObject) and speech.alignment is not None
    if clip.source is None or clip.source.source_range is None:
        raise CompileError(f"clip {clip.clip_id}: aligned speech lacks its fixed source window")
    facts = snapshots.get(clip.source.snapshot_id)
    if (
        facts is None
        or facts["digest"] != clip.source.snapshot_digest
        or clip.source.snapshot_id != speech.alignment.audio_snapshot_id
        or clip.source.snapshot_digest != speech.alignment.audio_digest
    ):
        raise CompileError(f"clip {clip.clip_id}: aligned speech audio identity is not resolved")
    start = _quantize_frames(clip.range.start, content)
    end = _quantize_frames(clip.range.end, content)
    source_start = ticks_to_frames(
        clip.source.source_range.start,
        SOURCE_TIMEBASE,
        content.settings.fps.num,
        content.settings.fps.den,
    )
    return {
        "clip_id": clip.clip_id,
        "start_frame": start,
        "end_frame": end,
        "scene_id": clip.scene_id,
        "source": {
            "url": facts["storage_key"],
            "digest": facts["digest"],
            "start_frame": source_start,
            "end_frame": source_start + end - start,
        },
        "object": {
            "kind": "audio",
            "object_id": speech.object_id,
            "gain_db": speech.gain_db,
        },
        "animations": _compile_animations(clip, content),
    }


def _reviewed_cues(normalized_text: str, cues: list[dict], reviewed_text: str) -> list[dict]:
    from app.editing.caption_timing import strip_pause_tags

    normalized_text = strip_pause_tags(normalized_text)
    reviewed_text = strip_pause_tags(reviewed_text)
    if normalized_text == reviewed_text:
        return [dict(cue) for cue in cues]
    positions: list[int] = []
    for match in re.finditer(r"\S+", reviewed_text):
        if positions:
            positions.append(match.start() - 1)
        positions.extend(range(match.start(), match.end()))
    if " ".join(reviewed_text.split()) != normalized_text or len(positions) != len(normalized_text):
        raise CompileError("speech whitespace mapping does not match its synthesis identity")
    mapped = []
    for cue in cues:
        begin, end = cue["text_begin"], cue["text_end"]
        original_begin = positions[begin]
        original_end = positions[end - 1] + 1
        text = reviewed_text[original_begin:original_end]
        if " ".join(text.split()) != " ".join(cue["text"].split()):
            raise CompileError("speech cue differs from the reviewed narration")
        mapped.append({**cue, "text": text, "text_begin": original_begin, "text_end": original_end})
    return mapped


def _phrase_span_indices(raw: str, displayed: str, source: Iterator[tuple[str, int]], span_at: list[int]) -> list[int]:
    """Consume this phrase once, including punctuation removed for display."""
    positions = []
    for char in raw:
        if char.isspace():
            continue
        item = next(source, None)
        if item is None or item[0] != char:
            raise CompileError("Caption phrase differs from the styled source text")
        positions.append((char, span_at[item[1]]))
    cursor = 0
    indices = []
    for char in displayed:
        if char.isspace():
            indices.append(indices[-1] if indices else positions[0][1])
            continue
        while cursor < len(positions) and positions[cursor][0] != char:
            cursor += 1
        if cursor == len(positions):
            raise CompileError("Formatted caption differs from its source phrase")
        indices.append(positions[cursor][1])
        cursor += 1
    return indices


def _compile_derived_caption(
    clip: Clip, content: CompositionContent, speech_media: dict[str, dict]
) -> list[dict[str, Any]]:
    obj = clip.object
    assert isinstance(obj, TextObject) and isinstance(obj.caption, CaptionDerivation)
    if clip.animations:
        raise CompileError(f"clip {clip.clip_id}: derived cue timing cannot carry old text animations")
    prepared = speech_media.get(obj.caption.speech_object_id)
    if prepared is None:
        raise CompileError(f"clip {clip.clip_id}: linked speech is not prepared")
    request = prepared.get("request") or {}
    if request.get("speech_object_id") != obj.caption.speech_object_id or request.get(
        "text_digest"
    ) != obj.caption.source_text_digest:
        raise CompileError(f"clip {clip.clip_id}: caption and prepared speech versions differ")
    from app.editing.caption_timing import (
        align_translations_to_phrases,
        caption_source_positions,
        format_caption_punctuation,
        split_cue_into_timed_phrases,
    )

    primary = obj.text
    translation = ""
    if " ".join(primary.split()) != prepared["normalized_text"]:
        primary, _, translation = obj.text.partition("\n")
    cues = _reviewed_cues(prepared["normalized_text"], prepared["cues"], primary)
    phrases = [
        phrase for cue in cues
        for phrase in split_cue_into_timed_phrases(cue["text"], cue["time_begin"], cue["time_end"])
    ]
    translations = align_translations_to_phrases([translation], phrases)
    span_at = [i for i, span in enumerate(obj.spans or []) for _ in span.text]
    primary_source = caption_source_positions(primary)
    secondary_source = caption_source_positions(translation, len(primary) + 1)
    settings = content.settings
    clip_start = _quantize_frames(clip.range.start, content)
    clip_end = _quantize_frames(clip.range.end, content)
    compiled = []
    previous_end = clip_start
    for index, (phrase, secondary) in enumerate(zip(phrases, translations, strict=True)):
        start_time = Fraction(str(phrase.time_begin_ms)) * settings.fps.num / (1000 * settings.fps.den)
        end_time = Fraction(str(phrase.time_end_ms)) * settings.fps.num / (1000 * settings.fps.den)
        start = clip_start + math.floor(start_time)
        end = clip_start + math.ceil(end_time)
        start = max(start, previous_end)
        if end <= start:
            end = start + 1
        if start < clip_start or end > clip_end:
            raise CompileError(f"clip {clip.clip_id}: a derived caption escapes its fixed window")
        raw_cue_text = f"{phrase.text}\n{secondary}" if secondary else phrase.text
        displayed = format_caption_punctuation(raw_cue_text) or raw_cue_text
        cue_spans: list[TextSpan] | None = None
        if obj.spans:
            # Format line by line so each translation follows its own source offsets.
            primary_display = format_caption_punctuation(phrase.text)
            secondary_display = format_caption_punctuation(secondary)
            if not primary_display and not secondary_display:
                primary_display, secondary_display = phrase.text, secondary
            indices = _phrase_span_indices(phrase.text, primary_display, primary_source, span_at)
            if primary_display and secondary_display:
                indices.append(span_at[len(primary)])
            indices.extend(_phrase_span_indices(secondary, secondary_display, secondary_source, span_at))
            cue_spans = []
            for span_index, group in groupby(zip(indices, displayed, strict=True), key=lambda pair: pair[0]):
                cue_spans.append(obj.spans[span_index].model_copy(update={"text": "".join(char for _, char in group)}))
        cue_object = obj.model_copy(
            update={
                "object_id": f"{obj.object_id}:cue:{index}",
                "text": displayed,
                "spans": cue_spans,
                "caption": None,
            }
        )
        compiled.append({
            "clip_id": f"{clip.clip_id}:cue:{index}",
            "start_frame": start,
            "end_frame": end,
            "scene_id": clip.scene_id,
            "source": None,
            "object": _compile_object(clip.model_copy(update={"object": cue_object})),
            "animations": [],
            **clip.model_dump(mode="json", include={"primitives", "parent_clip_id", "velocity_blur"}),
        })
        previous_end = end
    if not compiled:
        raise CompileError(f"clip {clip.clip_id}: prepared speech has no caption cues")
    return compiled


def _compile_clip(
    clip: Clip,
    content: CompositionContent,
    snapshots: dict[UUID, dict],
    speech_media: dict[str, dict],
) -> dict[str, Any]:
    if isinstance(clip.object, SpeechObject):
        if clip.object.alignment is not None:
            return _compile_aligned_speech_clip(clip, content, snapshots)
        return _compile_speech_clip(clip, content, speech_media)
    settings = content.settings
    out: dict[str, Any] = {
        "clip_id": clip.clip_id,
        "start_frame": _quantize_frames(clip.range.start, content),
        "end_frame": _quantize_frames(clip.range.end, content),
        "scene_id": clip.scene_id,
        "source": None,
        "object": _compile_object(clip, content, snapshots),
        "animations": _compile_animations(clip, content),
        **clip.model_dump(mode="json", include={"primitives", "source_time_curve", "parent_clip_id", "velocity_blur"}),
        **(
            {
                "playback_rate": clip.playback_rate,
                **({"preserve_pitch": clip.preserve_pitch} if not clip.preserve_pitch else {}),
            }
            if clip.playback_rate != 1.0
            else {}
        ),
    }
    if override := clip.audio_override:
        facts = snapshots.get(override.snapshot_id)
        if facts is None or facts["kind"] != "audio" or facts["digest"] != override.snapshot_digest:
            raise CompileError(f"clip {clip.clip_id}: audio override snapshot is unresolved")
        out["audio_override"] = {
            "url": facts["storage_key"], "digest": facts["digest"],
            **override.model_dump(include={"start_frame", "end_frame"}, exclude_none=True),
        }
    if clip.source_time_curve is not None and not clip.preserve_pitch:
        out["preserve_pitch"] = False
    if clip.source is not None:
        facts = snapshots.get(clip.source.snapshot_id)
        if facts is None or facts["digest"] != clip.source.snapshot_digest:
            raise CompileError(
                f"clip {clip.clip_id}: source snapshot {clip.source.snapshot_id} "
                "is not resolved with a matching digest"
            )
        source: dict[str, Any] = {"url": facts["storage_key"], "digest": facts["digest"]}
        if clip.source.source_range is not None:
            source_start = ticks_to_frames(
                clip.source.source_range.start,
                SOURCE_TIMEBASE,
                settings.fps.num,
                settings.fps.den,
            )
            source["start_frame"] = source_start
            if isinstance(clip.object, (VideoObject, AudioObject)) and clip.source_time_curve is None:
                if isinstance(clip.object, AudioObject) and clip.object.loop:
                    source_end = ticks_to_frames(
                        clip.source.source_range.end,
                        SOURCE_TIMEBASE,
                        settings.fps.num,
                        settings.fps.den,
                    )
                    source["end_frame"] = max(source_start + 1, source_end)
                elif clip.playback_rate == 1.0:
                    # Quantize once, then preserve the exact 1× output duration.
                    # Independently rounding source start/end can otherwise add or
                    # drop a frame and desynchronize the coupled original audio.
                    source["end_frame"] = source_start + out["end_frame"] - out["start_frame"]
                else:
                    source_end = ticks_to_frames(
                        clip.source.source_range.end,
                        SOURCE_TIMEBASE,
                        settings.fps.num,
                        settings.fps.den,
                    )
                    source["end_frame"] = max(source_start + 1, source_end)
            else:
                source["end_frame"] = ticks_to_frames(
                    clip.source.source_range.end,
                    SOURCE_TIMEBASE,
                    settings.fps.num,
                    settings.fps.den,
                )
        if isinstance(clip.object, (AudioObject, VideoObject, SpeechObject)):
            acoustics = _compile_source_acoustics(facts)
            if acoustics is not None:
                source["acoustics"] = acoustics
        out["source"] = source
    return out


def _compile_fonts(content: CompositionContent) -> list[dict[str, Any]]:
    resources: dict[tuple[str, str, str, int], dict[str, Any]] = {}
    for track in content.timeline.tracks:
        for clip in track.clips:
            if not isinstance(clip.object, TextObject):
                continue
            font = clip.object.style.font
            weights = {clip.object.style.weight}
            weights.update(span.weight for span in clip.object.spans or [] if span.weight is not None)
            weights.update(
                int(keyframe.value)
                for animation in clip.animations
                if animation.property == "text.weight"
                for keyframe in animation.keyframes
                if isinstance(keyframe.value, (int, float))
            )
            for resource in font_resources(font.font_id, font.digest, weights):
                key = (
                    resource["font_id"], resource["font_set_digest"],
                    resource["family"], resource["weight"],
                )
                resources[key] = resource
    program_sources: list[str] = []
    for track in content.timeline.tracks:
        for clip in track.clips:
            if isinstance(clip.object, ProgramObject) and isinstance(clip.object.source, str):
                program_sources.append(clip.object.source)
    if program_sources:
        joined_sources = "\n".join(program_sources)
        preload_ids: set[str] = set()
        if any(isinstance(c.object, ProgramObject) for t in content.timeline.tracks for c in t.clips):
            preload_ids.update(("inter", "jetbrains-mono"))
        for fid, face_meta in DISPLAY_FONTS.items():
            if face_meta["family"] in joined_sources:
                preload_ids.add(fid)
        for font_id in sorted(preload_ids):
            for face in font_resources(font_id, DISPLAY_DIGESTS[font_id], set()):
                if face["family"] == DISPLAY_FONTS[font_id]["family"]:
                    resources[(font_id, face["font_set_digest"], face["family"], face["weight"])] = face
        if "Noto Sans SC" in joined_sources:
            from app.editing.fonts import FONT_ID, FONT_SET_DIGEST
            for face in font_resources(FONT_ID, FONT_SET_DIGEST, {400, 700, 900}):
                resources[(FONT_ID, face["font_set_digest"], face["family"], face["weight"])] = face
    return [resources[key] for key in sorted(resources)]


def _compile_rhythm(
    content: CompositionContent,
    snapshots: dict[UUID, dict[str, Any]],
    speech_media: dict[str, dict[str, Any]],
    total_frames: int,
) -> dict[str, Any] | None:
    """Compile composition-timeline rhythm clock (beats, onsets, speech words) from active audio tracks."""
    settings = content.settings
    timebase = settings.timebase
    fps = float(settings.fps.num) / float(settings.fps.den)
    total_s = total_frames / fps
    bpm: float | None = None
    beats_set: set[float] = set()
    onsets_set: set[float] = set()
    speech_words: list[dict[str, Any]] = []

    for track in content.timeline.tracks:
        if track.kind != "audio":
            continue
        for clip in sorted(track.clips, key=lambda c: c.range.start):
            if clip.object.kind not in {"audio", "speech"}:
                continue
            role = track.role
            clip_start_s = float(clip.range.start) / float(timebase)
            clip_end_s = min(total_s, float(clip.range.end) / float(timebase))
            clip_dur_s = clip_end_s - clip_start_s
            if clip_dur_s <= 0:
                continue

            if role == "music" and clip.source:
                facts = snapshots.get(clip.source.snapshot_id) or {}
                meta = facts.get("meta") or {}
                grid = meta.get("beat_grid") or {}
                profile = meta.get("audio_profile") or {}
                src_start_s = (
                    float(clip.source.source_range.start) / float(SOURCE_TIMEBASE)
                    if clip.source.source_range
                    else 0.0
                )
                raw_src_dur = (
                    float(clip.source.source_range.end - clip.source.source_range.start) / float(SOURCE_TIMEBASE)
                    if clip.source.source_range
                    else (float(facts["duration_ticks"]) / float(SOURCE_TIMEBASE) if facts.get("duration_ticks") else clip_dur_s)
                )
                loop_len_s = max(0.5, raw_src_dur)
                raw_bpm = grid.get("bpm")
                if isinstance(raw_bpm, dict) and raw_bpm.get("den"):
                    raw_bpm = float(raw_bpm["num"]) / float(raw_bpm["den"])
                if isinstance(raw_bpm, (int, float)) and raw_bpm > 0 and bpm is None:
                    bpm = round(float(raw_bpm), 2)

                raw_beats = [
                    float(b) / float(SOURCE_TIMEBASE) if grid.get("source_timebase") == SOURCE_TIMEBASE else float(b)
                    for b in (grid.get("beats") or [])
                ]
                if not raw_beats and isinstance(raw_bpm, (int, float)) and raw_bpm > 0:
                    period = 60.0 / float(raw_bpm)
                    max_t = src_start_s + loop_len_s
                    t = 0.0
                    while t < max_t:
                        raw_beats.append(t)
                        t += period

                def _project_points(src_points: list[float], target: set[float]) -> None:
                    loop_idx = 0
                    while loop_idx * loop_len_s < clip_dur_s - 1e-6 and loop_idx < 64:
                        base_out = clip_start_s + loop_idx * loop_len_s
                        for pt in src_points:
                            rel = pt - src_start_s
                            if -1e-6 <= rel < loop_len_s - 1e-6:
                                out_t = base_out + max(0.0, rel)
                                if clip_start_s - 1e-6 <= out_t < clip_end_s - 1e-6:
                                    target.add(round(max(0.0, min(total_s, out_t)), 4))
                        loop_idx += 1

                _project_points(raw_beats, beats_set)
                raw_onsets = [
                    float(o["t"]) for o in (profile.get("onsets") or [])
                    if isinstance(o, dict) and isinstance(o.get("t"), (int, float)) and float(o.get("strength", 1.0)) >= 0.35
                ]
                _project_points(raw_onsets, onsets_set)

            elif role in {"dialogue", "speech"}:
                align_ref = getattr(clip.object, "alignment", None)
                align_id = getattr(align_ref, "alignment_id", None)
                media_info = (
                    speech_media.get(clip.object.object_id)
                    or (speech_media.get(str(align_id)) if align_id else None)
                )
                words = (media_info or {}).get("words") or []
                if not words and clip.source:
                    snap_meta = (snapshots.get(clip.source.snapshot_id) or {}).get("meta") or {}
                    transcript = snap_meta.get("transcript")
                    nested = transcript.get("words") if isinstance(transcript, dict) else None
                    words = nested or snap_meta.get("words") or []
                src_start_s = (
                    float(clip.source.source_range.start) / float(SOURCE_TIMEBASE)
                    if clip.source and clip.source.source_range
                    else 0.0
                )
                for w in words:
                    if not isinstance(w, dict):
                        continue
                    ws = w.get("start_seconds", w.get("start"))
                    we = w.get("end_seconds", w.get("end"))
                    txt = str(w.get("text", w.get("word", ""))).strip()
                    if not txt or not isinstance(ws, (int, float)) or not isinstance(we, (int, float)):
                        continue
                    if clip.source_time_curve or clip.audio_override or clip.playback_rate <= 0:
                        continue
                    os_t = max(clip_start_s, clip_start_s + (float(ws) - src_start_s) / clip.playback_rate)
                    oe_t = min(clip_end_s, clip_start_s + (float(we) - src_start_s) / clip.playback_rate)
                    if oe_t > os_t:
                        speech_words.append({
                            "text": txt,
                            "start_s": round(max(0.0, os_t), 4),
                            "end_s": round(min(total_s, max(os_t, oe_t)), 4),
                        })

    if bpm is None and not beats_set and not onsets_set and not speech_words:
        return None
    rhythm: dict[str, Any] = {
        "beats_s": sorted(beats_set)[:600],
        "onsets_s": sorted(onsets_set)[:600],
    }
    if bpm is not None:
        rhythm["bpm"] = bpm
    if speech_words:
        speech_words.sort(key=lambda item: item["start_s"])
        rhythm["speech_words"] = speech_words[:400]
    return rhythm


def compile_video_spec(
    content: CompositionContent,
    snapshots: dict[UUID, dict],
    *,
    composition_id: UUID,
    version_id: UUID,
    content_digest: str,
    speech_media: dict[str, dict] | None = None,
    playback_ticks: int | None = None,
) -> dict[str, Any]:
    """Compile validated content into the renderer-neutral spec dict."""
    settings = content.settings
    speech_media = speech_media or {}
    total_ticks = max(
        (clip.range.end for track in content.timeline.tracks for clip in track.clips),
        default=0,
    )
    if playback_ticks is not None:
        if playback_ticks < total_ticks:
            raise CompileError("The requested playback ends before a projected clip.")
        total_ticks = playback_ticks
    if total_ticks <= 0:
        raise CompileError("nothing to render: the timeline has no clips")
    total_frames = _quantize_frames(total_ticks, content)
    if total_frames < 1:
        raise CompileError("The playback window must span at least one frame.")
    if total_frames > VIDEO_MAX_FRAMES:
        raise CompileError(
            f"video production supports at most {VIDEO_MAX_FRAMES} frames; "
            f"the timeline has {total_frames}. Shorten the work before production."
        )
    tracks = []
    cue_parents: dict[str, str] = {}
    for track in content.timeline.tracks:
        clips = []
        for clip in sorted(track.clips, key=lambda item: item.range.start):
            if (
                isinstance(clip.object, TextObject)
                and clip.object.caption is not None
                and isinstance(clip.object.caption, CaptionDerivation)
                and clip.object.caption.state == "derived"
                and clip.object.caption.alignment != "faster-whisper-script-v1"
            ):
                cues = _compile_derived_caption(clip, content, speech_media)
                # Every cue shares the same static layout and transform. The original
                # clip ID no longer exists on the wire, so bind followers to one cue.
                cue_parents[clip.clip_id] = cues[0]["clip_id"]
                clips.extend(cues)
            else:
                clips.append(_compile_clip(clip, content, snapshots, speech_media))
        tracks.append(
            {
                "track_id": track.track_id,
                "kind": track.kind,
                "role": track.role,
                "order": track.order,
                "clips": clips,
            }
        )
    from app.editing.transitions import transition_windows
    transitions = transition_windows(content, snapshots)
    by_id = {clip["clip_id"]: clip for track in tracks for clip in track["clips"]}
    if cue_parents:
        for compiled in by_id.values():
            if compiled.get("parent_clip_id") in cue_parents:
                compiled["parent_clip_id"] = cue_parents[compiled["parent_clip_id"]]
    clip_by_id_raw = {c.clip_id: c for track in content.timeline.tracks for c in track.clips}
    for transition in transitions:
        cut = transition["cut_frame"]
        outgoing = by_id[transition["from_clip_id"]]
        incoming = by_id[transition["to_clip_id"]]
        after = transition["end_frame"] - cut
        before = cut - transition["start_frame"]
        outgoing["end_frame"] += after
        incoming["start_frame"] -= before
        if outgoing.get("source") and outgoing["source"].get("end_frame") is not None:
            raw_out = clip_by_id_raw.get(transition["from_clip_id"])
            total_ticks = snapshots[raw_out.source.snapshot_id].get("duration_ticks") if raw_out and raw_out.source else None
            max_end = (
                ticks_to_frames(total_ticks, SOURCE_TIMEBASE, settings.fps.num, settings.fps.den)
                if total_ticks
                else None
            )
            wanted_end = outgoing["source"]["end_frame"] + (max(1, round(after * outgoing.get("playback_rate", 1.0))) if after else 0)
            outgoing["source"]["end_frame"] = min(wanted_end, max_end) if max_end is not None else wanted_end
        if incoming.get("source") and incoming["source"].get("start_frame") is not None:
            wanted_start = incoming["source"]["start_frame"] - (max(1, round(before * incoming.get("playback_rate", 1.0))) if before else 0)
            incoming["source"]["start_frame"] = max(0, wanted_start)
        for animation in incoming["animations"]:
            if "wiggle" in animation and "wiggle_range" not in animation:
                length = incoming["end_frame"] - incoming["start_frame"] - before
                animation["wiggle_range"] = [0, length + animation.get("sample_offset", 0)]
            if "wiggle_range" in animation:
                animation["wiggle_range"] = [t + before for t in animation["wiggle_range"]]
            for keyframe in animation["keyframes"]:
                keyframe["at"] += before
    bindings = {str(b.snapshot_id): b.snapshot_digest for b in content.sources}
    program_assets = {}
    for track in content.timeline.tracks:
        for clip in track.clips:
            if isinstance(clip.object, ProgramObject):
                for sid in clip.object.asset_ids:
                    facts = snapshots.get(UUID(sid))
                    if not facts or facts["kind"] != "image" or bindings.get(sid) != facts["digest"]:
                        raise CompileError(f"Program clip {clip.clip_id} has an unresolved image snapshot {sid}")
                    program_assets[sid] = {"url": facts["storage_key"], "digest": facts["digest"]}
    rhythm = _compile_rhythm(content, snapshots, speech_media, total_frames)
    return {
        "family": "video",
        "format": SPEC_FORMAT,
        "fps": {"num": settings.fps.num, "den": settings.fps.den},
        "width": settings.width,
        "height": settings.height,
        "background": settings.background,
        **({"style": resolve_style_tokens(settings.style)} if settings.style is not None else {}),
        **({"color_grade": settings.color_grade.model_dump(mode="json")} if settings.color_grade is not None else {}),
        **({"post_process": settings.post_process.model_dump(mode="json")} if settings.post_process is not None else {}),
        **({"camera": {
            "perspective": content.camera.perspective,
            "animations": [_compile_animation(a, content) for a in content.camera.animations],
        }} if content.camera else {}),
        **({"rhythm": rhythm} if rhythm is not None else {}),
        "sample_rate": settings.sample_rate,
        "duration_frames": total_frames,
        **({"scene_cuts": [{"scene_id": s.scene_id, "start_frame": _quantize_frames(s.range.start, content)}
                           for s in content.scenes]} if content.scenes and all(s.derived for s in content.scenes) else {}),
        **({"program_assets": program_assets} if program_assets else {}),
        "fonts": _compile_fonts(content),
        "tracks": tracks,
        **({"transitions": transitions} if transitions else {}),
        "provenance": {
            "composition_id": str(composition_id),
            "composition_version_id": str(version_id),
            "content_digest": content_digest,
        },
    }
