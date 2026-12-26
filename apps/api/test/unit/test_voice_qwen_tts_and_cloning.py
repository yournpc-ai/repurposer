"""Unit tests for Qwen3-TTS 1.7B self-hosted voice synthesis, 2-credit billing, pause-tag parsing,
ForcedAligner READY alignment, stock-voice fallback, CancelledError hold release, privacy, and cloning.
"""

from __future__ import annotations

import ast
import asyncio
import importlib.util
import io
import math
import re
import struct
import wave
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import AsyncMock, patch
from uuid import uuid4

import pytest
from fastapi import HTTPException
from pydantic import ValidationError


def _make_tone_wav(duration_s: float = 4.0, sr: int = 24000, amp: float = 0.25) -> bytes:
    buf = io.BytesIO()
    n = int(duration_s * sr)
    samples = [
        int(max(-32767, min(32767, amp * 32767.0 * math.sin(2.0 * math.pi * 220.0 * i / sr))))
        for i in range(n)
    ]
    with wave.open(buf, "wb") as wf:
        wf.setnchannels(1)
        wf.setsampwidth(2)
        wf.setframerate(sr)
        wf.writeframes(struct.pack(f"<{n}h", *samples))
    return buf.getvalue()


def test_qwen_tts_pricing_is_exactly_2_credits_and_picker_registers_when_configured():
    from app.config import settings
    from app.platform.billing import credits_for_usd
    from app.providers import media_registry
    from app.providers.voice_gen import QWEN_TTS_MODEL_ID, QWEN_TTS_PRICE_USD

    assert credits_for_usd(QWEN_TTS_PRICE_USD, multiplier=1.5) == 2
    assert media_registry.price_media_units({"qwen_tts_pieces": 1.0}) == pytest.approx(QWEN_TTS_PRICE_USD)

    with (
        patch.object(settings, "voice_gen_local_url", ""),
        patch.object(settings, "rookie_prod_api_key", ""),
    ):
        assert media_registry.default_media_models()["voice"] == "speech-2.8-turbo"
        ids = [opt["id"] for opt in media_registry.available_media_options()["voice"]]
        assert QWEN_TTS_MODEL_ID not in ids

    with (
        patch.object(settings, "voice_gen_local_url", ""),
        patch.object(settings, "rookie_prod_music_url", "https://rookie.neuronworks.co.uk"),
        patch.object(settings, "rookie_prod_api_key", "rookie_test_key"),
    ):
        assert media_registry.default_media_models()["voice"] == QWEN_TTS_MODEL_ID
        ids = [opt["id"] for opt in media_registry.available_media_options()["voice"]]
        assert ids[0] == QWEN_TTS_MODEL_ID
        assert "speech-2.8-turbo" in ids and "speech-2.8-hd" in ids


def test_inline_forced_aligner_cues_roundtrip_and_direct_ready_alignment_payload():
    from app.editing.timing import SOURCE_TIMEBASE
    from app.providers.voice import fetch_subtitle_cues
    from app.providers.voice_gen import serialize_inline_cues
    from app.tools.video.alignment_store import _cues_to_asr_words
    from app.tools.video.narration_alignment import align_narration

    cues = [
        {
            "text": "Welcome to Rookie.",
            "text_begin": 0,
            "text_end": 18,
            "time_begin": 0.0,
            "time_end": 1420.0,
            "words": [
                {"word": "Welcome", "time_begin": 0.0, "time_end": 480.0},
                {"word": "to", "time_begin": 480.0, "time_end": 680.0},
                {"word": "Rookie", "time_begin": 680.0, "time_end": 1350.0},
            ],
        }
    ]
    encoded = serialize_inline_cues(cues)
    assert encoded.startswith("inline_cues:")
    decoded = fetch_subtitle_cues(encoded, source_text="Welcome to Rookie.")
    assert decoded == cues

    asr_words = _cues_to_asr_words(decoded, duration_s=1.5)
    payload = align_narration(
        text="Welcome to Rookie.",
        asr={"words": asr_words},
        duration_ticks=int(1.5 * SOURCE_TIMEBASE),
    )
    assert len(payload.sentences) == 1
    assert payload.sentences[0].status == "aligned"
    assert len(payload.sentences[0].words) == 3


@pytest.mark.asyncio
async def test_prepare_original_narration_runs_cleanly_for_stock_and_qwen_voices():
    """Regression test for narration.py missing `voice` import NameError."""
    from app.editing.schemas import SpeechObject
    from app.providers.llm.base import bind_media_models
    from app.providers.voice import T2AResult
    from app.providers.voice_gen import serialize_inline_cues
    from app.tools.video.narration import prepare_original_narration
    from app.tools.video.params import narration_original_policy

    user_id = uuid4()
    cues = [
        {
            "text": "Hello world.",
            "text_begin": 0,
            "text_end": 12,
            "time_begin": 0.0,
            "time_end": 1200.0,
            "words": [
                {"word": "Hello", "time_begin": 0.0, "time_end": 500.0},
                {"word": "world", "time_begin": 500.0, "time_end": 1150.0},
            ],
        }
    ]
    recorded_units: list[dict] = []

    async def _fake_record_usage(units: dict):
        recorded_units.append(units)

    # 1. Verified stock voice under MiniMax turbo (must NOT raise NameError at line 265 or 319).
    stock_speech = SpeechObject(
        kind="speech",
        object_id="obj_s1",
        text="Hello world.",
        voice_id="presenter_male",
        language="en",
    )
    stock_result = T2AResult(
        audio=b"fake-mp3",
        subtitle_file=serialize_inline_cues(cues),
        usage_characters=12,
        trace_id="minimax-trace-1",
    )
    with (
        bind_media_models({"voice": "speech-2.8-turbo"}),
        patch("app.tools.video.narration_store.resolve_original", AsyncMock(return_value={"state": "needs_audio", "normalized_text": "Hello world."})),
        patch("app.providers.voice.synthesize_detailed", return_value=stock_result),
        patch("app.tools.video.narration.decode_duration_s", return_value=1.5),
        patch("app.tools.video.narration_store.complete_audio", AsyncMock(return_value={"subtitle_file": stock_result.subtitle_file, "duration_s": 1.5})),
        patch("app.tools.video.narration_store.complete_alignment", AsyncMock(return_value={"cues": cues, "duration_s": 1.5})),
        patch("app.metering.record_media_usage", AsyncMock(side_effect=_fake_record_usage)),
    ):
        orig, generated = await prepare_original_narration(
            stock_speech,
            user_id=user_id,
            execution_id="exec-1",
            policy=narration_original_policy(100),
        )
    assert generated is True
    assert orig["cues"] == cues
    assert recorded_units[-1] == {"tts_chars_turbo": 12.0}

    # 2. Cloned voice under Qwen3-TTS (must meter qwen_tts_pieces without NameError).
    qwen_speech = SpeechObject(
        kind="speech",
        object_id="obj_s2",
        text="Hello world.",
        voice_id=str(uuid4()),
        language="en",
    )
    qwen_result = T2AResult(
        audio=b"fake-mp3",
        subtitle_file=serialize_inline_cues(cues),
        usage_characters=12,
        trace_id="qwen:local_gpu:retries=0",
    )

    class _DummySession:
        async def __aenter__(self):
            return self

        async def __aexit__(self, *a):
            return False

    with (
        bind_media_models({"voice": "qwen3-tts-1.7b"}),
        patch("app.tools.video.narration_store.resolve_original", AsyncMock(return_value={"state": "needs_audio", "normalized_text": "Hello world."})),
        patch("app.models.database.AsyncSessionLocal", lambda: _DummySession()),
        patch("app.pipeline.voices.synthesize_with_voice_resilience", AsyncMock(return_value=(qwen_result, "qwen_abc"))),
        patch("app.tools.video.narration.decode_duration_s", return_value=1.5),
        patch("app.tools.video.narration_store.complete_audio", AsyncMock(return_value={"subtitle_file": qwen_result.subtitle_file, "duration_s": 1.5})),
        patch("app.tools.video.narration_store.complete_alignment", AsyncMock(return_value={"cues": cues, "duration_s": 1.5})),
        patch("app.metering.record_media_usage", AsyncMock(side_effect=_fake_record_usage)),
    ):
        orig2, generated2 = await prepare_original_narration(
            qwen_speech,
            user_id=user_id,
            execution_id="exec-2",
            policy=narration_original_policy(100),
        )
    assert generated2 is True
    assert orig2["cues"] == cues
    assert recorded_units[-1] == {"qwen_tts_pieces": 1.0}


@pytest.mark.asyncio
async def test_stock_voice_without_reference_or_expressive_emotion_falls_back_to_minimax_never_founder():
    from app.pipeline.voices import synthesize_with_voice_resilience
    from app.providers.llm.base import bind_media_models
    from app.providers.voice import T2AResult

    minimax_res = T2AResult(audio=b"mm", subtitle_file="https://x", usage_characters=5, trace_id="mm-1")
    with (
        bind_media_models({"voice": "qwen3-tts-1.7b"}),
        patch("app.providers.voice.synthesize_detailed", return_value=minimax_res) as mm_mock,
        patch("app.providers.voice_gen.render_voice", AsyncMock()) as qwen_mock,
    ):
        res, vid = await synthesize_with_voice_resilience(
            None,
            text="Hello",
            voice_ref="English_CalmWoman",
            language="en",
            voice_row=None,
        )
    assert res.trace_id == "mm-1"
    assert vid == "English_CalmWoman"
    assert mm_mock.call_count == 1
    assert qwen_mock.await_count == 0

    # Expressive emotion on a non-rookie library voice also routes to MiniMax rather than silently dropping emotion.
    minimax_row = SimpleNamespace(
        provider="minimax",
        provider_voice_id="English_CalmWoman",
        reference_audio_key="voices/x/reference.mp3",
        preview_audio_key="voices/x/reference.mp3",
    )
    with (
        bind_media_models({"voice": "qwen3-tts-1.7b"}),
        patch("app.providers.voice.synthesize_detailed", return_value=minimax_res) as mm_mock2,
        patch("app.providers.voice_gen.render_voice", AsyncMock()) as qwen_mock2,
    ):
        res2, _ = await synthesize_with_voice_resilience(
            None,
            text="Hello",
            voice_ref="English_CalmWoman",
            language="en",
            emotion="happy",
            voice_row=minimax_row,
        )
    assert res2.trace_id == "mm-1"
    assert mm_mock2.call_count == 1
    assert qwen_mock2.await_count == 0


@pytest.mark.asyncio
async def test_render_voice_route_releases_hold_on_cancelled_error_caps_length_and_structured_402():
    from app.pipeline.routes.voices import VoiceRenderRequest, render_voice_endpoint
    from app.platform.billing import CreditsInsufficientError

    with pytest.raises(ValidationError):
        VoiceRenderRequest(text="a" * 1501, ref_audio_b64="A" * 64)
    with pytest.raises(ValidationError):
        VoiceRenderRequest(text="hello", ref_audio_b64="A" * 13_000_000)

    user = SimpleNamespace(id=uuid4())
    req = VoiceRenderRequest(text="你好世界", ref_audio_b64="A" * 64)
    db = AsyncMock()

    with (
        patch("app.pipeline.routes.voices.credits_for_cost", AsyncMock(return_value=2)),
        patch(
            "app.pipeline.routes.voices.hold_media",
            AsyncMock(side_effect=CreditsInsufficientError(balance=0, required=2)),
        ),
    ):
        with pytest.raises(HTTPException) as exc_info:
            await render_voice_endpoint(req, db, user)
        assert exc_info.value.status_code == 402
        assert exc_info.value.detail == {"code": "credits.insufficient", "balance": 0, "required": 2}

    release_mock = AsyncMock()
    with (
        patch("app.pipeline.routes.voices.credits_for_cost", AsyncMock(return_value=2)),
        patch("app.pipeline.routes.voices.hold_media", AsyncMock()),
        patch("app.pipeline.routes.voices.synthesize_voice_local_only", AsyncMock(side_effect=asyncio.CancelledError())),
        patch("app.pipeline.routes.voices._release_voice_hold", release_mock),
    ):
        with pytest.raises(asyncio.CancelledError):
            await render_voice_endpoint(req, db, user)
    assert release_mock.await_count == 1
    assert release_mock.await_args.args[0] == user.id
    assert release_mock.await_args.args[2] == 2


def test_private_voice_preview_never_exposes_public_url_and_reset_db_protects_voices():
    from app.pipeline.routes.voices import _preview_url
    from scripts.reset_db import PROTECTED_PREFIXES

    assert "voices/" in PROTECTED_PREFIXES

    vid = uuid4()
    private_voice = SimpleNamespace(
        id=vid,
        scope="user",
        preview_audio_key=f"{uuid4()}/library/{vid}/preview.mp3",
        reference_audio_key=f"{uuid4()}/library/{vid}/reference.wav",
    )
    assert _preview_url(private_voice) == f"/api/v1/voices/{vid}/audio"


def test_preprocess_cloned_voice_sample_validates_duration_and_silence():
    from app.providers.voice_gen import preprocess_cloned_voice_sample

    good_wav = _make_tone_wav(duration_s=4.0, amp=0.25)
    clean_wav, preview, dur_s = preprocess_cloned_voice_sample(good_wav, "wav")
    assert len(clean_wav) > 1000
    assert len(preview) > 1000
    assert 3.5 <= dur_s <= 4.5

    short_wav = _make_tone_wav(duration_s=1.0, amp=0.25)
    with pytest.raises(ValueError, match="short"):
        preprocess_cloned_voice_sample(short_wav, "wav")

    silent_wav = _make_tone_wav(duration_s=4.0, amp=0.0001)
    with pytest.raises(ValueError, match="silent"):
        preprocess_cloned_voice_sample(silent_wav, "wav")


def test_qwen_clone_privacy_invariant():
    from app.pipeline.voices import _enforce_voice_privacy

    with pytest.raises(ValueError, match="scope='user'"):
        _enforce_voice_privacy(source_kind="qwen_clone", scope="platform", owner_id=None)


def test_voice_gen_pause_tag_parsing_and_chunking_without_requiring_torch():
    """Extract and test pure pause-tag & gap helpers from services/voice-gen/server.py even on CPU Macs without torch."""
    repo_root = Path(__file__).resolve().parents[4]
    server_path = repo_root / "services" / "voice-gen" / "server.py"
    source = server_path.read_text(encoding="utf-8")
    tree = ast.parse(source)

    # Execute only the pure regex + chunking + gap helpers in an isolated namespace.
    wanted_assigns = {"_PAUSE_TAG_RE", "_INTERJECTION_TAG_RE"}
    wanted_funcs = {"_split_script_chunks", "_parse_pause_tagged_chunks", "_intra_clause_max_gap"}
    ns: dict = {"re": re, "Any": object}
    for node in tree.body:
        if isinstance(node, ast.Assign):
            names = {t.id for t in node.targets if isinstance(t, ast.Name)}
            if names & wanted_assigns:
                exec(compile(ast.Module(body=[node], type_ignores=[]), str(server_path), "exec"), ns)
        elif isinstance(node, ast.FunctionDef) and node.name in wanted_funcs:
            exec(compile(ast.Module(body=[node], type_ignores=[]), str(server_path), "exec"), ns)

    parse_tagged = ns["_parse_pause_tagged_chunks"]
    split_chunks = ns["_split_script_chunks"]
    intra_gap = ns["_intra_clause_max_gap"]

    parsed = parse_tagged("第一句开场。<#0.45#> 第二句(breath)接上。<#0.8#> 收尾。", "Chinese")
    assert len(parsed) == 3
    assert all("<#" not in seg and "(breath)" not in seg for _, _, seg, _ in parsed)
    assert parsed[0][2] == "第一句开场。"
    assert parsed[0][3] == pytest.approx(0.45)
    assert parsed[1][2] == "第二句 接上。"
    assert parsed[1][3] == pytest.approx(0.8)
    assert parsed[2][2] == "收尾。"
    assert parsed[2][3] == 0.0

    chunks = split_chunks("第一句测试很清晰。第二句也很流畅。" * 12, "Chinese")
    assert len(chunks) >= 2
    assert all(len(seg) <= 145 for _, _, seg in chunks)

    words = [
        {"word": "凌晨", "start_s": 0.0, "end_s": 0.5},
        {"word": "四点", "start_s": 0.5, "end_s": 1.0},
        {"word": "城市", "start_s": 2.0, "end_s": 2.5},
    ]
    assert intra_gap("凌晨四点。城市", words) == pytest.approx(0.65, abs=0.02)
    assert intra_gap("凌晨四点城市", words) == pytest.approx(1.0, abs=0.02)

    # Also verify server.py and music-gen/server.py compile cleanly as valid Python syntax.
    music_server_path = repo_root / "services" / "music-gen" / "server.py"
    music_src = music_server_path.read_text(encoding="utf-8")
    ast.parse(music_src)
    assert "_evict_peer_vram" in music_src and "_evict_peer_vram" in source
    assert "cancel_event" in music_src and "peer: bool = False" in music_src and "peer: bool = False" in source


def test_forced_aligner_zero_duration_and_crowded_trailing_words_stay_strictly_non_overlapping():
    from app.editing.timing import SOURCE_TIMEBASE
    from app.tools.video.alignment_store import _cues_to_asr_words
    from app.tools.video.narration_alignment import align_narration

    # Simulate Qwen3-ForcedAligner emitting 0ms tokens & crowded words pinned at end of clip
    cues = [
        {
            "text": "今天我们发布全新版本",
            "time_begin": 0.0,
            "time_end": 1000.0,
            "words": [
                {"word": "今", "time_begin": 0.0, "time_end": 0.0},
                {"word": "天", "time_begin": 0.0, "time_end": 0.0},
                {"word": "我", "time_begin": 200.0, "time_end": 400.0},
                {"word": "们", "time_begin": 400.0, "time_end": 400.0},
                {"word": "发", "time_begin": 995.0, "time_end": 1000.0},
                {"word": "布", "time_begin": 1000.0, "time_end": 1000.0},
                {"word": "全", "time_begin": 1000.0, "time_end": 1000.0},
                {"word": "新", "time_begin": 1000.0, "time_end": 1000.0},
                {"word": "版", "time_begin": 1000.0, "time_end": 1000.0},
                {"word": "本", "time_begin": 1000.0, "time_end": 1000.0},
            ],
        }
    ]
    asr_words = _cues_to_asr_words(cues, duration_s=1.0)
    assert len(asr_words) == 10
    for i in range(1, len(asr_words)):
        assert asr_words[i]["start"] >= asr_words[i - 1]["end"]
        assert asr_words[i]["end"] > asr_words[i]["start"]
        assert asr_words[i]["end"] <= 1.0

    payload = align_narration(
        text="今天我们发布全新版本",
        asr={"words": asr_words},
        duration_ticks=int(1.0 * SOURCE_TIMEBASE),
    )
    assert len(payload.sentences) == 1
    assert payload.sentences[0].status == "aligned"


def test_effective_voice_tts_model_consistent_between_quote_and_execution():
    from app.pipeline.media_jobs import _effective_voice_tts_model
    from app.providers.voice import QWEN_TTS_MODEL

    # Bare stock voice (no row) falls back to MiniMax turbo
    assert _effective_voice_tts_model(requested_tts=QWEN_TTS_MODEL, matched_row=None, emotion=None) == "speech-2.8-turbo"
    # Bare stock voice with expressive emotion falls back to MiniMax HD
    assert _effective_voice_tts_model(requested_tts=QWEN_TTS_MODEL, matched_row=None, emotion="happy") == "speech-2.8-hd"
    # Rookie cloned voice stays on Qwen3-TTS
    rookie_row = SimpleNamespace(provider="rookie", reference_audio_key="u/library/v/reference.wav", preview_audio_key=None)
    assert _effective_voice_tts_model(requested_tts="speech-2.8-turbo", matched_row=rookie_row, emotion="happy") == QWEN_TTS_MODEL
    # Library MiniMax voice with reference uses Qwen when neutral, MiniMax HD when expressive
    mm_row = SimpleNamespace(provider="minimax", reference_audio_key="voices/x/ref.mp3", preview_audio_key=None)
    assert _effective_voice_tts_model(requested_tts=QWEN_TTS_MODEL, matched_row=mm_row, emotion=None) == QWEN_TTS_MODEL
    assert _effective_voice_tts_model(requested_tts=QWEN_TTS_MODEL, matched_row=mm_row, emotion="angry") == "speech-2.8-hd"


def test_measured_narration_cues_handles_qwen_case_nfkc_numbers_and_rejects_truncation():
    from app.editing.caption_timing import measured_narration_cues

    # 1. Mixed-case English + NFKC + verbalized percentage ("100%" -> "百分之百") + minor dropped particle
    cues = [
        {
            "text": "我们用 100% 开源的 AI 模型做视频！",
            "time_begin": 0.0,
            "time_end": 2600.0,
            "words": [
                {"word": "我们", "time_begin": 0, "time_end": 300},
                {"word": "用", "time_begin": 300, "time_end": 450},
                {"word": "百分之百", "time_begin": 450, "time_end": 950},
                {"word": "开源", "time_begin": 950, "time_end": 1350},
                # Note: ForcedAligner dropped "的" and lowercased "AI" -> "ai"
                {"word": "ai", "time_begin": 1400, "time_end": 1750},
                {"word": "模型", "time_begin": 1750, "time_end": 2100},
                {"word": "做", "time_begin": 2100, "time_end": 2250},
                {"word": "视频", "time_begin": 2250, "time_end": 2550},
            ],
        }
    ]
    out = measured_narration_cues(cues, 2.7)
    assert out[0]["text"] == "我们用 100% 开源的 AI 模型做视频！"
    assert "".join(w["word"] for w in out[0]["words"]) == out[0]["text"]
    # "100%" inherited the measured 450..950ms span from "百分之百"
    pct_word = next(w for w in out[0]["words"] if "100%" in w["word"])
    assert pct_word["time_begin"] == 450 and pct_word["time_end"] == 950
    # Original casing "AI" restored verbatim (trailing space attaches cleanly to the word token)
    assert any(w["word"].strip() == "AI" for w in out[0]["words"])

    # 2. Genuinely truncated / unrelated alignment still fails loudly
    with pytest.raises(ValueError, match="do not cover the recorded transcript"):
        measured_narration_cues(
            [
                {
                    "text": "这是一段很长很长完全没有对齐的测试台词内容",
                    "words": [{"word": "这是", "time_begin": 0, "time_end": 300}],
                }
            ],
            3.0,
        )


@pytest.mark.asyncio
async def test_ndjson_keepalive_streaming_and_524_chunk_split_and_gpu_queue_helpers():
    import json as _json
    from unittest.mock import MagicMock
    from fastapi.responses import StreamingResponse
    from app.pipeline.media_jobs import format_audio_queue_status, is_self_hosted_gpu_job
    from app.pipeline.routes.voices import VoiceRenderRequest, render_voice_endpoint
    from app.providers.voice_gen import _split_long_voice_text

    # 1. NDJSON streaming route emits started + done and settles 2 credits atomically
    user = SimpleNamespace(id=uuid4())
    db = MagicMock()
    db.commit = AsyncMock()
    db.rollback = AsyncMock()
    req = VoiceRenderRequest(text="测试长稿保活心跳。", ref_audio_b64="A" * 64)
    fake_result = {
        "audio_b64": "B" * 64,
        "mime_type": "audio/mpeg",
        "duration_s": 2.4,
        "cues": [{"text": "测试长稿保活心跳。", "words": []}],
        "words": [],
    }
    settle_mock = AsyncMock()

    class _FakeSession:
        async def __aenter__(self):
            return db

        async def __aexit__(self, *a):
            return False

    with (
        patch("app.pipeline.routes.voices.credits_for_cost", AsyncMock(return_value=2)),
        patch("app.pipeline.routes.voices.hold_media", AsyncMock()),
        patch("app.pipeline.routes.voices.settle_media", settle_mock),
        patch("app.pipeline.routes.voices.AsyncSessionLocal", lambda: _FakeSession()),
        patch("app.pipeline.routes.voices.synthesize_voice_local_only", AsyncMock(return_value=fake_result)),
    ):
        resp = await render_voice_endpoint(req, db, user, accept="application/x-ndjson, application/json")
        assert isinstance(resp, StreamingResponse)
        lines = []
        async for chunk in resp.body_iterator:
            lines.append(_json.loads(chunk if isinstance(chunk, str) else chunk.decode("utf-8")))
        assert lines[0]["event"] == "started"
        assert lines[-1]["event"] == "done"
        assert lines[-1]["data"]["charged_credits"] == 2
        assert settle_mock.await_count == 1

    # 2. Long script splitter preserves pause tags and splits cleanly under 175 chars
    long_script = "第一句话讲背景与故事起伏。" * 10 + "<#0.5#>" + "第二句话讲核心结论与收束。" * 10
    chunks = _split_long_voice_text(long_script, max_chars=175)
    assert len(chunks) >= 2
    assert all(len(c_text) <= 190 for c_text, _ in chunks)

    # 3. Single-4090 GPU job classifier & localized queue status copy
    with patch("app.providers.voice_gen.qwen_tts_configured", return_value=True):
        assert is_self_hosted_gpu_job("generate_voice", {"tts_model": "qwen3-tts-1.7b"}) is True
        assert is_self_hosted_gpu_job("generate_voice", {"tts_model": "speech-2.8-turbo"}) is False
    assert is_self_hosted_gpu_job("generate_music", {"mode": "minimal_bed"}) is False
    zh_msg = format_audio_queue_status(kind="generate_voice", ahead=2, eta_seconds=24, zh=True, gpu=True)
    en_msg = format_audio_queue_status(kind="generate_music", ahead=1, eta_seconds=12, zh=False, gpu=True)
    assert "前方 2 个任务" in zh_msg and "24 秒" in zh_msg
    assert "1 ahead" in en_msg and "~12s" in en_msg


@pytest.mark.asyncio
async def test_load_audio_profiles_resolves_platform_music_and_cross_bucket_ids():
    import json as _json
    from unittest.mock import MagicMock
    from app.chat.video_turn_seats import load_audio_profiles_seat
    from app.models.schemas import LoadAudioProfilesArgs

    mid = uuid4()
    project = SimpleNamespace(id=uuid4(), user_id=uuid4())
    fake_track = SimpleNamespace(
        id=mid,
        title="Platform Pulse",
        is_public=False,
        scope="platform",
        status="curated",
        generated_by_user_id=None,
        file_path="music/pulse.mp3",
        meta={"audio_profile": {"duration_s": 30.0, "bpm": 112.0, "sections": [], "onsets": [], "valleys": []}},
    )

    class _Scalars:
        def __init__(self, rows):
            self._rows = rows

        def all(self):
            return self._rows

    # First query checks SourceSnapshot (empty), second checks Music (finds fake_track!)
    call_idx = {"n": 0}

    async def _fake_scalars(_stmt):
        call_idx["n"] += 1
        return _Scalars([] if call_idx["n"] == 1 else [fake_track])

    db = MagicMock()
    db.scalars = AsyncMock(side_effect=_fake_scalars)

    obs = await load_audio_profiles_seat(db, project, LoadAudioProfilesArgs(snapshot_ids=[mid]))
    assert obs.ok is True
    data = _json.loads(obs.text)
    assert len(data["profiles"]) == 1
    assert data["profiles"][0]["kind"] == "music"
    assert data["profiles"][0]["music_id"] == str(mid)
