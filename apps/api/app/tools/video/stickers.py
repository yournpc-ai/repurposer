"""Independent expressive sticker catalog & importer (strictly separate from UI icons).

Combines:
1. Local hand-drawn editorial doodle stickers (zero network, deterministic transparent RGBA PNGs).
2. Curated OpenMoji 15.0 illustrated color stickers (CC BY-SA 4.0, 618x618 transparent PNGs, zero API key)
   fetched on-demand with local disk caching and graceful offline fallback.

Always produces a numbered visual contact sheet (#0..#7) on search so the model inspects real sticker
artwork before importing, and supports optional die-cut white sticker borders on import.
"""

from __future__ import annotations

import asyncio
import base64
import hashlib
import io
import math
from dataclasses import dataclass
from pathlib import Path
from typing import Any

import cv2
import httpx
import numpy as np
from PIL import Image, ImageDraw

OPENMOJI_CDN = "https://cdn.jsdelivr.net/gh/hfg-gmuend/openmoji@15.0.0/color/618x618"
STICKER_CACHE_DIR = Path.home() / ".cache/rookie/stickers"


@dataclass(frozen=True)
class StickerEntry:
    sticker_id: str
    title: str
    style: str  # "doodle" | "illustrated"
    tags: tuple[str, ...]
    codepoint: str | None = None  # OpenMoji hex codepoint for illustrated stickers
    doodle_kind: str | None = None
    license_name: str = "CC0-1.0 (Built-in Doodle)"


# Built-in hand-drawn expressive doodle stickers (work 100% offline, crisp 512x512 transparent RGBA)
_DOODLE_CATALOG: tuple[StickerEntry, ...] = (
    StickerEntry("doodle:sparkle_burst", "Hand-Drawn Sparkle Burst", "doodle", ("sparkle", "star", "magic", "shine", "burst", "pop", "highlight", "accent", "闪光", "星芒", "高光"), doodle_kind="sparkle_burst"),
    StickerEntry("doodle:lightning_zap", "Comic Lightning Bolt", "doodle", ("lightning", "bolt", "zap", "energy", "fast", "electric", "hype", "beat", "闪电", "高能", "能量"), doodle_kind="lightning_zap"),
    StickerEntry("doodle:crown_sketch", "Sketchy Doodle Crown", "doodle", ("crown", "king", "queen", "vip", "hero", "best", "royal", "uk", "皇冠", "主角"), doodle_kind="crown_sketch"),
    StickerEntry("doodle:heart_pop", "Hand-Drawn Pop Heart", "doodle", ("heart", "love", "like", "cute", "vlog", "warm", "romance", "爱心", "喜欢", "可爱"), doodle_kind="heart_pop"),
    StickerEntry("doodle:exclamation_pop", "Comic Exclamation Burst", "doodle", ("wow", "bang", "shock", "alert", "exclamation", "comic", "reaction", "惊叹", "反转", "震惊"), doodle_kind="exclamation_pop"),
    StickerEntry("doodle:curved_arrow", "Hand-Drawn Swoosh Arrow", "doodle", ("arrow", "point", "look", "callout", "doodle", "swoosh", "handdrawn", "箭头", "指向", "手绘"), doodle_kind="curved_arrow"),
    StickerEntry("doodle:star_cluster", "Doodle Star Cluster", "doodle", ("stars", "sparkle", "night", "dream", "party", "celebrate", "星星", "星群", "派对"), doodle_kind="star_cluster"),
    StickerEntry("doodle:speech_cloud", "Comic Speech Bubble", "doodle", ("speech", "bubble", "talk", "chat", "quote", "comic", "callout", "对话气泡", "吐槽", "漫画"), doodle_kind="speech_cloud"),
    StickerEntry("doodle:flame_sticker", "Cartoon Flame Sticker", "doodle", ("fire", "flame", "hot", "lit", "energy", "workout", "fitness", "火焰", "燃", "热"), doodle_kind="flame_sticker"),
    StickerEntry("doodle:tape_strip", "Washi Tape Strip", "doodle", ("tape", "washi", "scrapbook", "collage", "paper", "journal", "diary", "胶带", "拼贴", "手账"), doodle_kind="tape_strip"),
)

# Curated OpenMoji 15.0 illustrated stickers (CC BY-SA 4.0)
_OPENMOJI_CATALOG: tuple[StickerEntry, ...] = (
    StickerEntry("openmoji:2708", "Airplane Travel Sticker", "illustrated", ("plane", "airplane", "flight", "travel", "trip", "vacation", "vlog", "飞机", "旅行"), codepoint="2708", license_name="CC BY-SA 4.0 (OpenMoji)"),
    StickerEntry("openmoji:1F9F3", "Luggage Suitcase Sticker", "illustrated", ("luggage", "suitcase", "travel", "trip", "pack", "vacation", "vlog", "行李箱", "旅行"), codepoint="1F9F3", license_name="CC BY-SA 4.0 (OpenMoji)"),
    StickerEntry("openmoji:1F4F8", "Flash Camera Sticker", "illustrated", ("camera", "photo", "snap", "flash", "vlog", "city", "photography", "相机", "拍照"), codepoint="1F4F8", license_name="CC BY-SA 4.0 (OpenMoji)"),
    StickerEntry("openmoji:1F5FA", "World Map Sticker", "illustrated", ("map", "world", "explore", "travel", "journey", "adventure", "地图", "探索"), codepoint="1F5FA", license_name="CC BY-SA 4.0 (OpenMoji)"),
    StickerEntry("openmoji:1F9ED", "Compass Explorer Sticker", "illustrated", ("compass", "explore", "adventure", "direction", "travel", "指南针", "探险"), codepoint="1F9ED", license_name="CC BY-SA 4.0 (OpenMoji)"),
    StickerEntry("openmoji:1F68C", "City Bus Sticker", "illustrated", ("bus", "london", "city", "commute", "street", "travel", "巴士", "城市"), codepoint="1F68C", license_name="CC BY-SA 4.0 (OpenMoji)"),
    StickerEntry("openmoji:1F680", "Rocket Launch Sticker", "illustrated", ("rocket", "launch", "startup", "fast", "growth", "space", "hype", "火箭", "发布"), codepoint="1F680", license_name="CC BY-SA 4.0 (OpenMoji)"),
    StickerEntry("openmoji:2615", "Hot Coffee Cup Sticker", "illustrated", ("coffee", "cafe", "tea", "morning", "drink", "warm", "diary", "咖啡", "热饮", "下午茶"), codepoint="2615", license_name="CC BY-SA 4.0 (OpenMoji)"),
    StickerEntry("openmoji:1FAD6", "Teapot Sticker", "illustrated", ("tea", "teapot", "british", "afternoon", "cafe", "cozy", "茶壶", "下午茶"), codepoint="1FAD6", license_name="CC BY-SA 4.0 (OpenMoji)"),
    StickerEntry("openmoji:1F950", "Croissant Bakery Sticker", "illustrated", ("croissant", "bakery", "cafe", "food", "breakfast", "paris", "europe", "可颂", "早餐"), codepoint="1F950", license_name="CC BY-SA 4.0 (OpenMoji)"),
    StickerEntry("openmoji:1F355", "Pizza Slice Sticker", "illustrated", ("pizza", "food", "party", "yum", "casual", "vlog", "披萨", "美食"), codepoint="1F355", license_name="CC BY-SA 4.0 (OpenMoji)"),
    StickerEntry("openmoji:1F35C", "Steaming Ramen Bowl Sticker", "illustrated", ("ramen", "noodles", "food", "japan", "travel", "hot", "拉面", "日本", "美食"), codepoint="1F35C", license_name="CC BY-SA 4.0 (OpenMoji)"),
    StickerEntry("openmoji:1F3A7", "Headphones Music Sticker", "illustrated", ("headphones", "music", "audio", "beat", "listen", "podcast", "耳机", "音乐"), codepoint="1F3A7", license_name="CC BY-SA 4.0 (OpenMoji)"),
    StickerEntry("openmoji:1F3B5", "Music Note Sticker", "illustrated", ("music", "note", "beat", "rhythm", "song", "vibe", "音符", "节拍"), codepoint="1F3B5", license_name="CC BY-SA 4.0 (OpenMoji)"),
    StickerEntry("openmoji:1F525", "Fire Flame Sticker", "illustrated", ("fire", "hot", "lit", "energy", "hype", "workout", "fitness", "火", "燃"), codepoint="1F525", license_name="CC BY-SA 4.0 (OpenMoji)"),
    StickerEntry("openmoji:26A1", "High Voltage Zap Sticker", "illustrated", ("lightning", "electric", "fast", "zap", "energy", "power", "闪电", "快"), codepoint="26A1", license_name="CC BY-SA 4.0 (OpenMoji)"),
    StickerEntry("openmoji:2728", "Sparkles Sticker", "illustrated", ("sparkles", "magic", "glow", "shine", "cute", "clean", "闪亮", "魔法"), codepoint="2728", license_name="CC BY-SA 4.0 (OpenMoji)"),
    StickerEntry("openmoji:1F389", "Party Popper Confetti Sticker", "illustrated", ("party", "celebrate", "confetti", "win", "holiday", "launch", "庆祝", "礼花"), codepoint="1F389", license_name="CC BY-SA 4.0 (OpenMoji)"),
    StickerEntry("openmoji:1F384", "Christmas Tree Sticker", "illustrated", ("christmas", "holiday", "winter", "tree", "festive", "gift", "圣诞树", "节日"), codepoint="1F384", license_name="CC BY-SA 4.0 (OpenMoji)"),
    StickerEntry("openmoji:1F381", "Wrapped Gift Box Sticker", "illustrated", ("gift", "present", "holiday", "birthday", "surprise", "christmas", "礼物", "惊喜"), codepoint="1F381", license_name="CC BY-SA 4.0 (OpenMoji)"),
    StickerEntry("openmoji:2744", "Snowflake Winter Sticker", "illustrated", ("snow", "snowflake", "winter", "cold", "christmas", "holiday", "雪花", "冬天"), codepoint="2744", license_name="CC BY-SA 4.0 (OpenMoji)"),
    StickerEntry("openmoji:1F4A1", "Light Bulb Idea Sticker", "illustrated", ("idea", "bulb", "tip", "explainer", "insight", "smart", "灵感", "科普", "灯泡"), codepoint="1F4A1", license_name="CC BY-SA 4.0 (OpenMoji)"),
    StickerEntry("openmoji:1F9E0", "Brain Thinking Sticker", "illustrated", ("brain", "mind", "think", "science", "explainer", "psychology", "大脑", "思考"), codepoint="1F9E0", license_name="CC BY-SA 4.0 (OpenMoji)"),
    StickerEntry("openmoji:1F3AF", "Bullseye Target Sticker", "illustrated", ("target", "goal", "focus", "bullseye", "ad", "conversion", "目标", "精准"), codepoint="1F3AF", license_name="CC BY-SA 4.0 (OpenMoji)"),
    StickerEntry("openmoji:1F3C6", "Trophy Winner Sticker", "illustrated", ("trophy", "win", "award", "champion", "best", "fitness", "奖杯", "冠军"), codepoint="1F3C6", license_name="CC BY-SA 4.0 (OpenMoji)"),
    StickerEntry("openmoji:1F4AA", "Flexed Biceps Fitness Sticker", "illustrated", ("fitness", "gym", "muscle", "strong", "workout", "sport", "健身", "力量"), codepoint="1F4AA", license_name="CC BY-SA 4.0 (OpenMoji)"),
    StickerEntry("openmoji:1F3C3", "Runner Action Sticker", "illustrated", ("run", "running", "fitness", "sport", "fast", "cardio", "跑步", "运动"), codepoint="1F3C3", license_name="CC BY-SA 4.0 (OpenMoji)"),
    StickerEntry("openmoji:1F60E", "Cool Sunglasses Face Sticker", "illustrated", ("cool", "sunglasses", "vibe", "fun", "attitude", "reaction", "酷", "墨镜"), codepoint="1F60E", license_name="CC BY-SA 4.0 (OpenMoji)"),
    StickerEntry("openmoji:1F929", "Star-Struck Reaction Sticker", "illustrated", ("wow", "amazed", "excited", "star", "reaction", "love", "惊艳", "星星眼"), codepoint="1F929", license_name="CC BY-SA 4.0 (OpenMoji)"),
    StickerEntry("openmoji:1F914", "Thinking Face Reaction Sticker", "illustrated", ("think", "question", "curious", "hmm", "reaction", "explainer", "思考", "疑问"), codepoint="1F914", license_name="CC BY-SA 4.0 (OpenMoji)"),
    StickerEntry("openmoji:1F4AF", "100 Score Stamp Sticker", "illustrated", ("100", "perfect", "score", "stamp", "approve", "hype", "满分", "完美"), codepoint="1F4AF", license_name="CC BY-SA 4.0 (OpenMoji)"),
    StickerEntry("openmoji:2602", "Umbrella Rain Sticker", "illustrated", ("umbrella", "rain", "london", "weather", "city", "street", "雨伞", "下雨"), codepoint="2602", license_name="CC BY-SA 4.0 (OpenMoji)"),
    StickerEntry("openmoji:1F308", "Rainbow Sky Sticker", "illustrated", ("rainbow", "color", "happy", "sky", "spring", "cute", "彩虹", "彩色"), codepoint="1F308", license_name="CC BY-SA 4.0 (OpenMoji)"),
    StickerEntry("openmoji:1F338", "Cherry Blossom Flower Sticker", "illustrated", ("sakura", "flower", "blossom", "japan", "spring", "aesthetic", "樱花", "花"), codepoint="1F338", license_name="CC BY-SA 4.0 (OpenMoji)"),
    StickerEntry("openmoji:1F3D4", "Snow-Capped Mountain Sticker", "illustrated", ("mountain", "highlands", "nature", "hike", "outdoor", "travel", "雪山", "自然"), codepoint="1F3D4", license_name="CC BY-SA 4.0 (OpenMoji)"),
    StickerEntry("openmoji:1F3F0", "Castle Landmark Sticker", "illustrated", ("castle", "europe", "uk", "edinburgh", "history", "travel", "城堡", "欧洲"), codepoint="1F3F0", license_name="CC BY-SA 4.0 (OpenMoji)"),
    StickerEntry("openmoji:1F451", "Royal Crown Sticker", "illustrated", ("crown", "royal", "uk", "king", "queen", "luxury", "皇冠", "皇家"), codepoint="1F451", license_name="CC BY-SA 4.0 (OpenMoji)"),
    StickerEntry("openmoji:1F4B8", "Flying Money Sticker", "illustrated", ("money", "cash", "finance", "deal", "save", "price", "钱", "省钱"), codepoint="1F4B8", license_name="CC BY-SA 4.0 (OpenMoji)"),
    StickerEntry("openmoji:1F4C8", "Chart Increasing Sticker", "illustrated", ("chart", "growth", "trend", "data", "finance", "up", "增长", "趋势"), codepoint="1F4C8", license_name="CC BY-SA 4.0 (OpenMoji)"),
    StickerEntry("openmoji:1F4BB", "Laptop Tech Sticker", "illustrated", ("laptop", "code", "tech", "work", "saas", "dev", "电脑", "科技"), codepoint="1F4BB", license_name="CC BY-SA 4.0 (OpenMoji)"),
    StickerEntry("openmoji:1F4F1", "Smartphone Screen Sticker", "illustrated", ("phone", "mobile", "app", "screen", "social", "手机", "应用"), codepoint="1F4F1", license_name="CC BY-SA 4.0 (OpenMoji)"),
    StickerEntry("openmoji:1F3AC", "Clapperboard Cinema Sticker", "illustrated", ("film", "cinema", "movie", "action", "director", "vlog", "场记板", "电影"), codepoint="1F3AC", license_name="CC BY-SA 4.0 (OpenMoji)"),
    StickerEntry("openmoji:1F431", "Cute Cat Sticker", "illustrated", ("cat", "pet", "cute", "animal", "vlog", "cozy", "猫", "可爱"), codepoint="1F431", license_name="CC BY-SA 4.0 (OpenMoji)"),
    StickerEntry("openmoji:1F436", "Happy Dog Sticker", "illustrated", ("dog", "pet", "cute", "animal", "vlog", "friend", "狗", "宠物"), codepoint="1F436", license_name="CC BY-SA 4.0 (OpenMoji)"),
)

ALL_STICKERS: tuple[StickerEntry, ...] = _DOODLE_CATALOG + _OPENMOJI_CATALOG
STICKERS_BY_ID: dict[str, StickerEntry] = {entry.sticker_id: entry for entry in ALL_STICKERS}


def _render_doodle_png(kind: str, size: int = 512) -> bytes:
    """Render a crisp, expressive hand-drawn editorial sticker PNG with transparent background."""
    img = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    draw = ImageDraw.Draw(img)
    c = size // 2
    ink = (22, 24, 30, 255)
    cream = (255, 252, 242, 255)
    yellow = (255, 214, 58, 255)
    coral = (242, 68, 82, 255)
    mint = (68, 214, 178, 255)
    sky = (78, 174, 255, 255)

    if kind == "sparkle_burst":
        # 4-point hand-drawn main star + two orbiting mini sparkles
        pts = [
            (c, 42), (c + 44, c - 44), (size - 42, c), (c + 44, c + 44),
            (c, size - 42), (c - 44, c + 44), (42, c), (c - 44, c - 44),
        ]
        draw.polygon(pts, fill=yellow, outline=ink)
        draw.line(pts + [pts[0]], fill=ink, width=12, joint="curve")
        for ox, oy, r, col in ((110, 118, 38, coral), (size - 102, size - 110, 32, mint)):
            sp = [(ox, oy - r), (ox + r // 3, oy - r // 3), (ox + r, oy), (ox + r // 3, oy + r // 3),
                  (ox, oy + r), (ox - r // 3, oy + r // 3), (ox - r, oy), (ox - r // 3, oy - r // 3)]
            draw.polygon(sp, fill=col, outline=ink)
            draw.line(sp + [sp[0]], fill=ink, width=7)
    elif kind == "lightning_zap":
        pts = [(290, 36), (116, 276), (236, 276), (192, 476), (398, 224), (274, 224)]
        draw.polygon(pts, fill=yellow, outline=ink)
        draw.line(pts + [pts[0]], fill=ink, width=14, joint="curve")
        draw.line([(165, 240), (262, 108)], fill=cream, width=10)
    elif kind == "crown_sketch":
        pts = [(68, 372), (56, 162), (168, 256), (256, 108), (344, 256), (456, 162), (444, 372)]
        draw.polygon(pts, fill=yellow, outline=ink)
        draw.line(pts + [pts[0]], fill=ink, width=14, joint="curve")
        draw.rounded_rectangle([68, 356, 444, 412], radius=18, fill=coral, outline=ink, width=12)
        for bx, by in ((56, 152), (256, 98), (456, 152)):
            draw.ellipse([bx - 22, by - 22, bx + 22, by + 22], fill=coral, outline=ink, width=10)
    elif kind == "heart_pop":
        pts = []
        for i in range(60):
            t = 2 * math.pi * i / 60
            x = 16 * (math.sin(t) ** 3)
            y = -(13 * math.cos(t) - 5 * math.cos(2 * t) - 2 * math.cos(3 * t) - math.cos(4 * t))
            pts.append((c + x * 12.2, c + y * 12.2 + 12))
        draw.polygon(pts, fill=coral, outline=ink)
        draw.line(pts + [pts[0]], fill=ink, width=14, joint="curve")
        draw.arc([120, 128, 220, 228], start=190, end=275, fill=cream, width=14)
    elif kind == "exclamation_pop":
        # Spiky comic burst + bold !
        pts = []
        for i in range(20):
            ang = 2 * math.pi * i / 20
            r = 224 if i % 2 == 0 else 150
            pts.append((c + math.cos(ang) * r, c + math.sin(ang) * r))
        draw.polygon(pts, fill=yellow, outline=ink)
        draw.line(pts + [pts[0]], fill=ink, width=12, joint="curve")
        draw.rounded_rectangle([c - 24, 118, c + 24, 294], radius=18, fill=coral, outline=ink, width=10)
        draw.ellipse([c - 26, 326, c + 26, 378], fill=coral, outline=ink, width=10)
    elif kind == "curved_arrow":
        arc_pts = []
        for i in range(28):
            u = i / 27
            x = 76 + u * 316
            y = 356 - math.sin(u * math.pi * 0.88) * 210
            arc_pts.append((x, y))
        draw.line(arc_pts, fill=ink, width=30, joint="curve")
        draw.line(arc_pts, fill=coral, width=16, joint="curve")
        head = [(424, 232), (324, 150), (350, 286)]
        draw.polygon(head, fill=coral, outline=ink)
        draw.line(head + [head[0]], fill=ink, width=12, joint="curve")
    elif kind == "star_cluster":
        def draw_star(cx: float, cy: float, r_out: float, r_in: float, fill_col):
            sp = []
            for i in range(10):
                ang = -math.pi / 2 + i * math.pi / 5
                r = r_out if i % 2 == 0 else r_in
                sp.append((cx + math.cos(ang) * r, cy + math.sin(ang) * r))
            draw.polygon(sp, fill=fill_col, outline=ink)
            draw.line(sp + [sp[0]], fill=ink, width=10, joint="curve")
        draw_star(220, 236, 138, 60, yellow)
        draw_star(378, 136, 72, 32, coral)
        draw_star(354, 368, 66, 30, sky)
    elif kind == "speech_cloud":
        draw.rounded_rectangle([46, 86, 466, 356], radius=76, fill=cream, outline=ink, width=14)
        tail = [(146, 344), (108, 444), (226, 350)]
        draw.polygon(tail, fill=cream)
        draw.line([tail[0], tail[1], tail[2]], fill=ink, width=14, joint="curve")
        for dx in (-84, 0, 84):
            draw.ellipse([c + dx - 22, 200, c + dx + 22, 244], fill=coral, outline=ink, width=8)
    elif kind == "flame_sticker":
        outer = [(256, 44), (358, 168), (412, 286), (366, 424), (256, 466), (146, 424), (102, 294), (156, 174)]
        inner = [(256, 176), (320, 276), (306, 396), (256, 426), (206, 396), (192, 276)]
        draw.polygon(outer, fill=coral, outline=ink)
        draw.line(outer + [outer[0]], fill=ink, width=14, joint="curve")
        draw.polygon(inner, fill=yellow, outline=ink)
        draw.line(inner + [inner[0]], fill=ink, width=10, joint="curve")
    else:  # tape_strip
        tape = Image.new("RGBA", (size, size), (0, 0, 0, 0))
        td = ImageDraw.Draw(tape)
        td.rounded_rectangle([54, 178, 458, 334], radius=12, fill=(247, 230, 178, 232), outline=ink, width=8)
        for sx in range(86, 440, 34):
            td.line([(sx, 184), (sx - 20, 328)], fill=(235, 114, 96, 170), width=10)
        img = tape.rotate(-9, resample=Image.Resampling.BICUBIC)

    buf = io.BytesIO()
    img.save(buf, format="PNG")
    return buf.getvalue()


async def _fetch_sticker_png(entry: StickerEntry) -> bytes:
    if entry.style == "doodle" and entry.doodle_kind:
        return await asyncio.to_thread(_render_doodle_png, entry.doodle_kind, 512)
    assert entry.codepoint is not None
    STICKER_CACHE_DIR.mkdir(parents=True, exist_ok=True)
    cached = STICKER_CACHE_DIR / f"openmoji_{entry.codepoint}.png"
    if cached.is_file() and cached.stat().st_size > 200:
        return await asyncio.to_thread(cached.read_bytes)
    url = f"{OPENMOJI_CDN}/{entry.codepoint}.png"
    async with httpx.AsyncClient(timeout=15, follow_redirects=True) as client:
        resp = await client.get(url)
        resp.raise_for_status()
        data = resp.content
    await asyncio.to_thread(cached.write_bytes, data)
    return data


def _score_entry(entry: StickerEntry, query_tokens: list[str], style: str) -> float:
    if style != "any" and entry.style != style:
        return -1.0
    if not query_tokens:
        return 1.0
    haystack_tags = " ".join(entry.tags).lower()
    haystack_title = entry.title.lower()
    score = 0.0
    for tok in query_tokens:
        if tok in entry.tags:
            score += 4.0
        elif tok in haystack_tags:
            score += 2.2
        if tok in haystack_title:
            score += 1.5
    return score


def _build_sticker_contact_sheet(items: list[tuple[int, StickerEntry, bytes]]) -> bytes:
    """Render a numbered #0..#N checkerboard preview grid of candidate stickers."""
    cols = min(4, max(1, len(items)))
    rows = (len(items) + cols - 1) // cols
    cell_w, cell_h = 240, 260
    sheet = Image.new("RGB", (cols * cell_w, rows * cell_h), (26, 29, 36))
    draw = ImageDraw.Draw(sheet)
    for pos, (idx, entry, png_bytes) in enumerate(items):
        r, c = divmod(pos, cols)
        ox, oy = c * cell_w, r * cell_h
        # Subtle checkerboard behind transparent sticker so alpha boundary is crystal clear
        for by in range(0, cell_w, 20):
            for bx in range(0, cell_w, 20):
                col = (44, 48, 58) if ((bx // 20 + by // 20) % 2 == 0) else (34, 37, 46)
                draw.rectangle([ox + bx, oy + by, ox + bx + 19, oy + by + 19], fill=col)
        with Image.open(io.BytesIO(png_bytes)) as sticker:
            rgba = sticker.convert("RGBA")
            rgba.thumbnail((cell_w - 32, cell_w - 32), Image.Resampling.LANCZOS)
            px = ox + (cell_w - rgba.width) // 2
            py = oy + (cell_w - rgba.height) // 2
            sheet.paste(rgba, (px, py), rgba)
        draw.rectangle([ox, oy + cell_w, ox + cell_w, oy + cell_h], fill=(18, 20, 26))
        label = f"#{idx} {entry.sticker_id}"
        draw.text((ox + 8, oy + cell_w + 4), label[:30], fill=(245, 245, 250))
        draw.rectangle([ox + 6, oy + 6, ox + 44, oy + 28], fill=(212, 34, 52))
        draw.text((ox + 12, oy + 10), f"#{idx}", fill=(255, 255, 255))
    buf = io.BytesIO()
    sheet.save(buf, format="JPEG", quality=88)
    return buf.getvalue()


async def search_sticker_candidates(
    *,
    query: str,
    style: str = "any",
    limit: int = 8,
) -> tuple[list[dict[str, Any]], bytes | None]:
    """Search expressive stickers and return metadata + numbered visual contact sheet JPEG."""
    tokens = [t.strip().lower() for t in query.replace(",", " ").replace("/", " ").split() if t.strip()]
    scored = []
    for entry in ALL_STICKERS:
        sc = _score_entry(entry, tokens, style)
        if sc > 0:
            scored.append((sc, entry))
    if not scored:
        # Fallback to diverse featured mix matching style filter
        pool = [e for e in ALL_STICKERS if style == "any" or e.style == style]
        scored = [(0.5, e) for e in pool]
    scored.sort(key=lambda pair: (-pair[0], pair[1].sticker_id))
    picks = [e for _, e in scored[: max(1, min(8, int(limit)))]]

    async def _load_one(entry: StickerEntry) -> tuple[StickerEntry, bytes | None]:
        try:
            return entry, await _fetch_sticker_png(entry)
        except Exception:  # noqa: BLE001 — graceful offline fallback
            return entry, None

    loaded = await asyncio.gather(*(_load_one(e) for e in picks))
    valid = [(i, e, b) for i, (e, b) in enumerate([(e, b) for e, b in loaded if b is not None])]
    if not valid:
        # Offline guaranteed doodle fallback
        fallback_entries = list(_DOODLE_CATALOG[: min(6, max(1, int(limit)))])
        valid = [(i, e, await _fetch_sticker_png(e)) for i, e in enumerate(fallback_entries)]

    sheet_jpeg = await asyncio.to_thread(_build_sticker_contact_sheet, valid) if valid else None
    items = [
        {
            "index": idx,
            "sticker_id": entry.sticker_id,
            "title": entry.title,
            "style": entry.style,
            "tags": list(entry.tags[:6]),
            "license": entry.license_name,
        }
        for idx, entry, _ in valid
    ]
    return items, sheet_jpeg


async def render_sticker_png(
    sticker_id: str,
    *,
    outline_px: int = 0,
    outline_color: str = "#FFFFFF",
) -> tuple[StickerEntry, bytes, int, int]:
    """Fetch/render one sticker PNG and optionally add a crisp die-cut border."""
    entry = STICKERS_BY_ID.get(sticker_id.strip())
    if entry is None:
        raise ValueError(f"Unknown sticker_id {sticker_id!r}. Call search_stickers first to pick an exact sticker_id.")
    raw_png = await _fetch_sticker_png(entry)

    def _process() -> tuple[bytes, int, int]:
        with Image.open(io.BytesIO(raw_png)) as im:
            rgba = np.asarray(im.convert("RGBA"))
        if outline_px > 0:
            from app.pipeline.subject_matting import _style_foreground

            pad = int(outline_px) + 6
            rgba = cv2.copyMakeBorder(rgba, pad, pad, pad, pad, cv2.BORDER_CONSTANT, value=(0, 0, 0, 0))
            rgba = _style_foreground(rgba, output_style="alpha", silhouette_color=outline_color, outline_px=outline_px)
        h, w = rgba.shape[:2]
        buf = io.BytesIO()
        Image.fromarray(rgba).save(buf, format="PNG")
        return buf.getvalue(), w, h

    png_bytes, width, height = await asyncio.to_thread(_process)
    return entry, png_bytes, width, height


def contact_sheet_data_url(jpeg: bytes) -> str:
    return "data:image/jpeg;base64," + base64.b64encode(jpeg).decode("ascii")


def bytes_sha256(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()
