# UI Guidelines · Studio 视觉与交互设计系统

> 通用组件使用 affectUI Clean，Tailwind CSS v4 负责布局和响应式。Chat 使用单一原生滚动视口，跟随行为取自 Agent Thread，展开工具组时保存当前阅读位置。
>
> 以下为 2026-10-30 版交互约定与迁移前视觉记录。
> **Scope**：studio（`_app` 路由 + 共享组件）。落地页（`/` + `components/landing/v2/`）是营销面，自有视觉语言，其核心视觉规范见文末 **§11 营销面视觉语言** 与 `docs/LANDING.md`。
> 行为层规格（chat 回合 / dock 状态机 / 画布数据面）归 `CHAT_ARCHITECTURE.md`；本文只管视觉与交互形态。整体风格：克制、轻量、统一。

## 1. 圆角与按钮

- **统一小圆角**：`rounded-sm` = 6px；`rounded-md` = control 8px（按钮、输入、菜单行）；`rounded-lg` = panel 10px（卡与浮层面板）；`rounded-xl` = 14px、`rounded-2xl` = 18px；大型 composer 的 `rounded-surface` = 16px。stadium 用 `rounded-full` / `rounded-pill`。
- **`rounded-full` 例外清单**（除此之外禁用）：
  1. 真圆形图标按钮（如输入框右下角发送箭头 `h-9 w-9 rounded-full`）；
  2. 状态徽章 / 红点（通知角标）；
  3. home composer 钉底后的**单行探索条**（stadium / 半高圆角；展开的 composer 为 16px surface 圆角）——stadium 只属于真单行盒，dock 输入组全形态恒 `rounded-xl`；
  4. `/discover` 画廊的**一级 family pill 轨**（stadium pills 坐在 `bg-muted` 轨槽上：active = `bg-foreground` 深底 pill，inactive = 透明文字态 + `hover:bg-accent`）。
- 元数据标签使用现有 Clean Badge。
- **控件三档**：sm / md / lg = `h-9` 36px / `h-11` 44px / `h-12.5` 50px；icon 按钮对应 `size-9` / `size-11` / `size-12.5`。同排控件用同档并保持中心线对齐；composer 底排用 sm（`h-9`），圆钮 / cost-confirm pill / send 同高，glyph 统一 `size-4.5`。**尺寸只用标准 spacing utilities**，不用自定义 `h-control-*`：CVA 默认档必须能被 `className` 经 `tailwind-merge` 正确覆盖，避免同卡左右按钮或局部紧凑覆盖失效。
- pill / 下拉触发器**文字不加粗**（禁 `font-medium`），保持轻量。
- **Button 内图标用 `size-*`，不用 `h-* w-*`**：每个 button variant 钉了 `[&_svg:not([class*='size-'])]:size-N`（`size="icon"` 钉 3.5 = 14px）——`h-5 w-5` 不匹配 `:not()` 守卫，会被静默覆盖成 14px；`size-5` 含 `size-` 字样因此豁免。

## 2. 图标

- 全部图标对齐 affectUI Iconography，统一使用 **Hugeicons**（从 `@/components/ui/icons` 导入，或直接向 affectUI Clean 组件传 `@hugeicons/core-free-icons` 图标对象；圆角 1.9px 描边）。禁手写 SVG，两个例外：无 Hugeicons 替代的第三方 logo；**品牌 LogoMark**（`src/components/LogoMark.tsx`，折带切口 R：两段胶片折带经斜切构成 R 字骨架——几何真值源是该组件，`public/favicon.svg` 是它的静态烘焙色副本，两者必须同步）。Logo 锁up = `<LogoMark />` + "Rookie" 字标，永不手工重拼 tile。
- 尺寸约定：顶栏 / 卡动作图标 `h-5 w-5`；内联 / pill 图标 `h-4 w-4`，更小辅助 `h-3.5 w-3.5`；sidebar 导航 `h-4.5 w-4.5`；**Button 内一律 `size-*`**（见 §1）。

## 3. 浮层组件选型（DropdownMenu / Popover / Select）

- **列表式单选**（点击即选即关）：`DropdownMenu` + `DropdownMenuItem`。
- **带内联动作的内容面板**（点击行内按钮/链接不得关闭面板，如通知面板）：`Popover`，永不 `DropdownMenu`（先例 `NotificationBell`）。
- **多控件设置面板**（调整多个值时要保持打开）：`Popover` + 内部分段钮组。
- 触发器统一 `render={<Button variant="outline" size="sm" className="h-9 …" />}`，内部「图标 + label + `ChevronDown`」。
- 选项的「当前选中」用 `Check` 图标；底部浮层记得 `side="top"` 向上弹出。
- 表单里的纯下拉用 `Select`；prompt 动作条的参数选择用 pill 模式——两套风格不混。

## 4. 卡面纵深：灰阶 + 柔影，禁 ring

- **基座 `Card` = `bg-card` + `shadow-resting`**；确有结构边界时使用 `border-subtle`。light 页面与白卡同为 1.0，靠柔影、细分隔线与留白分层；dark 高程为 page 0.19 → card 0.215 → raised 0.24 → muted 0.26。
- **阴影分级**：`shadow-resting` = 卡片静止层，`shadow-raised` = 抬升面板，`shadow-floating` = 菜单 / Dialog 等浮层，`shadow-control-thumb` = Switch 拇指；双主题都使用对应语义 token，禁逐实例手写阴影色值。composer 与媒体 tile 显式保持无影。
- **全站禁用 `ring-*`**：静态发丝线、按钮装饰环、媒体交互环、focus / invalid ring 均不得回魂。可见 `border-border` 仍禁；结构分隔与确需边界只用 `border-subtle`（`border-dashed` dropzone 与 `border-transparent` variant 基座合法）。**键盘焦点、媒体选中与表单校验统一用 `outline-*`**，焦点可见性不得删除。
- 分区隔离优先来自留白与 token 填充步（`bg-muted` / `bg-inset`）；导航栏、设置行等真实结构分隔使用 `border-subtle`，不以大面积底色差代替。
- **填充优先**：填充已能区分前后（`bg-muted` chip 在 `bg-card` 面板上、媒体内容在页面上）→ 不加边界。相同填充需要分离时，优先调整填充阶或留白；只有真实结构边界才使用 `border-subtle`，禁以 box-shadow 模拟描边。
- **Hero 面 = 完全平**：home composer = 白页上的白平卡（`border-subtle`、无 shadow）。**Composer 卡禁用 `backdrop-filter`**——祖先 backdrop-filter 会成为 Backdrop Root，后代 MentionPicker 的 blur 只采样其子树（无物可 blur → 退化为纯染色）。
- 媒体 / 示意图 tile 无影（填充步分离）。gallery 封面 tile = **`bg-card` 浮起面**（light 为 1.0 白面，dark 为 0.19→0.215 高程步）；hover chrome = **仅右上 expand 钮**（`bg-accent` token 步）——整卡 cursor-pointer + expand 已足够表达可点；线条吃 `foreground` alpha。
- **媒体列表项 = 平时扁平，hover 才出交互态**（Flora 式，先例 `/projects` 网格的 ProjectCard）：rest 零壳零填充（缩略图自身填充就是与页面的唯一分离）；**hover = 媒体区 `outline-1 outline-foreground/30` + 浮动钮显形，非 bg 座**——accent 座是列表行语言，贴在媒体上只沿 padding 缝显形（糊框），outline 直接抱住媒体区（空井/视频通吃）。行内动作钮（⋯ / 选择圈族）rest 隐身，`group-hover` / `group-has-[:focus-visible]` / 菜单 open 三态显形（opacity 互换非 display——保键盘可达与槽位几何；**键盘触及只认 `:focus-visible`，禁 `group-focus-within`**——鼠标点击后按钮保有焦点，focus-within 会把显形粘到鼠标移走之后）。**多选解剖**：缩略图左上选择圈（rest 隐身同 ⋯ 律；选中 = `bg-foreground` 实底 + Check——筛选 pill active 同 token）+ **选中媒体区常驻 `outline-2 outline-foreground/60`**（宽度+深度与 hover 档拉开两档差，与实心勾选圈同族，选中态扫读网格一眼可读），底部多选条 = 视口底中锚定的 `overlay-surface` 浮层（计数 + 批量动作 + × 清选），批量动作只放真实存在的（禁虚构货架）。

### 4.1 Home 示例

Home 示例预填可编辑的普通语言。旧配方卡和货架布局保留在[历史设计](https://github.com/yournpc-ai/repurposer/blob/b01823d614ddff4972e26fc1a56987f5f5f30336/docs/UI_GUIDELINES.md)。

### 4.2 灰梯

- 面层级来自阶梯 token，永不来自一次性 alpha 填充。**Light**：`background` / `card` / `popover` = 1.0；quiet fill（`muted` / `inset` / `accent`）= 0.978；`border` = 0.935、`border-subtle` = 0.965、`border-strong` = 0.82。**Dark**：`background` = 0.19 → `card` = 0.215 → `popover` = 0.24 → quiet fill = 0.26；`border` = 0.29、`border-subtle` = 0.25、`border-strong` = 0.40。双主题的 quiet fill 都同时服务 hover、well、chip 与 secondary surface，`inset` 与 `muted` / `accent` 同阶。
- **`bg-muted/50`、`bg-background/60`、`bg-muted/30` 等临时 alpha 全禁**——内层块用实色 `bg-muted`，muted 卡上的嵌套块反转为 `bg-card`。

### 4.3 Hover / 高亮 = `--accent`，双主题一个 token

- light = 实色 0.978，dark = 实色 0.26；两者都映射 Arc `surface-muted`。菜单行、列表 hover、picker 选中态、ghost 钮 hover 一律吃 `bg-accent`（弱档 `/50`）——一个变量回调全站 hover。
- 禁逐实例硬编码 hover 色值（`dark:hover:bg-[oklch(…)]` 禁）。**variant 配对仍是硬要求**：`dark:bg-*` 在级联里压过裸 `hover:bg-*`——带 `dark:bg-x` 的元素必须显式带 `dark:hover:bg-accent`。

### 4.4 文字三档

`foreground`（0.15 / dark 0.96）→ `muted-foreground` 副题（0.46 / dark 0.77）→ **`meta-foreground`**（0.59 / dark 0.64）用于小型全大写追踪 meta 标签（"MODEL / SEED" 式）与耳语句（dock 免责行），经 `text-meta` utility 组合（`uppercase` + `tracking-[0.08em]` + token 色）。

## 5. 浮层冰霜：`overlay-surface`

- **一切浮层**（Popover / DropdownMenu / Dialog / Select / Sheet / Tour）用 `styles.css` 的共享 `overlay-surface` utility——92% `--popover` + `backdrop-blur` + `saturate(1.4)` + `shadow-floating`；light = blur(24px)，dark = blur(28px)。`@supports not (backdrop-filter)` 下实色兜底，双主题都保留对应浮层阴影。
- 浮层组件**禁回加 `bg-popover`**；**逐实例 frost 补丁（如 `dark:bg-white/10`）禁**——调共享配方；实例确需不同不透明度时经 `className` 覆盖（组件最后合并它，这是开放的扩展点）。
- Dialog / Sheet backdrop 分主题：light = `bg-background/60`（白 wash——白页上黑罩读作灰浊）+ `backdrop-blur-[2px]`；dark = `bg-black/30` + `backdrop-blur-[2px]`——冰霜面在调暗但清晰可辨的页面上读出来。
- **Overlay chrome = Dialog primitive，禁手写**（`fixed` backdrop + glass div）：手写 backdrop 包住面板会杀死玻璃——带 `backdrop-filter` 的祖先成为 Backdrop Root，后代面板的 `overlay-surface` blur 只采样该子树（无物可 blur）→ 静默退化为平染色。primitive 把 overlay 与 content 并排 portal，这是唯一正确结构。
- **`DialogContent` 经 `-translate-1/2` 居中**——带 transform 的弹窗会成为 `fixed` 后代的包含块，把视口锚浮层传送走。视口锚浮层因此 portal 到 `document.body`（`MentionPicker` 先例），免疫祖先 transform 与 backdrop-filter；必须宿主**非 portal** fixed 浮层的弹窗，手组 `DialogPortal` + `DialogOverlay` + `DialogPrimitive.Popup` 并用 `inset-0 m-auto` 居中（无 transform）。**手组弹窗必须镜像 `DialogContent` chrome**：`overlay-surface` + `border-subtle` + `shadow-floating` + `rounded-xl`——light 主题用细边界与浮层阴影保持玻璃面和 backdrop wash 的分离。
- tooltip 与 sonner toast 有意排除（小型瞬态标签保持实色）。
- **滚动渐隐**（`scroll-fade-y` / `scroll-fade-x`，styles.css）：让 scrollport 边缘在内容抵达浮动 chrome 前溶解的 mask utility（先例：overlay chat 视口）。**按面施用**，每个渐隐区与该面自身的内容 padding 配对——**永不进共享 primitive**：primitive 里闲置的类名会在同名 `@utility` 定义出现的那一刻活过来。
- **横向滚动条常显律**（`thin-scroll`，styles.css）：纵向滚动条默认静止透明、仅滚动中凭 `[data-scrolling]` 显现；**凡涉及横向滚动**（时间轴、表格、代码块及任意 `overflow-x-auto` / `overflow-x-scroll` 容器，显式声明 `no-scrollbar` 的展示带/页签条除外）的水平滚动条（`::-webkit-scrollbar-thumb:horizontal` 与轻量轨）在内容横向溢出时**必须静止常显**，让键鼠用户一眼看到可横移范围并可直接拖拽。

## 6. Composer / 输入卡

- **质感配方**：16px surface 圆角（`rounded-surface`）+ 内部空气（`p-5`、输入区 `h-24`）+ **耳语级中控区**——底排控件一律 `variant="ghost"` 纯文字 + 小图标，send 是唯一深色实心锚点。**填充灰（`bg-muted`/`bg-inset`）只给内容容器（inset 块、信息 pill、badge），永不给操作按钮**。
- Composer 保留 MentionEditor 的输入、附件、发送和键盘行为，控件使用当前 Clean 组件。
- 三带：① 顶 = 附件带（参考样片/模板卡片 `ReferenceDemoCard` + 资产 chips `AssetChips`：视频缩略+时长 / 音频波形+时长 / 文档 icon+格式；page count 走 pdf.js 不上 chip；上传中 spinner+%；× 删且删资产）② 中 = `MentionEditor` 带 ③ 底 = 纯控制行（无参考片胶囊挤压）。
- **Skill chip = 行内绿色斜杠族**：与 @ mention 一样插在 caret / 首条预填内容内的 `contenteditable=false` 节点，显示 `/名称` 并使用 `text-success` + `bg-success-subtle` 淡绿底；@ 保持中性色且必须有可见填充阶——普通 `bg-card` 输入面用 `bg-muted`，muted dock 浮层内反转为 `bg-card`，不得与宿主同色。Skill 不得另起输入框外行。结构化 reference 仍由 `selectedSkill` 承载，chip 节点不序列化进 prompt 或 mentions；picker 保持中性，绿色只属于输入框内已选 Skill 与已发送消息中的同一 chip。mention 与 Skill 都不带 ×，Backspace / Delete / 选区删除、发送消费与 Stop 恢复都同步同一绑定，跨形态不 remount。
- **Entity 钮**（底排左）：`Assets`（Plus 图标）= **扁平图标钮**（`variant="ghost"`，32px 席位与 10px 圆角，悬停显示底色和功能 Tooltip；实现 = 共享叶子 `components/composer/ComposerPanelButton`），**完全无状态**——无计数、无 Auto/人名 value 文本，选中态只在各自弹窗面板里读（钉底条同样无文件计数）；暂存文件的可见性 = 既有 chips 带。`Persona` 钮隐藏（`SHOW_PERSONA` 旗标留座，随定位/memory 运营端迭代回归）。
- **glyph 左缘对齐律**：左钮组带 `-ml-[9px]`——18px glyph 居中于 36px 钮内（左偏 9px），负边距让首个 glyph 左缘与编辑器文字左缘像素级对齐（hover 底色向左溢出属正常；测量锚 = `data-tour="composer-assets"` 的扩态钮，钉底条隐藏 attach 钮会污染测量）。dock 的 12px rail 对应 `ml-[3px]`/`mr-[3px]`——同一法律两个取值。
- 按钮开 frosted `Popover` `side="bottom"`（向下开；overlay-surface + 浮层耳语 shadow；scroll 列表 `no-scrollbar`）。**Assets 面板** = 上传行 + 文件行 + ×；行解剖 = h-9 类型 tile（方 = 文件 / 圆 = 身份）+ 名/类型化 meta 双行（AV = kind · duration · size，`formatFileSize` ∈ `lib/stagedFiles.ts`）+ 垂直居中 ×；**一置律**：面板 = chips 带展开态，开则带收，文件列表只在面板。面板组件住 `components/composer/`（AssetsPanel / PersonaPanel / ModelsPanel）。人设编辑走 `/personas`。
- 底排 = **卡内一整行**（无独立 action-bar 条 / muted 背景）：左 entity 钮 + 思考深度切换胶囊（`ReasoningEffortPill`，`DropdownMenu`，默认 `xhigh`，`low` / `medium` / `high` / `xhigh` / `max`），右 **Models 钮**（Box 图标）+ 圆形 send/stop 钮，控件 `h-9`；Home 与 Chat 顶部共用同一套紧凑 `AssetChips`。composer 无语言 / 产出 / 条数控件、零推断（行为合同归 CHAT_ARCHITECTURE）。
- **Models = 诚实 Auto 信息面板**：frosted Popover `w-88` = semibold 标题 + Auto 锁定 Switch（**`readOnly` 非 `disabled`**——readOnly 保全黑 ON 轨不灰化，Auto 是事实展示不是控件）+ **锚点 tabs 行**（Writing / Voice / Captions / Music；tab 是媒体类型名词；`bg-inset` track + `bg-card` thumb 共享 segmented 配方）+ 下方单滚动区按模态分 group（tab 不是过滤器，点击平滑滚动到对应 group，scrollspy 让激活 tab 跟随滚动；滚动区 `relative` 容器保证 group `offsetTop` 相对它测量；**底部 spacer 让末组也能锚到顶**，否则 max-scroll 钳位 tab 无法跟随）。**group 解剖 = muted 组标 + 模型行（裸图标 + semibold 模型名 + muted 用途 desc + 右侧 checkbox）**——行主名 = 模型名（曲库是 AI 生成产物不是模型名）；muted 方 tile 是 Assets 文件行解剖，禁搬到模型面板。无底部脚注。Auto switch 与每行 checkbox 同 register：`readOnly` 锁 ON（非 `disabled`）。除此之外全只读、无可选行、无 badge、无计时 chip——每个模态只有一个 provider 时没有可选择的东西，虚构 SKU 货架永禁。可选 picker 只在真实第二 provider 出现时落地，且用户形态是 policy switch（如 "prefer EU-hosted models"），不是模型 SKU 货架。
- 卡 padding 由 `CardContent` 控制（`Card` 加 `py-0` 去掉内建垂直 padding，避免双重 padding）。卡中部禁加分隔线 / border 来切开输入区与动作条——保持一整件。
- **Teaching 在 Tour，placeholder 只带示例**：placeholder = **3 条第一人称用户行为语轮换，无前缀**（`home.placeholderPrompts`）——每条是用户口吻的完整请求，即 hero 问句（`home.heroQuestion`）的答句——三条全是具体生产指令（①③ 同一动作换对象：网站/餐厅，轮换时仅词尾在变）；每 3.5s 轮换（React overlay 实现——CSS `attr()` placeholder 不能动画；仅空编辑器可见，padding 随 dockP 插值）。**过渡 = 滚动窗**：旧行上滚出 + 新行下滚入，同向同时长同缓动（`styles.css` `.placeholder-roll-in/-out` 各 0.5s；`prev` 保持出场行挂载，absolute 不占布局，下行 key 重挂载复播；`prefers-reduced-motion` 出场行 display:none 退化为纯切换）；示例文案 = 直给动词 + 具体名词，保持单行长度（钉底条只露一行）。
- **Show grid ≠ tool grid**：composer 下方的能力图标行纯展示——不得用它切换产出或触碰 composer 参数。
- composer 无语言 / 产出 / 条数控件，零推断（行为合同归 `CHAT_ARCHITECTURE.md`）。

## 7. 侧栏解剖

- `SidebarProvider` + `Sidebar collapsible="icon"`；PC rest 为图标 rail，**可展开**：展开入口 = 折叠 rail 的 **hover-logo 槽位**（24px LogoMark 槽 hover/focus-within 交叉淡入成 PanelLeft 展开钮 + tooltip `a11y.openSidebar`，opacity 互换非 display——保键盘可达与槽位几何）+ 全端 `Cmd/Ctrl+B` hotkey。展开/折叠状态**持久化**——primitive 的 `setOpen` 写 `sidebar_state` cookie，`_app.tsx` loader 读回喂 `SidebarProvider defaultOpen`（SSR 首帧与 hydrate 一致；cookie 名从 `ui/sidebar.tsx` 的 `SIDEBAR_COOKIE_NAME` export 复用，禁硬编码）。
- **Rail = 一个顶层栈，logo 不是独立组**：折叠 PC **无 SidebarHeader**（`group-data-[state=collapsed]:md:hidden`；header 只在展开态出现 = lockup + 右侧 collapse 钮，全端同形）。logo 槽（**24×24 rail 档**；hover 展开钮同槽同步 24px + `size-4` glyph，形变零位移）是 `SidebarContent` 栈的**第一个成员**；栈 `group-data-[state=collapsed]:gap-5 pt-4`（logo→菜单组 = 20px，gap-5 是容器间距不是项间距），`SidebarMenu` 恒 `gap-1`（项间 40px 中心距）。
- 菜单项：cva `group-data-[collapsible=icon]:size-9!`（36×36，18px glyph 居中，active/hover 吃 `bg-sidebar-accent`）；rest 文字/图标 = `text-sidebar-foreground/70`（安静 rest 态；hover/active 经 cva 既有 `text-sidebar-accent-foreground` 转全色）。展开宽 **240px**，rail 宽 **64px**（`SIDEBAR_WIDTH = "15rem"` / `SIDEBAR_WIDTH_ICON = "4rem"`），36px 菜单 tile 两侧各留 14px 空气。
- 导航项用 `SidebarMenuButton` + `render={<Link to="..." />}`，禁 `asChild`。
- **右发丝线与同底分层**：`Sidebar` 保留 primitive 的 `border-r` 并显式发 `border-sidebar-border`（Tailwind v4 默认 border 色 = currentColor，必须显式 token）。`--sidebar == --background`，不为导航区永久另起底色；层级由选中/hover 的 `sidebar-accent`、留白、内容表面与发丝线共同承担。
- 结构：
  - **Header**：只在展开形态渲染（PC 展开 + 移动 off-canvas）= logo lockup + 尾部 collapse 钮（全端，无 `md:hidden`）。无 "Invite members" 入口——无明确产品决策不得复活。
  - **Content**：扁平导航（无组标题）：`首页`（`/home`）、`发现`（`/discover`）、`资产库`（`/assets`），桌面端另含 `创作者运营`（`/ops`）。Personas（`/personas`）入口隐藏（路由存活，随定位/memory 运营端迭代回归；composer 的 Persona 钮同批隐藏）。`/home` 专注单屏创作台（问候语 + 4 卡精选叠扇 + Composer + 直达 `/discover` 入口），全屏样片与模板画廊独立驻留 `/discover`。
  - **Footer**：用户头像开 **account console**——`Popover`，永不 `DropdownMenu`（它承载内联控件）：身份头（avatar + name + email）→ inset **账户块——当前只放可点击 Credits 余额入口**（`formatCredits`，点击 `openSettings("credits")`；settings 永不混进账户块；订阅未开放时不出现 Subscription / Free plan / Upgrade）→ **偏好**行（标签行 + 尾部控件——主题与语言使用 affectUI Classic Segmented Control，与个人偏好共享选项和账户数据。Settings 行打开共享 `SettingsDialog`。弹窗内使用 affectUI AppShell 的 Flat 布局，宽度上限 69rem。桌面使用可调宽度的分组侧栏；仅在窄屏提供侧栏开关，用抽屉切换分区。设置标题为静态文本，弹窗由右上角关闭。个人资料与偏好分开，偏好页包含语言、外观与助手确认选项；渠道、点数、通知及账户安全各有入口。正文按官方 Profile 与 Preferences 的 760px 内容列和分组表单行呈现。余额入口与 Checkout 回调直达点数；渠道 OAuth 回调直达渠道。）→ 帮助区（replay tour——sessionStorage flag + `repurposer:replay-tour` 事件双通道送达，HomeComposer 消费先到者）→ logout。
  - **展开态 footer 行解剖**：`[avatar + name 单行]`——**一个容器持有 hover/open 填充**；trigger = **PopoverTrigger 原生 button 直挂类名**（不经 Button 组件——ghost variant 自带的 hover/aria-expanded 填充会与容器底色打架）；折叠 = 仅头像圆（+ tooltip，trigger 自带 `group-data-[state=collapsed]:hover:bg-sidebar-accent`）。订阅未开放时不显示升级 pill 或 pricing 链接。
- **无全局 AppHeader（ADR-046，适用 md+）**：studio 桌面端无常驻顶栏——工具件住 account console（theme / language），**通知铃 = 内容区右上角唯一浮动 chrome chip**（圆角方块 chip + 未读点；右上角槽位全站保留——页面级控件永不占那个角）。**Home 余额例外 = 复用项目页同一个 `CreditsPill`，以裸件放在铃左侧**，点击打开其余额/充值/最近记录 popover；它不是第二个 chip，不新增余额组件或第二数据链。移动 Home 把同一裸件收进 MobileHeader 右侧组，≤400px 隐藏品牌文字以保住控件不溢出。**移动端（<md）例外 = MobileHeader**：玻璃（dock-surface + 发丝线，无 shadow——钉顶常驻 chrome 与 results dock 的停泊玻璃同种，overlay-surface 的浮层投影在通栏顶栏上是错误物种）sticky 顶栏全收编——左品牌锁up（点击回 /home），右 Projects / 铃（bare 无自带玻璃）/ 头像（同一个 AccountConsole popover）；两条导航条目不配底部 tab 栏，浮动触发器与浮动铃在 <md 双撤，侧栏抽屉不再可达。header 走 stacked 落位（SidebarInset 的首个 in-flow 子级），window-scroll 页内容自然从玻璃下滑过；**home 是唯一刻意例外**——scrollport 用 `-mt-14` 上探到玻璃下（根仍 `h-svh`），让 hero/卡片滚动时磨砂透影 read 出来，其钉顶 tabs 栏在 <md 读 `top-14` 补偿。项目页通过 App Shell 顶栏呈现项目名称、面包屑和工作台开关。手机上的工作台使用全屏面板。
- 导航 / 账户图标统一 `h-4.5 w-4.5`；`sidebarMenuButtonVariants` 里展开 `[&_svg]:size-4.5`、折叠 `group-data-[collapsible=icon]:[&_svg]:size-4.5`，保持一致。
- **折叠态居中对齐**：Header / Footer 里放的按钮（如头像）必须居中——容器加 `group-data-[state=collapsed]:items-center`，按钮自身折叠态用 `w-12` 方形；**不要**把这些按钮放进 `SidebarMenu`（列表 padding 会限宽，折叠态偏移 4px）。
- 新增侧栏入口时，同步更新 `zh.ts` / `en.ts` 的 `nav.*` 键。

## 8. 页面布局

- 页面主体放 `SidebarInset` 内；禁自带 `min-h-screen w-full` 覆盖侧栏结构。
- **`_app` 下页面用 `flex-1` 填满视口，永不 `min-h-svh` / `min-h-screen`**：`SidebarInset` 是 `min-h-svh` flex 列（无全局 header，ADR-046），`flex-1` 让页面贴着它。**`/home` 为锁死一屏的极简创作舞台**：根 `h-full` 内部居中排布问候语、4 卡旗舰叠扇 `HomeHeroDeck`、`HomeComposer` 与底部轻入口（无下方画廊干扰）。（落地页 `/` 在 `_app` 外——它的 `min-h-svh` 合法。）
- **`/discover` 独立全屏画廊**：5-Tab 扁平分类栏 `sticky top-0` 吸顶（毛玻璃底色贴合 `--panel`），下方铺满自适应等高满宽 Justified Bento（零横向滚动与切边）；点击任意样片携带 `prefillDemo` 无刷新跳回 `/home` 顶部附件区预填。
- **输入框独立层律**：输入组永远是独立层，永不与消息流融合——question / 确认 pill 作为自有磨砂层浮在它上方（同一 dock-surface 族）。
- 工作手记直播时展开，Steps 固定在最后一条活跃工具行上方。最终回复首帧触发 460ms 整块收折。回复内 Worked 行的上下间距在桌面端各为 12px，手机端各为 6px，保留整行触摸区域。复制与评价操作栏的上下间距为其两倍，分别为 24px 和 12px。操作栏位于对话末尾时，由它提供滚动区底部留白。
- 提问 Dock 为选项卡预留 8px 边缘，问题标题、页码、自由输入和底部操作保持可见，仅选项列表纵向滚动。
- **集中问题组 QuestionDock**：组标题使用 `text-xs text-muted-foreground`，当前问题使用 `text-sm font-medium`；选项正文常规字重、编号使用 `text-meta-foreground`，行间距 6px、行内 padding 12px。仅在真实目标、对象或授权需要用户澄清时展示持久化问题。每题可直接输入自定义答案，翻页保留输入。每一页直接展示该题的文字和选项。自由输入行与选项共用 `min-h-11`、`px-3 py-3`、`gap-3`、`rounded-md`、`bg-card`，铅笔和编号均占 `size-5`，正文 `text-sm leading-5`；自由输入使用透明底与 `border-subtle`，聚焦 outline 位于整行；分页底栏以细分隔线划区，导航使用 ghost 按钮，末页提交使用主按钮。沿用同一选项问形态，不新增 Dock 组件家族。每页恰好 1 个字段，按钮使用标准 sm 档和 `rounded-md`，选项行允许长文本换行；上一页/下一页保留答案，末页一次提交，页码只用客户端展示。选项点击后自动进入下一题；选中项使用 `bg-primary/10`、`border-primary/25`、`text-primary` 和右侧勾选图标，与默认 `bg-card` 明确区分，末页不自动提交。键盘可操作所有选项和翻页，自由输入 Enter 前进或在末页提交，组合输入法期间不误提交。双主题只用现有 `bg-card` / `bg-accent` / `muted-foreground` token，输入基底显式 `dark:bg-transparent`。草稿以 question.id + group_digest 键保存并随项目写入 sessionStorage，full/panel、preview 转正式行和刷新不丢；preview 被拒整组撤回，× 跳过不伪装成用户答案。

## 9. 历史结果画布

FlowView、ResultsCanvas 和多 Output 画廊的视觉规则已随默认入口退役。现役项目在 TurnView 中呈现工具回执、真实预览及具体 Output。[Clean 迁移清单](tasks/affectui-evidence/README.md) · [旧画布细节](https://github.com/yournpc-ai/repurposer/blob/b01823d614ddff4972e26fc1a56987f5f5f30336/docs/UI_GUIDELINES.md)

## 10. 颜色与字重

- 组件只用语义主题变量（`bg-background` / `text-foreground` / `text-muted-foreground` / `bg-card` / `border-subtle` / `outline-ring` 等），禁硬编码色值（如 `#333`）。`--arc-*` 是 `styles.css` 内的基础值层，不作为组件类名或逐实例样式使用。
- 状态色 = `success` / `warning` / `destructive`，双主题分别取值；需要状态浅底时使用对应的语义 subtle 阶（当前 `success-subtle`），不在组件内写透明色；状态必须同时有文字或图标，不只靠颜色。
- 图表分类色固定按 `chart-1` 蓝 → `chart-2` 紫 → `chart-3` 橙 → `chart-4` 青分配，`chart-5` 为中性色；深色紫/橙使用同色相的独立明度阶。多系列必须有图例，四条以内同时提供选择性直接标签，并提供表格视图；筛选不重排实体颜色。
- 正文字体 = Inter Variable，展示标题 = Geist Variable；body 使用 `tracking-body` / `leading-body`，展示标题使用 `tracking-display` / `leading-display`。文字尺寸吃全局 `text-xs`～`text-5xl` token，不在组件里另建平行字号体系。
- 间距以 4px 为基步；圆角与控件高度见 §1。入场动效统一 `ease-enter = cubic-bezier(0.16, 1, 0.3, 1)`，并继续遵守 `prefers-reduced-motion`。
- 正文与控件保持常规字重；pill / 次级按钮文字不加粗。
- **数据 vs 文案**：一切 UI 文案走 i18n；用户数据（人设名、项目标题等）原样显示，不因为中文就当「未国际化」；**默认值不得回退到某个具体数据条目**。页面 Meta 标题与 UI 提示语保持自然克制，不滥用破折号（`—` / `——`），例如 `Rookie AI 视频剪辑师`、`{项目名} · Rookie`。

## 现有素材、风格帧、工作台与成片检视面

[风格帧](../apps/web/src/components/chat/video/StyleFrames.tsx)与成片卡片统一走 Markdown 内联协议（`![图注/片名](#workbench:frame|output/<id>)`）：模型可在正文最自然位置原位嵌入，前端 `AssistantText` 按块切分并渲染，未内联时由 `TurnView` 兜底展示且自动去重。风格帧按原比例居中、点图进 `MediaLightbox` 灯箱，图注仅显示单行短标题 `frame.intent`（≤120 字）。联合呈稿在桌面自动打开右侧编导稿 Tab（同类型原地去重），手机按正文链接打开；重载历史只注册文档，不自动展开。左侧项目树采用 `Running` / `Idle` + `Show N More` / `Show Less` 分组（无底部「查看全部项目」）；右侧工作台无活跃 Tab 时点击开关直达 **Workbench Home** 分类索引首页（成片与草稿 / 编导稿 / 项目素材 + 曲库/音色库入口），通用资产由 [FilePreviewers.tsx](../apps/web/src/components/workbench/FilePreviewers.tsx) 承接图片、网页截图、视频、音频、PDF、Markdown、代码文本与 3D 模型预览。Desktop 顶栏右侧空白区（Tab 与 `+` 到积分胶囊之间）保持 `-webkit-app-region: drag`，仅单个 Tab 胶囊、`+` 钮与右侧操作组标记 `desktop-no-drag`。

聊天里的 `OutputDeliveryCard` 展示真实封面，保留视频比例与竖屏高度上限，片名与时长各出现一次，封面无浮动操作按钮或外部框选。桌面点击封面直接打开右侧唯一作品舞台并自动起播（`autoPlay: true`，持久化到 `sessionStorage` 前自动剥离），移动端在正文内联播放。成片点评链接 `#workbench:output/<id>?t=14` 与草稿点评链接 `#workbench:version/<vid>?t=14` 均在同一作品 Tab（`movie:<composition_id>`）内定位并自动起播。

**LiveBench v2 两态审片工作台（`MovieArtifactView`）**：按版本无缝切换 `Mp4MovieStage` 与 `LiveDraftMovieStage`（以 `artifact.key` 稳定挂载，AI 改版不重挂载、不打断展开态），仅在查看旧成片时提示「有更新草稿」并提供「切到实时草稿」原位切换，实时预览失败保留重试入口，下载与公开分享绑定同版成片。顶栏收敛为纯净交付动作组 **`存为模板 | 下载 分享 | 发往社媒`**（已将旧 `Compare` 按钮移出顶栏，存在更早版本已导出成片时仅静默保留键盘按住 `B` 键同毫秒瞬切对比，保持交付区克制无杂音）。
- **Studio 三层色彩边界契约（Chrome vs Cinema Bipolar LUT vs Film Truth）**：
  1. **Layer 1 · Studio 主操作台与 LiveBench 下区主控台（Chrome）**：100% 原生 AffectUI Clean 单色阶梯 + 唯一暖香槟金 `--warning`，严格遵守全站零 `ring-*`、零临时 alpha（禁 `bg-muted/50` 等）、零彩虹多色轨道；
  2. **Layer 2 · 情绪蓝图双极电影 LUT（Cinema Bipolar LUT）**：**严格限定**仅用于编导稿 Tab 的 `DirectorAffectiveBlueprint` 与 LiveBench 视觉数据面——统一锚定 `styles.css` 源头 token（`--cinema-cool` 冷钢岩蓝 Dark `#4f8fa6` / Light `#2e6a80` ↔ 静默锡银 ↔ `--aui-warning` / `--cinema-warm` 暖香槟金 Dark `#efb44c` / Light `#a86b14`，TS 侧由 `CINEMA_BIPOLAR_PALETTE` 单源镜像），严禁红绿股票涨跌色与高饱和荧光紫；
  3. **Layer 3 · 影片物理真相色（Film Truth）**：仅限真实画面与物理采样色彩——视频主舞台、60 帧真实 `MovieBarcode` 色环、24–44 帧电影接触表与 `CuratedLook` 3×6px 真实胶片色点。
- **默认收起态（纯净看片）**：画面全宽展示；「拖拽框选 · 指哪改哪」提示条收入视频画框内底部默认展示、hover 进画面平滑滑出避让；播控栏（`MediaTransportBar`）精简为播放/暂停、可点击引用的时间戳、带切点刻度的进度条、展开文稿与节奏详情钮（`Layers`）、静音（MP4 与 Live Draft 四总线 `FourBusWebAudio.setMuted` 对称）与单一「框选」钮（`Scan`；支持单击定锚或拖拽拉框，四角取景器 + 暗遮罩 + 单元素聚光掏空）。
- **展开态（双平面导演总谱 Dual-Plane Director's Score × D3 情绪蓝图）**：桌面端 `420ms`（`--aui-ease`）联动推宽右侧工作台并自动收起左侧边栏，收起时自动还原（遵守 `prefers-reduced-motion`）。横竖屏均紧贴画幅零浪费：
  - **左上主舞台（`flex-1`）**：底栏压缩释放更大监看面积；横屏（`16:9`）按画面真实高度收紧上区、消除上下黑边；竖屏（`9:16` / `4:5`）左栏宽度紧贴 `(upperHeight - 24) * aspect + 28` 并将宽幅还给右侧语义栏；展开/收起时 `<video>`/`<iframe>` 零重载；
  - **右上语义平面（`文稿 | 情绪蓝图` 分段切换，无口播片 `节拍 | 情绪蓝图`）**：
    - `文稿` / `节拍` 视图：顶部常驻与下区播控脊完成信息去重的 `LiveChoreographyLens` 实时编排镜（展示去重幕名 + 真实时间窗、因果跃迁 `causal_shift`、完整无截断导演思路 `<=640` 字与 **Visual Look 色板锚点 3×6px 真实胶片色点**）；下方承接置于固定留白外框（`pt-3 pb-4`、活动词恒保持于滚动舒适区居中跟随）内的 Opus Clip 连续无框提词文稿（`**关键词**` 高亮、`0ms` 可点击留白呼吸符、静默 4px 协同锚点、单 GPU 暖金滑动词 Tab 胶囊 `.wb-word-tab-pill` 零闪烁；无口播片切换为可收折 `VisualBeatSheetPanel` 视觉节拍表）；
    - `情绪蓝图` 视图（遵循 Layer 2 单源双极电影 LUT + Layer 3 显著度加权 `MovieBarcode`）：组合左右三层齐平双卡——**24×24 高对比热力结构矩阵**（顶/左 5px 真实主色条 + Foote 转折 `◆` + 首尾呼应框 + 十字聚焦压暗）与 **情绪象限 Mood Map**（纯净玻璃等高线 + 编导预期 `◌` → 成片实测 `●` 偏差矢量 + 右上实时主象限总结 + 悬停单幕聚焦压暗），底部配等高单行外露图例、`ⓘ` 人话读图指南与 `createPortal` 视口防裁切黑曜石人话浮卡，点击幕点或建议卡直接弹出统一批注框回流 Chat；编导稿 Tab 严守纯规划态隔离，仅在顶部嵌入约 `110px` 极简横向叙事弧线导读条（点击幕点平滑滚动至正文对应幕，永不混入成片实测/告警，并自动隐藏冗余旧版 Mermaid 流程图）；
  - **下层全宽纯 AffectUI 单色宏观地平线（`CinemaMasteringDeck.tsx`）**：
    - **36px 极简 Studio 播控脊（`data-slot="studio-transport-spine"`）**：左齐播放/暂停 + 可点击引用时间码 + 实时情绪张力与阶段，右显实时 **5 维读数 `故事 · 动效 · 配乐 · 人声 · 呼吸`**（`呼吸` = `1 - cognitive_load`，`<45%` 暖金提示）+ 收起详情 / 静音 / 框选；
    - **Band 1 · 全高多模态 `MonotoneX` 情绪地平线**：按实测真像素 `railWidth × horizonHeight` 建立 1:1 坐标系绘制无畸变 45° 斜纹「编导预期 vs 成片实测」差值带（Plan/Actual 物理隔离，旧片零伪造计划线），悬停某幕时左右两侧自动覆上 `.wb-focus-dim-veil` 聚光压暗幕布；0 轴落精密 `0ms` 真空缺口与音效瞬态尖针，叠加 1D 弹性防碰撞三锚点与 8px 磁力吸附；
    - **Band 2 · 上沿同步星座图 + 单排密集横向胶片带 + 右侧 28 格母带 PPM 声场表**：胶片上沿以单色 `◆` / `○` / `▏` 星座点标示咬合瞬间，下方单排 `h-[48px]` `flex-nowrap` 横向密铺 108/84 帧采样池真实画面（非悬停幕同步压暗 `35%`，零纵向堆叠）；右侧承接居中「声场」标题 + `0 / -6 / -18 / -36 dB` 刻度与像素对齐 `-6 dB` 细线 + `人声 / 配乐 / 音效` 3 柱 28 格多段渐变与 Broadcast Peak-Hold 峰值保持母带声场台；
  - **暗色 Tooltip 与零原生 `title=` 铁律**：深色模式下全局 `.ui-tipc` Tooltip 统一为黑曜石 `#141518`（`1px` `white/14%` 描边、`#f4f4f5` 文本）；工作台所有交互元素（含包裹在 `<Tooltip>` 内的 `<IconButton title="">`、分镜帧、导演钉与 SVG 节点）一律清零原生浏览器灰色 `title=` / `<title>` 弹窗，统一走 AffectUI `<Tooltip>` 或 `createPortal` 视口防裁切浮卡。
  - **移动端**：上方紧凑地平线 + 单行紧凑 `LiveChoreographyLens` + 下方文稿抽屉（支持「划句」两步点选与长按起选）。
- **统一浮层批注框与双向导演标记栈（`RegionNotePopover` & `DirectorPinOverlay`）**：画面点选/框选、文稿拖选词句（点词采用半开区间 `findActiveWordIndex` + 词内 `+5ms` 定位防错位）、点击蓝图幕点/偏差矢量/声场柱与节奏带横拖选段共用同一套 Portal 到 `document.body` 的防裁切浮层批注框（三行齐边对齐、回车攒入 Composer 支持多处叠加、`⌘↵` 直发，静默打包多模态与 2D 情绪偏差快照至 `mention.quote`），并与 `WorkbenchContext.composerDraft` 实时双向同步为编号单色硬件标记（`① ② ③`）。
- **静默键盘瞬切 A/B 对比（Hold `B` to Compare）**：当同一作品存在更早版本的已导出成片 MP4 时，不占顶栏按钮槽位，而是支持按住键盘 **`B`** 键（自动避让输入框、编辑器、IME 与弹窗）即时将画面与音频同毫秒锁步切至上一版预加载 `<video>`（主 `<video>` 零卸载、松手瞬回）。
- **渐进式 Spotlight Tour（`Tour`）**：首次进视频触发 3 步引导（`框选` → `展开文稿与节奏详情` → `存为模板`）；首次展开详情触发 2 步引导（`逐字文稿` → `故事 × 情绪带`，纯视觉片自动仅展示节奏带），经 `tourVersionOf` 按文案哈希自动控版。
- **一键存为模板（`PublishTemplateDialog.tsx`）**：播放器顶栏按关联状态切换「存为模板 / 覆盖发布模板」，弹窗严格采用 AffectUI Clean `Dialog`（`width={520}` + 原生 `footer` 槽位）、原生 `TextField` / `TextArea` / 全宽 `SegmentedControl fullWidth` / `Checkbox` / `Select`，按中英文标题自动预填对应名称框，并将时长同步槽与 Slug 收拢进可折叠高级区，遵守单色语义 token 规范。

独立查看器 `MediaLightbox` 现聚焦风格帧与图片资产原图灯箱查看，保留缩放、翻页、下载、局部框选与「引用选区 / 引用此素材」进 Composer；不再保留历史消息行成片画布或 44px 文件胶囊。

## 11. 营销面视觉语言：莫兰迪矿物日蚀与黑白灰 UI（Landing V2）

> 适用范围：`/` 公开落地页及 `apps/web/src/components/landing/v2/`。默认主题为 **Dark（黑曜石 `#111113`）**，同时完整适配 **Light（暖纸白 `#fcfcfc`）**。

- **章节排版**。从样片到 FAQ 使用 `lv2-chapter`。横线通栏，纵线距内容外沿 16px，在样片画面处断开，宽度小于 768px 时隐藏。分隔线宽 1px，浅色主题用 6% 黑，深色主题用 8% 白。章节上下各留 48–72px。标题用 26–36px 常规字重，功能标题用 16px 中等字重，说明文字用 14–15px。
- **莫兰迪低饱和矿物色系（Morandi / Muted Mineral，严格零紫色）**：
  - 色彩基调来自往色相中混入灰、白与暖土色的低饱和矿物谱系（彩度克制在 15%～35%）：雾苔灰绿、北欧阴天岩蓝、徕卡银灰陶土、干沙暖土、锡灰石色。
  - **严格禁用**高纯霓虹 RGB 渐变，以及红蓝叠加产生的脏紫/紫褐色。
- **前景纯黑白灰 UI + 极少量语义翡翠绿**：
  - 当卡片外围背景已承载色彩与几何光影时，前景软件面板（能力网格下排和局部精修）保持**纯黑白灰多阶层级**（`foreground` / `muted` / `subtle` + 1px 细边框），面板底色使用**完全不透明**的 `bg-[var(--lv2-card-bg)]`（禁止半透明透底造成背景浑浊）。
  - 仅在表达「通过 / 就绪 / 运行中」等极细微语义锚点（状态圆点、质检 `✓` 勾、`-16.0 LUFS` 锁定点）点缀克制的翡翠绿（`emerald-500` / `emerald-600` / `dark:emerald-400`），禁用面板内大面积彩虹色条或彩色头像块。
- **首屏与内容卡片背景**：
  - **首屏工作台（`edit-reel.svg`）** 使用低饱和的剪辑界面片段做背景，只从窗口外围露出。背景向右循环平移，离屏或启用减少动态效果时静止。
  - **能力网格**。五幅画面均为 4:3，上两幅、下三幅。分镜、配乐和浮动监视器的控制项在窗口内，画面下只放标题和说明。手机按阅读顺序单列显示。以固定网格单元测量滚动位置，画面、标题和说明整体淡入滑入。两端各用约 20% 行程，位移上限 44px，同排按列轻微错开。向上回滚时从顶栏下重新显现，快速滚动后有短暂缓动。减少动态效果或键盘聚焦时直接显示。
  - **内容卡片底图（`AtmosphereBackdrop.tsx`）**。分镜、配乐、动态设计、调色和审片分别使用 `hex`、`orb`、`prism`、`diamond` 和 `arch`。几何轮廓虚化后叠加低饱和反光和细颗粒，按主题缓存。精修的 `aperture` 使用相同的柔焦颗粒处理，灰绿色底图衬托《Echo》和审片浮窗。
- **克制动效与精致细节**：
  - **禁止大面积鼠标边框扫光**：Bento、Workflow、Crew 卡片均不铺设 pointer-follow 边框扫光，避免视觉干扰。
  - **Crew 硬件徽章（`CrewBadge.tsx`、`CrewDisplay.tsx`）**。共用带底部卡扣、三个安装孔的外壳，黑玻璃下是 17×17 点阵。六款分别演示对焦、立方体旋转、胶片拼接、RGB 曲线、电平和扫线核对。静置时保持正面，悬停时在固定区域内随指针倾斜最多 10°，高光限于玻璃。触屏轻点播放一轮。离屏、移出指针或启用减少动态效果时保持静止。
  - **收尾 CTA 选框（`LandingV2Footer.tsx`）**：保持纯粹无背景的裸文字双色大标题，`Rookie` 字标套上剪辑软件风格变换选框（`1920 × 1080 · 60fps` 标签 + 8 枚控制点 + 动画指针），使用 1.25px **莫兰迪矿物渐变边框**（暖亚麻陶土 `#cbb398` → 雾银 `#cbd3d6` → 灰岩蓝 `#86a2b0` → 雾苔绿 `#849c90`，浅色模式同步压深适配）。
  - **后半页滚动**。精修的三段说明、FAQ 标题、收尾按钮和页脚随滚动淡入并滑入，回滚从相反边缘重新出现。FAQ 问题行以实际可见性触发 12px 位移，切换答案后无需继续滚动。收尾邀请完整进入视口时，Rookie 选框应已拉满。减少动态效果时直接显示。
  - **FAQ 展开锚点（`LandingV2Faq.tsx`）**：展开条目顶部呈现 1px 冰青渐隐发丝光束与左上角 4px 发光定位点。
  - 所有 WebGL、视差、3D 倾斜与脉冲动效均强制遵守 `prefers-reduced-motion` 与 SSR 安全约束。
