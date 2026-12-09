"""License-checked visual stock providers and bounded HTTPS downloads."""
from __future__ import annotations

import asyncio
import html
import json
import os
import re
from dataclasses import dataclass, replace
from pathlib import PurePosixPath
from urllib.parse import parse_qsl, quote, urljoin, urlsplit

import httpx
from dotenv import dotenv_values

from app.config import settings
from app.tools.research.capture import CaptureError, _resolve_verified_ips

_COMMONS = "https://commons.wikimedia.org/w/api.php"
_COMMONS_MAX_WIDTH = 1920
_COMMONS_THUMB_WIDTH = 480
_MAX_THUMB_BYTES = 2 * 1024 * 1024
_ARCHIVE = "https://archive.org"
_PEXELS = "https://api.pexels.com/v1"
_PEXELS_LICENSE = "https://www.pexels.com/license/"
_SIGNATURE_PARAMS = {"s", "sig", "signature", "token", "expires", "key-pair-id", "policy",
                     "oauth2_token_id", "x-amz-signature", "x-amz-date", "x-amz-expires",
                     "x-amz-credential", "x-amz-security-token"}
_PD_MARK = "https://creativecommons.org/publicdomain/mark/1.0/"
_HOSTS = {
    "wikimedia": {
        "api": {"commons.wikimedia.org"}, "source": {"commons.wikimedia.org"},
        "media": {"upload.wikimedia.org", "thumb.wikimedia.org"},
    },
    "internet_archive": {
        "api": {"archive.org"}, "source": {"archive.org"}, "media": {"archive.org"},
    },
    "pexels": {
        "api": {"api.pexels.com"}, "source": {"www.pexels.com", "pexels.com"},
        "media": {"images.pexels.com", "videos.pexels.com", "player.vimeo.com",
                  "vod-progressive.akamaized.net", "vod-progressive-ak.vimeocdn.com",
                  "vod-progressive-cf.vimeocdn.com"},
    },
}
_FILE_KINDS = {
    ".jpg": "image", ".jpeg": "image", ".png": "image", ".webp": "image",
    ".mp4": "video", ".mov": "video", ".webm": "video", ".ogv": "video",
}
_MAX_MEDIA_BYTES = 32 * 1024 * 1024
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
    if provider == "internet_archive" and purpose == "media":
        allowed |= bool(re.fullmatch(r"(?:ia\d+\.[a-z0-9-]+|dn\d+)\.archive\.org", host))
        allowed |= bool(re.fullmatch(r"dn\d+\.ca\.archive\.org", host))
    if (parsed.scheme != "https" or not allowed or port not in {None, 443}
            or parsed.username is not None or parsed.password is not None or parsed.fragment):
        raise StockMediaError(f"untrusted {provider} {purpose} URL")
    return host


def normalize_license(raw: str) -> tuple[str, str]:
    """Accept exact CC deeds, including older HTTP spellings, /deed.en suffixes, and versioned BY."""
    value = raw.strip().rstrip("/") if isinstance(raw, str) else ""
    match = re.fullmatch(
        r"https?://creativecommons\.org/(publicdomain/(?:zero|mark)/1\.0"
        r"|licenses/by/(?:1\.0|2\.0|2\.5|3\.0|4\.0))"
        r"(?:/deed(?:\.[a-z]{2,3}(?:-[a-z0-9]+)?)?)?",
        value,
    )
    if not match:
        raise StockMediaError("missing or unsupported visual stock license")
    deed = match[1]
    name = ("CC0" if "/zero/" in deed else "Public Domain" if "/mark/" in deed
            else "CC-BY " + deed.rpartition("/")[2])
    return name, f"https://creativecommons.org/{deed}/"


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
        if not isinstance(self.author, str) or (
            not self.author.strip() and self.license not in {"Public Domain", "CC0"}
        ):
            raise StockMediaError("stock license requires a credited author")
        if self.provider == "pexels":
            valid = (self.license, self.license_url) == ("Pexels License", _PEXELS_LICENSE)
        else:
            valid = (self.license, self.license_url) == normalize_license(self.license_url)
        if not valid:
            raise StockMediaError("stock license does not match its provider and deed")

    @property
    def attribution(self) -> str:
        credit = f"{self.title} — {self.author}" if self.author else self.title
        return f"{credit} ({self.provider}) · {self.source_url} · {self.license} {self.license_url}"


async def _fetch(provider, url, *, purpose, limit, params=None, headers=None) -> bytes:
    current = str(httpx.URL(url, params=params)) if params else url
    try:
        async with asyncio.timeout(24), httpx.AsyncClient(
            timeout=httpx.Timeout(12, connect=5), follow_redirects=False, trust_env=False,
            limits=httpx.Limits(max_keepalive_connections=0),
        ) as client:
            for _ in range(4):
                host = validate_url(provider, current, purpose)
                ips = await _resolve_verified_ips(host)
                # Dial exactly a verified address; TLS verifies the original hostname.
                target = httpx.URL(current).copy_with(host=ips[0])
                request_headers = {
                    "User-Agent": "Repurposer/1.0 (stock media for video editing)",
                    "Accept-Encoding": "identity", **(headers or {}), "Host": host,
                }
                async with client.stream("GET", target, headers=request_headers,
                                         extensions={"sni_hostname": host}) as response:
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
        raise StockMediaError(f"{provider} connection failed: {exc}") from exc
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


def _plain(value) -> str:
    return html.unescape(re.sub("<[^>]+>", "", value)).strip() if isinstance(value, str) else ""


def _commons_matches_quality(info: dict, *, orientation: str = "any") -> bool:
    """Filter Wikimedia image candidates by photographic resolution & requested orientation."""
    width = info.get("width")
    height = info.get("height")
    if not isinstance(width, int) or not isinstance(height, int) or width <= 0 or height <= 0:
        return True
    if width < 900 or height < 600:
        return False
    ratio = width / height
    if orientation == "landscape":
        return 1.2 <= ratio <= 2.35
    if orientation == "portrait":
        return 0.42 <= ratio <= 0.85
    if orientation == "square":
        return 0.85 <= ratio <= 1.18
    return 0.42 <= ratio <= 2.5


def _commons_member(page, *, orientation: str = "any", enforce_quality: bool = False) -> StockCandidate:
    info = page["imageinfo"][0]
    fields = {k: _plain(v["value"]) for k, v in info["extmetadata"].items()}
    short = fields.get("LicenseShortName", "").lower()
    raw_license = fields.get("LicenseUrl")
    if not raw_license and short == "public domain" and fields.get("Copyrighted") == "False":
        raw_license = _PD_MARK
    license_name, deed = normalize_license(raw_license)
    if short and short.replace("-", " ") not in {
        license_name.lower().replace("-", " "), "cc0 1.0" if license_name == "CC0" else "",
    }:
        raise StockMediaError("Commons license fields disagree")
    raw_url = info["url"]
    kind = _FILE_KINDS.get(PurePosixPath(urlsplit(raw_url).path).suffix.lower())
    if enforce_quality and kind == "image" and not _commons_matches_quality(info, orientation=orientation):
        raise StockMediaError("Commons image did not match resolution or orientation filter")
    # Use bounded rendition when Wikimedia supplies a valid HTTPS JPEG/PNG/WebP thumburl
    # (keeps large 40MB DSLR originals within byte/megapixel budgets deterministically).
    thumb_url = info.get("thumburl")
    if (
        kind == "image"
        and isinstance(thumb_url, str)
        and thumb_url
        and _FILE_KINDS.get(PurePosixPath(urlsplit(thumb_url).path).suffix.lower()) == "image"
    ):
        media_url = thumb_url
    else:
        media_url = raw_url
    author = fields.get("Attribution") or fields.get("Artist", "")
    return StockCandidate("wikimedia", str(page["pageid"]), kind, page["title"], author,
                          info["descriptionurl"], media_url, license_name, deed)


async def _commons_pages(**params):
    result = await _json("wikimedia", _COMMONS, params={
        "action": "query", "format": "json", "formatversion": 2, "prop": "imageinfo",
        "iiprop": "url|size|extmetadata", "iiurlwidth": _COMMONS_MAX_WIDTH,
        "iiextmetadatalanguage": "en", **params,
    })
    if "error" in result:
        raise StockMediaError("Commons rejected the query")
    return result.get("query", {}).get("pages", [])


def _archive_license(metadata):
    rights = metadata.get("rights")
    if rights is None:
        rights = ""
    if not isinstance(rights, str):
        raise StockMediaError("ambiguous Archive rights statement")
    rights = _plain(rights).casefold().strip().rstrip(".")
    raw_license = metadata.get("licenseurl")
    if not raw_license and rights in {"public domain", "public domain mark 1.0"}:
        raw_license = _PD_MARK
    name, deed = normalize_license(raw_license)
    # A machine-readable deed must agree with the accompanying rights assertion.
    labels = {name.casefold(), name.casefold().replace("-", " "), deed.rstrip("/")}
    if name == "CC0":
        labels.update({"cc0 1.0", "cc0 1.0 universal", "public domain"})
    if name == "Public Domain":
        labels.add("public domain mark 1.0")
    if rights.startswith(("http://", "https://")):
        rights = normalize_license(rights)[1]
    if rights and rights.rstrip("/") not in labels:
        raise StockMediaError("Archive rights statement is ambiguous or contradicts the license")
    return name, deed


def _archive_member(record, kind, file_name=None) -> StockCandidate:
    meta = record["metadata"]
    identifier = meta["identifier"]
    if not re.fullmatch(r"[a-zA-Z0-9][a-zA-Z0-9_.-]{0,119}", identifier):
        raise StockMediaError("invalid Archive identifier")
    license_name, deed = _archive_license(meta)
    author = meta.get("creator")
    if isinstance(author, list):
        author = ", ".join(_plain(item) for item in author)
    for entry in record["files"]:
        name = entry["name"]
        if (PurePosixPath(name).name != name or name.startswith((".", "__")) or "\\" in name
                or (file_name and file_name != name)
                or _FILE_KINDS.get(PurePosixPath(name).suffix.lower()) != kind
                or entry.get("private") in {True, "true"}):
            continue
        if "licenseurl" in entry or "rights" in entry:
            file_rights = {"licenseurl": deed, **entry}
            if _archive_license(file_rights) != (license_name, deed):
                continue
        size = str(entry.get("size", ""))
        if not size.isdigit() or not 0 < int(size) <= _MAX_MEDIA_BYTES:
            continue
        return StockCandidate(
            "internet_archive", f"{identifier}/{name}", kind, _plain(meta["title"]),
            _plain(author), f"{_ARCHIVE}/details/{identifier}",
            f"{_ARCHIVE}/download/{identifier}/{quote(name, safe='')}", license_name, deed,
        )
    raise StockMediaError("Archive item has no licensed file within the media limit")


def _pexels_member(row, kind):
    if kind == "image":
        media_url = row["src"]["large"]
        author = row["photographer"]
    else:
        files = [f for f in row["video_files"] if f["file_type"] == "video/mp4" and f.get("width")]
        if not files:
            raise StockMediaError("Pexels video has no MP4 rendition")
        media_url = min(files, key=lambda f: abs(int(f["width"]) - 1280))["link"]
        author = row["user"]["name"]
    return StockCandidate("pexels", str(row["id"]), kind, row.get("alt") or f"Pexels {row['id']}",
                          author, row["url"], media_url, "Pexels License", _PEXELS_LICENSE)


def _eligible(rows, convert):
    members = []
    for row in rows:
        try:
            members.append(convert(row))
        except (KeyError, IndexError, TypeError, ValueError):
            # Search results mix unsupported files/licences with usable records.
            continue
    return members


def _wikimedia_thumb_url(media_url: str, width: int = _COMMONS_THUMB_WIDTH) -> str:
    """Derive a lightweight Wikimedia thumbnail URL from an existing Wikimedia media URL."""
    parsed = urlsplit(media_url)
    if parsed.hostname not in {"upload.wikimedia.org", "thumb.wikimedia.org"}:
        return media_url
    # Already a /thumb/.../<N>px-<name> rendition: swap width prefix cleanly.
    rewritten = re.sub(r"/\d+px-([^/]+)$", rf"/{width}px-\1", parsed.path)
    if rewritten != parsed.path:
        return parsed._replace(path=rewritten).geturl()
    return media_url


async def fetch_candidate_thumbnail(candidate: StockCandidate) -> bytes | None:
    """Best-effort bounded HTTPS thumbnail download for visual contact-sheet review."""
    if candidate.kind != "image":
        return None
    url = _wikimedia_thumb_url(candidate.media_url) if candidate.provider == "wikimedia" else candidate.media_url
    try:
        return await _fetch(candidate.provider, url, purpose="media", limit=_MAX_THUMB_BYTES)
    except StockMediaError:
        if url != candidate.media_url:
            try:
                return await _fetch(candidate.provider, candidate.media_url, purpose="media", limit=_MAX_THUMB_BYTES)
            except StockMediaError:
                return None
        return None


_QUERY_FILLER_WORDS = frozenset({
    "a", "an", "the", "of", "in", "on", "with", "and", "or", "for", "to", "at", "by", "from",
    "close", "closeup", "up", "detail", "details", "shot", "view", "photo", "image", "video",
    "clip", "footage", "background", "aesthetic", "cinematic", "editorial", "lifestyle",
    "style", "mood", "vibe", "scene", "texture", "macro", "wide", "high", "resolution",
})


def _wikimedia_fallback_queries(query: str) -> list[str]:
    """Build progressively shorter core queries when Wikimedia's strict-AND search misses long phrases."""
    raw_words = [w for w in re.findall(r"[A-Za-z0-9\u4e00-\u9fff]+", query) if len(w) >= 2]
    if len(raw_words) <= 2:
        return []
    core = [w for w in raw_words if w.lower() not in _QUERY_FILLER_WORDS]
    if not core:
        core = raw_words
    candidates: list[str] = []
    if len(core) >= 2:
        candidates.append(f"{core[0]} {core[1]}")
    if core:
        candidates.append(core[0])
    if len(core) >= 2 and core[1].lower() != core[0].lower():
        candidates.append(core[1])
    seen_q = {query.strip().lower()}
    out: list[str] = []
    for q in candidates:
        low = q.strip().lower()
        if low and low not in seen_q:
            seen_q.add(low)
            out.append(q)
    return out


async def _search(provider, query, kind, *, orientation: str = "any"):
    if provider == "wikimedia":
        media_filter = {"video": " filetype:video", "image": " filetype:bitmap", "any": ""}
        seen: set[str] = set()
        members: list[StockCandidate] = []

        def _collect(pages, *, enforce_quality: bool) -> None:
            for candidate in _eligible(
                pages,
                lambda page: _commons_member(page, orientation=orientation, enforce_quality=enforce_quality),
            ):
                if kind not in {"any", candidate.kind} or candidate.provider_id in seen:
                    continue
                seen.add(candidate.provider_id)
                members.append(candidate)

        async def _run_commons_query(q: str) -> None:
            # For images, prioritize CC0 Unsplash editorial photography archived on Wikimedia Commons
            # (zero API key, far higher photographic quality than encyclopedia diagrams), then top up
            # with general Commons results so niche subjects still resolve cleanly.
            if kind in {"image", "any"} and "unsplash" not in q.lower():
                try:
                    unsplash_pages = await _commons_pages(
                        generator="search", gsrnamespace=6, gsrlimit=12,
                        gsrsearch=f"Unsplash {q} filetype:bitmap",
                    )
                    _collect(unsplash_pages, enforce_quality=True)
                except StockMediaError:
                    pass

            if len(members) < 6:
                pages = await _commons_pages(
                    generator="search", gsrnamespace=6, gsrlimit=16,
                    gsrsearch=q + media_filter[kind],
                )
                _collect(pages, enforce_quality=(kind == "image"))
                # Relax orientation/resolution gate only if strict pass found nothing.
                if not members:
                    _collect(pages, enforce_quality=False)

        await _run_commons_query(query)
        if len(members) < 4:
            for fallback_q in _wikimedia_fallback_queries(query):
                try:
                    await _run_commons_query(fallback_q)
                except StockMediaError:
                    continue
                if len(members) >= 6:
                    break

        return members[:8]
    if provider == "pexels":
        kinds = ["video", "image"] if kind == "any" else [kind]
        members = []
        pexels_params = {"query": query, "per_page": 4}
        if orientation in {"landscape", "portrait", "square"}:
            pexels_params["orientation"] = orientation
        for media in kinds:
            path, field = ("videos/search", "videos") if media == "video" else ("search", "photos")
            data = await _json(provider, f"{_PEXELS}/{path}",
                               params=pexels_params,
                               headers={"Authorization": _pexels_key()})
            members.extend(_eligible(data[field], lambda row: _pexels_member(row, media)))
        return members
    media = {"video": "movies", "image": "image", "any": "(movies OR image)"}[kind]
    phrase = query.replace("\\", "\\\\").replace('"', '\\"')
    result = await _json(provider, f"{_ARCHIVE}/advancedsearch.php", params={
        "q": f'"{phrase}" AND mediatype:{media} AND (licenseurl:* OR rights:"public domain")',
        "fl[]": "identifier", "rows": 4, "output": "json",
    })
    members = []
    for doc in result["response"]["docs"]:
        record = await _archive_record(doc["identifier"])
        types = {"movies": "video", "image": "image"}
        media_kind = types.get(record.get("metadata", {}).get("mediatype"))
        if media_kind and kind in {"any", media_kind}:
            members.extend(_eligible([record], lambda row: _archive_member(row, media_kind)))
    return members


def _pexels_key():
    key = os.environ.get("PEXELS_API_KEY")
    if key is None:
        key = dotenv_values(settings.model_config["env_file"]).get("PEXELS_API_KEY")
    if not key or not key.strip():
        raise StockMediaError("PEXELS_API_KEY is not configured")
    return key.strip()


async def _archive_record(identifier):
    if not isinstance(identifier, str) or not re.fullmatch(r"[a-zA-Z0-9][\w.-]{0,119}", identifier):
        raise StockMediaError("invalid Archive identifier")
    data = await _json("internet_archive", f"{_ARCHIVE}/metadata/{identifier}")
    if data.get("metadata", {}).get("identifier") != identifier:
        raise StockMediaError("Archive item identity changed")
    return data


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
    results = await asyncio.gather(*(_search(p, query, media_type, orientation=orientation) for p in providers),
                                   return_exceptions=True)
    members, unavailable = [], {}
    for provider, result in zip(providers, results, strict=True):
        if isinstance(result, (StockMediaError, KeyError, TypeError, IndexError)):
            unavailable[provider] = str(result)
        elif isinstance(result, BaseException):
            raise result
        else:
            members.extend(result)
    return members, unavailable


def _pexels_rendition(url):
    parsed = urlsplit(url)
    params = parse_qsl(parsed.query, keep_blank_values=True)
    return (parsed.scheme, parsed.netloc, parsed.path,
            [(k, v) for k, v in params if k.lower() not in _SIGNATURE_PARAMS])


async def refresh_candidate(candidate: StockCandidate) -> StockCandidate:
    """Fetch the provider record by durable ID and re-evaluate its current license."""
    provider, ident, kind = candidate.provider, candidate.provider_id, candidate.kind
    try:
        if provider == "internet_archive":
            identifier, _, file_name = ident.partition("/")
            current = _archive_member(await _archive_record(identifier), kind, file_name)
        elif not ident.isdecimal():
            raise StockMediaError("invalid stock provider identifier")
        elif provider == "wikimedia":
            current = _commons_member((await _commons_pages(pageids=ident))[0])
        else:
            path = "videos/videos" if kind == "video" else "photos"
            row = await _json(provider, f"{_PEXELS}/{path}/{ident}",
                              headers={"Authorization": _pexels_key()})
            current = _pexels_member(row, kind)
    except (KeyError, TypeError, IndexError) as exc:
        raise StockMediaError("provider record is missing required media or rights") from exc
    expected = candidate
    if provider == "pexels" and _pexels_rendition(current.media_url) == _pexels_rendition(
        candidate.media_url
    ):
        expected = replace(candidate, media_url=current.media_url)
    if current != expected:
        raise StockMediaError("provider media, credit or license changed; search again")
    return current


async def download_candidate(candidate: StockCandidate) -> bytes:
    return await _fetch(candidate.provider, candidate.media_url,
                        purpose="media", limit=_MAX_MEDIA_BYTES)
