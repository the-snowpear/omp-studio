import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { CHAT_WORKSPACE_ID, CLIENT_CONTRACT_VERSION, type SessionId, type WorkspaceId } from "@omp-studio/client-contract";
import { StudioClientImpl } from "@omp-studio/client";
import { resolveDesktopHostMode } from "../src/web/host-mode.js";
import { createStartupProgress } from "../src/startup-progress.js";
import type { WebStatus } from "../src/web/shared.js";

function nextBaseline(client: StudioClientImpl) {
  return new Promise<void>((resolve, reject) => {
    let interrupted = false;
    const timer = setTimeout(() => { off(); reject(new Error("Host did not restore this view")); }, 30_000);
    const off = client.onState(({ connection }) => {
      if (connection.resyncRequired) interrupted = true;
      if (interrupted && !connection.resyncRequired && connection.phase === "bootstrapped") {
        clearTimeout(timer);
        off();
        resolve();
      }
    });
  });
}

test("desktop host mode follows explicit overrides, LAN listeners and remembered devices", async t => {
  const stateDirectory = await mkdtemp(join(tmpdir(), "omp-web-mode-"));
  t.after(() => rm(stateDirectory, { recursive: true, force: true }));
  const web = join(stateDirectory, "web");
  const mode = (override?: string) => resolveDesktopHostMode({ stateDirectory, env: { OMP_STUDIO_HOST_MODE: override } });
  assert.equal(await mode(), "exclusive");
  assert.equal(await mode("standalone"), "standalone");
  await mkdir(web);
  await writeFile(join(web, "listener.json"), JSON.stringify({ ip: "192.168.1.8" }));
  assert.equal(await mode(), "standalone");
  assert.equal(await mode("exclusive"), "standalone", "an old override must not strand paired clients");
  await writeFile(join(web, "listener.json"), JSON.stringify({ ip: "  " }));
  assert.equal(await mode(), "exclusive");
  for (const name of ["local-devices.json", "lan-devices.json"]) {
    await writeFile(join(web, name), JSON.stringify([{ name: "Tablet" }]));
    assert.equal(await mode("unknown"), "standalone");
    await writeFile(join(web, name), "[]");
    assert.equal(await mode(), "exclusive");
  }
  await writeFile(join(web, "listener.json"), "{");
  await writeFile(join(web, "lan-devices.json"), "{}");
  assert.equal(await mode(), "exclusive");
});

test("desktop shares the live Host and shuts down only the Host it owns", async t => {
  const profile = await mkdtemp(join(tmpdir(), "omp-web-desktop-"));
  t.after(() => rm(profile, { recursive: true, force: true }));
  Object.assign(process.env, {
    APPDATA: profile, LOCALAPPDATA: profile, HOME: profile, USERPROFILE: profile,
    XDG_CONFIG_HOME: profile, OMP_AGENT_DIR: join(profile, "agent"), OMP_STUDIO_HOST_MODE: "exclusive",
  });
  const { createSharedDesktopHostFactory, SharedHostConnection } = await import("../src/web/client.js");
  const { desktopPaths } = await import("../src/platform/desktop-paths.js");
  const { connectLocalChannel } = await import("../src/web/local-channel.js");
  const { activeArtifactLibrary } = await import("../src/artifact-library.js");
  const state = desktopPaths().stateRoot;
  const endpoint = join(state, "web", "host-endpoint.json");
  await writeFile(join(profile, "web.html"), "<!doctype html><title>Studio</title>");
  const entry = fileURLToPath(new URL("../src/web/main.js", import.meta.url));
  const launch = { executable: process.execPath, entry, rendererDirectory: profile, port: 0 };

  await t.test("the independent Host serves the workbench before the Runtime trial ends", async t => {
      const { HostBackend } = await import("@omp-studio/studio-host");
      const { startSharedHost } = await import("../src/web/daemon.js");
      let release!: () => void;
      const gate = new Promise<void>(resolve => { release = resolve; });
      t.mock.method(HostBackend.prototype, "resolve", async () => {
        await gate;
        throw new Error("Runtime unavailable");
      });
      const timeout = setTimeout(release, 10_000);
      const host = await startSharedHost({
        ...launch, bundleVersion: createHash("sha256").update(await readFile(entry)).digest("hex"),
      });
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

  await t.test("a stopping Host still releases conversation views but refuses to open new ones", async t => {
    const { StudioHostClientFacade } = await import("@omp-studio/host-client-api");
    const { startSharedHost } = await import("../src/web/daemon.js");
    const host = await startSharedHost({ ...launch, desktopPid: process.pid });
    t.after(() => host.close());
    const originalClose = StudioHostClientFacade.prototype.close;
    let closedViews = 0;
    t.mock.method(StudioHostClientFacade.prototype, "close", async function (this: InstanceType<typeof StudioHostClientFacade>) {
      closedViews++;
      return originalClose.call(this);
    });
    const client = new SharedHostConnection(await connectLocalChannel(state));
    try {
      await client.initialize();
      const scope = { workspaceId: CHAT_WORKSPACE_ID };
      const { contextId } = await client.call<{ contextId: string }>("context.open", scope);
      await host.prepareStop({ force: true });
      await assert.rejects(client.call("context.open", scope), /stopping|正在停止/u);
      await client.call("context.close", undefined, contextId);
      assert.equal(closedViews, 1);
      await client.call("context.close", undefined, contextId);
      assert.equal(closedViews, 1);
    } finally { await client.close(); }
  });

  await t.test("desktop uses a separate process with private IPC only and waits for exit", async () => {
    const factory = createSharedDesktopHostFactory(launch);
    const desktop = await factory.create();
    const client = await factory.connection();
    try {
      assert.notEqual(client.pid, process.pid);
      assert.ok(client.authorityEpoch);
      assert.equal((await client.call<WebStatus>("status")).origin, "");
      assert.equal((await desktop.transport.bootstrap()).contractVersion, CLIENT_CONTRACT_VERSION);
      assert.equal(await desktop.confirmClose?.(), true);
      await desktop.inputPreferences?.();
      const storage = await activeArtifactLibrary().state();
      assert.equal(storage.writable, true);
      assert.deepEqual(await client.call("artifacts.state"), storage);
      const observer = new SharedHostConnection(await connectLocalChannel(state));
      try {
        await observer.initialize();
        assert.equal(observer.authorityEpoch, client.authorityEpoch);
      } finally { await observer.close(); }
    } finally { await desktop.shutdown(); }
    await assert.rejects(readFile(endpoint), { code: "ENOENT" });
    assert.throws(() => process.kill(client.pid, 0), { code: "ESRCH" });
    await assert.rejects(factory.connection(), /stopped|停止/u);
  });

  await t.test("a broken pipe restores the original writer and a killed Host rebinds every surviving context", async () => {
    const startupProgress = createStartupProgress(() => {});
    const factory = createSharedDesktopHostFactory(launch, { startupProgress });
    const desktop = await factory.create();
    const link = await factory.connection();
    const root = new StudioClientImpl(desktop.transport);
    const workspaceId = CHAT_WORKSPACE_ID as WorkspaceId;
    const scope = { workspaceId, sessionId: "first" as SessionId };
    const first = await root.openContext(scope);
    const other = await root.openContext({ ...scope, sessionId: "second" as SessionId });
    const closed = await root.openContext({ workspaceId });
    try {
      let reads = 0;
      await factory.syncMemoryCredentials(async () => { reads++; return []; });
      const original = { pid: link.pid, id: link.id, instanceId: link.instanceId, epoch: link.authorityEpoch };
      assert.ok(original.pid > 0 && original.pid !== process.pid);
      const [boot] = await Promise.all([root.bootstrap(), first.bootstrap(), other.bootstrap(), closed.bootstrap()]);
      assert.equal(boot.authority.authorityEpoch, original.epoch);
      const revision = startupProgress.current().revision;
      const attached = Promise.all([root, first, other].map(nextBaseline));
      link.peer.close();
      assert.equal(root.getState().connection.resyncRequired, true);
      await assert.rejects(root.command("core.abort", {}));
      await closed.close();
      await attached;
      assert.equal(await factory.connection(), link);
      assert.equal(link.pid, original.pid);
      assert.equal(link.instanceId, original.instanceId);
      assert.equal(link.authorityEpoch, original.epoch);
      assert.notEqual(link.id, original.id);
      assert.equal(reads, 2);
      assert.ok(startupProgress.current().revision > revision);
      assert.equal(first.getState().connection.selected?.sessionId, scope.sessionId);
      assert.equal(other.getState().connection.selected?.sessionId, "second");
      const recovered = Promise.all([root, first, other].map(nextBaseline));
      const oldId = link.id;
      process.kill(original.pid, "SIGKILL");
      await recovered;
      assert.notEqual(link.instanceId, original.instanceId);
      assert.notEqual(link.authorityEpoch, original.epoch);
      assert.notEqual(link.id, oldId);
      assert.equal(link.control.owner?.id, link.id);
      assert.equal(reads, 3);
      assert.equal(first.getState().connection.authorityEpoch, link.authorityEpoch);
      assert.equal(first.getState().connection.selected?.sessionId, scope.sessionId);
      assert.equal(other.getState().connection.selected?.sessionId, "second");
      assert.equal(closed.getState().connection.phase, "closed");
      assert.ok(await other.query("projects.list", {}));
      assert.ok(await root.query("conversation.outbox.get", {}));
    } finally {
      await Promise.allSettled([first.close(), other.close(), closed.close(), root.close()]);
      await desktop.shutdown();
    }
  });

  await t.test("closing between pipes drains the private Host without starting a replacement", async () => {
    const factory = createSharedDesktopHostFactory(launch);
    const desktop = await factory.create();
    const link = await factory.connection();
    const pid = link.pid;
    link.peer.close();
    await desktop.shutdown();
    await assert.rejects(readFile(endpoint), { code: "ENOENT" });
    assert.throws(() => process.kill(pid, 0), { code: "ESRCH" });
    await assert.rejects(factory.connection(), /stopped|停止/u);
  });

  await t.test("enabling Web promotes a live desktop without changing authority or control", async () => {
    const factory = createSharedDesktopHostFactory(launch);
    const desktop = await factory.create();
    const client = await factory.connection();
    const before = client.control;
    const observer = new SharedHostConnection(await connectLocalChannel(state));
    try {
      await observer.initialize();
      const [first, second] = await Promise.all([client.call<WebStatus>("web.enable"), observer.call<WebStatus>("web.enable")]);
      assert.equal(first.origin, second.origin);
      assert.deepEqual(first.control, before);
      await observer.takeControl("Browser");
      const window = new StudioClientImpl(desktop.transport);
      await window.bootstrap();
      const attached = nextBaseline(window);
      client.peer.close();
      await attached;
      assert.equal(client.control.owner?.id, observer.id);
      await assert.rejects(window.command("conversation.outbox.control", { id: "none", action: "cancel" }));
      await window.close();
      await client.takeControlIfFree();
      assert.equal(client.control.owner?.id, observer.id, "desktop never preempts Web on attach");
      await desktop.shutdown();
      await observer.initialize();
      assert.equal(observer.pid, client.pid);
      assert.equal(observer.authorityEpoch, client.authorityEpoch);
      assert.equal((await fetch(first.origin)).status, 200);
    } finally {
      await observer.call("shutdown", { force: true });
      await new Promise<void>(resolve => observer.peer.onClose(() => resolve()));
      await observer.close();
      await (await import("../src/web/process-lifetime.js")).waitForHostExit(observer.pid);
    }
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

test("the private Host exits if its desktop dies without detaching", { timeout: 60_000 }, async t => {
  const profile = await mkdtemp(join(tmpdir(), "omp-private-owner-"));
  t.after(() => rm(profile, { recursive: true, force: true }));
  const entry = fileURLToPath(new URL("../src/web/main.js", import.meta.url));
  const module = new URL("../src/web/client.js", import.meta.url).href;
  const script = `
    import { createSharedDesktopHostFactory } from ${JSON.stringify(module)};
    const factory = createSharedDesktopHostFactory({ entry: ${JSON.stringify(entry)}, executable: process.execPath,
      rendererDirectory: ${JSON.stringify(profile)}, port: 0 });
    await factory.create();
    console.log((await factory.connection()).pid);
  `;
  const owner = spawn(process.execPath, ["--input-type=module", "-e", script], {
    windowsHide: true, stdio: ["ignore", "pipe", "pipe"], env: { ...process.env, APPDATA: profile,
      LOCALAPPDATA: profile, HOME: profile, USERPROFILE: profile, XDG_CONFIG_HOME: profile, OMP_AGENT_DIR: join(profile, "agent"),
      OMP_STUDIO_HOST_MODE: "exclusive" },
  });
  const lines = createInterface({ input: owner.stdout });
  let stderr = "";
  owner.stderr.on("data", chunk => { stderr += String(chunk); });
  try {
    const { value } = await lines[Symbol.asyncIterator]().next();
    const pid = Number(value);
    assert.ok(pid > 0, stderr);
    const { watchProcess, waitForHostExit } = await import("../src/web/process-lifetime.js");
    const watch = watchProcess(pid);
    assert.ok(watch.alive());
    const closed = new Promise(done => owner.once("exit", done));
    owner.kill("SIGKILL");
    await closed;
    await waitForHostExit(pid, watch);
  } finally {
    lines.close();
    if (owner.exitCode === null && owner.signalCode === null) owner.kill();
  }
});
