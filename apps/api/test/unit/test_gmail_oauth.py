"""Unit tests for Rookie Desktop native Gmail OAuth broker endpoints."""

from __future__ import annotations

import base64
import hashlib
import secrets
from urllib.parse import parse_qs, urlparse

import pytest
from fastapi import FastAPI
from httpx import ASGITransport, AsyncClient

from app.dependencies import get_current_user_required, get_db
from app.platform import oauth


class _FakeUser:
    id = "00000000-0000-0000-0000-000000000001"
    email = "founder@rookie.ai"


class _FakeDb:
    pass


def _make_app() -> FastAPI:
    app = FastAPI()
    app.include_router(oauth.oauth_router, prefix="/api/v1/auth")
    app.dependency_overrides[get_current_user_required] = lambda: _FakeUser()
    app.dependency_overrides[get_db] = lambda: _FakeDb()
    return app


def _pkce_pair() -> tuple[str, str]:
    verifier = secrets.token_urlsafe(32)
    challenge = base64.urlsafe_b64encode(hashlib.sha256(verifier.encode("ascii")).digest()).rstrip(b"=").decode("ascii")
    return verifier, challenge


@pytest.mark.asyncio
async def test_gmail_oauth_start_callback_and_pkce_exchange(monkeypatch):
    monkeypatch.setattr(oauth.app_settings, "google_client_id", "test-google-client-id")
    monkeypatch.setattr(oauth.app_settings, "google_client_secret", "test-google-client-secret")
    monkeypatch.setattr(oauth.app_settings, "api_public_url", "https://api.rookie.example")

    async def fake_exchange(code: str, redirect_uri: str):
        assert code == "google-auth-code-123"
        assert redirect_uri == "https://api.rookie.example/api/v1/auth/oauth/google/callback"
        return {
            "email": "founder@gmail.com",
            "name": "Founder",
            "access_token": "ya29.test-access",
            "refresh_token": "1//test-refresh",
            "expires_in": 3600,
            "scopes": [
                "openid",
                "email",
                "https://www.googleapis.com/auth/gmail.send",
                "https://www.googleapis.com/auth/gmail.compose",
            ],
        }

    monkeypatch.setattr(oauth, "_exchange_google_gmail_code", fake_exchange)

    verifier, challenge = _pkce_pair()
    desktop_state = secrets.token_urlsafe(24)

    app = _make_app()
    async with AsyncClient(transport=ASGITransport(app=app), base_url="https://api.rookie.example") as client:
        # 1. Start Gmail OAuth
        start_res = await client.get(
            "/api/v1/auth/oauth/gmail/start",
            params={
                "code_challenge": challenge,
                "desktop_state": desktop_state,
                "loopback_port": 45123,
            },
            follow_redirects=False,
        )
        assert start_res.status_code == 302
        google_url = urlparse(start_res.headers["location"])
        assert google_url.netloc == "accounts.google.com"
        q = parse_qs(google_url.query)
        assert q["access_type"] == ["offline"]
        assert "https://www.googleapis.com/auth/gmail.send" in q["scope"][0]
        assert q["redirect_uri"] == ["https://api.rookie.example/api/v1/auth/oauth/google/callback"]
        state_jwt = q["state"][0]

        # 2. Callback on shared /oauth/google/callback routes to Gmail loopback
        cb_res = await client.get(
            "/api/v1/auth/oauth/google/callback",
            params={"code": "google-auth-code-123", "state": state_jwt},
            follow_redirects=False,
        )
        assert cb_res.status_code == 302
        loopback_url = urlparse(cb_res.headers["location"])
        assert loopback_url.scheme == "http"
        assert loopback_url.hostname == "127.0.0.1"
        assert loopback_url.port == 45123
        assert loopback_url.path == "/gmail/callback"
        cb_q = parse_qs(loopback_url.query)
        assert cb_q["state"] == [desktop_state]
        exchange_code = cb_q["code"][0]

        # 3. Wrong PKCE verifier is rejected without burning the code
        bad_res = await client.post(
            "/api/v1/auth/oauth/gmail/exchange",
            json={"code": exchange_code, "code_verifier": secrets.token_urlsafe(32)},
        )
        assert bad_res.status_code == 400

        # 4. Correct PKCE verifier returns token bundle and burns code
        ok_res = await client.post(
            "/api/v1/auth/oauth/gmail/exchange",
            json={"code": exchange_code, "code_verifier": verifier},
        )
        assert ok_res.status_code == 200
        body = ok_res.json()
        assert body["email"] == "founder@gmail.com"
        assert body["refresh_token"] == "1//test-refresh"
        assert body["access_token"] == "ya29.test-access"

        # 5. Replay is rejected
        replay_res = await client.post(
            "/api/v1/auth/oauth/gmail/exchange",
            json={"code": exchange_code, "code_verifier": verifier},
        )
        assert replay_res.status_code == 400
