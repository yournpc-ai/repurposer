from __future__ import annotations

import hashlib
import subprocess
from pathlib import Path

import pytest

from app.pipeline.platform_variants import (
    PLATFORM_VARIANT_PRESETS,
    _get_ffmpeg_exe,
    _probe_video_sync,
    build_variant_ffmpeg_command,
)
from app.pipeline.video_watch import (
    VideoWatchError,
    WatchedVideoEvidence,
    detect_platform_from_url,
    extract_url_from_share_text,
    is_likely_creator_profile_url,
    parse_vtt_or_srt_to_transcript,
    validate_public_watch_url,
    watch_and_summarize_url,
)


def test_extract_url_and_detect_bilibili_douyin_and_global_platforms():
    douyin_share = "8.46 复制打开抖音，看看【测试博主的作品】 https://v.douyin.com/iRNB2X3/ 复制此链接"
    assert extract_url_from_share_text(douyin_share) == "https://v.douyin.com/iRNB2X3/"
    assert detect_platform_from_url("https://v.douyin.com/iRNB2X3/") == "抖音"
    assert detect_platform_from_url("https://www.bilibili.com/video/BV1xx411c7mD") == "B站"
    assert detect_platform_from_url("https://space.bilibili.com/123456") == "B站"
    assert detect_platform_from_url("https://www.youtube.com/@iimranedits") == "YouTube"

    assert is_likely_creator_profile_url("https://space.bilibili.com/123456") is True
    assert is_likely_creator_profile_url("https://www.douyin.com/user/MS4wLjABAAAA123") is True
    assert is_likely_creator_profile_url("https://www.bilibili.com/video/BV1xx411c7mD") is False
    assert is_likely_creator_profile_url("https://www.youtube.com/shorts/abc123") is False


def test_validate_public_watch_url_blocks_localhost_and_private_ips():
    with pytest.raises(VideoWatchError):
        validate_public_watch_url("http://127.0.0.1:8000/secret")
    with pytest.raises(VideoWatchError):
        validate_public_watch_url("http://192.168.0.104:8000/admin")
    with pytest.raises(VideoWatchError):
        validate_public_watch_url("http://localhost:3000")


def test_parse_vtt_deduplicates_rolling_captions():
    vtt = """WEBVTT
Kind: captions

00:00:00.000 --> 00:00:02.000
都说天蝎男没共情力？

00:00:02.000 --> 00:00:04.500
都说天蝎男没共情力？
其实你完全搞反了。
"""
    transcript = parse_vtt_or_srt_to_transcript(vtt)
    assert "[00:00] 都说天蝎男没共情力？" in transcript
    assert "[00:02] 其实你完全搞反了。" in transcript
    assert transcript.count("都说天蝎男没共情力？") == 1


@pytest.mark.asyncio
async def test_watch_and_summarize_url_runs_end_to_end_with_mocked_extractor_and_llm(monkeypatch):
    class FakeCaps:
        supports_video_input = True
        supports_image_input = True

    class FakeLLM:
        capabilities = FakeCaps()

        def __init__(self) -> None:
            self.seen_video_parts = 0

        async def generate_text(self, messages, temperature=0.35, timeout_s=180.0):
            for msg in messages:
                content = msg.get("content")
                if isinstance(content, list):
                    for part in content:
                        if isinstance(part, dict) and part.get("type") == "video_url":
                            self.seen_video_parts += 1
            return "## 一、核心结论\n这是一份真实看完画面后的深度拆解。"

    fake_llm = FakeLLM()
    monkeypatch.setattr(
        "app.pipeline.video_watch._resolve_short_redirect_sync",
        lambda u: u,
    )
    monkeypatch.setattr(
        "app.pipeline.video_watch._download_and_prepare_single_video_sync",
        lambda u: WatchedVideoEvidence(
            url=u,
            title="天蝎男为什么总是嘴硬心软",
            creator="心理观察室",
            platform="B站",
            duration_seconds=36.0,
            view_count=520000,
            transcript="[00:00] 都说天蝎男没共情力？其实你搞反了。",
            top_comments=["- 网友A (👍980): 太准了，每次吵架他先冷战"],
            video_mp4_bytes=b"\x00\x00\x00\x18ftypmp42fakevideo",
        ),
    )

    res = await watch_and_summarize_url(
        "https://www.bilibili.com/video/BV1xx411c7mD",
        focus_prompt="重点看前 3 秒钩子",
        llm_client=fake_llm,
    )
    assert res.mode == "video"
    assert res.platform == "B站"
    assert fake_llm.seen_video_parts == 1
    assert res.watched_videos[0]["watched_video_stream"] is True
    assert "深度拆解" in res.summary_markdown


def test_real_ffmpeg_multi_platform_variants_produce_distinct_valid_mp4s(tmp_path: Path):
    ffmpeg = _get_ffmpeg_exe()
    src = tmp_path / "master_16x9.mp4"
    # Synthesize a tiny 1.5s 640x360 colorbars + silent audio test MP4 offline
    gen = subprocess.run(
        [
            ffmpeg,
            "-y",
            "-f",
            "lavfi",
            "-i",
            "testsrc2=size=640x360:rate=24:duration=1.5",
            "-f",
            "lavfi",
            "-i",
            "anullsrc=r=44100:cl=mono",
            "-t",
            "1.5",
            "-c:v",
            "libx264",
            "-pix_fmt",
            "yuv420p",
            "-c:a",
            "aac",
            str(src),
        ],
        capture_output=True,
        check=True,
    )
    assert gen.returncode == 0
    src_w, src_h, src_dur, has_audio = _probe_video_sync(src)
    assert (src_w, src_h) == (640, 360)

    # 1. Exact stream copy for YouTube
    out_exact = tmp_path / "youtube_exact.mp4"
    cmd_exact, w1, h1, _ = build_variant_ffmpeg_command(
        ffmpeg_exe=ffmpeg,
        src_path=src,
        out_path=out_exact,
        src_w=src_w,
        src_h=src_h,
        src_duration_s=src_dur,
        has_audio=has_audio,
        preset=PLATFORM_VARIANT_PRESETS["youtube"],
        mode="exact",
        variant_tag="yt1",
    )
    subprocess.run(cmd_exact, capture_output=True, check=True)
    assert (w1, h1) == (640, 360)

    # 2. Subtle dedup for Douyin & TikTok (distinct hashes!)
    out_dy = tmp_path / "douyin_dedup.mp4"
    cmd_dy, _, _, _ = build_variant_ffmpeg_command(
        ffmpeg_exe=ffmpeg,
        src_path=src,
        out_path=out_dy,
        src_w=src_w,
        src_h=src_h,
        src_duration_s=src_dur,
        has_audio=has_audio,
        preset=PLATFORM_VARIANT_PRESETS["douyin"],
        mode="subtle_dedup",
        variant_tag="dy1",
    )
    subprocess.run(cmd_dy, capture_output=True, check=True)

    out_tk = tmp_path / "tiktok_dedup.mp4"
    cmd_tk, _, _, _ = build_variant_ffmpeg_command(
        ffmpeg_exe=ffmpeg,
        src_path=src,
        out_path=out_tk,
        src_w=src_w,
        src_h=src_h,
        src_duration_s=src_dur,
        has_audio=has_audio,
        preset=PLATFORM_VARIANT_PRESETS["tiktok"],
        mode="subtle_dedup",
        variant_tag="tk1",
    )
    subprocess.run(cmd_tk, capture_output=True, check=True)

    assert hashlib.sha256(out_dy.read_bytes()).hexdigest() != hashlib.sha256(out_tk.read_bytes()).hexdigest()

    # 3. Reframe 16:9 -> 9:16 with blurred ambient backdrop for Instagram Reels
    out_reels = tmp_path / "reels_9x16.mp4"
    cmd_reels, w3, h3, asp3 = build_variant_ffmpeg_command(
        ffmpeg_exe=ffmpeg,
        src_path=src,
        out_path=out_reels,
        src_w=src_w,
        src_h=src_h,
        src_duration_s=src_dur,
        has_audio=has_audio,
        preset=PLATFORM_VARIANT_PRESETS["instagram_reels"],
        mode="reframe_pad",
        target_aspect="9:16",
        variant_tag="ig1",
    )
    subprocess.run(cmd_reels, capture_output=True, check=True)
    rw, rh, _, _ = _probe_video_sync(out_reels)
    assert (rw, rh, w3, h3, asp3) == (1080, 1920, 1080, 1920, "9:16")


def test_export_platform_variants_is_registered_as_first_class_chat_tool():
    from app.chat.editor import EDITOR_NAMES, EDITOR_TOOLS
    from app.platform.editor_mcp_bridge import EXCLUDED_EDITOR_TOOLS, MCP_TO_EDITOR_NAME

    assert "export_platform_variants" in EDITOR_NAMES
    tool = next(t for t in EDITOR_TOOLS if t.name == "export_platform_variants")
    assert tool.batchable is False
    schema = tool.params_model.model_json_schema()
    assert "targets" in schema["properties"]
    assert "output_id" in schema["properties"]
    # Must NOT be exposed silently via zero-credit read-hint Direct MCP bridge
    assert "export_platform_variants" in EXCLUDED_EDITOR_TOOLS
    assert "rookie_export_platform_variants" not in MCP_TO_EDITOR_NAME


def test_validate_public_watch_url_blocks_cgnat_multicast_mapped_v6_and_userinfo(monkeypatch):
    import socket as _socket

    for bad in (
        "http://100.64.0.1/internal",
        "http://224.0.0.1/stream",
        "http://[::ffff:127.0.0.1]:8000/",
        "https://user:pass@www.bilibili.com/video/BV1xx411c7mD",
    ):
        with pytest.raises(VideoWatchError):
            validate_public_watch_url(bad)

    def _fail_dns(host, port):
        raise _socket.gaierror("DNS resolution failed")

    monkeypatch.setattr("app.pipeline.video_watch.socket.getaddrinfo", _fail_dns)
    with pytest.raises(VideoWatchError):
        validate_public_watch_url("http://nonexistent.invalid.tld.example/")


def test_short_redirect_rejects_ssrf_location_without_swallowing(monkeypatch):
    from app.pipeline import video_watch

    class FakeResp:
        is_redirect = True
        headers = {"location": "http://169.254.169.254/latest/meta-data/"}

    class FakeClient:
        def __init__(self, **kwargs):
            assert kwargs.get("follow_redirects") is False

        def __enter__(self):
            return self

        def __exit__(self, *args):
            return False

        def get(self, url):
            return FakeResp()

    monkeypatch.setattr(video_watch.httpx, "Client", FakeClient)
    monkeypatch.setattr(video_watch.socket, "getaddrinfo", lambda host, port: [(2, 1, 6, "", ("1.1.1.1", 0))])

    with pytest.raises(VideoWatchError):
        video_watch._resolve_short_redirect_sync("https://b23.tv/abc123")


def test_reframe_pad_handles_small_source_and_dedupes_targets(tmp_path: Path):
    from app.pipeline.platform_variants import VariantTargetRequest, dedupe_variant_targets

    deduped = dedupe_variant_targets(
        [
            VariantTargetRequest(platform="douyin", mode="subtle_dedup"),
            VariantTargetRequest(platform="douyin", mode=None),  # same effective mode
            VariantTargetRequest(platform="douyin", mode="exact"),
        ]
    )
    assert len(deduped) == 2

    ffmpeg = _get_ffmpeg_exe()
    tiny_src = tmp_path / "tiny_80x80.mp4"
    subprocess.run(
        [
            ffmpeg,
            "-y",
            "-f",
            "lavfi",
            "-i",
            "color=c=red:s=80x80:d=1.2",
            "-c:v",
            "libx264",
            "-pix_fmt",
            "yuv420p",
            str(tiny_src),
        ],
        capture_output=True,
        check=True,
    )
    out = tmp_path / "tiny_x_pad.mp4"
    cmd, ow, oh, _ = build_variant_ffmpeg_command(
        ffmpeg_exe=ffmpeg,
        src_path=tiny_src,
        out_path=out,
        src_w=80,
        src_h=80,
        src_duration_s=1.2,
        has_audio=False,
        preset=PLATFORM_VARIANT_PRESETS["x"],
        mode="reframe_pad",
        target_aspect="source",
    )
    res = subprocess.run(cmd, capture_output=True)
    assert res.returncode == 0, res.stderr.decode(errors="ignore")
    assert (ow, oh) == (80, 80)


@pytest.mark.asyncio
async def test_upsert_output_platform_copies_merges_and_validates(monkeypatch):
    import importlib
    from types import SimpleNamespace
    from uuid import uuid4
    from fastapi import HTTPException

    outputs_routes = importlib.import_module("app.pipeline.routes.outputs")

    owner_id = uuid4()
    out = SimpleNamespace(
        id=uuid4(),
        archived_at=None,
        publishing={"title": "Master", "platform_copies": {"douyin": {"title": "Old DY", "body": "B", "tags": ["t1"], "ai_labeled": False}}},
    )

    class _FakeDB:
        committed = False

        async def commit(self):
            self.committed = True

        async def refresh(self, obj):
            return None

    async def fake_get_output(db, oid, uid):
        assert oid == out.id and uid == owner_id
        return out

    monkeypatch.setattr(outputs_routes, "get_output_for_user", fake_get_output)
    db = _FakeDB()
    user = SimpleNamespace(id=owner_id)

    res = await outputs_routes.upsert_output_platform_copies(
        out.id,
        outputs_routes.UpdatePlatformCopiesRequest(
            copies={
                "xiaohongshu": outputs_routes.PlatformCopyEntry(
                    title="天蝎男冷战真相",
                    body="四维人格拆解",
                    tags=["#星座心理", "MBTI"],
                )
            }
        ),
        db=db,
        current_user=user,
    )
    assert db.committed is True
    assert "douyin" in res.platform_copies
    assert res.platform_copies["xiaohongshu"].title == "天蝎男冷战真相"
    assert res.platform_copies["xiaohongshu"].tags == ["星座心理", "MBTI"]

    with pytest.raises(HTTPException) as exc_info:
        await outputs_routes.upsert_output_platform_copies(
            out.id,
            outputs_routes.UpdatePlatformCopiesRequest(
                copies={"invalid_platform": outputs_routes.PlatformCopyEntry(title="x")}
            ),
            db=db,
            current_user=user,
        )
    assert exc_info.value.status_code == 422
