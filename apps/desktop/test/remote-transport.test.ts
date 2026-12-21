import assert from "node:assert/strict";
import { test } from "node:test";
import { PassThrough } from "node:stream";
import { setTimeout as delay } from "node:timers/promises";
import { EventEmitter } from "node:events";
import type { spawn } from "node:child_process";
import { trafficLane, wireFrame } from "../src/remote/traffic.js";
import { RemotePeer, REMOTE_PROTOCOL_VERSION } from "../src/remote/wire.js";
import { SshRemoteTransport } from "../src/remote/transport.js";
import { getDesktopLanguage, setDesktopLanguage } from "../src/desktop-language-shared.js";

test("language changes sync through the live control connection and leave legacy Hosts connected", async () => {
  const previous = getDesktopLanguage();
  const f = fixture();
  const locales: string[] = [];
  f.server.handle(async (method, input) => {
    if (method === "desktop.language.set") locales.push((input as { locale: string }).locale);
    return {};
  });
  try {
    await f.transport.setLanguage("zh");
    await f.peer.request("ping");
    assert.deepEqual(locales, []);
    f.transport.hello = { protocolVersion: REMOTE_PROTOCOL_VERSION, platform: "linux", arch: "x64", bundleVersion: "test", instanceId: "test", capabilities: ["desktop.language"] };
    await f.transport.setLanguage("en");
    setDesktopLanguage("en");
    await f.peer.request("ping");
    locales.length = 0;
    setDesktopLanguage("zh");
    await f.peer.request("ping");
    assert.deepEqual(locales, ["zh"]);
  } finally { await f.transport.close(); f.server.close(); setDesktopLanguage(previous); }
});

test("the network side channel never sends desktop language preferences", async () => {
  const a = new PassThrough(), b = new PassThrough();
  const peer = new RemotePeer(a, b), server = new RemotePeer(b, a);
  const transport = new SshRemoteTransport(peer, () => {}, false);
  const methods: string[] = [];
  server.handle(async method => { methods.push(method); return {}; });
  transport.hello = { protocolVersion: REMOTE_PROTOCOL_VERSION, platform: "linux", arch: "x64", bundleVersion: "test", instanceId: "test", capabilities: ["desktop.language"] };
  try {
    await transport.setLanguage("zh");
    await peer.request("ping");
    assert.deepEqual(methods, ["ping"]);
  } finally { await transport.close(); server.close(); }
});

function fixture(timeout = 30_000) {
  const a = new PassThrough(); const b = new PassThrough();
  const peer = new RemotePeer(a, b, timeout); const server = new RemotePeer(b, a);
  const transport = new SshRemoteTransport(peer);
  return { peer, server, transport };
}

test("root, context and desktop file reads use bulk slots and leave inspection and control available", async () => {
  const f = fixture();
  let started = 0, aborted = 0;
  f.server.handle(async (method, _input, signal) => {
    if (method === "hello") return {};
    if (!signal) return "control";
    started++;
    await new Promise<void>(resolve => signal.addEventListener("abort", () => { aborted++; resolve(); }, { once: true }));
    return {};
  });
  try {
    await f.peer.request("hello");
    for (const source of ["fs", "workspace"]) {
      for (const op of ["readText", "readChunk", "inspect"]) {
        const query = { queryName: source + ".file." + op };
        const lane = op === "inspect" ? "normal" : "bulk";
        assert.equal(trafficLane("query", query), lane);
        assert.equal(trafficLane("query", { contextId: "ctx", input: query }), lane);
        assert.equal(trafficLane("host.call", { action: "query", input: query }), lane);
      }
    }
    const controllers = Array.from({ length: 5 }, () => new AbortController());
    const pending = controllers.map((controller, index) => {
      const query = { queryName: "workspace.file.readText", input: {} };
      const request = index === 1 ? f.peer.request("host.call", { action: "query", input: query }, undefined, controller.signal)
        : f.peer.request("query", index === 2 ? { contextId: "context", input: query } : query, undefined, controller.signal);
      return assert.rejects(request, { name: "AbortError" });
    });
    assert.equal(await f.peer.request("command", { commandName: "interaction.respond" }), "control");
    assert.equal(started, 4);
    controllers.reverse().forEach(controller => controller.abort());
    await Promise.all(pending);
    await f.peer.request("ping");
    assert.equal(started, 4);
    assert.equal(aborted, 4);
  } finally { await f.transport.close(); f.server.close(); }
});

test("frame size is checked after escaping, with explicit file errors on either direction", async () => {
  const f = fixture();
  const bytes = 8 * 1024 * 1024;
  let writes = 0;
  f.server.handle(async method => {
    if (method === "command") writes++;
    return { ok: true, result: { text: String.fromCharCode(1).repeat(bytes) } };
  });
  try {
    assert.ok(wireFrame({ text: "x".repeat(bytes) }).length > bytes);
    await assert.rejects(f.peer.request("command", { commandName: "fs.file.writeText", input: { text: '"'.repeat(bytes) } }), { reason: "fileFrameTooLarge" });
    assert.equal(writes, 0);
    const response = await f.peer.request<{ error: { reason: string } }>("query", { queryName: "workspace.file.readText" });
    assert.equal(response.error.reason, "fileFrameTooLarge");
  } finally { await f.transport.close(); f.server.close(); }
});

test("file bindings follow the installation reported by the handshake, not the authority", async () => {
  const f = fixture();
  f.server.handle(async method => method === "bootstrap" ? { authority: { authorityId: "temporary" } } : {});
  try {
    assert.equal((await f.transport.bootstrap()).fileInstallationId, undefined);
    f.transport.hello = { protocolVersion: REMOTE_PROTOCOL_VERSION, platform: "linux", arch: "x64", bundleVersion: "test", instanceId: "process", remoteTargetId: "installation" };
    assert.equal((await f.transport.bootstrap()).fileInstallationId, "installation");
  } finally { await f.transport.close(); f.server.close(); }
});

test("registering a named workspace still works when an older Host only reads path", async () => {
  const f = fixture();
  const model = { workspaces: [{ workspaceId: "old-project", name: "tools", root: "/src/tools", active: true, lastOpenedAt: "" }] };
  f.server.handle(async (method, input) => {
    assert.equal(method, "workspace.register");
    assert.equal((input as { path: string }).path, "/src/tools");
    return model;
  });
  try {
    assert.deepEqual(await f.transport.registerWorkspace("/src/tools", "Build tools"), model);
  } finally { await f.transport.close(); f.server.close(); }
});

test("one missed heartbeat pauses writes but a response recovers without killing the transport", async () => {
  const f = fixture();
  let checks = 0;
  const health: boolean[] = [];
  f.server.handle(async () => ++checks === 1 ? new Promise(() => {}) : {});
  const recovered = new Promise<void>(resolve => f.transport.onHealth(value => { health.push(value); if (value) resolve(); }));
  f.transport.startHealthChecks({ intervalMs: 5, timeoutMs: 15, missedChecks: 2 });
  const guard = setTimeout(() => { f.peer.close(new Error("health test timeout")); }, 1_000);
  try { await recovered; assert.deepEqual(health, [false, true]); await f.peer.request("ping"); }
  finally { clearTimeout(guard); await f.transport.close(); f.server.close(); }
});

test("a stalled Host closes only its control channel after bounded missed checks", async () => {
  const f = fixture();
  f.server.handle(async () => new Promise(() => {}));
  let checks = 0;
  f.transport.onHealth(() => { checks++; });
  const stopped = new Promise<Error>(resolve => f.transport.onDisconnect(resolve));
  f.transport.startHealthChecks({ intervalMs: 5, timeoutMs: 15, missedChecks: 2 });
  const guard = setTimeout(() => f.peer.close(new Error("health test timeout")), 1_000);
  try { assert.match((await stopped).message, /missed consecutive/); assert.equal(checks, 1); }
  finally { clearTimeout(guard); await f.transport.close(); f.server.close(); }
});

test("a timed-out mutation probes health without retrying that mutation", async () => {
  const f = fixture(15);
  let writes = 0; let pings = 0;
  f.server.handle(async method => { if (method === "command") { writes++; return new Promise(() => {}); } pings++; return {}; });
  f.transport.startHealthChecks({ intervalMs: 1_000, timeoutMs: 15, missedChecks: 2 });
  try {
    await assert.rejects(f.peer.request("command", {}), /not retried/);
    await delay(5);
    assert.equal(writes, 1); assert.equal(pings, 1);
    await f.peer.request("ping");
  } finally { await f.transport.close(); f.server.close(); }
});

function childProcessFixture() {
  const child = Object.assign(new EventEmitter(), { stdout: new PassThrough(), stdin: new PassThrough(), stderr: new PassThrough(), exitCode: null as number | null, kill: (_signal?: string) => true });
  child.kill = () => { setImmediate(() => { child.exitCode = 1; child.emit("close", 1); }); return true; };
  return child;
}

test("password handshake errors preserve the safe SSH reason even when stderr arrives after EOF", async () => {
  const child = childProcessFixture();
  const spawnProcess = (() => { setImmediate(() => { child.stdout.end(); setImmediate(() => { child.stderr.write("Permission denied (password).\n"); child.stderr.end(); child.exitCode = 255; child.emit("close", 255); }); }); return child; }) as unknown as typeof spawn;
  await assert.rejects(SshRemoteTransport.connect({ connection: { host: "example.invalid", user: "test", authMode: "password" }, authentication: { request: () => ({ env: {}, dispose: () => {} }), close: async () => {} }, shell: "posix", executable: "node", args: [], expectedPlatform: "linux", spawnProcess, sshExecutable: "ssh" }), /authentication was rejected/);
});

test("closing a connected transport waits for its SSH child to exit", async () => {
  const child = childProcessFixture();
  const server = new RemotePeer(child.stdin, child.stdout);
  server.handle(async () => ({ protocolVersion: REMOTE_PROTOCOL_VERSION, platform: "linux", arch: "x64", bundleVersion: "bundle", instanceId: "host" }));
  let released = false;
  child.kill = () => { setTimeout(() => { released = true; child.exitCode = 0; child.emit("close", 0); }, 15); return true; };
  const transport = await SshRemoteTransport.connect({ connection: { host: "example.invalid" }, shell: "posix", executable: "node", args: [], expectedPlatform: "linux", spawnProcess: (() => child) as unknown as typeof spawn, sshExecutable: "ssh" });
  await transport.close(); assert.equal(released, true); server.close();
});
