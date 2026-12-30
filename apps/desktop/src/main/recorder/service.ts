import { execFile, spawn, type ChildProcess } from "node:child_process"
import { existsSync, mkdirSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from "node:fs"
import { basename, join } from "node:path"
import { promisify } from "node:util"

import {
  BrowserWindow,
  ClipboardItem as ElectronClipboardItem,
  Notification,
  clipboard,
  desktopCapturer,
  dialog,
  ipcMain,
  nativeImage,
  screen,
  shell,
  systemPreferences,
  type IpcMainInvokeEvent,
} from "electron"

import { getDesktopStrings, type DesktopLocale } from "../i18n"
import {
  DEFAULT_RECORDER_PREFS,
  RECORDER_OVERLAY_IPC,
  RECORDER_OVERLAY_PARTITION,
  applyRoundedCornersToBgra,
  buildMacScreencaptureArgs,
  buildMacScreenshotArgs,
  buildRemuxMp4Args,
  clampCaptureRect,
  computeDefaultSelectionRect,
  formatElapsedClock,
  formatRecordingBasename,
  formatScreenshotBasename,
  globalToLocalRect,
  intersectRects,
  localToGlobalRect,
  sanitizeRecorderPrefs,
  sanitizeScreenshotRequest,
  sanitizeStartRequest,
  type OverlayInitPayload,
  type RemuxMode,
  type ScreenRecorderPrefs,
  type ScreenRecorderStartRequest,
  type ScreenRecorderState,
  type ScreenRecorderStatus,
  type ScreenRect,
  type ScreenshotCaptureRequest,
  type ScreenshotCaptureResult,
} from "./helpers"
import type { LocalRecordingItem, LocalRecordingsLibrary } from "./localLibrary"

const exec = promisify(execFile)

export interface ScreenRecorderServiceOptions {
  dataDir: string
  outputDir: string
  overlayHtmlPath: string
  overlayPreloadPath: string
  localLibrary: LocalRecordingsLibrary
  getLocale: () => DesktopLocale
  getMainWindow: () => BrowserWindow | null
  showMainWindow: () => void
  onOpenLocalAssets: () => void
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
  private readonly localLibrary: LocalRecordingsLibrary
  private readonly getLocale: () => DesktopLocale
  private readonly getMainWindow: () => BrowserWindow | null
  private readonly showMainWindow: () => void
  private readonly onOpenLocalAssets: () => void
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
  private promptedScreenPermission = false
  private stopPromise: Promise<string | null> | null = null
  private resolveChildExit: (() => void) | null = null

  private readonly ipcHandlersRegistered: boolean

  constructor(options: ScreenRecorderServiceOptions) {
    this.prefsPath = join(options.dataDir, "screen-recorder.json")
    this.outputDir = options.outputDir
    this.overlayHtmlPath = options.overlayHtmlPath
    this.overlayPreloadPath = options.overlayPreloadPath
    this.localLibrary = options.localLibrary
    this.getLocale = options.getLocale
    this.getMainWindow = options.getMainWindow
    this.showMainWindow = options.showMainWindow
    this.onOpenLocalAssets = options.onOpenLocalAssets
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
    handleOverlay(RECORDER_OVERLAY_IPC.captureScreenshot, (raw) =>
      this.captureScreenshot(sanitizeScreenshotRequest(raw)),
    )
    handleOverlay(RECORDER_OVERLAY_IPC.cancel, () => this.cancel())
    handleOverlay(RECORDER_OVERLAY_IPC.openFolder, () => this.openOutputFolder())
    handleOverlay(RECORDER_OVERLAY_IPC.snapRookieWindow, () => this.snapToRookieWindowLocal())
  }

  async captureScreenshot(rawOpts?: ScreenshotCaptureRequest): Promise<ScreenshotCaptureResult> {
    if (process.platform !== "darwin") {
      return { ok: false, error: getDesktopStrings(this.getLocale()).recorder.macOnlyError }
    }
    const opts = sanitizeScreenshotRequest(rawOpts)
    const overlayBounds =
      this.overlayWindow && !this.overlayWindow.isDestroyed() ? this.overlayWindow.getBounds() : null
    const displayBounds =
      this.activeDisplayBounds ?? screen.getDisplayNearestPoint(screen.getCursorScreenPoint()).bounds
    const scaleFactor =
      this.activeScaleFactor ||
      screen.getDisplayNearestPoint(screen.getCursorScreenPoint()).scaleFactor ||
      2

    // Close selection overlay cleanly before capturing screen pixels.
    if (this.overlayWindow && !this.overlayWindow.isDestroyed()) {
      this.closeOverlayWindow()
      this.status = "idle"
      this.emitState()
      await sleep(140)
    }

    mkdirSync(this.outputDir, { recursive: true })
    const filename = formatScreenshotBasename()
    const outPath = join(this.outputDir, filename)
    const rawTmpPath = join(this.outputDir, `.tmp-${Date.now()}-${filename}`)

    try {
      let capturedImage: Electron.NativeImage | null = null
      let effectiveScale = scaleFactor

      if (opts.target === "rookie-window") {
        const win = this.getMainWindow()
        if (win && !win.isDestroyed() && win.isVisible() && !win.isMinimized()) {
          const disp = screen.getDisplayMatching(win.getBounds())
          effectiveScale = disp.scaleFactor || 2
          capturedImage = await win.webContents.capturePage()
        }
      }

      if (!capturedImage) {
        const granted = await this.ensureMacScreenPermission()
        if (!granted) {
          return { ok: false, error: getDesktopStrings(this.getLocale()).recorder.noVideoFileError }
        }
        const globalRect =
          opts.target === "region" && opts.localRect && overlayBounds
            ? localToGlobalRect(opts.localRect, overlayBounds, displayBounds)
            : null
        const args = buildMacScreenshotArgs({
          target: opts.target === "region" && globalRect ? "region" : "fullscreen",
          globalRect,
          displayBounds,
          outputPath: rawTmpPath,
        })
        await exec("/usr/sbin/screencapture", args, { timeout: 15_000 })
        if (!fileNonEmpty(rawTmpPath)) {
          return { ok: false, error: getDesktopStrings(this.getLocale()).recorder.emptyCaptureError }
        }
        capturedImage = nativeImage.createFromPath(rawTmpPath)
      }

      if (!capturedImage || capturedImage.isEmpty()) {
        return { ok: false, error: getDesktopStrings(this.getLocale()).recorder.emptyCaptureError }
      }

      const rawBitmap = capturedImage.toBitmap({ scaleFactor: effectiveScale })
      const logicalSize = capturedImage.getSize()
      const pixelCount = Math.floor(rawBitmap.length / 4)
      let pxW = Math.round(logicalSize.width * effectiveScale)
      let pxH = Math.round(logicalSize.height * effectiveScale)
      if (pxW * pxH !== pixelCount && logicalSize.width > 0 && logicalSize.height > 0) {
        const ratio = Math.sqrt(pixelCount / (logicalSize.width * logicalSize.height))
        pxW = Math.max(1, Math.round(logicalSize.width * ratio))
        pxH = Math.max(1, Math.floor(pixelCount / pxW))
      }

      let finalImage = capturedImage
      if (opts.rounded !== false && pxW > 0 && pxH > 0 && rawBitmap.length >= pxW * pxH * 4) {
        const defaultRadiusPt = opts.target === "fullscreen" ? 20 : 16
        const radiusPt = opts.cornerRadiusPt ?? defaultRadiusPt
        const radiusPx = Math.round(radiusPt * (pxW / Math.max(1, logicalSize.width)))
        const masked = applyRoundedCornersToBgra(rawBitmap, pxW, pxH, radiusPx)
        finalImage = nativeImage.createFromBitmap(masked, {
          width: pxW,
          height: pxH,
          scaleFactor: effectiveScale,
        })
      }

      const pngBuffer = finalImage.toPNG()
      writeFileSync(outPath, pngBuffer)
      let copiedToClipboard = false
      try {
        await clipboard.write([
          new ElectronClipboardItem({
            "image/png": new Blob([new Uint8Array(pngBuffer)], { type: "image/png" }),
          }),
        ])
        copiedToClipboard = true
      } catch {
        // Best-effort clipboard write; PNG is already saved in local asset library.
      }
      this.lastRecordingPath = outPath
      this.lastError = null
      await this.localLibrary.registerRecording(outPath, null).catch(() => null)
      this.emitState()

      const s = getDesktopStrings(this.getLocale()).recorder
      if (Notification.isSupported()) {
        const n = new Notification({
          title: s.screenshotSavedTitle,
          body: s.screenshotSavedBody(filename),
          silent: true,
        })
        n.on("click", () => {
          this.showMainWindow()
          this.onOpenLocalAssets()
        })
        n.show()
      }

      return {
        ok: true,
        filePath: outPath,
        filename,
        width: pxW,
        height: pxH,
        copiedToClipboard,
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : getDesktopStrings(this.getLocale()).recorder.saveFailedError
      this.lastError = msg
      this.emitState()
      return { ok: false, error: msg }
    } finally {
      safeUnlink(rawTmpPath)
    }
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
      locale: this.getLocale(),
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
    let status = systemPreferences.getMediaAccessStatus("screen")
    if (status === "granted") return true

    // Trigger macOS's native screen recording permission flow (and register the app in System Settings).
    try {
      await desktopCapturer.getSources({
        types: ["screen"],
        thumbnailSize: { width: 1, height: 1 },
      })
    } catch {
      // Expected while permission is not yet granted.
    }

    status = systemPreferences.getMediaAccessStatus("screen")
    if (status === "granted") return true

    // First click lets macOS's own native prompt take the stage without any overlapping custom dialog.
    // Subsequent clicks jump straight to System Settings because macOS suppresses repeat native prompts.
    if (this.promptedScreenPermission) {
      void shell.openExternal("x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture")
    }
    this.promptedScreenPermission = true
    return false
  }

  private async ensureMacMicPermission(): Promise<"allow" | "video-only" | "cancel"> {
    if (process.platform !== "darwin") return "cancel"
    const status = systemPreferences.getMediaAccessStatus("microphone")
    if (status === "granted") return "allow"
    if (status === "not-determined") {
      try {
        return (await systemPreferences.askForMediaAccess("microphone")) ? "allow" : "cancel"
      } catch {
        return "cancel"
      }
    }
    const s = getDesktopStrings(this.getLocale()).recorder
    const res = await dialog.showMessageBox({
      type: "warning",
      title: s.micPermissionTitle,
      message: s.micPermissionMessage,
      detail: s.micPermissionDetail,
      buttons: [s.openSystemSettings, s.videoOnlyFallback, s.cancel],
      defaultId: 0,
      cancelId: 2,
    })
    if (res.response === 0) {
      void shell.openExternal("x-apple.systempreferences:com.apple.preference.security?Privacy_Microphone")
      return "cancel"
    }
    if (res.response === 1) {
      return "video-only"
    }
    return "cancel"
  }

  async openOverlay(opts?: { snapRookieWindow?: boolean }): Promise<ScreenRecorderState> {
    if (process.platform !== "darwin") {
      this.lastError = getDesktopStrings(this.getLocale()).recorder.macOnlyError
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
    let includeMic = request.includeMic
    if (includeMic) {
      const micDecision = await this.ensureMacMicPermission()
      if (micDecision === "cancel") {
        this.closeOverlayWindow()
        this.status = "idle"
        this.emitState()
        return
      }
      if (micDecision === "video-only") {
        includeMic = false
      }
    }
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
      includeMic,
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
      includeMic,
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
      this.lastError = err.message || getDesktopStrings(this.getLocale()).recorder.spawnError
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

    const s = getDesktopStrings(this.getLocale()).recorder
    if (!fileNonEmpty(info.rawMov)) {
      safeUnlink(info.rawMov)
      this.activeRawMovPath = null
      this.activeFinalMp4Path = null
      this.lastError = info.stderr || (info.code !== 0 ? s.noVideoFileError : s.emptyCaptureError)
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
      await this.localLibrary.registerRecording(finalPath, info.durationSeconds).catch(() => null)
      this.lastRecordingPath = finalPath
      this.lastRecordingDurationSeconds = info.durationSeconds
      this.lastError = null
      clipboard.writeText(finalPath)

      if (Notification.isSupported()) {
        const n = new Notification({
          title: s.savedTitle(formatElapsedClock(info.durationSeconds)),
          body: s.savedBody(basename(finalPath)),
        })
        n.on("click", () => {
          this.onOpenLocalAssets()
        })
        n.show()
      }

      if (this.activeRevealAfterStop) {
        shell.showItemInFolder(finalPath)
      }

      this.onCompleted?.({ filePath: finalPath, durationSeconds: info.durationSeconds })
    } catch (err) {
      this.lastError = err instanceof Error ? err.message : s.saveFailedError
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
      let lastErr: unknown = null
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
        } catch (err) {
          lastErr = err
          safeUnlink(targetMp4)
        }
      }
      // Verify the raw QuickTime file actually contains a readable video stream before keeping it;
      // otherwise surface an honest error instead of falsely reporting a corrupt .mov as saved.
      try {
        await exec(ffmpeg, ["-nostdin", "-hide_banner", "-v", "error", "-i", rawMov, "-t", "0.1", "-f", "null", "-"], {
          timeout: 15_000,
          maxBuffer: 1024 * 1024,
        })
      } catch {
        safeUnlink(rawMov)
        const detail = lastErr instanceof Error ? lastErr.message : "moov atom missing"
        throw new Error(getDesktopStrings(this.getLocale()).recorder.corruptFileError(detail))
      }
    }

    // Graceful fallback: keep the valid native QuickTime .mov when ffmpeg is unavailable.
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

  async listRecordings(): Promise<LocalRecordingItem[]> {
    return this.localLibrary.list()
  }

  deleteRecording(filename: string): boolean {
    const resolved = this.localLibrary.resolvePath(filename)
    const removed = this.localLibrary.delete(filename)
    if (removed && resolved && this.lastRecordingPath === resolved) {
      this.lastRecordingPath = null
      this.emitState()
    }
    return removed
  }

  revealRecording(filename: string): boolean {
    const resolved = this.localLibrary.resolvePath(filename)
    if (!resolved) return false
    shell.showItemInFolder(resolved)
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
