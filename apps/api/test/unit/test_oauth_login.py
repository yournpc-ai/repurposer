"""Unit tests for Google/GitHub OAuth toggle and signed state/exchange tokens."""

from datetime import timedelta

from app.platform import oauth


def test_provider_configured_respects_enabled_toggle(monkeypatch):
    monkeypatch.setattr(oauth.app_settings, "google_login_enabled", False)
    monkeypatch.setattr(oauth.app_settings, "google_client_id", "cid")
    monkeypatch.setattr(oauth.app_settings, "google_client_secret", "csec")
    assert oauth._provider_configured("google") is False

    monkeypatch.setattr(oauth.app_settings, "google_login_enabled", True)
    assert oauth._provider_configured("google") is True

    monkeypatch.setattr(oauth.app_settings, "google_client_secret", "")
    assert oauth._provider_configured("google") is False


def test_signed_oauth_token_roundtrip_and_kind_isolation():
    token = oauth._sign_oauth_token({"kind": "oauth_state", "provider": "google"}, ttl=timedelta(minutes=5))
    assert oauth._decode_oauth_token(token, "oauth_state")["provider"] == "google"
    assert oauth._decode_oauth_token(token, "oauth_exchange") is None


def test_safe_next_path_rejects_open_redirects():
    assert oauth._safe_next_path("/home") == "/home"
    assert oauth._safe_next_path("/projects/123") == "/projects/123"
    assert oauth._safe_next_path("https://evil.example") == "/home"
    assert oauth._safe_next_path("//evil.example") == "/home"
    assert oauth._safe_next_path(None) == "/home"
