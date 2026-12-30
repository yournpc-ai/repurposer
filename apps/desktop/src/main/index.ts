import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { basename, join, resolve } from "node:path"
import { pathToFileURL } from "node:url"

import {
  BrowserWindow,
  Menu,
  Notification,
  Tray,
  app,
  clipboard,
  dialog,
  globalShortcut,
  ipcMain,
  nativeImage,
  powerMonitor,
  safeStorage,
  screen,
  session,
  shell,
  type IpcMainEvent,
  type IpcMainInvokeEvent,
  type WebContents,
} from "electron"

import { IPC, type DesktopAppAction, type DesktopEnv } from "../shared/protocol"
import { ADAPTERS } from "./agents/providers"
import { AgentRunner } from "./agents/runner"
import { loginShellEnv } from "./agents/shellEnv"
import type { ProviderId } from "./agents/types"
import { AUTH_PROTOCOL, DesktopAuth, type AuthSession } from "./auth/desktopAuth"
import { CommunityBrowserService } from "./browser/communityBrowser"
import { COMMUNITY_PARTITION } from "./browser/communityBrowserHelpers"
import { ExtensionBridgeServer } from "./browser/extensionBridge"
import { getDesktopStrings, normalizeDesktopLocale, type DesktopLocale } from "./i18n"
import * as v from "./ipc/validate"
import { Ledger } from "./ledger/store"
import { installAppMenu } from "./menu"
import { LocalCliModelStore } from "./models/cliStore"
import { LocalModelRelay } from "./models/relay"
import { LocalProviderStore, type SecretCipher } from "./models/store"
import { OpsAiService } from "./ops/ai"
import { CloudOutputStager } from "./ops/cloudStaging"
import { createOpsIpcAdapter, type OpsIpcBridge } from "./ops/ipcAdapter"
import { OpsService } from "./ops/service"
import { OpsStore } from "./ops/store"
import { LocalRenderService } from "./render/localRender"
import {
  RECORDER_GLOBAL_SHORTCUT,
  RECORDER_OVERLAY_PARTITION,
  SCREENSHOT_GLOBAL_SHORTCUT,
  formatElapsedClock,
} from "./recorder/helpers"
import { LocalRecordingsLibrary } from "./recorder/localLibrary"
import { ScreenRecorderService } from "./recorder/service"
import { isExternalWebUrl, isTrustedUrl, resolveShellConfig } from "./security"
import { AgyAcpClient } from "./sessions/acpClient"
import { CliCapabilityRegistry } from "./sessions/capabilities"
import { ClaudeSessionRunner } from "./sessions/claudeRunner"
import { AuthorizedFoldersStore, DesktopMcpToolProvider } from "./sessions/desktopTools"
import { LocalMcpBridge } from "./sessions/localMcpBridge"
import { ProjectMcpKeyStore } from "./sessions/projectKeys"
import { RelayCliExecutor } from "./sessions/relayCliExecutor"
import { LocalSessionService } from "./sessions/service"
import type { DesktopAgentStreamEvent } from "./sessions/types"
import { AutomationScheduler } from "./tasks/scheduler"
import { TaskService, type AutomationRunEvent } from "./tasks/service"
import { BUILTIN_TASKS } from "./tasks/templates"
import { loadWindowState, saveWindowState } from "./windowState"

const config = resolveShellConfig(process.env, app.isPackaged)
app.setName("Rookie")
// Dev and smoke runs may isolate their data; packaged builds always use the standard location.
if (!app.isPackaged && process.env.ROOKIE_DESKTOP_USER_DATA) app.setPath("userData", process.env.ROOKIE_DESKTOP_USER_DATA)
const OFFLINE_PAGE = join(__dirname, "offline.html")
const OFFLINE_HREF = pathToFileURL(OFFLINE_PAGE).href
const RECORDER_OVERLAY_PAGE = join(__dirname, "recorderOverlay.html")
const RECORDER_OVERLAY_HREF = pathToFileURL(RECORDER_OVERLAY_PAGE).href
const RECORDER_OVERLAY_PRELOAD = join(__dirname, "recorderOverlayPreload.cjs")
// Chromium "aborted" — a navigation replaced by another one, not a failure.
const ERR_ABORTED = -3

let mainWindow: BrowserWindow | null = null
let tray: Tray | null = null
let quitting = false
let currentLocale: DesktopLocale = "en"
let lastTrustedUrl: string = config.startUrl
const rendererCrashTimestamps: number[] = []
let services: {
  ledger: Ledger
  runner: AgentRunner
  tasks: TaskService
  scheduler: AutomationScheduler
  models: LocalProviderStore
  cliModels: LocalCliModelStore
  relay: LocalModelRelay
  relayCliExecutor: RelayCliExecutor
  projectKeys: ProjectMcpKeyStore
  folders: AuthorizedFoldersStore
  extensionBridge: ExtensionBridgeServer
  browser: CommunityBrowserService
  sessions: LocalSessionService
  opsAi: OpsAiService
  cloudStager: CloudOutputStager
  ops: OpsService
  opsIpc: OpsIpcBridge
  localRender: LocalRenderService
  localRecordings: LocalRecordingsLibrary
  recorder: ScreenRecorderService
} | null = null
const activeAutomationRuns = new Map<string, string>() // runId -> taskName
let shutdown: "none" | "pending" | "done" = "none"
let ready = false
const queuedDeepLinks: string[] = []
// A session that arrived while the window was not on a trusted page; delivered once it is.
let undeliveredSession: AuthSession | null = null

function openOAuthExternal(url: string): Promise<void> | undefined {
  if (isExternalWebUrl(url) || isTrustedUrl(url, config) || url.startsWith(`${config.apiOrigin}/`)) {
    return shell.openExternal(url)
  }
  return undefined
}

const desktopAuth = new DesktopAuth({
  apiOrigin: config.apiOrigin,
  openExternal: openOAuthExternal,
})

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

function guardCommunityContents(contents: WebContents): void {
  const isAllowedNav = (url: string) => {
    try {
      const u = new URL(url)
      return u.protocol === "https:" || u.protocol === "about:"
    } catch {
      return false
    }
  }
  contents.setWindowOpenHandler(({ url }) => {
    if (isAllowedNav(url)) {
      void contents.loadURL(url)
    }
    return { action: "deny" }
  })
  const keepHttps = (event: Electron.Event, url: string) => {
    if (isAllowedNav(url)) return
    event.preventDefault()
  }
  contents.on("will-navigate", keepHttps)
  contents.on("will-redirect", keepHttps)
  contents.on("will-attach-webview", (event) => event.preventDefault())
}

function guardContents(contents: WebContents): void {
  if (contents.session === session.fromPartition(COMMUNITY_PARTITION)) {
    guardCommunityContents(contents)
    return
  }
  if (contents.session === session.fromPartition(RECORDER_OVERLAY_PARTITION)) {
    contents.setWindowOpenHandler(() => ({ action: "deny" }))
    contents.on("will-navigate", (event, url) => {
      if (url !== RECORDER_OVERLAY_HREF) event.preventDefault()
    })
    contents.on("will-redirect", (event) => event.preventDefault())
    contents.on("will-attach-webview", (event) => event.preventDefault())
    return
  }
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
  const isMac = process.platform === "darwin"
  const userDataDir = app.getPath("userData")
  const initialBounds = loadWindowState(
    userDataDir,
    screen.getAllDisplays().map((d) => d.workArea),
  )
  const win = new BrowserWindow({
    x: initialBounds.x,
    y: initialBounds.y,
    width: initialBounds.width,
    height: initialBounds.height,
    minWidth: 960,
    minHeight: 640,
    title: "Rookie",
    show: false,
    backgroundColor: "#0c0c0e",
    ...(isMac
      ? {
          titleBarStyle: "hiddenInset" as const,
          trafficLightPosition: { x: 14, y: 13 },
        }
      : {}),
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

  if (initialBounds.maximized) win.maximize()

  let saveTimer: NodeJS.Timeout | null = null
  const persistBounds = () => {
    if (win.isDestroyed() || win.isMinimized()) return
    const maximized = win.isMaximized()
    const rect = maximized ? win.getNormalBounds() : win.getBounds()
    saveWindowState(userDataDir, { ...rect, maximized })
  }
  const schedulePersist = () => {
    if (saveTimer) clearTimeout(saveTimer)
    saveTimer = setTimeout(persistBounds, 300)
  }
  win.on("resize", schedulePersist)
  win.on("move", schedulePersist)

  win.once("ready-to-show", () => win.show())
  win.webContents.on("did-finish-load", () => {
    const loadedUrl = win.webContents.getURL()
    if (isTrustedUrl(loadedUrl, config)) {
      lastTrustedUrl = loadedUrl
      void syncLocaleFromSessionCookie(loadedUrl)
    }
    if (undeliveredSession && sendToPage(IPC.authSession, undeliveredSession)) undeliveredSession = null
  })
  win.webContents.on("did-navigate-in-page", (_event, url, isMainFrame) => {
    if (isMainFrame && isTrustedUrl(url, config)) lastTrustedUrl = url
  })
  win.webContents.on("did-fail-load", (_event, code, _desc, url, isMainFrame) => {
    if (isMainFrame && code !== ERR_ABORTED && !isOfflinePage(url)) showOffline(url || config.startUrl)
  })
  win.webContents.on("render-process-gone", (_event, details) => {
    console.error(`[desktop] renderer process gone: reason=${details.reason} exitCode=${details.exitCode}`)
    if (quitting || win.isDestroyed() || details.reason === "clean-exit") return
    const now = Date.now()
    while (rendererCrashTimestamps.length > 0 && now - rendererCrashTimestamps[0]! > 30_000) {
      rendererCrashTimestamps.shift()
    }
    rendererCrashTimestamps.push(now)
    const targetUrl = isTrustedUrl(lastTrustedUrl, config) ? lastTrustedUrl : config.startUrl
    if (rendererCrashTimestamps.length <= 3) {
      setTimeout(() => {
        if (!quitting && !win.isDestroyed()) void win.loadURL(targetUrl)
      }, 400)
    } else {
      showOffline(targetUrl)
    }
  })
  // Closing hides to the tray so local work keeps running; Quit lives in the tray menu.
  win.on("close", (event) => {
    if (saveTimer) {
      clearTimeout(saveTimer)
      saveTimer = null
    }
    persistBounds()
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

function loadInitialLocale(): DesktopLocale {
  try {
    const raw = JSON.parse(readFileSync(join(app.getPath("userData"), "locale.json"), "utf8")) as {
      locale?: unknown
    }
    const saved = normalizeDesktopLocale(raw?.locale)
    if (saved) return saved
  } catch {
    // Fall back to OS locale until the web app syncs `repurposer-lang`.
  }
  return normalizeDesktopLocale(app.getLocale()) ?? "en"
}

function refreshAppMenu(): void {
  installAppMenu({
    isMac: process.platform === "darwin",
    isDev: !app.isPackaged,
    locale: currentLocale,
    onAction: (action: DesktopAppAction) => {
      showWindow()
      sendToPage(IPC.appAction, action)
    },
    onStartRecording: () => {
      void services?.recorder.openOverlay()
    },
    onCaptureRoundedShot: () => {
      void services?.recorder.captureScreenshot({ target: "rookie-window", rounded: true })
    },
    onCloseWindow: () => {
      mainWindow?.close()
    },
    onQuit: () => {
      quitting = true
      app.quit()
    },
  })
}

function setDesktopLocale(next: unknown): void {
  const normalized = normalizeDesktopLocale(next)
  if (!normalized || normalized === currentLocale) return
  currentLocale = normalized
  try {
    writeFileSync(join(app.getPath("userData"), "locale.json"), JSON.stringify({ locale: normalized }), {
      mode: 0o600,
    })
  } catch {
    // Best-effort persistence.
  }
  refreshAppMenu()
  updateTrayMenu()
}

async function syncLocaleFromSessionCookie(url: string): Promise<void> {
  try {
    const cookies = await session.defaultSession.cookies.get({ url, name: "repurposer-lang" })
    if (cookies[0]?.value) setDesktopLocale(cookies[0].value)
  } catch {
    // Ignore cookie lookup failures.
  }
}

function openLocalAssetsInApp(): void {
  showWindow()
  sendToPage(IPC.appAction, "open-assets-local" satisfies DesktopAppAction)
}

function showWindow(): void {
  if (!mainWindow || mainWindow.isDestroyed()) {
    mainWindow = createWindow()
  } else if (mainWindow.webContents.isCrashed()) {
    const targetUrl = isTrustedUrl(lastTrustedUrl, config) ? lastTrustedUrl : config.startUrl
    void mainWindow.loadURL(targetUrl)
  }
  if (mainWindow.isMinimized()) mainWindow.restore()
  mainWindow.show()
  mainWindow.focus()
}

function updateTrayMenu(): void {
  if (!tray) return
  const t = getDesktopStrings(currentLocale).tray
  const runningNames = [...activeAutomationRuns.values()]
  const recState = services?.recorder.getState()
  const isMac = process.platform === "darwin"

  const recorderItems: Electron.MenuItemConstructorOptions[] = []
  if (isMac && recState) {
    if (recState.status === "recording") {
      const clock = formatElapsedClock(recState.elapsedSeconds)
      tray.setTitle(` ● ${clock}`)
      recorderItems.push(
        {
          label: t.stopRecording(clock),
          accelerator: RECORDER_GLOBAL_SHORTCUT,
          click: () => {
            void services?.recorder.stop()
          },
        },
        {
          label: t.cancelRecording,
          click: () => {
            void services?.recorder.cancel()
          },
        },
        { type: "separator" },
      )
    } else if (recState.status === "processing") {
      tray.setTitle(t.savingTitle)
      recorderItems.push(
        { label: t.savingMenuItem, enabled: false },
        { type: "separator" },
      )
    } else {
      tray.setTitle(recState.status === "countdown" && recState.countdownRemaining > 0 ? ` ${recState.countdownRemaining}s` : "")
      recorderItems.push(
        {
          label: t.startRecording,
          accelerator: RECORDER_GLOBAL_SHORTCUT,
          click: () => {
            void services?.recorder.openOverlay()
          },
        },
        {
          label: t.recordRookieWindow,
          click: () => {
            void services?.recorder.openOverlay({ snapRookieWindow: true })
          },
        },
        {
          label: t.captureRoundedWindow,
          accelerator: SCREENSHOT_GLOBAL_SHORTCUT,
          click: () => {
            void services?.recorder.captureScreenshot({ target: "rookie-window", rounded: true })
          },
        },
        {
          label: t.captureRoundedFullscreen,
          click: () => {
            void services?.recorder.captureScreenshot({ target: "fullscreen", rounded: true })
          },
        },
        ...(recState.lastRecordingPath
          ? [
              {
                label: t.showLastInFinder(basename(recState.lastRecordingPath)),
                click: () => {
                  services?.recorder.revealLastRecording()
                },
              },
            ]
          : []),
        {
          label: t.openLocalAssets,
          click: () => {
            openLocalAssetsInApp()
          },
        },
        {
          label: t.openRecordingsFolder,
          click: () => {
            services?.recorder.openOutputFolder()
          },
        },
        { type: "separator" },
      )
    }
  } else if (isMac) {
    tray.setTitle("")
  }

  const runningSummary = `${runningNames.slice(0, 2).join(", ")}${runningNames.length > 2 ? ` +${runningNames.length - 2}` : ""}`
  const statusItems: Electron.MenuItemConstructorOptions[] =
    runningNames.length > 0
      ? [
          {
            label: t.runningPrefix(runningSummary),
            enabled: false,
          },
          { type: "separator" },
        ]
      : []

  tray.setToolTip(
    recState?.status === "recording"
      ? t.tooltipRecording(formatElapsedClock(recState.elapsedSeconds))
      : runningNames[0]
        ? t.tooltipRunning(runningNames[0])
        : "Rookie",
  )
  tray.setContextMenu(
    Menu.buildFromTemplate([
      ...recorderItems,
      ...statusItems,
      { label: t.openRookie, click: showWindow },
      {
        label: t.openAutomationsAndLeads,
        click: () => {
          showWindow()
          sendToPage(IPC.appAction, "open-automations" satisfies DesktopAppAction)
        },
      },
      { type: "separator" },
      {
        label: t.quitRookie,
        click: () => {
          quitting = true
          app.quit()
        },
      },
    ]),
  )
}

function createTray(): void {
  const icon =
    process.platform === "darwin"
      ? nativeImage.createFromPath(join(__dirname, "trayTemplate.png"))
      : nativeImage.createFromPath(join(__dirname, "tray.png")).resize({ width: 18, height: 18 })
  if (process.platform === "darwin") {
    icon.setTemplateImage(true)
  }
  tray = new Tray(icon)
  updateTrayMenu()
  // On macOS, clicking the menu bar icon opens the native tray dropdown (including Screen Recording)
  // without pulling Rookie's window on top of whatever app the user is about to record.
  if (process.platform !== "darwin") {
    tray.on("click", showWindow)
  }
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

  const handle = (channel: string, fn: (...args: unknown[]) => unknown) => {
    ipcMain.handle(channel, (event, ...args) => {
      if (!isTrustedSender(event)) throw new Error("Untrusted sender")
      if (!services) throw new Error("Desktop services are not ready")
      return fn(...args)
    })
  }
  const svc = () => services!
  const builtinIds = new Set(BUILTIN_TASKS.map((t) => t.id))

  handle(IPC.providers, () => Promise.all((Object.keys(ADAPTERS) as ProviderId[]).map((id) => svc().runner.detect(id))))
  handle(IPC.agentsListSessions, (projectId) =>
    svc().sessions.listSessions(
      projectId === undefined || projectId === null ? undefined : v.id(projectId, "projectId"),
    ),
  )
  handle(IPC.agentsGetSessionTurns, (sessionId) => svc().sessions.getSessionTurns(v.localSessionId(sessionId)))
  handle(IPC.agentsStartTurn, (input) => svc().sessions.startTurn(v.startLocalTurnInput(input)))
  handle(IPC.agentsCancelTurn, (sessionId, turnId) =>
    svc().sessions.cancelTurn(v.localSessionId(sessionId), typeof turnId === "string" ? turnId : undefined),
  )
  handle(IPC.agentsDeleteSession, (sessionId) => svc().sessions.deleteSession(v.localSessionId(sessionId)))
  handle(IPC.automationsList, () => svc().ledger.listAutomations())
  handle(IPC.automationsUpsert, (input) => {
    const saved = svc().ledger.upsertAutomation(v.automationInput(input))
    svc().scheduler.syncSchedules()
    return svc().ledger.getAutomation(saved.id) ?? saved
  })
  handle(IPC.automationsRemove, (taskId) => {
    const id = v.id(taskId)
    if (builtinIds.has(id)) throw new Error("Built-in tasks can be edited but not removed")
    if (svc().ledger.listRuns(id, 1)[0]?.status === "running") throw new Error("Stop the running task before removing it")
    svc().ledger.removeAutomation(id)
    svc().scheduler.syncSchedules()
  })
  handle(IPC.automationsRun, (taskId) => svc().tasks.runNow(v.id(taskId)))
  handle(IPC.automationsCancel, (runId) => svc().tasks.cancel(v.id(runId, "runId")))
  handle(IPC.automationsRuns, (taskId, limit) =>
    svc().ledger.listRuns(taskId === undefined || taskId === null ? undefined : v.id(taskId), v.limit(limit)),
  )
  handle(IPC.automationsSyncDefaultModel, (model) => {
    const clean = model === null || model === undefined || model === "" ? null : v.optionalModelId(model) ?? null
    svc().tasks.syncComposerDefaultModel(clean)
  })
  handle(IPC.leadsList, (day) => svc().ledger.listLeads(v.optionalDay(day)))
  handle(IPC.leadsListByRun, (runId) => svc().ledger.listLeadsByRun(v.id(runId, "runId")))
  handle(IPC.leadsUpdate, (leadId, patch) => svc().ledger.updateLead(v.id(leadId, "leadId"), v.leadPatch(patch)))
  handle(IPC.leadsSummary, (day) => svc().ledger.summary(v.optionalDay(day)))
  handle(IPC.authStart, async (provider) => {
    if (provider !== "google" && provider !== "github") throw new Error("Unknown provider")
    await desktopAuth.start(provider)
  })
  handle(IPC.modelsListProviders, () => svc().models.listProviders())
  handle(IPC.modelsSaveProvider, (input) => {
    const saved = svc().models.saveProvider(v.saveLocalProviderInput(input))
    svc().relay.refreshConnection()
    return saved
  })
  handle(IPC.modelsTestProvider, (provider) => svc().models.testProvider(v.localLlmProviderId(provider)))
  handle(IPC.modelsListCliProviders, (forceRefresh) => svc().cliModels.listProviders(forceRefresh === true))
  handle(IPC.modelsSaveCliProvider, async (input) => {
    const saved = await svc().cliModels.saveProvider(v.saveCliProviderInput(input))
    svc().relay.refreshConnection()
    return saved
  })
  handle(IPC.modelsTestCliProvider, (provider, model) =>
    svc().cliModels.testProvider(v.cliProviderId(provider), v.optionalModelId(model)),
  )
  handle(IPC.modelsLaunchCliLogin, (provider) => {
    svc().cliModels.launchLogin(v.cliProviderId(provider))
  })
  handle(IPC.modelsListEnabled, async () => {
    const [apiModels, cliModels] = await Promise.all([
      Promise.resolve(svc().models.listEnabledModels()),
      svc().cliModels.listEnabledModels(),
    ])
    return [
      ...cliModels.map((m) => ({ ...m, kind: "cli" as const })),
      ...apiModels.map((m) => ({ ...m, kind: "api_key" as const })),
    ]
  })
  handle(IPC.modelsRelayStatus, () => svc().relay.getStatus())
  handle(IPC.modelsSyncAuth, (token) => {
    const parsed = v.optionalAuthToken(token)
    svc().relay.syncAuth(parsed)
    svc().projectKeys.syncAuth(parsed)
    svc().tasks.syncAuth(parsed)
    svc().opsAi.syncAuth(parsed)
    svc().cloudStager.syncAuth(parsed)
  })
  handle(IPC.filesListFolders, () => svc().folders.list())
  handle(IPC.filesPickFolder, async () => {
    const dialogOpts = {
      properties: ["openDirectory", "createDirectory"] as Array<"openDirectory" | "createDirectory">,
      title: "Authorize local media folder for Rookie",
    }
    const res = mainWindow
      ? await dialog.showOpenDialog(mainWindow, dialogOpts)
      : await dialog.showOpenDialog(dialogOpts)
    if (!res.canceled && res.filePaths[0]) {
      return svc().folders.add(res.filePaths[0])
    }
    return svc().folders.list()
  })
  handle(IPC.filesRemoveFolder, (folder) => {
    if (typeof folder !== "string" || !folder.trim()) throw new Error("Invalid folder path")
    return svc().folders.remove(folder)
  })
  handle(IPC.browserStatus, () => svc().browser.getStatus())
  handle(IPC.browserOpenLogin, (platform) => svc().browser.openLogin(v.communityPlatform(platform)))
  handle(IPC.browserLogout, (platform) => svc().browser.logout(v.communityPlatform(platform)))
  handle(IPC.browserOpenReply, (input) => svc().browser.openReplyInBrowser(v.openReplyInput(input)))
  handle(IPC.browserInstallExtension, () => svc().browser.openExtensionInstall())
  handle(IPC.opsGetOverview, (lang) => svc().opsIpc.getOverview(lang))
  handle(IPC.opsListProfiles, () => svc().opsIpc.listProfiles())
  handle(IPC.opsUpsertProfile, (input) => svc().opsIpc.upsertProfile(input))
  handle(IPC.opsSetDefaultProfile, (id) => svc().opsIpc.setDefaultProfile(id))
  handle(IPC.opsRemoveProfile, (id) => svc().opsIpc.removeProfile(id))
  handle(IPC.opsListWatchlist, (profileId) => svc().opsIpc.listWatchlist(profileId))
  handle(IPC.opsUpsertWatchlist, (input) => {
    const saved = svc().opsIpc.upsertWatchlist(input)
    svc().scheduler.syncSchedules()
    return saved
  })
  handle(IPC.opsRemoveWatchlist, (id) => {
    svc().opsIpc.removeWatchlist(id)
    svc().scheduler.syncSchedules()
  })
  handle(IPC.opsScanWatchlistAccount, (id, opts) => svc().opsIpc.scanWatchlistAccount(id, opts))
  handle(IPC.opsListViralItems, (opts) => svc().opsIpc.listViralItems(opts))
  handle(IPC.opsUpdateViralItemStatus, (id, status) => svc().opsIpc.updateViralItemStatus(id, status))
  handle(IPC.opsPatchViralItem, (id, patch) => svc().opsIpc.patchViralItem(id, patch))
  handle(IPC.opsListProjectOutputs, (projectId) => svc().opsIpc.listProjectOutputs(projectId))
  handle(IPC.opsStageCloudOutput, (input) => svc().opsIpc.stageCloudOutput(input))
  handle(IPC.opsGeneratePlatformCopies, (input) => svc().opsIpc.generatePlatformCopies(input))
  handle(IPC.opsRefinePlatformCopy, (input) => svc().opsIpc.refinePlatformCopy(input))
  handle(IPC.opsListPublications, (opts) => svc().opsIpc.listPublications(opts))
  handle(IPC.opsCreatePublishBatch, (input) => svc().opsIpc.createPublishBatch(input))
  handle(IPC.opsUpdatePublication, (id, patch) => svc().opsIpc.updatePublication(id, patch))
  handle(IPC.opsRemovePublication, (id) => svc().opsIpc.removePublication(id))
  handle(IPC.opsLaunchPublishPrefill, (id) => svc().opsIpc.launchPublishPrefill(id))
  handle(IPC.opsLaunchBatchPrefill, (input) => svc().opsIpc.launchBatchPrefill(input))
  handle(IPC.opsPickMediaFile, async (kind) => {
    const isImage = kind === "image"
    const filters = isImage
      ? [{ name: "Images", extensions: ["png", "jpg", "jpeg", "webp"] }]
      : [{ name: "Videos", extensions: ["mp4", "mov", "webm", "m4v", "mkv"] }]
    const opts = {
      properties: ["openFile" as const],
      title: isImage ? "Select cover image" : "Select video file",
      filters,
    }
    const res = mainWindow
      ? await dialog.showOpenDialog(mainWindow, opts)
      : await dialog.showOpenDialog(opts)
    return !res.canceled && res.filePaths[0] ? res.filePaths[0] : null
  })
  handle(IPC.opsListMetricSnapshots, (pubId, limit) => svc().opsIpc.listMetricSnapshots(pubId, limit))
  handle(IPC.opsRecordMetricSnapshot, (input) => svc().opsIpc.recordMetricSnapshot(input))
  handle(IPC.opsSyncCreatorMetrics, (platform) => svc().opsIpc.syncCreatorMetrics(platform))
  handle(IPC.opsSyncAllCreatorMetrics, () => svc().opsIpc.syncAllCreatorMetrics())
  handle(IPC.opsGenerateAiReview, (opts) => svc().opsIpc.generateAiReview(opts))
  handle(IPC.renderGetCapabilities, (forceRefresh) => svc().localRender.getCapabilities(Boolean(forceRefresh)))
  handle(IPC.renderGetStatus, () => svc().localRender.getStatus())
  handle(IPC.renderEnsureLocal, () => svc().localRender.ensureStarted())
  handle(IPC.renderStopLocal, () => svc().localRender.stop())
  handle(IPC.appSetLocale, (locale) => {
    setDesktopLocale(locale)
  })
  handle(IPC.recorderGetState, () => svc().recorder.getState())
  handle(IPC.recorderOpenOverlay, (opts) => {
    const snap = Boolean(opts && typeof opts === "object" && (opts as { snapRookieWindow?: unknown }).snapRookieWindow)
    return svc().recorder.openOverlay({ snapRookieWindow: snap })
  })
  handle(IPC.recorderCaptureScreenshot, (opts) => {
    return svc().recorder.captureScreenshot(
      opts && typeof opts === "object" ? (opts as Record<string, unknown>) : undefined,
    )
  })
  handle(IPC.recorderStop, () => svc().recorder.stop())
  handle(IPC.recorderCancel, () => svc().recorder.cancel())
  handle(IPC.recorderOpenFolder, () => svc().recorder.openOutputFolder())
  handle(IPC.recorderRevealLast, () => svc().recorder.revealLastRecording())
  handle(IPC.recorderListRecordings, () => svc().recorder.listRecordings())
  handle(IPC.recorderDeleteRecording, (filename) => {
    if (typeof filename !== "string" || !filename.trim()) return false
    return svc().recorder.deleteRecording(filename)
  })
  handle(IPC.recorderRevealRecording, (filename) => {
    if (typeof filename !== "string" || !filename.trim()) return false
    return svc().recorder.revealRecording(filename)
  })
}

/** Send to the main window only while it shows a trusted Rookie page. */
function sendToPage(channel: string, payload: unknown): boolean {
  const contents = mainWindow?.webContents
  if (!contents || contents.isDestroyed() || contents.isCrashed() || !contents.mainFrame) return false
  if (!isTrustedUrl(contents.getURL(), config)) return false
  try {
    contents.send(channel, payload)
    return true
  } catch {
    return false
  }
}

function handleDeepLink(url: string): void {
  if (!url.startsWith(`${AUTH_PROTOCOL}://`)) return
  if (!ready) {
    queuedDeepLinks.push(url)
    return
  }
  void desktopAuth.handleCallback(url).then((outcome) => {
    if (outcome.ok) {
      showWindow()
      if (!sendToPage(IPC.authSession, outcome.session)) undeliveredSession = outcome.session
    } else if (outcome.matched) {
      showWindow()
      sendToPage(IPC.authError, outcome.reason)
    }
  })
}

function registerProtocol(): void {
  // Unpackaged runs register the Electron binary plus this app's path; packaged builds
  // declare the scheme in their bundle metadata.
  if (process.defaultApp && process.argv[1]) {
    app.setAsDefaultProtocolClient(AUTH_PROTOCOL, process.execPath, [resolve(process.argv[1])])
  } else {
    app.setAsDefaultProtocolClient(AUTH_PROTOCOL)
  }
}

function broadcast(event: AutomationRunEvent): void {
  if (event.type === "started") {
    const taskName = services?.ledger.getAutomation(event.run.taskId)?.name ?? "Automation"
    activeAutomationRuns.set(event.run.id, taskName)
    updateTrayMenu()
  } else if (event.type === "finished") {
    const taskName =
      activeAutomationRuns.get(event.run.id) ??
      services?.ledger.getAutomation(event.run.taskId)?.name ??
      "Automation"
    activeAutomationRuns.delete(event.run.id)
    updateTrayMenu()
    if (!quitting && Notification.isSupported() && event.run.status !== "cancelled") {
      const needsLogin = event.needsLoginPlatform
      const platformLabel = needsLogin === "youtube" ? "YouTube" : needsLogin === "x" ? "X" : ""
      const title = needsLogin
        ? `${taskName} · 需要登录 ${platformLabel}`
        : event.run.status === "succeeded"
          ? `${taskName} · ${event.run.leadCount > 0 ? `发现 ${event.run.leadCount} 条线索` : "运行完成"}`
          : `${taskName} · 运行失败`
      const body = needsLogin
        ? `点击进入会话登录 ${platformLabel} 后即可继续后台巡检。`
        : event.run.status === "succeeded"
          ? "点击进入会话查看结果，在右侧边栏一键预填评论或用 Rookie 开拍。"
          : (event.run.error || "请在定时任务工作台查看详情。").slice(0, 180)
      const n = new Notification({ title, body })
      n.on("click", () => {
        showWindow()
        sendToPage(IPC.appAction, "open-automations" satisfies DesktopAppAction)
      })
      n.show()
    }
  }
  const contents = mainWindow?.webContents
  if (contents && !contents.isDestroyed() && isTrustedUrl(contents.getURL(), config)) contents.send(IPC.automationsEvent, event)
}

function startServices(): void {
  const dataDir = app.getPath("userData")
  mkdirSync(dataDir, { recursive: true, mode: 0o700 })
  const dbPath = join(dataDir, "desktop.db")
  const fresh = !existsSync(dbPath)
  const ledger = new Ledger(dbPath)
  if (fresh) chmodSync(dbPath, 0o600)
  ledger.recoverStaleRuns()
  ledger.seed(BUILTIN_TASKS)

  const workRoot = join(app.getPath("temp"), "rookie-desktop-runs")
  mkdirSync(workRoot, { recursive: true, mode: 0o700 })
  let shellEnv: Promise<Record<string, string>> | undefined
  const runner = new AgentRunner({ adapters: ADAPTERS, shellEnv: () => (shellEnv ??= loginShellEnv()) })
  const folders = new AuthorizedFoldersStore(dataDir)
  const devExtPath = resolve(__dirname, "../../browser-extension")
  const packagedExtPath = join(process.resourcesPath, "browser-extension")
  const extensionPath = existsSync(devExtPath) ? devExtPath : packagedExtPath
  let browser!: CommunityBrowserService
  const extensionBridge = new ExtensionBridgeServer({
    onChanged: () => {
      if (!quitting && browser) void browser.emitStatus()
    },
  })
  void extensionBridge.start().catch(() => undefined)
  browser = new CommunityBrowserService({
    extensionBridge,
    extensionPath,
    storeUrl: process.env.ROOKIE_CHROME_EXTENSION_STORE_URL,
    onChanged: (status) => {
      if (!quitting) sendToPage(IPC.browserChanged, status)
    },
  })
  const emitAgentEvent = (ev: DesktopAgentStreamEvent) => {
    if (!quitting) sendToPage(IPC.agentsEvent, ev)
  }
  const cipher: SecretCipher = {
    isAvailable: () => safeStorage.isEncryptionAvailable(),
    encrypt: (plain) => safeStorage.encryptString(plain).toString("base64"),
    decrypt: (enc) => safeStorage.decryptString(Buffer.from(enc, "base64")),
  }
  const opsStore = new OpsStore(ledger.getDatabase())
  opsStore.seedDefaults()
  const tasks = new TaskService(ledger, runner, workRoot, broadcast, {
    apiOrigin: config.apiOrigin,
    dataDir,
    browser,
    getDefaultProfile: () => opsStore.getDefaultProfile(),
    emitAgentEvent,
  })
  const scheduler = new AutomationScheduler({ ledger, tasks })
  const notifyModels = () => {
    if (!quitting && services) {
      services.relay.refreshConnection()
      sendToPage(IPC.modelsChanged, { relay: services.relay.getStatus() })
    }
  }
  const models = new LocalProviderStore({ dataDir, cipher, onChanged: notifyModels })
  const cliModels = new LocalCliModelStore({
    dataDir,
    workRoot,
    runner,
    shellEnv: () => (shellEnv ??= loginShellEnv()),
    onChanged: notifyModels,
  })
  const projectKeys = new ProjectMcpKeyStore({
    dataDir,
    apiOrigin: config.apiOrigin,
    cipher,
  })
  const capabilities = new CliCapabilityRegistry({
    dataDir,
    shellEnv: () => (shellEnv ??= loginShellEnv()),
  })
  const desktopTools = new DesktopMcpToolProvider({
    folders,
    ledger,
    shellEnv: () => (shellEnv ??= loginShellEnv()),
    notify: (title, body) => {
      if (!Notification.isSupported()) return
      const n = new Notification({ title, body })
      n.on("click", () => showWindow())
      n.show()
    },
  })
  const mcpBridge = new LocalMcpBridge({
    apiOrigin: config.apiOrigin,
    keyStore: projectKeys,
    desktopTools,
  })
  const acpClient = new AgyAcpClient({
    shellEnv: () => (shellEnv ??= loginShellEnv()),
    getAuthorizedFolders: () => folders.list(),
  })
  const claudeRunner = new ClaudeSessionRunner({
    shellEnv: () => (shellEnv ??= loginShellEnv()),
  })
  const sessionsRoot = join(dataDir, "local-sessions")
  mkdirSync(sessionsRoot, { recursive: true, mode: 0o700 })
  const relayCliExecutor = new RelayCliExecutor({
    apiOrigin: config.apiOrigin,
    cliStore: cliModels,
    mcpBridge,
    acpClient,
    claudeRunner,
    capabilities,
    folders,
    sessionsRoot,
    onVersionUpdated: (projectId, versionRef) =>
      emitAgentEvent({ type: "workbench_version_updated", projectId, versionRef }),
  })
  const relay = new LocalModelRelay({
    apiOrigin: config.apiOrigin,
    store: models,
    hasLocalCliEnabled: () => cliModels.hasAnyEnabledCliModel(),
    onCliTurnStart: (req, send) => relayCliExecutor.handleStart(req, send),
    onCliTurnCancel: (requestId) => relayCliExecutor.handleCancel(requestId),
    onDisconnect: () => relayCliExecutor.cancelAll(),
    onStatus: (status) => {
      if (!quitting && services) sendToPage(IPC.modelsChanged, { relay: status })
    },
  })
  const sessions = new LocalSessionService({
    ledger,
    cliStore: cliModels,
    mcpBridge,
    acpClient,
    claudeRunner,
    capabilities,
    folders,
    sessionsRoot,
    emit: emitAgentEvent,
    isExternalRunning: (sid) => tasks.isSessionRunning(sid),
  })
  const opsAi = new OpsAiService({
    apiOrigin: config.apiOrigin,
    workRoot,
    dataDir,
    runner,
    getEnabledModels: async () => {
      const [apiModels, cliList] = await Promise.all([
        Promise.resolve(models.listEnabledModels()),
        cliModels.listEnabledModels(),
      ])
      return [
        ...cliList.map((m) => ({ id: m.id, kind: "cli" as const })),
        ...apiModels.map((m) => ({ id: m.id, kind: "api_key" as const })),
      ]
    },
  })
  const cloudStager = new CloudOutputStager({
    apiOrigin: config.apiOrigin,
    cacheRoot: join(dataDir, "ops-media"),
  })
  const ops = new OpsService({
    store: opsStore,
    bridge: extensionBridge,
    ai: opsAi,
    cloudStager,
    copyText: (text) => clipboard.writeText(text),
    openExternal: (url) => openExternally(url),
    revealInFinder: (filePath) => shell.showItemInFolder(filePath),
  })
  scheduler.attachOps(opsStore, ops)
  const opsIpc = createOpsIpcAdapter(ops)
  const localRender = new LocalRenderService({
    dataDir,
    resourcesPath: process.resourcesPath,
    isPackaged: app.isPackaged,
    shellEnv: () => (shellEnv ??= loginShellEnv()),
  })
  const recordingsDir = join(app.getPath("videos"), "Rookie Recordings")
  mkdirSync(recordingsDir, { recursive: true })
  try {
    folders.add(recordingsDir)
  } catch {
    // Non-fatal if already present or unreadable.
  }
  const localRecordings = new LocalRecordingsLibrary({
    outputDir: recordingsDir,
    allowedOrigin: new URL(config.startUrl).origin,
    resolveMediaTools: async () => {
      const caps = await localRender.getCapabilities()
      return { ffmpegPath: caps.ffmpegPath, ffprobePath: caps.ffprobePath }
    },
  })
  const recorder = new ScreenRecorderService({
    dataDir,
    outputDir: recordingsDir,
    overlayHtmlPath: RECORDER_OVERLAY_PAGE,
    overlayPreloadPath: RECORDER_OVERLAY_PRELOAD,
    localLibrary: localRecordings,
    getLocale: () => currentLocale,
    getMainWindow: () => mainWindow,
    showMainWindow: showWindow,
    onOpenLocalAssets: openLocalAssetsInApp,
    resolveFfmpegPath: async () => (await localRender.getCapabilities()).ffmpegPath,
    onStateChanged: (state) => {
      if (!quitting) {
        updateTrayMenu()
        sendToPage(IPC.recorderChanged, state)
      }
    },
  })
  // Background best-effort CLI & hardware capability warm-up (never blocks startup).
  void Promise.allSettled([
    capabilities.discover("agy"),
    capabilities.discover("claude-code"),
    localRender.getCapabilities(),
  ])
  services = {
    ledger,
    runner,
    tasks,
    scheduler,
    models,
    cliModels,
    relay,
    relayCliExecutor,
    projectKeys,
    folders,
    extensionBridge,
    browser,
    sessions,
    opsAi,
    cloudStager,
    ops,
    opsIpc,
    localRender,
    localRecordings,
    recorder,
  }
  scheduler.start()
  powerMonitor.on("resume", () => {
    services?.scheduler.handleWake()
  })
  powerMonitor.on("unlock-screen", () => {
    services?.scheduler.handleWake()
  })
}

/** Stop running agents and close the ledger before the process exits. Always finishes. */
function onBeforeQuit(event: Electron.Event): void {
  quitting = true
  if (shutdown === "done" || !services) return
  event.preventDefault()
  if (shutdown === "pending") return
  shutdown = "pending"
  const { tasks, scheduler, ledger, relay, relayCliExecutor, extensionBridge, browser, sessions, localRender, localRecordings, recorder } =
    services
  globalShortcut.unregisterAll()
  scheduler.stop()
  browser.dispose()
  extensionBridge.dispose()
  localRecordings.dispose()
  try {
    relayCliExecutor.dispose()
  } catch {
    // Closing relay CLI executor must never block quitting.
  }
  const finish = () => {
    if (shutdown === "done") return
    try {
      relay.dispose()
    } catch {
      // Closing relay must never block quitting.
    }
    try {
      ledger.close()
    } catch {
      // Closing must never block quitting.
    }
    services = null
    shutdown = "done"
    // Cleanup is complete; exit directly. A second app.quit() after a prevented
    // before-quit can stall on macOS with the tray alive.
    app.exit(0)
  }
  const deadline = setTimeout(finish, 10_000)
  void Promise.allSettled([tasks.dispose(), sessions.dispose(), localRender.dispose(), recorder.dispose()]).finally(() => {
    clearTimeout(deadline)
    finish()
  })
}

function lockDownSession(): void {
  // Deny device and notification prompts by default; allow audio-only microphone for voice input/cloning on trusted pages.
  const allowed = new Set(["clipboard-sanitized-write", "fullscreen"])
  session.defaultSession.setPermissionRequestHandler((contents, permission, callback, details) => {
    const trusted = isTrustedUrl(contents.getURL(), config)
    if (permission === "media") {
      const mediaTypes = (details as { mediaTypes?: string[] } | undefined)?.mediaTypes ?? []
      callback(trusted && mediaTypes.length > 0 && mediaTypes.every((t) => t === "audio"))
      return
    }
    callback(allowed.has(permission) && trusted)
  })
}

if (!app.requestSingleInstanceLock()) {
  app.quit()
} else {
  app.on("second-instance", (_event, argv) => {
    showWindow()
    const link = argv.find((arg) => arg.startsWith(`${AUTH_PROTOCOL}://`))
    if (link) handleDeepLink(link)
  })
  // macOS delivers rookie:// links here, possibly before the app is ready.
  app.on("open-url", (event, url) => {
    event.preventDefault()
    handleDeepLink(url)
  })
  app.on("web-contents-created", (_event, contents) => guardContents(contents))
  app.on("before-quit", onBeforeQuit)
  app.on("activate", showWindow)
  // Keep running in the tray when every window is closed.
  app.on("window-all-closed", () => undefined)

  void app.whenReady().then(() => {
    if (process.platform === "darwin" && app.dock) {
      const dockIcon = nativeImage.createFromPath(join(__dirname, "icon.png"))
      if (!dockIcon.isEmpty()) app.dock.setIcon(dockIcon)
    }
    // Identify Rookie Desktop in the User-Agent so apps/web SSR renders the desktop shell on first paint.
    const desktopToken = `RookieDesktop/${app.getVersion()}`
    if (!app.userAgentFallback.includes("RookieDesktop/")) {
      app.userAgentFallback = `${app.userAgentFallback} ${desktopToken}`
    }
    currentLocale = loadInitialLocale()
    lockDownSession()
    startServices()
    registerIpc()
    registerProtocol()
    refreshAppMenu()
    createTray()
    if (process.platform === "darwin") {
      try {
        globalShortcut.register(RECORDER_GLOBAL_SHORTCUT, () => {
          void services?.recorder.openOverlay()
        })
      } catch {
        // Shortcut may already be claimed by another app; Tray & File menu still work.
      }
      try {
        globalShortcut.register(SCREENSHOT_GLOBAL_SHORTCUT, () => {
          void services?.recorder.captureScreenshot({ target: "rookie-window", rounded: true })
        })
      } catch {
        // Shortcut may already be claimed by another app; Tray & File menu still work.
      }
    }
    mainWindow = createWindow()
    ready = true
    const fromArgv = process.argv.find((arg) => arg.startsWith(`${AUTH_PROTOCOL}://`))
    for (const link of [...queuedDeepLinks.splice(0), ...(fromArgv ? [fromArgv] : [])]) handleDeepLink(link)
  })
}
