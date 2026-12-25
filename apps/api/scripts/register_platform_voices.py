"""Idempotently promote designed voices and register curated platform studio voices.

Usage:
    PYTHONPATH=. uv run --directory apps/api python scripts/register_platform_voices.py
"""

from __future__ import annotations

import asyncio
from uuid import NAMESPACE_URL, uuid5

from sqlalchemy import select

from app.models.database import AsyncSessionLocal
from app.models.tables import Voice
from app.pipeline.voices import voice_reference_key
from app.providers import storage
from app.providers import voice as voice_provider

CURATED_STOCK_VOICES: list[dict] = [
    {
        "provider_voice_id": "Chinese (Mandarin)_Reliable_Executive",
        "name": "沉稳高管 · 商业汇报男声",
        "description": "沉稳可靠的中年男性高管旁白，标准普通话，吐字扎实克制，适合商业汇报、季度复盘与深度洞察。",
        "languages": ["zh"],
        "gender": "male",
        "age_band": "mid_adult",
        "pacing": "measured",
        "tone_tags": ["authoritative", "executive", "calm", "trustworthy", "business"],
        "compatible_styles": ["institutional_dark", "swiss_paper", "vox_editorial"],
        "use_for": ["商业汇报", "高管总结", "行业洞察", "数据解读"],
        "avoid": ["搞笑娱乐", "夸张带货"],
        "preview_text": "真正的增长，从来不是把所有指标都拉满，而是把最关键的那一步做到极致。",
    },
    {
        "provider_voice_id": "Chinese (Mandarin)_Male_Announcer",
        "name": "磁性纪实 · 科普纪录男声",
        "description": "富有磁性的专业纪实男声，咬字清晰且具权威感，适合硬核科普、纪录片与技术解析。",
        "languages": ["zh"],
        "gender": "male",
        "age_band": "mid_adult",
        "pacing": "measured",
        "tone_tags": ["documentary", "magnetic", "clear", "authoritative", "science"],
        "compatible_styles": ["vox_editorial", "institutional_dark", "editorial_paper"],
        "use_for": ["硬核科普", "纪录片", "科技解析", "品牌宣言"],
        "avoid": ["轻松闺蜜闲聊"],
        "preview_text": "当你往黑咖啡里倒下一勺牛奶，宇宙里最不可逆的法则，就已经在你眼前展开了。",
    },
    {
        "provider_voice_id": "Chinese (Mandarin)_Gentleman",
        "name": "温润书房 · 知识讲述男声",
        "description": "温润磁性的青年书房男声，节奏舒展自然，像老友在灯下拆解一个迷人的想法，适合手绘科普与人文随笔。",
        "languages": ["zh"],
        "gender": "male",
        "age_band": "young_adult",
        "pacing": "moderate",
        "tone_tags": ["warm", "gentle", "intellectual", "storyteller", "calm"],
        "compatible_styles": ["editorial_paper", "vox_editorial", "swiss_paper"],
        "use_for": ["手绘科普", "知识讲解", "设计美学", "人物随笔"],
        "avoid": ["高燃硬广"],
        "preview_text": "很多时候，把一个复杂概念讲清楚的秘诀，不是堆更多术语，而是找到那个让人会心一笑的切口。",
    },
    {
        "provider_voice_id": "Chinese (Mandarin)_Radio_Host",
        "name": "深夜电台 · 走心故事男声",
        "description": "带温度与呼吸感的青年电台男声，流畅松弛引人入胜，适合品牌故事、创作者独白与生活方式短片。",
        "languages": ["zh"],
        "gender": "male",
        "age_band": "young_adult",
        "pacing": "measured",
        "tone_tags": ["poetic", "warm", "conversational", "late-night", "grounded"],
        "compatible_styles": ["editorial_paper", "founder_story", "vlog"],
        "use_for": ["品牌故事", "走心独白", "生活方式", "Vlog旁白"],
        "avoid": ["硬核财报播报"],
        "preview_text": "城市安静下来以后，那些白天来不及细想的念头，才慢慢显露出它本来的轮廓。",
    },
    {
        "provider_voice_id": "Chinese (Mandarin)_News_Anchor",
        "name": "知性主笔 · 财经解析女声",
        "description": "干练利落、吐字清晰的知性女声，节奏明快而克制，适合商业拆解、财经数据与专业科普。",
        "languages": ["zh"],
        "gender": "female",
        "age_band": "mid_adult",
        "pacing": "moderate",
        "tone_tags": ["crisp", "editorial", "analytical", "authoritative", "professional"],
        "compatible_styles": ["swiss_paper", "vox_editorial", "institutional_dark"],
        "use_for": ["财经商业", "数据分析", "专业科普", "产品评测"],
        "avoid": ["撒娇甜宠"],
        "preview_text": "把时间拉长到三年来看，决定胜负的往往不是起步速度，而是每一次迭代背后的工程复利。",
    },
    {
        "provider_voice_id": "Chinese (Mandarin)_Wise_Women",
        "name": "阅历叙事 · 人文记录女声",
        "description": "富有阅历与抒情质感的成熟女声，从容细腻，适合人文纪实、品牌温度片与美学思考。",
        "languages": ["zh"],
        "gender": "female",
        "age_band": "mid_adult",
        "pacing": "measured",
        "tone_tags": ["warm", "lyrical", "thoughtful", "documentary", "human"],
        "compatible_styles": ["editorial_paper", "documentary", "founder_story"],
        "use_for": ["人文纪实", "品牌故事", "美学随笔", "手绘短片"],
        "avoid": ["快节奏促销"],
        "preview_text": "真正打动人的作品，从来不需要声嘶力竭地证明自己，它只是安静地把真实放到你面前。",
    },
    {
        "provider_voice_id": "Chinese (Mandarin)_Warm_Bestie",
        "name": "清脆灵动 · 现代种草女声",
        "description": "温暖清脆、现代亲和的青年女声，节奏轻快有活力，适合消费品宣传、App演示与社交种草。",
        "languages": ["zh"],
        "gender": "female",
        "age_band": "young_adult",
        "pacing": "brisk",
        "tone_tags": ["bright", "friendly", "conversational", "crisp", "modern"],
        "compatible_styles": ["product_launch", "ad_hook", "creator_commentary", "vlog"],
        "use_for": ["产品发布", "App演示", "社交种草", "轻快口播"],
        "avoid": ["沉重历史纪录片"],
        "preview_text": "把最繁琐的步骤藏在背后，留给你的，只剩点一下就能直接出片的顺手体验。",
    },
    {
        "provider_voice_id": "English_Graceful_Lady",
        "name": "Grace · British Editorial Female",
        "description": "Refined, warm British female narrator with clear articulation and effortless poise for essays, design, and science explainers.",
        "languages": ["en"],
        "gender": "female",
        "age_band": "mid_adult",
        "pacing": "measured",
        "tone_tags": ["british", "graceful", "editorial", "warm", "clear"],
        "compatible_styles": ["editorial_paper", "swiss_paper", "vox_editorial"],
        "use_for": ["science explainer", "editorial essay", "design film", "cultural documentary"],
        "avoid": ["hard-sell promo"],
        "preview_text": "Good design rarely shouts; it clears away the noise until the single idea that matters stands on its own.",
    },
    {
        "provider_voice_id": "English_Deep-VoicedGentleman",
        "name": "Sterling · Deep Cinema Baritone",
        "description": "Deep, grounded baritone with measured cinematic authority for flagship product keynotes, manifestos, and architectural films.",
        "languages": ["en"],
        "gender": "male",
        "age_band": "mid_adult",
        "pacing": "slow",
        "tone_tags": ["baritone", "deep", "authoritative", "cinematic", "institutional"],
        "compatible_styles": ["institutional_dark", "product_launch", "documentary"],
        "use_for": ["product launch", "keynote manifesto", "cinematic brand film", "documentary"],
        "avoid": ["casual vlog"],
        "preview_text": "Every breakthrough begins as a quiet shift in how we see the ordinary, long before the world catches up.",
    },
]


def _build_search_text(item: dict) -> str:
    parts = [
        item["name"],
        item.get("description") or "",
        " ".join(item.get("languages") or []),
        item.get("gender") or "",
        item.get("pacing") or "",
        " ".join(item.get("tone_tags") or []),
        " ".join(item.get("compatible_styles") or []),
        " ".join(item.get("use_for") or []),
    ]
    return " ".join(p.strip() for p in parts if p and p.strip())


async def main() -> None:
    async with AsyncSessionLocal() as db:
        # 1. Promote any owner-scoped minimax_design voice with valid reference audio to platform/curated.
        designed_user_rows = (
            await db.execute(
                select(Voice).where(
                    Voice.source_kind == "minimax_design",
                    Voice.status != "archived",
                    Voice.scope != "platform",
                )
            )
        ).scalars().all()
        promoted = 0
        for row in designed_user_rows:
            if row.reference_audio_key and await storage.exists(row.reference_audio_key):
                row.scope = "platform"
                row.status = "curated"
                row.owner_id = None
                promoted += 1
                print(f"[PROMOTED] {row.id} | {row.name} ({row.provider_voice_id})")

        # 2. Ensure all curated platform stock voices exist with real preview MP3s in storage.
        created = 0
        updated = 0
        for item in CURATED_STOCK_VOICES:
            pvid = item["provider_voice_id"]
            existing = await db.scalar(select(Voice).where(Voice.provider_voice_id == pvid).limit(1))
            if existing is not None:
                ref_key = existing.reference_audio_key or voice_reference_key(existing.id)
                if not await storage.exists(ref_key):
                    t2a = await asyncio.to_thread(
                        voice_provider.synthesize_preview_mp3,
                        item["preview_text"],
                        pvid,
                        item["languages"][0],
                    )
                    await storage.save(ref_key, t2a.audio, content_type="audio/mpeg")
                    existing.reference_audio_key = ref_key
                    existing.preview_audio_key = ref_key
                existing.scope = "platform"
                existing.status = "curated"
                existing.owner_id = None
                existing.search_text = _build_search_text(item)
                updated += 1
                print(f"[EXISTS]   {existing.id} | {existing.name} ({pvid})")
                continue

            row_id = uuid5(NAMESPACE_URL, f"rookie-platform-voice:{pvid}")
            ref_key = voice_reference_key(row_id)
            if not await storage.exists(ref_key):
                t2a = await asyncio.to_thread(
                    voice_provider.synthesize_preview_mp3,
                    item["preview_text"],
                    pvid,
                    item["languages"][0],
                )
                await storage.save(ref_key, t2a.audio, content_type="audio/mpeg")
                audio_bytes = len(t2a.audio)
                trace_id = t2a.trace_id
            else:
                audio_bytes = await storage.size(ref_key) or 0
                trace_id = None

            row = Voice(
                id=row_id,
                owner_id=None,
                scope="platform",
                status="curated",
                source_kind="minimax_stock",
                name=item["name"],
                description=item["description"],
                design_prompt=None,
                languages=item["languages"],
                gender=item["gender"],
                age_band=item["age_band"],
                pacing=item["pacing"],
                tone_tags=item["tone_tags"],
                compatible_styles=item["compatible_styles"],
                use_for=item["use_for"],
                avoid=item["avoid"],
                search_text=_build_search_text(item),
                provider="minimax",
                provider_voice_id=pvid,
                reference_audio_key=ref_key,
                preview_audio_key=ref_key,
                use_count=0,
                is_favorite=False,
                meta={
                    "preview_text": item["preview_text"],
                    "audio_bytes": audio_bytes,
                    "tts_model": voice_provider.tts_model(),
                    **({"trace_id": trace_id} if trace_id else {}),
                },
            )
            db.add(row)
            created += 1
            print(f"[CREATED]  {row.id} | {row.name} ({pvid}) | {audio_bytes} bytes")

        await db.commit()
        total = len((await db.execute(select(Voice).where(Voice.scope == "platform", Voice.status == "curated"))).scalars().all())
        print(f"\nDONE: promoted={promoted}, created={created}, updated={updated}, total_platform_curated={total}")


if __name__ == "__main__":
    asyncio.run(main())
