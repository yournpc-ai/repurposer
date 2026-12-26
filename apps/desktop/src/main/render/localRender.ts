import { execFile, spawn, type ChildProcess } from "node:child_process"
import { accessSync, constants, existsSync } from "node:fs"
import { createServer } from "node:net"
import os from "node:os"
import { dirname, join, resolve } from "node:path"
import { promisify } from "node:util"

import { resolveBinary } from "../agents/shellEnv"

const exec = promisify(execFile)

export type DesktopVideoEncoderId =
  | "h264_videotoolbox"
  | "h264_nvenc"
  | "h264_qsv"
  | "h264_amf"
  | "libx264"

export interface DesktopRenderCapabilities {
  platform: NodeJS.Platform
  arch: string
  cpuCount: number
  memoryGb: number
  ffmpegPath: string | null
  ffprobePath: string | null
  chromiumPath: string | null
  fontsDir: string | null
  renderWorkerEntry: string | null
  videoEncoder: DesktopVideoEncoderId | null
  hwAccelerated: boolean
  availableEncoders: DesktopVideoEncoderId[]
  recommendedChromePoolSize: number
  recommendedPageLimit: number
  localRenderReady: boolean
  recommendedRoute: "local" | "cloud"
  missingComponents: string[]
  fallbackReason: string | null
  probedAt: number
}

export interface DesktopLocalRenderStatus {
  running: boolean
  endpoint: string | null
  port: number | null
  pid: number | null
  capabilities: DesktopRenderCapabilities
  error: string | null
}

export interface LocalRenderServiceOptions {
  dataDir: string
  resourcesPath: string
  isPackaged: boolean
  workspaceRoot?: string
  shellEnv: () => Promise<Record<string, string>>
}

interface EncoderProbeCandidate {
  id: DesktopVideoEncoderId
  hwAccelerated: boolean
  args: string[]
}

function isExecutable(filePath: string): boolean {
  try {
    accessSync(filePath, process.platform === "win32" ? constants.F_OK : constants.X_OK)
    return true
  } catch {
    return false
  }
}

export function computeDesktopChromePoolSize(cpuCount: number, memoryGb: number): number {
  if (cpuCount >= 16 && memoryGb >= 24) return 3
  if (cpuCount >= 8 && memoryGb >= 12) return 2
  return 1
}

export function computeDesktopPageLimit(chromePoolSize: number, cpuCount: number, memoryGb: number): number {
  if (chromePoolSize >= 3 && cpuCount >= 16 && memoryGb >= 24) return 8
  if (chromePoolSize >= 2 && cpuCount >= 8 && memoryGb >= 12) return 6
  return 4
}

function encoderCandidatesForPlatform(platform: NodeJS.Platform): EncoderProbeCandidate[] {
  const vtQuality: EncoderProbeCandidate = {
    id: "h264_videotoolbox",
    hwAccelerated: true,
    args: ["-c:v", "h264_videotoolbox", "-profile:v", "high", "-allow_sw", "0", "-q:v", "68", "-realtime", "false", "-bf", "0"],
  }
  const vtBitrate: EncoderProbeCandidate = {
    id: "h264_videotoolbox",
    hwAccelerated: true,
    args: ["-c:v", "h264_videotoolbox", "-profile:v", "high", "-allow_sw", "0", "-b:v", "12M", "-bf", "0"],
  }
  const nvenc: EncoderProbeCandidate = {
    id: "h264_nvenc",
    hwAccelerated: true,
    args: ["-c:v", "h264_nvenc", "-profile:v", "high", "-preset", "p4", "-tune", "hq", "-rc", "vbr", "-cq", "19", "-b:v", "0", "-bf", "0"],
  }
  const qsv: EncoderProbeCandidate = {
    id: "h264_qsv",
    hwAccelerated: true,
    args: ["-c:v", "h264_qsv", "-profile:v", "high", "-global_quality", "19", "-bf", "0"],
  }
  const amf: EncoderProbeCandidate = {
    id: "h264_amf",
    hwAccelerated: true,
    args: ["-c:v", "h264_amf", "-profile:v", "high", "-quality", "quality", "-rc", "cqp", "-qp_i", "18", "-qp_p", "18", "-bf", "0"],
  }
  const x264: EncoderProbeCandidate = {
    id: "libx264",
    hwAccelerated: false,
    args: ["-c:v", "libx264", "-profile:v", "high", "-threads", "2", "-bf", "0", "-preset", "veryfast", "-crf", "18"],
  }
  if (platform === "darwin") return [vtQuality, vtBitrate, x264]
  return [nvenc, qsv, amf, x264]
}

async function probeFfmpegEncoders(
  ffmpegPath: string,
  platform: NodeJS.Platform,
): Promise<{ selected: DesktopVideoEncoderId | null; hwAccelerated: boolean; available: DesktopVideoEncoderId[] }> {
  let listed = new Set<string>()
  try {
    const { stdout } = await exec(ffmpegPath, ["-hide_banner", "-encoders"], {
      timeout: 5_000,
      maxBuffer: 8 * 1024 * 1024,
    })
    for (const line of stdout.split("\n")) {
      const m = /^\s*V\S*\s+(\S+)\s/.exec(line)
      if (m?.[1]) listed.add(m[1])
    }
  } catch {
    return { selected: null, hwAccelerated: false, available: [] }
  }

  const available: DesktopVideoEncoderId[] = []
  let selected: EncoderProbeCandidate | null = null

  for (const candidate of encoderCandidatesForPlatform(platform)) {
    if (!listed.has(candidate.id) || available.includes(candidate.id)) continue
    try {
      await exec(
        ffmpegPath,
        [
          "-nostdin",
          "-hide_banner",
          "-v", "error",
          "-f", "lavfi",
          "-i", "color=c=black:s=64x64:r=30",
          "-frames:v", "2",
          ...candidate.args,
          "-pix_fmt", "yuv420p",
          "-color_primaries", "bt709",
          "-color_trc", "bt709",
          "-colorspace", "bt709",
          "-f", "null",
          "-",
        ],
        { timeout: 6_000, maxBuffer: 2 * 1024 * 1024 },
      )
      available.push(candidate.id)
      if (!selected) selected = candidate
    } catch {
      // Hardware encoder compiled in but driver/GPU unavailable on this host.
    }
  }

  return {
    selected: selected?.id ?? null,
    hwAccelerated: selected?.hwAccelerated ?? false,
    available,
  }
}

function findFreePort(): Promise<number> {
  return new Promise((resolvePort, reject) => {
    const srv = createServer()
    srv.unref()
    srv.on("error", reject)
    srv.listen(0, "127.0.0.1", () => {
      const addr = srv.address()
      const port = typeof addr === "object" && addr ? addr.port : 0
      srv.close(() => (port > 0 ? resolvePort(port) : reject(new Error("Could not allocate local render port"))))
    })
  })
}

async function waitForHealth(endpoint: string, timeoutMs: number): Promise<boolean> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`${endpoint}/health`, { signal: AbortSignal.timeout(1_500) })
      if (res.ok) return true
    } catch {
      // Worker still starting.
    }
    await new Promise((r) => setTimeout(r, 250))
  }
  return false
}

export function resolveDefaultWorkspaceRoot(startDir: string): string {
  let cursor = resolve(startDir)
  for (let depth = 0; depth < 6; depth += 1) {
    if (
      existsSync(join(cursor, "apps", "render", "src", "server.ts")) ||
      existsSync(join(cursor, "scratch", "ffmpeg-static"))
    ) {
      return cursor
    }
    const parent = dirname(cursor)
    if (parent === cursor) break
    cursor = parent
  }
  return resolve(startDir, "../../..")
}

export class LocalRenderService {
  private readonly dataDir: string
  private readonly resourcesPath: string
  private readonly isPackaged: boolean
  private readonly workspaceRoot: string
  private readonly shellEnv: () => Promise<Record<string, string>>
  private cachedCapabilities: DesktopRenderCapabilities | null = null
  private child: ChildProcess | null = null
  private port: number | null = null
  private starting: Promise<DesktopLocalRenderStatus> | null = null
  private lastError: string | null = null

  constructor(options: LocalRenderServiceOptions) {
    this.dataDir = options.dataDir
    this.resourcesPath = options.resourcesPath
    this.isPackaged = options.isPackaged
    this.workspaceRoot = options.workspaceRoot ?? resolveDefaultWorkspaceRoot(__dirname)
    this.shellEnv = options.shellEnv
  }

  private async resolveMediaTool(name: "ffmpeg" | "ffprobe", env: Record<string, string>): Promise<string | null> {
    const ext = process.platform === "win32" ? `${name}.exe` : name
    const explicit = env[name === "ffmpeg" ? "ROOKIE_FFMPEG" : "ROOKIE_FFPROBE"]
    const candidates = [
      ...(explicit ? [explicit] : []),
      join(this.resourcesPath, "runtime", "bin", ext),
      join(this.dataDir, "runtime", "bin", ext),
      ...(!this.isPackaged ? [join(this.workspaceRoot, "scratch", "ffmpeg-static", ext)] : []),
    ]
    for (const candidate of candidates) {
      if (isExecutable(candidate)) return candidate
    }
    return resolveBinary(name, env.PATH ?? "")
  }

  private resolveChromium(env: Record<string, string>): string | null {
    const explicit = env.ROOKIE_CHROME
    const platformCandidates =
      process.platform === "darwin"
        ? [
            join(this.resourcesPath, "runtime", "chromium", "chrome-headless-shell"),
            join(this.dataDir, "runtime", "chromium", "chrome-headless-shell"),
            "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
            "/Applications/Chromium.app/Contents/MacOS/Chromium",
          ]
        : process.platform === "win32"
          ? [
              join(this.resourcesPath, "runtime", "chromium", "chrome-headless-shell.exe"),
              join(this.dataDir, "runtime", "chromium", "chrome-headless-shell.exe"),
              "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
              "C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe",
            ]
          : [
              join(this.resourcesPath, "runtime", "chromium", "chrome-headless-shell"),
              join(this.dataDir, "runtime", "chromium", "chrome-headless-shell"),
              "/usr/bin/chromium",
              "/usr/bin/chromium-browser",
              "/usr/bin/google-chrome",
            ]
    const candidates = [...(explicit ? [explicit] : []), ...platformCandidates]
    for (const candidate of candidates) {
      if (isExecutable(candidate)) return candidate
    }
    return null
  }

  private resolveFontsDir(): string | null {
    const candidates = [
      join(this.resourcesPath, "runtime", "fonts"),
      join(this.dataDir, "runtime", "fonts"),
      ...(!this.isPackaged ? [join(this.workspaceRoot, "apps", "api", "assets", "fonts")] : []),
    ]
    return candidates.find((dir) => existsSync(dir)) ?? null
  }

  private resolveRenderWorkerEntry(): string | null {
    const packagedEntry = join(this.resourcesPath, "render-worker", "server.mjs")
    if (existsSync(packagedEntry)) return packagedEntry
    if (!this.isPackaged) {
      const devEntry = join(this.workspaceRoot, "apps", "render", "src", "server.ts")
      if (existsSync(devEntry)) return devEntry
    }
    return null
  }

  async getCapabilities(forceRefresh = false): Promise<DesktopRenderCapabilities> {
    if (this.cachedCapabilities && !forceRefresh) return this.cachedCapabilities

    const env = await this.shellEnv()
    const platform = process.platform
    const arch = process.arch
    const cpuCount = os.availableParallelism ? os.availableParallelism() : os.cpus().length
    const memoryGb = Math.round((os.totalmem() / 1024 ** 3) * 10) / 10
    const recommendedChromePoolSize = computeDesktopChromePoolSize(cpuCount, memoryGb)
    const recommendedPageLimit = computeDesktopPageLimit(recommendedChromePoolSize, cpuCount, memoryGb)

    const [ffmpegPath, ffprobePath] = await Promise.all([
      this.resolveMediaTool("ffmpeg", env),
      this.resolveMediaTool("ffprobe", env),
    ])
    const chromiumPath = this.resolveChromium(env)
    const fontsDir = this.resolveFontsDir()
    const renderWorkerEntry = this.resolveRenderWorkerEntry()

    const encoderProbe = ffmpegPath
      ? await probeFfmpegEncoders(ffmpegPath, platform)
      : { selected: null, hwAccelerated: false, available: [] as DesktopVideoEncoderId[] }

    const missingComponents: string[] = []
    if (!ffmpegPath) missingComponents.push("ffmpeg")
    if (!ffprobePath) missingComponents.push("ffprobe")
    if (!chromiumPath) missingComponents.push("chromium")
    if (!renderWorkerEntry) missingComponents.push("render-worker")
    if (ffmpegPath && !encoderProbe.selected) missingComponents.push("h264-encoder")

    const meetsHardwareFloor = cpuCount >= 4 && memoryGb >= 8
    const localRenderReady = missingComponents.length === 0 && meetsHardwareFloor
    let fallbackReason: string | null = null
    if (!localRenderReady) {
      fallbackReason =
        missingComponents.length > 0
          ? `Missing local render components: ${missingComponents.join(", ")}`
          : `Host hardware below local render floor (${cpuCount} CPUs, ${memoryGb} GB RAM)`
    }

    const caps: DesktopRenderCapabilities = {
      platform,
      arch,
      cpuCount,
      memoryGb,
      ffmpegPath,
      ffprobePath,
      chromiumPath,
      fontsDir,
      renderWorkerEntry,
      videoEncoder: encoderProbe.selected,
      hwAccelerated: encoderProbe.hwAccelerated,
      availableEncoders: encoderProbe.available,
      recommendedChromePoolSize,
      recommendedPageLimit,
      localRenderReady,
      recommendedRoute: localRenderReady ? "local" : "cloud",
      missingComponents,
      fallbackReason,
      probedAt: Date.now(),
    }
    this.cachedCapabilities = caps
    return caps
  }

  async getStatus(): Promise<DesktopLocalRenderStatus> {
    const capabilities = await this.getCapabilities()
    const running = Boolean(this.child && this.child.exitCode === null && this.port)
    return {
      running,
      endpoint: running && this.port ? `http://127.0.0.1:${this.port}` : null,
      port: running ? this.port : null,
      pid: running ? (this.child?.pid ?? null) : null,
      capabilities,
      error: this.lastError,
    }
  }

  async ensureStarted(): Promise<DesktopLocalRenderStatus> {
    if (this.child && this.child.exitCode === null && this.port) {
      return this.getStatus()
    }
    if (this.starting) return this.starting

    this.starting = (async () => {
      this.lastError = null
      const caps = await this.getCapabilities(true)
      if (!caps.localRenderReady || !caps.renderWorkerEntry) {
        this.lastError = caps.fallbackReason ?? "Local render runtime unavailable"
        return this.getStatus()
      }

      const env = await this.shellEnv()
      const port = await findFreePort()
      const workerEnv: NodeJS.ProcessEnv = {
        ...env,
        RENDER_PORT: String(port),
        ROOKIE_CHROME_POOL_SIZE: String(caps.recommendedChromePoolSize),
        ROOKIE_RENDER_PAGE_LIMIT: String(caps.recommendedPageLimit),
        ...(caps.ffmpegPath ? { ROOKIE_FFMPEG: caps.ffmpegPath } : {}),
        ...(caps.ffprobePath ? { ROOKIE_FFPROBE: caps.ffprobePath } : {}),
        ...(caps.chromiumPath ? { ROOKIE_CHROME: caps.chromiumPath } : {}),
        ...(caps.videoEncoder ? { ROOKIE_VIDEO_ENCODER: caps.videoEncoder } : {}),
      }

      let command: string
      let args: string[]
      let cwd: string
      if (caps.renderWorkerEntry.endsWith(".mjs") || caps.renderWorkerEntry.endsWith(".cjs")) {
        // Zero-dev-env packaged execution: reuse Electron's bundled Node runtime.
        command = process.execPath
        args = [caps.renderWorkerEntry]
        cwd = dirname(caps.renderWorkerEntry)
        workerEnv.ELECTRON_RUN_AS_NODE = "1"
      } else {
        const tsxBin = join(this.workspaceRoot, "apps", "render", "node_modules", ".bin", process.platform === "win32" ? "tsx.cmd" : "tsx")
        command = isExecutable(tsxBin) ? tsxBin : (await resolveBinary("tsx", env.PATH ?? "")) ?? "tsx"
        args = [caps.renderWorkerEntry]
        cwd = join(this.workspaceRoot, "apps", "render")
      }

      const child = spawn(command, args, {
        cwd,
        env: workerEnv,
        stdio: ["ignore", "pipe", "pipe"],
      })
      let stderrTail = ""
      child.stderr?.setEncoding("utf8").on("data", (chunk: string) => {
        stderrTail = (stderrTail + chunk).slice(-2048)
      })
      child.once("exit", (code) => {
        if (this.child === child) {
          this.child = null
          this.port = null
          if (code && code !== 0) {
            this.lastError = `Local render worker exited (${code}): ${stderrTail.trim().slice(0, 300)}`
          }
        }
      })

      this.child = child
      this.port = port

      const endpoint = `http://127.0.0.1:${port}`
      const healthy = await waitForHealth(endpoint, 15_000)
      if (!healthy) {
        this.lastError = stderrTail.trim() || "Local render worker failed health check"
        await this.stop()
      }
      return this.getStatus()
    })().finally(() => {
      this.starting = null
    })

    return this.starting
  }

  async stop(): Promise<DesktopLocalRenderStatus> {
    const proc = this.child
    this.child = null
    this.port = null
    if (proc && proc.exitCode === null) {
      await new Promise<void>((resolveStop) => {
        const killer = setTimeout(() => {
          try { proc.kill("SIGKILL") } catch {}
          resolveStop()
        }, 3_000)
        proc.once("exit", () => {
          clearTimeout(killer)
          resolveStop()
        })
        try { proc.kill("SIGTERM") } catch {
          clearTimeout(killer)
          resolveStop()
        }
      })
    }
    return this.getStatus()
  }

  dispose(): Promise<void> {
    return this.stop().then(() => undefined)
  }
}
