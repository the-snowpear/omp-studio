import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, writeFile, rm, readFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { once } from "node:events";
import { WebSocket } from "ws";
import type { ClientEvent, ClientTransport, PublicAuthorityIdentity, RuntimeInstallState, SessionId, WorkspaceId } from "@omp-studio/client-contract";
import { StudioClientImpl } from "@omp-studio/client";
import { StudioHostClientFacade, createDefaultHostDiagnosticsFactory } from "@omp-studio/host-client-api";
import type { CatalogChangeEvent, HostBackend } from "@omp-studio/studio-host";
import { startWebServer, lanAddresses } from "../src/web/server.js";
import { request as httpsRequest } from "node:https";
import { HostControl } from "../src/web/control.js";
import { SharedTerminals } from "../src/web/terminals.js";
import type { PtyProcess } from "../src/terminal-pty.js";

test("paired devices survive Host restart, transfer control and revoke a live connection", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "studio-web-"));
  await writeFile(
    join(directory, "web.html"),
    "<!doctype html><title>Workbench</title>",
  );
  let commands = 0;
  let readStarted!: (signal: AbortSignal) => void;
  const signalSeen = new Promise<AbortSignal>(resolve => { readStarted = resolve; });
  const host = {
    bootstrap: async () => ({ contractVersion: 2 }),
    query: async (request: { queryName: string }, signal: AbortSignal) => {
      if (request.queryName === "workspace.file.readText") {
        readStarted(signal);
        await new Promise<void>(resolve => signal.addEventListener("abort", () => resolve(), { once: true }));
      }
      return { ok: true };
    },
    command: async () => {
      commands++;
      return { status: "accepted" };
    },
    subscribe: () => () => {},
    close: async () => {},
  } as unknown as ClientTransport;
  const control = new HostControl();
  const terminals = new SharedTerminals(async () => directory, {
    spawn: () => {
      throw new Error("No terminal needed");
    },
  });
  const options = {
    host,
    control,
    terminals,
    stateDirectory: directory,
    rendererDirectory: directory,
  };
  let server = await startWebServer(options);
  t.after(async () => {
    await server.close();
    terminals.close();
    await rm(directory, { recursive: true, force: true });
  });
  const pair = async (name: string) => {
    server.adapter.rotatePairingCode();
    const response = await fetch(`${server.origin}/api/v1/pair`, {
      method: "POST",
      headers: { Origin: server.origin, "content-type": "application/json" },
      body: JSON.stringify({ code: server.adapter.pairingCode, name }),
    });
    assert.equal(response.status, 200);
    assert.match(response.headers.get("set-cookie")!, /^studio_web_/);
    const { csrf } = (await response.json()) as { csrf: string };
    return {
      Cookie: response.headers.get("set-cookie")!.split(";")[0]!,
      "X-Studio-CSRF": csrf,
      Origin: server.origin,
      "content-type": "application/json",
    };
  };
  const first = await pair("Laptop"),
    second = await pair("Phone");
  const boot = await fetch(`${server.origin}/api/v1/bootstrap`, {
    headers: { Cookie: first.Cookie, Origin: server.origin },
  });
  assert.equal(boot.status, 200);
  const baseline = await boot.json() as { fileInstallationId?: string; surface?: unknown };
  assert.ok(baseline.fileInstallationId);
  assert.deepEqual(baseline.surface, {
    terminalAttach: true,
    fileReveal: false,
    previewInput: false,
    openExternal: true,
  });
  const post = (
    headers: Record<string, string>,
    path: string,
    body: unknown = {},
  ) =>
    fetch(`${server.origin}${path}`, {
      method: "POST",
      headers: { ...headers, Origin: server.origin },
      body: JSON.stringify(body),
    });
  const controller = new AbortController();
  const flight = fetch(`${server.origin}/api/v1/query`, {
    method: "POST", headers: first, signal: controller.signal, body: JSON.stringify({ queryName: "workspace.file.readText", input: {} }),
  });
  const observed = await signalSeen;
  assert.ok(observed);
  const cancelled = new Promise<void>(resolve => observed.addEventListener("abort", () => resolve(), { once: true }));
  controller.abort();
  await assert.rejects(flight, { name: "AbortError" });
  await cancelled;
  assert.equal(observed.aborted, true);
  const taken = (await (await post(first, "/api/web/control")).json()) as {
    version: string;
    deviceId: string;
  };
  assert.equal(
    (
      await post(
        { ...first, "X-Studio-Control": taken.version },
        "/api/v1/command",
        { commandName: "session.send" },
      )
    ).status,
    202,
  );
  const upload = { queryName: "composer.attachment.import", input: { name: "paste.md" } };
  const owner = { ...first, "X-Studio-Control": taken.version };
  assert.equal((await post(owner, "/api/v1/query", upload)).status, 200);
  const next = (await (await post(second, "/api/web/control")).json()) as {
    version: string;
  };
  assert.equal((await post(owner, "/api/v1/query", upload)).status, 409);
  assert.equal((await post(owner, "/api/v1/query", { queryName: "composer.preferences.get", input: {} })).status, 200);
  assert.equal(
    (
      await post(
        { ...first, "X-Studio-Control": taken.version },
        "/api/v1/command",
        { commandName: "session.send" },
      )
    ).status,
    409,
  );
  assert.equal(commands, 1);
  assert.equal((await post(first, "/api/v1/command", {
    commandName: "session.resume", input: { threadId: "existing-thread" },
  })).status, 202);
  assert.equal((await post(first, "/api/v1/command", {
    commandName: "session.resume", input: { threadId: "existing-thread", model: "different-model" },
  })).status, 409);
  assert.equal(commands, 2);
  const input = { sessionId: "active", operationId: "16108f65-a1be-4db0-86bd-51bb84fc1332" };
  assert.equal((await post(first, "/api/v1/command", {
    commandName: "worktrees.session.create.status", input,
  })).status, 202);
  assert.equal((await post(first, "/api/v1/command", {
    commandName: "worktrees.session.create.cancel", input,
  })).status, 409);
  assert.equal(commands, 3);
  const socket = new WebSocket(
    `${server.origin.replace("http:", "ws:")}/api/web/events`,
    { headers: { Cookie: first.Cookie, Origin: server.origin } },
  );
  await once(socket, "open");
  const closed = once(socket, "close");
  await post(
    { ...second, "X-Studio-Control": next.version },
    "/api/web/devices/revoke",
    { id: taken.deviceId },
  );
  await closed;
  assert.equal(server.adapter.devices().length, 1);
  const saved = await readFile(
    join(directory, "web", "local-devices.json"),
    "utf8",
  );
  assert.ok(!saved.includes(second.Cookie.split("=")[1]!));
  await server.close();
  server = await startWebServer(options);
  const restored = await fetch(`${server.origin}/api/v1/session`, {
    headers: { Cookie: second.Cookie, "Sec-Fetch-Site": "same-origin" },
  });
  assert.equal(restored.status, 200);
  const restartedBoot = await fetch(`${server.origin}/api/v1/bootstrap`, {
    headers: { Cookie: second.Cookie, Origin: server.origin },
  });
  assert.equal((await restartedBoot.json() as { fileInstallationId?: string }).fileInstallationId, baseline.fileInstallationId);
  const revoked = await fetch(`${server.origin}/api/v1/session`, {
    headers: { Cookie: first.Cookie, "Sec-Fetch-Site": "same-origin" },
  });
  assert.equal(revoked.status, 401);
  assert.equal(
    (
      await fetch(`${server.origin}/`, {
        headers: { Host: new URL(server.origin).host },
      })
    ).status,
    200,
  );
});

test("shared terminal survives a view detach and another view can continue the same process", async () => {
  let onData: (value: string) => void = () => {};
  const writes: string[] = [];
  let killed = 0;
  const proc: PtyProcess = {
    write: (data) => {
      writes.push(data);
    },
    resize: () => {},
    kill: () => {
      killed++;
    },
    onData: (listener) => {
      onData = listener;
    },
    onExit: () => {},
  };
  const terminals = new SharedTerminals(async () => tmpdir(), {
    spawn: () => proc,
  });
  const terminal = await terminals.create({ cols: 80, rows: 24, sessionId: "previous-conversation" });
  const first = terminals.subscribe(() => {});
  onData("before detach\r\n");
  first();
  await new Promise((done) => setTimeout(done, 30));
  assert.equal(killed, 0);
  assert.match(terminals.list()[0]!.output, /before detach/);
  const before = terminals.list()[0]!;
  terminals.rebind({ ids: [terminal.id], sessionId: "next-conversation" });
  const rebound = terminals.list()[0]!;
  assert.equal(rebound.sessionId, "next-conversation");
  assert.equal(rebound.id, before.id);
  assert.equal(rebound.sequence, before.sequence);
  assert.equal(rebound.output, before.output);
  assert.equal(rebound.cwd, before.cwd);
  assert.equal(killed, 0);
  terminals.write({ id: terminal.id, data: "echo resumed\r" });
  assert.deepEqual(writes, ["echo resumed\r"]);
  terminals.close();
  assert.equal(killed, 1);
});

test("LAN workbench authenticates with its exported CA and issues a Secure pairing cookie", async (t) => {
  const ip = lanAddresses()[0];
  if (!ip) {
    t.skip("No LAN interface is available");
    return;
  }
  const directory = await mkdtemp(join(tmpdir(), "studio-web-tls-"));
  await writeFile(
    join(directory, "web.html"),
    "<!doctype html><title>Secure workbench</title>",
  );
  const host = {
    bootstrap: async () => ({ contractVersion: 2 }),
    subscribe: () => () => {},
  } as unknown as ClientTransport;
  const terminals = new SharedTerminals(async () => directory, {
    spawn: () => {
      throw new Error("No terminal needed");
    },
  });
  const server = await startWebServer({
    host,
    terminals,
    control: new HostControl(),
    stateDirectory: directory,
    rendererDirectory: directory,
    ip,
  });
  t.after(async () => {
    await server.close();
    terminals.close();
    await rm(directory, { recursive: true, force: true });
  });
  const material = JSON.parse(
    await readFile(join(directory, "web/mobile-https.json"), "utf8"),
  ) as { authority: string };
  const request = (
    path: string,
    body?: string,
  ): Promise<{
    status: number;
    headers: import("node:http").IncomingHttpHeaders;
    body: string;
  }> =>
    new Promise((resolve, reject) => {
      const req = httpsRequest(
        server.origin + path,
        {
          ca: material.authority,
          method: body ? "POST" : "GET",
          headers: {
            Origin: server.origin,
            "content-type": "application/json",
          },
        },
        (response) => {
          let text = "";
          response.setEncoding("utf8");
          response.on("data", (chunk) => {
            text += chunk;
          });
          response.on("end", () =>
            resolve({
              status: response.statusCode!,
              headers: response.headers,
              body: text,
            }),
          );
        },
      );
      req.on("error", reject);
      req.end(body);
    });
  assert.equal((await request("/")).status, 200);
  const paired = await request(
    "/api/v1/pair",
    JSON.stringify({ code: server.adapter.pairingCode, name: "LAN device" }),
  );
  assert.equal(paired.status, 200);
  assert.match(paired.headers["set-cookie"]![0]!, /; Secure/);
  assert.ok(server.fingerprint);
});

test("mixed-version Web session: concurrent new and legacy tabs sharing session.view avoid cursor gap and legacy rerenders", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "studio-web-mixed-"));
  await writeFile(join(directory, "web.html"), "<!doctype html><title>Workbench</title>");

  let emitCatalogChange: ((change: CatalogChangeEvent) => void) | undefined;
  let emitResidents: ((model: import("@omp-studio/client-contract").ResidentsReadModel) => void) | undefined;

  const sharedView = new StudioHostClientFacade({
    authority: {
      authorityId: "web-auth" as PublicAuthorityIdentity["authorityId"],
      authorityEpoch: 4 as PublicAuthorityIdentity["authorityEpoch"],
    },
    platform: "win32",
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

  const terminals = new SharedTerminals(async () => directory, {
    spawn: () => { throw new Error("No terminal needed"); },
  });
  const server = await startWebServer({
    host: sharedView,
    openView: async () => sharedView,
    control: new HostControl(),
    terminals,
    stateDirectory: directory,
    rendererDirectory: directory,
  });
  t.after(async () => {
    await server.close();
    await sharedView.close();
    terminals.close();
    await rm(directory, { recursive: true, force: true });
  });

  server.adapter.rotatePairingCode();
  const paired = await fetch(`${server.origin}/api/v1/pair`, {
    method: "POST",
    headers: { Origin: server.origin, "content-type": "application/json" },
    body: JSON.stringify({ code: server.adapter.pairingCode, name: "Shared Browser" }),
  });
  assert.equal(paired.status, 200);
  const cookie = paired.headers.get("set-cookie")!.split(";")[0]!;

  const wsBase = server.origin.replace("http:", "ws:");
  // Legacy tab: connects without ?historyEvents=1 and never sends historyEvents: true.
  const oldTab = new WebSocket(`${wsBase}/api/v1/events`, {
    headers: { Cookie: cookie, Origin: server.origin },
  });
  // Modern tab: connects with ?historyEvents=1 and sends { scope, historyEvents: true }.
  const newTab = new WebSocket(`${wsBase}/api/v1/events?historyEvents=1`, {
    headers: { Cookie: cookie, Origin: server.origin },
  });
  const oldFrames: Array<Record<string, unknown>> = [];
  const newFrames: Array<Record<string, unknown>> = [];
  oldTab.on("message", (raw) => oldFrames.push(JSON.parse(String(raw)) as Record<string, unknown>));
  newTab.on("message", (raw) => newFrames.push(JSON.parse(String(raw)) as Record<string, unknown>));
  t.after(() => { oldTab.close(); newTab.close(); });

  await Promise.all([once(oldTab, "open"), once(newTab, "open")]);
  newTab.send(JSON.stringify({ scope: { scope: "all" }, historyEvents: true }));

  const waitUntil = async (predicate: () => boolean) => {
    const deadline = Date.now() + 3_000;
    while (!predicate()) {
      if (Date.now() > deadline) throw new Error("Timed out waiting for WebSocket frames");
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
  };

  await waitUntil(() => oldFrames.some((f) => f.kind === "mobile.ready") && newFrames.some((f) => f.kind === "events.ready"));
  assert.equal(oldFrames.some((f) => f.kind === "events.ready"), false, "legacy tab must never receive unknown events.ready frame");

  // Feed received events into two independent StudioClientImpl reducers to verify 0 cursor gap!
  const makeClient = async (frames: Array<Record<string, unknown>>) => {
    let listener: ((event: ClientEvent) => void) | undefined;
    const client = new StudioClientImpl({
      bootstrap: async () => await sharedView.bootstrap(),
      query: async (req) => await sharedView.query(req),
      command: async (req) => await sharedView.command(req),
      subscribe: (_scope, cb) => { listener = cb; return () => { listener = undefined; }; },
      close: async () => {},
    });
    await client.bootstrap();
    return {
      client,
      drain(fromIndex: number) {
        for (let i = fromIndex; i < frames.length; i += 1) {
          const frame = frames[i]!;
          if (frame.kind === "mobile.ready" || frame.kind === "events.ready") continue;
          listener?.(frame as unknown as ClientEvent);
        }
        return frames.length;
      },
    };
  };

  const oldClient = await makeClient(oldFrames);
  const newClient = await makeClient(newFrames);
  t.after(async () => { await oldClient.client.close(); await newClient.client.close(); });
  let oldIdx = oldFrames.length;
  let newIdx = newFrames.length;

  const oldEntitiesBefore = oldClient.client.getState().entities;
  let newShellWakeups = 0;
  newClient.client.onState(() => { newShellWakeups += 1; });

  // 1) Catalog change while BOTH tabs are open:
  //    New tab gets `history.changed`, old tab gets same-cursor `state.changed`.
  emitCatalogChange?.({
    globalRevision: 1,
    workspaceId: "ws-1",
    workspaceRevision: 2,
    detailsRevision: 1,
    sessionIds: ["sess-1"],
    reason: "title",
  });
  await waitUntil(() => oldFrames.length > oldIdx && newFrames.length > newIdx);
  const oldChangeFrame = oldFrames[oldIdx]!;
  const newChangeFrame = newFrames[newIdx]!;
  assert.equal(newChangeFrame.kind, "history.changed");
  assert.equal(oldChangeFrame.kind, "state.changed");
  assert.equal(oldChangeFrame.cursor, newChangeFrame.cursor);

  oldIdx = oldClient.drain(oldIdx);
  newIdx = newClient.drain(newIdx);
  assert.equal(oldClient.client.getState().entities, oldEntitiesBefore, "legacy tab entities must not change");
  assert.equal(oldClient.client.getState().connection.resyncRequired, false);
  assert.equal(newClient.client.getState().connection.resyncRequired, false);
  assert.equal(newShellWakeups, 0, "new tab shell state listeners must not wake on history.changed");

  // 2) Subsequent residents.changed advances both tabs with 0 cursor gap.
  emitResidents?.({
    residents: [{
      sessionId: "sess-1" as SessionId,
      workspaceId: "ws-1" as WorkspaceId,
      phase: "running",
      pendingMessages: 0,
      lastActivityAt: "2026-08-23T00:05:00.000Z",
    }],
    generatedAt: "2026-08-23T00:05:00.000Z",
  });
  await waitUntil(() => oldFrames.length > oldIdx && newFrames.length > newIdx);
  oldIdx = oldClient.drain(oldIdx);
  newIdx = newClient.drain(newIdx);
  assert.equal(oldClient.client.getState().connection.resyncRequired, false);
  assert.equal(newClient.client.getState().connection.resyncRequired, false);

  // 3) Close new tab -> subsequent catalog change emits NOTHING to old tab!
  const closedNew = once(newTab, "close");
  newTab.close();
  await closedNew;
  await new Promise((resolve) => setTimeout(resolve, 30));
  const countBeforeSecondChange = oldFrames.length;
  emitCatalogChange?.({
    globalRevision: 2,
    workspaceId: "ws-1",
    workspaceRevision: 3,
    detailsRevision: 1,
    sessionIds: ["sess-1"],
    reason: "updated",
  });
  await new Promise((resolve) => setTimeout(resolve, 40));
  assert.equal(oldFrames.length, countBeforeSecondChange, "old tab receives zero frames once no new tab is subscribed");
});
