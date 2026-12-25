"""Unit tests for visual-acting-and-spatial-craft skill and director prompt integrity."""

from __future__ import annotations

import hashlib
import re
from pathlib import Path

from app.agents.base import jinja_env
from app.skills import SKILL_REGISTRY
from app.skills.resolution import (
    INTERNAL_CRAFT_SKILLS,
    get_builtin_skill_option,
    is_internal_craft_skill,
)
from app.tools.video.review import _reviewer_craft_skills

_EXPECTED_LINES_1_68_SHA256 = (
    "e79717d609d5a8591eb874c199357e9cb002c300052fc278480728ccc08a44fa"
)
_EXPECTED_CINEMA_MOTION_TASTE_SHA256 = (
    "bec4a10759abce0276e69cbd7ead59860cb4eb20ec20e70d46343b8aee15c809"
)
_PROMPTS_ROOT = Path(__file__).resolve().parents[2] / "app" / "prompts"


def test_visual_acting_craft_skill_auto_discovered_as_internal():
    skill_id = "visual-acting-and-spatial-craft"

    assert skill_id in SKILL_REGISTRY
    assert skill_id in INTERNAL_CRAFT_SKILLS
    assert is_internal_craft_skill(skill_id) is True

    pack = SKILL_REGISTRY[skill_id]
    assert pack.metadata.get("visibility") == "internal"
    assert pack.metadata.get("version") == "3.0.0"
    assert "Show, Don't Label" in pack.body
    assert "跨源美术统筹" in pack.body
    assert "帧同步视频槽位" in pack.body
    assert "transform.z" not in pack.body
    assert "set_camera" not in pack.body

    option = get_builtin_skill_option(skill_id)
    assert option.skill_id == skill_id
    assert option.reference.kind == "builtin"
    assert option.reference.version == "3.0.0"
    assert option.capabilities == [
        "native_motion_graphics",
        "extract_subject",
        "mixed_real_video",
    ]

    projected = _reviewer_craft_skills([skill_id])
    assert f"[{skill_id}]" in projected


def test_video_editor_protected_blocks_sha256_exact():
    prompt_path = _PROMPTS_ROOT / "chat" / "video_editor.j2"
    text = prompt_path.read_text(encoding="utf-8")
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


def test_director_and_reviewer_templates_compile_and_render_cleanly():
    video_editor_rendered = jinja_env.get_template("chat/video_editor.j2").render()
    assert "视觉演技与空间物理" in video_editor_rendered
    assert "演出来，而不是贴标签" in video_editor_rendered
    assert "focus_clip_id" in video_editor_rendered
    assert "corner_pin" in video_editor_rendered
    assert "glow_color" in video_editor_rendered
    assert "video_slots" in video_editor_rendered

    reviewer_rendered = jinja_env.get_template("video/reviewer.j2").render(
        requirements="{}",
        source_materials="null",
        output_facts="{}",
        storyboard="{}",
        motion_review="{}",
        presentation_mode="native_video_stream",
        frame_facts="[]",
        editorial_rhythm="{}",
        deterministic_checks="{}",
        review_round=1,
        previous_review_facts="null",
        craft_skills=_reviewer_craft_skills(["visual-acting-and-spatial-craft"]),
    )
    assert "视觉演技而非字面复读" in reviewer_rendered
    assert "死静图幻灯片" in reviewer_rendered
    assert "人脸重影鬼影" in reviewer_rendered
    assert "苍白失魂空墙抠像" in reviewer_rendered
    assert "aesthetic_suggestion" in reviewer_rendered
    assert "needs_polish" in reviewer_rendered
    assert "绝不判 `blocked`" in reviewer_rendered
