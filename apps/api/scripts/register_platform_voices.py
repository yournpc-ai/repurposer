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
        "name": "沉稳中音男声",
        "description": "厚实稳重的中年男性中低音，标准普通话，吐字扎实、收尾利落、克制不浮夸。",
        "languages": ["zh"],
        "gender": "male",
        "age_band": "mid_adult",
        "pacing": "measured",
        "tone_tags": ["steady", "grounded", "calm", "mid-low", "clear"],
        "compatible_styles": [],
        "use_for": [],
        "avoid": [],
        "preview_text": "真正的增长，从来不是把所有指标都拉满，而是把最关键的那一步做到极致。",
    },
    {
        "provider_voice_id": "Chinese (Mandarin)_Male_Announcer",
        "name": "低沉磁性男声",
        "description": "共鸣饱满、低沉富有磁性的成熟男声，咬字清晰稳健，带自然胸腔厚度与笃定感。",
        "languages": ["zh"],
        "gender": "male",
        "age_band": "mid_adult",
        "pacing": "measured",
        "tone_tags": ["magnetic", "deep", "resonant", "clear", "steady"],
        "compatible_styles": [],
        "use_for": [],
        "avoid": [],
        "preview_text": "当你往黑咖啡里倒下一勺牛奶，宇宙里最不可逆的法则，就已经在你眼前展开了。",
    },
    {
        "provider_voice_id": "Chinese (Mandarin)_Gentleman",
        "name": "温润青年男声",
        "description": "温润柔和、略带磁性的青年男声，语调舒展自然、不紧绷，听起来亲切像面对面聊天。",
        "languages": ["zh"],
        "gender": "male",
        "age_band": "young_adult",
        "pacing": "moderate",
        "tone_tags": ["warm", "gentle", "smooth", "natural", "calm"],
        "compatible_styles": [],
        "use_for": [],
        "avoid": [],
        "preview_text": "很多时候，把一个复杂概念讲清楚的秘诀，不是堆更多术语，而是找到那个让人会心一笑的切口。",
    },
    {
        "provider_voice_id": "Chinese (Mandarin)_Radio_Host",
        "name": "松弛电台男声",
        "description": "带微弱气声与呼吸感的青年低柔男声，语流顺滑松弛、有近耳温度感。",
        "languages": ["zh"],
        "gender": "male",
        "age_band": "young_adult",
        "pacing": "measured",
        "tone_tags": ["soft", "warm", "conversational", "breathy", "relaxed"],
        "compatible_styles": [],
        "use_for": [],
        "avoid": [],
        "preview_text": "城市安静下来以后，那些白天来不及细想的念头，才慢慢显露出它本来的轮廓。",
    },
    {
        "provider_voice_id": "Chinese (Mandarin)_News_Anchor",
        "name": "干练知性女声",
        "description": "清脆利落、咬字干脆的中音知性女声，节奏明快克制，声线干净通透、不甜腻。",
        "languages": ["zh"],
        "gender": "female",
        "age_band": "mid_adult",
        "pacing": "moderate",
        "tone_tags": ["crisp", "clean", "articulate", "poised", "brisk"],
        "compatible_styles": [],
        "use_for": [],
        "avoid": [],
        "preview_text": "把时间拉长到三年来看，决定胜负的往往不是起步速度，而是每一次迭代背后的工程复利。",
    },
    {
        "provider_voice_id": "Chinese (Mandarin)_Wise_Women",
        "name": "从容温柔女声",
        "description": "温厚柔和、带细腻呼吸感的成熟女声，吐字从容舒缓，声线沉静有余韵。",
        "languages": ["zh"],
        "gender": "female",
        "age_band": "mid_adult",
        "pacing": "measured",
        "tone_tags": ["warm", "soft", "gentle", "mature", "unhurried"],
        "compatible_styles": [],
        "use_for": [],
        "avoid": [],
        "preview_text": "真正打动人的作品，从来不需要声嘶力竭地证明自己，它只是安静地把真实放到你面前。",
    },
    {
        "provider_voice_id": "Chinese (Mandarin)_Warm_Bestie",
        "name": "清亮活力女声",
        "description": "清亮明快、元气亲和的青年女声，语速轻快、咬字灵动，自带自然笑意与轻盈感。",
        "languages": ["zh"],
        "gender": "female",
        "age_band": "young_adult",
        "pacing": "brisk",
        "tone_tags": ["bright", "lively", "friendly", "crisp", "light"],
        "compatible_styles": [],
        "use_for": [],
        "avoid": [],
        "preview_text": "把最繁琐的步骤藏在背后，留给你的，只剩点一下就能直接出片的顺手体验。",
    },
    {
        "provider_voice_id": "English_Graceful_Lady",
        "name": "Grace · Warm British Female",
        "description": "Refined, warm British female mid-register voice with crisp articulation, gentle poise, and even unhurried cadence.",
        "languages": ["en"],
        "gender": "female",
        "age_band": "mid_adult",
        "pacing": "measured",
        "tone_tags": ["british", "warm", "clear", "poised", "smooth"],
        "compatible_styles": [],
        "use_for": [],
        "avoid": [],
        "preview_text": "Good design rarely shouts; it clears away the noise until the single idea that matters stands on its own.",
    },
    {
        "provider_voice_id": "English_Deep-VoicedGentleman",
        "name": "Sterling · Deep Baritone",
        "description": "Deep, resonant male baritone with slow measured pacing, warm chest resonance, and calm grounded delivery.",
        "languages": ["en"],
        "gender": "male",
        "age_band": "mid_adult",
        "pacing": "slow",
        "tone_tags": ["baritone", "deep", "resonant", "calm", "grounded"],
        "compatible_styles": [],
        "use_for": [],
        "avoid": [],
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
                existing.name = item["name"]
                existing.description = item["description"]
                existing.languages = item["languages"]
                existing.gender = item["gender"]
                existing.age_band = item["age_band"]
                existing.pacing = item["pacing"]
                existing.tone_tags = item["tone_tags"]
                existing.compatible_styles = item["compatible_styles"]
                existing.use_for = item["use_for"]
                existing.avoid = item["avoid"]
                existing.search_text = _build_search_text(item)
                updated += 1
                print(f"[UPDATED]  {existing.id} | {existing.name} ({pvid})")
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
