"""Read-only Director's Score projection for LiveBench.

Synthesizes the authoritative, engine-agnostic Story × Emotion × Visual Look × Sound
choreography view from already-persisted CompositionContent, DirectorLedger, CameraTrack,
MusicArc, and script pictures—without touching ``presentation_digest`` or any DB schema.
"""

from __future__ import annotations

import re
from typing import Any

from app.editing.schemas import (
    AdjustmentObject,
    AudioObject,
    Clip,
    CompositionContent,
    ImageObject,
    ProgramObject,
    VideoObject,
)

_TIME_WINDOW_RE = re.compile(
    r"(\d{1,2}):(\d{2}(?:\.\d+)?)\s*[-–—~至]\s*(\d{1,2}):(\d{2}(?:\.\d+)?)"
)
_JS_PHASE_COMMENT_RE = re.compile(
    r"//\s*(?:beat|phase|stage|step|act|cue|section|镜头|节拍|阶段)\s*[\d.]*\s*[:：\-—]?\s*([^\n]{2,48})",
    re.I,
)
_JS_TIME_PHASE_RE = re.compile(
    r"(?:localTime|time|t)\s*(?:>=|>|<|<=)\s*(\d+(?:\.\d+)?)\b[^\n]{0,40}(?://\s*([^\n]{2,44}))?"
)


def _clean(value: Any, limit: int = 160) -> str:
    if not isinstance(value, str):
        return ""
    text = re.sub(r"\s+", " ", value).strip()
    return text[:limit]


def _parse_time_window(raw: str | None) -> tuple[float, float] | None:
    if not raw or not isinstance(raw, str):
        return None
    m = _TIME_WINDOW_RE.search(raw)
    if not m:
        return None
    start = int(m.group(1)) * 60 + float(m.group(2))
    end = int(m.group(3)) * 60 + float(m.group(4))
    return (start, max(start, end)) if end >= start else None


def _resolve_visual_look(look_id: str | None) -> dict[str, Any] | None:
    if not look_id or not isinstance(look_id, str):
        return None
    from app.catalog.visual_looks import get_visual_look

    look = get_visual_look(look_id)
    if look is None:
        return None
    opt = look.recipe.optics
    pp_parts = [
        f"{k}={v}"
        for k, v in opt.post_process.items()
        if v not in (None, 0, 0.0, "none")
    ]
    optics_bits = [opt.color_grade_preset] if opt.color_grade_preset else []
    optics_bits.extend(pp_parts[:3])
    return {
        "look_id": look.look_id,
        "title": look.title,
        "title_zh": look.title_zh,
        "medium": look.medium,
        "polarity": look.polarity,
        "swatches": look.recipe.palette.swatches(),
        "optics_summary": " · ".join(optics_bits) if optics_bits else "clean",
        "motion_damping": look.recipe.motion_damping,
        "invariants": list(look.recipe.cross_scene_invariants),
    }


def _project_camera_moves(content: CompositionContent) -> list[dict[str, Any]]:
    camera = content.camera
    if camera is None or not camera.animations:
        return []
    timebase = content.settings.timebase
    moves: list[dict[str, Any]] = []
    for anim in camera.animations:
        kfs = sorted(anim.keyframes, key=lambda k: k.at)
        if len(kfs) < 2:
            continue
        for left, right in zip(kfs, kfs[1:]):
            t0 = round(left.at / timebase, 3)
            t1 = round(right.at / timebase, 3)
            if t1 <= t0 + 0.05:
                continue
            prop = anim.property
            kind = "camera"
            detail = ""
            if prop == "camera.zoom" and isinstance(left.value, (int, float)) and isinstance(right.value, (int, float)):
                delta = float(right.value) - float(left.value)
                if abs(delta) < 0.02:
                    continue
                kind = "zoom_in" if delta > 0 else "zoom_out"
                detail = f"{float(left.value):.2f}×→{float(right.value):.2f}×"
            elif prop == "camera.pan" and isinstance(left.value, tuple) and isinstance(right.value, tuple):
                dx = abs(float(right.value[0]) - float(left.value[0]))
                dy = abs(float(right.value[1]) - float(left.value[1]))
                if dx + dy < 8:
                    continue
                kind = "pan"
                detail = f"Δ({round(float(right.value[0]) - float(left.value[0]))},{round(float(right.value[1]) - float(left.value[1]))})"
            elif prop == "camera.z" and isinstance(left.value, (int, float)) and isinstance(right.value, (int, float)):
                if abs(float(right.value) - float(left.value)) < 15:
                    continue
                kind = "depth"
                detail = f"Z {round(float(left.value))}→{round(float(right.value))}"
            elif prop in {"camera.rotation", "camera.rotate_x", "camera.rotate_y"} and isinstance(left.value, (int, float)) and isinstance(right.value, (int, float)):
                if abs(float(right.value) - float(left.value)) < 0.5:
                    continue
                kind = "tilt"
                detail = f"{float(right.value):.1f}°"
            else:
                continue
            moves.append({
                "id": f"cam:{anim.animation_id}:{t0:.2f}",
                "at_s": t0,
                "end_s": t1,
                "property": prop,
                "kind": kind,
                "detail": detail,
            })
    moves.sort(key=lambda m: (m["at_s"], m["end_s"]))
    return moves


def _extract_program_sub_beats(clip: Clip, clip_start: float, clip_end: float) -> list[dict[str, Any]]:
    obj = clip.object
    if not isinstance(obj, ProgramObject):
        return []
    span = max(0.05, clip_end - clip_start)
    out: list[dict[str, Any]] = []

    # Priority 1: Explicit author-declared ProgramObject.beats
    if obj.beats:
        for idx, b in enumerate(obj.beats):
            at_s = round(min(clip_end, clip_start + max(0.0, float(b.at_s))), 3)
            out.append({
                "id": f"pb:{clip.clip_id}:{idx}",
                "at_s": at_s,
                "end_s": round(min(clip_end, at_s + max(0.6, span / max(1, len(obj.beats)))), 3),
                "label": _clean(b.label, 80),
                "kind": b.kind,
                "clip_id": clip.clip_id,
                **({"trigger_word": b.trigger_word} if b.trigger_word else {}),
            })
        return out

    # Priority 2: Lightweight deterministic inspection of ProgramObject source/vars/slots for legacy cuts
    src = obj.source or ""
    seen_labels: set[str] = set()

    for m in _JS_PHASE_COMMENT_RE.finditer(src):
        note = _clean(m.group(1), 44).strip(" -—:：")
        if len(note) < 3 or note.lower() in seen_labels:
            continue
        seen_labels.add(note.lower())
        if len(seen_labels) >= 4:
            break

    if seen_labels:
        notes = list(seen_labels)
        step = span / max(1, len(notes))
        for idx, note in enumerate(notes):
            at_s = round(clip_start + idx * step, 3)
            out.append({
                "id": f"pbc:{clip.clip_id}:{idx}",
                "at_s": at_s,
                "end_s": round(min(clip_end, at_s + step), 3),
                "label": note,
                "kind": "motion",
                "clip_id": clip.clip_id,
            })
        return out

    # Priority 3: Meaningful template_vars / 3D / D3 / mask craft fingerprint so 6 Acts are never bare empty boxes
    traits: list[str] = []
    if "THREE" in src or "getThreeRenderer" in src or "getWebGPURenderer" in src:
        traits.append("3D Stage")
    elif "d3" in src or "<svg" in src:
        traits.append("Vector / Data Motion")
    if obj.mask is not None:
        traits.append(f"Mask ({obj.mask.shape})")
    if obj.video_slots:
        traits.append(f"{len(obj.video_slots)} Video Slot")
    if obj.template_vars:
        sample_vals = [
            _clean(v, 24)
            for v in obj.template_vars.values()
            if isinstance(v, str) and 2 <= len(v.strip()) <= 36
        ]
        if sample_vals:
            traits.append(" / ".join(sample_vals[:2]))
    detail = " · ".join(traits[:3]) if traits else ""
    out.append({
        "id": f"pbf:{clip.clip_id}",
        "at_s": round(clip_start, 3),
        "end_s": round(clip_end, 3),
        "label": _clean(obj.label, 64) or detail or "Motion Stage",
        "kind": "motion",
        "clip_id": clip.clip_id,
        **({"detail": detail} if detail and detail != _clean(obj.label, 64) else {}),
    })
    return out


def _match_plan_for_scene(
    scene_idx: int,
    total_scenes: int,
    start_s: float,
    end_s: float,
    plans: list[dict[str, Any]],
) -> dict[str, Any] | None:
    if not plans:
        return None
    best_plan: dict[str, Any] | None = None
    best_overlap = 0.0
    for plan in plans:
        win = _parse_time_window(plan.get("time_window")) or _parse_time_window(plan.get("scene"))
        if win is None:
            continue
        overlap = max(0.0, min(end_s, win[1]) - max(start_s, win[0]))
        if overlap > best_overlap:
            best_overlap = overlap
            best_plan = plan
    if best_plan is not None and best_overlap >= 0.25:
        return best_plan
    if len(plans) == total_scenes and 0 <= scene_idx < len(plans):
        return plans[scene_idx]
    if total_scenes > 0 and len(plans) > 0:
        mapped = min(len(plans) - 1, int((scene_idx / total_scenes) * len(plans)))
        return plans[mapped]
    return None


def classify_stem_shift(
    section: dict[str, Any],
    prev_section: dict[str, Any] | None,
) -> str | None:
    """Derive a plain-semantics musical arrangement shift from real 4-stem fader numbers."""
    drums = section.get("drums")
    bass = section.get("bass")
    melodic = section.get("melodic")
    if not any(isinstance(v, (int, float)) for v in (drums, bass, melodic)):
        return None
    d = float(drums) if isinstance(drums, (int, float)) else 0.5
    b = float(bass) if isinstance(bass, (int, float)) else 0.5
    m = float(melodic) if isinstance(melodic, (int, float)) else 0.5
    prev_d = float(prev_section["drums"]) if prev_section and isinstance(prev_section.get("drums"), (int, float)) else None
    if d <= 0.08 and b <= 0.08 and m <= 0.08:
        return "silence"
    if prev_d is not None and prev_d >= 0.45 and d <= 0.15:
        return "drums_drop"
    if d <= 0.18 and (m >= 0.25 or b >= 0.2):
        return "vocal_pocket"
    if d >= 0.72 and (b >= 0.5 or m >= 0.5):
        return "climax_full"
    if prev_d is not None and d - prev_d >= 0.3:
        return "build"
    if d <= 0.35 and m <= 0.45 and prev_d is not None and prev_d > d + 0.15:
        return "resolve"
    return "steady"


def build_director_score(
    content: CompositionContent,
    storyboard: dict[str, Any],
    *,
    creative_state: dict[str, Any] | None = None,
    music_arc: dict[str, Any] | None = None,
    script_pictures: dict[str, str] | None = None,
) -> dict[str, Any]:
    """Build the top-level read-only ``director_score`` consumed by LiveBench."""
    ledger = (creative_state or {}).get("director_ledger")
    ledger = ledger if isinstance(ledger, dict) else {}
    raw_plans = ledger.get("scene_material_plan")
    plans: list[dict[str, Any]] = [p for p in raw_plans if isinstance(p, dict)] if isinstance(raw_plans, list) else []

    rhythm_axis = _clean(ledger.get("rhythm_axis"), 640) or None
    style_anchor = _clean(ledger.get("style_anchor"), 640) or None
    visual_look = _resolve_visual_look(ledger.get("look_id"))
    camera_moves = _project_camera_moves(content)

    timebase = content.settings.timebase
    all_clips_with_role: list[tuple[Clip, str]] = [
        (clip, track.role)
        for track in content.timeline.tracks
        for clip in track.clips
        if clip.range.end > clip.range.start
    ]
    sfx_clips = [
        (clip, role)
        for clip, role in all_clips_with_role
        if role in {"effect", "sfx", "foley", "ambience"} and isinstance(clip.object, AudioObject)
    ]

    music_sections = (music_arc or {}).get("sections") or []
    vacuums = (music_arc or {}).get("vacuum_windows") or []
    scenes = storyboard.get("scenes") or []
    pictures = script_pictures or {}
    total_scenes = len(scenes)

    beats: list[dict[str, Any]] = []
    for idx, sc in enumerate(scenes):
        sid = str(sc.get("scene_id") or f"scene-{idx + 1}")
        rng = sc.get("range_seconds") or {}
        start_s = round(float(rng.get("start") or 0.0), 3)
        end_s = round(float(rng.get("end") or start_s), 3)
        plan = _match_plan_for_scene(idx, total_scenes, start_s, end_s, plans)

        sub_beats: list[dict[str, Any]] = []

        # 1. Explicit visual clips overlapping this scene
        for clip, role in all_clips_with_role:
            c0 = clip.range.start / timebase
            c1 = clip.range.end / timebase
            if c1 <= start_s + 0.05 or c0 >= end_s - 0.05:
                continue
            obj = clip.object
            if isinstance(obj, ProgramObject):
                sub_beats.extend(_extract_program_sub_beats(clip, c0, c1))
            elif isinstance(obj, AdjustmentObject):
                grade_name = obj.color_grade.preset if obj.color_grade and getattr(obj.color_grade, "preset", None) else "Color Grade"
                sub_beats.append({
                    "id": f"adj:{clip.clip_id}",
                    "at_s": round(c0, 3),
                    "end_s": round(c1, 3),
                    "label": str(grade_name),
                    "kind": "grade",
                    "clip_id": clip.clip_id,
                })
            elif isinstance(obj, ImageObject):
                if role == "overlay" or clip.animations or obj.mask is not None or obj.frame is not None:
                    detail_parts = []
                    if obj.frame and obj.frame.device_frame != "none":
                        detail_parts.append(obj.frame.device_frame)
                    if obj.mask is not None:
                        detail_parts.append(f"mask:{obj.mask.shape}")
                    sub_beats.append({
                        "id": f"img:{clip.clip_id}",
                        "at_s": round(c0, 3),
                        "end_s": round(c1, 3),
                        "label": " · ".join(detail_parts) if detail_parts else "Visual Overlay",
                        "kind": "overlay",
                        "clip_id": clip.clip_id,
                    })
            elif isinstance(obj, VideoObject):
                if obj.audio_lead_seconds > 0.05:
                    sub_beats.append({
                        "id": f"jcut:{clip.clip_id}",
                        "at_s": round(max(0.0, c0 - obj.audio_lead_seconds), 3),
                        "end_s": round(c0, 3),
                        "label": f"J-Cut -{obj.audio_lead_seconds:.1f}s",
                        "kind": "j_cut",
                        "clip_id": clip.clip_id,
                    })
                if obj.audio_trail_seconds > 0.05:
                    sub_beats.append({
                        "id": f"lcut:{clip.clip_id}",
                        "at_s": round(c1, 3),
                        "end_s": round(c1 + obj.audio_trail_seconds, 3),
                        "label": f"L-Cut +{obj.audio_trail_seconds:.1f}s",
                        "kind": "l_cut",
                        "clip_id": clip.clip_id,
                    })
                if role == "overlay" or obj.frame is not None or obj.mask is not None:
                    detail_parts = []
                    if obj.frame and obj.frame.device_frame != "none":
                        detail_parts.append(obj.frame.device_frame)
                    if obj.mask is not None:
                        detail_parts.append(f"mask:{obj.mask.shape}")
                    if clip.playback_rate != 1.0:
                        detail_parts.append(f"{clip.playback_rate:g}×")
                    sub_beats.append({
                        "id": f"vid:{clip.clip_id}",
                        "at_s": round(c0, 3),
                        "end_s": round(c1, 3),
                        "label": " · ".join(detail_parts) if detail_parts else "Cutaway",
                        "kind": "overlay" if role == "overlay" else "cutaway",
                        "clip_id": clip.clip_id,
                    })

        # 2. Camera moves overlapping this scene
        for cm in camera_moves:
            if cm["end_s"] > start_s + 0.05 and cm["at_s"] < end_s - 0.05:
                sub_beats.append({
                    "id": cm["id"],
                    "at_s": cm["at_s"],
                    "end_s": cm["end_s"],
                    "label": cm["detail"] or cm["kind"],
                    "kind": "camera",
                    "detail": cm["kind"],
                })

        # 3. DirectorLedger plan.motion_beats if declared and no explicit ProgramObject.beats were present
        has_explicit_prog_beats = any(sb["id"].startswith("pb:") for sb in sub_beats)
        plan_motion_beats = plan.get("motion_beats") if plan and isinstance(plan.get("motion_beats"), list) else []
        if plan_motion_beats and not has_explicit_prog_beats:
            span = max(0.2, end_s - start_s)
            step = span / max(1, len(plan_motion_beats))
            for m_idx, text in enumerate(plan_motion_beats[:6]):
                cleaned = _clean(text, 80)
                if not cleaned:
                    continue
                at_s = round(start_s + m_idx * step, 3)
                sub_beats.append({
                    "id": f"planmb:{sid}:{m_idx}",
                    "at_s": at_s,
                    "end_s": round(min(end_s, at_s + step), 3),
                    "label": cleaned,
                    "kind": "motion",
                })

        sub_beats.sort(key=lambda item: (item["at_s"], item["end_s"]))

        # Sound cue overlapping this scene
        mid_s = (start_s + end_s) / 2
        active_sec = next(
            (s for s in music_sections if float(s.get("start_s", 0)) <= mid_s <= float(s.get("end_s", 0))),
            None,
        ) or next(
            (s for s in music_sections if float(s.get("end_s", 0)) > start_s + 0.05 and float(s.get("start_s", 0)) < end_s - 0.05),
            None,
        )
        scene_vacuums = [
            v for v in vacuums
            if float(v.get("end_s", 0)) > start_s and float(v.get("start_s", 0)) < end_s
        ]
        scene_sfx = []
        for clip, _role in sfx_clips:
            c0 = round(clip.range.start / timebase, 3)
            if start_s - 0.05 <= c0 <= end_s + 0.05:
                scene_sfx.append({
                    "clip_id": clip.clip_id,
                    "at_s": c0,
                    "label": _clean(getattr(clip.object, "label", None), 40) or clip.clip_id,
                })

        sound_cue: dict[str, Any] = {
            **({"stem_shift": active_sec["stem_shift"]} if active_sec and active_sec.get("stem_shift") else {}),
            **({"role": active_sec["role"]} if active_sec and active_sec.get("role") else {}),
            **({"drums": active_sec["drums"]} if active_sec and isinstance(active_sec.get("drums"), (int, float)) else {}),
            **({"bass": active_sec["bass"]} if active_sec and isinstance(active_sec.get("bass"), (int, float)) else {}),
            **({"melodic": active_sec["melodic"]} if active_sec and isinstance(active_sec.get("melodic"), (int, float)) else {}),
            "vacuums": scene_vacuums,
            "sfx": scene_sfx[:6],
        }

        plan_title = _clean(plan.get("scene"), 96) if plan else ""
        scene_title = plan_title or _clean(sc.get("intent"), 96) or _clean(sc.get("label"), 96)
        rationale = (
            _clean(plan.get("materials"), 280) if plan else ""
        ) or _clean(sc.get("visual_description"), 280) or _clean(pictures.get(sid), 280)

        beat_row: dict[str, Any] = {
            "scene_id": sid,
            "number": int(sc.get("number") or (idx + 1)),
            "start_s": start_s,
            "end_s": end_s,
            "title": scene_title,
            **({"story_role": plan["story_role"]} if plan and plan.get("story_role") else {}),
            **({"emotion_energy": plan["emotion_energy"]} if plan and isinstance(plan.get("emotion_energy"), int) else {}),
            **({"staging_mode": plan["staging_mode"]} if plan and plan.get("staging_mode") else {}),
            **({"breath_or_vacuum_s": plan["breath_or_vacuum_s"]} if plan and isinstance(plan.get("breath_or_vacuum_s"), (int, float)) else {}),
            **({"sound_role": plan["sound_role"]} if plan and plan.get("sound_role") else {}),
            **({"rationale": rationale} if rationale else {}),
            **({"transition_after": sc["transition_after"]} if sc.get("transition_after") else {}),
            "sub_beats": sub_beats[:10],
            "sound_cue": sound_cue,
        }
        beats.append(beat_row)

    subtitles = content.timeline.subtitles
    subtitles_summary = (
        {
            "preset": subtitles.style.preset,
            "karaoke": subtitles.style.karaoke,
            "cue_count": len(subtitles.cues),
            "bilingual": any("\n" in c.text for c in subtitles.cues),
        }
        if subtitles and subtitles.cues
        else None
    )

    return {
        **({"rhythm_axis": rhythm_axis} if rhythm_axis else {}),
        **({"style_anchor": style_anchor} if style_anchor else {}),
        **({"visual_look": visual_look} if visual_look else {}),
        **({"subtitles_summary": subtitles_summary} if subtitles_summary else {}),
        "camera_moves": camera_moves,
        "beats": beats,
    }


def strip_heavy_program_sources(storyboard_read: dict[str, Any]) -> None:
    """Strip bulky raw ProgramObject.source JS strings from the HTTP storyboard response."""
    sb = storyboard_read.get("storyboard")
    if not isinstance(sb, dict):
        return
    for scene in sb.get("scenes") or []:
        if not isinstance(scene, dict):
            continue
        for clip_row in scene.get("clips") or []:
            _strip_clip_source(clip_row)
    for clip_row in sb.get("unassigned_clips") or []:
        _strip_clip_source(clip_row)


def _strip_clip_source(clip_row: Any) -> None:
    if not isinstance(clip_row, dict):
        return
    raw_clip = clip_row.get("clip")
    if not isinstance(raw_clip, dict):
        return
    obj = raw_clip.get("object")
    if isinstance(obj, dict) and obj.get("kind") == "program" and isinstance(obj.get("source"), str):
        obj["source_bytes"] = len(obj["source"].encode("utf-8"))
        del obj["source"]
