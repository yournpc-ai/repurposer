"""Evidence from the exported cut, its pinned sources, and the matching saved Skill."""

from pathlib import Path

from PIL import Image

API_ROOT = Path(__file__).resolve().parents[1]


def screenshots(directory: Path | None) -> list[Path]:
    if directory is None:
        # Bundled captures of the desktop product surfaces.
        bundled = API_ROOT.parents[1] / "docs/tasks/affectui-evidence/after"
        paths = [bundled / f"{surface}-1280-light.png" for surface in ("home", "projects")]
    else:
        paths = sorted(directory.iterdir()) if directory.is_dir() else []
    images = [p for p in paths if p.is_file() and p.suffix.lower() in {".png", ".jpg", ".jpeg"}]
    if not images:
        raise ValueError("No PNG/JPG product screenshots found. Supply --assets-dir <directory>.")
    for path in images:
        with Image.open(path) as img:
            if img.format not in {"PNG", "JPEG"}:
                raise ValueError(f"Expected a PNG/JPG screenshot: {path}")
            img.verify()
    return images


def mid_act_seconds(scenes, timebase):
    ordered = sorted((s["range"] for s in scenes), key=lambda r: r["start"])
    if len(ordered) < 3:
        return ()
    return tuple(
        (r["start"] + r["end"]) / (2 * timebase)
        for r in (ordered[0], ordered[len(ordered) // 2], ordered[-1])
    )


def score_cut(version, snapshots, asset_ids):
    from app.editing.catalog import SOUND_ENGINE_NAME, SOUND_ENGINE_VERSION
    from app.editing.timing import SOURCE_TIMEBASE

    tracks = version.timeline["tracks"] if version else []
    scenes = version.scenes if version else []
    settings = version.settings if version else {}
    timebase = settings.get("timebase", SOURCE_TIMEBASE)
    fps = settings.get("fps", {"num": 30, "den": 1})
    frame = fps["den"] / fps["num"]
    anchors = [s["range"]["start"] / timebase for s in scenes]
    effect_peaks = []
    effects = []
    used_images = set()
    speech = any(s.get("speech_clip_ids") for s in scenes)
    for track in tracks:
        for clip in track["clips"]:
            obj = clip["object"]
            source = clip.get("source") or {}
            for ref in [source, *obj.get("resources", [])]:
                snap = snapshots.get(ref.get("snapshot_id"))
                if snap and snap.kind == "image":
                    used_images.add(str(snap.asset_id))
            speech |= obj["kind"] == "speech" or track["role"] == "dialogue"
            snap = snapshots.get(source.get("snapshot_id"))
            meta = (snap.meta or {}) if snap else {}
            origin = meta.get("origin") or {}
            window = source.get("source_range") or {}
            offset = window.get("start", 0) / SOURCE_TIMEBASE
            start = clip["range"]["start"] / timebase
            end = clip["range"]["end"] / timebase
            if track["role"] == "music":
                grid = meta.get("beat_grid") or {}
                rate = grid.get("source_timebase") or 1
                beats = (start + beat / rate - offset for beat in grid.get("beats", []))
                anchors.extend(b for b in beats if start <= b < end)
            if track["role"] == "effect" and obj["kind"] == "audio":
                effects.append(clip["clip_id"])
                if (
                    origin.get("kind") == "sound_recipe"
                    and origin.get("engine") == SOUND_ENGINE_NAME
                    and origin.get("engine_version") == SOUND_ENGINE_VERSION
                ):
                    peak_ms = (origin.get("acoustics") or {}).get("peak_offset_ms")
                    if peak_ms is not None:
                        peak = start + peak_ms / 1000 - offset
                        if start <= peak < end:
                            effect_peaks.append(peak)
    return {
        "uploaded_screenshot_in_cut": bool(used_images & asset_ids),
        "zero_narration": bool(tracks and scenes) and not speech,
        "effect_track_nonempty": bool(effects),
        "sound_engine_peak_on_beat_or_cut": any(
            abs(p - a) <= frame for p in effect_peaks for a in anchors
        ),
    }


def score_delivery(exchanges, template_id, preview_status, preview, media):
    opening = exchanges[0] if exchanges else []
    slots = preview.get("slots") or []
    numbered = [f"[{i:02d}]" for i in range(1, len(slots) + 1)]
    return {
        "autonomous_kinetic_launch": any(
            e["tool"] == "load_skill"
            and e["ok"]
            and e["arguments"].get("skill_id") == "kinetic-launch"
            for e in opening
        ),
        "saved_composition_template": bool(template_id),
        "composition_template_numbered_preview": (
            bool(template_id)
            and preview.get("skill_version_id") == template_id
            and preview_status == 200
            and bool(slots)
            and [s["code"] for s in slots] == numbered
            and all(code in preview.get("copyable_checklist", "") for code in numbered)
        ),
        "export_media_probe": bool(media and media.passed),
        "launch_duration_25_to_30_seconds": bool(
            media and 25 <= (media.duration_seconds or 0) <= 30
        ),
        "cross_act_midpoint_pngs": bool(
            media and len(media.extracted_pngs) == 3 and media.non_black_frames == 3
        ),
    }
