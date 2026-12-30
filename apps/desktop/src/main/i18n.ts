// Unified bilingual copy for Rookie Desktop's native chrome (macOS menu bar,
// Tray menu, screen recorder overlay, dialogs, and OS notifications).
// Strictly follows the user's active Rookie language setting (`repurposer-lang`).

export type DesktopLocale = "zh" | "en"

export function normalizeDesktopLocale(value: unknown): DesktopLocale | null {
  if (typeof value !== "string") return null
  const low = value.trim().toLowerCase()
  if (low === "zh" || low.startsWith("zh-") || low.startsWith("zh_")) return "zh"
  if (low === "en" || low.startsWith("en-") || low.startsWith("en_")) return "en"
  return null
}

export interface DesktopStrings {
  menu: {
    settings: string
    quit: string
    file: string
    newProject: string
    startRecording: string
    captureRoundedShot: string
    closeWindow: string
    edit: string
    view: string
    toggleSidebar: string
    search: string
    back: string
    forward: string
    window: string
  }
  tray: {
    startRecording: string
    recordRookieWindow: string
    captureRoundedWindow: string
    captureRoundedFullscreen: string
    stopRecording: (clock: string) => string
    cancelRecording: string
    savingTitle: string
    savingMenuItem: string
    showLastInFinder: (filename: string) => string
    openRecordingsFolder: string
    openLocalAssets: string
    runningPrefix: (summary: string) => string
    openRookie: string
    openAutomationsAndLeads: string
    quitRookie: string
    tooltipRecording: (clock: string) => string
    tooltipRunning: (name: string) => string
  }
  recorder: {
    macOnlyError: string
    spawnError: string
    noVideoFileError: string
    emptyCaptureError: string
    corruptFileError: (detail: string) => string
    saveFailedError: string
    savedTitle: (clock: string) => string
    savedBody: (filename: string) => string
    screenshotSavedTitle: string
    screenshotSavedBody: (filename: string) => string
    micPermissionTitle: string
    micPermissionMessage: string
    micPermissionDetail: string
    openSystemSettings: string
    videoOnlyFallback: string
    cancel: string
  }
  overlay: {
    fullscreenBadge: string
    fullscreenBadgeWithDims: (w: number, h: number) => string
    selectionAria: string
    countdownCancel: string
    countdownSection: string
    countdownNone: string
    countdownSec: (sec: number) => string
    aspectSection: string
    aspect16x9: string
    aspect9x16: string
    audioSection: string
    includeMic: string
    showClicks: string
    revealAfterStop: string
    openFolder: string
    tipCancel: string
    tipFullscreen: string
    tipRegion: string
    tipSnapRookie: string
    optionsLabel: string
    recordButton: string
    timerChip: (sec: number) => string
    hintStrip: string
  }
}

const ZH_STRINGS: DesktopStrings = {
  menu: {
    settings: "设置…",
    quit: "退出 Rookie",
    file: "文件",
    newProject: "新建项目",
    startRecording: "截屏 / 录屏…",
    captureRoundedShot: "截 Rookie 圆角全图",
    closeWindow: "关闭窗口",
    edit: "编辑",
    view: "视图",
    toggleSidebar: "切换侧边栏",
    search: "搜索…",
    back: "后退",
    forward: "前进",
    window: "窗口",
  },
  tray: {
    startRecording: "● 截屏 / 录制屏幕…",
    recordRookieWindow: "框选 Rookie 窗口…",
    captureRoundedWindow: "截 Rookie 圆角全图",
    captureRoundedFullscreen: "截 Mac 圆角全屏",
    stopRecording: (clock) => `■ 停止录制 (${clock})`,
    cancelRecording: "取消录制（不保存）",
    savingTitle: " 保存录屏…",
    savingMenuItem: "正在保存录屏 MP4…",
    showLastInFinder: (filename) => `在访达中显示：${filename}`,
    openRecordingsFolder: "打开录屏文件夹",
    openLocalAssets: "查看本机资产库",
    runningPrefix: (summary) => `运行中：${summary}`,
    openRookie: "打开 Rookie",
    openAutomationsAndLeads: "打开自动化与线索",
    quitRookie: "退出 Rookie",
    tooltipRecording: (clock) => `Rookie — 正在录制 ${clock}`,
    tooltipRunning: (name) => `Rookie — 运行中：${name}`,
  },
  recorder: {
    macOnlyError: "当前内置录屏仅支持 macOS",
    spawnError: "无法启动 macOS 录屏进程",
    noVideoFileError: "录屏未生成视频文件（请确认已在系统设置中授予录屏权限）",
    emptyCaptureError: "录屏已结束，但未捕获到画面",
    corruptFileError: (detail) => `录屏文件已损坏或录制时间过短，未能保存：${detail}`,
    saveFailedError: "保存录屏文件失败",
    savedTitle: (clock) => `录屏已存入本机资产库 · ${clock}`,
    savedBody: (filename) => `${filename}（点击进入资产库查看与使用）`,
    screenshotSavedTitle: "圆角截图已复制并存入本机资产库",
    screenshotSavedBody: (filename) => `${filename}（可直接 ⌘V 粘贴，或点击进资产库使用）`,
    micPermissionTitle: "需要「麦克风」权限",
    micPermissionMessage: "请在 macOS 系统设置中允许使用麦克风",
    micPermissionDetail: "前往：系统设置 → 隐私与安全性 → 麦克风，打开开关后重新开始录制。",
    openSystemSettings: "打开系统设置",
    videoOnlyFallback: "仅录画面（不录麦）",
    cancel: "取消",
  },
  overlay: {
    fullscreenBadge: "录制整个屏幕",
    fullscreenBadgeWithDims: (w, h) => `录制整个屏幕 · ${w} × ${h}`,
    selectionAria: "录屏区域",
    countdownCancel: "按 Esc 取消",
    countdownSection: "倒计时",
    countdownNone: "无（立即开始）",
    countdownSec: (sec) => `${sec} 秒`,
    aspectSection: "快捷比例",
    aspect16x9: "16:9 横屏（YouTube / 演示）",
    aspect9x16: "9:16 竖屏（Reels / 小红书）",
    audioSection: "声音与交互",
    includeMic: "录制默认麦克风",
    showClicks: "显示鼠标点击高亮",
    revealAfterStop: "录完后在访达中显示",
    openFolder: "打开保存文件夹",
    tipCancel: "取消 (Esc)",
    tipFullscreen: "录制整个屏幕",
    tipRegion: "录制选定区域",
    tipSnapRookie: "框选 Rookie 窗口",
    optionsLabel: "选项",
    recordButton: "录制",
    timerChip: (sec) => `${sec}秒`,
    hintStrip: "拖拽边框调整范围 · 回车开始录制 · 顶部菜单栏或 ⇧⌘6 随时停止",
  },
}

const EN_STRINGS: DesktopStrings = {
  menu: {
    settings: "Settings…",
    quit: "Quit Rookie",
    file: "File",
    newProject: "New Project",
    startRecording: "Capture / Record Screen…",
    captureRoundedShot: "Rounded Rookie Screenshot",
    closeWindow: "Close Window",
    edit: "Edit",
    view: "View",
    toggleSidebar: "Toggle Sidebar",
    search: "Search…",
    back: "Back",
    forward: "Forward",
    window: "Window",
  },
  tray: {
    startRecording: "● Capture / Record Screen…",
    recordRookieWindow: "Capture Rookie Window…",
    captureRoundedWindow: "Rounded Rookie Screenshot",
    captureRoundedFullscreen: "Rounded Mac Fullscreen Shot",
    stopRecording: (clock) => `■ Stop Recording (${clock})`,
    cancelRecording: "Cancel Recording (Discard)",
    savingTitle: " Saving…",
    savingMenuItem: "Saving MP4 Recording…",
    showLastInFinder: (filename) => `Reveal in Finder: ${filename}`,
    openRecordingsFolder: "Open Recordings Folder",
    openLocalAssets: "Open Local Asset Library",
    runningPrefix: (summary) => `Running: ${summary}`,
    openRookie: "Open Rookie",
    openAutomationsAndLeads: "Open Automations && Leads",
    quitRookie: "Quit Rookie",
    tooltipRecording: (clock) => `Rookie — Recording ${clock}`,
    tooltipRunning: (name) => `Rookie — Running ${name}`,
  },
  recorder: {
    macOnlyError: "Built-in screen recording is currently supported on macOS only",
    spawnError: "Could not start macOS screen capture process",
    noVideoFileError: "No recording file was created (check macOS Screen Recording permission)",
    emptyCaptureError: "Recording ended without capturing any frames",
    corruptFileError: (detail) => `Recording file was incomplete or too short to save: ${detail}`,
    saveFailedError: "Failed to save recording",
    savedTitle: (clock) => `Recording saved to Local Assets · ${clock}`,
    savedBody: (filename) => `${filename} (click to open in Asset Library)`,
    screenshotSavedTitle: "Rounded screenshot copied & saved",
    screenshotSavedBody: (filename) => `${filename} (ready for ⌘V paste or Asset Library)`,
    micPermissionTitle: "Microphone Permission Required",
    micPermissionMessage: "Allow microphone access in macOS System Settings",
    micPermissionDetail: "Go to System Settings → Privacy & Security → Microphone and enable access.",
    openSystemSettings: "Open System Settings",
    videoOnlyFallback: "Record Video Only",
    cancel: "Cancel",
  },
  overlay: {
    fullscreenBadge: "Record Entire Screen",
    fullscreenBadgeWithDims: (w, h) => `Record Entire Screen · ${w} × ${h}`,
    selectionAria: "Recording area",
    countdownCancel: "Press Esc to cancel",
    countdownSection: "Countdown",
    countdownNone: "None (Start immediately)",
    countdownSec: (sec) => `${sec}s`,
    aspectSection: "Aspect Presets",
    aspect16x9: "16:9 Landscape (YouTube / Demo)",
    aspect9x16: "9:16 Portrait (Reels / Shorts)",
    audioSection: "Audio & Pointer",
    includeMic: "Record default microphone",
    showClicks: "Highlight mouse clicks",
    revealAfterStop: "Reveal in Finder after stop",
    openFolder: "Open recordings folder",
    tipCancel: "Cancel (Esc)",
    tipFullscreen: "Record entire screen",
    tipRegion: "Record selected region",
    tipSnapRookie: "Snap to Rookie window",
    optionsLabel: "Options",
    recordButton: "Record",
    timerChip: (sec) => `${sec}s`,
    hintStrip: "Drag edges to resize · Press Enter to record · Stop from menu bar or ⇧⌘6",
  },
}

export function getDesktopStrings(locale: DesktopLocale): DesktopStrings {
  return locale === "zh" ? ZH_STRINGS : EN_STRINGS
}
