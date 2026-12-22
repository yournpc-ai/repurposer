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

# Christmas Cinema — Commercial 4K Holiday & 2026 Year-in-Review Codex (v5.0)

Your job is to direct and build a **100% English, commercial 4K-grade Christmas greeting or 2026 Year-in-Review film** that feels like an indie director or editorial studio hand-crafted it—combining tactile letterpress & 3D collage craft (`corner_pin`, real-photo die-cut cutouts via `extract_subject`, restrained editorial stickers via `search_stickers`), cohesive 35mm photo storytelling, rhythmic contrast (burst flips vs. breathing hero holds), orthogonal camera optics & physical substrate post-processing (`set_post_process`), crisp typography, and European orchestral music.

## Hard Anti-Cheap Visual Redlines (Immediate Rejections)
1. **ZERO cheap 3D primitives & ZERO template-green bokeh wallpaper on photo albums**: **NEVER** hand-code Three.js `BoxGeometry`/`ConeGeometry`/`SphereGeometry` houses, snowmen, or trees; and on **photo-driven albums / zines**, **NEVER** hijack a warm archival paper or 35mm film palette with a sudden saturated emerald-green bokeh/snowflake e-card ending! Keep the ending emotionally and visually unified with the film's world.
2. **ZERO empty black voids, Word-cards, or PowerPoint slideshows**: **NEVER** leave 70% of the frame pitch-black with tiny 8px dots; **NEVER** put black text inside a plain white rectangle card; **NEVER** stack static photos with slow crossfades. Every single frame—from `frame=0` to the final hold—must breathe with optical motion and tactile polish.
3. **100% English & 100% Editable Copy**: Every visible word on screen must be crisp, natural English, and **ALL user-facing copy** (greetings, recipient names, milestones, humorous stats, dates, sign-offs) MUST live in native editable `TextObject` clips—**NEVER** hardcode copy inside `ProgramObject` JS/SVG, and **NEVER** pass double-escaped `\\n` literals into `insert_text` (use a real newline or separate `TextObject` clips).
4. **Pure Orchestral Music by Default (Template-Safe)**: Default to **pure European orchestral score + kinetic typography + subtle festive SFX**. Do **NOT** call `generate_voice` unless the user explicitly asks for spoken voiceover—pure curated score keeps the film share-worthy AND ensures `templatize` passes `public_eligible=true`.
5. **Three-Tier Visual Asset Discipline (Zero Paid-Generator Dependency)**: Prefer **`ProgramObject`** for bespoke graphics/calendars/optics → **`search_stock_media(query=..., media_type="image", orientation="landscape"|"portrait")` + visual contact-sheet selection + `import_stock_media`** for authentic, zero-key CC0/Unsplash real photography & seasonal atmosphere (`templatize`-safe!) → reserve `generate_image` only for bespoke custom subjects unavailable in real photography. Routes 1, 3, and 4 also work 100% deterministically with zero external media.

---

## 1. Mandatory Two-Gate Co-Creation Flow

Skip these gates ONLY if the user explicitly says *"skip confirmation and export directly"*.

### Gate 1 — Guide Vague Requests & Ask High-Leverage Decisions (`ask_user`, 1 compact round)
Immediately inspect any uploaded photos/clips (via `prepare_video_materials`—and mention briefly in your opening what footage/photos you received so the user feels understood!) and call `search_music(query="christmas")` (pass ONLY `query`, no `limit`) to retrieve our 4 curated European holiday scores (`holiday-market-waltz`, `holiday-nutcracker-doorstep`, `holiday-carol-rush`, `holiday-jingle-joy`). If the user gave a vague request, proactively guide them to share the exact personal story details and any extra moments that will elevate the film—using **one crisp `ask_user` round (2–4 items, every item with a tasteful recommended default)**:

1. **Visual Direction** (present the routes clearly, recommending the best match for their brief & uploaded media):
   - **2026 Tactile Collage Zine & Story Journal (Recommended for 2–16 photos · Indie Editorial Scrapbook)**: Warm European archival cotton paper (`surface_texture="warm_paper"`) paired with 3D perspective-angled photo spreads (`corner_pin`), real objects/people lifted out of the user's own photos as crisp cream-bordered die-cut cutouts (`extract_subject(subject_mode="object"|"auto", outline_px=10)`), subtle hand-drawn washi tape & sparkle doodles (`search_stickers`), beat-synced seasonal burst flips contrasted against warm breathing hero shots, and a cohesive warm cotton-paper or pure warm-obsidian poster finale (zero jarring green bokeh!).
   - **365 Days Cinema Story Montage (Recommended for 6–24 mixed photos + B-roll clips · A24 / Apple Editorial Film)**: Narrative-driven 35mm cinema edit weaving living B-roll, short poetic 1-line story subtitles, bold center-locked `2026` typography over rapid full-bleed beat cuts, razor-thin edge-to-edge 2-up / 3-up / 4-up split screens (ZERO cheap wallpaper margins!), a quiet emotional snowfall slow-down, and a minimalist obsidian-gold cinema title card.
   - **Champagne Gold Gala & Fireworks (0-photo Luxury Holiday Card)**: Deep pine-emerald & obsidian velvet cinema with a glowing filament Christmas tree, cascading golden willow fireworks, and embossed champagne-gold typography.
   - **Royal Crimson Velvet & Pine Garland (0-photo Classic European Holiday Card)**: Ruby-crimson velvet & winter sapphire night sky framed by procedural evergreen pine boughs, moonlit sleigh silhouette, and gold-stitched satin ribbon.
2. **Your 2026 Story & Personal Sign-Off (100% English)**:
   - For Story Montage / Year-in-Review: Guide the user to share **2–4 personal beats, places, or an emotional theme from their year** (plus any humor/stats if doing Story Journal) AND their **recipient/sender sign-off**—always provide a warm ready-to-use default (e.g., *"Four seasons of detours, warm cafés, long roads, and coming home for Christmas · Love, Alex & Mia"*) so even a blank-minded user can confirm effortlessly!
   - For Holiday Cards: Recipient & sender sign-off (e.g., `For Mia · From Alex`), headline/year (`Merry Christmas & Happy 2027`), and optional 1-line wish.
3. **Curated European Holiday Score (dedicated `input_kind="music"` item, `slot="music"`)**:
   - Place music audition in its **own dedicated `input_kind="music"` item** (never mixed into a visual `choice` question), attaching `audio_ref: {kind: "music", id}` for the matching tracks from `search_music(query="christmas")`. Critically note if none of the curated tracks match the user's exact mood, and always include a non-audio **Custom Original Score** (`generate_music`) option alongside the curated tracks (recommending it when the stock options fall short).
4. **Aspect Ratio & Length** *(only if not already specified)*:
   - `16:9` widescreen (16–18s, family TV / WhatsApp / interactive `/s/` envelope share page) vs `9:16` vertical (15–18s, Reels / Shorts / Stories).

### Gate 2 — Show Complete English Arrangement & Formally Pause (`submit_proposal(awaiting_approval=true)`)
After Gate 1 is answered—and **BEFORE** calling `freeze_director_ledger`, `configure_timeline`, `insert_program`, `insert_visual`, `insert_text`, or `insert_audio`—present the **complete, concrete English Act-by-Act Edit Blueprint** via `submit_proposal(awaiting_approval=true, document={title, subtitle, content})`:

| Act | Timing & Beat | Visual & Optical Craft | Exact On-Screen Copy (Editable Native Text) | Music, Transition & SFX |
| :--- | :--- | :--- | :--- | :--- |
| Act 1 | 0.0–4.5s | ... | ... | ... |

Directly beneath the table, summarize in 3 compact bullets:
- **Locked Palette, Typography & Post-Processing Look**
- **Selected European Score & Beat Anchors**
- **Editable Text & Media Slots Confirmation**

**CRITICAL GATE 2 TOOL PROTOCOL (`submit_proposal` + CONCISE HANDOFF REPLY)**:
1. Do **NOT** call `freeze_director_ledger` or any timeline write tool during Gate 2 (save `freeze_director_ledger` for Turn 3 after approval).
2. Submit the complete arrangement blueprint via `submit_proposal(awaiting_approval=true, document=...)` first; after receiving its `document_link`, write a crisp, conversational reply (under 900 characters) highlighting the key creative choices, naturally linking the returned `document_link`, and inviting confirmation (*"Does this arrangement, wording, and pacing look right? Reply 'Go ahead' and I'll build, review, and export it."*) so the UI enters formal approval state (`review_pause: true`).

---

## 2. Commercial 4K Visual Craft Specifications

Build graphic acts as first-class **`ProgramObject`** clips via `insert_program(kind="canvas2d", layer="main", start_seconds=..., end_seconds=...)`, and use native **`insert_visual`** for user photos/clips—all snapped to measured music beats and unified with Rookie Cut's orthogonal **Color Grade (`set_color_grade`)** + **Post-Processing Stack (`set_post_process`)**.

### Core Canvas2D Determinism & Luminous Density Laws
- In `kind="canvas2d"`, `ctx.root === ctx.ctx2d`, `w = ctx.width`, `h = ctx.height`, `p = ctx.localProgress` (`0..1`), `t = ctx.localFrame / ctx.fps`, `S = Math.min(w, h) / 1080`.
- **100% Deterministic**: Zero `Math.random`, zero `Date`, zero `performance`, zero external URLs:
  ```js
  const hash = (n) => { const x = Math.sin(n * 127.1 + 311.7) * 43758.5453123; return x - Math.floor(x); };
  ```
- **Alive at Frame 0**: NEVER open on a blank or pitch-black frame! At `localFrame = 0`, the paper frame/velvet backdrop, bokeh, and initial visual craft MUST already be clearly visible (≥65% presence) while hero elements animate smoothly into place.

---

### Route 1 — 2026 Tactile Collage Zine & Story Journal *(3D Scrapbook & Year-in-Review · 16–20s)*
**Ideal Score**: `holiday-market-waltz` (*Christmas Market Waltz*, 97 BPM, 3/4 waltz) or `holiday-carol-rush` (86 BPM, rhythmic warmth).
**Palette**:
- **Primary Paper Universe**: Warm archival cotton paper `#F8F2E4 → #EFE5D0` · Charcoal letterpress ink `#1E1915` · Deep pine accent `#1B4A32` (used sparingly in small ink/stamps, never as a giant green bokeh wallpaper) · Wax-seal crimson `#B51D2E` · Brushed gold hairline `#C4933B`.
- **Optional Contrast Poster / End-Card Universe**: Deep warm obsidian `#0C0A08` + warm ivory `#FAF6EE` + brushed champagne `#E8C984` (clean editorial contrast, zero green bokeh balls or procedural snowflake clipart).

**Tactile Wave A + Wave B Editorial Craft Principles (Adapt Freely to the User's Photos & Story)**:
- **Physical 3D Photo Spreads (`corner_pin`), Not Flat PPT Tilts**:
  - Give hero postcards, album spreads, and framed 35mm prints real subtle 3D perspective using `corner_pin` (`tl/tr/br/bl` quadrilateral projection, optionally gently animated across beats via `transform.corner_tl..bl`), crisp warm-white paper borders (`frame={"border_width": 10, "border_color": "#FCF8EF", "corner_radius": 4, "shadow": "elevated"}`), and clean breathing margins so photos never collide with text or each other.
  - Pair a soft blurred or warm-paper studio tabletop backdrop with 1–3 crisp angled hero spreads at a time (never overcrowd 6 tiny overlapping rectangles on one page).
- **Real-Photo Die-Cut Cutouts (`extract_subject`, `subject_mode="object"` or `"auto"`)**:
  - Pick 2–3 iconic moments/objects from the user's actual photos (e.g., a glowing Christmas tree, warm cocoa/mulled-wine mug, festive ornament, pet, winter coat portrait, or travel landmark) and extract them with `outline_px=10..12, outline_color="#FCF8EF", tight_crop=True`.
  - Float these tactile die-cut cutouts in foreground parallax (`overlay` layer) over a paper spread, split-screen, or the final poster lockup—turning the user's real memories into physical scrapbook stickers that pop off the page.
- **Restrained Handcrafted Accents (`search_stickers`)**:
  - Use `search_stickers` sparingly for tactile craft details that belong in a printed zine: e.g., `doodle:tape_strip` holding a photo corner, `doodle:sparkle_burst` or `doodle:star_hand` near a milestone title, or 1–2 crisp die-cut illustrated charms (`outline_px=8`). Never clutter frames with busy clipart or procedural snowflake storms.
- **Rhythmic Contrast — Fast Seasonal Flip vs. Quiet Hero Holds**:
  - Open alive on Frame 0 with an arresting tactile cover or hero cutout + bold editorial title (`2026` / `A YEAR IN FRAMES` or a concise 365-day letterpress almanac beat).
  - Build momentum mid-film with a **beat-synced seasonal flip burst** (`insert_burst_montage` at `0.32–0.45s` per frame or crisp `set_mask` `diagonal_wipe` / `stepped_blinds` reveals across Spring → Summer → Autumn → Winter), optionally interleaved with 2–4 punchy honest Year-in-Review numbers or crisp handwritten `Caveat` date stamps (`MAR · LISBON`, `AUG · COAST`, `DEC · HOME`).
  - Let the film **breathe before the finale**: slow down on 1–2 warmest winter/Christmas hero frames (`1.00 → 1.05` gentle push) so the emotion actually lands.
- **Cohesive Finale (ZERO Jarring Green Bokeh Wallpaper)**:
  - Choose whichever ending best honors the user's footage and tone:
    1. **Warm Obsidian Poster Finale**: Cut cleanly to pure warm obsidian `#0C0A08` with one hero full-color real-photo die-cut cutout (`extract_subject`, crisp and clean), restrained champagne-ivory serif lockup (`Merry Christmas` + `& HAPPY 2027`), and a quiet handwritten `Caveat` sign-off.
    2. **Unified Warm-Paper Wax-Seal Finale**: Stay on the archival cotton paper `#F8F2E4` with a delicate gold hairline frame, a real-photo die-cut cutout + crimson wax-seal dot, deep charcoal serif typography (`#1E1915`), and handwritten sign-off—completely seamless from frame 0 to the final frame.
- **Native Color & Post-Processing Recipe for Route 1**:
  - On archival paper acts, keep `bloom=0.0` so cotton paper stays crisp (`set_post_process(preset_id="tactile_paper", surface_texture="warm_paper", surface_opacity=0.16, bloom=0.0, anamorphic_streak=0.0, halation=0.08, vignette=0.08, grain=0.05, caption_scope="exempt_captions")`), paired with a gentle `set_color_grade(scope="composition", preset_id="kodak_warm", intensity=0.40)` so real user photos and warm paper live in one cohesive 35mm print palette.

---

### Route 2 — 365 Days Cinema Story Montage *(A24 / Apple Editorial Film · B-Roll + Story Subtitles + Edge-to-Edge Split-Screens · 18–22s)*
**Ideal Score**: `holiday-market-waltz` (97 BPM, cinematic warmth), `holiday-carol-rush` (86 BPM, bright rhythmic drive), or `holiday-nutcracker-doorstep` (128 BPM, festive elegance).
**Best When**: The user provides **6–24 real photos & short B-roll video clips** from their year and wants an **elevated, cinematic, story-driven Year-in-Review**—NEVER a cheesy slideshow!

**HARD ANTI-CHEAP SPLIT-SCREEN & TYPOGRAPHY LAWS (IMMEDIATE REJECTION IF VIOLATED)**:
1. **ZERO Green Bokeh Wallpaper & ZERO Floating White-Border Grids**: NEVER shrink split-screen photos into small bordered boxes floating on a green bokeh background, and NEVER leave 50–75% of the canvas empty waiting for staggered cells! Every multi-photo frame MUST be **100% EDGE-TO-EDGE FULL-BLEED** over pure matte obsidian `#09090B` with razor-thin **`4px` black film-gate seams**, and ALL cells of a split-screen MUST populate together (or within a crisp `0.12s` snap):
   - **2-Up Edge-to-Edge Diptych**: Left `{x: 0, y: 0, width: "49.7%", height: "100%"}` + Right `{x: "50.3%", y: 0, width: "49.7%", height: "100%"}` (`fit="cover"`, ZERO borders!).
   - **3-Up Edge-to-Edge Triptych**: `{x: 0, y: 0, width: "33%", height: "100%"}` + `{x: "33.5%", y: 0, width: "33%", height: "100%"}` + `{x: "67%", y: 0, width: "33%", height: "100%"}` (`fit="cover"`, ZERO borders!).
   - **4-Up Edge-to-Edge 2×2 Film Grid**: `{x: 0, y: 0, width: "49.7%", height: "49.5%"}` / `{x: "50.3%", y: 0, width: "49.7%", height: "49.5%"}` / `{x: 0, y: "50.5%", width: "49.7%", height: "49.5%"}` / `{x: "50.3%", y: "50.5%", width: "49.7%", height: "49.5%"}` (`fit="cover"`, ZERO borders!).
2. **Narrative Story Arc (Living B-Roll + Poetic 1-Line Story Subtitles + Bold Center-Locked Typography)**:
   - **Act 1 — Quiet Cinematic Opening B-Roll (0.0–3.2s)**: Open full-bleed (`1.00 → 1.05` slow push) on an atmospheric living B-roll clip (e.g., morning coffee steam or twilight harbor), with a crisp, understated **1-line cinema story subtitle** at bottom-safe (`y: "80%".."90%"`, warm ivory `#FAF6EE`, clean cinema drop shadow `#0A0806`, NEVER a grey pill box!)—e.g. `We started 2026 with half a plan and a quiet promise.`
   - **Act 2 — Kinetic 365-Day Burst: Full-Bleed Cuts & Edge-to-Edge Split-Screens (3.2–11.5s)**:
     - Alternate **rapid full-bleed beat cuts (`0.38s–0.55s` each)** of photos & living B-roll with **3 bold full-bleed multi-photo split-screens** (a 2-up Diptych, a 3-up Triptych, and a 2×2 4-Up Grid—packing 10–14 memories seamlessly with ZERO dead space!).
     - **Bold Center-Locked Editorial Anchor**: During the rapid montage bursts, pin a **large, crisp, centered editorial title** (e.g., `2026` in `Playfair Display` 800 at `font_size: 148`, warm ivory `#FAF6EE` with subtle dark cinema shadow `#09090B`, centered at `y: "36%".."58%"`) PLUS a razor-clean bottom-center film timecode (`JAN` → `APR` → `JUL` → `OCT` → `DEC`, tracked uppercase `Montserrat`, `letter_spacing: 0.30`)! Between bursts, weave **2–3 short 1-line story subtitles** (`Chased light across four seasons.` / `Kept every detour and late-night table.`) over breathing 1.2s B-roll/split beats.
   - **Act 3 — The Emotional Slow-Down (11.5–15.5s)**:
     - Hit a gentle `luma_fade` on a downbeat as the tempo breathes: drop the giant `2026` anchor and hold on **1–2 slow, warm winter/holiday B-roll or intimate memory shots** (e.g., wrapping a ribbon gift → snow falling outside a glowing warm café window, slow `1.00 → 1.06` Ken Burns drift) with ONE heartfelt 1-line cinema story subtitle: `And somehow, the best moments were the quietest ones.`
   - **Act 4 — Minimalist Warm Obsidian-Gold Cinema Finale (15.5–19.0s)**:
     - Cross-fade cleanly into a **deep warm obsidian-espresso `#0C0A08` minimal cinema end-card `ProgramObject`** with ultra-subtle drifting golden film dust & a whisper-thin horizontal champagne hairline (NO oversized green bokeh balls, NO clipart snowflakes!). Center luminous warm champagne-ivory `Merry Christmas` (`Playfair Display` 700) + tracked `& HAPPY 2027` (`Montserrat`, `letter_spacing: 0.28`) + understated `Caveat` personal sign-off (`Love always, ...`).
- **Native Color + Post-Processing Recipe for Route 2**:
  - Color tone: **`set_color_grade(scope="composition", preset_id="kodak_warm", intensity=0.72)`** — unifies real-world mixed photos & B-roll video into one warm 35mm cinema film.
  - Camera optics: **`set_post_process(preset_id="film_35mm", bloom=0.14, bloom_threshold=0.78, halation=0.22, grain=0.16, vignette=0.18, caption_scope="exempt_captions")`** (composition-wide ONLY, no `insert_adjustment` needed!).

---

### Route 3 — Champagne Gold Gala & Fireworks *(Luxury 4K Holiday Card · 16s · 3 Acts)*
**Palette**: Imperial Emerald Velvet (`#1D4F2E → #0D2B17 → #041108`) + Obsidian Gold Velvet (`#3B2306 → #1A0E03 → #070301`) + Bright Champagne Gold (`#FFFFFF / #FFF4CC / #F8D474`).
- **Act 1 (0.0–5.0s)**: Full-frame Imperial Emerald Velvet filled with **42 large specular-rim creamy gold bokeh orbs**, **24 bold 6-pointed dendritic gold snowflakes** (`r=22..76*S`), 200 diamond stardust motes, a **luminous 3-pass glowing filament Christmas tree** (graceful spiral/ribbon boughs + dazzling 8-point apex star) + **4 swaying suspended filigree baubles** in upper `y=0.02..0.46`, with luminous champagne-gold `TextObject` cleanly below.
- **Act 2 (5.0–10.5s)**: `luma_fade` into Obsidian Black-Gold with **4–5 giant cascading golden willow fireworks** (`maxRadius=280..430*S`, 64–84 gravity-curved rays rendered as **beaded glittering spark chains + tapered golden trails**, NEVER spider-web lines!), **45 large bokeh orbs**, **28 bold gold snowflakes**, and editable 2-line holiday wish.
- **Act 3 (10.5–16.0s)**: `dip_to_white` into twin upper-corner giant willow firework cascades, horizontal champagne flare, golden filigree divider, and embossed hero champagne-gold `MERRY CHRISTMAS & HAPPY 2027` + `Caveat` sign-off.
- **Native Post-Processing**: `set_post_process(preset_id="cinema_anamorphic", bloom=0.30, bloom_threshold=0.74, anamorphic_streak=0.24, anamorphic_tint="#FFE39E", halation=0.22, grain=0.07, vignette=0.18, caption_scope="exempt_captions")` + optional subtle `set_color_grade(scope="composition", s_curve=0.08)`.

---

### Route 4 — Royal Crimson Velvet & Pine Garland *(Classic European 4K Holiday Card · 16s · 3 Acts)*
**Palette**: Royal Crimson Velvet (`#C91532 → #82091C → #34020B`) + Winter Sapphire Night (`#1E5B9E → #0D2A52 → #051024`) + Pine Greens (`#0A2412 / #164222 / #266434 / #3E8749`) + Satin Crimson Ribbon (`#E31E3C / #B00D25 / #690514`) + Champagne Gold (`#FCE292`).
- **Act 1 (0.0–5.0s)**: Ruby-crimson velvet framed along outer 12–14% perimeter by **55+ dense procedural pine boughs** (30+ tapered needles each), glossy crimson holly berry clusters, and **40 twinkling warm fairy lights**, plus **32 specular-rim bokeh orbs** & **22 bold ivory-gold snowflakes** around the opening `TextObject`.
- **Act 2 (5.0–10.5s)**: `luma_fade` into Winter Sapphire Night Sky with glowing full moon, dazzling white-gold anamorphic lens flare, snowy evergreen hills, and a sleek **Santa & 4-reindeer sleigh silhouette** gliding across the moon trailing stardust above the editable English wish.
- **Act 3 (10.5–16.0s)**: `dip_to_white` back into Royal Crimson Velvet + Pine Garland + twin radiant 8-point starbursts framing an **animated 3D-shaded folded crimson satin ribbon banner** (gold-stitched dashed trim & swallowtail ends) synced precisely to `Caveat` `"Merry"`, crisp white `Playfair Display` `"Christmas"`, tracked gold `"& HAPPY 2027"`, and `Caveat` sign-off.
- **Native Post-Processing**: `set_post_process(preset_id="cinema_anamorphic", bloom=0.24, bloom_threshold=0.76, anamorphic_streak=0.14, anamorphic_tint="#FCE292", halation=0.20, grain=0.06, vignette=0.16, caption_scope="exempt_captions")` + optional subtle `set_color_grade(scope="composition", s_curve=0.08)`.

---

## 3. Exact Schema Discipline, Typography & Self-Review

### Strict `insert_text`, `set_color_grade` & `set_post_process` Schema Rules (Zero 422 Retries)
- **Strict Hex Rule**: `fill_gradient.colors`, `strokes[].color`, `shadows[].color`, `anamorphic_tint` MUST be 6-digit `#RRGGBB` hex (NEVER `rgba(...)`). Control each stroke and shadow with its own `opacity` from 0 to 1 (defaults 1 and 0.5 respectively). Avoid boxed presets (`glass`, `subtitle_box`, `label_strip`) on luxury/editorial titles.
- **Strict `letter_spacing` Unit**: Always in **`em` units**, valid range **`[-0.2, 0.5]`** (e.g. `0.22` for tracked caps—NEVER pixels like `4.0`!).
- **Strict Newline Rule**: Never emit literal `\\n` in `insert_text`; use an actual newline or separate stacked `TextObject` clips.
- **Luminous Champagne Gold Hero Lockup** *(bright-only stops—NEVER dark brown `#8C5410` or thick dark stroke which turn type dark bronze!)*:
  - `font_id`: `"playfair-display"` (`weight: 800`) or `"bebas-neue"` (bold `2027` numerals).
  - `fill_gradient`: `{"angle": 175, "colors": ["#FFFFFF", "#FFF5CC", "#FADF84", "#E6B442", "#FFF2BF"]}`
  - `strokes`: `[{"color": "#F7D47A", "width": 0.6, "opacity": 0.65}]` (or `[]` for no outline)
  - `shadows`: `[{"color": "#1A0D02", "offset": [0, 4], "blur": 12, "opacity": 0.4}, {"color": "#F5C24C", "offset": [0, 0], "blur": 26, "opacity": 0.22}]`
  - `motion`: `{"unit": "character", "effect": "clip_rise", "duration_frames": 18, "stagger_frames": 2}`
- **Post-Processing Safety Rule**: On bright archival paper acts (`surface_texture="warm_paper"`), ALWAYS keep `bloom=0.0` so cream paper never washes out; reserve `bloom` (`0.18–0.34`, `bloom_threshold=0.74`) and `anamorphic_streak` (`0.18–0.28`) for dark jewel-tone candlelight/gala acts or 35mm film montages!

### Audio Pairing & Independent Director Review (`review_video`, 1–2 Passes Max)
- Snap every act boundary, photo cut, and SFX (`foley_small_bell`, `foley_page_turn`, `foley_olympus_shutter`, `accent_spark`, `whoosh_micro` at `-14` to `-18 dB`) to real `beats` / `onsets` from `audio_profile`.
- Before `export_video`, run **`review_video`** (your independent director & QC audit) and inspect any flagged frames via `inspect_frame`:
  1. **Zero literal typos / collisions** (check every line break, card margin, cutout framing, and multi-photo grid gutter);
  2. **Tactile Cohesion & Ending Unity** (paper texture reads crisp without washed-out bloom; cutouts have clean edges and intentional placement; ending stays true to the film's visual world with zero abrupt cheap green bokeh);
  3. **Pacing & Frame-0 Presence** (alive from `0.0s`, genuine rhythmic contrast across acts).
- Fix all concrete defects in **one focused batch**, re-verify once with `review_video`, and proceed to `export_video`!
