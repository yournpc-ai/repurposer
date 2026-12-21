"""Whole-candidate validation for CompositionContent (VIDEO_PROJECT §2.2).

The write door applies the full op batch and then validates the COMPLETE
candidate here — one seat for identity, reference, time and layout law.
Pure: snapshot facts arrive as plain data (the store resolves the rows), so
this module never touches the DB.
"""

from __future__ import annotations

from fractions import Fraction
import re
from uuid import UUID

from app.editing.alignment import clip_time_at_source_tick
from app.editing.animation import derive_text_parts
from app.editing.sources import video_has_audio_stream
from app.editing.fonts import LAYOUT_VERSION, SEGMENTATION_VERSION, font_resources
from app.editing.schemas import (
    AdjustmentObject,
    Animation,
    AudioObject,
    Clip,
    CompositionContent,
    ImageObject,
    ProgramObject,
    ShapeObject,
    CaptionDerivation,
    SourceCaptionDerivation,
    SpeechObject,
    TextObject,
    VideoObject,
    speech_text_digest,
)
from app.editing.timing import SOURCE_TIMEBASE, frames_to_ticks, quantize_ticks, source_ticks_to_output_ticks, ticks_to_frames

SnapshotFacts = dict[UUID, dict]


class ValidationProblems(list[str]):
    """Messages stay backward-compatible; indexed metadata feeds correction."""

    def __init__(self):
        super().__init__()
        self.issues: dict[int, dict] = {}


class ContentValidationError(ValueError):
    """The candidate version breaks content law; the batch never lands."""

    def __init__(self, problems: list[str]):
        self.problems = list(problems)
        metadata = getattr(problems, "issues", {})
        self.issues = []
        for index, problem in enumerate(self.problems):
            issue = dict(metadata.get(index, {}))
            issue.setdefault("loc", [])
            issue.setdefault("type", "content_validation")
            issue.setdefault("msg", problem)
            self.issues.append(issue)
        super().__init__("; ".join(self.problems))


def _fail(
    problems: list[str],
    msg: str,
    *,
    entity: dict | None = None,
    relation: str | None = None,
    field_path: list[str | int] | None = None,
    operation_path: list[str | int] | None = None,
) -> None:
    index = len(problems)
    problems.append(msg)
    if isinstance(problems, ValidationProblems) and (
        entity or relation or field_path or operation_path
    ):
        problems.issues[index] = {
            "loc": [], "type": relation or "content_validation", "msg": msg,
            **({"relation": relation} if relation else {}),
            **({"entity": entity} if entity else {}),
            **({"field_path": field_path} if field_path else {}),
            **({"operation_path": operation_path} if operation_path else {}),
        }


def _validate_capture_snapshot(snapshot_id: UUID, facts: dict, problems: list[str]) -> None:
    """Validate every captured view without requiring failed peers to exist."""
    del snapshot_id
    meta = facts.get("meta") or {}
    plan = meta.get("capture_plan") or {}
    views = meta.get("views") or []
    by_id = {str(view.get("view_id")): view for view in views}
    states = {str(state.get("state_id")): state for state in plan.get("states") or []}
    artifacts = list(plan.get("artifacts") or [])
    for view in views:
        view_id = str(view.get("view_id"))
        matches = [
            artifact for artifact in artifacts
            if (
                str(artifact.get("artifact_id") or "") == view_id
                or (
                    artifact.get("output_id") is not None
                    and artifact.get("output_id") == view.get("output_id")
                )
            )
            and artifact.get("state_id") == view.get("state_id")
            and artifact.get("role") == view.get("artifact_role")
        ]
        if len(matches) != 1:
            _fail(problems, f"web view {view_id}: captured output has no unique plan lineage")
            continue
        artifact = matches[0]
        if view.get("paired_view_id") != artifact.get("paired_view_id"):
            _fail(problems, f"web view {view_id}: paired view differs from its plan")
        if not view.get("storage_key") or not re.fullmatch(r"[0-9a-f]{64}", str(view.get("digest") or "")):
            _fail(problems, f"web view {view_id}: captured output lacks immutable bytes/digest")
        state = states.get(str(view.get("state_id") or ""))
        if state is None or view.get("actions") != state.get("actions"):
            _fail(problems, f"web view {view_id}: route/action provenance does not match its state")
        if not view.get("route") or not isinstance(view.get("page_height"), int):
            _fail(problems, f"web view {view_id}: route or post-state page height is absent")
        target_id = view.get("target_element_id")
        if target_id:
            target = next((e for e in view.get("elements") or [] if str(e.get("id")) == str(target_id)), None)
            if target is None:
                _fail(problems, f"web view {view_id}: selected element {target_id} is absent")
            elif not target.get("css_box") or not target.get("pixel_box"):
                _fail(problems, f"web view {view_id}: selected element lacks post-state CSS/pixel boxes")
            if not isinstance(view.get("region_text"), str) or not isinstance(view.get("region_text_truncated"), bool):
                _fail(problems, f"web view {view_id}: selected region text/truncation fact is absent")
        pair_id = view.get("paired_view_id")
        if not pair_id:
            continue
        pair = by_id.get(str(pair_id))
        if pair is None:
            continue
        if view.get("route") != pair.get("route") or view.get("source_y") != pair.get("source_y"):
            _fail(problems, f"web view {view_id}: paired views differ in route or measured scroll")
        if (view.get("css_width"), view.get("css_height")) != (pair.get("css_width"), pair.get("css_height")):
            _fail(problems, f"web view {view_id}: paired views differ in CSS viewport")
        if view.get("artifact_role") in {"blank_plate", "cutout"}:
            if view.get("state_id") != pair.get("state_id"):
                _fail(problems, f"web view {view_id}: plate/cutout pair crosses states")
            if view.get("device_scale_factor") != pair.get("device_scale_factor"):
                _fail(problems, f"web view {view_id}: plate/cutout pair crosses capture scales")
            if target_id:
                own = next((e for e in view.get("elements") or [] if str(e.get("id")) == str(target_id)), None)
                other = next((e for e in pair.get("elements") or [] if str(e.get("id")) == str(target_id)), None)
                if own and other and (own.get("css_box") != other.get("css_box") or own.get("full_css_box") != other.get("full_css_box")):
                    _fail(problems, f"web view {view_id}: plate/cutout coordinates differ from the populated view")


def _validate_clip_source(
    clip: Clip, content: CompositionContent, snapshots: SnapshotFacts, problems: list[str]
) -> None:
    obj = clip.object
    src = clip.source
    if isinstance(obj, (TextObject, ShapeObject, AdjustmentObject, ProgramObject)):
        if src is not None:
            _fail(problems, f"clip {clip.clip_id}: {obj.kind} objects take no media source")
        if isinstance(obj, ProgramObject):
            seen_slots: set[str] = set()
            for slot in obj.video_slots:
                if slot.name in seen_slots:
                    _fail(problems, f"clip {clip.clip_id}: duplicate program video_slot name {slot.name!r}")
                seen_slots.add(slot.name)
                slot_facts = snapshots.get(slot.source_id)
                if slot_facts is None:
                    _fail(
                        problems,
                        f"clip {clip.clip_id}: video_slot {slot.name!r} snapshot {slot.source_id} does not exist",
                    )
                    continue
                if slot_facts.get("kind") != "video":
                    _fail(
                        problems,
                        f"clip {clip.clip_id}: video_slot {slot.name!r} requires a video snapshot, got {slot_facts.get('kind')!r}",
                    )
            return
        if isinstance(obj, (ShapeObject, AdjustmentObject)):
            return
        if obj.segmentation_version != SEGMENTATION_VERSION:
            _fail(problems, f"clip {clip.clip_id}: unsupported text segmentation version")
        if obj.layout_version != LAYOUT_VERSION:
            _fail(problems, f"clip {clip.clip_id}: unsupported text layout version")
        try:
            font_resources(obj.style.font.font_id, obj.style.font.digest, {obj.style.weight})
        except ValueError as exc:
            _fail(problems, f"clip {clip.clip_id}: {exc}")
        return
    if isinstance(obj, AudioObject) and obj.alignment is not None and (
        src is None or src.snapshot_id != obj.alignment.audio_snapshot_id
        or src.snapshot_digest != obj.alignment.audio_digest
    ):
        _fail(problems, f"clip {clip.clip_id}: audio alignment and snapshot differ")
    if isinstance(obj, SpeechObject):
        if clip.playback_rate != 1.0:
            _fail(problems, f"clip {clip.clip_id}: speech clips do not support playback_rate != 1.0")
        if obj.alignment is None:
            if src is not None:
                _fail(problems, f"clip {clip.clip_id}: pending speech has no bound media source")
            return
        if src is None:
            _fail(problems, f"clip {clip.clip_id}: source-aligned speech requires its audio snapshot")
            return
        if (
            src.snapshot_id != obj.alignment.audio_snapshot_id
            or src.snapshot_digest != obj.alignment.audio_digest
        ):
            _fail(problems, f"clip {clip.clip_id}: speech alignment and audio snapshot differ")
    if src is None:
        _fail(problems, f"clip {clip.clip_id}: {obj.kind} objects require a source")
        return

    binding = next((b for b in content.sources if b.snapshot_id == src.snapshot_id), None)
    if binding is None:
        _fail(
            problems,
            f"clip {clip.clip_id}: source snapshot {src.snapshot_id} is not bound in this version",
        )
        return
    if binding.snapshot_digest != src.snapshot_digest:
        _fail(problems, f"clip {clip.clip_id}: source digest does not match the version binding")

    facts = snapshots.get(src.snapshot_id)
    if facts is None:
        _fail(problems, f"clip {clip.clip_id}: source snapshot {src.snapshot_id} does not exist")
        return
    if facts["digest"] != src.snapshot_digest:
        _fail(problems, f"clip {clip.clip_id}: source digest does not match the snapshot row")

    if isinstance(obj, ImageObject):
        if facts["kind"] != "image":
            _fail(
                problems,
                f"clip {clip.clip_id}: image object bound to a {facts['kind']} snapshot",
            )
        if src.source_range is not None:
            _fail(problems, f"clip {clip.clip_id}: static sources must not carry source_range")
        return

    if isinstance(obj, (AudioObject, VideoObject)) or (
        isinstance(obj, SpeechObject) and obj.alignment is not None
    ):
        expected_kind = "video" if isinstance(obj, VideoObject) else "audio"
        extracted_audio = isinstance(obj, AudioObject) and facts["kind"] == "video" and video_has_audio_stream(facts.get("meta"))
        if facts["kind"] != expected_kind and not extracted_audio:
            _fail(
                problems,
                f"clip {clip.clip_id}: {expected_kind} object bound to a {facts['kind']} snapshot",
            )
        if src.source_range is None:
            _fail(problems, f"clip {clip.clip_id}: {expected_kind} sources require a source_range",
                  entity={"clip_id": clip.clip_id}, field_path=["source", "source_range"])
            return
        duration = facts.get("duration_ticks")
        if duration is None:
            _fail(problems, f"clip {clip.clip_id}: source snapshot has no probed duration")
            return
        if src.source_range.end > duration:
            _fail(
                problems,
                f"clip {clip.clip_id}: source_range ends past the source's real duration "
                f"({src.source_range.end} > {duration} source ticks) — a 1× clip may not "
                "invent source media",
            )
        if clip.source_time_curve is not None:
            if max(p["source_ticks"] for p in clip.source_time_curve) > duration:
                _fail(problems, f"clip {clip.clip_id}: source time curve exceeds the snapshot's duration")
            return  # The curve supplies the time mapping, including holds, reverse, and nonlinear speed.
        if isinstance(obj, SpeechObject):
            if clip.playback_rate != 1.0:
                _fail(problems, f"clip {clip.clip_id}: speech clips do not support playback_rate != 1.0")
            # Aligned clips and their word anchors quantize absolute source
            # positions before subtracting; use that same Clip-local window.
            source_len = source_ticks_to_output_ticks(
                src.source_range.end, content.settings.timebase
            ) - source_ticks_to_output_ticks(
                src.source_range.start, content.settings.timebase
            )
        else:
            source_len = source_ticks_to_output_ticks(
                src.source_range.duration, content.settings.timebase
            )
        if clip.playback_rate == 1.0:
            if source_len != clip.range.duration:
                _fail(
                    problems,
                    f"clip {clip.clip_id}: source window ({source_len} ticks) and output window "
                    f"({clip.range.duration} ticks) differ — only 1× mapping is supported; source uses SOURCE_TIMEBASE=90000 ticks/s",
                    entity={"clip_id": clip.clip_id}, field_path=["source", "source_range"],
                )
        else:
            expected_ticks = quantize_ticks(Fraction(source_len) / Fraction(str(clip.playback_rate)))
            one_frame_ticks = max(
                1,
                quantize_ticks(
                    Fraction(content.settings.timebase * content.settings.fps.den, content.settings.fps.num)
                ),
            )
            if abs(expected_ticks - clip.range.duration) > one_frame_ticks:
                _fail(
                    problems,
                    f"clip {clip.clip_id}: source window ({source_len} ticks) at {clip.playback_rate}x "
                    f"expects ~{expected_ticks} output ticks, got {clip.range.duration} ticks",
                    entity={"clip_id": clip.clip_id}, field_path=["source", "source_range"],
                )


def _quantized_keys_have_collisions(
    anim: Animation, content: CompositionContent, shift: int
) -> bool:
    settings = content.settings
    frames = [
        ticks_to_frames(kf.at + shift, settings.timebase, settings.fps.num, settings.fps.den)
        for kf in anim.keyframes
    ]
    if anim.wiggle_range:
        start, end = anim.wiggle_range
        clock = (settings.timebase, settings.fps.num, settings.fps.den)
        if ticks_to_frames(start + shift, *clock) >= ticks_to_frames(end + shift, *clock):
            return True
    return len(frames) != len(set(frames))


def _validate_animation(
    clip: Clip,
    anim: Animation,
    content: CompositionContent,
    problems: list[str],
    *,
    animation_index: int,
) -> None:
    obj = clip.object
    clip_ticks = clip.range.duration
    if anim.property.startswith("camera."):
        _fail(problems, f"animation {anim.animation_id}: camera properties belong on camera")
    if anim.target_object_id != obj.object_id:
        _fail(
            problems,
            f"animation {anim.animation_id}: target {anim.target_object_id} is not an object "
            f"of its owning clip {clip.clip_id} (cross-clip targets never resolve)",
        )
    if anim.property == "audio.gain" and not isinstance(obj, (AudioObject, SpeechObject, VideoObject)):
        _fail(problems, f"animation {anim.animation_id}: audio.gain on a non-audio object")
    if anim.property == "path.reveal":
        if not isinstance(obj, ShapeObject) or obj.shape != "path" or not obj.path:
            _fail(
                problems,
                f"animation {anim.animation_id}: path.reveal requires a path shape with non-empty path data",
            )
        if anim.text_part is not None or anim.narration_anchor is not None:
            _fail(
                problems,
                f"animation {anim.animation_id}: path.reveal accepts only whole-object targets",
            )
    if anim.property in {
        "text.letter_spacing", "text.color", "text.stroke_color",
        "text.weight", "text.stroke_width",
    } and not isinstance(obj, TextObject):
        _fail(problems, f"animation {anim.animation_id}: {anim.property} on a non-text object")
    if anim.property != "audio.gain" and isinstance(obj, (AudioObject, SpeechObject)):
        _fail(problems, f"animation {anim.animation_id}: visual property on an audio object")
    if anim.property.startswith("mask.") and getattr(obj, "mask", None) is None and not (clip.primitives and "mask" in clip.primitives):
        _fail(problems, f"animation {anim.animation_id}: {anim.property} requires a mask on the object")
    if anim.property.startswith("color_grade.") and not isinstance(obj, (VideoObject, ImageObject, AdjustmentObject, ProgramObject)):
        _fail(problems, f"animation {anim.animation_id}: {anim.property} requires a video, image, adjustment or program object")
    if anim.narration_anchor is not None:
        anchor = anim.narration_anchor
        caption = obj.caption if isinstance(obj, TextObject) else None
        if (
            not isinstance(caption, CaptionDerivation)
            or caption.state != "derived"
            or caption.narration_alignment_id != anchor.alignment_id
            or caption.narration_content_digest != anchor.content_digest
            or caption.speech_object_id != anchor.speech_object_id
        ):
            _fail(
                problems,
                f"animation {anim.animation_id}: narration anchor provenance does not match its derived caption",
            )
        if anim.text_part is None or anim.property not in {
            "transform.scale", "transform.position", "opacity", "filter.blur",
            "text.color", "text.stroke_color", "text.weight", "text.stroke_width",
        }:
            _fail(
                problems,
                f"animation {anim.animation_id}: narration anchors require a supported TextPart animation",
            )

    seen_at: set[int] = set()
    for keyframe_index, kf in enumerate(anim.keyframes):
        if kf.at in seen_at:
            _fail(problems, f"animation {anim.animation_id}: duplicate keyframe at {kf.at}")
        seen_at.add(kf.at)
        if anim.sample_offset is None and kf.at > clip_ticks:
            _fail(
                problems,
                f"animation {anim.animation_id}: keyframe at {kf.at} is past the clip's "
                f"local duration ({clip_ticks})",
                entity={"clip_id": clip.clip_id, "animation_id": anim.animation_id},
                field_path=[
                    "animations", animation_index, "keyframes", keyframe_index, "at",
                ],
            )
        if anim.property == "transform.position":
            if not isinstance(kf.value, tuple):
                _fail(problems, f"animation {anim.animation_id}: transform.position needs [x, y]")
        elif anim.property in {"transform.corner_tl", "transform.corner_tr", "transform.corner_br", "transform.corner_bl"}:
            if not isinstance(kf.value, tuple) or not (-1.0 <= kf.value[0] <= 2.0 and -1.0 <= kf.value[1] <= 2.0):
                _fail(problems, f"animation {anim.animation_id}: {anim.property} needs [x, y] in [-1, 2]")
        elif anim.property == "mask.center":
            if not isinstance(kf.value, tuple) or not (-0.5 <= kf.value[0] <= 1.5 and -0.5 <= kf.value[1] <= 1.5):
                _fail(problems, f"animation {anim.animation_id}: mask.center needs [x, y] in [-0.5, 1.5]")
        elif anim.property == "mask.size":
            if not isinstance(kf.value, tuple) or not (0.0 <= kf.value[0] <= 2.0 and 0.0 <= kf.value[1] <= 2.0):
                _fail(problems, f"animation {anim.animation_id}: mask.size needs [w, h] in [0, 2]")
        elif anim.property in {"text.color", "text.stroke_color"}:
            if not isinstance(kf.value, str) or re.fullmatch(r"#[0-9a-fA-F]{6}", kf.value) is None:
                _fail(problems, f"animation {anim.animation_id}: {anim.property} needs #RRGGBB")
        else:
            if not isinstance(kf.value, (int, float)) or isinstance(kf.value, bool):
                _fail(problems, f"animation {anim.animation_id}: {anim.property} needs a scalar")
            elif anim.property == "opacity" and not 0 <= kf.value <= 1:
                _fail(problems, f"animation {anim.animation_id}: opacity out of [0, 1]")
            elif anim.property == "path.reveal" and not 0 <= kf.value <= 1:
                _fail(problems, f"animation {anim.animation_id}: path.reveal out of [0, 1]")
            elif anim.property == "transform.scale" and not 0 < kf.value <= 10:
                _fail(problems, f"animation {anim.animation_id}: scale out of (0, 10]")
            elif anim.property == "audio.gain" and not 0 <= kf.value <= 4:
                _fail(problems, f"animation {anim.animation_id}: gain out of [0, 4]")
            elif anim.property == "filter.blur" and not 0 <= kf.value <= 100:
                _fail(problems, f"animation {anim.animation_id}: blur out of [0, 100] px")
            elif anim.property == "filter.motion_blur" and not 0 <= kf.value <= 100:
                _fail(problems, f"animation {anim.animation_id}: motion_blur out of [0, 100] px")
            elif anim.property == "filter.bloom" and not 0 <= kf.value <= 2:
                _fail(problems, f"animation {anim.animation_id}: bloom out of [0, 2]")
            elif anim.property == "filter.anamorphic_streak" and not 0 <= kf.value <= 1:
                _fail(problems, f"animation {anim.animation_id}: anamorphic_streak out of [0, 1]")
            elif anim.property == "color_grade.intensity" and not 0 <= kf.value <= 1:
                _fail(problems, f"animation {anim.animation_id}: color_grade.intensity out of [0, 1]")
            elif anim.property == "color_grade.saturation" and not -1 <= kf.value <= 1:
                _fail(problems, f"animation {anim.animation_id}: color_grade.saturation out of [-1, 1]")
            elif anim.property in {"fx.invert", "fx.thermal", "fx.gradient_map_mix"} and not 0 <= kf.value <= 1:
                _fail(problems, f"animation {anim.animation_id}: {anim.property} out of [0, 1]")
            elif anim.property == "fx.posterize" and not 0 <= kf.value <= 16:
                _fail(problems, f"animation {anim.animation_id}: fx.posterize out of [0, 16]")
            elif anim.property == "fx.hue_rotate" and not -360 <= kf.value <= 360:
                _fail(problems, f"animation {anim.animation_id}: fx.hue_rotate out of [-360, 360]")
            elif anim.property == "fx.fisheye" and not -1 <= kf.value <= 1:
                _fail(problems, f"animation {anim.animation_id}: fx.fisheye out of [-1, 1]")
            elif anim.property == "mask.progress" and not 0 <= kf.value <= 1:
                _fail(problems, f"animation {anim.animation_id}: mask.progress out of [0, 1]")
            elif anim.property == "mask.feather" and not 0 <= kf.value <= 400:
                _fail(problems, f"animation {anim.animation_id}: mask.feather out of [0, 400] px")
            elif anim.property == "text.letter_spacing" and not -0.2 <= kf.value <= 0.5:
                _fail(
                    problems,
                    f"animation {anim.animation_id}: letter spacing out of [-0.2, 0.5] em",
                )
            elif anim.property == "text.weight" and (
                int(kf.value) != kf.value or int(kf.value) not in {400, 500, 600, 700, 800, 900}
            ):
                _fail(problems, f"animation {anim.animation_id}: unsupported text weight")
            elif anim.property == "text.stroke_width" and not 0 <= kf.value <= 64:
                _fail(problems, f"animation {anim.animation_id}: text stroke width out of [0, 64]")
        if (
            anim.property in {"text.color", "text.stroke_color", "text.weight", "text.stroke_width"}
            and kf is not anim.keyframes[-1]
            and kf.easing.kind != "hold"
        ):
            _fail(problems, f"animation {anim.animation_id}: {anim.property} supports hold segments only")

    shifts = [0]
    if anim.text_part is not None:
        if not isinstance(obj, TextObject):
            _fail(problems, f"animation {anim.animation_id}: TextPart target on a non-text object")
            return
        target = anim.text_part
        if len(target.part_ids) != len(set(target.part_ids)):
            _fail(problems, f"animation {anim.animation_id}: duplicate TextPart target")
        parts = {part.part_id: part for part in derive_text_parts(obj.text, target.kind)}
        selected = [parts.get(part_id) for part_id in target.part_ids]
        missing = [part_id for part_id, part in zip(target.part_ids, selected) if part is None]
        if missing:
            _fail(
                problems,
                f"animation {anim.animation_id}: TextPart target(s) {missing} do not match the "
                "current text; re-target explicitly instead of remapping by index",
            )
            return
        ordered = sorted(
            (part for part in selected if part is not None), key=lambda p: p.text_range.start
        )
        shifts = [index * target.stagger for index in range(len(ordered))]
        for shift in shifts:
            if anim.sample_offset is None and anim.keyframes and max(kf.at for kf in anim.keyframes) + shift > clip_ticks:
                _fail(
                    problems,
                    f"animation {anim.animation_id}: staggered keyframes exceed the clip window",
                )
    for shift in shifts:
        if _quantized_keys_have_collisions(anim, content, shift):
            _fail(
                problems,
                f"animation {anim.animation_id}: distinct keyframes collapse onto one output frame",
            )


def source_caption_matches_clip(source: Clip, caption: Clip, timebase: int, *, derived_scenes: bool = False) -> bool:
    derivation = getattr(caption.object, "caption", None)
    if not isinstance(derivation, SourceCaptionDerivation) or not isinstance(source.object, (AudioObject, VideoObject)):
        return False
    src = source.source
    if ((not derived_scenes and source.scene_id != caption.scene_id) or src is None or src.source_range is None
            or src.snapshot_id != derivation.snapshot_id or src.snapshot_digest != derivation.snapshot_digest):
        return False
    ref = getattr(source.object, "alignment", None)
    if ref and (ref.alignment_id != derivation.narration_alignment_id or ref.content_digest != derivation.narration_content_digest):
        return False
    window = derivation.source_range
    return (
        src.source_range.start <= window.start < window.end <= src.source_range.end
        and caption.range.start == clip_time_at_source_tick(source, window.start, timebase)
        and caption.range.end == clip_time_at_source_tick(source, window.end, timebase)
    )


def validate_content(content: CompositionContent, snapshots: SnapshotFacts) -> None:
    """Validate the COMPLETE candidate; raise ContentValidationError listing
    every violation found (one honest report, not the first failure)."""
    problems: list[str] = ValidationProblems()

    for binding in content.sources:
        facts = snapshots.get(binding.snapshot_id)
        if facts and facts.get("kind") == "web" and (facts.get("meta") or {}).get("capture_plan"):
            _validate_capture_snapshot(binding.snapshot_id, facts, problems)

    for label, ids in (
        ("snapshot", [str(b.snapshot_id) for b in content.sources]),
        ("scene", [s.scene_id for s in content.scenes]),
        ("track", [t.track_id for t in content.timeline.tracks]),
        ("clip", [c.clip_id for t in content.timeline.tracks for c in t.clips]),
        ("object", [c.object.object_id for t in content.timeline.tracks for c in t.clips]),
        (
            "animation",
            [
                a.animation_id
                for t in content.timeline.tracks
                for c in t.clips
                for a in c.animations
            ] + ([a.animation_id for a in content.camera.animations] if content.camera else []),
        ),
    ):
        dupes = {item for item in ids if ids.count(item) > 1}
        if dupes:
            _fail(problems, f"duplicate {label} ids: {sorted(dupes)}")

    total_ticks = 0
    scene_ids = {scene.scene_id for scene in content.scenes}
    clips_by_id: dict[str, Clip] = {}

    for track in content.timeline.tracks:
        if track.role in {"voice", "sfx", "foley"} and track.kind != "audio":
            _fail(problems, f"track {track.track_id}: {track.role} is an audio bus")
        seen_orders = [item.order for item in content.timeline.tracks if item.kind == track.kind]
        if seen_orders.count(track.order) > 1:
            _fail(
                problems,
                f"track {track.track_id}: {track.kind} order {track.order} is not unique",
            )
        ordered = sorted(track.clips, key=lambda clip: (clip.range.start, clip.range.end))
        for previous, following in zip(ordered, ordered[1:]):
            if following.range.start < previous.range.end:
                _fail(
                    problems,
                    f"track {track.track_id}: clips {previous.clip_id} and {following.clip_id} "
                    "overlap on one track",
                    entity={
                        "track_id": track.track_id,
                        "clip_ids": [previous.clip_id, following.clip_id],
                        "clip_id": following.clip_id,
                    },
                    relation="same_track_overlap",
                    operation_path=["track_id"],
                )
        for clip in track.clips:
            clips_by_id[clip.clip_id] = clip
            total_ticks = max(total_ticks, clip.range.end)
            if track.kind == "audio" and not isinstance(clip.object, (AudioObject, SpeechObject)):
                _fail(problems, f"clip {clip.clip_id}: non-audio object on an audio track")
            if track.kind == "visual" and isinstance(clip.object, (AudioObject, SpeechObject)):
                _fail(problems, f"clip {clip.clip_id}: audio object on a visual track")
            if isinstance(clip.object, SpeechObject) and track.role not in {"dialogue", "voice"}:
                _fail(problems, f"clip {clip.clip_id}: speech requires a dialogue track")
            if isinstance(clip.object, TextObject) and clip.object.caption is not None:
                if track.kind != "visual" or track.role != "caption":
                    _fail(problems, f"clip {clip.clip_id}: derived captions require a visual caption track")
            if clip.scene_id is not None and clip.scene_id not in scene_ids:
                _fail(problems, f"clip {clip.clip_id}: scene {clip.scene_id} does not exist")
            _validate_clip_source(clip, content, snapshots, problems)
            part_kinds = {
                anim.text_part.kind for anim in clip.animations if anim.text_part is not None
            }
            if "word" in part_kinds and "grapheme" in part_kinds:
                _fail(
                    problems,
                    f"clip {clip.clip_id}: mixed word + grapheme TextPart hierarchy is unsupported",
                )
            seen_targets: set[tuple[str, str | None]] = set()
            for animation_index, anim in enumerate(clip.animations):
                part_ids = anim.text_part.part_ids if anim.text_part is not None else [None]
                for part_id in part_ids:
                    key = (anim.property, part_id)
                    if key in seen_targets:
                        _fail(
                            problems,
                            f"clip {clip.clip_id}: overlapping animations on "
                            f"{anim.target_object_id}.{anim.property} for TextPart {part_id}",
                        )
                    seen_targets.add(key)
                _validate_animation(
                    clip, anim, content, problems, animation_index=animation_index
                )
            if not isinstance(clip.object, (AudioObject, SpeechObject)):
                tf = clip.object.transform
                has_corner_pin = tf.corner_pin is not None or any(
                    a.property.startswith("transform.corner_") for a in clip.animations
                )
                has_euler_tilt = (tf.rotate_x != 0 or tf.rotate_y != 0) or any(
                    a.text_part is None and a.property in {"transform.rotate_x", "transform.rotate_y"}
                    for a in clip.animations
                )
                if has_corner_pin and has_euler_tilt:
                    _fail(
                        problems,
                        f"clip {clip.clip_id}: corner_pin defines an explicit 3D perspective quad "
                        "and cannot be combined with rotate_x/rotate_y",
                    )

    checked: set[str] = set()
    for clip in clips_by_id.values():
        if isinstance(clip.object, (AudioObject, SpeechObject)) and (clip.parent_clip_id or clip.velocity_blur):
            _fail(problems, f"clip {clip.clip_id}: parenting and velocity blur require visual clips")
        cursor = clip
        path: set[str] = set()
        while cursor.parent_clip_id and cursor.clip_id not in checked:
            if cursor.clip_id in path:
                _fail(problems, f"clip {cursor.clip_id}: parent_clip_id cycle or self-reference")
                break
            path.add(cursor.clip_id)
            parent = clips_by_id.get(cursor.parent_clip_id)
            if parent is None or isinstance(parent.object, (AudioObject, SpeechObject)):
                _fail(problems, f"clip {cursor.clip_id}: parent_clip_id must identify a visual clip")
                break
            cursor = parent
        checked.update(path)

    if content.camera:
        for a in content.camera.animations:
            if _quantized_keys_have_collisions(a, content, 0):
                _fail(problems, f"camera {a.property}: keyframes collapse onto one frame")

    speech_clips = {
        clip.object.object_id: clip
        for clip in clips_by_id.values()
        if isinstance(clip.object, SpeechObject)
    }
    for clip in clips_by_id.values():
        mask = getattr(clip.object, "mask", None)
        if mask is not None and mask.shape == "matte":
            if not mask.matte_clip_id:
                _fail(problems, f"clip {clip.clip_id}: matte mask requires matte_clip_id")
            elif mask.matte_clip_id == clip.clip_id:
                _fail(problems, f"clip {clip.clip_id}: matte_clip_id cannot reference itself")
            else:
                matte_clip = clips_by_id.get(mask.matte_clip_id)
                if matte_clip is None:
                    _fail(problems, f"clip {clip.clip_id}: matte_clip_id {mask.matte_clip_id!r} does not exist")
                elif isinstance(matte_clip.object, (AudioObject, SpeechObject)):
                    _fail(problems, f"clip {clip.clip_id}: matte_clip_id {mask.matte_clip_id!r} must be a visual clip")
    for clip in clips_by_id.values():
        if not isinstance(clip.object, TextObject) or clip.object.caption is None:
            continue
        derivation = clip.object.caption
        if isinstance(derivation, SourceCaptionDerivation):
            fact = snapshots.get(derivation.snapshot_id) or {}
            if fact.get("kind") not in {"video", "audio"} or fact.get("digest") != derivation.snapshot_digest:
                _fail(problems, f"clip {clip.clip_id}: source caption identity is invalid")
                continue
            if not any(
                source_caption_matches_clip(candidate, clip, content.settings.timebase, derived_scenes=any(s.derived for s in content.scenes))
                for candidate in clips_by_id.values()
            ):
                _fail(problems, f"clip {clip.clip_id}: ASR caption has no matching source and output window")
            if derivation.state == "derived" and derivation.source_text_digest not in {
                speech_text_digest(clip.object.text), speech_text_digest(clip.object.text.split("\n", 1)[0]),
            }:
                _fail(problems, f"clip {clip.clip_id}: derived source caption has stale text identity")
            if derivation.alignment == "faster-whisper-script-v1" and (
                derivation.narration_alignment_id is None or derivation.narration_content_digest is None
            ):
                _fail(problems, f"clip {clip.clip_id}: narration caption lacks alignment provenance")
            continue
        speech_clip = speech_clips.get(derivation.speech_object_id)
        if speech_clip is None:
            _fail(problems, f"clip {clip.clip_id}: caption speech source does not exist")
            continue
        if clip.scene_id != speech_clip.scene_id and not any(scene.derived for scene in content.scenes):
            _fail(problems, f"clip {clip.clip_id}: caption and speech must belong to the same scene")
        if derivation.state == "derived" and derivation.text_start is None and clip.range != speech_clip.range:
            _fail(problems, f"clip {clip.clip_id}: derived sentence caption must share its speech window")
        speech = speech_clip.object
        assert isinstance(speech, SpeechObject)
        if derivation.alignment == "faster-whisper-script-v1":
            if (
                speech.alignment is None
                or derivation.narration_alignment_id != speech.alignment.alignment_id
                or derivation.narration_content_digest != speech.alignment.content_digest
            ):
                _fail(problems, f"clip {clip.clip_id}: caption and speech alignment provenance differ")
        elif speech.alignment is not None:
            _fail(problems, f"clip {clip.clip_id}: source-aligned speech has a TTS caption derivation")
        if derivation.state == "derived":
            if derivation.source_text_digest != speech_text_digest(speech.text):
                _fail(problems, f"clip {clip.clip_id}: derived caption has stale speech text identity")
            from app.editing.caption_timing import format_caption_punctuation

            if derivation.text_start is None:
                primary_line = clip.object.text.split("\n", 1)[0]
                allowed = {speech.text, format_caption_punctuation(speech.text)}
                if clip.object.text not in allowed and primary_line not in allowed:
                    _fail(problems, f"clip {clip.clip_id}: derived caption does not match its speech text")
            else:
                text_end = derivation.text_end
                expected_span = (
                    speech.text[derivation.text_start:text_end]
                    if text_end is not None and text_end <= len(speech.text)
                    else None
                )
                primary_line = clip.object.text.split("\n", 1)[0]
                allowed_spans = (
                    {expected_span, format_caption_punctuation(expected_span)}
                    if expected_span is not None
                    else set()
                )
                if (
                    derivation.alignment != "faster-whisper-script-v1"
                    or expected_span is None
                    or (clip.object.text not in allowed_spans and primary_line not in allowed_spans)
                ):
                    _fail(problems, f"clip {clip.clip_id}: caption phrase does not match its exact speech span")
                if clip.range.start < speech_clip.range.start or clip.range.end > speech_clip.range.end:
                    _fail(problems, f"clip {clip.clip_id}: caption phrase escapes its speech window")

    for scene in content.scenes:
        if total_ticks and scene.range.end > total_ticks:
            _fail(
                problems,
                f"scene {scene.scene_id}: range ends past the timeline's last clip",
            )
        for ref in scene.speech_clip_ids:
            speech_clip = clips_by_id.get(ref)
            if speech_clip is None:
                _fail(problems, f"scene {scene.scene_id}: speech clip {ref} does not exist")
            elif not isinstance(speech_clip.object, SpeechObject):
                _fail(problems, f"scene {scene.scene_id}: clip {ref} is not a SpeechClip")
            elif speech_clip.scene_id != scene.scene_id:
                _fail(problems, f"scene {scene.scene_id}: speech clip {ref} belongs to another scene")
            elif (
                speech_clip.range.start < scene.range.start
                or speech_clip.range.end > scene.range.end
            ):
                _fail(problems, f"scene {scene.scene_id}: speech clip {ref} escapes the reviewed scene window")

    windows = []
    if content.timeline.transitions:
        from app.editing.transitions import transition_windows
        try:
            windows = transition_windows(content, snapshots)
        except ValueError as exc:
            _fail(problems, str(exc))
    before = {w["to_clip_id"]: w["cut_frame"] - w["start_frame"] for w in windows}
    after = {w["from_clip_id"]: w["end_frame"] - w["cut_frame"] for w in windows}
    fps = content.settings.fps
    for clip in clips_by_id.values():
        curve = clip.source_time_curve
        override = clip.audio_override
        if curve is None and override is None:
            continue
        # Curves and replacement audio use the displayed clip, including transition handles.
        head, tail = before.get(clip.clip_id, 0), after.get(clip.clip_id, 0)
        frames = (ticks_to_frames(clip.range.end, content.settings.timebase, fps.num, fps.den)
                  - ticks_to_frames(clip.range.start, content.settings.timebase, fps.num, fps.den))
        if override is not None:
            fact = snapshots.get(override.snapshot_id)
            bound = any(b.snapshot_id == override.snapshot_id and b.snapshot_digest == override.snapshot_digest
                        for b in content.sources)
            if not bound or not fact or fact["kind"] != "audio" or fact["digest"] != override.snapshot_digest:
                _fail(problems, f"clip {clip.clip_id}: audio override requires its exact bound audio snapshot")
            else:
                end = override.end_frame or ((override.start_frame or 0) + frames + head + tail)
                duration = fact.get("duration_ticks")
                if duration is None or frames_to_ticks(end, SOURCE_TIMEBASE, fps.num, fps.den) > duration:
                    _fail(problems, f"clip {clip.clip_id}: audio override exceeds its measured source duration")
        if curve is None or clip.source is None or clip.source.source_range is None:
            continue
        if curve[-1]["out_frame"] != frames + head + tail:
            _fail(problems, f"clip {clip.clip_id}: source time curve must end at the clip's exclusive duration")
        src = clip.source.source_range
        start = ticks_to_frames(src.start, SOURCE_TIMEBASE, fps.num, fps.den) - head
        end = ticks_to_frames(src.end, SOURCE_TIMEBASE, fps.num, fps.den) + tail
        mapped_frames = [ticks_to_frames(p["source_ticks"], SOURCE_TIMEBASE, fps.num, fps.den) for p in curve]
        if end <= 0 or min(mapped_frames) != start or max(mapped_frames) != end:
            _fail(problems, f"clip {clip.clip_id}: source time curve bounds must match the source trim frames")
    if problems:
        raise ContentValidationError(problems)
