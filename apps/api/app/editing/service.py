"""Shared application service for the video content chain (B2).

design / revise / read share ONE seat — the chat plan path and the propose
path both land here; neither carries its own compose/patch copy. Everything
content-side passes the single write door (``apply_composition_edits``):
this module applies bounded and complete-entity revisions, computes the system change set,
and shapes the canonical read.

The design orchestration's IO half (capture, snapshot freezing, the director
LLM call) lives in ``app/tools/video/design.py`` — gate 6a keeps this module
on models+editing imports only; what arrives here is already prepared.
"""

from __future__ import annotations

from copy import deepcopy
from typing import Any
from uuid import UUID

from sqlalchemy.ext.asyncio import AsyncSession

from app.editing.edits import EditError, apply_entity_writes
from app.editing.schemas import AudioObject, Clip, CompositionContent, SpeechObject
from app.editing.storyboard import storyboard_payload
from app.editing.timing import SOURCE_TIMEBASE
from app.editing.store import (
    PermissionDenied,
    apply_composition_edits,
    content_of,
    get_video_version,
    snapshot_facts,
)
from app.models.schemas import (
    ReviseVideoArgs,
    canonical_json_hash,
)
from app.models.tables import Composition, CompositionVersion


class VideoServiceError(ValueError):
    """A revision/design rejection whose text is model-facing feedback."""


def presentation_digest_of(payload: dict[str, Any]) -> str:
    """The presented content's identity (§2.3): the canonical storyboard
    payload's hash — the receipt proves THIS table was presented for THIS
    version."""
    return canonical_json_hash(payload)


def version_read_dict(
    composition: Composition, version: CompositionVersion, payload: dict[str, Any]
) -> dict[str, Any]:
    """The version read/presentation facts (one shape for the tool
    observation, the receipt and the DTO route)."""
    return {
        "composition_id": str(composition.id),
        "composition_name": composition.name,
        "composition_version_id": str(version.id),
        "version": version.version,
        "content_digest": version.content_digest,
        "base_ref": {
            "composition_id": str(composition.id),
            "composition_version_id": str(version.id),
            "content_digest": version.content_digest,
        },
        "presentation_digest": presentation_digest_of(payload),
        **({"creative_state": version.creative_state} if version.creative_state is not None else {}),
        "storyboard": payload,
    }


async def video_version_read(
    db: AsyncSession,
    *,
    owner_id: UUID,
    version_id: UUID | None = None,
    composition_id: UUID | None = None,
    output_id: UUID | None = None,
    include_dialogue: bool = False,
    include_waveforms: bool = False,
) -> dict[str, Any]:
    """The explicit version read face (§2.2) with its canonical storyboard."""
    resolved_output = None
    if output_id is not None:
        from app.models.tables import Output, Project
        output = await db.get(Output, output_id)
        project = await db.get(Project, output.project_id) if output else None
        if (project is None or project.user_id != owner_id
                or output.composition_version_id is None):
            raise VideoServiceError("This output has no accessible editable video version")
        resolved_output = output
        version_id = output.composition_version_id
    composition, version = await get_video_version(
        db, owner_id=owner_id, version_id=version_id, composition_id=composition_id
    )
    content = content_of(version, project_scenes=True)
    facts = await snapshot_facts(db, {b.snapshot_id for b in content.sources})
    payload = storyboard_payload(
        content,
        composition_id=composition.id,
        version_id=version.id,
        version=version.version,
        content_digest=version.content_digest,
        source_facts=facts,
    )
    read = version_read_dict(composition, version, payload)
    if include_dialogue:
        # Keep presentation-only text outside the canonical storyboard digest.
        from app.editing.output_transcript import composition_words
        from app.editing.storyboard import scene_dialogue

        read["dialogue"] = scene_dialogue(payload["scenes"], facts, owner_id)
        words = composition_words(content, facts, owner_id)
        if words:
            read["words"] = words
    if include_waveforms:
        from sqlalchemy import select

        from app.editing.affective_analysis import get_cached_version_affective_telemetry
        from app.editing.director_score import build_director_score
        from app.models.tables import Message, Output, Project

        read["waveforms"] = {
            str(source_id): profile["envelope"] for source_id, fact in facts.items()
            if fact["owner_id"] == owner_id and (profile := fact["meta"].get("audio_profile"))
        }
        read["music_arc"] = _music_arc_projection(content, facts, owner_id)

        affective_telemetry: dict[str, Any] | None = None
        if resolved_output is not None and isinstance(resolved_output.payload, dict):
            raw_aff = resolved_output.payload.get("affective_telemetry")
            if isinstance(raw_aff, dict):
                affective_telemetry = raw_aff
        if affective_telemetry is None:
            latest_out_payload = await db.scalar(
                select(Output.payload)
                .join(Project, Project.id == Output.project_id)
                .where(
                    Output.composition_version_id == version.id,
                    Output.type == "video",
                    Project.user_id == owner_id,
                )
                .order_by(Output.created_at.desc())
                .limit(1)
            )
            if isinstance(latest_out_payload, dict) and isinstance(latest_out_payload.get("affective_telemetry"), dict):
                affective_telemetry = latest_out_payload["affective_telemetry"]
        if affective_telemetry is None:
            affective_telemetry = get_cached_version_affective_telemetry(
                str(version.id), version.content_digest
            )

        approved_arc_beats: list[dict[str, Any]] | None = None
        try:
            approved_ref = ((version.creative_state or {}).get("commitments") or {}).get("approved")
            if isinstance(approved_ref, dict) and approved_ref.get("message_id") and approved_ref.get("document_id"):
                approved_msg = await db.get(Message, UUID(str(approved_ref["message_id"])))
                if approved_msg and approved_msg.blocks:
                    doc_block = next(
                        (
                            b for b in approved_msg.blocks
                            if isinstance(b, dict)
                            and b.get("kind") == "director_script"
                            and b.get("id") == approved_ref["document_id"]
                        ),
                        None,
                    )
                    if isinstance(doc_block, dict) and isinstance(doc_block.get("arc_beats"), list):
                        approved_arc_beats = doc_block["arc_beats"]
        except Exception:
            approved_arc_beats = None

        read["director_score"] = build_director_score(
            content,
            payload,
            creative_state=version.creative_state,
            music_arc=read["music_arc"],
            affective_telemetry=affective_telemetry,
            approved_arc_beats=approved_arc_beats,
            waveforms=read["waveforms"],
            words=read.get("words"),
        )
    read["is_current"] = composition.current_version_id == version.id
    read["current_version_id"] = str(composition.current_version_id)
    return read


def _music_arc_projection(
    content: CompositionContent,
    facts: dict[UUID, dict[str, Any]],
    owner_id: UUID,
) -> dict[str, Any] | None:
    """Presentation-only alignment of DAW music acts, beat grid, vacuum windows, and voice RMS clips."""
    timebase = content.settings.timebase
    voice_clips: list[dict[str, Any]] = []
    music_clips: list[Clip] = []

    for track in content.timeline.tracks:
        for clip in track.clips:
            if clip.range.end <= clip.range.start:
                continue
            if track.role == "music" and isinstance(clip.object, AudioObject):
                music_clips.append(clip)
            elif track.role in {"dialogue", "voice"} and isinstance(clip.object, (AudioObject, SpeechObject)):
                if clip.source is not None:
                    fact = facts.get(clip.source.snapshot_id)
                    if fact and fact["owner_id"] == owner_id and (fact.get("meta") or {}).get("audio_profile"):
                        src_in = (
                            clip.source.source_range.start / SOURCE_TIMEBASE
                            if clip.source.source_range is not None
                            else 0.0
                        )
                        voice_clips.append({
                            "snapshot_id": str(clip.source.snapshot_id),
                            "start_s": round(clip.range.start / timebase, 3),
                            "end_s": round(clip.range.end / timebase, 3),
                            "source_in_s": round(src_in, 3),
                        })

    if not music_clips:
        return {"voice_clips": voice_clips} if voice_clips else None

    music_clips.sort(key=lambda c: c.range.start)
    primary_clip = music_clips[0]
    primary_start = primary_clip.range.start / timebase
    primary_end = primary_clip.range.end / timebase
    primary_src_in = (
        primary_clip.source.source_range.start / SOURCE_TIMEBASE
        if primary_clip.source is not None and primary_clip.source.source_range is not None
        else 0.0
    )

    sections: list[dict[str, Any]] = []
    beats: list[float] = []
    vacuum_windows: list[dict[str, Any]] = []
    projected_music_clips: list[dict[str, Any]] = []
    title: str | None = None
    bpm: float | None = None
    stems_available = False

    for music_clip in music_clips:
        clip_start = music_clip.range.start / timebase
        clip_end = music_clip.range.end / timebase
        src_in = (
            music_clip.source.source_range.start / SOURCE_TIMEBASE
            if music_clip.source is not None and music_clip.source.source_range is not None
            else 0.0
        )
        fact = facts.get(music_clip.source.snapshot_id) if music_clip.source is not None else None
        meta = (fact.get("meta") or {}) if fact and fact["owner_id"] == owner_id else {}
        music_meta = meta.get("music") or {}
        profile = meta.get("audio_profile") or {}
        beat_grid = meta.get("beat_grid") or {}

        if title is None and isinstance(music_meta.get("title"), str):
            title = music_meta["title"]
        if bpm is None and isinstance(beat_grid.get("bpm"), (int, float)):
            bpm = beat_grid["bpm"]
        if music_meta.get("stems_available"):
            stems_available = True

        if music_clip.source is not None:
            projected_music_clips.append({
                "snapshot_id": str(music_clip.source.snapshot_id),
                "start_s": round(clip_start, 3),
                "end_s": round(clip_end, 3),
                "source_in_s": round(src_in, 3),
            })

        def _to_timeline(src_s: float, _c0: float = clip_start, _s0: float = src_in) -> float:
            return _c0 + (src_s - _s0)

        raw_sections = meta.get("sections") or profile.get("sections") or []
        for sec in raw_sections:
            if not isinstance(sec, dict):
                continue
            s0 = sec.get("start_s")
            if s0 is None:
                s0 = sec.get("start_seconds", sec.get("start"))
            s1 = sec.get("end_s")
            if s1 is None:
                s1 = sec.get("end_seconds", sec.get("end"))
            if not isinstance(s0, (int, float)) or not isinstance(s1, (int, float)):
                continue
            t0 = max(clip_start, _to_timeline(float(s0)))
            t1 = min(clip_end, _to_timeline(float(s1)))
            if t1 <= t0 + 0.02:
                continue
            item: dict[str, Any] = {
                "start_s": round(t0, 3),
                "end_s": round(t1, 3),
            }
            role_val = sec.get("role") or sec.get("label") or sec.get("name")
            if isinstance(role_val, str) and role_val:
                item["role"] = role_val
            if sec.get("energy"):
                item["energy"] = sec["energy"]
            nested_stems = sec.get("stems") if isinstance(sec.get("stems"), dict) else {}
            for stem_key in ("drums", "bass", "melodic"):
                val = sec.get(stem_key)
                if val is None:
                    val = nested_stems.get(stem_key)
                if isinstance(val, (int, float)):
                    item[stem_key] = round(float(val), 3)
            sections.append(item)

        raw_beats = beat_grid.get("beats") or []
        for beat in raw_beats:
            if not isinstance(beat, (int, float)):
                continue
            tb = _to_timeline(float(beat))
            if clip_start - 0.01 <= tb <= clip_end + 0.01:
                beats.append(round(max(clip_start, tb), 3))

        if isinstance(music_clip.object, AudioObject):
            for vw in music_clip.object.vacuum_windows:
                t0 = max(clip_start, float(vw.start_s))
                t1 = min(clip_end, float(vw.end_s))
                if t1 > t0:
                    vacuum_windows.append({
                        "start_s": round(t0, 3),
                        "end_s": round(t1, 3),
                        "mode": vw.mode,
                    })

    sections.sort(key=lambda s: s["start_s"])
    from app.editing.director_score import classify_stem_shift

    for idx, sec in enumerate(sections):
        prev_sec = sections[idx - 1] if idx > 0 else None
        shift = classify_stem_shift(sec, prev_sec)
        if shift:
            sec["stem_shift"] = shift
    beats.sort()
    vacuum_windows.sort(key=lambda v: v["start_s"])

    return {
        "snapshot_id": str(primary_clip.source.snapshot_id) if primary_clip.source is not None else None,
        "title": title,
        "bpm": bpm,
        "stems_available": stems_available,
        "start_s": round(primary_start, 3),
        "end_s": round(primary_end, 3),
        "source_in_s": round(primary_src_in, 3),
        "music_clips": projected_music_clips,
        "sections": sections,
        "beats": beats[:512],
        "vacuum_windows": vacuum_windows,
        "voice_clips": voice_clips,
    }


# ---------------------------------------------------------------------------
# Revision: direct Op batches or complete entities → the single write door
# ---------------------------------------------------------------------------

async def revise_video(
    db: AsyncSession,
    *,
    owner_id: UUID,
    args: ReviseVideoArgs,
    request_id: str | None = None,
) -> dict[str, Any]:
    """Apply complete entities to an exact base."""
    if args.base_ref is None:
        raise VideoServiceError("revise_video needs a resolved current work before execution")
    composition, base_version = await get_video_version(
        db,
        owner_id=owner_id,
        version_id=args.base_ref.composition_version_id,
    )
    if composition.id != args.base_ref.composition_id:
        raise VideoServiceError(
            "base_ref's composition_id does not match the version's work — "
            "re-read the version with inspect_timeline and echo its base_ref"
        )
    base_content = content_of(base_version)
    provenance = deepcopy(base_version.skill_provenance or {})
    write = {"content": apply_entity_writes(base_content, args.entity_writes())}
    _, version, replayed = await apply_composition_edits(
        db,
        owner_id=owner_id,
        composition_id=composition.id,
        base_version_id=base_version.id,
        base_digest=args.base_ref.content_digest,
        request_id=request_id,
        skill_provenance=provenance,
        **write,
    )
    new_content = content_of(version, project_scenes=True)
    facts = await snapshot_facts(db, {b.snapshot_id for b in new_content.sources})
    payload = storyboard_payload(
        new_content,
        composition_id=composition.id,
        version_id=version.id,
        version=version.version,
        content_digest=version.content_digest,
        source_facts=facts,
    )
    read = version_read_dict(composition, version, payload)
    read["change_set"] = compute_change_set(base_content, new_content)
    read["previous_version_ref"] = args.base_ref.model_dump(mode="json")
    read["replayed"] = replayed
    return read


# ---------------------------------------------------------------------------
# Change set (system-computed, never model-reported — §2.2)
# ---------------------------------------------------------------------------

def compute_change_set(
    base: CompositionContent, new: CompositionContent
) -> dict[str, Any]:
    """The honest delta between two saved versions: scene adds/removals/
    moves, clip adds/removals/updates with the changed fields named."""
    base_scenes = {s.scene_id: s for s in base.scenes}
    new_scenes = {s.scene_id: s for s in new.scenes}
    base_clips = {
        c.clip_id: c for t in base.timeline.tracks for c in t.clips
    }
    new_clips = {c.clip_id: c for t in new.timeline.tracks for c in t.clips}

    def clip_changes(before: Clip, after: Clip) -> list[str]:
        changes: list[str] = []
        if before.range != after.range:
            changes.append("range")
        if before.object.model_dump(mode="json") != after.object.model_dump(mode="json"):
            changes.append("object")
        if [a.model_dump(mode="json") for a in before.animations] != [
            a.model_dump(mode="json") for a in after.animations
        ]:
            changes.append("animations")
        if before.parent_clip_id != after.parent_clip_id:
            changes.append("parent_clip_id")
        if before.velocity_blur != after.velocity_blur:
            changes.append("velocity_blur")
        if before.scene_id != after.scene_id:
            changes.append("scene_id")
        if before.source != after.source:
            changes.append("source")
        if before.linked_group_id != after.linked_group_id:
            changes.append("linked_group_id")
        return changes

    def field_changes(before: Any, after: Any, path: str = "") -> list[dict[str, Any]]:
        """Only scalar/list values that actually changed, never the unchanged surroundings."""
        if isinstance(before, dict) and isinstance(after, dict):
            return [
                change
                for key in sorted(before.keys() | after.keys())
                for change in field_changes(
                    before.get(key), after.get(key), f"{path}.{key}" if path else key
                )
            ]
        if before == after:
            return []
        return [{"path": path, "before": before, "after": after}]

    def clip_field_changes(before: Clip, after: Clip) -> list[dict[str, Any]]:
        return field_changes(
            before.model_dump(mode="json", exclude={"track_id"}),
            after.model_dump(mode="json", exclude={"track_id"}),
        )

    return {
        **({"camera": {"before": base.camera.model_dump(mode="json") if base.camera else None,
                       "after": new.camera.model_dump(mode="json") if new.camera else None}}
           if base.camera != new.camera else {}),
        **({"transitions": {"before": [t.model_dump(mode="json") for t in base.timeline.transitions],
                            "after": [t.model_dump(mode="json") for t in new.timeline.transitions]}}
           if base.timeline.transitions != new.timeline.transitions else {}),
        "settings": {
            key: {"before": before, "after": new.settings.model_dump(mode="json")[key]}
            for key, before in base.settings.model_dump(mode="json").items()
            if before != new.settings.model_dump(mode="json")[key]
        },
        "scenes": {
            "added": [sid for sid in new_scenes if sid not in base_scenes],
            "removed": [sid for sid in base_scenes if sid not in new_scenes],
            "moved": [
                {
                    "scene_id": sid,
                    "from_seconds": base_scenes[sid].range.start / base.settings.timebase,
                    "to_seconds": new_scenes[sid].range.start / new.settings.timebase,
                }
                for sid in new_scenes.keys() & base_scenes.keys()
                if new_scenes[sid].range != base_scenes[sid].range
            ],
        },
        "clips": {
            "added": [
                {"clip_id": cid, "kind": new_clips[cid].object.kind}
                for cid in new_clips
                if cid not in base_clips
            ],
            "removed": [cid for cid in base_clips if cid not in new_clips],
            "updated": [
                {
                    "clip_id": cid,
                    "changes": clip_changes(base_clips[cid], new_clips[cid]),
                    "fields": clip_field_changes(base_clips[cid], new_clips[cid]),
                }
                for cid in new_clips.keys() & base_clips.keys()
                if clip_changes(base_clips[cid], new_clips[cid])
            ],
        },
    }


# ---------------------------------------------------------------------------
# The model-facing fact sheet: the canonical payload rendered as compact
# text (the loop's observation; the USER's visible presentation is the
# model's grounded Markdown overview — it never re-transcribes this DTO)
# ---------------------------------------------------------------------------


def storyboard_presentation_rows(read: dict) -> list[dict]:
    """Chronological user-presentation rows derived from the saved version."""
    payload = read["storyboard"]
    presentation_rows: list[dict] = []
    for scene in payload["scenes"]:
        text_clips = sorted(
            (clip for clip in scene["clips"]
             if clip["object_kind"] == "text" and clip["track_role"] == "title"
             and not clip.get("caption")),
            key=lambda clip: clip["range_seconds"]["start"],
        )
        groups: dict[tuple[float, float], list[dict]] = {}
        for clip in text_clips:
            window = clip["range_seconds"]
            groups.setdefault((window["start"], window["end"]), []).append(clip)
        has_beats = len(groups) > 1
        windows = list(groups.items()) if has_beats else [(
            (scene["range_seconds"]["start"], scene["range_seconds"]["end"]), text_clips
        )]
        for beat, ((start, end), clips) in enumerate(windows, start=1):
            presentation_rows.append({
                "shot": f"{scene['number']}.{beat}" if has_beats else str(scene["number"]),
                "scene_number": scene["number"],
                "start_seconds": start,
                "end_seconds": end,
                "duration_seconds": round(end - start, 6),
                "text": "\n".join(clip.get("text") or "" for clip in clips),
                "subject_clip_ids": [clip["clip_id"] for clip in clips],
                "scene_intent": scene.get("intent"),
                "scene_visual_description": scene.get("visual_description"),
            })
    return presentation_rows


def format_storyboard_text(read: dict[str, Any]) -> str:
    """Compact, complete, deterministic: every scene's window, intent,
    picture summary, chronological presentation rows, exact copy and revision ids."""
    payload = read["storyboard"]
    import json

    lines: list[str] = [
        f"Composition {read['composition_id']} “{read['composition_name'] or 'untitled'}” — "
        f"version {read['version']} (id {read['composition_version_id']}).",
        "base_ref for any revision: "
        + json.dumps(read["base_ref"], ensure_ascii=False, sort_keys=True),
        f"Canvas {payload['settings']['width']}x{payload['settings']['height']} "
        f"@ {payload['settings']['fps']:g}fps, {payload['duration_seconds']:.1f}s total.",
    ]
    # A row plan derived from the saved version, not a second editable storyboard.
    # Independently timed text beats stay visible even inside one narrative Scene.
    presentation_rows = storyboard_presentation_rows(read)
    lines.append("Presentation rows (saved output times; scene subnumbers denote reading beats, "
                 "not additional Scenes): " + json.dumps(presentation_rows, ensure_ascii=False))
    if read.get("is_current") is False:
        lines.append(
            "This output pins an OLDER version. Current version_id="
            + read["current_version_id"]
            + "; read current and clarify which version to continue; never overwrite silently."
        )
    for scene in payload["scenes"]:
        rng = scene["range_seconds"]
        lines.append(
            f"\n#{scene['number']} {scene['scene_id']} [{rng['start']:.2f}s–{rng['end']:.2f}s]"
            + (f" — {scene['intent']}" if scene.get("intent") else "")
        )
        if scene.get("visual_description"):
            lines.append(f"  picture: {scene['visual_description']}")
        for clip in scene["clips"]:
            output_range = clip["range_seconds"]
            desc = (f"  clip {clip['clip_id']} ({clip['object_kind']}, {clip['track_role']}) "
                    f"output={output_range['start']:.3f}s–{output_range['end']:.3f}s")
            if clip.get("text") is not None:
                style = clip.get("style") or {}
                desc += f" text={clip['text']!r} (size {style.get('font_size')}, {style.get('color')}, weight {style.get('weight')}, align {style.get('align')})"
            if clip.get("view_id") is not None:
                view = clip.get("view") or {}
                desc += f" view={clip['view_id']} {view.get('heading') or ''}".rstrip()
            if clip.get("source_range_seconds") is not None:
                source_range = clip["source_range_seconds"]
                desc += f" source={source_range['start']:.2f}s–{source_range['end']:.2f}s"
            if clip.get("layout") is not None:
                box = clip["layout"]
                desc += (
                    f" layout=({box['x']:g},{box['y']:g},{box['width']:g},{box['height']:g})"
                )
            if clip.get("transform") is not None:
                desc += " transform=" + json.dumps(clip["transform"], sort_keys=True)
            if clip.get("opacity") is not None:
                desc += f" opacity={clip['opacity']}"
            if clip["object_kind"] == "video":
                desc += f" fit={clip.get('fit')} gain={clip.get('gain_db')}dB muted={clip.get('muted')}"
            if clip["object_kind"] == "speech":
                desc += (
                    f" voice={clip.get('voice_id')} language={clip.get('language')} "
                    f"provider={clip.get('provider')} model={clip.get('model')} gain={clip.get('gain_db')}dB"
                )
            if clip.get("caption") is not None:
                desc += f" caption_state={clip['caption'].get('state')}"
            if clip["object_kind"] == "shape":
                desc += (
                    f" shape={clip.get('shape')} fill={clip.get('fill')} "
                    f"stroke={clip.get('stroke')} opacity={clip.get('opacity')}"
                )
                if clip.get("path"):
                    desc += f" path={clip['path']!r}"
            lines.append(desc)
            for anim in clip["animations"]:
                kfs = ", ".join(
                    f"{kf['at_seconds']:.2f}s→{kf['value']}" for kf in anim["keyframes"]
                )
                part = f" per {anim['text_part']}" if anim.get("text_part") else ""
                lines.append(
                    f"    anim {anim['animation_id']} {anim['property']}{part}: {kfs}"
                )
    for clip in payload["unassigned_clips"]:
        lines.append(
            f"\nglobal clip {clip['clip_id']} ({clip['object_kind']}, {clip['track_role']})"
        )
    for transition in payload.get("transitions", []):
        lines.append("transition " + json.dumps(transition, sort_keys=True))
    duration = float(payload["duration_seconds"])
    fps = float(payload["settings"]["fps"])
    final_frame_at = max(0.0, duration - 1.0 / fps)
    all_clips = [
        clip for scene in payload["scenes"] for clip in scene["clips"]
    ] + payload["unassigned_clips"]
    final_clips = [
        clip
        for clip in all_clips
        if clip["range_seconds"]["start"] <= final_frame_at < clip["range_seconds"]["end"]
    ]
    final_facts = ", ".join(
        f"{clip['clip_id']} ({clip['object_kind']})" for clip in final_clips
    ) or "none"
    lines.append(
        f"\nFinal-frame facts at {final_frame_at:.3f}s: active clips = {final_facts}. "
        "Clips whose ranges ended earlier are absent from the final frame."
    )
    for source in payload["sources"]:
        if (source.get("beat_grid") or {}).get("available") or (source.get("beat_grid") or {}).get("bpm"):
            lines.append(f"frozen music snapshot {source['snapshot_id']} BeatGrid={source['beat_grid']}")
    speech_clips = [clip for clip in all_clips if clip["object_kind"] == "speech"]
    dialogue_audio = [clip for clip in all_clips if clip["object_kind"] == "audio"
                      and clip["track_role"] == "dialogue" and clip.get("snapshot_id")]
    lines.append(f"\nNarration: {len(speech_clips)} SpeechObject(s); "
                 f"{len(dialogue_audio)} fixed audio Clip(s) on dialogue tracks.")
    for clip in dialogue_audio:
        lines.append(f"  {clip['clip_id']}: snapshot {clip['snapshot_id']}, "
                     f"{clip['range_seconds']['start']:.3f}s–{clip['range_seconds']['end']:.3f}s")
    music_clips = [clip for clip in all_clips if clip.get("track_role") == "music"]
    lines.append(
        f"\nMusic: {len(music_clips)} saved Clip(s) in this version."
        if music_clips else "\nMusic: none in this saved version."
    )
    return "\n".join(lines)


# ---------------------------------------------------------------------------
# The presentation receipt (§2.3 — the generic confirmation state's video
# slice) and its carry across ProjectBrief rewrites
# ---------------------------------------------------------------------------


def video_carry_state(stored: Any) -> dict[str, Any]:
    """The video presentation receipt preserved verbatim across a ProjectBrief
    rewrite (the film_carry_state sibling): a dock/ask/degrade write never
    drops which version was presented where."""
    return {
        "video_presentation": (
            getattr(stored, "video_presentation", None) if stored is not None else None
        )
    }


def video_presentation_receipt(
    read: dict[str, Any], *, review_hold: bool | None = None
) -> dict[str, Any]:
    """The receipt stamped when a version's canonical storyboard is handed
    to the loop; ``presented_message_id`` fills in when the presenting row
    actually persists (the finish beat's stamp)."""
    return {
        "composition_id": read["composition_id"],
        "composition_version_id": read["composition_version_id"],
        "version": read["version"],
        "content_digest": read["content_digest"],
        "presentation_digest": read["presentation_digest"],
        "presented_message_id": None,
        "review_hold": review_hold,
    }


def storyboard_block(read: dict[str, Any]) -> dict[str, Any]:
    """The version reference stamped on the presenting Markdown reply (§10)."""
    return {
        "kind": "video_storyboard",
        "composition_id": read["composition_id"],
        "composition_version_id": read["composition_version_id"],
        "version": read["version"],
        "content_digest": read["content_digest"],
        "presentation_digest": read["presentation_digest"],
        **({"scrub": read["scrub"]} if read.get("scrub") is not None else {}),
    }


__all__ = [
    "EditError",
    "VideoServiceError",
    "apply_composition_edits",
    "compute_change_set",
    "presentation_digest_of",
    "storyboard_block",
    "storyboard_presentation_rows",
    "video_carry_state",
    "video_presentation_receipt",
    "video_version_read",
    "version_read_dict",
]
