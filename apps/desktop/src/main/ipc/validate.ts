// Validation for values arriving from the renderer. The renderer is a remote page,
// so every IPC argument is treated as untrusted input.

import type { ProviderId } from "../agents/types"
import type { AutomationInput, LeadPatch } from "../ledger/store"
import { LOCAL_PROVIDERS, type LocalLlmProviderId } from "../models/catalog"

const PROVIDERS: readonly ProviderId[] = ["agy", "claude-code"]
const LOCAL_LLM_PROVIDERS: readonly LocalLlmProviderId[] = LOCAL_PROVIDERS.map((p) => p.id)
const DAY = /^\d{4}-\d{2}-\d{2}$/
const ID = /^[A-Za-z0-9-]{1,64}$/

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

export function automationInput(value: unknown): AutomationInput {
  const v = (value ?? {}) as Record<string, unknown>
  const providerId = PROVIDERS.includes(v.providerId as ProviderId) ? (v.providerId as ProviderId) : fail("Invalid providerId")
  if (v.kind !== "leads") fail("Invalid kind")
  const timeoutSec = v.timeoutSec === undefined ? undefined : v.timeoutSec
  if (timeoutSec !== undefined && !(typeof timeoutSec === "number" && Number.isInteger(timeoutSec) && timeoutSec >= 60 && timeoutSec <= 3600)) {
    fail("timeoutSec must be 60–3600")
  }
  return {
    id: v.id === undefined ? undefined : id(v.id),
    name: text(v.name, "name", 100)!,
    kind: "leads",
    providerId,
    prompt: text(v.prompt, "prompt", 8000)!,
    model: nullableText(v.model, "model", 100) ?? null,
    timeoutSec: timeoutSec as number | undefined,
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
