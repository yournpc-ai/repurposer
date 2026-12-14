import { readFileSync } from "node:fs";
import { parseEnv } from "node:util";

// pnpm dev runs outside Compose. Use the same public media origin as the
// API without loading storage credentials or other server secrets into env.
if (process.env.ROOKIE_PREVIEW_MEDIA_ORIGINS === undefined) {
  let local = {};
  try {
    local = parseEnv(readFileSync(new URL("../../../.env", import.meta.url), "utf8"));
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }
  const configured = local.ROOKIE_PREVIEW_MEDIA_ORIGINS;
  const media = process.env.S3_PUBLIC_URL ?? local.S3_PUBLIC_URL;
  if (configured !== undefined) {
    process.env.ROOKIE_PREVIEW_MEDIA_ORIGINS = configured;
  } else if (media) {
    const url = new URL(media);
    if (!["http:", "https:"].includes(url.protocol) || url.username || url.password) {
      throw new Error("S3_PUBLIC_URL must be a public HTTP(S) media URL");
    }
    process.env.ROOKIE_PREVIEW_MEDIA_ORIGINS = url.origin;
  }
}
