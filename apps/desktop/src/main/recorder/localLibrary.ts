import { execFile } from "node:child_process"
import { randomBytes } from "node:crypto"
import {
  createReadStream,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  statSync,
  type Stats,
  unlinkSync,
  writeFileSync,
} from "node:fs"
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http"
import { basename, extname, join } from "node:path"
import { promisify } from "node:util"

const exec = promisify(execFile)

const VIDEO_EXTS = new Set([".mp4", ".mov", ".webm", ".m4v"])
const IMAGE_EXTS = new Set([".png", ".jpg", ".jpeg", ".webp"])
const THUMB_EXTS = new Set([".jpg", ".jpeg", ".webp", ".png"])

export interface LocalRecordingItem {
  id: string
  filename: string
  title: string
  mediaKind?: "video" | "image"
  filePath: string
  streamUrl: string
  posterUrl: string | null
  sizeBytes: number
  durationSeconds: number | null
  width: number | null
  height: number | null
  createdAt: string
}

interface CachedMeta {
  sizeBytes: number
  mtimeMs: number
  durationSeconds: number | null
  width: number | null
  height: number | null
  posterName: string | null
}

export interface LocalRecordingsLibraryOptions {
  outputDir: string
  allowedOrigin: string
  resolveMediaTools: () => Promise<{ ffmpegPath: string | null; ffprobePath: string | null }>
}

export function isSafeRecordingFilename(name: string): boolean {
  if (!name || name.startsWith(".") || name.includes("/") || name.includes("\\") || name.includes("..")) {
    return false
  }
  if (basename(name) !== name) return false
  const ext = extname(name).toLowerCase()
  return VIDEO_EXTS.has(ext) || IMAGE_EXTS.has(ext)
}

function isLocalImageFilename(name: string): boolean {
  return IMAGE_EXTS.has(extname(name).toLowerCase())
}

function readPngDimensions(filePath: string): { width: number | null; height: number | null } {
  try {
    const buf = readFileSync(filePath)
    if (buf.length >= 24 && buf.readUInt32BE(0) === 0x89504e47) {
      return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) }
    }
  } catch {
    // ignore malformed image header
  }
  return { width: null, height: null }
}

function isSafeThumbFilename(name: string): boolean {
  if (!name || name.startsWith(".") || name.includes("/") || name.includes("\\") || name.includes("..")) {
    return false
  }
  if (basename(name) !== name) return false
  return THUMB_EXTS.has(extname(name).toLowerCase())
}

function mimeForFile(filename: string): string {
  switch (extname(filename).toLowerCase()) {
    case ".mp4":
    case ".m4v":
      return "video/mp4"
    case ".mov":
      return "video/quicktime"
    case ".webm":
      return "video/webm"
    case ".jpg":
    case ".jpeg":
      return "image/jpeg"
    case ".webp":
      return "image/webp"
    case ".png":
      return "image/png"
    default:
      return "application/octet-stream"
  }
}

export class LocalRecordingsLibrary {
  private readonly outputDir: string
  private readonly thumbsDir: string
  private readonly indexPath: string
  private readonly allowedOrigin: string
  private readonly resolveMediaTools: LocalRecordingsLibraryOptions["resolveMediaTools"]
  private readonly token: string

  private server: Server | null = null
  private port: number | null = null
  private starting: Promise<string> | null = null
  private cache: Record<string, CachedMeta> = {}

  constructor(options: LocalRecordingsLibraryOptions) {
    this.outputDir = options.outputDir
    this.thumbsDir = join(options.outputDir, ".thumbs")
    this.indexPath = join(this.thumbsDir, "index.json")
    this.allowedOrigin = options.allowedOrigin
    this.resolveMediaTools = options.resolveMediaTools
    this.token = randomBytes(24).toString("hex")
    this.loadCache()
  }

  private loadCache(): void {
    try {
      if (!existsSync(this.indexPath)) return
      const parsed = JSON.parse(readFileSync(this.indexPath, "utf8")) as unknown
      if (parsed && typeof parsed === "object") {
        this.cache = parsed as Record<string, CachedMeta>
      }
    } catch {
      this.cache = {}
    }
  }

  private saveCache(): void {
    try {
      mkdirSync(this.thumbsDir, { recursive: true })
      writeFileSync(this.indexPath, JSON.stringify(this.cache, null, 2), { mode: 0o600 })
    } catch {
      // Cache persistence is best-effort.
    }
  }

  async ensureStarted(): Promise<string> {
    if (this.server && this.port) {
      return `http://127.0.0.1:${this.port}/r/${this.token}`
    }
    if (this.starting) return this.starting

    this.starting = new Promise<string>((resolveBase, reject) => {
      const server = createServer((req, res) => this.handleRequest(req, res))
      server.once("error", (err) => {
        this.starting = null
        reject(err)
      })
      server.listen(0, "127.0.0.1", () => {
        const addr = server.address()
        if (!addr || typeof addr !== "object" || addr.port <= 0) {
          this.starting = null
          server.close()
          reject(new Error("Failed to bind local recordings server"))
          return
        }
        this.server = server
        this.port = addr.port
        this.starting = null
        resolveBase(`http://127.0.0.1:${addr.port}/r/${this.token}`)
      })
    })
    return this.starting
  }

  private corsOrigin(req: IncomingMessage): string | null {
    const origin = req.headers.origin
    if (!origin) return this.allowedOrigin
    if (origin === this.allowedOrigin) return origin
    if (/^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin)) return origin
    return null
  }

  private handleRequest(req: IncomingMessage, res: ServerResponse): void {
    const allowOrigin = this.corsOrigin(req)
    const setCommonHeaders = () => {
      if (allowOrigin) {
        res.setHeader("Access-Control-Allow-Origin", allowOrigin)
        res.setHeader("Vary", "Origin")
      }
      res.setHeader("Access-Control-Allow-Methods", "GET, HEAD, OPTIONS")
      res.setHeader("Access-Control-Allow-Headers", "Range")
      res.setHeader("Cross-Origin-Resource-Policy", "cross-origin")
      res.setHeader("Cache-Control", "private, max-age=300")
    }

    if (req.method === "OPTIONS") {
      setCommonHeaders()
      res.writeHead(204)
      res.end()
      return
    }
    if (req.method !== "GET" && req.method !== "HEAD") {
      res.writeHead(405)
      res.end()
      return
    }

    const rawUrl = req.url ?? ""
    const pathname = rawUrl.split("?")[0] ?? ""
    const prefix = `/r/${this.token}/`
    if (!pathname.startsWith(prefix)) {
      res.writeHead(403)
      res.end()
      return
    }

    const rel = pathname.slice(prefix.length)
    let filePath: string | null = null
    if (rel.startsWith("thumbs/")) {
      let name: string
      try {
        name = decodeURIComponent(rel.slice("thumbs/".length))
      } catch {
        res.writeHead(400)
        res.end()
        return
      }
      if (isSafeThumbFilename(name)) {
        filePath = join(this.thumbsDir, name)
      }
    } else {
      let name: string
      try {
        name = decodeURIComponent(rel)
      } catch {
        res.writeHead(400)
        res.end()
        return
      }
      if (isSafeRecordingFilename(name)) {
        filePath = join(this.outputDir, name)
      }
    }

    if (!filePath || !existsSync(filePath)) {
      res.writeHead(404)
      res.end()
      return
    }

    let stats
    try {
      stats = statSync(filePath)
      if (!stats.isFile()) {
        res.writeHead(404)
        res.end()
        return
      }
    } catch {
      res.writeHead(404)
      res.end()
      return
    }

    setCommonHeaders()
    const total = stats.size
    const contentType = mimeForFile(filePath)
    res.setHeader("Accept-Ranges", "bytes")
    res.setHeader("Content-Type", contentType)

    const rangeHeader = req.headers.range
    if (rangeHeader && /^bytes=\d*-\d*$/.test(rangeHeader)) {
      const [startStr, endStr] = rangeHeader.replace("bytes=", "").split("-")
      let start = startStr ? Number.parseInt(startStr, 10) : 0
      let end = endStr ? Number.parseInt(endStr, 10) : total - 1
      if (!startStr && endStr) {
        const suffix = Number.parseInt(endStr, 10)
        start = Math.max(0, total - suffix)
        end = total - 1
      }
      if (!Number.isFinite(start) || !Number.isFinite(end) || start > end || start >= total) {
        res.setHeader("Content-Range", `bytes */${total}`)
        res.writeHead(416)
        res.end()
        return
      }
      end = Math.min(end, total - 1)
      res.setHeader("Content-Range", `bytes ${start}-${end}/${total}`)
      res.setHeader("Content-Length", String(end - start + 1))
      res.writeHead(206)
      if (req.method === "HEAD") {
        res.end()
        return
      }
      const stream = createReadStream(filePath, { start, end })
      stream.on("error", () => res.destroy())
      stream.pipe(res)
      return
    }

    res.setHeader("Content-Length", String(total))
    res.writeHead(200)
    if (req.method === "HEAD") {
      res.end()
      return
    }
    const stream = createReadStream(filePath)
    stream.on("error", () => res.destroy())
    stream.pipe(res)
  }

  private async probeAndThumb(
    filename: string,
    filePath: string,
    stats: { size: number; mtimeMs: number },
    hintDurationSeconds?: number | null,
  ): Promise<CachedMeta> {
    const existing = this.cache[filename]
    if (
      existing &&
      existing.sizeBytes === stats.size &&
      Math.abs(existing.mtimeMs - stats.mtimeMs) < 10 &&
      (!existing.posterName || existsSync(join(this.thumbsDir, existing.posterName)))
    ) {
      return existing
    }

    let durationSeconds: number | null = hintDurationSeconds ?? null
    let width: number | null = null
    let height: number | null = null
    let posterName: string | null = null

    if (isLocalImageFilename(filename)) {
      const dims = readPngDimensions(filePath)
      width = dims.width
      height = dims.height
      const meta: CachedMeta = {
        sizeBytes: stats.size,
        mtimeMs: stats.mtimeMs,
        durationSeconds: null,
        width,
        height,
        posterName: null,
      }
      this.cache[filename] = meta
      this.saveCache()
      return meta
    }

    const tools = await this.resolveMediaTools().catch(() => ({ ffmpegPath: null, ffprobePath: null }))
    if (tools.ffprobePath) {
      try {
        const { stdout } = await exec(
          tools.ffprobePath,
          [
            "-v",
            "error",
            "-show_entries",
            "format=duration:stream=width,height",
            "-select_streams",
            "v:0",
            "-of",
            "json",
            filePath,
          ],
          { timeout: 8_000, maxBuffer: 1024 * 1024 },
        )
        const parsed = JSON.parse(stdout) as {
          format?: { duration?: string }
          streams?: Array<{ width?: number; height?: number }>
        }
        const dur = Number(parsed.format?.duration)
        if (Number.isFinite(dur) && dur > 0) durationSeconds = Math.round(dur * 10) / 10
        const stream = parsed.streams?.[0]
        if (typeof stream?.width === "number" && stream.width > 0) width = stream.width
        if (typeof stream?.height === "number" && stream.height > 0) height = stream.height
      } catch {
        // Keep fallback metadata.
      }
    }

    if (tools.ffmpegPath) {
      try {
        mkdirSync(this.thumbsDir, { recursive: true })
        const stem = filename.slice(0, -extname(filename).length)
        const candidatePoster = `${stem}.jpg`
        const posterPath = join(this.thumbsDir, candidatePoster)
        const seekSec = durationSeconds && durationSeconds < 0.4 ? "0" : "0.2"
        await exec(
          tools.ffmpegPath,
          [
            "-y",
            "-nostdin",
            "-hide_banner",
            "-v",
            "error",
            "-ss",
            seekSec,
            "-i",
            filePath,
            "-frames:v",
            "1",
            "-vf",
            "scale='min(640,iw)':-2",
            "-q:v",
            "4",
            posterPath,
          ],
          { timeout: 10_000, maxBuffer: 1024 * 1024 },
        )
        if (existsSync(posterPath) && statSync(posterPath).size > 0) {
          posterName = candidatePoster
        }
      } catch {
        // Poster extraction is best-effort.
      }
    }

    const meta: CachedMeta = {
      sizeBytes: stats.size,
      mtimeMs: stats.mtimeMs,
      durationSeconds,
      width,
      height,
      posterName,
    }
    this.cache[filename] = meta
    this.saveCache()
    return meta
  }

  async registerRecording(filePath: string, durationSeconds?: number | null): Promise<LocalRecordingItem | null> {
    const filename = basename(filePath)
    if (!isSafeRecordingFilename(filename) || !existsSync(filePath)) return null
    const stats = statSync(filePath)
    const baseUrl = await this.ensureStarted()
    const meta = await this.probeAndThumb(filename, filePath, stats, durationSeconds)
    return this.toItem(filename, filePath, stats, meta, baseUrl)
  }

  async list(): Promise<LocalRecordingItem[]> {
    if (!existsSync(this.outputDir)) return []
    const names = readdirSync(this.outputDir).filter(isSafeRecordingFilename)
    if (names.length === 0) return []
    const baseUrl = await this.ensureStarted()

    const entries: Array<{ filename: string; filePath: string; stats: Stats }> = []
    for (const filename of names) {
      const filePath = join(this.outputDir, filename)
      try {
        const stats = statSync(filePath)
        if (!stats.isFile() || stats.size <= 0) continue
        entries.push({ filename, filePath, stats })
      } catch {
        // Ignore files removed concurrently during directory scan.
      }
    }
    entries.sort((a, b) => b.stats.mtimeMs - a.stats.mtimeMs)

    const items: LocalRecordingItem[] = []
    for (const entry of entries) {
      const meta = await this.probeAndThumb(entry.filename, entry.filePath, entry.stats)
      items.push(this.toItem(entry.filename, entry.filePath, entry.stats, meta, baseUrl))
    }
    return items
  }

  resolvePath(filename: string): string | null {
    if (!isSafeRecordingFilename(filename)) return null
    const filePath = join(this.outputDir, filename)
    return existsSync(filePath) ? filePath : null
  }

  delete(filename: string): boolean {
    if (!isSafeRecordingFilename(filename)) return false
    const filePath = join(this.outputDir, filename)
    if (!existsSync(filePath)) return false
    try {
      unlinkSync(filePath)
    } catch {
      return false
    }
    const cached = this.cache[filename]
    if (cached?.posterName) {
      const thumbPath = join(this.thumbsDir, cached.posterName)
      try {
        if (existsSync(thumbPath)) unlinkSync(thumbPath)
      } catch {
        // Ignore thumbnail cleanup failure.
      }
    }
    delete this.cache[filename]
    this.saveCache()
    return true
  }

  private toItem(
    filename: string,
    filePath: string,
    stats: { size: number; birthtimeMs: number; mtimeMs: number },
    meta: CachedMeta,
    baseUrl: string,
  ): LocalRecordingItem {
    const ext = extname(filename)
    const title = ext ? filename.slice(0, -ext.length) : filename
    const createdMs = stats.birthtimeMs > 0 ? stats.birthtimeMs : stats.mtimeMs
    const isImage = isLocalImageFilename(filename)
    const streamUrl = `${baseUrl}/${encodeURIComponent(filename)}`
    return {
      id: filename,
      filename,
      title,
      mediaKind: isImage ? "image" : "video",
      filePath,
      streamUrl,
      posterUrl: isImage
        ? streamUrl
        : meta.posterName
          ? `${baseUrl}/thumbs/${encodeURIComponent(meta.posterName)}`
          : null,
      sizeBytes: stats.size,
      durationSeconds: isImage ? null : meta.durationSeconds,
      width: meta.width,
      height: meta.height,
      createdAt: new Date(createdMs).toISOString(),
    }
  }

  dispose(): void {
    if (this.server) {
      try {
        this.server.close()
      } catch {
        // Ignore close errors.
      }
      this.server = null
      this.port = null
    }
  }
}
