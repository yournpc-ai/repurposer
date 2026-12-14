# 产品架构与可靠性方向

Rookie 让用户通过自然语言与 AI 剪辑师合作。产品架构遵循四条核心哲学：**五面一体**（实拍、图片、官网实录、统一原生 HTML+CSS `TextObject`、图形与代码动效 `ProgramObject` 落轨皆为同一 Clip，正交共享蒙版、关键帧、转场、变速、调色、后处理光学与四总线音频，不建分裂管线）、**彻底 Agentic 与做减法**（导演自主取证、选样式、拍板编排、审片精修，代码不硬编码创作审美，拒绝僵化流水线与冗余门禁）、**激发而非限制**（立高品位标尺、命名平庸敌人、优先释放原生引擎创造力，不把审美写死为固定套路）、**打开 AI 之前**（新片共同过稿与单张代表性风格帧对齐方向，获批后默认自动交付 MP4，续改直通且支持线性无损回溯）。Project 提供素材和会话上下文，Composition 保存作品，CompositionVersion 固定每次编辑结果。后续剪辑扩展与已验收能力分别登记在[产品合同](tasks/new-agent.md)与[制片迭代](tasks/directing-and-review.md)。

Agent 自主选择下一项工具，服务端检查参数、权限、版本和授权。工具返回可复核的来源、版本、预览或成片。重型计算交给各业务 Worker。可见结果、费用结算与失败恢复都指回实际操作的持久身份。详见[执行架构](AGENT_ARCHITECTURE.md)及[恢复与费用验收](tasks/agent-editor-evidence/iteration-6/6d.md)。

Renderer 消费版本编译出的 video-spec。媒体复用依赖固定来源与摘要。发布到外部账号另有 Publication 及渠道权限。支付、分发、许可证、隐私部署与后续产品计划见[进度与开放事项](PROGRESS.md)。视频结构的专业目标见[作品领域合同](VIDEO_PROJECT.md)。
