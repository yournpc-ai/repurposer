/** Browser host for docs/HTML_RUNTIME_CONTRACT.md §3–4. One bridge per iframe mount. */
export interface RuntimeIdentity {
  version_id: string
  content_digest: string
}

export interface RuntimePoint { x: number; y: number }
export interface RuntimeBox extends RuntimePoint { width: number; height: number }
export interface RuntimeHit {
  scene_id: string
  clip_id: string
  object_id: string
  object_kind: string
  bbox: RuntimeBox
}

type RecordData = Record<string, unknown>
const record = (value: unknown): value is RecordData =>
  value !== null && typeof value === "object" && !Array.isArray(value)
const nonempty = (value: unknown): value is string => typeof value === "string" && value.length > 0
const unit = (value: unknown): value is number =>
  typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= 1
function exact(value: RecordData, fields: readonly string[]) {
  return Object.keys(value).length === fields.length && fields.every(field => Object.hasOwn(value, field))
}

export function isRuntimeIdentity(value: unknown): value is RuntimeIdentity {
  return record(value) && typeof value.version_id === "string" &&
    /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(value.version_id) &&
    typeof value.content_digest === "string" && /^[\da-f]{64}$/.test(value.content_digest)
}

function isPoint(value: unknown): value is RuntimePoint {
  return record(value) && exact(value, ["x", "y"]) && unit(value.x) && unit(value.y)
}

function isBox(value: unknown): value is RuntimeBox {
  return record(value) && exact(value, ["x", "y", "width", "height"]) &&
    unit(value.x) && unit(value.y) && unit(value.width) && unit(value.height) &&
    value.width > 0 && value.height > 0 &&
    value.width <= 1 - value.x + Number.EPSILON && value.height <= 1 - value.y + Number.EPSILON
}

function isHit(value: unknown): value is RuntimeHit {
  return record(value) && exact(value, ["scene_id", "clip_id", "object_id", "object_kind", "bbox"]) &&
    nonempty(value.scene_id) && nonempty(value.clip_id) && nonempty(value.object_id) &&
    nonempty(value.object_kind) && isBox(value.bbox)
}

export function resolveRuntimeEntryUrl(
  raw: string, pageUrl: string, apiUrl: string = import.meta.env.VITE_API_URL || "",
  development: boolean = import.meta.env.DEV,
): string | null {
  if (!nonempty(raw) || raw.trim() !== raw || /[\\\u0000-\u001f\u007f]/.test(raw) || raw.startsWith("//")) return null
  try {
    const page = new URL(pageUrl)
    const url = new URL(raw, page)
    if (url.username || url.password) return null
    const sameOrigin = url.origin === page.origin
    if (url.protocol === "https:" && (sameOrigin || url.origin === new URL(apiUrl, page).origin)) return url.href
    const local = url.hostname === "localhost" || url.hostname === "127.0.0.1"
    const relative = !/^[a-z][a-z0-9+.-]*:/i.test(raw)
    return development && url.protocol === "http:" && (local || (relative && sameOrigin)) ? url.href : null
  } catch {
    return null
  }
}

export interface RookieRuntimeBridge {
  readonly ready: Promise<void>
  play(): Promise<void>
  pause(): Promise<void>
  seek(frame: number): Promise<void>
  hitTest(point: RuntimePoint): Promise<RuntimeHit | null>
  hitTestBox(box: RuntimeBox): Promise<RuntimeHit[]>
  dispose(): void
}

const channel = "rookie-runtime-v1"
const envelope = ["channel", "version_id", "content_digest", "type"]
const reply = [...envelope, "request_id"]
const invalid = Symbol("invalid response")
const timeoutMs = 30_000
let sequence = 0

interface Pending {
  accept(message: RecordData): boolean
  reject(error: Error): void
  timer: number
}

export function createRookieRuntimeBridge(
  iframe: HTMLIFrameElement, identity: RuntimeIdentity, durationFrames: number,
): RookieRuntimeBridge {
  if (!isRuntimeIdentity(identity) || !Number.isSafeInteger(durationFrames) || durationFrames < 1) {
    throw new Error("Invalid runtime mount")
  }
  const host = iframe.ownerDocument.defaultView
  if (!host) throw new Error("Missing iframe host")
  const { version_id, content_digest } = identity
  const pending = new Map<string, Pending>()
  let peer: Window | null = null
  let closed = false
  let resolveReady!: () => void
  let rejectReady!: (error: Error) => void
  const ready = new Promise<void>((resolve, reject) => {
    resolveReady = resolve
    rejectReady = reject
  })
  const readyTimer = host.setTimeout(() => close(new Error("Runtime readiness timed out")), timeoutMs)

  function close(error: Error) {
    if (closed) return
    closed = true
    peer = null
    host!.removeEventListener("message", receive)
    host!.clearTimeout(readyTimer)
    rejectReady(error)
    for (const entry of pending.values()) {
      host!.clearTimeout(entry.timer)
      entry.reject(error)
    }
    pending.clear()
  }

  function receive(event: MessageEvent<unknown>) {
    const frameWindow = iframe.contentWindow
    if (!frameWindow || event.source !== frameWindow || event.origin !== "null" || (peer && peer !== frameWindow)) return
    const message = event.data
    if (!record(message) || message.channel !== channel ||
      message.version_id !== version_id || message.content_digest !== content_digest) return
    if (message.type === "ready" && exact(message, envelope)) {
      peer = frameWindow
      host!.clearTimeout(readyTimer)
      resolveReady()
      return
    }
    if (!peer || !nonempty(message.request_id)) return
    const entry = pending.get(message.request_id)
    if (!entry) return
    if (message.type === "error" && exact(message, [...reply, "code"]) &&
      (message.code === "invalid_frame" || message.code === "invalid_override" || message.code === "runtime_error")) {
      entry.reject(new Error(message.code))
    } else if (!entry.accept(message)) return
    host!.clearTimeout(entry.timer)
    pending.delete(message.request_id)
  }
  host.addEventListener("message", receive)

  function request<T>(
    command: RecordData, expected: string, fields: string[], read: (message: RecordData) => T | typeof invalid,
  ): Promise<T> {
    const target = peer
    if (!target || target !== iframe.contentWindow) return Promise.reject(new Error("Runtime unavailable"))
    const request_id = String(++sequence)
    return new Promise<T>((resolve, reject) => {
      const timer = host!.setTimeout(() => {
        pending.delete(request_id)
        reject(new Error("Runtime request timed out"))
      }, timeoutMs)
      pending.set(request_id, {
        timer, reject,
        accept(message) {
          if (message.type !== expected || !exact(message, [...reply, ...fields])) return false
          const value = read(message)
          if (value === invalid) return false
          resolve(value)
          return true
        },
      })
      try {
        target.postMessage({ channel, version_id, content_digest, request_id, ...command }, "*")
      } catch (error) {
        pending.delete(request_id)
        host!.clearTimeout(timer)
        reject(error)
      }
    })
  }

  return {
    ready,
    play: () => request({ type: "play" }, "playing", [], () => undefined),
    pause: () => request({ type: "pause" }, "paused", [], () => undefined),
    seek(frame) {
      if (!Number.isSafeInteger(frame) || frame < 0 || frame >= durationFrames) {
        return Promise.reject(new RangeError("invalid_frame"))
      }
      return request<void>({ type: "seek", frame }, "seeked", ["frame"], msg => msg.frame === frame ? undefined : invalid)
    },
    hitTest(point) {
      if (!isPoint(point)) return Promise.reject(new RangeError("Invalid hit point"))
      return request<RuntimeHit | null>({ type: "hit_test", point }, "hit_result", ["hit"],
        msg => msg.hit === null || isHit(msg.hit) ? msg.hit : invalid)
    },
    hitTestBox(box) {
      if (!isBox(box)) return Promise.reject(new RangeError("Invalid hit box"))
      return request<RuntimeHit[]>({ type: "hit_test_box", box }, "box_result", ["hits"],
        msg => Array.isArray(msg.hits) && Array.from(msg.hits).every(isHit) ? msg.hits : invalid)
    },
    dispose: () => close(new DOMException("Runtime unmounted", "AbortError")),
  }
}
