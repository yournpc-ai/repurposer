---
name: paper-collage-explainer
description: Explain concepts on warm paper with hand-drawn diagrams, layered visual motion, and bilingual handwritten annotations.
license: Proprietary
metadata:
  version: "1.0.0"
  prompt_placeholder:
    en: "Explain this concept as a warm paper hand-drawn animated diagram."
    zh: "用暖纸手绘动态图解讲清楚这个原理。"
---

科普图解的说服力来自画面与讲解的因果同步。优先在同一舞台上让图形、光线、轨迹、标注随旁白自然生长与演变，让观众亲眼看到原理的动态过程。

可用暖纸底面、手写体双语标注、原生文字与动态 SceneProgram（充分利用 `rough`、`d3`、`motionMath`、`Canvas2D`/`SVG`）；若有实拍或资料照片再用图像层叠放，通过 `set_layer_order` 控制层级，并可按需搭配零辉光暖纸介质后处理（`set_post_process(preset_id="tactile_paper")` 或 `surface_texture="warm_paper"`）让图形、手写标与图片融于同一张纸面，全片预览核对阅读节奏。
