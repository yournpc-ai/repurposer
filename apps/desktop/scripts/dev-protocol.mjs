// macOS routes a URL scheme only to apps that declare it in Info.plist (Electron docs:
// setAsDefaultProtocolClient). Packaged builds declare rookie:// at build time; for local
// development this adds the declaration to this checkout's Electron.app and re-registers it.
// Idempotent; affects only node_modules/electron/dist in this checkout.
import { execFileSync } from "node:child_process"
import { existsSync } from "node:fs"
import { createRequire } from "node:module"
import { dirname, join } from "node:path"

export function ensureDevProtocol(scheme = "rookie") {
  if (process.platform !== "darwin") return "skipped (not macOS)"
  const require = createRequire(import.meta.url)
  const electronDir = dirname(require.resolve("electron/package.json"))
  const app = join(electronDir, "dist", "Electron.app")
  const plist = join(app, "Contents", "Info.plist")
  if (!existsSync(plist)) return "skipped (Electron binary not installed)"

  const buddy = (cmd) => execFileSync("/usr/libexec/PlistBuddy", ["-c", cmd, plist], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] })
  // Brand the dev Electron.app bundle so macOS Dock tooltip and menu bar show "Rookie".
  for (const key of ["CFBundleName", "CFBundleDisplayName"]) {
    try {
      buddy(`Set :${key} Rookie`)
    } catch {
      buddy(`Add :${key} string Rookie`)
    }
  }
  let current = ""
  try {
    current = buddy("Print :CFBundleURLTypes")
  } catch {
    buddy("Add :CFBundleURLTypes array")
  }
  if (!current.includes(scheme)) {
    const index = (current.match(/Dict \{/g) ?? []).length
    buddy(`Add :CFBundleURLTypes:${index} dict`)
    buddy(`Add :CFBundleURLTypes:${index}:CFBundleURLName string com.rookie.desktop.dev`)
    buddy(`Add :CFBundleURLTypes:${index}:CFBundleURLSchemes array`)
    buddy(`Add :CFBundleURLTypes:${index}:CFBundleURLSchemes:0 string ${scheme}`)
  }
  const lsregister = "/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister"
  execFileSync(lsregister, ["-f", app])
  return current.includes(scheme) ? "already declared" : "declared"
}

if (import.meta.url === `file://${process.argv[1]}`) console.log(`rookie:// dev protocol: ${ensureDevProtocol()}`)
