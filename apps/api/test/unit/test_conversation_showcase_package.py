"""Unit tests for conversation-to-showcase auto-packaging and S1–S7 wrapper templates."""

from __future__ import annotations

import hashlib
import importlib.util
from pathlib import Path
from uuid import uuid4

import pytest

from app.editing.video_spec import compile_video_spec
from app.skills.templatize import audit_template, build_template
from app.templates.conversation_package import (
    ConversationShowcaseContext,
    ExtractedFinalOutput,
    ExtractedMediaItem,
    build_conversation_slot_bindings,
    clean_prompt_for_display,
    recommend_showcase_template,
)


def _load_wrapper_script():
    script_path = Path(__file__).resolve().parents[2] / "scripts" / "build_showcase_wrapper_templates.py"
    spec = importlib.util.spec_from_file_location("build_showcase_wrapper_templates", script_path)
    assert spec and spec.loader
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


def _make_ctx(
    *,
    aspect: str = "9:16",
    prompt: str = "帮我精剪这条口播，加上动态字幕和 B-roll",
    raw_videos: int = 0,
    raw_images: int = 0,
    urls: list[str] | None = None,
) -> ConversationShowcaseContext:
    width, height = (1920, 1080) if aspect == "16:9" else (1080, 1920)
    return ConversationShowcaseContext(
        conversation_id=uuid4(),
        project_id=uuid4(),
        conversation_title="测试作品",
        initial_prompt=prompt,
        raw_videos=[
            ExtractedMediaItem(kind="video", asset_id=uuid4(), snapshot_id=uuid4(), title=f"raw_{i}.mp4")
            for i in range(raw_videos)
        ],
        raw_images=[
            ExtractedMediaItem(kind="image", asset_id=uuid4(), snapshot_id=uuid4(), title=f"photo_{i}.jpg")
            for i in range(raw_images)
        ],
        source_urls=list(urls or []),
        final_output=ExtractedFinalOutput(
            output_id=uuid4(),
            video_storage_key="u/outputs/final.mp4",
            title="成片",
            width=width,
            height=height,
            aspect=aspect,
            duration_seconds=42.5,
            snapshot_id=uuid4(),
        ),
    )


def test_clean_prompt_strips_mention_markup_and_clamps():
    raw = "  帮我把 @[原片.mp4](asset:123) 剪成\n高节奏短视频  "
    assert clean_prompt_for_display(raw) == "帮我把 原片.mp4 剪成 高节奏短视频"
    long_text = "天蝎座男生共情机制解析" * 30
    clamped = clean_prompt_for_display(long_text, max_len=32)
    assert len(clamped) == 32
    assert clamped.endswith("…")


def test_recommend_all_seven_input_scenarios():
    # 1. 9:16 final + raw video + workspace recording -> S1
    rec_s1 = recommend_showcase_template(_make_ctx(aspect="9:16", raw_videos=1), has_workspace_recording=True)
    assert rec_s1.recommended_code == "S1"
    assert rec_s1.recommended_slug == "tpl-s1-studio-split"

    # 2. 9:16 final + raw video (no workspace recording) -> S6
    rec_s6 = recommend_showcase_template(_make_ctx(aspect="9:16", raw_videos=1), has_workspace_recording=False)
    assert rec_s6.recommended_code == "S6"
    assert rec_s6.recommended_slug == "tpl-s6-split-input-cta"

    # 3. 16:9 final + raw video -> S3
    rec_s3 = recommend_showcase_template(_make_ctx(aspect="16:9", raw_videos=1))
    assert rec_s3.recommended_code == "S3"
    assert rec_s3.recommended_slug == "tpl-s3-landscape-dual-frame"

    # 4. 9:16 final + 4 raw photos/PDF pages -> S4
    rec_s4 = recommend_showcase_template(
        _make_ctx(aspect="9:16", raw_images=4, prompt="这是我的一些照片和资料，帮我做成一个视频讲一讲")
    )
    assert rec_s4.recommended_code == "S4"
    assert rec_s4.recommended_slug == "tpl-s4-media-prompt-reveal"

    # 5. 16:9 final + prompt/URL only -> S5
    rec_s5 = recommend_showcase_template(
        _make_ctx(aspect="16:9", prompt="把这个官网做成 45 秒发布会大片", urls=["https://granola.ai"])
    )
    assert rec_s5.recommended_code == "S5"
    assert rec_s5.recommended_slug == "tpl-s5-prompt-film-reveal"

    # 6. 9:16 final + pure prompt (zodiac/MBTI explainer short!) -> S7
    rec_s7 = recommend_showcase_template(
        _make_ctx(aspect="9:16", prompt="天蝎座的男生会容易共情吗？帮我做一条 60 秒心理科普短视频")
    )
    assert rec_s7.recommended_code == "S7"
    assert rec_s7.recommended_slug == "tpl-s7-vertical-prompt-reveal"


def test_build_slot_bindings_for_s1_s4_s5_s7_and_overrides():
    # S1 slots
    ws_sid = uuid4()
    ctx_s1 = _make_ctx(aspect="9:16", raw_videos=1)
    s1_slots = [
        {"code": "media_01", "clip_id": "rough_video", "kind": "video", "slot_path": "source"},
        {"code": "media_02", "clip_id": "final_video", "kind": "video", "slot_path": "source"},
        {"code": "media_03", "clip_id": "workspace_media", "kind": "video", "slot_path": "source"},
        {"code": "text_01", "clip_id": "shell_bg", "kind": "text", "var_name": "left_badge", "slot_path": "object.template_vars.left_badge"},
        {"code": "text_02", "clip_id": "shell_bg", "kind": "text", "var_name": "right_badge", "slot_path": "object.template_vars.right_badge"},
        {"code": "text_03", "clip_id": "shell_bg", "kind": "text", "var_name": "cta_line", "slot_path": "object.template_vars.cta_line"},
    ]
    s1_bindings = {
        b["slot"]: b
        for b in build_conversation_slot_bindings(
            s1_slots,
            ctx_s1,
            workspace_source_id=ws_sid,
            text_overrides={"cta_line": "Edit by Rookie Studio"},
        )
    }
    assert s1_bindings["media_01"]["source_id"] == str(ctx_s1.raw_videos[0].snapshot_id)
    assert s1_bindings["media_02"]["source_id"] == str(ctx_s1.final_output.snapshot_id)
    assert s1_bindings["media_03"]["source_id"] == str(ws_sid)
    assert s1_bindings["text_03"]["text"] == "Edit by Rookie Studio"

    # S4 slots (photos + prompt)
    ctx_s4 = _make_ctx(aspect="9:16", raw_images=3, prompt="把这些照片和资料做成一条讲解视频")
    s4_slots = [
        {"code": "media_01", "clip_id": "final_video", "kind": "video", "slot_path": "source"},
        {"code": "media_02", "clip_id": "shell_bg", "kind": "image", "slot_path": "program_assets.0"},
        {"code": "media_03", "clip_id": "shell_bg", "kind": "image", "slot_path": "program_assets.1"},
        {"code": "media_04", "clip_id": "shell_bg", "kind": "image", "slot_path": "program_assets.2"},
        {"code": "media_05", "clip_id": "shell_bg", "kind": "image", "slot_path": "program_assets.3"},
        {"code": "text_01", "clip_id": "shell_bg", "kind": "text", "var_name": "input_text", "slot_path": "object.template_vars.input_text"},
        {"code": "text_02", "clip_id": "shell_bg", "kind": "text", "var_name": "left_badge", "slot_path": "object.template_vars.left_badge"},
    ]
    s4_bindings = {b["slot"]: b for b in build_conversation_slot_bindings(s4_slots, ctx_s4)}
    assert s4_bindings["media_01"]["source_id"] == str(ctx_s4.final_output.snapshot_id)
    assert s4_bindings["media_02"]["source_id"] == str(ctx_s4.raw_images[0].snapshot_id)
    assert s4_bindings["media_05"]["source_id"] == str(ctx_s4.raw_images[0].snapshot_id)  # wraps cleanly when 3 imgs -> 4 slots
    assert s4_bindings["text_01"]["text"] == "把这些照片和资料做成一条讲解视频"
    assert s4_bindings["text_02"]["text"] == "3 张原图"

    # S5 slots (16:9 + URL auto-prefixed into prompt)
    ctx_s5 = _make_ctx(aspect="16:9", prompt="做成 45 秒发布会大片", urls=["https://www.granola.ai/pricing"])
    s5_slots = [
        {"code": "media_01", "clip_id": "final_video", "kind": "video", "slot_path": "source"},
        {"code": "text_01", "clip_id": "shell_bg", "kind": "text", "var_name": "prompt", "slot_path": "object.template_vars.prompt"},
        {"code": "text_02", "clip_id": "shell_bg", "kind": "text", "var_name": "sub_note", "slot_path": "object.template_vars.sub_note"},
    ]
    s5_bindings = {b["slot"]: b for b in build_conversation_slot_bindings(s5_slots, ctx_s5)}
    assert s5_bindings["text_01"]["text"].startswith("granola.ai — ")
    assert "网址" in s5_bindings["text_02"]["text"]

    # S7 slots (9:16 pure prompt zodiac explainer)
    ctx_s7 = _make_ctx(aspect="9:16", prompt="天蝎座的男生会容易共情吗？")
    s7_slots = [
        {"code": "media_01", "clip_id": "final_video", "kind": "video", "slot_path": "source"},
        {"code": "text_01", "clip_id": "shell_bg", "kind": "text", "var_name": "badge", "slot_path": "object.template_vars.badge"},
        {"code": "text_02", "clip_id": "shell_bg", "kind": "text", "var_name": "prompt", "slot_path": "object.template_vars.prompt"},
        {"code": "text_03", "clip_id": "shell_bg", "kind": "text", "var_name": "sub_note", "slot_path": "object.template_vars.sub_note"},
    ]
    s7_bindings = {b["slot"]: b for b in build_conversation_slot_bindings(s7_slots, ctx_s7)}
    assert s7_bindings["media_01"]["source_id"] == str(ctx_s7.final_output.snapshot_id)
    assert s7_bindings["text_02"]["text"] == "天蝎座的男生会容易共情吗？"
    assert "提示词" in s7_bindings["text_03"]["text"]


def test_s1_through_s7_wrapper_specs_compile_and_pass_audit(monkeypatch, tmp_path: Path):
    """Verify all 7 wrapper templates (including upgraded S1 and new S7) compile & audit with 0 issues."""
    mod = _load_wrapper_script()

    # Stub live render audit + probes so this runs purely offline as a fast unit test
    monkeypatch.setattr(
        mod,
        "_audit_program_live",
        lambda render_base, source, template_vars=None: hashlib.sha256(source.encode()).hexdigest(),
    )
    monkeypatch.setattr(
        mod,
        "_probe_video",
        lambda path: {
            "width": 1920 if "land" in path.name else 1080,
            "height": 1080 if "land" in path.name else 1920,
            "duration_s": 5.0,
            "duration_ticks": 5 * mod.SECOND,
            "has_audio": "final" in path.name,
        },
    )
    monkeypatch.setattr(mod, "_probe_image", lambda path: {"width": 1080, "height": 1350})

    sample_media = {}
    for key, fname in [
        ("vert_rough", "vert_rough.mp4"),
        ("vert_final", "vert_final.mp4"),
        ("land_rough", "land_rough.mp4"),
        ("land_final", "land_final.mp4"),
        ("workspace_demo", "workspace_demo.mp4"),
        ("workspace_screen", "workspace_screen.jpg"),
        ("raw_1", "raw_1.jpg"),
        ("raw_2", "raw_2.jpg"),
        ("raw_3", "raw_3.jpg"),
        ("raw_4", "raw_4.jpg"),
    ]:
        p = tmp_path / fname
        p.write_bytes(f"dummy-bytes-{key}".encode())
        sample_media[key] = p

    specs = mod._build_all_specs("http://127.0.0.1:3001", sample_media)
    codes = [item["code"] for item in specs]
    assert codes == ["S1", "S2", "S3", "S4", "S5", "S6", "S7"]

    # S1 must have 3D tilt & bottom safe-zone clearance (y + h <= 1670 on 1920px canvas -> >=250px bottom clearance)
    s1_item = specs[0]
    ws_clip = next(
        c
        for t in s1_item["content"].timeline.tracks
        for c in t.clips
        if c.clip_id == "workspace_media"
    )
    assert ws_clip.object.transform.rotate_x > 0
    assert ws_clip.object.layout.y + ws_clip.object.layout.height <= 1670

    for item in specs:
        content = item["content"]
        facts = item["facts"]
        digest = hashlib.sha256(item["slug"].encode()).hexdigest()
        raw_spec = compile_video_spec(
            content,
            facts,
            composition_id=uuid4(),
            version_id=uuid4(),
            content_digest=digest,
        )
        demo_spec, slots, files = build_template(content, raw_spec, facts, source_digest=digest)
        issues, _ = audit_template(demo_spec, slots, files, facts)
        assert issues == [], f"{item['code']} failed audit: {issues}"
