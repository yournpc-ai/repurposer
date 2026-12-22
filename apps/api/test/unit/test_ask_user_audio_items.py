"""Unit tests for isolated ask_user audio audition items and direct TOS audio URLs."""

from __future__ import annotations

import importlib
from datetime import UTC, datetime
from types import SimpleNamespace
from unittest.mock import AsyncMock, MagicMock, patch
from uuid import uuid4

import pytest
from fastapi.responses import RedirectResponse, Response
from pydantic import ValidationError

from app.chat.plan_turn import PlanTurn
from app.models.schemas import (
    Brief,
    BriefQuestionItem,
    BriefQuestionOption,
    Option,
    OptionAudioPreview,
    OptionAudioRef,
    PlanAskArgs,
    QuestionPayload,
    QuestionProposal,
    missing_brief_question_items,
)
from app.tools.video import voice_candidates

voices_route = importlib.import_module("app.pipeline.routes.voices")


def _make_turn(db: object, user_id) -> PlanTurn:
    turn = object.__new__(PlanTurn)
    turn.db = db
    turn.user_id = user_id
    return turn


def _mock_db_with_rows(rows: list) -> MagicMock:
    result = MagicMock()
    result.all.return_value = rows
    db = MagicMock()
    db.scalars = AsyncMock(return_value=result)
    return db


def test_option_audio_preview_schema_fields_and_extra_forbid():
    preview = OptionAudioPreview(
        kind="music",
        id="m-1",
        url="https://tos.example.com/music/m-1.mp3",
        title="清晨咖啡",
        duration_seconds=95,
        start_seconds=12.5,
        peaks=[0.1, 0.5, 0.9],
    )
    assert preview.title == "清晨咖啡"
    assert preview.start_seconds == 12.5
    assert preview.peaks == [0.1, 0.5, 0.9]

    with pytest.raises(ValidationError):
        OptionAudioPreview(
            kind="music",
            id="m-1",
            url="https://tos.example.com/music/m-1.mp3",
            unexpected="boom",
        )


@pytest.mark.parametrize("kind", ["choice", "upload", "music", "voice"])
def test_input_kind_accepts_audio_variants_on_all_four_models(kind: str):
    item = BriefQuestionItem(slot="music", question="选配乐", input_kind=kind)
    payload = QuestionPayload(kind="question", question="选配乐", input_kind=kind)
    ask_args = PlanAskArgs(question="选配乐", input_kind=kind)
    proposal = QuestionProposal(question="选配乐", input_kind=kind)
    assert item.input_kind == kind
    assert payload.input_kind == kind
    assert ask_args.input_kind == kind
    assert proposal.input_kind == kind


def test_input_kind_rejects_unknown_variant():
    with pytest.raises(ValidationError):
        BriefQuestionItem(slot="music", question="q", input_kind="video")
    with pytest.raises(ValidationError):
        PlanAskArgs(question="q", input_kind="audio")


def test_grouped_music_and_voice_items_pass_missing_brief_question_items():
    music_id = uuid4()
    voice_id = uuid4()
    args = PlanAskArgs(
        question="先定方向与声音",
        items=[
            BriefQuestionItem(
                slot="production_direction",
                question="画面方向",
                input_kind="choice",
                options=[
                    BriefQuestionOption(id="1", value="warm", label="温暖胶片"),
                ],
            ),
            BriefQuestionItem(
                slot="music",
                question="配乐试听",
                input_kind="music",
                options=[
                    BriefQuestionOption(
                        id="m1",
                        value="track",
                        label="现成曲目",
                        audio_ref=OptionAudioRef(kind="music", id=music_id),
                    ),
                    BriefQuestionOption(id="custom", value="custom", label="定制原创配乐"),
                ],
            ),
            BriefQuestionItem(
                slot="voice_requirements",
                question="音色试听",
                input_kind="voice",
                options=[
                    BriefQuestionOption(
                        id="v1",
                        value="voice",
                        label="沉稳男声",
                        audio_ref=OptionAudioRef(kind="voice", id=voice_id),
                    ),
                    BriefQuestionOption(id="design", value="design", label="设计新音色"),
                ],
            ),
        ],
    )
    missing = missing_brief_question_items(args.items, Brief())
    assert [m.slot for m in missing] == ["production_direction", "music", "voice_requirements"]
    assert [m.input_kind for m in missing] == ["choice", "music", "voice"]


@pytest.mark.asyncio
@pytest.mark.parametrize("bad_kind", ["choice", "upload"])
async def test_hydrate_rejects_audio_ref_in_non_audio_question(bad_kind: str):
    turn = _make_turn(_mock_db_with_rows([]), uuid4())
    opts = [
        Option(
            id="1",
            label="温暖胶片",
            audio_ref=OptionAudioRef(kind="music", id=uuid4()),
        )
    ]
    hydrated, err = await turn._hydrate_option_audio(opts, input_kind=bad_kind)
    assert hydrated == []
    assert err is not None
    assert "Do not mix audio_ref" in err
    turn.db.scalars.assert_not_awaited()


@pytest.mark.asyncio
async def test_hydrate_rejects_mismatched_audio_ref_kind():
    turn = _make_turn(_mock_db_with_rows([]), uuid4())
    voice_opt = [
        Option(id="v1", label="男声", audio_ref=OptionAudioRef(kind="voice", id=uuid4()))
    ]
    hydrated, err = await turn._hydrate_option_audio(voice_opt, input_kind="music")
    assert hydrated == []
    assert err is not None and "input_kind='music'" in err

    music_opt = [
        Option(id="m1", label="配乐", audio_ref=OptionAudioRef(kind="music", id=uuid4()))
    ]
    hydrated2, err2 = await turn._hydrate_option_audio(music_opt, input_kind="voice")
    assert hydrated2 == []
    assert err2 is not None and "input_kind='voice'" in err2


@pytest.mark.asyncio
async def test_hydrate_music_attaches_tos_url_title_start_seconds_and_peaks():
    track_id = uuid4()
    track = SimpleNamespace(
        id=track_id,
        title="Morning Brew",
        file_path="music/morning-brew.mp3",
        duration_seconds=84,
        meta={
            "title_zh": "晨间咖啡",
            "sections": [
                {"name": "intro", "start_seconds": 0.0, "recommended": False},
                {"name": "bad", "start_seconds": True, "recommended": True},
                {"name": "neg", "start_seconds": -3.0, "recommended": True},
                {"name": "hook", "start_seconds": 14.25, "recommended": True},
            ],
            "waveform_peaks": [-0.2, 0.34567, 1.4, True, "x", float("nan")] + [0.5] * 80,
        },
    )
    turn = _make_turn(_mock_db_with_rows([track]), uuid4())
    opts = [
        Option(id="m1", label="晨间咖啡", audio_ref=OptionAudioRef(kind="music", id=track_id)),
        Option(id="custom", label="定制原创配乐"),
    ]
    with patch(
        "app.providers.storage.public_url",
        return_value="https://tos.example.com/music/morning-brew.mp3",
    ):
        hydrated, err = await turn._hydrate_option_audio(opts, input_kind="music")

    assert err is None
    assert len(hydrated) == 2
    preview = hydrated[0].audio
    assert preview is not None
    assert preview.kind == "music"
    assert preview.id == str(track_id)
    assert preview.url == "https://tos.example.com/music/morning-brew.mp3"
    assert preview.title == "晨间咖啡"
    assert preview.duration_seconds == 84
    assert preview.start_seconds == 14.25
    assert preview.peaks is not None
    assert len(preview.peaks) == 72
    assert preview.peaks[:3] == [0.0, 0.3457, 1.0]
    assert hydrated[1].audio is None


@pytest.mark.asyncio
async def test_hydrate_voice_requires_tos_url_and_never_uses_proxy():
    voice_id = uuid4()
    voice = SimpleNamespace(
        id=voice_id,
        name="沉稳男声",
        preview_audio_key="voices/calm-male.mp3",
        reference_audio_key=None,
    )
    turn = _make_turn(_mock_db_with_rows([voice]), uuid4())
    opts = [
        Option(id="v1", label="沉稳男声", audio_ref=OptionAudioRef(kind="voice", id=voice_id)),
        Option(id="design", label="设计新音色"),
    ]
    with patch(
        "app.providers.storage.public_url",
        return_value="https://tos.example.com/voices/calm-male.mp3",
    ):
        hydrated, err = await turn._hydrate_option_audio(opts, input_kind="voice")

    assert err is None
    preview = hydrated[0].audio
    assert preview is not None
    assert preview.kind == "voice"
    assert preview.id == str(voice_id)
    assert preview.url == "https://tos.example.com/voices/calm-male.mp3"
    assert preview.title == "沉稳男声"
    assert preview.start_seconds == 0.0
    assert preview.peaks is None
    assert hydrated[1].audio is None

    with patch("app.providers.storage.public_url", return_value=None):
        failed, fail_err = await turn._hydrate_option_audio(opts, input_kind="voice")
    assert failed == []
    assert fail_err is not None and "no playable TOS preview URL" in fail_err


@pytest.mark.asyncio
async def test_voices_route_uses_direct_tos_url_and_307_redirect():
    now = datetime.now(UTC)
    voice = SimpleNamespace(
        id=uuid4(),
        owner_id=None,
        scope="platform",
        status="ready",
        source_kind="designed",
        name="Narrator",
        description="",
        design_prompt="",
        languages=["en"],
        gender="female",
        age_band="adult",
        tone_tags=["warm"],
        compatible_styles=[],
        provider="minimax",
        provider_voice_id="pv_1",
        preview_audio_key="voices/narrator.mp3",
        reference_audio_key=None,
        use_count=0,
        is_favorite=False,
        created_at=now,
        updated_at=now,
    )

    with patch.object(
        voices_route.storage,
        "public_url",
        return_value="https://tos.example.com/voices/narrator.mp3",
    ):
        resp = voices_route._to_response(voice)
        assert resp.preview_url == "https://tos.example.com/voices/narrator.mp3"

    with patch.object(voices_route.storage, "public_url", return_value=None):
        fallback_resp = voices_route._to_response(voice)
        assert fallback_resp.preview_url == f"/api/v1/voices/{voice.id}/audio"

    with (
        patch.object(voices_route, "get_visible_voice", new=AsyncMock(return_value=voice)),
        patch.object(voices_route.storage, "is_local_storage", return_value=False),
        patch.object(
            voices_route.storage,
            "public_url",
            return_value="https://tos.example.com/voices/narrator.mp3",
        ),
    ):
        redirect = await voices_route.stream_voice_preview_audio(voice.id, MagicMock(), None)
        assert isinstance(redirect, RedirectResponse)
        assert redirect.status_code == 307
        assert redirect.headers["location"] == "https://tos.example.com/voices/narrator.mp3"

    with (
        patch.object(voices_route, "get_visible_voice", new=AsyncMock(return_value=voice)),
        patch.object(voices_route.storage, "is_local_storage", return_value=True),
        patch.object(voices_route.storage, "exists", new=AsyncMock(return_value=True)),
        patch.object(voices_route.storage, "read", new=AsyncMock(return_value=b"ID3")),
    ):
        local_resp = await voices_route.stream_voice_preview_audio(voice.id, MagicMock(), None)
        assert isinstance(local_resp, Response)
        assert local_resp.body == b"ID3"
        assert local_resp.media_type == "audio/mpeg"


def test_voice_candidates_member_payload_uses_direct_tos_url():
    voice = SimpleNamespace(
        id=uuid4(),
        provider_voice_id="pv_2",
        name="Calm Host",
        description="Warm host voice",
        source_kind="designed",
        scope="platform",
        languages=["zh"],
        gender="male",
        age_band="adult",
        tone_tags=["calm"],
        compatible_styles=[],
        use_count=3,
        preview_audio_key="voices/calm-host.mp3",
        reference_audio_key=None,
    )
    with patch.object(
        voice_candidates.storage,
        "public_url",
        return_value="https://tos.example.com/voices/calm-host.mp3",
    ):
        member = voice_candidates._member_payload(voice, duration_s=12)
        assert member["preview_url"] == "https://tos.example.com/voices/calm-host.mp3"

    with patch.object(voice_candidates.storage, "public_url", return_value=None):
        fallback = voice_candidates._member_payload(voice, duration_s=12)
        assert fallback["preview_url"] == f"/api/v1/voices/{voice.id}/audio"
