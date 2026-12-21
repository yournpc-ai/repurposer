import { contextBridge, ipcRenderer } from "electron"

import { IPC, type DesktopEnv, type RookieDesktopBridge } from "../shared/protocol"

// Expose synchronously so page scripts never observe a missing bridge.
// Main answers only for the trusted top-level Rookie page and returns null otherwise.
function expose(): void {
  if (window.top !== window || !/^https?:$/.test(location.protocol)) return
  const env = ipcRenderer.sendSync(IPC.env) as DesktopEnv | null
  if (!env) return
  const bridge: RookieDesktopBridge = Object.freeze({ env: Object.freeze(env) })
  contextBridge.exposeInMainWorld("rookieDesktop", bridge)
}

expose()
