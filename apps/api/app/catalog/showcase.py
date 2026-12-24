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
    "holiday": ("year-in-review", "holiday-cards"),
    "product-promo": ("beat-launch", "walkthrough", "brand-story"),
    "visual-craft": ("motion-design", "visual-effects"),
    "ads-creator": ("performance-ads", "visual-talks"),
    "explainers": ("concepts", "data-stories"),
    "vlog": ("travel", "fitness", "everyday"),
}
CATEGORY_FOR_SECTION = {section: family for family, sections in SHOWCASE_SECTIONS.items() for section in sections}


SHOWCASE_PRESENTATION = {
    "visual-craft-3d-type-sculpture": ("3D kinetic type", "3D 文字空间雕塑"),
    "visual-craft-swiss-90-type": ("Swiss 90° type", "90° 瑞士建筑排版"),
    "visual-craft-zh-kinetic-manifesto": ("Chinese beat type", "中文高能宣言快字"),
    "visual-craft-kinetic-type-showreel": ("Pure kinetic type", "纯文字动力学"),
    "visual-craft-neo-ink-poster": ("Neo ink poster", "当代东方海报"),
    "visual-craft-motion-showreel": ("Motion study", "动态字形实验"),
    "visual-craft-split-match": ("Circular match cuts", "圆形匹配剪辑"),
    "vlog-cafe-split": ("Café film diary", "咖啡馆胶片日记"),
    "explainers-sky-blue": ("Hand-drawn science", "英文手绘科普"),
    "explainers-visual-talk": ("Illustrated talk", "原声图解"),
    "product-promo-flagship-launch": ("Hardware editorial", "硬件发布特写"),
    "product-promo-pulseflow-launch": ("Minimal app launch", "极简 App 发布"),
    "product-promo-shaders-launch": ("Website & shader launch", "产品发布与动态视觉"),
    "product-promo-linear-launch": ("Minimal SaaS launch", "极简 SaaS 产品发布"),
    "product-promo-polymarket-walkthrough": ("Live data & UI showcase", "实录数据平台演示"),
    "product-promo-starbucks-holiday": ("Cinematic brand film", "电影感品牌大片"),
    "product-promo-airbnb-brand": ("Minimal brand motion", "极简动态品牌片"),
    "product-promo-stripe-demo": ("Interactive UI & data demo", "交互界面与金融演示"),
    "product-promo-nothing-brand": ("Hardware & dot-matrix film", "硬件与点阵工业大片"),
    "product-promo-kaggle-editorial": ("Warm editorial", "暖纸社论"),
    "vlog-discover-uk-montage": ("Beat photo montage", "高能旅拍蒙太奇"),
    "vlog-sojourn-japan": ("Film travel vlog", "胶片旅拍"),
    "visual-craft-swiss-grid": ("Swiss dynamic grid", "瑞士动态网格"),
    "product-promo-legitevi": ("Product launch", "产品发布"),
    "product-promo-oxvalue-swiss": ("Swiss walkthrough", "瑞士极简演示"),
    "ads-creator-kova-one-ad": ("9:16 performance ad", "9:16 信息流转化广告"),
    "ads-creator-fortitude-talking-head": ("Visual talking-head", "破框与代码 B-roll 口播"),
    "ads-creator-creator-cut-zh": ("High-retention ZH cut", "高完播中文商业口播"),
    "holiday-2026-story-journal": ("2026 Holiday Collage Zine", "2026 圣诞动态拼贴画册"),
    "holiday-2026-cinema-montage": ("365 Days Cinema Montage", "365 天电影故事混剪"),
    "holiday-champagne-gold-gala": ("Champagne Gold Gala", "香槟金烟花圣诞贺卡"),
    "holiday-crimson-velvet-garland": ("Crimson Velvet Garland", "皇家绯红丝绒贺卡"),
    "product-promo-raycast-launch": ("Dark keynote & live UI launch", "暗调光影发布会与真机界面"),
    "product-promo-mira-launch": ("Light SaaS launch & 3D demo", "浅色 SaaS 发布与 3D 界面演示"),
    "explainers-entropy-coffee": ("Watercolor field-notebook explainer", "水彩手账绘本风科普"),
    "explainers-ai-attention": ("Obsidian & brass 3D science", "暗金黄铜 3D 光学机制科普"),
    "explainers-lost-in-middle": ("Bilingual 3D & D3 science", "中英双语 3D 与曲线硬核科普"),
    "explainers-diffusion-vs-text": (
        "Split-polarity bilingual explainer",
        "明暗对冲双语 AI 原理科普",
    ),
    "explainers-embeddings-map": (
        "Editorial paper geometry explainer",
        "暖纸极简几何双语科普",
    ),
    "explainers-ai-video-benchmark": (
        "9:16 PDF benchmark & 3D charts",
        "9:16 研报聚焦与 3D 立体数据",
    ),
    "vlog-24-hours-montage": (
        "30s anamorphic beat montage",
        "30 秒胶片光晕高燃卡点快剪",
    ),
    "ads-creator-doomscrolling-talk": (
        "16:9 editorial talking-head",
        "16:9 杂志曲线可视化口播",
    ),
    "ads-creator-subtraction-talk": (
        "9:16 gallery cutout talking-head",
        "9:16 画廊破框留白视觉口播",
    ),
    "ads-creator-ai-video-loop-talk": (
        "9:16 3D & circular PiP talk",
        "9:16 暗室 3D 与圆窗伴随口播",
    ),
}

# Published rows may still carry the original curation identifiers. Translate on read
# so an upgrade or downgrade never rewrites an operator's section assignment.
SECTION_ALIASES = {
    "festive": "holiday-cards",
    "holiday": "holiday-cards",
    "christmas": "holiday-cards",
    "annual-recap": "year-in-review",
    "recap": "year-in-review",
    "opinion-talking-head": "visual-talks",
    "interviews": "visual-talks",
    "talking-head": "visual-talks",
    "feed-ad": "performance-ads",
    "performance-ad": "performance-ads",
    "research-report": "data-stories",
    "announcements": "motion-design",
    "opinions": "motion-design",
    "places": "everyday",
    "layered-masks": "visual-effects",
    "split-match": "visual-effects",
    "product-launch": "beat-launch",
    "website": "brand-story",
}


_PRODUCT_PROMPTS = {
    "prompt": "Make a similar video for ",
    "prompt_zh": "参考这支片子，帮我给这个产品做一支同款：",
}
_MEMORY_PROMPTS = {
    "prompt": "Turn my uploaded photos and clips into a similar cut for ",
    "prompt_zh": "用我上传的照片和素材剪一支同款，主题是：",
}
_HOLIDAY_CARD_PROMPTS = {
    "prompt": "Make a similar holiday card video for ",
    "prompt_zh": "帮我做一支同款节日贺卡短片，写给：",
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
        "slug": "visual-craft-3d-type-sculpture",
        "section": "motion-design",
        "aspect": "16:9",
        "video_url": f"{DEMO_TOS_BASE}/visual-craft-3d-type-sculpture-5f00a224.mp4",
        "poster_url": f"{DEMO_TOS_BASE}/visual-craft-3d-type-sculpture-poster-5d515b94.webp",
        "title": "3D Kinetic Typography — Spatial Sculpture",
        "title_zh": "3D 字体空间雕塑 Showreel",
        **_KINETIC_PROMPTS,
        "featured": False,
        "sort_order": 5,
        "published": True,
        "template_reference": None,
    },
    {
        "slug": "visual-craft-swiss-90-type",
        "section": "motion-design",
        "aspect": "16:9",
        "video_url": f"{DEMO_TOS_BASE}/visual-craft-swiss-90-type-4b6a232f.mp4",
        "poster_url": f"{DEMO_TOS_BASE}/visual-craft-swiss-90-type-poster-11dc9da6.webp",
        "title": "Axis & Structure — 90° Swiss Architectural Type",
        "title_zh": "秩序与转折 · 90° 建筑感瑞士动态排版",
        **_KINETIC_PROMPTS,
        "featured": False,
        "sort_order": 16,
        "published": True,
        "template_reference": None,
    },
    {
        "slug": "visual-craft-zh-kinetic-manifesto",
        "section": "motion-design",
        "aspect": "9:16",
        "video_url": f"{DEMO_TOS_BASE}/visual-craft-zh-kinetic-manifesto-769ff542.mp4",
        "poster_url": f"{DEMO_TOS_BASE}/visual-craft-zh-kinetic-manifesto-poster-ecefe912.webp",
        "title": "Don't Blink — Chinese High-Energy Manifesto",
        "title_zh": "别眨眼 · 9:16 全中文高能宣言快字",
        **_KINETIC_PROMPTS,
        "featured": False,
        "sort_order": 7,
        "published": True,
        "template_reference": None,
    },
    {
        "slug": "visual-craft-kinetic-type-showreel",
        "section": "motion-design",
        "aspect": "16:9",
        "video_url": f"{DEMO_TOS_BASE}/visual-craft-kinetic-type-showreel-3cbf60f2.mp4",
        "poster_url": f"{DEMO_TOS_BASE}/visual-craft-kinetic-type-showreel-poster-b0317406.webp",
        "title": "Pure Kinetic Typography — Showreel",
        "title_zh": "纯文字高能动力学 Showreel",
        **_KINETIC_PROMPTS,
        "featured": False,
        "sort_order": 10,
        "published": True,
        "template_reference": None,
    },
    {
        "slug": "visual-craft-neo-ink-poster",
        "section": "motion-design",
        "aspect": "9:16",
        "video_url": f"{DEMO_TOS_BASE}/visual-craft-neo-ink-poster-2a36dca3.mp4",
        "poster_url": f"{DEMO_TOS_BASE}/visual-craft-neo-ink-poster-poster-34ddab71.webp",
        "title": "Order & Light — Neo Ink Dynamic Poster",
        "title_zh": "秩序与光 · 当代东方动态文字海报",
        **_KINETIC_PROMPTS,
        "featured": False,
        "sort_order": 11,
        "published": True,
        "template_reference": None,
    },
    {
        "slug": "product-promo-pulseflow-launch",
        "section": "beat-launch",
        "aspect": "16:9",
        "video_url": f"{DEMO_TOS_BASE}/product-promo-pulseflow-launch-76d890b3.mp4",
        "poster_url": f"{DEMO_TOS_BASE}/product-promo-pulseflow-launch-poster-cbda11db.webp",
        "title": "PulseFlow — Minimal App Launch",
        "title_zh": "PulseFlow 极简 App 上线宣传片",
        **_PRODUCT_PROMPTS,
        "featured": False,
        "sort_order": 12,
        "published": True,
        "template_reference": None,
    },
    {
        "slug": "product-promo-shaders-launch",
        "section": "beat-launch",
        "aspect": "16:9",
        "video_url": f"{DEMO_TOS_BASE}/product-promo-shaders-launch-91511e9c.mp4",
        "poster_url": f"{DEMO_TOS_BASE}/product-promo-shaders-launch-poster-021b009f.webp",
        "title": "Shaders — Where Agents Ship Magic",
        "title_zh": "Shaders · 产品发布大片",
        **_PRODUCT_PROMPTS,
        "featured": False,
        "sort_order": 11,
        "published": True,
        "template_reference": None,
    },
    {
        "slug": "product-promo-polymarket-walkthrough",
        "section": "walkthrough",
        "aspect": "16:9",
        "video_url": f"{DEMO_TOS_BASE}/product-promo-polymarket-walkthrough-5923e40c.mp4",
        "poster_url": f"{DEMO_TOS_BASE}/product-promo-polymarket-walkthrough-poster-18d2ec16.webp",
        "title": "Polymarket — Every Future Has a Price",
        "title_zh": "Polymarket · 实时数据平台宣传片",
        **_PRODUCT_PROMPTS,
        "featured": True,
        "sort_order": 6,
        "published": True,
        "template_reference": None,
    },
    {
        "slug": "product-promo-linear-launch",
        "section": "beat-launch",
        "aspect": "16:9",
        "video_url": f"{DEMO_TOS_BASE}/product-promo-linear-launch-3cd59e9f.mp4",
        "poster_url": f"{DEMO_TOS_BASE}/product-promo-linear-launch-poster-9cd385ad.webp",
        "title": "Linear — Purpose-Built Product Launch",
        "title_zh": "Linear · 极简产品发布宣传片",
        **_PRODUCT_PROMPTS,
        "featured": False,
        "sort_order": 10,
        "published": True,
        "template_reference": None,
    },
    {
        "slug": "product-promo-starbucks-holiday",
        "section": "brand-story",
        "aspect": "16:9",
        "video_url": f"{DEMO_TOS_BASE}/product-promo-starbucks-holiday-fdb8bb7c.mp4",
        "poster_url": f"{DEMO_TOS_BASE}/product-promo-starbucks-holiday-poster-c6d3ddc4.webp",
        "title": "Starbucks — Holiday Brand Film",
        "title_zh": "星巴克 · 节日品牌形象大片",
        **_PRODUCT_PROMPTS,
        "featured": False,
        "sort_order": 11,
        "published": True,
        "template_reference": None,
    },
    {
        "slug": "product-promo-nothing-brand",
        "section": "brand-story",
        "aspect": "16:9",
        "video_url": f"{DEMO_TOS_BASE}/product-promo-nothing-brand-21d50af8.mp4",
        "poster_url": f"{DEMO_TOS_BASE}/product-promo-nothing-brand-poster-8c8028a3.webp",
        "title": "Nothing — Remember When Tech Was Fun?",
        "title_zh": "Nothing · 硬件与点阵工业大片",
        **_PRODUCT_PROMPTS,
        "featured": True,
        "sort_order": 4,
        "published": True,
        "template_reference": None,
    },
    {
        "slug": "product-promo-stripe-demo",
        "section": "walkthrough",
        "aspect": "16:9",
        "video_url": f"{DEMO_TOS_BASE}/product-promo-stripe-demo-65b14620.mp4",
        "poster_url": f"{DEMO_TOS_BASE}/product-promo-stripe-demo-poster-a9296064.webp",
        "title": "Stripe — Financial Infrastructure Demo",
        "title_zh": "Stripe · 交互界面与金融基础设施演示",
        **_PRODUCT_PROMPTS,
        "featured": True,
        "sort_order": 12,
        "published": True,
        "template_reference": None,
    },
    {
        "slug": "product-promo-airbnb-brand",
        "section": "brand-story",
        "aspect": "16:9",
        "video_url": f"{DEMO_TOS_BASE}/product-promo-airbnb-brand-b9c5b0c8.mp4",
        "poster_url": f"{DEMO_TOS_BASE}/product-promo-airbnb-brand-poster-1406b6cd.webp",
        "title": "Airbnb — For Every Kind of Trip",
        "title_zh": "Airbnb · 纯白极简品牌动态大片",
        **_PRODUCT_PROMPTS,
        "featured": True,
        "sort_order": 13,
        "published": True,
        "template_reference": None,
    },
    {
        "slug": "product-promo-kaggle-editorial",
        "section": "walkthrough",
        "aspect": "1:1",
        "video_url": f"{DEMO_TOS_BASE}/product-promo-kaggle-editorial-af15201f.mp4",
        "poster_url": f"{DEMO_TOS_BASE}/product-promo-kaggle-editorial-poster-557219ed.webp",
        "title": "Square Editorial Website Promo",
        "title_zh": "方版社论风官网宣传",
        **_PRODUCT_PROMPTS,
        "featured": False,
        "sort_order": 13,
        "published": True,
        "template_reference": None,
    },
    {
        "slug": "vlog-discover-uk-montage",
        "section": "travel",
        "aspect": "16:9",
        "video_url": f"{DEMO_TOS_BASE}/vlog-discover-uk-montage-a03fdd9f.mp4",
        "poster_url": f"{DEMO_TOS_BASE}/vlog-discover-uk-montage-poster-2b24c640.webp",
        "title": "Discover the United Kingdom — Travel Montage",
        "title_zh": "发现英国 · 高能旅拍蒙太奇",
        **_MEMORY_PROMPTS,
        "featured": False,
        "sort_order": 9,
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
        **_MEMORY_PROMPTS,
        "featured": False,
        "sort_order": 15,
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
        **_DRAWING_PROMPTS,
        "featured": False,
        "sort_order": 14,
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
        **_FOOTAGE_PROMPTS,
        "featured": False,
        "sort_order": 17,
        "published": True,
        "template_reference": None,
    },
    {
        "slug": "ads-creator-kova-one-ad",
        "section": "performance-ads",
        "aspect": "9:16",
        "video_url": f"{DEMO_TOS_BASE}/ads-creator-kova-one-ad-96341262.mp4",
        "poster_url": f"{DEMO_TOS_BASE}/ads-creator-kova-one-ad-poster-58fa4dbb.webp",
        "title": "KOVA ONE — Minimalist ANC Headphones Ad",
        "title_zh": "KOVA ONE · 极简降噪耳机信息流广告",
        **_FOOTAGE_PROMPTS,
        "featured": True,
        "sort_order": 5,
        "published": True,
        "template_reference": None,
    },
    {
        "slug": "ads-creator-fortitude-talking-head",
        "section": "visual-talks",
        "aspect": "9:16",
        "video_url": f"{DEMO_TOS_BASE}/ads-creator-fortitude-talking-head-8a7ef2e2.mp4",
        "poster_url": f"{DEMO_TOS_BASE}/ads-creator-fortitude-talking-head-poster-688cd343.webp",
        "title": "Mental Fortitude — Visual Talking-Head",
        "title_zh": "心力比能力更重要 · 英文破框口播精剪",
        **_TALK_PROMPTS,
        "featured": True,
        "sort_order": 7,
        "published": True,
        "template_reference": None,
    },
    {
        "slug": "ads-creator-creator-cut-zh",
        "section": "visual-talks",
        "aspect": "9:16",
        "video_url": f"{DEMO_TOS_BASE}/ads-creator-creator-cut-zh-6ccc033e.mp4",
        "poster_url": f"{DEMO_TOS_BASE}/ads-creator-creator-cut-zh-poster-9876dd32.webp",
        "title": "High-Retention Creator Cut (ZH)",
        "title_zh": "高完播商业口播 · 九幕高频精剪",
        **_TALK_PROMPTS,
        "featured": False,
        "sort_order": 20,
        "published": True,
        "template_reference": None,
    },
    {
        "slug": "holiday-2026-story-journal",
        "section": "year-in-review",
        "aspect": "16:9",
        "video_url": f"{DEMO_TOS_BASE}/holiday-2026-story-journal-2db871de.mp4",
        "poster_url": f"{DEMO_TOS_BASE}/holiday-2026-story-journal-poster-d982eda3.webp",
        "title": "Our 2026 Holiday Zine — Tactile Collage",
        "title_zh": "我们的 2026 圣诞画册 · 动态拼贴回忆录",
        **_MEMORY_PROMPTS,
        "featured": False,
        "sort_order": 1,
        "published": True,
        "template_reference": None,
    },
    {
        "slug": "holiday-2026-cinema-montage",
        "section": "year-in-review",
        "aspect": "16:9",
        "video_url": f"{DEMO_TOS_BASE}/holiday-2026-cinema-montage-4a67a8bf.mp4",
        "poster_url": f"{DEMO_TOS_BASE}/holiday-2026-cinema-montage-poster-991250c2.webp",
        "title": "365 Days — 2026 Cinema Story Montage",
        "title_zh": "365 天 · 2026 电影故事年度混剪",
        **_MEMORY_PROMPTS,
        "featured": False,
        "sort_order": 2,
        "published": True,
        "template_reference": None,
    },
    {
        "slug": "holiday-champagne-gold-gala",
        "section": "holiday-cards",
        "aspect": "16:9",
        "video_url": f"{DEMO_TOS_BASE}/holiday-champagne-gold-gala-e0277747.mp4",
        "poster_url": f"{DEMO_TOS_BASE}/holiday-champagne-gold-gala-poster-3c2a8d94.webp",
        "title": "Champagne Gold Gala — Luxury Holiday Card",
        "title_zh": "香槟金盛典 · 奢华圣诞与新年贺卡",
        **_HOLIDAY_CARD_PROMPTS,
        "featured": False,
        "sort_order": 3,
        "published": True,
        "template_reference": None,
    },
    {
        "slug": "holiday-crimson-velvet-garland",
        "section": "holiday-cards",
        "aspect": "16:9",
        "video_url": f"{DEMO_TOS_BASE}/holiday-crimson-velvet-garland-39315b45.mp4",
        "poster_url": f"{DEMO_TOS_BASE}/holiday-crimson-velvet-garland-poster-d91c0c6c.webp",
        "title": "Royal Crimson Velvet — Classic Holiday Card",
        "title_zh": "皇家绯红丝绒 · 经典欧陆圣诞贺卡",
        **_HOLIDAY_CARD_PROMPTS,
        "featured": False,
        "sort_order": 4,
        "published": True,
        "template_reference": None,
    },
    {
        "slug": "product-promo-raycast-launch",
        "section": "beat-launch",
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
        "slug": "explainers-entropy-coffee",
        "section": "concepts",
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
        "slug": "explainers-ai-video-benchmark",
        "section": "data-stories",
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
        "slug": "product-promo-mira-launch",
        "section": "beat-launch",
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
        "slug": "explainers-ai-attention",
        "section": "concepts",
        "aspect": "16:9",
        "video_url": f"{DEMO_TOS_BASE}/explainers-ai-attention-e2851e5e.mp4",
        "poster_url": f"{DEMO_TOS_BASE}/explainers-ai-attention-poster-1008acab.webp",
        "title": "How AI Reads Between the Lines",
        "title_zh": "AI 如何读懂言外之意 · 注意力机制",
        **_EXPLAINER_PROMPTS,
        "featured": True,
        "sort_order": 11,
        "published": True,
        "template_reference": None,
    },
    {
        "slug": "vlog-24-hours-montage",
        "section": "everyday",
        "aspect": "16:9",
        "video_url": f"{DEMO_TOS_BASE}/vlog-24-hours-montage-59596592.mp4",
        "poster_url": f"{DEMO_TOS_BASE}/vlog-24-hours-montage-poster-87f1f0fe.webp",
        "title": "24 Hours — Cinematic Beat Montage",
        "title_zh": "城市二十四小时 · 30s 高燃卡点短片",
        **_MEMORY_PROMPTS,
        "featured": False,
        "sort_order": 7,
        "published": True,
        "template_reference": None,
    },
    {
        "slug": "explainers-lost-in-middle",
        "section": "concepts",
        "aspect": "16:9",
        "video_url": f"{DEMO_TOS_BASE}/explainers-lost-in-middle-03c2ddaf.mp4",
        "poster_url": f"{DEMO_TOS_BASE}/explainers-lost-in-middle-poster-c7f00c08.webp",
        "title": "Lost in the Middle — Context Limits",
        "title_zh": "迷失在中间 · 大模型长上下文双语科普",
        **_EXPLAINER_PROMPTS,
        "featured": True,
        "sort_order": 8,
        "published": True,
        "template_reference": None,
    },
    {
        "slug": "ads-creator-doomscrolling-talk",
        "section": "visual-talks",
        "aspect": "16:9",
        "video_url": f"{DEMO_TOS_BASE}/ads-creator-doomscrolling-talk-18190da1.mp4",
        "poster_url": f"{DEMO_TOS_BASE}/ads-creator-doomscrolling-talk-poster-cfb2f11a.webp",
        "title": "Why Scrolling Drains Your Energy",
        "title_zh": "为什么刷手机越刷越累 · 杂志感横屏口播",
        **_TALK_PROMPTS,
        "featured": True,
        "sort_order": 10,
        "published": True,
        "template_reference": None,
    },
    {
        "slug": "explainers-diffusion-vs-text",
        "section": "concepts",
        "aspect": "16:9",
        "video_url": f"{DEMO_TOS_BASE}/explainers-diffusion-vs-text-617f3246.mp4",
        "poster_url": f"{DEMO_TOS_BASE}/explainers-diffusion-vs-text-poster-d6c6a37e.webp",
        "title": "Diffusion vs. Text-Based Models",
        "title_zh": "扩散模型 vs 文本模型 · 双语机制拆解",
        **_EXPLAINER_PROMPTS,
        "featured": False,
        "sort_order": 12,
        "published": True,
        "template_reference": None,
    },
    {
        "slug": "explainers-embeddings-map",
        "section": "concepts",
        "aspect": "16:9",
        "video_url": f"{DEMO_TOS_BASE}/explainers-embeddings-map-d3f6072e.mp4",
        "poster_url": f"{DEMO_TOS_BASE}/explainers-embeddings-map-poster-739a1c40.webp",
        "title": "Embeddings — A Map of Meaning",
        "title_zh": "词向量 · 一张意义的地图",
        **_EXPLAINER_PROMPTS,
        "featured": False,
        "sort_order": 13,
        "published": True,
        "template_reference": None,
    },
    {
        "slug": "ads-creator-subtraction-talk",
        "section": "visual-talks",
        "aspect": "9:16",
        "video_url": f"{DEMO_TOS_BASE}/ads-creator-subtraction-talk-e6be40da.mp4",
        "poster_url": f"{DEMO_TOS_BASE}/ads-creator-subtraction-talk-poster-d77690b3.webp",
        "title": "Luxury Is Subtraction — Talking-Head",
        "title_zh": "高级感就是做减法 · 破框留白口播",
        **_TALK_PROMPTS,
        "featured": False,
        "sort_order": 18,
        "published": True,
        "template_reference": None,
    },
    {
        "slug": "ads-creator-ai-video-loop-talk",
        "section": "visual-talks",
        "aspect": "9:16",
        "video_url": f"{DEMO_TOS_BASE}/ads-creator-ai-video-loop-talk-1af37080.mp4",
        "poster_url": f"{DEMO_TOS_BASE}/ads-creator-ai-video-loop-talk-poster-c4939bcc.webp",
        "title": "Four-Step AI Video Engineering Loop",
        "title_zh": "AI 视频四步工程闭环 · 3D 口播精剪",
        **_TALK_PROMPTS,
        "featured": False,
        "sort_order": 19,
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
