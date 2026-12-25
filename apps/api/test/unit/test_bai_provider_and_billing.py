"""Unit tests for unified b.ai provider, routing, USD→Credits ledger, media jobs, and catalog."""

from __future__ import annotations

from contextlib import asynccontextmanager
from decimal import ROUND_HALF_UP, Decimal
import base64
import io
import json
from types import SimpleNamespace
from unittest.mock import AsyncMock, MagicMock
from uuid import uuid4

import httpx
import pytest
from PIL import Image

from app.config import settings
from app.metering import collect_execution_cost, record_media_cost_usd
from app.platform.billing import cost_usd, credits_for_usd, estimate_usd_range
from app.providers import bai, media_registry, storage
from app.providers.llm import get_llm_client, price_text_tokens
from app.providers.llm.base import (
    LLMError,
    bind_chat_model,
    bind_media_models,
    current_media_models,
)
from app.routers import catalog
from app.tools.video import generated_images
from app.tools.video.visual_assets import MiniMaxImageSource, SceneAssetSpec


def _png_bytes(color: str = "#224466", size: tuple[int, int] = (64, 64)) -> bytes:
    buf = io.BytesIO()
    Image.new("RGB", size, color).save(buf, format="PNG")
    return buf.getvalue()


def _expected_credits(usd: float, multiplier: float = 1.5) -> int:
    return int(
        (Decimal(str(usd)) * Decimal(str(multiplier)) * 100).quantize(
            Decimal("1"), rounding=ROUND_HALF_UP
        )
    )


def _fake_mp4_bytes() -> bytes:
    return b"\x00\x00\x00\x18ftypmp42\x00\x00\x00\x00mp42isom" + b"\x00" * 64


# ---- 1. Pricing & USD -> Credits conversion ---------------------------------


@pytest.mark.parametrize(
    ("model", "prompt_rate", "completion_rate", "cache_read_rate"),
    [
        ("deepseek-v4.1-flash", 0.15, 0.60, 0.003),
        ("claude-sonnet-5.5", 2.00, 10.00, 0.20),
        ("claude-opus-5.5", 4.00, 20.00, 0.20),
        ("gpt-5.2", 1.75, 14.00, 0.175),
        ("gemini-4-neon", 3.00, 15.00, 0.15),
    ],
)
def test_bai_chat_pricing_and_credits_conversion(
    monkeypatch, model, prompt_rate, completion_rate, cache_read_rate
):
    monkeypatch.setattr(settings, "credits_cost_multiplier", 1.5)
    mult = bai.chat_model_discount(model)

    # 1M uncached prompt + 1M completion (with active promotional multiplier)
    usd = price_text_tokens(1_000_000, 1_000_000, provider="bai", model=model)
    assert usd == pytest.approx((prompt_rate + completion_rate) * mult)
    assert credits_for_usd(usd) == _expected_credits(usd)

    # Auto-detect provider from model name without explicit provider="bai"
    usd_auto = price_text_tokens(1_000_000, 500_000, cached_tokens=200_000, model=model)
    expected = ((800_000 * prompt_rate + 200_000 * cache_read_rate + 500_000 * completion_rate) / 1_000_000.0) * mult
    assert usd_auto == pytest.approx(expected)
    assert credits_for_usd(usd_auto) == credits_for_usd(expected)

    # cost_usd routes b.ai ledgers properly without double counting
    ledger = {
        "provider": "bai",
        "model": model,
        "prompt_tokens": 1_000_000,
        "completion_tokens": 500_000,
        "cached_tokens": 200_000,
        "fixed_cost": 0.0,
    }
    assert cost_usd(ledger) == pytest.approx(expected)


def test_bai_chat_model_discount_syncs_billing_and_catalog_metadata(monkeypatch):
    from app.platform import configs

    # Default config grants DeepSeek-V4.1-Flash 50% off (0.5) and MiniMax-H3-Image 20% off (0.8).
    monkeypatch.setitem(
        configs._cache,
        "billing.model_discounts",
        {"deepseek-v4.1-flash": 0.5, "minimax-h3-image": 0.8},
    )
    assert bai.model_discount("deepseek-v4.1-flash") == 0.5
    assert bai.model_discount("minimax-h3-image") == 0.8
    assert bai.model_discount("claude-sonnet-5.5") == 1.0
    assert bai.price_tokens(1_000_000, 1_000_000, model="deepseek-v4.1-flash") == pytest.approx(0.375)
    assert bai.price_tokens(1_000_000, 1_000_000, model="deepseek-v4.1-flash", apply_discount=False) == pytest.approx(0.75)
    assert bai.image_quote_range_usd("minimax-h3-image") == pytest.approx((0.016, 0.056))
    assert bai.price_image_response(None, model="minimax-h3-image") == pytest.approx(0.024)
    assert bai.active_model_discounts(["deepseek-v4.1-flash", "minimax-h3-image", "claude-sonnet-5.5"]) == {
        "deepseek-v4.1-flash": 0.5,
        "minimax-h3-image": 0.8,
    }

    # Clearing the config restores full list prices immediately.
    monkeypatch.setitem(configs._cache, "billing.model_discounts", {})
    assert bai.model_discount("deepseek-v4.1-flash") == 1.0
    assert bai.price_tokens(1_000_000, 1_000_000, model="deepseek-v4.1-flash") == pytest.approx(0.75)
    assert bai.image_quote_range_usd("minimax-h3-image") == pytest.approx((0.02, 0.07))
    assert bai.active_model_discounts(["deepseek-v4.1-flash", "minimax-h3-image"]) == {}


def test_gemini_4_neon_declares_video_and_audio_capabilities():
    caps = bai.BAI_CHAT_CAPABILITIES["gemini-4-neon"]
    assert caps.supports_image_input is True
    assert caps.supports_tool_result_images is True
    assert caps.supports_video_input is True
    assert caps.understands_video_audio is True

    ds_caps = bai.BAI_CHAT_CAPABILITIES["deepseek-v4.1-flash"]
    assert ds_caps.supports_image_input is True
    assert ds_caps.supports_tool_result_images is True
    assert ds_caps.supports_video_input is False
    assert ds_caps.understands_video_audio is False


# ---- 2. Dynamic RoutingLLMClient --------------------------------------------


def test_routing_llm_client_switches_between_minimax_and_bai(monkeypatch):
    monkeypatch.setattr(settings, "llm_provider", "minimax")
    monkeypatch.setattr(settings, "minimax_model", "DeepSeek-Flash")
    monkeypatch.setattr(settings, "bai_api_key", "sk-test-bai-key")

    client = get_llm_client()
    assert client.provider == "minimax"
    assert client.model == "DeepSeek-Flash"

    with bind_chat_model("claude-opus-5.5"):
        assert client.provider == "bai"
        assert client.model == "claude-opus-5.5"
        assert client.capabilities.supports_image_input is True

        with bind_chat_model("gemini-4-neon"):
            assert client.provider == "bai"
            assert client.model == "gemini-4-neon"
            assert client.capabilities.understands_video_audio is True

        assert client.provider == "bai"
        assert client.model == "claude-opus-5.5"

    assert client.provider == "minimax"
    assert client.model == "DeepSeek-Flash"

    # Without BAI_API_KEY configured, b.ai routing stays disabled.
    monkeypatch.setattr(settings, "bai_api_key", "")
    with bind_chat_model("claude-sonnet-5.5"):
        assert client.provider == "minimax"


# ---- 3. gpt-image-2 16-multiple mapping & token-billed USD -> Credits -------


def test_gpt_image_2_size_map_is_16_multiple():
    expected = {
        "16:9": "1920x1088",
        "9:16": "1088x1920",
        "1:1": "1024x1024",
        "3:4": "1152x1536",
        "4:3": "1536x1152",
    }
    assert bai.BAI_IMAGE_SIZE_MAP == expected
    for size in bai.BAI_IMAGE_SIZE_MAP.values():
        w, h = (int(part) for part in size.split("x"))
        assert w % 16 == 0
        assert h % 16 == 0


def test_gpt_image_2_token_pricing_and_fallback():
    body = {
        "usage": {
            "input_tokens_details": {"text_tokens": 1000, "image_tokens": 500},
            "output_tokens": 2000,
        }
    }
    expected = (1000 * 5.0 + 500 * 8.0 + 2000 * 30.0) / 1_000_000.0
    assert bai.price_image_response(body) == pytest.approx(expected)

    # Explicit cost_usd override
    assert bai.price_image_response({"cost_usd": 0.095}) == pytest.approx(0.095)
    # Missing usage falls back conservatively to $0.08
    assert bai.price_image_response({}) == pytest.approx(0.08)
    assert bai.image_quote_range_usd() == (0.04, 0.15)


@pytest.mark.asyncio
async def test_ensure_generated_image_bai_records_exact_usd_without_double_count(
    monkeypatch, tmp_path
):
    monkeypatch.setattr(settings, "s3_endpoint_url", f"local://{tmp_path}")
    monkeypatch.setattr(settings, "s3_public_url", "http://media.test")
    monkeypatch.setattr(settings, "bai_api_key", "sk-test-bai-key")
    monkeypatch.setattr(settings, "credits_cost_multiplier", 1.5)

    out_bytes = _png_bytes("#3388aa", (1920, 1088))
    b64 = base64.b64encode(out_bytes).decode("ascii")
    captured_payload: dict = {}

    class FakeClient:
        async def post(self, url, headers=None, json=None, timeout=None):
            captured_payload["url"] = url
            captured_payload["headers"] = headers
            captured_payload["json"] = json
            return httpx.Response(
                200,
                json={
                    "data": [{"b64_json": b64}],
                    "usage": {
                        "input_tokens_details": {"text_tokens": 2000, "image_tokens": 0},
                        "output_tokens": 3000,
                    },
                },
                request=httpx.Request("POST", url),
            )

    from contextlib import asynccontextmanager

    @asynccontextmanager
    async def fake_pooled():
        yield FakeClient()

    monkeypatch.setattr(bai, "_pooled_client", fake_pooled)

    expected_usd = (2000 * 5.0 + 3000 * 30.0) / 1_000_000.0  # $0.10
    with collect_execution_cost() as usage:
        manifest = await generated_images.ensure_generated_image(
            "Studio hero shot",
            execution_id="exec-bai-1",
            scope=(uuid4(), uuid4()),
            aspect_ratio="16:9",
            provider="bai",
            model="gpt-image-2",
        )

    assert captured_payload["url"].endswith("/images/generations")
    assert captured_payload["headers"]["Authorization"] == "Bearer sk-test-bai-key"
    assert captured_payload["json"]["size"] == "1920x1088"
    assert captured_payload["json"]["model"] == "gpt-image-2"
    assert manifest["request"]["provider"] == "bai"
    assert manifest["request"]["model"] == "gpt-image-2"
    assert manifest["media"]["width"] == 1920
    assert manifest["media"]["height"] == 1088
    assert usage.accrued["fixed_cost"] == pytest.approx(expected_usd)
    assert cost_usd(usage.accrued) == pytest.approx(expected_usd)
    assert credits_for_usd(cost_usd(usage.accrued)) == credits_for_usd(expected_usd)

    # SceneAssetSpec accepts provider="bai", model="gpt-image-2"
    spec = SceneAssetSpec(
        scene_id="s1",
        intent="hero",
        source=MiniMaxImageSource(prompt="hero", provider="bai", model="gpt-image-2"),
    )
    assert spec.source.provider == "bai"
    assert spec.source.model == "gpt-image-2"


@pytest.mark.asyncio
async def test_record_media_cost_usd_accumulates_cleanly():
    with collect_execution_cost() as ledger:
        await record_media_cost_usd(0.123456, units={"seedance-2.0-mini": 5.0})
        await record_media_cost_usd(0.05, units={"gpt-image-2": 1.0})
    assert ledger.accrued["fixed_cost"] == pytest.approx(0.173456)
    assert cost_usd(ledger.accrued) == pytest.approx(0.173456)
    assert ledger.accrued["units"]["seedance-2.0-mini"] == 5.0
    assert ledger.accrued["units"]["gpt-image-2"] == 1.0


# ---- 4. seedance-2.0-mini 3-step async lifecycle & pricing ------------------


@pytest.mark.asyncio
async def test_seedance_3_step_lifecycle_and_billing(monkeypatch):
    monkeypatch.setattr(settings, "bai_api_key", "sk-test-bai-key")
    monkeypatch.setattr(settings, "bai_base_url", "https://api.b.ai/v1")
    monkeypatch.setattr(settings, "credits_cost_multiplier", 1.5)

    calls: list[tuple[str, str, dict | None]] = []
    mp4_bytes = _fake_mp4_bytes()

    poll_sequence = [
        {"id": "vid_123", "status": "queued"},
        {"id": "vid_123", "status": "in_progress"},
        {"id": "vid_123", "status": "completed", "billing_status": "pending"},
        {
            "id": "vid_123",
            "status": "completed",
            "billing_status": "settled",
            "usage": {"completion_tokens": 100_000},
        },
    ]
    poll_idx = 0

    class FakeClient:
        async def post(self, url, headers=None, json=None, timeout=None):
            calls.append(("POST", url, json))
            return httpx.Response(200, json={"id": "vid_123"}, request=httpx.Request("POST", url))

        async def get(self, url, headers=None, follow_redirects=False, timeout=None):
            nonlocal poll_idx
            calls.append(("GET", url, None))
            if url.endswith("/content"):
                assert follow_redirects is True
                assert headers["Authorization"] == "Bearer sk-test-bai-key"
                return httpx.Response(200, content=mp4_bytes, request=httpx.Request("GET", url))
            payload = poll_sequence[poll_idx]
            poll_idx += 1
            return httpx.Response(200, json=payload, request=httpx.Request("GET", url))

    from contextlib import asynccontextmanager

    @asynccontextmanager
    async def fake_pooled():
        yield FakeClient()

    monkeypatch.setattr(bai, "_pooled_client", fake_pooled)

    task_id = await bai.submit_video(
        {"model": "seedance-2.0-mini", "prompt": "Drone flyover", "duration": 6, "ratio": "16:9", "generate_audio": True},
        frames=[
            {"role": "first_frame", "image_url": {"url": "https://cdn.test/first.png"}},
            {"role": "last_frame", "image_url": {"url": "https://cdn.test/last.png"}},
        ],
    )
    assert task_id == "vid_123"
    create_payload = calls[0][2]
    assert create_payload["model"] == "seedance-2.0-mini"
    assert create_payload["resolution"] == "720p"
    assert create_payload["duration"] == 6
    assert create_payload["watermark"] is False
    assert create_payload["content"][0] == {"type": "text", "text": "Drone flyover"}
    assert create_payload["content"][1]["role"] == "first_frame"
    assert create_payload["content"][2]["role"] == "last_frame"

    q1 = await bai.query_video(task_id, duration=6, model="seedance-2.0-mini")
    assert q1["status"] == "queued" and q1["ready"] is False

    q2 = await bai.query_video(task_id, duration=6, model="seedance-2.0-mini")
    assert q2["status"] == "in_progress" and q2["ready"] is False

    # completed with non-settled billing_status is NOT ready yet
    q3 = await bai.query_video(task_id, duration=6, model="seedance-2.0-mini")
    assert q3["status"] == "completed" and q3["ready"] is False

    # completed + settled IS ready with exact video-token cost
    q4 = await bai.query_video(task_id, duration=6, model="seedance-2.0-mini")
    assert q4["status"] == "completed" and q4["ready"] is True
    assert q4["cost_usd"] == pytest.approx(0.35)  # 100k * $3.50/1M
    assert credits_for_usd(q4["cost_usd"]) == _expected_credits(0.35)

    # Seedance 2.0 ($7.00/1M) & 2.6 ($11.70/1M) + MiniMax-H3-Image pricing
    assert bai.price_video_response({"usage": {"video_tokens": 100_000}}, duration=6, model="seedance-2.0") == pytest.approx(0.70)
    assert bai.price_video_response({"usage": {"video_tokens": 100_000}}, duration=6, model="seedance-2.6") == pytest.approx(1.17)
    assert bai.image_quote_range_usd("minimax-h3-image") == pytest.approx(
        (0.02 * bai.model_discount("minimax-h3-image"), 0.07 * bai.model_discount("minimax-h3-image"))
    )

    # Video input discount rate ($2.10/1M)
    assert bai.price_video_response({"usage": {"video_tokens": 100_000}}, duration=6, has_video_input=True) == pytest.approx(0.21)
    # Fallback estimate when usage omitted ($0.06 * duration)
    assert bai.price_video_response({}, duration=6) == pytest.approx(0.36)
    # Quote range ($0.04 * d, $0.12 * d)
    assert bai.video_quote_range_usd(5) == (0.20, 0.60)

    downloaded = await bai.download_video(task_id)
    assert downloaded == mp4_bytes


@pytest.mark.asyncio
async def test_seedance_failed_on_http_200_raises_llm_error(monkeypatch):
    monkeypatch.setattr(settings, "bai_api_key", "sk-test-bai-key")

    class FakeClient:
        async def get(self, url, headers=None, timeout=None):
            return httpx.Response(
                200,
                json={"id": "vid_bad", "status": "failed", "error": {"message": "safety rejected"}},
                request=httpx.Request("GET", url),
            )

    from contextlib import asynccontextmanager

    @asynccontextmanager
    async def fake_pooled():
        yield FakeClient()

    monkeypatch.setattr(bai, "_pooled_client", fake_pooled)

    with pytest.raises(LLMError, match="safety rejected"):
        await bai.query_video("vid_bad", duration=5)


# ---- 5. composer-models endpoint & media_registry ---------------------------


@pytest.mark.asyncio
async def test_composer_models_with_and_without_bai_key(monkeypatch):
    monkeypatch.setattr(settings, "llm_provider", "minimax")
    monkeypatch.setattr(settings, "minimax_api_key", "sk-mm-test")
    monkeypatch.setattr(settings, "minimax_model", "DeepSeek-Flash")
    monkeypatch.setattr(settings, "credits_cost_multiplier", 1.5)

    # Without BAI_API_KEY
    monkeypatch.setattr(settings, "bai_api_key", "")
    res_off = await catalog.composer_models(db=None)
    assert res_off["models"] == ["MiniMax-M4", "DeepSeek-Flash"]
    assert res_off["default_model"] == "DeepSeek-Flash"
    assert [o["id"] for o in res_off["media_options"]["video"]] == [settings.minimax_video_model]
    assert [o["id"] for o in res_off["media_options"]["image"]] == ["image-01"]

    # With BAI_API_KEY
    monkeypatch.setattr(settings, "bai_api_key", "sk-bai-test")
    res_on = await catalog.composer_models(db=None)
    for model in (
        "MiniMax-M4",
        "DeepSeek-Flash",
        "deepseek-v4.1-flash",
        "gpt-6.3-astra",
        "gpt-6.2-astra",
        "gpt-6.2-sol",
        "claude-opus-5.5",
        "claude-sonnet-5.5",
    ):
        assert model in res_on["models"]
        assert model in res_on["output_usd_per_million"]
        assert res_on["output_credits_per_million"][model] == credits_for_usd(
            res_on["output_usd_per_million"][model]
        )

    assert res_on["model_discounts"]["deepseek-v4.1-flash"] == 0.5
    assert res_on["output_usd_per_million"]["deepseek-v4.1-flash"] == pytest.approx(0.3)
    assert res_on["original_output_usd_per_million"]["deepseek-v4.1-flash"] == pytest.approx(0.6)
    assert res_on["output_credits_per_million"]["deepseek-v4.1-flash"] == 45
    assert res_on["original_output_credits_per_million"]["deepseek-v4.1-flash"] == 90

    assert res_on["output_usd_per_million"]["claude-opus-5.5"] == pytest.approx(20.0)
    assert res_on["output_credits_per_million"]["claude-opus-5.5"] == 3000
    assert [o["id"] for o in res_on["media_options"]["video"]] == [
        "seedance-2.6",
        "seedance-2.0",
        "seedance-2.0-mini",
    ]
    assert [o["id"] for o in res_on["media_options"]["image"]] == [
        "image-01",
        "minimax-h3-image",
        "gpt-image-2",
    ]
    assert res_on["media_options"]["asr"][0]["provider"] == "rookie"
    assert res_on["media"]["image"] == "image-01"
    assert res_on["media"]["video"] == "seedance-2.0"


@pytest.mark.asyncio
async def test_bai_image_http_error_raises_rejected_and_clears_submitted_marker(monkeypatch, tmp_path):
    """Explicit HTTP 500/4xx from b.ai raises MediaGenerationRejected (releasing holds)
    and deletes the 'submitted' manifest marker so retries are never deadlocked."""
    import json
    from contextlib import asynccontextmanager
    from uuid import uuid4

    import httpx

    from app.providers import storage
    from app.providers.llm.minimax import MediaGenerationRejected
    from app.tools.video.generated_images import _manifest_key, ensure_generated_image

    monkeypatch.setattr(settings, "s3_endpoint_url", f"local://{tmp_path}/objects")
    monkeypatch.setattr(settings, "bai_api_key", "sk-bai-test")

    def handler(request):
        return httpx.Response(
            500,
            json={
                "error": {
                    "message": "external api image persistence failed",
                    "type": "bad_response_body",
                    "code": "bad_response_body",
                }
            },
        )

    @asynccontextmanager
    async def fake_pool():
        async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as c:
            yield c

    monkeypatch.setattr(bai, "_pooled_client", fake_pool)

    scope = (uuid4(), uuid4())
    with pytest.raises(MediaGenerationRejected, match="external api image persistence failed"):
        await ensure_generated_image(
            "lighthouse at dusk",
            execution_id="exec-500",
            scope=scope,
            aspect_ratio="16:9",
            provider="bai",
            model="gpt-image-2",
        )

    key = _manifest_key(
        "lighthouse at dusk",
        scope,
        aspect_ratio="16:9",
        provider="bai",
        model="gpt-image-2",
    )
    assert not await storage.exists(key)


# ---- 6. bind_media_models ContextVar propagation ----------------------------


def test_bind_media_models_contextvar():
    assert current_media_models() is None
    with bind_media_models({"image": "gpt-image-2"}):
        assert current_media_models() == {"image": "gpt-image-2"}
        with bind_media_models({"video": "seedance-2.0-mini"}):
            assert current_media_models() == {
                "image": "gpt-image-2",
                "video": "seedance-2.0-mini",
            }
        assert current_media_models() == {"image": "gpt-image-2"}
    assert current_media_models() is None


def test_media_registry_quote_ranges_and_durations():
    assert media_registry.video_quote_usd_range("seedance-2.0-mini", 4) == (0.16, 0.48)
    assert media_registry.video_quote_usd_range("seedance-2.0-mini", 8) == (0.32, 0.96)
    with pytest.raises(ValueError, match="No bounded price"):
        media_registry.video_quote_usd_range("seedance-2.0-mini", 7)
    assert media_registry.image_quote_usd_range("gpt-image-2") == (0.04, 0.15)
    assert media_registry.image_quote_usd_range("image-01") == (0.0035, 0.0035)
    assert estimate_usd_range({"prompt_tokens": [0, 0], "completion_tokens": [0, 0], "units": {"gpt-image-2": 1}}) == (0.08, 0.08)


def test_bai_claude_cache_control_and_tool_image_projection():
    messages = [
        {"role": "system", "content": "You are a director."},
        {"role": "user", "content": "Make a video."},
        {"role": "assistant", "content": "", "tool_calls": [{"id": "c1", "type": "function"}]},
        {
            "role": "tool",
            "tool_call_id": "c1",
            "content": [
                {"type": "text", "text": "Frame rendered."},
                {"type": "image_url", "image_url": {"url": "data:image/png;base64,AAAA"}},
                {"type": "text", "text": "frame_01"},
            ],
        },
        {"role": "user", "content": '{"state": "volatile"}'},
    ]
    tools = [
        {"type": "function", "function": {"name": "a"}},
        {"type": "function", "function": {"name": "b"}},
    ]

    claude_payload = bai.BAIChatClient(model="claude-opus-5.5")._payload(
        messages, temperature=0.3, stream=True, tools=tools
    )
    assert claude_payload["messages"][3]["role"] == "tool"
    assert isinstance(claude_payload["messages"][3]["content"], str)
    assert claude_payload["messages"][4]["role"] == "user"
    assert claude_payload["messages"][4]["content"][0]["type"] == "image_url"
    assert claude_payload["tools"][-1]["cache_control"] == {"type": "ephemeral"}
    assert "cache_control" not in tools[-1]
    assert claude_payload["messages"][0]["content"][0]["cache_control"] == {"type": "ephemeral"}
    assert claude_payload["messages"][4]["content"][-1]["cache_control"] == {"type": "ephemeral"}
    assert isinstance(claude_payload["messages"][-1]["content"], str)

    ds_payload = bai.BAIChatClient(model="deepseek-v4.1-flash")._payload(
        messages, temperature=0.3, stream=True, tools=tools
    )
    assert ds_payload["messages"][3]["role"] == "tool"
    assert isinstance(ds_payload["messages"][3]["content"], str)
    assert ds_payload["messages"][4]["role"] == "user"
    assert "cache_control" not in ds_payload["tools"][-1]


def test_bai_claude_cache_write_pricing_matches_1_25x():
    usage = {
        "prompt_tokens": 100_000,
        "completion_tokens": 10_000,
        "prompt_tokens_details": {
            "cached_tokens": 0,
            "cache_write_tokens": 100_000,
        },
    }
    expected = (100_000 * 5.0 + 10_000 * 20.0) / 1_000_000.0
    assert bai.price_chat_usage(usage, model="claude-opus-5.5") == pytest.approx(expected)


def test_generate_music_defaults_to_programmatic_even_with_minimax_key(monkeypatch):
    from app.pipeline.media_jobs import _uses_minimax_music

    monkeypatch.setattr(settings, "minimax_generation_api_key", "sk-api-tts-key")
    monkeypatch.setattr(settings, "music_generation_provider", "programmatic")
    assert _uses_minimax_music({"prompt": "dark ambient pulse"}) is False
    assert _uses_minimax_music({"prompt": "dark ambient pulse", "provider": "programmatic"}) is False
    assert _uses_minimax_music({"prompt": "dark ambient pulse", "provider": "minimax"}) is True

    monkeypatch.setattr(settings, "music_generation_provider", "minimax")
    assert _uses_minimax_music({"prompt": "dark ambient pulse"}) is True


def test_estimate_usd_range_and_price_text_tokens_work_when_bai_chat_model_is_bound(monkeypatch):
    monkeypatch.setattr(settings, "llm_provider", "minimax")
    monkeypatch.setattr(settings, "bai_api_key", "sk-test-bai-key")
    with bind_chat_model("deepseek-v4.1-flash"):
        # Reproduces generate_voice -> media_quote -> _unit_credits -> estimate_usd_range
        low, high = estimate_usd_range(
            {"prompt_tokens": [0, 0], "completion_tokens": [0, 0], "units": {"tts_chars": 1000}}
        )
        assert low == high and low > 0
        # Also prices non-zero text estimates against the bound b.ai model
        assert price_text_tokens(1_000_000, 1_000_000) == pytest.approx(
            0.75 * bai.chat_model_discount("deepseek-v4.1-flash")
        )


def test_speech_28_turbo_default_and_dual_voice_pricing(monkeypatch):
    from app.providers.llm.minimax import price_units
    from app.providers.voice import DEFAULT_TTS_MODEL, tts_model

    assert DEFAULT_TTS_MODEL == "speech-2.8-turbo"
    assert tts_model() == "speech-2.8-turbo"
    with bind_media_models({"voice": "speech-2.8-hd"}):
        assert tts_model() == "speech-2.8-hd"
    assert tts_model("speech-2.8-hd") == "speech-2.8-hd"

    # Turbo is $60/1M chars vs HD $100/1M chars (40% cheaper)
    assert price_units({"tts_chars_turbo": 1_000_000}) == pytest.approx(60.0)
    assert price_units({"tts_chars_hd": 1_000_000}) == pytest.approx(100.0)
    assert price_units({"tts_chars": 1_000_000}) == pytest.approx(100.0)

    # Without self-hosted Qwen3-TTS configured, registry defaults to MiniMax turbo.
    monkeypatch.setattr(settings, "voice_gen_local_url", "")
    monkeypatch.setattr(settings, "rookie_prod_api_key", "")
    assert media_registry.default_media_models()["voice"] == "speech-2.8-turbo"
    voice_ids = [opt["id"] for opt in media_registry.available_media_options()["voice"]]
    assert voice_ids == ["speech-2.8-turbo", "speech-2.8-hd"]


def test_bai_deepseek_thinking_omits_low_temperature_and_sets_reasoning_effort(monkeypatch):
    monkeypatch.setattr(settings, "minimax_reasoning_effort", "high")
    msgs = [{"role": "user", "content": "create a 45s miniature explainer"}]

    active = bai.BAIChatClient(model="deepseek-v4.1-flash")._payload(
        msgs, temperature=0.2, stream=True
    )
    assert "temperature" not in active
    assert active["reasoning_effort"] == "high"

    disabled = bai.BAIChatClient(model="deepseek-v4.1-flash")._payload(
        msgs, temperature=0.2, stream=True, thinking=False
    )
    assert disabled["temperature"] == 0.2
    assert "reasoning_effort" not in disabled


@pytest.mark.asyncio
async def test_search_model_registry_and_web_search_routing(monkeypatch):
    from app.tools.research import web

    monkeypatch.setattr(settings, "minimax_api_key", "mm-key")
    monkeypatch.setattr(settings, "deepseek_api_key", "ds-key")
    assert media_registry.default_media_models()["search"] == "minimax-search"
    search_ids = [opt["id"] for opt in media_registry.available_media_options()["search"]]
    assert search_ids == ["minimax-search", "deepseek-search"]

    calls: list[str] = []

    async def fake_mm(query: str, *, max_results: int):
        calls.append("minimax")
        return [{"title": "MM", "url": "https://example.com/mm", "snippet": query}]

    async def fake_ds(query: str, *, max_results: int):
        calls.append("deepseek")
        return [{"title": "DS", "url": "https://example.com/ds", "snippet": query}]

    async def fake_ddg(query: str, *, max_results: int):
        calls.append("ddg")
        return []

    monkeypatch.setattr(web, "_search_minimax", fake_mm)
    monkeypatch.setattr(web, "_search_deepseek", fake_ds)
    monkeypatch.setattr(web, "_search_ddg", fake_ddg)

    # Default routes to minimax-search
    res1 = await web.web_search("miniature workshop")
    assert res1[0]["title"] == "MM"
    assert calls == ["minimax"]

    # Switching media_models["search"] to deepseek-search routes to DeepSeek first
    calls.clear()
    with bind_media_models({"search": "deepseek-search"}):
        res2 = await web.web_search("miniature workshop")
    assert res2[0]["title"] == "DS"
    assert calls == ["deepseek"]

    # Automatic fallback to minimax-search if deepseek-search returns empty
    async def empty_ds(query: str, *, max_results: int):
        calls.append("deepseek")
        return []

    monkeypatch.setattr(web, "_search_deepseek", empty_ds)
    calls.clear()
    with bind_media_models({"search": "deepseek-search"}):
        res3 = await web.web_search("miniature workshop")
    assert res3[0]["title"] == "MM"
    assert calls == ["deepseek", "minimax"]


@pytest.mark.asyncio
async def test_read_web_page_visual_attaches_ephemeral_jpeg_and_brand_palette_facts_extraction(
    monkeypatch,
):
    from app.chat.perception import executes
    from app.tools.video.design import extract_css_brand_palette_facts

    fake_jpeg = _png_bytes("#223344", (64, 64))
    monkeypatch.setattr(executes, "page_reading_for_url", AsyncMock(return_value=None))
    monkeypatch.setattr(executes, "write_page_reading", AsyncMock(return_value=None))
    monkeypatch.setattr(executes, "fetch_text", AsyncMock(return_value="# Diorama Lighting\nWarm key light."))
    monkeypatch.setattr(executes, "screenshot_web_page", AsyncMock(return_value=fake_jpeg))

    project = SimpleNamespace(id=uuid4(), user_id=uuid4())
    obs = await executes.read_web_page(
        MagicMock(),
        project,
        executes.ReadWebPageParams(url="https://example.com/diorama", visual=True, viewport="desktop"),
    )
    assert "Diorama Lighting" in obs.text
    assert len(obs.images) == 1
    assert obs.images[0].mime == "image/jpeg"
    assert obs.persist is False

    snap = SimpleNamespace(
        meta={
            "css_facts": {
                "theme_polarity": "dark",
                "canvas_bg": "#0b1120",
                "surface_bg": "#111827",
                "primary_ink": "#f8fafc",
                "accent_colors": ["#38bdf8", "#f59e0b"],
                "typography": {
                    "heading": {"font_family": "Space Grotesk"},
                    "body": {"font_family": "Inter"},
                },
            }
        }
    )
    facts = extract_css_brand_palette_facts([snap])
    assert facts["website_bg"] == "#0B1120"
    assert facts["accent_color"] == "#38BDF8"
    assert facts["heading_font"] == "Space Grotesk"
