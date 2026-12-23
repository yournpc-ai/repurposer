"""Fix immutable provider image bytes for an authorized asset request."""
from __future__ import annotations

import base64
import binascii
import hashlib
import io
import json
from collections.abc import Callable
from typing import Any
from uuid import UUID

from PIL import Image

from app.models.schemas import canonical_json_hash
from app.metering import record_media_cost_usd, record_media_usage
from app.providers import storage
from app.providers.llm.minimax import minimax_client
from app.tools.video.preparation import store_source_bytes

_MANIFEST_PREFIX = "generated-images"


class GeneratedImageError(ValueError):
    """A bounded generation or fixed-media diagnostic safe to return to Chat."""


class GeneratedImageOutcomeUnknown(GeneratedImageError):
    """A prior request may have executed, but no fixed result can be proven."""

    user_key = "provider_image_outcome_unknown"


def _request(
    prompt: str,
    *,
    aspect_ratio: str = "16:9",
    subject_reference_digest: str | None = None,
    provider: str = "minimax",
    model: str = "image-01",
) -> dict[str, Any]:
    req: dict[str, Any] = {
        "provider": provider,
        "model": model,
        "prompt": prompt,
        "aspect_ratio": aspect_ratio,
    }
    if subject_reference_digest:
        req["subject_reference_digest"] = subject_reference_digest
    return req


def _manifest_key(
    prompt: str,
    scope: tuple[UUID, UUID],
    *,
    aspect_ratio: str = "16:9",
    subject_reference_digest: str | None = None,
    provider: str = "minimax",
    model: str = "image-01",
) -> str:
    prefix = storage.get_project_output_dir(scope[1], scope[0])
    digest = canonical_json_hash(
        _request(
            prompt,
            aspect_ratio=aspect_ratio,
            subject_reference_digest=subject_reference_digest,
            provider=provider,
            model=model,
        )
    )
    return f"{prefix}/{_MANIFEST_PREFIX}/{digest}.json"


def _validate_manifest(
    value: Any,
    prompt: str,
    *,
    aspect_ratio: str = "16:9",
    subject_reference_digest: str | None = None,
    provider: str = "minimax",
    model: str = "image-01",
) -> dict[str, Any]:
    expected = _request(
        prompt,
        aspect_ratio=aspect_ratio,
        subject_reference_digest=subject_reference_digest,
        provider=provider,
        model=model,
    )
    if not isinstance(value, dict) or value.get("request_digest") != canonical_json_hash(expected):
        raise GeneratedImageError("fixed image manifest does not match the requested source")
    if value.get("request") != expected:
        raise GeneratedImageError("fixed image manifest request identity mismatch")
    if value.get("state") == "submitted":
        raise GeneratedImageOutcomeUnknown(
            "An earlier image request may have executed, but no fixed result is available; "
            "automatic recovery will not submit it again"
        )
    media = value.get("media") or {}
    if not media.get("storage_key") or len(str(media.get("digest") or "")) != 64:
        raise GeneratedImageError("fixed image manifest lacks immutable media")
    return value


async def _cached_manifest(
    prompt: str,
    key: str,
    *,
    aspect_ratio: str = "16:9",
    subject_reference_digest: str | None = None,
    provider: str = "minimax",
    model: str = "image-01",
) -> dict[str, Any] | None:
    if not await storage.exists(key):
        return None
    try:
        value = json.loads(await storage.read(key))
    except ValueError as exc:
        raise GeneratedImageError(f"fixed image manifest is unreadable: {exc}") from exc
    manifest = _validate_manifest(
        value,
        prompt,
        aspect_ratio=aspect_ratio,
        subject_reference_digest=subject_reference_digest,
        provider=provider,
        model=model,
    )
    media = manifest["media"]
    data = await storage.read(media["storage_key"])
    if hashlib.sha256(data).hexdigest() != media["digest"]:
        raise GeneratedImageError("fixed image bytes do not match their manifest digest")
    return manifest


async def find_fixed_generated_image(
    prompt: str,
    *,
    scope: tuple[UUID, UUID],
    aspect_ratio: str = "16:9",
    subject_reference_digest: str | None = None,
    provider: str = "minimax",
    model: str = "image-01",
) -> dict[str, Any] | None:
    return await _cached_manifest(
        prompt,
        _manifest_key(
            prompt,
            scope,
            aspect_ratio=aspect_ratio,
            subject_reference_digest=subject_reference_digest,
            provider=provider,
            model=model,
        ),
        aspect_ratio=aspect_ratio,
        subject_reference_digest=subject_reference_digest,
        provider=provider,
        model=model,
    )


def _decode_image(encoded: str) -> tuple[bytes, int, int, str, str]:
    try:
        data = base64.b64decode(encoded, validate=True)
        with Image.open(io.BytesIO(data)) as image:
            width, height = image.size
            image_format = image.format
            image.verify()
    except (binascii.Error, OSError, ValueError) as exc:
        raise GeneratedImageError(f"MiniMax returned invalid image bytes: {exc}") from exc
    suffix, mime_type = {
        "PNG": (".png", "image/png"),
        "JPEG": (".jpg", "image/jpeg"),
        "WEBP": (".webp", "image/webp"),
    }.get(image_format or "", (None, None))
    if suffix is None or mime_type is None:
        raise GeneratedImageError(f"unsupported generated image format {image_format!r}")
    return data, width, height, suffix, mime_type


async def _save_manifest(key: str, manifest: dict[str, Any], *, create_only: bool = False) -> None:
    await storage.save(
        key,
        json.dumps(manifest, ensure_ascii=False, sort_keys=True, separators=(",", ":")).encode("utf-8"),
        content_type="application/json", create_only=create_only,
    )


async def _load_subject_reference_data_uri(storage_key: str, expected_digest: str) -> str:
    raw = await storage.read(storage_key)
    if hashlib.sha256(raw).hexdigest() != expected_digest:
        raise GeneratedImageError("Subject reference image bytes do not match their fixed digest")
    try:
        with Image.open(io.BytesIO(raw)) as img:
            fmt = (img.format or "JPEG").upper()
            if fmt not in {"JPEG", "PNG", "WEBP"}:
                buf = io.BytesIO()
                img.convert("RGB").save(buf, format="JPEG", quality=92)
                raw = buf.getvalue()
                mime = "image/jpeg"
            else:
                mime = {"JPEG": "image/jpeg", "PNG": "image/png", "WEBP": "image/webp"}[fmt]
    except OSError as exc:
        raise GeneratedImageError(f"Subject reference image is unreadable: {exc}") from exc
    return f"data:{mime};base64,{base64.b64encode(raw).decode('ascii')}"


async def ensure_generated_image(
    prompt: str,
    *,
    execution_id: str,
    scope: tuple[UUID, UUID],
    aspect_ratio: str = "16:9",
    subject_reference_key: str | None = None,
    subject_reference_digest: str | None = None,
    provider: str = "minimax",
    model: str = "image-01",
    on_reuse: Callable[[bool], None] | None = None,
) -> dict[str, Any]:
    """Return exact fixed image facts, generating only on an authorized miss."""
    req = _request(
        prompt,
        aspect_ratio=aspect_ratio,
        subject_reference_digest=subject_reference_digest,
        provider=provider,
        model=model,
    )
    req_digest = canonical_json_hash(req)
    key = _manifest_key(
        prompt,
        scope,
        aspect_ratio=aspect_ratio,
        subject_reference_digest=subject_reference_digest,
        provider=provider,
        model=model,
    )
    cached = await _cached_manifest(
        prompt,
        key,
        aspect_ratio=aspect_ratio,
        subject_reference_digest=subject_reference_digest,
        provider=provider,
        model=model,
    )
    if cached is not None:
        if on_reuse is not None:
            on_reuse(True)
        return cached

    subject_reference_image: str | None = None
    if provider == "minimax" and (subject_reference_key or subject_reference_digest):
        if not subject_reference_key or not subject_reference_digest:
            raise GeneratedImageError("Subject reference requires both storage key and digest")
        subject_reference_image = await _load_subject_reference_data_uri(
            subject_reference_key, subject_reference_digest
        )

    # Persist the possibility of submission before the non-idempotent POST.
    # A crash or timeout can leave no fixed media; recovery must not replay it.
    marker = {
        "schema_version": 1,
        "state": "submitted",
        "request_digest": req_digest,
        "request": req,
        "execution_id": execution_id,
    }
    try:
        await _save_manifest(key, marker, create_only=True)
    except FileExistsError:
        fixed = await _cached_manifest(
            prompt,
            key,
            aspect_ratio=aspect_ratio,
            subject_reference_digest=subject_reference_digest,
            provider=provider,
            model=model,
        )
        if fixed is None:
            raise GeneratedImageOutcomeUnknown("The prior image submission could not be verified.")
        if on_reuse is not None:
            on_reuse(True)
        return fixed
    from app.providers.llm.minimax import MediaGenerationRejected

    try:
        if provider == "bai":
            from app.providers import bai

            result = await bai.generate_image(
                prompt=prompt,
                aspect_ratio=aspect_ratio,
                model=model,
            )
            cost_usd = float(result["cost_usd"])
            await record_media_cost_usd(cost_usd, units={model: 1.0})
            data, width, height, suffix, mime_type = _decode_image(result["b64_json"])
            provider_request = {
                "provider": "bai",
                "model": model,
                "prompt": prompt,
                "aspect_ratio": aspect_ratio,
                "size": result["size"],
                "quality": "high",
                "output_format": "png",
                "n": 1,
            }
            usage_record: dict[str, Any] = {
                "cost_usd": cost_usd,
                model: 1,
                "provider_usage": result.get("usage") or {},
            }
        else:
            images = await minimax_client.generate_image(
                prompt=prompt,
                aspect_ratio=aspect_ratio,
                response_format="base64",
                subject_reference_image=subject_reference_image,
            )
            if not images:
                raise GeneratedImageError("MiniMax image-01 returned no image")
            await record_media_usage({"images": float(len(images))})
            if len(images) != 1:
                raise GeneratedImageError("MiniMax image-01 returned more than the requested single image")
            data, width, height, suffix, mime_type = _decode_image(images[0])
            provider_request = {
                "model": "image-01",
                "prompt": prompt,
                "aspect_ratio": aspect_ratio,
                "n": 1,
                "response_format": "base64",
                **({"subject_reference_digest": subject_reference_digest} if subject_reference_digest else {}),
            }
            usage_record = {"images": 1}
    except MediaGenerationRejected:
        # Provider explicitly rejected the request without creating an image;
        # clear the submitted marker so future retries are not permanently locked.
        await storage.delete(key)
        raise
    media_key, media_digest = await store_source_bytes(data, suffix, mime_type, directory=storage.snapshot_dir(*scope))
    manifest = {
        "schema_version": 1,
        "request_digest": req_digest,
        "request": req,
        "provider_request": provider_request,
        "execution_id": execution_id,
        "media": {
            "kind": "image",
            "storage_key": media_key,
            "digest": media_digest,
            "width": width,
            "height": height,
            "mime_type": mime_type,
        },
        "usage": usage_record,
    }
    await _save_manifest(key, manifest)
    return manifest
