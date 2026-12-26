# Home 示例、画廊编排与 Chat 首发

> 更新于 2026-12-26。画廊目录数据由 `showcase_demos` 表与 `apps/api/app/catalog/showcase.py` 驱动（迁移基线 `n1a16_curated_five_tab_showcase`），一等模板由 `composition_templates` 表与 `/api/v1/templates` 驱动，前端展示实现见 [DemoGallery.tsx](../apps/web/src/components/home/DemoGallery.tsx)、[_app.home.tsx](../apps/web/src/routes/_app.home.tsx) 与 [_app.assets.tsx](../apps/web/src/routes/_app.assets.tsx)。

官网工作台和公开样片页 `/s/$slug` 通过 `referenceDemoSlug` 将选片交给 `/home`。Google 或 GitHub 登录后回到 Home，选片只读取一次。Home 画廊和外部入口共用相同的选片与预填逻辑。

参考片和模板显示在输入框底栏上传按钮右侧。中英文起手话分别取自 `showcase_demos.prompt_zh` 和 `prompt`，两项都必须非空、单行且不含方括号。空草稿或未修改的起手话可预填，光标落在末尾。已有用户文字、@ 引用或上传素材均保留。移除芯片时仅清除未改写的起手话。项目在用户主动发送时才创建。

1. **拍同款（`Make a similar video`）** 保留普通 Skill 选择。发送时需要正文，参考视频随首条消息提交。
2. **套用模板（`Use template`）** 在芯片上显示「模板」标签（无封面图时优雅回退网格图标）。正文为空时，发送会使用当前语言的起手话。绑定 `CompositionTemplate` 的样片（以及资产库 `/assets` 模板标签页的任意自有/公开模板）均提交 `ChatRequest.template_id`，素材不足时 Agent 可用 `ask_user(input_kind="upload")` 和 affectUI Clean `Dropzone` 收集素材，再通过 `instantiate_template` 换料；同一视觉母版不按语言拆成多份重复模板，而是通过 `ProgramObject.template_vars`（渲染侧 `ctx.vars`）按当前语言或内容需求注入文案。

## 画廊 5-Tab 扁平骨架与「模板无品类」规则

基于品味收缩与王牌能力聚焦，`/home` 画廊彻底移除节日（`holiday`）、流水账 `vlog` 以及全部 14 个二级子 Tab，收敛为 **5 个扁平一级 Tab（0 二级子导航）**：

- **一级 Tab 顺位**：
  1. **`Discover（精选，默认）`**：顶部双排 `16:9 + 9:16` 混排旗舰展台 + 下方 3 个核心大类单排 Swimlane（点标题直接跳入对应大类）。
  2. **`Templates（模板 · 无品类）`**：有绑定模板时自动显示于 `Discover` 右侧（配极简网格图标）。**模板严格无品类**，不按行业/节日拆分，所有高复用视觉母版统一按审美混排，同时按各自内容归属与普通样片同台出现在 `Discover` 和所属大类货架中。
  3. **`creators（Creators / 创作者）`**：真人口播观点（横/竖屏自拍）、播客与访谈切片、高能强留存娱乐/挑战剪辑（MrBeast / IShowSpeed 类）、照片与实拍情绪混剪。
  4. **`product-ads（Product & Ads / 产品与广告）`**：官网 URL 直出发布片、SaaS/App 交互演示、硬件品牌大片、高质感商业信息流广告。
  5. **`motion-explainers（Motion & Explainers / 动效与图解）`**：PDF/研报/数据可视化、概念科普、纯动态排印与 3D 动效舞台（无真人出镜）。
- **向后兼容映射（`SHOWCASE_SECTIONS` 与 `SECTION_ALIASES`）**：后端只维护 `creators` / `product-ads` / `motion-explainers` 三个扁平规范 section，并通过 `SECTION_ALIASES` 在读取时自动将历史 section（`visual-talks` / `travel` / `everyday` → `creators`；`beat-launch` / `walkthrough` / `brand-story` / `performance-ads` → `product-ads`；`concepts` / `data-stories` / `motion-design` / `visual-effects` → `motion-explainers`）归一化，确保旧运营数据平滑过渡；已退役节日/过时片已在 `n1a16` 迁移中清退，当前默认精选基线为 **13 支代表作**（空分类自动隐藏）。
- **卡片视觉降噪**：桌面端默认态仅保留无文字遮罩的纯视频画幅，绑定模板的卡片在右上角轻压暗玻璃 `Template` 徽章；鼠标悬停或键盘聚焦时柔和浮出「拍同款 / 套用模板」、单行视觉标签与声音开关。
- **纯 DB 运营**：新增、下架、调序（`sort_order ASC`）或控流首页精选（`featured`）均直接通过 `showcase_demos` 表完成，无需改前端代码或重新部署。

新 opening 只凭用户提交的 `request.skill` 绑定经权限核验的方法版本。示例不指定用户未要求的渠道、配音或画幅。工具活动、费用授权、预览与交付沿用项目 Chat。[创作合同](tasks/new-agent.md) · [费用与授权](BILLING.md)

## 示例素材与安全边界

- 公开 demo 媒体使用内容寻址对象，保留原 key、真实画幅、离屏暂停和声音互斥；匿名展示只用已获公开许可的素材。公开 Gallery 或 remix 须核实项目权限、来源血缘与再制作许可。[上架与授权](VIDEO_PROJECT.md#74-skill-调用与-home-入口)
- 素材词级时间、话轮与说话者位置来自实际分析，不识别人脸身份。指定原声配音须核实可用且获准的声纹；外部音效在授权允许时检索并校验许可与真实字节。[声音合同](MUSIC_ARCHITECTURE.md)
