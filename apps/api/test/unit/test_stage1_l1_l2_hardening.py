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


def test_export_concurrency_and_queue_caps_scaled():
    assert settings.render_concurrency >= 3
    assert settings.export_max_running_per_user >= 2
    assert settings.export_max_queued_per_user >= 12
    assert settings.export_max_queued_global >= 48


def test_content_review_answer_accepts_up_to_six_style_comparisons():
    from app.tools.video.review import ContentReviewAnswer

    comparisons = [
        {
            "style_id": f"R0{i}",
            "frame_id": f"F0{i}",
            "result": "retained",
            "match_reason": "Matched scene beat",
            "observation": "Matches approved palette and framing.",
        }
        for i in range(1, 7)
    ]
    ans = ContentReviewAnswer.model_validate(
        {
            "verdict": "ready",
            "summary": "All 6 style references verified.",
            "findings": [],
            "style_comparisons": comparisons,
        }
    )
    assert len(ans.style_comparisons) == 6


@pytest.mark.asyncio
async def test_set_sequence_60fps_fractional_duration_locks_exact_1x_source_output_ticks():
    """Regression for #2 (72f2e170): 2.92s at 60fps previously produced 262800 source ticks vs
    262500 quantized output ticks (300-tick mismatch reject)."""
    from types import SimpleNamespace
    from unittest.mock import AsyncMock, patch

    from app.chat.editor import SetSequenceArgs, edit_clip
    from app.editing.schemas import CompositionContent, VersionSettings

    owner_id = uuid4()
    project_id = uuid4()
    comp_id = uuid4()
    ver_id = uuid4()
    sid = uuid4()
    digest = "a" * 64
    snap = SimpleNamespace(
        id=sid,
        owner_id=owner_id,
        origin_project_id=project_id,
        kind="video",
        storage_key="projects/x/src.mp4",
        digest=digest,
        duration_ticks=90000 * 65,
        meta={"words": []},
    )
    project = SimpleNamespace(id=project_id, user_id=owner_id, language="zh")
    comp = SimpleNamespace(id=comp_id, origin_project_id=project_id, owner_id=owner_id, current_version_id=ver_id)
    content = CompositionContent(
        settings=VersionSettings(width=1080, height=1920, fps={"num": 60, "den": 1}),
    )
    dumped = content.model_dump(mode="json")
    base_version = SimpleNamespace(
        id=ver_id,
        composition_id=comp_id,
        version=1,
        schema_version=dumped["schema_version"],
        settings=dumped["settings"],
        sources=dumped["sources"],
        timeline=dumped["timeline"],
        scenes=dumped["scenes"],
        content_digest="c" * 64,
        skill_provenance=None,
        creative_state=None,
    )

    async def fake_get(model, obj_id, **_kw):
        if obj_id == sid:
            return snap
        if obj_id == comp_id:
            return comp
        return None

    db = SimpleNamespace(get=AsyncMock(side_effect=fake_get), scalar=AsyncMock(return_value=None))
    captured: dict = {}

    async def fake_apply(db_arg, *, content, **_kw):
        captured["content"] = content
        # Validate through CompositionContent round-trip (same 1x tick parity validator as production)
        saved_dump = content.model_dump(mode="json")
        CompositionContent.model_validate(saved_dump)
        saved = SimpleNamespace(
            id=uuid4(),
            composition_id=comp_id,
            version=2,
            schema_version=saved_dump["schema_version"],
            settings=saved_dump["settings"],
            sources=saved_dump["sources"],
            timeline=saved_dump["timeline"],
            scenes=saved_dump["scenes"],
            content_digest="d" * 64,
            skill_provenance=None,
            creative_state=None,
        )
        return comp, saved, False

    args = SetSequenceArgs(
        segments=[
            {"source_id": str(sid), "clip_id": "seg_act1a", "in_s": 0.0, "out_s": 2.92},
            {"source_id": str(sid), "clip_id": "seg_act1b", "in_s": 3.01, "out_s": 5.49},
        ],
        snap_to_valleys=False,
    )
    base_ref = {
        "composition_id": str(comp_id),
        "composition_version_id": str(ver_id),
        "content_digest": "c" * 64,
    }
    with (
        patch("app.chat.editor.get_video_version", new=AsyncMock(return_value=(comp, base_version))),
        patch("app.chat.editor.apply_composition_edits", new=AsyncMock(side_effect=fake_apply)),
    ):
        result = await edit_clip(
            db,
            name="set_sequence",
            project=project,
            opening_id=None,
            conversation_id=uuid4(),
            call_id="call_seq_60fps",
            base=base_ref,
            args=args,
        )
    assert result["sequence"]["clips"]
    candidate = captured["content"]
    clips = [c for t in candidate.timeline.tracks for c in t.clips]
    assert len(clips) == 2
    for clip in clips:
        out_span = clip.range.end - clip.range.start
        src_span = clip.source.source_range.end - clip.source.source_range.start
        assert out_span == src_span, f"{clip.clip_id}: out={out_span} != src={src_span}"


@pytest.mark.asyncio
async def test_enqueue_export_missing_export_preview_raises_value_error_not_key_error():
    from types import SimpleNamespace
    from unittest.mock import AsyncMock, MagicMock, patch

    from app.pipeline.export_jobs import enqueue_export

    owner = uuid4()
    pid = uuid4()
    cid = uuid4()
    vid = uuid4()
    project = SimpleNamespace(id=pid, user_id=owner, language="zh")
    receipt = SimpleNamespace(id=uuid4(), intent={"editor_media": str(uuid4())}, content="")
    spec = {
        "provenance": {
            "composition_id": str(cid),
            "composition_version_id": str(vid),
            "content_digest": "b" * 64,
        }
    }
    comp_row = SimpleNamespace(id=cid, current_version_id=vid)
    first_res = MagicMock()
    first_res.first.return_value = None
    db = SimpleNamespace(
        execute=AsyncMock(return_value=first_res),
        scalar=AsyncMock(return_value=comp_row),
    )
    with patch("app.pipeline.export_jobs.lock_project_for_job", new=AsyncMock()):
        with pytest.raises(ValueError, match="Export authorization does not match"):
            await enqueue_export(db, project, receipt, spec, credits=10)


def test_custom_sound_graph_normalizes_scalar_pan_default_noise_filter_and_aliases():
    from app.editing.catalog import normalize_custom_sound_graph

    graph = normalize_custom_sound_graph(
        {
            "durationMs": 450,
            "layers": [
                {
                    "kind": "noise",
                    "color": "pink",
                    "gain": 0.4,
                    "pan": -0.25,
                    "envelope": {"attackMs": 8, "decayMs": 220},
                },
                {
                    "kind": "oscillator",
                    "waveform": "sine",
                    "freqStart": 240,
                    "gain": 0.5,
                    "filter": {"type": "lowpass", "freq": 1200},
                    "envelope": {"attackMs": 5, "decayMs": 180},
                },
            ],
            "reverb": {"decaySec": 0.8, "mix": 0.25},
        }
    )
    assert graph["layers"][0]["pan"] == {"start": -0.25}
    assert graph["layers"][0]["filter"] == {"kind": "bandpass", "freqStart": 1600, "q": 0.9}
    assert graph["layers"][1]["filter"] == {"kind": "lowpass", "freqStart": 1200, "q": 1}
    assert graph["reverb"]["predelayMs"] == 12
    assert graph["reverb"]["dampHz"] == 4500


def test_set_sequence_defaults_snap_to_valleys_and_scene_materials_widened():
    from app.chat.editor import SequenceSegmentArg, SetSequenceArgs
    from app.models.schemas import SceneMaterialPlan

    seq = SetSequenceArgs(segments=[SequenceSegmentArg(source_id=uuid4(), in_s=0.0, out_s=5.0)])
    assert seq.snap_to_valleys is True

    plan = SceneMaterialPlan(scene="Act 1", materials="x" * 700)
    assert len(plan.materials) == 700


def test_desktop_cli_loop_timeout_uses_idle_plus_90m_ceiling():
    from app.chat import desktop_cli_loop

    assert desktop_cli_loop._TURN_END_TIMEOUT_SECONDS == 900.0
    assert desktop_cli_loop._TURN_MAX_WALL_SECONDS == 5400.0
    assert desktop_cli_loop._TURN_POLL_INTERVAL_SECONDS == 30.0


@pytest.mark.asyncio
async def test_render_preview_uses_unified_render_mp4_route():
    from unittest.mock import AsyncMock, MagicMock, patch

    from app.tools.video import preview

    fake_resp = MagicMock(content=b"ftyp-mp4")
    req_mock = AsyncMock(return_value=fake_resp)
    with patch.object(preview, "_preview_request", req_mock):
        out = await preview.render_preview({"duration_frames": 60})
    assert out == b"ftyp-mp4"
    req_mock.assert_awaited_once_with("render-mp4", {"duration_frames": 60})


@pytest.mark.asyncio
async def test_enqueue_export_reuses_verified_mp4_when_poster_key_changes():
    from types import SimpleNamespace
    from unittest.mock import AsyncMock, MagicMock, patch

    from app.pipeline.export_jobs import enqueue_export

    owner = uuid4()
    pid = uuid4()
    cid = uuid4()
    vid = uuid4()
    prior_out_id = uuid4()
    prior_receipt_id = uuid4()
    project = SimpleNamespace(id=pid, user_id=owner, language="zh")
    ref = {
        "composition_id": str(cid),
        "composition_version_id": str(vid),
        "content_digest": "c" * 64,
    }
    receipt = SimpleNamespace(
        id=uuid4(),
        intent={
            "editor_media": str(uuid4()),
            "export_preview": {"model_media": ["sheet"], "sheet_sha256": "s" * 64, **ref},
            "export_cover": {"storage_key": "covers/new-poster.png"},
        },
        content="",
    )
    spec = {"provenance": ref}
    prior_output = SimpleNamespace(
        id=prior_out_id,
        files={
            "video": f"exports/{owner}/{pid}/{prior_out_id}.mp4",
            "video_sha256": "d" * 64,
            "poster": "covers/old-poster.png",
        },
    )
    original_msg = SimpleNamespace(
        intent={"media_result": {"duration_seconds": 67.2, "charged_credits": 25}}
    )
    comp_row = SimpleNamespace(id=cid, current_version_id=vid)
    first_res = MagicMock()
    first_res.first.return_value = (prior_output, prior_receipt_id)
    db = SimpleNamespace(
        execute=AsyncMock(return_value=first_res),
        scalar=AsyncMock(return_value=comp_row),
        get=AsyncMock(return_value=original_msg),
    )
    with (
        patch("app.pipeline.export_jobs.lock_project_for_job", new=AsyncMock()),
        patch("app.pipeline.export_jobs.matches_export_location", return_value=True),
        patch("app.pipeline.export_jobs._probe_artifacts", new=AsyncMock(return_value=([], "d" * 64, {}))),
    ):
        await enqueue_export(db, project, receipt, spec, credits=25)

    assert prior_output.files["poster"] == "covers/new-poster.png"
    assert receipt.intent["export_job"] == str(prior_out_id)
    assert receipt.intent["media_result"]["status"] == "available"
    assert receipt.intent["media_result"]["charged_credits"] == 0


def test_prompts_surfaces_existing_verified_output_for_selected_version():
    from types import SimpleNamespace

    from app.chat.prompts import assemble_video_round

    cid = str(uuid4())
    vid = str(uuid4())
    oid = str(uuid4())
    snapshot = SimpleNamespace(
        resources=[
            ("project", {"kind": "project", "title": "Demo", "project_id": str(uuid4()), "resource_counts": {"composition": 1}}),
            (
                "comp",
                {
                    "kind": "composition",
                    "composition_id": cid,
                    "name": "Main",
                    "version_id": vid,
                    "version": 3,
                    "clip_count": 4,
                    "base_ref": {"composition_id": cid, "composition_version_id": vid, "content_digest": "e" * 64},
                },
            ),
        ]
    )
    assembly = assemble_video_round(
        {
            "tools": [],
            "snapshot": snapshot,
            "user_text": "导出正式版",
            "verified_outputs": {vid: oid},
        }
    )
    import json

    verified = json.loads(assembly.context).get("existing_verified_output")
    assert verified is not None
    assert verified["output_id"] == oid
    assert verified["version_id"] == vid



