"""Layer 0 pure contracts: website promo source readiness, brand profile normalization, and color snapping."""

from __future__ import annotations
import pytest

import json


from uuid import uuid4


import pytest


from app.chat.readiness import (
    brief_with_user_constraints,
    compute_source_readiness,
)


from app.models import tables as _tables  # noqa: F401 — register metadata for the disposable DB


from app.models.schemas import (
    BrandProfile,
    BrandSourceRef,
    Brief,
    BriefSlot,
    BriefSlotSource,
    CreativeState,
)


URL = "https://www.legitevi.com/en"


def website_question_arguments():
    return {
        "question": "宣传片制作偏好",
        "items": [
            {"slot": "production_direction", "question": "这支片子打算在哪里播、怎么讲？",
             "options": [{"label": "官网推广 · 用真实案例演示产品", "value": "官网推广 · 用真实案例演示产品"},
                         {"label": "发布会开场 · 用品牌使命串起故事", "value": "发布会开场 · 用品牌使命串起故事"}]},
            {"slot": "target_seconds", "question": "希望片长是多少秒？",
             "options": [{"label": "30 秒", "value": 30}, {"label": "60 秒", "value": 60}]},
            {"slot": "narration_language", "question": "旁白用哪种语言？",
             "options": [{"label": "英文", "value": "en"}, {"label": "中文", "value": "zh"}]},
            {"slot": "subtitle_languages", "question": "字幕需要哪些语言？",
             "options": [{"label": "英文", "value": ["en"]}, {"label": "中文", "value": ["zh"]}]},
            {"slot": "aspect", "question": "画面比例选哪种？", "options": [{"label": "16:9", "value": "16:9"}, {"label": "9:16", "value": "9:16"}]},
        ],
        "default_path": "按推荐设置制作",
    }


def asset(status="pending", *, shots=True):
    return {
        "kind": "asset",
        "type": "web_page",
        "asset_id": "asset-1",
        "status": status,
        "url": URL,
        "text_snapshot_id": "snapshot-1",
        "captured_view_count": 1 if shots else 0,
        "meta": {
            "capture_url": URL,
            "research": {"body": ["Citations should be as universal as hashtags."]}
            if status == "completed"
            else None,
            "shots": [{"key": "sources/hero.png"}] if shots else [],
        },
    }


def snapshot(*, views=True):
    return {
        "snapshot_id": "snapshot-1",
        "kind": "web",
        "digest": "a" * 64,
        "canonical_url": URL,
        "citable_lines": [
            {"line_id": "line_0000", "text": "Citations should be as universal as hashtags."}
        ],
        "views": [
            {
                "view_id": "hero",
                "storage_key": "sources/hero.png",
                "digest": "b" * 64,
                "width": 1440,
                "height": 900,
                "artifact_role": "view",
            }
        ]
        if views
        else [],
    }


def complete_brief():
    values = {
        "purpose": "website",
        "target_seconds": 60,
        "narrative_mode": "mission_tech",
        "narration_language": "en",
        "subtitle_languages": ["en"],
        "aspect": "16:9",
    }
    return Brief(
        **{
            slot: BriefSlot(value=value, source=BriefSlotSource.USER_STATED)
            for slot, value in values.items()
        }
    )


def profile():
    from app.chat.readiness import WEBSITE_BRAND_EXTRACTOR_VERSION

    return BrandProfile(
        extractor_version=WEBSITE_BRAND_EXTRACTOR_VERSION,
        source_refs=[BrandSourceRef(snapshot_id="snapshot-1", digest="a" * 64)],
        content_digest="c" * 64,
    )


def test_new_url_is_pending_until_real_text_and_png_exist():
    readiness = compute_source_readiness(
        user_text=f"给 {URL} 做一只宣传片",
        assets=[asset()],
    )
    assert readiness.task_kind == "website_promo"
    assert readiness.capture_pending
    assert not readiness.capture_ready
    assert not readiness.text_ready
    assert not readiness.required_views_ready


def test_completed_capture_requires_readable_png_not_only_shots():
    readiness = compute_source_readiness(
        user_text=f"给 {URL} 做一只宣传片",
        assets=[asset("completed")],
        snapshots=[snapshot(views=False)],
    )
    assert readiness.capture_ready
    assert readiness.text_ready
    assert not readiness.required_views_ready


def test_full_literal_input_does_not_reask_existing_fields():
    text = (
        f"给 {URL} 做一只 60 秒、16:9、国际科技感与使命叙事、英文配音和英文字幕的品牌官网宣传片。"
    )
    brief = brief_with_user_constraints(text)
    assert brief.purpose.value == "website"
    assert brief.target_seconds.value == 60
    assert brief.narrative_mode.value == "mission_tech"
    assert "website" in brief.production_direction.value
    assert "mission_tech" in brief.production_direction.value
    assert brief.narration_language.value == "en"
    assert brief.subtitle_languages.value == ["en"]
    assert brief.aspect.value == "16:9"


def test_brand_analysis_cannot_choose_the_release_setting_for_the_user():
    from app.models.schemas import AnalyzeBrandArgs

    args = AnalyzeBrandArgs(brief=Brief(
        production_direction=BriefSlot(value="Promote it on the homepage", source=BriefSlotSource.INFERRED),
        purpose=BriefSlot(value="website", source=BriefSlotSource.DEFAULT),
        narrative_mode=BriefSlot(value="Customer story", source=BriefSlotSource.USER_STATED),
        target_seconds=BriefSlot(value=30, source=BriefSlotSource.DEFAULT),
        narration_language=BriefSlot(value="zh", source=BriefSlotSource.INFERRED),
    ))
    assert args.brief.production_direction.value is None
    assert args.brief.target_seconds.value is None and args.brief.narration_language.value is None
    assert args.brief.purpose.value is None
    assert args.brief.narrative_mode.value == "Customer story"


def test_failed_capture_never_becomes_brand_ready():
    readiness = compute_source_readiness(
        user_text=f"给 {URL} 做一只宣传片",
        assets=[asset("failed")],
        creative_state=CreativeState(brand_profile=profile()),
    )
    assert readiness.capture_failed
    assert not readiness.brand_profile_ready


def test_non_website_promo_does_not_inherit_website_gate():
    readiness = compute_source_readiness(
        user_text="把这段采访剪成 60 秒高光",
        creative_state=CreativeState(brief=complete_brief(), brand_profile=profile()),
    )
    assert readiness.task_kind == "generic"


def test_old_rows_tolerate_null_optional_brief_fields():
    brief = Brief.model_validate(
        {
            "topic": {"value": "Existing", "source": "user-stated"},
            "purpose": None,
            "subtitle_languages": None,
        }
    )
    assert brief.topic.value == "Existing"
    assert brief.purpose.value is None
    assert brief.subtitle_languages.value is None


def round_assembly(text, *, assets, snapshots=(), state=None, pending=None, material_pending=False):
    from app.agents.tool_loop import ContextSnapshot
    from app.chat.prompts import assemble_video_round
    from app.chat.editor import EDITOR_TOOLS
    from app.chat.turn_tools import PLAN_TOOLS, _video_material_tools

    resources = tuple(
        [("asset:1", item) for item in assets] + [("snapshot:1", item) for item in snapshots]
    )
    return assemble_video_round(
        {
            "tools": [*PLAN_TOOLS, *_video_material_tools(), *EDITOR_TOOLS],
            "drafts": (),
            "snapshot": ContextSnapshot(
                "evidence", frozenset(key for key, _ in resources), resources=resources
            ),
            "mode": "plan",
            "user_text": text,
            "creative_state": state,
            "pending_question": pending,
            "material_pending": material_pending,
        }
    )


def test_website_creation_requires_real_source_and_leaves_method_to_agent():
    text = f"给 {URL} 做一只宣传片"
    waiting = round_assembly(text, assets=[asset()])
    names = {tool.name for tool in waiting.tools}
    assert {"ask_user", "capture_web", "prepare_video_materials"} <= names
    assert "configure_timeline" in names
    assert not json.loads(waiting.context)["source_readiness"]["required_views_ready"]
    captured = {**asset("completed"), "text_snapshot_id": "snapshot-1"}
    source = {**snapshot(), "canonical_url": None}
    ready = round_assembly(text, assets=[captured], snapshots=[source], material_pending=True)
    assert json.loads(ready.context)["available_sources"][0]["snapshot_id"] == "snapshot-1"
    ready_names = {tool.name for tool in ready.tools}
    assert {"configure_timeline", "ask_user", "prepare_video_materials", "capture_web"} <= ready_names
    assert "analyze_brand" not in ready_names
    from app.chat.turn_tools import PLAN_READ_TOOLS
    plan_read_names = {tool.name for tool in PLAN_READ_TOOLS}
    assert {"read_web_page", "search_web"} <= plan_read_names
    assert "get_web_page" not in plan_read_names
    assert "analyze_brand" not in plan_read_names
    assert "required_next_action" not in ready.context and "bound_skill_method" not in ready.context


def test_round_projection_preserves_user_constraints_and_brand_evidence():
    text = (
        f"给 {URL} 做一只 60 秒、16:9、国际科技感与使命叙事、英文配音和英文字幕的品牌官网宣传片。"
    )
    brief = brief_with_user_constraints(text)
    ready = round_assembly(
        text,
        assets=[asset("completed")],
        snapshots=[snapshot()],
        state=CreativeState(brief=brief, brand_profile=profile()),
    )
    facts = json.loads(ready.context)
    assert "configure_timeline" in {tool.name for tool in ready.tools}
    assert facts["creative_state"]["brand_profile"]["extractor_version"] == "website-brand-v1"
    assert "AVAILABLE VIDEO ROUTES" not in ready.system
    assert "promo-video" not in ready.system


def test_open_website_question_stays_pending_across_a_new_round():
    from app.models.tables import Message

    question = Message(id=uuid4(), role="assistant", content="请选择制作要求。",
                       question={"kind": "question", "items": [{"slot": "aspect"}]})
    waiting = round_assembly(
        f"给 {URL} 做一只宣传片", assets=[asset("completed")], snapshots=[snapshot()],
        state=CreativeState(brand_profile=profile()), pending=question,
    )
    assert {"configure_timeline", "ask_user"} <= {tool.name for tool in waiting.tools}
    assert json.loads(waiting.context)["pending_question"]["items"] == [{"slot": "aspect"}]
    assert "working_draft_recovery" not in waiting.context


def test_non_website_round_keeps_existing_path():
    ordinary = round_assembly("Make a video from the attached interview", assets=[])
    assert "configure_timeline" in {tool.name for tool in ordinary.tools}
    assert "design_video" not in {tool.name for tool in ordinary.tools}


@pytest.mark.asyncio
async def test_brand_agent_receives_real_png_and_server_preserves_evidence(monkeypatch):
    from uuid import uuid4

    from app.models.schemas import (
        BrandColor,
        BrandTagline,
        BrandTypography,
        MediaInput,
        MediaInputType,
    )
    from app.models.tables import SourceSnapshot
    from app.providers.llm.base import LLMError
    from app.tools.video.brand import analyze_brand
    from app.tools.video.brand_agent import BrandProfileExtraction, brand_profile_agent

    source = SourceSnapshot(
        id=uuid4(),
        owner_id=uuid4(),
        kind="web",
        digest="a" * 64,
        storage_key="sources/page.json",
        meta={
            "canonical_url": URL,
            "lines": [
                {"line_id": "line_0000", "text": "Citations should be as universal as hashtags."}
            ],
            "views": snapshot()["views"],
        },
    )
    extraction = BrandProfileExtraction(
        positioning="Universal citation infrastructure",
        taglines=[BrandTagline(text="A paraphrase that must not survive", line_ids=["line_0000"])],
        colors=[BrandColor(value="#DC0000", source="css", confidence="confirmed")],
        typography=[BrandTypography(candidate="Inter", source="css", confidence="confirmed")],
    )

    class FakeClient:
        def __init__(self):
            self.messages = None

        async def generate_stream(self, *, messages, response_model, **kwargs):
            self.messages = messages
            return extraction

    fake = FakeClient()
    monkeypatch.setattr(brand_profile_agent, "client", fake)
    monkeypatch.setattr(
        "app.tools.video.brand._matching_web_snapshots", lambda **kwargs: _async_value([source])
    )

    async def no_images_needed(*args, **kwargs):
        raise AssertionError("media loader must be replaced for this fake-provider test")

    monkeypatch.setattr(
        "app.tools.video.design._view_media_inputs",
        lambda *args, **kwargs: _async_value(
            [
                MediaInput(
                    type=MediaInputType.IMAGE,
                    mime="image/png",
                    data_url="data:image/png;base64,iVBORw0KGgo=",
                )
            ]
        ),
    )
    result, facts = await analyze_brand(
        owner_id=source.owner_id,
        project_id=uuid4(),
        user_text=f"给 {URL} 做一只宣传片",
        brief=Brief(),
    )
    assert facts["media_files"] == 1
    assert [message["role"] for message in fake.messages] == ["system", "user"]
    parts = fake.messages[1]["content"]
    assert sum(part.get("type") == "image_url" for part in parts) == 1
    assert "Citations should be as universal as hashtags." in parts[-1]["text"]
    assert result.taglines[0].text == "Citations should be as universal as hashtags."
    assert result.typography[0].candidate == "接近 Inter"
    assert result.typography[0].confidence == "inferred"
    assert result.colors[0].value == "#DC0000"
    assert result.colors[0].confidence == "inferred"
    assert result.creative_direction.provenance == "inferred"
    assert result.source_refs[0].digest == source.digest

    class FailedClient:
        async def generate(self, **kwargs):
            raise LLMError("fake provider failure")

    monkeypatch.setattr(brand_profile_agent, "client", FailedClient())
    try:
        await analyze_brand(
            owner_id=source.owner_id,
            project_id=uuid4(),
            user_text=f"给 {URL} 做一只宣传片",
            brief=Brief(),
        )
    except LLMError:
        pass
    else:
        raise AssertionError("provider failure must not produce a BrandProfile")


async def _async_value(value):
    return value


@pytest.mark.asyncio
async def test_analyze_brand_keeps_page_local_citations(monkeypatch):
    from types import SimpleNamespace
    from unittest.mock import AsyncMock

    from app.models.schemas import MediaInput
    from app.models.tables import SourceSnapshot
    from app.tools.video.brand import analyze_brand
    from app.tools.video.brand_agent import BrandProfileExtraction, brand_profile_agent

    slogan = "Good times, well measured."
    review = "Yeah. I’d pay again."
    owner = uuid4()
    pages = [
        SourceSnapshot(
            id=uuid4(), owner_id=owner, kind="web", digest=digest * 64,
            meta={"canonical_url": url, "views": snapshot()["views"],
                  "lines": [{"line_id": "line_0002", "text": text}]},
        )
        for digest, url, text in [
            ("a", "https://abvy.app", slogan),
            ("b", "https://apps.apple.com/app/abvy", review),
        ]
    ]
    monkeypatch.setattr("app.tools.video.brand._matching_web_snapshots", AsyncMock(return_value=pages))
    png = MediaInput(type="image", mime="image/png", data_url="data:image/png;base64,iVBORw0KGgo=")
    monkeypatch.setattr("app.tools.video.design._view_media_inputs", AsyncMock(return_value=[png, png]))
    generate = AsyncMock(return_value=BrandProfileExtraction(
        taglines=[
            {"text": "Paraphrase", "line_ids": ["w1:line_0002"]},
            {"text": slogan, "line_ids": ["line_0002"]},
            {"text": "Another paraphrase", "line_ids": ["w2:line_0002"]},
        ],
        claims=[
            {"text": review, "kind": "fact", "line_ids": ["line_0002"]},
            {"text": "Unsupported claim", "kind": "fact", "line_ids": ["w3:line_0002"]},
        ],
    ))
    monkeypatch.setattr(brand_profile_agent, "client", SimpleNamespace(generate_stream=generate))
    profile, _ = await analyze_brand(
        owner_id=owner, project_id=uuid4(), brief=Brief(),
        user_text="介绍 https://abvy.app 和 https://apps.apple.com/app/abvy",
    )
    prompt = generate.await_args.kwargs["messages"][1]["content"][-1]["text"]
    assert '"line_id": "w1:line_0002"' in prompt and '"line_id": "w2:line_0002"' in prompt
    assert [ref.line_ids for ref in profile.source_refs] == [["w1:line_0002"], ["w2:line_0002"]]
    assert [t.text for t in profile.taglines] == [slogan, slogan, review]
    assert [t.line_ids for t in profile.taglines] == [
        ["w1:line_0002"], ["w1:line_0002"], ["w2:line_0002"],
    ]
    assert profile.claims[0].line_ids == ["w2:line_0002"] and profile.claims[0].kind == "fact"
    assert profile.claims[1].line_ids == [] and profile.claims[1].kind == "inferred"
    assert all(page.meta["lines"][0]["line_id"] == "line_0002" for page in pages)


def test_unrelated_single_snapshot_and_obsolete_extractor_never_ready():
    unrelated = compute_source_readiness(
        user_text="给 https://new.example/ 做一只宣传片",
        snapshots=[snapshot()],
        creative_state=CreativeState(
            brief=complete_brief(),
            brand_profile=profile(),
        ),
    )
    assert not unrelated.brand_profile_ready

    obsolete = profile().model_copy(update={"extractor_version": "obsolete-v0"})
    stale = compute_source_readiness(
        user_text=f"给 {URL} 做一只宣传片",
        snapshots=[snapshot()],
        creative_state=CreativeState(
            brief=complete_brief(),
            brand_profile=obsolete,
        ),
    )
    assert not stale.brand_profile_ready


def test_only_latest_snapshot_digest_satisfies_brand_readiness():
    older = snapshot()
    older["captured_at"] = "2026-01-01T00:00:00+00:00"
    latest = snapshot()
    latest["captured_at"] = "2026-02-01T00:00:00+00:00"
    latest["digest"] = "b" * 64

    stale_state = CreativeState(
        brief=complete_brief(),
        brand_profile=profile(),
    )
    stale = compute_source_readiness(
        user_text=f"给 {URL} 做一只宣传片",
        snapshots=[older, latest],
        creative_state=stale_state,
    )
    assert not stale.brand_profile_ready

    current_profile = profile().model_copy(update={
        "source_refs": [BrandSourceRef(snapshot_id="snapshot-1", digest="b" * 64)]
    })
    ready = compute_source_readiness(
        user_text=f"给 {URL} 做一只宣传片",
        snapshots=[older, latest],
        creative_state=CreativeState(
            brief=complete_brief(),
            brand_profile=current_profile,
        ),
    )
    assert ready.brand_profile_ready


def test_every_requested_page_needs_text_and_a_readable_view():
    other_url = "https://other.example/"
    missing_view = snapshot()
    missing_view["snapshot_id"] = "snapshot-2"
    missing_view["canonical_url"] = other_url
    missing_view["views"] = []
    readiness = compute_source_readiness(
        user_text=f"给 {URL} 和 {other_url} 做一只宣传片",
        snapshots=[snapshot(), missing_view],
        creative_state=CreativeState(
            brief=complete_brief(),
            brand_profile=profile(),
        ),
    )
    assert readiness.text_ready
    assert not readiness.required_views_ready
    assert not readiness.brand_profile_ready


def test_brand_extraction_normalizes_observed_provider_dialects():
    from app.tools.video.brand_agent import BrandProfileExtraction

    extraction = BrandProfileExtraction.model_validate({
        "positioning_and_claims": [{
            "claim": "Evidence-backed short-form media",
            "kind": "source_fact",
            "basis": {"text": "Building the Global Standard", "line_ids": ["line_0000"]},
        }],
        "typography_candidates": [{
            "candidate": "Inter",
            "weight": "700",
            "confidence": "high",
            "source": "visual",
        }],
        "logo_wordmark_icon_assets": [{"asset": "LegitEvi wordmark", "view_ids": ["view-0"]}],
        "taglines": ["Citations should be as universal as hashtags."],
        "colors": [{
            "hex": "#DC0000",
            "name": "brand red",
            "confidence": "high",
            "source": "visual",
        }],
        "creative_direction": "Restrained minimal technology",
        "unknowns": [{"item": "Exact font is not confirmed"}],
        "conflicts": [{"issue": "CSS is unavailable"}],
    })
    assert extraction.positioning == "Evidence-backed short-form media"
    assert extraction.claims[0].kind == "fact"
    assert extraction.claims[0].line_ids == ["line_0000"]
    assert extraction.typography[0].candidate == "Inter"
    assert extraction.typography[0].confidence == "inferred"
    assert extraction.brand_assets[0].kind == "wordmark"
    assert extraction.taglines[0].text == "Citations should be as universal as hashtags."
    assert extraction.colors[0].value == "#DC0000"
    assert extraction.colors[0].confidence == "inferred"
    assert extraction.creative_direction.summary == "Restrained minimal technology"
    assert extraction.creative_direction.provenance == "inferred"
    assert extraction.unknowns == ["Exact font is not confirmed"]
    assert extraction.conflicts == ["CSS is unavailable"]


def test_visual_color_snaps_to_measured_dominant_brand_red():
    import io
    from uuid import uuid4

    from PIL import Image

    from app.models.schemas import MediaInput, MediaInputType
    from app.models.tables import SourceSnapshot
    from app.tools.video.brand import (
        _dominant_color_evidence,
        build_brand_profile,
    )
    from app.tools.video.brand_agent import BrandProfileExtraction

    buffer = io.BytesIO()
    Image.new("RGB", (100, 100), "#DC0000").save(buffer, format="PNG")
    media = MediaInput(
        type=MediaInputType.IMAGE,
        mime="image/png",
        data_url="data:image/png;base64," + __import__("base64").b64encode(
            buffer.getvalue()
        ).decode("ascii"),
    )
    palette = _dominant_color_evidence([media])
    assert palette[0]["value"] == "#DC0000"
    assert palette[0]["pixel_share"] == 1.0

    source = SourceSnapshot(
        id=uuid4(),
        owner_id=uuid4(),
        kind="web",
        digest="a" * 64,
        storage_key="sources/page.json",
        meta={
            "canonical_url": URL,
            "lines": [{"line_id": "line_0000", "text": "Evidence"}],
            "views": snapshot()["views"],
        },
    )
    ref = BrandSourceRef(snapshot_id="snapshot-1", digest=source.digest)
    extraction = BrandProfileExtraction(
        colors=[{
            "value": "#E32636",
            "role": "primary",
            "source": "visual",
            "confidence": "inferred",
        }]
    )
    result = build_brand_profile(
        extraction,
        snapshots=[source],
        source_refs=[ref],
        color_evidence=palette,
    )
    assert result.colors[0].value == "#DC0000"
    assert result.colors[0].source == "visual"
    assert result.colors[0].confidence == "inferred"

    without_model_color = build_brand_profile(
        BrandProfileExtraction(),
        snapshots=[source],
        source_refs=[ref],
        color_evidence=palette,
    )
    assert without_model_color.colors[0].value == "#DC0000"
    assert without_model_color.colors[0].role == "accent"
    assert without_model_color.colors[0].confidence == "inferred"


def test_saturated_accent_survives_antialiasing_and_frequency_cap():
    import io

    from PIL import Image

    from app.models.schemas import MediaInput, MediaInputType
    from app.tools.video.brand import _dominant_color_evidence, _measured_color

    image = Image.new("RGB", (100, 100), "#FFFFFF")
    for y in range(10):
        for x in range(10):
            image.putpixel((x, y), (220, 0, 0))
    for y in range(10, 15):
        for x in range(10):
            image.putpixel((x, y), (222, 0, 0))
    buffer = io.BytesIO()
    image.save(buffer, format="PNG")
    media = MediaInput(
        type=MediaInputType.IMAGE,
        mime="image/png",
        data_url="data:image/png;base64," + __import__("base64").b64encode(
            buffer.getvalue()
        ).decode("ascii"),
    )
    palette = _dominant_color_evidence([media])
    assert any(item["value"] == "#DC0000" for item in palette)
    assert _measured_color("#E32636", palette) == "#DC0000"


def test_css_color_facts_do_not_confirm_font_without_font_family():
    from app.models.tables import SourceSnapshot
    from app.tools.video.brand import build_brand_profile
    from app.tools.video.brand_agent import BrandProfileExtraction

    source = SourceSnapshot(
        id=uuid4(),
        owner_id=uuid4(),
        kind="web",
        digest="a" * 64,
        storage_key="sources/page.json",
        meta={
            "css_facts": {"colors": ["#DC0000"]},
            "lines": [{"line_id": "line_0000", "text": "Evidence"}],
        },
    )
    extraction = BrandProfileExtraction.model_validate({
        "typography": [{"candidate": "Inter", "source": "css", "confidence": "confirmed"}]
    })
    ref = BrandSourceRef(snapshot_id=str(source.id), digest=source.digest)
    result = build_brand_profile(extraction, snapshots=[source], source_refs=[ref])
    assert result.typography[0].candidate == "接近 Inter"
    assert result.typography[0].source == "visual"
    assert result.typography[0].confidence == "inferred"

    source.meta = {"css_facts": {"font_family": "Inter"}}
    confirmed = build_brand_profile(extraction, snapshots=[source], source_refs=[ref])
    assert confirmed.typography[0].candidate == "Inter"
    assert confirmed.typography[0].source == "css"
    assert confirmed.typography[0].confidence == "confirmed"


def test_website_round_excludes_unrelated_project_resources():
    unrelated = asset()
    unrelated["url"] = "https://unrelated.example/"
    unrelated["meta"]["capture_url"] = unrelated["url"]
    assembly = round_assembly(
        f"给 {URL} 做一只宣传片",
        assets=[asset(), unrelated],
    )
    assert "unrelated.example" not in assembly.context
    assert not assembly.include_project_context


def test_bare_domain_matches_www_captured_snapshot_for_readiness_and_creation():
    from app.chat.readiness import canonical_url

    assert canonical_url("https://oxvalue.ai") == canonical_url("https://www.oxvalue.ai/")
    assert canonical_url("https://agent.oxvalue.ai") != canonical_url("https://oxvalue.ai")

    bare_url = URL.replace("https://www.", "https://")
    www_url = URL if "://www." in URL else URL.replace("https://", "https://www.")
    www_asset = {**asset(), "url": www_url, "meta": {**asset()["meta"], "capture_url": www_url}}
    www_snap = {**snapshot(), "canonical_url": www_url}

    readiness = compute_source_readiness(
        user_text=f"给 {bare_url} 做一只宣传片",
        assets=[www_asset],
        snapshots=[www_snap],
    )
    assert readiness.text_ready is True
    assert readiness.required_views_ready is True
    assert readiness.capture_ready is True

    assembly = round_assembly(
        f"给 {bare_url} 做一只宣传片",
        assets=[www_asset],
        snapshots=[www_snap],
    )
    assert "configure_timeline" in {tool.name for tool in assembly.tools}


def test_two_large_web_captures_keep_addressable_views_within_prompt_budget():
    from app.chat.prompts import _source_creation_facts

    captures = []
    for page in range(2):
        captures.append(("", {"kind": "web", "snapshot_id": f"capture-{page}", "brand_colors": {"canvas_bg": "#cccccc"},
                              "views": [{"view_id": f"view-{i}", "width": 1440, "height": 810,
                                         "targets": [{"id": f"el-{j}", "label": "元素标签" * 25} for j in range(48)]}
                                        for i in range(16)]}))
    facts = _source_creation_facts(captures)
    assert len(json.dumps(facts, ensure_ascii=False).encode()) <= 14_500
    assert [f["snapshot_id"] for f in facts] == ["capture-0", "capture-1"]
    for fact in facts:
        assert len(fact["views"]) == 16 and fact["brand_colors"]["canvas_bg"] == "#cccccc"
        assert all(v["targets"][0]["element_id"] == "el-0" and v["width"] == 1440 for v in fact["views"])


def test_recordings_and_additional_sources_share_one_prompt_budget():
    from app.chat.prompts import _source_creation_facts

    clips = [("", {"snapshot_id":str(i), "kind":"video", "width":1440, "height":810,
                   "web_snapshot_id":"page", "title":"示例"*180}) for i in range(175)]
    others = [("", {"snapshot_id":"cover", "kind":"image"})]
    facts = _source_creation_facts(clips, others)
    assert len(json.dumps(facts, ensure_ascii=False).encode()) <= 14_500
    assert facts[-1] == {"snapshot_id":"cover", "kind":"image"}


@pytest.mark.asyncio
async def test_prepare_video_materials_preserves_succeeded_urls_when_another_fails(monkeypatch):
    from contextlib import asynccontextmanager
    from types import SimpleNamespace
    from unittest.mock import AsyncMock

    from app.models.tables import AssetStatus, AssetType
    from app.tools.video import design as design_mod
    from app.tools.video import preparation as prep_mod
    from app.pipeline import assets as assets_mod

    owner_id, project_id = uuid4(), uuid4()
    reddit_url = "https://www.reddit.com/r/SideProject/comments/1yc85sj/demo/"
    abvy_url = "https://abvy.app/"
    failed_asset = SimpleNamespace(
        id=uuid4(),
        type=AssetType.WEB_PAGE,
        processing_status=AssetStatus.FAILED,
        processing_error="dns resolved to internal address: www.reddit.com -> 2001::1",
        meta={"capture_url": reddit_url},
    )
    ready_asset = SimpleNamespace(
        id=uuid4(),
        type=AssetType.WEB_PAGE,
        processing_status=AssetStatus.COMPLETED,
        processing_error=None,
        meta={"capture_url": abvy_url, "shots": [{"storage_key": "k.png"}]},
    )
    web_snap = SimpleNamespace(
        id=uuid4(),
        kind="web",
        digest="a" * 64,
        meta={"url": abvy_url, "views": []},
        duration_ticks=None,
        asset_id=ready_asset.id,
    )

    class _FakeScalars:
        def __init__(self, rows):
            self._rows = rows

        def all(self):
            return self._rows

    class _FakeDB:
        async def scalars(self, _query):
            return _FakeScalars([failed_asset, ready_asset])

        async def commit(self):
            return None

    @asynccontextmanager
    async def _fake_session():
        yield _FakeDB()

    monkeypatch.setattr(design_mod, "AsyncSessionLocal", _fake_session)
    monkeypatch.setattr(assets_mod, "create_web_page_assets_committed_from_urls", AsyncMock())
    monkeypatch.setattr(design_mod, "_ready_web_pages", AsyncMock(return_value=[ready_asset]))
    monkeypatch.setattr(design_mod, "snapshot_web_asset", AsyncMock(return_value=web_snap))
    monkeypatch.setattr(prep_mod, "snapshot_web_image_resources", AsyncMock(return_value=[]))
    monkeypatch.setattr(design_mod, "_view_facts", lambda _pages: [])
    monkeypatch.setattr(design_mod, "_view_media_inputs", AsyncMock(return_value=[]))
    monkeypatch.setattr(design_mod, "_fixed_media_inputs", AsyncMock(return_value=[]))
    monkeypatch.setattr(prep_mod, "canonical_resource", lambda snap, target=None: {"snapshot_id": str(snap.id), "kind": snap.kind})

    args = SimpleNamespace(
        material_reads=None,
        asset_offset=None,
        material_asset_ids=[],
        material_urls=[reddit_url, abvy_url],
        material_output_ids=[],
        material_music_ids=[],
        material_targets=[],
        viewport=None,
        video_observation="representative_frames",
    )
    facts, _images = await design_mod.prepare_video_materials(
        owner_id=owner_id, project_id=project_id, args=args,
    )
    assert len(facts["resources"]) == 1
    assert facts["resources"][0]["snapshot_id"] == str(web_snap.id)
    assert facts["failed_web_urls"] == [
        {"url": reddit_url, "error": "dns resolved to internal address: www.reddit.com -> 2001::1"}
    ]

    # When ALL requested URLs fail, still raise DesignError with exact failure details.
    monkeypatch.setattr(design_mod, "_ready_web_pages", AsyncMock(return_value=[]))
    with pytest.raises(design_mod.DesignError, match="www.reddit.com"):
        await design_mod.prepare_video_materials(
            owner_id=owner_id, project_id=project_id, args=args,
        )


def test_native_png_trims_transparent_outer_margin_preserving_alpha():
    import io

    from PIL import Image

    from app.tools.research.capture import _native_png

    im = Image.new("RGBA", (200, 100), (200, 220, 230, 0))
    for x in range(8, 192):
        for y in range(8, 92):
            im.putpixel((x, y), (20, 16, 14, 255))
    buf = io.BytesIO()
    im.save(buf, format="PNG")
    asset = _native_png(buf.getvalue(), {"url": "https://example.com/widget.webp", "role": "ui_asset", "title": "Widget"})
    assert asset.has_alpha is True
    assert (asset.width, asset.height) == (184, 84)
    decoded = Image.open(io.BytesIO(asset.png))
    assert decoded.size == (184, 84)
    assert decoded.getpixel((0, 0))[3] == 255
