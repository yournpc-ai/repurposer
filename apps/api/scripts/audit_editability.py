"""Offline P0.1 probe. From apps/api: .venv/bin/python -m scripts.audit_editability

Read one local DB snapshot. Print counts only. No API calls, writes, rendering or
media reads. Edits are probes on deep copies, never persisted. Each feature is
counted once per work per cohort, even when many clips or deliveries qualify.
"""

import asyncio
import json
from collections import Counter
from uuid import UUID

from sqlalchemy import select, text

from app.editing.edits import UpdateClip, apply_ops
from app.editing.scenes import derive_scenes
from app.editing.schemas import ClipSource, TimeRange
from app.editing.store import content_of, snapshot_facts
from app.editing.timing import SOURCE_TIMEBASE
from app.editing.validators import validate_content
from app.editing.video_spec import compile_video_spec
from app.models.database import AsyncSessionLocal, engine
from app.models.schemas import RenderStatus
from app.models.tables import Composition, CompositionVersion, Output


def clips(content):
    return [clip for track in content.timeline.tracks for clip in track.clips]


def scene_ranges(content):
    return [(s.scene_id, s.range.start, s.range.end) for s in content.scenes]


def probe(content, baseline, facts, edit):
    """Require normal validation and exactly the requested clip-level change."""
    result = apply_ops(content, [edit], {})
    if not result.scenes or any(scene.derived for scene in result.scenes):
        derive_scenes(result)
    validate_content(result, facts)
    expected = baseline.timeline.model_copy(deep=True)
    target = next(c for t in expected.tracks for c in t.clips if c.clip_id == edit.clip_id)
    if edit.source is not None:
        target.source = edit.source
    else:
        target.object = edit.object
    if (
        expected != result.timeline
        or result.timeline == baseline.timeline
        or scene_ranges(result) != scene_ranges(baseline)
    ):
        raise ValueError("unexpected timeline difference")


def swaps(content, candidates, facts):
    """Use a different, already-bound source of the same type. No new media."""
    for clip in candidates:
        length = clip.range.end - clip.range.start
        ticks, remainder = divmod(length * SOURCE_TIMEBASE, content.settings.timebase)
        for other in content.sources:
            fact = facts[other.snapshot_id]
            if fact["kind"] != clip.object.kind or fact["digest"] == clip.source.snapshot_digest:
                continue
            window = None
            if clip.object.kind == "video":
                if remainder or (fact["duration_ticks"] or 0) < ticks:
                    continue
                window = TimeRange(start=0, end=ticks)
            yield UpdateClip(
                clip_id=clip.clip_id,
                op="update_clip",
                source=ClipSource(
                    snapshot_id=other.snapshot_id,
                    snapshot_digest=fact["digest"],
                    source_range=window,
                ),
            )


def scene_control(content, facts):
    """Remove persisted grouping on a copy. Compare compiled data, not pixels."""
    found = set()
    if content.scenes:
        found.add("all_derived" if all(s.derived for s in content.scenes) else "explicit_scene")
    if any(s.intent or s.speech_clip_ids or s.visual_description for s in content.scenes):
        found.add("scene_metadata")
    stripped = content.model_copy(deep=True)
    stripped.scenes = []
    for clip in clips(stripped):
        clip.scene_id = None
    try:
        validate_content(stripped, facts)
    except ValueError:
        return found | {"without_scene_invalid"}
    found.add("without_scene_valid")
    # Use identical sentinel provenance to isolate the effect of grouping.
    specs = []
    for candidate in (content, stripped):
        try:
            spec = compile_video_spec(
                candidate,
                facts,
                composition_id=UUID(int=0),
                version_id=UUID(int=0),
                content_digest="0" * 64,
            )
        except (ValueError, AttributeError) as exc:
            return found | {
                ("original_compile_" if not specs else "stripped_compile_") + type(exc).__name__
            }
        if not specs and len(spec.get("scene_cuts", [])) > 1:
            found.add("multiple_derived_cuts")
        spec.pop("scene_cuts", None)
        for track in spec["tracks"]:
            for clip in track["clips"]:
                clip.pop("scene_id", None)
        specs.append(spec)
    return found | {"same_spec_except_grouping" if specs[0] == specs[1] else "other_spec_delta"}


def observations(content, facts):
    items = clips(content)
    visual = [c for t in content.timeline.tracks if t.kind == "visual" for c in t.clips]
    if not visual:
        return {"no_visual"}
    found = {"visual"}
    found.update(c.object.kind for c in visual)
    programs = [c.object for c in visual if c.object.kind == "program"]
    refs = {str(a) for program in programs for a in program.asset_ids}
    if refs:
        found.add("program_assets")
    if programs and not found.intersection({"text", "image", "video"}):
        found.add("program_without_text_image_video")
    if any("motionMath" in p.source or "@rookie/motion-math" in p.source for p in programs):
        found.add("legacy_motion_string")
    if any(c.source and str(c.source.snapshot_id) in refs for c in visual):
        found.add("same_source_as_program")
    videos = [c for c in visual if c.object.kind == "video" and c.source]
    muted = [c for c in videos if c.object.muted]
    if any(c.range.end - c.range.start == 5 * content.settings.timebase for c in videos):
        found.add("any_five_second_video")
    if muted:
        found.add("muted_video")
    connected = {i for t in content.timeline.transitions for i in (t.from_clip_id, t.to_clip_id)}
    plain = [
        c
        for c in visual
        if c.source
        and c.clip_id not in connected
        and not c.linked_group_id
        and not c.source_time_curve
        and c.playback_rate == 1
        and not c.audio_override
        and str(c.source.snapshot_id) not in refs
    ]
    simple = [c for c in plain if c.object.kind == "video" and c.object.muted]
    images = [c for c in plain if c.object.kind == "image"]
    five = [c for c in simple if c.range.end - c.range.start == 5 * content.settings.timebase]
    if any(c.range.start == 8 * content.settings.timebase for c in five):
        found.add("exact_8_13")
    groups = {"simple_video": simple, "five_seconds": five, "simple_image": images}
    found.update(key for key, group in groups.items() if group)
    try:
        validate_content(content, facts)
    except ValueError:
        found.add("invalid_base")
        return found
    found.add("valid_base")
    found.update(scene_control(content, facts))
    # The existing write door re-derives scene boundaries even on an unrelated edit.
    # Compare against a no-edit pass and report that pass's drift independently.
    baseline = content.model_copy(deep=True)
    derive_scenes(baseline)
    if [s.range for s in content.scenes] != [s.range for s in baseline.scenes]:
        found.add("baseline_cut_times_changed")
    if len(baseline.scenes) > 1:
        found.add("multiple_scenes")
    if baseline.timeline != content.timeline:
        found.add("baseline_timeline_drift")
    if scene_ranges(baseline) != scene_ranges(content):
        found.add("baseline_scene_drift")
    try:
        validate_content(baseline, facts)
    except ValueError:
        found.add("invalid_rederived_base")
        return found
    stable = not {"baseline_timeline_drift", "baseline_scene_drift"}.intersection(found)

    def success(key):
        found.add(key + "_validated")
        if stable:
            found.add(key + "_stable")

    for key, group in groups.items():
        for op in swaps(content, group, facts):
            found.add(key + "_alternate")
            try:
                probe(content, baseline, facts, op)
            except ValueError:
                continue
            success(key)
            break
    for clip in items:
        if clip.object.kind != "text" or clip.object.caption is not None:
            continue
        found.add("non_caption_text")
        obj = clip.object.model_copy(deep=True)
        obj.style.font_size += 1 if obj.style.font_size < 400 else -1
        try:
            probe(
                content,
                baseline,
                facts,
                UpdateClip(op="update_clip", clip_id=clip.clip_id, object=obj),
            )
        except ValueError:
            continue
        success("text_size")
        break
    for suffix in ("validated", "stable"):
        if any(k.endswith("_" + suffix) for k in found):
            found.add("any_probe_" + suffix)
    return found


async def audit(db):
    await db.execute(text("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY"))
    latest = (
        select(Output.composition_version_id)
        .where(
            Output.composition_id == Composition.id,
            Output.type == "video",
            Output.render_status == RenderStatus.COMPLETED,
            Output.composition_version_id.is_not(None),
        )
        .order_by(Output.created_at.desc(), Output.id.desc())
        .limit(1)
        .scalar_subquery()
    )
    works = (
        await db.execute(
            select(Composition.id, Composition.owner_id, Composition.current_version_id, latest)
        )
    ).all()
    totals = {key: Counter() for key in ("current", "latest_video_output", "current_of_delivered")}
    for work, owner, head, delivered in works:
        for version_id in {head, delivered} - {None}:
            version = await db.get(CompositionVersion, version_id)
            if version is None or version.composition_id != work:
                result = {"invalid_reference"}
            else:
                try:
                    content = content_of(version)
                except ValueError:
                    result = {"unreadable"}
                else:
                    ids = {b.snapshot_id for b in content.sources}
                    facts = await snapshot_facts(db, ids)
                    if set(facts) != ids or any(f["owner_id"] != owner for f in facts.values()):
                        result = {"missing_or_foreign_source"}
                    else:
                        result = observations(content, facts)
            result.add("works")
            if head == version_id:
                totals["current"].update(result)
                if delivered:
                    totals["current_of_delivered"].update(result)
            if delivered == version_id:
                totals["latest_video_output"].update(result)
    for totals_by_work in totals.values():
        for metric in (
            "five_seconds",
            "exact_8_13",
            "any_five_second_video",
            "other_spec_delta",
            "without_scene_invalid",
            "explicit_scene",
            "scene_metadata",
            "baseline_cut_times_changed",
        ):
            totals_by_work.setdefault(metric, 0)
    return {
        "compositions": len(works),
        "without_head": sum(not w[2] for w in works),
        "head_differs_from_delivery": sum(1 for _, _, h, d in works if d and d != h),
        **totals,
    }


async def main():
    if engine.url.host not in {"localhost", "127.0.0.1", "::1"} or engine.url.query:
        raise SystemExit("Only a local development database without URL overrides is supported")
    try:
        async with AsyncSessionLocal() as db:
            print(json.dumps(await audit(db), indent=2, sort_keys=True))
    finally:
        await engine.dispose()


if __name__ == "__main__":
    asyncio.run(main())
