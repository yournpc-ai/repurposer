# 用户已有个人 Agent 时，如何选择视频工具

2026-12-13 核对各产品公开文档与 Rookie 仓库。以下是工作流比较，尚未进行同素材实测。免费本地渲染指工具不另收本地渲染费，用户仍承担设备、个人 Agent 和自选服务费用。

## 先问用户已经能完成什么

| 用户的现有做法 | 已有能力与费用边界 | Rookie 必须证明的额外价值 |
|---|---|---|
| [HyperFrames](https://github.com/heygen-com/hyperframes) 配合 Codex | 开源、本地渲染、Studio 和自带 Agent。[CLI](https://hyperframes.heygen.com/developers/cli) 可操作时间线、预查修改差异。另有[托管 MCP](https://hyperframes.heygen.com/guides/mcp)，官方区分其与本地工程的访问范围。 | 从 Agent 发起后，能否直接在云端接着审片、续改和交付，减少工程交接时间？ |
| [Editroom](https://github.com/robbietilton/Editroom) 的 Mac 工程 | 免费开源，支持素材转写与搜索、多轨剪辑和混音。Claude、ChatGPT 可经 MCP 直接编辑打开的时间线，可使用个人方案。 | 同一条实拍短片，Rookie 的选段与混音能否减少手工调整？换入口后是否仍能找到准确版本？ |
| [OpenFilm](https://openfilm.dev/) 的本地工程 | Agent 写网页工程，用户在 Studio 精修。制作、编辑和本地渲染免费。生成媒体可用自己的供应商密钥或购买平台积分。 | 自带模型和可视化编辑已是可选项。用户是否愿意为 Rookie 代剪及后续多轮修改付费？ |
| [Oil Studio](https://studio.oiloil.org/en/docs/ai-agent-cli/) 的录屏工作流 | 一次性授权，本地 CLI 与 Skill 支持自动录制、语义剪除重录片段、校字幕和导出。[官方指南](https://studio.oiloil.org/en/docs/) 还提供画面检查、接缝试听与修改提案。个人 Agent 费用另计。 | 纯录屏先评估本地方案。录屏需要与口播、实拍、配乐混剪时，Rookie 能否少让用户返工？ |

Editroom 指 robbietilton 的 macOS 开源项目。各家能力按具体工作流比较，不把某一入口的限制推及整个产品，也不将文档未提及的能力视为缺失。

## 哪些理由足以支持付费

- **已经剪完，只需导出。** 留在本地。HTML 渲染、CLI、MCP、模板和 Agent Skills 本身都不足以解释为什么要再买积分。
- **还要决定用哪一条、何时切、声音怎么接。** 用原始素材和成片展示剪辑选择。对方也能混剪，判断依据是成片盲评与人手修正时间。
- **需要交付第二版。** 从用户自己的 Agent 进入，打开 Studio 的同一工程，修改指定片段，回看新旧版本并核对实际费用。价值取决于省下的协调、重做和审片工作。

## Rookie 当前能承诺到哪里

| 能力 | 仓库依据与边界 |
|---|---|
| 接入与接手 | [Remote MCP](../../apps/api/app/platform/api_keys.py) 可创建项目、登记上传、委托剪辑、查询成片与余额，返回 Studio 链接。剪辑请求进入 Rookie Chat。尚无对外逐对象编辑工具、个人模型直驱模式或产品 CLI。 |
| 精修与交付 | [统一写入](../../apps/api/app/editing/store.py) 校验版本、来源与重复请求。[导出任务](../../apps/api/app/pipeline/export_jobs.py) 核对预览版本，满足同版本、同规格和文件校验条件时复用已有交付。版本保存不能保证每次创意修改都符合预期。 |
| 质量判断 | [审片](../../apps/api/app/tools/video/review.py) 包含画面采样与声音检测。特定技术检查与整部影片的主观评价分开报告。当前跨素材成功率和连续修订边界见[验收进度](../PROGRESS.md)。 |
| 谁承担推理费 | [会话计量](../../apps/api/app/metering.py) 与[积分结算](../BILLING.md) 独立于用户的外部 Agent。讨论方案、媒体制作与导出需分开核对。尚无实测依据宣称某个工具整体更便宜。 |

执行[对照旅程](../JOURNEYS.md#同素材续改对照)后再更新[产品要求](../PRD.md)和[官网说法](../LANDING.md)。记录工具版本、入口、日期与回执。某项无差异时，保留为基础能力，撤下相应比较优势。
