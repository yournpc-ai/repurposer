import { contextBridge, ipcRenderer, type IpcRendererEvent } from "electron"

import {
  RECORDER_OVERLAY_IPC,
  type OverlayInitPayload,
  type ScreenRecorderStartRequest,
  type ScreenRect,
  type ScreenshotCaptureRequest,
  type ScreenshotCaptureResult,
} from "../main/recorder/helpers"

export interface RookieRecorderOverlayBridge {
  getInit(): Promise<OverlayInitPayload>
  start(request: ScreenRecorderStartRequest): Promise<void>
  captureScreenshot(request: ScreenshotCaptureRequest): Promise<ScreenshotCaptureResult>
  cancel(): Promise<void>
  openFolder(): Promise<void>
  snapRookieWindow(): Promise<ScreenRect | null>
  onCountdown(listener: (secondsRemaining: number) => void): () => void
}

const bridge: RookieRecorderOverlayBridge = Object.freeze({
  getInit: () => ipcRenderer.invoke(RECORDER_OVERLAY_IPC.init) as Promise<OverlayInitPayload>,
  start: (request: ScreenRecorderStartRequest) =>
    ipcRenderer.invoke(RECORDER_OVERLAY_IPC.start, request) as Promise<void>,
  captureScreenshot: (request: ScreenshotCaptureRequest) =>
    ipcRenderer.invoke(RECORDER_OVERLAY_IPC.captureScreenshot, request) as Promise<ScreenshotCaptureResult>,
  cancel: () => ipcRenderer.invoke(RECORDER_OVERLAY_IPC.cancel) as Promise<void>,
  openFolder: () => ipcRenderer.invoke(RECORDER_OVERLAY_IPC.openFolder) as Promise<void>,
  snapRookieWindow: () => ipcRenderer.invoke(RECORDER_OVERLAY_IPC.snapRookieWindow) as Promise<ScreenRect | null>,
  onCountdown: (listener: (secondsRemaining: number) => void) => {
    const handler = (_event: IpcRendererEvent, secondsRemaining: number) => listener(secondsRemaining)
    ipcRenderer.on(RECORDER_OVERLAY_IPC.countdown, handler)
    return () => ipcRenderer.removeListener(RECORDER_OVERLAY_IPC.countdown, handler)
  },
})

contextBridge.exposeInMainWorld("rookieRecorderOverlay", bridge)
