"""MiniMax voice cloning + T2A speech synthesis (sync, for the dub endpoint).

Clone the persona's voice from an audio sample, then synthesize translated text
in that voice. Sync httpx (the dub endpoint awaits it off the request like
translate-captions). GDPR is set aside for the MVP per the product decision; a
future EU-local MiniMax deployment handles residency.
"""

import binascii
import math
import os
import tempfile
import unicodedata
import uuid
from dataclasses import dataclass
from pathlib import Path

import httpx
import structlog

from app.config import settings

logger = structlog.get_logger()

DEFAULT_TTS_MODEL = "speech-2.8-turbo"
QWEN_TTS_MODEL = "qwen3-tts-1.7b"
SUPPORTED_TTS_MODELS: tuple[str, ...] = ("speech-2.8-turbo", "speech-2.8-hd", QWEN_TTS_MODEL)
_TTS_MODEL = DEFAULT_TTS_MODEL
VOICE_EMOTIONS = frozenset({
    "happy",
    "sad",
    "angry",
    "fearful",
    "disgusted",
    "surprised",
    "calm",
    "fluent",
})


def tts_model(model: str | None = None) -> str:
    """Resolve the active MiniMax T2A model (context-bound or default turbo).

    Feeds the narration store's config-hash input so switching between
    ``speech-2.8-turbo`` and ``speech-2.8-hd`` never silently reuses a cached
    recording from a different model.
    """
    if model in SUPPORTED_TTS_MODELS:
        return model
    from app.providers.llm.base import current_media_models

    selected = (current_media_models() or {}).get("voice")
    if selected in SUPPORTED_TTS_MODELS:
        return selected
    return DEFAULT_TTS_MODEL


class VoiceError(Exception):
    """Voice provider failure (clone / T2A) — tools/ never imports the LLM
    client (N-29), so the voice wrapper speaks its own error; callers up the
    stack (dub procedure) map it onto their error contract."""

    def __init__(self, message: str, *, user_key: str = "voice_response") -> None:
        super().__init__(message)
        self.user_key = user_key

    @property
    def request_rejected(self) -> bool:
        return self.user_key in {"voice_input", "voice_quota", "voice_rate_limit", "voice_configuration"}


def _business_error(operation: str, response: dict) -> VoiceError:
    code = response.get("status_code")
    if code in {1002, 1039, 1041, 1045, 2045, 2046, 2047}:
        key = "voice_rate_limit"
    elif code in {1026, 1027, 1040, 1042, 1043, 1044, 1046, 2013, 20132, 2014, 2037, 2043}:
        key = "voice_input"
    else:
        key = {1001: "voice_network", 1004: "voice_configuration", 1008: "voice_quota",
               2022: "voice_configuration", 2042: "voice_configuration", 2049: "voice_configuration"}.get(code, "voice_response")
    return VoiceError(f"{operation} failed: {response.get('status_msg')} (code {code})", user_key=key)


def _transport_error(operation: str, exc: Exception) -> VoiceError:
    if isinstance(exc, httpx.RequestError):
        return VoiceError(operation, user_key="voice_network")
    if isinstance(exc, httpx.HTTPStatusError):
        status = exc.response.status_code
        key = {429: "voice_rate_limit", 402: "voice_quota", 401: "voice_configuration",
               403: "voice_configuration", 400: "voice_input"}.get(status, "voice_response")
        return VoiceError(f"{operation} (HTTP {status})", user_key=key)
    return VoiceError(f"{operation}: {type(exc).__name__}")


# Map our ISO codes to MiniMax `language_boost` names.
_LANG_BOOST = {
    "en": "English",
    "zh": "Chinese",
    "fr": "French",
    "de": "German",
    "es": "Spanish",
    "it": "Italian",
}


def _headers() -> dict[str, str]:
    return {"Authorization": f"Bearer {settings.minimax_generation_api_key}"}


def clone_voice(audio_path: Path) -> str | None:
    """Upload an audio sample and clone it; return a usable voice_id (or None)."""
    if not settings.minimax_generation_api_key:
        return None
    base = settings.minimax_base_gen_url
    # voice_id: >=8 chars, starts with a letter, alphanumeric.
    voice_id = "vc" + uuid.uuid4().hex[:14]
    try:
        with httpx.Client(timeout=180) as client:
            with audio_path.open("rb") as fh:
                up = client.post(
                    f"{base}/files/upload",
                    headers=_headers(),
                    data={"purpose": "voice_clone"},
                    files={"file": (audio_path.name, fh)},
                )
            up.raise_for_status()
            # MiniMax returns HTTP 200 with an error base_resp on business
            # failure — check it before touching the payload (landmine: a
            # failed upload answers {"file": null, "base_resp": {...}}).
            up_data = up.json()
            base_resp = up_data.get("base_resp") or {}
            if base_resp.get("status_code") != 0:
                raise _business_error("MiniMax file upload", base_resp)
            file_id = (up_data.get("file") or {}).get("file_id")
            if not file_id:
                raise VoiceError("File upload returned no file_id")
            cl = client.post(
                f"{base}/voice_clone",
                headers={**_headers(), "Content-Type": "application/json"},
                json={"file_id": file_id, "voice_id": voice_id},
            )
            cl.raise_for_status()
            cl_resp = cl.json().get("base_resp") or {}
            if cl_resp.get("status_code") != 0:
                raise _business_error("MiniMax voice clone", cl_resp)
        return voice_id
    except VoiceError:
        raise
    except Exception as e:  # noqa: BLE001
        logger.error("voice_clone_failed", error=str(e))
        raise _transport_error("Voice clone", e) from e


@dataclass(frozen=True)
class VoiceDesignResult:
    voice_id: str
    trial_audio: bytes
    trace_id: str | None


@dataclass(frozen=True)
class T2AResult:
    audio: bytes
    subtitle_file: str | None
    usage_characters: int
    trace_id: str | None


def design_voice(
    prompt: str,
    preview_text: str,
    *,
    voice_id: str | None = None,
    sample_rate: int = 32000,
    bitrate: int = 128000,
    fmt: str = "mp3",
) -> VoiceDesignResult:
    """Design a custom MiniMax voiceprint from a text description via ``/voice_design``."""
    if not settings.minimax_generation_api_key:
        raise VoiceError("MINIMAX_GENERATION_API_KEY not configured", user_key="voice_configuration")
    clean_prompt = (prompt or "").strip()
    clean_preview = (preview_text or "").strip()
    if not clean_prompt:
        raise VoiceError("Voice design prompt must not be empty", user_key="voice_input")
    if not clean_preview:
        raise VoiceError("Voice design preview_text must not be empty", user_key="voice_input")
    payload: dict = {
        "prompt": clean_prompt,
        "preview_text": clean_preview,
        "audio_setting": {
            "sample_rate": sample_rate,
            "bitrate": bitrate,
            "format": fmt,
            "channel": 1,
        },
    }
    if voice_id:
        payload["voice_id"] = voice_id
    try:
        with httpx.Client(timeout=180) as client:
            resp = client.post(
                f"{settings.minimax_base_gen_url}/voice_design",
                headers={**_headers(), "Content-Type": "application/json"},
                json=payload,
            )
            resp.raise_for_status()
            data = resp.json()
        base_resp = data.get("base_resp") or {}
        if base_resp.get("status_code") != 0:
            raise _business_error("MiniMax voice design", base_resp)
        inner = data.get("data") if isinstance(data.get("data"), dict) else {}
        returned_voice_id = data.get("voice_id") or inner.get("voice_id") or voice_id
        if not returned_voice_id or not isinstance(returned_voice_id, str):
            raise VoiceError("MiniMax voice design returned no voice_id")
        trial_hex = data.get("trial_audio") or inner.get("trial_audio")
        if not trial_hex or not isinstance(trial_hex, str):
            raise VoiceError("MiniMax voice design returned no trial_audio")
        try:
            trial_bytes = binascii.unhexlify(trial_hex)
        except (binascii.Error, ValueError) as exc:
            raise VoiceError(f"MiniMax voice design returned invalid trial_audio hex: {exc}") from exc
        if not trial_bytes:
            raise VoiceError("MiniMax voice design returned empty trial_audio")
        return VoiceDesignResult(
            voice_id=returned_voice_id,
            trial_audio=trial_bytes,
            trace_id=data.get("trace_id"),
        )
    except VoiceError:
        raise
    except Exception as e:  # noqa: BLE001
        logger.error("voice_design_failed", error=str(e))
        raise _transport_error("Voice design", e) from e


def is_voice_expired_error(exc: Exception) -> bool:
    """Return True when a VoiceError indicates a designed/cloned voice_id expired or is missing on MiniMax."""
    if not isinstance(exc, VoiceError):
        return False
    msg = str(exc).lower()
    if any(
        needle in msg
        for needle in (
            "voice not found",
            "voice_id not found",
            "voice does not exist",
            "voice_id does not exist",
            "voice expired",
            "voice_id expired",
            "invalid voice",
            "invalid voice_id",
            "timbre not found",
            "voice_id is invalid",
            "音色不存在",
            "音色已过期",
            "code 2054",
            "code 2055",
        )
    ):
        return True
    return ("voice" in msg or "timbre" in msg) and any(
        token in msg for token in ("not found", "expired", "deleted", "invalid", "not exist", "code 2013")
    )


def is_voice_design_unsupported_error(exc: Exception) -> bool:
    """Return True when MiniMax rejects ``/voice_design`` due to plan/model entitlement (e.g. code 2061)."""
    if not isinstance(exc, VoiceError):
        return False
    msg = str(exc).lower()
    return any(
        needle in msg
        for needle in (
            "code 2061",
            "token plan not support",
            "plan does not support",
            "not support model",
            "voice_design not supported",
        )
    )


def synthesize_preview_mp3(
    text: str,
    voice_id: str,
    language: str = "en",
) -> T2AResult:
    """Synthesize a clean speed-1.0 MP3 preview clip for a permanent library voice."""
    return _synthesize_t2a(text, voice_id, language, 1.0, subtitles=False)


def _synthesize_t2a(
    text: str,
    voice_id: str,
    language: str,
    speed: float,
    *,
    subtitles: bool,
    emotion: str | None = None,
) -> T2AResult:
    if not settings.minimax_generation_api_key:
        raise VoiceError("MINIMAX_GENERATION_API_KEY not configured", user_key="voice_configuration")
    if not 0.5 <= speed <= 2.0:
        raise VoiceError(f"T2A speed {speed} is outside the provider's 0.5–2.0 range", user_key="voice_input")
    voice_setting: dict = {"voice_id": voice_id, "speed": speed, "vol": 1, "pitch": 0}
    if emotion is not None:
        norm_emotion = emotion.strip().lower()
        if norm_emotion not in VOICE_EMOTIONS:
            raise VoiceError(f"T2A emotion {emotion!r} is not supported", user_key="voice_input")
        voice_setting["emotion"] = norm_emotion
    active_model = tts_model()
    if active_model == QWEN_TTS_MODEL:
        active_model = "speech-2.8-hd" if emotion is not None else DEFAULT_TTS_MODEL
    payload = {
        "model": active_model,
        "text": text,
        "stream": False,
        "language_boost": _LANG_BOOST.get(language, "auto"),
        "output_format": "hex",
        "voice_setting": voice_setting,
        "audio_setting": {
            "sample_rate": 32000,
            "bitrate": 128000,
            "format": "mp3",
            "channel": 1,
        },
        "subtitle_enable": subtitles,
    }
    if subtitles:
        payload["subtitle_type"] = "word"
    try:
        with httpx.Client(timeout=180) as client:
            resp = client.post(
                f"{settings.minimax_base_gen_url}/t2a_v2",
                headers={**_headers(), "Content-Type": "application/json"},
                json=payload,
            )
            resp.raise_for_status()
            data = resp.json()
        base_resp = data.get("base_resp") or {}
        if base_resp.get("status_code") != 0:
            raise _business_error("MiniMax T2A", base_resp)
        audio_hex = (data.get("data") or {}).get("audio")
        if not audio_hex:
            raise VoiceError(f"T2A returned no audio: {base_resp}")
        usage = (data.get("extra_info") or {}).get("usage_characters")
        if not isinstance(usage, int) or isinstance(usage, bool) or usage < 0:
            raise VoiceError("T2A returned no valid usage_characters")
        return T2AResult(
            audio=binascii.unhexlify(audio_hex),
            subtitle_file=(data.get("data") or {}).get("subtitle_file"),
            usage_characters=usage,
            trace_id=data.get("trace_id"),
        )
    except VoiceError:
        raise
    except Exception as e:  # noqa: BLE001
        logger.error("t2a_failed", error=str(e))
        raise _transport_error("T2A synthesis", e) from e


def synthesize(text: str, voice_id: str, language: str = "en", speed: float = 1.0) -> bytes:
    """Existing audio-only caller; one non-idempotent POST and no hidden retry."""
    return _synthesize_t2a(text[:9000], voice_id, language, speed, subtitles=False).audio


def synthesize_detailed(
    text: str,
    voice_id: str,
    language: str = "en",
    speed: float = 1.0,
    *,
    emotion: str | None = None,
) -> T2AResult:
    """One narrated synthesis with sentence-timing metadata, never truncated."""
    if not text or len(text) > 9000:
        raise VoiceError("T2A narration takes 1–9000 characters without truncation", user_key="voice_input")
    return _synthesize_t2a(text, voice_id, language, speed, subtitles=True, emotion=emotion)


def _parse_subtitle_cues(payload: object, *, source_text: str) -> list[dict]:
    from app.editing.caption_timing import strip_pause_tags

    entries = payload
    if isinstance(payload, dict):
        entries = payload.get("subtitles") or payload.get("results")
        if entries is None:
            data = payload.get("data")
            entries = data.get("subtitles") if isinstance(data, dict) else data
    if not isinstance(entries, list) or not entries:
        raise VoiceError(f"T2A subtitles missing for {source_text[:45]!r}", user_key="voice_alignment")
    clean_source = strip_pause_tags(source_text)
    # MiniMax offsets can refer to its normalized transcript. Match its spoken
    # characters, then slice the approved script at the corresponding boundaries.
    def spoken_chars(text: str):
        # Keep typographic and spoken English symbol forms on the same text axis.
        symbol_words = {"&": "and", "%": "percent"}
        for index, char in enumerate(text):
            for c in unicodedata.normalize("NFKD", char).casefold():
                if c.isspace() or unicodedata.category(c) == "Cf":
                    continue
                if unicodedata.category(c).startswith("P") and c not in {"%", "‰", "&"}:
                    # A minus sign or decimal point changes the spoken quantity.
                    next_digit = index + 1 < len(text) and text[index + 1].isdecimal()
                    if not (next_digit and (c == "-" or (c == "." and index and text[index-1].isdecimal()))):
                        continue
                for letter in symbol_words.get(c, "-" if c == "−" else c):
                    yield index, letter

    source_chars = list(spoken_chars(clean_source))
    source_positions = [i for i, _ in source_chars]
    normalized = "".join(c for _, c in source_chars)
    consumed = 0
    cues: list[dict] = []
    previous_time_end = 0.0
    for index, entry in enumerate(entries):
        def invalid(detail: str) -> VoiceError:
            return VoiceError(f"T2A subtitle #{index + 1}: {detail}", user_key="voice_alignment")

        if not isinstance(entry, dict):
            raise invalid("missing sentence data")
        start, finish = entry.get("time_begin"), entry.get("time_end")
        raw_text = strip_pause_tags(str(entry.get("text") or ""))
        if any(isinstance(v, bool) or not isinstance(v, (int, float)) or not math.isfinite(v)
               for v in (start, finish)) or not (previous_time_end <= start < finish):
            raise invalid(f"{raw_text[:40]!r}, invalid interval {start!r}–{finish!r} ms after {previous_time_end:g} ms")
        previous_time_end = float(finish)
        words = "".join(c for _, c in spoken_chars(raw_text))
        if not words:
            continue
        if not normalized.startswith(words, consumed):
            offset = next((i for i, (left, right) in enumerate(zip(normalized[consumed:], words))
                           if left != right), min(len(normalized) - consumed, len(words)))
            pos = source_positions[consumed + offset] if consumed + offset < len(source_positions) else len(clean_source)
            raise invalid(f"expected {clean_source[pos:pos+35]!r}, received {words[offset:offset+35]!r}")
        begin = source_positions[consumed] if consumed else 0
        consumed += len(words)
        end = source_positions[consumed] if consumed < len(source_positions) else len(clean_source)
        cue_text = clean_source[begin:end]
        raw_words = entry.get("timestamped_words")
        if raw_words is not None and not isinstance(raw_words, list):
            raise invalid(f"invalid word timeline for {cue_text[:35]!r}")
        parsed_words: list[dict] = []
        word_cursor = consumed - len(words)
        last_end = start
        last_token: str | None = None
        for raw_word in raw_words or []:
            if not isinstance(raw_word, dict):
                raise invalid(f"invalid word data for {cue_text[:35]!r}")
            token = "".join(c for _, c in spoken_chars(strip_pause_tags(str(raw_word.get("word") or ""))))
            literal = unicodedata.normalize("NFKC", str(raw_word.get("word") or "")).strip()
            if literal in {".", "-"} and normalized.startswith(literal, word_cursor, consumed):
                token = literal
            if not token:
                continue
            wb, we = raw_word.get("time_begin"), raw_word.get("time_end")
            if (any(isinstance(v, bool) or not isinstance(v, (int, float)) or not math.isfinite(v)
                    for v in (wb, we)) or not last_end <= wb <= we <= finish):
                raise invalid(f"{token!r}, invalid word interval {wb!r}–{we!r} ms within {start}–{finish} ms")
            if not normalized.startswith(token, word_cursor, consumed):
                # MiniMax T2A emits one timestamped_words entry per spoken syllable of
                # multi-syllable digit/symbol tokens (e.g. "2007年" -> five "2007年" entries,
                # or "$39.3B" repeated across syllables). Coalesce consecutive repeats into
                # the previous word's full acoustic span when the script does not repeat it.
                if parsed_words and last_token is not None and token == last_token:
                    parsed_words[-1]["time_end"] = we
                    last_end = we
                    continue
                raise invalid(f"word {token[:35]!r} differs near {clean_source[source_positions[word_cursor]:][:35]!r}"
                              if word_cursor < consumed else f"unexpected extra word {token[:35]!r}")
            word_start = source_positions[word_cursor] if parsed_words else begin
            word_cursor += len(token)
            word_end = source_positions[word_cursor] if word_cursor < consumed else end
            parsed_words.append({"word": clean_source[word_start:word_end], "time_begin": wb, "time_end": we})
            last_token = token
            last_end = we
        if raw_words and word_cursor != consumed:
            raise invalid(f"word timings omit {clean_source[source_positions[word_cursor]:end][:35]!r}")
        cue_entry: dict = {
            "text": cue_text,
            "text_begin": begin,
            "text_end": end,
            "time_begin": float(start),
            "time_end": float(finish),
        }
        if parsed_words:
            cue_entry["words"] = parsed_words
        cues.append(cue_entry)
    if not cues or consumed != len(normalized):
        missing = clean_source[source_positions[consumed]:] if consumed < len(source_positions) else clean_source
        raise VoiceError(f"T2A subtitles omit {missing[:45]!r}", user_key="voice_alignment")
    return cues


def fetch_subtitle_cues(subtitle_file: str, *, source_text: str) -> list[dict]:
    """Download and validate MiniMax sentence timing, or decode inline ForcedAligner cues."""
    if subtitle_file.startswith("inline_cues:"):
        import json as _json

        try:
            raw_cues = _json.loads(subtitle_file[len("inline_cues:") :])
        except Exception as exc:
            raise VoiceError(f"Invalid inline voice cues: {exc}", user_key="voice_alignment") from exc
        if not isinstance(raw_cues, list) or not raw_cues:
            raise VoiceError("Inline voice cues are empty", user_key="voice_alignment")
        return raw_cues
    if not subtitle_file.startswith("https://"):
        raise VoiceError("T2A subtitle file is not an HTTPS resource")
    try:
        with httpx.Client(timeout=60) as client:
            response = client.get(subtitle_file)
            response.raise_for_status()
            payload = response.json()
    except VoiceError:
        raise
    except Exception as e:  # noqa: BLE001
        raise _transport_error("T2A subtitle download", e) from e
    return _parse_subtitle_cues(payload, source_text=source_text)


def extract_audio(video_path: Path) -> Path | None:
    """Best-effort: extract a video's audio to a temp 16k mono wav via PyAV.

    Returns None on any failure (caller falls back to an audio voice sample).
    """
    try:
        import av  # faster-whisper dep; no system ffmpeg needed
    except ImportError:
        return None
    try:
        fd, tmp_name = tempfile.mkstemp(suffix=".wav")
        os.close(fd)  # close the handle so the file is deletable later
        out = Path(tmp_name)
        with av.open(str(video_path)) as inp:
            astream = next((s for s in inp.streams if s.type == "audio"), None)
            if astream is None:
                return None
            resampler = av.AudioResampler(format="s16", layout="mono", rate=16000)
            with av.open(str(out), "w") as outp:
                ostream = outp.add_stream("pcm_s16le", rate=16000, layout="mono")
                for frame in inp.decode(astream):
                    resampled = resampler.resample(frame)
                    frames = (
                        resampled
                        if isinstance(resampled, list)
                        else [resampled]
                        if resampled is not None
                        else []
                    )
                    for rf in frames:
                        for packet in ostream.encode(rf):
                            outp.mux(packet)
                for packet in ostream.encode(None):
                    outp.mux(packet)
        return out
    except Exception as e:  # noqa: BLE001
        logger.error("extract_audio_failed", path=str(video_path), error=str(e))
        return None
