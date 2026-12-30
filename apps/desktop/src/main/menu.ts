import { Menu, type MenuItemConstructorOptions } from "electron"

import type { DesktopAppAction } from "../shared/protocol"
import { getDesktopStrings, type DesktopLocale } from "./i18n"

export interface AppMenuHandlers {
  isMac: boolean
  isDev: boolean
  locale: DesktopLocale
  onAction: (action: DesktopAppAction) => void
  onStartRecording?: () => void
  onCaptureRoundedShot?: () => void
  onCloseWindow: () => void
  onQuit: () => void
}

export function installAppMenu(handlers: AppMenuHandlers): void {
  const { isMac, isDev, locale, onAction, onStartRecording, onCaptureRoundedShot, onCloseWindow, onQuit } = handlers
  const s = getDesktopStrings(locale).menu
  const template: MenuItemConstructorOptions[] = [
    ...(isMac
      ? [
          {
            label: "Rookie",
            submenu: [
              { role: "about" as const },
              { type: "separator" as const },
              { label: s.settings, accelerator: "CmdOrCtrl+,", click: () => onAction("open-settings") },
              { type: "separator" as const },
              { role: "services" as const },
              { type: "separator" as const },
              { role: "hide" as const },
              { role: "hideOthers" as const },
              { role: "unhide" as const },
              { type: "separator" as const },
              { label: s.quit, accelerator: "CmdOrCtrl+Q", click: onQuit },
            ],
          },
        ]
      : []),
    {
      label: s.file,
      submenu: [
        { label: s.newProject, accelerator: "CmdOrCtrl+N", click: () => onAction("new-project") },
        ...(isMac && onStartRecording
          ? [
              {
                label: s.startRecording,
                accelerator: "Shift+CmdOrCtrl+6",
                click: onStartRecording,
              },
            ]
          : []),
        ...(isMac && onCaptureRoundedShot
          ? [
              {
                label: s.captureRoundedShot,
                accelerator: "Shift+CmdOrCtrl+7",
                click: onCaptureRoundedShot,
              },
            ]
          : []),
        ...(isMac
          ? []
          : [
              { label: s.settings, accelerator: "CmdOrCtrl+,", click: () => onAction("open-settings") },
            ]),
        { type: "separator" },
        { label: s.closeWindow, accelerator: "CmdOrCtrl+W", click: onCloseWindow },
        ...(isMac ? [] : [{ label: s.quit, accelerator: "CmdOrCtrl+Q", click: onQuit }]),
      ],
    },
    {
      label: s.edit,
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
      label: s.view,
      submenu: [
        { label: s.toggleSidebar, accelerator: "CmdOrCtrl+B", click: () => onAction("toggle-sidebar") },
        { label: s.search, accelerator: "CmdOrCtrl+K", click: () => onAction("open-search") },
        { label: s.back, accelerator: isMac ? "Cmd+[" : "Alt+Left", click: () => onAction("go-back") },
        { label: s.forward, accelerator: isMac ? "Cmd+]" : "Alt+Right", click: () => onAction("go-forward") },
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
      label: s.window,
      submenu: [
        { role: "minimize" },
        { role: "zoom" },
        ...(isMac ? [{ type: "separator" as const }, { role: "front" as const }] : []),
      ],
    },
  ]

  Menu.setApplicationMenu(Menu.buildFromTemplate(template))
}
