import assert from "node:assert/strict";
import test from "node:test";

import { spawnSync } from "node:child_process";
import { mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { MAX_ACTIVE_BAKES, MAX_QUEUED_BAKES, browserExecutable } from "./platform";
import { BWRAP, CONTAINER, SIDECAR, verifiedLinuxIsolation } from "./isolation";
import { bakeComponent, ComponentBakeError, componentBakeEnabled, componentIsolation, sandboxProfile } from "./bake";
import { COMPONENT_DEPENDENCIES, type ComponentBakeRequest } from "./contract";

const request: ComponentBakeRequest = {
  producer: "remotion-project",
  program_digest: "a".repeat(64),
  dependencies: COMPONENT_DEPENDENCIES,
  code: "export default () => <AbsoluteFill />",
  parameters: {},
  resources: [],
  output: { width: 640, height: 360, fps: 15, duration_frames: 60, background: "#101010" },
};

test("untrusted bake fails closed before touching the runner by default", async () => {
  const previous = process.env.COMPONENT_BAKE_ENABLED;
  delete process.env.COMPONENT_BAKE_ENABLED;
  try {
    await assert.rejects(() => bakeComponent(request), ComponentBakeError);
  } finally {
    if (previous === undefined) delete process.env.COMPONENT_BAKE_ENABLED;
    else process.env.COMPONENT_BAKE_ENABLED = previous;
  }
});

test("browser lookup respects override, CPU architecture and installed Linux browser", () => {
  for (const [os, arch, target] of [
    ["darwin", "arm64", "mac-arm64"], ["darwin", "x64", "mac-x64"],
    ["linux", "arm64", "linux-arm64"], ["linux", "x64", "linux64"],
  ] as const) {
    const found = browserExecutable(os, arch, "", () => true);
    assert.ok(found?.endsWith(`/${target}/chrome-headless-shell-${target}/chrome-headless-shell`));
  }
  assert.equal(browserExecutable("linux", "x64", "", p => p === "/usr/bin/chromium"), "/usr/bin/chromium");
  assert.equal(browserExecutable("linux", "x64", "/override", () => false), undefined);
  assert.equal(browserExecutable("linux", "arm64", "/override", () => true), "/override");
});

test("Linux FIFO admits waiting bakes, rejects overflow and requires attested sidecar health", async (t) => {
  const original = { ...process.env };
  const descriptor = Object.getOwnPropertyDescriptor(process, "platform")!;
  const dir = await mkdtemp(path.join(tmpdir(), "bake-test-"));
  const socket = path.join(dir, "runner.sock");
  const seen: number[] = [];
  let held = true;
  const pending: Array<() => void> = [];
  let attested = false;
  const server = createServer(async (req, res) => {
    if (req.url === "/health") {
      res.end(JSON.stringify({ component_bake: { enabled: true, isolation: attested ? CONTAINER : "disabled" } }));
      return;
    }
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const index = JSON.parse(Buffer.concat(chunks).toString()).parameters.index;
    seen.push(index);
    if (held) await new Promise<void>(r => pending.push(r));
    res.end(JSON.stringify({ index }));
  });
  await new Promise<void>(resolve => server.listen(socket, resolve));
  t.after(async () => {
    for (const resume of pending) resume();
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
    Object.defineProperty(process, "platform", descriptor);
    for (const key of ["COMPONENT_BAKE_ENABLED", "COMPONENT_ISOLATION_MODE", "COMPONENT_SIDECAR_URL"]) {
      if (original[key] === undefined) delete process.env[key];
      else process.env[key] = original[key];
    }
    await rm(dir, { recursive: true, force: true });
  });
  Object.defineProperty(process, "platform", { value: "linux", configurable: true });
  process.env.COMPONENT_BAKE_ENABLED = "true";
  delete process.env.COMPONENT_ISOLATION_MODE;
  assert.equal(await componentBakeEnabled(), false);
  process.env.COMPONENT_ISOLATION_MODE = "sidecar-no-net";
  process.env.COMPONENT_SIDECAR_URL = `unix://${socket}`;
  assert.equal(await componentIsolation(), "disabled");
  attested = true;
  assert.equal(await componentIsolation(), SIDECAR);
  const count = MAX_ACTIVE_BAKES + MAX_QUEUED_BAKES;
  const results = Array.from({ length: count }, (_, index) => bakeComponent({ ...request, parameters: { index } }));
  await assert.rejects(bakeComponent(request), (e: ComponentBakeError) => e.sourceRepairable === false && /queue/.test(e.message));
  await waitFor(() => pending.length === MAX_ACTIVE_BAKES);
  // Hold the other slots: queued requests must advance in insertion order.
  pending.shift()!();
  for (let i = MAX_ACTIVE_BAKES; i < count; i++) {
    await waitFor(() => seen.length === i + 1 && pending.length === MAX_ACTIVE_BAKES);
    assert.equal(seen[i], i);
    pending.pop()!();
  }
  held = false;
  for (const resume of pending.splice(0)) resume();
  assert.deepEqual(await Promise.all(results), Array.from({ length: count }, (_, index) => ({ index })));
});

async function waitFor(condition: () => boolean) {
  const deadline = Date.now() + 5000;
  while (!condition()) {
    assert.ok(Date.now() < deadline, "timed out waiting for the sidecar");
    await new Promise(resolve => setTimeout(resolve, 5));
  }
}

test("Linux local modes require a successful probe of the selected backend", () => {
  const healthy = { container: () => true, bwrap: () => true };
  const denied = { container: () => false, bwrap: () => { throw new Error("unshare unavailable"); } };
  assert.equal(verifiedLinuxIsolation("container-no-net", healthy), CONTAINER);
  assert.equal(verifiedLinuxIsolation("bwrap", healthy), BWRAP);
  for (const mode of ["container-no-net", "bwrap", "", "unrecognized"]) {
    assert.equal(verifiedLinuxIsolation(mode, denied), "disabled");
  }
});

test("Seatbelt enforces the workdir boundary and denies outbound connections", {
  skip: process.platform !== "darwin",
}, async () => {
  const root = await mkdtemp(path.join(tmpdir(), "seatbelt-check-"));
  const work = await realpath(await mkdtemp(path.join(root, "work-")));
  try {
    await writeFile(path.join(work, "probe.txt"), "sentinel");
    const probe = (args: string[]) => spawnSync("/usr/bin/sandbox-exec", ["-p", sandboxProfile(work), ...args],
      { encoding: "utf8", timeout: 5000 });
    assert.equal(probe(["/usr/bin/touch", path.join(work, "allowed")]).status, 0);
    assert.notEqual(probe(["/usr/bin/touch", path.join(root, "outside")]).status, 0);
    const network = probe([process.execPath, "-e", `
      const socket = require("net").connect(80, "192.0.2.1");
      socket.on("error", err => process.exit(err.code === "EPERM" || err.code === "EACCES" ? 0 : 1));
      socket.on("connect", () => process.exit(2));
    `]);
    assert.equal(network.status, 0, network.stderr);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("the wall-clock deadline terminates a real isolated worker with an infrastructure diagnostic", {
  skip: process.platform !== "darwin" || !browserExecutable(),
}, async (t) => {
  const previous = process.env.COMPONENT_BAKE_ENABLED;
  process.env.COMPONENT_BAKE_ENABLED = "true";
  t.after(() => {
    if (previous === undefined) delete process.env.COMPONENT_BAKE_ENABLED;
    else process.env.COMPONENT_BAKE_ENABLED = previous;
  });
  const original = globalThis.setTimeout;
  t.mock.method(globalThis, "setTimeout", (fn: () => void, delay: number) => original(fn, delay === 240_000 ? 25 : delay));
  await assert.rejects(bakeComponent(request), (error: ComponentBakeError) =>
    error.sourceRepairable === false && /process budget/.test(error.message));
});
