"""Unit tests for CompositionTemplate foundation: ProgramObject template_vars, video_slots, audio_carrier, and duration sync."""

from __future__ import annotations

import hashlib
import json
import subprocess
from copy import deepcopy
from pathlib import Path
from types import SimpleNamespace
from uuid import UUID

import pytest

from app.editing.scenes import derive_scenes
from app.editing.schemas import Clip, CompositionContent, ProgramObject, TimeRange, Track
from app.editing.video_spec import compile_video_spec
from app.skills.templatize import (
    apply_template_slot_bindings,
    audit_template,
    build_template,
    build_template_composition,
    resolve_duration_sync_slot_id,
    resolve_slot_bindings,
    sync_template_duration,
)
from app.templates.service import _enrich_slot_semantics_and_pages

ROOT = Path(__file__).resolve().parents[4]
FRAME = 3000  # 90 kHz timebase at 30 fps
SECOND = 30 * FRAME


def _sha(data: bytes | str) -> str:
    raw = data.encode() if isinstance(data, str) else data
    return hashlib.sha256(raw).hexdigest()


def _fact(idx: int, kind: str, path: str, *, duration_s: float = 30.0, width: int = 1080, height: int = 1920, meta: dict | None = None):
    dig = _sha(f"{path}:{idx}")
    return UUID(int=idx), {
        "kind": kind,
        "digest": dig,
        "storage_key": path,
        "duration_ticks": int(round(duration_s * SECOND)) if kind in {"video", "audio"} else None,
        "meta": {"media": {"width": width, "height": height, "has_audio": kind == "video"}, **(meta or {})},
    }


def _fake_snapshot(idx: int, kind: str, *, duration_s: float | None = None, has_audio: bool | None = True):
    meta = {"media": {"width": 1080, "height": 1920}}
    if has_audio is not None:
        meta["media"]["has_audio"] = has_audio
    return SimpleNamespace(
        id=UUID(int=idx),
        kind=kind,
        digest=_sha(f"user-snap:{idx}"),
        duration_ticks=int(round(duration_s * SECOND)) if duration_s is not None else None,
        meta=meta,
    )


def _zod_validate(spec: dict) -> None:
    script = (
        "import {readFileSync} from 'node:fs';"
        "import {videoSpecSchema} from './packages/video-spec/src/schema.ts';"
        "videoSpecSchema.parse(JSON.parse(readFileSync(0,'utf8')));"
    )
    res = subprocess.run(
        [ROOT / "packages/video-spec/node_modules/.bin/tsx", "-e", script],
        cwd=ROOT,
        input=json.dumps(spec),
        text=True,
        capture_output=True,
        check=False,
    )
    assert res.returncode == 0, res.stderr


def _build_s1_studio_comparison_fixture():
    """S1-style 9:16 30s studio wrapper: shell ProgramObject (with template_vars & video_slots) + rough_video (muted) + final_video (audio_carrier) + looping music."""
    rough_sid, rough_fact = _fact(101, "video", "private/rough.mp4", duration_s=30.0)
    final_sid, final_fact = _fact(102, "video", "private/final.mp4", duration_s=30.0)
    work_sid, work_fact = _fact(103, "video", "private/workspace.mp4", duration_s=15.0, width=1920, height=1080)
    music_id = str(UUID(int=9001))
    music_sid, music_fact = _fact(
        104, "audio", "music/hook-launch-22s.mp3", duration_s=22.0, meta={"music": {"music_id": music_id}}
    )
    assets_root = ROOT / "apps/api/assets"
    music_bytes = (assets_root / "music/hook-launch-22s.mp3").read_bytes()
    music_fact["digest"] = _sha(music_bytes)
    music_fact["music_row"] = {
        "id": music_id,
        "file_path": "music/hook-launch-22s.mp3",
        "scope": "platform",
        "status": "curated",
        "is_public": True,
        "digest": music_fact["digest"],
    }

    shell_src = (
        'export function render(ctx) { return `<div>${ctx.vars.left_badge} | ${ctx.vars.right_badge} | ${ctx.vars.prompt}</div><div data-video-slot="dock_preview"></div>`; }'
    )
    shell_clip = Clip(
        clip_id="shell_bg",
        scene_id="s1",
        range=TimeRange(start=0, end=30 * SECOND),
        animations=[{
            "animation_id": "shell_fade_out",
            "target_object_id": "obj_shell",
            "property": "opacity",
            "keyframes": [
                {"at": 0, "value": 1.0},
                {"at": 29 * SECOND, "value": 1.0},
                {"at": 30 * SECOND, "value": 0.0},
            ],
        }],
        object=ProgramObject(
            kind="program",
            object_id="obj_shell",
            source=shell_src,
            sha256=_sha(shell_src),
            template_vars={
                "left_badge": "Rough Cut",
                "right_badge": "Edited by Rookie",
                "prompt": "Secret private client brief",
            },
            video_slots=[{
                "name": "dock_preview",
                "source_id": final_sid,
                "start_seconds": 0.0,
                "end_seconds": 30.0,
                "playback_rate": 1.0,
                "loop": False,
            }, {
                "name": "workspace_loop",
                "source_id": work_sid,
                "start_seconds": 0.0,
                "end_seconds": 15.0,
                "playback_rate": 1.0,
                "loop": True,
            }],
            layout={"x": 0, "y": 0, "width": 1080, "height": 1920},
        ),
    )
    rough_clip = Clip(
        clip_id="rough_video",
        scene_id="s1",
        range=TimeRange(start=0, end=30 * SECOND),
        source={
            "snapshot_id": rough_sid,
            "snapshot_digest": rough_fact["digest"],
            "source_range": {"start": 0, "end": 30 * SECOND},
        },
        object={
            "kind": "video",
            "object_id": "obj_rough",
            "layout": {"x": 48, "y": 180, "width": 400, "height": 710},
            "muted": True,
        },
    )
    final_clip = Clip(
        clip_id="final_video",
        scene_id="s1",
        range=TimeRange(start=0, end=30 * SECOND),
        source={
            "snapshot_id": final_sid,
            "snapshot_digest": final_fact["digest"],
            "source_range": {"start": 0, "end": 30 * SECOND},
        },
        object={
            "kind": "video",
            "object_id": "obj_final",
            "layout": {"x": 480, "y": 140, "width": 552, "height": 980},
            "muted": False,
        },
    )
    music_clip = Clip(
        clip_id="bgm",
        scene_id="s1",
        range=TimeRange(start=0, end=30 * SECOND),
        source={
            "snapshot_id": music_sid,
            "snapshot_digest": music_fact["digest"],
            "source_range": {"start": 0, "end": 22 * SECOND},
        },
        object={
            "kind": "audio",
            "object_id": "obj_bgm",
            "gain_db": -6.0,
            "loop": True,
        },
    )
    facts = {
        rough_sid: rough_fact,
        final_sid: final_fact,
        work_sid: work_fact,
        music_sid: music_fact,
    }
    content = CompositionContent(
        settings={"width": 1080, "height": 1920, "fps": {"num": 30}},
        sources=[{"snapshot_id": sid, "snapshot_digest": f["digest"]} for sid, f in facts.items()],
        scenes=[{"scene_id": "s1", "range": {"start": 0, "end": 30 * SECOND}}],
        timeline={
            "tracks": [
                Track(track_id="bg", kind="visual", role="main", order=0, clips=[shell_clip]),
                Track(track_id="cards", kind="visual", role="overlay", order=1, clips=[rough_clip, final_clip]),
                Track(track_id="music", kind="audio", role="music", order=2, clips=[music_clip]),
            ],
        },
    )
    spec = compile_video_spec(
        content,
        facts,
        composition_id=UUID(int=800),
        version_id=UUID(int=801),
        content_digest=_sha("s1-v1"),
    )
    return content, spec, facts, music_bytes


def test_program_template_vars_and_video_slots_compile_sanitize_and_audit():
    content, spec, facts, music_bytes = _build_s1_studio_comparison_fixture()
    _zod_validate(spec)

    demo, slots, files = build_template(content, spec, facts, source_digest=_sha("s1-v1"))
    _zod_validate(demo)

    # Zero private text leakage in demo VideoSpec
    shell_demo = next(c for t in demo["tracks"] for c in t["clips"] if c["clip_id"] == "shell_bg")
    assert "Secret private client brief" not in json.dumps(demo)
    assert "Rough Cut" not in json.dumps(demo)
    tvars_demo = shell_demo["object"]["template_vars"]
    assert set(tvars_demo.keys()) == {"left_badge", "right_badge", "prompt"}

    # Verify extracted slot metadata
    var_slots = {s["var_name"]: s for s in slots if s.get("var_name")}
    assert var_slots["left_badge"]["role_hint"] == "badge"
    assert var_slots["right_badge"]["role_hint"] == "badge"
    assert var_slots["prompt"]["role_hint"] == "prompt"
    assert tvars_demo["prompt"] == var_slots["prompt"]["code"]

    # Verify audio_carrier recorded BEFORE placeholder muting
    by_clip_slot = {s["clip_id"]: s for s in slots if s["slot_path"] == "source"}
    assert by_clip_slot["rough_video"]["audio_carrier"] is False
    assert by_clip_slot["final_video"]["audio_carrier"] is True

    # Verify ProgramObject video_slots share source_group with final_video
    vslot_by_name = {s["video_slot_name"]: s for s in slots if s.get("video_slot_name")}
    assert vslot_by_name["dock_preview"]["source_group"] == by_clip_slot["final_video"]["source_group"]
    assert vslot_by_name["workspace_loop"]["source_group"] != by_clip_slot["final_video"]["source_group"]

    # Audit passes cleanly with zero issues
    issues, credits = audit_template(demo, slots, files, facts)
    assert issues == [], issues
    assert len(credits) == 1

    # Tampering with template_vars triggers private_text audit block
    tampered = deepcopy(demo)
    t_shell = next(c for t in tampered["tracks"] for c in t["clips"] if c["clip_id"] == "shell_bg")
    t_shell["object"]["template_vars"]["prompt"] = "Leaked private copy"
    bad_issues, _ = audit_template(tampered, slots, files, facts)
    assert any(i["category"] == "private_text" for i in bad_issues)

    # build_template_composition sanitizes template_vars & video_slots cleanly
    music_key = "assets/" + _sha(music_bytes) + ".mp3"
    files[music_key] = music_bytes
    retained = {("music/hook-launch-22s.mp3", _sha(music_bytes)): music_key}
    tpl_comp, tpl_sources = build_template_composition(content, slots, files, facts, retained)
    assert "Secret private client brief" not in json.dumps(tpl_comp)
    assert CompositionContent.model_validate(tpl_comp)
    assert len(tpl_sources) >= 4

    # Page enrichment preserves sample_text (when public) and var_name
    enriched_slots = deepcopy(slots)
    pages = _enrich_slot_semantics_and_pages(
        content.model_dump(mode="json"),
        demo,
        enriched_slots,
        include_public_sample_copy=True,
    )
    assert pages
    prompt_entry = next(
        t for p in pages for t in p["text_slots"] if t.get("var_name") == "prompt"
    )
    assert prompt_entry["sample_text"] == "Secret private client brief"
    assert prompt_entry["role"] == "prompt"


def test_instantiate_helpers_bind_vars_preserve_audio_and_sync_duration_shorter_and_longer():
    content, spec, facts, music_bytes = _build_s1_studio_comparison_fixture()
    demo, slots, files = build_template(content, spec, facts)
    music_key = "assets/" + _sha(music_bytes) + ".mp3"
    files[music_key] = music_bytes
    retained = {("music/hook-launch-22s.mp3", _sha(music_bytes)): music_key}
    tpl_comp, tpl_sources = build_template_composition(content, slots, files, facts, retained)
    tsources_by_sid = {item["snapshot_id"]: item for item in tpl_sources}

    assert resolve_duration_sync_slot_id(slots, "final_video") == "final_video"
    with pytest.raises(ValueError, match="did not match"):
        resolve_duration_sync_slot_id(slots, "shell_bg")

    for target_s in (18.0, 48.0):
        hydrated = deepcopy(tpl_comp)
        user_rough = _fake_snapshot(501, "video", duration_s=target_s, has_audio=True)
        user_final = _fake_snapshot(502, "video", duration_s=target_s, has_audio=True)
        user_work = _fake_snapshot(503, "video", duration_s=12.0, has_audio=False)

        bindings = [
            {"slot": "rough_video", "source_id": str(user_rough.id)},
            {"slot": "final_video", "source_id": str(user_final.id)},
            {"slot": "shell_bg.workspace_loop", "source_id": str(user_work.id)},
            {"slot": "left_badge", "text": "粗剪"},
            {"slot": "right_badge", "text": "Rookie 精剪"},
            {"slot": "prompt", "text": "剪成电影感口播"},
        ]
        ops_by_code = resolve_slot_bindings(slots, bindings, propagate_shared=True)
        resolved = {
            (str(user_rough.id), None): user_rough,
            (str(user_final.id), None): user_final,
            (str(user_work.id), None): user_work,
        }
        _, filled_codes, _ = apply_template_slot_bindings(hydrated, slots, ops_by_code, resolved)
        assert len(filled_codes) == len(slots)

        sync_info = sync_template_duration(
            hydrated,
            slots,
            ops_by_code,
            resolved,
            tsources_by_sid,
            default_sync_slot="final_video",
        )
        assert sync_info is not None
        assert sync_info["hero_clip_id"] == "final_video"
        assert sync_info["new_hero_duration_seconds"] == pytest.approx(target_s)

        clips = {c["clip_id"]: c for t in hydrated["timeline"]["tracks"] for c in t["clips"]}
        # Audio carrier restored on final_video, rough_video stays muted
        assert clips["final_video"]["object"]["muted"] is False
        assert clips["rough_video"]["object"]["muted"] is True
        # ProgramObject template_vars swapped cleanly without touching JS source
        assert clips["shell_bg"]["object"]["template_vars"] == {
            "left_badge": "粗剪",
            "right_badge": "Rookie 精剪",
            "prompt": "剪成电影感口播",
        }
        # Shared source_group propagated user_final into ProgramObject video_slot dock_preview
        vslots = {v["name"]: v for v in clips["shell_bg"]["object"]["video_slots"]}
        assert vslots["dock_preview"]["source_id"] == str(user_final.id)
        assert vslots["workspace_loop"]["source_id"] == str(user_work.id)

        # Shell, rough_video, final_video, and looping bgm all stretched/shrunk cleanly to target_s
        expected_ticks = int(round(target_s * SECOND))
        for cid in ("shell_bg", "rough_video", "final_video", "bgm"):
            assert clips[cid]["range"]["end"] == expected_ticks

        # Exit fade keyframe shifted to stay anchored at the final second
        kfs = clips["shell_bg"]["animations"][0]["keyframes"]
        assert kfs[-1]["at"] == expected_ticks
        assert kfs[-2]["at"] == expected_ticks - SECOND


def test_duration_sync_preserves_intro_shifts_outro_and_respects_none():
    """S4-style wrapper: 0–2.5s raw-media intro + 2.5–30s hero film + 30–32s outro card."""
    hero_sid, hero_fact = _fact(201, "video", "private/hero.mp4", duration_s=27.5)
    intro_src = 'export function render(ctx) { return `<div>${ctx.vars.prompt}</div>`; }'
    outro_src = 'export function render(ctx) { return `<div>${ctx.vars.cta}</div>`; }'
    bg_src = 'export function render() { return "<div>bg</div>"; }'

    intro_clip = Clip(
        clip_id="raw_intro",
        scene_id="s1",
        range=TimeRange(start=0, end=int(2.5 * SECOND)),
        object=ProgramObject(
            kind="program",
            object_id="obj_intro",
            source=intro_src,
            sha256=_sha(intro_src),
            template_vars={"prompt": "Turn 8 photos into A24 cinema"},
            layout={"x": 0, "y": 0, "width": 1080, "height": 1920},
        ),
    )
    hero_clip = Clip(
        clip_id="final_video",
        scene_id="s2",
        range=TimeRange(start=int(2.5 * SECOND), end=30 * SECOND),
        source={
            "snapshot_id": hero_sid,
            "snapshot_digest": hero_fact["digest"],
            "source_range": {"start": 0, "end": int(27.5 * SECOND)},
        },
        object={
            "kind": "video",
            "object_id": "obj_hero",
            "layout": {"x": 40, "y": 240, "width": 1000, "height": 1440},
            "muted": False,
        },
    )
    outro_clip = Clip(
        clip_id="outro_card",
        scene_id="s3",
        range=TimeRange(start=30 * SECOND, end=32 * SECOND),
        object=ProgramObject(
            kind="program",
            object_id="obj_outro",
            source=outro_src,
            sha256=_sha(outro_src),
            template_vars={"cta": "Try Rookie"},
            layout={"x": 0, "y": 0, "width": 1080, "height": 1920},
        ),
    )
    bg_clip = Clip(
        clip_id="canvas_bg",
        scene_id="s1",
        range=TimeRange(start=0, end=32 * SECOND),
        object=ProgramObject(
            kind="program",
            object_id="obj_bg",
            source=bg_src,
            sha256=_sha(bg_src),
            layout={"x": 0, "y": 0, "width": 1080, "height": 1920},
        ),
    )
    facts = {hero_sid: hero_fact}
    content = CompositionContent(
        settings={"width": 1080, "height": 1920, "fps": {"num": 30}},
        sources=[{"snapshot_id": hero_sid, "snapshot_digest": hero_fact["digest"]}],
        scenes=[
            {"scene_id": "s1", "range": {"start": 0, "end": int(2.5 * SECOND)}},
            {"scene_id": "s2", "range": {"start": int(2.5 * SECOND), "end": 30 * SECOND}},
            {"scene_id": "s3", "range": {"start": 30 * SECOND, "end": 32 * SECOND}},
        ],
        timeline={
            "tracks": [
                Track(track_id="bg", kind="visual", role="main", order=0, clips=[bg_clip]),
                Track(track_id="fg", kind="visual", role="overlay", order=1, clips=[intro_clip, hero_clip, outro_clip]),
            ],
        },
    )
    spec = compile_video_spec(
        content, facts, composition_id=UUID(int=810), version_id=UUID(int=811), content_digest=_sha("s4-v1")
    )
    _, slots, files = build_template(content, spec, facts)
    tpl_comp, tpl_sources = build_template_composition(content, slots, files, facts, {})
    tsources_by_sid = {item["snapshot_id"]: item for item in tpl_sources}

    user_hero = _fake_snapshot(601, "video", duration_s=15.0, has_audio=True)
    bindings = [
        {"slot": "final_video", "source_id": str(user_hero.id)},
        {"slot": "prompt", "text": "把 8 张照片变成电影"},
        {"slot": "cta", "remove": True},
    ]
    ops_by_code = resolve_slot_bindings(slots, bindings)
    resolved = {(str(user_hero.id), None): user_hero}

    # First check sync_duration_to="none" keeps fixed 30s/32s timing
    fixed_copy = deepcopy(tpl_comp)
    apply_template_slot_bindings(fixed_copy, slots, ops_by_code, resolved)
    assert sync_template_duration(
        fixed_copy, slots, ops_by_code, resolved, tsources_by_sid,
        sync_duration_to="none", default_sync_slot="final_video",
    ) is None
    fixed_clips = {c["clip_id"]: c for t in fixed_copy["timeline"]["tracks"] for c in t["clips"]}
    assert fixed_clips["final_video"]["range"]["end"] == 30 * SECOND
    assert fixed_clips["outro_card"]["object"]["template_vars"]["cta"] == ""

    # Now check sync_duration_to="auto" resizes hero to 15s, keeps 2.5s intro intact, shifts outro cleanly
    synced = deepcopy(tpl_comp)
    apply_template_slot_bindings(synced, slots, ops_by_code, resolved)
    info = sync_template_duration(
        synced, slots, ops_by_code, resolved, tsources_by_sid, sync_duration_to="auto"
    )
    assert info is not None
    assert info["hero_clip_id"] == "final_video"
    s_clips = {c["clip_id"]: c for t in synced["timeline"]["tracks"] for c in t["clips"]}
    assert s_clips["raw_intro"]["range"] == {"start": 0, "end": int(2.5 * SECOND)}
    assert s_clips["final_video"]["range"] == {"start": int(2.5 * SECOND), "end": int(17.5 * SECOND)}
    assert s_clips["outro_card"]["range"] == {"start": int(17.5 * SECOND), "end": int(19.5 * SECOND)}
    assert s_clips["canvas_bg"]["range"] == {"start": 0, "end": int(19.5 * SECOND)}

    # Validate full CompositionContent + derive_scenes + VideoSpec + Zod parity
    synced["sources"] = [{"snapshot_id": str(user_hero.id), "snapshot_digest": user_hero.digest}]
    model = CompositionContent.model_validate(synced)
    derive_scenes(model)
    assert model.scenes[-1].range.end == int(19.5 * SECOND)
    compiled = compile_video_spec(
        model,
        {user_hero.id: {"kind": "video", "storage_key": "u/hero.mp4", "digest": user_hero.digest, "duration_ticks": user_hero.duration_ticks, "meta": user_hero.meta}},
        composition_id=UUID(int=812),
        version_id=UUID(int=813),
        content_digest=_sha("s4-inst"),
    )
    _zod_validate(compiled)


def test_tool_args_and_chat_context_expose_template_vars_and_duration_sync():
    from app.chat.editor import InstantiateTemplateArgs, TemplateSlotBinding
    from app.templates.service import template_context_for_chat
    from app.tools.video.programs import ProgramArgs

    prog_args = ProgramArgs(
        start_seconds=0.0,
        end_seconds=10.0,
        source="export function render(ctx) { return ctx.vars.prompt; }",
        template_vars={"prompt": "1 URL to launch film", "left_badge": "Rough"},
    )
    assert prog_args.template_vars == {"prompt": "1 URL to launch film", "left_badge": "Rough"}
    with pytest.raises(ValueError, match="Invalid template_vars key"):
        ProgramArgs(
            start_seconds=0.0,
            end_seconds=10.0,
            source="export function render() { return 'ok'; }",
            template_vars={"bad-key": "nope"},
        )

    inst_args = InstantiateTemplateArgs(
        name="My Showcase",
        sync_duration_to="final_video",
        slot_bindings=[
            TemplateSlotBinding(slot="prompt", text="把粗剪变电影"),
            TemplateSlotBinding(slot="rough_video", source_id=UUID(int=1), muted=True),
            TemplateSlotBinding(slot="final_video", source_id=UUID(int=2), muted=False),
        ],
    )
    assert inst_args.sync_duration_to == "final_video"
    assert inst_args.slot_bindings[2].muted is False

    content, spec, facts, _ = _build_s1_studio_comparison_fixture()
    demo, slots, _ = build_template(content, spec, facts)
    fake_template = SimpleNamespace(
        id=UUID(int=777),
        name="Studio Split",
        name_zh="三区工作台对比",
        aspect="9:16",
        duration_seconds=30.0,
        template_composition=content.model_dump(mode="json"),
        demo_video_spec=demo,
        blueprint={
            "slots": slots,
            "pages": [],
            "attributions": [],
            "duration_sync_slot": "final_video",
            "edit_timing": {"timebase": SECOND // 30 * 30, "scenes": [], "tracks": []},
        },
    )
    ctx = template_context_for_chat(fake_template)
    assert ctx["duration_sync_slot"] == "final_video"
    assert ctx["text_slot_count"] == 3
    var_names = {s["var_name"] for s in ctx["slots"] if s.get("var_name")}
    assert var_names == {"left_badge", "right_badge", "prompt"}
    carrier_by_clip = {s["clip_id"]: s.get("audio_carrier") for s in ctx["slots"] if s.get("audio_carrier") is not None}
    assert carrier_by_clip["rough_video"] is False
    assert carrier_by_clip["final_video"] is True


def test_clip_summary_and_template_summary_expose_template_vars_and_owner_host_links():
    from app.chat.editor import _clip_facts
    from app.templates.routes import _summary_of

    content, spec, facts, _ = _build_s1_studio_comparison_fixture()
    shell_track = content.timeline.tracks[0]
    shell_clip = shell_track.clips[0]
    summary = _clip_facts(shell_track, shell_clip, content)
    assert summary["template_vars"] == {
        "left_badge": "Rough Cut",
        "right_badge": "Edited by Rookie",
        "prompt": "Secret private client brief",
    }

    demo, slots, _ = build_template(content, spec, facts)
    enriched_slots = deepcopy(slots)
    _enrich_slot_semantics_and_pages(
        content.model_dump(mode="json"), demo, enriched_slots, include_public_sample_copy=True
    )
    owner_id = UUID(int=10)
    other_id = UUID(int=20)
    row = SimpleNamespace(
        id=UUID(int=778),
        slug="tpl-s1-test",
        owner_id=owner_id,
        source_composition_id=UUID(int=800),
        source_composition_version_id=UUID(int=801),
        name="Studio Split",
        name_zh="三区工作台",
        description="Test template",
        category=None,
        aspect="9:16",
        duration_seconds=30.0,
        poster_url=None,
        preview_video_url=None,
        visibility="public",
        use_count=3,
        blueprint={
            "slots": enriched_slots,
            "pages": [],
            "duration_sync_slot": "final_video",
        },
        created_at=None,
        updated_at=None,
    )
    proj_id, conv_id = UUID(int=901), UUID(int=902)
    owned_summary = _summary_of(row, owner_id, (proj_id, conv_id))
    assert owned_summary.owned is True
    assert owned_summary.source_project_id == proj_id
    assert owned_summary.source_conversation_id == conv_id
    assert owned_summary.source_composition_id == UUID(int=800)
    assert owned_summary.include_public_sample_copy is True
    assert owned_summary.slot_count == len(enriched_slots)
    assert set(owned_summary.video_slots) == {"rough_video", "final_video"}

    # Non-owner must never receive private host project/composition links
    public_summary = _summary_of(row, other_id, (proj_id, conv_id))
    assert public_summary.owned is False
    assert public_summary.source_project_id is None
    assert public_summary.source_conversation_id is None
    assert public_summary.source_composition_id is None


@pytest.mark.asyncio
async def test_create_template_overwrite_preserves_duration_sync_visibility_and_sample_copy(monkeypatch):
    from app.templates import service as tpl_service

    content, spec, facts, music_bytes = _build_s1_studio_comparison_fixture()
    owner_id = UUID(int=10)
    comp_id = UUID(int=800)
    ver_id = UUID(int=801)
    content_digest = _sha("s1-v1")

    fake_comp = SimpleNamespace(id=comp_id, name="Studio Split", owner_id=owner_id)
    fake_ver = SimpleNamespace(
        id=ver_id,
        composition_id=comp_id,
        content_digest=content_digest,
        schema_version=content.schema_version,
        creative_state=None,
        settings=content.settings.model_dump(mode="json"),
        timeline=content.timeline.model_dump(mode="json"),
        scenes=[s.model_dump(mode="json") for s in content.scenes],
        sources=[s.model_dump(mode="json") for s in content.sources],
    )
    existing_row = SimpleNamespace(
        id=UUID(int=779),
        slug="tpl-s1-studio-split",
        owner_id=owner_id,
        source_composition_id=comp_id,
        source_composition_version_id=ver_id,
        name="Studio Split",
        name_zh="三区工作台",
        description="Original",
        category=None,
        aspect="9:16",
        duration_seconds=30.0,
        poster_url="https://example.com/poster.webp",
        preview_video_url="https://example.com/preview.mp4",
        visibility="public",
        blueprint={
            "duration_sync_slot": "final_video",
            "slots": [{"code": "[01]", "kind": "text", "sample_text": "Rough Cut"}],
        },
        demo_video_spec={},
        template_composition={},
        content_hash="",
    )

    class _FakeDB:
        def __init__(self):
            self.committed = False
        async def scalar(self, _stmt):
            return existing_row
        async def get(self, _model, ident):
            return existing_row if ident == existing_row.id else None
        async def commit(self):
            self.committed = True
        async def refresh(self, _obj):
            return None

    async def _fake_get_ver(_db, *, owner_id, version_id):
        return fake_comp, fake_ver

    async def _fake_owned_facts(_db, _owner, _ver):
        return deepcopy(facts)

    async def _fake_fixed(_db, _owner, _comp, _ver, _facts):
        return content, deepcopy(spec)

    async def _fake_cat(_db, _fact):
        return None

    async def _fake_storage_read(_key):
        return music_bytes

    async def _fake_storage_save(_key, _data, content_type=None):
        return None

    monkeypatch.setattr(tpl_service, "get_video_version", _fake_get_ver)
    monkeypatch.setattr(tpl_service, "_owned_facts", _fake_owned_facts)
    monkeypatch.setattr(tpl_service, "_fixed_template_input", _fake_fixed)
    monkeypatch.setattr(tpl_service, "_catalog_evidence", _fake_cat)
    monkeypatch.setattr(tpl_service.storage, "save", _fake_storage_save)
    monkeypatch.setattr("app.skills.templatize.storage.read", _fake_storage_read)

    # 1. Overwrite by slug WITHOUT passing visibility / duration_sync_slot / include_public_sample_copy
    db = _FakeDB()
    updated = await tpl_service.create_template_from_version(
        db,
        owner_id=owner_id,
        composition_version_id=ver_id,
        slug="tpl-s1-studio-split",
    )
    assert db.committed is True
    assert updated.visibility == "public"
    assert updated.blueprint["duration_sync_slot"] == "final_video"
    assert any(s.get("sample_text") for s in updated.blueprint["slots"])
    assert updated.poster_url == "https://example.com/poster.webp"

    # 2. Explicit empty string clears duration_sync_slot and explicit visibility="private" downgrades
    updated2 = await tpl_service.create_template_from_version(
        db,
        owner_id=owner_id,
        composition_version_id=ver_id,
        template_id=existing_row.id,
        visibility="private",
        duration_sync_slot="",
    )
    assert updated2.visibility == "private"
    assert "duration_sync_slot" not in updated2.blueprint


