"""Unit tests for pre-script creative alignment and inline audio audition guidance."""

from __future__ import annotations

import hashlib
import re
from pathlib import Path

from app.agents.base import jinja_env
from app.chat.turn_tools import PLAN_TOOLS

_EXPECTED_LINES_1_68_SHA256 = (
    "e79717d609d5a8591eb874c199357e9cb002c300052fc278480728ccc08a44fa"
)
_EXPECTED_CINEMA_MOTION_TASTE_SHA256 = (
    "bec4a10759abce0276e69cbd7ead59860cb4eb20ec20e70d46343b8aee15c809"
)
_VIDEO_EDITOR_PROMPT = (
    Path(__file__).resolve().parents[2]
    / "app"
    / "prompts"
    / "chat"
    / "video_editor.j2"
)


def test_video_editor_protected_blocks_sha256_exact():
    text = _VIDEO_EDITOR_PROMPT.read_text(encoding="utf-8")
    lines = text.splitlines(keepends=True)
    assert len(lines) >= 68

    lines_1_68_sha = hashlib.sha256("".join(lines[:68]).encode("utf-8")).hexdigest()
    assert lines_1_68_sha == _EXPECTED_LINES_1_68_SHA256

    match = re.search(
        r"<cinema_motion_taste>.*?</cinema_motion_taste>",
        text,
        flags=re.DOTALL,
    )
    assert match is not None
    cinema_sha = hashlib.sha256(match.group(0).encode("utf-8")).hexdigest()
    assert cinema_sha == _EXPECTED_CINEMA_MOTION_TASTE_SHA256


def test_video_editor_pre_script_alignment_and_audio_audition_guidance():
    rendered = jinja_env.get_template("chat/video_editor.j2").render()

    evidence_section_match = re.search(
        r"## 取证与选材(.*?)<internal_craft_index",
        rendered,
        flags=re.DOTALL,
    )
    assert evidence_section_match is not None
    evidence_section = evidence_section_match.group(1)

    assert "ask_user" in evidence_section
    assert "recommended_id" in evidence_section
    assert "default_path" in evidence_section
    assert "search_music" in evidence_section
    assert "search_voices" in evidence_section
    assert 'audio_ref: {kind: "music"|"voice", id}' in evidence_section
    assert "情绪基调" in evidence_section
    assert "叙事切口" in evidence_section
    assert "听觉氛围" in evidence_section
    assert "画幅、语种或时长" in evidence_section
    assert "不问参数问卷" in evidence_section

    production_section_match = re.search(
        r"## 按认可的内容制作(.*?)## 画面与声音的组合",
        rendered,
        flags=re.DOTALL,
    )
    assert production_section_match is not None
    production_section = production_section_match.group(1)

    assert "只在需要用户试听选择时" not in rendered
    assert "写稿前定调或制作中换声皆可" in production_section
    assert 'audio_ref: {kind: "music"|"voice", id}' in production_section

    # Prompt authoring law guardrails
    assert "海外" not in rendered
    assert "可直接发布" not in rendered


def test_plan_tools_ask_user_description_guides_proactive_alignment_and_audition():
    ask_tool = next(tool for tool in PLAN_TOOLS if tool.name == "ask_user")
    desc = ask_tool.description

    assert "已定调或仅执行细节则直接呈稿" not in desc
    assert "情绪基调" in desc
    assert "叙事切口" in desc
    assert "听觉氛围" in desc
    assert "画幅、语种、时长" in desc
    assert "recommended_id" in desc
    assert "default_path" in desc
    assert "inline=false" in desc
    assert "inline=true" in desc
    assert "search_music" in desc
    assert "search_voices" in desc
    assert 'audio_ref: {kind: "music"|"voice", id}' in desc
    assert "不拿参数问卷阻塞用户" in desc
    assert "海外" not in desc
    assert "可直接发布" not in desc
