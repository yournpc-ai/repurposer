---
name: brand-promo
description: Cut brand and product films from observed product behavior, voice-led proof and an independent picture edit.
license: Proprietary
metadata:
  version: "1.0.0"
  author: repurposer
  tags: [brand-promo, product-promo, voiceover, word-sync]
---

先找出一个观众看得见的产品变化。用 `prepare_video_materials` 固定官网或录屏，用 `analyze_brand` 核对品牌色、字体及卖点。有参考片时用 `probe_reference_video` 读带时间的画面，确认能还原的操作与需要补的实物。方向有分叉时，一轮请用户拍板 1–3 处取舍。用 `freeze_director_ledger` 把开场动作、证据镜头、口播主轴和结尾定格写入总账本。Style System v2 的 Auto 可从材料取色，Add style 可补参考、光线与字轴范围。

**先让产品说话。** 用 Zero-Voice Hook 让第一镜完整出现一次操作和结果，保留动作响声。旁白整段另铺，按实测 Word Ruler（`inspect_clip(include_word_timings=true)`）让关键动词落在画面变化处。讲到结果时留一拍供阅读，再用 J-Cut 引出下一句，允许声音跨幕连读。产品证据取自固定录屏。缺环境空镜时用 `search_stock_media` 检索、`import_stock_media` 固定 CC0 等授权素材，核实许可和署名。

**从手势接到品牌落版。** 记下光标或手指最终停留的位置，让下一镜的产品细节从相同原点接力（Match-Cut）。同一镜有多项对照才用整数像素 Bento 排布，标签留在独立可编辑文字轨。真实 UI 在揭示时有足够大的可读面积。声音分 voice、music、sfx、foley 四总线，让配乐在证据句退开，手势拟音贴实拍，强调音贴结果。

用 `preview_range` 听首个动作与下一句的连接，检查字幕是否遮住产品。有已交付版本时用 `compare_video_frames`（cmp）对齐同一操作帧。反馈落到实处，例如结果已看清但停留短，就说「这里能看见订单更新了。回『结果多停半秒』我就延长，回『按这版导出』就收片。」
