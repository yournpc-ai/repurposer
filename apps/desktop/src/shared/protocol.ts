// Contract between apps/web (renderer) and apps/desktop (main) over window.rookieDesktop.
// apps/web may mirror these types with `import type`; there is no runtime coupling.

export const IPC = {
  env: "rookie:env",
} as const

export interface DesktopEnv {
  isDesktop: true
  appVersion: string
  platform: "darwin" | "win32" | "linux"
}

export interface RookieDesktopBridge {
  readonly env: DesktopEnv
}
