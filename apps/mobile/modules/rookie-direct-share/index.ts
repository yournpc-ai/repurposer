import { requireOptionalNativeModule } from "expo-modules-core"
import { Platform } from "react-native"

export interface DirectShareResult {
  launched: boolean
  mode?: "direct_package"
  reason?: string
}

export interface FloatingPrompterResult {
  shown: boolean
  reason?: string
}

export interface SharedTextPayload {
  text: string
  subject: string
}

interface RookieDirectShareNativeModule {
  isPackageInstalled(packageName: string): boolean
  shareVideoToPackage(
    fileUri: string,
    packageName: string,
    title: string | null,
    text: string | null,
  ): Promise<DirectShareResult>
  canDrawOverlays(): boolean
  requestOverlayPermission(): boolean
  isFloatingTeleprompterActive(): boolean
  showFloatingTeleprompter(
    title: string,
    script: string,
    fontSizeSp: number,
    speedPxPerSec: number,
    opacity: number,
    landscape: boolean,
  ): Promise<FloatingPrompterResult>
  hideFloatingTeleprompter(): Promise<boolean>
  consumeSharedText(): SharedTextPayload | null
  addListener?: (eventName: string, listener: (...args: unknown[]) => void) => { remove(): void }
}

const nativeMod =
  Platform.OS === "android"
    ? requireOptionalNativeModule<RookieDirectShareNativeModule>("RookieDirectShare")
    : null

/** True when running inside a standalone/dev Android build that compiled our local native module. */
export function hasNativeDirectShare(): boolean {
  return Boolean(nativeMod)
}

export function isAndroidPackageInstalled(packageName: string): boolean {
  if (!nativeMod) return false
  try {
    return Boolean(nativeMod.isPackageInstalled(packageName))
  } catch {
    return false
  }
}

export async function shareVideoDirectlyToPackage(input: {
  fileUri: string
  packageName: string
  title?: string
  text?: string
}): Promise<DirectShareResult> {
  if (!nativeMod) {
    return { launched: false, reason: "expo_go_fallback" }
  }
  try {
    return await nativeMod.shareVideoToPackage(
      input.fileUri,
      input.packageName,
      input.title ?? null,
      input.text ?? null,
    )
  } catch (err) {
    return {
      launched: false,
      reason: err instanceof Error ? err.message : "native_error",
    }
  }
}

export function canDrawOverlayTeleprompter(): boolean {
  if (!nativeMod) return false
  try {
    return Boolean(nativeMod.canDrawOverlays())
  } catch {
    return false
  }
}

export function openOverlayPermissionSettings(): boolean {
  if (!nativeMod) return false
  try {
    return Boolean(nativeMod.requestOverlayPermission())
  } catch {
    return false
  }
}

export function isFloatingTeleprompterRunning(): boolean {
  if (!nativeMod) return false
  try {
    return Boolean(nativeMod.isFloatingTeleprompterActive())
  } catch {
    return false
  }
}

export async function launchFloatingTeleprompter(input: {
  title: string
  script: string
  fontSizeSp: number
  speedPxPerSec: number
  opacity: number
  landscape: boolean
}): Promise<FloatingPrompterResult> {
  if (!nativeMod) {
    return { shown: false, reason: "requires_apk" }
  }
  try {
    return await nativeMod.showFloatingTeleprompter(
      input.title,
      input.script,
      input.fontSizeSp,
      input.speedPxPerSec,
      input.opacity,
      input.landscape,
    )
  } catch (err) {
    return { shown: false, reason: err instanceof Error ? err.message : "overlay_error" }
  }
}

export async function closeFloatingTeleprompter(): Promise<boolean> {
  if (!nativeMod) return false
  try {
    return await nativeMod.hideFloatingTeleprompter()
  } catch {
    return false
  }
}

export function consumeIncomingSharedText(): SharedTextPayload | null {
  if (!nativeMod) return null
  try {
    return nativeMod.consumeSharedText()
  } catch {
    return null
  }
}

export function subscribeIncomingSharedText(listener: () => void): () => void {
  if (!nativeMod || typeof nativeMod.addListener !== "function") {
    return () => {}
  }
  try {
    const sub = nativeMod.addListener("onSharedText", () => listener())
    return () => {
      try {
        sub.remove()
      } catch {
        // ignore cleanup errors
      }
    }
  } catch {
    return () => {}
  }
}
