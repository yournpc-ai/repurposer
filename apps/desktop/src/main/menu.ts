import { Menu, type MenuItemConstructorOptions } from "electron"

import type { DesktopAppAction } from "../shared/protocol"

export interface AppMenuHandlers {
  isMac: boolean
  isDev: boolean
  onAction: (action: DesktopAppAction) => void
  onStartRecording?: () => void
  onCloseWindow: () => void
  onQuit: () => void
}

export function installAppMenu(handlers: AppMenuHandlers): void {
  const { isMac, isDev, onAction, onStartRecording, onCloseWindow, onQuit } = handlers
  const template: MenuItemConstructorOptions[] = [
    ...(isMac
      ? [
          {
            label: "Rookie",
            submenu: [
              { role: "about" as const },
              { type: "separator" as const },
              { label: "Settings…", accelerator: "CmdOrCtrl+,", click: () => onAction("open-settings") },
              { type: "separator" as const },
              { role: "services" as const },
              { type: "separator" as const },
              { role: "hide" as const },
              { role: "hideOthers" as const },
              { role: "unhide" as const },
              { type: "separator" as const },
              { label: "Quit Rookie", accelerator: "CmdOrCtrl+Q", click: onQuit },
            ],
          },
        ]
      : []),
    {
      label: "File",
      submenu: [
        { label: "New Project", accelerator: "CmdOrCtrl+N", click: () => onAction("new-project") },
        ...(isMac && onStartRecording
          ? [
              {
                label: "开始录制屏幕…",
                accelerator: "Shift+CmdOrCtrl+6",
                click: onStartRecording,
              },
            ]
          : []),
        ...(isMac
          ? []
          : [
              { label: "Settings…", accelerator: "CmdOrCtrl+,", click: () => onAction("open-settings") },
            ]),
        { type: "separator" },
        { label: "Close Window", accelerator: "CmdOrCtrl+W", click: onCloseWindow },
        ...(isMac ? [] : [{ label: "Quit Rookie", accelerator: "CmdOrCtrl+Q", click: onQuit }]),
      ],
    },
    {
      label: "Edit",
      submenu: [
        { role: "undo" },
        { role: "redo" },
        { type: "separator" },
        { role: "cut" },
        { role: "copy" },
        { role: "paste" },
        ...(isMac ? [{ role: "pasteAndMatchStyle" as const }] : []),
        { role: "selectAll" },
      ],
    },
    {
      label: "View",
      submenu: [
        { label: "Toggle Sidebar", accelerator: "CmdOrCtrl+B", click: () => onAction("toggle-sidebar") },
        { label: "Search…", accelerator: "CmdOrCtrl+K", click: () => onAction("open-search") },
        { label: "Back", accelerator: isMac ? "Cmd+[" : "Alt+Left", click: () => onAction("go-back") },
        { label: "Forward", accelerator: isMac ? "Cmd+]" : "Alt+Right", click: () => onAction("go-forward") },
        { type: "separator" },
        { role: "reload" },
        { role: "forceReload" },
        ...(isDev || process.env.ROOKIE_DESKTOP_DEVTOOLS === "1" ? [{ role: "toggleDevTools" as const }] : []),
        { type: "separator" },
        { role: "resetZoom" },
        { role: "zoomIn" },
        { role: "zoomOut" },
        { type: "separator" },
        { role: "togglefullscreen" },
      ],
    },
    {
      label: "Window",
      submenu: [
        { role: "minimize" },
        { role: "zoom" },
        ...(isMac ? [{ type: "separator" as const }, { role: "front" as const }] : []),
      ],
    },
  ]

  Menu.setApplicationMenu(Menu.buildFromTemplate(template))
}
