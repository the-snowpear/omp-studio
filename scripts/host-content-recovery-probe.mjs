// Run after check --production. Use the real bundled private Host and
// the Renderer authority observer, with two synthetic offline chat sessions.
// Faults here target only the authenticated Host of this disposable profile.
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { fileURLToPath, pathToFileURL } from "node:url";
import { join, relative } from "node:path";
import { build } from "esbuild";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
const repository = fileURLToPath(new URL("../", import.meta.url));
const scratch = join(repository, "tmp");
await mkdir(scratch, { recursive: true });
const base = await mkdtemp(join(scratch, "resume-"));
const source = join(base, "agent", "sessions", "--archive--");
await mkdir(source, { recursive: true });
Object.assign(process.env, {
  APPDATA: base,
  LOCALAPPDATA: base,
  HOME: base,
  USERPROFILE: base,
  XDG_CONFIG_HOME: base,
  OMP_AGENT_DIR: join(base, "agent"),
  OMP_STUDIO_HOST_MODE: "exclusive",
});
const { CHAT_WORKSPACE_ID: workspaceId } = await import("@omp-studio/client-contract");
const { StudioClientImpl } = await import("@omp-studio/client");
const { createSharedDesktopHostFactory } = await import("../apps/desktop/dist/src/web/client.js");
const { desktopPaths } = await import("../apps/desktop/dist/src/platform/desktop-paths.js");
const state = desktopPaths().stateRoot;
assert.ok(!relative(base, state).startsWith("..") && state.startsWith(base));
const cwd = join(state, "chat", "work");
await mkdir(cwd, { recursive: true });
await build({
  absWorkingDir: repository,
  entryPoints: ["apps/renderer/src/conversationWorkspace/projectReads.ts"],
  outfile: join(base, "observer.mjs"),
  format: "esm",
  bundle: true,
  platform: "node",
  packages: "external",
  define: { "import.meta.env.DEV": "false" },
});
const { bindConnectionReads, onAuthorityReset } = await import(pathToFileURL(join(base, "observer.mjs")));
const sessionId = "archive-first",
  itemId = "m1";
const text = '中文🧶\n\\"'.repeat(324000);
const timestamp = "2026-08-16T10:00:00.000Z";
const makeFile = async (sessionId, text) => {
  const session = {
    type: "session",
    version: 3,
    id: sessionId,
    cwd,
    timestamp,
    studioSessionKind: "chat",
    studioOrigin: "studio-host",
  };
  const row = { type: "message", id: itemId, parentId: null, timestamp, message: { role: "user", content: text } };
  await writeFile(
    join(source, "2026-08-16T10-00-00-000Z_" + sessionId + ".jsonl"),
    [session, row].map((x) => JSON.stringify(x)).join("\n") + "\n",
  );
};
await makeFile(sessionId, text);
await makeFile("other", "unrelated");
await writeFile(join(base, "web.html"), "<!doctype html><title>test</title>");
const entry = join(repository, "apps/desktop/dist/web-host/host.mjs");
const factory = createSharedDesktopHostFactory({ entry, executable: process.execPath, rendererDirectory: base, port: 0 });
const desktop = await factory.create();
const link = await factory.connection();
const root = new StudioClientImpl(desktop.transport);
const clients = [root];
const next = (client) =>
  new Promise((done, reject) => {
    let lost = false;
    const timer = setTimeout(() => {
      off();
      reject(Error("reconnection did not finish"));
    }, 35000);
    const off = client.onState(({ connection }) => {
      lost ||= connection.resyncRequired;
      if (lost && !connection.resyncRequired && connection.phase === "bootstrapped") {
        clearTimeout(timer);
        off();
        done();
      }
    });
  });
const hash = (body) => createHash("sha256").update(body).digest("hex");
try {
  await root.bootstrap();
  const first = await root.openContext({ workspaceId, sessionId }),
    other = await root.openContext({ workspaceId, sessionId: "other" });
  clients.push(first, other);
  await Promise.all([first.bootstrap(), other.bootstrap()]);
  bindConnectionReads(first, root);
  const page = await first.query("session.transcript.readPage", { sessionId });
  const deferred = page.items[0].content[0].omissions.text;
  assert.equal(deferred.state, "deferred");
  let cursor = await first.query("session.transcript.readBlock", {
    sessionId,
    ref: deferred.ref.ref,
    version: deferred.ref.version,
    offset: 0,
  });
  let body = cursor.text;
  let chunks = 1;
  console.log("first deferred read", Buffer.byteLength(body), deferred.ref.totalBytes);
  const seen = [];
  // Keep this listener on the original logical client throughout both faults.
  // Start the next read directly in the callback, even if a sibling view is
  // still binding its physical context.
  const off = onAuthorityReset(first, (event) => {
    const previous = cursor;
    const resume = first.query("session.transcript.readBlock", {
      sessionId,
      relocate: { itemId, blockIndex: 0, part: "text", previousVersion: previous.version },
      offset: previous.nextOffset,
    });
    void resume.catch(() => {});
    seen.push({ reason: event.reason, generation: event.generation, resume });
  });
  for (const fault of ["pipe", "kill"]) {
    const prior = {
      epoch: link.authorityEpoch,
      pid: link.pid,
      instance: link.instanceId,
      offset: cursor.nextOffset,
      ref: cursor.ref,
    };
    const recovered = Promise.all(clients.map(next));
    const start = performance.now();
    if (fault === "pipe") link.peer.close();
    else {
      assert.equal((await link.call("status")).origin, "");
      assert.notEqual(link.pid, process.pid);
      assert.ok(link.pid > 0);
      const endpoint = await link.call("identity");
      assert.equal(endpoint.authorityEpoch, prior.epoch);
      assert.equal(endpoint.instanceId, prior.instance);
      assert.equal(endpoint.pid, prior.pid);
      assert.equal(endpoint.pid, link.pid);
      process.kill(link.pid, "SIGKILL");
    }
    await recovered;
    assert.equal(seen.length, fault === "pipe" ? 1 : 2);
    const [data, otherPage] = await Promise.all([
      seen.at(-1).resume,
      other.query("session.transcript.readPage", { sessionId: "other" }),
    ]);
    assert.equal(otherPage.items[0].content[0].text, "unrelated");
    assert.equal(data.offset, prior.offset);
    assert.equal(data.version, cursor.version);
    assert.equal(seen.at(-1).reason, fault === "pipe" ? "reconnected" : "epoch");
    assert.equal(prior.epoch === link.authorityEpoch, fault === "pipe");
    assert.equal(prior.instance === link.instanceId, fault === "pipe");
    if (fault === "kill") {
      assert.notEqual(prior.ref, data.ref);
      await assert.rejects(
        first.query("session.transcript.readBlock", {
          sessionId,
          ref: prior.ref,
          version: data.version,
          offset: prior.offset,
        }),
        { code: "CURSOR_STALE" },
      );
    }
    body += data.text;
    cursor = data;
    chunks++;
    console.log(
      "resume",
      fault,
      "elapsed",
      +(performance.now() - start).toFixed(2),
      "position",
      prior.offset,
      "event",
      seen.at(-1).reason,
      "generation",
      seen.at(-1).generation,
    );
  }
  off();
  while (cursor.nextOffset) {
    assert.equal(cursor.nextOffset, Buffer.byteLength(body));
    cursor = await first.query("session.transcript.readBlock", {
      sessionId,
      ref: cursor.ref,
      version: cursor.version,
      offset: cursor.nextOffset,
    });
    body += cursor.text;
    chunks++;
  }
  assert.equal(hash(text), hash(body));
  console.log("complete", chunks, Buffer.byteLength(body), "bytes, matching SHA-256, authority resets", seen.length);
} finally {
  await Promise.allSettled(
    clients
      .slice()
      .reverse()
      .map((c) => c.close()),
  );
  await desktop.shutdown();
}
// The shared cache intentionally retains idle listeners for thirty seconds.
process.exit(0);
