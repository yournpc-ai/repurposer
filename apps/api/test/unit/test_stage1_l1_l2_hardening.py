"""Unit tests for Stage 1 L1/L2 hardening (web capture 120s, subtitle SSOT,
VisualShot 1500-char guard, material_targets=8, ask_user string options,
and Canvas/WebGL subtitle clash telemetry)."""

from __future__ import annotations

from uuid import uuid4

import pytest

from app.chat.editor import SetSubtitlesArgs, VisualShot
from app.config import settings
from app.models.schemas import BriefQuestionItem, PrepareVideoMaterialsArgs
from app.tools.video.preview import summarize_dom_telemetry
from app.tools.video.style_frames import StyleFrameSubtitleStyle

pytestmark = pytest.mark.unit


def test_web_capture_timeout_is_120s():
    assert settings.web_capture_timeout_seconds == 120.0


def test_style_frame_subtitle_style_matches_set_subtitles_ssot_bounds():
    sf = StyleFrameSubtitleStyle(
        preset_id="glass",
        background_radius=999.0,
        line_height=2.5,
        background_padding=(26.0, 12.0),
    )
    ss = SetSubtitlesArgs(
        preset_id="glass",
        background_radius=999.0,
        line_height=2.5,
        background_padding=(26.0, 12.0),
    )
    assert sf.background_radius == ss.background_radius == 999.0
    assert sf.line_height == ss.line_height == 2.5


def test_visual_shot_compacts_prompt_under_minimax_1500_char_cap():
    shot = VisualShot(
        subject="A detailed watercolor field notebook spread " + ("with delicate ink notes and botanical sketches " * 10),
        style="Warm illustrated natural history picture book " + ("with museum-grade archival gouache texture " * 8),
        framing="Balanced overhead flat-lay spread " + ("with generous breathing margins around the central cup " * 7),
        lighting="Soft morning window sunlight " + ("casting gentle diagonal warm shadows across cotton paper " * 7),
        material="Heavy 300gsm cold-press cotton rag paper " + ("with visible deckle edges and subtle pigment blooms " * 7),
        camera="Static locked overhead macro lens " + ("with razor-sharp central focus and gentle vignette " * 7),
    )
    raw = shot.constructed_prompt()
    assert len(raw) > 1500
    compacted = shot.constructed_prompt(max_chars=1480)
    assert len(compacted) <= 1480
    lines = compacted.splitlines()
    assert len(lines) == 6
    assert all(len(line) >= 40 for line in lines)


def test_prepare_video_materials_allows_eight_material_targets():
    targets = [{"snapshot_id": str(uuid4())} for _ in range(8)]
    args = PrepareVideoMaterialsArgs(material_targets=targets)
    assert args.material_targets is not None
    assert len(args.material_targets) == 8


def test_brief_question_item_normalizes_plain_string_options():
    item = BriefQuestionItem.model_validate(
        {
            "slot": "production_direction",
            "question": "Pick a visual direction",
            "options": [
                "Swiss Editorial Lab",
                "Dark Obsidian Studio",
            ],
        }
    )
    assert len(item.options) == 2
    assert item.options[0].id == "1"
    assert item.options[0].label == "Swiss Editorial Lab"
    assert item.options[0].value == "Swiss Editorial Lab"
    assert item.options[1].id == "2"


def test_summarize_dom_telemetry_preserves_subtitle_canvas_clash():
    rows = summarize_dom_telemetry(
        [
            {
                "frame": 0,
                "seconds": 0.0,
                "tiny_text_nodes": [],
                "clipped_text_nodes": [],
                "text_overlap_pairs": [],
                "subtitle_canvas_clash": {
                    "edge_ratio": 0.142,
                    "contrast_span": 110,
                    "boxed": False,
                },
                "foreground_coverage_ratio": 0.95,
            }
        ]
    )
    assert len(rows) == 1
    assert rows[0]["subtitle_canvas_clash"] == {
        "edge_ratio": 0.142,
        "contrast_span": 110,
        "boxed": False,
    }
