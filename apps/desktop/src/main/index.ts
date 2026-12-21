import { join } from "node:path"
import { pathToFileURL } from "node:url"

import {
  BrowserWindow,
  Menu,
  Tray,
  app,
  ipcMain,
  nativeImage,
  session,
  shell,
  type IpcMainEvent,
  type IpcMainInvokeEvent,
  type WebContents,
} from "electron"

import { IPC, type DesktopEnv } from "../shared/protocol"
import { isExternalWebUrl, isTrustedUrl, resolveShellConfig } from "./security"

const config = resolveShellConfig(process.env, app.isPackaged)
const OFFLINE_PAGE = join(__dirname, "offline.html")
const OFFLINE_HREF = pathToFileURL(OFFLINE_PAGE).href
// Chromium "aborted" — a navigation replaced by another one, not a failure.
const ERR_ABORTED = -3

let mainWindow: BrowserWindow | null = null
let tray: Tray | null = null
let quitting = false

function openExternally(url: string): void {
  if (isExternalWebUrl(url)) void shell.openExternal(url)
}

function isOfflinePage(url: string): boolean {
  return url === OFFLINE_HREF || url.startsWith(`${OFFLINE_HREF}?`)
}

/** Every IPC call must come from the trusted top-level Rookie page. */
function isTrustedSender(event: IpcMainEvent | IpcMainInvokeEvent): boolean {
  const frame = event.senderFrame
  return Boolean(frame && frame.parent === null && isTrustedUrl(frame.url, config))
}

function guardContents(contents: WebContents): void {
  // No in-app popups. Web links open in the system browser.
  contents.setWindowOpenHandler(({ url }) => {
    openExternally(url)
    return { action: "deny" }
  })
  const keepInside = (event: Electron.Event, url: string) => {
    if (isTrustedUrl(url, config) || isOfflinePage(url)) return
    event.preventDefault()
    openExternally(url)
  }
  contents.on("will-navigate", keepInside)
  contents.on("will-redirect", keepInside)
  contents.on("will-attach-webview", (event) => event.preventDefault())
}

function showOffline(target: string): void {
  void mainWindow?.loadFile(OFFLINE_PAGE, { query: { target } })
}

function createWindow(): BrowserWindow {
  const win = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 960,
    minHeight: 640,
    title: "Rookie",
    show: false,
    backgroundColor: "#111113",
    // Standard title bar: apps/web has no drag region, so an inset bar would overlap its sidebar.
    icon: join(__dirname, "icon.png"),
    webPreferences: {
      preload: join(__dirname, "preload.cjs"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
      spellcheck: false,
    },
  })

  win.once("ready-to-show", () => win.show())
  win.webContents.on("did-fail-load", (_event, code, _desc, url, isMainFrame) => {
    if (isMainFrame && code !== ERR_ABORTED && !isOfflinePage(url)) showOffline(url || config.startUrl)
  })
  // Closing hides to the tray so local work keeps running; Quit lives in the tray menu.
  win.on("close", (event) => {
    if (quitting) return
    event.preventDefault()
    win.hide()
  })
  win.on("closed", () => {
    mainWindow = null
  })

  void win.loadURL(config.startUrl)
  return win
}

function showWindow(): void {
  if (!mainWindow) mainWindow = createWindow()
  if (mainWindow.isMinimized()) mainWindow.restore()
  mainWindow.show()
  mainWindow.focus()
}

function createTray(): void {
  const icon = nativeImage.createFromPath(join(__dirname, "tray.png")).resize({ width: 18, height: 18 })
  tray = new Tray(icon)
  tray.setToolTip("Rookie")
  tray.setContextMenu(
    Menu.buildFromTemplate([
      { label: "Open Rookie", click: showWindow },
      { type: "separator" },
      {
        label: "Quit Rookie",
        click: () => {
          quitting = true
          app.quit()
        },
      },
    ]),
  )
  tray.on("click", showWindow)
}

function registerIpc(): void {
  ipcMain.on(IPC.env, (event) => {
    const env: DesktopEnv = {
      isDesktop: true,
      appVersion: app.getVersion(),
      platform: process.platform as DesktopEnv["platform"],
    }
    event.returnValue = isTrustedSender(event) ? env : null
  })
}

function lockDownSession(): void {
  // Deny device and notification prompts by default; the page never needs camera or location.
  const allowed = new Set(["clipboard-sanitized-write", "fullscreen"])
  session.defaultSession.setPermissionRequestHandler((contents, permission, callback) => {
    callback(allowed.has(permission) && isTrustedUrl(contents.getURL(), config))
  })
}

if (!app.requestSingleInstanceLock()) {
  app.quit()
} else {
  app.on("second-instance", showWindow)
  app.on("web-contents-created", (_event, contents) => guardContents(contents))
  app.on("before-quit", () => {
    quitting = true
  })
  app.on("activate", showWindow)
  // Keep running in the tray when every window is closed.
  app.on("window-all-closed", () => undefined)

  void app.whenReady().then(() => {
    lockDownSession()
    registerIpc()
    createTray()
    mainWindow = createWindow()
  })
}
