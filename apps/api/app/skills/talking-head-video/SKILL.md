---
name: talking-head-video
description: Edit real speech by ASR word timing, breath and gaze, preserving meaning under evidence cutaways.
license: Proprietary
metadata:
  version: "2.0.0"
  author: repurposer
  tags: [talking-head, asr, captions, dialogue]
---

从真实口播视频或已保存的口播作品开始。用 `inspect_source_frames` 检查眼线、面部和字幕安全区，有参考片时用 `probe_reference_video` 确认它怎样从人脸切到证据。让用户在一轮内拍板 1–3 个真正影响表达的取舍，如是否保留犹豫或哪段原话最重要。用 `freeze_director_ledger` 记下必须完整保留的句子、盖切点的素材和声音重心。Style System v2 的 Auto 沿用人物光线，Add style 记录字体、肤色参考或对比度。

**按词意和呼吸动刀。** 调 `inspect_clip(include_word_timings=true)` 读真实 ASR 的 Word Ruler，回听否定词、数字、句尾和下一句吸气。删重说时保留语义及合理气口。可用讲者手中物件作 Zero-Voice Hook，再让原声以 J-Cut 先入，把原句连续铺过资料镜头，以 L-Cut 回到脸。镜头盖在声轨上，字幕仍在独立原生文字轨。缺片时用 `search_stock_media` 寻找 CC0 B-roll，通过 `import_stock_media` 核实许可并固定素材，资料画面与讲者亲历要交代清楚。

**每次切出都给观众看证据。** 说到图上数值时按实际词出示局部，整数像素定位小窗，必要时以 `inset_pill` 留出字幕和眼睛。例证结束在呼吸或目光回落处切回。按 voice、music、sfx、foley 四总线混音，voice 保住轻辅音，music 在讲话时让位，原声空间用 foley 衔接跳切处，sfx 落在明确的视觉动作上。

用 `preview_range` 从前半句跨切点回听，再用 `compare_video_frames`（cmp）对已交付版本检查同一处嘴型、字幕与证据位置。收口请用户判断一个真实剪点，例如「这句『我当时很犹豫』保留了吸气。回『留这口气』或『这一句剪紧些』就行。」
