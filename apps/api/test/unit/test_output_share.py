from __future__ import annotations

import importlib
from types import SimpleNamespace
from unittest.mock import AsyncMock, MagicMock
from uuid import uuid4

import pytest
from fastapi import HTTPException, Response

outputs_route = importlib.import_module("app.pipeline.routes.outputs")


@pytest.mark.asyncio
async def test_create_output_share_generates_and_reuses_token(monkeypatch):
    user_id = uuid4()
    project_id = uuid4()
    output_id = uuid4()
    video_key = f"{user_id}/projects/{project_id}/outputs/{output_id}.mp4"
    output = SimpleNamespace(
        id=output_id,
        project_id=project_id,
        work_id=uuid4(),
        files={"video": video_key},
        publishing={},
        payload={"title": "Skillin Launch Promo", "duration": 25.0},
        render_spec={"width": 1080, "height": 1920},
    )

    db = MagicMock()
    db.commit = AsyncMock()
    meta_result = MagicMock()
    meta_result.first.return_value = ("Skillin Project", "Skillin · 25s Vertical")
    db.execute = AsyncMock(return_value=meta_result)

    monkeypatch.setattr(outputs_route, "get_output_for_user", AsyncMock(return_value=output))
    monkeypatch.setattr(outputs_route, "matches_export_location", lambda *a, **kw: True)
    monkeypatch.setattr(
        outputs_route,
        "ensure_output_poster",
        AsyncMock(return_value=f"{user_id}/projects/{project_id}/outputs/poster.jpg"),
    )
    monkeypatch.setattr(
        outputs_route,
        "resolve_stored_url",
        lambda key: f"https://cdn.example.com/{key}" if key else None,
    )

    user = SimpleNamespace(id=user_id)
    first = await outputs_route.create_output_share(output_id=output_id, db=db, current_user=user)
    assert first.output_id == output_id
    assert first.share_path == f"/v/{first.share_token}"
    assert first.title == "Skillin Launch Promo"
    assert first.video_url.endswith(f"{output_id}.mp4")
    assert first.poster_url == f"https://cdn.example.com/{user_id}/projects/{project_id}/outputs/poster.jpg"
    assert db.commit.await_count == 1

    # Idempotent reuse without regenerate
    second = await outputs_route.create_output_share(output_id=output_id, db=db, current_user=user)
    assert second.share_token == first.share_token
    assert db.commit.await_count == 1

    # Explicit regeneration rotates token
    rotated = await outputs_route.create_output_share(
        output_id=output_id, db=db, regenerate=True, current_user=user
    )
    assert rotated.share_token != first.share_token
    assert db.commit.await_count == 2


@pytest.mark.asyncio
async def test_get_shared_output_returns_public_fields_and_rejects_bad_token(monkeypatch):
    db = MagicMock()
    response = Response()
    with pytest.raises(HTTPException) as exc_info:
        await outputs_route.get_shared_output("bad token!", db=db, response=response)
    assert exc_info.value.status_code == 404

    output = SimpleNamespace(
        id=uuid4(),
        project_id=uuid4(),
        work_id=uuid4(),
        files={"video": "exports/demo.mp4"},
        publishing={
            "share_token": "Ab3kX9mP2qR7vN1w",
            "share_poster_key": "exports/demo.jpg",
            "shared_at": "2026-12-15T00:00:00+00:00",
        },
        payload={"duration_seconds": 23.0},
        render_spec={"width": 1080, "height": 1920},
    )
    row_result = MagicMock()
    row_result.first.return_value = (output, "Own Page", "own.page · 23s Promo")
    db.execute = AsyncMock(return_value=row_result)
    monkeypatch.setattr(
        outputs_route,
        "resolve_stored_url",
        lambda key: f"https://cdn.example.com/{key}" if key else None,
    )

    result = await outputs_route.get_shared_output("Ab3kX9mP2qR7vN1w", db=db, response=response)
    assert result.title == "own.page · 23s Promo"
    assert result.video_url == "https://cdn.example.com/exports/demo.mp4"
    assert result.poster_url == "https://cdn.example.com/exports/demo.jpg"
    assert result.duration_seconds == 23.0
    assert result.aspect == "9:16"
    assert response.headers["Cache-Control"] == "public, max-age=60"


@pytest.mark.asyncio
async def test_revoke_output_share_clears_token(monkeypatch):
    user_id = uuid4()
    output_id = uuid4()
    output = SimpleNamespace(
        id=output_id,
        publishing={"share_token": "Ab3kX9mP2qR7vN1w", "shared_at": "2026-12-15T00:00:00+00:00", "title": "Keep"},
    )
    db = MagicMock()
    db.commit = AsyncMock()
    monkeypatch.setattr(outputs_route, "get_output_for_user", AsyncMock(return_value=output))

    await outputs_route.revoke_output_share(output_id=output_id, db=db, current_user=SimpleNamespace(id=user_id))
    assert "share_token" not in output.publishing
    assert "shared_at" not in output.publishing
    assert output.publishing["title"] == "Keep"
    assert db.commit.await_count == 1
