import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { CLIENT_CONTRACT_VERSION } from "@omp-studio/client-contract";
import { resolveDesktopHostMode } from "../src/web/host-mode.js";
import { createStartupProgress } from "../src/startup-progress.js";
import type { WebStatus } from "../src/web/shared.js";

test("desktop host mode follows explicit overrides, LAN listeners and remembered devices", async t => {
  const stateDirectory = await mkdtemp(join(tmpdir(), "omp-web-mode-"));
  t.after(() => rm(stateDirectory, { recursive: true, force: true }));
  const web = join(stateDirectory, "web");
  const mode = (override?: string) => resolveDesktopHostMode({ stateDirectory, env: { OMP_STUDIO_HOST_MODE: override } });
  assert.equal(await mode(), "in-process");
  assert.equal(await mode("standalone"), "standalone");
  await mkdir(web);
  await writeFile(join(web, "listener.json"), JSON.stringify({ ip: "192.168.1.8" }));
  assert.equal(await mode(), "standalone");
  assert.equal(await mode("in-process"), "in-process");
  await writeFile(join(web, "listener.json"), JSON.stringify({ ip: "  " }));
  assert.equal(await mode(), "in-process");
  for (const name of ["local-devices.json", "lan-devices.json"]) {
    await writeFile(join(web, name), JSON.stringify([{ name: "Tablet" }]));
    assert.equal(await mode("unknown"), "standalone");
    await writeFile(join(web, name), "[]");
    assert.equal(await mode(), "in-process");
  }
  await writeFile(join(web, "listener.json"), "{");
  await writeFile(join(web, "lan-devices.json"), "{}");
  assert.equal(await mode(), "in-process");
});

test("desktop shares the live Host and shuts down only the Host it owns", async t => {
  const profile = await mkdtemp(join(tmpdir(), "omp-web-desktop-"));
  t.after(() => rm(profile, { recursive: true, force: true }));
  Object.assign(process.env, {
    APPDATA: profile, LOCALAPPDATA: profile, HOME: profile, USERPROFILE: profile,
    XDG_CONFIG_HOME: profile, OMP_AGENT_DIR: join(profile, "agent"), OMP_STUDIO_HOST_MODE: "in-process",
  });
  const { createSharedDesktopHostFactory, SharedHostConnection } = await import("../src/web/client.js");
  const { desktopConversationViews } = await import("../src/desktop-performance.js");
  const { desktopPaths } = await import("../src/platform/desktop-paths.js");
  const { connectLocalChannel } = await import("../src/web/local-channel.js");
  const { activeArtifactLibrary } = await import("../src/artifact-library.js");
  const state = desktopPaths().stateRoot;
  const endpoint = join(state, "web", "host-endpoint.json");
  await writeFile(join(profile, "web.html"), "<!doctype html><title>Studio</title>");
  const entry = fileURLToPath(new URL("../src/web/main.js", import.meta.url));
  const launch = { executable: process.execPath, entry, rendererDirectory: profile, port: 0 };

  for (const independent of [false, true]) {
    await t.test(`the ${independent ? "independent" : "embedded"} Host serves the workbench before the Runtime trial ends`, async t => {
      const { HostBackend } = await import("@omp-studio/studio-host");
      const { startSharedHost } = await import("../src/web/daemon.js");
      let release!: () => void;
      const gate = new Promise<void>(resolve => { release = resolve; });
      t.mock.method(HostBackend.prototype, "resolve", async () => {
        await gate;
        throw new Error("Runtime unavailable");
      });
      const timeout = setTimeout(release, 10_000);
      const host = independent ? await startSharedHost({
        ...launch, bundleVersion: createHash("sha256").update(await readFile(entry)).digest("hex"),
      }) : undefined;
      const startupProgress = createStartupProgress(() => {});
      const factory = createSharedDesktopHostFactory(launch, { startupProgress });
      const desktop = await factory.create();
      try {
        const view = desktop.transport;
        let trialFinished = false;
        const trial = desktop.whenRuntimeReady!().then(() => { trialFinished = true; });
        assert.equal((await view.bootstrap()).runtime.status, "connecting");
        assert.ok((await view.query({ queryName: "projects.list", input: {} })).ok);
        assert.equal(trialFinished, false);
        assert.equal(startupProgress.current().stage, "resolve");
        assert.ok(startupProgress.current().history.includes("check"));
        release();
        await trial;
        assert.equal(startupProgress.current().stage, "failed");
        assert.equal((await view.bootstrap()).runtime.status, "unavailable");
      } finally {
        clearTimeout(timeout);
        release();
        await desktop.shutdown();
        await host?.close();
      }
    });
  }

  await t.test("embedded Host serves bootstrap, artifacts, view reports and local HTTP, then releases the profile", async () => {
    const factory = createSharedDesktopHostFactory(launch);
    const desktop = await factory.create();
    const client = await factory.connection();
    const { origin } = await client.call<WebStatus>("status");
    let visible: ReadonlySet<string> | undefined;
    const unregister = desktopConversationViews.registerController({ epoch: () => 7, setVisibleSessions: ids => { visible = ids; } });
    try {
      assert.equal((await desktop.transport.bootstrap()).contractVersion, CLIENT_CONTRACT_VERSION);
      const storage = await activeArtifactLibrary().state();
      assert.equal(storage.writable, true);
      assert.deepEqual(await client.call("artifacts.state"), storage);
      const observer = new SharedHostConnection(await connectLocalChannel(state));
      try {
        await observer.initialize();
        assert.equal(await client.call("view.report", { runtimeEpoch: 7, visibleSessionIds: ["visible"] }), true);
        assert.deepEqual(visible, new Set(["visible"]));
      } finally { await observer.close(); }
      const response = await fetch(origin);
      assert.equal(response.status, 200);
      assert.match(await response.text(), /Studio/u);
    } finally {
      unregister();
      await desktop.shutdown();
    }
    await assert.rejects(readFile(endpoint), { code: "ENOENT" });
    await assert.rejects(fetch(origin));
  });

  await t.test("desktop reconnects after an embedded Host reports a close error", async t => {
    const factory = createSharedDesktopHostFactory(launch);
    const first = await factory.connection();
    const close = first.close.bind(first);
    t.mock.method(first, "close", async () => {
      await close();
      throw new Error("Host cleanup failed");
    });
    first.peer.close();
    const next = await factory.connection();
    try {
      assert.ok((await next.call<WebStatus>("status")).origin);
    } finally { await next.close(); }
  });

  await t.test("a running standalone Host takes precedence and survives desktop exit", async t => {
    const child = spawn(process.execPath, [entry, "serve", "--renderer", profile, "--port", "0"], { stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
    const exited = new Promise<number | null>(resolve => child.once("close", resolve));
    const lines = createInterface({ input: child.stdout });
    let stderr = "";
    child.stderr.setEncoding("utf8").on("data", text => { stderr += text; });
    try {
      const { value } = await lines[Symbol.asyncIterator]().next();
      assert.ok(value, stderr || "Host exited before publishing its address");
      const { origin } = JSON.parse(value) as WebStatus;
      const startupProgress = createStartupProgress(() => {});
      const factory = createSharedDesktopHostFactory(launch, { startupProgress });
      const desktop = await factory.create();
      try {
        await desktop.whenRuntimeReady!();
        assert.equal(startupProgress.current().stage, "failed", "no Runtime is installed in this standalone profile");
        assert.equal((await (await factory.connection()).call<WebStatus>("status")).origin, origin);
        assert.equal((await activeArtifactLibrary().state()).writable, true);
      } finally { await desktop.shutdown(); }
      assert.equal((await fetch(origin)).status, 200);
      await t.test("update shutdown completes when the peer closes before the shutdown call returns", { timeout: 5_000 }, async t => {
        const client = await factory.connection();
        const closed = new Promise<void>(resolve => client.peer.onClose(() => resolve()));
        const call = client.call.bind(client);
        t.mock.method(client, "call", async (action: string, input?: unknown) => {
          const result = await call(action, input);
          await closed;
          return result;
        });
        const onShutdownStarted = t.mock.fn();
        await factory.shutdownForUpdate(onShutdownStarted);
        assert.equal(onShutdownStarted.mock.callCount(), 1);
        assert.equal(await exited, 0);
      });
      await assert.rejects(readFile(endpoint), { code: "ENOENT" });
    } finally {
      lines.close();
      if (child.exitCode === null) child.kill();
      await exited;
    }
  });
});
