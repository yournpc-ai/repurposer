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
from app.metering import record_media_usage
from app.providers import storage
from app.providers.llm.minimax import minimax_client
from app.tools.video.preparation import store_source_bytes

_MANIFEST_PREFIX = "generated-images"


class GeneratedImageError(ValueError):
    """A bounded generation or fixed-media diagnostic safe to return to Chat."""


class GeneratedImageOutcomeUnknown(GeneratedImageError):
    """A prior request may have executed, but no fixed result can be proven."""

    user_key = "provider_image_outcome_unknown"


def _request(prompt: str) -> dict[str, Any]:
    return {"provider": "minimax", "model": "image-01", "prompt": prompt, "aspect_ratio": "16:9"}


def _manifest_key(prompt: str, scope: tuple[UUID, UUID]) -> str:
    prefix = storage.get_project_output_dir(scope[1], scope[0])
    return f"{prefix}/{_MANIFEST_PREFIX}/{canonical_json_hash(_request(prompt))}.json"


def _validate_manifest(value: Any, prompt: str) -> dict[str, Any]:
    if not isinstance(value, dict) or value.get("request_digest") != canonical_json_hash(_request(prompt)):
        raise GeneratedImageError("fixed image manifest does not match the requested source")
    if value.get("request") != _request(prompt):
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
) -> dict[str, Any] | None:
    if not await storage.exists(key):
        return None
    try:
        value = json.loads(await storage.read(key))
    except ValueError as exc:
        raise GeneratedImageError(f"fixed image manifest is unreadable: {exc}") from exc
    manifest = _validate_manifest(value, prompt)
    media = manifest["media"]
    data = await storage.read(media["storage_key"])
    if hashlib.sha256(data).hexdigest() != media["digest"]:
        raise GeneratedImageError("fixed image bytes do not match their manifest digest")
    return manifest


async def find_fixed_generated_image(prompt: str, *, scope: tuple[UUID, UUID]) -> dict[str, Any] | None:
    return await _cached_manifest(prompt, _manifest_key(prompt, scope))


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


async def ensure_generated_image(
    prompt: str,
    *,
    execution_id: str,
    scope: tuple[UUID, UUID],
    on_reuse: Callable[[bool], None] | None = None,
) -> dict[str, Any]:
    """Return exact fixed image facts, generating only on an authorized miss."""
    key = _manifest_key(prompt, scope)
    cached = await _cached_manifest(prompt, key)
    if cached is not None:
        if on_reuse is not None:
            on_reuse(True)
        return cached

    # Persist the possibility of submission before the non-idempotent POST.
    # A crash or timeout can leave no fixed media; recovery must not replay it.
    marker = {
        "schema_version": 1,
        "state": "submitted",
        "request_digest": canonical_json_hash(_request(prompt)),
        "request": _request(prompt),
        "execution_id": execution_id,
    }
    try:
        await _save_manifest(key, marker, create_only=True)
    except FileExistsError:
        fixed = await _cached_manifest(prompt, key)
        if fixed is None:
            raise GeneratedImageOutcomeUnknown("The prior image submission could not be verified.")
        if on_reuse is not None:
            on_reuse(True)
        return fixed
    images = await minimax_client.generate_image(
        prompt=prompt,
        aspect_ratio="16:9",
        response_format="base64",
    )
    if not images:
        raise GeneratedImageError("MiniMax image-01 returned no image")
    await record_media_usage({"images": float(len(images))})
    if len(images) != 1:
        raise GeneratedImageError("MiniMax image-01 returned more than the requested single image")
    data, width, height, suffix, mime_type = _decode_image(images[0])
    media_key, media_digest = await store_source_bytes(data, suffix, mime_type, directory=storage.snapshot_dir(*scope))
    manifest = {
        "schema_version": 1,
        "request_digest": canonical_json_hash(_request(prompt)),
        "request": _request(prompt),
        "provider_request": {
            "model": "image-01",
            "prompt": prompt,
            "aspect_ratio": "16:9",
            "n": 1,
            "response_format": "base64",
        },
        "execution_id": execution_id,
        "media": {
            "kind": "image",
            "storage_key": media_key,
            "digest": media_digest,
            "width": width,
            "height": height,
            "mime_type": mime_type,
        },
        "usage": {"images": 1},
    }
    await _save_manifest(key, manifest)
    return manifest
