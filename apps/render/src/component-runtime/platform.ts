import { accessSync, constants, statSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const renderRoot = fileURLToPath(new URL("../..", import.meta.url));

export function executable(file: string): boolean {
  try {
    accessSync(file, constants.X_OK);
    return statSync(file).isFile();
  } catch { return false; }
}

export function browserExecutable(platform = os.platform(), arch = os.arch(),
  override = process.env.COMPONENT_BROWSER_EXECUTABLE, available = executable): string | undefined {
  if (override) return path.isAbsolute(override) && available(override) ? override : undefined;
  if (!["linux", "darwin"].includes(platform) || !["arm64", "x64"].includes(arch)) return undefined;
  const target = platform === "darwin" ? `mac-${arch}` : arch === "arm64" ? "linux-arm64" : "linux64";
  const directory = path.join(renderRoot, "node_modules/.remotion/chrome-headless-shell", target,
    `chrome-headless-shell-${target}`);
  const paths = [path.join(directory, "chrome-headless-shell")];
  if (platform === "linux") paths.push(path.join(directory, "headless_shell"), "/usr/bin/chromium", "/usr/bin/chromium-browser");
  return paths.find(available);
}

const configured = Number(process.env.COMPONENT_MAX_ACTIVE_BAKES);
export const MAX_ACTIVE_BAKES = Number.isInteger(configured) && configured > 0 ? Math.min(configured, 4) : 2;
export const MAX_QUEUED_BAKES = 8;
