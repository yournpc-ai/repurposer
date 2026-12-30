"""Read-only Director's Score projection for LiveBench.

Synthesizes the authoritative, engine-agnostic Story × Emotion × Visual Look × Sound
choreography view from already-persisted CompositionContent, DirectorLedger, CameraTrack,
MusicArc, and script pictures—without touching ``presentation_digest`` or any DB schema.
"""

from __future__ import annotations

import math
import re
from typing import Any

from app.editing.affective_analysis import classify_narrative_arc, compute_ssm_structure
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
    if len(text) <= limit:
        return text
    cut = text[: max(1, limit - 1)]
    # Trim cleanly on a word/sentence boundary rather than chopping mid-word.
    split_at = max(
        cut.rfind(" "),
        cut.rfind("，"),
        cut.rfind("。"),
        cut.rfind("；"),
        cut.rfind("、"),
    )
    if split_at >= int(limit * 0.55):
        cut = cut[:split_at].rstrip(" ,;，；、")
    return f"{cut.rstrip()}…"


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


def _sample_waveform_rms(
    waveforms: dict[str, Any] | None,
    snapshot_id: str | None,
    src_t: float,
) -> float | None:
    if not waveforms or not snapshot_id or src_t < 0.0:
        return None
    env = waveforms.get(str(snapshot_id))
    if not isinstance(env, dict):
        return None
    rms_arr = env.get("rms")
    step_s = float(env.get("step_s") or 0.04)
    if not isinstance(rms_arr, list) or not rms_arr or step_s <= 0.0:
        return None
    idx = int(round(src_t / step_s))
    if idx < 0 or idx >= len(rms_arr):
        return None
    lo = max(0, idx - 2)
    hi = min(len(rms_arr), idx + 3)
    vals = [float(v) for v in rms_arr[lo:hi] if isinstance(v, (int, float)) and not isinstance(v, bool)]
    return (sum(vals) / len(vals)) if vals else None


def _sample_chroma_valence(
    chroma_profiles: dict[str, dict[str, Any]] | None,
    snapshot_id: str | None,
    src_t: float,
) -> tuple[float, float] | None:
    if not chroma_profiles or not snapshot_id or src_t < 0.0:
        return None
    prof = chroma_profiles.get(str(snapshot_id))
    if not isinstance(prof, dict):
        return None
    vals = prof.get("values")
    confs = prof.get("confidence")
    step_s = float(prof.get("step_s") or 1.0)
    if not isinstance(vals, list) or not vals or step_s <= 0.0:
        return None
    idx = max(0, min(len(vals) - 1, int(src_t / step_s)))
    raw_v = vals[idx]
    if not isinstance(raw_v, (int, float)) or isinstance(raw_v, bool):
        return None
    raw_c = confs[idx] if isinstance(confs, list) and idx < len(confs) else 0.5
    conf = float(raw_c) if isinstance(raw_c, (int, float)) and not isinstance(raw_c, bool) else 0.5
    return (max(-1.0, min(1.0, float(raw_v))), max(0.0, min(1.0, conf)))


def _is_cjk_token(text: str) -> bool:
    return any("\u3040" <= ch <= "\u9fff" or "\uac00" <= ch <= "\ud7af" for ch in text)


def _build_affective_model(
    content: CompositionContent,
    beats: list[dict[str, Any]],
    plans: list[dict[str, Any]],
    *,
    duration_s: float,
    music_arc: dict[str, Any] | None = None,
    affective_telemetry: dict[str, Any] | None = None,
    approved_arc_beats: list[dict[str, Any]] | None = None,
    waveforms: dict[str, Any] | None = None,
    chroma_profiles: dict[str, dict[str, Any]] | None = None,
    words: list[dict[str, Any]] | None = None,
) -> dict[str, Any]:
    """Build clean Plan-vs-Actual affective_model for LiveBench.

    Strict invariants:
    - planned_beats: strictly authored from DirectorLedger or fallback approved_arc_beats; NEVER synthesized.
    - measured_samples: 100% pure physical (OKLab + motion + audio/waveforms + words/cuts); ZERO Plan contamination.
    - Arousal NEVER uses pixel chroma.
    - Low-arousal calm arcs (max_planned_arousal <= 0.60) are exempt from stagnant/underdelivered warnings.
    """
    arc_list = [b for b in (approved_arc_beats or []) if isinstance(b, dict)]

    # 1. PLAN SIDE: planned_beats (strictly from DirectorLedger or fallback approved_arc_beats)
    planned_beats: list[dict[str, Any]] = []
    matched_plan_refs: list[int | None] = []
    total_beats = len(beats)
    if beats:
        for idx, beat in enumerate(beats):
            start_s = float(beat.get("start_s") or 0.0)
            end_s = float(beat.get("end_s") or start_s)
            plan = _match_plan_for_scene(idx, total_beats, start_s, end_s, plans)
            arc_match = _match_plan_for_scene(idx, total_beats, start_s, end_s, arc_list) if arc_list else None

            arousal: float | None = None
            if plan and isinstance(plan.get("emotion_energy"), (int, float)) and not isinstance(plan.get("emotion_energy"), bool):
                arousal = round(max(0.0, min(1.0, float(plan["emotion_energy"]) / 10.0)), 3)
            elif arc_match and isinstance(arc_match.get("arousal"), (int, float)) and not isinstance(arc_match.get("arousal"), bool):
                arousal = round(max(0.0, min(1.0, float(arc_match["arousal"]) / 10.0)), 3)

            valence: float | None = None
            if plan and isinstance(plan.get("emotion_valence"), (int, float)) and not isinstance(plan.get("emotion_valence"), bool):
                valence = round(max(-1.0, min(1.0, float(plan["emotion_valence"]))), 3)
            elif arc_match and isinstance(arc_match.get("valence"), (int, float)) and not isinstance(arc_match.get("valence"), bool):
                valence = round(max(-1.0, min(1.0, float(arc_match["valence"]))), 3)

            if arousal is None:
                continue

            story_role = (
                (plan.get("story_role") if plan else None)
                or (arc_match.get("story_role") if arc_match else None)
                or beat.get("story_role")
            )
            raw_breath = (
                plan.get("breath_or_vacuum_s")
                if plan and isinstance(plan.get("breath_or_vacuum_s"), (int, float))
                else (
                    arc_match.get("breath_s")
                    if arc_match and isinstance(arc_match.get("breath_s"), (int, float))
                    else None
                )
            )
            causal_shift = (
                _clean(plan.get("causal_shift"), 180)
                if plan and plan.get("causal_shift")
                else (
                    _clean(arc_match.get("causal_shift"), 180)
                    if arc_match and arc_match.get("causal_shift")
                    else _clean(beat.get("causal_shift"), 180)
                )
            )
            matched_plan_refs.append(id(plan) if plan is not None else (id(arc_match) if arc_match is not None else None))
            planned_beats.append({
                "scene_id": str(beat.get("scene_id") or f"scene-{idx + 1}"),
                "number": int(beat.get("number") or (idx + 1)),
                "start_s": round(start_s, 3),
                "end_s": round(end_s, 3),
                "title": str(beat.get("title") or (arc_match.get("title") if arc_match else "") or f"Beat {idx + 1}"),
                "story_role": story_role,
                **({"causal_shift": causal_shift} if causal_shift else {}),
                "arousal": arousal,
                "valence": valence,
                "breath_s": round(float(raw_breath), 2) if isinstance(raw_breath, (int, float)) else None,
            })

        # When one Ledger plan with an explicit breath_s >= 0.8s spans multiple timeline scenes
        # (e.g. climax clip + separate silent breath-curve clip), isolate the silent/unvoiced
        # sub-scene as a calm breath pocket instead of cloning the parent climax target onto it.
        if planned_beats and len(matched_plan_refs) == len(planned_beats):
            plan_groups: dict[int, list[int]] = {}
            for pb_idx, ref in enumerate(matched_plan_refs):
                if ref is not None:
                    plan_groups.setdefault(ref, []).append(pb_idx)
            sub_cues_plan = content.timeline.subtitles.cues if content.timeline.subtitles else []
            tb_plan = float(content.settings.timebase or 90000)
            voice_spans_plan = [
                (c.range.start / tb_plan, c.range.end / tb_plan)
                for tr in content.timeline.tracks
                if tr.role in {"dialogue", "voice"}
                for c in tr.clips
                if c.range.end > c.range.start
            ]
            for group_indices in plan_groups.values():
                if len(group_indices) < 2:
                    continue
                first_pb = planned_beats[group_indices[0]]
                if not isinstance(first_pb.get("breath_s"), (int, float)) or float(first_pb["breath_s"]) < 0.8:
                    continue
                coverages: list[tuple[int, float]] = []
                for gi in group_indices:
                    pb_item = planned_beats[gi]
                    s0, s1 = float(pb_item["start_s"]), float(pb_item["end_s"])
                    span_s = max(0.05, s1 - s0)
                    spoken_s = 0.0
                    for v0, v1 in voice_spans_plan:
                        spoken_s += max(0.0, min(s1, v1) - max(s0, v0))
                    if spoken_s <= 0.0 and sub_cues_plan:
                        for cue in sub_cues_plan:
                            spoken_s += max(0.0, min(s1, cue.end_s) - max(s0, cue.start_s))
                    coverages.append((gi, min(1.0, spoken_s / span_s)))
                if any(cov >= 0.35 for _, cov in coverages):
                    for gi, cov in coverages:
                        if cov <= 0.20:
                            planned_beats[gi]["arousal"] = round(min(float(planned_beats[gi]["arousal"]), 0.35), 3)
                            planned_beats[gi]["story_role"] = "breath"
    elif arc_list:
        cursor = 0.0
        fallback_span = (duration_s / max(1, len(arc_list))) if duration_s > 0 else 5.0
        for idx, ab in enumerate(arc_list):
            if not isinstance(ab.get("arousal"), (int, float)) or isinstance(ab.get("arousal"), bool):
                continue
            win = _parse_time_window(ab.get("time_window"))
            s0, s1 = win if win is not None else (cursor, cursor + fallback_span)
            cursor = s1
            raw_val = ab.get("valence")
            val = (
                round(max(-1.0, min(1.0, float(raw_val))), 3)
                if isinstance(raw_val, (int, float)) and not isinstance(raw_val, bool)
                else None
            )
            raw_breath = ab.get("breath_s")
            arc_causal = _clean(ab.get("causal_shift"), 180)
            planned_beats.append({
                "scene_id": f"arc-{idx + 1}",
                "number": idx + 1,
                "start_s": round(s0, 3),
                "end_s": round(s1, 3),
                "title": _clean(ab.get("title"), 96) or f"Beat {idx + 1}",
                "story_role": ab.get("story_role"),
                **({"causal_shift": arc_causal} if arc_causal else {}),
                "arousal": round(max(0.0, min(1.0, float(ab["arousal"]) / 10.0)), 3),
                "valence": val,
                "breath_s": round(float(raw_breath), 2) if isinstance(raw_breath, (int, float)) else None,
            })

    max_planned_arousal = max((b["arousal"] for b in planned_beats), default=None)
    is_calm_plan = max_planned_arousal is not None and max_planned_arousal <= 0.60

    # 2. ACTUAL SIDE: measured_samples (100% pure physical, zero Plan contamination)
    measured_samples: list[dict[str, Any]] = []
    tel = affective_telemetry if isinstance(affective_telemetry, dict) else None
    samples_t = tel.get("samples_t") if tel and isinstance(tel.get("samples_t"), list) else []

    if tel and samples_t:
        motion_series = tel.get("motion_series") if isinstance(tel.get("motion_series"), list) else []
        luma_series = tel.get("luma_series") if isinstance(tel.get("luma_series"), list) else []
        warmth_series = tel.get("warmth_series") if isinstance(tel.get("warmth_series"), list) else []
        chroma_series = tel.get("chroma_series") if isinstance(tel.get("chroma_series"), list) else []
        v_vis_series = tel.get("visual_valence_series") if isinstance(tel.get("visual_valence_series"), list) else []
        barcode_hexes = tel.get("barcode_hexes") if isinstance(tel.get("barcode_hexes"), list) else []
        mp4_chroma_vals = (
            tel.get("audio_chroma_valence_series")
            if isinstance(tel.get("audio_chroma_valence_series"), list)
            else []
        )
        mp4_chroma_confs = (
            tel.get("audio_chroma_confidence_series")
            if isinstance(tel.get("audio_chroma_confidence_series"), list)
            else []
        )

        timebase = float(content.settings.timebase or 90000)
        visual_cuts_s: list[float] = []
        visual_spans: list[tuple[float, float]] = []
        sfx_times_s: list[float] = []
        has_any_audio = False
        for track in content.timeline.tracks:
            for clip in track.clips:
                if clip.range.end <= clip.range.start:
                    continue
                c0 = clip.range.start / timebase
                c1 = clip.range.end / timebase
                if track.kind == "visual":
                    if clip.range.start > 0:
                        visual_cuts_s.append(c0)
                    visual_spans.append((c0, c1))
                elif track.kind == "audio":
                    has_any_audio = True
                    if track.role in {"effect", "sfx", "foley"}:
                        sfx_times_s.append(c0)

        m_arc = music_arc if isinstance(music_arc, dict) else {}
        music_clips = m_arc.get("music_clips") if isinstance(m_arc.get("music_clips"), list) else []
        voice_clips = m_arc.get("voice_clips") if isinstance(m_arc.get("voice_clips"), list) else []
        music_sections = m_arc.get("sections") if isinstance(m_arc.get("sections"), list) else []
        raw_vacuums = m_arc.get("vacuum_windows") if isinstance(m_arc.get("vacuum_windows"), list) else []
        beat_grid = [float(b) for b in (m_arc.get("beats") or []) if isinstance(b, (int, float))]
        if music_clips or voice_clips or music_sections:
            has_any_audio = True

        # Unify explicit vacuum_windows with silent music_arc sections (role="silent" / stem_shift="silence" / all stems <= 0.05)
        effective_vacuums: list[tuple[float, float]] = []
        for v in raw_vacuums:
            if not isinstance(v, dict):
                continue
            v0 = float(v.get("start_s", 0.0))
            v1 = float(v.get("end_s", 0.0))
            if v1 > v0 + 0.05:
                effective_vacuums.append((v0, v1))
        for sec in music_sections:
            if not isinstance(sec, dict):
                continue
            s0_sec = float(sec.get("start_s", 0.0))
            s1_sec = float(sec.get("end_s", 0.0))
            if s1_sec <= s0_sec + 0.05:
                continue
            role_l = str(sec.get("role") or "").strip().lower()
            shift_l = str(sec.get("stem_shift") or "").strip().lower()
            stems_vals = [sec.get(k) for k in ("drums", "bass", "melodic")]
            all_stems_zero = all(isinstance(x, (int, float)) and not isinstance(x, bool) for x in stems_vals) and all(
                float(x) <= 0.05 for x in stems_vals
            )
            if role_l in {"silent", "silence", "vacuum"} or shift_l == "silence" or all_stems_zero:
                effective_vacuums.append((s0_sec, s1_sec))

        # Build aligned physical sample rows and inject midpoint samples for any brief
        # vacuum interval (e.g. 0.4–0.6s) that falls cleanly between sparse 60-frame timestamps.
        sample_rows: list[dict[str, Any]] = []
        for idx, raw_t in enumerate(samples_t):
            sample_rows.append({
                "t": float(raw_t),
                "motion": float(motion_series[idx]) if idx < len(motion_series) else 0.0,
                "luma": float(luma_series[idx]) if idx < len(luma_series) else 0.5,
                "warmth": float(warmth_series[idx]) if idx < len(warmth_series) else 0.0,
                "chroma": float(chroma_series[idx]) if idx < len(chroma_series) else 0.0,
                "v_vis": float(v_vis_series[idx]) if idx < len(v_vis_series) else 0.0,
                "barcode_hex": str(barcode_hexes[idx]) if idx < len(barcode_hexes) else "#808080",
                "mp4_chroma_v": mp4_chroma_vals[idx] if idx < len(mp4_chroma_vals) else None,
                "mp4_chroma_c": mp4_chroma_confs[idx] if idx < len(mp4_chroma_confs) else None,
            })
        sample_rows.sort(key=lambda r: r["t"])

        if sample_rows and effective_vacuums:
            injected: list[dict[str, Any]] = []
            for v0, v1 in effective_vacuums:
                if any(v0 <= r["t"] <= v1 for r in sample_rows) or any(v0 <= r["t"] <= v1 for r in injected):
                    continue
                t_mid = round((v0 + v1) * 0.5, 3)
                right_idx = next((i for i, r in enumerate(sample_rows) if r["t"] >= t_mid), len(sample_rows))
                left_r = sample_rows[max(0, right_idx - 1)]
                right_r = sample_rows[min(len(sample_rows) - 1, right_idx)]
                span_lr = right_r["t"] - left_r["t"]
                alpha = ((t_mid - left_r["t"]) / span_lr) if span_lr > 1e-6 else 0.0
                alpha = max(0.0, min(1.0, alpha))
                near_r = left_r if alpha <= 0.5 else right_r
                injected.append({
                    "t": t_mid,
                    "motion": left_r["motion"] + (right_r["motion"] - left_r["motion"]) * alpha,
                    "luma": left_r["luma"] + (right_r["luma"] - left_r["luma"]) * alpha,
                    "warmth": left_r["warmth"] + (right_r["warmth"] - left_r["warmth"]) * alpha,
                    "chroma": left_r["chroma"] + (right_r["chroma"] - left_r["chroma"]) * alpha,
                    "v_vis": left_r["v_vis"] + (right_r["v_vis"] - left_r["v_vis"]) * alpha,
                    "barcode_hex": near_r["barcode_hex"],
                    "mp4_chroma_v": None,
                    "mp4_chroma_c": None,
                })
            if injected:
                sample_rows.extend(injected)
                sample_rows.sort(key=lambda r: r["t"])

        # Precompute word centers + rhetorical accents for speaking-rate cognitive load & physical story drive
        word_events: list[tuple[float, float, bool]] = []
        for w in (words or []):
            if not isinstance(w, dict):
                continue
            ws = w.get("start")
            we = w.get("end", ws)
            if isinstance(ws, (int, float)):
                wt = (float(ws) + float(we if isinstance(we, (int, float)) else ws)) * 0.5
                txt = str(w.get("text") or "")
                weight = 0.55 if _is_cjk_token(txt) else 1.0
                is_accent = bool(w.get("emphasis")) or txt.strip().endswith(("!", "?", "！", "？"))
                word_events.append((wt, weight, is_accent))
        sub_cues = content.timeline.subtitles.cues if content.timeline.subtitles else []
        has_speech_channel = bool(word_events or sub_cues or voice_clips)

        # Pure-physical structural turn timestamps (L1 visual SSM turns + visual clip cuts)
        raw_ssm_turns: list[float] = []
        raw_aff_struct = tel.get("affective_structure")
        if isinstance(raw_aff_struct, dict):
            raw_ssm_turns = [
                float(x) for x in (raw_aff_struct.get("physical_turns_s") or []) if isinstance(x, (int, float))
            ]
        structural_turns_s = sorted(set(raw_ssm_turns) | set(visual_cuts_s))

        # Collect music RMS baseline for relative audio valence when stems aren't present
        music_rms_samples: list[float] = []
        raw_music_rms_at_t: list[float | None] = []
        for row in sample_rows:
            t = float(row["t"])
            in_vac = any(v0 <= t <= v1 for v0, v1 in effective_vacuums)
            m_rms: float | None = 0.0 if in_vac else None
            if not in_vac:
                for mc in music_clips:
                    if not isinstance(mc, dict):
                        continue
                    mc0 = float(mc.get("start_s", 0.0))
                    mc1 = float(mc.get("end_s", 0.0))
                    if mc0 <= t <= mc1:
                        src_t = float(mc.get("source_in_s", 0.0)) + (t - mc0)
                        sampled = _sample_waveform_rms(waveforms, mc.get("snapshot_id"), src_t)
                        if sampled is not None:
                            m_rms = sampled
                            break
            raw_music_rms_at_t.append(m_rms)
            if m_rms is not None:
                music_rms_samples.append(m_rms)
        med_music_rms = sorted(music_rms_samples)[len(music_rms_samples) // 2] if music_rms_samples else 0.5

        _ENERGY_MAP = {"low": 0.25, "calm": 0.25, "medium": 0.55, "mid": 0.55, "high": 0.85, "peak": 0.92}
        prev_valence: float | None = None

        for idx, row in enumerate(sample_rows):
            t = round(float(row["t"]), 3)
            motion = float(row["motion"])
            motion_norm = max(0.0, min(1.0, motion * 2.5))
            luma = float(row["luma"])
            warmth = float(row["warmth"])
            chroma = float(row["chroma"])
            v_vis = float(row["v_vis"])
            barcode_hex = str(row["barcode_hex"])

            in_vacuum = any(v0 <= t <= v1 for v0, v1 in effective_vacuums)
            active_sec = next(
                (
                    s for s in music_sections
                    if isinstance(s, dict) and float(s.get("start_s", 0)) <= t <= float(s.get("end_s", 0))
                ),
                None,
            )

            # Music energy (pure physical): blend waveform RMS with 4-stem arrangement energy so
            # automatic vocal ducking under narration does not erase real drum/climax lift.
            music_energy = 0.0
            if not in_vacuum:
                stem_energy: float | None = None
                if active_sec is not None:
                    d_v = active_sec.get("drums")
                    b_v = active_sec.get("bass")
                    m_v = active_sec.get("melodic")
                    if any(isinstance(x, (int, float)) for x in (d_v, b_v, m_v)):
                        stem_energy = max(
                            0.0,
                            min(
                                1.0,
                                0.45 * float(d_v if isinstance(d_v, (int, float)) else 0.4)
                                + 0.30 * float(b_v if isinstance(b_v, (int, float)) else 0.4)
                                + 0.25 * float(m_v if isinstance(m_v, (int, float)) else 0.4),
                            ),
                        )
                    else:
                        stem_energy = _ENERGY_MAP.get(str(active_sec.get("energy") or "").lower(), 0.45)

                m_rms = raw_music_rms_at_t[idx]
                if m_rms is not None:
                    rms_norm = max(0.0, min(1.0, m_rms))
                    music_energy = max(rms_norm, 0.72 * stem_energy) if stem_energy is not None else rms_norm
                elif stem_energy is not None:
                    music_energy = stem_energy

            # Voice energy (pure physical)
            voice_energy = 0.0
            for vc in voice_clips:
                if not isinstance(vc, dict):
                    continue
                vc0 = float(vc.get("start_s", 0.0))
                vc1 = float(vc.get("end_s", 0.0))
                if vc0 <= t <= vc1:
                    src_t = float(vc.get("source_in_s", 0.0)) + (t - vc0)
                    v_rms = _sample_waveform_rms(waveforms, vc.get("snapshot_id"), src_t)
                    voice_energy = max(voice_energy, v_rms if v_rms is not None else 0.45)

            sfx_near = sum(1 for st in sfx_times_s if abs(st - t) <= 0.45)
            sfx_impulse = min(1.0, sfx_near * 0.65)
            cuts_near = sum(1 for ct in visual_cuts_s if abs(ct - t) <= 1.5)
            cut_density = min(1.0, (cuts_near / 3.0) / 0.8)

            # Physical audio valence: 12-bin Chroma tonal valence (clean music track first, MP4 audio fallback)
            # blended cleanly with stem/RMS structural cues so loud minor music stays cool/tense.
            v_aud = 0.0
            has_aud_valence = False
            chroma_val: float | None = None
            chroma_conf = 0.0
            if not in_vacuum:
                for mc in music_clips:
                    if not isinstance(mc, dict):
                        continue
                    mc0 = float(mc.get("start_s", 0.0))
                    mc1 = float(mc.get("end_s", 0.0))
                    if mc0 <= t <= mc1:
                        src_t = float(mc.get("source_in_s", 0.0)) + (t - mc0)
                        sampled_ch = _sample_chroma_valence(chroma_profiles, mc.get("snapshot_id"), src_t)
                        if sampled_ch is not None:
                            chroma_val, chroma_conf = sampled_ch
                            break
                if chroma_val is None and row["mp4_chroma_v"] is not None:
                    raw_mp4_v = row["mp4_chroma_v"]
                    if isinstance(raw_mp4_v, (int, float)) and not isinstance(raw_mp4_v, bool):
                        chroma_val = max(-1.0, min(1.0, float(raw_mp4_v)))
                        raw_mp4_c = row["mp4_chroma_c"] if row["mp4_chroma_c"] is not None else 0.45
                        chroma_conf = (
                            max(0.0, min(1.0, float(raw_mp4_c)))
                            if isinstance(raw_mp4_c, (int, float)) and not isinstance(raw_mp4_c, bool)
                            else 0.45
                        )

            v_aud_struct = 0.0
            has_struct_aud = False
            if in_vacuum:
                v_aud = -0.25
                has_aud_valence = True
            else:
                if active_sec is not None and any(
                    isinstance(active_sec.get(k), (int, float)) for k in ("drums", "bass", "melodic")
                ):
                    mel = float(active_sec.get("melodic") if isinstance(active_sec.get("melodic"), (int, float)) else 0.5)
                    bas = float(active_sec.get("bass") if isinstance(active_sec.get("bass"), (int, float)) else 0.5)
                    role_s = str(active_sec.get("role") or "").lower()
                    role_boost = 0.18 if role_s in {"payoff", "climax", "uplift", "resolve", "chorus"} else 0.0
                    v_aud_struct = max(-1.0, min(1.0, (mel - 0.5) * 0.9 - (bas - mel) * 0.35 + role_boost))
                    has_struct_aud = True
                elif raw_music_rms_at_t[idx] is not None:
                    v_aud_struct = max(-0.6, min(0.6, (float(raw_music_rms_at_t[idx]) - med_music_rms) * 1.4))
                    has_struct_aud = True

                if chroma_val is not None and chroma_conf >= 0.15:
                    w_chroma = max(0.55, min(0.88, 0.50 + 0.42 * chroma_conf))
                    v_aud = (
                        max(-1.0, min(1.0, w_chroma * chroma_val + (1.0 - w_chroma) * v_aud_struct))
                        if has_struct_aud
                        else chroma_val
                    )
                    has_aud_valence = True
                elif has_struct_aud:
                    v_aud = v_aud_struct
                    has_aud_valence = True

            valence = max(-1.0, min(1.0, 0.72 * v_vis + 0.28 * v_aud)) if has_aud_valence else v_vis
            valence_delta = abs(valence - prev_valence) if prev_valence is not None else 0.0
            prev_valence = valence

            # Spoken information flow (pure physical: word rate + rhetorical accent / subtitle active window)
            if word_events:
                words_in_win = sum(w_wt for wt, w_wt, _ in word_events if abs(wt - t) <= 1.0)
                word_rate_norm = min(1.0, (words_in_win / 2.0) / 4.2)
                accent_near = any(acc and abs(wt - t) <= 0.55 for wt, _, acc in word_events)
                speech_flow = min(1.0, max(word_rate_norm, 0.72) if accent_near else word_rate_norm)
            elif sub_cues:
                sub_active = any(cue.start_s <= t <= cue.end_s for cue in sub_cues)
                word_rate_norm = 0.55 if sub_active else 0.0
                speech_flow = word_rate_norm
            else:
                word_rate_norm = min(1.0, voice_energy * 0.75)
                speech_flow = word_rate_norm

            # Pure-physical narrative drive ("Story"): adaptive across voiced vs pure-visual films.
            # Emphasizes real state transitions (|Δvalence| + structural turn) over static polarity offset.
            # Strictly ZERO Plan contamination; zeroed during audio vacuum.
            if in_vacuum:
                story_drive = 0.0
            else:
                min_turn_dist = min((abs(st - t) for st in structural_turns_s), default=99.0)
                turn_impulse = max(0.0, 1.0 - min_turn_dist / 1.6)
                valence_shift_drive = min(1.0, valence_delta * 2.2 + abs(valence) * 0.20)
                if has_speech_channel:
                    story_drive = max(
                        0.0,
                        min(1.0, 0.45 * speech_flow + 0.30 * turn_impulse + 0.25 * valence_shift_drive),
                    )
                else:
                    story_drive = max(
                        0.0,
                        min(1.0, 0.55 * turn_impulse + 0.45 * valence_shift_drive),
                    )

            # Physical arousal / Arc (NEVER uses pixel chroma, ZERO Plan contamination, co-sourced with story_drive).
            # Dominant-channel + multi-channel blend so restrained-camera musical climaxes reach their
            # genuine psychoacoustic energy (~0.70-0.85) without requiring rapid MTV cut density.
            audio_component = max(music_energy, 0.70 * voice_energy, 0.85 * sfx_impulse)
            rhythm_component = 0.60 * cut_density + 0.40 * sfx_impulse
            if has_any_audio:
                peak_drive = max(motion_norm, audio_component)
                mean_drive = (
                    0.34 * motion_norm
                    + 0.34 * audio_component
                    + 0.16 * rhythm_component
                    + 0.16 * story_drive
                )
                arousal = max(0.0, min(1.0, 0.55 * mean_drive + 0.45 * peak_drive))
            else:
                peak_drive = max(motion_norm, story_drive * 0.85)
                mean_drive = 0.56 * motion_norm + 0.24 * cut_density + 0.20 * story_drive
                arousal = max(0.0, min(1.0, 0.60 * mean_drive + 0.40 * peak_drive))
            # Keep backend arousal & LiveBench curve 1:1 during explicit 0ms audio vacuums.
            if in_vacuum:
                arousal = round(min(arousal * 0.12, 0.12), 4)

            # Cognitive load (pure physical: speaking word rate + active visual layers + motion)
            active_vis_layers = sum(1 for c0, c1 in visual_spans if c0 <= t <= c1)
            layer_norm = min(1.0, active_vis_layers / 4.0)
            cognitive_load = max(0.0, min(1.0, 0.55 * word_rate_norm + 0.25 * layer_norm + 0.20 * motion_norm))

            # Audio-visual sync score (pure physical)
            if beat_grid and visual_cuts_s:
                near_cut = min(visual_cuts_s, key=lambda c: abs(c - t))
                if abs(near_cut - t) <= 1.2:
                    dist_beat = min(abs(near_cut - b) for b in beat_grid)
                    sync_score = max(0.0, min(1.0, 1.0 - max(0.0, dist_beat - 0.06) / 0.35))
                else:
                    sync_score = max(0.0, min(1.0, 1.0 - abs(motion_norm - audio_component)))
            elif has_any_audio:
                sync_score = max(0.0, min(1.0, 1.0 - abs(motion_norm - audio_component)))
            else:
                sync_score = 0.5

            measured_samples.append({
                "t": t,
                "arousal": round(arousal, 4),
                "valence": round(valence, 4),
                "valence_vis": round(v_vis, 4),
                "valence_aud": round(v_aud, 4),
                "story": round(story_drive, 4),
                "motion": round(motion, 4),
                "motion_norm": round(motion_norm, 4),
                "luma": round(luma, 4),
                "warmth": round(warmth, 4),
                "chroma": round(chroma, 4),
                "cognitive_load": round(cognitive_load, 4),
                "sync_score": round(sync_score, 4),
                "barcode_hex": barcode_hex,
                **({"in_vacuum": True} if in_vacuum else {}),
            })

    # 3. Arc shape classification (computed before SSM so unauthored steady films are also exempt)
    if len(measured_samples) >= 2:
        arc_shape = classify_narrative_arc(
            [s["valence"] for s in measured_samples],
            [s["arousal"] for s in measured_samples],
        )
    else:
        planned_vals = [b["valence"] for b in planned_beats if b.get("valence") is not None]
        if len(planned_vals) >= 2:
            arc_shape = classify_narrative_arc(
                planned_vals,
                [b["arousal"] for b in planned_beats],
            )
        else:
            arc_shape = {"id": "steady", "confidence": 0.0}

    exempt_steady = bool(is_calm_plan or (not planned_beats and arc_shape.get("id") == "steady"))

    # 4. SSM summary (upgraded with full 4-D physical vectors and calm/steady exemption)
    ssm_summary: dict[str, Any] | None = None
    eff_dur = float(tel.get("duration_s") or duration_s) if tel else duration_s
    if len(measured_samples) >= 2 and eff_dur > 0.0:
        vecs = [
            [
                s["arousal"],
                (s["valence"] + 1.0) / 2.0,
                s["cognitive_load"],
                s["motion_norm"],
            ]
            for s in measured_samples
        ]
        ssm_summary = compute_ssm_structure(vecs, eff_dur, exempt_steady=exempt_steady)
    elif tel and isinstance(tel.get("affective_structure"), dict):
        raw_ssm = tel["affective_structure"]
        ssm_summary = {
            "physical_turns_s": list(raw_ssm.get("physical_turns_s") or []),
            "stagnant_block_windows": [] if exempt_steady else list(raw_ssm.get("stagnant_block_windows") or []),
            "bookend_echo": bool(raw_ssm.get("bookend_echo")),
            "bookend_similarity": float(raw_ssm.get("bookend_similarity") or 0.0),
        }

    # 5. Color telemetry audit
    color_telemetry = tel.get("color_telemetry") if tel and isinstance(tel.get("color_telemetry"), dict) else None

    # 6. Plan-vs-Actual & Structural Diagnostics (advisory only; respects calm/steady exemption)
    diagnostics: list[dict[str, Any]] = []
    if planned_beats and measured_samples:
        m_arc_diag = music_arc if isinstance(music_arc, dict) else {}
        diag_vacuums = [v for v in (m_arc_diag.get("vacuum_windows") or []) if isinstance(v, dict)]
        diag_music_clips = [mc for mc in (m_arc_diag.get("music_clips") or []) if isinstance(mc, dict)]
        diag_sections = [s for s in (m_arc_diag.get("sections") or []) if isinstance(s, dict)]
        diag_beats_grid = [float(b) for b in (m_arc_diag.get("beats") or []) if isinstance(b, (int, float))]
        tb_diag = float(content.settings.timebase or 90000)
        diag_vis_cuts = [
            clip.range.start / tb_diag
            for tr in content.timeline.tracks
            if tr.kind == "visual"
            for clip in tr.clips
            if clip.range.end > clip.range.start and clip.range.start > 0
        ]
        beat_by_num = {int(b.get("number") or 0): b for b in beats}

        for pb in planned_beats:
            s0 = pb["start_s"]
            s1 = pb["end_s"]
            bnum = pb["number"]
            in_beat = [s for s in measured_samples if s0 - 0.05 <= s["t"] <= s1 + 0.05]
            if not in_beat:
                mid = (s0 + s1) * 0.5
                in_beat = [min(measured_samples, key=lambda s: abs(s["t"] - mid))]
            meas_ar = round(sum(s["arousal"] for s in in_beat) / len(in_beat), 3)
            meas_val = round(sum(s["valence"] for s in in_beat) / len(in_beat), 3)
            meas_cog = sum(s["cognitive_load"] for s in in_beat) / len(in_beat)
            meas_sync = sum(s["sync_score"] for s in in_beat) / len(in_beat)
            avg_motion_pct = round((sum(s["motion_norm"] for s in in_beat) / len(in_beat)) * 100)
            avg_story_pct = round((sum(s["story"] for s in in_beat) / len(in_beat)) * 100)
            avg_val_vis = round(sum(s["valence_vis"] for s in in_beat) / len(in_beat), 2)
            avg_val_aud = round(sum(s["valence_aud"] for s in in_beat) / len(in_beat), 2)
            avg_cog_pct = round(meas_cog * 100)
            plan_ar = pb["arousal"]
            plan_val = pb["valence"]

            if not exempt_steady and plan_ar >= 0.70 and (plan_ar - meas_ar) >= 0.30:
                reasons: list[str] = []
                if avg_motion_pct < 35:
                    reasons.append(f"low visual motion ({avg_motion_pct}%)")
                if avg_story_pct < 35:
                    reasons.append(f"flat story/cut drive ({avg_story_pct}%)")
                if not reasons:
                    reasons.append(f"restrained motion ({avg_motion_pct}%) and audio push")
                diagnostics.append({
                    "id": f"diag:under:{bnum}",
                    "kind": "arousal_underdelivered",
                    "severity": "warn",
                    "start_s": s0,
                    "end_s": s1,
                    "beat_number": bnum,
                    "planned_arousal": plan_ar,
                    "planned_valence": plan_val,
                    "measured_arousal": meas_ar,
                    "measured_valence": meas_val,
                    "cause_hint": (
                        f"Planned {plan_ar * 10:.1f} vs measured {meas_ar * 10:.1f}: "
                        f"{' + '.join(reasons)}. Add closer camera/subject motion or stronger stem lift."
                    ),
                })
            elif plan_ar <= 0.35 and (meas_ar - plan_ar) >= 0.35:
                diagnostics.append({
                    "id": f"diag:over:{bnum}",
                    "kind": "arousal_overheated",
                    "severity": "warn",
                    "start_s": s0,
                    "end_s": s1,
                    "beat_number": bnum,
                    "planned_arousal": plan_ar,
                    "planned_valence": plan_val,
                    "measured_arousal": meas_ar,
                    "measured_valence": meas_val,
                    "cause_hint": (
                        f"Planned quiet {plan_ar * 10:.1f} vs measured {meas_ar * 10:.1f} "
                        f"(motion {avg_motion_pct}%, story drive {avg_story_pct}%): ease motion or duck drums."
                    ),
                })

            if plan_val is not None and abs(plan_val - meas_val) >= 0.55:
                plan_tone = "warm/bright" if plan_val >= 0.15 else ("cool/tense" if plan_val <= -0.15 else "neutral")
                meas_tone = "warm" if meas_val >= 0.15 else ("cool/dark" if meas_val <= -0.15 else "neutral")
                diagnostics.append({
                    "id": f"diag:val:{bnum}",
                    "kind": "valence_mismatch",
                    "severity": "info",
                    "start_s": s0,
                    "end_s": s1,
                    "beat_number": bnum,
                    "planned_arousal": plan_ar,
                    "planned_valence": plan_val,
                    "measured_arousal": meas_ar,
                    "measured_valence": meas_val,
                    "cause_hint": (
                        f"Planned {plan_tone} ({plan_val:+.2f}) vs measured {meas_tone} ({meas_val:+.2f}: "
                        f"visual {avg_val_vis:+.2f}, music {avg_val_aud:+.2f})."
                    ),
                })

            if meas_cog >= 0.82 and (pb.get("story_role") in {"breath", "outro"} or plan_ar <= 0.40):
                diagnostics.append({
                    "id": f"diag:cog:{bnum}",
                    "kind": "cognitive_overload",
                    "severity": "info",
                    "start_s": s0,
                    "end_s": s1,
                    "beat_number": bnum,
                    "planned_arousal": plan_ar,
                    "planned_valence": plan_val,
                    "measured_arousal": meas_ar,
                    "measured_valence": meas_val,
                    "cause_hint": (
                        f"Cognitive load hit {avg_cog_pct}% (motion {avg_motion_pct}%, dense speech/layers) "
                        f"during a beat meant for breathing room."
                    ),
                })

            # Cross-Modal Sync sentinel (P0-7): flag weak audio-visual beat alignment on active cuts
            beat_cuts = [ct for ct in diag_vis_cuts if s0 - 0.15 <= ct <= s1 + 0.15]
            if not exempt_steady and diag_beats_grid and beat_cuts and meas_sync < 0.42:
                worst_delta_ms = max(
                    round(min(abs(ct - b) for b in diag_beats_grid) * 1000)
                    for ct in beat_cuts
                )
                if worst_delta_ms >= 120:
                    diagnostics.append({
                        "id": f"diag:sync:{bnum}",
                        "kind": "sync_miss",
                        "severity": "info",
                        "start_s": s0,
                        "end_s": s1,
                        "beat_number": bnum,
                        "planned_arousal": plan_ar,
                        "planned_valence": plan_val,
                        "measured_arousal": meas_ar,
                        "measured_valence": meas_val,
                        "cause_hint": f"Visual cuts drift ~{worst_delta_ms}ms off the music beat grid (sync {meas_sync:.2f}); tighten cut timing or stem accent.",
                    })

            # Planned breath / vacuum fulfillment sentinel (advisory only): warn only if explicit vacuum/breath
            # was planned while continuous music plays with neither a vacuum window nor a stem drop.
            b_meta = beat_by_num.get(bnum) or {}
            planned_breath = float(pb.get("breath_s") or 0.0)
            planned_sound_role = str(b_meta.get("sound_role") or "")
            expects_audio_drop = (
                planned_sound_role == "vacuum"
                or (planned_breath >= 0.35 and (pb.get("story_role") in {"breath", "turn"} or planned_sound_role == "pure_voice"))
            )
            if expects_audio_drop and diag_music_clips:
                music_covers_beat = any(
                    float(mc.get("start_s", 0.0)) < s1 - 0.2 and float(mc.get("end_s", 0.0)) > s0 + 0.2
                    for mc in diag_music_clips
                )
                has_vacuum_in_beat = any(
                    float(v.get("end_s", 0.0)) > s0 - 0.25 and float(v.get("start_s", 0.0)) < s1 + 0.25
                    for v in diag_vacuums
                )
                has_stem_drop_in_beat = any(
                    float(sec.get("end_s", 0.0)) > s0 and float(sec.get("start_s", 0.0)) < s1
                    and str(sec.get("stem_shift") or "") in {"silence", "drums_drop", "vocal_pocket"}
                    for sec in diag_sections
                )
                if music_covers_beat and not has_vacuum_in_beat and not has_stem_drop_in_beat:
                    diagnostics.append({
                        "id": f"diag:breath:{bnum}",
                        "kind": "breath_unfulfilled",
                        "severity": "info",
                        "start_s": s0,
                        "end_s": s1,
                        "beat_number": bnum,
                        "planned_arousal": plan_ar,
                        "planned_valence": plan_val,
                        "measured_arousal": meas_ar,
                        "measured_valence": meas_val,
                        "cause_hint": "Planned breath/drop beat has uninterrupted music; consider arrange_music drum drop or a brief vacuum window.",
                    })

    if ssm_summary and not exempt_steady:
        for w_idx, win in enumerate(ssm_summary.get("stagnant_block_windows") or []):
            w0 = float(win.get("start_s", 0.0))
            w1 = float(win.get("end_s", w0))
            mid = (w0 + w1) * 0.5
            matched_b = next((b["number"] for b in beats if b["start_s"] <= mid <= b["end_s"]), None)
            diagnostics.append({
                "id": f"diag:stag:{w_idx}",
                "kind": "stagnant_block",
                "severity": "warn",
                "start_s": round(w0, 2),
                "end_s": round(w1, 2),
                "beat_number": matched_b,
                "planned_arousal": None,
                "planned_valence": None,
                "measured_arousal": None,
                "measured_valence": None,
                "cause_hint": "Extended mid-film self-similar block with flat arousal; consider a visual or audio state shift.",
            })

    if color_telemetry and isinstance(color_telemetry.get("warnings"), list):
        _COLOR_HINTS = {
            "oversaturated_ai_slop": "High OKLab chroma ratio suggests oversaturated neon/AI palette; dial back saturation or unify grade.",
            "hue_clutter": "Many competing hue clusters across scenes; consolidate toward a tighter palette.",
            "abrupt_palette_drift": "Sharp cross-scene background color jumps without unifying palette continuity.",
        }
        for c_warn in color_telemetry["warnings"]:
            diagnostics.append({
                "id": f"diag:color:{c_warn}",
                "kind": f"color_{c_warn}",
                "severity": "info",
                "start_s": 0.0,
                "end_s": round(max(0.0, eff_dur), 2),
                "beat_number": None,
                "planned_arousal": None,
                "planned_valence": None,
                "measured_arousal": None,
                "measured_valence": None,
                "cause_hint": _COLOR_HINTS.get(str(c_warn), "Color palette continuity advisory."),
            })

    return {
        "arc_shape": arc_shape,
        "planned_beats": planned_beats,
        "measured_samples": measured_samples,
        "diagnostics": diagnostics[:8],
        "ssm_summary": ssm_summary,
        "color_telemetry": color_telemetry,
    }


def build_director_score(
    content: CompositionContent,
    storyboard: dict[str, Any],
    *,
    creative_state: dict[str, Any] | None = None,
    music_arc: dict[str, Any] | None = None,
    script_pictures: dict[str, str] | None = None,
    affective_telemetry: dict[str, Any] | None = None,
    approved_arc_beats: list[dict[str, Any]] | None = None,
    waveforms: dict[str, Any] | None = None,
    chroma_profiles: dict[str, dict[str, Any]] | None = None,
    words: list[dict[str, Any]] | None = None,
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
            _clean(plan.get("materials"), 640) if plan else ""
        ) or _clean(sc.get("visual_description"), 640) or _clean(pictures.get(sid), 640)

        beat_row: dict[str, Any] = {
            "scene_id": sid,
            "number": int(sc.get("number") or (idx + 1)),
            "start_s": start_s,
            "end_s": end_s,
            "title": scene_title,
            **({"story_role": plan["story_role"]} if plan and plan.get("story_role") else {}),
            **({"causal_shift": _clean(plan.get("causal_shift"), 200)} if plan and plan.get("causal_shift") else {}),
            **({"emotion_energy": plan["emotion_energy"]} if plan and isinstance(plan.get("emotion_energy"), int) else {}),
            **({"emotion_valence": round(float(plan["emotion_valence"]), 3)} if plan and isinstance(plan.get("emotion_valence"), (int, float)) and not isinstance(plan.get("emotion_valence"), bool) else {}),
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

    duration_s = float(storyboard.get("duration_seconds") or 0.0)
    if duration_s <= 0.0 and beats:
        duration_s = max(float(b["end_s"]) for b in beats)
    affective_model = _build_affective_model(
        content,
        beats,
        plans,
        duration_s=duration_s,
        music_arc=music_arc,
        affective_telemetry=affective_telemetry,
        approved_arc_beats=approved_arc_beats,
        waveforms=waveforms,
        chroma_profiles=chroma_profiles,
        words=words,
    )

    return {
        **({"rhythm_axis": rhythm_axis} if rhythm_axis else {}),
        **({"style_anchor": style_anchor} if style_anchor else {}),
        **({"visual_look": visual_look} if visual_look else {}),
        **({"subtitles_summary": subtitles_summary} if subtitles_summary else {}),
        "camera_moves": camera_moves,
        "beats": beats,
        "affective_model": affective_model,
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
