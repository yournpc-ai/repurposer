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

SHOWCASE_SECTIONS = {
    "vlog": ("travel", "fitness", "everyday"),
    "visual-craft": ("motion-design", "visual-effects", "festive"),
    "product-promo": ("beat-launch", "brand-story", "walkthrough"),
    "explainers": ("concepts", "visual-talks"),
}
CATEGORY_FOR_SECTION = {section: family for family, sections in SHOWCASE_SECTIONS.items() for section in sections}


SHOWCASE_PRESENTATION = {
    "visual-craft-motion-showreel": (
        "Motion study", "动态字形实验",
        "Reveal the opening title over architecture, cut light and shadow against a moving grid, then open the frame onto Earth.",
        "让大标题在建筑光影中逐字显现，用动态网格编排第二幕，沿对角线切入地球远景。",
    ),
    "visual-craft-split-match": (
        "Circular match cuts", "圆形匹配剪辑",
        "Match two round details across the cut. Ramp the footage into the shutter click and open the next shot in strips.",
        "用两处圆形细节衔接镜头，沿快门声加速推进，再用百叶窗式条带展现下一幕。",
    ),
    "vlog-cafe-split": (
        "Café film diary", "咖啡馆胶片日记",
        "Pair the moving café detail with a still life in a split frame. Slow the movement under a bilingual title.",
        "把咖啡馆的动作细节与静物照片并置在竖屏里，慢放一个动作，配上双语小标题。",
    ),
    "explainers-moon-phases": (
        "Hand-drawn explainer", "手绘科普",
        "Sketch the concept on warm white paper with hand-drawn diagrams, bilingual handwritten labels, gentle narration, and crisp dark-ink captions.",
        "暖白纸面手绘动态图解，配中英文手写标注、清晰旁白与纯墨色字幕，步步拆解核心原理并纠偏常见误区。",
    ),
    "explainers-sky-blue": (
        "Hand-drawn science", "英文手绘科普",
        "Walk through a single causal chain on warm paper—hand-drawn diagrams, handwritten labels, English voiceover, and crisp word-by-word captions.",
        "暖白纸面连续手绘图解，用一条清晰因果链配英文旁白、手写标注与逐词高亮字幕讲透一个科学原理。",
    ),
    "explainers-visual-talk": (
        "Illustrated talk", "原声图解",
        "Keep the speaker's own voice clear. Bring in one keyword and an illustrated cutaway exactly when the idea is mentioned.",
        "保留讲解者原声并压低配乐，在提到核心概念时同步亮出关键词和配图。",
    ),
    "product-promo-flagship-launch": (
        "Hardware editorial", "硬件发布特写",
        "Open on the turntable, follow the stylus into the groove, then show the record size and the piece printed on its label.",
        "从唱盘硬件切入，跟随唱针进入音槽，收尾呈现唱片规格与盘标曲目。",
    ),
    "product-promo-shaders-launch": (
        "Beat-driven launch", "节奏新品发布",
        "Zero voiceover—drive the cut on live-band drums and bass, alternating animated product canvases, parameter panels, live code splits, and a bold logo lockup.",
        "零旁白，完全以真鼓电贝斯节拍驱动，交替呈现 3D 粒子主视觉、悬浮桌面端界面、参数面板与代码实时分屏，最终重拍品牌落版。",
    ),
    "product-promo-kaggle-editorial": (
        "Warm editorial", "暖纸社论",
        "Use warm paper, an editorial grid and square framing. Cut headlines to the music without narration.",
        "暖纸色方幅配社论网格，让标题跟随鼓点切换，全程只留配乐。",
    ),
    "vlog-sojourn-japan": (
        "Film travel vlog", "胶片旅拍",
        "Open with fast beat cuts and a clean title, slow down the scenic middle clip, float one centered rounded vertical inset over moving footage, and finish with Fuji film tones and soft bloom.",
        "开场三连快切叠片名，中段景致局部慢放，用居中圆角竖屏画中画叠加行进画面，全片套用富士日系胶片调色与柔光收尾。",
    ),
    "visual-craft-swiss-grid": (
        "Swiss dynamic grid", "瑞士动态网格",
        "Frame the footage inside a warm paper 3x3 hairline grid with red accent dots that breathe on the beat, then cut to a blurred full-bleed backdrop with a crisp center viewport and frosted caption bar.",
        "暖白纸面 3×3 细线红点网格随鼓点呼吸缩放视口，中段切入模糊满屏底片叠中央清晰视口与磨砂信息条，配克制律动鼓点。",
    ),
    "product-promo-legitevi": (
        "Product launch", "产品发布",
        "Open on the product, move into a short demo and land on one clear call to action.",
        "从产品特写切入，接一段界面演示，结尾只留一个行动提示。",
    ),
    "product-promo-oxvalue-swiss": (
        "Swiss walkthrough", "瑞士极简演示",
        "Use a Swiss grid, generous margins and one screen detail per beat.",
        "用瑞士网格留白排版，每一拍聚焦一个操作细节。",
    ),
    "talking-head": (
        "Portrait interview", "竖屏访谈",
        "Trim long pauses, keep the original voice and slide the topic title into the safe area.",
        "剪短长停顿，保留原声，把主题标题滑入画面安全区。",
    ),
    "text-animation": (
        "Kinetic type", "动态排印",
        "Set the main phrase in large type and time each new line to a beat.",
        "主句用大字排版，跟随鼓点逐行入场。",
    ),
    "knowledge-explainer": (
        "Concept breakdown", "概念拆解",
        "Pose the question first, explain it with a visual comparison, then hold the takeaway.",
        "先抛问题，用两幅画面对照解释，在结论处稍作停留。",
    ),
    "product-promo-oxvalue-product-evidence": (
        "Product evidence", "界面实证",
        "Crop into the real interface and hold each verified metric long enough to read.",
        "局部放大真实界面，在每个实测指标上留足阅读时间。",
    ),
    "product-promo-oxvalue-energy-arc": (
        "Beat cuts", "鼓点切镜",
        "Build from short product shots into faster beat cuts and finish on a held title.",
        "先用短镜头介绍产品，再加快踩拍切镜，结尾停在片名。",
    ),
    "text-short-clear-rhythm": (
        "Rhythmic type", "文字律动",
        "Break the quote into short lines. Pause before the last line and emphasize one word.",
        "把金句拆成短行，最后一行前留半拍，只强调一个关键词。",
    ),
    "knowledge-explainer-clear-expression": (
        "Visual explanation", "图解观点",
        "Use one familiar example per idea, with short captions aligned to the explanation.",
        "每个观点配一个熟悉的例子，让短字幕跟随讲解入场。",
    ),
}

# Published rows may still carry the original curation identifiers. Translate on read
# so an upgrade or downgrade never rewrites an operator's section assignment.
SECTION_ALIASES = {
    "opinion-talking-head": "visual-talks",
    "interviews": "visual-talks",
    "research-report": "concepts",
    "announcements": "motion-design",
    "opinions": "motion-design",
    "places": "everyday",
    "layered-masks": "visual-effects",
    "split-match": "visual-effects",
    "product-launch": "beat-launch",
    "website": "brand-story",
}


DEFAULT_SHOWCASE_DEMOS: tuple[dict, ...] = (
    {
        "slug": "product-promo-shaders-launch",
        "section": "beat-launch",
        "aspect": "16:9",
        "video_url": f"{DEMO_TOS_BASE}/product-promo-shaders-launch-451f435f.mp4",
        "poster_url": f"{DEMO_TOS_BASE}/product-promo-shaders-launch-poster-90322b72.webp",
        "title": "Shaders — Beat-Driven Launch",
        "title_zh": "Shaders 节奏新品发布大片",
        "prompt": (
            "Make a 30-second beat-driven product launch film for [website URL or product name]\n"
            "Style & focus (optional): [optional:No voiceover, live-band launch music, animated product canvas, code/UI split, bold logo lockup]"
        ),
        "prompt_zh": (
            "为 [官网网址或产品名] 做一支 30 秒节奏新品发布大片\n"
            "风格与重点（可选）：[optional:无旁白、真鼓电贝斯踩拍、动态产品界面与代码分屏、重拍品牌落版]"
        ),
        "featured": True,
        "sort_order": 9,
        "published": True,
        "template_reference": None,
    },
    {
        "slug": "product-promo-kaggle-editorial",
        "section": "beat-launch",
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
        "slug": "explainers-moon-phases",
        "section": "concepts",
        "aspect": "16:9",
        "video_url": f"{DEMO_TOS_BASE}/explainers-moon-phases-03bb3d3d.mp4",
        "poster_url": f"{DEMO_TOS_BASE}/explainers-moon-phases-poster-6f6afd4a.webp",
        "title": "Why the Moon Changes Shape",
        "title_zh": "月亮为什么会有阴晴圆缺",
        "prompt": (
            "Explain [a science or math concept] as a warm paper hand-drawn explainer\n"
            "Style & focus (optional): [optional:Hand-drawn animated diagram, bilingual handwritten labels, clear narration and dark-ink captions]"
        ),
        "prompt_zh": (
            "用白底手绘动效科普解释：[你想讲清楚的科学或数学原理]\n"
            "风格与重点（可选）：[optional:暖白纸面手绘图解、中英文手写标注、自然旁白与纯墨色字幕]"
        ),
        "featured": True,
        "sort_order": 11,
        "published": True,
        "template_reference": None,
    },
    {
        "slug": "vlog-sojourn-japan",
        "section": "travel",
        "aspect": "16:9",
        "video_url": f"{DEMO_TOS_BASE}/vlog-sojourn-japan-61b2f97d.mp4",
        "poster_url": f"{DEMO_TOS_BASE}/vlog-sojourn-japan-poster-603d7b8a.webp",
        "title": "Sojourn in Japan",
        "title_zh": "日本胶片旅拍",
        "prompt": (
            "Cut my travel clips into a film vlog titled [Trip title or destination]\n"
            "Edit (optional): [optional:Fast opening cuts, slow-mo scenic bridge, centered vertical inset, Fuji film grade]"
        ),
        "prompt_zh": (
            "把上传的实拍素材剪成一支胶片旅拍 Vlog，主题与片名：[旅程名称或目的地]\n"
            "剪辑方式（可选）：[optional:开场三连快切、局部慢放、居中竖屏画中画、富士日系胶片调色]"
        ),
        "featured": True,
        "sort_order": 12,
        "published": True,
        "template_reference": None,
    },
    {
        "slug": "explainers-sky-blue",
        "section": "concepts",
        "aspect": "16:9",
        "video_url": f"{DEMO_TOS_BASE}/explainers-sky-blue-7ef963ec.mp4",
        "poster_url": f"{DEMO_TOS_BASE}/explainers-sky-blue-poster-448ec718.webp",
        "title": "Why Is the Sky Blue?",
        "title_zh": "为什么天空是蓝色的？",
        "prompt": (
            "Explain [a science or everyday question] in an all-English warm paper hand-drawn explainer\n"
            "Style & focus (optional): [optional:Continuous hand-drawn diagrams, handwritten labels, tight 30s pacing]"
        ),
        "prompt_zh": (
            "用全英文暖纸手绘动效科普解释：[你想讲清楚的科学问题]\n"
            "风格与重点（可选）：[optional:连续手绘图解、英文手写标注与旁白、30 秒紧凑因果链]"
        ),
        "featured": True,
        "sort_order": 13,
        "published": True,
        "template_reference": None,
    },
    {
        "slug": "visual-craft-swiss-grid",
        "section": "visual-effects",
        "aspect": "16:9",
        "video_url": f"{DEMO_TOS_BASE}/visual-craft-swiss-grid-f59bdd6e.mp4",
        "poster_url": f"{DEMO_TOS_BASE}/visual-craft-swiss-grid-poster-0e278bcd.webp",
        "title": "Swiss Dynamic Grid",
        "title_zh": "瑞士动态网格",
        "prompt": (
            "Turn my footage into a Swiss editorial grid film with titles [3 keywords and short lines]\n"
            "Edit (optional): [optional:Warm paper 3x3 hairline grid with red dots, blurred backdrop and crisp center viewport]"
        ),
        "prompt_zh": (
            "用上传的实拍镜头制作瑞士动态网格短片，关键词与短句：[3 个关键词及简短配文]\n"
            "剪辑方式（可选）：[optional:暖白纸面 3×3 细线红点网格、模糊满屏底片叠中央清晰视口与磨砂条]"
        ),
        "featured": True,
        "sort_order": 15,
        "published": True,
        "template_reference": None,
    },
    {
        "slug": "product-promo-legitevi",
        "section": "brand-story",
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
        "section": "walkthrough",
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
        "section": "beat-launch",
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


def showcase_seed_row(row: dict) -> dict:
    tag, tag_zh, technique, technique_zh = SHOWCASE_PRESENTATION[row["slug"]]
    return {
        **row, "style_tag": tag, "style_tag_zh": tag_zh,
        "prompt": row["prompt"].splitlines()[0] + "\nEdit (optional): [optional:" + technique + "]",
        "prompt_zh": row["prompt_zh"].splitlines()[0] + "\n剪辑方式（可选）：[optional:" + technique_zh + "]",
    }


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
