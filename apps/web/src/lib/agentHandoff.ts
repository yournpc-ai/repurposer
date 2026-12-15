import { publicApiOrigin } from "./mcpConfig"

export type AgentClientId =
  | "claude"
  | "claude-code"
  | "chatgpt"
  | "codex"
  | "workbuddy"
  | "dsh"

export type AgentLaunchMode = "web" | "deeplink" | "clipboard"

export interface AgentPromptContext {
  origin: string
  skillUrl: string
  mcpUrl: string
  projectId?: string | null
}

export interface AgentTarget {
  id: AgentClientId
  label: string
  launchMode: AgentLaunchMode
  buildUrl?: (prompt: string) => string
}

export interface AgentLaunchResult {
  mode: AgentLaunchMode
  prompt: string
  url?: string
}

const encodePrompt = (prompt: string) => encodeURIComponent(prompt)

/**
 * Supported AI agent handoff targets.
 * - `web`: opens a new browser tab with `?q=` pre-filled.
 * - `deeplink`: invokes the desktop app's custom URI scheme without spawning a blank tab.
 * - `clipboard`: copies the handoff prompt for local agents without a public prompt URI scheme
 *   (e.g. WorkBuddy, DeepSeek Harness / DSH).
 */
export const AGENT_TARGETS: readonly AgentTarget[] = [
  {
    id: "claude",
    label: "Claude",
    launchMode: "web",
    buildUrl: (prompt) => `https://claude.ai/new?q=${encodePrompt(prompt)}`,
  },
  {
    id: "claude-code",
    label: "Claude Code",
    launchMode: "deeplink",
    buildUrl: (prompt) => `claude://code/new?q=${encodePrompt(prompt)}`,
  },
  {
    id: "chatgpt",
    label: "ChatGPT",
    launchMode: "web",
    buildUrl: (prompt) => `https://chatgpt.com/?q=${encodePrompt(prompt)}`,
  },
  {
    id: "codex",
    label: "Codex",
    launchMode: "deeplink",
    buildUrl: (prompt) => `codex://new?prompt=${encodePrompt(prompt)}`,
  },
  {
    id: "workbuddy",
    label: "WorkBuddy",
    launchMode: "clipboard",
  },
  {
    id: "dsh",
    label: "DSH",
    launchMode: "clipboard",
  },
] as const

const TARGET_BY_ID = new Map<AgentClientId, AgentTarget>(
  AGENT_TARGETS.map((target) => [target.id, target]),
)

export function getAgentTarget(id: AgentClientId): AgentTarget | undefined {
  return TARGET_BY_ID.get(id)
}

/** Extracts the active project ID from routes like `/projects/<id>` (or nested subpaths). */
export function extractProjectId(pathname: string | null | undefined): string | null {
  if (!pathname) return null
  const match = pathname.match(/^\/projects\/([^/?#]+)/)
  if (!match?.[1]) return null
  try {
    const decoded = decodeURIComponent(match[1]).trim()
    return decoded || null
  } catch {
    return match[1].trim() || null
  }
}

export function createAgentPromptContext(
  projectId?: string | null,
  originOverride?: string,
): AgentPromptContext {
  const origin = (originOverride ?? publicApiOrigin()).trim().replace(/\/+$/, "")
  return {
    origin,
    skillUrl: `${origin}/api/v1/agent/skill.md`,
    mcpUrl: `${origin}/api/v1/mcp`,
    projectId: projectId?.trim() || null,
  }
}

/**
 * Self-bootstrapping handoff prompt:
 * 1. Reuses Rookie MCP directly when already connected (no unnecessary reinstall).
 * 2. Guides installation of Skill + remote MCP when not yet configured.
 * 3. Keeps ROOKIE_API_KEY strictly in host env / client config (never in chat).
 */
export function buildAgentPrompt(ctx: AgentPromptContext): string {
  const intro = ctx.projectId
    ? `Using the Rookie MCP (server name: rookie), open and inspect projectId: ${ctx.projectId}.`
    : "Connect to Rookie AI video editing via the remote MCP server named rookie."

  return [
    intro,
    "First, check whether Rookie's tools are already available in this session. If they are, use them directly — do not reinstall or reconfigure.",
    `If Rookie isn't installed yet, install the skill from ${ctx.skillUrl} and configure the remote MCP server named rookie at ${ctx.mcpUrl} using the host environment variable ROOKIE_API_KEY (never request, display, or write the key in chat).`,
    "Verify the connection with read-only tools first. If authorization is missing, explain the setup. Do not upload, edit, or export until asked.",
  ].join("\n")
}

export function buildAgentLaunchUrl(
  targetId: AgentClientId,
  ctx: AgentPromptContext,
): string | null {
  const target = TARGET_BY_ID.get(targetId)
  if (!target) {
    throw new Error(`Unknown agent target: ${targetId}`)
  }
  if (!target.buildUrl) return null
  return target.buildUrl(buildAgentPrompt(ctx))
}

/**
 * Triggers the handoff in the browser:
 * - Web agents open in a new tab with noopener/noreferrer.
 * - Desktop agents use a hidden anchor click so custom URI schemes invoke the OS
 *   handler cleanly without leaving an empty tab behind.
 * - Clipboard agents return the prompt so the caller can copy and toast feedback.
 */
export function launchAgentTarget(
  target: AgentTarget,
  ctx: AgentPromptContext,
): AgentLaunchResult {
  const prompt = buildAgentPrompt(ctx)

  if (target.launchMode === "clipboard" || !target.buildUrl) {
    return { mode: "clipboard", prompt }
  }

  const url = target.buildUrl(prompt)
  if (typeof window === "undefined") {
    return { mode: target.launchMode, prompt, url }
  }

  if (target.launchMode === "web") {
    window.open(url, "_blank", "noopener,noreferrer")
    return { mode: "web", prompt, url }
  }

  const link = document.createElement("a")
  link.href = url
  link.rel = "noopener noreferrer"
  link.style.display = "none"
  document.body.appendChild(link)
  try {
    link.click()
  } finally {
    link.remove()
  }
  return { mode: "deeplink", prompt, url }
}
