# BILLING — 积分与计费架构

> Status: 当前规范（2026-12-22）。积分、钱包、hold/capture/release 与按实测 LLM token（MiniMax + `b.ai`）及多模态媒体成本换算积分扣费均为当前能力；Stripe 一次性积分充值首批已落码、真实验收未运行，支付架构归 `PAYMENTS.md`，订阅经济仍按 `PROGRESS.md` 挂起。
> 本文是积分 / 钱包 / 计费架构的**唯一事实源**：概念、表、扣费时序、比例参数、负余额语义、API 与边界。参数的当前生效值以 `app/platform/configs.py` 注册表为准（本文只写默认）。

## 1. 概念层（三个词，两层货币）

```
        provider cost (USD)                user price (credits)
  ┌─────────────────────────┐   单一换算点   ┌──────────────────────────┐
  │ PRICING × 量 = $         │ ──────────► │ credit = 用户面唯一货币     │
  │ 对账 / 采购 / 偏差回归用   │ ×消耗比例    │ wallet = 余额 + 够不够花    │
  │ 永不直接上 UI            │             │ ledger = 余额变动唯一事实源  │
  └─────────────────────────┘             └──────────────────────────┘
                                                        ▲
                                  payment adapter（PAYMENTS）──┘ 只是一种 purchase 写入者
                                  （钱→积分换算发生在适配器边界，台账不认识"钱"）
```

- **credit（积分）**：用户面唯一计价单位。估价、扣费、余额、授权报价全部同一单位。en `credits` / zh `积分`。
- **wallet（钱包）**：`wallets` 一行 = 一个用户的当前余额 + 判定接口。注册首登 lazy 开户。
- **ledger（台账）**：`credit_transactions` 表，**append-only**，一切余额变动的事实源；`wallets.balance` 只是台账的物化缓存。

内部成本层（USD、`minimax.PRICING`）原样保留——报价 fold 与计量账簿继续读它（AGENT_ARCHITECTURE §8 不变）；**USD 永不直接上 UI**，用户只见积分。

## 2. 数据模型（三表，Owner = 平台层）

```python
class Wallet(Base):                       # wallets
    user_id        = PK(FK users.id)
    balance        = Column(BigInteger)   # 当前积分余额（台账物化缓存；允许为负，见 §5）
    version        = Column(Integer)      # 乐观锁，并发扣费防撞
    updated_at

class CreditTransaction(Base):            # credit_transactions — append-only
    id              = PK(uuid)
    user_id         = Column(FK users.id, index=True)
    kind            = Column(String)      # grant | purchase | hold | capture | release | refund | adjust
    amount          = Column(BigInteger)  # 有符号积分（hold/capture 为负）
    balance_after   = Column(BigInteger)  # 写后余额（台账自校验链）
    ref             = Column(JSONB)       # {"export_id":…} / {"media_job_id":…} / {"source":"signup"} / {"payment_event":…}
    idempotency_key = Column(String, unique=True)   # 重试 / 重启 / webhook 重放天然去重
    note            = Column(String)      # 人话注记
    created_at

class Config(Base):                       # configs — 公共运营参数表（§4）
    key         = Column(String, primary_key=True)   # 点号命名空间："credits.per_cost_usd"
    value       = Column(JSONB)
    description = Column(String)
    updated_at
```

设计要点：

- **不往 `users` 加列**——钱包是独立聚合根，首登 lazy 开户 + 开户 grant。
- **幂等键是一等列**：worker 重启、Job 重放、支付 webhook 重放，全靠 `idempotency_key` 唯一约束去重，不写防御代码。
- **`balance_after` 链**：台账任意行可独立校验，对账 SQL 一条查出漂移。
- kind 的 `purchase` 座位在支付实施前留空——支付只新增枚举值和适配器，台账结构零改动。

## 3. 授权、预占与结算

**正式文件**　制作、讨论、看预览和批准整稿均不能单独触发正式文件报价。报价前、迟到的费用回复及入队时回查同作品原始用户请求和可执行范围，拒绝时不产生预占或任务。自动扣费和零费用同样受文件范围约束。有权导出后仍执行版本、预览与质量校验。质量拦截释放预占，修复后付费重导单独确认。

**创意许可与计费**　创意确认只覆盖当前作品与对应稿件。费用卡只授权该次操作及报价，不能据此扩大创作范围。普通新片过稿前可读素材、查库、试听已有声音和做非破坏性试排。独立素材委托按原有操作边界执行。Chat 的 `design_voice` 经创意门禁后直接走音色供应商路径，`voice_design_requests` 记录提交意图以防重试，不能据此认定供应商成功或用户扣费。它不走 `generate_voice` 的媒体 Job 流程。排查时分别看模型请求、服务端放行、报价、建单、供应商回执和钱包流水，另核会话计量。工作手记不能承诺自动付款。

[创作确认](CHAT_ARCHITECTURE.md#4-页面与交互)只决定作品和可执行阶段。付费确认只回答该笔报价，不写入整稿批准。Chat 在制作工具分派前核对创作范围，迟到的费用回复还要核对原 opening 是否已被同作品新请求取代。Stop 和恢复保留原生调用与参数指纹，同一请求不新增预占。

旁白请求把新合成需要的字符上限随报价固定在回执上，积分按原费率换算。短句的积分舍入到零仍可按已授权字数执行。复用录音时额度为零，缓存丢失不得自动重新合成。旧零积分回执没有合成额度时只允许复用。

MediaJob 与 ExportJob 先取得有上限的报价。批准绑定原 opening、原生调用、参数与报价。钱包检查余额，任务与该 Job 的预占在同一事务写入。Worker 成功时，释放原预占并在同一事务按已授权金额上限 capture 实际费用；零费用无需写空台账行。已安全取消或失败的任务 capture 为零。供应商结果未知时保留预占、核对身份与回执。运维通过 `apps/api/scripts/reconcile_credits.py` 核对钱包、Job 和台账。

## 4. 统一毛利倍率（env）+ 公共 config 表

**单一毛利倍率环境变量**：

```python
# 环境变量（app/config.py Settings.credits_cost_multiplier）
CREDITS_COST_MULTIPLIER = 1.5  # 全局统一小数倍率（0.0 = 关闭扣费仅计量）
# 固定面值 100 积分 / $1（与 Stripe 充值 $1 = 100 积分一致）
# 对话 Token / 媒体生成 / 配音 / 配乐 / 导出统一换算:
#   credits = round(cost_usd × CREDITS_COST_MULTIPLIER × 100)
```

- 报价 fold、媒体/导出实扣与会话 Token 扣费共用同一个 `CREDITS_COST_MULTIPLIER`（默认 `1.5` = 1.5× 加价 / 33.3% 标称毛利）；改这一个小数倍率即可全站联动，且不重写历史账单。
- **消耗倍率与积分包活动解耦**（未来仍可在积分包做阶梯加赠）。
- 已写入的钱包台账和已授权上限按原数值核对。调参后，新操作读取当期倍率。

**公共 config 表（configs）**——其余运营参数的统一家，三条防腐纪律：

1. **代码注册表是唯一事实源**：`CONFIG_REGISTRY = {key: (default, type, desc)}`——key 集合 / 默认值 / 类型 / desc 全在代码，表只是覆盖值的载体；启动 reconcile 补插缺失 key（`seed_default_music` 同款机制）。
2. **读取只有一个漏斗**：`get_config(key)` 类型化取值（进程内缓存 + 写失效）；其他模块永不直接查表；未知 key 直接报错。
3. **两分界**：**运营参数 → config 表**；**环境与费率参数 → env `config.py`**。

住户：`wallet.signup_grant` / `billing.always_confirm_above`（确认守卫线；ops 参数，永不是用户设置）/ `chat.context_budget_tokens`（装配预算）/ `video.usd_per_second`（video-spec 成片秒费率）：ProduceVideo 报价与实际秒数计量共用 `price_units` 的 `video_seconds` 价目线；Clip 的 `render_seconds` 仍是零价计量单位。

## 5. 余额与并发

`check_hold` 检查可用余额，实际预占进行原子余额检查。同一用户可以有多个独立预占，用户之间分别对账。稳定的 Job 幂等键与唯一约束防止重复记账。

## 6. Stop 和删除

导出成功提交和 Stop 争用同一 ExportJob。如果 Stop 先提交，未确认的外部上传须保留凭据和预占。核清后全额 release，capture 为零，无交付。成功先提交则保留合法 Output 和扣款。项目存在未安全终结的 Job、未决台账或外部发帖时，删除返回 409。

## 6.5 会话层计量、按 token 换算扣费与 context 预算

提案 PNG 使用已有素材与单帧预览，没有图片生成报价或媒体扣费。模型构思、观察和重试按会话计量。`chat_turn_usage` 的 model_calls 是该轮收到 usage 的调用数。与服务端的 `style_frame_started`、`style_frame_ready`、opening.intent.frame_views 及下一轮 frame_feedback 对齐。浏览历史或放大图片不请求模型。中断时分开报告已发请求、已回 usage 和实际账本结算。

**会话层 LLM 调用按实测 token 成本换算积分结算，同时全量入账 `conversation_usage`。** 每次调用按真实模型 token、缓存命中与 `api.minimax.io` USD 价格表逐次累加 `cost_usd`，回合结束时通过 `charge_chat_tokens` 以幂等键 `chat_turn:{turn_id}` 写入 `credit_transactions`（`credits = round(cost_usd × CREDITS_COST_MULTIPLIER × 100)`，默认 `1.5`；将 `CREDITS_COST_MULTIPLIER` 设为 `0.0` 可无缝切回只计量不收费）。

- **`conversation_usage` 表**（owner = 平台层）：每回合一行（user / project / prompt_tokens / completion_tokens / cached_tokens / cost_usd 写入时定型 / model / created_at）。chat 回合入口绑 `bind_conversation_turn()` contextvar，复用 `record_usage` 唯一咽喉（`providers/llm` 边界），tool loop 多轮迭代聚合为一行；写纪律 = 与回合 assistant 消息同一 commit；计量永不打断生成。
- **MiniMax 通道（`api.minimax.io` / `api.minimax.chat`）**：`MiniMax-M4` 普通输入 \$0.80 / 缓存读 \$0.05 / 输出 \$3.10（每百万 token）；`DeepSeek-Flash` 普通输入 \$0.30 / 缓存读 \$0.006 / 输出 \$1.20；`speech-2.8-turbo`（MiniMax 云端默认旁白档，亦用于无参考音频的裸 stock 音色回落）\$60 / 百万字符，`speech-2.8-hd`（显式非中性 `emotion` 表演回落）\$100 / 百万字符；`image-01` \$0.0035/张；`music-3.0`（仅 legacy 兜底）\$0.15/首。
- **自托管 AI 配乐与语音通道（`services/music-gen`、`services/voice-gen` + `POST /api/v1/music/render`、`POST /api/v1/voices/render`）**：
  - `ace-step-1.5`（**默认原创配乐档**，`ACE-Step 1.5` + `HDemucs` 4-stem，≤ 90s）基准成本 \$0.06/首 → `1.5×` 固定 **9 积分/首**；`hdemucs` 分轨（`/api/v1/music/separate` / `arrange_music`）与 `minimal-underscore-v3` 均为 **0 积分**；
  - `qwen3-tts-1.7b`（**默认旁白档**，已配置本地 GPU 或生产回落时启用；`Qwen3-TTS 1.7B x-vector` + `Qwen3-ForcedAligner 0.6B`，≤ 1,500 字）基准成本 \$0.0133/次 → `1.5×` 固定 **2 积分/次**（后台自动换 seed 防乱停顿重抽 0 额外费用）；`/api/v1/voices/clone`（现场录音入库）与 `/api/v1/voices/transcribe`（Composer 语音输入）均为 **0 积分**。本地无 GPU 时自动复用 `ROOKIE_PROD_API_KEY` 经 NDJSON 保活流调生产真实计费接口。
- **`b.ai` 统一多模型通道（`api.b.ai/v1`，由 `app/providers/bai.py` 与 `app/providers/media_registry.py` 托管）**：
  - 对话 LLM（每百万 token，含 1.25× 5m / 2.0× 1h Claude 缓存写入计费）：`deepseek-v4.1-flash`（\$0.15 / \$0.60 / 缓存读 \$0.003）、`claude-sonnet-5.5`（\$2.00 / \$10.00 / 缓存读 \$0.20）、`claude-opus-5.5`（\$4.00 / \$20.00 / 缓存读 \$0.20）、`gpt-5.2`（\$1.75 / \$14.00 / 缓存读 \$0.175）、`gemini-4-neon`（\$3.00 / \$15.00 / 缓存读 \$0.15，支持原生音视频）；
  - Token 计费媒体（通过 `record_media_cost_usd` 实价记入 `fixed_cost` 防重复计费）：`gpt-image-2`（文本入 \$5 / 图入 \$8 / 图出 \$30 每百万 token，预扣区间 \$0.04–\$0.15 + 审图上界，强制 16 倍数分辨率）；`seedance-2.0-mini`（视频输出 \$3.50/1M token 或带视频入 \$2.10/1M，预扣 \$0.04–\$0.12/秒，三步异步轮询严格等待 `status=="completed"` 且 `billing_status=="settled"`）。
- 所有通道成本最终汇入唯一换算口 `credits_for_usd(usd)`（`ROUND_HALF_UP`，倍率 `CREDITS_COST_MULTIPLIER` 默认 `1.5`）；`price_text_tokens()` 自动感知当前绑定的 `current_chat_model()`，确保 `b.ai` 回合内媒体报价与对话结算绝不串表。
- 会话计量按真实调用聚合；空回合无调用时零 usage 行，记录失败不能打断回复。取证级 agent_calls envelope 是独立需求，不由 conversation_usage 冒充。
- **token 数字与 USD 永不上用户 UI**：用户面只展示积分（credit），钱包流水按语义归集，内部 `conversation_usage` 服务于 COGS 可见性、倍率校准与 context 预算观察。
- **context 预算**（纯后端零 UI）：装配超 `chat.context_budget_tokens`（ops 参数）→ 消息历史滑动窗口收编（现有 `history[-n:]` 散座归一预算谓词）；世界状态（图快照 / 资产元数据）不走消息窗，天然幸存。LLM 滚动摘要 = 缓做项（真实溢出率由台账观察后再评）。prefix cache 友好装配顺序不动。

### 6.6 外部 Agent 与付费理由

个人 Agent 在宿主内完成的工作由宿主计量。普通密钥的 [MCP 委托剪辑指令](../apps/api/app/platform/api_keys.py) 调用 Rookie Chat，沿用 §6.5。媒体和导出任务按 §3 单独结算。Rookie API Key 用于访问工程与钱包，不传递用户的模型订阅额度。即使一次导出复用了已有文件，也要区分导出本身的费用和这轮对话费用。

`rookie_send_instruction` 的成功回执在 `billing.chat_credits_charged` 返回本次初始对话已记账的积分，`scope=initial_chat_turn`。按当前用户和本轮扣款的唯一键读取，独立于模型自由文本和其他并发消费。后续恢复、媒体与导出另计。零扣款不能证明零模型调用。要求零积分时，普通密钥也走直连工具，避免委托与自动分析。现有委托接口没有强制预算上限。

`rookie_get_wallet` 仅读取余额和预占。尚未开户时沿用当前开户赠送额度展示，不写入钱包或赠送流水。API Key 的使用时间仍由鉴权层记录。

[MCP 直连](tasks/rookie-for-agents.md#p0-原生工程直连)由工程密钥或账户密钥访问同一套工具。建项、原生时间线读写、直连素材上传与固定、录屏换源、全片和局部预览均不调用 Rookie 模型，不预占或扣除积分。取消按密钥计次的预览限制。仍需计量存储和渲染成本。工程密钥不包含付费委托或正式导出。

直连上传使用 `rookie_create_media_upload` 和 `rookie_register_media`，跳过后台素材理解和自动转写。已有素材的独立任务不会因此取消。普通上传、主动委托和后续使用原生 Chat 仍按各自合同处理。

「只用个人模型额度」的目标覆盖首次建项、素材准备、后台理解、创作、预览、精修和交付。分开查宿主用量、Rookie 模型请求、任务、预占、流水和平台计算成本。截图、带声视频及音频上传通过本地隔离验证，生产签名上传与本地交付待验。需要付费能力时应停下说明费用，由用户另行选择。现行云端导出、媒体生成及主动委托仍按原合同计价。

**公开口径待核对（2026-12-13）**　[现行中英文服务条款 §4](../apps/web/src/routes/terms.tsx) 仍写明讨论与规划免费。代码默认倍率为 1.1，可由运行配置覆盖。上线前核对实际配置和纯讨论回合的用量与钱包流水，统一收费规则、条款与[首页说明](LANDING.md)。不能根据代码默认值推断线上已扣费，也不能以更新官网文案代替确认收费规则。

## 7. API 与展示

Chat 的费用问题使用原消息 ID，approve / decline 由服务端记录。执行消息给出 `media_result.charged_credits` 和 `reserved_credits`。钱包读接口通过 `app/platform/routes.py` 返回余额与语义交易，媒体按 media_job_id、导出按 export_id 归集。支付充值关联原 payment_order_id，积分不能反推支付金额。

## 8. 当前边界与支付分工

| 范围 | 当前状态 |
|---|---|
| 积分底座 | 三表、migration、configs reconcile、开户 grant、hold/capture/release、shortfall、钱包与多个估价读面是当前能力 |
| 支付 | `PAYMENTS.md` 定义 Stripe adapter、公网/本地 webhook、支付订单与 purchase 写门；固定档位本地真实主旅程已验证，自定义金额已落码待真实联调，其余验收见当前支付任务 |
| 订阅 | 订阅生命周期、周期额度与套餐权益仍是 PLANNED；启动时间归 `PROGRESS.md` R1.1 |
| 计费中心扩展 | 当前 Settings/CreditsPill 共用语义交易投影；分桶余额、周期额度、fair-use 配额与 admin configs 写面按后续商业合同实施 |

支付通过既有订单与 webhook 适配器写入 purchase。价格、充值状态与退款规则见 [支付规范](PAYMENTS.md)。

## 9. 执行与核对位置

`app/platform/billing.py` 定义 hold_media、hold_export、settle_media、settle_export 和 settled_job_amounts。原生 Job 各自完成领取、提交与核对。Worker 自动恢复与供应商待核对状态的实际测试见 [6D 记录](tasks/agent-editor-evidence/iteration-6/6d.md)。
