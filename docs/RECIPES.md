# Home 示例、画廊编排与 Chat 首发

> 更新于 2026-12-10。画廊目录数据由 `showcase_demos` 表与 `apps/api/app/catalog/showcase.py` 驱动，前端展示实现见 [DemoGallery.tsx](../apps/web/src/components/home/DemoGallery.tsx)、[HolidayRevealStage.tsx](../apps/web/src/components/showcase/HolidayRevealStage.tsx) 与 [_app.home.tsx](../apps/web/src/routes/_app.home.tsx)。

Home 与画廊卡片按复用方式分为两类入口。[首页与模板](VIDEO_PROJECT.md#74-skill-调用与-home-入口)

1. **`Use prompt`（拍同款 / 开放式制作类似影片）**：点击只预填可编辑的提示词到 Composer，保留已有的显式 Skill 选择。草稿为空或仍是上次的预填原文时可替换；已有用户文字或 @ 引用时追加。Landing 带来的提示词与显式 Skill 可在登录后回填同一 Composer，用户点击发送才创建项目并提交附件。
2. **`Use template`（套用模板 / 一等模板一键复刻）**：针对绑定一等 `CompositionTemplate`（`showcase_demos.template_id`）的模板卡，点击后在 Composer 顶部 `AssetChips` 挂载带海报缩略图与 `Template` 标签的模板芯片（不插行内 mention 胶囊、保留用户已上传照片、支持零正文直接发送），随 `ChatRequest.template_id` 提交后，Agent 若发现素材不足可通过多态 `ask_user(input_kind="upload")` 弹出 AffectUI Clean `Dropzone` 一次性收集照片，再经原生 `instantiate_template` 工具并发拉取母版并一击换料成稿。

## 画廊一级 Tab、二级子 Tab 与模板同台规则

- **一级 Tab 顺位（配置化支持旺季置顶）**：`Discover（精选）` → `[Templates（模板，有模板时自动显示）]` → `holiday（Year in Review & Holiday / 年度与节日，12 月旺季置顶；过季可配置后移）` → `product-promo（Product & Brand / 产品与品牌）` → `visual-craft（Kinetic & Visuals / 动态视觉）` → `ads-creator（Ads & Creator / 信息流与口播）` → `explainers（Explainers / 科普与图解）` → `vlog（Vlog）`。空分类自动隐藏；仅当大类下存在 ≥2 个非空子分区时显示二级子 Tab 条。
- **二级子 Tab 映射（`SHOWCASE_SECTIONS` 与 `SECTION_ALIASES`）**：
  - `holiday`：`year-in-review`（年度回顾，主位 C 位）· `holiday-cards`（节日贺卡；兼容 `festive`/`holiday`/`christmas` 别名）。当前已上线 4 支纯英文 Chat-Origin 旗舰样片置顶展示（`year-in-review`：`holiday-2026-story-journal` 拍立得照片手账、`holiday-2026-cinema-montage` 365 天电影故事混剪；`holiday-cards`：`holiday-champagne-gold-gala` 香槟金烟花、`holiday-crimson-velvet-garland` 皇家绯红丝绒松枝）。详情页 `/s/<slug>` 对该类样片启用交互式火漆印章/木门拆封仪式与 `?to=&from=` 署名分享链接。
  - `product-promo`：`beat-launch`（Product Launch / 新品发布）· `walkthrough`（Product Demo / 产品演示）· `brand-story`（Brand Film / 品牌大片）。当前已满配 3×3 纯英文商业样片基线（Shaders v2 / Linear EN / PulseFlow · Polymarket v2 / Stripe / Kaggle · Starbucks v2 / Nothing.tech / Airbnb）。
  - `visual-craft`：`motion-design`（Kinetic Typography / 动态文字美学）· `visual-effects`（Motion & Visual FX / 图形与创意转场）。
  - `ads-creator`：`performance-ads`（Performance Ads / 信息流广告，锚定 9:16 竖屏直接转化投放）· `visual-talks`（Talking Head / 视觉化口播，已承接旧 `explainers` 迁出的 `opinion-talking-head`/`interviews` 别名）。当前已上线 3 支 9:16 1080p 样片（`ads-creator-kova-one-ad` KOVA ONE 极简降噪耳机信息流广告 · `ads-creator-fortitude-talking-head` 英文破框与全屏代码 B-roll 口播 · `ads-creator-creator-cut-zh` 中文九幕高完播商业口播）。
  - `explainers`：`concepts`（Visual Explainers / 科普与概念图解）· `data-stories`（Data Stories / 数据叙事）。
  - `vlog`：`travel` · `fitness` · `everyday`。
- **模板与普通样片同台展示**：带 `templateId`（或历史 `templateReference`）的样片不再被 `Discover` 或品类 Tab 互斥过滤——既汇总在 `Templates` 专属 Tab，也按 `section` 与 `featured` 正常同台出现在 `Discover` 和所属品类货架中（卡片右上角显示 `Template` 徽章，按钮文案为 `Use template` / `套用模板`）。
- **纯 DB 运营**：新增、下架、调序（`sort_order ASC`）或控流首页精选（`featured`）均直接通过 `showcase_demos` 表完成，无需改前端代码或重新部署。

新 opening 只凭用户提交的 `request.skill` 绑定经权限核验的方法版本。示例不指定用户未要求的渠道、配音或画幅。工具活动、费用授权、预览与交付沿用项目 Chat。[创作合同](tasks/new-agent.md) · [费用与授权](BILLING.md)

## 示例素材与未完成要求

- 历史 demo 媒体使用内容寻址的公开对象。保留原 key、真实画幅、离屏暂停和声音互斥；匿名展示只用已获公开许可的素材。公开 Gallery 或 remix 仍需核实项目权限、来源血缘与再制作许可。[上架与授权](VIDEO_PROJECT.md#74-skill-调用与-home-入口)
- 素材的词级时间、话轮与说话者位置来自实际分析，位置记录不识别人脸身份。长素材 CJK 检索、取景缓存、并发、报价精度与动态视听仍需对应证据。
- 历史 Persona 的皮肤与声纹归原资料维护。系统音色目录、多语言试听、语速、发音与术语控制仍属待验或延期能力。指定原声配音时须核实可用且获准的声纹；换用 stock 须由用户选择。保留合成披露、来源与计量要求。旧合成发言提案留有独有边界，尚无本轮施工排期。[声音合同](MUSIC_ARCHITECTURE.md) · [R5 提案](VIDEO_PROJECT.md)
- 外部音效只在用户请求与权限允许时检索，候选展示可播放来源与许可，实际导入复核许可和字节。音效使用作品内普通 Audio Clip。用户的选用、授权、试听及最终导出各留对应回执。[声音来源与落轨](MUSIC_ARCHITECTURE.md)
