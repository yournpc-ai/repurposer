import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"

import type { SecretCipher } from "../models/store"

interface CachedKeyEntry {
  keyId: string
  encryptedKey: string
  createdAt: string
}

interface StoredProjectKeys {
  projects: Record<string, CachedKeyEntry>
}

export interface ProjectMcpKeyStoreOptions {
  dataDir: string
  apiOrigin: string
  cipher: SecretCipher
  fetchImpl?: typeof fetch
}

/**
 * Automatically issues and Keychain-caches project-scoped MCP keys (`mcp_project_id`)
 * using the signed-in user's in-memory session Bearer token.
 * Keys never enter prompts, logs, or renderer state, and are revoked on sign-out.
 */
export class ProjectMcpKeyStore {
  private readonly storePath: string
  private readonly apiOrigin: string
  private readonly cipher: SecretCipher
  private readonly fetchImpl: typeof fetch
  private sessionToken: string | null = null
  private readonly inflight = new Map<string, Promise<string>>()

  constructor(options: ProjectMcpKeyStoreOptions) {
    this.storePath = join(options.dataDir, "project-mcp-keys.json")
    this.apiOrigin = options.apiOrigin.replace(/\/+$/, "")
    this.cipher = options.cipher
    this.fetchImpl = options.fetchImpl ?? fetch
  }

  syncAuth(token: string | null): void {
    const normalized = token?.trim() || null
    const wasSignedIn = Boolean(this.sessionToken)
    this.sessionToken = normalized
    if (wasSignedIn && !normalized) {
      void this.clearAll()
    }
  }

  private load(): StoredProjectKeys {
    if (!existsSync(this.storePath)) return { projects: {} }
    try {
      const parsed = JSON.parse(readFileSync(this.storePath, "utf8")) as StoredProjectKeys
      return { projects: parsed?.projects && typeof parsed.projects === "object" ? parsed.projects : {} }
    } catch {
      return { projects: {} }
    }
  }

  private save(data: StoredProjectKeys): void {
    mkdirSync(dirname(this.storePath), { recursive: true, mode: 0o700 })
    writeFileSync(this.storePath, JSON.stringify(data, null, 2), { mode: 0o600 })
    try {
      chmodSync(this.storePath, 0o600)
    } catch {
      // Best-effort on non-POSIX filesystems.
    }
  }

  getCachedKey(projectId: string): string | null {
    const entry = this.load().projects[projectId]
    if (!entry) return null
    try {
      return this.cipher.decrypt(entry.encryptedKey)
    } catch {
      return null
    }
  }

  invalidate(projectId: string): void {
    const data = this.load()
    if (data.projects[projectId]) {
      delete data.projects[projectId]
      this.save(data)
    }
  }

  async ensureKey(projectId: string): Promise<string> {
    const cached = this.getCachedKey(projectId)
    if (cached) return cached
    const pending = this.inflight.get(projectId)
    if (pending) return pending
    const task = this.issueKey(projectId).finally(() => {
      this.inflight.delete(projectId)
    })
    this.inflight.set(projectId, task)
    return task
  }

  private async revokeKeyId(keyId: string, token: string): Promise<void> {
    try {
      await this.fetchImpl(`${this.apiOrigin}/api/v1/api-keys/${encodeURIComponent(keyId)}`, {
        method: "DELETE",
        headers: { Authorization: `Bearer ${token}` },
      })
    } catch {
      // Best-effort revocation.
    }
  }

  private async issueKey(projectId: string): Promise<string> {
    const token = this.sessionToken
    if (!token) {
      throw new Error("Sign in to Rookie before running a local CLI editing session.")
    }
    if (!this.cipher.isAvailable()) {
      throw new Error("System keychain encryption is unavailable on this machine.")
    }

    const requestBody = JSON.stringify({
      name: `Rookie Desktop (${projectId.slice(0, 8)})`,
      mcp_project_id: projectId,
    })

    const sendCreate = () =>
      this.fetchImpl(`${this.apiOrigin}/api/v1/api-keys`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
        },
        body: requestBody,
      })

    let res = await sendCreate()
    // If user hit active key cap, recycle our oldest Desktop-issued project key and retry once.
    if (res.status === 400) {
      const data = this.load()
      const oldest = Object.entries(data.projects).sort((a, b) => a[1].createdAt.localeCompare(b[1].createdAt))[0]
      if (oldest) {
        await this.revokeKeyId(oldest[1].keyId, token)
        delete data.projects[oldest[0]]
        this.save(data)
        res = await sendCreate()
      }
    }

    if (!res.ok) {
      const text = await res.text().catch(() => "")
      throw new Error(`Could not issue project MCP key (HTTP ${res.status}): ${text.slice(0, 160)}`)
    }

    const payload = (await res.json()) as { id?: string; api_key?: string }
    if (!payload.id || !payload.api_key) {
      throw new Error("Server returned an incomplete project MCP key response.")
    }

    const data = this.load()
    data.projects[projectId] = {
      keyId: payload.id,
      encryptedKey: this.cipher.encrypt(payload.api_key),
      createdAt: new Date().toISOString(),
    }
    this.save(data)
    return payload.api_key
  }

  async clearAll(): Promise<void> {
    const data = this.load()
    const entries = Object.values(data.projects)
    this.save({ projects: {} })
    const token = this.sessionToken
    if (token) {
      await Promise.allSettled(entries.map((entry) => this.revokeKeyId(entry.keyId, token)))
    }
  }
}
