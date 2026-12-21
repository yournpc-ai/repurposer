import { contextBridge, ipcRenderer, type IpcRendererEvent } from "electron"

import {
  IPC,
  type AuthSession,
  type AutomationRunEvent,
  type DesktopAgentStreamEvent,
  type DesktopAppAction,
  type DesktopEnv,
  type GmailStatus,
  type RelayStatus,
  type RookieDesktopBridge,
} from "../shared/protocol"

const invoke =
  <T>(channel: string) =>
  (...args: unknown[]): Promise<T> =>
    ipcRenderer.invoke(channel, ...args) as Promise<T>

/** Subscribe to a main-process event. Only the payload reaches page code, never the IpcRendererEvent. */
function subscribe<T>(channel: string, listener: (payload: T) => void): () => void {
  const handler = (_event: IpcRendererEvent, payload: T) => listener(payload)
  ipcRenderer.on(channel, handler)
  return () => {
    ipcRenderer.removeListener(channel, handler)
  }
}

function deepFreeze<T extends object>(value: T): T {
  for (const child of Object.values(value)) if (child && typeof child === "object") deepFreeze(child)
  return Object.freeze(value)
}

// Expose synchronously so page scripts never observe a missing bridge.
// Main answers only for the trusted top-level Rookie page and re-checks every call.
function expose(): void {
  if (window.top !== window || !/^https?:$/.test(location.protocol)) return
  const env = ipcRenderer.sendSync(IPC.env) as DesktopEnv | null
  if (!env) return

  const bridge: RookieDesktopBridge = deepFreeze({
    env: { ...env },
    app: {
      onAction: (listener: (action: DesktopAppAction) => void) => subscribe(IPC.appAction, listener),
    },
    auth: {
      startBrowserLogin: invoke(IPC.authStart),
      onSession: (listener: (session: AuthSession) => void) => subscribe(IPC.authSession, listener),
      onError: (listener: (reason: string) => void) => subscribe(IPC.authError, listener),
    },
    agents: {
      listProviders: invoke(IPC.providers),
      listSessions: invoke(IPC.agentsListSessions),
      getSessionTurns: invoke(IPC.agentsGetSessionTurns),
      startTurn: invoke(IPC.agentsStartTurn),
      cancelTurn: invoke(IPC.agentsCancelTurn),
      deleteSession: invoke(IPC.agentsDeleteSession),
      onEvent: (listener: (event: DesktopAgentStreamEvent) => void) => subscribe(IPC.agentsEvent, listener),
    },
    models: {
      listProviders: invoke(IPC.modelsListProviders),
      saveProvider: invoke(IPC.modelsSaveProvider),
      testProvider: invoke(IPC.modelsTestProvider),
      listCliProviders: invoke(IPC.modelsListCliProviders),
      saveCliProvider: invoke(IPC.modelsSaveCliProvider),
      testCliProvider: invoke(IPC.modelsTestCliProvider),
      launchCliLogin: invoke(IPC.modelsLaunchCliLogin),
      listEnabled: invoke(IPC.modelsListEnabled),
      relayStatus: invoke(IPC.modelsRelayStatus),
      syncAuth: invoke(IPC.modelsSyncAuth),
      onChanged: (listener: (payload: { relay: RelayStatus }) => void) => subscribe(IPC.modelsChanged, listener),
    },
    automations: {
      list: invoke(IPC.automationsList),
      upsert: invoke(IPC.automationsUpsert),
      remove: invoke(IPC.automationsRemove),
      runNow: invoke(IPC.automationsRun),
      cancelRun: invoke(IPC.automationsCancel),
      listRuns: invoke(IPC.automationsRuns),
      listReports: invoke(IPC.automationsReports),
      deleteReport: invoke(IPC.automationsDeleteReport),
      deliverReport: invoke(IPC.automationsDeliverReport),
      syncDefaultModel: invoke(IPC.automationsSyncDefaultModel),
      onRunEvent: (listener: (event: AutomationRunEvent) => void) => subscribe(IPC.automationsEvent, listener),
    },
    leads: {
      list: invoke(IPC.leadsList),
      update: invoke(IPC.leadsUpdate),
      summary: invoke(IPC.leadsSummary),
    },
    files: {
      listAuthorizedFolders: invoke(IPC.filesListFolders),
      pickAuthorizedFolder: invoke(IPC.filesPickFolder),
      removeAuthorizedFolder: invoke(IPC.filesRemoveFolder),
    },
    gmail: {
      getStatus: invoke(IPC.gmailStatus),
      connect: invoke(IPC.gmailConnect),
      disconnect: invoke(IPC.gmailDisconnect),
      sendTestEmail: invoke(IPC.gmailTest),
      saveCustomClient: invoke(IPC.gmailSaveCustomClient),
      onChanged: (listener: (status: GmailStatus) => void) => subscribe(IPC.gmailChanged, listener),
    },
  } as RookieDesktopBridge)
  contextBridge.exposeInMainWorld("rookieDesktop", bridge)
}

expose()
