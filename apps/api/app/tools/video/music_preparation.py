"""Programmatic music preparation on the existing Run machinery."""

from __future__ import annotations

import asyncio
import hashlib
import json
from datetime import UTC, datetime
from fractions import Fraction
from typing import Any
from uuid import NAMESPACE_URL, UUID, uuid5


from app.editing.timing import (
    SOURCE_TIMEBASE,
    quantize_ticks,
)
from app.models.database import AsyncSessionLocal
from app.models.ids import source_snapshot_id
from app.models.tables import Music, SourceSnapshot
from app.providers import storage
from app.tools.music.beats import analyze_audio_profile
from app.tools.music.score import (
    ScoreSpec,
    authored_beat_grid,
    synthesize_score,
)
from app.tools.video.preparation import store_source_bytes

_MUSIC_MANIFEST_PREFIX = "programmatic-music"


class MusicPreparationError(ValueError):
    pass


def _manifest_key(owner_id: UUID, project_id: UUID, score_digest: str) -> str:
    from app.tools.video.media_analysis import AUDIO_ANALYZER_SET_VERSION

    return (
        f"{storage.get_project_output_dir(project_id, owner_id)}/{_MUSIC_MANIFEST_PREFIX}/{score_digest}/"
        f"{AUDIO_ANALYZER_SET_VERSION}-audio-profile-v1.json"
    )


async def _write_manifest(key: str, value: dict[str, Any]) -> None:
    encoded = json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(",", ":")).encode()
    if await storage.exists(key):
        existing = await storage.read(key)
        if hashlib.sha256(existing).hexdigest() != hashlib.sha256(encoded).hexdigest():
            raise MusicPreparationError("a fixed music manifest cannot be overwritten")
    else:
        await storage.save(key, encoded, content_type="application/json")


async def cached_music_preparation(
    *, owner_id: UUID, project_id: UUID, score: ScoreSpec
) -> dict[str, Any] | None:
    key = _manifest_key(owner_id, project_id, score.score_digest)
    if not await storage.exists(key):
        return None
    try:
        manifest = json.loads(await storage.read(key))
    except (ValueError, json.JSONDecodeError) as exc:
        raise MusicPreparationError("the music preparation manifest is unreadable") from exc
    if (
        manifest.get("state") != "fixed"
        or manifest.get("score_digest") != score.score_digest
        or manifest.get("score_spec") != score.model_dump(mode="json")
    ):
        raise MusicPreparationError("music cache identity does not match its fixed ScoreSpec")
    score_ref = manifest.get("score_spec_ref") or {}
    stored_score = await storage.read(score_ref["storage_key"])
    if (
        hashlib.sha256(stored_score).hexdigest() != score_ref.get("digest")
        or json.loads(stored_score) != manifest["score_spec"]
    ):
        raise MusicPreparationError("stored ScoreSpec bytes differ from their fixed reference")
    async with AsyncSessionLocal() as db:
        music = await db.get(Music, UUID(str((manifest.get("music") or {}).get("music_id"))))
        snapshot = await db.get(SourceSnapshot, UUID(str((manifest.get("snapshot") or {}).get("snapshot_id"))))
    if (
        music is None or snapshot is None
        or music.generated_by_user_id != owner_id or music.is_public
        or snapshot.owner_id != owner_id or snapshot.origin_project_id != project_id
        or snapshot.kind != "audio" or snapshot.digest != (manifest.get("media") or {}).get("digest")
    ):
        raise MusicPreparationError("music cache rows failed owner or identity validation")
    data = await storage.read(snapshot.storage_key)
    if hashlib.sha256(data).hexdigest() != snapshot.digest:
        raise MusicPreparationError("fixed music bytes do not match their Snapshot digest")
    from app.tools.video.media_analysis import read_report

    analysis = await read_report(manifest["analysis_ref"])
    if (
        analysis.get("media_kind") != "audio"
        or analysis.get("analysis_scope") != "full"
        or (analysis.get("source_ref") or {}).get("digest") != snapshot.digest
        or not ((analysis.get("media_facts") or {}).get("decode") or {}).get("fully_decoded")
    ):
        raise MusicPreparationError("cached music analysis is not trustworthy")
    if manifest.get("beat_grid") != authored_beat_grid(score):
        raise MusicPreparationError("cached music BeatGrid differs from its ScoreSpec")
    return {**manifest, "analysis": analysis, "cache_hit": True}


async def prepare_programmatic_music(
    *,
    project,
    score: ScoreSpec,
    name: str,
    execution_id: str,
) -> dict[str, Any]:
    cached = await cached_music_preparation(
        owner_id=project.user_id, project_id=project.id, score=score
    )
    if cached is not None:
        return cached
    data = await asyncio.to_thread(synthesize_score, score)
    digest = hashlib.sha256(data).hexdigest()
    music_id = uuid5(
        NAMESPACE_URL, f"programmatic-music:{project.user_id}:{project.id}:{score.score_digest}"
    )
    from app.tools.video.media_analysis import (
        AUDIO_ANALYZER_SET_VERSION,
        analyze_audio_bytes,
        store_media_analysis,
    )

    identity = uuid5(
        music_id, f"programmatic-score-audio-profile-v1:{digest}:{AUDIO_ANALYZER_SET_VERSION}"
    )
    snapshot_id = source_snapshot_id(project.user_id, identity, "audio", digest)

    report = await asyncio.to_thread(
        analyze_audio_bytes,
        data,
        snapshot_id=str(snapshot_id),
        source_digest=digest,
    )
    if not report.media_facts["decode"]["fully_decoded"]:
        raise MusicPreparationError("the synthesized score is not fully decodable")
    analysis_ref = await store_media_analysis(report, directory=storage.library_dir(project.user_id, music_id))
    score_key, score_digest = await store_source_bytes(
        score.model_dump_json().encode("utf-8"), ".json", "application/json",
        directory=storage.library_dir(project.user_id, music_id),
    )
    score_ref = {"storage_key": score_key, "digest": score_digest}
    music_key = f"{storage.library_dir(project.user_id, music_id)}/score.wav"
    if await storage.exists(music_key):
        if hashlib.sha256(await storage.read(music_key)).hexdigest() != digest:
            raise MusicPreparationError("deterministic Music object identity collision")
    else:
        await storage.save(music_key, data, content_type="audio/wav")
    snapshot_key, snapshot_digest = await store_source_bytes(data, ".wav", "audio/wav", directory=storage.library_dir(project.user_id, music_id))
    if snapshot_digest != digest:
        raise MusicPreparationError("music Snapshot digest differs from synthesized bytes")
    from app.tools.music.loudness import measure_audio_acoustics

    profile = await asyncio.to_thread(analyze_audio_profile, data)
    acoustics = await asyncio.to_thread(measure_audio_acoustics, data)
    beat_grid = authored_beat_grid(score)
    duration_ticks = quantize_ticks(
        Fraction(
            report.media_facts["decode"]["sample_count"],
            report.media_facts["sample_rate"],
        ) * SOURCE_TIMEBASE
    )
    actual_seconds = report.media_facts["decode"]["duration_seconds"]
    async with AsyncSessionLocal() as db:
        music = await db.get(Music, music_id)
        if music is None:
            music = Music(
                id=music_id,
                mood=f"score-{music_id.hex[:24]}",
                title=name,
                ext="wav",
                file_path=music_key,
                size_bytes=len(data),
                duration_seconds=max(1, round(actual_seconds)),
                prompt=None,
                model=score.synth_version,
                generation_id=execution_id,
                is_public=False,
                generated_by_user_id=project.user_id,
                lufs=acoustics["lufs"],
                meta={
                    "content_sha256": digest,
                    "acoustics": acoustics,
                    "audio_profile": profile,
                    "origin": "programmatic_score",
                    "score_digest": score.score_digest,
                    "score_spec_ref": score_ref,
                    "synth_version": score.synth_version,
                    "beat_grid": beat_grid,
                    "analysis_ref": analysis_ref,
                },
            )
            db.add(music)
        elif (
            music.generated_by_user_id != project.user_id
            or music.is_public
            or music.file_path != music_key
            or (music.meta or {}).get("content_sha256") != digest
            or (music.meta or {}).get("score_digest") != score.score_digest
        ):
            raise MusicPreparationError("an existing Music row has a conflicting score identity")
        else:
            if music.lufs is None and acoustics.get("lufs") is not None:
                music.lufs = acoustics["lufs"]
            if "audio_profile" not in (music.meta or {}) or "acoustics" not in (music.meta or {}):
                music.meta = {**(music.meta or {}), "audio_profile": profile, "acoustics": acoustics}
        from app.editing.sources import register_snapshot

        snapshot = await register_snapshot(
            db,
            owner_id=project.user_id,
            asset=None,
            identity=identity,
            origin_project_id=project.id,
            kind="audio",
            storage_key=snapshot_key,
            digest=snapshot_digest,
            duration_ticks=duration_ticks,
            captured_at=datetime.now(UTC),
            meta={
                "acoustics": acoustics,
                "audio_profile": profile,
                "media": {
                    "sample_rate": report.media_facts["sample_rate"],
                    "channels": report.media_facts["channels"],
                },
                "origin": {
                    "kind": "programmatic_score",
                    "media_job_id": execution_id,
                    "synth_version": score.synth_version,
                },
                "music": {"music_id": str(music_id), "title": name, "lufs": acoustics["lufs"]},
                "score_digest": score.score_digest,
                "score_spec_ref": score_ref,
                "beat_grid": beat_grid,
                "analysis_ref": analysis_ref,
            },
        )
        if not (snapshot.meta or {}).get("acoustics"):
            snapshot.meta = {**(snapshot.meta or {}), "acoustics": acoustics}
        await db.commit()
    manifest = {
        "schema_version": 1,
        "state": "fixed",
        "execution": {"media_job_id": execution_id, "provider": "local_numpy"},
        "score_digest": score.score_digest,
        "score_spec": score.model_dump(mode="json"),
        "score_spec_ref": score_ref,
        "music": {"music_id": str(music_id), "title": name, "is_public": False},
        "snapshot": {"snapshot_id": str(snapshot.id), "digest": snapshot.digest},
        "media": {
            "storage_key": snapshot_key,
            "digest": snapshot.digest,
            "mime_type": "audio/wav",
            "size_bytes": len(data),
        },
        "duration_ticks": duration_ticks,
        "duration_seconds": actual_seconds,
        "beat_grid": beat_grid,
        "analysis_ref": analysis_ref,
        "usage": {
            "provider": "local_numpy",
            "synth_samples": report.media_facts["decode"]["sample_count"],
            "music_pieces": 0,
        },
    }
    await _write_manifest(
        _manifest_key(project.user_id, project.id, score.score_digest), manifest
    )
    return {
        **manifest,
        "analysis": report.model_dump(mode="json"),
        "cache_hit": False,
    }


async def prepare_minimax_music(
    *,
    project,
    args,
    execution_id: str,
) -> dict[str, Any]:
    """Generate instrumental BGM via MiniMax ``/music_generation`` and save into the permanent library."""
    from app.pipeline.music import (
        USER_MODEL,
        create_music_from_generation,
        generate_music as generate_minimax_music,
    )
    from app.tools.video.media_analysis import analyze_audio_bytes, store_media_analysis
    from app.tools.video.preparation import snapshot_music_track

    prompt = (args.prompt or f"Instrumental {args.style.replace('_', ' ')} background music, {args.bpm} BPM, clean modern production, no vocals").strip()
    generated = await generate_minimax_music(
        prompt,
        model=USER_MODEL,
        is_instrumental=True,
        compatible_styles=list(args.compatible_styles or []),
        duration_seconds=max(16, min(int(round(args.duration_seconds)), 90)),
    )
    async with AsyncSessionLocal() as db:
        music = await create_music_from_generation(
            db,
            prompt=prompt,
            generated=generated,
            mood=args.mood or args.style.replace("_", "-"),
            title=args.name,
            user_id=project.user_id,
            is_public=False,
            tags=list(args.tags or []) or [args.style.replace("_", "-")],
            compatible_styles=list(args.compatible_styles or []),
            scope="user",
            status="ready",
            instrumental=True,
        )
        snapshot = await snapshot_music_track(db, music, owner_id=project.user_id)
        report = await asyncio.to_thread(
            analyze_audio_bytes,
            generated.audio_bytes,
            snapshot_id=str(snapshot.id),
            source_digest=snapshot.digest,
        )
        from app.tools.music.loudness import measure_audio_acoustics

        acoustics = await asyncio.to_thread(measure_audio_acoustics, generated.audio_bytes)
        if music.lufs is None and acoustics.get("lufs") is not None:
            music.lufs = acoustics["lufs"]
        analysis_ref = await store_media_analysis(report, directory=storage.library_dir(project.user_id, music.id))
        snapshot.meta = {**(snapshot.meta or {}), "acoustics": acoustics, "analysis_ref": analysis_ref}
        music.meta = {**(music.meta or {}), "acoustics": acoustics, "analysis_ref": analysis_ref}
        await db.commit()
        await db.refresh(music)
        await db.refresh(snapshot)

    actual_seconds = report.media_facts["decode"]["duration_seconds"]
    beat_grid = (music.meta or {}).get("beat_grid") or (
        {"bpm": music.meta.get("bpm"), "beats": music.meta.get("beats"), "origin": "estimated"}
        if isinstance(music.meta, dict) and music.meta.get("bpm") is not None
        else None
    )
    return {
        "schema_version": 1,
        "state": "fixed",
        "execution": {"media_job_id": execution_id, "provider": "minimax"},
        "music": {
            "music_id": str(music.id),
            "title": music.title,
            "mood": music.mood,
            "tags": list(music.tags or []),
            "compatible_styles": list(music.compatible_styles or []),
            "lufs": music.lufs,
            "is_public": bool(music.is_public),
        },
        "snapshot": {"snapshot_id": str(snapshot.id), "digest": snapshot.digest},
        "media": {
            "storage_key": snapshot.storage_key,
            "digest": snapshot.digest,
            "mime_type": "audio/mpeg",
            "size_bytes": len(generated.audio_bytes),
        },
        "duration_ticks": snapshot.duration_ticks,
        "duration_seconds": actual_seconds,
        "beat_grid": beat_grid,
        "analysis_ref": analysis_ref,
        "analysis": report.model_dump(mode="json"),
        "cache_hit": False,
    }


async def prepare_ace_step_music(
    *,
    project,
    args,
    execution_id: str,
) -> dict[str, Any]:
    """Generate studio instrumental BGM via ACE-Step 1.5 (local GPU or prod API) + 0.35s HDemucs 4-stem."""
    from app.editing.sources import register_snapshot
    from app.providers.music_gen import ACE_STEP_MODEL_ID, render_music
    from app.tools.music.loudness import measure_audio_acoustics
    from app.tools.music.stems import sculpt_stems_to_mp3
    from app.tools.video.media_analysis import (
        AUDIO_ANALYZER_SET_VERSION,
        analyze_audio_bytes,
        store_media_analysis,
    )

    prompt = (
        args.prompt
        or f"Modern restrained instrumental {args.style.replace('_', ' ')} film score, {args.bpm} BPM, clean open midrange, pure instrumental, no vocals"
    ).strip()
    keyscale = (args.keyscale or "").strip()

    rendered = await render_music(
        prompt=prompt,
        bpm=int(args.bpm),
        keyscale=keyscale,
        duration_seconds=max(5.0, min(float(args.duration_seconds), 90.0)),
        seed=int(getattr(args, "seed", -1)),
        instrumental=True,
        separate_stems=True,
        audio_format="mp3",
        stem_format="mp3",
    )

    # If the Director specified per-act stem choreography, sculpt deterministically
    # from the separated stems right away while keeping raw stems cached permanently.
    acts = list(getattr(args, "acts", None) or [])
    arrangement_report: dict[str, Any] | None = None
    final_bytes = rendered.audio_bytes
    final_ext = rendered.audio_format
    final_mime = rendered.mime_type
    if acts and rendered.stems:
        final_bytes, arrangement_report = await asyncio.to_thread(
            sculpt_stems_to_mp3,
            rendered.stems,
            acts,
            mute_vocals=True,
        )
        final_ext = "mp3"
        final_mime = "audio/mpeg"

    digest = hashlib.sha256(final_bytes).hexdigest()
    music_id = uuid5(
        NAMESPACE_URL,
        f"ace-step-music:{project.user_id}:{project.id}:{execution_id}:{digest}",
    )
    lib_dir = storage.library_dir(project.user_id, music_id)

    # Save raw stems permanently under library_dir so arrange_music can re-sculpt in 0.2s for 0 credits.
    stems_meta: dict[str, dict[str, Any]] = {}
    for stem_name, stem_bytes in rendered.stems.items():
        s_ext = rendered.stem_format or "mp3"
        s_key = f"{lib_dir}/stems/{stem_name}.{s_ext}"
        await storage.save(s_key, stem_bytes, content_type=rendered.stem_mime_type)
        stems_meta[stem_name] = {
            "storage_key": s_key,
            "digest": hashlib.sha256(stem_bytes).hexdigest(),
            "ext": s_ext,
            "rms_db": rendered.stem_rms_db.get(stem_name),
        }

    # Single content-addressed upload shared by both Music.file_path and SourceSnapshot.storage_key.
    snapshot_key, snapshot_digest = await store_source_bytes(
        final_bytes, f".{final_ext}", final_mime, directory=lib_dir
    )
    master_key = snapshot_key

    identity = uuid5(music_id, f"ace-step-audio-profile-v1:{snapshot_digest}:{AUDIO_ANALYZER_SET_VERSION}")
    snapshot_id = source_snapshot_id(project.user_id, identity, "audio", snapshot_digest)
    report = await asyncio.to_thread(
        analyze_audio_bytes,
        final_bytes,
        snapshot_id=str(snapshot_id),
        source_digest=snapshot_digest,
    )
    analysis_ref = await store_media_analysis(report, directory=lib_dir)
    profile = await asyncio.to_thread(analyze_audio_profile, final_bytes)
    acoustics = await asyncio.to_thread(measure_audio_acoustics, final_bytes)
    from app.tools.music.beats import analyze_beat_grid

    beat_grid = await asyncio.to_thread(
        analyze_beat_grid, final_bytes, reference_bpm=float(args.bpm)
    )
    actual_seconds = report.media_facts["decode"]["duration_seconds"]
    duration_ticks = quantize_ticks(
        Fraction(
            report.media_facts["decode"]["sample_count"],
            report.media_facts["sample_rate"],
        ) * SOURCE_TIMEBASE
    )

    sections = (
        arrangement_report["acts"]
        if arrangement_report and arrangement_report.get("acts")
        else list((profile or {}).get("sections") or [])
    )

    async with AsyncSessionLocal() as db:
        music = Music(
            id=music_id,
            mood=args.mood or args.style.replace("_", "-"),
            title=args.name,
            ext=final_ext,
            file_path=master_key,
            size_bytes=len(final_bytes),
            duration_seconds=max(1, round(actual_seconds)),
            prompt=prompt,
            model=ACE_STEP_MODEL_ID,
            generation_id=execution_id,
            is_public=False,
            scope="user",
            status="ready",
            instrumental=True,
            bpm=int(round(beat_grid["bpm"])) if isinstance(beat_grid, dict) and beat_grid.get("bpm") else int(args.bpm),
            tags=list(args.tags or []) or [args.style.replace("_", "-")],
            compatible_styles=list(args.compatible_styles or []),
            generated_by_user_id=project.user_id,
            lufs=acoustics.get("lufs"),
            meta={
                "content_sha256": snapshot_digest,
                "acoustics": acoustics,
                "audio_profile": profile,
                "origin": "ace_step_music",
                "engine_variant": rendered.engine_variant,
                "route": rendered.route,
                "keyscale": keyscale,
                "seed": rendered.seed,
                "beat_grid": beat_grid,
                "sections": sections,
                "stems": stems_meta,
                "stems_available": bool(stems_meta),
                **({"arrangement": arrangement_report} if arrangement_report else {}),
                "analysis_ref": analysis_ref,
            },
        )
        db.add(music)
        snapshot = await register_snapshot(
            db,
            owner_id=project.user_id,
            asset=None,
            identity=identity,
            origin_project_id=project.id,
            kind="audio",
            storage_key=snapshot_key,
            digest=snapshot_digest,
            duration_ticks=duration_ticks,
            captured_at=datetime.now(UTC),
            meta={
                "acoustics": acoustics,
                "audio_profile": profile,
                "media": {
                    "sample_rate": report.media_facts["sample_rate"],
                    "channels": report.media_facts["channels"],
                },
                "origin": {
                    "kind": "library_music",
                    "media_job_id": execution_id,
                    "model": ACE_STEP_MODEL_ID,
                },
                "music": {
                    "music_id": str(music_id),
                    "title": args.name,
                    "lufs": acoustics.get("lufs"),
                    "keyscale": keyscale,
                    "stems_available": bool(stems_meta),
                },
                "sections": sections,
                "beat_grid": beat_grid,
                "analysis_ref": analysis_ref,
            },
        )
        await db.commit()
        await db.refresh(snapshot)

    return {
        "schema_version": 1,
        "state": "fixed",
        "execution": {"media_job_id": execution_id, "provider": "rookie", "route": rendered.route},
        "music": {
            "music_id": str(music_id),
            "title": args.name,
            "mood": args.mood or args.style.replace("_", "-"),
            "model": ACE_STEP_MODEL_ID,
            "keyscale": keyscale,
            "lufs": acoustics.get("lufs"),
            "stems_available": bool(stems_meta),
            "sections": sections,
            "is_public": False,
        },
        "snapshot": {"snapshot_id": str(snapshot.id), "digest": snapshot.digest},
        "media": {
            "storage_key": snapshot_key,
            "digest": snapshot.digest,
            "mime_type": final_mime,
            "size_bytes": len(final_bytes),
        },
        "duration_ticks": duration_ticks,
        "duration_seconds": actual_seconds,
        "beat_grid": beat_grid,
        "sections": sections,
        "stems_available": bool(stems_meta),
        **({"arrangement": arrangement_report} if arrangement_report else {}),
        "analysis_ref": analysis_ref,
        "analysis": report.model_dump(mode="json"),
        "cache_hit": False,
    }


async def prepare_minimal_underscore_music(
    *,
    project,
    args,
    execution_id: str,
) -> dict[str, Any]:
    """Generate a 0-credit warm minimalist open-midrange stereo underscore (`minimal-underscore-v3`)."""
    from app.editing.sources import register_snapshot
    from app.tools.music.loudness import measure_audio_acoustics
    from app.tools.music.score import synthesize_commercial_underscore_mp3
    from app.tools.video.media_analysis import (
        AUDIO_ANALYZER_SET_VERSION,
        analyze_audio_bytes,
        store_media_analysis,
    )

    prompt = (
        args.prompt
        or f"Minimalist restrained {args.style.replace('_', ' ')} underscore, {args.bpm} BPM, open midrange, pure instrumental"
    ).strip()
    dur_req = max(16, min(int(round(float(args.duration_seconds))), 90))
    mp3_bytes, dur_s, synth_meta = await asyncio.to_thread(
        synthesize_commercial_underscore_mp3,
        prompt,
        compatible_styles=list(args.compatible_styles or []),
        duration_seconds=dur_req,
    )
    digest = hashlib.sha256(mp3_bytes).hexdigest()
    music_id = uuid5(
        NAMESPACE_URL,
        f"minimal-underscore-v3:{project.user_id}:{project.id}:{execution_id}:{digest}",
    )
    lib_dir = storage.library_dir(project.user_id, music_id)
    snapshot_key, snapshot_digest = await store_source_bytes(
        mp3_bytes, ".mp3", "audio/mpeg", directory=lib_dir
    )
    identity = uuid5(
        music_id, f"minimal-underscore-v3-profile:{snapshot_digest}:{AUDIO_ANALYZER_SET_VERSION}"
    )
    snapshot_id = source_snapshot_id(project.user_id, identity, "audio", snapshot_digest)
    report = await asyncio.to_thread(
        analyze_audio_bytes,
        mp3_bytes,
        snapshot_id=str(snapshot_id),
        source_digest=snapshot_digest,
    )
    analysis_ref = await store_media_analysis(report, directory=lib_dir)
    profile = await asyncio.to_thread(analyze_audio_profile, mp3_bytes)
    acoustics = await asyncio.to_thread(measure_audio_acoustics, mp3_bytes)
    actual_seconds = report.media_facts["decode"]["duration_seconds"]
    duration_ticks = quantize_ticks(
        Fraction(
            report.media_facts["decode"]["sample_count"],
            report.media_facts["sample_rate"],
        ) * SOURCE_TIMEBASE
    )
    bpm = int(synth_meta.get("bpm") or args.bpm)
    beats_sec = list(synth_meta.get("beats") or [])
    beat_grid = {
        "origin": "authored",
        "bpm": bpm,
        "beats": beats_sec,
        "confidence": 1.0,
    }
    sections = list(synth_meta.get("sections") or [])

    async with AsyncSessionLocal() as db:
        music = Music(
            id=music_id,
            mood=args.mood or args.style.replace("_", "-"),
            title=args.name,
            ext="mp3",
            file_path=snapshot_key,
            size_bytes=len(mp3_bytes),
            duration_seconds=max(1, round(actual_seconds or dur_s)),
            prompt=prompt,
            model="minimal-underscore-v3",
            generation_id=execution_id,
            is_public=False,
            scope="user",
            status="ready",
            instrumental=True,
            bpm=bpm,
            tags=list(args.tags or []) or [args.style.replace("_", "-")],
            compatible_styles=list(args.compatible_styles or []),
            generated_by_user_id=project.user_id,
            lufs=acoustics.get("lufs"),
            meta={
                "content_sha256": snapshot_digest,
                "acoustics": acoustics,
                "audio_profile": profile,
                "origin": "minimal_underscore_v3",
                "profile": synth_meta.get("profile"),
                "texture_family": synth_meta.get("texture_family"),
                "voice_friendly": True,
                "beat_grid": beat_grid,
                "sections": sections,
                "analysis_ref": analysis_ref,
            },
        )
        db.add(music)
        snapshot = await register_snapshot(
            db,
            owner_id=project.user_id,
            asset=None,
            identity=identity,
            origin_project_id=project.id,
            kind="audio",
            storage_key=snapshot_key,
            digest=snapshot_digest,
            duration_ticks=duration_ticks,
            captured_at=datetime.now(UTC),
            meta={
                "acoustics": acoustics,
                "audio_profile": profile,
                "media": {
                    "sample_rate": report.media_facts["sample_rate"],
                    "channels": report.media_facts["channels"],
                },
                "origin": {
                    "kind": "library_music",
                    "media_job_id": execution_id,
                    "model": "minimal-underscore-v3",
                },
                "music": {
                    "music_id": str(music_id),
                    "title": args.name,
                    "lufs": acoustics.get("lufs"),
                    "stems_available": False,
                },
                "sections": sections,
                "beat_grid": beat_grid,
                "analysis_ref": analysis_ref,
            },
        )
        await db.commit()
        await db.refresh(snapshot)

    return {
        "schema_version": 1,
        "state": "fixed",
        "execution": {"media_job_id": execution_id, "provider": "programmatic"},
        "music": {
            "music_id": str(music_id),
            "title": args.name,
            "mood": args.mood or args.style.replace("_", "-"),
            "model": "minimal-underscore-v3",
            "lufs": acoustics.get("lufs"),
            "stems_available": False,
            "sections": sections,
            "is_public": False,
        },
        "snapshot": {"snapshot_id": str(snapshot.id), "digest": snapshot.digest},
        "media": {
            "storage_key": snapshot_key,
            "digest": snapshot.digest,
            "mime_type": "audio/mpeg",
            "size_bytes": len(mp3_bytes),
        },
        "duration_ticks": duration_ticks,
        "duration_seconds": actual_seconds,
        "beat_grid": beat_grid,
        "sections": sections,
        "stems_available": False,
        "analysis_ref": analysis_ref,
        "analysis": report.model_dump(mode="json"),
        "cache_hit": False,
    }


async def arrange_existing_music(
    *,
    project,
    music_id: UUID,
    acts: list,
    mute_vocals: bool = True,
    fade_out_seconds: float | None = None,
    title: str | None = None,
    source_start_s: float = 0.0,
    target_duration_s: float | None = None,
) -> dict[str, Any]:
    """Re-arrange any library or generated Music track via cached or on-demand 0.35s HDemucs 4-stem separation."""
    from app.editing.sources import register_snapshot
    from app.providers.music_gen import separate_music_stems
    from app.tools.music.beats import analyze_beat_grid
    from app.tools.music.loudness import measure_audio_acoustics
    from app.tools.music.stems import sculpt_stems_to_mp3
    from app.tools.video.media_analysis import (
        AUDIO_ANALYZER_SET_VERSION,
        analyze_audio_bytes,
        store_media_analysis,
    )

    async with AsyncSessionLocal() as db:
        music = await db.get(Music, music_id)
        if music is None or (not music.is_public and music.generated_by_user_id != project.user_id):
            raise MusicPreparationError(f"Music {music_id} is not accessible.")
        meta = dict(music.meta or {})
        stems_meta = dict(meta.get("stems") or {}) if isinstance(meta.get("stems"), dict) else {}
        music_title = title or f"{music.title} (Arranged)"
        music_ext = (music.ext or "mp3").lower().lstrip(".")
        music_path = music.file_path
        music_bpm = getattr(music, "bpm", None)
        music_keyscale = str(meta.get("keyscale") or "")
        source_beat_grid = meta.get("beat_grid") if isinstance(meta.get("beat_grid"), dict) else None
        is_shared_music = bool(music.is_public or music.generated_by_user_id is None)
        is_owner = music.generated_by_user_id == project.user_id

    stems_bytes: dict[str, bytes] = {}
    if stems_meta:
        for s_name, info in stems_meta.items():
            s_key = info.get("storage_key") if isinstance(info, dict) else None
            if s_key and await storage.exists(s_key):
                stems_bytes[s_name] = await storage.read(s_key)

    separated_now = False
    if len(stems_bytes) < 3:
        raw_audio = await storage.read(music_path)
        valid_ext = music_ext if music_ext in {"wav", "mp3", "flac", "m4a", "ogg"} else "mp3"
        sep = await separate_music_stems(audio_bytes=raw_audio, input_ext=valid_ext, stem_format="mp3")
        stems_bytes = sep.stems
        separated_now = True
        # Store shared/platform track stems under the shared `music/` prefix so user prefixes never leak across tenants.
        stem_dir = f"music/{music_id}" if is_shared_music else storage.library_dir(project.user_id, music_id)
        new_stems_meta: dict[str, dict[str, Any]] = {}
        for s_name, s_raw in stems_bytes.items():
            s_key = f"{stem_dir}/stems/{s_name}.{sep.stem_format}"
            await storage.save(s_key, s_raw, content_type=sep.stem_mime_type)
            new_stems_meta[s_name] = {
                "storage_key": s_key,
                "digest": hashlib.sha256(s_raw).hexdigest(),
                "ext": sep.stem_format,
                "rms_db": sep.stem_rms_db.get(s_name),
            }
        stems_meta = new_stems_meta
        if is_shared_music or is_owner:
            async with AsyncSessionLocal() as db:
                row = await db.get(Music, music_id)
                if row is not None:
                    row.meta = {**(row.meta or {}), "stems": stems_meta, "stems_available": True}
                    await db.commit()

    eff_fade_out = (
        float(fade_out_seconds)
        if fade_out_seconds is not None
        else (0.0 if target_duration_s is not None else 1.6)
    )
    mp3_bytes, arrangement_report = await asyncio.to_thread(
        sculpt_stems_to_mp3,
        stems_bytes,
        acts,
        mute_vocals=mute_vocals,
        fade_out_seconds=eff_fade_out,
        source_start_s=source_start_s,
        target_duration_s=target_duration_s,
    )
    from app.models.schemas import canonical_json_hash

    arr_digest = hashlib.sha256(mp3_bytes).hexdigest()
    out_dir = f"{storage.get_project_output_dir(project.id, project.user_id)}/arranged-music/{arr_digest[:16]}"
    snapshot_key, snapshot_digest = await store_source_bytes(
        mp3_bytes, ".mp3", "audio/mpeg", directory=out_dir
    )
    meta_fingerprint = canonical_json_hash(
        {
            "title": music_title,
            "source_start_s": round(float(source_start_s), 4),
            "has_target_duration": target_duration_s is not None,
            "acts": arrangement_report["acts"],
        }
    )
    identity = uuid5(
        music_id,
        f"arranged-stems-v2:{snapshot_digest}:{meta_fingerprint}:{AUDIO_ANALYZER_SET_VERSION}",
    )
    snapshot_id = source_snapshot_id(project.user_id, identity, "audio", snapshot_digest)
    report = await asyncio.to_thread(
        analyze_audio_bytes,
        mp3_bytes,
        snapshot_id=str(snapshot_id),
        source_digest=snapshot_digest,
    )
    analysis_ref = await store_media_analysis(report, directory=out_dir)
    profile = await asyncio.to_thread(analyze_audio_profile, mp3_bytes)
    acoustics = await asyncio.to_thread(measure_audio_acoustics, mp3_bytes)
    actual_dur_s = float(report.media_facts["decode"]["duration_seconds"])
    duration_ticks = quantize_ticks(
        Fraction(
            report.media_facts["decode"]["sample_count"],
            report.media_facts["sample_rate"],
        ) * SOURCE_TIMEBASE
    )

    # Preserve beat_grid & BPM so _compile_rhythm, snap_cut, av_sync_deltas, and music_arc stay intact.
    arranged_beat_grid: dict[str, Any] | None = None
    ref_bpm = (
        float(source_beat_grid["bpm"])
        if isinstance(source_beat_grid, dict) and isinstance(source_beat_grid.get("bpm"), (int, float))
        else (float(music_bpm) if music_bpm else None)
    )
    if source_beat_grid and source_start_s == 0.0 and target_duration_s is None:
        arranged_beat_grid = dict(source_beat_grid)
    else:
        arranged_beat_grid = await asyncio.to_thread(
            analyze_beat_grid, mp3_bytes, reference_bpm=ref_bpm
        )
        if arranged_beat_grid is None and source_beat_grid is not None:
            raw_beats = source_beat_grid.get("beats") or []
            tb = source_beat_grid.get("source_timebase")
            shifted_beats = []
            for b in raw_beats:
                if not isinstance(b, (int, float)):
                    continue
                bs = float(b) / float(SOURCE_TIMEBASE) if tb == SOURCE_TIMEBASE else float(b)
                rel = bs - source_start_s
                if 0.0 <= rel < actual_dur_s:
                    shifted_beats.append(round(rel, 3))
            arranged_beat_grid = {
                "bpm": ref_bpm,
                "beats": shifted_beats,
                "origin": source_beat_grid.get("origin") or "inherited",
            }

    async with AsyncSessionLocal() as db:
        snapshot = await register_snapshot(
            db,
            owner_id=project.user_id,
            asset=None,
            identity=identity,
            origin_project_id=project.id,
            kind="audio",
            storage_key=snapshot_key,
            digest=snapshot_digest,
            duration_ticks=duration_ticks,
            captured_at=datetime.now(UTC),
            meta={
                "acoustics": acoustics,
                "audio_profile": profile,
                "media": {
                    "sample_rate": report.media_facts["sample_rate"],
                    "channels": report.media_facts["channels"],
                },
                "origin": {
                    "kind": "arranged_music",
                    "music_id": str(music_id),
                    "source_start_s": round(float(source_start_s), 4),
                },
                "music": {
                    "music_id": str(music_id),
                    "title": music_title,
                    "lufs": acoustics.get("lufs"),
                    **({"bpm": int(round(ref_bpm))} if ref_bpm else {}),
                    **({"keyscale": music_keyscale} if music_keyscale else {}),
                    "stems_available": True,
                },
                **({"beat_grid": arranged_beat_grid} if arranged_beat_grid else {}),
                "sections": arrangement_report["acts"],
                "arrangement": arrangement_report,
                "analysis_ref": analysis_ref,
            },
        )
        await db.commit()
        await db.refresh(snapshot)

    return {
        "status": "arranged",
        "music_id": str(music_id),
        "snapshot_id": str(snapshot.id),
        "digest": snapshot.digest,
        "title": music_title,
        "duration_seconds": actual_dur_s,
        "lufs": acoustics.get("lufs"),
        **({"bpm": arranged_beat_grid.get("bpm")} if isinstance(arranged_beat_grid, dict) and arranged_beat_grid.get("bpm") else {}),
        "separated_now": separated_now,
        "stems_available": True,
        "arrangement": arrangement_report,
        "sections": arrangement_report["acts"],
    }


__all__ = [
    "MusicPreparationError",
    "arrange_existing_music",
    "cached_music_preparation",
    "prepare_ace_step_music",
    "prepare_minimal_underscore_music",
    "prepare_minimax_music",
    "prepare_programmatic_music",
]
