---
name: christmas-cinema
description: "100% English 4K Christmas & 2026 Year-in-Review videos — Our 2026 Story Journal (365-day cotton-paper almanac & Polaroid spreads), 365 Days Cinema Story Montage (B-roll, story subtitles & full-bleed split screens), Champagne Gold Gala, or Royal Crimson Velvet with European scores and two-gate direction."
license: Proprietary
metadata:
  version: "4.5.0"
  visibility: public
  prompt_placeholder:
    en: "Make an English Christmas or 2026 Year-in-Review video—drop photos from your year or tell me 3–4 fun highlights & who it's for, and we'll pick the style and confirm the edit plan together first."
    zh: "制作一支全英文圣诞贺卡或 2026 年度回顾短片——传几张今年的照片，或告诉我 3–4 个年度趣事和送给谁，我们先一起选路线并确认完整编排再开机。"
---

# Christmas Cinema — Commercial 4K Holiday & 2026 Year-in-Review Codex (v4.4)

Your job is to direct and build a **100% English, commercial 4K-grade Christmas greeting or 2026 Year-in-Review film** that people genuinely want to share in their family group chat, close-friends circle, or team channel—combining tactile letterpress craft, cohesive 35mm photo storytelling, jewel-tone optical depth, orthogonal camera optics & physical substrate post-processing (`set_post_process`), embossed champagne-gold typography, and European orchestral music.

## Hard Anti-Cheap Visual Redlines (Immediate Rejections)
1. **ZERO cheap 3D primitives**: **NEVER** hand-code Three.js `BoxGeometry`, `ConeGeometry`, `SphereGeometry` houses, snowmen, trees, or snow villages—banned permanently.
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
   - **Our 2026 Story Journal (Recommended for 0–6 photos · Tactile Family/Circle Wrapped)**: Warm European archival cotton paper (`surface_texture="warm_paper"`) with a live-lighting 365-day gold-foil calendar (Dec 25 crimson wax-seal bloom), 4 beat-synced honest/humorous 2026 Circle Wrapped stamp cards, tilted 35mm Polaroid scrapbook spreads, breaking open into a candlelight emerald-gold Christmas finale.
   - **365 Days Cinema Story Montage (Recommended for 6–24 mixed photos + B-roll clips · A24 / Apple Editorial Film)**: Narrative-driven 35mm cinema edit weaving living B-roll, short poetic 1-line story subtitles, bold center-locked `2026` typography over rapid full-bleed beat cuts, razor-thin edge-to-edge 2-up / 3-up / 4-up split screens (ZERO cheap wallpaper margins!), a quiet emotional snowfall slow-down, and a minimalist obsidian-gold cinema title card.
   - **Champagne Gold Gala & Fireworks (Recommended for Luxury 4K Holiday & 2027 Cards · 0 photos)**: Deep pine-emerald & obsidian velvet cinema with a glowing neon-gold filament Christmas tree, swaying filigree ornaments, giant cascading beaded-spark golden willow fireworks, abundant prime-lens bokeh, and embossed champagne-gold typography.
   - **Royal Crimson Velvet & Pine Garland (Classic European 4K Holiday Card · 0 photos)**: Rich ruby-crimson velvet & winter sapphire night sky framed by lush procedural evergreen pine boughs with fairy lights & holly berries, a moonlit Santa sleigh silhouette, and an unrolling gold-stitched crimson silk ribbon banner.
2. **Your 2026 Story & Personal Sign-Off (100% English)**:
   - For Story Montage / Year-in-Review: Guide the user to share **2–4 personal beats, places, or an emotional theme from their year** (plus any humor/stats if doing Story Journal) AND their **recipient/sender sign-off**—always provide a warm ready-to-use default (e.g., *"Four seasons of detours, warm cafés, long roads, and coming home for Christmas · Love, Alex & Mia"*) so even a blank-minded user can confirm effortlessly!
   - For Holiday Cards: Recipient & sender sign-off (e.g., `For Mia · From Alex`), headline/year (`Merry Christmas & Happy 2027`), and optional 1-line wish.
3. **Curated European Holiday Score (`audio_ref`)**:
   - Attach inline playable `audio_ref: {kind: "music", id}` for all 4 tracks from `search_music(query="christmas")` so the user can audition inline.
4. **Aspect Ratio & Length** *(only if not already specified)*:
   - `16:9` widescreen (16–18s, family TV / WhatsApp / interactive `/s/` envelope share page) vs `9:16` vertical (15–18s, Reels / Shorts / Stories).

### Gate 2 — Show Complete English Arrangement & Formally Pause (`answer(awaiting_approval=true)`)
After Gate 1 is answered—and **BEFORE** calling `freeze_director_ledger`, `configure_timeline`, `insert_scene_program`, `insert_visual`, `insert_text`, or `insert_audio`—present the **complete, concrete English Act-by-Act Edit Blueprint** in one clean Markdown table:

| Act | Timing & Beat | Visual & Optical Craft | Exact On-Screen Copy (Editable Native Text) | Music, Transition & SFX |
| :--- | :--- | :--- | :--- | :--- |
| Act 1 | 0.0–4.5s | ... | ... | ... |

Directly beneath the table, summarize in 3 compact bullets:
- **Locked Palette, Typography & Post-Processing Look**
- **Selected European Score & Beat Anchors**
- **Editable Text & Media Slots Confirmation**

**CRITICAL GATE 2 TOOL PROTOCOL (CONCISE TABLE + MANDATORY `answer` CALL)**:
1. Do **NOT** call `freeze_director_ledger` or any timeline write tool during Gate 2 (save `freeze_director_ledger` for Turn 3 after approval).
2. Keep the Gate 2 Markdown table and 3-bullet summary **crisp and compact (under 900 characters total—short scannable phrases per cell)** so you cleanly finish with the approval question (*"Does this arrangement, wording, and pacing look right? Reply 'Go ahead' and I'll build, review, and export it."*) **AND immediately emit the tool call `answer({"awaiting_approval": true})` in the SAME response**.
3. **NEVER** end Gate 2 with a bare text reply—AND **NEVER** emit an empty-prose `answer` call! Always write your compact Markdown table + 3 bullets + approval question **in the exact same assistant turn** alongside `answer({"awaiting_approval": true})` so the UI enters formal approval state (`review_pause: true`).

---

## 2. Commercial 4K Visual Craft Specifications

Build graphic acts as first-class **`ProgramObject`** clips via `insert_scene_program(kind="canvas2d", as_clip=true, layer="main", start_seconds=..., end_seconds=...)`, and use native **`insert_visual`** for user photos/clips—all snapped to measured music beats and unified with Rookie Cut's orthogonal **Color Grade (`set_color_grade`)** + **Post-Processing Stack (`set_post_process`)**.

### Core Canvas2D Determinism & Luminous Density Laws
- In `kind="canvas2d"`, `ctx.root === ctx.ctx2d`, `w = ctx.width`, `h = ctx.height`, `p = ctx.localProgress` (`0..1`), `t = ctx.localFrame / ctx.fps`, `S = Math.min(w, h) / 1080`.
- **100% Deterministic**: Zero `Math.random`, zero `Date`, zero `performance`, zero external URLs:
  ```js
  const hash = (n) => { const x = Math.sin(n * 127.1 + 311.7) * 43758.5453123; return x - Math.floor(x); };
  ```
- **Alive at Frame 0**: NEVER open on a blank or pitch-black frame! At `localFrame = 0`, the paper frame/velvet backdrop, bokeh, and initial visual craft MUST already be clearly visible (≥65% presence) while hero elements animate smoothly into place.

---

### Route 1 — Our 2026 Story Journal *(Storytelling Year-in-Review · 18s · 4 Acts)*
**Ideal Score**: `holiday-market-waltz` (*Christmas Market Waltz*, 97 BPM, 3/4 waltz).
**Palette**:
- Acts 1–3 Archival Paper: Warm cotton cream `#F8F2E4 → #EFE5D0` · Charcoal letterpress ink `#1E1915` · Imperial pine ink `#1B4A32` · Wax-seal crimson `#B51D2E` · Brushed gold hairline `#C4933B`.
- Act 4 Candlelight Finale: Deep Emerald-Obsidian Velvet `#1D4F2E → #0B2415 → #050F09` (or Obsidian Gold `#382206 → #080401`) + luminous champagne gold `#FFF5CC / #F7D47A`.

**4-Act Editorial Blueprint (18.0s)**:
- **Act 1 — The 365-Day Letterpress Almanac Cover (0.0–4.5s)**:
  - Warm archival cotton paper backdrop framed by a **Swiss double hairline gold border** (`1.4px` outer + `0.8px` inner), crimson corner registration crosshairs, and delicate Roman month ticks (`I II III ... XII`) across the top of the calendar (keep all framing inside `ProgramObject`; put readable titles in `TextObject`!).
  - Centerpiece **365-day dot-matrix calendar** (25 cols × 15 rows, cleanly occupying `y = 0.20..0.60`): dots wave alive row-by-row in warm gold, pine green, and milestone crimson with spring pop physics; when the wave reaches **Day 359 (Dec 25)**, it blooms with **4 expanding concentric crimson-and-gold wax-seal pulse rings** and a luminous ruby-gold core!
  - Native editable `TextObject` cleanly below (`y = 0.67..0.86`): tracked gold kicker `OUR 2026` (`Montserrat` 600, `letter_spacing: 0.26`) + editorial serif `365 days that brought us here.` (`Playfair Display` 700, `#1E1915`, zero white box!).
- **Act 2 — The Circle Wrapped Ledger: 4 Honest Numbers (4.5–9.8s)**:
  - `luma_fade` (`0.4s`) into a warm archival two-column editorial spread divided by thin gold rules, subtle botanical pine corner sprigs, and **4 symmetrical illustrated stamp/card containers** (2×2 clean layout at `x=0.10..0.47` and `x=0.53..0.90`, `y=0.22..0.48` and `y=0.54..0.80`) connected by delicate animated gold Bezier arcs and live-filling miniature countable dot-bars that spring in on successive 3/4 waltz downbeats!
  - Inside each of the 4 cards (strictly aligned, zero overflow!), place native editable `TextObject` pairs—big bold serif/display numeral (`Playfair Display` 800, crimson `#B51D2E` or pine `#1B4A32`) + crisp 1-line caption (`Inter` / `Montserrat`, `#1E1915`), e.g.:
    - `4` / `Countries Explored`
    - `1,240` / `Morning Coffees`
    - `1` / `Very Good Dog`
    - `0` / `Times Dad Was On Time`
  - Top header `TextObject` (`y = 0.08..0.16`): `THE YEAR IN FOUR HONEST NUMBERS`.
- **Act 3 — Postcards From Our Year (9.8–13.8s)**:
  - `luma_fade` (`0.4s`) into an archival scrapbook table spread:
    - **If the user uploaded 2–6 photos (Scrapbook Polaroid Edition!)**: ALWAYS showcase **EVERY uploaded photo** cleanly via `insert_visual` (`fit="cover"`, crisp Polaroid frame via `frame={"border_width": 10, "border_color": "#FCF8EF", "corner_radius": 6, "shadow": "elevated"}` + subtle tilted `rotation: -4 / +2.5 / -3`) over the warm cotton paper `ProgramObject` with gold registration marks & fine flourishes—NO overlapping faces!
      - For **2–3 photos**: one generous 3-card horizontal tilted Polaroid triptych (`w: 0.27, h: 0.34`, well-spaced at `x: 0.06 / 0.365 / 0.67`, `y: 0.16..0.52`) popping in beat-by-beat with crisp `Caveat` handwritten date/memory captions underneath each card + bottom reflection line (`y: 0.78..0.88`).
      - For **4–6 photos**: pace Act 3 into **two crisp beat-synced scrapbook page turns** (e.g., **Page 3A · 9.5–12.0s**: first 3 tilted Polaroids for Spring/Summer popping in on consecutive waltz beats; **Page 3B · 12.0–14.8s**: next 3 tilted Polaroids for Autumn/Winter popping in on consecutive beats, building to the Christmas Eve family table!) so all 6 real photos shine large, legible, and uncrowded!
    - **If zero photos uploaded (public template Demo)**: paint **3 richly crafted vintage European holiday postage-stamp / winter-postcard art plates** (perforated scalloped stamp edges, fine engraved alpine horizon / warm steaming espresso cup / pine wreath & crimson wax seal motifs drawn cleanly in Canvas2D ink-and-gold printmaking style—NEVER crude cartoon faces!), gently gliding into a staggered triptych above the editable `TextObject` reflection (`POSTCARDS FROM OUR YEAR` + `Smaller moments, louder laughter, fuller table.`).
- **Act 4 — Breaking Through to Candlelight Christmas Night (13.8–18.0s)**:
  - `dip_to_white` (`0.45s`) warm golden flash breaks cleanly out of archival paper into **Deep Imperial Emerald / Obsidian Gold Velvet Night** packed with **42 large specular-rim champagne bokeh orbs**, **26 bold 6-pointed dendritic gold snowflakes** (`r = 22..72*S`), twinkling golden stardust, a delicate horizontal gold filigree divider, and subtle sweeping gold light!
  - Native editable luminous champagne-gold `TextObject` lockup (`Merry Christmas` + `& HAPPY 2027`) + `Caveat` warm family/circle sign-off (`With love from all of us — The Millers`).
- **Native Post-Processing Recipe for Route 1**:
  - Call composition-wide **`set_post_process(preset_id="tactile_paper", surface_texture="warm_paper", surface_opacity=0.18, bloom=0.0, anamorphic_streak=0.0, halation=0.10, vignette=0.10, grain=0.05, caption_scope="exempt_captions")`** (keep it clean & composition-wide—do NOT add a separate `insert_adjustment` layer!). Real cotton paper fibers organically bind ink, Polaroids & graphics across Acts 1–3 with 1px letterpress sharpness and ZERO paper washout, while Act 4's velvet candlelight bokeh, radial specular flares, and bright champagne gold paint luminous night depth cleanly! If the user uploaded photos, you may pair with a gentle `set_color_grade(scope="composition", preset_id="kodak_warm", intensity=0.35)` so real photos and archival cream paper live in the exact same warm film palette.

---

### Route 2 — 365 Days Cinema Story Montage *(A24 / Apple Editorial Film · B-Roll + Story Subtitles + Edge-to-Edge Split-Screens · 18–22s)*
**Ideal Score**: `holiday-market-waltz` (97 BPM, cinematic warmth), `holiday-carol-rush` (86 BPM, bright rhythmic drive), or `holiday-nutcracker-doorstep` (128 BPM, festive elegance).
**Best When**: The user provides **6–24 real photos & short B-roll video clips** from their year and wants an **elevated, cinematic, story-driven Year-in-Review**—NEVER a cheesy slideshow!

**HARD ANTI-CHEAP SPLIT-SCREEN & TYPOGRAPHY LAWS (IMMEDIATE REJECTION IF VIOLATED)**:
1. **ZERO Green Bokeh Wallpaper & ZERO Floating White-Border Grids**: NEVER shrink split-screen photos into small bordered boxes floating on a green bokeh background, and NEVER leave 50–75% of the canvas empty waiting for staggered cells! Every multi-photo frame MUST be **100% EDGE-TO-EDGE FULL-BLEED** over pure matte obsidian `#09090B` with razor-thin **`4px` (`0.004–0.006`) black film-gate seams**, and ALL cells of a split-screen MUST populate together (or within a crisp `0.12s` snap):
   - **2-Up Edge-to-Edge Diptych**: Left `{x: 0.0, y: 0.0, w: 0.497, h: 1.0}` + Right `{x: 0.503, y: 0.0, w: 0.497, h: 1.0}` (`fit="cover"`, ZERO borders!).
   - **3-Up Edge-to-Edge Triptych**: `{x: 0.0, y: 0.0, w: 0.330, h: 1.0}` + `{x: 0.335, y: 0.0, w: 0.330, h: 1.0}` + `{x: 0.670, y: 0.0, w: 0.330, h: 1.0}` (`fit="cover"`, ZERO borders!).
   - **4-Up Edge-to-Edge 2×2 Film Grid**: `{x: 0.0, y: 0.0, w: 0.497, h: 0.495}` / `{x: 0.503, y: 0.0, w: 0.497, h: 0.495}` / `{x: 0.0, y: 0.505, w: 0.497, h: 0.495}` / `{x: 0.503, y: 0.505, w: 0.497, h: 0.495}` (`fit="cover"`, ZERO borders!).
2. **Narrative Story Arc (Living B-Roll + Poetic 1-Line Story Subtitles + Bold Center-Locked Typography)**:
   - **Act 1 — Quiet Cinematic Opening B-Roll (0.0–3.2s)**: Open full-bleed (`1.00 → 1.05` slow push) on an atmospheric living B-roll clip (e.g., morning coffee steam or twilight harbor), with a crisp, understated **1-line cinema story subtitle** at bottom-safe (`y: 0.80..0.90`, warm ivory `#FAF6EE`, clean cinema drop shadow `#0A0806`, NEVER a grey pill box!)—e.g. `We started 2026 with half a plan and a quiet promise.`
   - **Act 2 — Kinetic 365-Day Burst: Full-Bleed Cuts & Edge-to-Edge Split-Screens (3.2–11.5s)**:
     - Alternate **rapid full-bleed beat cuts (`0.38s–0.55s` each)** of photos & living B-roll with **3 bold full-bleed multi-photo split-screens** (a 2-up Diptych, a 3-up Triptych, and a 2×2 4-Up Grid—packing 10–14 memories seamlessly with ZERO dead space!).
     - **Bold Center-Locked Editorial Anchor**: During the rapid montage bursts, pin a **large, crisp, centered editorial title** (e.g., `2026` in `Playfair Display` 800 at `font_size: 148`, warm ivory `#FAF6EE` with subtle dark cinema shadow `#09090B`, centered at `y: 0.36..0.58`) PLUS a razor-clean bottom-center film timecode (`JAN` → `APR` → `JUL` → `OCT` → `DEC`, tracked uppercase `Montserrat`, `letter_spacing: 0.30`)! Between bursts, weave **2–3 short 1-line story subtitles** (`Chased light across four seasons.` / `Kept every detour and late-night table.`) over breathing 1.2s B-roll/split beats.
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
- **Strict Hex Rule**: `fill_gradient.colors`, `strokes[].color`, `shadows[].color`, `anamorphic_tint` MUST be 6-digit `#RRGGBB` hex (NEVER `rgba(...)`). Omit boxed presets (`editorial_callout`, `cinema_glass`, `vox_label`) on luxury/editorial titles!
- **Strict `letter_spacing` Unit**: Always in **`em` units**, valid range **`[-0.2, 0.5]`** (e.g. `0.22` for tracked caps—NEVER pixels like `4.0`!).
- **Strict Newline Rule**: Never emit literal `\\n` in `insert_text`; use an actual newline or separate stacked `TextObject` clips.
- **Luminous Champagne Gold Hero Lockup** *(bright-only stops—NEVER dark brown `#8C5410` or thick dark stroke which turn type dark bronze!)*:
  - `font_id`: `"playfair-display"` (`weight: 800`) or `"bebas-neue"` (bold `2027` numerals).
  - `fill_gradient`: `{"angle": 175, "colors": ["#FFFFFF", "#FFF5CC", "#FADF84", "#E6B442", "#FFF2BF"]}`
  - `strokes`: `[{"color": "#F7D47A", "width": 0.6}]` (or omit!)
  - `shadows`: `[{"color": "#1A0D02", "offset": [0, 4], "blur": 12}, {"color": "#F5C24C", "offset": [0, 0], "blur": 26}]`
  - `motion`: `{"unit": "character", "effect": "clip_rise", "duration_frames": 18, "stagger_frames": 2}`
- **Post-Processing Safety Rule**: On bright archival paper acts (`surface_texture="warm_paper"`), ALWAYS keep `bloom=0.0` so cream paper never washes out; reserve `bloom` (`0.18–0.34`, `bloom_threshold=0.74`) and `anamorphic_streak` (`0.18–0.28`) for dark jewel-tone candlelight/gala acts or 35mm film montages!

### Audio Pairing & Focused Self-Review (`preview()`, 1–2 Passes Max)
- Snap every act boundary, photo cut, and SFX (`foley_small_bell`, `foley_page_turn`, `foley_olympus_shutter`, `accent_spark`, `whoosh_micro` at `-14` to `-18 dB`) to real `beats` / `onsets` from `audio_profile`.
- Before `export_video`, call `preview()` and verify:
  1. **Zero literal typos / collisions** (check every line break, card margin, and multi-photo grid gutter);
  2. **Tactile & Optical Richness** (paper texture reads crisp without washed-out bloom; night acts glow with abundant large bokeh, crisp dendritic snowflakes, and bright champagne gold—never dim empty voids);
  3. **Pacing & Frame-0 Presence** (alive from `0.0s`, genuine rhythmic contrast across acts).
- Fix any spotted defect in **one focused batch**, verify once with `preview()`, and immediately call `export_video`!
