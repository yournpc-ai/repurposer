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
    "visual-craft": ("motion-design", "visual-effects"),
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
    "product-promo-pulseflow-launch": (
        "Minimal app launch", "极简 App 发布",
        "Zero external footage—cut five acts to measured beats with emerald pulse graphics, dark glass scheduling UI, a breathing 25:00 focus ring, a 3-column feature lockup, and a crisp launch CTA.",
        "零外部素材，全程代码动效踩实测重拍：翡翠脉冲开场、暗黑玻璃态极速日程界面、25:00 同心呼吸专注环、三栏能力并置与 App Store 胶囊落版。",
    ),
    "product-promo-shaders-launch": (
        "Beat-driven launch", "节奏新品发布",
        "Zero voiceover—drive the cut on live-band drums and bass, alternating real live website captures with code-authored shader motion B-roll, masked PiP, whip-pan transitions, and kinetic type.",
        "零旁白，完全以真鼓电贝斯踩拍，交替呈现真实官网录屏与代码自绘动效 B-roll、蒙版画中画、甩镜转场与无底框大字逐词弹跳，最终重拍品牌落版。",
    ),
    "product-promo-polymarket-walkthrough": (
        "Data platform promo", "极简数据平台演示",
        "No voiceover—cut to a minimal tech groove with crisp UI clicks, alternating animated live probability curves, depth order-book ladders, circular spotlight masks, and sharp editorial typography.",
        "零旁白，以极简科技律动与清脆 UI 音效驱动，交替呈现代码自绘实时概率曲线、红绿深度盘口跳价、移动圆形聚光蒙版扫盘与利落金融大字卡点。",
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
        "slug": "product-promo-pulseflow-launch",
        "section": "beat-launch",
        "aspect": "16:9",
        "video_url": f"{DEMO_TOS_BASE}/product-promo-pulseflow-launch-76d890b3.mp4",
        "poster_url": f"{DEMO_TOS_BASE}/product-promo-pulseflow-launch-poster-cbda11db.webp",
        "title": "PulseFlow — Minimal App Launch",
        "title_zh": "PulseFlow 极简 App 上线宣传片",
        "prompt": (
            "Make a 20-second launch promo film for a personal productivity app called PulseFlow, "
            "highlighting fast scheduling and deep focus in a sleek minimalist style—finish and export it directly."
        ),
        "prompt_zh": (
            "帮我做一支 20 秒的个人效率工具 App 上线宣传片，名字叫 PulseFlow，主打极速日程与深度专注，高级极简风格，直接帮我做完导出。"
        ),
        "preserve_prompt": True,
        "featured": True,
        "sort_order": 8,
        "published": True,
        "template_reference": None,
    },
    {
        "slug": "product-promo-shaders-launch",
        "section": "beat-launch",
        "aspect": "16:9",
        "video_url": f"{DEMO_TOS_BASE}/product-promo-shaders-launch-d6525251.mp4",
        "poster_url": f"{DEMO_TOS_BASE}/product-promo-shaders-launch-poster-d6475ac8.webp",
        "title": "Shaders — Beat-Driven Launch",
        "title_zh": "Shaders 节奏新品发布大片",
        "prompt": (
            "Make a 30-second beat-driven product launch film for [website URL or product name]\n"
            "Style & craft (optional): [optional:No voiceover, live-band beat cuts, alternating live site captures and code-authored motion B-roll, masked picture-in-picture, whip-pan transitions, kinetic typography, bold logo lockup]"
        ),
        "prompt_zh": (
            "为 [官网网址或产品名] 做一支 30 秒高能节奏新品发布片\n"
            "风格与手法（可选）：[optional:无旁白、真鼓电贝斯踩拍、官网实采与代码动效 B-roll 交替、蒙版画中画与甩镜转场、无底框大字逐词弹跳、重拍品牌落版]"
        ),
        "featured": True,
        "sort_order": 9,
        "published": True,
        "template_reference": None,
    },
    {
        "slug": "product-promo-polymarket-walkthrough",
        "section": "walkthrough",
        "aspect": "16:9",
        "video_url": f"{DEMO_TOS_BASE}/product-promo-polymarket-walkthrough-4fbde4d9.mp4",
        "poster_url": f"{DEMO_TOS_BASE}/product-promo-polymarket-walkthrough-poster-2b3c6f62.webp",
        "title": "Polymarket — Live Data Platform Promo",
        "title_zh": "Polymarket 极简数据平台宣传片",
        "prompt": (
            "Make a 30-second sleek promo walkthrough for [platform or app URL]\n"
            "Style & craft (optional): [optional:No voiceover, minimal tech groove with crisp UI SFX, live site highlights and code-authored data/motion B-roll, circular spotlight masks, wipe reveals, snappy editorial typography]"
        ),
        "prompt_zh": (
            "为 [平台或应用网址] 做一支 30 秒极简卡点产品亮点宣传片\n"
            "风格与手法（可选）：[optional:无旁白、极简科技律动配乐与 UI 音效、实时数据界面与代码动效 B-roll 交替、圆形聚光蒙版聚焦核心指标、擦除转场与利落大字卡点]"
        ),
        "featured": True,
        "sort_order": 10,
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
)


def showcase_seed_row(row: dict) -> dict:
    tag, tag_zh, technique, technique_zh = SHOWCASE_PRESENTATION[row["slug"]]
    data = {k: v for k, v in row.items() if k != "preserve_prompt"}
    if row.get("preserve_prompt"):
        return {**data, "style_tag": tag, "style_tag_zh": tag_zh}
    return {
        **data, "style_tag": tag, "style_tag_zh": tag_zh,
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
