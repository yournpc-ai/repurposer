"""Layer 1A Chat-Origin integration tests for voice/music candidates and verbatim TTS-subtitle sync."""

from __future__ import annotations

import io
import json
import math
import struct
import wave
from types import SimpleNamespace
from uuid import UUID, uuid4

from test.support.chat_http import bare_reply
import pytest

pytestmark = pytest.mark.chat_origin
from httpx import ASGITransport, AsyncClient

from app.chat.intent import intent_router
from app.config import settings
from app.dependencies import get_current_user, get_current_user_required, get_db
from app.main import app
from app.models import database as database_module
from app.models.tables import Message, Project, User, Voice
from app.pipeline.music import GeneratedMusic, create_music_from_generation
from app.pipeline.voices import voice_reference_key
from app.providers import storage
from app.tools.video.voice_candidates import VoiceCandidateError, select_voice_candidate


def _wav_bytes(duration_s: float = 1.6, sample_rate: int = 16000, freq: float = 330.0) -> bytes:
    n_samples = int(duration_s * sample_rate)
    buf = io.BytesIO()
    with wave.open(buf, "wb") as wf:
        wf.setnchannels(1)
        wf.setsampwidth(2)
        wf.setframerate(sample_rate)
        frames = bytearray()
        for i in range(n_samples):
            val = int(32767 * 0.2 * math.sin(2.0 * math.pi * freq * i / sample_rate))
            frames.extend(struct.pack("<h", val))
        wf.writeframes(bytes(frames))
    return buf.getvalue()


def _parse_sse_events(body: str) -> list[tuple[str, dict]]:
    events: list[tuple[str, dict]] = []
    event_name = None
    data_lines: list[str] = []
    for raw_line in body.splitlines():
        line = raw_line.strip("\r")
        if line.startswith("event:"):
            event_name = line[len("event:") :].strip()
        elif line.startswith("data:"):
            data_lines.append(line[len("data:") :].strip())
        elif line == "":
            if event_name and data_lines:
                try:
                    payload = json.loads("\n".join(data_lines))
                except json.JSONDecodeError:
                    payload = {"raw": "\n".join(data_lines)}
                events.append((event_name, payload))
            event_name = None
            data_lines = []
    if event_name and data_lines:
        try:
            payload = json.loads("\n".join(data_lines))
        except json.JSONDecodeError:
            payload = {"raw": "\n".join(data_lines)}
        events.append((event_name, payload))
    return events


async def _make_user_and_project(database, name: str = "tester") -> tuple[User, Project]:
    async with database() as db:
        user = User(email=f"{name}-{uuid4().hex[:8]}@example.test", name=name)
        db.add(user)
        await db.flush()
        project = Project(user_id=user.id, title=f"{name} project")
        db.add(project)
        await db.commit()
        await db.refresh(user)
        await db.refresh(project)
        return user, project


def _api_client(database, user: User) -> AsyncClient:
    async def _override_db():
        async with database() as session:
            yield session

    async def _override_user():
        return user

    app.dependency_overrides[get_db] = _override_db
    app.dependency_overrides[get_current_user] = _override_user
    app.dependency_overrides[get_current_user_required] = _override_user
    return AsyncClient(transport=ASGITransport(app=app), base_url="http://test")


class _ScriptedClient:
    model = "test-voice-candidates-model-v1"
    capabilities = SimpleNamespace(supports_native_tools=True, supports_streaming=False)

    def __init__(self, handler):
        self._handler = handler
        self.calls: list[dict] = []

    async def generate_with_tools(self, **kwargs):
        self.calls.append(kwargs)
        return await self._handler(len(self.calls), kwargs)

    async def generate_stream_with_tools(self, **kwargs):
        gen = await self.generate_with_tools(**kwargs)
        on_delta = kwargs.get("on_delta")
        if on_delta is not None and gen.content:
            await on_delta(gen.content)
        return gen


@pytest.mark.asyncio
async def test_chat_origin_voice_and_music_candidates_sse_selection_and_isolation(
    database, tmp_path, monkeypatch
):
    """Search, audition and select through the current QuestionDock. Check historical candidate isolation too."""
    monkeypatch.setattr(database_module, "AsyncSessionLocal", database)
    monkeypatch.setattr("app.tools.project_context.AsyncSessionLocal", database)
    monkeypatch.setattr("app.chat.conversation_context.AsyncSessionLocal", database)
    monkeypatch.setattr("app.chat.editor.AsyncSessionLocal", database)
    monkeypatch.setattr("app.chat.editor_media.AsyncSessionLocal", database)
    monkeypatch.setattr("app.tools.video.design.AsyncSessionLocal", database)
    monkeypatch.setattr("app.tools.video.music_preparation.AsyncSessionLocal", database)
    monkeypatch.setattr("app.tools.world.AsyncSessionLocal", database)
    monkeypatch.setattr(settings, "s3_endpoint_url", f"local://{tmp_path}")

    user_a, project_a = await _make_user_and_project(database, "owner-a")
    user_b, project_b = await _make_user_and_project(database, "owner-b")

    voice_wav = _wav_bytes(duration_s=3.0, freq=300.0)
    bgm_wav = _wav_bytes(duration_s=4.0, freq=220.0)

    # Seed: 1 private voice owned by user_a, 1 curated platform voice, 1 private voice owned by user_b, and 1 enriched BGM
    async with database() as db:
        v_private_a_id = uuid4()
        key_a = voice_reference_key(v_private_a_id)
        await storage.save(key_a, voice_wav, content_type="audio/wav")
        v_private_a = Voice(
            id=v_private_a_id,
            owner_id=user_a.id,
            scope="user",
            status="ready",
            source_kind="minimax_design",
            name="OxValue Institutional Baritone",
            description="Calm British institutional narrator.",
            languages=["en"],
            gender="male",
            age_band="35-45",
            tone_tags=["authoritative", "institutional"],
            compatible_styles=["institutional_dark"],
            provider="minimax",
            provider_voice_id="vd_oxvalue_baritone",
            reference_audio_key=key_a,
            preview_audio_key=key_a,
            use_count=3,
            meta={"duration_seconds": 3},
        )

        v_platform_id = uuid4()
        key_p = voice_reference_key(v_platform_id)
        await storage.save(key_p, voice_wav, content_type="audio/wav")
        v_platform = Voice(
            id=v_platform_id,
            owner_id=None,
            scope="platform",
            status="curated",
            source_kind="minimax_stock",
            name="Curated Studio Narrator",
            description="Platform curated studio voice.",
            languages=["en"],
            gender="female",
            age_band="28-38",
            tone_tags=["warm", "documentary"],
            compatible_styles=["institutional_dark", "swiss_paper"],
            provider="minimax",
            provider_voice_id="English_Graceful_Lady",
            reference_audio_key=key_p,
            preview_audio_key=key_p,
            use_count=5,
            meta={"duration_seconds": 3},
        )

        v_private_b_id = uuid4()
        key_b = voice_reference_key(v_private_b_id)
        await storage.save(key_b, voice_wav, content_type="audio/wav")
        v_private_b = Voice(
            id=v_private_b_id,
            owner_id=user_b.id,
            scope="user",
            status="ready",
            source_kind="minimax_clone",
            name="Secret User B Clone",
            description="Private cloned voice of user B.",
            languages=["en"],
            gender="male",
            age_band="30-40",
            tone_tags=["authoritative"],
            compatible_styles=["institutional_dark"],
            provider="minimax",
            provider_voice_id="clone_user_b_secret",
            reference_audio_key=key_b,
            preview_audio_key=key_b,
            use_count=0,
        )

        db.add_all([v_private_a, v_platform, v_private_b])
        await db.flush()

        bgm_row = await create_music_from_generation(
            db,
            prompt="Minimal institutional pulse underscore, 108 BPM",
            generated=GeneratedMusic(
                audio_bytes=bgm_wav,
                ext="wav",
                duration_seconds=4,
                size_bytes=len(bgm_wav),
                model="studio-synth-v2",
                generation_id="synth-inst-108",
                extra_meta={"bpm": 108, "style": "institutional"},
            ),
            mood="institutional-pulse",
            title="OxValue Institutional Pulse",
            user_id=user_a.id,
            is_public=True,
            tags=["institutional", "pulse"],
            compatible_styles=["institutional_dark"],
            scope="platform",
            status="curated",
        )
        bgm_row.use_count = 2
        await db.commit()

    from test.support.chat_http import tool
    from app.tools.video.voice_candidates import show_voice_candidate_set
    from app.tools.video.music_candidates import show_music_candidate_set

    async def _turn1_handler(step: int, kwargs: dict):
        if step == 1:
            return tool("search_voices", {"language": "en", "style_preset": "institutional_dark"})
        if step == 2:
            return tool("search_music", {"style_preset": "institutional_dark"})
        if step == 3:
            return tool("ask_user", {"question": "Which sample do you prefer?", "options": [
                {"id": "voice", "label": "OxValue", "audio_ref": {"kind": "voice", "id": str(v_private_a_id)}},
                {"id": "music", "label": "Pulse", "audio_ref": {"kind": "music", "id": str(bgm_row.id)}},
            ]}, "Compare these samples.")
        return bare_reply("You chose OxValue.")

    llm = _ScriptedClient(_turn1_handler)
    monkeypatch.setattr(intent_router, "client", llm)
    conversation_id = None
    try:
        async with _api_client(database, user_a) as client_a:
            resp = await client_a.post(
                "/api/v1/chat",
                headers={"Accept": "text/event-stream"},
                json={
                    "project_id": str(project_a.id),
                    "message": "Show me institutional dark voice and music candidates to audition.",
                },
            )
            assert resp.status_code == 200, resp.text
            sse_events = _parse_sse_events(resp.text)

            for ev_name, payload in sse_events:
                if ev_name == "conversation" and payload.get("conversation_id"):
                    conversation_id = payload["conversation_id"]
                elif payload.get("conversation_id") and conversation_id is None:
                    conversation_id = payload["conversation_id"]

            turn = sse_events[-1][1]["turn"]
            dock = turn["active_dock"]
            samples = [opt["audio"] for opt in dock["question"]["options"]]
            assert [(m["kind"], m["id"]) for m in samples] == [
                ("voice", str(v_private_a_id)), ("music", str(bgm_row.id))
            ]
            assert samples[0]["url"] == f"/api/v1/voices/{v_private_a_id}/audio" and samples[1]["url"]
            observed = {m["name"]: m["content"] for call in llm.calls for m in call["messages"]
                        if m.get("role") == "tool"}
            assert str(v_private_a_id) in observed["search_voices"]
            assert str(v_platform_id) in observed["search_voices"]
            assert str(v_private_b_id) not in observed["search_voices"]
            assert str(bgm_row.id) in observed["search_music"]
            path = f"/api/v1/chat/messages/{dock['id']}/answer"
            resp2 = await client_a.post(path, json={"kind": "option", "option_id": "voice"})
            assert resp2.status_code == 200, resp2.text
            assert not resp2.json()["turn"]["active_dock"]
            history = await client_a.get(f"/api/v1/chat/conversations/{conversation_id}")
            assert history.status_code == 200
            assert "You chose OxValue." in history.text
            async with database() as db:
                question = await db.get(Message, UUID(dock["id"]))
                assert question.answer["option_id"] == "voice"
                vset = await show_voice_candidate_set(db, owner_id=user_a.id, language="en", style_preset="institutional_dark")
                mset = await show_music_candidate_set(db, owner_id=user_a.id, style_preset="institutional_dark")
            voice_set_id = vset["candidate_set_id"]
            assert vset["asset_id"] is None
            v_ids = {m["voice_id"] for m in vset["members"]}
            assert str(v_private_a_id) in v_ids
            assert str(v_platform_id) in v_ids
            # Owner isolation: user_b's private cloned voice MUST NOT appear!
            assert str(v_private_b_id) not in v_ids

            member_a = next(m for m in vset["members"] if m["voice_id"] == str(v_private_a_id))
            assert member_a["provider"] == "voice_library"
            assert member_a["provider_id"] == str(v_private_a_id)
            assert member_a["provider_voice_id"] == "vd_oxvalue_baritone"
            assert member_a["title"] == "OxValue Institutional Baritone"
            assert member_a["source_kind"] == "minimax_design"
            assert member_a["scope"] == "user"
            assert member_a["languages"] == ["en"]
            assert member_a["gender"] == "male"
            assert member_a["age_band"] == "35-45"
            assert member_a["tone_tags"] == ["authoritative", "institutional"]
            assert member_a["compatible_styles"] == ["institutional_dark"]
            assert member_a["use_count"] == 3
            assert member_a["preview_url"] == f"/api/v1/voices/{v_private_a_id}/audio"
            assert member_a["start"] == 0 and member_a["end"] == 3

            # Enriched music_set assertions
            assert len(mset["members"]) == 1
            mm = mset["members"][0]
            assert mm["bpm"] == 108
            assert mm["lufs"] is not None
            assert mm["compatible_styles"] == ["institutional_dark"]
            assert mm["tags"] == ["institutional", "pulse"]
            assert mm["mood"] == "institutional-pulse"
            assert mm["scope"] == "platform"
            assert mm["status"] == "curated"
            assert mm["instrumental"] is True
            assert mm["use_count"] == 2

            all_logged = [vset, mset]
            idx_a = next(i for i, m in enumerate(vset["members"]) if m["voice_id"] == str(v_private_a_id))
            async with database() as db:
                selected = await select_voice_candidate(db, owner_id=user_a.id, events=all_logged,
                    candidate_set_id=UUID(voice_set_id), member_index=idx_a)
                assert selected["provider_voice_id"] == "vd_oxvalue_baritone"
            # Direct owner-isolation verification on select_voice_candidate:
            # user_b MUST NOT be able to select user_a's private voice even with the voice_set event!
            async with database() as db:
                with pytest.raises(VoiceCandidateError, match="no longer accessible"):
                    await select_voice_candidate(
                        db,
                        owner_id=user_b.id,
                        events=all_logged,
                        candidate_set_id=UUID(voice_set_id),
                        member_index=idx_a,
                    )
    finally:
        app.dependency_overrides.clear()
