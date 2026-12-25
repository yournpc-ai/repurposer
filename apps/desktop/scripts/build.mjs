// Bundles main and preload into single CommonJS files.
// The sandboxed preload cannot require local modules, so it must be one file.
import { build } from "esbuild"
import { copyFile, mkdir } from "node:fs/promises"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"

import { ensureDevProtocol } from "./dev-protocol.mjs"

const root = join(dirname(fileURLToPath(import.meta.url)), "..")
const out = join(root, "dist")

const common = {
  bundle: true,
  platform: "node",
  format: "cjs",
  target: "node22",
  external: ["electron"],
  sourcemap: true,
  logLevel: "info",
}

await mkdir(out, { recursive: true })
await Promise.all([
  build({ ...common, entryPoints: [join(root, "src/main/index.ts")], outfile: join(out, "main.cjs") }),
  build({ ...common, entryPoints: [join(root, "src/preload/index.ts")], outfile: join(out, "preload.cjs") }),
  build({
    ...common,
    entryPoints: [join(root, "src/preload/recorderOverlay.ts")],
    outfile: join(out, "recorderOverlayPreload.cjs"),
  }),
])
await copyFile(join(root, "src/main/offline.html"), join(out, "offline.html"))
await copyFile(join(root, "src/main/recorder/overlay.html"), join(out, "recorderOverlay.html"))
await copyFile(join(root, "src/main/assets/trayTemplate.png"), join(out, "trayTemplate.png"))
await copyFile(join(root, "src/main/assets/trayTemplate@2x.png"), join(out, "trayTemplate@2x.png"))
await copyFile(join(root, "../web/public/icon-32.png"), join(out, "tray.png"))
await copyFile(join(root, "../web/public/icon-512.png"), join(out, "icon.png"))

try {
  console.log(`rookie:// dev protocol: ${ensureDevProtocol()}`)
} catch (err) {
  console.warn(`rookie:// dev protocol not registered: ${err instanceof Error ? err.message : err}`)
}
