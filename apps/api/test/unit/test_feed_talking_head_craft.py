"""Unit contracts for 9:16 vertical feed & talking-head craft patches."""

from __future__ import annotations

from uuid import uuid4

import pytest

from app.chat.editor import ExtractSubjectArgs
from app.editing.narration_audio import aligned_caption_cues
from app.editing.revisions import _default_font_size, text_safe_layout
from app.editing.schemas import AudioObject, Clip, ClipSource, TimeRange
from app.editing.text_presets import KARAOKE_ACTIVE_SCALE, TEXT_STYLE_PRESETS
from app.skills import SKILL_REGISTRY
from app.skills.resolution import INTERNAL_CRAFT_SKILLS, get_builtin_skill_option
from app.tools.video.preview import _layout_checks


def test_portrait_text_safe_layout_clears_platform_ui_zones():
    cap = text_safe_layout(1080, 1920, "bottom", role="caption")
    assert cap.y >= 1920 * 0.64
    assert cap.y + cap.height <= 1920 * 0.78
    assert cap.x >= 1080 * 0.05
    assert cap.x + cap.width <= 1080 * 0.86

    top_title = text_safe_layout(1080, 1920, "top", role="title")
    assert top_title.y >= 1920 * 0.12

    center_title = text_safe_layout(1080, 1920, "center", role="title")
    assert center_title.x + center_title.width <= 1080 * 0.875

    # Landscape 16:9 layout remains unchanged.
    land = text_safe_layout(1920, 1080, "bottom", role="caption")
    assert land.y + land.height == pytest.approx(1080 - round(1080 * 0.055))


def test_portrait_default_font_size_scales_for_mobile_readability():
    assert _default_font_size(1080, "caption", height=1920) == 52
    assert _default_font_size(1080, "title", height=1920) == 76
    assert _default_font_size(1920, "caption", height=1080) == 40
    assert _default_font_size(1920, "title", height=1080) == 56


def test_portrait_aligned_caption_cues_wrap_tighter_than_landscape():
    snap_id = uuid4()
    clip = Clip(
        clip_id="clp_talk",
        range=TimeRange(start=0, end=180000),
        source=ClipSource(
            snapshot_id=snap_id,
            snapshot_digest="a" * 64,
            source_range=TimeRange(start=0, end=540000),
        ),
        object=AudioObject(kind="audio", object_id="obj_talk"),
    )
    zh_chars = list("我们不只是帮你把素材机械拼接起来而是真正帮你做爆款数据分析")
    zh_words = [
        {
            "word_id": f"w{i}",
            "text": ch,
            "text_offset": i,
            "timing": "asr",
            "source_start_tick": i * 15000,
            "source_end_tick": (i + 1) * 15000,
            "start_s": i * 0.15,
            "end_s": (i + 1) * 0.15,
            "gap_before_s": 0.0,
        }
        for i, ch in enumerate(zh_chars)
    ]
    ruler = {"sentences": [{"sentence_id": "s1", "words": zh_words}]}

    portrait_cues = aligned_caption_cues(clip, ruler, timebase=30000, portrait=True)
    landscape_cues = aligned_caption_cues(clip, ruler, timebase=30000, portrait=False)

    assert len(portrait_cues) > len(landscape_cues)
    assert all(len(c["text"]) <= 11 for c in portrait_cues)


def test_preview_layout_checks_flag_portrait_platform_ui_collisions():
    def _spec(width: int, height: int, box: dict[str, float]) -> dict:
        return {
            "width": width,
            "height": height,
            "tracks": [
                {
                    "clips": [
                        {
                            "clip_id": "clp_txt",
                            "start_frame": 0,
                            "end_frame": 90,
                            "object": {
                                "kind": "text",
                                "layout": box,
                                "transform": {"x": 0, "y": 0, "scale": 1, "rotation": 0},
                            },
                        }
                    ]
                }
            ],
            "transitions": [],
        }

    # Safe portrait positions produce zero feed_safe_zone warnings.
    for pos, role in (("bottom", "caption"), ("top", "title"), ("center", "title")):
        safe_box = text_safe_layout(1080, 1920, pos, role=role).model_dump()
        checks = _layout_checks(_spec(1080, 1920, safe_box))
        assert not [c for c in checks if c["kind"] == "feed_safe_zone"], (pos, checks)

    # Colliding with bottom feed UI + right action rail triggers feed_safe_zone.
    bad_bottom = {"x": 100, "y": 1520, "width": 920, "height": 240}
    checks = _layout_checks(_spec(1080, 1920, bad_bottom))
    fz = [c for c in checks if c["kind"] == "feed_safe_zone"]
    assert len(fz) == 1
    assert "bottom_feed_ui" in fz[0]["zones"]
    assert "right_action_rail" in fz[0]["zones"]

    # Colliding with top status bar triggers top_ui_bar.
    bad_top = {"x": 100, "y": 80, "width": 800, "height": 120}
    top_fz = [c for c in _layout_checks(_spec(1080, 1920, bad_top)) if c["kind"] == "feed_safe_zone"]
    assert top_fz and "top_ui_bar" in top_fz[0]["zones"]

    # Landscape 16:9 never triggers feed_safe_zone.
    land_box = text_safe_layout(1920, 1080, "bottom", role="caption").model_dump()
    assert not [c for c in _layout_checks(_spec(1920, 1080, land_box)) if c["kind"] == "feed_safe_zone"]


def test_extract_subject_args_window_validation():
    sid = uuid4()
    valid = ExtractSubjectArgs(source_id=sid, start_seconds=0.5, end_seconds=4.0)
    assert valid.start_seconds == 0.5 and valid.end_seconds == 4.0

    with pytest.raises(ValueError, match="end_seconds must exceed start_seconds"):
        ExtractSubjectArgs(source_id=sid, start_seconds=3.0, end_seconds=3.0)


def test_outline_preset_and_craft_skill_registration():
    assert "outline" in TEXT_STYLE_PRESETS
    assert TEXT_STYLE_PRESETS["outline"]["strokes"] == [{"color": "#0F0F12", "width": 3, "opacity": 0.92}]
    assert KARAOKE_ACTIVE_SCALE == 1.08

    assert "feed-and-talking-head-craft" not in INTERNAL_CRAFT_SKILLS
    assert "feed-and-talking-head-craft" not in SKILL_REGISTRY
    assert "feed-talking-head" not in SKILL_REGISTRY
    for new_skill_id in (
        "talking-head-craft",
        "feed-performance-ad-craft",
        "editorial-art-direction-craft",
    ):
        assert new_skill_id in INTERNAL_CRAFT_SKILLS
        assert new_skill_id in SKILL_REGISTRY
        opt = get_builtin_skill_option(new_skill_id)
        assert opt.skill_id == new_skill_id


def test_preview_layout_checks_flag_fullscreen_hole_mask_but_allow_shrunk_pip():
    def _video_spec(box: dict[str, float], mask: dict | None, animations: list | None = None) -> dict:
        return {
            "width": 1080,
            "height": 1920,
            "tracks": [
                {
                    "clips": [
                        {
                            "clip_id": "clp_vid",
                            "start_frame": 0,
                            "end_frame": 90,
                            "animations": animations or [],
                            "object": {
                                "kind": "video",
                                "layout": box,
                                "transform": {"x": 0, "y": 0, "scale": 1, "rotation": 0},
                                "mask": mask,
                            },
                        }
                    ]
                }
            ],
            "transitions": [],
        }

    # Punching a small static circle hole in a fullscreen 9:16 video must trigger fullscreen_hole_mask.
    bad = _layout_checks(
        _video_spec(
            {"x": 0, "y": 0, "width": 1080, "height": 1920},
            {"shape": "circle", "center": [0.5, 0.27], "size": [0.48, 0.27]},
        )
    )
    holes = [c for c in bad if c["kind"] == "fullscreen_hole_mask"]
    assert len(holes) == 1
    assert holes[0]["clip_id"] == "clp_vid"

    # Shrunk square PiP box with full-box circle mask is clean.
    good_pip = _layout_checks(
        _video_spec(
            {"x": 302, "y": 710, "width": 475, "height": 475},
            {"shape": "circle", "center": [0.5, 0.5], "size": [1.0, 1.0]},
        )
    )
    assert not [c for c in good_pip if c["kind"] == "fullscreen_hole_mask"]

    # Animated iris reveal on fullscreen video is allowed.
    iris = _layout_checks(
        _video_spec(
            {"x": 0, "y": 0, "width": 1080, "height": 1920},
            {"shape": "circle", "center": [0.5, 0.5], "size": [0.3, 0.3]},
            animations=[{"property": "mask.size", "keyframes": []}],
        )
    )
    assert not [c for c in iris if c["kind"] == "fullscreen_hole_mask"]


def test_aligned_caption_cues_strip_broadcast_punctuation_and_preserve_karaoke_alignment():
    from app.editing.edits import apply_op_in_place
    from app.editing.revisions import insert_aligned_captions_ops
    from app.editing.schemas import CompositionContent, SourceBinding, Track
    from app.editing.validators import validate_content

    snap_id = uuid4()
    digest = "b" * 64
    clip = Clip(
        clip_id="clp_en",
        range=TimeRange(start=0, end=240000),
        source=ClipSource(
            snapshot_id=snap_id,
            snapshot_digest=digest,
            source_range=TimeRange(start=0, end=720000),
        ),
        object=AudioObject(kind="audio", object_id="obj_en"),
    )

    def _build_ruler(tokens: list[str]) -> dict:
        words = []
        offset = 0
        for i, tok in enumerate(tokens):
            words.append({
                "word_id": f"w{i}",
                "text": tok,
                "text_offset": offset,
                "timing": "asr",
                "source_start_tick": i * 27000,
                "source_end_tick": (i + 1) * 27000,
                "start_s": i * 0.3,
                "end_s": (i + 1) * 0.3,
                "gap_before_s": 0.0,
            })
            offset += len(tok)
        return {"sentences": [{"sentence_id": "s1", "words": words}]}

    # English: strip trailing . , ; : while keeping apostrophes, 25,000, and ?
    en_ruler = _build_ruler(["I", " didn't", " spiral,", " grew", " past", " 25,000.", " Ready", " now?"])
    en_cues = aligned_caption_cues(clip, en_ruler, timebase=30000, portrait=True)
    assert en_cues
    for cue in en_cues:
        assert not cue["text"].endswith((".", ",", ";", ":"))
        for wt in cue["word_timings"]:
            piece = cue["text"][wt["text_start"]:wt["text_end"]]
            assert piece and not piece[0].isspace() and not piece[-1].isspace()
    joined_en = " ".join(c["text"] for c in en_cues)
    assert "didn't" in joined_en
    assert "25,000" in joined_en
    assert "Ready now?" in joined_en

    # Chinese: strip 。，、；： (internal pause -> space, trailing stripped), keep ？
    zh_ruler = _build_ruler(["其实", "很", "简单，", "你要", "坚持。", "真的", "吗？"])
    zh_cues = aligned_caption_cues(clip, zh_ruler, timebase=30000, portrait=True)
    assert zh_cues
    joined_zh = " ".join(c["text"] for c in zh_cues)
    for forbidden in ("。", "，", "、", "；", "："):
        assert forbidden not in joined_zh
    assert "？" in joined_zh

    # Full pipeline check: insert_aligned_captions_ops with karaoke + validate_content
    content = CompositionContent(
        settings={"width": 1080, "height": 1920, "timebase": 30000},
        sources=[SourceBinding(snapshot_id=snap_id, snapshot_digest=digest)],
        timeline={"tracks": [Track(track_id="trk_audio", kind="audio", role="dialogue", order=0, clips=[clip])]},
    )
    ops, summary = insert_aligned_captions_ops(
        content,
        audio_clip=clip,
        cues=en_cues,
        id_prefix="en_clean",
        preset_id="outline", karaoke=True,
    )
    assert summary["karaoke_clips"] == len(en_cues)
    for op in ops:
        apply_op_in_place(content, op, {})
    validate_content(content, {snap_id: {"kind": "audio", "digest": digest, "duration_ticks": 720000}})

    # Also verify aligned SpeechObject (CaptionDerivation) passes validation after punctuation cleanup.
    from types import SimpleNamespace
    from app.editing.schemas import NarrationAlignmentRef, SpeechObject

    align_id = uuid4()
    align_digest = "c" * 64
    script = "I didn't spiral, grew past 25,000. Ready now?"
    speech_clip = Clip(
        clip_id="clp_sp",
        range=TimeRange(start=0, end=240000),
        source=ClipSource(
            snapshot_id=snap_id,
            snapshot_digest=digest,
            source_range=TimeRange(start=0, end=720000),
        ),
        object=SpeechObject(
            kind="speech",
            object_id="obj_sp",
            text=script,
            provider=None,
            model=None,
            alignment=NarrationAlignmentRef(
                alignment_id=align_id,
                content_digest=align_digest,
                audio_snapshot_id=snap_id,
                audio_digest=digest,
            ),
        ),
    )
    fake_align = SimpleNamespace(
        id=align_id,
        algorithm="faster-whisper-script-v1",
        content_digest=align_digest,
    )
    sp_cues = aligned_caption_cues(speech_clip, en_ruler, timebase=30000, alignment=fake_align, portrait=True)
    assert sp_cues and all(not c["text"].endswith((".", ",", ";", ":")) for c in sp_cues)
    sp_content = CompositionContent(
        settings={"width": 1080, "height": 1920, "timebase": 30000},
        sources=[SourceBinding(snapshot_id=snap_id, snapshot_digest=digest)],
        timeline={"tracks": [Track(track_id="trk_sp", kind="audio", role="dialogue", order=0, clips=[speech_clip])]},
    )
    sp_ops, _ = insert_aligned_captions_ops(
        sp_content,
        audio_clip=speech_clip,
        cues=sp_cues,
        id_prefix="sp_clean",
        preset_id="outline",
    )
    for op in sp_ops:
        apply_op_in_place(sp_content, op, {})
    validate_content(sp_content, {snap_id: {"kind": "audio", "digest": digest, "duration_ticks": 720000}})


def test_viral_storytelling_craft_registered_and_projected_to_reviewer():
    from app.agents.base import jinja_env
    from app.skills.resolution import INTERNAL_CRAFT_SKILLS
    from app.tools.video.review import _reviewer_craft_skills

    assert "viral-storytelling-craft" in SKILL_REGISTRY
    assert "viral-storytelling-craft" in INTERNAL_CRAFT_SKILLS
    pack = SKILL_REGISTRY["viral-storytelling-craft"]
    assert pack.metadata.get("visibility") == "internal"
    assert "Stop" in pack.body and "Finish" in pack.body and "Send" in pack.body

    lens = _reviewer_craft_skills()
    assert "viral-storytelling-craft" in lens
    assert "Stop" in lens and "Finish" in lens

    product = "minimalist-product-ad"
    active = _reviewer_craft_skills([product, product, "viral-storytelling-craft", "not-a-builtin"])
    assert active.count(f"[{product}]") == active.count("[viral-storytelling-craft]") == 1
    assert "set_camera" in active and "60fps" in active and "Finish" in active
    assert "not-a-builtin" not in active
    all_skills = _reviewer_craft_skills(list(SKILL_REGISTRY))
    assert len(all_skills) <= 6000 and "[viral-storytelling-craft]" in all_skills

    rendered = jinja_env.get_template("video/reviewer.j2").render(
        requirements="{}",
        source_materials="null",
        output_facts="{}",
        storyboard="{}",
        motion_review="{}",
        presentation_mode="frames",
        frame_facts="[]",
        editorial_rhythm="{}",
        deterministic_checks="{}",
        review_round=1,
        previous_review_facts="null",
        craft_skills=lens,
    )
    assert "可选工艺标尺" in rendered
    assert "Stop" in rendered
    assert "绝不冒充 correctness 硬伤" in rendered
