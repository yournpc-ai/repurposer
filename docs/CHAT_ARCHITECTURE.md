# Agent Editor 的 Chat 执行契约

每次新消息仅从 request.skill 解析所选方法。回答原 opening 的问题时继续该 opening 的选择。官网宣传片依据当前 URL 的真实正文和画面创作，Agent 按需要调用品牌分析或提问。

用户在同一 Chat 提交素材，持续修改选中的影片。编辑自动保存，正文按动作和结果回答，用户明确询问历史或需消解作品歧义时再说明版本。POST /chat 校验所有者，保存用户消息并以该消息作为 opening。后续工具、授权、Stop 和异步续行都能指回这个身份。素材与作品使用项目权限，跨项目提及不授予读取或写入权限。

## 模型如何接手作品

chat/plan_turn.py 组装当前消息、项目素材、已知 Brief 及其来源、最近消息、待回答问题和费用偏好。chat/editor.py 和 chat/turn_tools.py 声明的原生工具经 agents/tool_loop.py 发给 Provider。模型通过 list_project_media、inspect_timeline 等实际读取定位作品；编辑从所选版本和 digest 经 apply_composition_edits 写入新版本。preview_range 返回该版本在指定窗口内的真实观察。模型自选的细节保持建议身份，只有用户说出的约束可作为用户要求。实际请求样本见[模型请求与作品旅程](tasks/agent-editor-evidence/iteration-6/6d-native-journey.json)。

## 媒体、授权和交付

检查旁白时，`inspect_clip` 返回原文、声音、源快照、时间窗及已绑定的对齐标识。已有待配音对象用 `bind_clip_source` 绑定录音，独立声音用 `insert_audio` 放置。Agent 可在检查和预览后以 `remove_clip(clip_id)` 移除单个重复片段。它复用既有 RemoveClip 和写入事务，校验所属项目、基础版本及摘要，同一原生调用可重放。需要一并删除关联片段或派生字幕时，单项删除会被拒绝。其他片段保留原位置。

chat/editor_media.py 在生成前校验 opening、项目、原生 call ID、参数指纹和报价。需要授权时持久化带 approve/decline 选项的问题。服务端在回答原问题时使用原参数和上限。报价问题、授权接受、供应商实际返回以及钱包结算分别有自己的事实。同一消息附带的局部预览显示在授权问题上方，回答问题或刷新历史后仍可播放对应版本。

MediaJob 固定旁白、音乐或图片，成功回执包含所属项目、快照、摘要、时长或尺寸、计费与可用状态。插入时间线产生新的 CompositionVersion。ExportJob 固定确切版本与渲染规格；成功的 Output 可以审阅。review_video 读取真实 MP4，deliver_video 核对审片摘要、版本及字节后写入持久交付消息。后续修改保存新版本，之前的卡继续指向当时的 Output。 导出授权续行按 opening 的提交标记和不可变版本恢复已执行的编辑。续行的工具投影在审阅前后都限定于已授权文件的审阅、交付和答复。若审阅发现尚存缺陷，在回执中说明；新的修订由后续用户请求发起。用户点选历史 Output 时可审阅并交付原文件，交付校验该 Output 的版本和 SHA-256。

## 消息、Stop 与恢复

自然正文和 `answer` 均可结束编辑。保存回执足以支持“图片已左移”；尚未看片时可以直接交代修改。能在 Chat 打开预览、模型实际收到样帧或声音、用户点击播放，是不同事实。正文只陈述实际发生的事，明确要求播放的窗口须真实提供。

**手动 Stop 与系统提前终止严格分流**：
- **手动 Stop（0ms 刹车，零 LLM 调用）**：客户端按原 opening 发送 `POST /turns/{turn_id}/stop`（提交可见前沿）；前端 0ms 即时冻结所有 `in_progress` 步骤为静态 `stopped` 图标（并挂回用户行防止卡片消失）、封口工作折叠并显示固定文案「本轮对话已终止」（英文 `"This turn has been stopped."`，`displayRole: "turn_stopped"`，不展示操作按钮）。服务端原子提交 `turn_state = "cancelled"`、写入固定 `turn_stopped` 行并取消后台任务（空可见前沿仍撤回 opening）。
- **系统提前终止（`no_progress` / `exhausted` / 拒绝收尾 / 崩溃恢复）**：冻结遗留 `in_progress` 步骤为 `stopped`，走 `compose_graceful_partial_reply`（`thinking=False`，12s 超时兜底）由 LLM 以剪辑师口吻自然交代最新已保存草稿与下一步，已彻底移除旧版逐版拼接流水账代码（`partial_edit_text`）。

- SSE 提供 `turn.started`、`decision.committed`、`assistant.row.append`、`assistant.row.update` 和回合完成或失败通知。消息顺序使用会话内 `seq`。原生 Tool Group 以 `group_id` 与 `call_index` 排序，`call_id` 标识各成员，各自保留结果。
- `ask_user` 回答续行（`routes.py` + `service.py`）与导出回执（`editor_media.py`）均继承同一 `run_id`，确保回答后在原折叠内无缝续接工具循环且导出中途不分裂重复折叠；工作时长自动扣除用户等待耗时。
- 刷新读取原会话消息、原问题和作品引用，同一执行消息可由 Job 更新。Worker 与请求端恢复共用 opening 的数据库锁和持久回执。每个已结束用户大轮（`turnId`）仅在最后一条可见助手正文展示 `MessageActionBar`。
- 分镜展示 ACK 验证消息、确切版本和 digest。授权在其对应的原生调用上处理。组件按原消息的 blocks、output_refs 及 reviewed_version 回放。用户下载的文件来自所选 Output 的授权播放接口。

Chat 前端的文件归属、字段、排序与恢复见 [UI 交接](tasks/agent-editor-evidence/iteration-6/ui-handoff.md)。作品编辑、音频、字幕和专业剪辑扩展见 [Video Project](VIDEO_PROJECT.md)。
