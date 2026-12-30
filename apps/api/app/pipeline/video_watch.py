"""Deep video & creator profile watcher with first-class Bilibili, Douyin, and global
platform support. Extracts clean URLs from raw share text, fetches public videos/subtitles/
comments via yt-dlp + Bilibili/Douyin fallbacks + local faster-whisper ASR, compresses full
watchable MP4 + storyboard keyframes via ffmpeg/PyAV, and runs Rookie's multimodal video LLM
(gemini-4-neon) to produce structured reverse-engineering Markdown reports.
"""

from __future__ import annotations

import asyncio
import base64
import ipaddress
import re
import socket
import subprocess
import tempfile
import threading
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any
from urllib.parse import urljoin, urlparse

import httpx
import structlog

logger = structlog.get_logger()

_MAX_DOWNLOAD_BYTES = 85 * 1024 * 1024  # 85 MB raw download cap per video
_MAX_INLINE_VIDEO_BYTES = 11 * 1024 * 1024  # Keep base64 video payload safely under gateway limits
_MAX_VIDEOS_PER_PROFILE = 5
_MAX_REDIRECT_HOPS = 5
_PER_VIDEO_WATCH_TIMEOUT_S = 180.0
_WATCH_SEMAPHORE = asyncio.Semaphore(2)
_WHISPER_MODEL_LOCK = threading.Lock()
_WHISPER_MODEL: Any | None = None
_URL_IN_TEXT_RE = re.compile(r"https?://[^\s\"'<>，。！？、）】]+", re.IGNORECASE)
_VTT_TIMESTAMP_RE = re.compile(
    r"^(?:\d{1,2}:)?\d{2}:\d{2}[.,]\d{3}\s*-->\s*(?:\d{1,2}:)?\d{2}:\d{2}[.,]\d{3}"
)
_HTML_TAG_RE = re.compile(r"<[^>]+>")
_BV_RE = re.compile(r"(BV[0-9A-Za-z]{10})")
_DOUYIN_ID_RE = re.compile(r"/(?:video|note|share/video)/(\d{10,24})")
_MOBILE_UA = (
    "Mozilla/5.0 (iPhone; CPU iPhone OS 18_2 like Mac OS X) "
    "AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.2 Mobile/15E148 Safari/604.1"
)
_DESKTOP_UA = (
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) "
    "AppleWebKit/537.36 (KHTML, like Gecko) Chrome/134.0.0.0 Safari/537.36"
)


class VideoWatchError(RuntimeError):
    """Domain error surfaced cleanly to API callers."""


@dataclass
class WatchedVideoEvidence:
    url: str
    title: str
    creator: str | None = None
    platform: str = "Web"
    duration_seconds: float | None = None
    view_count: int | None = None
    like_count: int | None = None
    comment_count: int | None = None
    upload_date: str | None = None
    description: str = ""
    transcript: str = ""
    top_comments: list[str] = field(default_factory=list)
    video_mp4_bytes: bytes | None = None
    storyboard_jpeg_bytes: bytes | None = None
    warnings: list[str] = field(default_factory=list)


@dataclass
class WatchAnalysisResult:
    mode: str  # "video" | "profile"
    platform: str
    title: str
    creator: str | None
    source_url: str
    watched_videos: list[dict[str, Any]]
    summary_markdown: str
    tags: list[str]
    warnings: list[str] = field(default_factory=list)


def extract_url_from_share_text(raw_input: str) -> str:
    """Pull the first http(s) URL out of raw Douyin/Bilibili/Xiaohongshu share text."""
    text = raw_input.strip()
    if not text:
        return ""
    m = _URL_IN_TEXT_RE.search(text)
    if m:
        url = m.group(0).rstrip(").;,!?")
        while url.endswith("]") and "[" not in url:
            url = url[:-1]
        return url
    return text


def detect_platform_from_url(url: str) -> str:
    host = (urlparse(url).hostname or "").lower()
    if "bilibili.com" in host or "b23.tv" in host:
        return "B站"
    if "douyin.com" in host or "iesdouyin.com" in host:
        return "抖音"
    if "youtube.com" in host or "youtu.be" in host:
        return "YouTube"
    if "tiktok.com" in host:
        return "TikTok"
    if "instagram.com" in host or "instagr.am" in host:
        return "Instagram"
    if host == "x.com" or host.endswith(".x.com") or "twitter.com" in host:
        return "X"
    if "reddit.com" in host or "redd.it" in host:
        return "Reddit"
    if "xiaohongshu.com" in host or "xhslink.com" in host:
        return "小红书"
    return "Web"


def _is_public_ip(ip_obj: ipaddress.IPv4Address | ipaddress.IPv6Address) -> bool:
    if isinstance(ip_obj, ipaddress.IPv6Address) and ip_obj.ipv4_mapped is not None:
        ip_obj = ip_obj.ipv4_mapped
    return bool(ip_obj.is_global and not ip_obj.is_multicast)


def validate_public_watch_url(raw_input: str) -> str:
    url = extract_url_from_share_text(raw_input)
    if not url:
        raise VideoWatchError("请先粘贴博主主页或视频链接（支持直接粘贴抖音/B站整段分享口令）。")
    if not re.match(r"^https?://", url, re.IGNORECASE):
        url = f"https://{url}"
    try:
        parsed = urlparse(url)
    except ValueError as exc:
        raise VideoWatchError("链接格式不正确，请输入完整的 http/https 链接。") from exc
    if parsed.scheme not in ("http", "https") or not parsed.hostname:
        raise VideoWatchError("链接格式不正确，请输入完整的 http/https 链接。")
    if parsed.username or parsed.password:
        raise VideoWatchError("链接不允许包含认证凭据信息。")

    host = parsed.hostname.lower().strip(".")
    if (
        host in ("localhost", "0.0.0.0")
        or host.endswith(".local")
        or host.endswith(".internal")
        or host.endswith(".localhost")
    ):
        raise VideoWatchError("仅支持分析公开外网链接，不允许访问本地/内网地址。")

    try:
        ip = ipaddress.ip_address(host)
        if not _is_public_ip(ip):
            raise VideoWatchError("不允许访问内网或非公网 IP 地址。")
    except ValueError:
        try:
            infos = socket.getaddrinfo(host, None)
            if not infos:
                raise VideoWatchError("目标域名无法解析到有效公网地址。")
            for info in infos:
                addr = ipaddress.ip_address(info[4][0])
                if not _is_public_ip(addr):
                    raise VideoWatchError("目标域名解析到内网或非公网地址，已拒绝访问。")
        except socket.gaierror as exc:
            raise VideoWatchError("目标域名解析失败，请确认链接可公开访问。") from exc

    return url


def is_likely_creator_profile_url(url: str) -> bool:
    """Heuristic for creator homepages/channels before yt-dlp flat extraction."""
    try:
        parsed = urlparse(url)
    except ValueError as exc:
        raise VideoWatchError("链接格式不正确，请输入完整的 http/https 链接。") from exc
    host = (parsed.hostname or "").lower()
    path = parsed.path.rstrip("/")
    if "bilibili.com" in host:
        return "space.bilibili.com" in host
    if "douyin.com" in host:
        return "/user/" in path and "/video/" not in path
    if "youtube.com" in host:
        if any(seg in path for seg in ("/watch", "/shorts/", "/live/", "/embed/")):
            return False
        return (
            path.startswith("/@")
            or path.startswith("/channel/")
            or path.startswith("/c/")
            or path.startswith("/user/")
            or path.endswith("/videos")
            or path.endswith("/shorts")
        )
    if "tiktok.com" in host:
        return path.startswith("/@") and "/video/" not in path
    if "instagram.com" in host:
        return bool(path) and not any(seg in path for seg in ("/reel/", "/reels/", "/p/", "/tv/"))
    if host in ("x.com", "www.x.com", "twitter.com", "www.twitter.com"):
        parts = [p for p in path.split("/") if p]
        return len(parts) == 1 and parts[0].lower() not in ("home", "explore", "search", "i")
    return False


def parse_vtt_or_srt_to_transcript(raw_text: str, max_chars: int = 8000) -> str:
    """Convert VTT/SRT subtitle files into deduplicated, readable timestamped lines."""
    lines: list[str] = []
    current_ts: str | None = None
    last_spoken = ""

    for raw_line in raw_text.splitlines():
        line = raw_line.strip()
        if not line or line.upper().startswith("WEBVTT") or line.startswith("Kind:") or line.startswith("Language:"):
            continue
        if line.isdigit():
            continue
        if _VTT_TIMESTAMP_RE.match(line):
            ts_part = line.split("-->", 1)[0].strip().replace(",", ".")
            parts = ts_part.split(":")
            if len(parts) == 3:
                hh, mm, ss = int(parts[0]), int(parts[1]), int(float(parts[2]))
                current_ts = f"{hh:02d}:{mm:02d}:{ss:02d}" if hh > 0 else f"{mm:02d}:{ss:02d}"
            elif len(parts) == 2:
                mm, ss = int(parts[0]), int(float(parts[1]))
                current_ts = f"{mm:02d}:{ss:02d}"
            continue

        cleaned = _HTML_TAG_RE.sub("", line).replace("&nbsp;", " ").replace("&amp;", "&").strip()
        if not cleaned or cleaned == last_spoken:
            continue
        if last_spoken and (cleaned in last_spoken or last_spoken.endswith(cleaned)):
            continue
        last_spoken = cleaned
        prefix = f"[{current_ts}] " if current_ts else ""
        lines.append(f"{prefix}{cleaned}")

    joined = "\n".join(lines)
    if len(joined) > max_chars:
        return joined[:max_chars].rstrip() + "\n...(字幕过长已截断)"
    return joined


def _resolve_short_redirect_sync(url: str) -> str:
    """Follow b23.tv / v.douyin.com short redirects hop-by-hop, validating every Location before fetching."""
    current = validate_public_watch_url(url)
    host = (urlparse(current).hostname or "").lower()
    if host not in ("b23.tv", "v.douyin.com", "xhslink.com", "vm.tiktok.com", "vt.tiktok.com"):
        return current
    try:
        with httpx.Client(follow_redirects=False, timeout=12.0, headers={"User-Agent": _MOBILE_UA}) as client:
            for _ in range(_MAX_REDIRECT_HOPS):
                resp = client.get(current)
                if not resp.is_redirect:
                    return current
                location = resp.headers.get("location")
                if not location:
                    return current
                next_url = urljoin(current, location.strip())
                # Let VideoWatchError propagate immediately if a redirect targets internal addresses.
                current = validate_public_watch_url(next_url)
    except VideoWatchError:
        raise
    except httpx.HTTPError as exc:
        logger.debug("short_redirect_http_skip", error=str(exc))
    return current


def _fetch_bilibili_hot_comments_sync(url: str, max_comments: int = 12) -> tuple[dict[str, Any], list[str]]:
    """Use Bilibili's public web-interface view & reply APIs to get stats + hot comments reliably."""
    bv_match = _BV_RE.search(url)
    if not bv_match:
        return {}, []
    bvid = bv_match.group(1)
    headers = {"User-Agent": _DESKTOP_UA, "Referer": f"https://www.bilibili.com/video/{bvid}"}
    meta: dict[str, Any] = {}
    comments: list[str] = []
    try:
        with httpx.Client(timeout=10.0, headers=headers) as client:
            view_resp = client.get(f"https://api.bilibili.com/x/web-interface/view?bvid={bvid}")
            if view_resp.status_code == 200:
                vdata = (view_resp.json() or {}).get("data") or {}
                if isinstance(vdata, dict):
                    stat = vdata.get("stat") if isinstance(vdata.get("stat"), dict) else {}
                    owner = vdata.get("owner") if isinstance(vdata.get("owner"), dict) else {}
                    meta = {
                        "aid": vdata.get("aid"),
                        "title": vdata.get("title"),
                        "creator": owner.get("name"),
                        "description": vdata.get("desc"),
                        "duration": vdata.get("duration"),
                        "view_count": stat.get("view"),
                        "like_count": stat.get("like"),
                        "comment_count": stat.get("reply"),
                    }
                    aid = vdata.get("aid")
                    if aid:
                        rep = client.get(
                            f"https://api.bilibili.com/x/v2/reply/main?type=1&oid={aid}&mode=3&ps={max_comments}"
                        )
                        if rep.status_code == 200:
                            replies = ((rep.json() or {}).get("data") or {}).get("replies") or []
                            for r in replies[:max_comments]:
                                if not isinstance(r, dict):
                                    continue
                                content = ((r.get("content") or {}).get("message") or "").replace("\n", " ").strip()
                                uname = ((r.get("member") or {}).get("uname") or "").strip()
                                likes = r.get("like")
                                if content:
                                    badge = f" (👍{likes})" if isinstance(likes, int) and likes > 0 else ""
                                    comments.append(f"- {uname}{badge}: {content[:220]}")
    except Exception as exc:
        logger.debug("bilibili_public_meta_skip", error=str(exc))
    return meta, comments


def _get_ffmpeg_exe() -> str | None:
    try:
        import imageio_ffmpeg

        return imageio_ffmpeg.get_ffmpeg_exe()
    except Exception:
        return None


def _get_whisper_model() -> Any:
    global _WHISPER_MODEL  # noqa: PLW0603
    if _WHISPER_MODEL is not None:
        return _WHISPER_MODEL
    with _WHISPER_MODEL_LOCK:
        if _WHISPER_MODEL is None:
            from faster_whisper import WhisperModel

            _WHISPER_MODEL = WhisperModel("tiny", device="cpu", compute_type="int8")
        return _WHISPER_MODEL


def _transcribe_local_media_sync(src_path: Path, max_chars: int = 6000) -> str:
    """Fallback local faster-whisper ASR when Bilibili/Douyin videos lack subtitle tracks."""
    try:
        model = _get_whisper_model()
        segments, _ = model.transcribe(str(src_path), beam_size=1, vad_filter=True)
        lines: list[str] = []
        for seg in segments:
            text = (seg.text or "").strip()
            if not text:
                continue
            ts = f"{int(seg.start // 60):02d}:{int(seg.start % 60):02d}"
            lines.append(f"[{ts}] {text}")
            if sum(len(x) for x in lines) >= max_chars:
                break
        return "\n".join(lines)[:max_chars]
    except Exception as exc:
        logger.debug("video_watch_asr_fallback_skipped", error=str(exc))
        return ""


def _compress_video_for_multimodal(src_path: Path, out_path: Path, duration_s: float | None) -> bytes | None:
    """Transcode video into a compact 360p watchable MP4 (<= 11MB) preserving audio + full timeline."""
    if not src_path.exists():
        return None
    raw_size = src_path.stat().st_size
    if raw_size <= _MAX_INLINE_VIDEO_BYTES and src_path.suffix.lower() == ".mp4":
        return src_path.read_bytes()

    ffmpeg = _get_ffmpeg_exe()
    if not ffmpeg:
        return src_path.read_bytes() if raw_size <= _MAX_INLINE_VIDEO_BYTES else None

    dur = max(10.0, float(duration_s or 90.0))
    target_total_kbps = max(140, min(680, int((9.2 * 8192) / dur)))
    audio_kbps = 48
    video_kbps = max(90, target_total_kbps - audio_kbps)
    fps = "2" if dur > 180 else ("6" if dur > 75 else "12")

    cmd = [
        ffmpeg,
        "-y",
        "-i",
        str(src_path),
        "-vf",
        f"scale='min(480,iw)':-2,fps={fps}",
        "-c:v",
        "libx264",
        "-preset",
        "veryfast",
        "-b:v",
        f"{video_kbps}k",
        "-maxrate",
        f"{int(video_kbps * 1.3)}k",
        "-bufsize",
        f"{int(video_kbps * 2)}k",
        "-c:a",
        "aac",
        "-ac",
        "1",
        "-b:a",
        f"{audio_kbps}k",
        "-movflags",
        "+faststart",
        str(out_path),
    ]
    try:
        proc = subprocess.run(cmd, capture_output=True, timeout=90, check=False)
        if proc.returncode == 0 and out_path.exists():
            data = out_path.read_bytes()
            if len(data) <= _MAX_INLINE_VIDEO_BYTES:
                return data
    except Exception as exc:
        logger.warning("video_watch_compress_failed", error=str(exc))
    return None


def _build_storyboard_jpeg(src_path: Path, cols: int = 3, rows: int = 4) -> bytes | None:
    """Extract evenly spaced keyframes across the full video into one contact-sheet JPEG."""
    try:
        import io
        import av
        from PIL import Image, ImageDraw

        container = av.open(str(src_path))
        stream = next((s for s in container.streams if s.type == "video"), None)
        if stream is None:
            container.close()
            return None

        duration = float(container.duration / av.time_base) if container.duration else 0.0
        total_slots = cols * rows
        frames: list[tuple[float, Image.Image]] = []

        if duration > 0.5:
            timestamps = [duration * (i + 0.5) / total_slots for i in range(total_slots)]
            for ts in timestamps:
                try:
                    container.seek(int(ts * av.time_base), any_frame=False, backward=True)
                    for frame in container.decode(stream):
                        ft = float(frame.time) if frame.time is not None else ts
                        frames.append((ft, frame.to_image()))
                        break
                except Exception:
                    continue
        else:
            for idx, frame in enumerate(container.decode(stream)):
                if idx % 15 == 0:
                    ft = float(frame.time) if frame.time is not None else float(idx) / 30.0
                    frames.append((ft, frame.to_image()))
                    if len(frames) >= total_slots:
                        break
        container.close()
        if not frames:
            return None

        cell_w, cell_h = 320, 180
        sheet = Image.new("RGB", (cols * cell_w, rows * cell_h), (14, 14, 16))
        draw = ImageDraw.Draw(sheet)
        for idx, (ts, img) in enumerate(frames[:total_slots]):
            r, c = divmod(idx, cols)
            img.thumbnail((cell_w, cell_h))
            ox = c * cell_w + (cell_w - img.width) // 2
            oy = r * cell_h + (cell_h - img.height) // 2
            sheet.paste(img, (ox, oy))
            label = f"{int(ts // 60):02d}:{int(ts % 60):02d}"
            draw.rectangle([c * cell_w + 6, r * cell_h + 6, c * cell_w + 54, r * cell_h + 24], fill=(0, 0, 0))
            draw.text((c * cell_w + 10, r * cell_h + 9), label, fill=(255, 255, 255))

        buf = io.BytesIO()
        sheet.save(buf, format="JPEG", quality=78)
        return buf.getvalue()
    except Exception as exc:
        logger.warning("video_watch_storyboard_failed", error=str(exc))
        return None


def _stream_download_public_video_sync(vurl: str, dest_mp4: Path) -> bool:
    """Validate every redirect hop and stream-download MP4 with strict _MAX_DOWNLOAD_BYTES cap."""
    current = validate_public_watch_url(vurl)
    headers = {"User-Agent": _MOBILE_UA, "Referer": "https://www.douyin.com/"}
    with httpx.Client(follow_redirects=False, timeout=25.0, headers=headers) as client:
        for _ in range(_MAX_REDIRECT_HOPS):
            with client.stream("GET", current) as resp:
                if resp.is_redirect:
                    location = resp.headers.get("location")
                    if not location:
                        return False
                    current = validate_public_watch_url(urljoin(current, location.strip()))
                    continue
                if resp.status_code != 200:
                    return False
                declared_len = resp.headers.get("content-length")
                if declared_len and declared_len.isdigit() and int(declared_len) > _MAX_DOWNLOAD_BYTES:
                    return False
                total = 0
                with dest_mp4.open("wb") as fh:
                    for chunk in resp.iter_bytes(chunk_size=65536):
                        if not chunk:
                            continue
                        total += len(chunk)
                        if total > _MAX_DOWNLOAD_BYTES:
                            dest_mp4.unlink(missing_ok=True)
                            return False
                        fh.write(chunk)
                if total <= 40_000:
                    dest_mp4.unlink(missing_ok=True)
                    return False
                return True
    return False


def _douyin_playwright_fallback_sync(url: str, dest_mp4: Path) -> dict[str, Any] | None:
    """When yt-dlp hits Douyin fresh-cookie walls, render the mobile share page in Playwright
    to capture the real play URL, title, author, and download the MP4 cleanly."""
    m = _DOUYIN_ID_RE.search(url)
    share_url = f"https://www.iesdouyin.com/share/video/{m.group(1)}/" if m else url
    share_url = validate_public_watch_url(share_url)
    try:
        from playwright.sync_api import sync_playwright

        video_candidates: list[str] = []
        title = ""
        creator = ""
        with sync_playwright() as p:
            browser = p.chromium.launch(headless=True)
            try:
                context = browser.new_context(
                    user_agent=_MOBILE_UA,
                    viewport={"width": 390, "height": 844},
                    locale="zh-CN",
                )

                def _guard_route(route: Any) -> None:
                    req_url = str(route.request.url or "")
                    if req_url.startswith(("data:", "blob:", "about:")):
                        route.continue_()
                        return
                    try:
                        validate_public_watch_url(req_url)
                        route.continue_()
                    except VideoWatchError:
                        route.abort("blockedbyclient")

                context.route("**/*", _guard_route)
                page = context.new_page()

                def _on_response(resp: Any) -> None:
                    try:
                        ct = (resp.headers or {}).get("content-type", "")
                        if "video/" in ct or ".mp4" in resp.url or "aweme/v1/play" in resp.url:
                            video_candidates.append(resp.url)
                    except Exception:
                        pass

                page.on("response", _on_response)
                page.goto(share_url, wait_until="domcontentloaded", timeout=20000)
                page.wait_for_timeout(2500)

                dom_info = page.evaluate(
                    """() => {
                      const v = document.querySelector('video');
                      const src = v?.currentSrc || v?.src || v?.querySelector('source')?.src || '';
                      const title = document.title || '';
                      const desc = document.querySelector('meta[name="description"]')?.getAttribute('content') || '';
                      return { src, title, desc };
                    }"""
                )
                if isinstance(dom_info, dict):
                    if dom_info.get("src"):
                        video_candidates.insert(0, str(dom_info["src"]))
                    title = str(dom_info.get("desc") or dom_info.get("title") or "").strip()
            finally:
                browser.close()

        for vurl in video_candidates:
            if not vurl.startswith(("http://", "https://")):
                continue
            try:
                if _stream_download_public_video_sync(vurl, dest_mp4):
                    return {"title": title or "抖音视频", "creator": creator or None, "webpage_url": url}
            except Exception:
                continue
    except Exception as exc:
        logger.debug("douyin_playwright_fallback_failed", error=str(exc))
    return None


def _extract_flat_entries_sync(url: str, max_videos: int) -> dict[str, Any]:
    import yt_dlp

    target = validate_public_watch_url(url)
    parsed = urlparse(target)
    if "space.bilibili.com" in (parsed.hostname or "").lower() and not parsed.path.rstrip("/").endswith("/video"):
        target = f"{target.rstrip('/')}/video"

    ydl_opts: dict[str, Any] = {
        "quiet": True,
        "no_warnings": True,
        "extract_flat": "in_playlist",
        "playlistend": max(12, max_videos * 4),
        "socket_timeout": 20,
        "ignoreerrors": True,
        "allowed_extractors": ["default", "-generic"],
        "http_headers": {
            "User-Agent": _DESKTOP_UA,
            **({"Referer": "https://www.bilibili.com/"} if "bilibili.com" in target else {}),
        },
    }
    with yt_dlp.YoutubeDL(ydl_opts) as ydl:
        info = ydl.extract_info(target, download=False)
    return info if isinstance(info, dict) else {}


def _select_representative_urls(flat_info: dict[str, Any], max_videos: int) -> tuple[str | None, list[dict[str, Any]]]:
    """Flatten nested YouTube/Bilibili channel tabs and pick top representative videos."""
    creator = (
        flat_info.get("channel")
        or flat_info.get("uploader")
        or flat_info.get("title")
        or None
    )
    collected: list[dict[str, Any]] = []
    seen: set[str] = set()

    def walk(node: Any, depth: int = 0) -> None:
        if depth > 4 or not isinstance(node, dict):
            return
        entries = node.get("entries")
        if isinstance(entries, list):
            for entry in entries:
                walk(entry, depth + 1)
            return
        raw_url = node.get("webpage_url") or node.get("url")
        if not isinstance(raw_url, str) or not raw_url.strip():
            return
        if not raw_url.startswith("http"):
            if raw_url.startswith("BV"):
                raw_url = f"https://www.bilibili.com/video/{raw_url}"
            elif len(raw_url) == 11:
                raw_url = f"https://www.youtube.com/watch?v={raw_url}"
            else:
                return
        if raw_url in seen:
            return
        seen.add(raw_url)
        collected.append(
            {
                "url": raw_url,
                "title": str(node.get("title") or "").strip(),
                "view_count": node.get("view_count") if isinstance(node.get("view_count"), (int, float)) else 0,
                "duration": node.get("duration") if isinstance(node.get("duration"), (int, float)) else None,
            }
        )

    walk(flat_info)

    if any((c.get("view_count") or 0) > 0 for c in collected):
        collected.sort(key=lambda c: float(c.get("view_count") or 0), reverse=True)

    return (str(creator).strip() if isinstance(creator, str) and creator.strip() else None), collected[:max_videos]


def _download_and_prepare_single_video_sync(raw_url: str) -> WatchedVideoEvidence:
    import yt_dlp

    url = _resolve_short_redirect_sync(raw_url)
    platform = detect_platform_from_url(url)
    warnings: list[str] = []

    bili_meta: dict[str, Any] = {}
    bili_comments: list[str] = []
    if platform == "B站":
        bili_meta, bili_comments = _fetch_bilibili_hot_comments_sync(url)

    with tempfile.TemporaryDirectory(prefix="rookie-watch-") as tmp:
        tmp_dir = Path(tmp)
        ffmpeg = _get_ffmpeg_exe()
        outtmpl = str(tmp_dir / "video.%(ext)s")

        http_headers = {"User-Agent": _DESKTOP_UA}
        if platform == "B站":
            http_headers["Referer"] = "https://www.bilibili.com/"
        elif platform == "抖音":
            http_headers["Referer"] = "https://www.douyin.com/"

        ydl_opts: dict[str, Any] = {
            "quiet": True,
            "no_warnings": True,
            "outtmpl": outtmpl,
            "format": "best[height<=480][ext=mp4]/bestvideo[height<=480][ext=mp4]+bestaudio[ext=m4a]/best[height<=480]/best",
            "merge_output_format": "mp4",
            "max_filesize": _MAX_DOWNLOAD_BYTES,
            "allowed_extractors": ["default", "-generic"],
            "match_filter": yt_dlp.utils.match_filter_func("!is_live"),
            "writesubtitles": True,
            "writeautomaticsub": True,
            "subtitleslangs": ["zh-Hans", "zh-CN", "ai-zh", "zh", "en", "en-US"],
            "subtitlesformat": "vtt/srt/best",
            "socket_timeout": 25,
            "retries": 2,
            "noplaylist": True,
            "http_headers": http_headers,
            "getcomments": platform == "YouTube",
            "extractor_args": {"youtube": {"max_comments": ["15", "15", "0", "0"]}},
        }
        if ffmpeg:
            ydl_opts["ffmpeg_location"] = str(Path(ffmpeg).parent)

        info: dict[str, Any] = {}
        try:
            with yt_dlp.YoutubeDL(ydl_opts) as ydl:
                extracted = ydl.extract_info(url, download=True)
                if isinstance(extracted, dict):
                    info = extracted
        except Exception as exc:
            # Douyin mobile share page Playwright fallback before giving up
            if platform == "抖音":
                pw_info = _douyin_playwright_fallback_sync(url, tmp_dir / "video.mp4")
                if pw_info:
                    info = pw_info
                    warnings.append("抖音接口触发风控校验，已通过移动端页面兜底下载完整视频。")
                else:
                    raise VideoWatchError(
                        "抖音该链接触发了网页风控校验（需要登录态）。建议：先在手机抖音把视频保存到相册后上传到 Rookie 资产库，或在已登录抖音的桌面端浏览器观看分析。"
                    ) from exc
            elif platform == "B站" and bili_meta:
                info = bili_meta
                warnings.append(f"B站视频流下载受限，已保留公开播放数据与热评：{str(exc)[:120]}")
            else:
                warnings.append(f"视频流下载受限，已尝试元数据/字幕模式：{str(exc)[:120]}")
                try:
                    meta_opts = {
                        "quiet": True,
                        "no_warnings": True,
                        "skip_download": True,
                        "allowed_extractors": ["default", "-generic"],
                        "match_filter": yt_dlp.utils.match_filter_func("!is_live"),
                        "writesubtitles": True,
                        "writeautomaticsub": True,
                        "subtitleslangs": ["zh-Hans", "zh-CN", "ai-zh", "zh", "en", "en-US"],
                        "outtmpl": outtmpl,
                        "socket_timeout": 20,
                        "noplaylist": True,
                        "http_headers": http_headers,
                    }
                    with yt_dlp.YoutubeDL(meta_opts) as ydl:
                        extracted = ydl.extract_info(url, download=True)
                        if isinstance(extracted, dict):
                            info = extracted
                except Exception as meta_exc:
                    raise VideoWatchError(
                        f"无法读取该链接（可能需要登录或链接不可公开访问）：{str(meta_exc)[:180]}"
                    ) from meta_exc

        # Gather subtitle transcript if any .vtt / .srt file landed
        transcript = ""
        for sub_file in sorted(tmp_dir.glob("*.vtt")) + sorted(tmp_dir.glob("*.srt")):
            try:
                parsed = parse_vtt_or_srt_to_transcript(sub_file.read_text(encoding="utf-8", errors="replace"))
                if len(parsed) > len(transcript):
                    transcript = parsed
            except Exception:
                continue

        # Locate downloaded media file
        media_files = [
            p for p in tmp_dir.iterdir()
            if p.is_file() and p.suffix.lower() in (".mp4", ".webm", ".mkv", ".mov")
        ]
        duration_s = (
            float(info["duration"])
            if isinstance(info.get("duration"), (int, float))
            else (float(bili_meta["duration"]) if isinstance(bili_meta.get("duration"), (int, float)) else None)
        )
        video_mp4_bytes: bytes | None = None
        storyboard_jpeg_bytes: bytes | None = None

        if media_files:
            src_media = max(media_files, key=lambda p: p.stat().st_size)
            video_mp4_bytes = _compress_video_for_multimodal(src_media, tmp_dir / "watch_proxy.mp4", duration_s)
            storyboard_jpeg_bytes = _build_storyboard_jpeg(src_media)
            if not transcript:
                # Douyin / Bilibili often burn subtitles into frames; run fast local ASR so text is exact
                transcript = _transcribe_local_media_sync(src_media)
            if video_mp4_bytes is None and storyboard_jpeg_bytes is None:
                warnings.append("视频体积过大未能内联转码，将结合字幕与元数据拆解。")
        else:
            warnings.append("未获取到可下载视频流，仅基于元数据、热评与字幕分析。")

        top_comments: list[str] = list(bili_comments)
        raw_comments = info.get("comments") if isinstance(info.get("comments"), list) else []
        for c in raw_comments[:15]:
            if not isinstance(c, dict):
                continue
            txt = str(c.get("text") or "").replace("\n", " ").strip()
            if not txt:
                continue
            likes = c.get("like_count")
            author = str(c.get("author") or "").strip()
            badge = f" (👍{likes})" if isinstance(likes, int) and likes > 0 else ""
            top_comments.append(f"- {author}{badge}: {txt[:220]}")

        return WatchedVideoEvidence(
            url=str(info.get("webpage_url") or url),
            title=str(info.get("title") or bili_meta.get("title") or "未命名视频").strip(),
            creator=str(info.get("uploader") or info.get("channel") or bili_meta.get("creator") or "").strip() or None,
            platform=platform,
            duration_seconds=duration_s,
            view_count=int(info["view_count"]) if isinstance(info.get("view_count"), (int, float)) else bili_meta.get("view_count"),
            like_count=int(info["like_count"]) if isinstance(info.get("like_count"), (int, float)) else bili_meta.get("like_count"),
            comment_count=int(info["comment_count"]) if isinstance(info.get("comment_count"), (int, float)) else bili_meta.get("comment_count"),
            upload_date=str(info.get("upload_date") or "").strip() or None,
            description=str(info.get("description") or bili_meta.get("description") or "").strip()[:1200],
            transcript=transcript,
            top_comments=top_comments[:15],
            video_mp4_bytes=video_mp4_bytes,
            storyboard_jpeg_bytes=storyboard_jpeg_bytes,
            warnings=warnings,
        )


def _select_watch_llm_client() -> Any:
    """Prefer native video+audio understanding model (gemini-4-neon on b.ai or Gemini direct)."""
    from app.config import settings

    if settings.bai_api_key:
        from app.providers.bai import BAIChatClient

        return BAIChatClient(model="gemini-4-neon")
    if settings.gemini_api_key:
        from app.providers.llm.gemini import gemini_client

        return gemini_client
    from app.providers.llm import get_video_review_client

    return get_video_review_client()


def _format_evidence_block(ev: WatchedVideoEvidence, index: int) -> str:
    dur_str = f"{int(ev.duration_seconds)}秒" if ev.duration_seconds else "未知"
    metrics = []
    if ev.view_count is not None:
        metrics.append(f"播放 {ev.view_count:,}")
    if ev.like_count is not None:
        metrics.append(f"点赞 {ev.like_count:,}")
    if ev.comment_count is not None:
        metrics.append(f"评论 {ev.comment_count:,}")
    lines = [
        f"### 参考视频 #{index}: {ev.title}",
        f"- 平台：{ev.platform} | 博主：{ev.creator or '未知'} | 时长：{dur_str} | 数据：{' / '.join(metrics) or '未知'}",
        f"- 链接：{ev.url}",
    ]
    if ev.description:
        lines.append(f"- 简介摘录：{ev.description[:500]}")
    if ev.transcript:
        lines.append(f"\n#### 字幕/口播逐字稿\n{ev.transcript[:4500]}")
    if ev.top_comments:
        lines.append("\n#### 热门评论摘录\n" + "\n".join(ev.top_comments[:12]))
    return "\n".join(lines)


async def _analyze_single_video_with_llm(
    client: Any,
    ev: WatchedVideoEvidence,
    focus_prompt: str | None = None,
) -> str:
    caps = getattr(client, "capabilities", None)
    supports_video = bool(getattr(caps, "supports_video_input", False))
    supports_image = bool(getattr(caps, "supports_image_input", True))

    user_parts: list[dict[str, Any]] = []
    if ev.video_mp4_bytes and supports_video:
        b64 = base64.b64encode(ev.video_mp4_bytes).decode("ascii")
        user_parts.append({"type": "video_url", "video_url": {"url": f"data:video/mp4;base64,{b64}"}})
    elif ev.storyboard_jpeg_bytes and supports_image:
        b64 = base64.b64encode(ev.storyboard_jpeg_bytes).decode("ascii")
        user_parts.append({"type": "image_url", "image_url": {"url": f"data:image/jpeg;base64,{b64}"}})

    focus_line = f"\n\n【用户特别关注的拆解重点】：{focus_prompt.strip()}" if focus_prompt and focus_prompt.strip() else ""
    instruction = f"""你是一位顶级短视频导演与全球社媒增长分析师。请**完整看完上面附带的视频画面、音频、字幕与评论区数据**，输出一份极其详尽、可直接落地复刻的中文 Markdown《深度拉片总结报告》。

请严格包含以下 5 个章节（所有时间点与画面细节必须来自你实际看到/听到的内容）：
1. **核心结论与爆款公式**：一句话讲透它为什么能拿到高完播/高互动；目标受众痛点是什么。
2. **完整时间轴逐段拉片**：按真实时间段（如 `00:00–00:03` 黄金钩子、`00:03–00:12` 展开与反转……一直到结尾）拆解每段的【画面构图/字幕样式】【剪辑节奏/BGM 变化】【核心台词/情绪推进】。
3. **关键台词结构与留存手法**：提炼出它最值钱的开头钩子句式、中段留人技巧、以及视觉/节奏反差设计。
4. **评论区情绪与争议点**：结合高赞评论和内容本身，分析观众为什么讨论、吵架、点赞或收藏。
5. **全球多平台复刻执行方案（国内抖音/B站/小红书 + 海外 Reels/Shorts/TikTok）**：
   - 给出 2 个可直接套用到我方账号的迁移选题（含中文版 + 英文海外适配角度）；
   - 给出 1 份可直接拿去提词器录口播或丢给 Rookie 开拍的 25–40 秒脚本/导演指令。{focus_line}

{_format_evidence_block(ev, 1)}"""

    user_parts.append({"type": "text", "text": instruction})
    messages = [
        {"role": "system", "content": "你擅长用帧级视角拆解爆款短视频与创作者方法论，输出清晰、高信息密度的简体中文 Markdown。"},
        {"role": "user", "content": user_parts},
    ]

    if hasattr(client, "generate_text"):
        result = await client.generate_text(messages, temperature=0.35, timeout_s=180.0)
        return str(result).strip()

    from pydantic import BaseModel

    class _MarkdownDoc(BaseModel):
        markdown: str

    parsed = await client.generate(messages, _MarkdownDoc, temperature=0.35, timeout_s=180.0)
    return parsed.markdown.strip()


async def _synthesize_profile_report_with_llm(
    client: Any,
    creator_name: str,
    profile_url: str,
    platform: str,
    per_video_reports: list[tuple[WatchedVideoEvidence, str]],
    focus_prompt: str | None = None,
) -> str:
    sections = []
    for idx, (ev, report) in enumerate(per_video_reports, start=1):
        sections.append(
            f"## 已完整观看的代表作 #{idx}：{ev.title}\n"
            f"- 链接：{ev.url}\n"
            f"- 播放：{ev.view_count or '未知'} | 时长：{int(ev.duration_seconds) if ev.duration_seconds else '未知'}秒\n\n"
            f"{report}\n"
        )

    focus_line = f"\n【用户特别关注的拆解重点】：{focus_prompt.strip()}\n" if focus_prompt and focus_prompt.strip() else ""
    prompt = f"""你刚刚完整观看了博主「{creator_name}」（平台：{platform}，主页：{profile_url}）的 {len(per_video_reports)} 条代表性爆款视频并完成了逐条拉片。
请基于下方全部真实拉片记录，汇总成一份《博主全维度拆解与复刻手册》（简体中文 Markdown）：
1. **账号定位与人设壁垒**（他到底靠什么让人记住？画面风格/口播气质/选题边界）
2. **可复制的爆款母题与钩子公式**（从多条视频里抽象出共同规律，做成填空模板）
3. **视觉包装与剪辑节奏规律**（开场前 3 秒、镜头切换频率、字幕/分屏/对比结构）
4. **商业化与评论区运营机制**（他是怎么引发互动、引导讨论或变现的）
5. **国内 + 海外全球发行的 3 条立刻能拍的对标选题与 Rookie 开拍指令**
6. **附录：各代表作完整逐条拉片摘要**（保留原视频链接）
{focus_line}
---
{"".join(sections)}"""

    messages = [
        {"role": "system", "content": "你是顶级社媒增长顾问与视频总编导，擅长从多位爆款代表作中提炼可复刻的账号心法。"},
        {"role": "user", "content": prompt},
    ]

    if hasattr(client, "generate_text"):
        result = await client.generate_text(messages, temperature=0.35, timeout_s=180.0)
        return str(result).strip()

    from pydantic import BaseModel

    class _MarkdownDoc(BaseModel):
        markdown: str

    parsed = await client.generate(messages, _MarkdownDoc, temperature=0.35, timeout_s=180.0)
    return parsed.markdown.strip()


async def watch_and_summarize_url(
    raw_url: str,
    *,
    focus_prompt: str | None = None,
    max_videos: int = 3,
    llm_client: Any | None = None,
) -> WatchAnalysisResult:
    """End-to-end watcher: accepts a single video URL (or raw Douyin/Bilibili share text)
    OR a creator homepage URL, actually watches the video(s), and returns a complete Markdown breakdown.
    """
    url = validate_public_watch_url(raw_url)
    async with _WATCH_SEMAPHORE:
        url = await asyncio.to_thread(_resolve_short_redirect_sync, url)
        url = validate_public_watch_url(url)
        platform = detect_platform_from_url(url)
        clamped_max = max(1, min(_MAX_VIDEOS_PER_PROFILE, int(max_videos or 3)))
        client = llm_client or _select_watch_llm_client()

        all_warnings: list[str] = []
        looks_like_profile = is_likely_creator_profile_url(url)

        target_urls: list[str] = [url]
        creator_hint: str | None = None
        mode: str = "video"

        if looks_like_profile:
            try:
                flat_info = await asyncio.wait_for(
                    asyncio.to_thread(_extract_flat_entries_sync, url, clamped_max),
                    timeout=60.0,
                )
                creator_hint, picked = _select_representative_urls(flat_info, clamped_max)
                safe_urls: list[str] = []
                for p in picked:
                    try:
                        safe_urls.append(validate_public_watch_url(p["url"]))
                    except VideoWatchError:
                        continue
                if safe_urls:
                    mode = "profile"
                    target_urls = safe_urls
                else:
                    all_warnings.append("未能从该主页直接展开公开视频列表，将尝试作为单链接解析。")
            except Exception as exc:
                raise VideoWatchError(
                    f"无法抓取该博主主页的公开视频列表（{platform} 主页可能需要登录态）：{str(exc)[:180]}。可以直接贴入该博主 1–3 条代表视频的分享链接进行完整拉片。"
                ) from exc

        watched_evidences: list[WatchedVideoEvidence] = []
        for v_url in target_urls:
            try:
                safe_v_url = validate_public_watch_url(v_url)
                ev = await asyncio.wait_for(
                    asyncio.to_thread(_download_and_prepare_single_video_sync, safe_v_url),
                    timeout=_PER_VIDEO_WATCH_TIMEOUT_S,
                )
                watched_evidences.append(ev)
                all_warnings.extend(ev.warnings)
            except TimeoutError as exc:
                if mode == "video":
                    raise VideoWatchError("视频拉取与预处理超时，请重试或换用较短的视频链接。") from exc
                all_warnings.append(f"跳过超时视频 {v_url}")
            except VideoWatchError as exc:
                if mode == "video":
                    raise
                all_warnings.append(f"跳过不可访问视频 {v_url}：{exc}")

        if not watched_evidences:
            raise VideoWatchError("未能成功获取可观看的视频内容，请确认链接可公开访问或改贴单条视频链接。")

        watched_summaries_meta = [
            {
                "url": ev.url,
                "title": ev.title,
                "creator": ev.creator,
                "duration_seconds": ev.duration_seconds,
                "view_count": ev.view_count,
                "watched_video_stream": bool(ev.video_mp4_bytes),
                "used_storyboard": bool(not ev.video_mp4_bytes and ev.storyboard_jpeg_bytes),
                "has_transcript": bool(ev.transcript),
            }
            for ev in watched_evidences
        ]

        if mode == "video" or len(watched_evidences) == 1:
            ev = watched_evidences[0]
            summary_md = await _analyze_single_video_with_llm(client, ev, focus_prompt=focus_prompt)
            title = f"拉片拆解 · {ev.title[:68]}"
            tags = ["AI拉片", "视频拆解", platform]
            if ev.creator:
                tags.append(ev.creator[:24])
            return WatchAnalysisResult(
                mode="video",
                platform=platform,
                title=title,
                creator=ev.creator or creator_hint,
                source_url=url,
                watched_videos=watched_summaries_meta,
                summary_markdown=summary_md,
                tags=tags,
                warnings=all_warnings,
            )

        per_video_reports: list[tuple[WatchedVideoEvidence, str]] = []
        for ev in watched_evidences:
            report = await _analyze_single_video_with_llm(client, ev, focus_prompt=focus_prompt)
            per_video_reports.append((ev, report))

        creator_name = creator_hint or watched_evidences[0].creator or "目标博主"
        summary_md = await _synthesize_profile_report_with_llm(
            client,
            creator_name=creator_name,
            profile_url=url,
            platform=platform,
            per_video_reports=per_video_reports,
            focus_prompt=focus_prompt,
        )
        title = f"博主拆解 · {creator_name[:48]}（已看 {len(per_video_reports)} 条）"
        tags = ["AI拉片", "博主拆解", platform, creator_name[:24]]
        return WatchAnalysisResult(
            mode="profile",
            platform=platform,
            title=title,
            creator=creator_name,
            source_url=url,
            watched_videos=watched_summaries_meta,
            summary_markdown=summary_md,
            tags=tags,
            warnings=all_warnings,
        )
