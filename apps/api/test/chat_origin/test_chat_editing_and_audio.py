"""Chat-origin tests for composition styles, native text and captions, audio edits and atomic SFX placement."""

from __future__ import annotations
from test.support.chat_http import bare_reply
import pytest

pytestmark = pytest.mark.chat_origin

import json


import subprocess


from pathlib import Path


from types import SimpleNamespace


from uuid import UUID, uuid4


import pytest


from app.chat.editor import ConfigureTimelineArgs, edit_clip




from app.editing.revisions import composition_style_ops


from app.editing.schemas import (
    AudioObject,
    Clip,
    ClipSource,
    CompositionContent,
    LayoutBox,
    ImageObject,
    SourceBinding,
    SourceCaptionDerivation,
    TextObject,
    TextShadow,
    TextStroke,
    TextStyle,
    TimeRange,
    Timeline,
    Track,
    Transition,
    VersionSettings,
    speech_text_digest,
)


from app.editing.store import (
    apply_composition_edits,
    content_digest_of,
    content_of,
    get_video_version,
    snapshot_facts,
)


from app.editing.styles import (
    STYLE_PRESETS,
    CompositionStyle,
    contrast_ratio,
    resolve_style_tokens,
)


from app.editing.video_spec import compile_video_spec


from app.models.tables import Conversation, Message, Project, SkillVersion, SourceSnapshot




from test.support.db_helpers import _project, _user


REPO_ROOT = Path(__file__).resolve().parents[4]


BOX = LayoutBox(x=0, y=0, width=1920, height=1080)


def _node_eval_ts(code: str, payload: dict) -> dict:
    proc = subprocess.run(
        ["node", "--import", "tsx", "--input-type=module", "-e", code],
        input=json.dumps(payload),
        text=True,
        capture_output=True,
        cwd=str(REPO_ROOT / "packages" / "video-spec"),
        check=True,
    )
    return json.loads(proc.stdout)


@pytest.mark.asyncio
async def test_configure_timeline_atomic_commit_caption_and_audio_laws(database):
    owner = await _user(database)
    project_id = await _project(database, owner, title="Style Switch Test")
    audio_id = uuid4()
    audio_digest = "a" * 64

    async with database() as db:
        audio_snap = SourceSnapshot(
            id=audio_id,
            owner_id=owner,
            origin_project_id=project_id,
            kind="audio",
            digest=audio_digest,
            storage_key="narration.wav",
            duration_ticks=540000,
        )
        chat = Conversation(user_id=owner, project_id=project_id)
        image = SourceSnapshot(
            id=uuid4(), owner_id=owner, origin_project_id=project_id, kind="image",
            digest="b" * 64, storage_key="artwork.png",
        )
        db.add_all([audio_snap, image, chat])
        await db.flush()
        opening = Message(conversation_id=chat.id, role="user", content="Switch style", turn_state="in_flight")
        db.add(opening)
        await db.flush()

        derived_cap = Clip(
            clip_id="clp_cap_derived",
            range=TimeRange(start=0, end=180000),
            object=TextObject(
                kind="text",
                object_id="obj_cap_derived",
                text="Derived caption follows style",
                layout=LayoutBox(x=240, y=920, width=1440, height=100),
                style=TextStyle(font_size=42, color="#FFFFFF", background=None, weight=600, align="center"),
                caption=SourceCaptionDerivation(
                    snapshot_id=audio_id,
                    snapshot_digest=audio_digest,
                    sentence_id="s1",
                    source_range=TimeRange(start=0, end=180000),
                    source_text_digest=speech_text_digest("Derived caption follows style"),
                    state="derived",
                ),
            ),
        )
        independent_cap = Clip(
            clip_id="clp_cap_independent",
            range=TimeRange(start=180000, end=360000),
            object=TextObject(
                kind="text",
                object_id="obj_cap_independent",
                text="User-edited independent caption",
                layout=LayoutBox(x=240, y=920, width=1440, height=100),
                style=TextStyle(
                    font_size=44,
                    color="#FF9900",
                    background="#222222",
                    weight=800,
                    align="center",
                ),
                strokes=[TextStroke(color="#000000", width=2.0)],
                shadows=[TextShadow(color="#000000", offset=(1.0, 1.0), blur=2.0)],
                caption=SourceCaptionDerivation(
                    snapshot_id=audio_id,
                    snapshot_digest=audio_digest,
                    sentence_id="s2",
                    source_range=TimeRange(start=180000, end=360000),
                    source_text_digest=speech_text_digest("Original ASR text before user edit"),
                    state="independent",
                ),
            ),
        )
        plain_text = Clip(
            clip_id="clp_plain_title",
            range=TimeRange(start=0, end=180000),
            object=TextObject(
                kind="text",
                object_id="obj_plain_title",
                text="Manual title stays untouched",
                layout=LayoutBox(x=100, y=80, width=600, height=80),
                style=TextStyle(font_size=36, color="#123456", background=None, weight=700, align="left"),
                caption=None,
            ),
        )
        audio_clip = Clip(
            clip_id="clp_vo",
            range=TimeRange(start=0, end=540000),
            source=ClipSource(
                snapshot_id=audio_id,
                snapshot_digest=audio_digest,
                source_range=TimeRange(start=0, end=540000),
            ),
            object=AudioObject(kind="audio", object_id="obj_vo", gain_db=-2.5),
        )

        initial = CompositionContent(
            settings=VersionSettings(width=1920, height=1080, background="#000000"),
            sources=[
                SourceBinding(snapshot_id=audio_id, snapshot_digest=audio_digest),
                SourceBinding(snapshot_id=image.id, snapshot_digest=image.digest),
            ],
            timeline=Timeline(
                tracks=[
                    Track(
                        track_id="trk_main",
                        kind="visual",
                        role="main",
                        order=0,
                        clips=[
                            Clip(
                                clip_id="clp_1",
                                range=TimeRange(start=0, end=270000),
                                source=ClipSource(snapshot_id=image.id, snapshot_digest=image.digest),
                                object=ImageObject(kind="image", object_id="obj_1", layout=BOX),
                            ),
                            Clip(
                                clip_id="clp_2",
                                range=TimeRange(start=270000, end=540000),
                                source=ClipSource(snapshot_id=image.id, snapshot_digest=image.digest),
                                object=ImageObject(kind="image", object_id="obj_2", layout=BOX),
                            ),
                        ],
                    ),
                    Track(
                        track_id="trk_title_plain",
                        kind="visual",
                        role="title",
                        order=2,
                        clips=[plain_text],
                    ),
                    Track(
                        track_id="trk_caption",
                        kind="visual",
                        role="caption",
                        order=3,
                        clips=[derived_cap, independent_cap],
                    ),
                    Track(
                        track_id="trk_audio",
                        kind="audio",
                        role="dialogue",
                        order=0,
                        clips=[audio_clip],
                    ),
                ],
                transitions=[
                    Transition(
                        transition_id="trn_1",
                        from_clip_id="clp_1",
                        to_clip_id="clp_2",
                        kind="crossfade",
                        duration=36000,
                    )
                ],
            ),
        )
        comp, v1, _ = await apply_composition_edits(
            db, owner_id=owner, origin_project_id=project_id, content=initial
        )
        project = await db.get(Project, project_id)
        base_ref = {
            "composition_id": str(comp.id),
            "composition_version_id": str(v1.id),
            "content_digest": v1.content_digest,
        }

        res_vox = await edit_clip(
            db,
            name="configure_timeline",
            project=project,
            opening_id=opening.id,
            conversation_id=chat.id,
            call_id="call_vox",
            base=base_ref,
            args=ConfigureTimelineArgs(style_preset="vox_editorial"),
        )
        assert res_vox["style_summary"]["captions_updated"] == 1
        assert res_vox["style_summary"]["independent_captions_preserved"] == 1
        assert res_vox["style_summary"]["transitions_updated"] == 0

        _, v2 = await get_video_version(db, owner_id=owner, version_id=UUID(res_vox["version_id"]))
        c2 = content_of(v2)
        assert c2.settings.style == CompositionStyle(preset_id="vox_editorial")
        assert c2.settings.background == "#F7F0E6"
        clips_v2 = {clip.clip_id: clip for track in c2.timeline.tracks for clip in track.clips}
        for clip in initial.timeline.tracks[0].clips:
            assert clips_v2[clip.clip_id].object == clip.object
        # Derived caption got Vox compact dark pill; independent caption & plain text untouched!
        assert clips_v2["clp_cap_derived"].object.style.background == "#FEF08A"
        assert clips_v2["clp_cap_derived"].object.style.color == "#141413"
        assert clips_v2["clp_cap_derived"].object.style.font_size == 42
        assert clips_v2["clp_cap_independent"].object.model_dump(mode="json") == independent_cap.object.model_dump(mode="json")
        assert clips_v2["clp_plain_title"].object.model_dump(mode="json") == plain_text.object.model_dump(mode="json")
        # Audio track byte-identical; transition preserved when update_transitions=False
        assert clips_v2["clp_vo"].model_dump(mode="json") == audio_clip.model_dump(mode="json")
        assert c2.timeline.transitions[0].kind == "crossfade"

        # 2. Switch to kinetic_anime with update_transitions=True & verify background=None on derived caption
        base_ref_v2 = {
            "composition_id": str(comp.id),
            "composition_version_id": str(v2.id),
            "content_digest": v2.content_digest,
        }
        res_kin = await edit_clip(
            db,
            name="configure_timeline",
            project=project,
            opening_id=opening.id,
            conversation_id=chat.id,
            call_id="call_kin",
            base=base_ref_v2,
            args=ConfigureTimelineArgs(style_preset="kinetic_anime", update_transitions=True),
        )
        _, v3 = await get_video_version(db, owner_id=owner, version_id=UUID(res_kin["version_id"]))
        c3 = content_of(v3)
        clips_v3 = {c.clip_id: c for t in c3.timeline.tracks for c in t.clips}
        assert c3.settings.background == "#111220"
        assert clips_v3["clp_cap_derived"].object.style.background is None
        assert clips_v3["clp_cap_derived"].object.strokes[0].opacity == 0.92
        assert clips_v3["clp_cap_derived"].object.shadows[0].opacity == 0.35
        assert clips_v3["clp_cap_derived"].object.style.weight == 700
        assert clips_v3["clp_cap_independent"].object.model_dump(mode="json") == independent_cap.object.model_dump(mode="json")
        assert clips_v3["clp_vo"].model_dump(mode="json") == audio_clip.model_dump(mode="json")
        assert c3.timeline.transitions[0].kind == "whip_pan"

        local_ops, _ = composition_style_ops(initial, preset_id="swiss_paper")
        c_with_local = apply_ops(initial, local_ops, {image.id: image.digest, audio_id: audio_digest})
        local_clips = {c.clip_id: c for t in c_with_local.timeline.tracks for c in t.clips}
        assert local_clips["clp_1"].object == initial.timeline.tracks[0].clips[0].object
        assert c_with_local.settings.style == CompositionStyle(preset_id="swiss_paper")
        assert local_clips["clp_cap_derived"].object.style.background is None
        assert local_clips["clp_cap_derived"].object.style.color == "#18181B"


# --- Symmetric insert_text & edit_text contracts ---

import json


import subprocess


from pathlib import Path


from types import SimpleNamespace


from uuid import UUID, uuid4


import pytest


from app.chat.editor import (
    ClipArgs,
    EditTextArgs,
    InsertTextArgs,
    InspectTimelineArgs,
    edit_clip,
)


from app.chat.prompts import assemble_video_round


from app.editing.alignment import NarrationPayload, NarrationSentence, NarrationWord




from app.editing.revisions import RevisionInputError, edit_text_ops


from app.editing.schemas import (
    Animation,
    AudioObject,
    Clip,
    ClipSource,
    CompositionContent,
    Easing,
    Keyframe,
    LayoutBox,
    Scene,
    SourceBinding,
    SourceCaptionDerivation,
    SpeechObject,
    TextObject,
    TextShadow,
    TextStroke,
    TextStyle,
    TimeRange,
    Timeline,
    Track,
    Transform,
    VersionSettings,
    speech_text_digest,
)


from app.editing.store import (
    apply_composition_edits,
    content_digest_of,
    content_of,
    get_video_version,
)


from app.editing.styles import STYLE_PRESETS, CompositionStyle


from app.editing.text_presets import TEXT_STYLE_PRESETS


from app.editing.video_spec import compile_video_spec


from app.models.tables import (
    Conversation,
    Message,
    NarrationAlignment,
    Project,
    SourceSnapshot,
)


from app.tools.project_context import load_project_context


from test.support.db_helpers import _project, _user


REPO_ROOT = Path(__file__).resolve().parents[4]


def _node_eval_ts(code: str, payload: dict) -> dict:
    proc = subprocess.run(
        ["node", "--import", "tsx", "--input-type=module", "-e", code],
        input=json.dumps(payload),
        text=True,
        capture_output=True,
        cwd=str(REPO_ROOT / "packages" / "video-spec"),
        check=True,
    )
    return json.loads(proc.stdout)


@pytest.mark.asyncio
async def test_insert_text_direct_and_from_audio_clip_modes(database):
    owner = await _user(database)
    project_id = await _project(database, owner, title="Insert Text Symmetry Test")
    vo_id = uuid4()
    vo_digest = "1" * 64
    unaligned_id = uuid4()
    unaligned_digest = "2" * 64
    alignment_id = uuid4()
    from app.tools.video.alignment_store import _digests

    payload = NarrationPayload(
        source_timebase=90000,
        duration_ticks=270000,
        sentences=[
            NarrationSentence(
                sentence_id="s1",
                text="Ship faster every week",
                text_start=0,
                text_end=22,
                start_tick=0,
                end_tick=135000,
                match=1.0,
                status="aligned",
                words=[
                    NarrationWord(word_id="w1", text="Ship", text_start=0, text_end=4, start_tick=0, end_tick=27000, timing="anchored"),
                    NarrationWord(word_id="w2", text="faster", text_start=5, text_end=11, start_tick=27000, end_tick=63000, timing="anchored"),
                    NarrationWord(word_id="w3", text="every", text_start=12, text_end=17, start_tick=63000, end_tick=99000, timing="anchored"),
                    NarrationWord(word_id="w4", text="week", text_start=18, text_end=22, start_tick=99000, end_tick=135000, timing="anchored"),
                ],
            ),
            NarrationSentence(
                sentence_id="s2",
                text="一行指令搞定全片",
                text_start=23,
                text_end=31,
                start_tick=135000,
                end_tick=270000,
                match=1.0,
                status="aligned",
                words=[
                    NarrationWord(word_id="w5", text="一行", text_start=23, text_end=25, start_tick=135000, end_tick=168000, timing="anchored"),
                    NarrationWord(word_id="w6", text="指令", text_start=25, text_end=27, start_tick=168000, end_tick=201000, timing="anchored"),
                    NarrationWord(word_id="w7", text="搞定", text_start=27, text_end=29, start_tick=201000, end_tick=234000, timing="anchored"),
                    NarrationWord(word_id="w8", text="全片", text_start=29, text_end=31, start_tick=234000, end_tick=270000, timing="anchored"),
                ],
            ),
        ],
    )

    async with database() as db:
        vo_snap = SourceSnapshot(
            id=vo_id, owner_id=owner, origin_project_id=project_id, kind="audio",
            digest=vo_digest, storage_key="vo.wav", duration_ticks=270000,
        )
        unaligned_snap = SourceSnapshot(
            id=unaligned_id, owner_id=owner, origin_project_id=project_id, kind="audio",
            digest=unaligned_digest, storage_key="bgm.wav", duration_ticks=270000,
        )
        alignment_row = NarrationAlignment(
            id=alignment_id,
            owner_id=owner,
            audio_snapshot_id=vo_id,
            text="Ship faster every week\n一行指令搞定全片",
            text_digest=speech_text_digest("Ship faster every week\n一行指令搞定全片"),
            audio_digest=vo_digest,
            algorithm="faster-whisper-script-v1",
            normalization_version="v1",
            provider="faster-whisper",
            model="large-v3",
            source_timebase=90000,
            payload=payload.model_dump(mode="json"),
            status="READY",
        )
        alignment_row.timing_digest, alignment_row.content_digest = _digests(alignment_row, payload)
        chat = Conversation(user_id=owner, project_id=project_id)
        db.add_all([vo_snap, unaligned_snap, chat])
        await db.flush()
        db.add(alignment_row)
        await db.flush()
        opening = Message(conversation_id=chat.id, role="user", content="Add captions and titles", turn_state="in_flight")
        db.add(opening)
        await db.flush()

        initial = CompositionContent(
            settings=VersionSettings(
                width=1920, height=1080, background="#0A0F16",
                style=CompositionStyle(preset_id="institutional_dark"),
            ),
            sources=[
                SourceBinding(snapshot_id=vo_id, snapshot_digest=vo_digest),
                SourceBinding(snapshot_id=unaligned_id, snapshot_digest=unaligned_digest),
            ],
            scenes=[Scene(scene_id="scn_1", range=TimeRange(start=0, end=270000), intent="intro")],
            timeline=Timeline(
                tracks=[
                    Track(
                        track_id="trk_vo", kind="audio", role="dialogue", order=0,
                        clips=[
                            Clip(
                                clip_id="clp_vo",
                                range=TimeRange(start=0, end=270000),
                                scene_id="scn_1",
                                source=ClipSource(
                                    snapshot_id=vo_id,
                                    snapshot_digest=vo_digest,
                                    source_range=TimeRange(start=0, end=270000),
                                ),
                                object=AudioObject(kind="audio", object_id="obj_vo", gain_db=0.0),
                            )
                        ],
                    ),
                    Track(
                        track_id="trk_bgm", kind="audio", role="music", order=1,
                        clips=[
                            Clip(
                                clip_id="clp_bgm",
                                range=TimeRange(start=0, end=270000),
                                scene_id="scn_1",
                                source=ClipSource(
                                    snapshot_id=unaligned_id,
                                    snapshot_digest=unaligned_digest,
                                    source_range=TimeRange(start=0, end=270000),
                                ),
                                object=AudioObject(kind="audio", object_id="obj_bgm", gain_db=-24.0),
                            )
                        ],
                    ),
                ]
            ),
        )
        comp, v1, _ = await apply_composition_edits(
            db, owner_id=owner, origin_project_id=project_id, content=initial
        )
        project = await db.get(Project, project_id)

        def _ref(ver):
            return {
                "composition_id": str(comp.id),
                "composition_version_id": str(ver.id),
                "content_digest": ver.content_digest,
            }

        # 1. Direct insert_text: explicit bottom-left placement is independent of the per-line strips
        res1 = await edit_clip(
            db, name="insert_text", project=project, opening_id=opening.id,
            conversation_id=chat.id, call_id="ins_tag", base=_ref(v1),
            args=InsertTextArgs(
                text="Chapter 01 · Launch",
                start_seconds=0.0, end_seconds=2.5,
                role="title", preset_id="label_strip", position="bottom_left",
            ),
        )
        assert res1["text_summary"]["position"] == "bottom_left"
        _, v2 = await get_video_version(db, owner_id=owner, version_id=UUID(res1["version_id"]))
        c2 = content_of(v2)
        tag_clip = next(c for t in c2.timeline.tracks for c in t.clips if c.clip_id == res1["text_summary"]["clip_ids"][0])
        assert tag_clip.object.style.align == "left"
        assert tag_clip.object.style.text_transform == "none"
        assert tag_clip.object.style.border is None
        assert tag_clip.object.style.background == "#18181B"
        assert tag_clip.object.style.background_mode == "line"
        assert tag_clip.object.layout.x < 200 and tag_clip.object.layout.y > 800

        # 2. Direct insert_text: bilingual caption placed on caption track above title track
        res2 = await edit_clip(
            db, name="insert_text", project=project, opening_id=opening.id,
            conversation_id=chat.id, call_id="ins_bi", base=_ref(v2),
            args=InsertTextArgs(
                text="让每一帧都干净\nMake every frame clean",
                start_seconds=0.0, end_seconds=1.5,
                role="caption", preset_id="glass",
            ),
        )
        _, v3 = await get_video_version(db, owner_id=owner, version_id=UUID(res2["version_id"]))
        c3 = content_of(v3)
        visual_orders = {t.role: t.order for t in c3.timeline.tracks if t.kind == "visual"}
        assert visual_orders["caption"] > visual_orders["title"]

        # 3. Overlapping direct caption creates a second non-overlapping caption track
        res3 = await edit_clip(
            db, name="insert_text", project=project, opening_id=opening.id,
            conversation_id=chat.id, call_id="ins_k", base=_ref(v3),
            args=InsertTextArgs(
                text="Fast bold hook",
                start_seconds=0.5, end_seconds=2.0,
                role="caption", position="top", color="#F0F0F0", weight=800, strokes=[], karaoke=True,
            ),
        )
        assert res3["text_summary"]["karaoke_active"] is True
        assert res3["text_summary"]["track_id"] != res2["text_summary"]["track_id"]
        _, v4 = await get_video_version(db, owner_id=owner, version_id=UUID(res3["version_id"]))

        # 4. from_audio_clip_id with READY NarrationAlignment + karaoke uses measured word timings!
        res4 = await edit_clip(
            db, name="insert_text", project=project, opening_id=opening.id,
            conversation_id=chat.id, call_id="ins_aligned", base=_ref(v4),
            args=InsertTextArgs(
                from_audio_clip_id="clp_vo", preset_id="outline", karaoke=True,
                box={"x": "10%", "y": "75%", "width": "80%", "height": "120px"},
            ),
        )
        assert res4["text_summary"]["mode"] == "from_audio_clip"
        assert res4["text_summary"]["clips_inserted"] == 2
        assert res4["text_summary"]["karaoke_clips"] == 2
        _, v5 = await get_video_version(db, owner_id=owner, version_id=UUID(res4["version_id"]))
        c5 = content_of(v5)
        aligned_clips = [
            c for t in c5.timeline.tracks for c in t.clips
            if c.clip_id in set(res4["text_summary"]["clip_ids"])
        ]
        assert len(aligned_clips) == 2
        assert all(c.object.layout == LayoutBox(x=192, y=810, width=1536, height=120) for c in aligned_clips)
        assert all(c.object.caption is not None and c.object.caption.state == "derived" for c in aligned_clips)
        # First sentence (English, 4 words) has exact measured word timings: word 2 starts at 27000 ticks (0.3s = frame 9)
        en_cap = next(c for c in aligned_clips if "Ship" in c.object.text)
        word2_color = [a for a in en_cap.animations if a.property == "text.color"][1]
        assert word2_color.keyframes[1].at == 27000
        assert word2_color.keyframes[1].value == "#7CCAB8"
        assert en_cap.object.strokes[0].model_dump() == TEXT_STYLE_PRESETS["outline"]["strokes"][0]
        assert en_cap.object.shadows[0].model_dump(mode="json") == TEXT_STYLE_PRESETS["outline"]["shadows"][0]
        # Second sentence (Chinese, 4 measured 2-char words) uses grapheme span matching
        zh_cap = next(c for c in aligned_clips if "一行" in c.object.text)
        zh_colors = [a for a in zh_cap.animations if a.property == "text.color"]
        assert len(zh_colors) == 4
        assert all(a.text_part and a.text_part.kind == "grapheme" for a in zh_colors)

        # Validate compiled video-spec against Zod schema
        spec_v5 = compile_video_spec(
            c5,
            {
                vo_id: {"kind": "audio", "digest": vo_digest, "storage_key": "vo.wav", "duration_ticks": 270000},
                unaligned_id: {"kind": "audio", "digest": unaligned_digest, "storage_key": "bgm.wav", "duration_ticks": 270000},
            },
            composition_id=comp.id,
            version_id=v5.id,
            content_digest=v5.content_digest,
        )
        parsed_ok = _node_eval_ts(
            """
import { readFileSync } from "node:fs";
import { videoSpecSchema } from "./src/schema.ts";
const { spec } = JSON.parse(readFileSync(0, "utf8"));
const parsed = videoSpecSchema.parse(spec);
process.stdout.write(JSON.stringify({ tracks: parsed.tracks.length }));
""",
            {"spec": spec_v5},
        )
        assert parsed_ok["tracks"] >= 4

        # 5. from_audio_clip_id on unaligned BGM fails closed with actionable error
        with pytest.raises(ValueError, match="align_recording"):
            await edit_clip(
                db, name="insert_text", project=project, opening_id=opening.id,
                conversation_id=chat.id, call_id="ins_unaligned", base=_ref(v5),
                args=InsertTextArgs(from_audio_clip_id="clp_bgm"),
            )

        # Switching karaoke off and on must recover both word axes, including pauses.
        previous = v5
        for enabled in (False, True):
            result = await edit_clip(
                db, name="edit_text", project=project, opening_id=opening.id,
                conversation_id=chat.id, call_id=f"toggle_{enabled}", base=_ref(previous),
                args=EditTextArgs(scope="all_derived_captions", karaoke=enabled),
            )
            _, previous = await get_video_version(db, owner_id=owner, version_id=UUID(result["version_id"]))
            clips = {c.clip_id: c for t in content_of(previous).timeline.tracks for c in t.clips}
            for original in aligned_clips:
                updated = clips[original.clip_id]
                assert updated.object == original.object
                assert updated.animations == (original.animations if enabled else [])


@pytest.mark.asyncio
async def test_edit_text_content_position_clear_background_protection_and_observability(database, monkeypatch):
    owner = await _user(database)
    project_id = await _project(database, owner, title="Edit Text & Observability Test")
    audio_id = uuid4()
    audio_digest = "e" * 64

    async with database() as db:
        audio_snap = SourceSnapshot(
            id=audio_id, owner_id=owner, origin_project_id=project_id, kind="audio",
            digest=audio_digest, storage_key="voice.wav", duration_ticks=540000,
        )
        chat = Conversation(user_id=owner, project_id=project_id)
        db.add_all([audio_snap, chat])
        await db.flush()
        opening = Message(conversation_id=chat.id, role="user", content="Edit captions", turn_state="in_flight")
        db.add(opening)
        await db.flush()

        derived_en = Clip(
            clip_id="clp_cap_en",
            range=TimeRange(start=0, end=180000),
            object=TextObject(
                kind="text",
                object_id="obj_cap_en",
                text="Ship faster every single week",
                layout=LayoutBox(x=160, y=880, width=1600, height=130),
                style=TextStyle(font_size=46, color="#FFFFFF", background=None, weight=700, align="center"),
                transform=Transform(x=40.0, y=-20.0),
                caption=SourceCaptionDerivation(
                    snapshot_id=audio_id,
                    snapshot_digest=audio_digest,
                    sentence_id="s1",
                    source_range=TimeRange(start=0, end=180000),
                    source_text_digest=speech_text_digest("Ship faster every single week"),
                    state="derived",
                ),
            ),
        )
        derived_zh = Clip(
            clip_id="clp_cap_zh",
            range=TimeRange(start=180000, end=360000),
            object=TextObject(
                kind="text",
                object_id="obj_cap_zh",
                text="一行指令搞定全片剪辑",
                layout=LayoutBox(x=160, y=880, width=1600, height=130),
                style=TextStyle(font_size=46, color="#FFFFFF", background=None, weight=700, align="center"),
                caption=SourceCaptionDerivation(
                    snapshot_id=audio_id,
                    snapshot_digest=audio_digest,
                    sentence_id="s2",
                    source_range=TimeRange(start=180000, end=360000),
                    source_text_digest=speech_text_digest("一行指令搞定全片剪辑"),
                    state="derived",
                ),
            ),
        )
        independent_cap = Clip(
            clip_id="clp_cap_ind",
            range=TimeRange(start=360000, end=540000),
            object=TextObject(
                kind="text",
                object_id="obj_cap_ind",
                text="User hand-edited caption",
                layout=LayoutBox(x=160, y=880, width=1600, height=130),
                style=TextStyle(font_size=44, color="#FF9900", background="#222222", weight=800, align="center"),
                caption=SourceCaptionDerivation(
                    snapshot_id=audio_id,
                    snapshot_digest=audio_digest,
                    sentence_id="s3",
                    source_range=TimeRange(start=360000, end=540000),
                    source_text_digest=speech_text_digest("Original"),
                    state="independent",
                ),
            ),
        )
        plain_title = Clip(
            clip_id="clp_title",
            range=TimeRange(start=0, end=180000),
            object=TextObject(
                kind="text",
                object_id="obj_title",
                text="Opening Title",
                layout=LayoutBox(x=160, y=120, width=1600, height=140),
                style=TextStyle(font_size=56, color="#FFFFFF", background=None, weight=700, align="center"),
                caption=None,
            ),
        )
        audio_clip = Clip(
            clip_id="clp_vo",
            range=TimeRange(start=0, end=540000),
            source=ClipSource(
                snapshot_id=audio_id,
                snapshot_digest=audio_digest,
                source_range=TimeRange(start=0, end=540000),
            ),
            object=AudioObject(kind="audio", object_id="obj_vo", gain_db=-1.5),
            animations=[
                Animation(
                    animation_id="anm_vo_fade",
                    target_object_id="obj_vo",
                    property="audio.gain",
                    keyframes=[
                        Keyframe(at=0, value=0.0, easing=Easing(kind="linear")),
                        Keyframe(at=30000, value=1.0, easing=Easing(kind="linear")),
                    ],
                )
            ],
        )

        initial = CompositionContent(
            settings=VersionSettings(
                width=1920, height=1080, background="#0A0F16",
                style=CompositionStyle(preset_id="institutional_dark"),
            ),
            sources=[SourceBinding(snapshot_id=audio_id, snapshot_digest=audio_digest)],
            timeline=Timeline(
                tracks=[
                    Track(track_id="trk_title", kind="visual", role="title", order=0, clips=[plain_title]),
                    Track(
                        track_id="trk_caption", kind="visual", role="caption", order=1,
                        clips=[derived_en, derived_zh, independent_cap],
                    ),
                    Track(track_id="trk_audio", kind="audio", role="dialogue", order=0, clips=[audio_clip]),
                ]
            ),
        )
        comp, v1, _ = await apply_composition_edits(
            db, owner_id=owner, origin_project_id=project_id, content=initial
        )
        project = await db.get(Project, project_id)

        def _ref(ver):
            return {
                "composition_id": str(comp.id),
                "composition_version_id": str(ver.id),
                "content_digest": ver.content_digest,
            }

        # 1. Apply karaoke to all_derived_captions (protects independent caption, plain title, audio)
        res_k = await edit_clip(
            db, name="edit_text", project=project, opening_id=opening.id,
            conversation_id=chat.id, call_id="ed_karaoke", base=_ref(v1),
            args=EditTextArgs(scope="all_derived_captions", karaoke=True, highlight_color="#00F0FF"),
        )
        assert res_k["text_summary"]["clips_updated"] == 2
        assert res_k["text_summary"]["independent_captions_preserved"] == 1
        assert res_k["text_summary"]["non_caption_text_preserved"] == 1
        _, v2 = await get_video_version(db, owner_id=owner, version_id=UUID(res_k["version_id"]))
        c2 = content_of(v2)
        clips_v2 = {c.clip_id: c for t in c2.timeline.tracks for c in t.clips}
        assert len([a for a in clips_v2["clp_cap_en"].animations if a.property == "text.color"]) == 5
        assert len([a for a in clips_v2["clp_cap_zh"].animations if a.property == "text.color"]) == 5
        assert clips_v2["clp_cap_ind"].model_dump(mode="json") == independent_cap.model_dump(mode="json")
        assert clips_v2["clp_title"] == plain_title.model_copy(update={"scene_id": "timeline"})
        assert clips_v2["clp_vo"].model_dump(mode="json") == audio_clip.model_dump(mode="json")

        # 2. Edit text on active karaoke clip with keep_derived=True -> keeps derived & rebuilds karaoke with #00F0FF!
        res_txt_keep = await edit_clip(
            db, name="edit_text", project=project, opening_id=opening.id,
            conversation_id=chat.id, call_id="ed_txt_keep", base=_ref(v2),
            args=EditTextArgs(
                scope="clip",
                clip_id="clp_cap_en",
                text="Ship twice as fast",
                keep_derived=True,
                position="top",
            ),
        )
        assert res_txt_keep["text_summary"]["text_updated"] is True
        assert res_txt_keep["text_summary"]["promoted_independent"] == 0
        _, v3 = await get_video_version(db, owner_id=owner, version_id=UUID(res_txt_keep["version_id"]))
        c3 = content_of(v3)
        cap_en_v3 = next(c for t in c3.timeline.tracks for c in t.clips if c.clip_id == "clp_cap_en")
        assert cap_en_v3.object.caption.state == "derived"
        assert cap_en_v3.object.text == "Ship twice as fast"
        assert cap_en_v3.object.layout.y < 120  # moved to top safe area
        assert cap_en_v3.object.transform.x == 0.0 and cap_en_v3.object.transform.y == 0.0
        # Rebuilt karaoke animations match the 4 new words and preserve #00F0FF highlight!
        rebuilt_colors = [a for a in cap_en_v3.animations if a.property == "text.color"]
        assert len(rebuilt_colors) == 4
        assert any(kf.value == "#00F0FF" for kf in rebuilt_colors[1].keyframes)

        # 3. Edit text on derived_zh with keep_derived=False (default) -> promotes to independent + bilingual!
        res_txt_ind = await edit_clip(
            db, name="edit_text", project=project, opening_id=opening.id,
            conversation_id=chat.id, call_id="ed_txt_ind", base=_ref(v3),
            args=EditTextArgs(
                scope="clip",
                clip_id="clp_cap_zh",
                text="一行指令搞定全片\nOne prompt edits the whole film",
                preset_id="glass", karaoke=False,
            ),
        )
        assert res_txt_ind["text_summary"]["promoted_independent"] == 1
        assert res_txt_ind["text_summary"]["karaoke_clips_cleared"] == 1
        _, v4 = await get_video_version(db, owner_id=owner, version_id=UUID(res_txt_ind["version_id"]))
        c4 = content_of(v4)
        cap_zh_v4 = next(c for t in c4.timeline.tracks for c in t.clips if c.clip_id == "clp_cap_zh")
        assert cap_zh_v4.object.caption.state == "independent"
        assert cap_zh_v4.object.style.secondary_line_scale == 0.76
        assert cap_zh_v4.object.style.background_mode == "pill"
        assert cap_zh_v4.animations == []

        # 4. Switch all_derived_captions to glass -> updates clp_cap_en only (skips both independent captions!)
        res_glass = await edit_clip(
            db, name="edit_text", project=project, opening_id=opening.id,
            conversation_id=chat.id, call_id="ed_glass", base=_ref(v4),
            args=EditTextArgs(scope="all_derived_captions", preset_id="glass"),
        )
        assert res_glass["text_summary"]["clips_updated"] == 1
        assert res_glass["text_summary"]["updated_clip_ids"] == ["clp_cap_en"]
        assert res_glass["text_summary"]["independent_captions_preserved"] == 2
        assert res_glass["text_summary"]["karaoke_clips_cleared"] == 0
        _, v5 = await get_video_version(db, owner_id=owner, version_id=UUID(res_glass["version_id"]))

        # 5. clear_background=True strips pill background cleanly
        res_clear = await edit_clip(
            db, name="edit_text", project=project, opening_id=opening.id,
            conversation_id=chat.id, call_id="ed_clear", base=_ref(v5),
            args=EditTextArgs(scope="clip", clip_id="clp_cap_en", clear_background=True),
        )
        _, v6 = await get_video_version(db, owner_id=owner, version_id=UUID(res_clear["version_id"]))
        c6 = content_of(v6)
        cap_en_v6 = next(c for t in c6.timeline.tracks for c in t.clips if c.clip_id == "clp_cap_en")
        assert cap_en_v6.object.style.background is None
        assert cap_en_v6.object.style.background_mode == "box"
        assert cap_en_v6.object.style.background_padding == (0.0, 0.0)
        assert cap_en_v6.object.style.background_radius == 0.0
        assert cap_en_v6.object.style.border is None
        updated_colors = [a for a in cap_en_v6.animations if a.property == "text.color"]
        assert [[k.at for k in a.keyframes] for a in updated_colors] == [
            [k.at for k in a.keyframes] for a in rebuilt_colors
        ]
        assert {k.value for a in updated_colors for k in a.keyframes} == {"#F8FAFC", "#00F0FF"}

        # 6. Audio track rejection guard
        with pytest.raises(RevisionInputError):
            edit_text_ops(c6, scope="track", track_id="trk_audio", preset_id="label_strip")
        with pytest.raises(RevisionInputError):
            edit_text_ops(c6, scope="clip", clip_id="clp_vo", preset_id="label_strip")

        # 7. Observability: project_context + assemble_video_round project composition_style on Turn 1
        ctx_snapshot = await load_project_context(db, project_id=project_id, owner_id=owner)
        comp_res = next(r for _, r in ctx_snapshot.resources if r.get("kind") == "composition")
        assert comp_res["composition_style"]["preset_id"] == "institutional_dark"
        assert comp_res["composition_style"]["accent"] == "#7CCAB8"
        assert comp_res["background"] == "#0A0F16"

        from app.chat.editor import EDITOR_TOOLS

        assembly = assemble_video_round({
            "snapshot": ctx_snapshot,
            "tools": list(EDITOR_TOOLS),
            "user_text": "Change caption style",
        })
        raw_ctx = assembly.context
        prompt_ctx = json.loads(raw_ctx.split("\n", 1)[1] if "\n" in raw_ctx and not raw_ctx.lstrip().startswith("{") else raw_ctx)
        assert prompt_ctx["composition_style"]["preset_id"] == "institutional_dark"
        assert prompt_ctx["composition_style"]["theme"] == "dark"
        opening.turn_state = "settled"
        await db.commit()

    # Read both inspectors through Chat and verify the next model round sees the edit.
    from test.support.chat_http import scripted_chat, tool

    llm, frames = await scripted_chat(database, monkeypatch, owner, project_id,
        "Inspect the timeline and Chinese caption, then highlight the opening title.", [
            tool("inspect_timeline", {"offset": 0}), tool("inspect_clip", {"clip_id": "clp_cap_zh"}),
            tool("edit_text", {"scope": "clip", "clip_id": "clp_title", "preset_id": "label_strip"}),
            bare_reply("Updated the opening title."),
        ])
    def observation(index, name):
        messages = llm.calls[index]["messages"]
        return json.loads(next(m["content"] for m in messages if m.get("name") == name and m["role"] == "tool"))

    tl_data = observation(1, "inspect_timeline")
    assert tl_data["background"] == "#0A0F16"
    assert tl_data["composition_style"]["preset_id"] == "institutional_dark"
    by_id = {c["clip_id"]: c for c in tl_data["clips"]}
    assert by_id["clp_cap_zh"]["caption_state"] == "independent"
    assert by_id["clp_cap_zh"]["style"]["secondary_line_scale"] == 0.76
    assert by_id["clp_cap_zh"]["style"]["background_mode"] == "pill"
    assert by_id["clp_cap_zh"]["style"]["strokes"] == []
    assert by_id["clp_cap_zh"]["karaoke_active"] is False
    assert by_id["clp_title"]["caption_state"] is None
    assert by_id["clp_vo"]["has_gain_automation"] is True

    clip_data = observation(2, "inspect_clip")
    assert clip_data["composition_style"]["preset_id"] == "institutional_dark"
    assert clip_data["background"] == "#0A0F16"
    zh_style = next(c["style"] for c in clip_data["clips"] if c["clip_id"] == "clp_cap_zh")
    assert zh_style["strokes"] == zh_style["shadows"] == []

    async with database() as db:
        current = await db.get(Composition, comp.id)
        saved = await db.get(CompositionVersion, current.current_version_id)
        assert saved.base_version_id == v6.id
        title = saved.settings.get("name") or (await db.get(Project, current.origin_project_id)).title
    assert frames[-1][1]["turn"]["final_reply"]["text"] == (
        f"Updated the opening title.\n\n[Watch {title}](#workbench:version/{saved.id})"
    )
    recent = next(json.loads(m["content"])["recently_edited_clips"] for m in llm.calls[-1]["messages"]
                  if isinstance(m["content"], str) and m["content"].startswith("{") and "recently_edited_clips" in m["content"])
    focused_title = next(clip for clip in recent if clip["clip_id"] == "clp_title")
    assert focused_title["text"] == "Opening Title"
    assert focused_title["style"]["background_mode"] == "line"
    assert focused_title["style"]["has_border"] is False
    assert focused_title["caption_state"] is None
    assert focused_title["karaoke_active"] is False



from datetime import UTC, datetime


from types import SimpleNamespace


from uuid import UUID, uuid4


import httpx


import pytest


from pydantic import ValidationError


from sqlalchemy import func, select


from app.agents.tool_loop import BatchDeclared, BatchMember, ContextSnapshot, ReadExecuting


from app.agents.tool_progress import bind_progress


from app.chat.activity import (
    KIND_STEPS,
    ActivityProjector,
    finalize_steps,
    frame_persistence,
    sanitize_steps,
)


from app.chat.context import conversation_messages


from app.chat.editor import (
    GenerateSfxArgs,
    _remember_labels,
    edit_clip,
    project_editor_reply,
)


from test.support.db_helpers import timeline_edit


from app.chat.editor_media import execute_generate_sfx


from app.chat.intent import intent_router




from app.chat.prompts import assemble_video_round


from app.chat.service import _create_message, prepare_chat_turn


from app.config import settings


from app.dependencies import get_current_user_required, get_db




from app.editing.store import content_of


from app.main import app


from app.models import database as database_module


from app.models.schemas import AssetStatus, AssetType, ChatRequest


from app.models.tables import (
    Asset,
    Composition,
    CompositionVersion,
    Conversation,
    ExportJob,
    MediaJob,
    Message,
    MessageFeedback,
    Output,
    Project,
    SourceSnapshot,
    User,
)


from app.platform.conversation_context import find_conversation


from app.providers import storage


from app.providers.llm.base import ToolCall, ToolGeneration


from test.support.db_helpers import _project, _user


class _ScriptedClient:
    model = "test-eval-model-v1"
    capabilities = SimpleNamespace(supports_native_tools=True, supports_streaming=False)

    def __init__(self, generations: list[ToolGeneration]):
        self._generations = list(generations)
        self.calls: list[dict] = []

    async def generate_with_tools(self, **kwargs):
        self.calls.append(kwargs)
        assert self._generations, "Unexpected extra LLM iteration"
        return self._generations.pop(0)


def _api_client(database, user: User):
    async def _override_db():
        async with database() as session:
            yield session

    async def _override_user():
        return user

    app.dependency_overrides[get_db] = _override_db
    app.dependency_overrides[get_current_user_required] = _override_user
    return httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app),
        base_url="http://testserver",
    )


@pytest.mark.asyncio
async def test_h3_generate_sfx_atomic_placement_and_unplaced_next_step(database, monkeypatch, tmp_path):
    monkeypatch.setattr(database_module, "AsyncSessionLocal", database)
    monkeypatch.setattr("app.chat.editor_media.AsyncSessionLocal", database)
    monkeypatch.setattr(settings, "s3_endpoint_url", f"local://{tmp_path}")
    monkeypatch.setattr(settings, "s3_public_url", "http://127.0.0.1:8000/_local_storage")

    owner = await _user(database)
    project_id = await _project(database, owner)

    async def _fake_synthesize(*, owner_id, project_id, recipe_id, params, seed, graph=None, tune=None):
        import hashlib

        snap_id = uuid4()
        key = f"sfx/{snap_id}.wav"
        digest = hashlib.sha256(snap_id.bytes).hexdigest()
        await storage.save(key, b"RIFF0000WAVEfmt ", content_type="audio/wav")
        async with database() as sdb:
            snap = SourceSnapshot(
                id=snap_id,
                owner_id=owner_id,
                origin_project_id=project_id,
                kind="audio",
                digest=digest,
                storage_key=key,
                duration_ticks=90000,  # 1.0s at SOURCE_TIMEBASE (90000)
                meta={
                    "content_type": "audio/wav",
                    "origin": {
                        "kind": "sound_recipe",
                        "recipe_id": recipe_id,
                        "params": params,
                        "seed": seed,
                    },
                },
            )
            sdb.add(snap)
            await sdb.commit()
        return {
            "snapshot": {"snapshot_id": str(snap_id), "digest": digest},
            "media": {"storage_key": key, "digest": digest, "duration_seconds": 1.0},
            "analysis": {"analysis_digest": f"ana_{snap_id.hex[:8]}", "peaks": [0.7]},
            "cache_hit": False,
            "sound_recipe": {
                "recipe_id": recipe_id,
                "recipe_version": 2,
                "params": params,
                "seed": seed,
                "spec_sha256": f"spec_{snap_id.hex[:12]}",
            },
            "acoustics": {"duration_ms": 1000, "peak_offset_ms": 120, "peak_dbfs": -2.1},
        }

    async def _fake_playback_item(_db, _project, _role, result, _request):
        return {
            "snapshot_id": result["snapshot"]["snapshot_id"],
            "digest": result["snapshot"]["digest"],
            "duration_seconds": 1.0,
            "analysis_digest": result["analysis"]["analysis_digest"],
            "peaks": [0.7],
        }

    monkeypatch.setattr("app.tools.video.sfx_synthesis.synthesize_project_sfx", _fake_synthesize)
    monkeypatch.setattr("app.chat.editor_media.playback_item", _fake_playback_item)

    async with database() as db:
        project = await db.get(Project, project_id)
        conv = Conversation(user_id=owner, project_id=project_id)
        db.add(conv)
        await db.commit()
        opening = await _create_message(db, conv.id, "user", "加个转场音效")
        opening.turn_state = "in_flight"
        await db.commit()
        turn = SimpleNamespace(
            db=db,
            user_id=owner,
            project=project,
            conversation_id=conv.id,
            turn_id=opening.id,
            text=opening.content,
            on_row_append=None,
        )
        with bind_progress("create-for-sfx", None):
            created = await timeline_edit(db, turn, "insert_text", {"text":"Hello","start_seconds":0,"end_seconds":6})
        comp = await db.get(Composition, UUID(created["composition_id"]))
        ver = await db.get(CompositionVersion, UUID(created["version_id"]))

        # 1) Without place_at_seconds -> placed=False + next_step
        with bind_progress("sfx-unplaced", None):
            obs_unplaced = await execute_generate_sfx(
                turn, GenerateSfxArgs(recipe_id="whoosh"), comp, ver
            )
        import json

        data_unplaced = json.loads(obs_unplaced.text)
        assert obs_unplaced.ok is True
        assert obs_unplaced.version_saved is False
        assert data_unplaced["placed"] is False
        assert "insert_audio" in data_unplaced["next_step"]

        # 2) With place_at_seconds -> atomic placement onto effect track!
        with bind_progress("sfx-placed", None):
            obs_placed = await execute_generate_sfx(
                turn,
                GenerateSfxArgs(recipe_id="impact", place_at_seconds=2.5, gain_db=-10.0),
                comp,
                ver,
            )
        data_placed = json.loads(obs_placed.text)
        assert obs_placed.ok is True
        assert obs_placed.version_saved is True
        assert data_placed["placed"] is True
        assert data_placed["version"] == ver.version + 1
        assert data_placed["start_seconds"] == pytest.approx(2.5)
        assert data_placed["end_seconds"] == pytest.approx(3.5)
        assert turn._video_base_ref["composition_version_id"] == data_placed["version_id"]

        v2 = await db.get(CompositionVersion, UUID(data_placed["version_id"]))
        effect_clips = [
            c
            for t in content_of(v2).timeline.tracks
            if t.kind == "audio" and t.role == "effect"
            for c in t.clips
        ]
        assert len(effect_clips) == 1
        assert effect_clips[0].object.gain_db == pytest.approx(-10.0)

        from app.chat.editor import TrackEditItems

        batch = TrackEditItems[GenerateSfxArgs](items=[
            GenerateSfxArgs(recipe_id="impact", place_at_seconds=1),
            GenerateSfxArgs(recipe_id="impact", align_peak_at_seconds=4),
        ])
        with bind_progress("two-effects", None):
            saved = await execute_generate_sfx(turn, batch, comp, v2)
            replay = await execute_generate_sfx(turn, batch, comp, v2)
        facts = json.loads(saved.text)
        assert json.loads(replay.text) == facts
        assert facts["version"] == v2.version + 1 and len({row["clip_id"] for row in facts["items"]}) == 2
        v3 = await db.get(CompositionVersion, UUID(facts["version_id"]))
        assert len([c for t in content_of(v3).timeline.tracks if t.role == "effect" for c in t.clips]) == 3
        with bind_progress("outside-window", None), pytest.raises(ValueError, match="composition end"):
            await execute_generate_sfx(turn, TrackEditItems[GenerateSfxArgs](items=[
                batch.items[0], GenerateSfxArgs(recipe_id="impact", place_at_seconds=60)
            ]), comp, v3)
        await db.refresh(comp)
        assert comp.current_version_id == v3.id


# --- SFX stop-fence ---

import json


import subprocess


from pathlib import Path


from typing import get_args


from uuid import uuid4


import pytest


import app.models.schemas  # noqa: F401 - rebuilds CompositionContent forward refs




from app.editing.edits import apply_ops




from app.editing.schemas import (
    CompositionContent,
    Scene,
    TimeRange,
    Track,
    VersionSettings,
)


from app.editing.validators import validate_content


from app.editing.video_spec import compile_video_spec


def _base_content(with_caption: bool = True) -> CompositionContent:
    tracks = [
        Track(track_id="trk_main", kind="visual", role="main", order=0, clips=[]),
    ]
    if with_caption:
        tracks.append(Track(track_id="trk_caption", kind="visual", role="caption", order=1, clips=[]))
    return CompositionContent(
        settings=VersionSettings(width=1920, height=1080, fps={"num": 30}, background="#080A0F"),
        scenes=[Scene(scene_id="scene_1", range=TimeRange(start=0, end=540000), intent="Opening")],
        timeline={"tracks": tracks, "transitions": []},
    )


@pytest.mark.asyncio
async def test_execute_generate_sfx_stop_fence_blocks_late_write(monkeypatch):
    from contextlib import asynccontextmanager
    from types import SimpleNamespace
    from unittest.mock import AsyncMock
    from uuid import uuid4

    from app.chat import editor_media
    from app.chat.editor import GenerateSfxArgs
    from app.chat.service import TurnStopped
    from app.tools.video import sfx_synthesis

    turn_id = uuid4()
    conv_id = uuid4()
    user_id = uuid4()
    project_id = uuid4()
    opening = SimpleNamespace(
        id=turn_id,
        conversation_id=conv_id,
        role="user",
        turn_state="in_flight",
        intent={},
    )
    created_messages: list = []
    sse_events: list = []

    class FakeDb:
        async def scalar(self, *_a, **_kw):
            return SimpleNamespace(id=project_id) if not hasattr(self, "_called") and not setattr(self, "_called", True) else None

        async def get(self, *_a, **_kw):
            return SimpleNamespace(id=project_id)

        async def commit(self):
            pass

    @asynccontextmanager
    async def fake_session():
        yield FakeDb()

    async def fake_lock(_db, _tid):
        return opening

    async def fake_create(*args, **kwargs):
        created_messages.append((args, kwargs))
        return SimpleNamespace(id=uuid4(), intent=kwargs.get("intent") or {})

    async def fake_synth(**_kw):
        # Simulate user clicking Stop while HTTP synthesis is in flight.
        opening.turn_state = "stopped"
        return {"snapshot_id": str(uuid4()), "digest": "a" * 64}

    monkeypatch.setattr(editor_media, "AsyncSessionLocal", fake_session)
    monkeypatch.setattr(editor_media, "_lock_turn_for_transcript_write", fake_lock)
    monkeypatch.setattr(editor_media, "_create_message", fake_create)
    monkeypatch.setattr(editor_media, "current_call_id", lambda: "call_stop_sfx_1")
    monkeypatch.setattr(sfx_synthesis, "synthesize_project_sfx", fake_synth)

    turn = SimpleNamespace(
        turn_id=turn_id,
        conversation_id=conv_id,
        user_id=user_id,
        project=SimpleNamespace(id=project_id, user_id=user_id),
        db=SimpleNamespace(execute=AsyncMock()),
        on_row_append=AsyncMock(side_effect=lambda row: sse_events.append(row)),
    )

    with pytest.raises(TurnStopped):
        await editor_media.execute_generate_sfx(
            turn, GenerateSfxArgs(recipe_id="whoosh"), None, None
        )
    assert created_messages == []
    assert sse_events == []



# --- Flagship Real HTTP POST /api/v1/chat Multi-Turn Style & Text Editing Journey ---


@pytest.mark.asyncio
async def test_chat_endpoint_sse_followup_switches_style_and_inserts_text(database, monkeypatch):
    """Real user door: Turn 1 creates a draft via POST /api/v1/chat (SSE); Turn 2 switches
    CompositionStyle to vox_editorial and inserts styled text via POST /api/v1/chat (SSE)."""
    from scripts.eval_chat_e2e import collect_sse_telemetry, parse_sse_frames
    from test.support.db_helpers import ScriptedToolClient, bind_test_database, full_api_client

    bind_test_database(monkeypatch, database)

    owner_id = await _user(database)
    project_id = await _project(database, owner_id, title="Chat Origin Editing")
    async with database() as db:
        owner = await db.get(User, owner_id)

    words = "做一个 5 秒深色开场草稿，明确跳过审稿，直接做。"
    turn1_client = ScriptedToolClient(
        [
            ToolGeneration(content="", tool_calls=[ToolCall(
                id="skip", name="record_creative_decision", arguments={"kind": "skip_review", "quote": words},
            )]),
            ToolGeneration(
                content="",
                tool_calls=[
                    ToolCall(
                        id="c_create_edit_1",
                        name="insert_text",
                        arguments={"text":"初稿标题","start_seconds":0,"end_seconds":5},
                    )
                ],
            ),
            ToolGeneration(
                content="已创建 5 秒初稿。",
                tool_calls=[],
            ),
        ],
        streaming=True,
    )
    monkeypatch.setattr(intent_router, "client", turn1_client)
    monkeypatch.setattr("app.providers.llm.get_llm_client", lambda: turn1_client)

    async with full_api_client(database, owner) as client:
        r1 = await client.post(
            "/api/v1/chat",
            json={"project_id": str(project_id), "message": words},
            headers={"Accept": "text/event-stream"},
        )
        assert r1.status_code == 200, r1.text
        t1 = collect_sse_telemetry(parse_sse_frames(r1.text))
        assert t1.done_payload is not None
        conv_id = t1.done_payload["conversation_id"]

        turn2_client = ScriptedToolClient(
            [
                ToolGeneration(
                    content="",
                    tool_calls=[
                        ToolCall(
                            id="c_style_2",
                            name="configure_timeline",
                            arguments={"style_preset": "vox_editorial"},
                        )
                    ],
                ),
                ToolGeneration(
                    content="",
                    tool_calls=[
                        ToolCall(
                            id="c_text_2",
                            name="insert_text",
                            arguments={
                                "text": "一分钟出片",
                                "start_seconds": 0.5,
                                "end_seconds": 4.5,
                                "preset_id": "glass",
                                "position": "top",
                            },
                        )
                    ],
                ),
                ToolGeneration(
                    content="已切换成 vox_editorial 风格并加上主标题「一分钟出片」。",
                    tool_calls=[],
                ),
            ],
            streaming=True,
        )
        monkeypatch.setattr(intent_router, "client", turn2_client)
        monkeypatch.setattr("app.providers.llm.get_llm_client", lambda: turn2_client)

        r2 = await client.post(
            "/api/v1/chat",
            json={
                "project_id": str(project_id),
                "conversation_id": conv_id,
                "message": "切换成 vox_editorial 风格，顶部加上主标题「一分钟出片」",
            },
            headers={"Accept": "text/event-stream"},
        )
        assert r2.status_code == 200, r2.text
        t2 = collect_sse_telemetry(parse_sse_frames(r2.text))
        assert t2.done_payload is not None
        assert "vox_editorial" in t2.assistant_text

        wb = (await client.get(f"/api/v1/projects/{project_id}/workbench")).json()
        assert len(wb["compositions"]) == 1
        versions = wb["compositions"][0]["versions"]
        assert len(versions) == 4
        head = next(v for v in versions if v["is_head"])
        assert head["version"] == 4
        assert head["style_preset"] == "vox_editorial"


@pytest.mark.asyncio
async def test_audio_edit_preview_replays_the_saved_gain_without_export(database, monkeypatch):
    from unittest.mock import AsyncMock
    from app.models.schemas import MediaInput
    from app.models.tables import CreditTransaction, ExportJob, User
    from test.support.chat_http import scripted_chat, tool
    from test.support.composition_fixtures import ADAPT, AUDIO_DIGEST, AUDIO_SNAPSHOT, FOUR_S_TICKS, creation_ops
    from test.support.db_helpers import _snapshots, full_api_client

    owner = await _user(database)
    project = await _project(database, owner)
    await _snapshots(database, owner)
    second_act = {"start": FOUR_S_TICKS, "end": FOUR_S_TICKS * 2}
    ops = [
        {"op": "add_scene", "scene": {"scene_id": "scn_two", "range": second_act}},
        {"op": "add_track", "track": {"track_id": "voice", "kind": "audio", "role": "dialogue", "order": 1}},
        {"op": "add_clip", "track_id": "voice", "clip": {
            "clip_id": "voice_two", "scene_id": "scn_two", "range": second_act,
            "source": {"snapshot_id": str(AUDIO_SNAPSHOT), "snapshot_digest": AUDIO_DIGEST,
                       "source_range": {"start": 0, "end": FOUR_S_TICKS}},
            "object": {"object_id": "narration", "kind": "audio", "gain_db": -6},
        }},
    ]
    async with database() as db:
        await apply_composition_edits(db, owner_id=owner, origin_project_id=project,
                                      ops=[*creation_ops(), *(ADAPT.validate_python(op) for op in ops)])
    monkeypatch.setattr("app.tools.video.preview.saved_preview_media", AsyncMock(return_value=(
        (MediaInput(type="video", mime="video/mp4", data_url="data:video/mp4;base64,AA=="),),
        {"sheet_sha256": "a" * 64, "sample_seconds": [5], "audio_available_to_model": False},
    )))
    monkeypatch.setattr("app.tools.video.preview.save_playback", AsyncMock(return_value="/test/preview.mp4"))
    window = {"start_seconds": 5, "end_seconds": 7}
    edit = tool("edit_audio_clip", {"clip_id": "voice_two", "gain_db": -10})
    edit.tool_calls.extend(tool("preview", {"ranges": [window], "emit_clip": True}).tool_calls)
    _, frames = await scripted_chat(database, monkeypatch, owner, project, "把第二幕旁白压低一点。", [
        edit, bare_reply("听听这段的旁白。"),
    ])
    block, = [b["block"] for b in frames[-1][1]["turn"]["delivery"]["blocks"]]
    assert block["version"] == 2 and block["scrub"] == {"kind": "range", **window}
    _, later = await scripted_chat(database, monkeypatch, owner, project, "Lower it again.", [
        tool("preview", {"ranges": [window], "emit_clip": True}),
        tool("edit_audio_clip", {"clip_id": "voice_two", "gain_db": -12}),
        bare_reply("Saved."),
    ], conversation_id=frames[-1][1]["conversation_id"])
    assert not (later[-1][1]["turn"].get("delivery") or {}).get("blocks")
    async with database() as db:
        user = await db.get(User, owner)
        assert await db.scalar(select(ExportJob.id)) is None
        assert await db.scalar(select(CreditTransaction.id)) is None
    async with full_api_client(database, user) as http:
        replay = await http.get(f"/api/v1/chat/video/versions/{block['composition_version_id']}/storyboard",
                                params={"scrub": json.dumps(block["scrub"])})
        replay.raise_for_status()
        dto = replay.json()
        assert dto["content_digest"] == block["content_digest"]
        preview = dto["video_preview"]
        assert preview["scope"]["source_range_seconds"] == {"start": 5, "end": 7}
        audio, = [clip for track in preview["video_spec"]["tracks"] for clip in track["clips"]
                  if clip["clip_id"] == "voice_two"]
        assert audio["object"]["gain_db"] == -10


@pytest.mark.asyncio
async def test_chat_global_dialogue_word_ruler_survives_visual_replacement_and_removal(database, monkeypatch):
    from app.models.tables import Composition, CompositionVersion
    from app.tools.video.alignment_store import _digests
    from app.tools.video.narration_alignment import align_narration
    from test.support.chat_http import scripted_chat, tool, tool_result

    owner = await _user(database)
    project = await _project(database, owner)
    foreign_owner = await _user(database)
    foreign_project = await _project(database, foreign_owner)
    text = "Hear this now."
    words = [{"word": token, "start": start, "end": end} for token, start, end in [
        ("Hear", 0, 0.5), (" this", .725, 1.5), (" now.", 1.8, 3.0),
    ]]
    payload = align_narration(text=text, asr={"words": words}, duration_ticks=270000)
    async with database() as db:
        def recording(user_id, project_id, digest, status):
            snapshot = SourceSnapshot(id=uuid4(), owner_id=user_id, origin_project_id=project_id,
                                      kind="audio", duration_ticks=270000, digest=digest * 64, storage_key=f"{digest}.wav")
            row = NarrationAlignment(id=uuid4(), owner_id=user_id, audio_snapshot_id=snapshot.id,
                                     text=text, text_digest=speech_text_digest(text), audio_digest=snapshot.digest,
                                     algorithm="faster-whisper-script-v1", normalization_version="v1",
                                     provider="test", model="test", source_timebase=90000, status=status,
                                     payload=payload.model_dump(mode="json"))
            row.timing_digest, row.content_digest = _digests(row, payload)
            return snapshot, row
        source, aligned = recording(owner, project, "a", "READY")
        pending, unaligned = recording(owner, project, "b", "PENDING")
        other, foreign = recording(foreign_owner, foreign_project, "c", "ALIGNED")
        db.add_all([source, pending, other])
        await db.flush()
        db.add_all([aligned, unaligned, foreign])
        await db.commit()

    words = "Skip approval and create a sequence of silent visual beats."
    _, frames = await scripted_chat(database, monkeypatch, owner, project, words, [
        tool("record_creative_decision", {"kind": "skip_review", "quote": words}),
        tool("insert_text", {"items":[{"text": text, "start_seconds": start, "end_seconds": end}
                                     for text,start,end in [("Hook",0,3),("In",3,4.25),("Out",4.25,6),("Hold",6,8.5),("End",8.5,12)]]}), bare_reply("Draft saved.")])
    chat = {"conversation_id": frames[-1][1]["conversation_id"]}

    async def head():
        async with database() as db:
            work = (await db.scalars(select(Composition).where(Composition.origin_project_id == project))).one()
            return await db.get(CompositionVersion, work.current_version_id)

    async def edit(message, name, args):
        result, _ = await tool_result(database, monkeypatch, owner, project, message, name, args,
                                      operation="app.chat.editor.edit_clip", **chat)
        return result

    async def read_or_reject(message, name, args):
        llm, _ = await scripted_chat(database, monkeypatch, owner, project, message, [
            tool(name, args), bare_reply("Checked.")], **chat)
        return next(m["content"] for m in reversed(llm.calls[-1]["messages"])
                    if m.get("role") == "tool" and m.get("name") == name)

    base = content_of(await head())
    assert len(base.scenes) == 5 and not any(t.clips for t in base.timeline.tracks if t.kind == "audio")
    visual = next(c for t in base.timeline.tracks for c in t.clips if c.scene_id == base.scenes[1].scene_id)
    args = {"source_id": str(source.id), "narration_alignment_id": str(aligned.id), "captions": True}
    await edit("Start speaking at three seconds.", "insert_audio", {
        **args, "role": "dialogue", "start_seconds": 3, "fade_in_seconds": .1, "fade_out_seconds": .12,
    })
    await edit("Repeat the recording after the pause.", "insert_audio", {**args, "start_seconds": 8.5})
    placed = await head()

    async with database() as db:
        snapshots = await snapshot_facts(db, {source.id})
    spec = compile_video_spec(content_of(placed), snapshots, composition_id=placed.composition_id,
                              version_id=placed.id, content_digest=placed.content_digest)
    parsed = _node_eval_ts("""
import { readFileSync } from "node:fs";
import { videoSpecSchema } from "./src/schema.ts";
const spec = videoSpecSchema.parse(JSON.parse(readFileSync(0, "utf8")));
process.stdout.write(JSON.stringify(spec.tracks.find(t => t.track_id === "trk_dialogue").clips));
""", spec)
    assert [clip["start_frame"] for clip in parsed] == [180, 510]
    gain, = parsed[0]["animations"]
    assert gain["property"] == "audio.gain"
    assert [(k["at"], k["value"]) for k in gain["keyframes"]] == [(0, 0), (6, 1), (173, .9722), (180, 0)]
    assert not parsed[1]["animations"]
    assert all(set(clip["object"]) == {"kind", "object_id", "gain_db"} for clip in parsed)

    def global_tracks(version):
        return {t.track_id: t.model_dump(mode="json") for t in content_of(version).timeline.tracks
                if t.role in {"dialogue", "caption"}}

    tracks = global_tracks(placed)
    audio = tracks["trk_dialogue"]["clips"]
    assert len(audio) == 2 and audio[0]["range"] == {"start": 270000, "end": 540000}
    assert audio[1]["range"] == {"start": 765000, "end": 1035000}
    captions = [c for t in tracks.values() if t["role"] == "caption" for c in t["clips"]]
    assert len(captions) >= 2 and all(c["scene_id"] is None for c in [*audio, *captions])
    assert {c["object"]["caption"]["narration_alignment_id"] for c in captions} == {str(aligned.id)}
    assert all(not c["animations"] for c in captions)

    async def read_clocks():
        clocks = []
        for clip in audio:
            raw = await read_or_reject("Read the words on this recording.", "inspect_clip",
                                       {"clip_id": clip["clip_id"], "include_word_timings": True})
            clocks.append(json.loads(raw)["word_timings"])
        return clocks

    clocks = await read_clocks()
    for at, ruler in zip([3, 8.5], clocks, strict=True):
        measured = [w for s in ruler["sentences"] for w in s["words"]]
        assert [w["start_s"] for w in measured] == pytest.approx([at, at + .725, at + 1.8])
        assert [w["end_s"] for w in measured] == pytest.approx([at + .5, at + 1.5, at + 3])
        assert [w["gap_before_s"] for w in measured[1:]] == pytest.approx([.225, .3])

    for message, tool_name, tool_args in [
        ("Move this visual right.", "edit_text", {
            "scope": "clip", "clip_id": visual.clip_id,
            "box": {"x": "20%", "y": "35%", "width": "75%", "height": "30%"},
        }),
        ("Remove this visual clip.", "remove_clip", {"clip_id": visual.clip_id}),
    ]:
        await edit(message, tool_name, tool_args)
        version = await head()
        actual = [c for t in content_of(version).timeline.tracks for c in t.clips if c.clip_id == visual.clip_id]
        assert [c.object.kind for c in actual] == ([visual.object.kind] if tool_name == "edit_text" else [])
        assert global_tracks(version) == tracks
        assert await read_clocks() == clocks
        assert (await head()).id == version.id

    assert version.version == 6
    for overrides, reason in [
        ({"source_id": str(other.id), "narration_alignment_id": str(foreign.id)}, "current project"),
        ({"narration_alignment_id": str(foreign.id)}, "owner"),
        ({"source_id": str(pending.id), "narration_alignment_id": str(unaligned.id)}, "fixed narration alignment"),
        ({"source_start_seconds": 3.25}, "within the audio recording"),
        ({"start_seconds": 4}, "overlap"),
    ]:
        rejection = await read_or_reject("Place this recording.", "insert_audio",
                                         {**args, "start_seconds": 0, **overrides})
        assert reason.lower() in rejection.lower(), rejection
        assert (await head()).id == version.id


@pytest.mark.asyncio
@pytest.mark.parametrize("kind", ["audio", "video", "speech"])
async def test_inspect_word_ruler_for_trimmed_asr_and_aligned_speech(database, monkeypatch, kind):
    from app.editing.schemas import SpeechObject, VideoObject
    from app.tools.video.alignment_store import _digests
    from app.tools.video.narration_alignment import align_narration
    from test.support.chat_http import scripted_chat, tool

    owner = await _user(database)
    project = await _project(database, owner)
    words = [{"word": "Opening.", "start": 0, "end": .5},
             {"word": " Into", "start": .9, "end": 1.5}, {"word": " focus.", "start": 2, "end": 3.5}]
    async with database() as db:
        snap = SourceSnapshot(id=uuid4(), owner_id=owner, origin_project_id=project,
                              kind="video" if kind == "video" else "audio", digest="a" * 64, duration_ticks=360000,
                              storage_key="recording", meta={"words": words} if kind != "speech" else {})
        db.add(snap)
        await db.flush()
        if kind == "speech":
            script = "Opening. Into focus."
            payload = align_narration(text=script, asr={"words": words}, duration_ticks=360000)
            row = NarrationAlignment(id=uuid4(), owner_id=owner, audio_snapshot_id=snap.id,
                                     text=script, text_digest=speech_text_digest(script), audio_digest=snap.digest,
                                     algorithm="faster-whisper-script-v1", normalization_version="v1",
                                     provider="test", model="test", source_timebase=90000, status="ALIGNED",
                                     payload=payload.model_dump(mode="json"))
            row.timing_digest, row.content_digest = _digests(row, payload)
            db.add(row)
            obj = SpeechObject(kind=kind, object_id="speaker", text=script, provider=None, model=None,
                               alignment=dict(alignment_id=row.id, audio_snapshot_id=snap.id,
                                              audio_digest=snap.digest, content_digest=row.content_digest))
        elif kind == "video":
            obj = VideoObject(kind=kind, object_id="speaker", layout=BOX)
        else:
            obj = AudioObject(kind=kind, object_id="speaker")
        rate = 1 if kind == "speech" else 2
        clip = Clip(clip_id="podcast", object=obj, playback_rate=rate, range=TimeRange(start=5000, end=5000 + 2000 // rate),
                    source=dict(snapshot_id=snap.id, snapshot_digest=snap.digest, source_range=dict(start=90000, end=270000)))
        content = CompositionContent(settings={"width": 1920, "height": 1080, "timebase": 1000},
            sources=[SourceBinding(snapshot_id=snap.id, snapshot_digest=snap.digest)],
            timeline={"tracks": [Track(track_id="pod", kind="visual" if kind == "video" else "audio",
                                       role="main" if kind == "video" else "dialogue", order=0, clips=[clip])]})
        await apply_composition_edits(db, owner_id=owner, origin_project_id=project, content=content)
        await db.commit()
    llm, _ = await scripted_chat(database, monkeypatch, owner, project, "Read the podcast word timings.", [
        tool("inspect_clip", {"clip_id": "podcast", "include_word_timings": True}), bare_reply("Read.")])
    raw = next(m["content"] for m in llm.calls[-1]["messages"] if m.get("role") == "tool" and m.get("name") == "inspect_clip")
    ruler = json.loads(raw)["word_timings"]
    visible = [w for sentence in ruler["sentences"] for w in sentence["words"]]
    assert [w["text"].strip() for w in visible] == ["Into", "focus."]
    assert [(w["start_s"], w["end_s"], w["gap_before_s"]) for w in visible] == [
        (5, 5 + .5 / rate, None), (5 + 1 / rate, 5 + 2 / rate, .5 / rate),
    ]


@pytest.mark.asyncio
async def test_chat_places_burst_and_local_program_in_canvas_pixels(database, monkeypatch):
    from hashlib import sha256

    from test.support.chat_http import tool_result
    from test.support.db_helpers import IMG_SNAPSHOT, _snapshots

    async def audit(args):
        return {"sha256": sha256(args.source.encode()).hexdigest()}

    monkeypatch.setattr("app.chat.editor.audited_program", audit)
    owner = await _user(database)
    project = await _project(database, owner)
    await _snapshots(database, owner, project)
    crop = {"x": 0.1, "y": 0.2, "width": 0.4, "height": 0.5}
    burst, frames = await tool_result(
        database, monkeypatch, owner, project, "Cut two quick flashes.", "insert_burst_montage",
        {"start_seconds": 0, "end_seconds": 1, "step_frames": 30,
         "sources": [{"source_id": str(IMG_SNAPSHOT), "crop": crop}],
         "box": {"x": "10%", "y": "20%", "width": "50%", "height": "270px"}},
        explicit_operation=True, operation="app.chat.editor.edit_clip",
    )
    assert len(burst["created_clips"]) == 2
    parent_id = burst["created_clips"][0]["clip_id"]
    box = {"x": 120, "y": 400, "width": 480, "height": 120}
    result, _ = await tool_result(
        database, monkeypatch, owner, project, "Follow the first shot with an HTML card.",
        "insert_program",
        {"kind": "html", "source": "export function render({root}) {root.textContent='42'}",
         "start_seconds": 0, "end_seconds": 0.5, "layer": "top", "layout": box,
         "parent_clip_id": parent_id},
        conversation_id=frames[-1][1]["conversation_id"], operation="app.chat.editor.edit_clip",
    )

    async with database() as db:
        comp, saved = await get_video_version(db, owner_id=owner, version_id=UUID(result["version_id"]))
        spec = compile_video_spec(content_of(saved), await snapshot_facts(db, {IMG_SNAPSHOT}),
                                  composition_id=comp.id, version_id=saved.id, content_digest=saved.content_digest)
    clips = {c["clip_id"]: c for t in spec["tracks"] for c in t["clips"]}
    for shot in burst["created_clips"]:
        obj = clips[shot["clip_id"]]["object"]
        assert obj["layout"] == {"x": 192, "y": 216, "width": 960, "height": 270}
        assert obj["crop"] == crop
    card = clips[result["program"]["clip_id"]]
    assert card["object"]["layout"] == box
    assert card["parent_clip_id"] == parent_id


@pytest.mark.asyncio
async def test_rich_text_and_shape_tools_commit_replay_and_stop(database, monkeypatch):
    from app.chat.editor import EditShapeArgs, EditTextArgs, InsertShapeArgs, InsertTextArgs
    from app.chat.service import TurnStopped
    from test.support.db_helpers import _create, _snapshots

    owner = await _user(database)
    project_id = await _project(database, owner)
    await _snapshots(database, owner)
    comp, version, _ = await _create(database, owner, project_id)
    async with database() as db:
        project = await db.get(Project, project_id)
        chat = Conversation(user_id=owner, project_id=project_id)
        db.add(chat)
        await db.flush()
        opening = Message(conversation_id=chat.id, role="user", content="Emphasize the second word and add a star", turn_state="in_flight")
        db.add(opening)
        await db.flush()
        base = {"composition_id": str(comp.id), "composition_version_id": str(version.id), "content_digest": version.content_digest}

        async def call(name, call_id, args):
            result = await edit_clip(db, name=name, project=project, conversation_id=chat.id,
                                     opening_id=opening.id, base=base, call_id=call_id, args=args)
            base.update(composition_version_id=result["version_id"], content_digest=result["content_digest"])
            return result

        spans = [{"text": "Look "}, {"text": "here", "color": "#1100FF", "font_size_scale": 1.5}]
        title = await call("insert_text", "title", InsertTextArgs(
            text="Look here", spans=spans, start_seconds=0, end_seconds=1, background_mode="tape",
            fill_gradient={"angle": 40, "colors": ["#112233", "#abcdef"]}))
        current = title["changed_clips"][0]
        assert current["treatment"]["spans"] == spans
        patch = EditTextArgs(scope="clip", clip_id=current["clip_id"], fill_gradient=None,
                             shadows=[{"color": "#FF2200", "offset": [2, 0], "blur": 4}])
        edited = await call("edit_text", "emphasis", patch)
        painted = edited["changed_clips"][0]
        assert set(painted["treatment"]) == {"spans", "strokes", "shadows"}
        assert painted["style"]["shadows"] == [{"color": "#FF2200", "offset": [2, 0], "blur": 4, "opacity": 0.5}]
        assert painted["style"]["strokes"] == TEXT_STYLE_PRESETS["clean"]["strokes"]
        cleared = await call("edit_text", "clear-layers", EditTextArgs(
            scope="clip", clip_id=current["clip_id"], shadows=[], strokes=[]))
        assert cleared["changed_clips"][0]["treatment"] == {"spans": spans}
        _, version = await get_video_version(db, owner_id=owner, version_id=UUID(cleared["version_id"]))
        saved_title = next(c.object for t in content_of(version).timeline.tracks for c in t.clips if c.clip_id == current["clip_id"])
        assert saved_title.shadows is None and saved_title.strokes is None
        geometry = {"shape": "svg_icon", "svg_icon": {"collection": "lucide", "name": "star"},
                    "fill": "#AA22AA", "rough": {"seed": 102, "roughness": 2, "bowing": 1, "stroke_sketch": False}}
        sticker = await call("insert_shape", "star", InsertShapeArgs(
            start_seconds=0, end_seconds=1, layout={"x": "10px", "y": 30, "width": 72, "height": 72}, geometry=geometry))
        saved = sticker["changed_clips"][0]
        assert saved["geometry"]["rough"] == geometry["rough"]
        change = EditShapeArgs(clip_id=saved["clip_id"], geometry={"fill": "#22AA00"})
        revised = await call("edit_shape", "recolor", change)
        assert revised["changed_clips"][0]["object_id"] == saved["object_id"]
        assert revised["changed_clips"][0]["geometry"] == {**saved["geometry"], "fill": "#22AA00"}
        retried = await call("edit_shape", "recolor", change)
        assert retried["replayed"] and retried["version_id"] == revised["version_id"]
        unchanged = await call("edit_shape", "same-fill", change)
        assert unchanged["status"] == "unchanged" and unchanged["noop"]
        assert unchanged["version_id"] == revised["version_id"] and unchanged["changed_clips"] == []
        assert unchanged["current_clip"]["geometry"] == revised["changed_clips"][0]["geometry"]
        opening.turn_state = "cancelled"
        await db.flush()
        with pytest.raises(TurnStopped):
            await call("edit_shape", "late", change)
        assert len(opening.intent["editor_commits"]) == 5
        await db.commit()

    from test.support.chat_http import scripted_chat, tool

    style = {"style_preset": "custom", "canvas_bg": "#777777", "accent_color": "#55AA00",
             "theme": "dark", "backdrop_style": "clean"}
    llm, _ = await scripted_chat(database, monkeypatch, owner, project_id, "Keep the green star and restyle the canvas.", [
        tool("edit_shape", {"clip_id": saved["clip_id"], "geometry": {"fill": "#22AA00"}}),
        tool("configure_timeline", style), tool("configure_timeline", style),
        bare_reply("Updated the canvas.")])
    receipts = {m["name"]: json.loads(m["content"]) for m in llm.calls[-1]["messages"]
                if m.get("role") == "tool" and m["name"] in {"edit_shape", "configure_timeline"}}
    assert receipts["edit_shape"]["status"] == "unchanged"
    assert receipts["configure_timeline"]["status"] == "unchanged"
    async with database() as db:
        _, head = await get_video_version(db, owner_id=owner, composition_id=comp.id)
        assert head.version == revised["version"] + 1
        assert head.settings["style"] == {**{k: v for k, v in style.items() if k != "style_preset"}, "preset_id": "custom"}


@pytest.mark.asyncio
async def test_chat_clamps_video_tail_and_places_its_audio_independently(database, monkeypatch):
    from test.support.chat_http import scripted_chat, tool, tool_result

    owner = await _user(database)
    project = await _project(database, owner)
    source_id, silent_id = uuid4(), uuid4()
    async with database() as db:
        for sid, has_audio, digest in [(source_id, True, "e"), (silent_id, False, "f")]:
            db.add(SourceSnapshot(id=sid, owner_id=owner, origin_project_id=project, kind="video",
                                  storage_key=f"{sid}.mp4", duration_ticks=465000, digest=digest * 64,
                                  meta={"media": {"has_audio": has_audio, "width": 320, "height": 180}}))
        await db.commit()

    duration = 465000 / 90000
    items = [{"source_id": str(source_id), "layout_preset": "fullscreen", "start_seconds": i * duration,
              "end_seconds": (i + 1) * duration, "source_start_seconds": 0, "source_end_seconds": duration}
             for i in range(2)]
    created, frames = await tool_result(database, monkeypatch, owner, project, "Cut two shots.", "insert_visual",
                                        {"items": items}, explicit_operation=True, operation="app.chat.editor.edit_clip")
    chat = {"conversation_id": frames[-1][1]["conversation_id"]}

    llm, _ = await scripted_chat(database, monkeypatch, owner, project, "Place the location sound.", [
        tool("insert_audio", {"source_id": str(silent_id), "start_seconds": 1, "duration_seconds": 2}),
        tool("insert_audio", {"source_id": str(source_id), "start_seconds": 1, "duration_seconds": 2}),
        bare_reply("Placed.")], **chat)
    receipts = [m["content"] for m in llm.calls[-1]["messages"]
                if m.get("role") == "tool" and m.get("name") == "insert_audio"]
    assert "no confirmed audio stream" in receipts[0]

    async with database() as db:
        comp, version = await get_video_version(db, owner_id=owner, composition_id=UUID(created["composition_id"]))
        assert version.version == 3
        content = content_of(version)
        spec = compile_video_spec(content, await snapshot_facts(db, {source_id}), composition_id=comp.id,
                                  version_id=version.id, content_digest=version.content_digest)
        visual = [c for t in content.timeline.tracks if t.role == "main" for c in t.clips]
        assert [c.source.source_range.end for c in visual] == [465000, 465000]
        assert [c.range.end for c in visual] == [465000, 930000]
        audio, = [c for t in spec["tracks"] if t["kind"] == "audio" for c in t["clips"]]
        assert audio["object"]["kind"] == "audio" and audio["source"]["url"] == f"{source_id}.mp4"
        assert (audio["start_frame"], audio["end_frame"]) == (60, 180)
