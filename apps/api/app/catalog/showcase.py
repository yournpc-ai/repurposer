"""Database-backed showcase demos catalog for the Home gallery.

Rows live in ``showcase_demos`` and are ordered by ``sort_order ASC, created_at DESC``.
Adding, reordering, featuring, or hiding demos is a pure database operation —
no frontend code change or redeploy is required.
"""

from __future__ import annotations

import asyncio
import re
from pathlib import Path

import httpx
from sqlalchemy import select
from sqlalchemy.dialects.postgresql import insert as pg_insert
from sqlalchemy.ext.asyncio import AsyncSession

from app.config import settings
from app.models.tables import ShowcaseDemo
from app.providers import storage

DEMO_TOS_BASE = "https://repurposer.tos-ap-southeast-1.volces.com/demo/outputs"

# Flat 3-pillar content taxonomy (paired with Discover + category-free Templates in UI).
SHOWCASE_SECTIONS = {
    "creators": ("creators",),
    "product-ads": ("product-ads",),
    "motion-explainers": ("motion-explainers",),
}
CATEGORY_FOR_SECTION = {
    section: family for family, sections in SHOWCASE_SECTIONS.items() for section in sections
}


SHOWCASE_PRESENTATION = {
    # Curated 13 flagship demos (3 Creators + 5 Product & Ads + 5 Motion & Explainers)
    "explainers-entropy-coffee": ("Watercolor field-notebook explainer", "水彩手账绘本风科普"),
    "product-promo-raycast-launch": ("Dark keynote & live UI launch", "暗调光影发布会与真机界面"),
    "explainers-ai-video-benchmark": (
        "9:16 PDF benchmark & 3D charts",
        "9:16 研报聚焦与 3D 立体数据",
    ),
    "ads-creator-fortitude-talking-head": ("Visual talking-head", "破框与代码 B-roll 口播"),
    "product-promo-nothing-brand": ("Hardware & dot-matrix film", "硬件与点阵工业大片"),
    "ads-creator-kova-one-ad": ("9:16 performance ad", "9:16 信息流转化广告"),
    "product-promo-polymarket-walkthrough": ("Live data & UI showcase", "实录数据平台演示"),
    "ads-creator-doomscrolling-talk": (
        "16:9 editorial talking-head",
        "16:9 杂志曲线可视化口播",
    ),
    "product-promo-mira-launch": ("Light SaaS launch & 3D demo", "浅色 SaaS 发布与 3D 界面演示"),
    "explainers-lost-in-middle": ("Bilingual 3D & D3 science", "中英双语 3D 与曲线硬核科普"),
    "vlog-24-hours-montage": (
        "30s anamorphic beat montage",
        "30 秒胶片光晕高燃卡点快剪",
    ),
    "explainers-ai-attention": ("Obsidian & brass 3D science", "暗金黄铜 3D 光学机制科普"),
    "visual-craft-3d-type-sculpture": ("3D kinetic type", "3D 文字空间雕塑"),
    # Historical template-pipeline slugs kept only for scripts/produce_flagship_showcase.py compat.
    "visual-craft-motion-showreel": ("Motion study", "动态字形实验"),
    "visual-craft-split-match": ("Circular match cuts", "圆形匹配剪辑"),
    "vlog-cafe-split": ("Café film diary", "咖啡馆胶片日记"),
    "explainers-visual-talk": ("Illustrated talk", "原声图解"),
    "product-promo-flagship-launch": ("Hardware editorial", "硬件发布特写"),
}

# Published rows may still carry historical section identifiers. Translate on read
# into the 3 flat content families so upgrades never break existing operator rows.
SECTION_ALIASES = {
    # Creators (talking-head, commentary, high-energy edits, real-footage cuts)
    "visual-talks": "creators",
    "opinion-talking-head": "creators",
    "interviews": "creators",
    "talking-head": "creators",
    "travel": "creators",
    "fitness": "creators",
    "everyday": "creators",
    # Product & Ads (product launches, UI demos, brand films, performance ads)
    "beat-launch": "product-ads",
    "walkthrough": "product-ads",
    "brand-story": "product-ads",
    "performance-ads": "product-ads",
    "feed-ad": "product-ads",
    "performance-ad": "product-ads",
    "product-launch": "product-ads",
    "website": "product-ads",
    # Motion & Explainers (kinetic type, 3D motion, concepts, data stories)
    "concepts": "motion-explainers",
    "data-stories": "motion-explainers",
    "research-report": "motion-explainers",
    "motion-design": "motion-explainers",
    "visual-effects": "motion-explainers",
    "announcements": "motion-explainers",
    "opinions": "motion-explainers",
    "layered-masks": "motion-explainers",
    "split-match": "motion-explainers",
}


_PRODUCT_PROMPTS = {
    "prompt": "Make a similar video for ",
    "prompt_zh": "参考这支片子，帮我给这个产品做一支同款：",
}
_MEMORY_PROMPTS = {
    "prompt": "Turn my uploaded photos and clips into a similar cut for ",
    "prompt_zh": "用我上传的照片和素材剪一支同款，主题是：",
}
_TALK_PROMPTS = {
    "prompt": "Edit my talking-head clip in this style about ",
    "prompt_zh": "按这支片子的风格帮我精剪口播，主题是：",
}
_FOOTAGE_PROMPTS = {
    "prompt": "Cut my uploaded clips into a similar video for ",
    "prompt_zh": "用我上传的实拍素材剪一支同款，产品或主题是：",
}
_KINETIC_PROMPTS = {
    "prompt": "Make a similar kinetic film with these words: ",
    "prompt_zh": "用这几句话做一支同款动态文字短片：",
}
_DRAWING_PROMPTS = {
    "prompt": "Explain in this hand-drawn style: ",
    "prompt_zh": "用这种手绘风格讲清楚：",
}
_EXPLAINER_PROMPTS = {
    "prompt": "Explain this concept in a similar visual style: ",
    "prompt_zh": "参考这支科普片的视觉风格，帮我讲清楚：",
}
_DATA_PROMPTS = {
    "prompt": "Turn my report or data into a similar vertical video about ",
    "prompt_zh": "参考这支数据汇报片，帮我把这份材料做成竖屏讲解，主题是：",
}


DEFAULT_SHOWCASE_DEMOS: tuple[dict, ...] = (
    {
        "slug": "explainers-entropy-coffee",
        "section": "motion-explainers",
        "aspect": "16:9",
        "video_url": f"{DEMO_TOS_BASE}/explainers-entropy-coffee-8ad8b5fd.mp4",
        "poster_url": f"{DEMO_TOS_BASE}/explainers-entropy-coffee-poster-476a5a85.webp",
        "title": "Why Spilled Coffee Never Un-Spills",
        "title_zh": "泼出的咖啡为何收不回 · 熵增手绘科普",
        **_DRAWING_PROMPTS,
        "featured": True,
        "sort_order": 1,
        "published": True,
        "template_reference": None,
    },
    {
        "slug": "product-promo-raycast-launch",
        "section": "product-ads",
        "aspect": "16:9",
        "video_url": f"{DEMO_TOS_BASE}/product-promo-raycast-launch-8eaf84c8.mp4",
        "poster_url": f"{DEMO_TOS_BASE}/product-promo-raycast-launch-poster-9ae0b7aa.webp",
        "title": "Raycast — Your Shortcut to Everything",
        "title_zh": "Raycast · 发布会级产品大片",
        **_PRODUCT_PROMPTS,
        "featured": True,
        "sort_order": 2,
        "published": True,
        "template_reference": None,
    },
    {
        "slug": "explainers-ai-video-benchmark",
        "section": "motion-explainers",
        "aspect": "9:16",
        "video_url": f"{DEMO_TOS_BASE}/explainers-ai-video-benchmark-60e808eb.mp4",
        "poster_url": f"{DEMO_TOS_BASE}/explainers-ai-video-benchmark-poster-62b4d441.webp",
        "title": "Why 82% of AI Videos Fail",
        "title_zh": "82% 的 AI 视频败在后期 · 竖屏数据汇报",
        **_DATA_PROMPTS,
        "featured": True,
        "sort_order": 3,
        "published": True,
        "template_reference": None,
    },
    {
        "slug": "ads-creator-fortitude-talking-head",
        "section": "creators",
        "aspect": "9:16",
        "video_url": f"{DEMO_TOS_BASE}/ads-creator-fortitude-talking-head-8a7ef2e2.mp4",
        "poster_url": f"{DEMO_TOS_BASE}/ads-creator-fortitude-talking-head-poster-688cd343.webp",
        "title": "Mental Fortitude — Visual Talking-Head",
        "title_zh": "心力比能力更重要 · 英文破框口播精剪",
        **_TALK_PROMPTS,
        "featured": True,
        "sort_order": 4,
        "published": True,
        "template_reference": None,
    },
    {
        "slug": "product-promo-nothing-brand",
        "section": "product-ads",
        "aspect": "16:9",
        "video_url": f"{DEMO_TOS_BASE}/product-promo-nothing-brand-21d50af8.mp4",
        "poster_url": f"{DEMO_TOS_BASE}/product-promo-nothing-brand-poster-8c8028a3.webp",
        "title": "Nothing — Remember When Tech Was Fun?",
        "title_zh": "Nothing · 硬件与点阵工业大片",
        **_PRODUCT_PROMPTS,
        "featured": True,
        "sort_order": 5,
        "published": True,
        "template_reference": None,
    },
    {
        "slug": "ads-creator-kova-one-ad",
        "section": "product-ads",
        "aspect": "9:16",
        "video_url": f"{DEMO_TOS_BASE}/ads-creator-kova-one-ad-96341262.mp4",
        "poster_url": f"{DEMO_TOS_BASE}/ads-creator-kova-one-ad-poster-58fa4dbb.webp",
        "title": "KOVA ONE — Minimalist ANC Headphones Ad",
        "title_zh": "KOVA ONE · 极简降噪耳机信息流广告",
        **_FOOTAGE_PROMPTS,
        "featured": True,
        "sort_order": 6,
        "published": True,
        "template_reference": None,
    },
    {
        "slug": "product-promo-polymarket-walkthrough",
        "section": "product-ads",
        "aspect": "16:9",
        "video_url": f"{DEMO_TOS_BASE}/product-promo-polymarket-walkthrough-5923e40c.mp4",
        "poster_url": f"{DEMO_TOS_BASE}/product-promo-polymarket-walkthrough-poster-18d2ec16.webp",
        "title": "Polymarket — Every Future Has a Price",
        "title_zh": "Polymarket · 实时数据平台宣传片",
        **_PRODUCT_PROMPTS,
        "featured": True,
        "sort_order": 7,
        "published": True,
        "template_reference": None,
    },
    {
        "slug": "ads-creator-doomscrolling-talk",
        "section": "creators",
        "aspect": "16:9",
        "video_url": f"{DEMO_TOS_BASE}/ads-creator-doomscrolling-talk-18190da1.mp4",
        "poster_url": f"{DEMO_TOS_BASE}/ads-creator-doomscrolling-talk-poster-cfb2f11a.webp",
        "title": "Why Scrolling Drains Your Energy",
        "title_zh": "为什么刷手机越刷越累 · 杂志感横屏口播",
        **_TALK_PROMPTS,
        "featured": True,
        "sort_order": 8,
        "published": True,
        "template_reference": None,
    },
    {
        "slug": "product-promo-mira-launch",
        "section": "product-ads",
        "aspect": "16:9",
        "video_url": f"{DEMO_TOS_BASE}/product-promo-mira-launch-a92e042c.mp4",
        "poster_url": f"{DEMO_TOS_BASE}/product-promo-mira-launch-poster-39e59324.webp",
        "title": "Mira — Build Anything at 100x",
        "title_zh": "Mira · 100 倍并发新品发布片",
        **_PRODUCT_PROMPTS,
        "featured": True,
        "sort_order": 9,
        "published": True,
        "template_reference": None,
    },
    {
        "slug": "explainers-lost-in-middle",
        "section": "motion-explainers",
        "aspect": "16:9",
        "video_url": f"{DEMO_TOS_BASE}/explainers-lost-in-middle-03c2ddaf.mp4",
        "poster_url": f"{DEMO_TOS_BASE}/explainers-lost-in-middle-poster-c7f00c08.webp",
        "title": "Lost in the Middle — Context Limits",
        "title_zh": "迷失在中间 · 大模型长上下文双语科普",
        **_EXPLAINER_PROMPTS,
        "featured": True,
        "sort_order": 10,
        "published": True,
        "template_reference": None,
    },
    {
        "slug": "vlog-24-hours-montage",
        "section": "creators",
        "aspect": "16:9",
        "video_url": f"{DEMO_TOS_BASE}/vlog-24-hours-montage-59596592.mp4",
        "poster_url": f"{DEMO_TOS_BASE}/vlog-24-hours-montage-poster-87f1f0fe.webp",
        "title": "24 Hours — Cinematic Beat Montage",
        "title_zh": "城市二十四小时 · 30s 高燃卡点短片",
        **_MEMORY_PROMPTS,
        "featured": True,
        "sort_order": 11,
        "published": True,
        "template_reference": None,
    },
    {
        "slug": "explainers-ai-attention",
        "section": "motion-explainers",
        "aspect": "16:9",
        "video_url": f"{DEMO_TOS_BASE}/explainers-ai-attention-e2851e5e.mp4",
        "poster_url": f"{DEMO_TOS_BASE}/explainers-ai-attention-poster-1008acab.webp",
        "title": "How AI Reads Between the Lines",
        "title_zh": "AI 如何读懂言外之意 · 注意力机制",
        **_EXPLAINER_PROMPTS,
        "featured": True,
        "sort_order": 12,
        "published": True,
        "template_reference": None,
    },
    {
        "slug": "visual-craft-3d-type-sculpture",
        "section": "motion-explainers",
        "aspect": "16:9",
        "video_url": f"{DEMO_TOS_BASE}/visual-craft-3d-type-sculpture-5f00a224.mp4",
        "poster_url": f"{DEMO_TOS_BASE}/visual-craft-3d-type-sculpture-poster-5d515b94.webp",
        "title": "3D Kinetic Typography — Spatial Sculpture",
        "title_zh": "3D 字体空间雕塑 Showreel",
        **_KINETIC_PROMPTS,
        "featured": False,
        "sort_order": 13,
        "published": True,
        "template_reference": None,
    },
)


def showcase_seed_row(row: dict) -> dict:
    tag, tag_zh = SHOWCASE_PRESENTATION[row["slug"]]
    return {**row, "style_tag": tag, "style_tag_zh": tag_zh}


async def ensure_showcase_demos(db: AsyncSession) -> None:
    """Seed initial showcase rows ONLY when the table is completely empty.

    Never overwrites operator/admin edits, deletions, or reordering in production.
    """
    existing = await db.scalar(select(ShowcaseDemo.id).limit(1))
    if existing is not None:
        return
    stmt = (
        pg_insert(ShowcaseDemo)
        .values([showcase_seed_row(row) for row in DEFAULT_SHOWCASE_DEMOS])
        .on_conflict_do_nothing(index_elements=["slug"])
    )
    await db.execute(stmt)
    await db.commit()


async def list_showcase_demos(db: AsyncSession) -> list[dict]:
    """Return published showcase demos ordered by DB ``sort_order``."""
    await ensure_showcase_demos(db)
    rows = (
        await db.execute(
            select(ShowcaseDemo)
            .where(ShowcaseDemo.published.is_(True))
            .order_by(ShowcaseDemo.sort_order.asc(), ShowcaseDemo.created_at.desc())
        )
    ).scalars().all()
    return [serialize_showcase_demo(row) for row in rows]


async def published_showcase_demo(db: AsyncSession, slug: str) -> ShowcaseDemo | None:
    await ensure_showcase_demos(db)
    return await db.scalar(select(ShowcaseDemo).where(
        ShowcaseDemo.slug == slug, ShowcaseDemo.published.is_(True),
    ))


def _media_url(value: str | None) -> str | None:
    if value and value.startswith("/gallery/showcase/"):
        return value
    return storage.resolve_stored_url(value)


def serialize_showcase_demo(row: ShowcaseDemo) -> dict:
    section = SECTION_ALIASES.get(row.section, row.section)
    return {
        "id": str(row.id),
        "slug": row.slug,
        "section": section,
        "category": CATEGORY_FOR_SECTION.get(section),
        "style_tag": row.style_tag,
        "style_tag_zh": row.style_tag_zh,
        "aspect": row.aspect,
        "video_url": _media_url(row.video_url),
        "poster_url": _media_url(row.poster_url),
        "title": row.title,
        "title_zh": row.title_zh,
        "prompt": row.prompt,
        "prompt_zh": row.prompt_zh,
        "featured": bool(row.featured),
        "sort_order": row.sort_order,
        "template_id": str(row.template_id) if getattr(row, "template_id", None) else None,
        "template_reference": row.template_reference,
    }


async def showcase_video_bytes(row: ShowcaseDemo) -> bytes:
    """Resolve a published catalog entry against the platform's media locations."""
    url = row.video_url
    if not url.startswith("/") and "://" not in url:
        return await storage.read(url)
    static = re.fullmatch(r"/gallery/showcase/([\w.-]+\.mp4)", url)
    if static:
        file = Path(__file__).resolve().parents[3] / "web/public/gallery/showcase" / static[1]
        if file.is_file():
            return await asyncio.to_thread(file.read_bytes)
        url = settings.web_public_url.rstrip("/") + url
    elif not url.startswith(DEMO_TOS_BASE + "/"):
        prefix = settings.s3_public_url.rstrip("/") + "/"
        if not url.startswith(prefix):
            raise ValueError("Unavailable showcase video location")
        return await storage.read(url.removeprefix(prefix))
    async with httpx.AsyncClient(timeout=60) as client:
        response = await client.get(url)
        response.raise_for_status()
        return response.content
