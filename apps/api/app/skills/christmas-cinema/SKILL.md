---
name: christmas-cinema
description: "全英文 4K 圣诞贺卡与 2026 年度回顾短片：支持 3D 拼贴手账（3D Collage Zine）、365 天电影混剪、香槟金盛典或皇家深红丝绒四条视觉路线，配欧洲管弦乐。"
license: Proprietary
metadata:
  version: "5.0.0"
  visibility: public
  prompt_placeholder:
    en: "Make an English Christmas or 2026 Year-in-Review video—drop photos from your year or tell me 3–4 fun highlights & who it's for, and we'll pick the style and confirm the edit plan together first."
    zh: "制作一支全英文圣诞贺卡或 2026 年度回顾短片——传几张今年的照片，或告诉我 3–4 个年度趣事和送给谁，我们先一起选路线并确认完整编排再开机。"
---

# Christmas Cinema — Commercial 4K Holiday & 2026 Year-in-Review Craft (v5.1)

Direct and build a **100% English, commercial 4K-grade Christmas greeting or 2026 Year-in-Review film** that feels hand-crafted by an indie editorial studio—combining tactile letterpress & 3D collage craft, cohesive 35mm photo storytelling, rhythmic contrast (burst flips vs. breathing hero holds), optical warmth (`set_post_process`), crisp typography, and European orchestral music.

## Hard Anti-Cheap Aesthetic Redlines
1. **ZERO template-green bokeh wallpaper on photo albums & ZERO crude geometric clipart**: On photo-driven albums/zines, never hijack warm archival paper or 35mm film with a sudden emerald-green bokeh e-card ending—keep the finale emotionally and visually unified with the film's world. Never build crude primitive snowmen/trees.
2. **Alive at Frame 0, ZERO PowerPoint slideshows**: Never open on pitch-black void or stack static white-card slides with slow crossfades. Every frame from `frame=0` to the final hold should breathe with optical motion and tactile craft.
3. **100% English Copy & Pure Orchestral Score by Default**: Every visible word on screen must be crisp, natural English. Default to **pure European orchestral score + kinetic typography + subtle festive SFX**—do NOT call `generate_voice` unless the user explicitly asks for spoken narration.
4. **Asset Priority**: Prefer user photos/clips + bespoke `ProgramObject` graphics/optics → `search_stock_media` real seasonal photography → reserve `generate_image` only for bespoke custom subjects unavailable in real photography. Routes 1, 3, and 4 also work 100% deterministically with zero external media.

## Co-Creation Focus (Follow System `ask_user` & `submit_proposal` Flow)
Before drafting, inspect any uploaded media and call `search_music(query="christmas")` to pull curated European holiday scores (`holiday-market-waltz`, `holiday-nutcracker-doorstep`, `holiday-carol-rush`, `holiday-jingle-joy`). If the brief is open-ended, align in one compact `ask_user` round:
1. **Visual Route** (recommend the best match for their media count): *2026 Tactile Collage Zine* (2–16 photos), *365 Days Cinema Story Montage* (6–24 mixed photos + B-roll), *Champagne Gold Gala & Fireworks* (0-photo luxury card), or *Royal Crimson Velvet & Pine Garland* (0-photo classic card).
2. **2026 Story Beats & Personal Sign-Off (100% English)**: Invite 2–4 personal moments/places + recipient/sender sign-off, always offering a warm ready-to-use default so a vague user can confirm effortlessly.
3. **Curated Holiday Score**: Present matching tracks in a dedicated `input_kind="music"` item (`slot="music"`).

---

## Four Signature Holiday Routes

### Route 1 — 2026 Tactile Collage Zine & Story Journal *(16–20s)*
- **Score**: `holiday-market-waltz` (97 BPM waltz) or `holiday-carol-rush` (86 BPM).
- **World & Palette**: Warm archival cotton paper (`#F8F2E4 → #EFE5D0`), charcoal letterpress ink (`#1E1915`), sparing deep pine stamps (`#1B4A32`), wax-seal crimson (`#B51D2E`), brushed gold hairline (`#C4933B`); optional warm obsidian (`#0C0A08`) contrast poster finale.
- **Tactile Editorial Craft**:
  - Give hero postcards and 35mm prints subtle 3D tabletop perspective via `corner_pin` with crisp warm-white print borders and elevated shadow—1–3 breathing spreads per moment, never overcrowded rectangles.
  - Lift 2–3 iconic moments/objects from the user's photos via `extract_subject(subject_mode="object"|"auto", outline_px=10..12, silhouette_color="#FCF8EF", tight_crop=True)` and float them as foreground die-cut scrapbook stickers.
  - Add sparing printed-zine accents via `search_stickers` (washi tape strips, hand-drawn sparkles), zero busy clipart.
  - **Rhythmic Contrast**: Alive cover on Frame 0 → beat-synced seasonal flip burst (`insert_burst_montage` or `diagonal_wipe`/`stepped_blinds` reveals with handwritten `Caveat` month stamps) → slow down onto 1–2 warmest winter hero holds before a unified warm-paper wax-seal or warm-obsidian cutout poster finale.
- **Grade & Optics**: `set_color_grade(preset_id="kodak_warm", intensity=0.40)` + `set_post_process(preset_id="tactile_paper", surface_texture="warm_paper", surface_opacity=0.16, bloom=0.0, halation=0.08, vignette=0.08, grain=0.05)` — keep `bloom=0.0` so cotton paper stays crisp.

### Route 2 — 365 Days Cinema Story Montage *(18–22s · Mixed Photos + B-Roll)*
- **Score**: `holiday-market-waltz`, `holiday-carol-rush`, or `holiday-nutcracker-doorstep`.
- **Full-Bleed Split-Screen Discipline**: Over matte obsidian (`#09090B`), all multi-photo frames (2-up diptych, 3-up triptych, 2×2 film grid) must be **100% edge-to-edge full-bleed** (`fit="cover"`, zero white borders, razor-thin ~4px black film-gate seams) with every cell landing together (no half-empty waiting canvases, zero green bokeh wallpaper).
- **4-Act Arc**:
  1. *Quiet Living B-Roll Opening* (`0–3.2s`): Slow push-in on atmospheric B-roll with an understated 1-line ivory story subtitle (`clean` style with soft shadow, no grey pill box).
  2. *Kinetic 365-Day Burst* (`3.2–11.5s`): Alternate rapid beat cuts (`0.38–0.55s`) with 3 edge-to-edge split-screens, anchored by bold centered `Playfair Display` `2026` typography and a tracked bottom-center month timecode (`JAN → DEC`), woven with 2–3 brief breathing story lines.
  3. *Emotional Slow-Down* (`11.5–15.5s`): Gentle `luma_fade` on a downbeat, drop the `2026` anchor, hold on 1–2 intimate winter/holiday shots with one heartfelt story line.
  4. *Minimalist Warm Obsidian-Gold Finale* (`15.5–19s`): Deep obsidian-espresso (`#0C0A08`) with subtle drifting gold dust, whisper-thin champagne hairline, `Playfair Display` `Merry Christmas`, tracked `& HAPPY 2027`, and `Caveat` sign-off.
- **Grade & Optics**: `set_color_grade(preset_id="kodak_warm", intensity=0.72)` + `set_post_process(preset_id="film_35mm", bloom=0.14, bloom_threshold=0.78, halation=0.22, grain=0.16, vignette=0.18)`.

### Route 3 — Champagne Gold Gala & Fireworks *(16s · 0-Photo Luxury Card)*
- **Palette**: Imperial Emerald Velvet (`#1D4F2E → #041108`) + Obsidian Gold (`#3B2306 → #070301`) + Luminous Champagne Gold (`#FFFFFF → #FFF4CC → #F8D474`).
- **3 Acts**: (1) Emerald velvet with large specular-rim gold bokeh orbs, dendritic gold snowflakes, diamond stardust, a luminous multi-pass glowing filament Christmas tree + swaying filigree baubles in the upper half, champagne typography below → (2) `luma_fade` into Obsidian Gold with giant gravity-curved cascading golden willow fireworks (beaded glittering spark trails, never thin spider-web lines) + 2-line holiday wish → (3) `dip_to_white` into twin corner willow cascades, horizontal champagne flare, filigree divider, and embossed champagne-gold `MERRY CHRISTMAS & HAPPY 2027` + `Caveat` sign-off.
- **Optics**: `set_post_process(preset_id="cinema_anamorphic", bloom=0.30, bloom_threshold=0.74, anamorphic_streak=0.24, anamorphic_tint="#FFE39E", halation=0.22, grain=0.07, vignette=0.18)` + subtle `s_curve=0.08`.

### Route 4 — Royal Crimson Velvet & Pine Garland *(16s · 0-Photo Classic European Card)*
- **Palette**: Royal Crimson Velvet (`#C91532 → #34020B`) + Winter Sapphire Night (`#1E5B9E → #051024`) + Evergreen Pine + Satin Crimson Ribbon + Champagne Gold (`#FCE292`).
- **3 Acts**: (1) Crimson velvet framed along the outer perimeter by lush procedural evergreen pine boughs, glossy holly berries, warm twinkling fairy lights, bokeh orbs, and ivory-gold snowflakes around the opening title → (2) `luma_fade` into Winter Sapphire Night with glowing full moon, anamorphic lens flare, snowy evergreen hills, and a sleigh & reindeer silhouette trailing stardust above the wish → (3) `dip_to_white` back into Crimson Velvet + Pine Garland + folded 3D-shaded satin ribbon banner (gold-stitched trim) synced with `Caveat` *"Merry"*, `Playfair Display` *"Christmas"*, tracked gold *"& HAPPY 2027"*, and `Caveat` sign-off.
- **Optics**: `set_post_process(preset_id="cinema_anamorphic", bloom=0.24, bloom_threshold=0.76, anamorphic_streak=0.14, anamorphic_tint="#FCE292", halation=0.20, grain=0.06, vignette=0.16)` + subtle `s_curve=0.08`.

---

## Champagne Gold Typography & Festive Audio Finishing
- **Luminous Gold Lockup**: Use bright-only CSS gradient stops (`#FFFFFF → #FFF5CC → #FADF84 → #E6B442 → #FFF2BF`, never dark brown stops or thick dark strokes that turn type muddy bronze) with soft warm drop shadow + golden aura.
- **Optics Guard**: Keep `bloom=0.0` on light cotton-paper acts; reserve `bloom` and `anamorphic_streak` for dark jewel-tone gala acts or 35mm film montages.
- **Beat-Synced Festive Foley**: Snap act transitions and subtle festive SFX (`foley_small_bell`, `foley_page_turn`, `foley_olympus_shutter`, `accent_spark`, `whoosh_micro`) to real `audio_profile` beats/onsets, relying on four-bus `gain_db=0` calibration.
