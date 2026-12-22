"""Desktop sign-in: system browser OAuth with PKCE (RFC 8252 / RFC 7636)."""

import base64
import hashlib
import secrets
from types import SimpleNamespace
from urllib.parse import parse_qs, urlparse
from uuid import uuid4

import pytest
from fastapi import HTTPException

from app.platform import oauth

pytestmark = pytest.mark.unit

WEB = "https://rookie.example"


def _pkce() -> tuple[str, str]:
    verifier = base64.urlsafe_b64encode(secrets.token_bytes(32)).rstrip(b"=").decode()
    challenge = base64.urlsafe_b64encode(hashlib.sha256(verifier.encode()).digest()).rstrip(b"=").decode()
    return verifier, challenge


@pytest.fixture(autouse=True)
def _configured(monkeypatch):
    monkeypatch.setattr(oauth.app_settings, "google_login_enabled", True)
    monkeypatch.setattr(oauth.app_settings, "google_client_id", "cid")
    monkeypatch.setattr(oauth.app_settings, "google_client_secret", "csec")
    monkeypatch.setattr(oauth.app_settings, "web_public_url", WEB)
    monkeypatch.setattr(oauth, "_public_api_origin", lambda request: WEB)
    oauth._CONSUMED_EXCHANGE_JTIS.clear()


async def _start(**overrides):
    params = {"next": "/home", "client": "web", "code_challenge": None, "desktop_state": None, **overrides}
    return await oauth.oauth_start("google", request=None, **params)


def _state_of(response) -> dict:
    state = parse_qs(urlparse(response.headers["location"]).query)["state"][0]
    return oauth._decode_oauth_token(state, "oauth_state")


async def _callback(monkeypatch, state: str, user_id=None):
    user = SimpleNamespace(id=user_id or uuid4())

    async def identity(code, redirect_uri):
        return "a@b.com", "A"

    async def upsert(db, email, name):
        return user

    monkeypatch.setattr(oauth, "_fetch_google_identity", identity)
    monkeypatch.setattr(oauth, "_upsert_oauth_user", upsert)
    return await oauth.oauth_callback("google", db=None, code="g-code", state=state, error=None), user


class _Db:
    def __init__(self, user):
        self.user = user

    async def get(self, model, key):
        return self.user if key == self.user.id else None


async def _exchange(monkeypatch, code: str, verifier: str | None, user):
    async def session(db, request, u):
        return "session-for-" + str(u.id)

    monkeypatch.setattr(oauth, "_create_oauth_session", session)
    body = oauth.OAuthExchangeRequest(code=code, code_verifier=verifier)
    return await oauth.oauth_exchange(body, request=None, db=_Db(user))


async def test_desktop_start_requires_a_valid_challenge_and_state():
    _, challenge = _pkce()
    for overrides in (
        {"client": "desktop"},
        {"client": "desktop", "code_challenge": challenge},
        {"client": "desktop", "code_challenge": "short", "desktop_state": "s" * 32},
        {"client": "desktop", "code_challenge": challenge, "desktop_state": "bad state!"},
    ):
        with pytest.raises(HTTPException) as exc:
            await _start(**overrides)
        assert exc.value.status_code == 400


async def test_desktop_callback_lands_on_the_handoff_page_with_a_bound_code(monkeypatch):
    _, challenge = _pkce()
    state = "s" * 32
    started = await _start(client="desktop", code_challenge=challenge, desktop_state=state)
    claims = _state_of(started)
    assert claims["client"] == "desktop" and claims["code_challenge"] == challenge

    raw_state = parse_qs(urlparse(started.headers["location"]).query)["state"][0]
    response, _ = await _callback(monkeypatch, raw_state)
    target = urlparse(response.headers["location"])
    assert f"{target.scheme}://{target.netloc}{target.path}" == f"{WEB}/desktop/auth-complete"
    query = parse_qs(target.query)
    assert query["state"] == [state]
    code_claims = oauth._decode_oauth_token(query["code"][0], "oauth_exchange")
    assert code_claims["code_challenge"] == challenge


async def test_desktop_code_needs_the_matching_verifier_and_is_single_use(monkeypatch):
    verifier, challenge = _pkce()
    started = await _start(client="desktop", code_challenge=challenge, desktop_state="s" * 32)
    raw_state = parse_qs(urlparse(started.headers["location"]).query)["state"][0]
    response, user = await _callback(monkeypatch, raw_state)
    code = parse_qs(urlparse(response.headers["location"]).query)["code"][0]

    other_verifier, _ = _pkce()
    for wrong in (None, "", other_verifier, "x" * 10):
        with pytest.raises(HTTPException) as exc:
            await _exchange(monkeypatch, code, wrong, user)
        assert exc.value.status_code == 400

    # A failed verifier check must not burn the code for the real app.
    assert await _exchange(monkeypatch, code, verifier, user) == f"session-for-{user.id}"
    with pytest.raises(HTTPException):
        await _exchange(monkeypatch, code, verifier, user)


async def test_web_flow_is_unchanged(monkeypatch):
    started = await _start()
    assert "client" not in _state_of(started)
    raw_state = parse_qs(urlparse(started.headers["location"]).query)["state"][0]
    response, user = await _callback(monkeypatch, raw_state)
    target = urlparse(response.headers["location"])
    assert target.path == "/home"
    code = parse_qs(target.query)["oauth_code"][0]
    assert await _exchange(monkeypatch, code, None, user) == f"session-for-{user.id}"


async def test_desktop_cancel_returns_to_the_handoff_page(monkeypatch):
    _, challenge = _pkce()
    started = await _start(client="desktop", code_challenge=challenge, desktop_state="s" * 32)
    raw_state = parse_qs(urlparse(started.headers["location"]).query)["state"][0]
    response = await oauth.oauth_callback("google", db=None, code=None, state=raw_state, error="access_denied")
    target = urlparse(response.headers["location"])
    assert target.path == "/desktop/auth-complete"
    assert parse_qs(target.query) == {"error": ["cancelled"]}
