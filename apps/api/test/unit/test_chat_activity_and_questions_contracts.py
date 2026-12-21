"""Chat activity and questions — unit contracts."""
from __future__ import annotations

from uuid import uuid4

import pytest
from fastapi import HTTPException
from pydantic import TypeAdapter, ValidationError

from app.agents.tool_loop import ReadAccepted, ReadExecuting
from app.chat.activity import ActivityProjector
from app.chat.context import conversation_messages
from app.chat.service import _ask_content, _validate_group_answers, confirmation_need
from app.chat.turn_tools import _video_material_tools
from app.models.schemas import (
    AnswerPayload,
    AnswerRequest,
    Brief,
    BriefAnswerItem,
    BriefQuestionItem,
    BriefSlot,
    BriefSlotSource,
    PrepareVideoMaterialsArgs,
    ProjectBrief,
    QuestionPayload,
    question_group_digest,
)
from app.models.tables import Message, Project
from test.support.media_helpers import (
    group_payload,
    group_request,
    website_question_arguments,
)

pytestmark = pytest.mark.unit


def test_read_activity_opens_at_execute_after_the_interim_prose_seat():
    projector = ActivityProjector(_video_material_tools())

    assert projector.name_known("analyze_brand") == []
    assert projector.open_activity() is None
    executing = projector.feed_event(ReadExecuting(tool_name="analyze_brand", params=object()))
    assert projector.open_activity() is not None
    frames = [
        *executing,
        *projector.feed_event(ReadAccepted(tool_name="analyze_brand", ok=True)),
    ]

    assert [(frame.status, frame.key) for frame in frames] == [
        ("active", "chat.activity.brandAnalyze"),
        ("completed", "chat.activity.brandAnalyzeDone"),
    ]


@pytest.mark.parametrize(("params", "key"), [
    ({"material_urls": ["https://www.legitevi.com/en"]}, "prepareWebMaterials"),
    ({"material_music_ids": [uuid4()]}, "videoMaterials"),
    ({"material_urls": ["https://www.legitevi.com/en"], "material_music_ids": [uuid4()]}, "videoMaterials"),
])
def test_material_activity_matches_validated_inputs(params, key):
    projector = ActivityProjector(_video_material_tools())
    name = "prepare_video_materials"
    assert projector.name_known(name) == []
    active, = projector.feed_event(ReadExecuting(name, PrepareVideoMaterialsArgs(**params)))
    done, = projector.feed_event(ReadAccepted(tool_name=name, ok=True))
    assert active.key == f"chat.activity.{key}"
    assert done.key == f"chat.activity.{key}Done"
    assert active.activity_id == done.activity_id


def test_unbounded_native_quote_requires_confirmation_for_all_preferences():
    automatic = confirmation_need(
        execution="auto", credits="auto", quote_high=None,
        unquotable=True, always_confirm_above=5000,
    )
    execution_ask = confirmation_need(
        execution="ask", credits="auto", quote_high=None,
        unquotable=True, always_confirm_above=5000,
    )
    credits_ask = confirmation_need(
        execution="auto", credits="ask", quote_high=None,
        unquotable=True, always_confirm_above=5000,
    )
    above_guardrail = confirmation_need(
        execution="auto", credits="auto", quote_high=5001,
        unquotable=False, always_confirm_above=5000,
    )

    assert automatic.requires_confirmation and automatic.reason == "unquotable"
    assert execution_ask.requires_confirmation is True
    assert execution_ask.reason == "unquotable"
    assert credits_ask.requires_confirmation is True
    assert credits_ask.reason == "unquotable"
    assert above_guardrail.requires_confirmation is True
    assert above_guardrail.reason == "above_guardrail"


@pytest.mark.parametrize("ok", [False, True])
def test_mixed_material_steps_update_one_row_and_ignore_stale_progress(ok):
    from app.agents.tool_loop import ToolProgress

    projector = ActivityProjector(_video_material_tools())
    name = "prepare_video_materials"
    projector.name_known(name)
    params = PrepareVideoMaterialsArgs(material_urls=["https://www.legitevi.com/en"], material_music_ids=[uuid4()])
    start, = projector.feed_event(ReadExecuting(name, params, "call-1"))
    web, = projector.feed_event(ToolProgress("call-1", "view_webpage"))
    assert not projector.feed_event(ToolProgress("call-1", "view_webpage"))
    assert not projector.feed_event(ToolProgress("other", "import_music"))
    music, = projector.feed_event(ToolProgress("call-1", "import_music"))
    end, = projector.feed_event(ReadAccepted(name, ok))
    assert {f.activity_id for f in (start, web, music, end)} == {start.activity_id}
    assert [f.key for f in (start, web, music)] == [
        "chat.activity.videoMaterials", "chat.activity.prepareWebMaterials", "chat.activity.importMusic",
    ]
    assert end.key == ("chat.activity.videoMaterialsDone" if ok else music.key)
    assert end.status == ("completed" if ok else "failed")
    assert not projector.feed_event(ToolProgress("call-1", "view_webpage"))


def test_all_chat_tool_registries_declare_a_presentation():
    from app.chat.conversation_context import conversation_context_tool
    from app.chat.intent import intent_router

    tools = intent_router.tools
    for tool in [*tools, conversation_context_tool()]:
        assert tool.presentation is not None, tool.name
        assert tool.presentation.kind == "native" or tool.presentation.active_key, tool.name


def test_update_focus_emits_lightweight_sanitized_frame_without_persisting():
    from app.chat.activity import KIND_FOCUS, frame_persistence, sanitize_focus_text
    from app.chat.turn_tools import UPDATE_FOCUS_TOOL, UpdateFocusArgs

    assert UPDATE_FOCUS_TOOL.batchable is True
    assert UPDATE_FOCUS_TOOL.terminal is False
    projector = ActivityProjector([UPDATE_FOCUS_TOOL])
    assert projector.name_known("update_focus") == []
    assert projector.open_activity() is None

    raw = f"正在将 6 幕脚本编排为 Vox 风格 clip_id=clp_01 {uuid4()} /Users/demo/a.mp4"
    frames = projector.feed_event(
        ReadExecuting(tool_name="update_focus", params=UpdateFocusArgs(focus=raw), call_id="f1")
    )
    assert len(frames) == 1
    frame = frames[0]
    assert frame.kind == KIND_FOCUS
    assert frame.status == "active"
    assert frame.focus == "正在将 6 幕脚本编排为 Vox 风格"
    assert frame_persistence(frame) is None
    assert projector.open_activity() is None
    assert not projector.has_active()
    assert projector.feed_event(ReadAccepted(tool_name="update_focus", ok=True)) == []
    assert sanitize_focus_text("a" * 80, max_len=20).endswith("…")


def test_project_tool_detail_covers_all_high_frequency_editor_tools_without_internal_ids():
    from app.chat.activity import project_tool_detail
    from app.chat.editor import (
        AudioDuckWindowArgs,
        EditAudioClipArgs,
        EditTextArgs,
        GenerateSfxArgs,
        InsertShapeArgs,
        InsertTextArgs,
        ConfigureTimelineArgs,
        SetTransitionArgs,
    )

    leaked_id = str(uuid4())
    cases = [
        (
            "insert_shape",
            InsertShapeArgs(start_seconds=0.5, end_seconds=2.0, layout={"x": 10, "y": 10, "width": 50, "height": 50},
                            geometry={"shape": "svg_icon", "svg_icon": {"collection": "lucide", "name": "star"}}),
            {"kind": "shape_insert", "role": "sticker", "window": "0.5–2s"},
        ),
        (
            "configure_timeline",
            ConfigureTimelineArgs(theme="light", backdrop_style="editorial_paper"),
            {"kind": "style", "theme": "light", "backdrop": "editorial_paper"},
        ),
        (
            "insert_text",
            InsertTextArgs(
                text="SARAH LIN · HEAD OF DESIGN",
                start_seconds=0.5,
                end_seconds=4.0,
                preset_id="label_strip",
                position="bottom_left",
            ),
            {
                "kind": "text_insert",
                "preset": "label_strip",
                "position": "bottom_left",
                "role": "title",
                "window": "0.5–4s",
                "snippet": "SARAH LIN · HEAD…",
            },
        ),
        (
            "insert_text",
            InsertTextArgs(
                text="第一行中文\nSecond English line",
                start_seconds=0.5,
                end_seconds=4.0,
                preset_id="glass",
                role="caption",
            ),
            {
                "kind": "text_insert",
                "preset": "glass",
                "role": "caption",
                "bilingual": True,
                "window": "0.5–4s",
                "snippet": "第一行中文",
            },
        ),
        (
            "insert_text",
            InsertTextArgs(from_audio_clip_id="clp_voice_01", preset_id="outline", karaoke=True),
            {"kind": "text_caption_from_audio", "preset": "outline"},
        ),
        (
            "edit_text",
            EditTextArgs(scope="all_derived_captions", preset_id="outline", karaoke=True),
            {"kind": "text_edit", "scope": "all_derived_captions", "preset": "outline"},
        ),
        (
            "insert_sfx",
            GenerateSfxArgs(recipe_id="sub_swell", base_clip_id="clp_sfx_01"),
            {"kind": "sfx", "recipe": "sub_swell"},
        ),
        (
            "edit_audio_clip",
            EditAudioClipArgs(
                clip_id="clp_bgm_01",
                gain_db=-24.0,
                fade_in_seconds=0.5,
                duck_windows=[AudioDuckWindowArgs(start_seconds=1.0, end_seconds=4.0)],
            ),
            {"kind": "audio_edit", "aspects": ["gain", "fade"]},
        ),
        (
            "set_transition",
            SetTransitionArgs(from_clip_id="clp_1", to_clip_id="clp_2", kind="zoom_through"),
            {"kind": "transition", "preset": "zoom_through"},
        ),
    ]
    for tool_name, params, expected in cases:
        detail = project_tool_detail(tool_name, params)
        assert detail == expected, (tool_name, detail)
        serialized = str(detail)
        assert "clp_" not in serialized
        assert leaked_id not in serialized


def test_group_validation_rejects_bad_membership_duplicates_required_and_freeform():
    payload = group_payload(allow_freeform=False)
    request = group_request(payload)
    with pytest.raises(HTTPException) as duplicate:
        _validate_group_answers(
            payload,
            request.model_copy(
                update={
                    "answers": [request.answers[0], request.answers[0], *request.answers[1:]],
                }
            ),
        )
    assert duplicate.value.status_code == 422

    with pytest.raises(HTTPException) as missing:
        _validate_group_answers(
            payload, request.model_copy(update={"answers": request.answers[:-1]})
        )
    assert missing.value.status_code == 422

    with pytest.raises(HTTPException) as wrong_option:
        _validate_group_answers(
            payload,
            request.model_copy(
                update={
                    "answers": [
                        BriefAnswerItem(slot="production_direction", kind="option", option_id="other"),
                        *request.answers[1:],
                    ],
                }
            ),
        )
    assert wrong_option.value.status_code == 422

    with pytest.raises(HTTPException) as freeform:
        _validate_group_answers(
            payload,
            request.model_copy(
                update={
                    "answers": [
                        BriefAnswerItem(slot="production_direction", kind="freeform", text="conference"),
                        *request.answers[1:],
                    ],
                }
            ),
        )
    assert freeform.value.status_code == 422

    with pytest.raises(HTTPException) as stale:
        _validate_group_answers(payload, request.model_copy(update={"group_digest": "0" * 64}))
    assert stale.value.status_code == 409


@pytest.mark.parametrize("kind", ["group", "bail"])
def test_questionnaire_rejects_blank_topic_on_submit_and_skip(kind):
    with pytest.raises(ValidationError) as error:
        TypeAdapter(AnswerRequest).validate_python({
            "kind": kind,
            "group_digest": "0" * 64,
            "answers": [{"slot": "  ", "kind": "freeform", "text": "24 fps"}],
        })
    assert error.value.errors()[0]["loc"][-1] == "slot"


def test_plain_option_answer_needs_no_group_or_workflow():
    answer = AnswerPayload.model_validate(
        {
            "kind": "option",
            "option_id": "1",
            "text": "One",
            "answered_at": "2026-01-01T00:00:00Z",
        }
    )
    assert answer.answers == []
    question = QuestionPayload.model_validate(
        {
            "kind": "question",
            "question": "Choose",
            "options": [{"id": "1", "label": "One"}],
        }
    )
    assert question.kind == "question"
    assert question.items == []
    from pydantic import TypeAdapter, ValidationError

    from app.models.schemas import AnswerRequest
    with pytest.raises(ValidationError):
        TypeAdapter(AnswerRequest).validate_python({"kind": "start"})


def test_extended_single_slot_backfill_preserves_slot_types_and_creative_state():
    from app.chat.service import _backfill_brief_slot

    project = Project(id=uuid4(), user_id=uuid4(), title="Single slots")
    _backfill_brief_slot(project, "target_seconds", "60 seconds")
    _backfill_brief_slot(project, "subtitle_languages", "English")
    stored = ProjectBrief.model_validate(project.pending_brief)
    assert stored.brief.target_seconds.value == 60
    assert stored.brief.subtitle_languages.value == ["en"]
    assert stored.creative_state is not None
    assert stored.creative_state.content_digest




def test_group_digest_ignores_code_owned_material_bookkeeping():
    payload = group_payload()
    before = Brief()
    after = before.model_copy(update={
        "material_state": BriefSlot(
            value="attached", source=BriefSlotSource.DEFAULT,
        ),
    })
    assert question_group_digest(payload.items, before) == question_group_digest(
        payload.items, after
    )


def test_group_title_stays_out_of_the_message_prose():
    from app.models.schemas import QuestionProposal

    ask = QuestionProposal(prose="Brand evidence is ready.", question="Production setup")
    assert _ask_content(ask, has_dock_options=True) == "Brand evidence is ready."
    assert _ask_content(ask) == "Brand evidence is ready.\n\nProduction setup"


@pytest.mark.parametrize("values", [
    [["zh-CN", "en-US"]],
    [["zh-CN", "en-US"], "zh-CN"],
    ["zh-CN", "en-US"],
])
def test_subtitle_choices_preserve_authored_labels_order_and_language_sets(values):
    from app.models.schemas import missing_brief_question_items

    form = website_question_arguments()
    subtitles = next(item for item in form["items"] if item["slot"] == "subtitle_languages")
    options = [{"label": f"Choice {i}", "value": value} for i, value in enumerate(values)]
    subtitles["options"] = options
    items = [BriefQuestionItem.model_validate(item) for item in form["items"]]
    result = next(i for i in missing_brief_question_items(items, Brief()) if i.slot == "subtitle_languages")
    assert [(o.label, o.value) for o in result.options] == [
        (o["label"], [o["value"]] if isinstance(o["value"], str) else o["value"]) for o in options
    ]


def test_native_history_includes_intervening_dialogue_and_places_dock_pick_at_submission():
    from datetime import UTC, datetime, timedelta

    start = datetime.now(UTC)
    rows = [
        Message(id=uuid4(), role="user", content="给 https://www.legitevi.com/en 做一只宣传片"),
        Message(id=uuid4(), role="assistant", content="官网内容看过了。", question={
            "question": "旁白用哪种语言？", "options": [{"id": "en", "label": "英文"}],
        }, answer={"kind": "option", "text": "英文", "answered_at": (start + timedelta(seconds=4)).isoformat()}),
        Message(id=uuid4(), role="user", content="先说说你的想法"),
        Message(id=uuid4(), role="assistant", content="我想用官网画面做开头。"),
        Message(id=uuid4(), role="assistant", content="我来搭分镜。"),
    ]
    for row, seconds in zip(rows, [0, 1, 2, 3, 5], strict=True):
        row.created_at = start + timedelta(seconds=seconds)
    dialogue = conversation_messages(rows)
    assert [m["content"] for m in dialogue] == [
        rows[0].content, "官网内容看过了。\n旁白用哪种语言？\n英文", rows[2].content,
        rows[3].content, "英文", rows[4].content,
    ]
    assert dialogue[4]["role"] == "user"
    rows.insert(4, Message(id=uuid4(), role="user", content="英文",
                           intent={"answered_question_id": str(rows[1].id)},
                           created_at=start + timedelta(seconds=4)))
    assert conversation_messages(rows) == dialogue


def test_autonomous_promo_export_and_internal_error_filters():
    from app.chat.routes import _is_internal_tool_error
    from app.chat.turn_tools import PLAN_READ_TOOLS
    from app.chat.video_turn_seats import asks_for_export

    for words in ("给oxvalue制作一条宣传片", "新品发布：https://agent.oxvalue.ai/", "帮 xx 制作宣传片",
                  "Make a launch video for OxValue", "make a promo video", "制作成片", "Make a video using my take.mp4"):
        assert asks_for_export(words)
    for words in ("请导出 MP4。", "我要成片", "交付正式文件", "Send me the MP4.", "Export this video.", "帮 https://example.com，做片并导出。", "下载这个视频",
                  "把这版导出成 MP4", "做完发我一个 MP4 文件", "导出吧", "Export again"):
        assert asks_for_export(words)
    for words in ("先只要初版，不要导出", "文案写「导出 MP4」", "取消导出", "How do I export this?", "Don't send me an MP4",
                  "制作宣传片，先别导出", "做宣传片，只要脚本", "Make a promo video, script only", "Make a promo video, draft only",
                  "片尾展示导出视频按钮", "请展示导出 MP4 的流程", "Click export this file",
                  "结尾请说下载这个 App", "Make a promo for Download the App", "字幕写导出 MP4"):
        assert not asks_for_export(words)
    assert asks_for_export("How long is this MP4?") is False
    assert asks_for_export("把 logo 往左移一点") is False
    assert asks_for_export("给oxvalue制作一条宣传片，只要草稿不用导出") is False

    assert _is_internal_tool_error(
        "ValidationError: Field required for text input"
    ) is True
    assert _is_internal_tool_error("Include the complete transition at 23.75–24.05 seconds.") is True
    assert _is_internal_tool_error("Source unavailable") is False

    by_name = {t.name: t for t in PLAN_READ_TOOLS}
    for name in ("search_sfx_library",):
        pres = by_name[name].presentation
        assert pres is not None and pres.kind == "read" and pres.active_key and pres.done_key


def test_native_creation_ask_user_exposes_items_in_creation_and_post_edit():
    from app.agents.tool_loop import ContextSnapshot
    from app.chat.editor import EDITOR_TOOLS
    from app.chat.prompts import assemble_video_round
    from app.chat.turn_tools import PLAN_TOOLS, _video_material_tools

    base_tools = [*PLAN_TOOLS, *_video_material_tools(), *EDITOR_TOOLS]
    fresh = assemble_video_round({
        "tools": base_tools,
        "drafts": (),
        "snapshot": ContextSnapshot("evidence", frozenset(), resources=()),
        "mode": "plan",
        "user_text": "给 https://agent.oxvalue.ai/ 制作一个宣传片",
    })
    ask_fresh = next(t for t in fresh.tools if t.name == "ask_user")
    from app.agents.tool_loop import tool_spec
    fresh_params = tool_spec(ask_fresh)["function"]["parameters"]
    assert "items" in fresh_params["properties"]

    comp_resource = ("composition:1", {
        "kind": "composition",
        "composition_id": str(uuid4()),
        "name": "OxValue",
        "version_id": str(uuid4()),
        "version": 1,
        "base_ref": {"composition_id": str(uuid4()), "composition_version_id": str(uuid4()), "content_digest": "a" * 64},
    })
    editing = assemble_video_round({
        "tools": base_tools,
        "drafts": (),
        "snapshot": ContextSnapshot("evidence", frozenset({"composition:1"}), resources=(comp_resource,)),
        "mode": "plan",
        "user_text": "把标题字号调大一点",
    })
    ask_edit = next(t for t in editing.tools if t.name == "ask_user")
    edit_params = tool_spec(ask_edit)["function"]["parameters"]
    assert edit_params == fresh_params
    assert {"items", "slot"} <= edit_params["properties"].keys()


@pytest.mark.asyncio
async def test_stamp_video_presentation_skips_partial_preview_after_delivery():
    from types import SimpleNamespace
    from app.chat.plan_turn import PlanTurn

    runner = object.__new__(PlanTurn)
    runner.project = Project(id=uuid4(), user_id=uuid4(), title="OxValue")
    runner.text = "交付成片"
    runner._video_presentation_pending = {"range_blocks": [
        {"kind": "video_storyboard", "scrub": {"kind": "range", "start_seconds": 18, "end_seconds": 30}},
    ]}
    runner._editor_delivery = {"output_id": str(uuid4()), "delivered_to_chat": True}
    msg = SimpleNamespace(id=uuid4(), blocks=[], intent={})

    await runner._stamp_video_presentation(msg)
    assert msg.blocks == []
    assert runner._video_presentation_pending is None


@pytest.mark.asyncio
async def test_turn_steps_survive_user_and_assistant_projection_and_stamp_turn_prose():
    from types import SimpleNamespace
    from app.chat.plan_turn import PlanTurn

    steps = [
        {"title": "准备素材与配音", "status": "done"},
        {"title": "渲染并交付成片", "status": "in_progress"},
    ]
    runner = object.__new__(PlanTurn)
    runner.turn_id = None
    runner._latest_steps = steps
    runner._last_eval_meta = {}
    runner._video_presentation_pending = None
    runner.skill = None
    msg = SimpleNamespace(role="assistant", content="已交付成片。", question=None, intent={})
    await runner._stamp_turn_metadata(msg, completed=True)
    assert msg.intent["turn_prose"] is True
    assert msg.intent["steps"] == [
        {"title": "准备素材与配音", "status": "done"},
        {"title": "渲染并交付成片", "status": "done"},
    ]




def test_projector_sweep_settles_all_parallel_active_activities():
    from app.agents.tool_loop import ReadExecuting
    from app.chat.activity import ActivityProjector

    projector = ActivityProjector(_video_material_tools())
    projector.name_known("analyze_brand")
    f1 = projector.feed_event(ReadExecuting(tool_name="analyze_brand", params=object(), call_id="c1"))
    # Simulate an additional still-active activity when _open_call has moved on.
    extra_id, _ = projector._start("read", "chat.activity.understanding")
    assert f1 and extra_id in projector._active
    assert projector.has_active()

    swept = projector.sweep("failed")
    assert len(swept) == 2
    assert all(frame.status == "failed" for frame in swept)
    assert not projector.has_active()


def test_natural_whole_script_approvals():
    from app.chat.video_turn_seats import approves_review

    for reply in ("开始制作", "开始剪", "开剪！", "就按这个做", "没问题开始吧", "没问题，开始吧。", "拍板"):
        assert approves_review(reply)
    for reply in ("可以，但是改第一幕。", "开始剪之前先改文案", "暂时别开剪", "拍板了吗？"):
        assert not approves_review(reply)


def test_selected_creative_choices_alone_set_editor_guards():
    from datetime import UTC, datetime
    from app.chat.media_guards import voice_generation_forbidden
    from app.chat.video_turn_seats import asks_for_export, guard_statements
    from app.tools.video.design import explicit_design_constraints

    decision = {"topic_key": "target_seconds", "label": "短版", "value": 30, "description": "",
                "question": "要不要旁白？不用旁白、90 秒还是直接导出？", "decided_at": "2026-09-01T10:30:00+00:00"}
    words = guard_statements("先做草稿", [decision], datetime(2026, 9, 1, tzinfo=UTC))
    assert not any(asks_for_export(w) for w in words)
    assert not voice_generation_forbidden("", statements=words)
    assert explicit_design_constraints(statements=words)["target_seconds"] == 30
    later = guard_statements("改成 45 秒，不用旁白", [decision], datetime(2026, 9, 2, tzinfo=UTC))
    assert explicit_design_constraints(statements=later)["target_seconds"] == 45
    assert voice_generation_forbidden("", statements=later)
    assert not voice_generation_forbidden("", statements=["不要新增素材", "加旁白"])
    assert voice_generation_forbidden("", statements=["加旁白", "不要新增素材"])


def test_refused_turn_is_excluded_before_compaction_and_dock_answer_projection():
    turn_id = uuid4()
    rows = [
        Message(id=uuid4(), role="assistant", seq=1, content="Which cut?",
                question={"question": "Which cut?"}, intent={"answer_turn_id": str(turn_id)},
                answer={"kind": "freeform", "text": "Refused question"}),
        Message(id=turn_id, role="user", seq=2, turn_state="refused", content="Refused question"),
        Message(id=uuid4(), turn_id=turn_id, role="assistant", seq=3, content="Tool note"),
        Message(id=uuid4(), turn_id=turn_id, role="assistant", seq=4, content="Refusal"),
        Message(id=uuid4(), role="user", seq=5, content="Next question"),
    ]
    assert [m["content"] for m in conversation_messages(rows)] == ["Which cut?", "Next question"]
    assert conversation_messages(rows, compact_summary={"summary": "Earlier", "compacted_through_seq": 2}) == [
        {"role": "user", "content": "Next question"},
    ]

def test_source_samples_use_the_decoder_receipt_not_the_requested_time():
    from app.chat.activity_receipts import source_frames_receipt
    from app.chat.editor import EDITOR_TOOLS, InspectSourceFramesArgs

    projector = ActivityProjector(EDITOR_TOOLS)
    name = "inspect_source_frames"
    source = uuid4()
    projector.name_known(name)
    start, = projector.feed_event(ReadExecuting(
        tool_name=name, params=InspectSourceFramesArgs(source_id=source, timestamps_seconds=[0, 5])
    ))
    assert start.receipt is None
    receipt = source_frames_receipt("Example_v2.mp4", [0, 4.917])
    end, = projector.feed_event(ReadAccepted(tool_name=name, receipt=receipt))
    assert end.receipt.model_dump() == {"kind": "source_frames", "name": "Example_v2.mp4", "times": [0, 4.917]}
    assert source_frames_receipt("https://example.com/a?sig=secret", [0]).name is None
    assert str(source) not in str(source_frames_receipt(str(source), [0]))


def test_preview_reports_real_samples_without_claiming_audio_review():
    from app.chat.activity_receipts import PreviewReceipt
    from app.chat.editor import EDITOR_TOOLS, PreviewArgs

    projector = ActivityProjector(EDITOR_TOOLS)
    projector.name_known("preview")
    projector.feed_event(ReadExecuting(tool_name="preview", params=PreviewArgs()))
    receipt = PreviewReceipt(version=5, video=False, times=[3.5, 5.2, 9, 13.4])
    end, = projector.feed_event(ReadAccepted(tool_name="preview", receipt=receipt))
    assert end.receipt == receipt


@pytest.mark.asyncio
async def test_ask_user_rejects_empty_prose_only_for_turn_ending_docked_questions(monkeypatch):
    from types import SimpleNamespace
    from unittest.mock import AsyncMock

    from app.chat.plan_turn import PlanAskArgs, PlanTurn
    from app.models.schemas import Brief, Option

    def make_runner():
        runner = object.__new__(PlanTurn)
        runner.db = SimpleNamespace()
        runner.conversation_id = uuid4()
        runner.turn_id = uuid4()
        runner.project = Project(id=uuid4(), user_id=uuid4(), title="Skillin")
        runner.text = "Make a similar video for https://getskillin.app/"
        runner.request = SimpleNamespace(persona_id=None)
        runner.delegated = []
        runner.pending_q = None
        runner.settled_pending = None
        runner._video_base_ref = None
        runner._current_pending = lambda: None
        runner._absorb = AsyncMock(return_value=Brief())
        runner._hydrate_option_audio = AsyncMock(side_effect=lambda opts: (opts, None))
        runner._role_pins = lambda: {}
        return runner

    dock_mock = AsyncMock(side_effect=lambda *args, **kwargs: SimpleNamespace(id=uuid4(), intent={}))
    monkeypatch.setattr("app.chat.plan_turn._dock_question", dock_mock)
    monkeypatch.setattr("app.providers.llm.turn_trace.record_mid_run_ask", lambda *args, **kwargs: None)

    options = [
        Option(id="landscape_30", label="16:9 landscape, 30s"),
        Option(id="vertical_20", label="9:16 vertical, 20s"),
    ]

    # 1. Turn-ending docked question (inline=False + options) with empty prose -> rejected.
    runner = make_runner()
    err = await runner._ask_user(
        PlanAskArgs(question="What shape should the Skillin film take?", options=options, inline=False),
        prose="   ",
    )
    assert err is not None and "empty" in err.lower()
    assert dock_mock.await_count == 0

    # 2. Inline docked question (inline=True) with empty prose -> allowed.
    runner_inline = make_runner()
    err_inline = await runner_inline._ask_user(
        PlanAskArgs(question="Pick a voice?", options=options, inline=True),
        prose="",
    )
    assert err_inline is None
    assert dock_mock.await_count == 1

    # 3. Plain-text turn-ending question (no options/items/upload) with empty prose -> allowed.
    runner_text = make_runner()
    err_text = await runner_text._ask_user(
        PlanAskArgs(question="Which product link should I use?", inline=False),
        prose="",
    )
    assert err_text is None
    assert dock_mock.await_count == 2

    # 4. Empty prose with explicit `framing` -> allowed immediately.
    runner_framing = make_runner()
    err_framing = await runner_framing._ask_user(
        PlanAskArgs(
            question="What shape should the Skillin film take?",
            framing="I checked the clip — here are two distinct directions:",
            options=options,
            inline=False,
        ),
        prose="",
    )
    assert err_framing is None
    assert dock_mock.await_count == 3

    # 5. Second empty-prose retry on the same runner degrades cleanly instead of looping.
    err_retry = await runner._ask_user(
        PlanAskArgs(question="What shape should the Skillin film take?", options=options, inline=False),
        prose="",
    )
    assert err_retry is None
    assert dock_mock.await_count == 4
