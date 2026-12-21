import type { AutomationInput } from "../ledger/store"

// Built-in task templates. Seeded once; users can edit the prompt, model, schedule, and delivery afterwards.

export const DAILY_LEADS_ID = "builtin-daily-leads"
export const DAILY_REPORT_ID = "builtin-daily-report"

export const DAILY_LEADS_PROMPT = `You are scouting today's growth leads for Rookie, an AI video editor that turns a product website into a short promo video.

Find up to 8 products that founders launched or showed publicly in the last 48 hours and that would genuinely benefit from a short promo video.
Search these sources: Show HN, Product Hunt, Reddit (r/SideProject, r/startups, r/SaaS), Indie Hackers, DEV.to.
Prefer products with a live website and a visual interface, and posts that are still small (few comments) so a thoughtful reply is seen.
Open each post and the product site before including it. Skip anything you could not open.

For each lead return:
- productName, platform, the exact postUrl of the founder's post, the product websiteUrl, publishedAt, commentCount.
- visualAngle: one sentence on what a 20-second video should show.
- commentDraft: a natural English reply under 60 words that responds to something concrete in the post (a feature, a design choice, a question the founder asked). No links, no hashtags, no hard sell. Only mention a promo video if it fits naturally.
- composerPrompt: a ready-to-paste request asking Rookie to make a 20-second promo video for the product website, including the visual angle.`

export const DAILY_REPORT_PROMPT = `请基于今天的本地运营台账（推广线索、已开拍视频、已人工发布的评论正文与链接）、Rookie 云端今天新建或更新的项目与导出成片（调用 list_user_projects 与 list_user_outputs 获取），以及已授权本地仓库的今日 Git 提交记录，为我生成一份清晰、可复盘的中文 Markdown 每日复盘日报：

结构要求：
1. **今日核心数据概览**：发现线索数、开拍视频数、已评论数、导出成片数、代码提交数（如开启本地 Git）。
2. **推广与互动明细**：逐条列出今日已开拍或已评论的产品（附原帖/评论链接与关键笔记）。
3. **视频与项目产出**：列出今日在 Rookie Studio 推进的项目和导出的成片。
4. **研发与工程进展**（如有本地 Git 提交）：按主题提炼今日关键改动。
5. **明日 Top 3 优先事项**：结合今日未跟进线索与进行中项目，给出 3 条具体可执行的行动建议。`

export const BUILTIN_TASKS: AutomationInput[] = [
  {
    id: DAILY_LEADS_ID,
    name: "每日推广线索",
    kind: "leads",
    providerId: "rookie",
    model: null, // null = follows user's Home Composer selected model!
    prompt: DAILY_LEADS_PROMPT,
    timeoutSec: 900,
    enabled: true,
    cronExpr: "0 9 * * *",
    catchUpOnWake: true,
    includeGit: false,
  },
  {
    id: DAILY_REPORT_ID,
    name: "每日复盘日报",
    kind: "daily_report",
    providerId: "rookie",
    model: null, // null = follows user's Home Composer selected model!
    prompt: DAILY_REPORT_PROMPT,
    timeoutSec: 600,
    enabled: true,
    cronExpr: "30 23 * * *",
    catchUpOnWake: true,
    includeGit: true,
  },
]
