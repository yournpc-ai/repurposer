"""Chat authoring with saved voices, music, shot narration and timed captions."""

from __future__ import annotations

import io
import json
import math
import wave
from types import SimpleNamespace
from uuid import UUID, uuid4

import httpx
import numpy as np
import pytest

pytestmark = pytest.mark.chat_origin

from app.agents.tool_progress import bind_progress
from app.chat.service import _create_message
from app.config import settings
from app.dependencies import get_current_user, get_current_user_required, get_db
from app.editing.store import content_of
from app.main import app
from app.models import database as database_module
from app.models.tables import (
    CompositionVersion,
    Conversation,
    Music,
    Project,
    User,
)
from app.pipeline.music import (
    GeneratedMusic,
    create_music_from_generation,
    search_music_library,
)
from app.providers import storage
from app.providers import voice as voice_provider
from app.providers.llm.base import ToolGeneration
from app.providers.voice import T2AResult, VoiceDesignResult
from test.support.db_helpers import _project, _user


def _wav_bytes(*, duration_s: float = 2.0, freq: float = 330.0, amplitude: float = 0.2, rate: int = 24000) -> bytes:
    n = int(rate * duration_s)
    t = np.arange(n, dtype=np.float64) / rate
    pcm = np.clip(amplitude * np.sin(2.0 * math.pi * freq * t), -1.0, 1.0)
    samples = (pcm * 32767.0).astype("<i2")
    buf = io.BytesIO()
    with wave.open(buf, "wb") as wf:
        wf.setnchannels(1)
        wf.setsampwidth(2)
        wf.setframerate(rate)
        wf.writeframes(samples.tobytes())
    return buf.getvalue()


class _ScriptedClient:
    model = "test-audio-lib-model-v1"
    capabilities = SimpleNamespace(supports_native_tools=True, supports_streaming=False)

    def __init__(self, generations: list[ToolGeneration]):
        self._generations = list(generations)
        self.calls: list[dict] = []

    async def generate_with_tools(self, **kwargs):
        self.calls.append(kwargs)
        assert self._generations, "Unexpected extra LLM iteration"
        return self._generations.pop(0)


def _api_client(database, user: User):
    async def _override_db():
        async with database() as session:
            yield session

    async def _override_user():
        return user

    app.dependency_overrides[get_db] = _override_db
    app.dependency_overrides[get_current_user_required] = _override_user
    app.dependency_overrides[get_current_user] = _override_user
    return httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app),
        base_url="http://testserver",
    )


@pytest.mark.asyncio
async def test_rest_voices_and_upgraded_music_library_with_duplicate_moods_and_isolation(
    database, tmp_path, monkeypatch
):
    monkeypatch.setattr(database_module, "AsyncSessionLocal", database)
    monkeypatch.setattr(settings, "s3_endpoint_url", f"local://{tmp_path}")
    monkeypatch.setattr(settings, "minimax_generation_api_key", "test-key")

    owner_a_id = await _user(database)
    owner_b_id = await _user(database)

    wav_a = _wav_bytes(duration_s=2.0, freq=260.0)
    wav_b = _wav_bytes(duration_s=2.0, freq=440.0)

    # 1. Upgraded music table accepts multiple tracks sharing the exact same mood!
    async with database() as db:
        m1 = await create_music_from_generation(
            db,
            prompt="Warm editorial piano pulse",
            generated=GeneratedMusic(
                audio_bytes=wav_a, ext="wav", duration_seconds=2, size_bytes=len(wav_a), model="music-2.6-free", generation_id="g1"
            ),
            mood="editorial-warm",
            title="Editorial Piano Pulse",
            user_id=owner_a_id,
            is_public=True,
            tags=["piano", "warm"],
            compatible_styles=["vox_editorial", "swiss_paper"],
            scope="user",
            status="ready",
        )
        m2 = await create_music_from_generation(
            db,
            prompt="Warm acoustic marimba bed",
            generated=GeneratedMusic(
                audio_bytes=wav_b, ext="wav", duration_seconds=2, size_bytes=len(wav_b), model="music-2.6-free", generation_id="g2"
            ),
            mood="editorial-warm",
            title="Acoustic Marimba Bed",
            user_id=owner_a_id,
            is_public=False,
            tags=["marimba", "warm"],
            compatible_styles=["vox_editorial"],
            scope="user",
            status="ready",
        )
        assert m1.mood == "editorial-warm"
        assert m2.mood == "editorial-warm"
        assert m1.lufs is not None and m2.lufs is not None

        # Multi-facet search sees both for owner_a, only public m1 for owner_b
        hits_a = await search_music_library(
            db, owner_id=owner_a_id, style_preset="vox_editorial", mood="editorial-warm"
        )
        hits_b = await search_music_library(
            db, owner_id=owner_b_id, style_preset="vox_editorial", mood="editorial-warm"
        )
        assert {m.id for m in hits_a} == {m1.id, m2.id}
        assert {m.id for m in hits_b} == {m1.id}
        by_ids = await search_music_library(db, owner_id=owner_b_id, ids=[str(m1.id), str(m2.id)])
        assert [m.id for m in by_ids] == [m1.id]

    from test.support.chat_http import tool_result
    from test.support.db_helpers import bind_test_database

    bind_test_database(monkeypatch, database)
    project = await _project(database, owner_b_id)
    placed, _ = await tool_result(database, monkeypatch, owner_b_id, project, "Place the public music.",
                                  "insert_audio", {"music_id": str(m1.id), "start_seconds": 0},
                                  operation="app.chat.editor.edit_clip", explicit_operation=True)
    audio, = placed["audio_clips"]
    assert audio["clip_id"] and "onsets" in audio["audio_profile"]
    async with database() as db:
        assert (await db.get(Music, m1.id)).use_count == 1

    # 2. REST endpoints: /api/v1/voices/design, /api/v1/voices, /api/v1/voices/{id}/audio, /api/v1/music
    designed_audio = _wav_bytes(duration_s=1.0, freq=300.0)
    monkeypatch.setattr(
        voice_provider,
        "design_voice",
        lambda prompt, preview_text, **kw: VoiceDesignResult(
            voice_id="vd_rest_founder_01",
            trial_audio=designed_audio,
            trace_id="tr-rest-1",
        ),
    )

    async with database() as db:
        user_a = await db.get(User, owner_a_id)
        user_b = await db.get(User, owner_b_id)

    try:
        async with _api_client(database, user_a) as client_a:
            resp = await client_a.post(
                "/api/v1/voices/design",
                json={
                    "name": "Founder Warm EN",
                    "prompt": "Warm confident founder voice",
                    "preview_text": "Welcome to Rookie Cut.",
                    "languages": ["en"],
                    "tone_tags": ["warm", "founder"],
                    "compatible_styles": ["vox_editorial"],
                },
            )
            assert resp.status_code == 201, resp.text
            voice_data = resp.json()
            assert voice_data["provider_voice_id"] == "vd_rest_founder_01"
            assert voice_data["scope"] == "user"
            from app.chat.perception.executes import SearchVoicesParams, search_voices
            from app.editing.catalog import VOICE_CATALOG
            from types import SimpleNamespace

            stock_id = VOICE_CATALOG[0]["voice_id"]
            lookup = SearchVoicesParams(ids=[voice_data["id"], stock_id], categories=["minimax_design", "stock"])
            async with database() as db:
                owner_results = await search_voices(db, SimpleNamespace(user_id=owner_a_id), lookup)
                other_results = await search_voices(db, SimpleNamespace(user_id=owner_b_id), lookup)
            assert voice_data["id"] in owner_results and stock_id in owner_results
            assert voice_data["id"] not in other_results and stock_id in other_results
            assert voice_data["preview_url"] == f"/api/v1/voices/{voice_data['id']}/audio"

            list_resp = await client_a.get("/api/v1/voices", params={"language": "en", "style_preset": "vox_editorial"})
            assert list_resp.status_code == 200
            assert any(item["id"] == voice_data["id"] for item in list_resp.json())

            audio_resp = await client_a.get(f"/api/v1/voices/{voice_data['id']}/audio")
            assert audio_resp.status_code == 200
            assert audio_resp.content == designed_audio

            music_resp = await client_a.get("/api/v1/music")
            assert music_resp.status_code == 200
            music_items = music_resp.json()
            m1_json = next(item for item in music_items if item["id"] == str(m1.id))
            assert m1_json["scope"] == "user"
            assert m1_json["status"] == "ready"
            assert m1_json["tags"] == ["piano", "warm"]
            assert m1_json["compatible_styles"] == ["vox_editorial", "swiss_paper"]
            assert m1_json["instrumental"] is True
            assert m1_json["lufs"] is not None
            assert m1_json["use_count"] == 1

        # Privacy check: user_b MUST NOT see or stream user_a's private voice!
        async with _api_client(database, user_b) as client_b:
            list_b = await client_b.get("/api/v1/voices")
            assert list_b.status_code == 200
            assert all(item["id"] != voice_data["id"] for item in list_b.json())

            audio_b = await client_b.get(f"/api/v1/voices/{voice_data['id']}/audio")
            assert audio_b.status_code == 404
    finally:
        app.dependency_overrides.clear()






@pytest.mark.asyncio
@pytest.mark.parametrize("needs_review", [False, True])
async def test_align_recording_word_axis_drives_narration_and_insert_text(database, tmp_path, monkeypatch, needs_review):
    from test.support.chat_http import tool_result
    from app.editing.edits import apply_ops
    from app.editing.narration_audio import aligned_dialogue_ops
    from app.editing.revisions import text_safe_layout
    from app.editing.schemas import CompositionContent
    from app.editing.store import apply_composition_edits
    from app.models.tables import Asset, AssetType, NarrationAlignment
    from app.tools.video import alignment_store

    monkeypatch.setattr(database_module, "AsyncSessionLocal", database)
    monkeypatch.setattr(settings, "s3_endpoint_url", f"local://{tmp_path}")
    script = "Keep every word on its measured beat, and give each phrase its own readable line."
    axis = [{"word": w, "start": i / 5, "end": i / 5 + 0.1} for i, w in enumerate(script.split())]
    sentences = [script]
    if needs_review:
        sentences.append("Unknown syllables.")
        script = " ".join(sentences)
    monkeypatch.setattr("app.providers.asr.transcribe", lambda path: {"words": axis})
    wait = alignment_store.wait_for_alignment

    async def run_worker(**request):
        async with database() as session:
            claim = await alignment_store.claim_pending_alignment(session)
        assert claim and claim[0] == request["alignment_id"]
        await alignment_store.process_narration_alignment(*claim)
        return await wait(**request)

    monkeypatch.setattr(alignment_store, "wait_for_alignment", run_worker)
    owner = await _user(database)
    project_id = await _project(database, owner)
    await storage.save("audio/recording.wav", _wav_bytes(duration_s=4), content_type="audio/wav")
    async with database() as db:
        asset = Asset(user_id=owner, project_id=project_id, type=AssetType.AUDIO, file_url="audio/recording.wav")
        chat = Conversation(user_id=owner, project_id=project_id)
        db.add_all([asset, chat])
        await db.commit()
        read, _ = await tool_result(
            database, monkeypatch, owner, project_id, "Align the uploaded recording to this script.",
            "align_recording", {"audio_asset_id": str(asset.id), "text": script},
            conversation_id=str(chat.id), mentions=[{"type": "asset", "id": str(asset.id), "label": "Recording"}],
            operation="app.chat.video_turn_seats.align_recording_seat",
        )
        facts = json.loads(read.text)
        assert facts["status"] == ("ALIGNED" if needs_review else "READY")
        assert facts["actual_duration_seconds"] == 4
        assert [cue["text"] for cue in facts["cues"]] == sentences
        row = await db.get(NarrationAlignment, UUID(facts["alignment_id"]))
        assert row.payload["sentences"][0]["semantics"] is None
        assert row.payload["sentences"][-1]["status"] == ("review_required" if needs_review else "aligned")
        await alignment_store.ready_alignment(db, owner_id=owner, alignment_id=row.id)
        content = CompositionContent(settings={"width": 1280, "height": 720})
        ops = aligned_dialogue_ops(
            content, clip_id="clp_dialogue_intro", start_ticks=0, end_ticks=360000, captions=True,
            snapshot_id=row.audio_snapshot_id, snapshot_digest=row.audio_digest, alignment=row,
        )
        content = apply_ops(content, ops, {row.audio_snapshot_id: row.audio_digest})
        captions = next(t.clips for t in content.timeline.tracks if t.role == "caption")
        assert len(captions) > 1
        # Each caption ends on its own word boundary. Punctuation at these
        # boundaries is hidden in display text, never in the aligned script.
        assert " ".join(c.object.text for c in captions) == script.translate(str.maketrans("", "", ",."))
        assert " ".join(cue["text"] for cue in facts["cues"]) == script
        for c in captions:
            assert c.object.layout == text_safe_layout(1280, 720, "bottom", role="caption")
            assert c.object.caption.narration_alignment_id == row.id
            assert c.range == c.object.caption.source_range
        comp, version, _ = await apply_composition_edits(db, owner_id=owner, origin_project_id=project_id, content=content)
        await db.commit()
        result, _ = await tool_result(
            database, monkeypatch, owner, project_id, "Caption the recording with measured karaoke text.",
            "insert_text", {"from_audio_clip_id": "clp_dialogue_intro", "preset_id": "karaoke_focus"},
            conversation_id=str(chat.id), call_id="measured_captions", operation="app.chat.editor.edit_clip",
        )
        assert result["text_summary"]["karaoke_clips"] == len(captions)
        updated = content_of(await db.get(CompositionVersion, UUID(result["version_id"])))
        inserted = [c for t in updated.timeline.tracks for c in t.clips if c.clip_id in result["text_summary"]["clip_ids"]]
        assert [(c.range, c.object.text) for c in inserted] == [(c.range, c.object.text) for c in captions]


@pytest.mark.asyncio
async def test_uploaded_audio_freezes_asr_words_for_caption_insertion(database, tmp_path, monkeypatch):
    from app.chat.editor import _resolve_aligned_caption_cues
    from app.editing.schemas import AudioObject, Clip, CompositionContent, TimeRange
    from app.models.tables import Asset, AssetType
    from app.tools.video.preparation import snapshot_audio_asset

    monkeypatch.setattr(settings, "s3_endpoint_url", f"local://{tmp_path}")
    owner = await _user(database)
    project_id = await _project(database, owner)
    script = "One measured phrase ends here, then the next one follows the silence."
    axis = [{"word": " " + w, "start": i * 0.25, "end": i * 0.25 + 0.125} for i, w in enumerate(script.split())]
    await storage.save("audio/upload.wav", _wav_bytes(duration_s=4), content_type="audio/wav")
    async with database() as db:
        asset = Asset(user_id=owner, project_id=project_id, type=AssetType.AUDIO, file_url="audio/upload.wav")
        db.add(asset)
        await db.flush()
        original = await snapshot_audio_asset(db, asset, owner_id=owner)
        asset.meta = {"words": axis}
        measured = await snapshot_audio_asset(db, asset, owner_id=owner)
        assert measured.id != original.id and measured.digest == original.digest
        assert "words" not in original.meta and measured.meta["words"] == axis
        assert (await snapshot_audio_asset(db, asset, owner_id=owner)).id == measured.id
        content = CompositionContent(settings={"width": 1280, "height": 720})
        window = TimeRange(start=0, end=measured.duration_ticks)
        clip = Clip(clip_id="recording", range=window, object=AudioObject(kind="audio", object_id="vo"),
                    source={"snapshot_id": measured.id, "snapshot_digest": measured.digest, "source_range": window})
        cues = await _resolve_aligned_caption_cues(db, await db.get(Project, project_id), content, clip)
        assert len(cues) >= 2 and " ".join(c["text"] for c in cues) == "One measured phrase ends here then the next one follows the silence"
        for cue in cues:
            assert cue["caption"].alignment == "faster-whisper-source-v1"
            assert cue["caption"].snapshot_id == measured.id
            assert cue["word_timings"][-1]["end_s"] == (cue["output_end"] - cue["output_start"]) / 90000


@pytest.mark.asyncio
@pytest.mark.parametrize("price_scale,film", [(1, False), (1000, False), (1000, True)])
async def test_continuous_voice_job_produces_timed_audio_and_caches_voice_settings(database, tmp_path, monkeypatch, price_scale, film):
    from app.chat import editor_media
    from app.chat.editor import GenerateVoiceArgs
    from app.models.tables import MediaJob, Message
    from app.pipeline import media_jobs
    from app.platform.billing import get_or_create_wallet
    from app.tools.video import alignment_store
    from test.support.db_helpers import bind_test_database

    bind_test_database(monkeypatch, database)
    monkeypatch.setattr(settings, "s3_endpoint_url", f"local://{tmp_path}")
    # A short uncached utterance can legitimately round to zero credits.
    from app.platform import configs

    monkeypatch.setitem(configs._cache, "credits.per_cost_usd", price_scale)
    script = "Go then repeat, 18 wins. Go again."
    voice = GenerateVoiceArgs(text=script, language="en", speed=1.15, emotion="calm")
    calls = []

    def synth(text, voice_id, language, speed, *, emotion):
        calls.append((text, language, speed, emotion))
        return T2AResult(audio=_wav_bytes(duration_s=6), subtitle_file="https://example.test/cues",
                         usage_characters=len(text), trace_id="continuous")

    def sentence(text, tokens):
        return {"text": text, "time_begin": tokens[0][1], "time_end": tokens[-1][2],
                "words": [{"word": w, "time_begin": s, "time_end": e} for w, s, e in tokens]}

    cues = [sentence("Go then repeat, 18 wins.", [
        ("Go", 400, 595), ("then", 700, 920), ("repeat", 1100, 1410),
        ("18", 1600, 1780), ("wins", 2050, 2120),
    ]), sentence("Go again.", [("Go", 5000, 5300), ("again", 5480, 5800)])]
    monkeypatch.setattr(voice_provider, "synthesize_detailed", synth)
    monkeypatch.setattr(voice_provider, "fetch_subtitle_cues", lambda *a, **kw: cues)
    wait_alignment = alignment_store.wait_for_alignment

    async def read_alignment(**kwargs):
        return await wait_alignment(**{**kwargs, "budget_seconds": 0})

    monkeypatch.setattr(alignment_store, "wait_for_alignment", read_alignment)

    async def consume(receipt, **kwargs):
        async with database() as db:
            job_id, token = await media_jobs.claim_media(db, "generate_voice")
            assert str(job_id) == receipt.intent["media_job"]
            job = await db.get(MediaJob, job_id)
            assert job.request == voice.model_dump()
            assert (job.authorized_credits > 0) == (price_scale == 1000)
            assert receipt.intent["tts_characters"] == len(script)
        await media_jobs.execute_media(job_id, token)
        async with database() as db:
            receipt = await db.get(Message, receipt.id)
            facts = receipt.intent["media_result"]
            assert facts["status"] == "available", facts
            from app.chat.turn_projection import project_turn

            live = project_turn(opening, [opening, receipt], latest=True, outputs={}, jobs={}, feedback={})
            if film:
                assert not live.get("delivery")
                assert live["work"]["items"][-1]["calls"][-1]["receipt"]["role"] == "narration"
                assert not receipt.blocks and facts["delivered_to_chat"] is False
                assert receipt.intent["silent_chat_receipt"] and receipt.content == ""
                return receipt
            assert set(facts) == {"status", "project_id", "role", "snapshot_id", "digest", "duration_seconds",
                                  "analysis_digest", "peak", "cache_hit", "added_to_composition", "alignment_id",
                                  "text", "language", "voice_id", "charged_credits", "reserved_credits"}
            block, = receipt.blocks
            assert live["delivery"]["blocks"][0]["block"] == block
            assert block["kind"] == "audio_playback"
            assert set(block["items"][0]) == {"snapshot_id", "digest", "duration_seconds", "role", "scene_id",
                                              "title", "peaks", "analysis_digest"}
            return receipt

    monkeypatch.setattr(editor_media, "wait_for_media_result", consume)
    owner = await _user(database, settings={"confirm_execution": "auto", "confirm_credits": "never"})
    project_id = await _project(database, owner)
    async with database() as db:
        project = await db.get(Project, project_id)
        wallet = await get_or_create_wallet(db, owner)
        wallet.balance = 100
        conv = Conversation(user_id=owner, project_id=project_id)
        db.add(conv)
        await db.commit()
        opening = await _create_message(db, conv.id, "user", "Record the narration")
        if film:
            from app.chat.creative_review import Review

            opening.content = "Make the film from the final script."
            Review(status="direct", basis={
                "project_id": project_id, "work_id": project_id, "conversation_id": conv.id,
                "exception": "final_script", "exception_by": opening.id,
            }).stamp(opening)
        opening.turn_state = "in_flight"
        await db.commit()
        turn = SimpleNamespace(db=db, project=project, user_id=owner, conversation_id=conv.id,
                               turn_id=opening.id, text=opening.content, on_row_append=None)
        with bind_progress("record-continuous", None):
            observation = await editor_media.generate_media(turn, "generate_voice", voice, None, None)
        facts = json.loads(observation.text)
        assert facts["delivered_to_chat"] is (not film)
        assert facts["word_cues"] == [{"text": "Go then repeat, 18 wins.", "start_s": 0.4, "end_s": 2.12},
                                      {"text": "Go again.", "start_s": 5, "end_s": 5.8}]
        assert calls == [(script, "en", 1.15, "calm")]
        for params, cached in [(voice.model_dump(), True), ({**voice.model_dump(), "speed": 1}, False),
                               ({**voice.model_dump(), "emotion": "happy"}, False)]:
            quote = await media_jobs.media_quote(db, "generate_voice", params, project=project)
            assert quote.tts_characters == (0 if cached else len(script))
            assert (quote.total[1] == 0) == (cached or price_scale == 1)
            assert "tts_characters" not in quote.model_dump()

        from test.support.db_helpers import timeline_edit

        axis = [{"word": w["word"], "start": w["time_begin"] / 1000, "end": w["time_end"] / 1000}
                for cue in cues for w in cue["words"]]
        monkeypatch.setattr("app.providers.asr.transcribe", lambda path: {"words": axis})
        async with database() as session:
            claim = await alignment_store.claim_pending_alignment(session)
        assert claim and str(claim[0]) == facts["alignment_id"]
        await alignment_store.process_narration_alignment(*claim)
        placement = await timeline_edit(db, turn, "insert_audio", {
            "role": "dialogue", "snapshot_id": facts["snapshot_id"], "alignment_id": facts["alignment_id"],
            "start_seconds": 0,
        }, call_id="place-recording")
        clip, = placement["audio_clips"]
        captions = await timeline_edit(db, turn, "insert_text", {"from_audio_clip_id": clip["clip_id"]},
                                       call_id="caption-recording")
        saved = content_of(await db.get(CompositionVersion, UUID(captions["version_id"])))
        assert len(saved.scenes) == 1
        assert len([c for track in saved.timeline.tracks if track.role == "caption" for c in track.clips]) == 2
