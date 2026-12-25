import { execFile, spawn, type ChildProcess } from "node:child_process"
import { existsSync, mkdirSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from "node:fs"
import { basename, join } from "node:path"
import { promisify } from "node:util"

import {
  BrowserWindow,
  Notification,
  clipboard,
  dialog,
  ipcMain,
  screen,
  shell,
  systemPreferences,
  type IpcMainInvokeEvent,
} from "electron"

import {
  DEFAULT_RECORDER_PREFS,
  RECORDER_OVERLAY_IPC,
  RECORDER_OVERLAY_PARTITION,
  buildMacScreencaptureArgs,
  buildRemuxMp4Args,
  clampCaptureRect,
  computeDefaultSelectionRect,
  formatElapsedClock,
  formatRecordingBasename,
  globalToLocalRect,
  intersectRects,
  localToGlobalRect,
  sanitizeRecorderPrefs,
  sanitizeStartRequest,
  type OverlayInitPayload,
  type RemuxMode,
  type ScreenRecorderPrefs,
  type ScreenRecorderStartRequest,
  type ScreenRecorderState,
  type ScreenRecorderStatus,
  type ScreenRect,
} from "./helpers"

const exec = promisify(execFile)

export interface ScreenRecorderServiceOptions {
  dataDir: string
  outputDir: string
  overlayHtmlPath: string
  overlayPreloadPath: string
  getMainWindow: () => BrowserWindow | null
  showMainWindow: () => void
  resolveFfmpegPath: () => Promise<string | null>
  onStateChanged: (state: ScreenRecorderState) => void
  onCompleted?: (result: { filePath: string; durationSeconds: number }) => void
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

function fileNonEmpty(filePath: string): boolean {
  try {
    return existsSync(filePath) && statSync(filePath).size > 0
  } catch {
    return false
  }
}

function safeUnlink(filePath: string): void {
  try {
    if (existsSync(filePath)) unlinkSync(filePath)
  } catch {
    // Best-effort cleanup.
  }
}

export class ScreenRecorderService {
  private readonly prefsPath: string
  private readonly outputDir: string
  private readonly overlayHtmlPath: string
  private readonly overlayPreloadPath: string
  private readonly getMainWindow: () => BrowserWindow | null
  private readonly showMainWindow: () => void
  private readonly resolveFfmpegPath: () => Promise<string | null>
  private readonly onStateChanged: (state: ScreenRecorderState) => void
  private readonly onCompleted?: (result: { filePath: string; durationSeconds: number }) => void

  private prefs: ScreenRecorderPrefs
  private status: ScreenRecorderStatus = "idle"
  private startedAt: number | null = null
  private elapsedSeconds = 0
  private countdownRemaining = 0
  private lastRecordingPath: string | null = null
  private lastRecordingDurationSeconds: number | null = null
  private lastError: string | null = null

  private overlayWindow: BrowserWindow | null = null
  private activeDisplayBounds: ScreenRect | null = null
  private activeScaleFactor = 1
  private preferRookieSnap = false

  private countdownCancelled = false
  private child: ChildProcess | null = null
  private elapsedTimer: NodeJS.Timeout | null = null
  private activeRawMovPath: string | null = null
  private activeFinalMp4Path: string | null = null
  private activeRevealAfterStop = true
  private discardActiveCapture = false
  private stopPromise: Promise<string | null> | null = null
  private resolveChildExit: (() => void) | null = null

  private readonly ipcHandlersRegistered: boolean

  constructor(options: ScreenRecorderServiceOptions) {
    this.prefsPath = join(options.dataDir, "screen-recorder.json")
    this.outputDir = options.outputDir
    this.overlayHtmlPath = options.overlayHtmlPath
    this.overlayPreloadPath = options.overlayPreloadPath
    this.getMainWindow = options.getMainWindow
    this.showMainWindow = options.showMainWindow
    this.resolveFfmpegPath = options.resolveFfmpegPath
    this.onStateChanged = options.onStateChanged
    this.onCompleted = options.onCompleted
    this.prefs = this.loadPrefs()
    this.registerOverlayIpc()
    this.ipcHandlersRegistered = true
  }

  private loadPrefs(): ScreenRecorderPrefs {
    try {
      const raw = JSON.parse(readFileSync(this.prefsPath, "utf8")) as unknown
      return sanitizeRecorderPrefs(raw)
    } catch {
      return { ...DEFAULT_RECORDER_PREFS }
    }
  }

  private savePrefs(): void {
    try {
      writeFileSync(this.prefsPath, JSON.stringify(this.prefs, null, 2), { mode: 0o600 })
    } catch {
      // Preference persistence is best-effort.
    }
  }

  getState(): ScreenRecorderState {
    return {
      status: this.status,
      mode: this.prefs.mode,
      startedAt: this.startedAt,
      elapsedSeconds: this.elapsedSeconds,
      countdownRemaining: this.countdownRemaining,
      outputDir: this.outputDir,
      lastRecordingPath: this.lastRecordingPath,
      lastRecordingDurationSeconds: this.lastRecordingDurationSeconds,
      lastError: this.lastError,
      options: {
        mode: this.prefs.mode,
        countdownSeconds: this.prefs.countdownSeconds,
        includeMic: this.prefs.includeMic,
        showClicks: this.prefs.showClicks,
        revealAfterStop: this.prefs.revealAfterStop,
      },
      supported: process.platform === "darwin",
    }
  }

  private emitState(): void {
    this.onStateChanged(this.getState())
  }

  private isOverlaySender(event: IpcMainInvokeEvent): boolean {
    return Boolean(this.overlayWindow && !this.overlayWindow.isDestroyed() && event.sender === this.overlayWindow.webContents)
  }

  private registerOverlayIpc(): void {
    const handleOverlay = (channel: string, fn: (...args: unknown[]) => unknown) => {
      ipcMain.removeHandler(channel)
      ipcMain.handle(channel, (event, ...args) => {
        if (!this.isOverlaySender(event)) throw new Error("Untrusted recorder overlay sender")
        return fn(...args)
      })
    }

    handleOverlay(RECORDER_OVERLAY_IPC.init, () => this.buildOverlayInitPayload())
    handleOverlay(RECORDER_OVERLAY_IPC.start, (raw) => this.handleOverlayStart(sanitizeStartRequest(raw)))
    handleOverlay(RECORDER_OVERLAY_IPC.cancel, () => this.cancel())
    handleOverlay(RECORDER_OVERLAY_IPC.openFolder, () => this.openOutputFolder())
    handleOverlay(RECORDER_OVERLAY_IPC.snapRookieWindow, () => this.snapToRookieWindowLocal())
  }

  private getRookieWindowBoundsOnActiveDisplay(): ScreenRect | null {
    const win = this.getMainWindow()
    if (!win || win.isDestroyed() || !win.isVisible() || win.isMinimized()) return null
    const bounds = win.getBounds()
    if (!this.activeDisplayBounds) return bounds
    const overlap = intersectRects(bounds, this.activeDisplayBounds)
    return overlap ? clampCaptureRect(overlap, this.activeDisplayBounds) : null
  }

  private buildOverlayInitPayload(): OverlayInitPayload {
    const displayBounds = this.activeDisplayBounds ?? screen.getPrimaryDisplay().bounds
    const windowBounds =
      this.overlayWindow && !this.overlayWindow.isDestroyed() ? this.overlayWindow.getBounds() : displayBounds
    const rookieGlobal = this.getRookieWindowBoundsOnActiveDisplay()
    const initialGlobal = computeDefaultSelectionRect(
      displayBounds,
      rookieGlobal,
      this.prefs.lastRect,
      this.preferRookieSnap,
    )
    return {
      displayBounds,
      windowBounds,
      scaleFactor: this.activeScaleFactor,
      initialRect: globalToLocalRect(initialGlobal, windowBounds),
      rookieWindowRect: rookieGlobal ? globalToLocalRect(rookieGlobal, windowBounds) : null,
      outputDir: this.outputDir,
      options: {
        mode: this.preferRookieSnap ? "region" : this.prefs.mode,
        countdownSeconds: this.prefs.countdownSeconds,
        includeMic: this.prefs.includeMic,
        showClicks: this.prefs.showClicks,
        revealAfterStop: this.prefs.revealAfterStop,
      },
    }
  }

  private snapToRookieWindowLocal(): ScreenRect | null {
    const displayBounds = this.activeDisplayBounds ?? screen.getPrimaryDisplay().bounds
    const overlay = this.overlayWindow
    if (!overlay || overlay.isDestroyed()) return null

    let win = this.getMainWindow()
    if (!win || win.isDestroyed() || !win.isVisible() || win.isMinimized()) {
      this.showMainWindow()
      win = this.getMainWindow()
      // Keep the overlay on top right after bringing Rookie forward.
      overlay.setAlwaysOnTop(true, "screen-saver", 1)
      overlay.focus()
    }
    if (!win || win.isDestroyed()) return null
    const overlap = intersectRects(win.getBounds(), displayBounds)
    if (!overlap) return null
    const clamped = clampCaptureRect(overlap, displayBounds)
    return globalToLocalRect(clamped, overlay.getBounds())
  }

  private async ensureMacScreenPermission(): Promise<boolean> {
    if (process.platform !== "darwin") return false
    const status = systemPreferences.getMediaAccessStatus("screen")
    if (status === "granted" || status === "not-determined" || status === "unknown") {
      return true
    }
    const res = await dialog.showMessageBox({
      type: "warning",
      title: "需要「屏幕录制」权限",
      message: "请在 macOS 系统设置中允许 Rookie 录制屏幕",
      detail: "前往：系统设置 → 隐私与安全性 → 录屏与系统录音，打开 Rookie 开关后重新开始录制。",
      buttons: ["打开系统设置", "取消"],
      defaultId: 0,
      cancelId: 1,
    })
    if (res.response === 0) {
      void shell.openExternal("x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture")
    }
    return false
  }

  async openOverlay(opts?: { snapRookieWindow?: boolean }): Promise<ScreenRecorderState> {
    if (process.platform !== "darwin") {
      this.lastError = "当前内置录屏仅支持 macOS"
      this.emitState()
      return this.getState()
    }

    if (this.status === "recording") {
      await this.stop()
      return this.getState()
    }

    if (this.status === "processing") {
      return this.getState()
    }

    if (this.overlayWindow && !this.overlayWindow.isDestroyed()) {
      this.overlayWindow.focus()
      return this.getState()
    }

    const permitted = await this.ensureMacScreenPermission()
    if (!permitted) return this.getState()

    this.preferRookieSnap = Boolean(opts?.snapRookieWindow)
    if (this.preferRookieSnap) {
      this.showMainWindow()
    }

    const cursorPoint = screen.getCursorScreenPoint()
    const mainWin = this.getMainWindow()
    const targetDisplay =
      this.preferRookieSnap && mainWin && !mainWin.isDestroyed() && mainWin.isVisible()
        ? screen.getDisplayMatching(mainWin.getBounds())
        : screen.getDisplayNearestPoint(cursorPoint)

    this.activeDisplayBounds = { ...targetDisplay.bounds }
    this.activeScaleFactor = targetDisplay.scaleFactor || 1
    this.lastError = null
    this.countdownCancelled = false
    this.status = "selecting"
    this.emitState()

    const overlay = new BrowserWindow({
      x: targetDisplay.bounds.x,
      y: targetDisplay.bounds.y,
      width: targetDisplay.bounds.width,
      height: targetDisplay.bounds.height,
      transparent: true,
      frame: false,
      hasShadow: false,
      resizable: false,
      movable: false,
      minimizable: false,
      maximizable: false,
      fullscreenable: false,
      skipTaskbar: true,
      enableLargerThanScreen: true,
      backgroundColor: "#00000000",
      show: false,
      webPreferences: {
        preload: this.overlayPreloadPath,
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        webSecurity: true,
        partition: RECORDER_OVERLAY_PARTITION,
      },
    })

    overlay.setAlwaysOnTop(true, "screen-saver", 1)
    overlay.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true })
    overlay.setBounds(targetDisplay.bounds)
    this.overlayWindow = overlay

    overlay.once("ready-to-show", () => {
      if (overlay.isDestroyed()) return
      overlay.setBounds(targetDisplay.bounds)
      overlay.show()
      overlay.focus()
    })

    overlay.on("closed", () => {
      if (this.overlayWindow === overlay) {
        this.overlayWindow = null
        if (this.status === "selecting" || this.status === "countdown") {
          this.countdownCancelled = true
          this.countdownRemaining = 0
          this.status = "idle"
          this.emitState()
        }
      }
    })

    void overlay.loadFile(this.overlayHtmlPath)
    return this.getState()
  }

  private closeOverlayWindow(): void {
    const win = this.overlayWindow
    this.overlayWindow = null
    if (win && !win.isDestroyed()) {
      win.hide()
      win.close()
    }
  }

  private async handleOverlayStart(request: ScreenRecorderStartRequest): Promise<void> {
    if (this.status !== "selecting") return
    const displayBounds = this.activeDisplayBounds ?? screen.getPrimaryDisplay().bounds
    const overlayBounds =
      this.overlayWindow && !this.overlayWindow.isDestroyed() ? this.overlayWindow.getBounds() : displayBounds

    const globalRect =
      request.mode === "region" && request.localRect
        ? localToGlobalRect(request.localRect, overlayBounds, displayBounds)
        : clampCaptureRect(displayBounds, displayBounds, 16)

    this.prefs = {
      mode: request.mode,
      countdownSeconds: request.countdownSeconds,
      includeMic: request.includeMic,
      showClicks: request.showClicks,
      revealAfterStop: request.revealAfterStop,
      lastRect: request.mode === "region" ? globalRect : this.prefs.lastRect,
    }
    this.savePrefs()
    this.activeRevealAfterStop = request.revealAfterStop

    if (request.countdownSeconds > 0) {
      this.status = "countdown"
      this.countdownCancelled = false
      for (let sec = request.countdownSeconds; sec >= 1; sec -= 1) {
        if (this.countdownCancelled) return
        this.countdownRemaining = sec
        this.emitState()
        if (this.overlayWindow && !this.overlayWindow.isDestroyed()) {
          this.overlayWindow.webContents.send(RECORDER_OVERLAY_IPC.countdown, sec)
        }
        await sleep(1_000)
      }
      if (this.countdownCancelled) return
      this.countdownRemaining = 0
    }

    // Hide and destroy the overlay completely before frame 0 so the dashed box never appears in the video.
    this.closeOverlayWindow()
    await sleep(150)
    if (this.countdownCancelled) return

    this.spawnMacCapture({
      mode: request.mode,
      globalRect,
      displayBounds,
      includeMic: request.includeMic,
      showClicks: request.showClicks,
    })
  }

  private spawnMacCapture(opts: {
    mode: ScreenRecorderStartRequest["mode"]
    globalRect: ScreenRect
    displayBounds: ScreenRect
    includeMic: boolean
    showClicks: boolean
  }): void {
    mkdirSync(this.outputDir, { recursive: true })
    const base = formatRecordingBasename(new Date())
    const rawMov = join(this.outputDir, `.tmp-${base}.mov`)
    const finalMp4 = join(this.outputDir, `${base}.mp4`)

    this.activeRawMovPath = rawMov
    this.activeFinalMp4Path = finalMp4
    this.discardActiveCapture = false
    this.lastError = null

    const args = buildMacScreencaptureArgs({
      mode: opts.mode,
      globalRect: opts.globalRect,
      displayBounds: opts.displayBounds,
      includeMic: opts.includeMic,
      showClicks: opts.showClicks,
      outputPath: rawMov,
    })

    let stderr = ""
    const child = spawn("/usr/sbin/screencapture", args, {
      stdio: ["ignore", "pipe", "pipe"],
    })
    this.child = child
    this.status = "recording"
    this.startedAt = Date.now()
    this.elapsedSeconds = 0
    this.emitState()

    child.stderr?.on("data", (chunk: Buffer) => {
      stderr += chunk.toString("utf8")
    })

    this.elapsedTimer = setInterval(() => {
      if (this.startedAt !== null && this.status === "recording") {
        this.elapsedSeconds = Math.max(0, Math.floor((Date.now() - this.startedAt) / 1_000))
        this.emitState()
      }
    }, 1_000)

    child.once("error", (err) => {
      this.stopTimer()
      this.child = null
      this.startedAt = null
      this.lastError = err.message || "无法启动 macOS 录屏进程"
      this.status = "idle"
      safeUnlink(rawMov)
      this.emitState()
      this.resolveChildExit?.()
      this.resolveChildExit = null
    })

    child.once("close", (code, signal) => {
      this.stopTimer()
      const durationSeconds = this.startedAt ? Math.max(1, Math.round((Date.now() - this.startedAt) / 1_000)) : 0
      this.child = null
      this.startedAt = null
      this.elapsedSeconds = 0
      void this.handleCaptureExited({
        rawMov,
        finalMp4,
        durationSeconds,
        code,
        signal,
        stderr: stderr.trim(),
      })
    })
  }

  private stopTimer(): void {
    if (this.elapsedTimer) {
      clearInterval(this.elapsedTimer)
      this.elapsedTimer = null
    }
  }

  private async handleCaptureExited(info: {
    rawMov: string
    finalMp4: string
    durationSeconds: number
    code: number | null
    signal: NodeJS.Signals | null
    stderr: string
  }): Promise<void> {
    const finishWaiter = () => {
      this.resolveChildExit?.()
      this.resolveChildExit = null
    }

    if (this.discardActiveCapture) {
      this.discardActiveCapture = false
      safeUnlink(info.rawMov)
      this.activeRawMovPath = null
      this.activeFinalMp4Path = null
      this.status = "idle"
      this.emitState()
      finishWaiter()
      return
    }

    if (!fileNonEmpty(info.rawMov)) {
      safeUnlink(info.rawMov)
      this.activeRawMovPath = null
      this.activeFinalMp4Path = null
      this.lastError =
        info.stderr ||
        (info.code !== 0
          ? "录屏未生成视频文件（请确认已在系统设置中授予 Rookie「录屏」权限）"
          : "录屏已结束，但未捕获到画面")
      this.status = "idle"
      this.emitState()
      finishWaiter()
      return
    }

    this.status = "processing"
    this.emitState()

    let finalPath = info.finalMp4
    try {
      finalPath = await this.finalizeOutputFile(info.rawMov, info.finalMp4)
      this.lastRecordingPath = finalPath
      this.lastRecordingDurationSeconds = info.durationSeconds
      this.lastError = null
      clipboard.writeText(finalPath)

      if (Notification.isSupported()) {
        const n = new Notification({
          title: `录屏已保存 · ${formatElapsedClock(info.durationSeconds)}`,
          body: `${basename(finalPath)}（路径已复制，点击在访达中查看）`,
        })
        n.on("click", () => {
          shell.showItemInFolder(finalPath)
        })
        n.show()
      }

      if (this.activeRevealAfterStop) {
        shell.showItemInFolder(finalPath)
      }

      this.onCompleted?.({ filePath: finalPath, durationSeconds: info.durationSeconds })
    } catch (err) {
      this.lastError = err instanceof Error ? err.message : "保存录屏文件失败"
    } finally {
      this.activeRawMovPath = null
      this.activeFinalMp4Path = null
      this.status = "idle"
      this.emitState()
      finishWaiter()
    }
  }

  private async finalizeOutputFile(rawMov: string, targetMp4: string): Promise<string> {
    const ffmpeg = await this.resolveFfmpegPath().catch(() => null)
    if (ffmpeg) {
      const modes: RemuxMode[] = ["copy", "videotoolbox", "libx264"]
      for (const mode of modes) {
        try {
          await exec(ffmpeg, buildRemuxMp4Args(rawMov, targetMp4, mode), {
            timeout: 120_000,
            maxBuffer: 4 * 1024 * 1024,
          })
          if (fileNonEmpty(targetMp4)) {
            safeUnlink(rawMov)
            return targetMp4
          }
        } catch {
          safeUnlink(targetMp4)
        }
      }
    }

    // Graceful fallback: keep the native QuickTime .mov without ever losing user footage.
    const fallbackMov = targetMp4.replace(/\.mp4$/i, ".mov")
    renameSync(rawMov, fallbackMov)
    return fallbackMov
  }

  async stop(): Promise<string | null> {
    if (this.status === "selecting" || this.status === "countdown") {
      await this.cancel()
      return null
    }
    if (!this.child) {
      return this.lastRecordingPath
    }
    if (this.stopPromise) return this.stopPromise

    this.stopPromise = new Promise<string | null>((resolve) => {
      const child = this.child
      if (!child) {
        resolve(this.lastRecordingPath)
        return
      }
      const killTimer = setTimeout(() => {
        try {
          child.kill("SIGTERM")
        } catch {
          // Process already exited.
        }
      }, 8_000)

      this.resolveChildExit = () => {
        clearTimeout(killTimer)
        this.stopPromise = null
        resolve(this.lastRecordingPath)
      }

      try {
        child.kill("SIGINT")
      } catch {
        clearTimeout(killTimer)
        this.stopPromise = null
        resolve(this.lastRecordingPath)
      }
    })

    return this.stopPromise
  }

  async cancel(): Promise<void> {
    this.countdownCancelled = true
    this.countdownRemaining = 0
    this.closeOverlayWindow()

    if (this.child) {
      this.discardActiveCapture = true
      await this.stop()
      return
    }

    if (this.status !== "idle" && this.status !== "processing") {
      this.status = "idle"
      this.emitState()
    }
  }

  openOutputFolder(): void {
    mkdirSync(this.outputDir, { recursive: true })
    void shell.openPath(this.outputDir)
  }

  revealLastRecording(): boolean {
    if (!this.lastRecordingPath || !existsSync(this.lastRecordingPath)) return false
    shell.showItemInFolder(this.lastRecordingPath)
    return true
  }

  async dispose(): Promise<void> {
    this.countdownCancelled = true
    this.closeOverlayWindow()
    if (this.child) {
      this.discardActiveCapture = false
      await Promise.race([this.stop(), sleep(4_000)])
    }
    this.stopTimer()
    if (this.ipcHandlersRegistered) {
      for (const ch of Object.values(RECORDER_OVERLAY_IPC)) {
        ipcMain.removeHandler(ch)
      }
    }
  }
}
