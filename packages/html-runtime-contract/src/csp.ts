import { runtimeModeSchema, type RuntimeMode } from "./schema";

export function buildRuntimeCsp(mode: RuntimeMode, allowedMediaOrigins: readonly string[] = []): string {
  runtimeModeSchema.parse(mode);
  if (mode === "export_offline" && allowedMediaOrigins.length) throw new Error("Offline export has no media origins");
  const origins = allowedMediaOrigins.map(input => {
    const url = new URL(input);
    if (url.protocol !== "https:" || url.origin !== input || /[\s*;]/.test(input))
      throw new Error("Expected a canonical HTTPS media origin");
    return url.origin;
  });
  const media = ["'self'", "data:", "blob:", ...new Set(origins.sort())].join(" ");
  const scripts = mode === "preview_live" ? "'self' 'unsafe-inline'" : "'unsafe-inline'";
  return [
    "default-src 'none'", "base-uri 'none'", "object-src 'none'", "form-action 'none'",
    "connect-src 'none'", "frame-src 'none'", "worker-src 'none'", "font-src 'self' data:",
    "script-src " + scripts, "style-src 'unsafe-inline'", "img-src " + media, "media-src " + media,
  ].join("; ");
}
