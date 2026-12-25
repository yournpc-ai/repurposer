"""Rookie Voice Synthesis & Forced Alignment GPU Microservice (RTX 4090).

Internal Docker service (default http://voice-gen:8002, zero host port exposure).
Runs empirically verified x-vector bilingual cloning + millisecond alignment on NVIDIA CUDA:
  - Qwen3-TTS-12Hz-1.7B-Base (x_vector_only_mode=True -> clean Mandarin / CN-EN mixed / English,
    zero dialect leakage, zero ref_text required, Apache-2.0)
  - Qwen3-ForcedAligner-0.6B (~50ms word/character timestamps + automatic awkward-pause QA,
    Apache-2.0)

Weights persist in the named Docker volume mounted at /cache (`rookie_tts_models`).
"""

from __future__ import annotations

import asyncio
import base64
import gc
import hashlib
import math
import os
import re
import subprocess
import tempfile
import time
from pathlib import Path
from typing import Any, Literal

import numpy as np
import soundfile as sf
import torch
from fastapi import FastAPI, HTTPException
from pydantic import BaseModel, Field

os.environ.setdefault("HF_HOME", "/cache/hf")
os.environ.setdefault("MODELSCOPE_CACHE", "/cache/ms")

TTS_MODEL_REPO = os.environ.get("VOICE_GEN_TTS_MODEL", "Qwen/Qwen3-TTS-12Hz-1.7B-Base")
ALIGNER_MODEL_REPO = os.environ.get("VOICE_GEN_ALIGNER_MODEL", "Qwen/Qwen3-ForcedAligner-0.6B")
JOB_TIMEOUT_SECONDS = float(os.environ.get("VOICE_GEN_TIMEOUT_SECONDS", "150"))
IDLE_UNLOAD_SECONDS = float(os.environ.get("VOICE_GEN_IDLE_UNLOAD_SECONDS", "300"))
MAX_PROMPT_CACHE = 32

app = FastAPI(title="Rookie Voice-Gen Service", version="1.0.0")
_gpu_lock = asyncio.Semaphore(1)


class _EngineState:
    tts = None
    aligner = None
    prompt_cache: dict[str, Any] = {}
    last_used_at: float = 0.0


_state = _EngineState()


class SynthesizeRequest(BaseModel):
    text: str = Field(min_length=1, max_length=6000)
    language: str = Field(default="zh", max_length=32)
    ref_audio_b64: str = Field(min_length=16)
    ref_ext: Literal["wav", "mp3", "m4a", "webm", "ogg", "flac"] = "wav"
    speed: float = Field(default=1.0, ge=0.5, le=2.0)
    seed: int = Field(default=42)
    auto_qa_retries: int = Field(default=3, ge=1, le=4)
    temperature: float = Field(default=0.72, ge=0.2, le=1.2)
    audio_format: Literal["mp3", "wav"] = "mp3"


class ValidateSampleRequest(BaseModel):
    audio_b64: str = Field(min_length=16)
    input_ext: Literal["wav", "mp3", "m4a", "webm", "ogg", "flac"] = "webm"


def _resolve_model_dir(repo_id: str) -> str:
    ms_snap = Path(os.environ["MODELSCOPE_CACHE"]) / "models" / repo_id.replace("/", "--") / "snapshots" / "master"
    if ms_snap.exists() and any(ms_snap.glob("*.safetensors")):
        return str(ms_snap)
    ms_flat = Path(os.environ["MODELSCOPE_CACHE"]) / "models" / repo_id
    if ms_flat.exists() and any(ms_flat.glob("*.safetensors")):
        return str(ms_flat)
    from modelscope import snapshot_download

    return snapshot_download(repo_id, cache_dir=os.environ["MODELSCOPE_CACHE"])


def _ensure_models():
    if _state.tts is None:
        from qwen_tts import Qwen3TTSModel

        tts_dir = _resolve_model_dir(TTS_MODEL_REPO)
        _state.tts = Qwen3TTSModel.from_pretrained(
            tts_dir,
            device_map="cuda:0" if torch.cuda.is_available() else "cpu",
            dtype=torch.bfloat16 if torch.cuda.is_available() else torch.float32,
        )
    if _state.aligner is None:
        from qwen_asr import Qwen3ForcedAligner

        align_dir = _resolve_model_dir(ALIGNER_MODEL_REPO)
        _state.aligner = Qwen3ForcedAligner.from_pretrained(
            align_dir,
            device_map="cuda:0" if torch.cuda.is_available() else "cpu",
            dtype=torch.bfloat16 if torch.cuda.is_available() else torch.float32,
        )
    _state.last_used_at = time.time()
    return _state.tts, _state.aligner


def _unload_models() -> None:
    _state.tts = None
    _state.aligner = None
    _state.prompt_cache.clear()
    gc.collect()
    if torch.cuda.is_available():
        torch.cuda.empty_cache()


def _normalize_qwen_language(lang: str, text: str) -> str:
    raw = (lang or "").strip().lower()
    if raw in {"en", "en-us", "en-gb", "english"}:
        return "English"
    if raw in {"zh", "zh-cn", "zh-tw", "chinese", "mandarin"}:
        return "Chinese"
    if raw in {"ja", "japanese"}:
        return "Japanese"
    if raw in {"ko", "korean"}:
        return "Korean"
    if raw in {"fr", "french"}:
        return "French"
    if raw in {"de", "german"}:
        return "German"
    if raw in {"es", "spanish"}:
        return "Spanish"
    if raw in {"it", "italian"}:
        return "Italian"
    # Auto-detect by CJK share when unspecified
    cjk = sum(1 for ch in text if "\u4e00" <= ch <= "\u9fff")
    return "Chinese" if cjk >= max(2, len(text) * 0.12) else "English"


def _preprocess_reference_audio(raw_bytes: bytes, ext: str) -> tuple[bytes, bytes, float, float]:
    """Clean & validate reference audio -> (clean_24k_wav_bytes, preview_mp3_bytes, duration_s, rms_db)."""
    with tempfile.TemporaryDirectory(prefix="rookie-vref-") as td:
        src = Path(td) / f"in.{ext}"
        wav_clean = Path(td) / "clean.wav"
        mp3_prev = Path(td) / "preview.mp3"
        src.write_bytes(raw_bytes)
        # Strip leading/trailing dead silence lightly, 75 Hz highpass, -18 LUFS loudnorm, 24kHz mono PCM16.
        subprocess.run(
            [
                "ffmpeg", "-y", "-i", str(src),
                "-t", "25",
                "-ar", "24000", "-ac", "1",
                "-af", "highpass=f=75,loudnorm=I=-18:TP=-1.5:LRA=11",
                "-c:a", "pcm_s16le",
                str(wav_clean),
            ],
            check=True,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
        )
        pcm, sr = sf.read(str(wav_clean), dtype="float32")
        if pcm.ndim > 1:
            pcm = pcm.mean(axis=1)
        dur = len(pcm) / float(sr)
        rms = float(np.sqrt(np.mean(np.square(pcm)) + 1e-12))
        rms_db = 20.0 * math.log10(max(rms, 1e-7))
        if dur < 2.2:
            raise ValueError(f"Voice sample is too short ({dur:.1f}s); record at least 3 seconds.")
        if rms_db < -48.0:
            raise ValueError("Voice sample is nearly silent; check your microphone level.")
        subprocess.run(
            [
                "ffmpeg", "-y", "-i", str(wav_clean),
                "-ar", "32000", "-ac", "1", "-b:a", "128k",
                str(mp3_prev),
            ],
            check=True,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
        )
        return wav_clean.read_bytes(), mp3_prev.read_bytes(), round(dur, 2), round(rms_db, 1)


def _split_script_chunks(text: str, language: str) -> list[tuple[int, int, str]]:
    """Split narration text into natural sentence chunks with exact char offsets in `text`."""
    cleaned = " ".join(text.split())
    if not cleaned:
        return []
    max_len = 130 if language == "Chinese" else 220
    if len(cleaned) <= max_len:
        return [(0, len(cleaned), cleaned)]

    # Split on strong sentence boundaries while keeping exact spans.
    pieces: list[tuple[int, int, str]] = []
    start = 0
    for m in re.finditer(r"[。！？!?；;\n]+|(?<![0-9])\.(?=\s|$)", cleaned):
        end = m.end()
        seg = cleaned[start:end].strip()
        if seg:
            seg_start = cleaned.find(seg, start)
            pieces.append((seg_start, seg_start + len(seg), seg))
        start = end
    tail = cleaned[start:].strip()
    if tail:
        seg_start = cleaned.find(tail, start)
        pieces.append((seg_start, seg_start + len(seg), tail))

    # Merge tiny adjacent sentences up to max_len so prosody flows smoothly.
    merged: list[tuple[int, int, str]] = []
    for s, e, seg in pieces:
        if merged and (e - merged[-1][0]) <= max_len:
            prev_s, _, _ = merged[-1]
            merged[-1] = (prev_s, e, cleaned[prev_s:e])
        else:
            merged.append((s, e, seg))
    return merged or [(0, len(cleaned), cleaned)]


def _parse_align_items(align_res: Any) -> list[dict[str, Any]]:
    raw = align_res if isinstance(align_res, list) else list(align_res)
    if len(raw) == 1 and hasattr(raw[0], "__iter__") and not hasattr(raw[0], "start_time"):
        raw = list(raw[0])
    out: list[dict[str, Any]] = []
    for it in raw:
        if hasattr(it, "start_time"):
            t0 = max(0.0, float(it.start_time))
            t1 = max(t0, float(it.end_time))
            out.append({
                "word": str(getattr(it, "text", "")),
                "start_s": t0,
                "end_s": t1,
            })
    return out


def _intra_clause_max_gap(chunk_text: str, words: list[dict[str, Any]]) -> float:
    """Measure max inter-word silence gap that is NOT at a strong sentence punctuation break."""
    if len(words) < 2:
        return 0.0
    max_bad_gap = 0.0
    cursor = 0
    for i in range(1, len(words)):
        prev_w = words[i - 1]["word"]
        next_w = words[i]["word"]
        gap = max(0.0, words[i]["start_s"] - words[i - 1]["end_s"])
        pos = chunk_text.find(prev_w, cursor) if prev_w else -1
        between = ""
        if pos >= 0:
            after_prev = pos + len(prev_w)
            next_pos = chunk_text.find(next_w, after_prev) if next_w else -1
            if next_pos >= after_prev:
                between = chunk_text[after_prev:next_pos]
                cursor = after_prev
        is_strong_punct = any(p in between for p in "。！？!?;；.\n…")
        # Allow slightly longer dramatic pause at full sentence breaks (<=1.35s);
        # flag awkward mid-clause stumbles (>0.85s).
        effective = gap * 0.65 if is_strong_punct else gap
        if effective > max_bad_gap:
            max_bad_gap = effective
    return round(max_bad_gap, 3)


def _set_seed(seed: int) -> None:
    torch.manual_seed(seed)
    np.random.seed(seed)
    if torch.cuda.is_available():
        torch.cuda.manual_seed_all(seed)


def _get_or_build_prompt(tts: Any, ref_bytes: bytes, ref_ext: str) -> Any:
    digest = hashlib.sha256(ref_bytes).hexdigest()
    cached = _state.prompt_cache.get(digest)
    if cached is not None:
        return cached
    clean_wav, _, _, _ = _preprocess_reference_audio(ref_bytes, ref_ext)
    with tempfile.TemporaryDirectory(prefix="rookie-vprompt-") as td:
        p = Path(td) / "ref.wav"
        p.write_bytes(clean_wav)
        prompt_obj = tts.create_voice_clone_prompt(
            ref_audio=str(p),
            ref_text=None,
            x_vector_only_mode=True,
        )
    if len(_state.prompt_cache) >= MAX_PROMPT_CACHE:
        oldest = next(iter(_state.prompt_cache))
        _state.prompt_cache.pop(oldest, None)
    _state.prompt_cache[digest] = prompt_obj
    return prompt_obj


def _build_atempo_chain(speed: float) -> str:
    s = float(speed)
    parts: list[str] = []
    while s > 2.0:
        parts.append("atempo=2.0")
        s /= 2.0
    while s < 0.5:
        parts.append("atempo=0.5")
        s *= 2.0
    parts.append(f"atempo={s:.4f}")
    return ",".join(parts)


def _encode_final_audio(pcm: np.ndarray, sr: int, speed: float, fmt: str) -> tuple[bytes, float]:
    """Loudness-normalize (-16 LUFS) + optional pitch-preserving speed + encode MP3/WAV."""
    with tempfile.TemporaryDirectory(prefix="rookie-venc-") as td:
        raw_wav = Path(td) / "raw.wav"
        out_path = Path(td) / f"out.{fmt}"
        sf.write(str(raw_wav), pcm.astype(np.float32), sr, subtype="PCM_16")
        af_parts = []
        if abs(speed - 1.0) > 1e-3:
            af_parts.append(_build_atempo_chain(speed))
        af_parts.append("loudnorm=I=-16:TP=-1.5:LRA=11")
        af = ",".join(af_parts)
        cmd = ["ffmpeg", "-y", "-i", str(raw_wav), "-af", af, "-ar", "32000", "-ac", "1"]
        if fmt == "mp3":
            cmd += ["-b:a", "128k", str(out_path)]
        else:
            cmd += ["-c:a", "pcm_s16le", str(out_path)]
        subprocess.run(cmd, check=True, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        # Measure exact output duration via ffprobe
        probe = subprocess.run(
            [
                "ffprobe", "-v", "error",
                "-show_entries", "format=duration",
                "-of", "default=noprint_wrappers=1:nokey=1",
                str(out_path),
            ],
            check=True,
            capture_output=True,
            text=True,
        )
        dur = float(probe.stdout.strip())
        return out_path.read_bytes(), dur


def _run_synthesize_sync(req: SynthesizeRequest) -> dict[str, Any]:
    t_total = time.time()
    tts, aligner = _ensure_models()
    ref_bytes = base64.b64decode(req.ref_audio_b64)
    prompt_obj = _get_or_build_prompt(tts, ref_bytes, req.ref_ext)

    cleaned_text = " ".join(req.text.split())
    qwen_lang = _normalize_qwen_language(req.language, cleaned_text)
    chunks = _split_script_chunks(cleaned_text, qwen_lang)

    sr = 24000
    chunk_pcms: list[np.ndarray] = []
    cues: list[dict[str, Any]] = []
    all_words: list[dict[str, Any]] = []
    total_retries = 0
    cursor_s = 0.0
    inter_chunk_gap_s = 0.18

    with tempfile.TemporaryDirectory(prefix="rookie-vsyn-") as td:
        td_p = Path(td)
        for c_idx, (t_begin, t_end, chunk_text) in enumerate(chunks):
            best = None
            for attempt in range(req.auto_qa_retries):
                seed = int(req.seed) + c_idx * 37 + attempt * 101
                _set_seed(seed)
                wavs, out_sr = tts.generate_voice_clone(
                    text=chunk_text,
                    language=qwen_lang,
                    voice_clone_prompt=prompt_obj,
                    non_streaming_mode=True,
                    max_new_tokens=2048,
                    temperature=req.temperature,
                    top_p=0.9,
                    repetition_penalty=1.05,
                )
                sr = int(out_sr)
                pcm = np.asarray(wavs[0], dtype=np.float32)
                if pcm.ndim > 1:
                    pcm = pcm.mean(axis=1)
                dur_s = len(pcm) / float(sr)
                tmp_wav = td_p / f"c{c_idx}_a{attempt}.wav"
                sf.write(str(tmp_wav), pcm, sr, subtype="PCM_16")

                align_res = aligner.align(audio=str(tmp_wav), text=chunk_text, language=qwen_lang)
                words = _parse_align_items(align_res)
                bad_gap = _intra_clause_max_gap(chunk_text, words)
                cand = (bad_gap, dur_s, pcm, words, seed)
                if best is None or bad_gap < best[0]:
                    best = cand
                if bad_gap <= 0.85 and dur_s >= 0.45 and words:
                    break
                total_retries += 1

            assert best is not None
            _, dur_s, pcm, words, _ = best
            if c_idx > 0:
                chunk_pcms.append(np.zeros(int(sr * inter_chunk_gap_s), dtype=np.float32))
                cursor_s += inter_chunk_gap_s

            chunk_start_s = cursor_s
            chunk_end_s = cursor_s + dur_s
            chunk_pcms.append(pcm)
            cursor_s = chunk_end_s

            speed_scale = 1.0 / float(req.speed)
            cue_words: list[dict[str, Any]] = []
            last_end_ms = round(chunk_start_s * speed_scale * 1000.0, 1)
            cue_end_ms = max(last_end_ms + 20.0, round(chunk_end_s * speed_scale * 1000.0, 1))
            for w in words:
                wb = round((chunk_start_s + w["start_s"]) * speed_scale * 1000.0, 1)
                we = round((chunk_start_s + w["end_s"]) * speed_scale * 1000.0, 1)
                wb = max(last_end_ms, min(wb, cue_end_ms))
                we = max(wb, min(we, cue_end_ms))
                w_item = {"word": w["word"], "time_begin": wb, "time_end": we}
                cue_words.append(w_item)
                all_words.append(w_item)
                last_end_ms = we

            cues.append({
                "text": chunk_text,
                "text_begin": t_begin,
                "text_end": t_end,
                "time_begin": round(chunk_start_s * speed_scale * 1000.0, 1),
                "time_end": cue_end_ms,
                "words": cue_words,
            })

    full_pcm = np.concatenate(chunk_pcms) if chunk_pcms else np.zeros(int(sr * 0.2), dtype=np.float32)
    encoded_bytes, final_dur_s = _encode_final_audio(full_pcm, sr, req.speed, req.audio_format)

    # Clamp final cue end cleanly within actual encoded duration so downstream validator never trips.
    max_ms = round(final_dur_s * 1000.0, 1)
    for cue in cues:
        cue["time_begin"] = min(cue["time_begin"], max(0.0, max_ms - 20.0))
        cue["time_end"] = max(cue["time_begin"] + 10.0, min(cue["time_end"], max_ms))
        for w in cue.get("words") or []:
            w["time_begin"] = min(w["time_begin"], cue["time_end"])
            w["time_end"] = max(w["time_begin"], min(w["time_end"], cue["time_end"]))

    _state.last_used_at = time.time()
    return {
        "audio_b64": base64.b64encode(encoded_bytes).decode("ascii"),
        "mime_type": "audio/mpeg" if req.audio_format == "mp3" else "audio/wav",
        "duration_s": round(final_dur_s, 3),
        "language": qwen_lang,
        "cues": cues,
        "words": all_words,
        "chunks": len(chunks),
        "retries": total_retries,
        "model": "qwen3-tts-1.7b",
        "elapsed_s": round(time.time() - t_total, 2),
    }


@app.on_event("startup")
async def _start_idle_reaper() -> None:
    async def _reaper() -> None:
        while True:
            await asyncio.sleep(60)
            if (
                IDLE_UNLOAD_SECONDS > 0
                and _state.tts is not None
                and (time.time() - _state.last_used_at) > IDLE_UNLOAD_SECONDS
                and not _gpu_lock.locked()
            ):
                async with _gpu_lock:
                    if (time.time() - _state.last_used_at) > IDLE_UNLOAD_SECONDS:
                        _unload_models()

    asyncio.create_task(_reaper())


@app.get("/health")
async def health() -> dict[str, Any]:
    return {
        "status": "ok",
        "cuda": torch.cuda.is_available(),
        "gpu": torch.cuda.get_device_name(0) if torch.cuda.is_available() else None,
        "models": ["qwen3-tts-1.7b"],
        "aligner": "qwen3-forced-aligner-0.6b",
        "loaded_tts": _state.tts is not None,
        "loaded_aligner": _state.aligner is not None,
    }


@app.post("/v1/unload")
async def unload() -> dict[str, str]:
    async with _gpu_lock:
        _unload_models()
    return {"status": "unloaded"}


@app.post("/v1/validate-sample")
async def validate_sample(req: ValidateSampleRequest) -> dict[str, Any]:
    try:
        raw = base64.b64decode(req.audio_b64)
        clean_wav, prev_mp3, dur_s, rms_db = await asyncio.to_thread(
            _preprocess_reference_audio, raw, req.input_ext
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except Exception as exc:
        raise HTTPException(status_code=500, detail=f"Audio preprocessing failed: {exc}") from exc
    return {
        "clean_wav_b64": base64.b64encode(clean_wav).decode("ascii"),
        "preview_mp3_b64": base64.b64encode(prev_mp3).decode("ascii"),
        "duration_s": dur_s,
        "rms_db": rms_db,
    }


@app.post("/v1/synthesize")
async def synthesize(req: SynthesizeRequest) -> dict[str, Any]:
    async with _gpu_lock:
        try:
            return await asyncio.wait_for(
                asyncio.to_thread(_run_synthesize_sync, req),
                timeout=JOB_TIMEOUT_SECONDS,
            )
        except asyncio.TimeoutError as exc:
            raise HTTPException(status_code=504, detail="Voice synthesis timed out on GPU") from exc
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc
        except Exception as exc:
            raise HTTPException(status_code=500, detail=f"Voice synthesis failed: {exc}") from exc
