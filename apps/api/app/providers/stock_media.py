"""License-checked visual stock provider (Pixabay) and bounded HTTPS downloads."""
from __future__ import annotations

import asyncio
import json
import os
import re
from dataclasses import dataclass, replace
from urllib.parse import parse_qsl, urljoin, urlsplit

import httpx
from dotenv import dotenv_values

from app.config import settings
from app.tools.research.capture import CaptureError, _resolve_verified_ips

_PIXABAY_IMAGES = "https://pixabay.com/api/"
_PIXABAY_VIDEOS = "https://pixabay.com/api/videos/"
_PIXABAY_LICENSE_NAME = "Pixabay Content License"
_PIXABAY_LICENSE_URL = "https://pixabay.com/service/license-summary/"
_SIGNATURE_PARAMS = {
    "s", "sig", "signature", "token", "expires", "key", "key-pair-id", "policy",
    "oauth2_token_id", "x-amz-signature", "x-amz-date", "x-amz-expires",
    "x-amz-credential", "x-amz-security-token",
}
_HOSTS = {
    "pixabay": {
        "api": {"pixabay.com"},
        "source": {"pixabay.com"},
        "media": {"pixabay.com", "cdn.pixabay.com"},
    },
}
_MAX_MEDIA_BYTES = 32 * 1024 * 1024
_MAX_THUMB_BYTES = 2 * 1024 * 1024
_MAX_JSON_BYTES = 2 * 1024 * 1024


class StockMediaError(ValueError):
    """Provider, candidate or byte evidence cannot support this stock operation."""


def validate_url(provider: str, url: str, purpose: str) -> str:
    if not isinstance(url, str) or not url or re.search(r"[\x00-\x20\x7f\\]", url):
        raise StockMediaError("invalid stock URL")
    try:
        parsed = urlsplit(url)
        host, port = parsed.hostname or "", parsed.port
    except ValueError as exc:
        raise StockMediaError("invalid stock URL") from exc
    allowed = host in _HOSTS.get(provider, {}).get(purpose, ())
    if (
        parsed.scheme != "https"
        or not allowed
        or port not in {None, 443}
        or parsed.username is not None
        or parsed.password is not None
        or parsed.fragment
    ):
        raise StockMediaError(f"untrusted {provider} {purpose} URL")
    return host


@dataclass(frozen=True)
class StockCandidate:
    provider: str
    provider_id: str
    kind: str
    title: str
    author: str
    source_url: str
    media_url: str
    license: str
    license_url: str

    def __post_init__(self) -> None:
        validate_url(self.provider, self.source_url, "source")
        validate_url(self.provider, self.media_url, "media")
        if self.kind not in {"image", "video"} or any(
            not isinstance(value, str) or not value.strip()
            for value in (self.provider_id, self.title)
        ):
            raise StockMediaError("incomplete visual stock candidate")
        if not isinstance(self.author, str) or not self.author.strip():
            raise StockMediaError("stock license requires a credited author")
        if (
            self.provider != "pixabay"
            or (self.license, self.license_url) != (_PIXABAY_LICENSE_NAME, _PIXABAY_LICENSE_URL)
        ):
            raise StockMediaError("stock license does not match its provider and deed")

    @property
    def attribution(self) -> str:
        credit = f"{self.title} — {self.author}" if self.author else self.title
        return f"{credit} ({self.provider}) · {self.source_url} · {self.license} {self.license_url}"


async def _fetch(provider, url, *, purpose, limit, params=None, headers=None) -> bytes:
    import urllib.request

    current = str(httpx.URL(url, params=params)) if params else url
    proxies = urllib.request.getproxies()
    use_proxy = bool(proxies.get("https") or proxies.get("http") or proxies.get("all"))
    try:
        async with asyncio.timeout(24), httpx.AsyncClient(
            timeout=httpx.Timeout(12, connect=5),
            follow_redirects=False,
            trust_env=use_proxy,
            limits=httpx.Limits(max_keepalive_connections=0),
        ) as client:
            for _ in range(4):
                host = validate_url(provider, current, purpose)
                if use_proxy:
                    target = httpx.URL(current)
                    request_headers = {
                        "User-Agent": "Rookie/1.0 (stock media for video editing)",
                        "Accept-Encoding": "identity",
                        **(headers or {}),
                    }
                    stream_kwargs = {}
                else:
                    ips = await _resolve_verified_ips(host)
                    # Dial exactly a verified address; TLS verifies the original hostname.
                    target = httpx.URL(current).copy_with(host=ips[0])
                    request_headers = {
                        "User-Agent": "Rookie/1.0 (stock media for video editing)",
                        "Accept-Encoding": "identity",
                        **(headers or {}),
                        "Host": host,
                    }
                    stream_kwargs = {"extensions": {"sni_hostname": host}}
                async with client.stream("GET", target, headers=request_headers, **stream_kwargs) as response:
                    if response.is_redirect:
                        location = response.headers.get("location")
                        if not location:
                            raise StockMediaError("empty stock redirect")
                        current = urljoin(current, location)
                        if validate_url(provider, current, purpose) != host:
                            headers = None
                        continue
                    if response.status_code != 200:
                        raise StockMediaError(f"{provider} returned HTTP {response.status_code}")
                    if response.headers.get("content-encoding", "identity").lower() != "identity":
                        raise StockMediaError("stock server returned compressed bytes")
                    data = bytearray()
                    async for chunk in response.aiter_bytes(65536):
                        if len(data) + len(chunk) > limit:
                            raise StockMediaError("stock response exceeds byte limit")
                        data.extend(chunk)
                    return bytes(data)
    except (CaptureError, httpx.HTTPError, TimeoutError) as exc:
        raise StockMediaError(f"{provider} connection failed: {type(exc).__name__}") from exc
    raise StockMediaError("too many stock redirects")


async def _json(provider, url, **kwargs):
    data = await _fetch(provider, url, purpose="api", limit=_MAX_JSON_BYTES, **kwargs)
    try:
        result = json.loads(data)
    except (ValueError, UnicodeError) as exc:
        raise StockMediaError(f"{provider} returned invalid JSON") from exc
    if not isinstance(result, dict):
        raise StockMediaError(f"{provider} returned invalid metadata")
    return result


def _pixabay_key() -> str:
    key = os.environ.get("PIXABAY_API_KEY")
    if key is None:
        key = dotenv_values(settings.model_config["env_file"]).get("PIXABAY_API_KEY")
    if not key or not key.strip():
        raise StockMediaError("PIXABAY_API_KEY is not configured")
    return key.strip()


def _pixabay_cdn_variant(url: str, target_size: str) -> str | None:
    """Derive a stable cdn.pixabay.com rendition (_640 / _1280) from previewURL (_150)."""
    if not isinstance(url, str) or not url:
        return None
    parsed = urlsplit(url)
    if parsed.hostname != "cdn.pixabay.com":
        return None
    rewritten, count = re.subn(r"_150(\.[a-zA-Z0-9]+)$", rf"_{target_size}\1", parsed.path)
    if count != 1:
        return None
    return parsed._replace(path=rewritten).geturl()


def _pixabay_member(row: dict, kind: str) -> StockCandidate:
    if kind == "image":
        cdn_hd = _pixabay_cdn_variant(row.get("previewURL") or "", "1280")
        media_url = (
            cdn_hd
            or row.get("largeImageURL")
            or row.get("fullHDURL")
            or row.get("webformatURL")
            or ""
        )
        if not media_url:
            raise StockMediaError("Pixabay image has no downloadable rendition")
    else:
        videos = row.get("videos") or {}
        if not isinstance(videos, dict):
            raise StockMediaError("Pixabay video has no video renditions")
        picked = None
        for tier in ("large", "medium", "small", "tiny"):
            entry = videos.get(tier)
            if not isinstance(entry, dict) or not entry.get("url"):
                continue
            size = entry.get("size")
            if isinstance(size, int) and size > _MAX_MEDIA_BYTES:
                continue
            picked = entry
            break
        if not picked:
            raise StockMediaError("Pixabay video has no MP4 rendition within the byte limit")
        media_url = picked["url"]
    author = (row.get("user") or "").strip() or "Pixabay Contributor"
    title = (row.get("tags") or "").strip() or f"Pixabay {row['id']}"
    return StockCandidate(
        "pixabay",
        str(row["id"]),
        kind,
        title,
        author,
        row["pageURL"],
        media_url,
        _PIXABAY_LICENSE_NAME,
        _PIXABAY_LICENSE_URL,
    )


def _eligible(rows, convert):
    members = []
    for row in rows:
        try:
            members.append(convert(row))
        except (KeyError, IndexError, TypeError, ValueError):
            continue
    return members


async def fetch_candidate_thumbnail(candidate: StockCandidate) -> bytes | None:
    """Best-effort bounded HTTPS thumbnail download for visual contact-sheet review."""
    if candidate.kind != "image":
        return None
    parsed = urlsplit(candidate.media_url)
    thumb_url = candidate.media_url
    if parsed.hostname == "cdn.pixabay.com":
        rewritten, count = re.subn(r"_1280(\.[a-zA-Z0-9]+)$", r"_640\1", parsed.path)
        if count == 1:
            thumb_url = parsed._replace(path=rewritten).geturl()
    try:
        return await _fetch(candidate.provider, thumb_url, purpose="media", limit=_MAX_THUMB_BYTES)
    except StockMediaError:
        if thumb_url != candidate.media_url:
            try:
                return await _fetch(candidate.provider, candidate.media_url, purpose="media", limit=_MAX_THUMB_BYTES)
            except StockMediaError:
                return None
        return None


def _pixabay_orientation(orientation: str) -> str:
    return {
        "landscape": "horizontal",
        "portrait": "vertical",
    }.get(orientation, "all")


async def _search(provider, query, kind, *, orientation: str = "any"):
    if provider != "pixabay":
        raise StockMediaError(f"unsupported stock provider: {provider}")
    api_key = _pixabay_key()
    clean_query = query.strip()[:100]
    kinds = ["video", "image"] if kind == "any" else [kind]
    per_page = 4 if len(kinds) > 1 else 8
    members: list[StockCandidate] = []
    for media in kinds:
        if media == "image":
            params = {
                "key": api_key,
                "q": clean_query,
                "image_type": "photo",
                "orientation": _pixabay_orientation(orientation),
                "safesearch": "true",
                "per_page": per_page,
            }
            data = await _json(provider, _PIXABAY_IMAGES, params=params)
        else:
            params = {
                "key": api_key,
                "q": clean_query,
                "video_type": "film",
                "safesearch": "true",
                "per_page": per_page,
            }
            data = await _json(provider, _PIXABAY_VIDEOS, params=params)
        members.extend(_eligible(data.get("hits") or [], lambda row, m=media: _pixabay_member(row, m)))
    return members


async def search_media(
    query: str, media_type: str, orientation: str = "any",
) -> tuple[list[StockCandidate], dict[str, str]]:
    """Report each unavailable provider while retaining other verified results."""
    if (
        media_type not in {"any", "video", "image"}
        or orientation not in {"any", "landscape", "portrait", "square"}
        or not 0 < len(query.strip()) <= 240
    ):
        raise StockMediaError("invalid stock query or media type")
    providers = list(_HOSTS)
    results = await asyncio.gather(
        *(_search(p, query, media_type, orientation=orientation) for p in providers),
        return_exceptions=True,
    )
    members, unavailable = [], {}
    for provider, result in zip(providers, results, strict=True):
        if isinstance(result, (StockMediaError, KeyError, TypeError, IndexError)):
            unavailable[provider] = str(result)
        elif isinstance(result, BaseException):
            raise result
        else:
            members.extend(result)
    return members, unavailable


def _pixabay_rendition(url: str):
    parsed = urlsplit(url)
    params = parse_qsl(parsed.query, keep_blank_values=True)
    return (
        parsed.scheme,
        parsed.netloc,
        parsed.path,
        [(k, v) for k, v in params if k.lower() not in _SIGNATURE_PARAMS],
    )


async def refresh_candidate(candidate: StockCandidate) -> StockCandidate:
    """Fetch the Pixabay record by durable ID and re-evaluate its current license."""
    provider, ident, kind = candidate.provider, candidate.provider_id, candidate.kind
    if provider != "pixabay" or not ident.isdecimal():
        raise StockMediaError("invalid stock provider identifier")
    try:
        endpoint = _PIXABAY_VIDEOS if kind == "video" else _PIXABAY_IMAGES
        data = await _json(provider, endpoint, params={"key": _pixabay_key(), "id": ident})
        hits = data.get("hits") or []
        if not hits:
            raise StockMediaError("provider record no longer exists")
        current = _pixabay_member(hits[0], kind)
    except (KeyError, TypeError, IndexError) as exc:
        raise StockMediaError("provider record is missing required media or rights") from exc
    # Pixabay's ?id= lookup returns a different tag order/subset than search hits;
    # keep the original title while strictly checking identity, author, URLs, and license.
    expected = replace(candidate, title=current.title)
    if _pixabay_rendition(current.media_url) == _pixabay_rendition(candidate.media_url):
        expected = replace(expected, media_url=current.media_url)
    elif (
        current.provider_id == candidate.provider_id
        and current.source_url == candidate.source_url
        and current.author == candidate.author
        and current.license == candidate.license
        and current.license_url == candidate.license_url
        and urlsplit(current.media_url).path.startswith("/get/")
    ):
        # Pixabay ephemeral /get/<hash>_1280.jpg URLs rotate their token path on refresh.
        expected = replace(expected, media_url=current.media_url)
    if current != expected:
        raise StockMediaError("provider media, credit or license changed; search again")
    return replace(current, title=candidate.title)


async def download_candidate(candidate: StockCandidate) -> bytes:
    return await _fetch(
        candidate.provider,
        candidate.media_url,
        purpose="media",
        limit=_MAX_MEDIA_BYTES,
    )
