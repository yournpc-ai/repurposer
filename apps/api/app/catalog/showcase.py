"""Database-backed showcase demos catalog for the Home gallery.

Rows live in ``showcase_demos`` and are ordered by ``sort_order ASC, created_at DESC``.
Adding, reordering, featuring, or hiding demos is a pure database operation —
no frontend code change or redeploy is required.
"""

from __future__ import annotations

from sqlalchemy import select
from sqlalchemy.dialects.postgresql import insert as pg_insert
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.tables import ShowcaseDemo

DEMO_TOS_BASE = "https://repurposer.tos-ap-southeast-1.volces.com/demo/outputs"

DEFAULT_SHOWCASE_DEMOS: tuple[dict, ...] = (
    {
        "slug": "product-promo-kaggle-editorial",
        "section": "website",
        "aspect": "1:1",
        "video_url": f"{DEMO_TOS_BASE}/product-promo-kaggle-editorial-af15201f.mp4",
        "poster_url": f"{DEMO_TOS_BASE}/product-promo-kaggle-editorial-poster-557219ed.webp",
        "title": "Square Editorial Website Promo",
        "title_zh": "方版社论风官网宣传",
        "prompt": (
            "Make a square promo film for [website URL]\n"
            "Style & focus (optional): [optional:Warm paper editorial layout, beat-synced no-voiceover cut, 1:1]"
        ),
        "prompt_zh": (
            "给 [网址] 做一部方版宣传片\n"
            "风格与重点（可选）：[optional:暖纸社论排版、无旁白配乐卡点、1:1 方幅]"
        ),
        "featured": True,
        "sort_order": 10,
        "published": True,
        "template_reference": None,
    },
    {
        "slug": "product-promo-legitevi",
        "section": "product-launch",
        "aspect": "16:9",
        "video_url": f"{DEMO_TOS_BASE}/product-promo-legitevi-49082075.mp4",
        "poster_url": "/gallery/showcase/product-promo.webp",
        "title": "Product Promo",
        "title_zh": "产品宣传",
        "prompt": (
            "Make a promo film for [website URL]\n"
            "Style & focus (optional): [optional:Key product angle, tone, or pacing]"
        ),
        "prompt_zh": (
            "给 [网址] 做一部宣传片\n"
            "风格与重点（可选）：[optional:核心卖点、视觉风格或节奏偏好]"
        ),
        "featured": True,
        "sort_order": 20,
        "published": True,
        "template_reference": None,
    },
    {
        "slug": "product-promo-oxvalue-swiss",
        "section": "walkthrough",
        "aspect": "16:9",
        "video_url": f"{DEMO_TOS_BASE}/product-promo-oxvalue-swiss-f2bc2a31.mp4",
        "poster_url": "/gallery/showcase/oxvalue-swiss.webp",
        "title": "Swiss Minimalist Walkthrough",
        "title_zh": "瑞士极简风产品演示",
        "prompt": (
            "Make a promo film for [website URL]\n"
            "Style & focus (optional): [optional:Swiss paper minimalist layout, calm pacing]"
        ),
        "prompt_zh": (
            "给 [网址] 做一部宣传片\n"
            "风格与重点（可选）：[optional:瑞士纸面极简排版、克制沉稳节奏]"
        ),
        "featured": True,
        "sort_order": 30,
        "published": True,
        "template_reference": None,
    },
    {
        "slug": "talking-head",
        "section": "opinion-talking-head",
        "aspect": "9:16",
        "video_url": "/gallery/showcase/talking-head.mp4",
        "poster_url": "/gallery/showcase/talking-head.webp",
        "title": "Talking-head Motion",
        "title_zh": "口播动效",
        "prompt": (
            "Talking point: [The idea your speaker wants to share]\n"
            "On-screen title (optional): [optional:A phrase to highlight]"
        ),
        "prompt_zh": (
            "口播主题：[填写核心主题或观点]\n"
            "画面标题（可选）：[optional:想突出的一句话]"
        ),
        "featured": True,
        "sort_order": 40,
        "published": True,
        "template_reference": None,
    },
    {
        "slug": "text-animation",
        "section": "announcements",
        "aspect": "16:9",
        "video_url": "/gallery/showcase/text-animation.mp4",
        "poster_url": "/gallery/showcase/text-animation.webp",
        "title": "Text Animation",
        "title_zh": "文字动画",
        "prompt": (
            "Announcement: [Paste the words to animate]\n"
            "Format & pacing (15s · 16:9): [optional:Describe any changes]"
        ),
        "prompt_zh": (
            "宣言或公告：[粘贴你想动画化的句子]\n"
            "画幅与节奏（默认 15 秒 · 16:9）：[optional:可选修改]"
        ),
        "featured": True,
        "sort_order": 50,
        "published": True,
        "template_reference": None,
    },
    {
        "slug": "knowledge-explainer",
        "section": "concepts",
        "aspect": "16:9",
        "video_url": "/gallery/showcase/knowledge-explainer.mp4",
        "poster_url": "/gallery/showcase/knowledge-explainer.webp",
        "title": "Knowledge Explainer",
        "title_zh": "知识讲解",
        "prompt": (
            "Explain: [The question the video should answer]\n"
            "Visual example (optional): [optional:A familiar comparison]"
        ),
        "prompt_zh": (
            "讲解主题：[希望这支短片解答的问题]\n"
            "画面举例（可选）：[optional:一个便于理解的例子]"
        ),
        "featured": True,
        "sort_order": 60,
        "published": True,
        "template_reference": None,
    },
    {
        "slug": "product-promo-oxvalue-product-evidence",
        "section": "website",
        "aspect": "16:9",
        "video_url": f"{DEMO_TOS_BASE}/product-promo-oxvalue-product-evidence-e1e78348.mp4",
        "poster_url": None,
        "title": "Product evidence",
        "title_zh": "产品实证",
        "prompt": (
            "Make a promo film for [website URL]\n"
            "Style & focus (optional): [optional:Highlight real product UI proof and metrics]"
        ),
        "prompt_zh": (
            "给 [网址] 做一部宣传片\n"
            "风格与重点（可选）：[optional:突出真实界面演示与关键数据实证]"
        ),
        "featured": True,
        "sort_order": 70,
        "published": True,
        "template_reference": None,
    },
    {
        "slug": "product-promo-oxvalue-energy-arc",
        "section": "website",
        "aspect": "16:9",
        "video_url": f"{DEMO_TOS_BASE}/product-promo-oxvalue-energy-arc-6f210db6.mp4",
        "poster_url": None,
        "title": "Energy arc",
        "title_zh": "动势节奏",
        "prompt": (
            "Make a promo film for [website URL]\n"
            "Style & focus (optional): [optional:High-energy beat cuts and kinetic titles]"
        ),
        "prompt_zh": (
            "给 [网址] 做一部宣传片\n"
            "风格与重点（可选）：[optional:高燃鼓点切镜与动感大字节奏]"
        ),
        "featured": True,
        "sort_order": 80,
        "published": True,
        "template_reference": None,
    },
    {
        "slug": "text-short-clear-rhythm",
        "section": "opinions",
        "aspect": "16:9",
        "video_url": f"{DEMO_TOS_BASE}/text-short-clear-rhythm-2d594025.mp4",
        "poster_url": None,
        "title": "Clear rhythm",
        "title_zh": "清晰节奏",
        "prompt": (
            "Text to animate: [Paste your quote or passage]\n"
            "Rhythm (optional): [optional:Where to pause or add emphasis]"
        ),
        "prompt_zh": (
            "动态文字：[粘贴金句或一段观点]\n"
            "节奏（可选）：[optional:想停顿或强调的位置]"
        ),
        "featured": True,
        "sort_order": 90,
        "published": True,
        "template_reference": None,
    },
    {
        "slug": "knowledge-explainer-clear-expression",
        "section": "concepts",
        "aspect": "16:9",
        "video_url": f"{DEMO_TOS_BASE}/knowledge-explainer-clear-expression-73f4a743.mp4",
        "poster_url": None,
        "title": "Clear expression",
        "title_zh": "清晰表达",
        "prompt": (
            "Concept to explain: [Your main idea]\n"
            "Audience (optional): [optional:Who will watch and what they already know]"
        ),
        "prompt_zh": (
            "讲解概念：[填写核心概念或原理]\n"
            "目标观众（可选）：[optional:观众对这个话题的熟悉程度]"
        ),
        "featured": True,
        "sort_order": 100,
        "published": True,
        "template_reference": None,
    },
)


async def ensure_showcase_demos(db: AsyncSession) -> None:
    """Seed initial showcase rows ONLY when the table is completely empty.

    Never overwrites operator/admin edits, deletions, or reordering in production.
    """
    existing = await db.scalar(select(ShowcaseDemo.id).limit(1))
    if existing is not None:
        return
    stmt = (
        pg_insert(ShowcaseDemo)
        .values(list(DEFAULT_SHOWCASE_DEMOS))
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
    return [
        {
            "id": str(row.id),
            "slug": row.slug,
            "section": row.section,
            "aspect": row.aspect,
            "video_url": row.video_url,
            "poster_url": row.poster_url,
            "title": row.title,
            "title_zh": row.title_zh,
            "prompt": row.prompt,
            "prompt_zh": row.prompt_zh,
            "featured": bool(row.featured),
            "sort_order": row.sort_order,
            "template_reference": row.template_reference,
        }
        for row in rows
    ]
