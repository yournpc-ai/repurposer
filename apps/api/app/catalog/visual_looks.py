"""Curated Visual Looks catalog & deterministic L1/L2 visual recipe anchors.

Zero SQL tables: mirrors the static catalog paradigm of ``COLOR_GRADE_CATALOG`` and
``CURATED_MUSIC_CATALOG``. Every Look carries both human-scannable discovery metadata
(shown as image cards in ``ask_user`` with ``input_kind='look'``) and a strictly
L1/L2-validated ``VisualLookRecipe`` (exact hex palette, pinned ``FontId`` &
``TextStylePresetId``, real ``ColorGrade`` / ``PostProcessStack`` optics, plus
cross-scene composition & motion invariants) so selecting a Look narrows aesthetic
variance across 8–12 scenes without ever hardcoding styles into ``video_editor.j2``.
"""

from __future__ import annotations

import re
from typing import Any, Literal

from pydantic import BaseModel, ConfigDict, Field, model_validator

from app.editing.color_grades import (
    ColorGrade,
    ColorGradePresetId,
    color_grade_from_preset,
    normalize_color_grade_fields,
)
from app.editing.fonts import FontId
from app.editing.post_process import PostProcessStack, normalize_post_process_fields
from app.editing.styles import CompositionStyle
from app.editing.text_presets import TextStylePresetId

LookMedium = Literal[
    "editorial_print",
    "retro_display",
    "mixed_collage",
    "cinema_film",
    "studio_3d",
    "minimal_graphic",
    "handcrafted_doodle",
]

LookPolarity = Literal["dark", "light", "warm", "high_contrast"]

_HEX_PATTERN = r"^#[0-9a-fA-F]{6}$"


class LookPalette(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)

    theme: Literal["dark", "light"]
    canvas_bg: str = Field(pattern=_HEX_PATTERN)
    surface_bg: str = Field(pattern=_HEX_PATTERN)
    ink: str = Field(pattern=_HEX_PATTERN)
    accent: str = Field(pattern=_HEX_PATTERN)
    accent_secondary: str | None = Field(default=None, pattern=_HEX_PATTERN)

    def swatches(self) -> list[str]:
        colors = [self.canvas_bg, self.ink, self.accent]
        if self.accent_secondary:
            colors.append(self.accent_secondary)
        return colors


class LookTypography(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)

    display_font: FontId
    body_font: FontId
    subtitle_preset: TextStylePresetId
    subtitle_font: FontId
    hierarchy_note: str = Field(min_length=8, max_length=280)


class LookOptics(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)

    color_grade_preset: ColorGradePresetId | None = None
    color_grade_overrides: dict[str, Any] = Field(default_factory=dict)
    post_process: dict[str, Any] = Field(default_factory=dict)

    @model_validator(mode="after")
    def _validate_l1_contracts(self) -> "LookOptics":
        # Validate against live L1 ColorGrade & PostProcessStack models at import time.
        self.build_color_grade()
        self.build_post_process()
        return self

    def build_color_grade(self) -> ColorGrade | None:
        if self.color_grade_preset is None and not self.color_grade_overrides:
            return None
        if self.color_grade_preset is not None:
            return color_grade_from_preset(self.color_grade_preset, **self.color_grade_overrides)
        return ColorGrade(**normalize_color_grade_fields(self.color_grade_overrides))

    def build_post_process(self) -> PostProcessStack | None:
        if not self.post_process:
            return None
        return PostProcessStack(**normalize_post_process_fields(self.post_process))


class VisualLookRecipe(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)

    palette: LookPalette
    typography: LookTypography
    optics: LookOptics
    material_and_composition: str = Field(min_length=16, max_length=420)
    motion_damping: str = Field(min_length=12, max_length=280)
    cross_scene_invariants: list[str] = Field(min_length=3, max_length=5)


class CuratedLook(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)

    look_id: str = Field(pattern=r"^[a-z0-9]+(?:-[a-z0-9]+)*$", max_length=64)
    title: str = Field(min_length=2, max_length=64)
    title_zh: str = Field(min_length=2, max_length=64)
    medium: LookMedium
    polarity: LookPolarity
    summary: str = Field(min_length=12, max_length=200)
    summary_zh: str = Field(min_length=8, max_length=160)
    preview_url: str = Field(min_length=4, max_length=240)
    preview_aspect: Literal["16:9", "3:2", "4:3"] = "3:2"
    tags: list[str] = Field(min_length=3, max_length=24)
    moods: list[str] = Field(min_length=2, max_length=10)
    recipe: VisualLookRecipe

    def to_composition_style(self) -> CompositionStyle:
        palette = self.recipe.palette
        return CompositionStyle(
            theme=palette.theme,
            canvas_bg=palette.canvas_bg,
            surface_bg=palette.surface_bg,
            ink=palette.ink,
            accent_color=palette.accent,
            accent_secondary=palette.accent_secondary,
        )


CURATED_VISUAL_LOOKS: tuple[CuratedLook, ...] = (
    CuratedLook(
        look_id="risograph-zine",
        title="Risograph Zine Collage",
        title_zh="孔版蓝图拼贴",
        medium="mixed_collage",
        polarity="warm",
        summary="Photoreal subject anchored over cobalt risograph blueprint ink, torn-paper edges, and loose editorial sketch lines on warm tactile stock.",
        summary_zh="保留实景主体质感，背景压缩为钴蓝孔版印刷场，以撕纸边缘、手绘铅笔线与克制排印拼接。",
        preview_url="/looks/risograph-zine.webp",
        preview_aspect="3:2",
        tags=[
            "zine", "risograph", "collage", "blueprint", "editorial", "paper", "print", "architecture", "culture",
            "拼贴", "孔版印刷", "蓝图", "插画", "独立杂志", "撕纸", "手绘线", "人文", "城市",
        ],
        moods=["editorial", "artistic", "tactile", "contemplative", "文艺", "手作", "独立杂志"],
        recipe=VisualLookRecipe(
            palette=LookPalette(
                theme="light",
                canvas_bg="#F3EDE0",
                surface_bg="#EAE2D0",
                ink="#1D1B18",
                accent="#2151B5",
                accent_secondary="#C95A3B",
            ),
            typography=LookTypography(
                display_font="playfair-display",
                body_font="noto-serif-sc",
                subtitle_preset="clean",
                subtitle_font="noto-serif-sc",
                hierarchy_note="Small quiet editorial captions in charcoal serif; reserve display serif for one architectural title beat per act, zero pill badges.",
            ),
            optics=LookOptics(
                color_grade_preset="editorial_mono",
                color_grade_overrides={"intensity": 0.42, "temperature": 0.14, "contrast": 0.12, "saturation": -0.18},
                post_process={"surface_texture": "warm_paper", "surface_opacity": 0.24, "grain": 0.16, "vignette": 0.10},
            ),
            material_and_composition=(
                "Keep the primary photographic subject sharp and intact via extract_subject as the tactile anchor; "
                "compress secondary environments into a single-ink cobalt risograph/halftone blueprint layer bridged by "
                "hand-drawn rough.js sketch strokes and irregular torn-paper masks with >=35% warm paper breathing room."
            ),
            motion_damping=(
                "Stepped editorial paper settles (ease-out cubic, 0.35–0.5s, zero rubbery bounce); "
                "use masked paper-tear reveals and crisp match cuts rather than blurry dissolves."
            ),
            cross_scene_invariants=[
                "Warm paper substrate (#F3EDE0) and cobalt blueprint ink (#2151B5) remain locked across every scene.",
                "Never tint or degrade the primary photographic hero subject; keep print stylization on background/graphic layers.",
                "Limit screen typography to at most one quiet editorial phrase per beat; keep all four corners uncluttered.",
            ],
        ),
    ),
    CuratedLook(
        look_id="crt-phosphor-terminal",
        title="CRT Phosphor Terminal",
        title_zh="CRT 荧光复古终端",
        medium="retro_display",
        polarity="dark",
        summary="Monochrome phosphor-green CRT scanlines, subtle pixelation, and crisp retro telemetry windows framing sharp subjects.",
        summary_zh="荧光绿扫描线、克制像素颗粒与复古单色终端数据浮窗，自带低保真科幻与硬核极客气质。",
        preview_url="/looks/crt-phosphor-terminal.webp",
        preview_aspect="3:2",
        tags=[
            "crt", "retro", "terminal", "pixel", "cyber", "tech", "hacker", "phosphor", "lo-fi", "gaming",
            "复古", "终端", "扫描线", "像素", "赛博", "科技", "极客", "绿屏", "界面",
        ],
        moods=["retro", "technical", "mysterious", "cyber", "硬核", "复古科技", "神秘"],
        recipe=VisualLookRecipe(
            palette=LookPalette(
                theme="dark",
                canvas_bg="#07100A",
                surface_bg="#0F1F15",
                ink="#D8F8E1",
                accent="#4ADE80",
                accent_secondary="#F59E0B",
            ),
            typography=LookTypography(
                display_font="jetbrains-mono",
                body_font="noto-sans-sc",
                subtitle_preset="subtitle_box",
                subtitle_font="jetbrains-mono",
                hierarchy_note="Tabular monospace headers with 1px phosphor frame borders; keep telemetry numbers genuine to the story, never fake gibberish.",
            ),
            optics=LookOptics(
                color_grade_preset="vintage_vhs",
                color_grade_overrides={"intensity": 0.58, "contrast": 0.18, "shadows_tint": "#071A0F", "highlights_tint": "#C9FFD9"},
                post_process={"bloom": 0.24, "chromatic_aberration": 0.18, "grain": 0.22, "vignette": 0.28},
            ),
            material_and_composition=(
                "Pair a single crisp central subject (video/portrait/illustration) with subtle horizontal CRT scanlines "
                "and 1–2 restrained monochrome terminal readout panels positioned cleanly away from the face/focal core; "
                "maintain deep phosphor black margins (#07100A) so glowing green strokes stay legible."
            ),
            motion_damping=(
                "Snappy stepped terminal ticks and crisp 120–180ms linear/ease-out panel snaps; "
                "use wipe/scanline reveals and hard digital cuts synced to mechanical/electrical SFX."
            ),
            cross_scene_invariants=[
                "Phosphor dark canvas (#07100A) and emerald accent (#4ADE80) with subtle scanline texture hold across all acts.",
                "At most two crisp terminal data overlays visible simultaneously so the main subject always owns center stage.",
                "Optical bloom stays <=0.25 and chromatic aberration <=0.20 so monospace text remains razor-readable.",
            ],
        ),
    ),
    CuratedLook(
        look_id="playful-doodle-collage",
        title="Playful Doodle Studio",
        title_zh="实拍手绘涂鸦海报",
        medium="handcrafted_doodle",
        polarity="light",
        summary="Crisp real-world product or lifestyle photography accented with charming black-and-white hand-drawn doodles and playful editorial rhythm.",
        summary_zh="干净明亮的真实商品/生活实拍，叠加俏皮灵动的黑白手绘涂鸦线条与简笔小角色，松弛有网感。",
        preview_url="/looks/playful-doodle-collage.webp",
        preview_aspect="3:2",
        tags=[
            "doodle", "heytea", "food", "beverage", "lifestyle", "handdrawn", "cute", "product", "social", "sketch",
            "喜茶风", "涂鸦", "手绘", "美食", "饮品", "生活", "可爱", "海报", "种草", "轻快",
        ],
        moods=["playful", "fresh", "friendly", "lively", "俏皮", "清新", "活泼", "网感"],
        recipe=VisualLookRecipe(
            palette=LookPalette(
                theme="light",
                canvas_bg="#FAF7F0",
                surface_bg="#F1ECE1",
                ink="#161614",
                accent="#4E7A27",
                accent_secondary="#E86A33",
            ),
            typography=LookTypography(
                display_font="smiley-sans",
                body_font="noto-sans-sc",
                subtitle_preset="outline",
                subtitle_font="noto-sans-sc",
                hierarchy_note="Expressive hand-crafted display wordmarks paired with clean rounded/sans body copy; keep doodles playful but sparse.",
            ),
            optics=LookOptics(
                color_grade_preset="clean_studio",
                color_grade_overrides={"intensity": 0.65, "exposure": 0.05, "saturation": 0.08, "temperature": 0.08},
                post_process={"surface_texture": "warm_paper", "surface_opacity": 0.12, "grain": 0.06},
            ),
            material_and_composition=(
                "Keep real photography or product cutouts bright, sharp, and hero-scaled on a clean cream studio canvas (#FAF7F0); "
                "draw witty black ink rough.js/SVG doodle annotations (arrows, sparkles, tiny expressive characters) around—never obscuring—the product."
            ),
            motion_damping=(
                "Lively overshoot spring pops (gentle squash-and-stretch on doodles, staggered 60–90ms stroke draw-ins) "
                "contrasted with rock-steady product anchor shots."
            ),
            cross_scene_invariants=[
                "Clean cream studio ground (#FAF7F0) and ink-black hand-drawn stroke weight (~2.5–3.5px) remain uniform across all cuts.",
                "Zero heavy bloom or dark vignette; real food/product photography keeps natural color fidelity.",
                "Doodles always interact physically with the hero silhouette (pointing, peeking, framing) rather than floating randomly.",
            ],
        ),
    ),
    CuratedLook(
        look_id="fine-art-postcard",
        title="Fine-Art Museum Postcard",
        title_zh="奶油高级感明信片",
        medium="editorial_print",
        polarity="light",
        summary="Full-bleed scenic photography paired with generous cream gallery margins, delicate serif typography, miniature ink accents, and 3-swatch color blocks.",
        summary_zh="上方通透实景摄影配下方奶油美术纸留白，点缀极简排印、水彩小图与提取色块，克制耐看。",
        preview_url="/looks/fine-art-postcard.webp",
        preview_aspect="3:2",
        tags=[
            "postcard", "travel", "vlog", "minimal", "gallery", "museum", "scenic", "fuji", "fine-art", "editorial",
            "明信片", "高级感", "旅行", "风景", "美术馆", "奶油纸", "留白", "色卡", "治愈",
        ],
        moods=["serene", "refined", "nostalgic", "curated", "治愈", "高级", "静谧", "克制"],
        recipe=VisualLookRecipe(
            palette=LookPalette(
                theme="light",
                canvas_bg="#F7F3EA",
                surface_bg="#EFE9DC",
                ink="#22252A",
                accent="#4A6B82",
                accent_secondary="#C99449",
            ),
            typography=LookTypography(
                display_font="playfair-display",
                body_font="lxgw-wenkai",
                subtitle_preset="clean",
                subtitle_font="lxgw-wenkai",
                hierarchy_note="Wide-tracked small uppercase display titles paired with quiet WenKai/serif notes and delicate hairline rules.",
            ),
            optics=LookOptics(
                color_grade_preset="fuji_classic",
                color_grade_overrides={"intensity": 0.68, "exposure": 0.04, "saturation": -0.06, "grain": 0.14},
                post_process={"surface_texture": "rice_paper", "surface_opacity": 0.16, "grain": 0.10},
            ),
            material_and_composition=(
                "Frame real scenic or lifestyle imagery cleanly with balanced gallery margins on warm ivory paper (#F7F3EA); "
                "pair quiet typographic location/mood anchors and a restrained 3-square palette swatch bar extracted from the scene."
            ),
            motion_damping=(
                "Unhurried, zero-overshoot ease-out glides (0.6–0.9s), subtle 2–4% slow push-ins on photography, "
                "and generous 1.0–1.5s earned stillness on hero postcard holds."
            ),
            cross_scene_invariants=[
                "Ivory paper ground (#F7F3EA), slate ink (#22252A), and consistent gallery border proportions hold across every chapter.",
                "Every transition stays calm (clean cut or soft luma_fade); never use frantic whip pans or bouncy cartoons.",
                "Keep text density ultra-low so the photography and cream negative space carry the emotion.",
            ],
        ),
    ),
    CuratedLook(
        look_id="grainy-poetic-silhouette",
        title="Grainy Poetic Poster",
        title_zh="颗粒剪影简约海报",
        medium="minimal_graphic",
        polarity="warm",
        summary="Tactile warm-sand paper grain, stark dark silhouettes, vast quiet negative space, and a single luminous accent gesture.",
        summary_zh="暖米纸质颗粒、深墨剪影与大面积留白，仅在一处关键情绪动作点亮单一高饱和强调色。",
        preview_url="/looks/grainy-poetic-silhouette.webp",
        preview_aspect="3:2",
        tags=[
            "minimal", "poster", "silhouette", "grain", "poetic", "essay", "story", "art", "monologue",
            "简约海报", "颗粒", "剪影", "留白", "诗意", "独白", "故事", "艺术感", "情绪",
        ],
        moods=["poetic", "intimate", "minimal", "emotional", "诗意", "克制", "走心", "极简"],
        recipe=VisualLookRecipe(
            palette=LookPalette(
                theme="light",
                canvas_bg="#EAE1CE",
                surface_bg="#E0D5BE",
                ink="#1B1917",
                accent="#E68A1E",
                accent_secondary="#5C5346",
            ),
            typography=LookTypography(
                display_font="lxgw-wenkai",
                body_font="noto-serif-sc",
                subtitle_preset="clean",
                subtitle_font="lxgw-wenkai",
                hierarchy_note="Whisper-quiet small-scale poetic line anchored in open negative space; never oversized loud banners.",
            ),
            optics=LookOptics(
                color_grade_preset="editorial_mono",
                color_grade_overrides={"intensity": 0.55, "temperature": 0.22, "contrast": 0.20, "grain": 0.34},
                post_process={"surface_texture": "warm_paper", "surface_opacity": 0.28, "grain": 0.32, "vignette": 0.14},
            ),
            material_and_composition=(
                "Reserve 60%+ of the canvas as quiet tactile warm-sand paper (#EAE1CE); stage dark charcoal silhouettes "
                "or high-contrast monochrome footage anchored to one edge, illuminating only a single emotional detail in warm ember orange (#E68A1E)."
            ),
            motion_damping=(
                "Slow, weightless poetic drift and lingering fades; zero elastic bounce, letting silence and held stillness carry emotional turns."
            ),
            cross_scene_invariants=[
                "Warm parchment paper (#EAE1CE), charcoal silhouette ink (#1B1917), and single ember accent (#E68A1E) stay strictly disciplined.",
                "Never introduce a third bright hue; color appears only at the emotional focal gesture.",
                "Maintain >=55% open negative space on every poetic beat.",
            ],
        ),
    ),
    CuratedLook(
        look_id="obsidian-studio-optics",
        title="Obsidian 3D Studio Optics",
        title_zh="暗室影棚三维光学",
        medium="studio_3d",
        polarity="dark",
        summary="Deep obsidian cyclorama, sculpted Three.js rim lighting, brushed dark metal & glass depth, and restrained ice-cyan optical highlights.",
        summary_zh="深黑曜石暗室影棚、精雕立体轮廓光与玻璃金属纵深质感，配克制冰青光学高光与电影景深。",
        preview_url="/looks/obsidian-studio-optics.webp",
        preview_aspect="3:2",
        tags=[
            "3d", "obsidian", "dark", "product", "hardware", "ai", "launch", "studio", "glass", "optics", "tech",
            "暗室", "三维", "影棚", "科技发布", "硬件", "玻璃", "光学", "金属", "旗舰", "AI",
        ],
        moods=["sleek", "premium", "futuristic", "authoritative", "高端", "旗舰", "沉浸", "科技感"],
        recipe=VisualLookRecipe(
            palette=LookPalette(
                theme="dark",
                canvas_bg="#0A0C10",
                surface_bg="#141821",
                ink="#F3F5F9",
                accent="#38BDF8",
                accent_secondary="#94A3B8",
            ),
            typography=LookTypography(
                display_font="inter",
                body_font="noto-sans-sc",
                subtitle_preset="glass",
                subtitle_font="noto-sans-sc",
                hierarchy_note="Tight-tracked crisp geometric sans headlines floating in spatial depth; zero noisy borders or neon rainbow gradients.",
            ),
            optics=LookOptics(
                color_grade_preset="clean_studio",
                color_grade_overrides={"intensity": 0.72, "contrast": 0.18, "shadows_tint": "#0C1524", "highlights_tint": "#EDF7FF"},
                post_process={
                    "bloom": 0.22,
                    "bloom_threshold": 0.78,
                    "anamorphic_streak": 0.16,
                    "anamorphic_tint": "#7DD3FC",
                    "vignette": 0.24,
                    "grain": 0.08,
                },
            ),
            material_and_composition=(
                "Stage real product UI, 3D .glb hardware, or sculptural 3D geometry inside an obsidian studio cyclorama "
                "using async WebGPU + TSL (ctx.libs.THREE_WEBGPU, await ctx.getWebGPURenderer, ctx.libs.TSL, ctx.createStudioEnv(renderer, 'obsidian_rim')) "
                "and ctx.theme (background, accent, accentSecondary, toneCool, toneWarm); sculpt silhouette separation with directional rim light and camera.z depth."
            ),
            motion_damping=(
                "Weighted cinema-rig inertia (cubic ease-in-out camera push-ins and slow orbital arcs, 0.7–1.2s); "
                "crisp scale/zoom_through handoffs into hero reveals."
            ),
            cross_scene_invariants=[
                "Deep obsidian cyclorama (#0A0C10) with silver-white typography (#F3F5F9) and cool ice-cyan rim accent (#38BDF8) across all acts.",
                "Never use purple/magenta neon slop; rely on neutral dark surfaces + directional specular highlights.",
                "Bypass optical bloom on sharp 1px UI screencasts via post_process_bypass so interface copy stays razor-sharp.",
            ],
        ),
    ),
    CuratedLook(
        look_id="kodak-golden-cinema",
        title="Kodak Golden 35mm Cinema",
        title_zh="柯达暖阳 35mm 电影胶片",
        medium="cinema_film",
        polarity="warm",
        summary="Sunlit 35mm analog film warmth, subtle crimson highlight halation, tactile cinema grain, and human-first documentary framing.",
        summary_zh="35mm 模拟胶片暖阳影调、柔和红橙高光光晕与细腻电影颗粒，强调真实人味与叙事呼吸。",
        preview_url="/looks/kodak-golden-cinema.webp",
        preview_aspect="3:2",
        tags=[
            "film", "kodak", "35mm", "cinema", "documentary", "human", "warm", "storytelling", "talking-head", "vlog",
            "胶片", "电影感", "暖阳", "纪录片", "口播", "人物", "故事片", "温暖", "实拍",
        ],
        moods=["warm", "cinematic", "authentic", "human", "温暖", "电影感", "真诚", "叙事"],
        recipe=VisualLookRecipe(
            palette=LookPalette(
                theme="dark",
                canvas_bg="#14110F",
                surface_bg="#211C18",
                ink="#FAF3E8",
                accent="#D97736",
                accent_secondary="#E8C38E",
            ),
            typography=LookTypography(
                display_font="montserrat",
                body_font="noto-sans-sc",
                subtitle_preset="clean",
                subtitle_font="noto-sans-sc",
                hierarchy_note="Warm cream cinema subtitles and understated wide-spaced title cards; let faces and real environments speak first.",
            ),
            optics=LookOptics(
                color_grade_preset="kodak_warm",
                color_grade_overrides={"intensity": 0.78, "halation": 0.24, "grain": 0.22, "vignette": 0.20},
                post_process={"halation": 0.24, "grain": 0.22, "vignette": 0.18, "surface_texture": "film_matte", "surface_opacity": 0.12},
            ),
            material_and_composition=(
                "Lead with full-bleed real footage, natural skin tones, and warm golden-hour split toning; "
                "use J/L-cut audio bridges, clean eye-line framing, and restrained lower-third typography without floating UI chrome."
            ),
            motion_damping=(
                "Organic human camera breath and motivated hard cuts at speech valleys; "
                "avoid synthetic 3D spins or bouncy UI springs."
            ),
            cross_scene_invariants=[
                "Warm tungsten cream ink (#FAF3E8) and terracotta-gold highlights (#D97736) unify all footage and title cards.",
                "Preserve natural skin tones and subtle 35mm halation/grain consistently across A-roll and B-roll.",
                "Use hard cuts and J/L-cut overlaps across faces; never alpha-crossfade two portraits.",
            ],
        ),
    ),
    CuratedLook(
        look_id="swiss-editorial-grid",
        title="Swiss Editorial Grid",
        title_zh="瑞士网格建筑排版",
        medium="editorial_print",
        polarity="high_contrast",
        summary="Razor-sharp alabaster architectural canvas, bold condensed display type, 1px hairline grids, and punchy international vermilion accents.",
        summary_zh="利落建筑感浅白底板、极高对比无衬线大字与 1px 精密网格线，以一抹国际朱红锁定数据与核心论点。",
        preview_url="/looks/swiss-editorial-grid.webp",
        preview_aspect="3:2",
        tags=[
            "swiss", "grid", "typography", "data", "explainer", "business", "saas", "editorial", "bold", "clean",
            "瑞士风格", "网格", "排版", "科普", "数据", "商业", "清晰", "现代", "高对比", "报告",
        ],
        moods=["sharp", "authoritative", "modern", "analytical", "利落", "专业", "理性", "醒目"],
        recipe=VisualLookRecipe(
            palette=LookPalette(
                theme="light",
                canvas_bg="#F8F8F6",
                surface_bg="#EFEFEB",
                ink="#111113",
                accent="#E11D48",
                accent_secondary="#2563EB",
            ),
            typography=LookTypography(
                display_font="bebas-neue",
                body_font="noto-sans-sc",
                subtitle_preset="label_strip",
                subtitle_font="noto-sans-sc",
                hierarchy_note="High-contrast scale jump (massive architectural numerals/headlines vs crisp 1px-ruled small metadata); zero soft drop shadows.",
            ),
            optics=LookOptics(
                color_grade_preset="clean_studio",
                color_grade_overrides={"intensity": 0.55, "contrast": 0.14, "saturation": -0.04},
                post_process={"surface_texture": "none"},
            ),
            material_and_composition=(
                "Build razor-sharp asymmetric Swiss grid layouts on alabaster (#F8F8F6) using 1px charcoal hairlines, "
                "decisive typographic scale contrast, clean D3/SVG data charts, and a single surgical vermilion accent (#E11D48) for the hero proof."
            ),
            motion_damping=(
                "Brisk critically-damped mechanical snaps (0.24–0.38s, zero overshoot), mask-wipe line reveals, and tight beat-locked cuts."
            ),
            cross_scene_invariants=[
                "Alabaster ground (#F8F8F6), pure charcoal ink (#111113), and international vermilion (#E11D48) remain locked across all scenes.",
                "Zero optical bloom, blur, or heavy vignette—protect 1px hairline and chart sharpness everywhere.",
                "Every slide/scene presents exactly one focal visual proof or metric inside an explicit grid hierarchy.",
            ],
        ),
    ),
)

_LOOKS_BY_ID: dict[str, CuratedLook] = {look.look_id: look for look in CURATED_VISUAL_LOOKS}


def get_visual_look(look_id: str | None) -> CuratedLook | None:
    if not look_id or not isinstance(look_id, str):
        return None
    return _LOOKS_BY_ID.get(look_id.strip().lower())


def list_visual_looks() -> list[CuratedLook]:
    return list(CURATED_VISUAL_LOOKS)


def _query_tokens(query: str | None) -> list[str]:
    if not query:
        return []
    raw = query.strip().lower()
    if not raw:
        return []
    # Split ASCII words while keeping contiguous CJK phrases and 2-char bigrams searchable.
    tokens: list[str] = []
    for part in re.findall(r"[a-z0-9][a-z0-9_-]*|[\u4e00-\u9fff]+", raw):
        tokens.append(part)
        if re.fullmatch(r"[\u4e00-\u9fff]{3,}", part):
            for idx in range(len(part) - 1):
                tokens.append(part[idx : idx + 2])
    return list(dict.fromkeys(tokens))


def search_visual_looks(
    *,
    query: str | None = None,
    polarity: LookPolarity | None = None,
    medium: LookMedium | None = None,
    ids: list[str] | None = None,
    limit: int = 8,
) -> list[CuratedLook]:
    """Search curated visual looks by bilingual semantic tags, polarity, medium, or explicit IDs."""
    bounded_limit = max(1, min(int(limit or 8), len(CURATED_VISUAL_LOOKS)))
    if ids:
        found: list[CuratedLook] = []
        for raw_id in dict.fromkeys(ids):
            look = get_visual_look(raw_id)
            if look is not None:
                found.append(look)
        return found[: max(bounded_limit, len(found))]

    pool = list(CURATED_VISUAL_LOOKS)
    if polarity:
        pool = [item for item in pool if item.polarity == polarity]
    if medium:
        pool = [item for item in pool if item.medium == medium]
    if not pool:
        return []

    tokens = _query_tokens(query)
    if not tokens:
        # Spread polarities and mediums evenly so the director sees full-color-wheel range.
        ordered: list[CuratedLook] = []
        remaining = list(pool)
        used_polarities: set[str] = set()
        used_mediums: set[str] = set()
        while remaining and len(ordered) < bounded_limit:
            pick = next(
                (
                    item
                    for item in remaining
                    if item.polarity not in used_polarities and item.medium not in used_mediums
                ),
                None,
            ) or next(
                (item for item in remaining if item.polarity not in used_polarities),
                remaining[0],
            )
            ordered.append(pick)
            remaining.remove(pick)
            used_polarities.add(pick.polarity)
            used_mediums.add(pick.medium)
            if len(used_polarities) >= len({item.polarity for item in pool}):
                used_polarities.clear()
            if len(used_mediums) >= len({item.medium for item in pool}):
                used_mediums.clear()
        return ordered

    scored: list[tuple[float, int, CuratedLook]] = []
    for idx, item in enumerate(pool):
        tags_lower = [t.lower() for t in item.tags]
        moods_lower = [m.lower() for m in item.moods]
        haystack = " ".join(
            [
                item.look_id,
                item.title.lower(),
                item.title_zh.lower(),
                item.summary.lower(),
                item.summary_zh.lower(),
                item.medium,
                item.polarity,
                *tags_lower,
                *moods_lower,
            ]
        )
        score = 0.0
        for tok in tokens:
            if tok == item.look_id:
                score += 12.0
            if tok in tags_lower or tok in moods_lower:
                score += 5.0
            elif tok in item.title.lower() or tok in item.title_zh.lower():
                score += 4.0
            elif tok in haystack:
                score += 2.0
        if score > 0:
            scored.append((score, -idx, item))

    if not scored:
        return []
    scored.sort(key=lambda row: (row[0], row[1]), reverse=True)
    return [row[2] for row in scored[:bounded_limit]]


def format_look_style_anchor(look: CuratedLook) -> str:
    """Compact <=600 char deterministic style anchor suitable for DirectorLedger.style_anchor."""
    pal = look.recipe.palette
    typo = look.recipe.typography
    opt = look.recipe.optics
    grade_part = opt.color_grade_preset or "custom_grade"
    pp_keys = [
        f"{k}={v}"
        for k, v in opt.post_process.items()
        if v not in (None, 0, 0.0, "none")
    ]
    pp_part = ", ".join(pp_keys[:4]) if pp_keys else "clean_optics"
    anchor = (
        f"[look:{look.look_id}] {look.title_zh} ({look.title}) | "
        f"palette: {pal.theme} bg={pal.canvas_bg} surface={pal.surface_bg} ink={pal.ink} accent={pal.accent}"
        + (f"/{pal.accent_secondary}" if pal.accent_secondary else "")
        + f" | fonts: display={typo.display_font}, body={typo.body_font}, sub={typo.subtitle_preset}/{typo.subtitle_font}"
        + f" | optics: {grade_part} + {pp_part}"
        + f" | motion: {look.recipe.motion_damping}"
    )
    return anchor[:620]


def format_look_context_payload(look: CuratedLook) -> dict[str, Any]:
    """Structured recipe payload injected into turn context once the user picks a Look."""
    return {
        "look_id": look.look_id,
        "title": look.title,
        "title_zh": look.title_zh,
        "medium": look.medium,
        "polarity": look.polarity,
        "style_anchor": format_look_style_anchor(look),
        "composition_style": look.to_composition_style().model_dump(mode="json", exclude_none=True),
        "typography": look.recipe.typography.model_dump(mode="json", exclude_none=True),
        "optics": look.recipe.optics.model_dump(mode="json", exclude_none=True),
        "material_and_composition": look.recipe.material_and_composition,
        "motion_damping": look.recipe.motion_damping,
        "cross_scene_invariants": list(look.recipe.cross_scene_invariants),
    }
