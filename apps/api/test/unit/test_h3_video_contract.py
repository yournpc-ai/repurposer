"""MiniMax H3 wire and paid-POST boundaries."""
from contextlib import asynccontextmanager
import json

import httpx
import pytest
from pydantic import ValidationError

from app.chat.editor import GenerateVideoArgs
from app.providers.llm import minimax

pytestmark = pytest.mark.unit


@pytest.mark.asyncio
@pytest.mark.parametrize("roles", [[], ["first_frame"], ["first_frame", "last_frame"]])
async def test_h3_uses_v2_task_contract_and_pins_frames(monkeypatch, roles):
    requests = []

    def handler(request):
        requests.append(request)
        assert request.headers["Authorization"] == "Bearer generation-test"
        if request.method == "POST":
            body = json.loads(request.content)
            assert request.url.path == "/v2/video_generation"
            assert body["model"] == "MiniMax-H3" and body["duration"] == 6 and body["resolution"] == "768P"
            assert body["generate_audio"] is True and body["ratio"] == "16:9"
            assert body["content"][0] == {"type": "text", "text": "A presenter walks into frame."}
            assert [part["role"] for part in body["content"][1:]] == roles
            return httpx.Response(200, json={"task_id": "task-1"})
        assert request.method == "GET" and request.url.path == "/v2/query/video_generation/task-1"
        return httpx.Response(200, json={"task": {"id": "task-1", "status": "running"}})

    @asynccontextmanager
    async def pool():
        async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as client:
            yield client

    monkeypatch.setattr(minimax, "_pooled_client", pool)
    provider = minimax.MiniMaxClient("chat-test", "https://minimax.test/v1", generation_api_key="generation-test")
    shot = {"prompt": "A presenter walks into frame.", "model": "MiniMax-H3",
            "duration": 6, "ratio": "16:9", "generate_audio": True}
    frames = [{"type": "image_url", "image_url": {"url": f"https://assets.test/{role}.png"},
               "role": role} for role in roles]
    task_id = await provider.submit_video(shot, frames)
    assert (await provider.query_video(task_id))["status"] == "running"
    assert len(requests) == 2


def test_shot_bounds_and_structured_direction():
    shot = {"subject": "Ferry arrives", "framing": "Full shot", "style": "Documentary",
            "lighting": "Dusk", "material": "Weathered steel", "camera": "Pan right"}
    valid = GenerateVideoArgs(shots=[shot] * 8)
    assert valid.shots[0].constructed_prompt().splitlines()[-1] == "Pan right"
    for invalid in ([], [shot] * 9, [{"prompt": "Make a video"}], [{**shot, "duration": 15}],
                    [{**shot, "last_frame_id": "31c0fc62-7659-4836-a512-d17d2d4ea01b"}]):
        with pytest.raises(ValidationError):
            GenerateVideoArgs(shots=invalid)


@pytest.mark.asyncio
async def test_minimax_routes_token_and_pay_as_you_go_keys(monkeypatch):
    from app.providers import voice

    monkeypatch.setattr(minimax.settings, "minimax_api_key", "token-plan")
    monkeypatch.setattr(minimax.settings, "minimax_generation_api_key", "pay-as-you-go")
    monkeypatch.setattr(minimax.settings, "minimax_base_gen_url", "https://gen.example.invalid/v1")
    provider = minimax.MiniMaxClient(base_url="https://chat.example.invalid/v1")
    seen = []

    def handle(request):
        path = request.url.path
        seen.append((f"{request.url.host}{path}", request.headers["Authorization"]))
        if path.endswith("/chat/completions"):
            return httpx.Response(200, json={
                "choices": [{"message": {"role": "assistant", "content": "ready"}, "finish_reason": "stop"}],
                "usage": {},
            })
        if path.endswith("/image_generation"):
            return httpx.Response(200, json={"base_resp": {"status_code": 0}, "data": {"image_base64": ["image"]}})
        if path.endswith("/music_generation"):
            return httpx.Response(200, json={"base_resp": {"status_code": 0}, "data": {"status": 2, "audio": "track"}})
        raise AssertionError(path)

    @asynccontextmanager
    async def pool():
        async with httpx.AsyncClient(transport=httpx.MockTransport(handle)) as client:
            yield client

    monkeypatch.setattr(minimax, "_pooled_client", pool)
    await provider.generate_with_tools(messages=[], tools=[])
    assert await provider.generate_image("ferry") == ["image"]
    await provider.generate_music("harbour")
    assert seen == [
        ("chat.example.invalid/v1/chat/completions", "Bearer token-plan"),
        ("gen.example.invalid/v1/image_generation", "Bearer pay-as-you-go"),
        ("gen.example.invalid/v1/music_generation", "Bearer pay-as-you-go"),
    ]
    assert voice._headers()["Authorization"] == "Bearer pay-as-you-go"
    unavailable = minimax.MiniMaxClient(api_key="token-plan", generation_api_key="")
    with pytest.raises(minimax.MediaGenerationRejected, match="GENERATION_API_KEY"):
        await unavailable.submit_video({}, [])
    assert len(seen) == 3
