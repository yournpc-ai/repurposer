"""Social OAuth login (Google & GitHub) with presence-gating and one-time exchange codes."""

from __future__ import annotations

import base64
import hashlib
import re
import secrets
import time
from datetime import UTC, datetime, timedelta
from typing import Any, Literal
from urllib.parse import urlencode
from uuid import UUID, uuid4

import httpx
import jwt
import structlog
from fastapi import APIRouter, HTTPException, Query, Request, status
from fastapi.responses import RedirectResponse
from jwt.algorithms import RSAAlgorithm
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
OAuthClient = Literal["web", "desktop"]

# Rookie Desktop signs in through the system browser (RFC 8252) and receives the exchange
# code on its rookie:// handler. PKCE (RFC 7636, S256) binds the code to the app instance
# that started the flow, so a code intercepted by another rookie:// claimant is useless.
_DESKTOP_STATE_RE = re.compile(r"^[A-Za-z0-9_-]{16,128}$")
_PKCE_CHALLENGE_RE = re.compile(r"^[A-Za-z0-9_-]{43}$")
_PKCE_VERIFIER_RE = re.compile(r"^[A-Za-z0-9._~-]{43,128}$")
_DESKTOP_COMPLETE_PATH = "/desktop/auth-complete"

_STATE_TTL_MINUTES = 10
_EXCHANGE_TTL_SECONDS = 90
# Single-use jti cache bounded by expiry (in-process replay guard on 90s codes).
_CONSUMED_EXCHANGE_JTIS: dict[str, float] = {}

_GOOGLE_JWKS_URL = "https://www.googleapis.com/oauth2/v3/certs"
_GOOGLE_ISSUERS = frozenset({"https://accounts.google.com", "accounts.google.com"})
_GOOGLE_JWKS_MIN_TTL = 300.0
_GOOGLE_JWKS_DEFAULT_TTL = 3600.0
_GOOGLE_JWKS_MAX_TTL = 86400.0
_MAX_AGE_RE = re.compile(r"max-age=(\d+)", re.IGNORECASE)
_GOOGLE_JWKS_CACHE: tuple[dict[str, dict[str, Any]], float] = ({}, 0.0)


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


def _pkce_s256(verifier: str) -> str:
    digest = hashlib.sha256(verifier.encode("ascii")).digest()
    return base64.urlsafe_b64encode(digest).rstrip(b"=").decode("ascii")


def _desktop_redirect(web_origin: str, params: dict[str, str]) -> RedirectResponse:
    return RedirectResponse(f"{web_origin}{_DESKTOP_COMPLETE_PATH}?{urlencode(params)}", status_code=302)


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
    google_client_id: str | None = None


class OAuthExchangeRequest(BaseModel):
    code: str
    code_verifier: str | None = None


class GoogleOneTapRequest(BaseModel):
    credential: str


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
    google_ok = _provider_configured("google")
    return OAuthProvidersResponse(
        google=google_ok,
        github=_provider_configured("github"),
        google_client_id=app_settings.google_client_id.strip() if google_ok else None,
    )


@oauth_router.get("/oauth/{provider}/start")
async def oauth_start(
    provider: OAuthProvider,
    request: Request,
    next: str = Query("/home"),
    client: OAuthClient = Query("web"),
    code_challenge: str | None = Query(None),
    desktop_state: str | None = Query(None),
):
    """Redirect the browser to the selected OAuth provider's consent screen."""
    if not _provider_configured(provider):
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=f"{provider} login is not configured",
        )
    desktop: dict[str, str] = {}
    if client == "desktop":
        if not code_challenge or not _PKCE_CHALLENGE_RE.fullmatch(code_challenge):
            raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Invalid desktop sign-in challenge")
        if not desktop_state or not _DESKTOP_STATE_RE.fullmatch(desktop_state):
            raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Invalid desktop sign-in state")
        desktop = {"client": "desktop", "code_challenge": code_challenge, "desktop_state": desktop_state}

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
            **desktop,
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


def _parse_jwks_ttl(cache_control: str | None) -> float:
    if not cache_control:
        return _GOOGLE_JWKS_DEFAULT_TTL
    match = _MAX_AGE_RE.search(cache_control)
    if not match:
        return _GOOGLE_JWKS_DEFAULT_TTL
    seconds = float(match.group(1))
    return max(_GOOGLE_JWKS_MIN_TTL, min(_GOOGLE_JWKS_MAX_TTL, seconds))


async def _fetch_google_jwks(*, force_refresh: bool = False) -> dict[str, dict[str, Any]]:
    global _GOOGLE_JWKS_CACHE
    cached_keys, expires_at = _GOOGLE_JWKS_CACHE
    now = time.monotonic()
    if not force_refresh and cached_keys and now < expires_at:
        return cached_keys

    async with httpx.AsyncClient(timeout=10.0, trust_env=True) as client:
        res = await client.get(_GOOGLE_JWKS_URL)
        res.raise_for_status()
        payload = res.json()

    keys: dict[str, dict[str, Any]] = {}
    for item in payload.get("keys", []):
        if isinstance(item, dict) and item.get("kid"):
            keys[str(item["kid"])] = item
    if not keys:
        raise ValueError("Google JWKS returned no signing keys")

    ttl = _parse_jwks_ttl(res.headers.get("cache-control"))
    _GOOGLE_JWKS_CACHE = (keys, now + ttl)
    return keys


async def _verify_google_id_token(credential: str) -> tuple[str, str | None]:
    token = credential.strip()
    if not token:
        raise ValueError("Empty Google credential")

    try:
        header = jwt.get_unverified_header(token)
    except jwt.PyJWTError as exc:
        raise ValueError("Malformed Google credential header") from exc

    if header.get("alg") != "RS256":
        raise ValueError("Unexpected Google credential algorithm")
    kid = header.get("kid")
    if not isinstance(kid, str) or not kid:
        raise ValueError("Missing Google credential key id")

    keys = await _fetch_google_jwks()
    jwk_data = keys.get(kid)
    if jwk_data is None:
        keys = await _fetch_google_jwks(force_refresh=True)
        jwk_data = keys.get(kid)
    if jwk_data is None:
        raise ValueError("Unknown Google signing key id")

    try:
        public_key = RSAAlgorithm.from_jwk(jwk_data)
        claims = jwt.decode(
            token,
            key=public_key,
            algorithms=["RS256"],
            audience=app_settings.google_client_id.strip(),
            options={"require": ["exp", "iss", "aud", "sub", "email"]},
            leeway=60,
        )
    except jwt.PyJWTError as exc:
        raise ValueError("Invalid Google ID token") from exc

    if claims.get("iss") not in _GOOGLE_ISSUERS:
        raise ValueError("Invalid Google token issuer")
    if claims.get("email_verified") is not True:
        raise ValueError("Google account has no verified email")

    email = str(claims.get("email") or "").strip().lower()
    if not email:
        raise ValueError("Google token missing email")
    name = str(claims.get("name") or "").strip() or None
    return email, name


async def _upsert_oauth_user(db: DBDep, email: str, display_name: str | None) -> User:
    user = await get_or_create_user(db, email)
    if display_name and (not user.name or user.name == email.split("@")[0]):
        user.name = display_name[:255]
        await db.commit()
        await db.refresh(user)
    await get_or_create_wallet(db, user.id)
    return user


async def _create_oauth_session(
    db: DBDep,
    request: Request,
    user: User,
) -> OAuthExchangeResponse:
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
    claims = _decode_oauth_token(state, "oauth_state") if state else None
    desktop = bool(claims and claims.get("client") == "desktop")
    web_origin = str((claims or {}).get("web_origin") or fallback_web).rstrip("/")

    def fail(reason: str) -> RedirectResponse:
        # Desktop flows land on a page that explains the failure and returns to the app.
        return _desktop_redirect(web_origin, {"error": reason}) if desktop else _error_redirect(web_origin, reason)

    if error:
        return fail("cancelled")
    if not code or not state:
        return fail("invalid_callback")
    if not claims or claims.get("provider") != provider:
        return _error_redirect(fallback_web, "invalid_state")

    redirect_uri = str(claims.get("redirect_uri") or "")
    next_path = _safe_next_path(claims.get("next"))

    try:
        if provider == "google":
            email, display_name = await _fetch_google_identity(code, redirect_uri)
        else:
            email, display_name = await _fetch_github_identity(code, redirect_uri)
    except Exception as exc:
        logger.warning("oauth_identity_fetch_failed", provider=provider, error=str(exc))
        return fail("oauth_failed")

    user = await _upsert_oauth_user(db, email, display_name)

    exchange_claims = {
        "kind": "oauth_exchange",
        "sub": str(user.id),
        "jti": secrets.token_hex(16),
    }
    if desktop:
        exchange_claims["code_challenge"] = str(claims["code_challenge"])
    exchange_code = _sign_oauth_token(exchange_claims, ttl=timedelta(seconds=_EXCHANGE_TTL_SECONDS))
    if desktop:
        return _desktop_redirect(web_origin, {"code": exchange_code, "state": str(claims["desktop_state"])})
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

    # Desktop codes are bound to the PKCE verifier held by the app that started the flow.
    # Checked before the code is consumed so an interceptor cannot burn the real app's code.
    challenge = claims.get("code_challenge")
    if challenge is not None:
        verifier = (body.code_verifier or "").strip()
        if not _PKCE_VERIFIER_RE.fullmatch(verifier) or not secrets.compare_digest(_pkce_s256(verifier), str(challenge)):
            raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Invalid sign-in verifier")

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

    return await _create_oauth_session(db, request, user)


@oauth_router.post("/oauth/google/one-tap", response_model=OAuthExchangeResponse)
async def google_one_tap(
    body: GoogleOneTapRequest,
    request: Request,
    db: DBDep,
) -> OAuthExchangeResponse:
    """Verify a Google Identity Services One Tap ID token and issue a Rookie session JWT."""
    if not _provider_configured("google"):
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="google login is not configured",
        )

    try:
        email, display_name = await _verify_google_id_token(body.credential)
    except httpx.HTTPError as exc:
        logger.warning("google_one_tap_jwks_fetch_failed", error=str(exc))
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="Unable to reach Google sign-in service",
        ) from exc
    except ValueError as exc:
        logger.warning("google_one_tap_verify_failed", error=str(exc))
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Invalid Google sign-in credential",
        ) from exc

    user = await _upsert_oauth_user(db, email, display_name)
    return await _create_oauth_session(db, request, user)
