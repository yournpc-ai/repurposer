import { execFile, spawn } from "node:child_process"
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { promisify } from "node:util"

import type { AgentRunner } from "../agents/runner"
import { agentEnv } from "../agents/shellEnv"
import type { ProviderId, ProviderStatus } from "../agents/types"
import type { ProviderTestResult } from "./store"

const execFileAsync = promisify(execFile)

export type CliEffortLevel = "low" | "medium" | "high" | "xhigh" | "max"

export interface CliModelOption {
  id: string
  name: string
  description: string
  speed: number
  quality: number
  /** Exact reasoning effort tiers reported by the CLI for this model family (empty/omitted if fixed). */
  efforts?: CliEffortLevel[]
  /** Maps each supported effort tier to the concrete CLI model ID (e.g. high -> gemini-4-neon-high). */
  effortModelIds?: Partial<Record<CliEffortLevel, string>>
}

export interface CliQuotaWindow {
  label: string
  remainingPct: number
  resetsAt?: string
}

export interface CliQuotaBucket {
  group: string
  windows: CliQuotaWindow[]
}

export interface CliProviderView {
  id: ProviderId
  name: string
  scanned: boolean
  installed: boolean
  path?: string
  version?: string
  enabledModels: string[]
  availableModels: CliModelOption[]
  quotas?: CliQuotaBucket[]
  lastTest: ProviderTestResult | null
  loginCommand: string
  installUrl: string
}

export interface EnabledCliModel {
  id: string // "cli:<provider>:<model>"
  provider: ProviderId
  providerName: string
  model: string
  name: string
  description: string
  speed: number
  quality: number
  efforts?: CliEffortLevel[]
  quota?: CliQuotaBucket
}

interface StoredCliConfig {
  authorized?: boolean
  providers: Partial<
    Record<
      ProviderId,
      {
        enabledModels?: string[]
        customized?: boolean
        lastTest?: ProviderTestResult
      }
    >
  >
}

const MODEL_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,127}$/

const EFFORT_ORDER: readonly CliEffortLevel[] = ["low", "medium", "high", "xhigh", "max"]

const AGY_CURATED_DEFAULTS: readonly CliModelOption[] = [
  {
    id: "gemini-4-neon-high",
    name: "Gemini Neon",
    description: "Antigravity subscription · Deep creative reasoning",
    speed: 3.5,
    quality: 5,
    efforts: ["low", "medium", "high", "xhigh"],
    effortModelIds: {
      low: "gemini-4-neon-low",
      medium: "gemini-4-neon-medium",
      high: "gemini-4-neon-high",
      xhigh: "gemini-4-neon-xhigh",
    },
  },
  {
    id: "gemini-4-carbon-medium",
    name: "Gemini Carbon",
    description: "Antigravity subscription · Fast & balanced",
    speed: 4.5,
    quality: 4.5,
    efforts: ["low", "medium", "high"],
    effortModelIds: {
      low: "gemini-4-carbon-low",
      medium: "gemini-4-carbon-medium",
      high: "gemini-4-carbon-high",
    },
  },
  {
    id: "gemini-helium-high",
    name: "Gemini Helium",
    description: "Antigravity subscription · High speed",
    speed: 5,
    quality: 4,
    efforts: ["low", "medium", "high", "xhigh"],
    effortModelIds: {
      low: "gemini-helium-low",
      medium: "gemini-helium-medium",
      high: "gemini-helium-high",
      xhigh: "gemini-helium-xhigh",
    },
  },
  {
    id: "claude-opus-5-5-high",
    name: "Claude Opus 5.5",
    description: "Antigravity subscription · Flagship writing & craft",
    speed: 3,
    quality: 5,
    efforts: ["low", "medium", "high"],
    effortModelIds: {
      low: "claude-opus-5-5-low",
      medium: "claude-opus-5-5-medium",
      high: "claude-opus-5-5-high",
    },
  },
  {
    id: "claude-sonnet-5-5-high",
    name: "Claude Sonnet 5.5",
    description: "Antigravity subscription · Sharp & responsive",
    speed: 4.5,
    quality: 4.5,
    efforts: ["low", "medium", "high"],
    effortModelIds: {
      low: "claude-sonnet-5-5-low",
      medium: "claude-sonnet-5-5-medium",
      high: "claude-sonnet-5-5-high",
    },
  },
]

const CLAUDE_CURATED_DEFAULTS: readonly CliModelOption[] = [
  { id: "sonnet", name: "Claude Sonnet", description: "Claude Code subscription · Balanced", speed: 4.5, quality: 4.5, efforts: ["low", "medium", "high"] },
  { id: "opus", name: "Claude Opus", description: "Claude Code subscription · Deepest reasoning", speed: 3, quality: 5, efforts: ["low", "medium", "high"] },
]

const AUTO_ENABLE_BY_PROVIDER: Record<ProviderId, readonly string[]> = {
  agy: ["gemini-4-neon-high", "gemini-4-carbon-medium"],
  "claude-code": [],
}

const EFFORT_SUFFIX_RE = /-(low|medium|high|xhigh|max)$/i
const EFFORT_LABEL_RE = /\s*\((low|medium|high|xhigh|max)\)\s*$/i

/**
 * Parses `agy models` output (space-padded or tab-separated) and collapses effort variants
 * (e.g. `gemini-4-neon-low/medium/high/xhigh`) into unique model families carrying their
 * exact CLI-reported effort tiers.
 */
export function parseAgyModelsOutput(stdout: string): CliModelOption[] {
  const curatedById = new Map(AGY_CURATED_DEFAULTS.map((m) => [m.id, m]))
  const curatedByName = new Map(AGY_CURATED_DEFAULTS.map((m) => [m.name.toLowerCase(), m]))
  const families = new Map<string, CliModelOption>()
  const seenIds = new Set<string>()

  for (const rawLine of stdout.split(/\r?\n/)) {
    // Strip ANSI / spinner carriage returns (e.g. "⠋ Fetching...\r...")
    const cleanLine = rawLine.replace(/\r/g, "\n").split("\n").pop()?.trim() ?? ""
    if (!cleanLine || cleanLine.startsWith("Fetching")) continue
    const cols = cleanLine.split(/\t+|\s{2,}/)
    const id = cols[0]?.trim()
    if (!id || !MODEL_ID_RE.test(id) || seenIds.has(id)) continue
    seenIds.add(id)

    const rawLabel = cols.slice(1).join(" ").trim() || id
    const idEffortMatch = id.match(EFFORT_SUFFIX_RE)
    const labelEffortMatch = rawLabel.match(EFFORT_LABEL_RE)
    const effort = (idEffortMatch?.[1] ?? labelEffortMatch?.[1])?.toLowerCase() as CliEffortLevel | undefined

    const familyKey = effort ? id.replace(EFFORT_SUFFIX_RE, "") : id
    const cleanName = effort ? rawLabel.replace(EFFORT_LABEL_RE, "").trim() : rawLabel
    const curated = curatedById.get(id) ?? curatedByName.get(cleanName.toLowerCase())

    const existing = families.get(familyKey)
    if (!existing) {
      families.set(familyKey, {
        id,
        name: curated?.name ?? cleanName,
        description: curated?.description ?? "Antigravity subscription",
        speed: curated?.speed ?? (/flash|low|helium|carbon/i.test(id) ? 4.5 : 3.5),
        quality: curated?.quality ?? (/opus|neon|pro|xhigh|high/i.test(id) ? 5 : 4),
        efforts: effort ? [effort] : undefined,
        effortModelIds: effort ? { [effort]: id } : undefined,
      })
    } else if (effort) {
      const map = existing.effortModelIds ?? {}
      map[effort] = id
      existing.effortModelIds = map
      existing.efforts = EFFORT_ORDER.filter((lvl) => Boolean(map[lvl]))
      // Prefer curated canonical default ID if encountered in this family.
      if (curatedById.has(id)) {
        existing.id = id
      }
    }
  }
  return Array.from(families.values())
}

const QUOTA_CACHE_TTL_MS = 60_000

function normalizeWindowLabel(raw: string): string {
  const trimmed = raw.trim()
  if (/five\s*hour/i.test(trimmed)) return "5h limit"
  if (/weekly/i.test(trimmed)) return "Weekly limit"
  if (/daily/i.test(trimmed)) return "Daily limit"
  if (/monthly/i.test(trimmed)) return "Monthly limit"
  return trimmed.replace(/\s+remaining$/i, "").trim() || trimmed
}

function windowSortRank(label: string): number {
  if (/5h/i.test(label)) return 0
  if (/daily/i.test(label)) return 1
  if (/week|7d/i.test(label)) return 2
  if (/month/i.test(label)) return 3
  return 4
}

/** Parses `agy usage` tab-separated or space-padded quota output (`<group>  <window>  <pct>%  [reset]`). */
export function parseAgyUsageOutput(stdout: string): CliQuotaBucket[] {
  const byGroup = new Map<string, CliQuotaBucket>()
  for (const rawLine of stdout.split(/\r?\n/)) {
    const line = rawLine.replace(/\r/g, "\n").split("\n").pop()?.trim() ?? ""
    if (!line || line.startsWith("Fetching") || /^Quota:?$/i.test(line)) continue
    const cols = line.split(/\t+|\s{2,}/)
    if (cols.length < 3) continue
    const group = cols[0]?.trim()
    const windowLabel = normalizeWindowLabel(cols[1] ?? "")
    const pctMatch = (cols[2]?.trim() ?? "").match(/^(\d+(?:\.\d+)?)%$/)
    if (!group || !windowLabel || !pctMatch) continue
    const remainingPct = Math.max(0, Math.min(100, Math.round(Number(pctMatch[1]))))
    const resetsAt = cols[3]?.trim() || undefined

    const bucket = byGroup.get(group) ?? { group, windows: [] }
    const existing = bucket.windows.find((w) => w.label === windowLabel)
    if (existing) {
      existing.remainingPct = remainingPct
      existing.resetsAt = resetsAt
    } else {
      bucket.windows.push({ label: windowLabel, remainingPct, resetsAt })
    }
    byGroup.set(group, bucket)
  }
  for (const bucket of byGroup.values()) {
    bucket.windows.sort((a, b) => windowSortRank(a.label) - windowSortRank(b.label))
  }
  return Array.from(byGroup.values())
}

/** Maps a specific Antigravity model ID to its corresponding quota bucket (Gemini vs Claude/GPT). */
export function matchQuotaForModel(modelId: string, quotas: readonly CliQuotaBucket[]): CliQuotaBucket | undefined {
  if (!quotas.length) return undefined
  const isClaudeOrGpt = /\b(claude|gpt|opus|sonnet|haiku|o1|o3|o4)\b/i.test(modelId) || /claude|gpt/i.test(modelId)
  if (isClaudeOrGpt) {
    return quotas.find((q) => /claude|gpt/i.test(q.group))
  }
  return quotas.find((q) => /gemini/i.test(q.group)) ?? quotas[0]
}

function readJson<T>(filePath: string, fallback: T): T {
  if (!existsSync(filePath)) return fallback
  try {
    return JSON.parse(readFileSync(filePath, "utf8")) as T
  } catch {
    return fallback
  }
}

function writePrivateJson(filePath: string, payload: unknown): void {
  mkdirSync(dirname(filePath), { recursive: true, mode: 0o700 })
  writeFileSync(filePath, JSON.stringify(payload, null, 2), { mode: 0o600 })
  try {
    chmodSync(filePath, 0o600)
  } catch {
    // Best-effort
  }
}

export interface LocalCliModelStoreOptions {
  dataDir: string
  workRoot: string
  runner: AgentRunner
  shellEnv: () => Promise<Record<string, string>>
  onChanged?: () => void
}

/**
 * Discovers installed subscription CLIs (Antigravity `agy`, Claude Code), lists their
 * subscription models without requiring any API key, and runs one-click connectivity tests.
 */
export class LocalCliModelStore {
  private readonly configPath: string
  private readonly workRoot: string
  private readonly runner: AgentRunner
  private readonly shellEnv: () => Promise<Record<string, string>>
  private readonly onChanged?: () => void
  private cachedModels = new Map<ProviderId, CliModelOption[]>()
  private cachedStatuses = new Map<ProviderId, ProviderStatus>()
  private cachedQuotas = new Map<ProviderId, { fetchedAt: number; buckets: CliQuotaBucket[] }>()

  constructor(options: LocalCliModelStoreOptions) {
    this.configPath = join(options.dataDir, "local-cli-models.json")
    this.workRoot = options.workRoot
    this.runner = options.runner
    this.shellEnv = options.shellEnv
    this.onChanged = options.onChanged
  }

  private loadConfig(): StoredCliConfig {
    const raw = readJson<StoredCliConfig>(this.configPath, { authorized: false, providers: {} })
    const providers = raw && typeof raw.providers === "object" && raw.providers ? raw.providers : {}
    // Backward compatibility: existing configs that already saved provider state count as authorized.
    const authorized =
      typeof raw?.authorized === "boolean" ? raw.authorized : Object.keys(providers).length > 0
    return { authorized, providers }
  }

  private unscannedViews(): CliProviderView[] {
    const ids: ProviderId[] = ["agy", "claude-code"]
    return ids.map((id) => ({
      id,
      name: id === "agy" ? "Antigravity" : "Claude Code",
      scanned: false,
      installed: false,
      enabledModels: [],
      availableModels: id === "agy" ? [...AGY_CURATED_DEFAULTS] : [...CLAUDE_CURATED_DEFAULTS],
      lastTest: null,
      loginCommand: id === "agy" ? "agy login" : "claude login",
      installUrl: id === "agy" ? "https://antigravity.google" : "https://docs.anthropic.com/en/docs/claude-code",
    }))
  }

  private async discoverAgyQuotas(binaryPath: string, forceRefresh = false): Promise<CliQuotaBucket[]> {
    const cached = this.cachedQuotas.get("agy")
    if (!forceRefresh && cached && Date.now() - cached.fetchedAt < QUOTA_CACHE_TTL_MS) {
      return cached.buckets
    }
    try {
      const env = agentEnv(await this.shellEnv(), process.env, ["AGY_", "GEMINI_", "GOOGLE_"])
      const { stdout } = await execFileAsync(binaryPath, ["usage"], { env, timeout: 10_000, maxBuffer: 64 * 1024 })
      const buckets = parseAgyUsageOutput(stdout)
      if (buckets.length > 0) {
        this.cachedQuotas.set("agy", { fetchedAt: Date.now(), buckets })
        return buckets
      }
    } catch {
      // Non-fatal: user may not be signed in or offline.
    }
    return cached?.buckets ?? []
  }

  /** Clears cached CLI quotas after a turn finishes so UI refreshes live remaining percentages. */
  invalidateQuotas(providerId: ProviderId = "agy"): void {
    this.cachedQuotas.delete(providerId)
    this.onChanged?.()
  }

  /**
   * Resolves a canonical family model ID + requested reasoning effort to the exact
   * CLI model variant ID (e.g. `gemini-4-neon-high` + `xhigh` -> `gemini-4-neon-xhigh`).
   * Clamps to the closest supported effort tier if the requested tier doesn't exist.
   */
  resolveModelForEffort(providerId: ProviderId, modelId: string | undefined, effort: string | undefined): {
    model: string | undefined
    effort: string | undefined
  } {
    if (!modelId) return { model: modelId, effort }
    const available =
      this.cachedModels.get(providerId) ??
      (providerId === "agy" ? [...AGY_CURATED_DEFAULTS] : [...CLAUDE_CURATED_DEFAULTS])
    const family = available.find(
      (m) => m.id === modelId || (m.effortModelIds && Object.values(m.effortModelIds).includes(modelId)),
    )
    if (!family?.efforts || family.efforts.length === 0) {
      return { model: modelId, effort: undefined }
    }
    if (!effort) return { model: modelId, effort: undefined }
    const reqIdx = EFFORT_ORDER.indexOf(effort.toLowerCase() as CliEffortLevel)
    if (reqIdx < 0) return { model: modelId, effort: undefined }
    // Pick exact match or clamp to nearest supported tier in EFFORT_ORDER.
    let best = family.efforts[0]!
    let bestDist = Infinity
    for (const candidate of family.efforts) {
      const dist = Math.abs(EFFORT_ORDER.indexOf(candidate) - reqIdx)
      if (dist < bestDist) {
        best = candidate
        bestDist = dist
      }
    }
    const concreteId = family.effortModelIds?.[best] ?? modelId
    return { model: concreteId, effort: best }
  }

  private async discoverAgyModels(binaryPath: string): Promise<CliModelOption[]> {
    try {
      const env = agentEnv(await this.shellEnv(), process.env, ["AGY_", "GEMINI_", "GOOGLE_"])
      const { stdout } = await execFileAsync(binaryPath, ["models"], { env, timeout: 12_000, maxBuffer: 256 * 1024 })
      const parsed = parseAgyModelsOutput(stdout)
      if (parsed.length > 0) {
        // Put curated top models first so the picker & Settings stay concise and scannable.
        const curatedOrder = new Map(AGY_CURATED_DEFAULTS.map((m, i) => [m.id, i]))
        parsed.sort((a, b) => (curatedOrder.get(a.id) ?? 999) - (curatedOrder.get(b.id) ?? 999))
        return parsed.slice(0, 12)
      }
    } catch {
      // Fall back to curated defaults if `agy models` times out or user isn't logged in yet.
    }
    return [...AGY_CURATED_DEFAULTS]
  }

  async listProviders(forceRefresh = false): Promise<CliProviderView[]> {
    const cfg = this.loadConfig()
    if (!cfg.authorized && !forceRefresh) {
      return this.unscannedViews()
    }
    let cfgDirty = false
    if (!cfg.authorized && forceRefresh) {
      cfg.authorized = true
      cfgDirty = true
    }
    const ids: ProviderId[] = ["agy", "claude-code"]
    const views: CliProviderView[] = []

    for (const id of ids) {
      let status = this.cachedStatuses.get(id)
      if (!status || forceRefresh) {
        status = await this.runner.detect(id)
        this.cachedStatuses.set(id, status)
      }
      let available = this.cachedModels.get(id)
      if (!available || forceRefresh) {
        available =
          id === "agy"
            ? status.installed && status.path
              ? await this.discoverAgyModels(status.path)
              : [...AGY_CURATED_DEFAULTS]
            : [...CLAUDE_CURATED_DEFAULTS]
        this.cachedModels.set(id, available)
      }

      const saved = cfg.providers[id] ?? {}
      // Zero-config UX: auto-enable curated Antigravity Gemini models once the user authorizes scanning,
      // unless the user has explicitly customized their selection.
      if (status.installed && !saved.customized && (!saved.enabledModels || saved.enabledModels.length === 0)) {
        const autoIds = AUTO_ENABLE_BY_PROVIDER[id].filter((mid) => available!.some((m) => m.id === mid))
        if (autoIds.length > 0) {
          saved.enabledModels = autoIds
          cfg.providers[id] = saved
          cfgDirty = true
        }
      }

      const enabledModels = Array.isArray(saved.enabledModels)
        ? saved.enabledModels.filter((m) => typeof m === "string" && MODEL_ID_RE.test(m))
        : []

      const quotas =
        id === "agy" && status.installed && status.path
          ? await this.discoverAgyQuotas(status.path, forceRefresh)
          : undefined

      views.push({
        id,
        name: id === "agy" ? "Antigravity" : "Claude Code",
        scanned: true,
        installed: status.installed,
        path: status.path,
        version: status.version,
        enabledModels,
        availableModels: available,
        quotas: quotas && quotas.length > 0 ? quotas : undefined,
        lastTest: saved.lastTest ?? null,
        loginCommand: id === "agy" ? "agy login" : "claude login",
        installUrl: id === "agy" ? "https://antigravity.google" : "https://docs.anthropic.com/en/docs/claude-code",
      })
    }

    if (cfgDirty) {
      writePrivateJson(this.configPath, cfg)
      this.onChanged?.()
    }
    return views
  }

  async listEnabledModels(): Promise<EnabledCliModel[]> {
    const cfg = this.loadConfig()
    if (!cfg.authorized) return []
    const providers = await this.listProviders(false)
    const out: EnabledCliModel[] = []
    for (const p of providers) {
      if (!p.scanned || !p.installed) continue
      const byId = new Map(p.availableModels.map((m) => [m.id, m]))
      for (const modelId of p.enabledModels) {
        const known = byId.get(modelId)
        out.push({
          id: `cli:${p.id}:${modelId}`,
          provider: p.id,
          providerName: p.id === "agy" ? "Antigravity" : "Claude Code",
          model: modelId,
          name: known?.name ?? modelId,
          description: known?.description ?? `${p.name} · 0 credits`,
          speed: known?.speed ?? 4,
          quality: known?.quality ?? 4.5,
          efforts: known?.efforts,
          quota: p.quotas ? matchQuotaForModel(modelId, p.quotas) : undefined,
        })
      }
    }
    return out
  }

  async hasAnyEnabledCliModel(): Promise<boolean> {
    return (await this.listEnabledModels()).length > 0
  }

  async saveProvider(input: { provider: ProviderId; enabledModels: string[] }): Promise<CliProviderView> {
    const cfg = this.loadConfig()
    cfg.authorized = true
    const cleaned = Array.from(
      new Set(input.enabledModels.map((m) => m.trim()).filter((m) => MODEL_ID_RE.test(m))),
    ).slice(0, 12)
    cfg.providers[input.provider] = {
      ...(cfg.providers[input.provider] ?? {}),
      enabledModels: cleaned,
      customized: true,
    }
    writePrivateJson(this.configPath, cfg)
    this.onChanged?.()
    const views = await this.listProviders(false)
    return views.find((v) => v.id === input.provider)!
  }

  /** Runs a lightweight one-click verification turn through the installed CLI. */
  async testProvider(providerId: ProviderId, model?: string): Promise<ProviderTestResult> {
    const views = await this.listProviders(false)
    const target = views.find((v) => v.id === providerId)
    if (!target?.installed) {
      return {
        ok: false,
        latencyMs: 0,
        checkedAt: new Date().toISOString(),
        error: `${providerId} CLI is not installed on this machine`,
      }
    }
    const chosenModel = model || target.enabledModels[0] || target.availableModels[0]?.id
    mkdirSync(this.workRoot, { recursive: true, mode: 0o700 })
    const started = Date.now()
    const handle = this.runner.run(
      {
        provider: providerId,
        prompt: "Reply with the single word OK.",
        cwd: this.workRoot,
        access: "chat",
        model: chosenModel,
        timeoutSec: 45,
      },
      () => undefined,
    )
    const outcome = await handle.done
    const latencyMs = Math.max(1, Date.now() - started)
    const result: ProviderTestResult =
      outcome.status === "succeeded"
        ? { ok: true, latencyMs, checkedAt: new Date().toISOString() }
        : { ok: false, latencyMs, checkedAt: new Date().toISOString(), error: outcome.error ?? `Status: ${outcome.status}` }

    const cfg = this.loadConfig()
    cfg.providers[providerId] = { ...(cfg.providers[providerId] ?? {}), lastTest: result }
    writePrivateJson(this.configPath, cfg)
    this.cachedQuotas.delete(providerId)
    this.onChanged?.()
    return result
  }

  /** Opens macOS Terminal to run the official CLI sign-in flow (`agy login` / `claude login`). */
  launchLogin(providerId: ProviderId): void {
    const cmd = providerId === "agy" ? "agy login" : "claude login"
    if (process.platform === "darwin") {
      // Uses macOS Terminal AppleScript cleanly with fixed allowlisted command only.
      const child = spawn(
        "osascript",
        ["-e", `tell application "Terminal" to do script "${cmd}"`, "-e", 'tell application "Terminal" to activate'],
        { stdio: "ignore", detached: true },
      )
      child.unref()
    }
  }
}
