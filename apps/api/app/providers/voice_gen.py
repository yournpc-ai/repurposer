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


def _split_long_voice_text(text: str, *, max_chars: int = 175) -> list[tuple[str, float]]:
    """Split a long narration script at `<#pause#>` tags or sentence boundaries for 524-safe chunked fallback."""
    import re

    pause_re = re.compile(r"<#\s*(\d+(?:\.\d+)?)\s*#>")
    sentence_re = re.compile(r"[。！？!?；;\n]+|(?<![0-9])\.(?=\s|$)")

    segments: list[tuple[str, float]] = []
    pos = 0
    for m in pause_re.finditer(text or ""):
        seg = " ".join(text[pos : m.start()].split())
        pause_s = max(0.05, min(5.0, float(m.group(1))))
        if seg:
            segments.append((seg, pause_s))
        elif segments:
            prev_text, prev_p = segments[-1]
            segments[-1] = (prev_text, min(5.0, prev_p + pause_s))
        pos = m.end()
    tail = " ".join((text or "")[pos:].split())
    if tail:
        segments.append((tail, 0.0))

    raw_sentences: list[tuple[str, float]] = []
    for seg_text, seg_pause in segments:
        s_pos = 0
        parts: list[str] = []
        for m in sentence_re.finditer(seg_text):
            piece = seg_text[s_pos : m.end()].strip()
            if piece:
                parts.append(piece)
            s_pos = m.end()
        rem = seg_text[s_pos:].strip()
        if rem:
            parts.append(rem)
        for idx, p in enumerate(parts):
            raw_sentences.append((p, seg_pause if idx == len(parts) - 1 else 0.18))

    if not raw_sentences:
        return []

    grouped: list[tuple[str, float]] = []
    cur_parts: list[str] = []
    cur_len = 0
    cur_pause = 0.0
    for s_text, s_pause in raw_sentences:
        sep = f" <#{cur_pause:.2f}#> " if cur_parts and abs(cur_pause - 0.18) > 0.01 else (" " if cur_parts else "")
        if cur_parts and cur_len + len(sep) + len(s_text) > max_chars:
            grouped.append(("".join(cur_parts).strip(), cur_pause))
            cur_parts = [s_text]
            cur_len = len(s_text)
            cur_pause = s_pause
        else:
            if sep:
                cur_parts.append(sep)
                cur_len += len(sep)
            cur_parts.append(s_text)
            cur_len += len(s_text)
            cur_pause = s_pause
    if cur_parts:
        grouped.append(("".join(cur_parts).strip(), 0.0))
    return grouped


def _stitch_voice_chunks(chunks: list[tuple[VoiceRenderResult, float]]) -> VoiceRenderResult:
    """Decode & concatenate chunk audio bytes with exact inter-chunk silences and shifted cue/word timestamps."""
    import io
    import av
    import numpy as np

    pcm_parts: list[np.ndarray] = []
    sample_rate = 32000
    all_cues: list[dict[str, Any]] = []
    all_words: list[dict[str, Any]] = []
    cursor_ms = 0.0
    char_cursor = 0
    total_retries = 0

    for idx, (res, trailing_pause_s) in enumerate(chunks):
        samples_list: list[np.ndarray] = []
        with av.open(io.BytesIO(res.audio_bytes)) as container:
            astream = next(s for s in container.streams if s.type == "audio")
            resampler = av.AudioResampler(format="flt", layout="mono", rate=sample_rate)
            for frame in container.decode(astream):
                out = resampler.resample(frame)
                for rf in (out if isinstance(out, list) else ([out] if out else [])):
                    samples_list.append(rf.to_ndarray().reshape(-1))
        pcm = np.concatenate(samples_list).astype(np.float32) if samples_list else np.zeros(0, dtype=np.float32)
        dur_ms = (len(pcm) / float(sample_rate)) * 1000.0 if len(pcm) else (res.duration_seconds * 1000.0)
        pcm_parts.append(pcm)
        total_retries += res.retries

        for cue in res.cues:
            shifted_words = [
                {
                    **w,
                    "time_begin": round(float(w.get("time_begin", 0.0)) + cursor_ms, 1),
                    "time_end": round(float(w.get("time_end", 0.0)) + cursor_ms, 1),
                }
                for w in (cue.get("words") or [])
            ]
            cue_text = str(cue.get("text") or "")
            t_begin = char_cursor
            t_end = t_begin + len(cue_text)
            char_cursor = t_end + 1
            all_cues.append({
                **cue,
                "text_begin": t_begin,
                "text_end": t_end,
                "time_begin": round(float(cue.get("time_begin", 0.0)) + cursor_ms, 1),
                "time_end": round(float(cue.get("time_end", 0.0)) + cursor_ms, 1),
                "words": shifted_words,
            })
            all_words.extend(shifted_words)

        cursor_ms += dur_ms
        if trailing_pause_s > 0.0 and idx < len(chunks) - 1:
            pause_n = int(round(sample_rate * trailing_pause_s))
            if pause_n > 0:
                pcm_parts.append(np.zeros(pause_n, dtype=np.float32))
                cursor_ms += (pause_n / float(sample_rate)) * 1000.0

    full_pcm = np.concatenate(pcm_parts) if pcm_parts else np.zeros(int(sample_rate * 0.2), dtype=np.float32)
    out_buf = io.BytesIO()
    with av.open(out_buf, mode="w", format="mp3") as out_container:
        stream = out_container.add_stream("libmp3lame", rate=sample_rate)
        stream.bit_rate = 128_000
        stream.layout = "mono"
        pcm_i16 = np.clip(full_pcm * 32767.0, -32768, 32767).astype(np.int16)
        frame_size = 1152
        for pos in range(0, len(pcm_i16), frame_size):
            chunk_i16 = pcm_i16[pos : pos + frame_size]
            frame = av.AudioFrame.from_ndarray(chunk_i16.reshape(1, -1), format="s16", layout="mono")
            frame.sample_rate = sample_rate
            for pkt in stream.encode(frame):
                out_container.mux(pkt)
        for pkt in stream.encode(None):
            out_container.mux(pkt)

    return VoiceRenderResult(
        audio_bytes=out_buf.getvalue(),
        mime_type="audio/mpeg",
        duration_seconds=round(len(full_pcm) / float(sample_rate), 3),
        cues=all_cues,
        words=all_words,
        retries=total_retries,
        model=chunks[0][0].model,
        route=chunks[0][0].route,
    )


async def _post_prod_voice_render(
    *,
    prod_url: str,
    api_key: str,
    body: dict[str, Any],
    timeout: httpx.Timeout,
) -> tuple[int, dict[str, Any] | str]:
    """Call production `/api/v1/voices/render`, consuming NDJSON keepalive heartbeats or JSON."""
    headers = {
        "Authorization": f"Bearer {api_key}",
        "Accept": "application/x-ndjson, application/json",
    }
    async with httpx.AsyncClient(timeout=timeout) as client:
        if hasattr(client, "stream"):
            async with client.stream(
                "POST",
                f"{prod_url}/api/v1/voices/render",
                headers=headers,
                json=body,
            ) as resp:
                ctype = (resp.headers.get("content-type") or "").lower()
                if resp.status_code >= 400:
                    raw = (await resp.aread()).decode("utf-8", errors="replace")
                    return resp.status_code, raw[:300]
                if "application/x-ndjson" in ctype:
                    async for line in resp.aiter_lines():
                        stripped = line.strip()
                        if not stripped:
                            continue
                        msg = json.loads(stripped)
                        ev = msg.get("event")
                        if ev == "done" and isinstance(msg.get("data"), dict):
                            return 200, msg["data"]
                        if ev == "error":
                            return int(msg.get("status") or 502), str(msg.get("detail") or "Voice render failed")
                    return 502, "NDJSON stream ended without completion payload"
                raw = await resp.aread()
                return 200, json.loads(raw)
        resp = await client.post(
            f"{prod_url}/api/v1/voices/render",
            headers=headers,
            json=body,
        )
        if resp.status_code >= 400:
            return resp.status_code, resp.text[:300]
        return 200, resp.json()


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
        # Cap retries on long scripts going through prod gateway to keep tail latency fast.
        prod_body = {
            **body,
            "auto_qa_retries": min(int(auto_qa_retries), 2) if len(text) > 220 else int(auto_qa_retries),
        }
        logger.info("voice_gen_dispatch", route="prod_api", target=prod_url, language=language, chars=len(text))
        timeout = httpx.Timeout(max(settings.voice_gen_timeout_seconds, 180.0), connect=10.0)
        try:
            status_code, payload = await _post_prod_voice_render(
                prod_url=prod_url,
                api_key=api_key,
                body=prod_body,
                timeout=timeout,
            )
            if status_code == 200 and isinstance(payload, dict):
                return _parse_render_payload(payload, route="prod_api")
            # If upstream Cloudflare gateway timed out (524/504) against an older server without
            # NDJSON keepalive, transparently chunk long scripts by sentence and stitch cleanly.
            if status_code in (504, 524) and len(text) > 160:
                chunks = _split_long_voice_text(text, max_chars=175)
                if len(chunks) > 1:
                    logger.warning(
                        "voice_gen_prod_524_chunked_fallback",
                        status_code=status_code,
                        chars=len(text),
                        chunk_count=len(chunks),
                    )
                    rendered: list[tuple[VoiceRenderResult, float]] = []
                    for idx, (chunk_text, trailing_pause_s) in enumerate(chunks):
                        c_body = {
                            **prod_body,
                            "text": chunk_text,
                            "seed": int(seed) + idx * 37,
                            "auto_qa_retries": min(int(auto_qa_retries), 2),
                        }
                        c_code, c_payload = await _post_prod_voice_render(
                            prod_url=prod_url,
                            api_key=api_key,
                            body=c_body,
                            timeout=timeout,
                        )
                        if c_code != 200 or not isinstance(c_payload, dict):
                            raise VoiceGenError(
                                f"Production /api/v1/voices/render chunk {idx + 1}/{len(chunks)} failed (HTTP {c_code}): {c_payload}"
                            )
                        rendered.append((_parse_render_payload(c_payload, route="prod_api"), trailing_pause_s))
                    return _stitch_voice_chunks(rendered)
            raise VoiceGenError(
                f"Production /api/v1/voices/render failed (HTTP {status_code}): {payload}"
            )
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
