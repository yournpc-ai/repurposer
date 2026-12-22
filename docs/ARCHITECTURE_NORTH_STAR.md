# 产品架构与可靠性方向

Rookie 让用户通过自然语言与 AI 剪辑师合作，定位为 **AI 原生 AE & FCP**，并以**「同一简报下，用户裸用前沿模型不应做出比 Rookie 更好的成片」**作为衡量全部 Object、Clip 与工具设计的终极标尺。产品架构遵循四条核心哲学：**四原语正交 × 现代 Chromium 表达力**（外层坚持 AE/FCP 级 `Composition` + 四总线 FFmpeg 混音守住专业合成、摄像机、蒙版、抠像、调色与声音下限；内部以像素 `Visual`、统一全能 HTML/CSS/SVG/Three.js 舞台 `Program`、四总线 `Audio` 与全片唯一结构化词轴字幕层 `SubtitleTrack` 构成四原语，彻底退役 `ShapeObject` 与逐条独立 `TextObject` Clip 及画布点选包袱，并经 `ctx.subtitles` 让极端创意字幕可直读真实词轴）、**彻底 Agentic 与做减法**（导演自主取证、按需批量读取、选样式、拍板编排、真视频审片精修，用低摩擦正交原语替代 Prompt 禁令，拒绝僵化流水线与冗余门禁）、**激发而非限制**（立高品位标尺、命名平庸敌人、以原生 Chromium CSS/WebGL 与物理动效释放创造力，不把审美写死为固定套路或强加空底板花哨特效）、**打开 AI 之前**（新片经 `submit_proposal` 共同过稿与 5 关键时刻并发风格帧对齐方向，获批后默认 60fps 自动交付 MP4，续改直通且支持线性无损回溯）。Project 提供素材和会话上下文，Composition 保存作品，CompositionVersion 固定每次编辑结果。后续剪辑扩展与已验收能力分别登记在[2027 架构与字幕层重构合同](tasks/subtitle-track-and-2027-editing-arch.md)、[产品合同](tasks/new-agent.md)与[制片迭代](tasks/directing-and-review.md)。

Agent 自主选择下一项工具，服务端检查参数、权限、版本和授权。工具返回可复核的来源、版本、预览或成片。重型计算交给各业务 Worker。可见结果、费用结算与失败恢复都指回实际操作的持久身份。详见[执行架构](AGENT_ARCHITECTURE.md)及[恢复与费用验收](tasks/agent-editor-evidence/iteration-6/6d.md)。

Renderer 消费版本编译出的 video-spec。媒体复用依赖固定来源与摘要。发布到外部账号另有 Publication 及渠道权限。支付、分发、许可证、隐私部署与后续产品计划见[进度与开放事项](PROGRESS.md)。视频结构的专业目标见[作品领域合同](VIDEO_PROJECT.md)。
