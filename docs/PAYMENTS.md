# PAYMENTS — 支付、订单与 Stripe 接入架构

> Status: 当前规范（2026-12-15）。Stripe 一次性积分充值已切为 **USD**（`$1 = 100 积分`，预设 `$10/$20/$50`，自定义 `$1–$1,000`）并放行 `["card", "link", "alipay", "paypal"]`；本地测试配置与 CLI listener 已就绪，公网 live 切换与完整验收欠账归 `tasks/stripe-credit-topup.md`，积分、钱包与扣费语义归 `BILLING.md`，排期归 `PROGRESS.md`。

## 0. 边界与目标形态

支付模块把外部法币收款转换为现有钱包的 `purchase` 台账，不重做积分系统，也不让积分台账认识法币。

首批目标形态固定为：

```text
SettingsDialog 积分 section
  → 后端创建 payment_order + Stripe Checkout Session
  → 用户在 Stripe 托管页面付款
  → Stripe webhook 到达后端
  → 验签、环境与订单校验、订单行锁
  → 同一事务写 purchase 台账 + 更新钱包 + 订单 paid
  → 前端读取真实订单与钱包状态
```

- **Checkout 托管收银台 + 服务端 webhook 是唯一支付链路**。不使用 Payment Link 代替产品内订单，不自建银行卡表单，不引入 Stripe.js，不在前端暴露 secret key。
- 首批只支持**一次性积分包、USD、即时确认支付方式、`mode=payment`**。Checkout 用 `allowed_payment_method_types=["card", "link", "alipay", "paypal"]` 过滤 Dashboard 动态可用的支付方式（Apple Pay / Google Pay 随 `card` 自动生效），不开放延迟到账支付方式；Dashboard 必须启用对应渠道才会展示。
- 成功 URL 只是浏览器返回信号，**永不产生入账**。只有签名有效且满足全部订单校验的 webhook 可以入账。
- 三个事实源各管一层：Stripe = 收款事实；`payment_orders` = 内部购买订单；`credit_transactions` = 积分余额变动事实。任何一层都不是另外两层的副本。
- 订阅、周期额度、升级/降级、Customer Portal、自动退款、VAT/发票定制与 Landing 订阅卡接线不是首批能力；启动条件见 §8。

## 1. 公司账号、环境与凭据

### 1.1 凭据职责

| 凭据 / ID | 来源 | 用途 | 可见范围 |
|---|---|---|---|
| `STRIPE_SECRET_KEY` | 公司 Stripe 账号的 test/live secret | 后端创建 Checkout Session 等 Stripe API 调用 | 仅服务端 secret store |
| `STRIPE_WEBHOOK_SECRET` | 本地 CLI 或 Dashboard webhook endpoint | 验证 `Stripe-Signature` | 仅对应环境的服务端 |
| `PAYMENT_ALERT_RECIPIENTS` | 运维邮箱列表（逗号分隔） | worker 异步发送支付异常告警；复用 Resend | 仅 worker 环境 |
| `WEB_PUBLIC_URL` | 本项目公网 Web origin | 生成 Checkout success/cancel URL | 现有部署配置 |

公司 `sk_test_...` 只代表公司账号的 **test mode**，不代表已经取得 webhook secret 或 live 收款能力。本地不需要注册个人 Stripe 账号，也不需要 `stripe login`；CLI 直接读取公司 test key。

test 与 live 的 API key、webhook secret 全部独立。live key 由有权限的管理者直接写入生产 secret store，不通过聊天、工单、Git 或前端传递。疑似泄漏的 key 必须轮换。预设与自定义金额都由服务端 policy 决定，不需要在 Stripe Dashboard 建 Product / Price。

### 1.2 环境变量

根 `.env` 只存当前环境真实值，`.env.example` 只存占位符：

```dotenv
STRIPE_SECRET_KEY=
STRIPE_WEBHOOK_SECRET=
PAYMENT_ALERT_RECIPIENTS=ops@example.com
```

当前预设 registry 为 `starter = $10 / 1,000 积分`、`topup_20 = $20 / 2,000 积分`、`topup_50 = $50 / 5,000 积分`。预设与自定义金额都使用服务端 `price_data`，没有 `STRIPE_PRICE_*` 配置或按环境隐藏档位的规则。自定义金额的 USD 汇率与上下限由服务端 `CUSTOM_TOPUP_POLICY` 定义并随 packages 响应下发。`docker-compose.yml` 只把 API key 与 webhook secret 传进 `api` 容器；`PAYMENT_ALERT_RECIPIENTS` 只传进 `worker`，告警复用 worker 已有的 `RESEND_API_KEY` / `FROM_EMAIL`。`web` 不需要支付或告警配置。

### 1.3 本地 Stripe CLI

CLI 只是本地事件转发器，不是应用运行时依赖，不进 Docker、不上生产。日常检查/启动统一使用：

```bash
./scripts/stripe_webhook_dev.sh
```

脚本只接受 test key，验证 `.env` 的 API key；缺少 CLI signing secret 时通过 `--print-secret` 生成并写入 `.env`，已有但不一致则报错，不会静默覆盖。已有匹配 listener 时只确认，多个 listener 会报错，未运行时才后台启动并等待 Ready。输出不打印密钥；API 不可达会单独警告。

需要手工诊断时才直接运行 CLI：

```bash
# 仅本机 macOS；生产服务器不安装
brew install stripe/stripe-cli/stripe

stripe listen \
  --api-key sk_test_... \
  --events checkout.session.completed,checkout.session.expired \
  --forward-to http://127.0.0.1:8000/api/v1/payments/stripe/webhook
```

CLI 输出的 `whsec_...` 填本地 `STRIPE_WEBHOOK_SECRET`。它与 Dashboard 公网 endpoint 的 secret 不通用。真实入账联调必须走实际 Checkout Session 与测试付款；通用 `stripe trigger` fixture 没有对应内部订单，只能验证接收/拒绝路径，不能冒充购买旅程通过。

## 2. Docker 与公网拓扑

不新增“Stripe 服务”或专用容器。支付能力属于现有 `api`，订单进入现有 Postgres：

```text
公司 Stripe
  │ HTTPS webhook
  ▼
公网 API origin / 反向代理
  │ Docker network
  ▼
本项目 api:8000 ──► 本项目 Postgres
```

- 公网 webhook 路径固定为 `POST /api/v1/payments/stripe/webhook`；完整 URL = `https://<API_PUBLIC_ORIGIN>/api/v1/payments/stripe/webhook`。
- 反向代理按本项目域名把 `/api/*` 转到本项目 `api` 容器，不与其他项目的容器或端口混用。webhook 不挂用户 JWT 中间件，签名就是其认证；必须保留原始请求体。
- `API_PUBLIC_URL` 当前可以是 Docker 内部地址，**不得据此推定 Stripe 可达**。公网 webhook URL 由实际 DNS / 反向代理确认后登记 Dashboard。
- 公网 test mode 也使用 Dashboard 创建的 webhook 及其独立 `whsec_...`；生产服务器不运行 CLI。
- 部署包含 API/Web 镜像更新与 Alembic migration。live 切换另走 §9，不把 test 验收写成真实收款验收。

## 3. 积分包与金额事实

可售预设由后端 `PACKAGE_REGISTRY` 定义，首批一张表都不需要用于商品目录。每个条目包含：

```text
package_key       稳定内部 key，如 starter / topup_20 / topup_50
amount_minor      预设收款金额（最小货币单位）
currency          usd
credits           支付成功授予的积分
```

自定义金额由服务端 `CUSTOM_TOPUP_POLICY` 单独约束：当前 **$1 = 100 积分**，单次 **$1–$1,000**，使用 `package_key=custom` 作为内部订单类型。

- **当前前端只有一条下单路径**：预设按钮只回填金额 input，提交始终为 `{amount_minor}`。为兼容既有调用，服务端仍接受 `{package_key}` 或 `{amount_minor}` 二选一；两者都在服务端解析为金额/币种/积分快照，客户端永不提交或决定 `currency`、`credits`。
- 两种金额来源统一以 Stripe `price_data` 创建一次性价格，不读取或依赖预建 Product / Price。前端展示的预设与积分只是服务端 registry / policy 的预览，不是入账参数。
- 创建订单时保存金额/币种/积分快照，webhook 再核对 Stripe Session，任何不一致都不入账。
- 积分包的购买换算与 `credits.per_cost_usd` 消耗比例完全解耦。调整消耗比例不重写已购买订单或台账。
- 前端展示数字来自服务端 packages 读面；名称与动作文案走现有 i18n，不复制第二份价格表到前端。

## 4. 数据模型

### 4.1 `payment_orders`

首批只新增这一张支付表，Owner = 平台层；migration 同批登记 `MODULE_ARCHITECTURE.md §4`。现有 `wallets` / `credit_transactions` 结构不变。

| 字段 | 类型 | 合同 |
|---|---|---|
| `id` | `UUID PK` | 内部订单 ID；写入 Checkout metadata |
| `user_id` | `UUID FK users.id NOT NULL` | 购买用户；与 `created_at` 建组合索引 |
| `package_key` | `String(40) NOT NULL` | 金额解析结果的内部类型；兼容 `package_key` 下单时为 registry key，`amount_minor` 下单恒 `custom` |
| `provider` | `String(20) NOT NULL` | 当前恒 `stripe` |
| `livemode` | `Boolean NOT NULL` | 下单环境；webhook 必须匹配 |
| `amount_minor` | `BigInteger NOT NULL` | 金额最小单位；禁止 float |
| `currency` | `String(3) NOT NULL` | 当前 `usd`（历史订单可为 `eur`） |
| `credits` | `BigInteger NOT NULL` | 应授积分快照，必须 `> 0` |
| `status` | `String(20) NOT NULL` | `pending / paid / expired / failed`，应用层注册表校验 |
| `provider_checkout_session_id` | `String(255) NULL` | Stripe Checkout Session ID；UNIQUE |
| `provider_payment_intent_id` | `String(255) NULL` | 支付成功后记录，用于对账 |
| `credit_transaction_id` | `UUID FK credit_transactions.id NULL` | 已入账台账行；UNIQUE，一订单至多一条 purchase |
| `paid_at` | `DateTime(tz) NULL` | Stripe 确认支付的时间 |
| `credited_at` | `DateTime(tz) NULL` | 本系统完成积分入账的时间 |
| `created_at` | `DateTime(tz) NOT NULL` | 创建时间 |
| `updated_at` | `DateTime(tz) NULL` | 最近状态变化时间 |

金额非负、积分正数由应用与 DB 约束共同保证；状态字符串不使用 Postgres enum。`credit_transaction_id` 与订单行锁共同防止不同事件给同一订单重复入账。

`payment_webhook_events` 是投递审计与告警 outbox，不是第三套财务事实源：每个验签成功的 Stripe event 按 `event_id` 聚合一行，保存事件/订单/Session 标识、payload SHA-256、处理结果、原因码、HTTP 状态、投递次数和时间；同一事件重放只递增投递计数。缺签名请求只记运行日志；其它验签/配置拒绝按“原因 + UTC 小时”聚合成一行，限制公开端点带来的存储增长。事件 ID 相同但 payload 哈希不同的事件不得进入入账处理。

`order_id` 在审计表中刻意不设外键：未知订单与订单删除后的历史仍需可查。审计失败可以令 Stripe 重试，但永不绕过 `payment_orders` 行锁与 `credit_transactions.idempotency_key`。默认不保存完整 webhook payload、签名、secret、银行卡资料或告警收件人。

### 4.2 积分台账接缝

支付服务只经 `app/platform/billing.py` 的公开 `purchase_credits()` 动词写账，内部继续走 `_mutate()`；禁止支付路由直接 UPDATE wallet 或 INSERT 台账。

```text
kind = purchase
amount = payment_orders.credits
idempotency_key = "stripe:" + provider_event_id + ":purchase"
ref = {
  "payment_order_id": "<internal order uuid>",
  "payment_event": "evt_..."
}
```

订单行锁防止不同事件并发入账，台账唯一幂等键防止同一事件重放入账。`credit_transaction_id` 把两层事实显式连起来；append-only、balance_after、负余额与失败不扣费规则继续归 BILLING。

## 5. API 合同

所有路由挂现有 `/api/v1`：

| 方法与路径 | 认证 | 职责 |
|---|---|---|
| `GET /payments/packages` | 用户登录 | 返回当前 active 固定档位的 `items`，以及自定义金额的 `custom` policy（币种、上下限、每单位法币积分） |
| `POST /payments/checkout-sessions` | 用户登录 | body 为 `{package_key}` 或 `{amount_minor}` 二选一，可选站内相对 `return_path`；创建内部订单与 Checkout，返回 `{order_id, checkout_url}` |
| `GET /payments/orders/{order_id}` | 用户登录 + owner | 返回订单状态与展示快照；永不触发入账 |
| `POST /payments/stripe/webhook` | Stripe 签名 | 处理支付确认与过期事件 |

Checkout 创建顺序：

1. 校验请求二选一、registry / custom policy 与登录用户。服务端把 `package_key` 或 `amount_minor` 解析成金额、币种与积分快照；自定义金额校验范围，预设读取 registry。任何配置或金额错误都在用户可付款前拒绝。
2. 创建并提交 `pending` 订单，确保 webhook 到达前订单已可查。
3. 以内部 `order_id` 派生 Stripe API idempotency key，同一内部订单至多创建一个 Checkout Session。
4. 所有订单统一使用 `mode=payment`、`allowed_payment_method_types=["card", "link", "alipay", "paypal"]`、服务端生成的 `price_data`、`client_reference_id=user_id` 与 `metadata.order_id`；支付方式由 Dashboard 决定动态 eligible 集，再由服务端白名单过滤，不能传已退役的 `payment_method_types`。
5. success/cancel URL 由 `WEB_PUBLIC_URL` 与经白名单校验的站内 `return_path`（仅允许应用内部相对路径，默认 `/home`）派生，保留原有业务查询参数（如 `?c=...`、`?checkout_surface=settings`）并附加 `checkout` 与 `order_id`；保存 Session ID 后返回托管 URL。
6. Stripe 创建失败将订单标为 `failed` 并走统一 API 错误；未支付重复订单不代表重复收款，用户只有在不同 Session 分别付款才分别购买。

## 6. Webhook 与订单状态机

首批只订阅：

- `checkout.session.completed`
- `checkout.session.expired`

处理纪律：

1. 读取**原始 request body** 与 `Stripe-Signature`，用当前环境 webhook secret 验签；不得先解析/重序列化 JSON 再验签。
2. 校验事件 `livemode`、订单环境、Session ID、`client_reference_id`、metadata 订单 ID、用户、套餐快照、金额与币种。metadata 只是定位线索，不是独立授权事实。
3. 已知订单使用 `SELECT ... FOR UPDATE` 串行化状态迁移。
4. `completed` 只有 `payment_status="paid"` 才可进入入账；未支付事件保持 pending，不写 purchase。
5. 订单已 paid / 已有 `credit_transaction_id` 时重复通知直接成功返回，不再次写账。
6. 订单状态、台账、钱包与支付时间在同一 DB 事务中提交；提交成功才返回 2xx。
7. `expired` 只允许 `pending → expired`；对 paid 订单单调无效，永不回滚已入账事实。
8. 签名错误返回 400；临时 DB/内部故障返回 500 让 Stripe 重试。未知订单、永久校验不符与不支持的事件类型不加积分，记录安全/运营信号后按确定策略 ACK，避免无意义重试风暴。
9. webhook 不调用 LLM、不排队执行生产任务、不做慢速外部动作；需要补数据时以有界 Stripe 读取或后续对账工具完成，不把收款确认依赖第三方非关键服务。
10. 验签成功后先写 `payment_webhook_events(status=processing)` 再进入业务处理；所有返回与异常最终落成 `processed / ignored / failed + reason_code + response_status`。业务入账与审计最终化是两个提交点，审计最终化失败仍返回 500 让 Stripe 重试，订单与台账幂等规则保持不变。
11. 处理失败及订单/环境/金额等安全边界不符时，把同一审计行置为 `alert_status=pending`。只有 worker 认领 outbox 并调用 Resend；邮件告警至少一次投递，使用 claim token、租约、指数退避与 5 次上限。`processing` 超过 10 分钟由 worker 转为 `processing_timeout`，覆盖进程崩溃无法写异常终态的窗口。告警失败不改变支付结果，也不在 API 请求内发送邮件。

状态终态：

```text
pending ── paid webhook ──► paid（purchase 已同事务入账）
   └────── expired ───────► expired
   └────── checkout 创建失败 ──► failed
expired ── 乱序送达的 paid webhook ──► paid（已验证的付款事实优先）
paid 永不被 expired / failed / 浏览器返回覆盖
```

## 7. 前端座位与返回行为

- `components/credits/CreditPackagePicker.tsx` 是唯一金额选择与 Checkout 启动组件，只住在 `components/credits/CreditTopupDialog.tsx`：金额 input、到账积分、预设按钮、取消与 Checkout 跳转都在该轻量弹窗内完成；从 422 余额不足打开时自动预选能覆盖缺口的最小档位（或对应自定义金额）。到账积分行旁的 Info tooltip 根据服务端 policy 说明购买换算与单次金额限制。输入内容会取消预设选中；点击预设回填 input 并显示选中态；无论预设或手动输入，前端都统一按整数 `amount_minor` 下单并附带当前站内 `return_path`（从 Settings 发起时标记 `checkout_surface=settings`）。预设与 custom policy 来自服务端 packages 读面，名称与动作文案走现有 i18n，不复制第二份价格表，不嵌银行卡表单。
- `components/settings/CreditsSection.tsx` 承载余额/held、购买入口、Settings 内联支付确认横幅与下方两张 Table：充值记录（类型、订单号、充值时间、支付渠道、支付金额、到账积分、状态）与消费记录（消费编号、制作、产物类型、项目、消费时间、消耗积分）。订单号与消费编号以短码 + 完整 ID tooltip + 一键复制展示，避免挤出核心列；记录区在 Settings 内左右留白，表容器居中且宽度受限，超出时在各自表容器内部横向滚动，Settings 本身不横向滚动。充值记录与消费记录每页 10 条，分别使用 `direction=in|out` 的服务端分页与独立上一页游标历史，互不影响，并显示当前页/总页数；消费方向先按语义事件分页再完整折叠 Run，不会用内部台账行挤占每页名额；充值读投影批量关联 `payment_orders`，不从积分反推法币；赠送/正向调整留在充值侧并明确标为非购买，历史缺少订单关联的购买显示“—”。余额区唯一主行动为 Add credits。`components/credits/CreditsPill.tsx` 的 popover = 紧凑余额摘要 + 唯一 primary「购买积分 / Add credits」+ 最近三条语义记录 + 次级「查看全部」；购买打开轻量充值 Dialog，查看全部调用 `openSettings("credits")`。Settings 余额区购买按钮与 Chat 的 `credits.insufficient` 灰行也打开同一 Dialog，用户显式制作收到 422 后可主动打开。支付成功不自动重试 run 或发送 Chat 消息。
- `lib/payments.ts` 统一 packages / checkout / order 的 wire types、`return_path` 构造、缺口预选与 `apiFetch`；金额用 `Intl.NumberFormat` 按后端返回币种（当前 `USD`）与当前语言格式化，积分沿用 `formatCredits`。
- `routes/_app.tsx` 在原路由就地截获 `checkout=success|cancelled&order_id=...`（同时清除 URL 查询参数并保留原路径与业务参数如 `?c=...`），交给全局 `SettingsDialogProvider` 处理；`routes/_app.settings.tsx` 保留对旧 `/settings?checkout=...` 链接的兼容回退。
- 订单轮询运行在全局 `SettingsDialogProvider`（2 秒一次、至多 30 秒，并监听 `visibilitychange` 切回即查）：从首页/项目页等原地入口返回 success 时，弹出轻量 `CheckoutReturnDialog`（确认中带 Spinner 与订单摘要 → 服务端 `paid` 后展示到账积分与最新余额，主按钮“完成”留在原页，次级入口“查看充值记录”可按需打开 Settings）；从 Settings 返回时在 `CreditsSection` 顶部以内联横幅呈现确认/成功态，不套娃弹窗。关闭确认弹窗或 Settings 不中断轮询，转由后台 loading toast 继续确认。确认 `paid` 后立即派发 `WALLET_REFRESH_EVENT`，实时同步顶部 `CreditsPill` 与 Settings 余额/充值表。超时仍 pending 提示稍后刷新，不重复下单。
- cancelled 留在原页面且不入账（仅轻弹 info toast，不强行打开 Settings；仅从 Settings 发起的取消回到 Settings 积分页），不显示伪造支付错误。所有新文案同步 `en.ts` / `zh.ts`。
- Landing 的 Pro / Institution 订阅卡在订阅批之前不接一次性 Checkout，AccountConsole 也不显示订阅或升级入口，避免把不同商品混为同一承诺。

## 8. 后续商业语义与公开收款前置

以下均为 **PLANNED，未实现、未排期**，不得以支付首批落地自动宣称支持。

### 8.1 订阅

- 订阅需要 recurring Price、用户与 Stripe Customer/Subscription 映射、`invoice.paid` 周期 grant、续费/升级/降级/取消/支付失败状态机与 Customer Portal。
- 启动前必须拍板周期额度是否清零、未用积分是否结转、取消生效时点、fair-use 与分桶消耗顺序；周期额度使用 `kind=grant`，不与一次性 `purchase` 混写。

### 8.2 VAT、收据与发票

**当前事实**：Checkout 未接 Stripe Tax，不采集税务所需地址或 VAT ID，也不生成 VAT invoice；Settings 只有充值记录，没有 Receipt / Invoice 下载入口。Stripe Dashboard 不会因创建 Checkout 自动完成这些事项。

**实施门**：先由公司与会计师确认销售主体、税务注册/OSS、B2C/B2B 边界、含税或裸价、发票与申报责任。是否使用 Stripe Tax 是技术选型，是否存在 VAT 义务则由适用法规决定；不接功能不等于免除义务。

建议的最小实施路径（仍需上述拍板）：

1. 用户侧继续使用 EUR 最终含税总价；若选择 Stripe Tax，Dashboard 配置税务注册与商品税务分类，Checkout 同批增加地址采集、自动税额与含税价格行为。订单金额快照和 webhook 校验必须继续对应**用户最终支付总额**，不能在结账时未经呈现地加价。
2. Receipt 可由 Dashboard 开启 Stripe 邮件收据，初期不需要前端入口；receipt 不等于 VAT invoice。
3. VAT invoice 按真实 B2B/合规需求接 Stripe Invoicing，保存真实发票 ID/URL 后再在 Settings 已支付订单行开放下载；没有真实文件时永不显示 Invoice。
4. UI 只有在真实税务链生效后才显示 `VAT included`；付款前提供 Terms / Refund policy，隐私文案与必要同意按法务结论落实。

### 8.3 退款与拒付

- 当前只有人工退款与人工台账调整，没有自助退款、自动积分扣回或 `refunded` 订单状态。Stripe Dashboard 的法币退款不会自动反向修改积分钱包。
- 公开政策至少需要拍板：未使用/已消费充值积分如何处理、赠送积分不可兑现、申请渠道与处理时限、拒付和异常账户处理。欧盟消费者即时交付与撤回权所需的确认由法务决定，不能在付款后补取。
- 初期推荐客服人工审核 → Stripe 原路退款 → 内部台账调整；自动化另需原订单关联、幂等事件、退款状态机与积分扣回政策。现有积分 `refund` 语义不得冒充法币退款。

### 8.4 国际卡与币种边界

- 当前只提供单一 **USD** 价格，不接 Adaptive Pricing 或多币种目录。使用其他币种银行卡或钱包（如 Alipay CNY）的用户仍可直接支付 USD，由发卡行或支付渠道换算成本币扣款，可能产生汇率差或境外交易费；退款同样按 USD 原路退回。
- 如后续有明确多币种定价需求，再增加独立服务端价格表与明确币种选择；不按浏览器语言静默换币种，不在界面展示未经 Checkout 确认的换算价。内部供应商成本同样以 USD 计量，但购买比例与 `credits.per_cost_usd` 消耗比例始终保持解耦。

## 9. 上线、对账与安全门

### 公网 test mode

- 部署代码与 migration，确认公网 webhook 到达本项目 API。
- Dashboard 创建 test endpoint 并配置对应 `whsec_...`；一次性充值不需要创建或核验 Stripe Product / Price。
- 完成真实 Checkout 测试付款、重放、并发、过期、返回页与权限验收。

### live mode

- 管理者直接配置 `sk_live` 与 live webhook secret；test/live 配置不得混用。一次性充值沿用服务端金额 registry / policy，无需 live Price IDs。
- worker 配置 `PAYMENT_ALERT_RECIPIENTS`，并确认 `RESEND_API_KEY` / `FROM_EMAIL` 可用；未配置收件人时审计仍落库，worker 启动明确记录 `payment_alerts_not_configured`，但不宣称邮件告警已启用。
- 明确商品价格是否含税、VAT/发票、退款与拒付处理、客服与监控责任人。
- 完成小额真实付款及按已拍板政策的退款演练；test 通过不等于 live 通过。

### 对账不变量

- 每个 paid 订单恰好一条 `credit_transaction_id`，其 `kind=purchase`、`amount=orders.credits`、owner 与订单一致。
- 每个 pending/expired/failed 订单没有 purchase 台账。
- Stripe 已付款但内部未 paid 的 Session 可由 Session ID 对账；不得通过手工改余额修复，必须重放/补走同一入账写门。
- 日志只记内部订单、内部用户 ID、金额/币种/积分快照、Stripe Session/Event/PaymentIntent/Request ID、状态、校验码与 provider 错误诊断（错误类型、HTTP 状态、code、param、截断短消息），不记 secret、签名、完整 webhook payload、邮箱或银行卡资料。
- 生产直接从 Docker 查 API 日志：
  ```bash
  docker compose logs --since 1h api
  docker compose logs --since 1h api 2>&1 | grep -E 'stripe_|http_'
  ```
  正常链可按事件名核对：下单 `stripe_order_pending` → `stripe_checkout_created`；已验签 webhook `stripe_webhook_received` → `stripe_order_crediting` → `stripe_order_paid`；重放为 `stripe_webhook_duplicate`，过期为 `stripe_order_expired`。Stripe 拒绝看 `stripe_checkout_failed`，签名为 `stripe_webhook_signature_missing` / `stripe_webhook_signature_invalid`，订单边界校验为 `stripe_webhook_validation_failed`，入账事务异常为 `stripe_order_credit_failed`（含 traceback）；配置错误看 `stripe_environment_invalid` / `stripe_webhook_not_configured`。最终 HTTP 状态与同请求的 `http_request` / `http_error` 日志互证。

持久化排查直接读 `payment_webhook_events`：按 `event_id`、`order_id` 或 `checkout_session_id` 定位，核对 `status / reason_code / response_status / attempt_count / processed_at`。告警链看 `alert_status / alert_attempt_count / alert_next_attempt_at / alerted_at / alert_last_error`，运行日志对应 `payment_webhook_receipt_finished`、`payment_webhook_processing_timeout`、`payment_alert_sent`、`payment_alert_failed` 与 `payment_alert_attempt_cap`。告警邮件只含内部审计 ID 与支付关联 ID，不含原始 payload 或收件人列表。
