"""Zero-key web access for the research loop (ADR-052 B4 pilot).

DuckDuckGo's HTML endpoint needs no API key; fetching a page's readable
text is one GET plus stdlib tag-stripping. Both functions DEGRADE HONESTLY
— empty on any network/parse failure, never raising into the node:
research is best-effort enrichment, and the loop's agent reads an empty
result as "this trail ran dry", not as an exception.

``trust_env=True`` is explicit: the runner's HTTPS_PROXY (the render-proxy
precedent) must apply to these calls.
"""

import asyncio
import io
import re
from html.parser import HTMLParser
from typing import Literal
from urllib.parse import parse_qs, urlparse

import httpx
from PIL import Image
import structlog

from app.config import settings
from app.providers.llm.base import current_media_models

logger = structlog.get_logger(__name__)

DDG_HTML_URL = "https://html.duckduckgo.com/html/"

# A search snippet is untrusted input: a hostile page could try to point the
# agent's fetch at the box itself (cloud metadata, the API, localhost
# services). The tool set is fixed and the loop is capped, but the fetch
# side also refuses obviously-internal hosts outright — cheap, structural.
_BLOCKED_HOSTS = {"localhost", "127.0.0.1", "::1", "0.0.0.0"}


def _host_blocked(url: str) -> bool:
    """Obviously-internal hosts (loopback / RFC1918 / link-local). The 172
    private range is 172.16-172.31 — checked by octet, not prefix string,
    so public 172.x hosts stay fetchable."""
    host = (urlparse(url).hostname or "").lower()
    if host in _BLOCKED_HOSTS or host.endswith(".local"):
        return True
    parts = host.split(".")
    if len(parts) == 4 and all(p.isdigit() for p in parts):
        first, second = int(parts[0]), int(parts[1])
        return (
            first == 10
            or first == 127
            or (first == 192 and second == 168)
            or (first == 169 and second == 254)
            or (first == 172 and 16 <= second <= 31)
        )
    return False

_HEADERS = {
    # The HTML endpoint 403s default-script agents; a plain browser UA is
    # the documented workaround for the no-key form.
    "User-Agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) "
    "AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36",
}

# One fetched page feeds the agent's evidence at this cap — long articles
# stay inside the prompt budget across the loop's iterations.
FETCH_TEXT_CAP = 6000


class _DdgResultsParser(HTMLParser):
    """Scrape DDG's HTML result page: result links ride class="result__a"
    anchors whose href wraps the target in /l/?uddg=<url-encoded>; snippets
    ride class="result__snippet"."""

    def __init__(self) -> None:
        super().__init__()
        self.results: list[dict[str, str]] = []
        self._current: dict[str, str] | None = None
        self._capture: str | None = None  # "title" | "snippet"

    def handle_starttag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        if tag != "a":
            return
        attr = dict(attrs)
        classes = (attr.get("class") or "").split()
        if "result__a" in classes:
            url = _unwrap_ddg_redirect(attr.get("href") or "")
            self._current = {"title": "", "url": url, "snippet": ""}
            self._capture = "title"
        elif "result__snippet" in classes and self._current is not None:
            self._capture = "snippet"

    def handle_endtag(self, tag: str) -> None:
        if tag != "a":
            return
        if self._capture == "title" and self._current is not None:
            self.results.append(self._current)
            self._current = None
            self._capture = None
        elif self._capture == "snippet":
            self._capture = None

    def handle_data(self, data: str) -> None:
        if self._current is not None and self._capture:
            self._current[self._capture] += data


def _unwrap_ddg_redirect(href: str) -> str:
    """DDG wraps outbound links as /l/?uddg=<encoded>; unwrap to the target."""
    if "uddg=" not in href:
        return href
    query = parse_qs(urlparse(href).query)
    return (query.get("uddg") or [href])[0]


async def _search_minimax(query: str, *, max_results: int) -> list[dict[str, str]]:
    if not settings.minimax_api_key:
        return []
    url = settings.minimax_base_url.rstrip("/") + "/coding_plan/search"
    try:
        async with httpx.AsyncClient(timeout=15.0, trust_env=True) as client:
            resp = await client.post(
                url,
                headers={
                    "Authorization": f"Bearer {settings.minimax_api_key}",
                    "Content-Type": "application/json",
                },
                json={"q": query},
            )
        if resp.status_code != 200:
            logger.warning("minimax_search_http_error", status=resp.status_code)
            return []
        data = resp.json()
        organic = data.get("organic") or []
        results: list[dict[str, str]] = []
        for item in organic:
            link = str(item.get("link") or item.get("url") or "").strip()
            title = str(item.get("title") or "").strip()
            snippet = str(item.get("snippet") or "").strip()
            if not link.startswith("http") or _host_blocked(link):
                continue
            results.append({"title": title or link, "url": link, "snippet": snippet})
            if len(results) >= max_results:
                break
        return results
    except Exception as exc:
        logger.warning("minimax_search_failed", error=type(exc).__name__)
        return []


async def _search_deepseek(query: str, *, max_results: int) -> list[dict[str, str]]:
    if not settings.deepseek_api_key:
        return []
    url = settings.deepseek_base_url.rstrip("/") + "/v1/tools/search"
    try:
        async with httpx.AsyncClient(timeout=15.0, trust_env=True) as client:
            resp = await client.post(
                url,
                headers={
                    "Authorization": f"Bearer {settings.deepseek_api_key}",
                    "Content-Type": "application/json",
                },
                json={"query": query},
            )
        if resp.status_code != 200:
            logger.warning("deepseek_search_http_error", status=resp.status_code)
            return []
        data = resp.json()
        rows = data.get("results") or []
        results: list[dict[str, str]] = []
        for item in rows:
            link = str(item.get("url") or item.get("link") or "").strip()
            title = str(item.get("title") or "").strip()
            snippet = str(item.get("summary") or item.get("snippet") or item.get("content") or "").strip()
            if not link.startswith("http") or _host_blocked(link):
                continue
            results.append({"title": title or link, "url": link, "snippet": snippet})
            if len(results) >= max_results:
                break
        return results
    except Exception as exc:
        logger.warning("deepseek_search_failed", error=type(exc).__name__)
        return []


async def _search_ddg(query: str, *, max_results: int) -> list[dict[str, str]]:
    try:
        async with httpx.AsyncClient(timeout=15.0, trust_env=True) as client:
            resp = await client.get(DDG_HTML_URL, params={"q": query}, headers=_HEADERS)
        if resp.status_code != 200:
            return []
        parser = _DdgResultsParser()
        parser.feed(resp.text)
        return [
            r
            for r in parser.results
            if r["url"].startswith("http") and "duckduckgo.com" not in r["url"]
        ][:max_results]
    except httpx.HTTPError:
        return []


def _search_order(preferred: str | None = None) -> list[str]:
    selected = preferred or (current_media_models() or {}).get("search") or ""
    order: list[str] = []
    if selected == "deepseek-search":
        order.extend(["deepseek-search", "minimax-search", "duckduckgo"])
    elif selected == "duckduckgo":
        order.extend(["duckduckgo", "minimax-search", "deepseek-search"])
    else:
        order.extend(["minimax-search", "deepseek-search", "duckduckgo"])
    return order


async def web_search(
    query: str, *, max_results: int = 8, provider: str | None = None
) -> list[dict[str, str]]:
    """Search the web via the selected search model (MiniMax / DeepSeek) with automatic fallback."""
    runners = {
        "minimax-search": _search_minimax,
        "deepseek-search": _search_deepseek,
        "duckduckgo": _search_ddg,
    }
    for name in _search_order(provider):
        hits = await runners[name](query, max_results=max_results)
        if hits:
            return hits
    return []


class _TextExtractor(HTMLParser):
    """Readable text out of an HTML page: skip script/style/navigation
    chrome, keep the body text, collapse whitespace."""

    _SKIP = {"script", "style", "noscript", "svg", "head"}

    def __init__(self) -> None:
        super().__init__()
        self._skip_depth = 0
        self.parts: list[str] = []

    def handle_starttag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        if tag in self._SKIP:
            self._skip_depth += 1
        elif tag in ("p", "br", "div", "li", "h1", "h2", "h3", "h4", "tr"):
            self.parts.append("\n")

    def handle_endtag(self, tag: str) -> None:
        if tag in self._SKIP and self._skip_depth > 0:
            self._skip_depth -= 1

    def handle_data(self, data: str) -> None:
        if self._skip_depth == 0:
            self.parts.append(data)

    def text(self) -> str:
        raw = "".join(self.parts)
        lines = [re.sub(r"\s+", " ", line).strip() for line in raw.splitlines()]
        return "\n".join(line for line in lines if line)


async def _fetch_deepseek(url: str, *, max_chars: int) -> str:
    if not settings.deepseek_api_key:
        return ""
    endpoint = settings.deepseek_base_url.rstrip("/") + "/v1/tools/fetch"
    try:
        async with httpx.AsyncClient(timeout=20.0, trust_env=True) as client:
            resp = await client.post(
                endpoint,
                headers={
                    "Authorization": f"Bearer {settings.deepseek_api_key}",
                    "Content-Type": "application/json",
                },
                json={"url": url},
            )
        if resp.status_code != 200:
            return ""
        data = resp.json()
        content = str(data.get("content") or "").strip()
        return content[:max_chars] if content else ""
    except Exception:
        return ""


async def fetch_text(url: str, *, max_chars: int = FETCH_TEXT_CAP) -> str:
    """One page → its readable text (capped); empty on any failure.

    Uses DeepSeek's clean Markdown Fetch API when configured, falling back to
    direct HTTPS fetch + HTML stripping. Internal hosts refuse outright."""
    if _host_blocked(url):
        return ""
    fetched = await _fetch_deepseek(url, max_chars=max_chars)
    if fetched:
        return fetched
    try:
        try:
            async with httpx.AsyncClient(
                timeout=20.0, follow_redirects=True, trust_env=True
            ) as client:
                resp = await client.get(url, headers=_HEADERS)
        except httpx.HTTPError as exc:
            from app.tools.research.capture import (
                _build_aia_ssl_context,
                _is_missing_intermediate_ssl_error,
            )

            if not _is_missing_intermediate_ssl_error(exc):
                return ""
            aia_ctx = await _build_aia_ssl_context(url)
            if aia_ctx is None:
                return ""
            async with httpx.AsyncClient(
                timeout=20.0, follow_redirects=True, trust_env=True, verify=aia_ctx
            ) as client:
                resp = await client.get(url, headers=_HEADERS)
        if resp.status_code != 200:
            return ""
        if _host_blocked(str(resp.url)):
            return ""
        content_type = resp.headers.get("content-type", "")
        if "text/html" not in content_type and "text/plain" not in content_type:
            return ""
        extractor = _TextExtractor()
        extractor.feed(resp.text)
        return extractor.text()[:max_chars]
    except httpx.HTTPError:
        return ""


async def screenshot_web_page(
    url: str,
    *,
    viewport: Literal["desktop", "mobile"] = "desktop",
    timeout_seconds: float = 12.0,
) -> bytes | None:
    """Capture one lightweight read-only viewport JPEG for visual reference.

    Strictly ephemeral: never writes to DB/storage or creates a SourceSnapshot.
    Refuses internal/private hosts via _host_blocked and routes Playwright
    through capture._PolicyProxy. Returns None on any timeout or error.
    """
    if _host_blocked(url):
        return None
    from app.tools.research.capture import _PolicyProxy, resolve_chrome_path

    chrome = resolve_chrome_path()
    if not chrome:
        return None

    vp = (430, 932) if viewport == "mobile" else (1280, 800)
    proxy = _PolicyProxy(
        max_requests=min(80, settings.web_capture_max_requests),
        max_bytes=min(12 * 1024 * 1024, settings.web_capture_max_bytes),
    )
    await proxy.start()
    try:
        from playwright.async_api import async_playwright

        async with asyncio.timeout(timeout_seconds):
            async with async_playwright() as pw:
                args = ["--disable-gpu", "--hide-scrollbars", "--mute-audio"]
                if settings.chrome_no_sandbox:
                    args.append("--no-sandbox")
                browser = await pw.chromium.launch(
                    executable_path=chrome,
                    headless=True,
                    args=args,
                    proxy={"server": f"http://127.0.0.1:{proxy.port}"},
                )
                try:
                    page = await browser.new_page(
                        viewport={"width": vp[0], "height": vp[1]},
                        device_scale_factor=1,
                    )
                    await page.goto(
                        url,
                        wait_until="domcontentloaded",
                        timeout=int(max(4.0, timeout_seconds - 3.0) * 1000),
                    )
                    await asyncio.sleep(0.8)
                    if _host_blocked(page.url):
                        return None
                    raw = await page.screenshot(
                        type="jpeg",
                        quality=82,
                        full_page=False,
                        animations="disabled",
                        caret="hide",
                        timeout=4000,
                    )
                finally:
                    await browser.close()
        if not raw:
            return None
        # Bound dimensions to keep multimodal context crisp and light.
        def _normalize_jpeg(data: bytes) -> bytes:
            with Image.open(io.BytesIO(data)) as img:
                rgb = img.convert("RGB")
                rgb.thumbnail((1280, 1280))
                buf = io.BytesIO()
                rgb.save(buf, format="JPEG", quality=82)
                return buf.getvalue()

        return await asyncio.to_thread(_normalize_jpeg, raw)
    except Exception as exc:
        logger.debug("read_web_page_screenshot_failed", url=url[:160], error=type(exc).__name__)
        return None
    finally:
        await proxy.stop()
