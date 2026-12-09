"""Current video review agent declaration."""

from __future__ import annotations

from app.agents.base import Agent, AssembleResult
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
        },
        list(frames or []),
    )


video_reviewer: Agent[ContentReviewAnswer] = Agent(
    name="video_reviewer",
    prompt="video/reviewer.j2",
    schema=ContentReviewAnswer,
    system=(
        "你是独立冷眼执行导演兼成片终审。严格对照用户全流程原话与拍板记录、原始素材底牌、实际渲染像素与宏观节奏/构图诊断，"
        "判断施工成果是否按高标准兑现了用户想要的情绪、审美与成片完成度，给出诚实的 verdict（ready / needs_polish / blocked）与最高杠杆改法。只输出有效 JSON。"
    ),
    temperature=0.2,
    assemble=_assemble_review,
    # Never degrade to storyboard-only review and then claim pixels were seen.
    media_text_fallback=False,
    stream=True,
    timeout_s=300,
)


__all__ = [
    "video_reviewer",
]
