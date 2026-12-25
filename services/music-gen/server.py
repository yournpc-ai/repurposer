"""Rookie Music Generation & 4-Stem Separation GPU Microservice (RTX 4090).

Internal Docker service (default http://music-gen:8001, zero host port exposure).
Runs empirically verified zero-uncanny-valley pipelines on NVIDIA CUDA:
  - studio_auto:    ACE-Step 1.5 SFT (40-step CFG=7.0) + 1.7B LM pure text2music
  - harmony_cover:  ACE-Step 1.5 Turbo Cover (audio_cover_strength=0.40, cover_noise_strength=0.0)
  - separate:       torchaudio HDEMUCS_HIGH_MUSDB_PLUS (~0.35s / 30s on RTX 4090)

Weights persist in the named Docker volume mounted at /app/checkpoints
(with TORCH_HOME=/app/checkpoints/torch_hub for HDemucs).
"""

from __future__ import annotations

import asyncio
import base64
import gc
import io
import math
import os
import subprocess
import tempfile
import time
from pathlib import Path
from typing import Literal

import numpy as np
import soundfile as sf
import torch
import torchaudio
from fastapi import FastAPI, HTTPException
from pydantic import BaseModel, Field

os.environ.setdefault("TORCH_HOME", "/app/checkpoints/torch_hub")

PROJECT_ROOT = os.environ.get("ACESTEP_PROJECT_ROOT", "/app")
CHECKPOINTS_DIR = Path(os.environ.get("ACESTEP_CHECKPOINTS_DIR", "/app/checkpoints"))
DEFAULT_SFT_MODEL = os.environ.get("MUSIC_GEN_SFT_MODEL", "acestep-v15-sft")
DEFAULT_TURBO_MODEL = os.environ.get("MUSIC_GEN_TURBO_MODEL", "acestep-v15-turbo")
DEFAULT_LM_MODEL = os.environ.get("MUSIC_GEN_LM_MODEL", "acestep-5Hz-lm-1.7B")
JOB_TIMEOUT_SECONDS = float(os.environ.get("MUSIC_GEN_TIMEOUT_SECONDS", "90"))

app = FastAPI(title="Rookie Music-Gen Service", version="1.0.0")
_gpu_lock = asyncio.Semaphore(1)


class _EngineState:
    dit = None
    dit_name: str | None = None
    llm = None
    demucs = None
    demucs_sr: int = 44100


_state = _EngineState()


class GenerateRequest(BaseModel):
    prompt: str = Field(min_length=3, max_length=1500)
    bpm: int = Field(default=108, ge=40, le=200)
    keyscale: str = Field(default="", max_length=32)
    duration_seconds: float = Field(default=30.0, ge=5.0, le=120.0)
    mode: Literal["studio_auto", "harmony_cover"] = "studio_auto"
    seed: int = Field(default=-1)
    instrumental: bool = True
    lyrics: str = Field(default="[Instrumental]", max_length=2000)
    reference_audio_b64: str | None = None
    audio_cover_strength: float = Field(default=0.40, ge=0.15, le=0.65)
    separate_stems: bool = True
    audio_format: Literal["mp3", "wav", "flac"] = "mp3"
    stem_format: Literal["mp3", "wav", "flac"] = "mp3"


class SeparateRequest(BaseModel):
    audio_b64: str = Field(min_length=16)
    input_ext: Literal["wav", "mp3", "flac", "m4a", "ogg"] = "wav"
    stem_format: Literal["mp3", "wav", "flac"] = "mp3"


def _ensure_dit(config_path: str):
    if _state.dit is not None and _state.dit_name == config_path:
        return _state.dit
    if _state.dit is not None:
        _state.dit = None
        _state.dit_name = None
        gc.collect()
        if torch.cuda.is_available():
            torch.cuda.empty_cache()

    from acestep.handler import AceStepHandler
    from acestep.model_downloader import ensure_dit_model

    ensure_dit_model(config_path, checkpoints_dir=CHECKPOINTS_DIR)
    dit = AceStepHandler()
    msg, ok = dit.initialize_service(
        project_root=PROJECT_ROOT,
        config_path=config_path,
        device="auto",
        offload_to_cpu=False,
    )
    if not ok:
        raise RuntimeError(f"Failed to initialize ACE-Step DiT {config_path}: {msg}")
    _state.dit = dit
    _state.dit_name = config_path
    return dit


def _ensure_llm():
    if _state.llm is not None:
        return _state.llm
    from acestep.llm_inference import LLMHandler

    llm = LLMHandler()
    msg, ok = llm.initialize(
        checkpoint_dir=str(CHECKPOINTS_DIR),
        lm_model_path=DEFAULT_LM_MODEL,
        backend="pt",
        device="auto",
        offload_to_cpu=False,
    )
    if not ok:
        raise RuntimeError(f"Failed to initialize ACE-Step LM {DEFAULT_LM_MODEL}: {msg}")
    _state.llm = llm
    return llm


def _ensure_demucs():
    if _state.demucs is not None:
        return _state.demucs, _state.demucs_sr
    bundle = torchaudio.pipelines.HDEMUCS_HIGH_MUSDB_PLUS
    device = "cuda" if torch.cuda.is_available() else "cpu"
    model = bundle.get_model().to(device).eval()
    _state.demucs = model
    _state.demucs_sr = int(bundle.sample_rate)
    return model, _state.demucs_sr


def _encode_audio_bytes(pcm: np.ndarray, sr: int, fmt: str) -> tuple[bytes, str]:
    """Encode stereo float32 PCM (T, 2) to mp3/wav/flac bytes."""
    if fmt == "wav":
        buf = io.BytesIO()
        sf.write(buf, pcm.astype(np.float32), sr, format="WAV", subtype="PCM_16")
        return buf.getvalue(), "audio/wav"
    if fmt == "flac":
        buf = io.BytesIO()
        sf.write(buf, pcm.astype(np.float32), sr, format="FLAC", subtype="PCM_16")
        return buf.getvalue(), "audio/flac"
    with tempfile.TemporaryDirectory(prefix="rookie-enc-") as td:
        wav_p = Path(td) / "in.wav"
        mp3_p = Path(td) / "out.mp3"
        sf.write(str(wav_p), pcm.astype(np.float32), sr, subtype="PCM_16")
        subprocess.run(
            ["ffmpeg", "-y", "-i", str(wav_p), "-b:a", "256k", str(mp3_p)],
            check=True,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
        )
        return mp3_p.read_bytes(), "audio/mpeg"


def _decode_to_stereo_tensor(raw_bytes: bytes, input_ext: str) -> tuple[torch.Tensor, int]:
    """Decode wav/mp3/flac/m4a bytes cleanly into (2, T) float32 tensor + sample rate."""
    with tempfile.TemporaryDirectory(prefix="rookie-dec-") as td:
        src_p = Path(td) / f"in.{input_ext}"
        wav_p = Path(td) / "decoded.wav"
        src_p.write_bytes(raw_bytes)
        if input_ext == "wav":
            try:
                data, sr = sf.read(str(src_p), dtype="float32", always_2d=True)
                wf = torch.from_numpy(data.T.copy())
                return wf, int(sr)
            except Exception:
                pass
        subprocess.run(
            ["ffmpeg", "-y", "-i", str(src_p), "-ac", "2", "-ar", "44100", "-f", "wav", str(wav_p)],
            check=True,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
        )
        data, sr = sf.read(str(wav_p), dtype="float32", always_2d=True)
        wf = torch.from_numpy(data.T.copy())
        return wf, int(sr)


def _run_demucs_sync(raw_bytes: bytes, input_ext: str, stem_format: str) -> dict:
    t0 = time.time()
    model, target_sr = _ensure_demucs()
    waveform, sr = _decode_to_stereo_tensor(raw_bytes, input_ext)
    if waveform.shape[0] == 1:
        waveform = waveform.repeat(2, 1)
    elif waveform.shape[0] > 2:
        waveform = waveform[:2]
    if sr != target_sr:
        waveform = torchaudio.functional.resample(waveform, sr, target_sr)

    device = next(model.parameters()).device
    ref = waveform.mean(0)
    mean = ref.mean()
    std = ref.std() + 1e-8
    mix = ((waveform - mean) / std).to(device)

    seg_len = int(10.0 * target_sr)
    overlap = int(1.0 * target_sr)
    stride = seg_len - overlap
    total_len = mix.shape[-1]
    n_sources = len(model.sources)
    out = torch.zeros(n_sources, 2, total_len, device=device)
    weight = torch.zeros(1, 1, total_len, device=device)

    win = torch.ones(seg_len, device=device)
    fade = torch.linspace(0.0, 1.0, overlap, device=device)
    win[:overlap] = fade
    win[-overlap:] = fade.flip(0)

    with torch.no_grad():
        for start in range(0, total_len, stride):
            end = min(start + seg_len, total_len)
            chunk = mix[:, start:end]
            pad = seg_len - chunk.shape[-1]
            if pad > 0:
                chunk = torch.nn.functional.pad(chunk, (0, pad))
            est = model(chunk.unsqueeze(0))[0]
            valid = end - start
            w = win[:valid].clone()
            if start == 0:
                w[: min(overlap, valid)] = 1.0
            if end == total_len:
                w[max(0, valid - overlap) :] = 1.0
            out[:, :, start:end] += est[:, :, :valid] * w.view(1, 1, -1)
            weight[:, :, start:end] += w.view(1, 1, -1)

    out = (out / weight.clamp(min=1e-6)) * std + mean
    out_np = out.cpu().numpy().astype(np.float32)  # (S, 2, T)

    stems_b64: dict[str, str] = {}
    stem_rms_db: dict[str, float] = {}
    stem_mime = "audio/mpeg"
    for idx, name in enumerate(model.sources):
        pcm = out_np[idx].T  # (T, 2)
        rms = float(np.sqrt(np.mean(pcm.astype(np.float64) ** 2) + 1e-12))
        stem_rms_db[name] = round(20.0 * math.log10(rms), 1)
        encoded, stem_mime = _encode_audio_bytes(pcm, target_sr, stem_format)
        stems_b64[name] = base64.b64encode(encoded).decode("ascii")

    return {
        "stems": stems_b64,
        "stem_mime_type": stem_mime,
        "stem_format": stem_format,
        "stem_rms_db": stem_rms_db,
        "sample_rate": target_sr,
        "duration_seconds": round(total_len / target_sr, 3),
        "elapsed_seconds": round(time.time() - t0, 2),
    }


def _run_generate_sync(req: GenerateRequest) -> dict:
    from acestep.inference import GenerationConfig, GenerationParams, generate_music

    t0 = time.time()
    seed = req.seed if req.seed >= 0 else int(time.time() * 1000) % 2_000_000_000
    lyrics = "[Instrumental]" if req.instrumental else (req.lyrics or "[Instrumental]")

    with tempfile.TemporaryDirectory(prefix="rookie-gen-") as td:
        td_path = Path(td)
        if req.mode == "harmony_cover":
            if not req.reference_audio_b64:
                raise ValueError("harmony_cover mode requires reference_audio_b64.")
            ref_wav = td_path / "reference.wav"
            ref_wav.write_bytes(base64.b64decode(req.reference_audio_b64))
            dit = _ensure_dit(DEFAULT_TURBO_MODEL)
            llm = None
            params = GenerationParams(
                task_type="cover",
                thinking=False,
                src_audio=str(ref_wav),
                audio_cover_strength=req.audio_cover_strength,
                cover_noise_strength=0.0,  # Zero latent blend -> zero uncanny valley
                caption=req.prompt,
                lyrics=lyrics,
                instrumental=req.instrumental,
                bpm=req.bpm,
                keyscale=req.keyscale,
                timesignature="4",
                duration=req.duration_seconds,
                inference_steps=8,
                shift=3.0,
                seed=seed,
            )
            model_used = "ace-step-1.5-turbo-cover"
        else:
            dit = _ensure_dit(DEFAULT_SFT_MODEL)
            llm = _ensure_llm()
            params = GenerationParams(
                task_type="text2music",
                thinking=True,
                caption=req.prompt,
                lyrics=lyrics,
                instrumental=req.instrumental,
                bpm=req.bpm,
                keyscale=req.keyscale,
                timesignature="4",
                duration=req.duration_seconds,
                inference_steps=40,
                guidance_scale=7.0,
                shift=3.0,
                seed=seed,
            )
            model_used = "ace-step-1.5-sft"

        cfg = GenerationConfig(
            batch_size=1,
            use_random_seed=False,
            seeds=[seed],
            audio_format="wav",
        )
        res = generate_music(dit, llm, params=params, config=cfg, save_dir=str(td_path / "raw"))
        if not res.success or not res.audios:
            raise RuntimeError(f"ACE-Step generation failed: {res.status_message}")

        raw_wav_path = Path(res.audios[0]["path"])
        raw_wav_bytes = raw_wav_path.read_bytes()
        pcm, sr = sf.read(str(raw_wav_path), dtype="float32", always_2d=True)
        master_bytes, master_mime = _encode_audio_bytes(pcm, int(sr), req.audio_format)
        gen_elapsed = round(time.time() - t0, 2)

        payload: dict = {
            "model": "ace-step-1.5",
            "engine_variant": model_used,
            "seed": seed,
            "bpm": req.bpm,
            "keyscale": req.keyscale,
            "duration_seconds": round(len(pcm) / max(int(sr), 1), 3),
            "sample_rate": int(sr),
            "audio_format": req.audio_format,
            "mime_type": master_mime,
            "audio_b64": base64.b64encode(master_bytes).decode("ascii"),
            "gen_elapsed_seconds": gen_elapsed,
        }
        if req.separate_stems:
            sep = _run_demucs_sync(raw_wav_bytes, "wav", req.stem_format)
            payload.update(
                stems=sep["stems"],
                stem_format=sep["stem_format"],
                stem_mime_type=sep["stem_mime_type"],
                stem_rms_db=sep["stem_rms_db"],
                sep_elapsed_seconds=sep["elapsed_seconds"],
            )
        payload["total_elapsed_seconds"] = round(time.time() - t0, 2)
        return payload


@app.get("/health")
async def health():
    cuda_ok = torch.cuda.is_available()
    return {
        "status": "ok",
        "cuda": cuda_ok,
        "gpu": torch.cuda.get_device_name(0) if cuda_ok else "cpu",
        "models": ["ace-step-1.5"],
        "stems": True,
        "loaded_dit": _state.dit_name,
        "loaded_lm": _state.llm is not None,
        "loaded_demucs": _state.demucs is not None,
    }


@app.post("/v1/generate")
async def generate_endpoint(req: GenerateRequest):
    async with _gpu_lock:
        try:
            return await asyncio.wait_for(
                asyncio.to_thread(_run_generate_sync, req),
                timeout=JOB_TIMEOUT_SECONDS,
            )
        except TimeoutError as exc:
            raise HTTPException(status_code=504, detail="Music generation timed out") from exc
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc
        except Exception as exc:
            raise HTTPException(status_code=500, detail=f"Music generation error: {exc}") from exc


@app.post("/v1/separate")
async def separate_endpoint(req: SeparateRequest):
    async with _gpu_lock:
        try:
            raw = base64.b64decode(req.audio_b64)
            return await asyncio.wait_for(
                asyncio.to_thread(_run_demucs_sync, raw, req.input_ext, req.stem_format),
                timeout=JOB_TIMEOUT_SECONDS,
            )
        except TimeoutError as exc:
            raise HTTPException(status_code=504, detail="Stem separation timed out") from exc
        except Exception as exc:
            raise HTTPException(status_code=500, detail=f"Stem separation error: {exc}") from exc
