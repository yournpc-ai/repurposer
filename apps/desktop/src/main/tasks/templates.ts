import type { AutomationInput } from "../ledger/store"

// Built-in task templates. Seeded once; users can edit the prompt, model, and schedule afterwards.

export const DAILY_LEADS_ID = "builtin-daily-leads"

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

export const BUILTIN_TASKS: AutomationInput[] = [
  {
    id: DAILY_LEADS_ID,
    name: "每日推广线索",
    kind: "leads",
    providerId: "rookie",
    model: null, // null = follows user's Home Composer selected model
    prompt: DAILY_LEADS_PROMPT,
    timeoutSec: 900,
    enabled: true,
    cronExpr: "0 9 * * *",
    catchUpOnWake: true,
  },
]
