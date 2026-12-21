import { execFile } from "node:child_process"
import { access, constants } from "node:fs/promises"
import { homedir } from "node:os"
import { delimiter, join } from "node:path"

// Apps launched from Finder get launchd's minimal PATH, while users install CLIs under
// ~/.local/bin, ~/.bun/bin, Homebrew or nvm. Read the login shell's environment once.

const BASE_NAMES = new Set(["HOME", "USER", "LOGNAME", "SHELL", "PATH", "LANG", "TMPDIR", "TERM", "TZ"])
const PROXY_NAMES = new Set(["http_proxy", "https_proxy", "all_proxy", "no_proxy"])
const FALLBACK_DIRS = [".local/bin", ".bun/bin", ".npm-global/bin"].map((d) => join(homedir(), d))
  .concat(["/opt/homebrew/bin", "/usr/local/bin"])

export function parseEnvBlock(block: string): Record<string, string> {
  const env: Record<string, string> = {}
  for (const entry of block.split("\0")) {
    const eq = entry.indexOf("=")
    if (eq > 0) env[entry.slice(0, eq)] = entry.slice(eq + 1)
  }
  return env
}

export function loginShellEnv(timeoutMs = 8000): Promise<Record<string, string>> {
  const shell = process.env.SHELL || "/bin/zsh"
  return new Promise((resolve) => {
    execFile(shell, ["-ilc", "env -0"], { timeout: timeoutMs, maxBuffer: 4 * 1024 * 1024 }, (error, stdout) => {
      resolve(error ? {} : parseEnvBlock(stdout))
    })
  })
}

/**
 * Allowlist, not denylist: a CLI child gets the base session vars, proxies, LC_*, and only
 * the vars its own provider needs. Unrelated secrets in the app's environment never reach it.
 */
export function agentEnv(
  shellEnv: Record<string, string>,
  appEnv: Record<string, string | undefined>,
  providerPrefixes: readonly string[],
): Record<string, string> {
  const merged: Record<string, string> = {}
  for (const [k, v] of Object.entries({ ...appEnv, ...shellEnv })) if (typeof v === "string") merged[k] = v
  const keep = (name: string) =>
    BASE_NAMES.has(name) ||
    PROXY_NAMES.has(name.toLowerCase()) ||
    name.startsWith("LC_") ||
    providerPrefixes.some((p) => name.startsWith(p))
  const env = Object.fromEntries(Object.entries(merged).filter(([k]) => keep(k)))
  const path = (env.PATH ?? "").split(delimiter).filter(Boolean)
  env.PATH = [...new Set([...path, ...FALLBACK_DIRS])].join(delimiter)
  return env
}

export async function resolveBinary(name: string, pathValue: string): Promise<string | null> {
  for (const dir of pathValue.split(delimiter).filter(Boolean)) {
    const candidate = join(dir, name)
    try {
      await access(candidate, constants.X_OK)
      return candidate
    } catch {
      // keep looking
    }
  }
  return null
}
