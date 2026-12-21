import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { test } from "node:test";
import type { ClientCommandRequest, WorkspaceId, WorkspaceListReadModel } from "@omp-studio/client-contract";
import { registerRemoteIpc } from "../src/remote/ipc.js";
import { REMOTE_CHANNELS } from "../src/remote/shared.js";
import { RemoteConnectionManager } from "../src/remote/manager.js";
import { SshRemoteTransport } from "../src/remote/transport.js";
import { RemotePeer } from "../src/remote/wire.js";

function fixture(realManager?: RemoteConnectionManager) {
  type Handler = (event: { sender: typeof sender }, ...args: unknown[]) => unknown;
  const handlers = new Map<string, Handler>();
  const sender = { getURL: () => "file:///renderer/index.html", isDestroyed: () => false, send: () => {} };
  const calls = { connect: 0, cancel: 0, disconnect: 0 };
  let confirm = async () => true;
  let connect = async (_id: string, _credentials: unknown, _signal: AbortSignal) => {};
  const manager = realManager ?? {
    list: async () => ({ profiles: [], statuses: [] }), profile: () => ({ id: "target", name: "Test" }),
    connect: async (id: string, credentials: unknown, signal: AbortSignal) => { calls.connect++; await connect(id, credentials, signal); },
    cancelPending: async () => { calls.cancel++; }, disconnect: async () => { calls.disconnect++; },
    onEvent: () => () => {}, onChanged: () => () => {},
  } as unknown as RemoteConnectionManager;
  const ipc = registerRemoteIpc({ ipc: { handle: (name, handler) => handlers.set(name, handler), removeHandler: name => { handlers.delete(name); } }, manager,
    isTrusted: () => true, confirmDeployment: () => confirm(), installRuntime: async () => ({ installed: false }) });
  return { ipc, calls, handlers, invoke: (channel: string, ...args: unknown[]) => Promise.resolve(handlers.get(channel)!({ sender }, ...args)),
    setConfirm: (value: typeof confirm) => { confirm = value; }, setConnect: (value: typeof connect) => { connect = value; } };
}

test("renderer navigation cancels a pending deployment confirmation and preserves usable IPC", async () => {
  const f = fixture();
  let release!: (confirmed: boolean) => void;
  f.setConfirm(() => new Promise(resolve => { release = resolve; }));
  const credentials = { password: "test-only" };
  const pending = f.invoke(REMOTE_CHANNELS.connect, "target", credentials);
  const rejected = assert.rejects(pending, /cancelled/i);
  await new Promise(resolve => setImmediate(resolve));
  await f.ipc.cancelPending();
  await rejected;
  assert.equal(credentials.password, ""); assert.equal(f.calls.connect, 0);
  release(true);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(f.calls.connect, 0);
  f.setConfirm(async () => true);
  await f.invoke(REMOTE_CHANNELS.connect, "target");
  assert.equal(f.calls.connect, 1);
  assert.ok(f.handlers.has(REMOTE_CHANNELS.connect));
  f.ipc.dispose();
});

test("remote IPC distinguishes an oversized unsent write from a rejection and a lost response", async t => {
  const toClient = new PassThrough(), toServer = new PassThrough();
  const server = new RemotePeer(toServer, toClient);
  const transport = new SshRemoteTransport(new RemotePeer(toClient, toServer));
  const f = fixture({
    get: () => ({ transport }), assertWritable: () => {},
    onEvent: () => () => {}, onChanged: () => () => {},
  } as unknown as RemoteConnectionManager);
  t.after(async () => { f.ipc.dispose(); await transport.close(); server.close(); });

  let writes = 0;
  server.handle(async () => {
    if (++writes === 1) throw new Error("rejected");
    transport.peer.close(new Error("response lost"));
  });
  const save = async (requestId: string, text: string) => structuredClone(await f.invoke(REMOTE_CHANNELS.command, "target", {
    commandName: "workspace.file.writeText", requestId, idempotencyKey: requestId,
    input: { workspaceId: "project", path: "notes.txt", expectedVersion: "v1", text, encoding: "utf8", bom: false, lineEnding: "lf" },
  }));

  // Quotes double in the wire JSON. The payload fits the editor, but the full frame exceeds 16 MiB.
  const oversized = await save("too-large", '"'.repeat(8 * 1024 * 1024));
  assert.equal(writes, 0);
  assert.partialDeepStrictEqual(oversized, { ok: false, error: { code: "INVALID_ARGUMENT", reason: "fileFrameTooLarge" } });
  assert.partialDeepStrictEqual(await save("rejected", "one"), { ok: false, error: { code: "UNAVAILABLE" } });
  assert.partialDeepStrictEqual(await save("lost", "two"), { ok: false, error: { code: "OUTCOME_UNKNOWN" } });
  assert.equal(writes, 2);
});

test("remote IPC persists named projects and follows successful workspace receipts", { timeout: 10_000 }, async t => {
  const root = await mkdtemp(join(tmpdir(), "omp-remote-ipc-"));
  const toClient = new PassThrough(), toServer = new PassThrough();
  const server = new RemotePeer(toServer, toClient);
  const transport = new SshRemoteTransport(new RemotePeer(toClient, toServer));
  const path = join(root, "profiles.json");
  const manager = new RemoteConnectionManager(path, root, {
    probeRemote: async () => ({ platform: "linux", arch: "x64", home: "/home/test", node: "/bin/node", version: "22", root: "/home/test/remote" }),
    deployRemote: async () => ({ entry: "/home/test/remote/host.mjs", state: "/home/test/remote/state", bundleVersion: "test" }),
    attachRemote: async () => transport,
    createPasswordAuthentication: async () => { throw new Error("Unexpected password authentication"); },
  });
  const f = fixture(manager);
  t.after(async () => {
    await f.ipc.cancelPending();
    f.ipc.dispose();
    await manager.close();
    await transport.close();
    server.close();
    await rm(root, { recursive: true, force: true });
  });

  const project = { workspaceId: "project" as WorkspaceId, name: "Toolchain", root: "/src/tools", lastOpenedAt: "2026-12-11T08:00:00.000Z" };
  const existing = { workspaceId: "existing" as WorkspaceId, name: "Existing", root: "/src/existing", lastOpenedAt: project.lastOpenedAt };
  let model: WorkspaceListReadModel = { workspaces: [{ ...existing, active: true }] };
  let queries = 0;
  let readProjects = async () => ({ ok: true, queryName: "projects.list", result: model });
  server.handle(async (method, input) => {
    switch (method) {
      case "subscribe": return {};
      case "bootstrap": return { selected: {} };
      case "query":
        assert.equal((input as { queryName: string }).queryName, "projects.list");
        queries++;
        return readProjects();
      case "workspace.register": {
        const { path, name } = input as { path: string; name?: string };
        if (path === "/missing") throw new Error("Remote directory does not exist");
        assert.equal(path, project.root);
        assert.equal(name, project.name);
        model = { workspaces: [{ ...project, active: true }, { ...existing, active: false }], activeWorkspaceId: project.workspaceId };
        return model;
      }
      case "command": {
        const { commandName, requestId } = input as ClientCommandRequest;
        return { commandName, requestId, status: "accepted", acceptedAt: project.lastOpenedAt };
      }
      default: throw new Error("Unexpected remote method");
    }
  });

  const { id } = await manager.save({ name: "Build", host: "build" });
  await f.invoke(REMOTE_CHANNELS.connect, id);
  const read = { queryName: "projects.list", input: {} };
  const bookmarks = () => manager.profile(id).workspaces;
  assert.deepEqual(await f.invoke(REMOTE_CHANNELS.query, id, read), { ok: true, queryName: "projects.list", result: model });
  assert.deepEqual(bookmarks(), [existing]);
  assert.deepEqual(await f.invoke(REMOTE_CHANNELS.register, id, project.root, "  Toolchain  "), model);
  assert.deepEqual(bookmarks(), [project, existing]);
  assert.equal(manager.profile(id).lastDirectory, project.root);
  await assert.rejects(f.invoke(REMOTE_CHANNELS.register, id, "/missing", "Invalid"), /Remote directory does not exist/);
  assert.deepEqual(bookmarks(), [project, existing]);
  assert.equal(manager.profile(id).lastDirectory, project.root);

  async function complete(commandName: "workspace.open" | "workspace.move" | "workspace.remove", next: WorkspaceListReadModel) {
    const previous = model;
    const before = queries;
    const requestId = commandName;
    const input = { workspaceId: project.workspaceId, ...(commandName === "workspace.move" ? { destination: "/src/moved" } : {}) };
    assert.deepEqual(await f.invoke(REMOTE_CHANNELS.command, id, { commandName, requestId, idempotencyKey: requestId, input }), {
      ok: true, accepted: { commandName, requestId, status: "accepted", acceptedAt: project.lastOpenedAt },
    });
    assert.equal(queries, before);
    const changed = new Promise<void>(resolve => {
      const off = manager.onChanged(() => { off(); resolve(); });
    });
    model = next;
    server.publish({ kind: "command.receipt", receipt: { commandName, requestId, status: "completed", result: previous } });
    await changed;
    assert.equal(queries, before + 1);
  }
  const opened = { ...project, lastOpenedAt: "2026-12-11T09:00:00.000Z" };
  await complete("workspace.open", { workspaces: [{ ...opened, active: true }, { ...existing, active: false }] });
  assert.deepEqual(bookmarks(), [opened, existing]);
  const moved = { ...opened, root: "/src/moved", name: "Moved tools" };
  await complete("workspace.move", { workspaces: [{ ...moved, active: true }, { ...existing, active: false }] });
  assert.deepEqual(bookmarks(), [moved, existing]);
  await complete("workspace.remove", { workspaces: [{ ...existing, active: true }] });
  assert.deepEqual(bookmarks(), [existing]);

  let release!: () => void;
  const started = new Promise<void>(resolve => {
    readProjects = () => new Promise(done => {
      release = () => done({ ok: true, queryName: "projects.list", result: { workspaces: [{ ...project, active: true }] } });
      resolve();
    });
  });
  const inFlight = f.invoke(REMOTE_CHANNELS.query, id, read);
  const stale = assert.rejects(inFlight, /connection changed/i);
  await started;
  manager.get(id).generation++;
  release();
  await stale;
  assert.deepEqual(bookmarks(), [existing]);

  await f.invoke(REMOTE_CHANNELS.disconnect, id);
  await f.invoke(REMOTE_CHANNELS.forgetWorkspace, id, existing.workspaceId);
  assert.deepEqual((await new RemoteConnectionManager(path, root).list()).profiles[0]?.workspaces, []);
});

test("finishing connect does not abort the established SSH channel", async () => {
  const f = fixture();
  let signal!: AbortSignal;
  f.setConnect(async (_id, _credentials, value) => { signal = value; });
  await f.invoke(REMOTE_CHANNELS.connect, "target");
  assert.equal(signal.aborted, false);
  await f.ipc.cancelPending();
  assert.equal(signal.aborted, false);
  f.ipc.dispose();
});

test("renderer navigation aborts a running connect and a later request is independent", async () => {
  const f = fixture();
  let signal!: AbortSignal;
  f.setConnect(async (_id, _credentials, value) => {
    signal = value;
    await new Promise<void>((_resolve, reject) => value.addEventListener("abort", () => reject(new Error("Connection cancelled")), { once: true }));
  });
  const credentials = { password: "test-only" };
  const pending = f.invoke(REMOTE_CHANNELS.connect, "target", credentials);
  const rejected = assert.rejects(pending, /cancelled/i);
  await new Promise(resolve => setImmediate(resolve));
  await f.ipc.cancelPending(); await rejected;
  assert.equal(signal.aborted, true); assert.equal(credentials.password, "");
  f.setConnect(async () => {});
  await f.invoke(REMOTE_CHANNELS.connect, "target");
  assert.equal(f.calls.connect, 2);
  f.ipc.dispose();
});

test("remote IPC bootstrap grants terminalAttach for SSH and adds fileReveal only for WSL", async () => {
  const profiles: Record<string, { id: string; name: string; kind: "ssh" | "wsl" }> = {
    ssh: { id: "ssh", name: "Build", kind: "ssh" },
    wsl: { id: "wsl", name: "Ubuntu", kind: "wsl" },
  };
  const boots = {
    ssh: {
      selected: {},
      surface: { terminalAttach: false, fileReveal: true, previewInput: false, openExternal: false },
    },
    wsl: {
      selected: {},
      surface: { terminalAttach: false, fileReveal: false, previewInput: false, openExternal: false },
    },
  };
  const live = Object.fromEntries(Object.entries(boots).map(([id, boot]) => [id, {
    generation: 1,
    transport: { bootstrap: async () => boot },
  }]));
  const manager = {
    list: async () => ({ profiles: Object.values(profiles), statuses: [] }),
    profile: (id: string) => profiles[id]!,
    get: (id: string) => live[id as keyof typeof live],
    cancelPending: async () => {},
    onEvent: () => () => {},
    onChanged: () => () => {},
  } as unknown as RemoteConnectionManager;
  const f = fixture(manager);
  try {
    const ssh = await f.invoke(REMOTE_CHANNELS.bootstrap, "ssh") as { surface: Record<string, boolean> };
    assert.deepEqual(ssh.surface, {
      terminalAttach: true,
      fileReveal: false,
      previewInput: false,
      openExternal: true,
    });
    const wsl = await f.invoke(REMOTE_CHANNELS.bootstrap, "wsl") as { surface: Record<string, boolean> };
    assert.deepEqual(wsl.surface, {
      terminalAttach: true,
      fileReveal: true,
      previewInput: false,
      openExternal: true,
    });
  } finally {
    f.ipc.dispose();
  }
});
