import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

test("dev render imports only the configured preview origin and honors explicit restrictions", t => {
  const root = mkdtempSync(join(tmpdir(), "preview-env-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const dir = join(root, "apps/render/scripts");
  mkdirSync(dir, { recursive: true });
  const preload = join(dir, "preview-env.mjs");
  copyFileSync(new URL("../scripts/preview-env.mjs", import.meta.url), preload);
  const load = (env: Record<string, string> = {}) => JSON.parse(execFileSync(process.execPath, [
    "--import", preload, "-e",
    "console.log(JSON.stringify([process.env.ROOKIE_PREVIEW_MEDIA_ORIGINS,process.env.PRIVATE_KEY]))",
  ], { env, encoding: "utf8" }));
  assert.deepEqual(load(), [null, null]);
  const storage = "S3_PUBLIC_URL=https://media.example.org/library/\nPRIVATE_KEY=private\n";
  writeFileSync(join(root, ".env"), storage);
  assert.deepEqual(load(), ["https://media.example.org", null]);
  assert.deepEqual(load({ S3_PUBLIC_URL: "https://override.example.org" }), ["https://override.example.org", null]);
  assert.deepEqual(load({ ROOKIE_PREVIEW_MEDIA_ORIGINS: "" }), ["", null]);
  writeFileSync(join(root, ".env"), storage + "ROOKIE_PREVIEW_MEDIA_ORIGINS=https://preview.example.org\n");
  assert.deepEqual(load(), ["https://preview.example.org", null]);
});
