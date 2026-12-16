/**
 * Phase 4 uses the shipped catalog worker, query facade and RemotePeer. The
 * Phase 0 prototype remains a separate control, never reported as a live read.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import fsp from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import { cpus } from "node:os";
import { join } from "node:path";
import { performance } from "node:perf_hooks";
import { pathToFileURL } from "node:url";
import { build } from "esbuild";
import { MemoryClientTransport, StudioClientImpl } from "@omp-studio/client";
import { contractFixtures } from "@omp-studio/testkit";
import { SessionCatalogIndex } from "../packages/studio-host/dist/src/session-catalog-index.js";
import { HistoryFacade } from "../packages/host-client-api/dist/src/facade/history.js";
import { HostEventBus } from "../packages/host-client-api/dist/src/events.js";
import { RemotePeer } from "../apps/desktop/dist/src/remote/wire.js";

const BUDGET = 256 * 1024;
const REPEATS = 3;
const authority = { authorityId: "benchmark", authorityEpoch: 1 };
const bundleOptions = {
  platform: "browser", bundle: true, minify: true, jsx: "automatic",
  define: { "process.env.NODE_ENV": '"production"', "import.meta.env.BASE_URL": '"/"',
    "import.meta.env.DEV": "false", "import.meta.env.PROD": "true", "import.meta.hot": "undefined" },
};

async function bundleRenderer(root) {
  const result = await build({
    ...bundleOptions,
    entryPoints: [join(root, "apps/renderer/src/test/sidebar-directory-perf.tsx")],
    write: false, format: "iife",
    outfile: "directory-bench.js", loader: { ".png": "dataurl" },
  });
  return {
    js: result.outputFiles.find(file => file.path.endsWith(".js")).text,
    css: result.outputFiles.find(file => file.path.endsWith(".css")).text,
  };
}

async function bundleController({ root, workDir }) {
  const outfile = join(workDir, "controller.mjs");
  await build({ ...bundleOptions, format: "esm", outfile,
    entryPoints: [join(root, "apps/renderer/src/sidebar/directory/targetController.ts")] });
  return (await import(pathToFileURL(outfile).href)).TargetDirectoryController;
}

function createReader(corpus, dbPath) {
  const { sessionsRoot, agentDir, archiveRoot, workspaces } = corpus;
  const index = new SessionCatalogIndex({
    sessionsRoot, agentDir, archiveRoot, cacheDbPath: dbPath, hasExclusiveAuthorityLock: true,
    includeCliSessions: true, watch: false,
  });
  const roots = new Map(workspaces.map(ws => [ws.workspaceId, ws.cwd]));
  const catalog = {
    directoryIndex: input => index.queryDirectoryIndex({ ...input, cwd: roots.get(input.workspaceId) }),
    directoryDetails: input => index.queryDirectoryDetails({ ...input, cwd: roots.get(input.workspaceId) }),
  };
  const facade = new HistoryFacade({ options: { catalog, authority } });
  // The idle worker and its exit timer are intentionally unref'd in a Host.
  // This standalone CLI has no IPC server keeping Node alive during disposal.
  async function close() {
    const timer = setTimeout(() => { throw new Error("Catalog disposal timed out"); }, 30_000);
    try { await index.dispose(); } finally { clearTimeout(timer); }
  }
  return { index, query: request => facade.query(request), close };
}

async function readProject(query, workspaceId) {
  const start = performance.now();
  let pages = 0, bytes = 0, maxBytes = 0, cursor, snapshotId, revision, details;
  const rows = [];
  do {
    const input = { workspaceId, status: "active", ...(cursor && { cursor, snapshotId }) };
    const { result } = await query({ queryName: "history.directoryIndex", input });
    if (pages === 0) {
      snapshotId = result.snapshotId;
      revision = result.workspaceRevision;
      details = result.detailsRevision;
    }
    assert.equal(result.workspaceId, workspaceId);
    assert.equal(result.authorityId, authority.authorityId);
    assert.equal(result.authorityEpoch, authority.authorityEpoch);
    if (result.nextCursor) assert.ok(result.snapshotId && result.snapshotId === snapshotId);
    assert.equal(result.workspaceRevision, revision);
    assert.equal(result.detailsRevision, details);
    const size = Buffer.byteLength(JSON.stringify(result));
    assert.ok(size <= BUDGET, `directoryIndex page is ${size} bytes`);
    maxBytes = Math.max(maxBytes, size);
    bytes += size;
    rows.push(...result.entries);
    pages++;
    cursor = result.nextCursor;
    if (!cursor) assert.equal(rows.length, result.totalSessions);
  } while (cursor);
  return { ms: performance.now() - start, pages, bytes, maxBytes, revision, rows };
}

async function readDetails(query, workspaceId, sessionId) {
  const start = performance.now();
  let branches = 0, cursor;
  do {
    const input = { workspaceId, sessionIds: [sessionId], ...(cursor && { branchCursor: cursor }) };
    const { result } = await query({ queryName: "history.directoryDetails", input });
    assert.ok(Buffer.byteLength(JSON.stringify(result)) <= BUDGET);
    const row = result.rows[0];
    branches += row.branches.length;
    cursor = row.nextBranchCursor;
  } while (cursor);
  return { branches, ms: performance.now() - start };
}

async function readAll(query, corpus) {
  const start = performance.now();
  const results = await Promise.all(corpus.workspaces.map(ws => readProject(query, ws.workspaceId)));
  const ms = performance.now() - start;
  assert.equal(results.reduce((sum, item) => sum + item.rows.length, 0), corpus.manifest.length);
  const rows = results[0].rows;
  const deep = rows.filter(row => row.sessionId.startsWith("sess-deep-0-"));
  assert.equal(deep.length, 8);
  assert.equal(deep.filter(row => row.parentSessionId).length, 7);
  const giant = rows.find(row => row.sessionId.startsWith("sess-giant-root-"));
  const details = await readDetails(query, corpus.workspaces[0].workspaceId, giant.sessionId);
  assert.equal(details.branches, 100);
  return { ms, detailsMs: details.ms, projectMs: results[0].ms, pages: results.reduce((sum, r) => sum + r.pages, 0) };
}

async function withPeer(query, rtt, pipePair, task) {
  const pipe = pipePair(rtt);
  const client = new RemotePeer(pipe.clientInput, pipe.clientOutput, 30_000);
  const server = new RemotePeer(pipe.serverInput, pipe.serverOutput, 30_000);
  server.handle(async (method, input) => method === "hello" ? { ok: true } : query(input));
  try {
    await client.request("hello", { protocolVersion: 3 });
    return await task(request => client.request("query", request), client, server);
  } finally {
    client.close();
    server.close();
  }
}

async function appendTurn(index, row) {
  const timestamp = new Date(Math.max(Date.now(), Date.parse(row.lastActiveAt) + 1)).toISOString();
  const id = `user-${timestamp}`;
  await fsp.appendFile(row.file, JSON.stringify({
    type: "message", id, parentId: row.leafId, timestamp, message: { role: "user", content: "后续消息" },
  }) + "\n");
  row.leafId = id;
  row.lastActiveAt = timestamp;
  index.notifyMutated({ sessionId: row.id, cwd: row.cwd, reason: "updated" });
  await index.flush();
}

// Count the actual JSONL files touched during a single hot update. This probe
// lives in the standalone benchmark process and is removed before the next run.
async function countIo(task) {
  const reads = new Set(), stats = new Set(), restore = [];
  function track(owner, key, files) {
    const original = owner[key];
    owner[key] = function (name, ...args) {
      if (String(name).endsWith(".jsonl")) files.add(String(name));
      return original.call(this, name, ...args);
    };
    restore.push(() => { owner[key] = original; });
  }
  track(fsp, "open", reads);
  track(fs, "createReadStream", reads);
  track(fsp, "lstat", stats);
  syncBuiltinESMExports();
  try {
    const result = await task();
    return { ...result, diskFileStats: stats.size, diskFileReads: reads.size };
  } finally {
    for (const reset of restore) reset();
    syncBuiltinESMExports();
  }
}

/** Drive the same directory consumer as the workbench. Count at the transport
 * boundary, after its initial read. A continuation is a trip, not a new read. */
async function singleSend(reader, corpus, pipePair, TargetDirectoryController) {
  const row = corpus.manifest.at(-1);
  return withPeer(reader.query, 0, pipePair, async (request, peer, server) => {
    const bus = new HostEventBus(authority.authorityEpoch, () => new Date().toISOString(), () => ({}));
    let logicalQueries = 0, ipcRoundTrips = 0, semanticPushEvents = 0;
    const transport = new MemoryClientTransport({
      bootstrap: () => ({ ...contractFixtures.bootstrap, cursor: bus.currentCursor(), historyDirectory: true,
        authority, residents: { residents: [], generatedAt: new Date().toISOString() } }),
      query: async query => {
        if (query.queryName === "conversation.outbox.get") return { ok: true, queryName: query.queryName, result: [] };
        ipcRoundTrips++;
        if (!query.input.cursor && !query.input.branchCursor) logicalQueries++;
        return request(query);
      },
    });
    const client = new StudioClientImpl(transport);
    const controller = new TargetDirectoryController(null, { language: "zh" });
    const projects = corpus.workspaces.map(({ workspaceId, name }) => controller.project({ workspaceId, name }));
    const project = controller.getProject(row.workspaceId);
    const siblings = projects.filter(store => store !== project);
    const siblingCount = () => siblings.reduce((sum, store) => sum + store.recomputations, 0);
    const offCatalog = reader.index.onChanged(change => bus.emit({ kind: "history.changed", change }));
    const offBus = bus.subscribe({ scope: "all" }, event => server.publish(event), { acceptHistoryChanged: true });
    const offPeer = peer.onEvent(event => {
      if (event.kind === "history.changed") semanticPushEvents++;
      transport.emit(event);
    });
    try {
      await controller.connect(client);
      assert.equal(projects.reduce((sum, store) => sum + store.catalogSize, 0), corpus.manifest.length);
      const before = siblingCount();
      const prior = project.getEntry(row.id);
      assert.ok(prior);
      ipcRoundTrips = logicalQueries = 0;
      const published = Promise.withResolvers();
      const off = project.subscribeCatalog(published.resolve);
      const timer = setTimeout(() => published.reject(new Error("history.changed did not reach the project")), 15_000);
      try {
        const report = await countIo(async () => {
          const start = performance.now();
          await Promise.all([appendTurn(reader.index, row), published.promise]);
          return { totalMs: +(performance.now() - start).toFixed(2), logicalQueries, ipcRoundTrips, semanticPushEvents,
            subscribedProjects: projects.length, otherProjectUpdates: siblingCount() - before };
        });
        assert.ok(project.getEntry(row.id).lastActiveAt > prior.lastActiveAt);
        assert.equal(report.diskFileReads, 1);
        assert.equal(report.logicalQueries, 1);
        assert.equal(report.semanticPushEvents, 1);
        assert.equal(report.otherProjectUpdates, 0);
        return report;
      } finally { clearTimeout(timer); off(); }
    } finally {
      offCatalog();
      offBus();
      offPeer();
      controller.dispose();
      await client.close();
    }
  });
}

async function measureProjects(corpus, helpers, Controller) {
  const { workDir, summarize, createRttPipePair, rtt } = helpers;
  const sends = [];
  const sample = async remote => {
    const cold = [], restart = [], hot = [], settle = [];
    const measure = reader => remote
      ? withPeer(reader.query, rtt, createRttPipePair, request => readAll(request, corpus))
      : readAll(reader.query, corpus);
    for (let iteration = 0; iteration < REPEATS; iteration++) {
      const path = join(workDir, `${remote ? "ssh" : "local"}-${corpus.manifest.length}-${iteration}.sqlite`);
      const initial = createReader(corpus, path);
      try {
        cold.push(await measure(initial));
        await initial.index.whenWarmReconciled();
        assert.equal(initial.index.cacheMode, "sqlite");
      } finally { await initial.close(); }
      const warmed = createReader(corpus, path);
      try {
        const begin = performance.now();
        restart.push(await measure(warmed));
        await warmed.index.whenWarmReconciled();
        settle.push(performance.now() - begin);
        assert.equal(warmed.index.cacheMode, "sqlite");
        assert.equal(warmed.index.stats().warmReconcileOpenedFiles, 0);
        for (let i = 0; i < (remote ? 1 : 4); i++) hot.push(await measure(warmed));
        if (!remote) sends.push(await singleSend(warmed, corpus, createRttPipePair, Controller));
      } finally { await warmed.close(); }
    }
    return { cold: group(cold), sqliteRestart: group(restart), warmReconciledMs: summarize(settle), memory: group(hot) };
  };
  const group = readings => ({
    fifteenProjectsMs: summarize(readings.map(r => r.ms)),
    deepForkProjectMs: summarize(readings.map(r => r.projectMs)),
    hundredBranchesMs: summarize(readings.map(r => r.detailsMs)),
    pages: readings.at(-1).pages,
  });
  return {
    ...await sample(false), ssh: await sample(true), singleSend: sends, singleSendMs: summarize(sends.map(row => row.totalMs)),
  };
}

async function measureDense(corpus, helpers) {
  const { workDir, summarize, createRttPipePair, rtt } = helpers;
  const count = corpus.manifest.length;
  const reader = createReader(corpus, join(workDir, `dense-${count}.sqlite`));
  const { workspaceId } = corpus.workspaces[0];
  const times = [];
  let writes = 0, pages = 0, maxBytes = 0, bytes = 0;
  try {
    await reader.index.whenWarmReconciled();
    let currentRevision = 0;
    reader.index.onChanged(change => { currentRevision = change.workspaceRevision; });
    await withPeer(reader.query, rtt, createRttPipePair, async query => {
      for (let i = 0; i < REPEATS; i++) {
        const result = await readProject(async request => {
          // Keep writing to the very workspace whose immutable cursor is open.
          if (!request.input.cursor) return query(request);
          writes++;
          const [page] = await Promise.all([query(request), appendTurn(reader.index, corpus.manifest.at(-1))]);
          return page;
        }, workspaceId);
        assert.equal(new Set(result.rows.map(row => row.sessionId)).size, count);
        assert.ok(result.rows.every(row => row.title.length === 120));
        if (count === 5000) assert.ok(result.pages > 1);
        if (result.pages > 1) {
          assert.ok(currentRevision > result.revision, "the writer must advance the live revision");
        }
        times.push(result.ms);
        pages = result.pages;
        bytes = result.bytes;
        maxBytes = Math.max(maxBytes, result.maxBytes);
      }
    });
    return { sessions: count, latencyMs: summarize(times), pages, maxBytes, bytes, writes, completed: times.length };
  } finally { await reader.close(); }
}

export async function runProduction(opts, helpers) {
  const { workDir, gitHead, generateCorpus, benchChromiumRender, rtt } = helpers;
  const catalog = {};
  const Controller = opts.browserOnly ? undefined : await bundleController(helpers);
  if (Controller) for (const scale of opts.scales) {
    const corpus = await generateCorpus(join(workDir, "projects"), scale);
    const projects = await measureProjects(corpus, helpers, Controller);
    const dense = await measureDense(await generateCorpus(join(workDir, "dense"), scale, true), helpers);
    catalog[scale] = { ...projects, dense };
    console.log(`  - ${scale} sessions: 15 projects cold/restart/hot P50 = ${projects.cold.fifteenProjectsMs.p50}/${projects.sqliteRestart.fifteenProjectsMs.p50}/${projects.memory.fifteenProjectsMs.p50}ms, dense ${dense.pages} chunks, ${dense.completed} complete reads under writes.`);
  }
  const chromiumRender = opts.skipBrowser ? undefined : await benchChromiumRender(opts.scales, await bundleRenderer(helpers.root));
  if (chromiumRender?.skipped) throw new Error(chromiumRender.reason + ". Set PERF_BROWSER_EXECUTABLE or pass --skip-browser.");
  return {
    generatedAt: new Date().toISOString(),
    environment: { commit: gitHead, node: process.version, platform: process.platform, arch: process.arch, cpuModel: cpus()[0].model, cpuCores: cpus().length },
    config: { scales: opts.scales, rttMs: rtt, repeats: REPEATS, projects: 15, deepForkDepth: 8, giantBranchCount: 100, denseTitleCharacters: 120 },
    catalog, chromiumRender,
  };
}
