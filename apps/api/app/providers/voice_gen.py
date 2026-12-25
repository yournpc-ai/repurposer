"""Self-hosted Qwen3-TTS 1.7B + Qwen3-ForcedAligner 0.6B client with local->prod fallback.

Resolution order when ``qwen3-tts-1.7b`` is active:
1. Local GPU sidecar (``VOICE_GEN_LOCAL_URL``, e.g. ``http://voice-gen:8002`` on sabma).
2. Production Rookie API fallback (reusing ``ROOKIE_PROD_MUSIC_URL`` + ``ROOKIE_PROD_API_KEY``)
   calling real ``POST /api/v1/voices/render`` with normal auth and atomic 2-credit billing.
"""

from __future__ import annotations

import base64
import json
import math
import shutil
import subprocess
import tempfile
import time
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Literal

import httpx
import structlog

from app.config import settings

logger = structlog.get_logger()

QWEN_TTS_MODEL_ID = "qwen3-tts-1.7b"
# $0.0133 * 1.5 (CREDITS_COST_MULTIPLIER) * 100 = 1.995 -> ROUND_HALF_UP = 2 credits / narration.
QWEN_TTS_PRICE_USD = 0.0133

_HEALTH_CACHE_TTL_SECONDS = 30.0
_local_health_cache: dict[str, tuple[float, bool]] = {}


class VoiceGenError(RuntimeError):
    """Raised when the self-hosted or production voice-gen service fails."""


class VoiceGenUnavailableError(VoiceGenError):
    """Raised when neither local voice-gen nor production fallback is reachable."""


@dataclass(frozen=True)
class VoiceRenderResult:
    audio_bytes: bytes
    mime_type: str
    duration_seconds: float
    cues: list[dict[str, Any]]
    words: list[dict[str, Any]]
    retries: int
    model: str
    route: Literal["local_gpu", "prod_api"]


def _normalized_url(raw: str | None) -> str:
    return (raw or "").strip().rstrip("/")


def local_voice_gen_url() -> str:
    return _normalized_url(settings.voice_gen_local_url)


def prod_voice_fallback_configured() -> bool:
    return bool(
        _normalized_url(settings.rookie_prod_music_url)
        and (settings.rookie_prod_api_key or "").strip()
    )


def qwen_tts_configured() -> bool:
    """True when either local GPU voice sidecar or production API fallback is configured."""
    return bool(local_voice_gen_url() or prod_voice_fallback_configured())


def clear_health_cache() -> None:
    _local_health_cache.clear()


async def is_local_voice_gen_healthy(*, force: bool = False) -> bool:
    """Lightweight cached probe of ``VOICE_GEN_LOCAL_URL/health``."""
    base = local_voice_gen_url()
    if not base:
        return False
    now = time.monotonic()
    cached = _local_health_cache.get(base)
    if not force and cached and (now - cached[0]) < _HEALTH_CACHE_TTL_SECONDS:
        return cached[1]
    ok = False
    try:
        async with httpx.AsyncClient(timeout=2.5) as client:
            resp = await client.get(f"{base}/health")
            ok = resp.status_code == 200 and (resp.json().get("status") == "ok")
    except Exception:
        ok = False
    _local_health_cache[base] = (now, ok)
    return ok


async def synthesize_voice_local_only(payload: dict[str, Any]) -> dict[str, Any]:
    """Call local ``VOICE_GEN_LOCAL_URL/v1/synthesize`` directly (used by prod API route)."""
    base = local_voice_gen_url()
    if not base:
        raise VoiceGenUnavailableError("VOICE_GEN_LOCAL_URL is not configured on this server.")
    timeout = httpx.Timeout(settings.voice_gen_timeout_seconds, connect=5.0)
    try:
        async with httpx.AsyncClient(timeout=timeout) as client:
            resp = await client.post(f"{base}/v1/synthesize", json=payload)
            if resp.status_code >= 400:
                detail = resp.text[:400]
                raise VoiceGenError(f"voice-gen /v1/synthesize returned HTTP {resp.status_code}: {detail}")
            return resp.json()
    except VoiceGenError:
        raise
    except Exception as exc:
        raise VoiceGenError(f"voice-gen request failed: {exc}") from exc


def _parse_render_payload(data: dict[str, Any], *, route: Literal["local_gpu", "prod_api"]) -> VoiceRenderResult:
    audio_b64 = data.get("audio_b64")
    if not isinstance(audio_b64, str) or len(audio_b64) < 16:
        raise VoiceGenError("voice-gen response missing audio_b64")
    audio_bytes = base64.b64decode(audio_b64)
    cues = data.get("cues") if isinstance(data.get("cues"), list) else []
    words = data.get("words") if isinstance(data.get("words"), list) else []
    if not cues:
        raise VoiceGenError("voice-gen response missing ForcedAligner cues")
    return VoiceRenderResult(
        audio_bytes=audio_bytes,
        mime_type=str(data.get("mime_type") or "audio/mpeg"),
        duration_seconds=float(data.get("duration_s") or 0.0),
        cues=cues,
        words=words,
        retries=int(data.get("retries") or 0),
        model=str(data.get("model") or QWEN_TTS_MODEL_ID),
        route=route,
    )


async def render_voice(
    *,
    text: str,
    language: str,
    ref_audio_bytes: bytes,
    ref_ext: str = "wav",
    speed: float = 1.0,
    seed: int = 42,
    auto_qa_retries: int = 3,
    temperature: float = 0.72,
) -> VoiceRenderResult:
    """Synthesize speech via local GPU sidecar or production Rookie API fallback."""
    clean_ext = ref_ext.lower().lstrip(".")
    if clean_ext not in {"wav", "mp3", "m4a", "webm", "ogg", "flac"}:
        clean_ext = "wav"
    body: dict[str, Any] = {
        "text": text,
        "language": language,
        "ref_audio_b64": base64.b64encode(ref_audio_bytes).decode("ascii"),
        "ref_ext": clean_ext,
        "speed": float(speed),
        "seed": int(seed),
        "auto_qa_retries": int(auto_qa_retries),
        "temperature": float(temperature),
        "audio_format": "mp3",
    }

    if await is_local_voice_gen_healthy():
        logger.info("voice_gen_dispatch", route="local_gpu", language=language, chars=len(text))
        data = await synthesize_voice_local_only(body)
        return _parse_render_payload(data, route="local_gpu")

    if prod_voice_fallback_configured():
        prod_url = _normalized_url(settings.rookie_prod_music_url)
        api_key = settings.rookie_prod_api_key.strip()
        logger.info("voice_gen_dispatch", route="prod_api", target=prod_url, language=language, chars=len(text))
        timeout = httpx.Timeout(settings.voice_gen_timeout_seconds, connect=10.0)
        try:
            async with httpx.AsyncClient(timeout=timeout) as client:
                resp = await client.post(
                    f"{prod_url}/api/v1/voices/render",
                    headers={"Authorization": f"Bearer {api_key}"},
                    json=body,
                )
                if resp.status_code >= 400:
                    raise VoiceGenError(
                        f"Production /api/v1/voices/render failed (HTTP {resp.status_code}): {resp.text[:300]}"
                    )
                return _parse_render_payload(resp.json(), route="prod_api")
        except VoiceGenError:
            raise
        except Exception as exc:
            raise VoiceGenError(f"Production voice fallback request failed: {exc}") from exc

    raise VoiceGenUnavailableError(
        "Neither VOICE_GEN_LOCAL_URL nor ROOKIE_PROD_API_KEY fallback is available."
    )


def _find_ffmpeg() -> str | None:
    for candidate in (
        shutil.which("ffmpeg"),
        "/Users/sylas/repurposer/scratch/ffmpeg-static/ffmpeg",
        "/usr/bin/ffmpeg",
        "/usr/local/bin/ffmpeg",
    ):
        if candidate and Path(candidate).exists():
            return candidate
    return None


def preprocess_cloned_voice_sample(raw_bytes: bytes, input_ext: str = "webm") -> tuple[bytes, bytes, float]:
    """Validate and clean a live mic recording or uploaded audio sample.

    Produces ``(clean_24k_mono_wav_bytes, preview_128k_mp3_bytes, duration_seconds)``.
    Uses ffmpeg when available, with a PyAV fallback so it works in minimal API containers.
    """
    if not raw_bytes or len(raw_bytes) < 512:
        raise ValueError("Audio recording is empty; please record at least 3 seconds of speech.")
    ext = (input_ext or "webm").lower().lstrip(".")
    if ext not in {"webm", "wav", "mp3", "m4a", "ogg", "flac", "mp4", "aac"}:
        ext = "webm"

    ffmpeg_bin = _find_ffmpeg()
    with tempfile.TemporaryDirectory(prefix="rookie-vsample-") as td:
        td_p = Path(td)
        src = td_p / f"in.{ext}"
        wav_out = td_p / "clean.wav"
        mp3_out = td_p / "preview.mp3"
        src.write_bytes(raw_bytes)

        if ffmpeg_bin:
            subprocess.run(
                [
                    ffmpeg_bin, "-y", "-i", str(src),
                    "-t", "25",
                    "-ar", "24000", "-ac", "1",
                    "-af", "highpass=f=75,loudnorm=I=-18:TP=-1.5:LRA=11",
                    "-c:a", "pcm_s16le",
                    str(wav_out),
                ],
                check=True,
                stdout=subprocess.DEVNULL,
                stderr=subprocess.DEVNULL,
            )
            subprocess.run(
                [
                    ffmpeg_bin, "-y", "-i", str(wav_out),
                    "-ar", "32000", "-ac", "1", "-b:a", "128k",
                    str(mp3_out),
                ],
                check=True,
                stdout=subprocess.DEVNULL,
                stderr=subprocess.DEVNULL,
            )
            clean_wav = wav_out.read_bytes()
            preview_mp3 = mp3_out.read_bytes()
            # Measure exact duration & RMS from PCM16 WAV (skip 44-byte header)
            import numpy as np
            import wave

            with wave.open(str(wav_out), "rb") as wf:
                sr = wf.getframerate()
                frames = wf.readframes(wf.getnframes())
            pcm = np.frombuffer(frames, dtype=np.int16).astype(np.float32) / 32768.0
            dur = len(pcm) / float(sr) if sr else 0.0
            rms = float(np.sqrt(np.mean(np.square(pcm)) + 1e-12))
            rms_db = 20.0 * math.log10(max(rms, 1e-7))
        else:
            # PyAV pure-Python fallback (bundled inside apps/api venv)
            import av
            import numpy as np
            import wave

            samples_list: list[np.ndarray] = []
            with av.open(str(src)) as container:
                astream = next((s for s in container.streams if s.type == "audio"), None)
                if astream is None:
                    raise ValueError("Uploaded file contains no audio track.")
                resampler = av.AudioResampler(format="s16", layout="mono", rate=24000)
                for frame in container.decode(astream):
                    res = resampler.resample(frame)
                    for rf in (res if isinstance(res, list) else ([res] if res else [])):
                        arr = rf.to_ndarray().reshape(-1)
                        samples_list.append(arr)
            if not samples_list:
                raise ValueError("Could not decode any audio samples from the recording.")
            pcm_i16 = np.concatenate(samples_list)[: 24000 * 25]
            pcm = pcm_i16.astype(np.float32) / 32768.0
            dur = len(pcm) / 24000.0
            rms = float(np.sqrt(np.mean(np.square(pcm)) + 1e-12))
            rms_db = 20.0 * math.log10(max(rms, 1e-7))
            # Gentle peak normalize to -3 dBFS
            peak = float(np.max(np.abs(pcm))) if len(pcm) else 0.0
            if peak > 1e-4:
                gain = min(4.0, 0.70 / peak)
                pcm_i16 = np.clip(pcm * gain * 32767.0, -32768, 32767).astype(np.int16)
            with wave.open(str(wav_out), "wb") as wf:
                wf.setnchannels(1)
                wf.setsampwidth(2)
                wf.setframerate(24000)
                wf.writeframes(pcm_i16.tobytes())
            clean_wav = wav_out.read_bytes()
            preview_mp3 = clean_wav

        if dur < 2.5:
            raise ValueError(f"Recording is too short ({dur:.1f}s); please record at least 3–15 seconds.")
        if rms_db < -48.0:
            raise ValueError("Recording is nearly silent; please check your microphone input.")
        return clean_wav, preview_mp3, round(dur, 2)


def serialize_inline_cues(cues: list[dict[str, Any]]) -> str:
    return "inline_cues:" + json.dumps(cues, ensure_ascii=False, separators=(",", ":"))
