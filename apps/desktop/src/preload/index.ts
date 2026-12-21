import { contextBridge, ipcRenderer, type IpcRendererEvent } from "electron"

import { IPC, type AutomationRunEvent, type DesktopEnv, type RookieDesktopBridge } from "../shared/protocol"

const invoke =
  <T>(channel: string) =>
  (...args: unknown[]): Promise<T> =>
    ipcRenderer.invoke(channel, ...args) as Promise<T>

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
    agents: {
      listProviders: invoke(IPC.providers),
    },
    automations: {
      list: invoke(IPC.automationsList),
      upsert: invoke(IPC.automationsUpsert),
      remove: invoke(IPC.automationsRemove),
      runNow: invoke(IPC.automationsRun),
      cancelRun: invoke(IPC.automationsCancel),
      listRuns: invoke(IPC.automationsRuns),
      onRunEvent(listener: (event: AutomationRunEvent) => void) {
        // Pass only the payload: the IpcRendererEvent must never reach page code.
        const handler = (_event: IpcRendererEvent, payload: AutomationRunEvent) => listener(payload)
        ipcRenderer.on(IPC.automationsEvent, handler)
        return () => {
          ipcRenderer.removeListener(IPC.automationsEvent, handler)
        }
      },
    },
    leads: {
      list: invoke(IPC.leadsList),
      update: invoke(IPC.leadsUpdate),
      summary: invoke(IPC.leadsSummary),
    },
  } as RookieDesktopBridge)
  contextBridge.exposeInMainWorld("rookieDesktop", bridge)
}

expose()
