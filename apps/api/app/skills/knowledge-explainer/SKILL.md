---
name: knowledge-explainer
description: Explain one causal relationship at a time with aligned speech, diagrams and licensed source evidence.
license: Proprietary
metadata:
  version: "1.0.0"
  author: repurposer
  tags: [knowledge-explainer, narration-alignment, diagrams]
---

先明确观众看完应当理解的一个因果关系。整理定稿、数据出处和可核实的画面。示意图标清示意，CC0 资料图通过 `search_stock_media` 检索、`import_stock_media` 固定，保留许可、署名及出处。用 `probe_reference_video` 判断参考片在哪一拍从问题切到证据。有创作分叉才集中问一轮 1–3 个拍板点，用 `freeze_director_ledger` 冻结论点、例证、读图停留和视觉锚点。Style System v2 的 Auto 建立层级，Add style 记录图表配色、字族和参考图。

**让一句话走过两张图。** 用一个结果画面作为 Zero-Voice Hook，让人先观察发生了什么（Show-Don't-Tell）。随后独立铺完整口播，按已对齐录音的 Word Ruler（`inspect_clip(include_word_timings=true)`）给“因为”“所以”和实词定位。第一张图留足看清变量的时间，声音用 J-Cut 先引出第二张图，再切真实证据。没有可靠词尺时保留完整语句，先看片、听声，再定切点。词时间、统计单位和引语均须有据可查。

**把因果画出来。** 固定输入和输出的空间原点，让箭头用 SVG 描边逐段走完。对照前后状态可让同一个形体通过 `subpathMorph` 连续变化。解释标签和字幕各在可编辑文字轨，受控代码场景只画必要的关系。四总线以 voice 为主，music 在长解释处下沉，sfx 标记变量生效，foley 在资料实拍中保留现场感。

用 `preview_range` 跨证据切点听全句，用 `compare_video_frames`（cmp）对已交付版本抽同帧核对箭头方向、单位和阅读空间。收口指出真实难点，例如「曲线拐点已经跟上『温度升高』。回『让图多停一秒』或『按这个速度导出』。」
