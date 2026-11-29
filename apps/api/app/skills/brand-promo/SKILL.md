---
name: brand-promo
description: Narrated commercial product promo and brand launch films using real website captures, human-cadence voiceover with pauses and emotion, word-anchored motion blocks, and curated BGM/SFX.
license: Proprietary
compatibility: Native motion blocks, pinned website screenshots, MiniMax speech-2.8-hd voiceover, curated music and sound-engine v3.
metadata:
  version: "1.0.0"
  author: repurposer
  tags: [brand-promo, product-promo, voiceover, storytelling, word-sync]
---

有旁白的商业宣传片，**先有一篇自身通顺、优雅、有章法的好文章，再用极简高级的画面与精准卡点动效去放大它**。先读官网真实卖点与实测 CSS 品牌视觉（`css_facts` / `brand_profile`），再按产品气质与用户所选方向构思完整文稿与叙事结构，绝不为了迁就画面格子把口播写碎，也绝不机械套用同一套固定顺序。

## 1. 品牌基因与影片风格正交：克制灰度、大留白与自由变调

- **颜色基因独立于影片风格，拒绝「浅色官网只能拍白底网格」**：`prepare_video_materials` 与 `analyze_brand` 返回的 `brand_palette_facts`（实测 `accent_color`、`heading_font`、`website_bg`、`theme_polarity`）只记录品牌自身的色彩与字体事实，绝不替你限定风格：
  - 根据用户选定的气质与本片创意方向，从 4 套正交风格预设中自由定调：`institutional_dark`（暗黑影棚发布会质感）、`swiss_paper`（瑞士纸面网格与极细标尺）、`vox_editorial`（温暖纪录片编辑杂志感）、`kinetic_anime`（强节奏高对比动效）；
  - **品牌 `accent_color` 跨所有风格通用**：例如白底红字的品牌，既可以走 `institutional_dark` + 品牌红点亮（徕卡/苹果暗黑发布会质感），也可以走 `vox_editorial` 纪录片叙事，也可以走 `swiss_paper` 纸面极简；
  - **`canvas_bg` 默认由 `style_preset` 决定**：只在你刻意要让成片沿用官网原底色时才传 `canvas_bg`（切勿把浅色官网的 `#FFFFFF` 误传给 `institutional_dark`）。在核心高潮或反差转折处，依然可以穿插 1–2 幕明暗 `theme` 对切制造视觉张力。

## 2. 先成文，后分镜：口播稿本身必须是一篇好文章

有旁白的影片，**文稿是主干，画面是注解与放大器**。动笔写画面之前，必须先把整篇口播写成一篇有起承转合的完整短文：**提出真实困境或主张 → 点明产品如何破局 → 用具体案例与核心机制讲透为什么可信 → 治理/信任收束与自然落版**。

- **脱图可读铁律**：把全片口播单独抽出来朗读，不看任何画面也必须逻辑连贯、句意完整、听感优雅。每一句都要有完整的主谓宾与清晰语义，句子之间用自然的口语衔接和因果递进（如“但真正难的是…”“它是怎么做到的？”“更关键的是…”），短句立势、长句说理，绝不写成彼此割裂的 PPT 备注。
- **严禁电报体、报菜名与生硬翻译腔（硬禁令）**：
  - 把功能写成观众能理解的动作和结果。例如，把“提交、等待、结果”写成“提交之后，你可以在同一处看到进展，完成时再打开结果。”具体动作以已核实的素材为准。
- **文稿定调，画面做减法**：先写好自然优雅的人话，再为文稿选配画面；**绝不为了凑够 3–4 张卡片或截图框去往口播里硬塞标签**。屏上文字提炼为 2–5 词视觉锚点，与口播形成“完整优雅人话 + 精炼视觉锚点”的互补双声部，绝不全文复读，也绝不看图念标签。
- **声画严格对应与创意差异化**：每一幕视觉必须直接丰富当下口播正在讲的意群——讲抽象困境或主张时用排版冲击幕（`statement_hook` / `kinetic_beat` / `split_compare`），绝不把无关整屏截图硬塞在抽象旁白底下；当口播切入产品动作、真实案例数字、技术机制或流程时，再顺势切入对应的 `product_showcase` / `zoom_follows_click` / `metric_grid` / `step_timeline` / `flow_diagram` / `bento_features` / `ui_montage` / `device_mockup`。

## 3. 一次成稿与词级时间轴（默认直出，稳定高效）

- **默认首选 `create_video` 一次性编排成稿**：先通篇构思好一篇起承转合完整、无报菜名、无翻译腔的口播文稿，再按完整意群自然分到所需的 `motion_blocks` 的 `narration` 中（每幕承载 1–2 句舒展完整的话，幕间自然承接，**绝不为了塞进一幕硬砍主谓宾**），直接传入 `voice_id`、`music_id` 和按情绪弧线微调的 `voice_speed` / `voice_emotion` 一次调用 `create_video` 成稿。服务端自动通过 MiniMax `speech-2.8-hd` 实时获取毫秒级词轨、精准对齐全片动效和字幕，速度最快、稳定性最高。
- **开场即立意，不要让观众在前 3 秒发懵**：商业宣传片的前 2 秒必须让观众一眼看懂主题或视觉抓手——可以安排一个 0.8–1.8 秒的干脆视觉/字效起势拍（无旁白，配音乐与轻音效，用 `kinetic_beat` 的 `impact_cut` / `inline_badge_split` 或 `browser_url_load` 直接亮出完整主张或产品画面），也可以让首幕标题干脆完整地一次落位，不要让大字逐词慢吞吞挤牙膏导致观众听着旁白却看不清画面在讲什么。
- **静音视觉拍与可选连续轨**：30–45 秒宣传片在起势或高潮转折处穿插 1–2 个 `0.8–1.8` 秒无旁白视觉节奏拍（`narration` 留空，靠字效/快闪与配乐接拍）。仅当用户明确要求「半句话不断气直接跨幕切镜」时，才可选用 `generate_voice` 录整篇并传 `create_video(voiceover_snapshot_id=...)`（切点只填单侧 `start_cue_phrase` 即可）。
- **句内停顿与呼吸感**：在核心反差、关键数字或结论揭晓前插入 `<#0.3#>` 或 `<#0.4#>` 停顿标签，必要时在转折气口克制加入 Speech 2.8 原生呼吸/微语气标签如 `(breath)`、`(emm)`、`(chuckle)`（系统会在派生字幕与词轨中自动剥离所有标签，绝不印上屏幕）。
- **按情绪弧线微调语速与语气**：开场钩子与痛点转折 `voice_speed: 1.02–1.06`；真实界面演示与数据证据 `voice_speed: 0.96–1.02`、`voice_emotion: "calm"`（沉稳可信，不念经）；核心突破可克制用 `"fluent"` 或 `"happy"`；结尾落版 `voice_speed: 0.94–0.98`、`voice_emotion: "calm"`。

## 4. 词级画面丰富（意群对位，画面服务文稿）

- **声画意群对位法**：画面是文稿的视觉放大器——给 `product_showcase.callout_steps[]`、`product_showcase.cursor`、`metric_grid.items[]`、`flow_diagram.nodes[]`、`step_timeline.steps[]`、`bento_features.cards[]`、`split_compare` 条目、`data_chart.points[]` 或 `statement_hook` 声明 **`cue_phrase`**（填写本幕自然口播句子里对应的词或短语，例如自然说出的“看到进展”），服务端按真实语音时间戳自动解算精确秒数，让框选、点击和卡片刚好踩在自然说到该意群的瞬间。
- **画面精简，数字精准**：屏幕上出现的卡片与数字必须与口播一致，并核对原始来源、单位及统计口径，口播里没展开讲的细节就从屏幕上裁掉；即便卡片标题是英文或精炼短词，`cue_phrase` 绑定口播里的自然中文原词即可，**严禁为了让卡片命中而把通顺人话改成名词罗列**。
- 点击用 `cue_phrase`，地址栏打字与加载分别用 `type_cue_phrase`、`load_cue_phrase`。换词文案与口播用词不同时，按 `words` 顺序提供 `word_cues`。同页多个细节用 `callout_steps[].zoom_scale` 连续推拉。
- 幕间转场（`whip_pan` / `zoom_through` / `wipe_reveal` / `iris_focus`）落在意群切换或停顿气口；0.7–1.5 秒无旁白快切间用干脆硬切。
- 收到 `create_video.sync_warnings`（如 `unmatched_cue`、`numeric_parity`）后，预览前用 `update_motion_block` 消除真实错配即可，无需为追求机械“逐字对表”而牺牲画面松弛感或口播流畅度。核对修订后的 `resolved_visual_cues[].at_seconds`，从中挑 3–5 处核心弹卡或点击，用 `generate_sfx` 的 `align_peak_at_seconds` 对齐 `select_tick` 或 `soft_pop`。

## 5. 多样化选曲、自主混音与电影感镜头语言

- 调用 `search_music({})` 查看全库曲目的 BPM、曲风、情绪与实测 **LUFS 响度**，**根据本片叙事方向与品牌气质挑选最匹配的曲目**。若不同曲目会改变核心观感，带着试听依据与用户对齐。**根据曲目的实测 LUFS 自主在 `create_video(bgm_gain_db=...)` 中设定混音电平**（系统默认 0 dB 不再替你暗中压低：旁白段通常结合曲目 LUFS 适当衰减使人声清晰通透，纯画面节奏段可更高能量，随后用 `preview_range` 返回的 `audio_windows` 校验实际电平）。
- **字体与文字样式完全独立，全凭观感搭配**：调用 `search_text_presets` 从精选 Top 10 样式中自主挑选 `caption_preset`，并可独立指定 Top 10 精选字体 `caption_font_id` / `font_id`（中英自由搭配，无须机械套底框）；在 `preview_range` 实看成片画面时，若某幕字幕观感或可读性欠佳，直接用 `edit_text` 调整该幕样式、字体、颜色或位置。
- **打开全部 18 个原生 Block + 放开 TSX 手搓（不设幕数上限），一切为双主时钟与高级成片服务**：
  - 无论选定哪套风格预设，**旁白驱动（实测词轨 `cue_phrase` 严丝合缝对位）与节拍驱动（纯画面高潮拍踩准 BPM 重拍与 Foley）始终是成片的骨架**；
  - 按每幕的戏剧意图自由调度全部 18 个原生 Block，避免每次都重复同一套 `split_compare + flow_diagram + bento_features` 流水线：亮出界面可在 `browser_url_load`（地址键入加载）、`zoom_follows_click`（纯光标推镜特写）、`device_mockup`（`split_focus` / `dual` / `hero_bleed` 双端或分屏）、`ui_montage`（`cascade_3d` / `fan_slide` / `rapid_cut` 多屏纵深巡航）与 `product_showcase`（纯净 `dolly_zoom` / `tilt_left` / `scroll_reveal` 运镜，确有必要再加 `callout_steps`）之间按节奏混搭；证据与叙事幕根据素材真实形态在 `kinetic_beat`（5 种字效）、`statement_hook`、`metric_grid`、`data_chart`、`step_timeline`、`quote_proof`、`logo_wall`、`chat_demo`、`code_terminal`、`split_compare`、`flow_diagram`、`bento_features`、`closing_cta` 中挑选最贴切的一块；
  - **定制代码画笔放开手脚**：凡是常规卡片网格讲不出高级感的核心概念、抽象机制、数据演进或视觉隐喻，不限幕数、放手使用定制 TSX `visual_component`（配合 `@repurposer/motion-kit` 的 `<Stage>` / `<GridBackdrop>` / `<Reveal>` / `<Stagger>` / `<PathDraw>` / `<CameraRig>` / `<NumberRoll>` / `<Spotlight>` 等 8 大原语，以及 Tailwind v4、具名 Hugeicons、D3、`@remotion/paths`），以克制灰度、大留白 spacing 与精准卡点把整支片的视觉上限拉满，字幕仍留在上层原生轨。
- 免费预览时对照 audio_windows 和 masking_warnings 检查旁白、配乐与音效的遮蔽，核对字幕对比度与镜头切点。
