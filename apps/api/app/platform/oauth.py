"""Social OAuth login (Google & GitHub) with presence-gating and one-time exchange codes."""

from __future__ import annotations

import secrets
from datetime import UTC, datetime, timedelta
from typing import Literal
from urllib.parse import urlencode
from uuid import UUID, uuid4

import httpx
import jwt
import structlog
from fastapi import APIRouter, HTTPException, Query, Request, status
from fastapi.responses import RedirectResponse
from pydantic import BaseModel
from sqlalchemy import delete

from app.config import settings as app_settings
from app.dependencies import DBDep
from app.models.tables import LoginSession, User, now_utc
from app.platform.auth import JWT_ALGORITHM, create_access_token, get_or_create_user, session_claims
from app.platform.billing import get_or_create_wallet

logger = structlog.get_logger()

oauth_router = APIRouter()

OAuthProvider = Literal["google", "github"]

_STATE_TTL_MINUTES = 10
_EXCHANGE_TTL_SECONDS = 90
# Single-use jti cache bounded by expiry (in-process replay guard on 90s codes).
_CONSUMED_EXCHANGE_JTIS: dict[str, float] = {}


def _is_internal_origin(origin: str) -> bool:
    lower = origin.lower()
    return (
        not lower
        or "://api:" in lower
        or "://127.0.0.1" in lower
        or "://localhost" in lower
        or "://0.0.0.0" in lower
    )


def _public_api_origin(request: Request) -> str:
    configured = (app_settings.api_public_url or "").strip().rstrip("/")
    if configured and not _is_internal_origin(configured):
        return configured
    proto = request.headers.get("x-forwarded-proto") or request.url.scheme
    host = request.headers.get("x-forwarded-host") or request.headers.get("host") or request.url.netloc
    from_request = f"{proto}://{host}".rstrip("/")
    if not _is_internal_origin(from_request):
        return from_request
    web = (app_settings.web_public_url or "").strip().rstrip("/")
    if web and not _is_internal_origin(web):
        return web
    return from_request


def _safe_next_path(raw: str | None) -> str:
    if not raw or not raw.startswith("/") or raw.startswith("//"):
        return "/home"
    return raw


def _provider_configured(provider: str) -> bool:
    if provider == "google":
        return bool(
            app_settings.google_login_enabled
            and app_settings.google_client_id.strip()
            and app_settings.google_client_secret.strip()
        )
    if provider == "github":
        return bool(
            app_settings.github_login_enabled
            and app_settings.github_client_id.strip()
            and app_settings.github_client_secret.strip()
        )
    return False


def _sign_oauth_token(payload: dict, *, ttl: timedelta) -> str:
    now = datetime.now(UTC)
    return jwt.encode(
        {**payload, "iat": now, "exp": now + ttl},
        app_settings.jwt_secret_key,
        algorithm=JWT_ALGORITHM,
    )


def _decode_oauth_token(token: str, expected_kind: str) -> dict | None:
    try:
        data = jwt.decode(token, app_settings.jwt_secret_key, algorithms=[JWT_ALGORITHM])
    except jwt.PyJWTError:
        return None
    if data.get("kind") != expected_kind:
        return None
    return data


def _prune_consumed(now_ts: float) -> None:
    expired = [jti for jti, exp in _CONSUMED_EXCHANGE_JTIS.items() if exp <= now_ts]
    for jti in expired:
        _CONSUMED_EXCHANGE_JTIS.pop(jti, None)


class OAuthProvidersResponse(BaseModel):
    google: bool
    github: bool


class OAuthExchangeRequest(BaseModel):
    code: str


class OAuthUserResponse(BaseModel):
    id: str
    email: str
    name: str | None = None


class OAuthExchangeResponse(BaseModel):
    token: str
    user: OAuthUserResponse


@oauth_router.get("/providers", response_model=OAuthProvidersResponse)
async def list_auth_providers() -> OAuthProvidersResponse:
    """Report which social login providers are configured on this server."""
    return OAuthProvidersResponse(
        google=_provider_configured("google"),
        github=_provider_configured("github"),
    )


@oauth_router.get("/oauth/{provider}/start")
async def oauth_start(
    provider: OAuthProvider,
    request: Request,
    next: str = Query("/home"),
):
    """Redirect the browser to the selected OAuth provider's consent screen."""
    if not _provider_configured(provider):
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=f"{provider} login is not configured",
        )

    api_origin = _public_api_origin(request)
    redirect_uri = f"{api_origin}/api/v1/auth/oauth/{provider}/callback"
    web_origin = (app_settings.web_public_url or "http://localhost:3000").strip().rstrip("/")
    next_path = _safe_next_path(next)
    state = _sign_oauth_token(
        {
            "kind": "oauth_state",
            "provider": provider,
            "redirect_uri": redirect_uri,
            "web_origin": web_origin,
            "next": next_path,
            "nonce": secrets.token_hex(12),
        },
        ttl=timedelta(minutes=_STATE_TTL_MINUTES),
    )

    if provider == "google":
        params = urlencode(
            {
                "client_id": app_settings.google_client_id.strip(),
                "redirect_uri": redirect_uri,
                "response_type": "code",
                "scope": "openid email profile",
                "state": state,
                "prompt": "select_account",
            }
        )
        return RedirectResponse(f"https://accounts.google.com/o/oauth2/v2/auth?{params}", status_code=302)

    params = urlencode(
        {
            "client_id": app_settings.github_client_id.strip(),
            "redirect_uri": redirect_uri,
            "scope": "read:user user:email",
            "state": state,
        }
    )
    return RedirectResponse(f"https://github.com/login/oauth/authorize?{params}", status_code=302)


async def _fetch_google_identity(code: str, redirect_uri: str) -> tuple[str, str | None]:
    async with httpx.AsyncClient(timeout=15.0, trust_env=True) as client:
        token_res = await client.post(
            "https://oauth2.googleapis.com/token",
            data={
                "code": code,
                "client_id": app_settings.google_client_id.strip(),
                "client_secret": app_settings.google_client_secret.strip(),
                "redirect_uri": redirect_uri,
                "grant_type": "authorization_code",
            },
        )
        token_res.raise_for_status()
        access_token = token_res.json().get("access_token")
        if not access_token:
            raise ValueError("Missing Google access token")

        info_res = await client.get(
            "https://openidconnect.googleapis.com/v1/userinfo",
            headers={"Authorization": f"Bearer {access_token}"},
        )
        info_res.raise_for_status()
        info = info_res.json()
        email = (info.get("email") or "").strip().lower()
        if not email or info.get("email_verified") is False:
            raise ValueError("Google account has no verified email")
        name = (info.get("name") or "").strip() or None
        return email, name


async def _fetch_github_identity(code: str, redirect_uri: str) -> tuple[str, str | None]:
    async with httpx.AsyncClient(timeout=15.0, trust_env=True) as client:
        token_res = await client.post(
            "https://github.com/login/oauth/access_token",
            headers={"Accept": "application/json"},
            data={
                "client_id": app_settings.github_client_id.strip(),
                "client_secret": app_settings.github_client_secret.strip(),
                "code": code,
                "redirect_uri": redirect_uri,
            },
        )
        token_res.raise_for_status()
        access_token = token_res.json().get("access_token")
        if not access_token:
            raise ValueError("Missing GitHub access token")

        headers = {"Authorization": f"Bearer {access_token}", "Accept": "application/vnd.github+json"}
        user_res = await client.get("https://api.github.com/user", headers=headers)
        user_res.raise_for_status()
        user_info = user_res.json()
        name = (user_info.get("name") or user_info.get("login") or "").strip() or None

        emails_res = await client.get("https://api.github.com/user/emails", headers=headers)
        emails_res.raise_for_status()
        emails = emails_res.json()
        verified = [e for e in emails if isinstance(e, dict) and e.get("verified") and e.get("email")]
        primary = next((e for e in verified if e.get("primary")), verified[0] if verified else None)
        if not primary:
            raise ValueError("GitHub account has no verified email")
        return str(primary["email"]).strip().lower(), name


def _error_redirect(web_origin: str, reason: str) -> RedirectResponse:
    query = urlencode({"auth_error": reason})
    return RedirectResponse(f"{web_origin}/?{query}", status_code=302)


@oauth_router.get("/oauth/{provider}/callback")
async def oauth_callback(
    provider: OAuthProvider,
    db: DBDep,
    code: str | None = Query(None),
    state: str | None = Query(None),
    error: str | None = Query(None),
):
    """Complete OAuth callback, create/find the user, and redirect with a short-lived exchange code."""
    fallback_web = (app_settings.web_public_url or "http://localhost:3000").strip().rstrip("/")
    if error:
        return _error_redirect(fallback_web, "cancelled")
    if not code or not state:
        return _error_redirect(fallback_web, "invalid_callback")

    claims = _decode_oauth_token(state, "oauth_state")
    if not claims or claims.get("provider") != provider:
        return _error_redirect(fallback_web, "invalid_state")

    web_origin = str(claims.get("web_origin") or fallback_web).rstrip("/")
    redirect_uri = str(claims.get("redirect_uri") or "")
    next_path = _safe_next_path(claims.get("next"))

    try:
        if provider == "google":
            email, display_name = await _fetch_google_identity(code, redirect_uri)
        else:
            email, display_name = await _fetch_github_identity(code, redirect_uri)
    except Exception as exc:
        logger.warning("oauth_identity_fetch_failed", provider=provider, error=str(exc))
        return _error_redirect(web_origin, "oauth_failed")

    user = await get_or_create_user(db, email)
    if display_name and (not user.name or user.name == email.split("@")[0]):
        user.name = display_name[:255]
        await db.commit()
        await db.refresh(user)
    await get_or_create_wallet(db, user.id)

    exchange_code = _sign_oauth_token(
        {
            "kind": "oauth_exchange",
            "sub": str(user.id),
            "jti": secrets.token_hex(16),
        },
        ttl=timedelta(seconds=_EXCHANGE_TTL_SECONDS),
    )
    sep = "&" if "?" in next_path else "?"
    return RedirectResponse(f"{web_origin}{next_path}{sep}{urlencode({'oauth_code': exchange_code})}", status_code=302)


@oauth_router.post("/oauth/exchange", response_model=OAuthExchangeResponse)
async def oauth_exchange(
    body: OAuthExchangeRequest,
    request: Request,
    db: DBDep,
) -> OAuthExchangeResponse:
    """Exchange a one-time OAuth callback code for a normal Rookie session JWT."""
    claims = _decode_oauth_token(body.code.strip(), "oauth_exchange")
    if not claims or not claims.get("sub") or not claims.get("jti"):
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Invalid or expired sign-in link")

    now_ts = datetime.now(UTC).timestamp()
    _prune_consumed(now_ts)
    jti = str(claims["jti"])
    if jti in _CONSUMED_EXCHANGE_JTIS:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Sign-in code already used")
    _CONSUMED_EXCHANGE_JTIS[jti] = float(claims.get("exp") or (now_ts + _EXCHANGE_TTL_SECONDS))

    try:
        user_id = UUID(str(claims["sub"]))
    except ValueError as exc:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Invalid user") from exc

    user = await db.get(User, user_id)
    if user is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Account not found")

    session_id = uuid4()
    token = create_access_token(user.id, session_id)
    expires = session_claims(token)[2]
    await db.execute(
        delete(LoginSession).where(
            LoginSession.user_id == user.id, LoginSession.expires_at <= now_utc()
        )
    )
    db.add(
        LoginSession(
            id=session_id,
            user_id=user.id,
            user_agent=request.headers.get("user-agent", "")[:512],
            expires_at=expires,
        )
    )
    await db.commit()
    logger.info("oauth_session_created", user_id=str(user.id))
    return OAuthExchangeResponse(
        token=token,
        user=OAuthUserResponse(id=str(user.id), email=user.email, name=user.name),
    )
