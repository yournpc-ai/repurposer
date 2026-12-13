"""One versioned, in-place replacement. No transport, renderer or model dependencies."""

from uuid import UUID

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.editing.edits import BindSource, UpdateClip
from app.editing.schemas import ClipSource, SourceBinding, TimeRange
from app.editing.store import (
    ContentDigestMismatch,
    EditingError,
    PermissionDenied,
    apply_composition_edits,
    content_of,
    get_video_version,
)
from app.editing.timing import ticks_to_frames
from app.models.schemas import VideoVersionRef
from app.models.tables import SourceSnapshot


def version_ref(version):
    return VideoVersionRef(
        composition_id=version.composition_id,
        composition_version_id=version.id,
        content_digest=version.content_digest,
    ).model_dump(mode="json")


async def project_version(db, owner_id, project_id, ref: VideoVersionRef):
    work, version = await get_video_version(
        db,
        owner_id=owner_id,
        version_id=ref.composition_version_id,
    )
    if work.id != ref.composition_id or work.origin_project_id != project_id:
        raise PermissionDenied("Version unavailable in this project")
    if version.content_digest != ref.content_digest:
        raise ContentDigestMismatch("Re-read the version and digest")
    return version


def video_candidates(content):
    """Isolated recordings of any duration. No implicit ripple or retiming."""
    linked = {
        cid for tr in content.timeline.transitions for cid in (tr.from_clip_id, tr.to_clip_id)
    }
    clips = [c for track in content.timeline.tracks for c in track.clips]
    shared = {str(sid) for c in clips if c.object.kind == "program" for sid in c.object.asset_ids}
    shared.update(
        str(c.object.caption.snapshot_id)
        for c in clips
        if getattr(c.object, "caption", None) and getattr(c.object.caption, "snapshot_id", None)
    )
    return {
        c.clip_id: c
        for c in clips
        if c.object.kind == "video"
        and c.object.muted
        and c.source
        and c.source.source_range is not None
        and c.clip_id not in linked
        and not c.linked_group_id
        and not c.audio_override
        and c.playback_rate == 1
        and not c.source_time_curve
        and str(c.source.snapshot_id) not in shared
    }


def project_recordings(owner_id, project_id):
    """Frozen project recordings only. Reading never schedules material processing."""
    return select(SourceSnapshot).where(
        SourceSnapshot.owner_id == owner_id,
        SourceSnapshot.origin_project_id == project_id,
        SourceSnapshot.kind == "video",
        SourceSnapshot.duration_ticks > 0,
    )


def target_range(content, clip):
    settings = content.settings
    clock = (settings.timebase, settings.fps.num, settings.fps.den)
    return {
        "start_seconds": clip.range.start / settings.timebase,
        "end_seconds": clip.range.end / settings.timebase,
        "start_frame": ticks_to_frames(clip.range.start, *clock),
        "end_frame_exclusive": ticks_to_frames(clip.range.end, *clock),
    }


async def replace_recording(
    db: AsyncSession,
    *,
    owner_id: UUID,
    project_id: UUID,
    base_ref: VideoVersionRef,
    clip_id: str,
    source_id: UUID,
    request_id: str,
    source_start_ticks: int | None = None,
    commit: bool = True,
) -> dict:
    """The caller supplies a stable namespaced request ID. The store owns CAS and replay."""
    base = await project_version(db, owner_id, project_id, base_ref)
    before = content_of(base)
    clip = video_candidates(before).get(clip_id)
    if clip is None:
        raise EditingError("Not an isolated, muted video")
    source = await db.scalar(
        project_recordings(owner_id, project_id).where(SourceSnapshot.id == source_id)
    )
    if source is None:
        raise PermissionDenied("Recording unavailable or too short")
    length = clip.source.source_range.end - clip.source.source_range.start
    if source.duration_ticks < length:
        raise PermissionDenied("Recording unavailable or too short")
    if source_start_ticks is None and source.duration_ticks != length:
        raise EditingError("Specify the source start for a longer recording")
    start = source_start_ticks or 0
    if start < 0 or start + length > source.duration_ticks:
        raise EditingError("Recording does not cover the selected clip")
    if source.digest == clip.source.snapshot_digest and start == clip.source.source_range.start:
        raise EditingError("Select a different recording")
    new_source = ClipSource(
        snapshot_id=source.id,
        snapshot_digest=source.digest,
        source_range=TimeRange(start=start, end=start + length),
    )
    ops = []
    if not any(b.snapshot_id == source.id for b in before.sources):
        ops.append(BindSource(op="bind_source", snapshot_id=source.id))
        before.sources.append(SourceBinding(snapshot_id=source.id, snapshot_digest=source.digest))
    ops.append(UpdateClip(op="update_clip", clip_id=clip_id, source=new_source))
    previous_source = clip.source.snapshot_id
    clip.source = new_source
    if clip_id not in video_candidates(before):
        raise EditingError("Replacement is shared with a program or captions")
    _, saved, replayed = await apply_composition_edits(
        db,
        owner_id=owner_id,
        composition_id=base.composition_id,
        base_version_id=base.id,
        base_digest=base.content_digest,
        request_id=request_id,
        skill_provenance=base.skill_provenance,
        ops=ops,
        commit=False,
    )
    # Compare the persisted timeline against the permitted change before committing.
    # A replay may return a historical result even if the current head has moved.
    after = content_of(saved)
    if after != before:
        await db.rollback()
        raise EditingError("The edit would change more than the selected source")
    changed = video_candidates(after)[clip_id]
    result = {
        "base_ref": version_ref(base),
        "version_ref": version_ref(saved),
        "version": saved.version,
        "replayed": replayed,
        "clip_id": clip_id,
        "object_id": changed.object.object_id,
        "previous_source_id": str(previous_source),
        "source_id": str(changed.source.snapshot_id),
        "source_start_ticks": start,
        "changed_range": target_range(after, changed),
        "audio_changed": False,
    }
    if commit:
        await db.commit()
    return result
