// Validation for values arriving from the renderer. The renderer is a remote page,
// so every IPC argument is treated as untrusted input.

import type { ProviderId } from "../agents/types"
import type { SaveCustomGmailClientInput } from "../integrations/gmail"
import type { AutomationDeliveryConfig, AutomationInput, AutomationProviderId, LeadPatch, TaskKind } from "../ledger/store"
import { LOCAL_PROVIDERS, type LocalLlmProviderId } from "../models/catalog"
import type { LocalTurnImageInput, StartLocalTurnInput } from "../sessions/types"

const PROVIDERS: readonly ProviderId[] = ["agy", "claude-code"]
const AUTOMATION_PROVIDERS: readonly AutomationProviderId[] = ["rookie", "agy", "claude-code"]
const TASK_KINDS: readonly TaskKind[] = ["leads", "daily_report", "general"]
const LOCAL_LLM_PROVIDERS: readonly LocalLlmProviderId[] = LOCAL_PROVIDERS.map((p) => p.id)
const DAY = /^\d{4}-\d{2}-\d{2}$/
const ID = /^[A-Za-z0-9-]{1,64}$/
const LOCAL_SESSION_ID = /^local:[A-Za-z0-9-]{1,64}$/

export class InvalidInput extends Error {}

function fail(message: string): never {
  throw new InvalidInput(message)
}

export function id(value: unknown, field = "id"): string {
  return typeof value === "string" && ID.test(value) ? value : fail(`Invalid ${field}`)
}

export function optionalDay(value: unknown): string | undefined {
  if (value === undefined || value === null) return undefined
  return typeof value === "string" && DAY.test(value) ? value : fail("Invalid day")
}

export function limit(value: unknown, fallback = 20): number {
  if (value === undefined) return fallback
  return typeof value === "number" && Number.isInteger(value) && value > 0 && value <= 200 ? value : fail("Invalid limit")
}

function text(value: unknown, field: string, max: number, { optional = false } = {}): string | undefined {
  if (optional && (value === undefined || value === null)) return undefined
  if (typeof value !== "string") fail(`Invalid ${field}`)
  const t = value.trim()
  if (!t && !optional) fail(`${field} is required`)
  if (t.length > max) fail(`${field} is too long`)
  return t || undefined
}

function nullableText(value: unknown, field: string, max: number): string | null | undefined {
  if (value === undefined) return undefined
  if (value === null) return null
  return text(value, field, max, { optional: true }) ?? null
}

function flag(value: unknown, field: string): boolean | undefined {
  if (value === undefined) return undefined
  return typeof value === "boolean" ? value : fail(`Invalid ${field}`)
}

export function deliveryConfig(value: unknown): AutomationDeliveryConfig | null | undefined {
  if (value === undefined) return undefined
  if (value === null) return null
  if (typeof value !== "object" || Array.isArray(value)) fail("Invalid delivery")
  const d = value as Record<string, unknown>
  const emailEnabled = flag(d.emailEnabled, "emailEnabled")
  const emailTo = nullableText(d.emailTo, "emailTo", 254)
  if (emailTo && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(emailTo)) fail("Invalid emailTo")
  let emailMode: "send" | "draft" | undefined = undefined
  if (d.emailMode !== undefined && d.emailMode !== null) {
    if (d.emailMode === "send" || d.emailMode === "draft") emailMode = d.emailMode
    else fail("Invalid emailMode")
  }
  const webhookUrl = nullableText(d.webhookUrl, "webhookUrl", 2048)
  if (webhookUrl && !/^https?:\/\//i.test(webhookUrl)) fail("webhookUrl must be http(s)")
  return {
    ...(emailEnabled !== undefined ? { emailEnabled } : {}),
    ...(emailTo !== undefined ? { emailTo } : {}),
    ...(emailMode !== undefined ? { emailMode } : {}),
    ...(webhookUrl !== undefined ? { webhookUrl } : {}),
  }
}

export function saveCustomGmailClientInput(value: unknown): SaveCustomGmailClientInput {
  if (!value || typeof value !== "object" || Array.isArray(value)) fail("Invalid Gmail client settings")
  const v = value as Record<string, unknown>
  const clientId = nullableText(v.clientId, "clientId", 256) ?? null
  const clientSecret = v.clientSecret === undefined ? undefined : (nullableText(v.clientSecret, "clientSecret", 512) ?? null)
  return {
    clientId,
    ...(clientSecret !== undefined ? { clientSecret } : {}),
  }
}

export function automationInput(value: unknown): AutomationInput {
  const v = (value ?? {}) as Record<string, unknown>
  const providerId: AutomationProviderId | undefined =
    v.providerId === undefined || v.providerId === null
      ? undefined
      : AUTOMATION_PROVIDERS.includes(v.providerId as AutomationProviderId)
        ? (v.providerId as AutomationProviderId)
        : fail("Invalid providerId")
  const kind = TASK_KINDS.includes(v.kind as TaskKind) ? (v.kind as TaskKind) : fail("Invalid kind")
  const timeoutSec = v.timeoutSec === undefined ? undefined : v.timeoutSec
  if (timeoutSec !== undefined && !(typeof timeoutSec === "number" && Number.isInteger(timeoutSec) && timeoutSec >= 60 && timeoutSec <= 3600)) {
    fail("timeoutSec must be 60–3600")
  }
  const cronExpr = nullableText(v.cronExpr, "cronExpr", 64)
  if (cronExpr && cronExpr.split(/\s+/).length !== 5) {
    fail("cronExpr must be a 5-field cron expression")
  }
  return {
    id: v.id === undefined ? undefined : id(v.id),
    name: text(v.name, "name", 100)!,
    kind,
    ...(providerId ? { providerId } : {}),
    prompt: text(v.prompt, "prompt", 8000)!,
    model: nullableText(v.model, "model", 160) ?? null,
    timeoutSec: timeoutSec as number | undefined,
    enabled: flag(v.enabled, "enabled"),
    cronExpr,
    timezone: nullableText(v.timezone, "timezone", 64),
    catchUpOnWake: flag(v.catchUpOnWake, "catchUpOnWake"),
    includeGit: flag(v.includeGit, "includeGit"),
    delivery: deliveryConfig(v.delivery),
  }
}

export function leadPatch(value: unknown): LeadPatch {
  const v = (value ?? {}) as Record<string, unknown>
  const commentUrl = nullableText(v.commentUrl, "commentUrl", 2048)
  if (commentUrl && !/^https?:\/\//i.test(commentUrl)) fail("commentUrl must be http(s)")
  return {
    videoCreated: flag(v.videoCreated, "videoCreated"),
    commented: flag(v.commented, "commented"),
    skipped: flag(v.skipped, "skipped"),
    actualComment: nullableText(v.actualComment, "actualComment", 4000),
    commentUrl,
    projectId: v.projectId === undefined || v.projectId === null ? (v.projectId as null | undefined) : id(v.projectId, "projectId"),
    notes: nullableText(v.notes, "notes", 4000),
  }
}

export function localLlmProviderId(value: unknown): LocalLlmProviderId {
  return LOCAL_LLM_PROVIDERS.includes(value as LocalLlmProviderId)
    ? (value as LocalLlmProviderId)
    : fail("Invalid model provider")
}

export function saveLocalProviderInput(value: unknown): {
  provider: LocalLlmProviderId
  apiKey?: string | null
  enabledModels?: string[]
} {
  const v = (value ?? {}) as Record<string, unknown>
  const provider = localLlmProviderId(v.provider)
  let apiKey: string | null | undefined = undefined
  if (v.apiKey !== undefined) {
    if (v.apiKey === null) apiKey = null
    else if (typeof v.apiKey === "string") {
      if (v.apiKey.length > 512) fail("API key is too long")
      apiKey = v.apiKey
    } else {
      fail("Invalid apiKey")
    }
  }
  let enabledModels: string[] | undefined = undefined
  if (v.enabledModels !== undefined) {
    if (!Array.isArray(v.enabledModels) || v.enabledModels.length > 20) fail("Invalid enabledModels")
    enabledModels = v.enabledModels.map((item) => {
      if (typeof item !== "string" || item.trim().length === 0 || item.length > 128) fail("Invalid model id")
      return item.trim()
    })
  }
  return { provider, apiKey, enabledModels }
}

export function optionalAuthToken(value: unknown): string | null {
  if (value === null || value === undefined || value === "") return null
  if (typeof value !== "string" || value.length > 8192) fail("Invalid session token")
  return value
}

export function cliProviderId(value: unknown): ProviderId {
  return PROVIDERS.includes(value as ProviderId) ? (value as ProviderId) : fail("Invalid CLI provider")
}

export function saveCliProviderInput(value: unknown): { provider: ProviderId; enabledModels: string[] } {
  const v = (value ?? {}) as Record<string, unknown>
  const provider = cliProviderId(v.provider)
  if (!Array.isArray(v.enabledModels) || v.enabledModels.length > 20) fail("Invalid enabledModels")
  const enabledModels = v.enabledModels.map((item) => {
    if (typeof item !== "string" || item.trim().length === 0 || item.length > 128) fail("Invalid model id")
    return item.trim()
  })
  return { provider, enabledModels }
}

export function optionalModelId(value: unknown): string | undefined {
  if (value === undefined || value === null || value === "") return undefined
  if (typeof value !== "string" || value.length > 128) fail("Invalid model id")
  return value.trim()
}

export function localSessionId(value: unknown): string {
  return typeof value === "string" && LOCAL_SESSION_ID.test(value) ? value : fail("Invalid sessionId")
}

export function startLocalTurnInput(value: unknown): StartLocalTurnInput {
  const v = (value ?? {}) as Record<string, unknown>
  const projectId = id(v.projectId, "projectId")
  const sessionId = v.sessionId === undefined || v.sessionId === null ? undefined : localSessionId(v.sessionId)
  const providerId = cliProviderId(v.providerId)
  const model = text(v.model, "model", 128)!
  const effort =
    v.effort === undefined || v.effort === null || v.effort === ""
      ? undefined
      : typeof v.effort === "string" && ["low", "medium", "high", "xhigh", "max"].includes(v.effort)
        ? v.effort
        : fail("Invalid effort")
  const prompt = text(v.prompt, "prompt", 64_000)!

  let images: LocalTurnImageInput[] | undefined
  if (v.images !== undefined) {
    if (!Array.isArray(v.images) || v.images.length > 8) fail("Too many images (max 8)")
    images = v.images.map((raw) => {
      const obj = (raw ?? {}) as Record<string, unknown>
      const mimeType = typeof obj.mimeType === "string" ? obj.mimeType.trim() : ""
      const dataBase64 = typeof obj.dataBase64 === "string" ? obj.dataBase64.trim() : ""
      if (!/^image\/(png|jpeg|jpg|webp|gif)$/i.test(mimeType)) fail("Unsupported image mimeType")
      if (!dataBase64 || dataBase64.length > 16 * 1024 * 1024) fail("Invalid image data")
      const name = typeof obj.name === "string" ? obj.name.slice(0, 128) : undefined
      return { name, mimeType, dataBase64 }
    })
  }

  const userAssets = Array.isArray(v.userAssets) ? v.userAssets.slice(0, 16) : undefined
  const selectionContext =
    v.selectionContext && typeof v.selectionContext === "object" && !Array.isArray(v.selectionContext)
      ? (v.selectionContext as Record<string, unknown>)
      : undefined

  return {
    projectId,
    sessionId,
    providerId,
    model,
    effort,
    prompt,
    images,
    userAssets,
    selectionContext,
  }
}
