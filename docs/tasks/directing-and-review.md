# Composer 制片迭代 · 现状与后续任务（F / G / H）

> **交接入口**　产品理念见 [打开 AI 之前 · 十项制片原则](../DIRECTING.md)，端到端流程图与协议见 [Chat 架构](../CHAT_ARCHITECTURE.md) 与 [Agent 架构](../AGENT_ARCHITECTURE.md)，不可变工程与审片合同见 [Video Project](../VIDEO_PROJECT.md)。

## 1. 当前已完成基线（2026-12-15）

经过「打开 AI 之前」首轮建设与架构减法收口，0→1 首片自动交付、续改直通、统一 Markdown 内联媒介协议、原生 TextObject 渲染与线性回溯均已贯通：

| 工作包 | 状态 | 实际交付摘要 |
|---|---|---|
| **A · 逐来源取证** | ✅ 已完成 | `project_evidence.assets[]` 按 `asset_id` 独立送达原文与指纹；`prepare_video_materials` 支持 `material_reads` 展开原文/词轴/PDF 页图（兼容 `extracted_text`）；明确 `get_web_page`（读取网页文案）与 `prepare_video_materials`（截取官网画面）分工。 |
| **B · 导演提案与编导稿** | ✅ 已完成 | 左侧极简导读（自然内联稿件链接与风格帧，不把完整方案吐进正文），右侧升级为分行定调 `>` + 横向 `ScriptFlow` 结构总览 + 逐幕拍点级时间窗拆解；全面放开标准 GFM Markdown；`_tool_service.j2` 精简为四句自然原则。 |
| **C · 确认、默认交付与续改** | ✅ 已完成 | 普通新片整稿获批默认进入 `delivery`（制作→预览→审片→自动 `export_video`），明确要草稿/脚本时按范围停下；同批冻结账本与写轨；已有成片续改（`status="edit"`）隐藏 `record_creative_decision` 且禁止自撤权限，直接局部改轨、预览、导出。 |
| **D · 代表性风格帧与媒介内联** | ✅ 已完成 | 开工前按需 `render_style_frame` 出单张 PNG 风格帧（120 字单行图注，制作后自动隐藏）；取消 `/visible` 阻塞与首刀强制读帧门禁；建立统一 Markdown 内联媒介与自然链接协议（`![...](#workbench:frame|output/<id>)`、`[...](#workbench:version/<vid>?t=秒)`），前端原位渲染并自动去重。 |
| **E · 自主审片与收敛** | ✅ 已完成 | 独立 `review_video` 继承当前会话正常思考深度，仅证据确凿的 `correctness` 硬缺陷判 `blocked`，演出微差降为 `upgrade`（首审含一轮可落地的 Staging 减法雷达）；二审硬伤清零强制收敛，二审后定点修硬伤并预览最新版即可直接 `export_video`。 |
| **文字渲染、工作台与回溯** | ✅ 已完成 | `TextObject` 归一单复数描边/阴影（纯文字零包裹直走原生 HTML+CSS，有描边/阴影时 CSS grid 同格分层防啃字）；取消旁白默认 `karaoke_focus` 硬编码、恢复 Agentic 自主选样式，双语显式 `karaoke_focus` 按行并行同步；右侧升级 **Workbench Home** 分类首页与编导稿 Tab 原地去重；左侧 Sidebar 冷静单色分组（`Running`/`Idle` + `Show N More`，去「查看全部项目」）；支持「**回溯到此节点（Rewind）**」`affectUI` 确认弹窗与线性无损回退；页面 Meta 标题清理破折号。 |

---

## 2. 待实施工作包（下一阶段「临门一脚」）

以下两项直接兑现「在看到问题的地方直接给意见、只复看改动处」的核心续改体验，沿用现有 `#workbench:output/<output_id>`、不可变版本与 Chat 入口，**严禁新增平行状态机或独立编辑器**：

### F · 成片上连续记多条意见，一次提交
- **入口**：`OutputArtifactView`、`MediaRegionSelectionOverlay`、`lib/mediaRegionSelection.ts`、`ThreadScreen.tsx`。
- **核心能力**：
  1. 播放器支持边看边暂停，随时记下多条带固定 `output_id`/版本、时点或时间窗、可选归一化画面框选及短评的批注草稿（词级定位在有实测词轴时提供）；
  2. 批注列表支持回跳定位、编辑、删除与刷新暂存（按账号/项目/版本隔离）；
  3. 点击「一起修改」将多条批注与 Composer 总要求合并进**同一次用户消息**，服务端逐条核验权限、版本、时间与选区边界，受理前不清空草稿。

### G · 修改处连播与前后版本对比
- **入口**：现有原生编辑工具与统一写口、局部 `preview(ranges=[...])`、`compare_video_frames`、`OutputArtifactView`。
- **核心能力**：
  1. 导演合并处理多条意见的依赖与冲突，一次批量落轨并按实际受影响窗口生成复核区间；
  2. 侧栏逐条标明「已改 / 待确认 / 暂未改」与可回跳时点；
  3. 提供「**连续播放修改处**」「对比上一版」「完整播放」，未复核的音轨不宣称已保留。

---

## 3. H · 真实体验验收与盲评原则

- 遵循 [TESTING.md](../TESTING.md) 与 [JOURNEYS.md](../JOURNEYS.md)：确定性回归（`make test-fast` / `make test-chat` / `make test-web`）与真实模型实片体验分开记录。
- 实片衡量聚焦四个创作者视角指标：**首次看见有价值画面（风格帧/可播画面）的体验**、**过稿参与度**、**陌生观众复述的核心价值与情绪节奏**、**续改命中率与未要求部分零误伤**。
