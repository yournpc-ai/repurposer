"""Unit tests for visual-acting-and-spatial-craft skill and director prompt integrity."""

from __future__ import annotations

from app.agents.base import jinja_env
from app.skills import SKILL_REGISTRY
from app.skills.resolution import (
    INTERNAL_CRAFT_SKILLS,
    get_builtin_skill_option,
    is_internal_craft_skill,
)
from app.tools.video.review import _reviewer_craft_skills


def test_visual_acting_craft_skill_auto_discovered_as_internal():
    skill_id = "visual-acting-and-spatial-craft"

    assert skill_id in SKILL_REGISTRY
    assert skill_id in INTERNAL_CRAFT_SKILLS
    assert is_internal_craft_skill(skill_id) is True

    pack = SKILL_REGISTRY[skill_id]
    assert pack.metadata.get("visibility") == "internal"
    assert pack.metadata.get("version") == "3.0.0"
    assert pack.body.strip()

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


def test_director_and_reviewer_templates_compile_and_render_cleanly():
    video_editor_rendered = jinja_env.get_template("chat/video_editor.j2").render()
    assert video_editor_rendered.strip()
    assert "**" not in video_editor_rendered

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
    assert reviewer_rendered.strip()
    assert "aesthetic_suggestion" in reviewer_rendered
    assert "needs_polish" in reviewer_rendered
