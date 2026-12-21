import { execFile } from "node:child_process"
import { existsSync } from "node:fs"
import { basename, join } from "node:path"
import { promisify } from "node:util"

import type { GmailService } from "../integrations/gmail"
import type { AutomationDeliveryConfig, ReportRecord } from "../ledger/store"

const execFileAsync = promisify(execFile)

export interface RepoGitSummary {
  repo: string
  path: string
  branch: string
  commits: string[]
}

/** Collect read-only `git log` commits for `day` (YYYY-MM-DD) from authorized local folders. */
export async function collectLocalGitCommits(
  folders: readonly string[],
  day: string,
): Promise<RepoGitSummary[]> {
  const results: RepoGitSummary[] = []
  for (const folder of folders) {
    if (!existsSync(join(folder, ".git"))) continue
    try {
      const [{ stdout: branchOut }, { stdout: logOut }] = await Promise.all([
        execFileAsync("git", ["-C", folder, "rev-parse", "--abbrev-ref", "HEAD"], {
          timeout: 4_000,
        }),
        execFileAsync(
          "git",
          [
            "-C",
            folder,
            "log",
            `--since=${day} 00:00:00`,
            `--until=${day} 23:59:59`,
            "--pretty=format:%h %s (%an)",
            "-n",
            "40",
          ],
          { timeout: 5_000, maxBuffer: 512 * 1024 },
        ),
      ])
      const commits = logOut
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter(Boolean)
      results.push({
        repo: basename(folder),
        path: folder,
        branch: branchOut.trim() || "HEAD",
        commits,
      })
    } catch {
      // Skip folders where git fails or isn't installed
    }
  }
  return results
}

export function isValidWebhookUrl(raw: string): boolean {
  try {
    const u = new URL(raw)
    if (u.protocol === "https:") return true
    if (u.protocol === "http:" && (u.hostname === "127.0.0.1" || u.hostname === "localhost")) return true
    return false
  } catch {
    return false
  }
}

export interface DeliverReportOutcome {
  deliveredEmail: boolean
  deliveredWebhook: boolean
  deliveryError: string | null
}

/**
 * Deliver a generated Markdown report via Rookie Desktop's native Gmail OAuth connector
 * (direct to `gmail.googleapis.com` as Send or Draft) and/or Webhook
 * (Slack / Feishu / Lark / DingTalk / Discord / Generic JSON).
 */
export async function deliverReport(options: {
  report: Pick<ReportRecord, "day" | "title" | "markdown">
  delivery: AutomationDeliveryConfig
  gmail?: GmailService | null
  fetchImpl?: typeof fetch
}): Promise<DeliverReportOutcome> {
  const fetchFn = options.fetchImpl ?? fetch
  const errors: string[] = []
  let deliveredEmail = false
  let deliveredWebhook = false

  if (options.delivery.emailEnabled) {
    if (!options.gmail || !options.gmail.getStatus().connected) {
      errors.push("Gmail is not connected. Connect Gmail in Settings or Automations first.")
    } else {
      try {
        const subject = `[Rookie] ${options.report.title} (${options.report.day})`
        const payload = {
          to: options.delivery.emailTo || null,
          subject,
          markdown: options.report.markdown,
        }
        if (options.delivery.emailMode === "draft") {
          await options.gmail.createDraft(payload)
        } else {
          await options.gmail.sendEmail(payload)
        }
        deliveredEmail = true
      } catch (err) {
        errors.push(`Gmail error: ${err instanceof Error ? err.message : String(err)}`)
      }
    }
  }

  const webhook = options.delivery.webhookUrl?.trim()
  if (webhook) {
    if (!isValidWebhookUrl(webhook)) {
      errors.push("Webhook URL must be https:// (or loopback http://).")
    } else {
      try {
        const summaryText = `${options.report.title} (${options.report.day})\n\n${options.report.markdown}`
        const res = await fetchFn(webhook, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            // Multi-platform compatible payload (Slack `text`, Discord `content`, Feishu/Lark `msg_type` + `content.text`)
            title: options.report.title,
            day: options.report.day,
            markdown: options.report.markdown,
            text: summaryText.slice(0, 15_000),
            content: summaryText.slice(0, 1900),
            msg_type: "text",
          }),
        })
        if (!res.ok) {
          const detail = await res.text().catch(() => "")
          errors.push(`Webhook HTTP ${res.status}: ${detail.slice(0, 160)}`)
        } else {
          deliveredWebhook = true
        }
      } catch (err) {
        errors.push(`Webhook error: ${err instanceof Error ? err.message : String(err)}`)
      }
    }
  }

  return {
    deliveredEmail,
    deliveredWebhook,
    deliveryError: errors.length > 0 ? errors.join(" | ") : null,
  }
}
