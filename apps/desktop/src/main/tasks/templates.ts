import type { AutomationInput } from "../ledger/store"

// Built-in automation templates. Seeded once; users can edit prompt, platform, search query, model, and schedule.

export const YOUTUBE_SCOUT_ID = "builtin-youtube-scout"
export const X_SCOUT_ID = "builtin-x-scout"
export const DAILY_LEADS_ID = "builtin-daily-leads"
export const SEARCH_DEMAND_SCOUT_ID = "builtin-search-demand-scout"

export const SEARCH_DEMAND_SCOUT_PROMPT = `你正在执行「海外优先 · 用户搜索需求反推选题」每日定时巡检任务。
请紧密围绕上方注入的当前品牌档案（赛道、目标受众、核心搜索关键词与账号运营心法），优先从海外公开平台实时抓取到的 \`local_context.overseas_scout\`（包含 **YouTube 真实搜索联想词、YouTube / Shorts 近期高播放视频、Reddit 高争议高评论帖、Hacker News 讨论**）出发，反推 4–6 条高完播短视频选题情报：
- **海外优先**：优先提炼 YouTube / YouTube Shorts / Reddit / X / TikTok 英文及华语海外受众真实在搜的长尾痛点词与高评论争议帖（高评论比的话题极易引发评论区吵架），必须附上真实可打开的来源链接，绝不编造 URL；
- 对每条线索提炼：用户在搜什么核心困惑、评论区最容易吵起来的对立观点是什么、如何做成 25–38 秒强钩子高完播竖屏短片（或适合归入哪类 16:9 横屏口播合集）；
- 严禁出现品牌档案中的禁词或低质营销话术。

请调用 emit_leads 输出结构化选题线索（productName=反推的爆款短视频标题或核心搜索痛点、platform=来源平台名如 YouTube/Reddit/X、postUrl=真实来源链接、visualAngle=3秒强钩子 + 评论区争议点 + 建议视觉呈现方式、commentDraft=可直接用于互动或置顶引导评论区讨论的一句话、composerPrompt=严格按账号心法写好的可直接丢进 Rookie 开拍的完整脚本/导演指令），并在 summary 中给出今日海外搜索趋势简报（Markdown）。`

export const YOUTUBE_SCOUT_PROMPT = `你正在为 Rookie（AI 视频剪辑与创作助手）执行 YouTube 社区巡检任务。
请基于后台浏览器刚抓取到的最新 YouTube 视频列表（已附在 local_context.browser_items 中），筛选出最值得互动或拍回应短片的 4-6 条视频：
- 优先挑选近期发布、内容聚焦 AI 视频制作/剪辑效率/产品演示/独立开发增长、且评论区有真实痛点的视频；
- 绝不编造链接或数据，严格使用抓取到的真实 YouTube 视频 URL。

请调用 emit_leads 输出结构化线索（每条包含 productName=视频/频道主题、platform="YouTube"、postUrl=真实视频链接、visualAngle=建议用 Rookie 拍一条 20-30 秒回应/解读短片的切入点、commentDraft=自然真诚的 40-70 字评论草稿，不硬广不贴链接、composerPrompt=可直接粘贴到 Rookie 输入框的成片指令），并在 summary 中给出简洁中文 Markdown 汇总。`

export const X_SCOUT_PROMPT = `你正在为 Rookie（AI 视频剪辑与创作助手）执行 X (Twitter) 社区巡检任务。
请基于后台浏览器刚抓取到的最新 X 推文列表（已附在 local_context.browser_items 中），筛选出最值得真诚互动或做短片回应的 4-6 条帖子：
- 优先选择独立开发者/创作者正在展示新产品、讨论视频制作痛点、或求推荐剪辑工具的近期推文；
- 绝不编造链接或数据，严格使用抓取到的真实 X 推文 URL。

请调用 emit_leads 输出结构化线索（每条包含 productName=作者/产品名、platform="X"、postUrl=真实推文链接、visualAngle=建议用 Rookie 拍一条 20 秒产品/回应短片的切入点、commentDraft=自然简洁的回复草稿，不硬广不贴链接、composerPrompt=可直接粘贴到 Rookie 输入框的成片指令），并在 summary 中给出简洁中文 Markdown 汇总。`

export const DAILY_LEADS_PROMPT = `You are scouting today's growth leads for Rookie, an AI video editor that turns a product website into a short promo video.

Find up to 6 products that founders launched or showed publicly in the last 48 hours and that would genuinely benefit from a short promo video.
Search these sources: Show HN, Product Hunt, Reddit (r/SideProject, r/startups, r/SaaS), Indie Hackers, DEV.to.
Prefer products with a live website and a visual interface, and posts that are still small (few comments) so a thoughtful reply is seen.
Open each post and the product site before including it. Skip anything you could not open.

For each lead return:
- productName, platform, the exact postUrl of the founder's post, the product websiteUrl, publishedAt, commentCount.
- visualAngle: one sentence on what a 20-second video should show.
- commentDraft: a natural reply under 60 words that responds to something concrete in the post. No links, no hashtags, no hard sell.
- composerPrompt: a ready-to-paste request asking Rookie to make a 20-second promo video for the product website, including the visual angle.`

export const BUILTIN_TASKS: AutomationInput[] = [
  {
    id: YOUTUBE_SCOUT_ID,
    name: "YouTube 热门视频巡检",
    kind: "leads",
    platform: "youtube",
    searchQuery: "AI video editor workflow",
    providerId: "rookie",
    model: null,
    prompt: YOUTUBE_SCOUT_PROMPT,
    timeoutSec: 900,
    enabled: true,
    cronExpr: "0 9 * * *",
    catchUpOnWake: true,
  },
  {
    id: X_SCOUT_ID,
    name: "X 社区动态巡检",
    kind: "leads",
    platform: "x",
    searchQuery: "AI video editor OR launch video",
    providerId: "rookie",
    model: null,
    prompt: X_SCOUT_PROMPT,
    timeoutSec: 900,
    enabled: false, // Enabled once user signs in to X or clicks Run now
    cronExpr: "0 */6 * * *",
    catchUpOnWake: true,
  },
  {
    id: DAILY_LEADS_ID,
    name: "全网产品发布线索",
    kind: "leads",
    platform: "web",
    searchQuery: null,
    providerId: "rookie",
    model: null,
    prompt: DAILY_LEADS_PROMPT,
    timeoutSec: 900,
    enabled: true,
    cronExpr: "0 9 * * *",
    catchUpOnWake: true,
  },
  {
    id: SEARCH_DEMAND_SCOUT_ID,
    name: "搜索词反推选题巡检",
    kind: "leads",
    platform: "web",
    searchQuery: null,
    providerId: "rookie",
    model: null,
    prompt: SEARCH_DEMAND_SCOUT_PROMPT,
    timeoutSec: 900,
    enabled: true,
    cronExpr: "0 9 * * *",
    catchUpOnWake: true,
  },
]
