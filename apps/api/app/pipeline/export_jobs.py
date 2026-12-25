"""Native MP4 exports. PostgreSQL owns claims, the immutable object key survives claim loss."""

import asyncio
import copy
import logging
from datetime import timedelta
from math import gcd
from uuid import UUID, uuid4

import httpx
from botocore.exceptions import BotoCoreError, ClientError
from sqlalchemy import func, select, text

from app.config import settings
from app.pipeline import job_lease
from app.models.database import AsyncSessionLocal
from app.models.schemas import RenderStatus
from app.models.tables import Composition, CompositionVersion, ExportJob, Message, Output, Project
from app.pipeline.outputs import export_file_referenced
from app.pipeline.rendering import _absolutize, _probe_artifacts, _resolve_url
from app.platform.project_context import lock_project_for_job
from app.platform.billing import hold_export, settle_export
from app.providers import storage
from app.providers.storage import (
    exists,
    matches_export_location,
    object_head,
    presign_upload,
    export_root,
)

LEASE = timedelta(seconds=45)
MAX_ATTEMPTS = 3
log = logging.getLogger(__name__)


def blocked_export_result(project, gate):
    descriptions = {
        "VIDEO_BLACK": ("画面全程为黑屏", "the entire picture is black"),
        "VIDEO_BLACK_GAP": ("成片中段存在持续黑屏空洞", "the picture drops into a sustained black gap"),
        "VIDEO_FROZEN": ("画面全程停在同一帧", "the picture is frozen throughout"),
        "AUDIO_MISSING": ("应有的音轨缺失", "the expected soundtrack is missing"),
        "AUDIO_SILENT": ("应有的音轨全程无声", "the expected soundtrack is silent"),
        "AUDIO_CLIPPED": ("音轨出现严重削波失真", "the soundtrack is severely clipped"),
        "AUDIO_DECODE_FAILED": ("音轨无法完整解码", "the soundtrack cannot be decoded"),
    }
    zh = (project.language or "").startswith("zh")
    fallback = ("成片文件未通过校验", "the MP4 could not be verified")
    details = dict.fromkeys(
        descriptions.get(issue["code"], fallback)[0 if zh else 1] for issue in gate["issues"]
    )
    message = (f"成片暂缓交付：{'、'.join(details)}。可以先修正草稿，再确认导出。"
               if zh else f"Delivery is on hold because {', '.join(details)}. The draft is ready for repair.")
    return {"status": "quality_blocked", "delivered_to_chat": False,
            "pre_delivery": gate, "error": message}


async def enqueue_export(db, project, receipt, spec, credits):
    await lock_project_for_job(db, project)
    owner = project.user_id
    ref = spec["provenance"]
    preview = receipt.intent.get("export_preview") or {}
    requested_cover = receipt.intent.get("export_cover") or {}
    requested_poster_key = requested_cover.get("storage_key")
    prior = (
        await db.execute(
            select(Output, ExportJob.receipt_id)
            .join(ExportJob, Output.id == ExportJob.id)
            .where(
                Output.project_id == project.id,
                Output.composition_version_id == UUID(ref["composition_version_id"]),
                Output.files["video"].as_string().startswith(export_root()),
                ExportJob.status == "succeeded",
                ExportJob.render_spec == spec,
            )
            .order_by(ExportJob.created_at.desc())
            .limit(1)
        )
    ).first()
    if prior:
        output, receipt_id = prior
        if not matches_export_location(output.files["video"], owner, project.id, output.id):
            raise ValueError("The saved MP4 does not belong to this Output.")
        failures, digest, _ = await _probe_artifacts(spec, output.files["video"], owner_id=owner, project_id=project.id, check_delivery=False)
        if failures or not digest or digest != output.files.get("video_sha256"):
            raise ValueError("The saved MP4 no longer matches its verified bytes.")
    composition = await db.scalar(
        select(Composition)
        .where(
            Composition.id == UUID(ref["composition_id"]),
            Composition.origin_project_id == project.id,
            Composition.owner_id == owner,
        )
        .with_for_update()
    )
    if (
        composition is None
        or str(composition.current_version_id) != ref["composition_version_id"]
        or (
            not prior
            and (
                not preview.get("model_media")
                or not preview.get("sheet_sha256")
                or any(preview.get(k) != v for k, v in ref.items())
            )
        )
    ):
        raise ValueError("Export authorization does not match the observed version.")
    if prior:
        if requested_poster_key and (output.files or {}).get("poster") != requested_poster_key:
            output.files = {**(output.files or {}), "poster": requested_poster_key}
        original = await db.get(Message, receipt_id)
        original_result = original.intent["media_result"]
        receipt.intent = {**receipt.intent, "export_job": str(output.id), "media_result": {
            "status": "available", "role": "export", **ref, "output_id": str(output.id),
            "duration_seconds": original_result["duration_seconds"], "charged_credits": 0, "reserved_credits": 0,
            "original_export_charge": original_result["charged_credits"],
            **({"pre_delivery": original_result["pre_delivery"]} if "pre_delivery" in original_result else {}),
        }}
        receipt.content = ("已找到本版本的 MP4，正在交付。" if (project.language or "").startswith("zh")
                           else "Verified the existing MP4. Attaching to chat.")
        return
    if await db.scalar(
        select(ExportJob.id)
        .where(
            ExportJob.project_id == project.id,
            ExportJob.version_id == composition.current_version_id,
            ExportJob.status.in_(("running", "queued", "unknown")),
        )
        .limit(1)
    ):
        raise ValueError("This version is already being exported.")
    # Serialize admissions, including parallel openings. No DB lock spans the rendering request.
    await db.execute(text("select pg_advisory_xact_lock(66062001)"))
    owned = select(Project.id).where(Project.user_id == owner)
    active = select(ExportJob.id).where(ExportJob.status.in_(("queued", "running")))
    if (
        await db.scalar(select(func.count()).select_from(active.subquery())) >= settings.export_max_queued_global
        or await db.scalar(
            select(func.count()).select_from(
                active.where(ExportJob.project_id.in_(owned)).subquery()
            )
        )
        >= settings.export_max_queued_per_user
    ):
        raise ValueError("The export queue is full. Try again after an export finishes.")
    identity = UUID(receipt.intent["editor_media"])
    job = ExportJob(
        id=identity,
        receipt_id=receipt.id,
        project_id=project.id,
        version_id=composition.current_version_id,
        authorized_credits=credits,
        render_spec=spec,
        status="queued",
        attempt=0,
    )
    await hold_export(db, user_id=owner, export_id=identity, credits=credits)
    db.add(job)
    receipt.content = (
        "正在排队导出 MP4。" if (project.language or "").startswith("zh") else "MP4 export queued."
    )
    receipt.intent = {**receipt.intent, "export_job": str(identity),
                      "export_location": f"{export_root()}{owner}/{project.id}/{identity}.mp4"}


async def _finish(db, job, project, status, error=None, files=None, gate=None):
    receipt = await db.get(Message, job.receipt_id, with_for_update=True)
    spec = job.render_spec
    ref = spec["provenance"]
    success = status == "succeeded"
    if success:
        digest = (files or {}).get("video_sha256")
        if not digest or not gate or gate.get("status") != "passed" or gate.get("video_sha256") != digest:
            raise ValueError("A successful export requires the delivery check for these exact MP4 bytes.")
        version = await db.get(CompositionVersion, job.version_id)
        composition = await db.get(Composition, version.composition_id)
        seconds = spec["duration_frames"] * spec["fps"]["den"] / spec["fps"]["num"]
        divisor = gcd(spec["width"], spec["height"])
        payload = {
            "composition_digest": ref["content_digest"],
            "name": composition.name,
            "duration_seconds": seconds,
            "duration": seconds,
            "aspect": f"{spec['width'] // divisor}:{spec['height'] // divisor}",
        }
        publishing = (
            {"cover_image_url": files["poster"]}
            if isinstance(files, dict) and isinstance(files.get("poster"), str)
            else {}
        )
        db.add(
            Output(
                id=job.id,
                project_id=project.id,
                composition_id=composition.id,
                composition_version_id=version.id,
                work_id=composition.id,
                type="video",
                language=(version.skill_provenance or {}).get("language"),
                provenance="generated",
                payload=payload,
                render_spec=spec,
                files=files,
                publishing=publishing,
                render_status=RenderStatus.COMPLETED,
            )
        )
        facts = {
            "status": "available",
            "role": "export",
            **ref,
            "output_id": str(job.id),
            "duration_seconds": seconds,
        }
    else:
        facts = {"status": status, "role": "export", **ref, "error": error}
    if gate is not None:
        if gate["status"] == "passed":
            facts["pre_delivery"] = gate
        else:
            facts.update(blocked_export_result(project, gate))
            error = facts["error"]
    await settle_export(
        db,
        user_id=project.user_id,
        export_id=job.id,
        reserved=job.authorized_credits,
        charged=job.authorized_credits if success else 0,
    )
    facts.update(charged_credits=job.authorized_credits if success else 0, reserved_credits=0)
    receipt.intent = {**receipt.intent, "media_result": facts}
    zh = (project.language or "").startswith("zh")
    if facts["status"] == "quality_blocked":
        receipt.blocks = [{
            "kind": "image_preview", "project_id": str(project.id),
            "snapshot_id": f"{receipt.id}.{page['page_index']}", "digest": page["digest"],
            "description": "交付检查的关键帧" if zh else "Key frames from the delivery check",
        } for page in gate["contact_sheets"]]
    receipt.content = (
        ("MP4 已生成，正在交付。" if zh else "MP4 rendered. Attaching to chat.")
        if success
        else error
    )
    job.status, job.claim_token, job.lease_until = status, None, None


async def cancel_export(db, project, job_id):
    job = await db.scalar(
        select(ExportJob)
        .where(ExportJob.id == job_id, ExportJob.project_id == project.id)
        .with_for_update()
        .execution_options(populate_existing=True)
    )
    if not job or job.status not in {"queued", "running", "unknown"}:
        return
    receipt = await db.get(Message, job.receipt_id, with_for_update=True, populate_existing=True)
    if receipt.intent.get("upload_started_by"):
        if not receipt.intent.get("export_stopped"):
            receipt.intent = {**receipt.intent, "export_stopped": True}
            _unconfirmed_receipt(receipt, job, project)
        return
    await _finish(db, job, project, "cancelled", _stopped_text(project))


def _stopped_text(project):
    return "MP4 导出已停止。" if (project.language or "").startswith("zh") else "MP4 export stopped."


def _unconfirmed_receipt(receipt, job, project):
    stopped = receipt.intent.get("export_stopped", False)
    zh = (project.language or "").startswith("zh")
    explanation = "上传结果待核对，预占积分保留。" if zh else "Upload outcome pending. The reservation is held."
    receipt.content = (_stopped_text(project) + " " if stopped else "") + explanation
    receipt.intent = {**receipt.intent, "media_result": {
        "role": "export", "status": "provider_unknown", "stop_requested": stopped,
        "reserved_credits": job.authorized_credits, "charged_credits": None, "error": receipt.content,
    }}


async def _defer_upload_check(db, job, receipt, project):
    job.claim_token = None
    if receipt.intent.get("upload_checks", 0) >= MAX_ATTEMPTS:
        job.status, job.lease_until = "unknown", None
        _unconfirmed_receipt(receipt, job, project)
        log.warning("Export upload needs reconciliation job=%s", job.id)
    else:
        job.status = "queued"
        job.lease_until = func.clock_timestamp() + LEASE
    await db.commit()


async def _record_upload_observation(job_id, upload_id, outcome):
    """Accept storage evidence about the single dispatched PUT, including after claim loss."""
    async with AsyncSessionLocal() as db:
        job = await db.get(ExportJob, job_id, with_for_update=True)
        if job is None or job.status not in {"running", "queued", "unknown"}:
            return
        receipt = await db.get(Message, job.receipt_id, with_for_update=True)
        if receipt.intent.get("upload_started_by") != upload_id or receipt.intent.get("upload_outcome"):
            return
        receipt.intent = {**receipt.intent, "upload_outcome": outcome}
        if job.status == "unknown":
            # One new, affirmative observation allows one more settlement attempt.
            receipt.intent = {**receipt.intent, "upload_checks": MAX_ATTEMPTS - 1}
            job.status, job.lease_until = "queued", None
        await db.commit()


async def claim_export(db):
    # Cap active renderers across worker processes. Expired claims have no authority.
    if not await db.scalar(text("select pg_try_advisory_xact_lock(66062001)")):
        return None
    running = (ExportJob.status == "running") & (ExportJob.lease_until > func.now())
    if (
        await db.scalar(select(func.count()).select_from(ExportJob).where(running))
        >= settings.render_concurrency
    ):
        return None
    saturated_owners = (
        select(Project.user_id)
        .join(ExportJob, ExportJob.project_id == Project.id)
        .where(running)
        .group_by(Project.user_id)
        .having(func.count(ExportJob.id) >= max(1, settings.export_max_running_per_user))
    )
    job = await db.scalar(
        select(ExportJob)
        .join(Project, Project.id == ExportJob.project_id)
        .where(
            Project.user_id.not_in(saturated_owners),
            ((ExportJob.status == "queued") & (ExportJob.lease_until.is_(None) | (ExportJob.lease_until <= func.now())))
            | ((ExportJob.status == "running") & (ExportJob.lease_until <= func.now())),
        )
        .order_by(ExportJob.created_at, ExportJob.id)
        .with_for_update(of=ExportJob, skip_locked=True)
        .limit(1)
    )
    if job is None:
        return None
    receipt = await db.get(Message, job.receipt_id, with_for_update=True)
    if receipt.intent.get("upload_started_by"):
        checks = receipt.intent.get("upload_checks", 0)
        if checks >= MAX_ATTEMPTS:
            await _defer_upload_check(db, job, receipt, await db.get(Project, job.project_id))
            return None
        receipt.intent = {**receipt.intent, "upload_checks": checks + 1}
    elif job.attempt >= MAX_ATTEMPTS:
        await _finish(
            db,
            job,
            await db.get(Project, job.project_id),
            "failed",
            "The export retry limit was reached.",
        )
        await db.commit()
        return None
    token = uuid4()
    job.status, job.claim_token, job.lease_until = "running", token, func.now() + LEASE
    job.attempt += 1
    if receipt is not None and not (receipt.intent or {}).get("media_result"):
        receipt.intent = {**(receipt.intent or {}), "media_status": "running"}
    await db.commit()
    return job.id, token


def _authority(job_id, token):
    return job_lease.authority(ExportJob, job_id, token)


async def _heartbeat(job_id, token):
    await job_lease.heartbeat(AsyncSessionLocal, ExportJob, job_id, token, LEASE)


async def _announce(job_id, token, en, zh, *, dispatch_upload=False):
    """A progress receipt is projected only while its executor still owns the row."""
    async with AsyncSessionLocal() as db:
        job = await db.scalar(select(ExportJob).where(*_authority(job_id, token)).with_for_update())
        if not job:
            return False
        project = await db.get(Project, job.project_id)
        receipt = await db.get(Message, job.receipt_id)
        if dispatch_upload:
            if receipt.intent.get("export_stopped") or receipt.intent.get("upload_started_by"):
                return False
            receipt.intent = {**receipt.intent, "upload_started_by": str(token)}
        if receipt.intent.get("export_stopped"):
            return True
        receipt.content = zh if (project.language or "").startswith("zh") else en
        await db.commit()
        return True


async def execute_export(job_id, token):
    beat = asyncio.create_task(_heartbeat(job_id, token))
    try:
        async with AsyncSessionLocal() as db:
            job = await db.scalar(select(ExportJob).where(*_authority(job_id, token)))
            if not job:
                return
            project = await db.get(Project, job.project_id)
            receipt = await db.get(Message, job.receipt_id)
            location = receipt.intent["export_location"]
            upload_id = receipt.intent.get("upload_started_by")
            upload_outcome = receipt.intent.get("upload_outcome")
            export_cover = receipt.intent.get("export_cover") or {}
            cover_key = export_cover.get("storage_key") if isinstance(export_cover, dict) else None
            cover_digest = export_cover.get("digest") if isinstance(export_cover, dict) else None
            spec = copy.deepcopy(job.render_spec)
        failure_message = "The renderer could not deliver a verified MP4."
        gate = None
        try:
            spec = _absolutize(spec)
            cover_image_payload = (
                {
                    "url": _resolve_url(cover_key),
                    **({"digest": cover_digest} if isinstance(cover_digest, str) and cover_digest else {}),
                }
                if isinstance(cover_key, str) and cover_key
                else None
            )
            if not matches_export_location(location, project.user_id, project.id, job_id):
                raise ValueError("The authorized export destination is unavailable.")
            key = location
            if not upload_id:
                if await exists(key):
                    raise ValueError("The export destination already exists before upload dispatch.")
                put_url = await presign_upload(
                    key,
                    content_type="video/mp4",
                    create_only=True,
                    upload_id=str(token),
                    ttl=max(3600, settings.render_timeout_seconds + 600),
                )
                payload = {
                    "spec": spec,
                    "render_id": str(job_id),
                    **({"cover_image": cover_image_payload} if cover_image_payload else {}),
                    "outputs": {
                        "video": {
                            "key": key,
                            "put_url": put_url,
                            "content_type": "video/mp4",
                            "create_only": True,
                            "upload_id": str(token),
                        }
                    },
                }
                async with httpx.AsyncClient(
                    timeout=settings.render_timeout_seconds, trust_env=False
                ) as client:
                    if not await _announce(job_id, token, "Rendering the MP4.", "正在渲染 MP4。"):
                        return
                    from app.observability import trace_headers

                    render_headers = trace_headers(project_id=project.id, job_id=job_id)
                    root = settings.render_url.removesuffix("/render")
                    response = await client.post(
                        root + "/prepare-export",
                        json={
                            "spec": spec,
                            "render_id": str(job_id),
                            **({"cover_image": cover_image_payload} if cover_image_payload else {}),
                        },
                        headers=render_headers,
                    )
                    response.raise_for_status()
                    if response.json().get("ready") is not True or response.json().get("upload_identity") is not True:
                        raise ValueError("Renderer did not confirm the artifact")
                    if not await _announce(
                        job_id, token, "Uploading the rendered MP4.", "正在上传成片。", dispatch_upload=True
                    ):
                        return
                    upload_id = str(token)
                    response = await client.post(root + "/upload", json=payload, headers=render_headers)
                    if not response.is_success:
                        code = response.json().get("code")
                        if code in {"ARTIFACT_CACHE_MISS", "HTTP_400", "HTTP_401", "HTTP_403", "HTTP_412"}:
                            await _record_upload_observation(job_id, upload_id, "rejected")
                        response.raise_for_status()
                    if response.json().get("video") != key:
                        raise ValueError("Unexpected renderer acknowledgement")
                    await _record_upload_observation(job_id, upload_id, "stored")
            elif upload_id and not upload_outcome:
                head = await object_head(key)
                if (head or {}).get("Metadata", {}).get("export-upload") != upload_id:
                    raise ValueError("Upload identity unconfirmed")
                await _record_upload_observation(job_id, upload_id, "stored")
            if upload_outcome == "rejected":
                raise ValueError("Renderer rejected the upload")
            if not await _announce(job_id, token, "Checking the uploaded MP4.", "正在校验成片。"):
                return
            violations, digest, gate = await _probe_artifacts(spec, key, owner_id=project.user_id, project_id=project.id)
            files = (
                {
                    "video": key,
                    "video_sha256": digest,
                    **({"poster": cover_key} if isinstance(cover_key, str) and cover_key else {}),
                }
                if digest and not violations and gate["status"] == "passed"
                else None
            )
        except Exception as exc:
            if isinstance(exc, httpx.HTTPStatusError):
                try:
                    body = exc.response.json()
                    detail = body.get("detail") or body.get("message") or body.get("error") or ""
                    if isinstance(detail, str) and detail.strip():
                        first_line = detail.strip().splitlines()[0][:200]
                        failure_message = f"The renderer could not deliver a verified MP4 ({first_line})."
                except Exception:  # noqa: BLE001
                    pass
            log.warning("Video export %s failed (%s): %s", job_id, type(exc).__name__, failure_message)
            files = None
        async with AsyncSessionLocal() as db:
            # Stop and deletion acquire the project before the Job. Inserting an Output
            # also takes a project key-share lock through its foreign key.
            await db.scalar(select(Project.id).where(Project.id == project.id)
                            .with_for_update(read=True, key_share=True))
            job = await db.scalar(
                select(ExportJob).where(*_authority(job_id, token)).with_for_update()
            )
            if job is None:
                return
            receipt = await db.get(Message, job.receipt_id, with_for_update=True)
            if receipt.intent.get("upload_started_by") and not receipt.intent.get("upload_outcome"):
                await _defer_upload_check(db, job, receipt, project)
                return
            if receipt.intent.get("export_stopped"):
                if receipt.intent.get("upload_outcome") == "stored":
                    # A durable positive observation survives a crash after DELETE. The
                    # sole PUT has ended and this identity can never dispatch another.
                    if not matches_export_location(location, project.user_id, project.id, job.id):
                        await _defer_upload_check(db, job, receipt, project)
                        return
                    if not await export_file_referenced(db, location, job.id):
                        try:
                            head = await object_head(location)
                            if head and head.get("Metadata", {}).get("export-upload") == receipt.intent["upload_started_by"]:
                                await storage.delete(location)
                        except (BotoCoreError, ClientError, OSError):
                            await _defer_upload_check(db, job, receipt, project)
                            return
                await _finish(db, job, project, "cancelled", _stopped_text(project))
            else:
                await _finish(db, job, project, "succeeded" if files else "failed",
                              None if files else failure_message, files, gate=gate)
            await db.commit()
    finally:
        beat.cancel()
        await asyncio.gather(beat, return_exceptions=True)


async def recheck_unknown_upload(job_id: UUID) -> bool:
    """Reopen one read-only check after an operator observes new storage evidence."""
    async with AsyncSessionLocal() as db:
        job = await db.get(ExportJob, job_id, with_for_update=True)
        if job is None or job.status != "unknown":
            return False
        receipt = await db.get(Message, job.receipt_id, with_for_update=True)
        project = await db.get(Project, job.project_id)
        key = receipt.intent.get("export_location")
        if not receipt.intent.get("upload_started_by") or not matches_export_location(
            key, project.user_id, project.id, job.id
        ):
            return False
        outcome = receipt.intent.get("upload_outcome")
        if outcome is None:
            head = await object_head(key)
            if (head or {}).get("Metadata", {}).get("export-upload") != receipt.intent["upload_started_by"]:
                return False
        receipt.intent = {**receipt.intent, "upload_outcome": outcome or "stored",
                          "upload_checks": MAX_ATTEMPTS - 1}
        job.status, job.lease_until = "queued", None
        await db.commit()
        return True


if __name__ == "__main__":
    import argparse

    parser = argparse.ArgumentParser(description="Check one unresolved export upload in object storage.")
    parser.add_argument("--reconcile-upload", type=UUID, required=True)
    queued = asyncio.run(recheck_unknown_upload(parser.parse_args().reconcile_upload))
    print("Queued for settlement." if queued else "No change.")
