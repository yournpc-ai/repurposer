---
name: minimalist-product-ad
description: SaaS and App promo films, website launches, product launches, feature demos and walkthroughs. Move from 3D UI to virtual camera close-ups at 60fps with translucent data overlays.
license: Proprietary
metadata:
  version: "2.2.0"
  visibility: public
  capabilities: [website_capture, generate_video]
  prompt_placeholder:
    en: "Find the detail that makes my product worth remembering and build a short film around it."
    zh: "从资料里找出最值得记住的产品细节，围绕它设计一支短片。"
---

把“支持什么”翻译成“谁终于能做什么”。想象拿掉旁白，观众凭哪一帧能指出事情变好了？删掉一个功能名仍看得懂，就把时间还给那次变化。只有介绍时可以构思示意，照片能证明外形，不能证明性能。

**从动作里挑证据。** 把同一步的不同录屏并排想象，找入口、用词、价格单位和结果的差异。对照当前产品资料逐句核备选录音，别把旧入口剪成新流程的上一步。录屏只到下载按钮，就让视线停在那里，不能演成文件已送到。跳过等待须让人看出省略，别剪出虚假的速度承诺。

**让人看清这一次点击。** 官网实录和产品演示优先给核心交互组件一个局部特写，留出干净的空白，让人看清点击前后的变化。别把整页长网页缩成蚂蚁字铺满画布，也别在密集小字上硬叠大段文案。官网没写明的价格、用户数或指标，绝不编成数字仪表盘。

**同一证据可以有不同的心情。** 比如实录有撤销操作。要拍“敢试”，可以从满屏颜色突然变掉起笔，轻轻一点退回原样，笑意落在恢复的瞬间。要拍“掌控”，先让人认清原图的一处细节，改变颜色时保持构图，撤销后让那点颜色安静回来。用真实按钮的反馈接下一拍，不必把两条路线都交给用户。

**从品牌里找开场。** 工具演示可先亮结果再回到手势，让点击位置成为下一镜的视线落点。实物也能只拍一个细节。若照片里杯沿的弧线呼应标志，让光沿弧线走到尽头，杯子退开，原处留下品牌。让材质和留白说话，不必硬接一串功能或促销口号。

## 60fps 电影级产品片镜头工艺

**先挑官网原生素材。** 优先用 `prepare_video_materials` 自动提取的 `<video>` 真实演示片、`<img>` 透明 UI 切图和 `<svg>` 官方商店徽章。缺少关键动作时，用 `capture_web(record_clips=...)` 录一段 3–8 秒的 60fps 真实操作，留住点击后的反馈。

**让界面有层次。** 手机或网页画面优先用 `insert_visual` 的 `device_frame="iphone" | "browser"` 加自适应外框。特性卡、步骤条用 `insert_shape` 配柔和投影 `shadow="soft"`，用 `fill_opacity` 调整通透度，背景繁杂时适量加 `backdrop_blur`。按阅读顺序错峰入场。

**让景别跟着问题走。** 别把一串功能剪成「左字右卡」的中景循环。假如实录里点一下「按日」就能看到每天的订单曲线，试试让观众自己找出答案。

- **远景定调。** 一屏密密麻麻的订单退去，大片留白里只剩一行大字「哪天订单最多？」
- **中景认路。** 用 `insert_visual` 放入真实报表，让 `float_3d_in` 带着轻微倾角把整张界面托起来。也可用小角度 `rotate_y` 配 `perspective` 表现纵深。点击前让卡片正对观众，留一拍认清「按日」在哪儿。
- **特写给答案。** 用 `set_camera` 推近按钮，点击后沿曲线摇到峰值。周围信息太密时，在底图和对齐的清晰副本之间用 `insert_adjustment` 轻微虚化、压暗背景，给副本加 `set_mask`，只露出峰值和对应的日期、订单数。等观众读完，再拉回全貌或转到品牌落版。

推近、摇移、停留和拉回可以写在同一组 `shots` 里。比如按钮中心在画布的 `[0.64, 0.42]`，可在点击前 0.6 秒（36 帧）起推，起点用 `easing="spring_smooth"`，点下时到达 `zoom=1.8`、`focus_xy=[0.64, 0.42]`。摇到峰值后，在读数起止两拍保持相同的焦点与倍率。拉回时一并还原 `zoom=1` 和 `focus_xy=[0.5, 0.5]`。按实录和气口调整，单个静止特写就能说清时，镜头可以不动。

**让标注跟着证据走。** 高亮框、价格或状态角标、手绘圈和箭头独立落层，用 `parent_clip_id` 绑定主卡片，随它一起移动、缩放和倾转。

动态指标卡、进度条或仪表盘可用 `insert_program(kind="html"|"svg", layout=...)` 放在可点选的局部盒子里，配 `parent_clip_id` 跟随主卡片，内部用 CSS Flexbox、`%`、`em` 和柔和阴影排版。画布 `box` 和 `layout` 用像素（`120` 或 `"120px"`）或显式百分比（`"40%"`），仅素材 `crop` 用 `[0..1]` 比例，严禁把整片真图和大字打包成一个全屏程序。

只有整页截图可用时，沿单个组件边界裁准，绝不把相邻卡片的残边裁进画框。需要指引时，用 `insert_program` 叠一层极轻的透明 `ProgramObject`。用 `d3` 沿原图定位，用 `motion` 按 `ctx.localTime` 采样，让扫线沿曲线走到峰值，或在点击处泛起一圈波纹。保留原始曲线和读数，绝不重画整张假 UI。

**用主次画中画与遮罩拉出空间层次。** 「单视觉重心」不是每帧只能放一张全屏图——当现实情绪与产品动作互为因果时，可让真实场景退作氛围底景（按需加轻微景深虚化），在一侧浮出带 `device_frame` 或柔和阴影的实时界面**画中画（PiP）**，或在全局界面之上叠一块局部细节放大画中画，一帧演完「发生什么 → 产品怎么接住」。需要揭幕、对比或聚光时，优先用 `set_mask`（如 `linear_wipe` / `diagonal_wipe` / `iris_circle` 配 `wipe_in_seconds` 一键生成平滑遮罩揭幕，或 `matte` 字形透画）替代平庸的纯透明度淡入。

**沿视线与动势换幕。** 同底色段用干脆硬切与局部推拉接力；大幕或明暗章节切换按片子气质自由编排衔接——可用 `animate_object(mode="upsert")` 叠加错峰离场、用镜头或元素空间延续自然长出下一幕，或用 `set_transition`（支持跨视觉轨切点相接，如实拍/氛围层直切程序舞台或产品幕）做短 `crossfade` / `luma_fade` / `film_flash` 柔切。绝不让主体提前退光留下空纯色底板做全屏特效。

多张卡片依次入场或成组离场时，把 `clip_ids` 按阅读顺序交给 `animate_object`，用 `stagger_seconds` 错峰。手写关键帧用 `spring_snappy` 利落停住或 `spring_smooth` 平稳收势，高速位移时适量加 `velocity_blur`。

**让声音落在动作上。** 焦点落位时，可用 `insert_sfx` 把一声触碰对准点击，或让一声轻呼的峰值对准停镜，增益从 `-16 ~ -20 dB` 试起。实录里已有清楚的反馈声就保留原声。

**守住 1px 界面锐度。** 按画面明暗和底纹选字幕。白底用 `clean`，自动呈现零阴影深墨字。明暗交错时可用 `glass` 毛玻璃胶囊，避开按钮和读数。极简白底、SaaS 界面与高密度数据表严禁调用 `set_post_process`。
