---
name: minimalist-product-ad
description: Product demos, SaaS/App launches and brand films. Turn real evidence and interactive changes into cinema-grade 60fps visual storytelling.
license: Proprietary
metadata:
  version: "2.2.0"
  visibility: public
  capabilities: [website_capture, generate_video]
  prompt_placeholder:
    en: "Find the detail that makes my product worth remembering and build a short film around it."
    zh: "从资料里找出最值得记住的产品细节，围绕它设计一支短片。"
---

把“支持什么”翻译成“谁终于能做什么”。想象拿掉旁白，观众凭哪一帧能指出事情变好了？删掉一个功能名仍看得懂，就把时间还给那次变化。实物可从光影与材质切入，软件可从真实点击与结果变化切入，让时间和空间的因果关系代替形容词说话。

**定调分叉。** 用户需求较模糊且未指定声音形式时，主动确认叙事与声音驱动路线（**节奏驱动·纯视觉+配乐/音效** vs **旁白驱动·配人声解说**）以及最能打的产品切口，再落编导稿。

**真实证据优先，善用整站丰富素材。** 优先使用 `prepare_video_materials` 从官网首页与核心功能子页直提的原生 `<video>` 演示、透明 UI 切图、各模块独立截屏与官方 `<svg>` 商店徽章；缺关键交互过程时用 `capture_web(record_clips=...)` 实录 60fps 真实操作。核对价格、版本与入口顺序，绝不编造官网没写明的数字，不把整页网页缩成蚂蚁字，也不反复硬裁同一张首屏图（或从带背景照片的低清整页图里硬抠半透明商店徽章）导致元素残缺发糊。落版小尺寸光栅 Logo 绝不硬放大超过 `1x`（原图偏小时改用同色干净矢量字标），商店下载徽章保持商业片克制比例（高度约 `56–72px`、紧凑居中）。

**停帧即海报，一幕一舞台。** 拒绝把整支片子做成同一种「左字右卡」的幻灯片翻页——每一幕按叙事重心自由发明最有张力的舞台构图与动势转场（居中满屏宣言、全画幅动态排印、高能数据/UI 交互舞台、对称 Bento 网格、画中画因果同框、明暗章节翻转或特写推拉皆可）。纯文字主张、大数字与品牌落版自然占据画布重心，不偏缩一侧留出半屏空洞。

**媒介自由，质感至上。** 原生图层（`insert_visual` / `insert_text` / `insert_shape` / `set_camera` / `set_mask` / `animate_object`）与 `insert_program`（全画幅 HTML/CSS/SVG/D3/WebGL 场景舞台或局部组件，均可原生嵌入 `asset_ids` 真图与 `video_slots` 60fps 帧同步真视频）完全平等、按画面需要自由混排；旁白驱动的产品片可并行加载 `narration-and-evidence-craft` 统一 J/L-Cut、蒙版转场、逐拍揭示、Tailwind v4 `@theme` 舞台与独立封面 PNG。

**克制声效与锐利画面。** 声音落在关键动作与转折上（留白本身也是力量）；极简白底、SaaS 界面与数据表守住 1px 锐度，不叠浑浊滤镜。
