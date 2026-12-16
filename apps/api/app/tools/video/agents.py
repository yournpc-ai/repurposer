"""Current video review agent declaration."""

from __future__ import annotations

from app.agents.base import Agent, AssembleResult
from app.providers.llm import get_video_review_client
from app.tools.video.review import ContentReviewAnswer


def _assemble_review(
    *,
    requirements: str,
    output_facts: str,
    storyboard: str,
    frame_facts: str,
    deterministic_checks: str,
    presentation_mode: str,
    editorial_rhythm: str,
    motion_review: str,
    previous_review_facts: str,
    source_materials: str = "null",
    review_round: int = 1,
    craft_skills: str = "",
    frames: list | None = None,
) -> AssembleResult:
    return (
        {
            "requirements": requirements,
            "output_facts": output_facts,
            "storyboard": storyboard,
            "frame_facts": frame_facts,
            "deterministic_checks": deterministic_checks,
            "presentation_mode": presentation_mode,
            "editorial_rhythm": editorial_rhythm,
            "motion_review": motion_review,
            "previous_review_facts": previous_review_facts,
            "source_materials": source_materials,
            "review_round": review_round,
            "craft_skills": craft_skills,
        },
        list(frames or []),
    )


video_reviewer: Agent[ContentReviewAnswer] = Agent(
    name="video_reviewer",
    prompt="video/reviewer.j2",
    schema=ContentReviewAnswer,
    system="你是独立审片导演。从观众视角看片，用实际证据区分交付硬伤与创作建议。只输出有效 JSON。",
    temperature=0.2,
    client=get_video_review_client(),
    assemble=_assemble_review,
    # Never degrade to storyboard-only review and then claim pixels were seen.
    media_text_fallback=False,
    stream=True,
    timeout_s=300,
)


__all__ = [
    "video_reviewer",
]
