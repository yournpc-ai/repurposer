import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"

import {
  LOCAL_PROVIDERS,
  buildProviderAuthHeaders,
  formatLocalModelId,
  getProviderSpec,
  isAllowedProviderUrl,
  maskApiKey,
  type LocalLlmProviderId,
  type LocalModelSpec,
} from "./catalog"

export interface SecretCipher {
  isAvailable(): boolean
  encrypt(plaintext: string): string
  decrypt(encoded: string): string
}

export interface ProviderTestResult {
  ok: boolean
  latencyMs: number
  checkedAt: string
  error?: string
}

export interface LocalProviderView {
  id: LocalLlmProviderId
  name: string
  baseUrl: string
  keyPlaceholder: string
  hasKey: boolean
  keyHint: string | null
  enabledModels: string[]
  availableModels: readonly LocalModelSpec[]
  lastTest: ProviderTestResult | null
}

export interface EnabledLocalModel {
  id: string // "local:<provider>:<model>"
  provider: LocalLlmProviderId
  providerName: string
  model: string
  name: string
  description: string
  speed: number
  quality: number
}

interface StoredConfigFile {
  providers: Partial<
    Record<
      LocalLlmProviderId,
      {
        enabledModels?: string[]
        keyHint?: string
        lastTest?: ProviderTestResult
      }
    >
  >
}

interface StoredSecretsFile {
  keys: Partial<Record<LocalLlmProviderId, string>>
}

const MODEL_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,127}$/

function writePrivateJson(filePath: string, payload: unknown): void {
  mkdirSync(dirname(filePath), { recursive: true, mode: 0o700 })
  writeFileSync(filePath, JSON.stringify(payload, null, 2), { mode: 0o600 })
  try {
    chmodSync(filePath, 0o600)
  } catch {
    // Best-effort on non-POSIX filesystems.
  }
}

function readJson<T>(filePath: string, fallback: T): T {
  if (!existsSync(filePath)) return fallback
  try {
    return JSON.parse(readFileSync(filePath, "utf8")) as T
  } catch {
    return fallback
  }
}

export interface LocalProviderStoreOptions {
  dataDir: string
  cipher: SecretCipher
  fetchImpl?: typeof fetch
  onChanged?: () => void
}

/**
 * Manages user-owned API keys (encrypted in OS Keychain via safeStorage) and enabled models.
 * Plaintext keys never leave the main process and are never returned to the renderer.
 */
export class LocalProviderStore {
  private readonly configPath: string
  private readonly secretsPath: string
  private readonly cipher: SecretCipher
  private readonly fetchImpl: typeof fetch
  private readonly onChanged?: () => void

  constructor(options: LocalProviderStoreOptions) {
    this.configPath = join(options.dataDir, "local-providers.json")
    this.secretsPath = join(options.dataDir, "local-provider-keys.json")
    this.cipher = options.cipher
    this.fetchImpl = options.fetchImpl ?? fetch
    this.onChanged = options.onChanged
  }

  private loadConfig(): StoredConfigFile {
    const raw = readJson<StoredConfigFile>(this.configPath, { providers: {} })
    return { providers: raw && typeof raw.providers === "object" && raw.providers ? raw.providers : {} }
  }

  private loadSecrets(): StoredSecretsFile {
    const raw = readJson<StoredSecretsFile>(this.secretsPath, { keys: {} })
    return { keys: raw && typeof raw.keys === "object" && raw.keys ? raw.keys : {} }
  }

  listProviders(): LocalProviderView[] {
    const cfg = this.loadConfig()
    const secrets = this.loadSecrets()
    return LOCAL_PROVIDERS.map((spec) => {
      const saved = cfg.providers[spec.id]
      const hasKey = Boolean(secrets.keys[spec.id])
      const enabledModels = Array.isArray(saved?.enabledModels)
        ? saved.enabledModels.filter((m) => typeof m === "string" && MODEL_ID_RE.test(m))
        : []
      return {
        id: spec.id,
        name: spec.name,
        baseUrl: spec.baseUrl,
        keyPlaceholder: spec.keyPlaceholder,
        hasKey,
        keyHint: hasKey ? (saved?.keyHint ?? "••••") : null,
        enabledModels,
        availableModels: spec.models,
        lastTest: saved?.lastTest ?? null,
      }
    })
  }

  listEnabledModels(): EnabledLocalModel[] {
    const out: EnabledLocalModel[] = []
    for (const provider of this.listProviders()) {
      if (!provider.hasKey) continue
      const byId = new Map(provider.availableModels.map((m) => [m.id, m]))
      for (const modelId of provider.enabledModels) {
        const known = byId.get(modelId)
        out.push({
          id: formatLocalModelId(provider.id, modelId),
          provider: provider.id,
          providerName: provider.name,
          model: modelId,
          name: known?.name ?? modelId,
          description: known?.description ?? `${provider.name} · Local key`,
          speed: known?.speed ?? 4,
          quality: known?.quality ?? 4,
        })
      }
    }
    return out
  }

  hasAnyConfiguredKey(): boolean {
    const secrets = this.loadSecrets()
    return LOCAL_PROVIDERS.some((p) => Boolean(secrets.keys[p.id]))
  }

  /** Internal only (main process forwarder & connectivity test). Never exposed over IPC. */
  getSecretKey(providerId: LocalLlmProviderId): string | null {
    const secrets = this.loadSecrets()
    const encoded = secrets.keys[providerId]
    if (!encoded) return null
    try {
      return this.cipher.decrypt(encoded)
    } catch {
      return null
    }
  }

  saveProvider(input: {
    provider: LocalLlmProviderId
    apiKey?: string | null
    enabledModels?: string[]
  }): LocalProviderView {
    const spec = getProviderSpec(input.provider)
    if (!spec) throw new Error("Unknown provider")

    const cfg = this.loadConfig()
    const secrets = this.loadSecrets()
    const prev = cfg.providers[spec.id] ?? {}

    if (input.apiKey !== undefined) {
      if (input.apiKey === null || input.apiKey.trim() === "") {
        delete secrets.keys[spec.id]
        delete prev.keyHint
        delete prev.lastTest
        writePrivateJson(this.secretsPath, secrets)
      } else {
        const trimmed = input.apiKey.trim()
        if (trimmed.length > 512) throw new Error("API key is too long")
        if (!this.cipher.isAvailable()) {
          throw new Error("System keychain encryption is unavailable on this machine")
        }
        secrets.keys[spec.id] = this.cipher.encrypt(trimmed)
        prev.keyHint = maskApiKey(trimmed)
        delete prev.lastTest
        // Default-enable the provider's primary model on first key save if none selected yet.
        if (!prev.enabledModels?.length && input.enabledModels === undefined && spec.models[0]) {
          prev.enabledModels = [spec.models[0].id]
        }
        writePrivateJson(this.secretsPath, secrets)
      }
    }

    if (input.enabledModels !== undefined) {
      const cleaned = Array.from(
        new Set(input.enabledModels.map((m) => m.trim()).filter((m) => MODEL_ID_RE.test(m))),
      ).slice(0, 20)
      prev.enabledModels = cleaned
    }

    cfg.providers[spec.id] = prev
    writePrivateJson(this.configPath, cfg)
    this.onChanged?.()
    return this.listProviders().find((p) => p.id === spec.id)!
  }

  /** Performs a real lightweight connectivity check against the provider's allowlisted endpoint. */
  async testProvider(providerId: LocalLlmProviderId): Promise<ProviderTestResult> {
    const spec = getProviderSpec(providerId)
    if (!spec) throw new Error("Unknown provider")
    const key = this.getSecretKey(providerId)
    if (!key) {
      return {
        ok: false,
        latencyMs: 0,
        checkedAt: new Date().toISOString(),
        error: "No API key saved for this provider",
      }
    }

    const url = `${spec.baseUrl}${spec.testPath}`
    if (!isAllowedProviderUrl(providerId, url)) {
      throw new Error("Blocked non-allowlisted provider host")
    }

    const started = Date.now()
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), 15_000)
    let result: ProviderTestResult
    try {
      const isChatProbe = spec.testPath === "/chat/completions"
      const probeModel = this.listProviders().find((p) => p.id === providerId)?.enabledModels[0] ?? spec.models[0]?.id
      const res = await this.fetchImpl(url, {
        method: isChatProbe ? "POST" : "GET",
        headers: {
          ...buildProviderAuthHeaders(providerId, key),
          ...(isChatProbe ? { "Content-Type": "application/json" } : {}),
        },
        body: isChatProbe
          ? JSON.stringify({
              model: probeModel,
              messages: [{ role: "user", content: "ping" }],
              max_tokens: 1,
            })
          : undefined,
        signal: controller.signal,
      })
      const latencyMs = Math.max(1, Date.now() - started)
      if (res.ok) {
        result = { ok: true, latencyMs, checkedAt: new Date().toISOString() }
      } else {
        const text = await res.text().catch(() => "")
        const summary =
          res.status === 401 || res.status === 403
            ? `Authentication failed (HTTP ${res.status})`
            : `HTTP ${res.status}${text ? `: ${text.slice(0, 120).replace(/\s+/g, " ")}` : ""}`
        result = { ok: false, latencyMs, checkedAt: new Date().toISOString(), error: summary }
      }
    } catch (err) {
      const latencyMs = Math.max(1, Date.now() - started)
      const message =
        err instanceof Error && err.name === "AbortError"
          ? "Connection timed out (15s)"
          : err instanceof Error
            ? err.message
            : "Network error"
      result = { ok: false, latencyMs, checkedAt: new Date().toISOString(), error: message }
    } finally {
      clearTimeout(timer)
    }

    const cfg = this.loadConfig()
    cfg.providers[spec.id] = { ...(cfg.providers[spec.id] ?? {}), lastTest: result }
    writePrivateJson(this.configPath, cfg)
    this.onChanged?.()
    return result
  }
}
