import { spawn } from "node:child_process"
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { homedir } from "node:os"
import { join, resolve, sep } from "node:path"
import { createInterface } from "node:readline"

import { parseJsonLine } from "../agents/providers"
import { agentEnv, resolveBinary } from "../agents/shellEnv"
import type { ProviderId } from "../agents/types"

export interface CliCapabilities {
  provider: ProviderId
  tools: string[]
  discoveredAt: number
}

export interface AgyPermissionContext {
  sessionDir: string
  authorizedFolders: string[]
  mcpSchemaRoot?: string
  antigravityBrainRoot?: string
  allowedMcpTools?: ReadonlySet<string>
}

const DEFAULT_MCP_SCHEMA_ROOT = resolve(join(homedir(), ".gemini", "antigravity-cli", "mcp", "rookie"))
const DEFAULT_MCP_PARENT_ROOT = resolve(join(homedir(), ".gemini", "antigravity-cli", "mcp"))
const DEFAULT_AGY_BRAIN_ROOT = resolve(join(homedir(), ".gemini", "antigravity", "brain"))
const DEFAULT_AGY_CLI_BRAIN_ROOT = resolve(join(homedir(), ".gemini", "antigravity-cli", "brain"))
const ROOKIE_MCP_SERVER_RE = /^rookie(?:_[a-f0-9]{6,16})?$/i
const CACHE_TTL_MS = 24 * 60 * 60 * 1000
const PROBE_TIMEOUT_MS = 8_000

function isRookieMcpServerName(value: unknown): boolean {
  return typeof value === "string" && ROOKIE_MCP_SERVER_RE.test(value.trim())
}

function isInsideRookieMcpSchemaDir(targetPath: string, mcpParentRoot: string): boolean {
  const normTarget = resolve(targetPath)
  const normParent = resolve(mcpParentRoot)
  if (!normTarget.startsWith(normParent + sep)) return false
  const relative = normTarget.slice(normParent.length + 1)
  const firstSegment = relative.split(sep)[0] ?? ""
  return ROOKIE_MCP_SERVER_RE.test(firstSegment)
}

const AGY_ALLOWED_NATIVE_TOOLS = new Set([
  "search_web",
  "read_url_content",
  "generate_image",
  "find_by_name",
  "list_dir",
])

const AGY_READ_TOOLS = new Set(["read_file", "view_file", "view_file_outline"])

function isInsideRoot(targetPath: string, rootPath: string): boolean {
  const normTarget = resolve(targetPath)
  const normRoot = resolve(rootPath)
  return normTarget === normRoot || normTarget.startsWith(normRoot + sep)
}

/**
 * Single-Owner permission broker for Antigravity ACP (`session/request_permission`).
 *
 * Conflict-resolution law:
 * - Web recording / 60fps capture -> Rookie MCP (`rookie_capture_web`). Hard-deny `browser_*`.
 * - Web search & URL reading -> CLI native (`search_web`, `read_url_content`).
 * - Image generation -> CLI native `generate_image` (Nano Banana, 0 Rookie credits) + `desktop_upload_local_file`.
 * - File reading -> Only inside MCP schema cache, session sandbox, Nano Banana brain dir, or user-authorized media folders.
 * - Shell / writes / scheduling -> Hard-denied (`run_command`, `write_to_file`, `schedule`, etc.).
 */
export function evaluateAgyToolPermission(
  toolCall: Record<string, unknown>,
  ctx: AgyPermissionContext,
): boolean {
  const name = String(toolCall.name || toolCall.title || "").trim()
  if (!name) return false

  // Hard-deny browser automation (web capture is owned by rookie_capture_web) and shell/schedule/write tools
  if (
    name.startsWith("browser_") ||
    name === "open_browser_url" ||
    name === "run_command" ||
    name === "command_status" ||
    name === "send_command_input" ||
    name === "write_to_file" ||
    name === "replace_file_content" ||
    name === "multi_replace_file_content" ||
    name === "schedule" ||
    name === "run_workflow" ||
    name === "manage_task" ||
    name === "delete_knowledge"
  ) {
    return false
  }

  const args =
    toolCall.rawInput && typeof toolCall.rawInput === "object"
      ? (toolCall.rawInput as Record<string, unknown>)
      : toolCall.args && typeof toolCall.args === "object"
        ? (toolCall.args as Record<string, unknown>)
        : {}

  // Rookie MCP server (which also hosts desktop_* local tools).
  // `agy acp` disambiguates repeated "rookie" registrations across sessions in one shared
  // process by appending an 8-hex suffix (e.g. "rookie_53d86d8b").
  if (name === "call_mcp_tool") {
    return isRookieMcpServerName(args.ServerName)
  }
  if (name.startsWith("rookie_") || name.startsWith("desktop_")) {
    return true
  }
  const serverName = String(toolCall.serverName ?? toolCall.mcpServer ?? "").trim()
  if (isRookieMcpServerName(serverName) || ctx.allowedMcpTools?.has(name)) {
    return true
  }

  if (AGY_ALLOWED_NATIVE_TOOLS.has(name)) {
    // Directory browsing tools must stay within authorized folders or session sandbox
    if (name === "find_by_name" || name === "list_dir") {
      const dir = String(args.DirectoryPath || args.SearchDirectory || args.path || "")
      if (!dir) return false
      return (
        isInsideRoot(dir, ctx.sessionDir) ||
        ctx.authorizedFolders.some((folder) => isInsideRoot(dir, folder))
      )
    }
    return true
  }

  if (AGY_READ_TOOLS.has(name)) {
    const rawPath = String(args.Path || args.AbsolutePath || args.path || "")
    if (!rawPath) return false
    const mcpRoot = ctx.mcpSchemaRoot ?? DEFAULT_MCP_SCHEMA_ROOT
    const brainRoot = ctx.antigravityBrainRoot ?? DEFAULT_AGY_BRAIN_ROOT
    if (isInsideRoot(rawPath, mcpRoot)) return true
    if (!ctx.mcpSchemaRoot && isInsideRookieMcpSchemaDir(rawPath, DEFAULT_MCP_PARENT_ROOT)) return true
    if (isInsideRoot(rawPath, ctx.sessionDir)) return true
    if (isInsideRoot(rawPath, brainRoot)) return true
    if (!ctx.antigravityBrainRoot && isInsideRoot(rawPath, DEFAULT_AGY_CLI_BRAIN_ROOT)) return true
    if (ctx.authorizedFolders.some((folder) => isInsideRoot(rawPath, folder))) return true
    return false
  }

  return false
}

export function buildClaudeToolPolicy(): { allowedTools: string[]; disallowedTools: string[] } {
  return {
    allowedTools: ["mcp__rookie__*", "Read", "WebSearch", "WebFetch"],
    disallowedTools: ["Bash", "Write", "Edit", "NotebookEdit", "CronCreate", "CronDelete", "CronList"],
  }
}

/**
 * Concise Desktop-only addendum appended after Rookie API's canonical `video_editor.j2` prompt.
 * Never duplicates director workflow rules; strictly describes the local MCP & CLI tool bridge.
 */
export function buildDesktopCliAddendum(options: {
  provider: ProviderId
  nativeTools: readonly string[]
  authorizedFolders: readonly string[]
}): string {
  const nativeSet = new Set(options.nativeTools)
  const hasAgyImageGen = options.provider === "agy" && (nativeSet.size === 0 || nativeSet.has("generate_image"))
  const hasWebSearch =
    options.provider === "agy"
      ? nativeSet.size === 0 || nativeSet.has("search_web")
      : nativeSet.size === 0 || nativeSet.has("WebSearch")

  const lines: string[] = [
    "## Rookie Desktop Connection",
    'You are connected to Rookie Studio through the "rookie" MCP server.',
    '- All Rookie Studio tools (`ask_user`, `render_style_frames`, `submit_proposal`, `update_focus`, `update_steps`, `load_skill`, `configure_timeline`, `insert_*`, `preview`, `review_video`, `export_video`, etc.) are connected directly on "rookie" by their exact names. Whenever asking the user to choose or confirm, ALWAYS call Rookie MCP `ask_user` — NEVER call native `ask_question`.',
    '- Desktop local tools are also available on "rookie": `desktop_list_authorized_folders`, `desktop_scan_folder`, `desktop_probe_local_media`, `desktop_extract_local_frames`, `desktop_upload_local_file`, `desktop_list_leads`, and `desktop_notify`.',
  ]

  if (hasAgyImageGen) {
    lines.push(
      "- For custom still visuals, you may use native `generate_image` (Nano Banana, 0 Rookie credits) and ingest the generated file with `desktop_upload_local_file` before placing it on the timeline.",
    )
  }
  if (hasWebSearch) {
    lines.push(
      options.provider === "agy"
        ? "- Use native `search_web` / `read_url_content` for factual web research. NEVER use `browser_*` tools (use `capture_web` instead) or shell/file-write tools (`run_command`, `write_to_file`)."
        : "- Use native `WebSearch` / `WebFetch` for factual web research. NEVER use shell/file-write tools (`Bash`, `Write`, `Edit`).",
    )
  } else if (options.provider === "agy") {
    lines.push(
      "- NEVER use `browser_*` tools (use `capture_web` instead) or shell/file-write tools (`run_command`, `write_to_file`).",
    )
  }
  if (options.authorizedFolders.length > 0) {
    lines.push(`- Authorized local media folders: ${options.authorizedFolders.join(", ")}.`)
  }
  return lines.join("\n")
}

export function buildDirectorSystemPrompt(options: {
  provider: ProviderId
  nativeTools: readonly string[]
  authorizedFolders: readonly string[]
}): string {
  const nativeSet = new Set(options.nativeTools)
  const hasAgyImageGen = options.provider === "agy" && (nativeSet.size === 0 || nativeSet.has("generate_image"))
  const hasWebSearch =
    options.provider === "agy"
      ? nativeSet.size === 0 || nativeSet.has("search_web")
      : nativeSet.size === 0 || nativeSet.has("WebSearch")

  const lines: string[] = [
    "You are Rookie, a professional AI video director and editor working inside Rookie Studio.",
    'You are connected directly to the user\'s active Rookie project via the "rookie" MCP server.',
    "",
    "Core editing workflow:",
    "1. Start by inspecting the project with `rookie_project_info` or `rookie_inspect_timeline` (or `rookie_read_timeline`). Before designing a stylized cut or motion graphic, browse `rookie_list_skills` and read the best matching manual with `rookie_read_skill`.",
    "2. Prefer Rookie's high-level editing tools (`rookie_configure_timeline`, `rookie_set_sequence`, `rookie_insert_visual`, `rookie_insert_burst_montage`, `rookie_update_visual`, `rookie_set_subtitles`, `rookie_insert_program`, `rookie_insert_adjustment`, `rookie_insert_audio`, `rookie_edit_audio_clip`, `rookie_animate_object`, `rookie_set_camera`, `rookie_set_mask`, `rookie_set_visual_fx`, `rookie_set_color_grade`, `rookie_set_post_process`, `rookie_set_transition`, `rookie_set_layer_order`, `rookie_set_clip_speed`, `rookie_split_clip`, `rookie_trim_clip`, `rookie_move_clip`, `rookie_remove_clip`, `rookie_extract_frame`, `rookie_track_motion`, `rookie_inspect_clip`, `rookie_inspect_source_frames`). You can also use `rookie_editor_schema` + `rookie_write_timeline` for low-level patches.",
    "3. For live web screenshots or smooth 60fps product page recordings, ALWAYS use `rookie_capture_web` (Playwright capture into project snapshots). NEVER use browser automation tools (`browser_*`).",
    "4. For audio & B-roll, use `rookie_search_music`, `rookie_search_sfx_library` (pass `engine_kind=\"sample\"` Foley `id` to `rookie_insert_audio(sfx_slug=...)`; `dsp_*` procedural recipes require Chat `insert_sfx`), `rookie_search_voices`, `rookie_search_stickers`, and `rookie_search_stock_media`.",
    "5. After timeline edits, visually inspect rendered frames with `rookie_preview` (or `rookie_preview_timeline`) so you verify composition, typography, and pacing with your own eyes before replying.",
    "6. Export safety: MCP tools are strictly 0-credit. When the user is ready to export MP4, call `rookie_quote_export` and share the credit quote plus a clickable Studio link so the user confirms Export in Rookie Studio.",
    "7. Local Desktop powers (`desktop_*` on the rookie MCP server): use `desktop_list_authorized_folders`, `desktop_scan_folder`, `desktop_probe_local_media`, `desktop_extract_local_frames` (inspect local footage BEFORE uploading), `desktop_upload_local_file` (optional local ffmpeg trim + direct TOS upload returning `source_id`), `desktop_list_leads` (read today's promotion leads), and `desktop_notify`.",
  ]

  if (hasAgyImageGen) {
    lines.push(
      "8. Zero-credit image generation: You have native `generate_image` (Nano Banana). When custom still visuals or illustrations help the cut, you may generate them natively at 0 Rookie credits and immediately ingest the output file into the project via `desktop_upload_local_file`, then place the returned `source_id` with `rookie_insert_visual`.",
    )
  }
  if (hasWebSearch) {
    lines.push(
      `${hasAgyImageGen ? "9" : "8"}. Web research: Use your native web search / URL read tool for factual research, copywriting, or brand discovery; use \`rookie_capture_web\` whenever you need visual screenshots or recordings for the video.`,
    )
  }

  if (options.authorizedFolders.length > 0) {
    lines.push(
      `User-authorized local media folders: ${options.authorizedFolders.join(", ")}.`,
    )
  }

  lines.push(
    "When referencing a saved timeline version in your reply, weave a clickable link inline: [Preview cut](#workbench:version/<composition_version_id>).",
    "Speak naturally and concisely in the user's language. Never attempt shell commands (`run_command`/`Bash`) or dump raw JSON.",
  )

  return lines.join("\n")
}

export interface CliCapabilityRegistryOptions {
  dataDir: string
  shellEnv: () => Promise<Record<string, string>>
  appEnv?: Record<string, string | undefined>
}

/**
 * Runtime introspection & disk-cached registry of native tools supported by each local CLI (`agy`, `claude-code`).
 */
export class CliCapabilityRegistry {
  private readonly cachePath: string
  private readonly memory = new Map<ProviderId, CliCapabilities>()
  private readonly inflight = new Map<ProviderId, Promise<CliCapabilities>>()

  constructor(private readonly options: CliCapabilityRegistryOptions) {
    this.cachePath = join(options.dataDir, "cli-capabilities.json")
    this.loadDiskCache()
  }

  getCached(provider: ProviderId): CliCapabilities | null {
    return this.memory.get(provider) ?? null
  }

  async discover(provider: ProviderId, force = false): Promise<CliCapabilities> {
    const existing = this.memory.get(provider)
    if (!force && existing && Date.now() - existing.discoveredAt < CACHE_TTL_MS && existing.tools.length > 0) {
      return existing
    }
    const running = this.inflight.get(provider)
    if (running) return running

    const task = this.probeProvider(provider)
      .then((tools) => {
        const record: CliCapabilities = {
          provider,
          tools,
          discoveredAt: Date.now(),
        }
        if (tools.length > 0 || !existing) {
          this.memory.set(provider, record)
          this.saveDiskCache()
        }
        return this.memory.get(provider) ?? record
      })
      .finally(() => {
        this.inflight.delete(provider)
      })
    this.inflight.set(provider, task)
    return task
  }

  private async probeProvider(provider: ProviderId): Promise<string[]> {
    const env = agentEnv(
      await this.options.shellEnv(),
      this.options.appEnv ?? process.env,
      provider === "agy" ? ["AGY_", "GEMINI_", "GOOGLE_"] : ["ANTHROPIC_", "CLAUDE_"],
    )
    const binName = provider === "agy" ? "agy" : "claude"
    const binary = await resolveBinary(binName, env.PATH ?? "")
    if (!binary) return []

    const args =
      provider === "agy"
        ? ["-p", "", "--input-format", "stream-json", "--output-format", "stream-json"]
        : ["-p", "hi", "--output-format", "stream-json", "--verbose", "--max-turns", "0"]

    return await new Promise<string[]>((resolvePromise) => {
      let settled = false
      const finish = (tools: string[]) => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        try {
          child.kill("SIGTERM")
        } catch {
          // Ignore
        }
        resolvePromise(tools)
      }

      const child = spawn(binary, args, {
        cwd: homedir(),
        env,
        stdio: ["pipe", "pipe", "ignore"],
      })
      child.stdin?.end()

      const timer = setTimeout(() => finish([]), PROBE_TIMEOUT_MS)
      timer.unref()

      const rl = createInterface({ input: child.stdout! })
      rl.on("line", (line) => {
        const msg = parseJsonLine(line)
        if (!msg) return
        // agy: { type: "init", tools: [...] }
        // claude: { type: "system", subtype: "init", tools: [...] }
        if (
          (msg.type === "init" || (msg.type === "system" && msg.subtype === "init")) &&
          Array.isArray(msg.tools)
        ) {
          const tools = msg.tools.filter((t): t is string => typeof t === "string" && t.length > 0)
          rl.close()
          finish(tools)
        }
      })

      child.once("error", () => {
        rl.close()
        finish([])
      })
      child.once("close", () => {
        rl.close()
        finish([])
      })
    })
  }

  private loadDiskCache(): void {
    try {
      if (!existsSync(this.cachePath)) return
      const parsed = JSON.parse(readFileSync(this.cachePath, "utf8")) as Record<string, CliCapabilities>
      for (const [k, v] of Object.entries(parsed)) {
        if (v && Array.isArray(v.tools) && typeof v.discoveredAt === "number") {
          this.memory.set(k as ProviderId, v)
        }
      }
    } catch {
      // Ignore corrupted cache
    }
  }

  private saveDiskCache(): void {
    try {
      mkdirSync(this.options.dataDir, { recursive: true, mode: 0o700 })
      const obj: Record<string, CliCapabilities> = {}
      for (const [k, v] of this.memory.entries()) obj[k] = v
      writeFileSync(this.cachePath, JSON.stringify(obj, null, 2), { mode: 0o600 })
    } catch {
      // Best-effort cache write
    }
  }
}
