"""Unit tests for OAuth toggles, signed tokens, and Google One Tap verification."""

import json
from datetime import UTC, datetime, timedelta

import jwt
import pytest
from cryptography.hazmat.primitives.asymmetric import rsa
from jwt.algorithms import RSAAlgorithm

from app.platform import oauth

_TEST_CLIENT_ID = "cid-123.apps.googleusercontent.com"


def _make_rsa_jwk(kid: str):
    private_key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
    jwk_dict = json.loads(RSAAlgorithm.to_jwk(private_key.public_key()))
    jwk_dict["kid"] = kid
    jwk_dict["alg"] = "RS256"
    jwk_dict["use"] = "sig"
    return private_key, jwk_dict


def _sign_google_token(private_key, kid: str, overrides: dict | None = None) -> str:
    now = datetime.now(UTC)
    payload = {
        "iss": "https://accounts.google.com",
        "aud": _TEST_CLIENT_ID,
        "sub": "google-sub-42",
        "email": "Alice@Example.com",
        "email_verified": True,
        "name": "Alice",
        "iat": int(now.timestamp()),
        "exp": int((now + timedelta(minutes=5)).timestamp()),
    }
    if overrides:
        payload.update(overrides)
    return jwt.encode(payload, private_key, algorithm="RS256", headers={"kid": kid})


def test_provider_configured_respects_enabled_toggle(monkeypatch):
    monkeypatch.setattr(oauth.app_settings, "google_login_enabled", False)
    monkeypatch.setattr(oauth.app_settings, "google_client_id", "cid")
    monkeypatch.setattr(oauth.app_settings, "google_client_secret", "csec")
    assert oauth._provider_configured("google") is False

    monkeypatch.setattr(oauth.app_settings, "google_login_enabled", True)
    assert oauth._provider_configured("google") is True

    monkeypatch.setattr(oauth.app_settings, "google_client_secret", "")
    assert oauth._provider_configured("google") is False


async def test_list_auth_providers_exposes_google_client_id_only_when_configured(monkeypatch):
    monkeypatch.setattr(oauth.app_settings, "google_login_enabled", False)
    monkeypatch.setattr(oauth.app_settings, "google_client_id", "cid-123")
    monkeypatch.setattr(oauth.app_settings, "google_client_secret", "csec")
    res = await oauth.list_auth_providers()
    assert res.google is False
    assert res.google_client_id is None

    monkeypatch.setattr(oauth.app_settings, "google_login_enabled", True)
    res = await oauth.list_auth_providers()
    assert res.google is True
    assert res.google_client_id == "cid-123"


def test_signed_oauth_token_roundtrip_and_kind_isolation():
    token = oauth._sign_oauth_token(
        {"kind": "oauth_state", "provider": "google"}, ttl=timedelta(minutes=5)
    )
    assert oauth._decode_oauth_token(token, "oauth_state")["provider"] == "google"
    assert oauth._decode_oauth_token(token, "oauth_exchange") is None


def test_safe_next_path_rejects_open_redirects():
    assert oauth._safe_next_path("/home") == "/home"
    assert oauth._safe_next_path("/projects/123") == "/projects/123"
    assert oauth._safe_next_path("https://evil.example") == "/home"
    assert oauth._safe_next_path("//evil.example") == "/home"
    assert oauth._safe_next_path(None) == "/home"


async def test_verify_google_id_token_valid_and_key_rotation(monkeypatch):
    monkeypatch.setattr(oauth.app_settings, "google_client_id", _TEST_CLIENT_ID)
    priv_old, jwk_old = _make_rsa_jwk("kid-old")
    priv_new, jwk_new = _make_rsa_jwk("kid-new")
    calls: list[bool] = []

    async def fake_fetch_jwks(*, force_refresh: bool = False):
        calls.append(force_refresh)
        if force_refresh:
            return {"kid-new": jwk_new}
        return {"kid-old": jwk_old}

    monkeypatch.setattr(oauth, "_fetch_google_jwks", fake_fetch_jwks)

    # Normal hit against cached key
    token_old = _sign_google_token(priv_old, "kid-old")
    email, name = await oauth._verify_google_id_token(token_old)
    assert (email, name) == ("alice@example.com", "Alice")
    assert calls == [False]

    # Key rotation: unknown kid triggers one forced refresh
    token_new = _sign_google_token(
        priv_new, "kid-new", {"iss": "accounts.google.com", "name": "  "}
    )
    email, name = await oauth._verify_google_id_token(token_new)
    assert (email, name) == ("alice@example.com", None)
    assert calls == [False, False, True]


@pytest.mark.parametrize(
    "overrides",
    [
        {"aud": "other-client-id"},
        {"iss": "https://evil.example.com"},
        {"email_verified": False},
        {"email_verified": "true"},
        {"exp": int((datetime.now(UTC) - timedelta(minutes=5)).timestamp())},
    ],
)
async def test_verify_google_id_token_rejects_invalid_claims(monkeypatch, overrides):
    monkeypatch.setattr(oauth.app_settings, "google_client_id", _TEST_CLIENT_ID)
    priv, jwk_dict = _make_rsa_jwk("kid-1")

    async def fake_fetch_jwks(*, force_refresh: bool = False):
        return {"kid-1": jwk_dict}

    monkeypatch.setattr(oauth, "_fetch_google_jwks", fake_fetch_jwks)
    token = _sign_google_token(priv, "kid-1", overrides)
    with pytest.raises(ValueError):
        await oauth._verify_google_id_token(token)


async def test_verify_google_id_token_rejects_forged_signature_and_hs256(monkeypatch):
    monkeypatch.setattr(oauth.app_settings, "google_client_id", _TEST_CLIENT_ID)
    _priv_real, jwk_real = _make_rsa_jwk("kid-1")
    priv_attacker, _ = _make_rsa_jwk("kid-1")

    async def fake_fetch_jwks(*, force_refresh: bool = False):
        return {"kid-1": jwk_real}

    monkeypatch.setattr(oauth, "_fetch_google_jwks", fake_fetch_jwks)

    forged = _sign_google_token(priv_attacker, "kid-1")
    with pytest.raises(ValueError):
        await oauth._verify_google_id_token(forged)

    hs256_token = jwt.encode(
        {
            "iss": "https://accounts.google.com",
            "aud": _TEST_CLIENT_ID,
            "sub": "1",
            "email": "a@b.com",
            "email_verified": True,
            "exp": int((datetime.now(UTC) + timedelta(minutes=5)).timestamp()),
        },
        "a-sufficiently-long-test-hmac-secret-key-32b",
        algorithm="HS256",
        headers={"kid": "kid-1"},
    )
    with pytest.raises(ValueError):
        await oauth._verify_google_id_token(hs256_token)
