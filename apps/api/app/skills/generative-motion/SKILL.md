---
name: generative-motion
description: Direct seekable procedural scenes using absolute-frame curves, seeded particles and independent editable overlays.
license: Proprietary
metadata:
  version: "1.0.0"
  author: repurposer
  tags: [generative-motion, svg, procedural-scenes]
---

先描述观众跟随的形状，例如一条路径穿过字腔、散成光点，再落到下一幕同一位置。有参考时用 `probe_reference_video` 找这种空间连续性的证据。一轮问清 1–3 个关键分叉，把运动原点、焦点深度、乐句或词窗写入 `freeze_director_ledger` 的总账本。Style System v2 用 Auto 确立光线和材质，用 Add style 记录指定参考。需要真实底片时通过检索与导入固定已核实许可的 CC0 B-roll。

**每一帧都能重找。** 在宿主提供的受控代码场景内，以绝对帧与封闭参数绘制 Canvas、WebGL 或 SVG。用 `create_video.shots[].visual_component` 或 `insert_visual_component` 创作独立一幕，传入当前入口支持的代码与 props。以同一帧直接跳到和顺播到的画面一致为准。用 `subpathMorph` 保持路径轮廓与孔洞，沿固定轴做 3D 相机穿越，落点衔接下一镜的 Match-Cut 原点。要散成螺旋散景时，以固定种子、粒子序号、深度和当前帧计算投影与离焦半径。局部遮挡按形体选用蒙版。用 `iris_circle` 包围焦点，`diagonal_wipe` 接斜向运动，`stepped_blinds` 逐带错拍，`inset_pill` 收拢视口，`svg_path_mask` 贴合轮廓。

**给图形和声音各留一条轨。** Zero-Voice Hook 让轮廓变化本身交代主题，字幕与标题保留在原生文字轨，可单独修改。改图形参数用 `update_visual_component(props_patch=...)`。旁白进来时按 Word Ruler 定揭示点，J/L-Cut 保留跨幕连读。voice、music、sfx、foley 分总线，过镜声峰贴住穿越的一帧，实录拟音只在有实物参照时进入。

用 `preview_range` 跨过形变起止和穿越落点，再用 `compare_video_frames`（cmp）比已交付版本相同时刻的孔洞、轮廓和落点。看片后给一个具体分叉，例如「光点收成圆环的瞬间已经对上下一幕。回『圆环留半拍』我就拉长定格。」
