"""Evidence derived from a pinned edit, kept separate from observations of its pixels."""

from __future__ import annotations

import hashlib
import math
import re

from app.editing.alignment import project_word_timings
from app.editing.output_transcript import output_words
from app.editing.source_selection import source_sentences
from app.editing.store import content_of, snapshot_facts
from app.tools.video.alignment_store import ready_alignment
from app.tools.video.review_style import style_times


def review_requirements(basis, current_request):
    """Keep the referenced document and user decisions. Do not pass invitation prose or ledger."""
    commitments = basis["commitments"]
    if commitments:
        commitments = dict(commitments)
        for key in ("approved", "style"):
            if ref := commitments.get(key):
                commitments[key] = {k: v for k, v in ref.items() if k != "invitation"}
        commitments["user_history"] = [
            {**entry, "qa": [pair for pair in entry["qa"] if not pair.get("muted")]}
            for entry in commitments["user_history"]
        ]
    return {
        "target": {
            k: basis[k] for k in ("project_id", "composition_id", "version_id", "content_digest")
        },
        "commitments": commitments,
        "current_user_request": current_request,
    }


def source_pins(basis):
    pins = {s["snapshot_id"]: s["snapshot_digest"] for s in basis["sources"]}
    for key in ("approved", "style"):
        ref = (basis["commitments"] or {}).get(key) or {}
        for sid, digest in ref.get("evidence", {}).items():
            if pins.setdefault(sid, digest) != digest:
                raise ValueError("Conflicting evidence digests.")
    return pins


def _gain_evidence(clip, fps):
    """Match audio-plan.ts. The dB trim and the local linear envelope both apply."""
    obj = clip["object"]
    if obj["kind"] not in ("video", "speech", "audio") or obj.get("muted"):
        return {}
    for anim in clip.get("animations") or []:
        if (
            anim["property"] != "audio.gain"
            or anim.get("target_object_id") != obj.get("object_id")
            or anim.get("target_text_part_id") is not None
        ):
            continue
        keys = sorted(anim["keyframes"], key=lambda k: k["at"])
        shown = keys if len(keys) <= 24 else keys[:12] + keys[-12:]
        return {
            "gain_automation": {
                "local_seconds_linear_gain": [
                    [round(k["at"] / fps, 4), float(k["value"])] for k in shown
                ],
                "omitted_middle": len(keys) - len(shown),
            }
        }
    return {}


async def execution_map(db, owner_id, version, spec):
    """Project only the used recording ranges. Omit ambiguous time maps and dubbed source speech."""
    content = content_of(version, project_scenes=True)
    clips = {c.clip_id: c for t in content.timeline.tracks for c in t.clips}
    fps = spec["fps"]["num"] / spec["fps"]["den"]
    words, rows, tracks, missing = [], [], [], []
    alignments = {}
    snapshots = await snapshot_facts(
        db,
        {
            c.source.snapshot_id
            for c in clips.values()
            if c.source and c.object.kind in ("audio", "speech", "video")
        },
    )
    for track in spec["tracks"]:
        linear = []
        for c in track["clips"]:
            obj = c["object"]
            cid = c["clip_id"]
            clip = clips.get(cid)
            row = {
                "clip": cid,
                "role": track["role"],
                "kind": obj["kind"],
                "seconds": [round(c[k] / fps, 4) for k in ("start_frame", "end_frame")],
            }
            if clip and clip.source:
                row["snapshot_id"] = str(clip.source.snapshot_id)
            if obj.get("asset_ids"):
                row["program_sources"] = [str(k) for k in obj["asset_ids"]]
            if obj.get("text"):
                row["screen_text"] = obj["text"][:320]
            if clip and clip.object.kind == "speech":
                row["script_text"] = clip.object.text[:400]
            if obj["kind"] == "video":
                row["muted"] = obj.get("muted", False)
            if obj.get("gain_db") is not None:
                row["gain_db"] = obj["gain_db"]
            row.update(_gain_evidence(c, fps))
            rows.append(row)
            if track["role"] != "dialogue" and not (
                obj["kind"] == "video" and not obj.get("muted")
            ):
                continue
            if (
                c.get("audio_override")
                or c.get("source_time_curve")
                or c.get("playback_rate", 1) <= 0
            ):
                missing.append(cid)
                continue
            ref = getattr(clip.object, "alignment", None) if clip else None
            if not clip or not clip.source:
                # Generated speech can be identified only by its executed audio digest.
                linear.append(c)
                continue
            facts = snapshots.get(clip.source.snapshot_id) or {}
            if (
                facts.get("owner_id") != owner_id
                or facts.get("digest") != clip.source.snapshot_digest
                or (c.get("source") or {}).get("digest") != clip.source.snapshot_digest
            ):
                missing.append(cid)
                continue
            try:
                if ref:
                    if ref.alignment_id not in alignments:
                        alignments[ref.alignment_id] = await ready_alignment(
                            db, owner_id=owner_id, alignment_id=ref.alignment_id
                        )
                    alignment, snap, payload = alignments[ref.alignment_id]
                    if (
                        alignment.content_digest != ref.content_digest
                        or clip.source.snapshot_id != snap.id
                        or snap.digest != clip.source.snapshot_digest
                    ):
                        raise ValueError("Unrelated alignment")
                    sentences = payload.sentences
                else:
                    meta = facts["meta"]
                    nested = meta.get("transcript")
                    tokens = meta.get("words") or (
                        nested.get("words") if isinstance(nested, dict) else None
                    )
                    sentences = source_sentences(
                        tokens, duration_ticks=facts.get("duration_ticks") or 0
                    )
                axis = project_word_timings(clip, sentences, timebase=content.settings.timebase)
            except (TypeError, ValueError, OverflowError):
                missing.append(cid)
                continue
            for sentence in axis["sentences"]:
                for w in sentence["words"]:
                    words.append(
                        [w["text"], round(w["start_s"], 4), round(w["end_s"], 4), cid, w["timing"]]
                    )
        if linear:
            tracks.append({**track, "clips": linear})
    for w in await output_words(db, owner_id, {**spec, "tracks": tracks}):
        words.append([w["text"], round(w["start"], 4), round(w["end"], 4), w["clip_id"], "digest"])
    rhythm = spec.get("rhythm") or {}
    if not words and not missing:
        for w in rhythm.get("speech_words") or []:
            words.append([w["text"], w["start_s"], w["end_s"], None, "compiled"])
    subtitles_spec = spec.get("subtitles")
    if not words and isinstance(subtitles_spec, dict):
        for cue in subtitles_spec.get("cues") or []:
            for w in cue.get("words") or []:
                words.append([w["text"], round(float(w["start_s"]), 4), round(float(w["end_s"]), 4), cue.get("cue_id"), "subtitle"])
    words.sort(key=lambda w: w[1])
    subtitles_summary = None
    if isinstance(subtitles_spec, dict):
        sub_cues = subtitles_spec.get("cues") or []
        sub_style = subtitles_spec.get("style") or {}
        subtitles_summary = {
            "render_mode": subtitles_spec.get("render_mode", "builtin"),
            "preset_id": sub_style.get("preset") or sub_style.get("preset_id"),
            "font_size": sub_style.get("font_size"),
            "position": sub_style.get("position"),
            "cue_count": len(sub_cues),
            "cues": [
                [round(float(c["start_s"]), 3), round(float(c["end_s"]), 3), str(c.get("text", ""))[:160]]
                for c in sub_cues[:40]
            ],
        }
    return {
        "executed_clips": rows[:100],
        "omitted_clips": max(0, len(rows) - 100),
        "word_columns": ["text", "start_s", "end_s", "clip_id", "timing"],
        "words": words[:240],
        "omitted_words": max(0, len(words) - 240),
        "excluded_word_tracks": missing[:32],
        "beats_s": (rhythm.get("beats_s") or [])[:80],
        **({"subtitles": subtitles_summary} if subtitles_summary is not None else {}),
        "transitions": [
            {k: tr.get(k) for k in ("kind", "start_frame", "cut_frame", "end_frame")}
            for tr in (spec.get("transitions") or [])[:32]
        ],
    }


def _clip_index(version):
    clock = version.settings["timebase"]
    result = {}
    for track in version.timeline["tracks"]:
        for clip in track["clips"]:
            obj = clip["object"]
            fields = {
                "role": track["role"],
                "kind": obj["kind"],
                "seconds": [clip["range"][k] / clock for k in ("start", "end")],
            }
            # Include embedded original sound, trims, overrides, fades and automation.
            if track["kind"] == "audio" or obj["kind"] == "video":
                audio = {
                    k: clip.get(k)
                    for k in (
                        "source",
                        "audio_override",
                        "range",
                        "source_time_curve",
                        "playback_rate",
                        "preserve_pitch",
                    )
                }
                audio["object"] = (
                    obj
                    if track["kind"] == "audio"
                    else {
                        k: obj.get(k)
                        for k in ("muted", "gain_db", "audio_lead_seconds", "audio_trail_seconds")
                    }
                )
                audio["gain"] = [a for a in clip.get("animations") or [] if "gain" in a["property"]]
                fields["audio"] = audio
            result[clip["clip_id"]] = (fields, clip)
    return result


def changes_since(previous, current, issues):
    """Compare saved structures. Equal track settings cannot verify the final mix."""
    before, after = _clip_index(previous), _clip_index(current)
    changes = []
    for key in sorted(before.keys() | after.keys()):
        old, new = before.get(key, ({}, None)), after.get(key, ({}, None))
        if old == new:
            continue
        spans = [x["seconds"] for x in (old[0], new[0]) if x]
        windows = [item["recheck_seconds"] for item in issues if item.get("recheck_seconds")]
        changes.append(
            {
                "clip_id": key,
                "role": (new[0] or old[0])["role"],
                "before_s": old[0].get("seconds"),
                "after_s": new[0].get("seconds"),
                "audio_edit_changed": old[0].get("audio") != new[0].get("audio"),
                "outside_recheck": bool(windows)
                and not any(a < hi and b > lo for a, b in spans for lo, hi in windows),
            }
        )
    changes.sort(key=lambda x: (not x["audio_edit_changed"], not x["outside_recheck"]))
    return {
        "from_version": str(previous.id),
        "to_version": str(current.id),
        "clips": changes[:48],
        "omitted": max(0, len(changes) - 48),
        "settings_changed": previous.settings != current.settings,
        "transitions_changed": previous.timeline.get("transitions")
        != current.timeline.get("transitions"),
    }


def focus_times(spec, execution, dossier, previous=(), telemetry=None):
    """One bounded group of actual frames. Prioritize a known defect, telemetry cue, and its new placement."""
    fps = spec["fps"]["num"] / spec["fps"]["den"]
    last = spec["duration_frames"] - 1
    chosen = {}

    def add(t):
        if t is not None and math.isfinite(t) and 0 <= t < (last + 1) / fps:
            frame = min(last, round(t * fps))
            chosen[frame] = frame / fps

    changed = execution.get("changes", {}).get("clips", [])
    for issue in previous:
        add(issue.get("time_seconds"))
        for row in changed:
            if (
                row["clip_id"] == issue.get("clip_id")
                and row["after_s"]
                and row["before_s"]
                and issue.get("time_seconds") is not None
            ):
                add(issue["time_seconds"] + row["after_s"][0] - row["before_s"][0])
        if len(chosen) >= 2:
            break
    # Reserve a spot for an unexpected visual edit, even when speech uses the other slots.
    for row in changed:
        if row["outside_recheck"] and not row["audio_edit_changed"]:
            add(sum(row["after_s"] or row["before_s"]) / 2)
            break
    if isinstance(telemetry, dict):
        motion = telemetry.get("motion_telemetry") or {}
        if isinstance(motion, dict):
            for ts in motion.get("near_blank_timestamps") or []:
                val = ts.get("seconds") if isinstance(ts, dict) else ts
                if isinstance(val, (int, float)) and not isinstance(val, bool):
                    add(float(val))
            for hold in motion.get("static_hold_windows") or []:
                if isinstance(hold, dict):
                    s, e = hold.get("start_seconds"), hold.get("end_seconds")
                    if isinstance(s, (int, float)) and isinstance(e, (int, float)):
                        add((float(s) + float(e)) / 2.0)
        dom_entries = telemetry.get("dom_telemetry") or []
        if isinstance(dom_entries, list):
            for entry in dom_entries:
                if not isinstance(entry, dict):
                    continue
                if entry.get("tiny_text_nodes") or entry.get("clipped_text_nodes") or entry.get("text_overlap_pairs"):
                    sec = entry.get("seconds")
                    if isinstance(sec, (int, float)) and not isinstance(sec, bool):
                        add(float(sec))
    for moment in style_times(dossier, execution, spec):
        add(moment)
    commitments = dossier.get("commitments") or {}
    approved = (commitments.get("approved") or {}).get("document") or {}
    script = str(approved.get("content") or "").casefold()
    requests = " ".join(
        text
        for entry in commitments.get("user_instructions", [])
        for text in [*entry["change"], *entry["keep"]]
    ).casefold()
    requests += " " + str(dossier.get("current_user_request") or "").casefold()
    anchors = []
    for token, start, end, _, timing in execution["words"]:
        word = token.strip().casefold().strip(".,!?。，！？")
        if timing == "interpolated" or not word or word in {"the", "a", "of", "and", "to", "in"}:
            continue
        count = script.count(word)
        score = (
            6 * (word in requests)
            + 4 * bool(re.search(r"\d", word))
            + 3 * (count > 1)
            + (count > 0)
            + min(len(word), 10) / 10
        )
        anchors.append((score, start, end))
    if anchors:
        _, start, end = max(anchors, key=lambda a: a[0])
        add((start + end) / 2)
        add(max(0, start - 0.2))
        add(min(last / fps, end + 0.2))
        for _, a, b in sorted(anchors, reverse=True):
            if b < start - 0.3 or a > end + 0.3:
                add((a + b) / 2)
                break
    for row in changed:
        if row["after_s"] and not row["audio_edit_changed"]:
            add(sum(row["after_s"]) / 2)
            break
    if not chosen:
        for row in execution.get("executed_clips", []):
            if row.get("screen_text") and row["screen_text"].casefold() in requests:
                add(sum(row["seconds"]) / 2)
                break
    if not anchors and execution["transitions"]:
        tr = execution["transitions"][0]
        for n in [int(tr["start_frame"] or 0) - 1, tr["cut_frame"], tr["end_frame"]]:
            if n is not None:
                add(n / fps)
    if previous:
        for issue in previous:
            for point in issue.get("recheck_seconds") or []:
                add(point)
    return sorted(list(chosen.values())[:4])


def attachment_facts(media):
    facts = []
    for item in media:
        payload = item.data_url.partition(",")[2]
        facts.append(
            {
                "type": str(item.type),
                "mime": item.mime,
                "encoded_sha256": hashlib.sha256(payload.encode()).hexdigest(),
            }
        )
    return facts
