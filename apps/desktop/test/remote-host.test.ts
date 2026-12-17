import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { generateKeyPairSync } from "node:crypto";
import { mkdtemp, mkdir, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { gzipSync } from "node:zlib";
import { test } from "node:test";
import type { ClientEvent, ClientTransport, PublicAuthorityIdentity, RuntimeInstallState, SessionId, WorkspaceId } from "@omp-studio/client-contract";
import { StudioHostClientFacade, createDefaultHostDiagnosticsFactory } from "@omp-studio/host-client-api";
import type { CatalogChangeEvent, HostBackend } from "@omp-studio/studio-host";
import type { RemoteHost } from "../src/remote/host.js";
import { remoteLaunchCommand, remoteStateRoot, sshArguments } from "../src/remote/platform.js";
import { RemotePeer } from "../src/remote/wire.js";
import { SshRemoteTransport } from "../src/remote/transport.js";
import { connectRemoteEndpoint, serveRemoteHost } from "../src/remote/server.js";
import { desktopText, getDesktopLanguage, setDesktopLanguage } from "../src/desktop-language-shared.js";

test("the attached desktop controls remote language before subsequent reads", async () => {
  const root = await mkdtemp(join(tmpdir(), "omp-remote-locale-"));
  const previous = getDesktopLanguage();
  const host = { close: async () => {}, composition: {
    facade: { hasPendingCommands: false }, isBusy: () => false,
    transport: { query: async () => ({}), bootstrap: async () => ({ message: desktopText("远端已连接", "Remote connected") }) },
  } } as unknown as RemoteHost;
  const endpoint = await serveRemoteHost(host, root);
  let peer: RemotePeer | undefined, observer: RemotePeer | undefined;
  try {
    peer = await connectRemoteEndpoint(root);
    const hello = await peer.request<{ capabilities: string[] }>("hello");
    assert.ok(hello.capabilities.includes("desktop.language"));
    await peer.request("desktop.language.set", { locale: "en" });
    assert.deepEqual(await peer.request("bootstrap"), { message: "Remote connected" });
    await peer.request("desktop.language.set", { locale: "zh" });
    assert.deepEqual(await peer.request("bootstrap"), { message: "远端已连接" });
    observer = await connectRemoteEndpoint(root, true);
    await assert.rejects(observer.request("desktop.language.set", { locale: "en" }), /status connection/);
    assert.equal(getDesktopLanguage(), "zh");
  } finally { peer?.close(); observer?.close(); await endpoint.close(); setDesktopLanguage(previous); await rm(root, { recursive: true, force: true }); }
});

function peers() {
  const toServer = new PassThrough();
  const toClient = new PassThrough();
  return { client: new RemotePeer(toClient, toServer), server: new RemotePeer(toServer, toClient) };
}

test("remote command acknowledgement and interleaved events use the typed channel", async () => {
  const { client, server } = peers();
  const transport = new SshRemoteTransport(client);
  const events: unknown[] = [];
  const commands: unknown[] = [];
  transport.subscribe({ scope: "all" }, event => events.push(event));
  server.handle(async (method, input) => {
    if (method === "subscribe") return { subscribed: true };
    if (method === "bootstrap") { server.publish({ kind: "test-event" }); return { selected: {} }; }
    if (method === "command") { commands.push(input); return { accepted: true }; }
    return {};
  });
  try {
    await transport.bootstrap();
    assert.equal(events.length, 1);
    await client.request("command", { commandName: "core.prompt", input: { text: "hello" } });
    assert.equal(commands.length, 1);
  } finally { await transport.close(); server.close(); }
});

test("disconnect does not retry an already dispatched mutation or route it to another peer", async () => {
  const first = peers();
  const second = peers();
  let firstWrites = 0;
  let secondWrites = 0;
  first.server.handle(async () => { firstWrites++; return new Promise(() => {}); });
  second.server.handle(async () => { secondWrites++; return {}; });
  const pending = first.client.request("command", { commandName: "git.execute" });
  const rejected = assert.rejects(pending, /unknown/);
  await new Promise(resolve => setImmediate(resolve));
  first.server.close();
  await rejected;
  assert.equal(firstWrites, 1);
  assert.equal(secondWrites, 0);
  second.client.close(); second.server.close();
});

test("independent target streams keep identical event identities isolated", async () => {
  const a = peers(); const b = peers();
  const first: unknown[] = []; const second: unknown[] = [];
  a.client.onEvent(event => first.push(event)); b.client.onEvent(event => second.push(event));
  const event = { sessionId: "same-session", authorityEpoch: 1 };
  a.server.publish(event);
  assert.deepEqual(first, [event]); assert.deepEqual(second, []);
  b.server.publish(event);
  assert.deepEqual(second, [event]);
  a.client.close(); a.server.close(); b.client.close(); b.server.close();
});

test("remote paths and launch commands follow the target OS rather than the client OS", () => {
  assert.equal(remoteStateRoot("linux", "/home/dev", {}), "/home/dev/.local/share/omp-studio/remote");
  assert.equal(remoteStateRoot("darwin", "/Users/dev", {}), "/Users/dev/Library/Application Support/omp-studio/remote");
  assert.equal(remoteStateRoot("win32", "C:\\Users\\dev", {}), "C:\\Users\\dev\\AppData\\Local\\omp-studio\\remote");
  assert.equal(remoteLaunchCommand("posix", "/opt/my host/node", ["/home/a'b/host.js"]), "exec '/opt/my host/node' '/home/a'\\''b/host.js'");
  assert.equal(remoteLaunchCommand("powershell", "C:\\Program Files\\node.exe", ["D:\\开发\\host.js"]), "& 'C:\\Program Files\\node.exe' 'D:\\开发\\host.js'");
  assert.equal(remoteLaunchCommand("cmd", "C:\\Program Files\\node.exe", ["D:\\开发\\host.js"]), '"C:\\Program Files\\node.exe" "D:\\开发\\host.js"');
  assert.throws(() => remoteLaunchCommand("cmd", "node", ["D:\\%PATH%\\host.js"]), /PowerShell/);
  const args = sshArguments({ host: "dev", user: "DOMAIN\\user", port: 2222, proxyJump: "bastion" });
  assert.ok(args.includes("StrictHostKeyChecking=yes"));
  assert.ok(args.includes("ForwardAgent=no"));
  assert.deepEqual(args.slice(-3), ["-J", "bastion", "dev"]);
});

test("reconnecting to a live endpoint does not shut down the Host", async () => {
  const root = await mkdtemp(join(tmpdir(), "omp-remote-endpoint-"));
  let closed = false;
  let opened = "";
  const host: RemoteHost = {
    composition: { facade: { hasPendingCommands: false }, isBusy: () => false, transport: { bootstrap: async () => ({ selected: {} }), query: async () => ({ ok: true, result: { workspaces: [] } }), subscribe: () => () => {} } as unknown as ClientTransport } as RemoteHost["composition"],
    workspacePath: () => root,
    registerWorkspace: async path => { opened = path; return { workspaces: [] }; },
    close: async () => { closed = true; },
  };
  const endpoint = await serveRemoteHost(host, root);
  try {
    const first = await connectRemoteEndpoint(root);
    await first.request("workspace.register", { path: "test-remote-root" });
    first.close();
    assert.equal(closed, false);
    const second = await connectRemoteEndpoint(root);
    await second.request("bootstrap");
    second.close();
    assert.equal(opened, "test-remote-root");
  } finally { await endpoint.close(); await rm(root, { recursive: true, force: true }); }
  assert.equal(closed, true);
});

test("a stdio attach process can reconnect without owning the Host lifetime", async () => {
  const root = await mkdtemp(join(tmpdir(), "omp-remote-attach-"));
  let stopped = false;
  const host: RemoteHost = {
    composition: { facade: { hasPendingCommands: false }, isBusy: () => false, transport: { bootstrap: async () => ({ selected: {} }), query: async () => ({ ok: true, result: { workspaces: [] } }), subscribe: () => () => {} } as unknown as ClientTransport } as RemoteHost["composition"],
    workspacePath: () => root,
    registerWorkspace: async () => ({ workspaces: [] }),
    close: async () => { stopped = true; },
  };
  const endpoint = await serveRemoteHost(host, root);
  try {
    for (let attempt = 0; attempt < 2; attempt++) {
      const child = spawn(process.execPath, [fileURLToPath(new URL("../src/remote/main.js", import.meta.url)), "attach", "--state", root], { stdio: "pipe" });
      const exit = new Promise<void>((resolve, reject) => {
        child.once("error", reject);
        child.once("close", code => code === 0 ? resolve() : reject(new Error(`attach exited ${code}`)));
      });
      let stderr = "";
      child.stderr.on("data", chunk => { stderr += String(chunk); });
      const peer = new RemotePeer(child.stdout, child.stdin);
      try {
        const hello = await peer.request<{ platform: string }>("hello");
        assert.equal(hello.platform, process.platform);
        await peer.request("bootstrap");
      } finally { peer.close(); await exit; }
      assert.equal(stderr, "");
      assert.equal(stopped, false);
    }
  } finally { await endpoint.close(); await rm(root, { recursive: true, force: true }); }
});

test("pending remote approval prevents shutdown and a status probe cannot steal the attachment", async () => {
  const root = await mkdtemp(join(tmpdir(), "omp-remote-wait-"));
  let stopped = false;
  const host = {
    composition: { facade: { hasPendingCommands: false }, isBusy: () => false, transport: { bootstrap: async () => ({ residents: { residents: [{ phase: "waiting", pendingMessages: 0 }] } }) } },
    close: async () => { stopped = true; },
  } as unknown as RemoteHost;
  const endpoint = await serveRemoteHost(host, root, () => { stopped = true; });
  try {
    const active = await connectRemoteEndpoint(root);
    const observer = await connectRemoteEndpoint(root, true);
    try {
      await observer.request("hello");
      await assert.rejects(observer.request("shutdown"), /other desktop/);
      await assert.rejects(active.request("shutdown"), /approval/);
      assert.equal(stopped, false);
    } finally { active.close(); observer.close(); }
  } finally { await endpoint.close(); await rm(root, { recursive: true, force: true }); }
});

test("only a newer channel from the same desktop can replace its orphaned attachment", async () => {
  const root = await mkdtemp(join(tmpdir(), "omp-remote-takeover-"));
  let closed = false;
  const host = {
    composition: { facade: { hasPendingCommands: false }, isBusy: () => false, transport: { bootstrap: async () => ({ selected: {} }), query: async () => ({ ok: true, result: { workspaces: [] } }) } },
    close: async () => { closed = true; },
  } as unknown as RemoteHost;
  const endpoint = await serveRemoteHost(host, root);
  const key = "a".repeat(43);
  let first: RemotePeer | undefined; let second: RemotePeer | undefined;
  try {
    first = await connectRemoteEndpoint(root, false, { key, sequence: 1 });
    const oldClosed = new Promise<void>(resolve => first!.onClose(() => resolve()));
    second = await connectRemoteEndpoint(root, false, { key, sequence: 2 });
    await oldClosed;
    await second.request("ping");
    await assert.rejects(connectRemoteEndpoint(root, false, { key, sequence: 1 }), /replaced/);
    await assert.rejects(connectRemoteEndpoint(root, false, { key: "b".repeat(43), sequence: 3 }), /another desktop/);
    await second.request("bootstrap");
    assert.equal(closed, false);
  } finally { first?.close(); second?.close(); await endpoint.close(); await rm(root, { recursive: true, force: true }); }
});

test("headless Host serves real workspace files and session references without a Runtime", async () => {
  const root = await mkdtemp(join(tmpdir(), "omp-remote-host-"));
  const keys = join(root, "keys"); const workspace = join(root, "project");
  const referenceWorkspace = join(root, "reference");
  await mkdir(keys); await mkdir(workspace);
  await mkdir(referenceWorkspace);
  const key = generateKeyPairSync("ed25519");
  await writeFile(join(keys, "key-id.txt"), "remote-test");
  await writeFile(join(keys, "trusted-public.pem"), key.publicKey.export({ type: "spki", format: "pem" }));
  const { createRemoteHost } = await import("../src/remote/host.js");
  const previousAgentDir = process.env.OMP_AGENT_DIR;
  process.env.OMP_AGENT_DIR = join(root, "agent");
  const sessions = join(root, "agent", "sessions");
  await mkdir(sessions, { recursive: true });
  const sessionId = "019344b4-5c01-7450-a3c4-fc7a91c3d6fc" as SessionId;
  const timestamp = "2026-11-21T07:00:00.000Z";
  await writeFile(join(sessions, "reference.jsonl"), [
    JSON.stringify({ type: "session", version: 3, id: sessionId, cwd: await realpath(referenceWorkspace), timestamp, title: "Remote reference" }),
    JSON.stringify({ type: "message", id: "prompt", parentId: null, timestamp, message: { role: "user", content: "Selected source message" } }),
  ].join("\n") + "\n");
  const archivedId = "019344b4-2468-4234-a000-000000000001";
  const archive = join(root, "agent", "archive", "sessions");
  await mkdir(archive, { recursive: true });
  await writeFile(join(archive, "older.jsonl.gz"), gzipSync([
    JSON.stringify({ type: "session", id: archivedId, cwd: await realpath(workspace), title: "Older reference" }),
    JSON.stringify({ type: "message", message: { role: "user", content: "Archived excerpt" } }),
  ].join("\n") + "\n"));
  let host: RemoteHost | undefined;
  let endpoint: Awaited<ReturnType<typeof serveRemoteHost>> | undefined;
  try {
    host = await createRemoteHost({ stateDirectory: join(root, "state"), runtimeDirectory: join(root, "runtimes"), trustedKeysDirectory: keys });
    const reference = await host.registerWorkspace(referenceWorkspace);
    const list = await host.registerWorkspace(workspace);
    assert.equal(list.workspaces.length, 2);
    const bootstrap = await host.composition.transport.bootstrap();
    assert.equal(bootstrap.runtime.status, "unavailable");
    await writeFile(join(workspace, "远端文件.txt"), "actual bytes\r\n");
    const result = await host.composition.transport.query({ queryName: "workspace.fileTree", input: { workspaceId: list.activeWorkspaceId as WorkspaceId } });
    assert.equal(result.ok, true);
    if (result.ok) assert.equal(result.result.nodes[0]?.name, "远端文件.txt");
    endpoint = await serveRemoteHost(host, join(root, "state"));
    const peer = await connectRemoteEndpoint(join(root, "state"));
    const transport = new SshRemoteTransport(peer);
    try {
      const hello = await peer.request<import("../src/remote/server.js").RemoteHello>("hello");
      transport.hello = hello;
      const defaultName = await transport.registerWorkspace(workspace, "x".repeat(81));
      assert.equal(defaultName.workspaces.find(row => row.active)?.name, "project");
      const named = await transport.registerWorkspace(workspace, "  Remote tools  ");
      assert.equal(named.activeWorkspaceId, list.activeWorkspaceId);
      assert.equal(named.workspaces.find(row => row.active)?.name, "Remote tools");
      const projects = await transport.query({ queryName: "projects.list", input: {} });
      assert.ok(projects.ok);
      assert.equal(projects.result.workspaces.find(row => row.active)?.name, "Remote tools");
      const matches = await transport.query({ queryName: "history.locate", input: { sessionId } });
      assert.ok(matches.ok);
      assert.equal(matches.result.length, 1);
      assert.equal(matches.result[0]?.workspaceId, reference.activeWorkspaceId);
      assert.equal(matches.result[0]?.entry.title, "Remote reference");
      const sessionPrefix = sessionId.slice(0, 8).toUpperCase();
      const ambiguous = await transport.query({ queryName: "history.locate", input: { sessionId: sessionPrefix } });
      assert.ok(ambiguous.ok);
      assert.deepEqual(ambiguous.result.map(row => [row.entry.sessionId, row.entry.status]).sort(), [
        [archivedId, "archived"], [sessionId, "active"],
      ]);
      const scoped = await transport.query({ queryName: "history.locate", input: { sessionId: sessionPrefix, workspaceId: list.activeWorkspaceId! } });
      assert.ok(scoped.ok);
      assert.deepEqual(scoped.result.map(row => [row.workspaceId, row.entry.sessionId]), [[list.activeWorkspaceId, archivedId]]);
      const byTitle = await transport.query({ queryName: "history.locate", input: { sessionId: "Remote reference" } });
      assert.ok(byTitle.ok);
      assert.deepEqual(byTitle.result, []);
      const reader = await transport.openContext({ workspaceId: reference.activeWorkspaceId! });
      try {
        const page = await reader.query({ queryName: "session.transcript.readPage", input: { sessionId } });
        assert.ok(page.ok);
        assert.equal(page.result.items[0]?.kind, "message");
        assert.ok(JSON.stringify(page.result.items).includes("Selected source message"));
      } finally { await reader.close(); }
      assert.equal((await transport.bootstrap()).selected?.workspaceId, list.activeWorkspaceId);
      const file = join(await realpath(workspace), "远端文件.txt");
      const resolution = await transport.query({
        queryName: "workspace.paths.resolve",
        input: { workspaceId: list.activeWorkspaceId as WorkspaceId, paths: ["远端文件.txt", file, "missing.txt"] },
      });
      assert.ok(resolution.ok);
      assert.deepEqual(resolution.result.resolutions, [
        { path: "远端文件.txt", kind: "file" },
        { path: "missing.txt", kind: "missing" },
        { path: file, kind: "file" },
      ]);
    } finally { await transport.close(); }
    assert.equal(await readFile(join(workspace, "远端文件.txt"), "utf8"), "actual bytes\r\n");
  } finally {
    if (endpoint) await endpoint.close();
    else await host?.close();
    if (previousAgentDir === undefined) delete process.env.OMP_AGENT_DIR;
    else process.env.OMP_AGENT_DIR = previousAgentDir;
    await rm(root, { recursive: true, force: true });
  }
});

test("mixed-version SSH: after a new SSH client disconnects, a legacy SSH client connecting to the same surviving Host gets no history.changed and zero cursor gap", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "omp-remote-mixed-ssh-"));
  t.after(() => rm(root, { recursive: true, force: true }));

  let emitCatalogChange: ((change: CatalogChangeEvent) => void) | undefined;
  let emitResidents: ((model: import("@omp-studio/client-contract").ResidentsReadModel) => void) | undefined;

  const facade = new StudioHostClientFacade({
    authority: {
      authorityId: "remote-auth" as PublicAuthorityIdentity["authorityId"],
      authorityEpoch: 7 as PublicAuthorityIdentity["authorityEpoch"],
    },
    platform: "linux",
    arch: "x64",
    backend: {} as HostBackend,
    capabilityManifest: () => undefined,
    commandManifest: () => undefined,
    residents: {
      list: () => ({ residents: [], generatedAt: "2026-08-23T00:00:00.000Z" }),
      onChanged: (listener) => { emitResidents = listener; return () => { emitResidents = undefined; }; },
    },
    catalog: {
      list: async () => [],
      directoryIndex: async () => ({ workspaceRevision: 1, detailsRevision: 1, entries: [], extraEntries: [], totalSessions: 0 }),
      onChanged: (listener) => { emitCatalogChange = listener; return () => { emitCatalogChange = undefined; }; },
    },
    diagnostics: createDefaultHostDiagnosticsFactory(),
    install: async (): Promise<RuntimeInstallState> => ({ status: "installed", signature: "unknown" }),
  });

  const remoteHost = {
    composition: {
      facade,
      transport: facade,
      isBusy: () => false,
    },
    workspacePath: () => root,
    registerWorkspace: async () => ({ workspaces: [] }),
    close: async () => { await facade.close(); },
  } as unknown as RemoteHost;

  const endpoint = await serveRemoteHost(remoteHost, root);
  t.after(async () => { await endpoint.close(); });

  const waitUntil = async (predicate: () => boolean) => {
    const deadline = Date.now() + 3_000;
    while (!predicate()) {
      if (Date.now() > deadline) throw new Error("Timed out waiting for remote event");
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
  };

  // 1) New SSH client attaches via SshRemoteTransport (opts into historyEvents: true).
  const newPeer = await connectRemoteEndpoint(root);
  const newTransport = new SshRemoteTransport(newPeer);
  const newEvents: ClientEvent[] = [];
  newTransport.subscribe({ scope: "all" }, (event) => newEvents.push(event));
  const newBoot = await newTransport.bootstrap();
  assert.equal(newBoot.historyDirectory, true);

  emitCatalogChange?.({
    globalRevision: 1,
    workspaceId: "ws-remote",
    workspaceRevision: 2,
    detailsRevision: 1,
    sessionIds: ["s-1"],
    reason: "created",
  });
  await waitUntil(() => newEvents.length === 1);
  assert.equal(newEvents[0]!.kind, "history.changed");

  // New SSH client disconnects; remote Host stays alive!
  await newTransport.close();
  await new Promise((resolve) => setTimeout(resolve, 30));

  // 2) Legacy SSH client connects to the SAME surviving remote Host and sends legacy subscribe (no historyEvents).
  const oldPeer = await connectRemoteEndpoint(root);
  t.after(() => oldPeer.close());
  const oldEvents: ClientEvent[] = [];
  oldPeer.onEvent((event) => oldEvents.push(event as ClientEvent));
  await oldPeer.request("subscribe", { scope: "all" });
  const oldBoot = await oldPeer.request<{ cursor?: string }>("bootstrap");
  const baseCursor = Number(oldBoot.cursor ?? "1");

  // Catalog mutates: old SSH client did NOT opt in -> zero history.changed events emitted!
  emitCatalogChange?.({
    globalRevision: 2,
    workspaceId: "ws-remote",
    workspaceRevision: 3,
    detailsRevision: 1,
    sessionIds: ["s-2"],
    reason: "updated",
  });
  await new Promise((resolve) => setTimeout(resolve, 40));
  assert.equal(oldEvents.length, 0, "legacy SSH client must not receive history.changed after new client disconnected");

  // Next residents.changed arrives with strictly contiguous cursor (zero cursor gap)!
  emitResidents?.({
    residents: [{
      sessionId: "s-2" as SessionId,
      workspaceId: "ws-remote" as WorkspaceId,
      phase: "running",
      pendingMessages: 0,
      lastActivityAt: "2026-08-23T01:00:00.000Z",
    }],
    generatedAt: "2026-08-23T01:00:00.000Z",
  });
  await waitUntil(() => oldEvents.length === 1);
  assert.equal(oldEvents[0]!.kind, "residents.changed");
  assert.equal(Number(oldEvents[0]!.cursor), baseCursor + 1, "legacy SSH client cursor must advance without gap");
});
