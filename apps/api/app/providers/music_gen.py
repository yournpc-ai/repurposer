"""Rookie self-hosted Music-Gen & 4-Stem provider client (RTX 4090 ACE-Step 1.5 + HDemucs).

Routing rule (zero special internal side-doors):
  1. Local check: if ``MUSIC_GEN_LOCAL_URL`` is configured and healthy
     (e.g. ``http://music-gen:8001`` inside production Docker Compose, or a local GPU host),
     call the local GPU sidecar directly.
  2. Production fallback: if no local GPU sidecar is available (e.g. MacBook local dev),
     call the real production API ``{ROOKIE_PROD_MUSIC_URL}/api/v1/music/render`` (and
     ``/separate``) with the caller's normal ``ROOKIE_PROD_API_KEY`` (``rookie_...``),
     going through normal authentication and real credit deduction.
"""

from __future__ import annotations

import base64
import json
import time
from dataclasses import dataclass
from typing import Any, Literal

import httpx
import structlog

from app.config import settings

logger = structlog.get_logger()

ACE_STEP_MODEL_ID = "ace-step-1.5"
ACE_STEP_PRICE_USD = 0.06  # 0.06 * 1.5 * 100 = 9 credits / track
HDEMUCS_SEPARATE_PRICE_USD = 0.0  # Free 0.35s 4-stem separation on own 4090

_LOCAL_HEALTH_TTL_SECONDS = 30.0
_local_health_cache: dict[str, tuple[float, bool]] = {}


class MusicGenError(RuntimeError):
    """Raised when the ACE-Step / HDemucs backend fails."""


class MusicGenUnavailableError(MusicGenError):
    """Raised when neither local music-gen nor production fallback is configured/reachable."""


@dataclass(frozen=True)
class MusicGenResult:
    audio_bytes: bytes
    audio_format: str
    mime_type: str
    model: str
    engine_variant: str
    bpm: int
    keyscale: str
    duration_seconds: float
    sample_rate: int
    seed: int
    stems: dict[str, bytes]
    stem_format: str
    stem_mime_type: str
    stem_rms_db: dict[str, float]
    route: Literal["local_gpu", "prod_api"]
    charged_credits_upstream: int = 0


@dataclass(frozen=True)
class StemSeparationResult:
    stems: dict[str, bytes]
    stem_format: str
    stem_mime_type: str
    stem_rms_db: dict[str, float]
    sample_rate: int
    duration_seconds: float
    route: Literal["local_gpu", "prod_api"]


def _normalized_url(raw: str | None) -> str:
    return (raw or "").strip().rstrip("/")


def local_music_gen_url() -> str:
    return _normalized_url(settings.music_gen_local_url)


def prod_music_fallback_configured() -> bool:
    return bool(
        _normalized_url(settings.rookie_prod_music_url)
        and (settings.rookie_prod_api_key or "").strip()
    )


def ace_step_configured() -> bool:
    """True if either local GPU sidecar OR production API fallback is configured."""
    return bool(local_music_gen_url() or prod_music_fallback_configured())


def clear_health_cache() -> None:
    _local_health_cache.clear()


async def is_local_music_gen_healthy(*, force: bool = False) -> bool:
    """Lightweight cached probe of ``MUSIC_GEN_LOCAL_URL/health``."""
    base = local_music_gen_url()
    if not base:
        return False
    now = time.monotonic()
    cached = _local_health_cache.get(base)
    if not force and cached is not None and (now - cached[0]) < _LOCAL_HEALTH_TTL_SECONDS:
        return cached[1]
    healthy = False
    try:
        async with httpx.AsyncClient(timeout=3.0) as client:
            resp = await client.get(f"{base}/health")
            healthy = resp.status_code == 200 and (resp.json() or {}).get("status") == "ok"
    except Exception as exc:
        logger.debug("local_music_gen_unhealthy", url=base, error=str(exc))
        healthy = False
    _local_health_cache[base] = (now, healthy)
    return healthy


def _parse_generate_payload(
    data: dict[str, Any],
    *,
    route: Literal["local_gpu", "prod_api"],
) -> MusicGenResult:
    audio_b64 = data.get("audio_b64")
    if not isinstance(audio_b64, str) or not audio_b64:
        raise MusicGenError("Music backend response missing audio_b64.")
    raw_stems = data.get("stems") if isinstance(data.get("stems"), dict) else {}
    stems = {
        str(k): base64.b64decode(v)
        for k, v in raw_stems.items()
        if isinstance(v, str) and v
    }
    raw_rms = data.get("stem_rms_db") if isinstance(data.get("stem_rms_db"), dict) else {}
    stem_rms = {str(k): float(v) for k, v in raw_rms.items() if isinstance(v, (int, float))}
    return MusicGenResult(
        audio_bytes=base64.b64decode(audio_b64),
        audio_format=str(data.get("audio_format") or "mp3"),
        mime_type=str(data.get("mime_type") or "audio/mpeg"),
        model=str(data.get("model") or ACE_STEP_MODEL_ID),
        engine_variant=str(data.get("engine_variant") or "ace-step-1.5-sft"),
        bpm=int(data.get("bpm") or 108),
        keyscale=str(data.get("keyscale") or ""),
        duration_seconds=float(data.get("duration_seconds") or 30.0),
        sample_rate=int(data.get("sample_rate") or 48000),
        seed=int(data.get("seed") or 0),
        stems=stems,
        stem_format=str(data.get("stem_format") or "mp3"),
        stem_mime_type=str(data.get("stem_mime_type") or "audio/mpeg"),
        stem_rms_db=stem_rms,
        route=route,
        charged_credits_upstream=int(data.get("charged_credits") or 0),
    )


def _parse_separate_payload(
    data: dict[str, Any],
    *,
    route: Literal["local_gpu", "prod_api"],
) -> StemSeparationResult:
    raw_stems = data.get("stems")
    if not isinstance(raw_stems, dict) or not raw_stems:
        raise MusicGenError("Stem separation response missing stems.")
    stems = {
        str(k): base64.b64decode(v)
        for k, v in raw_stems.items()
        if isinstance(v, str) and v
    }
    raw_rms = data.get("stem_rms_db") if isinstance(data.get("stem_rms_db"), dict) else {}
    stem_rms = {str(k): float(v) for k, v in raw_rms.items() if isinstance(v, (int, float))}
    return StemSeparationResult(
        stems=stems,
        stem_format=str(data.get("stem_format") or "mp3"),
        stem_mime_type=str(data.get("stem_mime_type") or "audio/mpeg"),
        stem_rms_db=stem_rms,
        sample_rate=int(data.get("sample_rate") or 44100),
        duration_seconds=float(data.get("duration_seconds") or 0.0),
        route=route,
    )


async def generate_music_local_only(payload: dict[str, Any]) -> dict[str, Any]:
    """Direct call to the local GPU sidecar (used by the production ``/api/v1/music/render`` route)."""
    base = local_music_gen_url()
    if not base:
        raise MusicGenUnavailableError("Local music-gen GPU service is not configured on this host.")
    timeout = httpx.Timeout(settings.music_gen_timeout_seconds, connect=10.0)
    try:
        async with httpx.AsyncClient(timeout=timeout) as client:
            resp = await client.post(f"{base}/v1/generate", json=payload)
    except httpx.HTTPError as exc:
        _local_health_cache[base] = (time.monotonic(), False)
        raise MusicGenError(f"Local music-gen transport error: {exc}") from exc
    if resp.status_code != 200:
        detail = resp.text[:400]
        raise MusicGenError(f"Local music-gen returned HTTP {resp.status_code}: {detail}")
    return resp.json()


async def separate_stems_local_only(payload: dict[str, Any]) -> dict[str, Any]:
    """Direct call to the local GPU sidecar for 0.35s HDemucs 4-stem separation."""
    base = local_music_gen_url()
    if not base:
        raise MusicGenUnavailableError("Local music-gen GPU service is not configured on this host.")
    timeout = httpx.Timeout(settings.music_gen_timeout_seconds, connect=10.0)
    try:
        async with httpx.AsyncClient(timeout=timeout) as client:
            resp = await client.post(f"{base}/v1/separate", json=payload)
    except httpx.HTTPError as exc:
        _local_health_cache[base] = (time.monotonic(), False)
        raise MusicGenError(f"Local music-gen transport error: {exc}") from exc
    if resp.status_code != 200:
        detail = resp.text[:400]
        raise MusicGenError(f"Local music-gen separate returned HTTP {resp.status_code}: {detail}")
    return resp.json()


async def render_music(
    *,
    prompt: str,
    bpm: int = 108,
    keyscale: str = "",
    duration_seconds: float = 30.0,
    seed: int = -1,
    instrumental: bool = True,
    lyrics: str = "[Instrumental]",
    separate_stems: bool = True,
    audio_format: Literal["mp3", "wav", "flac"] = "mp3",
    stem_format: Literal["mp3", "wav", "flac"] = "mp3",
) -> MusicGenResult:
    """Render studio instrumental music via local GPU sidecar if healthy, else fall back to production API."""
    body: dict[str, Any] = {
        "prompt": prompt,
        "bpm": int(bpm),
        "keyscale": keyscale or "",
        "duration_seconds": float(duration_seconds),
        "seed": int(seed),
        "instrumental": bool(instrumental),
        "lyrics": lyrics,
        "separate_stems": bool(separate_stems),
        "audio_format": audio_format,
        "stem_format": stem_format,
    }

    if await is_local_music_gen_healthy():
        data = await generate_music_local_only(body)
        return _parse_generate_payload(data, route="local_gpu")

    if prod_music_fallback_configured():
        prod_base = _normalized_url(settings.rookie_prod_music_url)
        token = (settings.rookie_prod_api_key or "").strip()
        timeout = httpx.Timeout(max(settings.music_gen_timeout_seconds, 180.0), connect=15.0)
        logger.info("music_gen_fallback_to_prod", prod_url=prod_base, duration_seconds=duration_seconds)
        headers = {
            "Authorization": f"Bearer {token}",
            "Accept": "application/x-ndjson, application/json",
        }
        try:
            async with httpx.AsyncClient(timeout=timeout) as client:
                if hasattr(client, "stream"):
                    async with client.stream(
                        "POST",
                        f"{prod_base}/api/v1/music/render",
                        json=body,
                        headers=headers,
                    ) as resp:
                        if resp.status_code != 200:
                            raw_err = (await resp.aread()).decode("utf-8", errors="replace")
                            raise MusicGenError(
                                f"Production music render returned HTTP {resp.status_code}: {raw_err[:400]}"
                            )
                        ctype = (resp.headers.get("content-type") or "").lower()
                        if "application/x-ndjson" in ctype:
                            payload: dict[str, Any] | None = None
                            async for line in resp.aiter_lines():
                                stripped = line.strip()
                                if not stripped:
                                    continue
                                msg = json.loads(stripped)
                                ev = msg.get("event")
                                if ev == "done" and isinstance(msg.get("data"), dict):
                                    payload = msg["data"]
                                    break
                                if ev == "error":
                                    raise MusicGenError(
                                        f"Production music render returned HTTP {msg.get('status') or 502}: {msg.get('detail')}"
                                    )
                            if payload is None:
                                raise MusicGenError("Production music NDJSON stream ended without completion payload")
                            return _parse_generate_payload(payload, route="prod_api")
                        raw = await resp.aread()
                        return _parse_generate_payload(json.loads(raw), route="prod_api")
                resp = await client.post(
                    f"{prod_base}/api/v1/music/render",
                    json=body,
                    headers=headers,
                )
                if resp.status_code != 200:
                    raise MusicGenError(
                        f"Production music render returned HTTP {resp.status_code}: {resp.text[:400]}"
                    )
                return _parse_generate_payload(resp.json(), route="prod_api")
        except MusicGenError:
            raise
        except httpx.HTTPError as exc:
            raise MusicGenError(f"Production music render transport error: {exc}") from exc

    raise MusicGenUnavailableError(
        "No music generation GPU backend is reachable locally and ROOKIE_PROD_MUSIC_URL / ROOKIE_PROD_API_KEY is not configured."
    )


async def separate_music_stems(
    *,
    audio_bytes: bytes,
    input_ext: Literal["wav", "mp3", "flac", "m4a", "ogg"] = "wav",
    stem_format: Literal["mp3", "wav", "flac"] = "mp3",
) -> StemSeparationResult:
    """Split an audio track into 4 stems (drums/bass/other/vocals) via local GPU or prod API."""
    body = {
        "audio_b64": base64.b64encode(audio_bytes).decode("ascii"),
        "input_ext": input_ext,
        "stem_format": stem_format,
    }
    if await is_local_music_gen_healthy():
        data = await separate_stems_local_only(body)
        return _parse_separate_payload(data, route="local_gpu")

    if prod_music_fallback_configured():
        prod_base = _normalized_url(settings.rookie_prod_music_url)
        token = (settings.rookie_prod_api_key or "").strip()
        timeout = httpx.Timeout(settings.music_gen_timeout_seconds, connect=15.0)
        logger.info("music_separate_fallback_to_prod", prod_url=prod_base, input_ext=input_ext)
        try:
            async with httpx.AsyncClient(timeout=timeout) as client:
                resp = await client.post(
                    f"{prod_base}/api/v1/music/separate",
                    json=body,
                    headers={"Authorization": f"Bearer {token}"},
                )
        except httpx.HTTPError as exc:
            raise MusicGenError(f"Production stem separation transport error: {exc}") from exc
        if resp.status_code != 200:
            raise MusicGenError(
                f"Production stem separation returned HTTP {resp.status_code}: {resp.text[:400]}"
            )
        return _parse_separate_payload(resp.json(), route="prod_api")

    raise MusicGenUnavailableError(
        "No stem separation GPU backend is reachable locally and ROOKIE_PROD_MUSIC_URL / ROOKIE_PROD_API_KEY is not configured."
    )
