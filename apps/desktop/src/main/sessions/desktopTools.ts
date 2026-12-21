import { execFile } from "node:child_process"
import { createHash, randomUUID } from "node:crypto"
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, statSync, unlinkSync, writeFileSync } from "node:fs"
import { homedir } from "node:os"
import { basename, extname, join, resolve, sep } from "node:path"
import { promisify } from "node:util"

import { resolveBinary } from "../agents/shellEnv"
import type { GmailService } from "../integrations/gmail"
import type { Ledger } from "../ledger/store"

const execFileAsync = promisify(execFile)

const MEDIA_EXTENSIONS = new Set([
  ".mp4",
  ".mov",
  ".webm",
  ".m4v",
  ".mkv",
  ".png",
  ".jpg",
  ".jpeg",
  ".webp",
  ".wav",
  ".m4a",
  ".mp3",
  ".flac",
  ".aac",
  ".ogg",
])

const SUPPORTED_UPLOAD_FORMATS = new Set([
  "png",
  "jpeg",
  "jpg",
  "webp",
  "mp4",
  "mov",
  "webm",
  "m4v",
  "wav",
  "m4a",
  "mp3",
  "flac",
  "aac",
  "ogg",
])

const DEFAULT_AGY_BRAIN_ROOT = resolve(join(homedir(), ".gemini", "antigravity", "brain"))

function isInsideRoot(targetPath: string, rootPath: string): boolean {
  const normTarget = resolve(targetPath)
  const normRoot = resolve(rootPath)
  return normTarget === normRoot || normTarget.startsWith(normRoot + sep)
}

export class AuthorizedFoldersStore {
  private readonly filePath: string
  private folders: string[] = []

  constructor(private readonly dataDir: string) {
    this.filePath = join(dataDir, "authorized-folders.json")
    this.load()
  }

  list(): string[] {
    return [...this.folders]
  }

  add(folderPath: string): string[] {
    const resolved = resolve(folderPath)
    if (!existsSync(resolved) || !statSync(resolved).isDirectory()) {
      throw new Error(`Folder does not exist: ${resolved}`)
    }
    if (!this.folders.includes(resolved)) {
      this.folders.push(resolved)
      this.save()
    }
    return this.list()
  }

  remove(folderPath: string): string[] {
    const resolved = resolve(folderPath)
    this.folders = this.folders.filter((f) => f !== resolved)
    this.save()
    return this.list()
  }

  private load(): void {
    try {
      if (!existsSync(this.filePath)) return
      const parsed = JSON.parse(readFileSync(this.filePath, "utf8")) as unknown
      if (Array.isArray(parsed)) {
        this.folders = parsed
          .filter((x): x is string => typeof x === "string" && x.trim().length > 0)
          .map((x) => resolve(x))
      }
    } catch {
      this.folders = []
    }
  }

  private save(): void {
    try {
      mkdirSync(this.dataDir, { recursive: true, mode: 0o700 })
      writeFileSync(this.filePath, JSON.stringify(this.folders, null, 2), { mode: 0o600 })
    } catch {
      // Best-effort
    }
  }
}

export interface DesktopMcpToolContext {
  projectId: string
  sessionDir: string
  framesDir: string
  callUpstreamTool: (name: string, args: Record<string, unknown>) => Promise<Record<string, unknown>>
}

export interface DesktopMcpToolResult {
  content: Array<Record<string, unknown>>
  isError: boolean
}

export interface DesktopToolProviderOptions {
  folders: AuthorizedFoldersStore
  ledger: Ledger
  shellEnv: () => Promise<Record<string, string>>
  gmail?: GmailService
  notify?: (title: string, body: string) => void
  fetchImpl?: typeof fetch
  antigravityBrainRoot?: string
}

export const DESKTOP_MCP_TOOLS: Array<Record<string, unknown>> = [
  {
    name: "desktop_list_authorized_folders",
    description:
      "List local media folders the user has explicitly authorized Rookie Desktop to read. Zero credits.",
    inputSchema: {
      type: "object",
      properties: {},
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true, destructiveHint: false },
  },
  {
    name: "desktop_scan_folder",
    description:
      "Scan an authorized local media folder and list video, image, and audio files with sizes and modification times. Zero credits.",
    inputSchema: {
      type: "object",
      properties: {
        folder: { type: "string", description: "Absolute path of an authorized folder (or subfolder inside it)." },
        recursive: { type: "boolean", default: false, description: "Walk up to 2 subfolder levels." },
        limit: { type: "integer", minimum: 1, maximum: 100, default: 40 },
      },
      required: ["folder"],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true, destructiveHint: false },
  },
  {
    name: "desktop_probe_local_media",
    description:
      "Inspect a local video/audio/image file with local ffprobe (duration, resolution, fps, codecs, file size) BEFORE uploading to cloud storage. Zero credits.",
    inputSchema: {
      type: "object",
      properties: {
        path: { type: "string", description: "Absolute path to a file inside an authorized folder or session sandbox." },
      },
      required: ["path"],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true, destructiveHint: false },
  },
  {
    name: "desktop_extract_local_frames",
    description:
      "Extract up to 6 JPEG keyframes from a local video file via local ffmpeg and return them directly as visual images so you can screen footage locally before uploading. Zero credits.",
    inputSchema: {
      type: "object",
      properties: {
        path: { type: "string", description: "Absolute path to a local video file inside an authorized folder or session sandbox." },
        timestamps_seconds: {
          type: "array",
          items: { type: "number", minimum: 0 },
          minItems: 1,
          maxItems: 6,
          description: "Timestamps in seconds to extract. If omitted, extracts 4 evenly spaced frames.",
        },
      },
      required: ["path"],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true, destructiveHint: false },
  },
  {
    name: "desktop_upload_local_file",
    description:
      "Upload a local media file (from an authorized folder, session sandbox, or Nano Banana generate_image output) directly to this Rookie project's cloud storage and register it as a ready SourceSnapshot (returns source_id & asset_id). Supports optional lossless/fast local ffmpeg trimming (start_seconds, end_seconds) so large camera files only upload the needed clip. Zero credits.",
    inputSchema: {
      type: "object",
      properties: {
        path: { type: "string", description: "Absolute path to the local image, video, or audio file." },
        title: { type: "string", description: "Optional human-readable asset title." },
        start_seconds: { type: "number", minimum: 0, description: "Optional local trim start in seconds (video/audio only)." },
        end_seconds: { type: "number", exclusiveMinimum: 0, description: "Optional local trim end in seconds (video/audio only)." },
      },
      required: ["path"],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, destructiveHint: false },
  },
  {
    name: "desktop_list_leads",
    description:
      "Read Rookie Desktop's local promotion leads ledger for today (or a specified YYYY-MM-DD day), including post URLs, summaries, drafted comments, and suggested video composer prompts. Zero credits.",
    inputSchema: {
      type: "object",
      properties: {
        day: { type: "string", pattern: "^\\d{4}-\\d{2}-\\d{2}$", description: "Optional YYYY-MM-DD date; defaults to today." },
      },
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true, destructiveHint: false },
  },
  {
    name: "desktop_notify",
    description:
      "Send a native desktop notification to alert the user when a multi-step cut or preview is ready. Zero credits.",
    inputSchema: {
      type: "object",
      properties: {
        title: { type: "string", minLength: 1, maxLength: 80 },
        body: { type: "string", minLength: 1, maxLength: 240 },
      },
      required: ["title", "body"],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, destructiveHint: false },
  },
  {
    name: "desktop_gmail_status",
    description:
      "Check whether the user has connected their Gmail account natively in Rookie Desktop and return the connected email address. Zero credits.",
    inputSchema: {
      type: "object",
      properties: {},
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true, destructiveHint: false },
  },
  {
    name: "desktop_gmail_create_draft",
    description:
      "Create a Gmail draft directly in the user's connected Gmail account (human-in-the-loop safe: saves as a draft, never sends without user review). Zero credits.",
    inputSchema: {
      type: "object",
      properties: {
        to: { type: "string", description: "Optional recipient email; defaults to the user's own connected Gmail." },
        subject: { type: "string", minLength: 1, maxLength: 180 },
        markdown: { type: "string", minLength: 1, maxLength: 50000, description: "Email body in Markdown." },
      },
      required: ["subject", "markdown"],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, destructiveHint: false },
  },
]

const DESKTOP_TOOL_NAMES = new Set(DESKTOP_MCP_TOOLS.map((t) => String(t.name)))

function textResult(payload: unknown, isError = false, extraBlocks: Array<Record<string, unknown>> = []): DesktopMcpToolResult {
  return {
    content: [
      { type: "text", text: JSON.stringify(payload, null, 2) },
      ...extraBlocks,
    ],
    isError,
  }
}

export class DesktopMcpToolProvider {
  private readonly fetchImpl: typeof fetch
  private readonly brainRoot: string

  constructor(private readonly options: DesktopToolProviderOptions) {
    this.fetchImpl = options.fetchImpl ?? fetch
    this.brainRoot = options.antigravityBrainRoot ?? DEFAULT_AGY_BRAIN_ROOT
  }

  hasTool(name: string): boolean {
    return DESKTOP_TOOL_NAMES.has(name)
  }

  listTools(): Array<Record<string, unknown>> {
    return DESKTOP_MCP_TOOLS
  }

  private assertAllowedReadPath(rawPath: string, ctx: DesktopMcpToolContext): string {
    if (!rawPath || typeof rawPath !== "string") {
      throw new Error("A file path is required.")
    }
    const target = resolve(rawPath)
    const allowedRoots = [ctx.sessionDir, this.brainRoot, ...this.options.folders.list()]
    if (!allowedRoots.some((root) => isInsideRoot(target, root))) {
      throw new Error(
        "Access denied: path is outside user-authorized local media folders and the active session sandbox. " +
          "Ask the user to authorize the folder in Rookie Desktop Settings.",
      )
    }
    if (!existsSync(target)) {
      throw new Error(`File or directory not found: ${target}`)
    }
    return target
  }

  private async resolveToolBinary(name: "ffmpeg" | "ffprobe"): Promise<string> {
    const env = await this.options.shellEnv()
    const pathEnv = env.PATH || process.env.PATH || "/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin"
    const bin = await resolveBinary(name, pathEnv)
    if (!bin) {
      throw new Error(`${name} is not installed on PATH. Install ffmpeg (e.g. brew install ffmpeg) to use local media tools.`)
    }
    return bin
  }

  async callTool(
    name: string,
    args: Record<string, unknown>,
    ctx: DesktopMcpToolContext,
  ): Promise<DesktopMcpToolResult> {
    try {
      switch (name) {
        case "desktop_list_authorized_folders":
          return textResult({ folders: this.options.folders.list() })

        case "desktop_scan_folder":
          return this.scanFolder(args, ctx)

        case "desktop_probe_local_media":
          return await this.probeMedia(args, ctx)

        case "desktop_extract_local_frames":
          return await this.extractFrames(args, ctx)

        case "desktop_upload_local_file":
          return await this.uploadLocalFile(args, ctx)

        case "desktop_list_leads": {
          const day = typeof args.day === "string" && /^\d{4}-\d{2}-\d{2}$/.test(args.day) ? args.day : undefined
          const leads = this.options.ledger.listLeads(day)
          const summary = this.options.ledger.summary(day)
          return textResult({ summary, leads })
        }

        case "desktop_notify": {
          const title = String(args.title || "Rookie").slice(0, 80)
          const body = String(args.body || "").slice(0, 240)
          if (!body) return textResult({ error: "body is required" }, true)
          this.options.notify?.(title, body)
          return textResult({ sent: true, title, body })
        }

        case "desktop_gmail_status": {
          if (!this.options.gmail) {
            return textResult({ connected: false, email: null })
          }
          const st = this.options.gmail.getStatus()
          return textResult({ connected: st.connected, email: st.email, mode: st.mode })
        }

        case "desktop_gmail_create_draft": {
          if (!this.options.gmail) {
            return textResult({ error: "Gmail integration is unavailable." }, true)
          }
          const subject = String(args.subject || "").trim()
          const markdown = String(args.markdown || "").trim()
          const to = typeof args.to === "string" && args.to.trim() ? args.to.trim() : null
          const res = await this.options.gmail.createDraft({ to, subject, markdown })
          return textResult(res)
        }

        default:
          return textResult({ error: `Unknown desktop tool: ${name}` }, true)
      }
    } catch (err) {
      return textResult({ error: err instanceof Error ? err.message : String(err) }, true)
    }
  }

  private scanFolder(args: Record<string, unknown>, ctx: DesktopMcpToolContext): DesktopMcpToolResult {
    const folder = this.assertAllowedReadPath(String(args.folder || ""), ctx)
    if (!statSync(folder).isDirectory()) {
      return textResult({ error: "Target path is not a directory." }, true)
    }
    const recursive = args.recursive === true
    const limit = typeof args.limit === "number" ? Math.max(1, Math.min(100, Math.floor(args.limit))) : 40
    const entries: Array<{ path: string; name: string; ext: string; size_bytes: number; modified_at: string }> = []

    const walk = (dir: string, depth: number) => {
      if (entries.length >= limit) return
      for (const item of readdirSync(dir, { withFileTypes: true })) {
        if (entries.length >= limit) break
        if (item.name.startsWith(".")) continue
        const full = join(dir, item.name)
        if (item.isDirectory()) {
          if (recursive && depth < 2) walk(full, depth + 1)
          continue
        }
        if (!item.isFile()) continue
        const ext = extname(item.name).toLowerCase()
        if (!MEDIA_EXTENSIONS.has(ext)) continue
        try {
          const st = statSync(full)
          entries.push({
            path: full,
            name: item.name,
            ext: ext.slice(1),
            size_bytes: st.size,
            modified_at: st.mtime.toISOString(),
          })
        } catch {
          // Skip unreadable files
        }
      }
    }
    walk(folder, 0)
    entries.sort((a, b) => b.modified_at.localeCompare(a.modified_at))
    return textResult({ folder, count: entries.length, files: entries })
  }

  private async probeMedia(args: Record<string, unknown>, ctx: DesktopMcpToolContext): Promise<DesktopMcpToolResult> {
    const filePath = this.assertAllowedReadPath(String(args.path || ""), ctx)
    const ffprobe = await this.resolveToolBinary("ffprobe")
    const { stdout } = await execFileAsync(
      ffprobe,
      ["-v", "quiet", "-print_format", "json", "-show_format", "-show_streams", filePath],
      { timeout: 15_000, maxBuffer: 4 * 1024 * 1024 },
    )
    const parsed = JSON.parse(stdout) as {
      format?: { duration?: string; size?: string; format_name?: string }
      streams?: Array<Record<string, unknown>>
    }
    const streams = Array.isArray(parsed.streams) ? parsed.streams : []
    const video = streams.find((s) => s.codec_type === "video")
    const audio = streams.find((s) => s.codec_type === "audio")
    let fps: number | null = null
    if (video && typeof video.avg_frame_rate === "string" && video.avg_frame_rate.includes("/")) {
      const [n, d] = video.avg_frame_rate.split("/").map(Number)
      if (n && d) fps = Math.round((n / d) * 100) / 100
    }
    return textResult({
      path: filePath,
      name: basename(filePath),
      format: parsed.format?.format_name ?? null,
      duration_seconds: parsed.format?.duration ? Math.round(Number(parsed.format.duration) * 1000) / 1000 : null,
      size_bytes: parsed.format?.size ? Number(parsed.format.size) : statSync(filePath).size,
      video: video
        ? {
            codec: video.codec_name ?? null,
            width: video.width ?? null,
            height: video.height ?? null,
            fps,
          }
        : null,
      audio: audio
        ? {
            codec: audio.codec_name ?? null,
            sample_rate: audio.sample_rate ? Number(audio.sample_rate) : null,
            channels: audio.channels ?? null,
          }
        : null,
    })
  }

  private async extractFrames(args: Record<string, unknown>, ctx: DesktopMcpToolContext): Promise<DesktopMcpToolResult> {
    const filePath = this.assertAllowedReadPath(String(args.path || ""), ctx)
    const ffmpeg = await this.resolveToolBinary("ffmpeg")

    let timestamps: number[] = []
    if (Array.isArray(args.timestamps_seconds) && args.timestamps_seconds.length > 0) {
      timestamps = args.timestamps_seconds
        .filter((t): t is number => typeof t === "number" && Number.isFinite(t) && t >= 0)
        .slice(0, 6)
    } else {
      // Probe duration to sample 4 evenly spaced frames
      const probeRes = await this.probeMedia({ path: filePath }, ctx)
      const parsed = JSON.parse(String(probeRes.content[0]?.text || "{}")) as { duration_seconds?: number }
      const dur = typeof parsed.duration_seconds === "number" && parsed.duration_seconds > 0 ? parsed.duration_seconds : 4
      timestamps = [0.1, 0.35, 0.65, 0.9].map((ratio) => Math.round(dur * ratio * 100) / 100)
    }

    mkdirSync(ctx.framesDir, { recursive: true, mode: 0o700 })
    const imageBlocks: Array<Record<string, unknown>> = []
    const saved: Array<{ timestamp_seconds: number; path: string }> = []

    for (let i = 0; i < timestamps.length; i++) {
      const ts = timestamps[i]!
      const outPath = join(ctx.framesDir, `local_frame_${Date.now()}_${i}.jpg`)
      await execFileAsync(
        ffmpeg,
        [
          "-y",
          "-ss",
          String(ts),
          "-i",
          filePath,
          "-frames:v",
          "1",
          "-vf",
          "scale='min(960,iw)':-2",
          "-q:v",
          "4",
          outPath,
        ],
        { timeout: 20_000 },
      )
      if (existsSync(outPath)) {
        try {
          chmodSync(outPath, 0o600)
        } catch {
          // Best-effort
        }
        const bytes = readFileSync(outPath)
        imageBlocks.push({
          type: "image",
          mimeType: "image/jpeg",
          data: bytes.toString("base64"),
        })
        saved.push({ timestamp_seconds: ts, path: outPath })
      }
    }

    return textResult(
      {
        path: filePath,
        extracted_frames: saved,
      },
      false,
      imageBlocks,
    )
  }

  private async uploadLocalFile(args: Record<string, unknown>, ctx: DesktopMcpToolContext): Promise<DesktopMcpToolResult> {
    const sourcePath = this.assertAllowedReadPath(String(args.path || ""), ctx)
    const startSec = typeof args.start_seconds === "number" && args.start_seconds >= 0 ? args.start_seconds : undefined
    const endSec = typeof args.end_seconds === "number" && args.end_seconds > 0 ? args.end_seconds : undefined
    if (startSec !== undefined && endSec !== undefined && endSec <= startSec) {
      return textResult({ error: "end_seconds must be greater than start_seconds" }, true)
    }

    let uploadPath = sourcePath
    let cleanupTemp = false
    let format = extname(sourcePath).toLowerCase().replace(/^\./, "")

    if (startSec !== undefined || endSec !== undefined) {
      const ffmpeg = await this.resolveToolBinary("ffmpeg")
      const trimOut = join(ctx.sessionDir, `trim_${randomUUID()}.mp4`)
      const ffArgs = ["-y"]
      if (startSec !== undefined) ffArgs.push("-ss", String(startSec))
      ffArgs.push("-i", sourcePath)
      if (endSec !== undefined) {
        const duration = startSec !== undefined ? endSec - startSec : endSec
        ffArgs.push("-t", String(duration))
      }
      ffArgs.push("-c:v", "libx264", "-preset", "veryfast", "-crf", "20", "-c:a", "aac", "-movflags", "+faststart", trimOut)
      await execFileAsync(ffmpeg, ffArgs, { timeout: 120_000 })
      uploadPath = trimOut
      format = "mp4"
      cleanupTemp = true
    }

    if (!SUPPORTED_UPLOAD_FORMATS.has(format)) {
      if (cleanupTemp) unlinkSync(uploadPath)
      return textResult({ error: `Unsupported file format for upload: .${format || "(none)"}` }, true)
    }

    try {
      const fileBytes = readFileSync(uploadPath)
      const sha256 = createHash("sha256").update(fileBytes).digest("hex")
      const requestId = randomUUID()
      const title =
        (typeof args.title === "string" && args.title.trim()) ||
        basename(sourcePath).slice(0, 160)

      // 1. Ask Rookie MCP for a presigned direct TOS upload URL
      const presign = await ctx.callUpstreamTool("rookie_create_media_upload", {
        request_id: requestId,
        format,
      })
      const uploadUrl = typeof presign.upload_url === "string" ? presign.upload_url : ""
      const headers =
        presign.headers && typeof presign.headers === "object"
          ? (presign.headers as Record<string, string>)
          : {}
      if (!uploadUrl) {
        return textResult({ error: "Rookie did not return an upload_url", details: presign }, true)
      }

      // 2. PUT bytes directly to cloud TOS (no bearer token!)
      const putRes = await this.fetchImpl(uploadUrl, {
        method: "PUT",
        headers,
        body: fileBytes,
      })
      if (!putRes.ok) {
        return textResult(
          { error: `Cloud storage PUT failed with HTTP ${putRes.status}` },
          true,
        )
      }

      // 3. Register uploaded media as a frozen SourceSnapshot in the Rookie project
      const registered = await ctx.callUpstreamTool("rookie_register_media", {
        request_id: requestId,
        format,
        title,
        sha256,
      })
      return textResult({
        ...registered,
        uploaded_from: sourcePath,
        trimmed: cleanupTemp,
        size_bytes: fileBytes.byteLength,
      })
    } finally {
      if (cleanupTemp && existsSync(uploadPath)) {
        try {
          unlinkSync(uploadPath)
        } catch {
          // Ignore temp cleanup errors
        }
      }
    }
  }
}
