import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { appendFile, lstat, mkdir, mkdtemp, open, readFile, rename, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { gzipSync } from "node:zlib";
import {
  SessionCatalogCache,
  SessionCatalogIndex,
  StudioSessionArchiveReader,
  scanSessionCatalog,
  catalogCacheFilePath,
  type CatalogChangeEvent,
} from "../src/index.js";

function makeSessionJsonl(options: {
  id: string;
  cwd: string;
  timestamp: string;
  title?: string;
  titleSlotWidth?: number;
  messages?: Array<{
    id: string;
    parentId?: string | null;
    role: "user" | "assistant";
    text: string;
    timestamp: string;
    stopReason?: string;
    activeLeafId?: string;
  }>;
  parentSession?: string;
  branchOf?: string;
  forkedAt?: string;
}): string {
  const lines: string[] = [];
  lines.push(
    JSON.stringify({
      type: "session",
      id: options.id,
      timestamp: options.timestamp,
      cwd: options.cwd,
      studioOrigin: "studio-host",
      ...(options.parentSession ? { parentSession: options.parentSession } : {}),
      ...(options.branchOf ? { branchOf: options.branchOf } : {}),
      ...(options.forkedAt ? { forkedAt: options.forkedAt } : {}),
      ...(options.title && options.titleSlotWidth === undefined ? { title: options.title } : {}),
    }),
  );
  if (options.titleSlotWidth !== undefined) {
    const raw = JSON.stringify({ type: "title", title: options.title ?? "" });
    const padded = raw.length < options.titleSlotWidth ? raw + " ".repeat(options.titleSlotWidth - raw.length) : raw;
    lines.push(padded);
  }
  const messages = options.messages ?? [
    { id: "m1", parentId: null, role: "user" as const, text: "hello", timestamp: options.timestamp },
    { id: "m2", parentId: "m1", role: "assistant" as const, text: "world", timestamp: options.timestamp },
  ];
  for (const msg of messages) {
    lines.push(
      JSON.stringify({
        type: "message",
        id: msg.id,
        parentId: msg.parentId ?? null,
        timestamp: msg.timestamp,
        ...(msg.activeLeafId ? { activeLeafId: msg.activeLeafId } : {}),
        message: {
          role: msg.role,
          content: [{ type: "text", text: msg.text }],
          ...(msg.stopReason ? { stopReason: msg.stopReason } : {}),
        },
      }),
    );
  }
  return `${lines.join("\n")}\n`;
}

async function createTestTree() {
  const root = await mkdtemp(join(tmpdir(), "omp-catalog-idx-"));
  const agentDir = join(root, "agent");
  const sessionsRoot = join(agentDir, "sessions");
  const archiveRoot = join(agentDir, "archive", "sessions");
  const cacheDir = join(root, "cache");
  const projectA = join(root, "proj-a");
  const projectB = join(root, "proj-b");
  await Promise.all([
    mkdir(join(sessionsRoot, "proj-a"), { recursive: true }),
    mkdir(join(sessionsRoot, "proj-b"), { recursive: true }),
    mkdir(archiveRoot, { recursive: true }),
    mkdir(cacheDir, { recursive: true }),
    mkdir(projectA, { recursive: true }),
    mkdir(projectB, { recursive: true }),
  ]);
  return { root, agentDir, sessionsRoot, archiveRoot, cacheDir, projectA, projectB };
}

test("directory and archive agree on operator prompts across hidden rows, append and SQLite restart", async t => {
  const tree = await createTestTree();
  const options = {
    sessionsRoot: tree.sessionsRoot, archiveRoot: tree.archiveRoot, agentDir: tree.agentDir,
    cacheDirectory: tree.cacheDir, watch: false, hasExclusiveAuthorityLock: true,
  };
  const query = { workspaceId: "ws-a", cwd: tree.projectA };
  const sessionId = "public-roles";
  const file = join(tree.sessionsRoot, "proj-a", "2026-08-23T01-00-00-000Z_" + sessionId + ".jsonl");
  const at = (n: number) => new Date(1_800_000_000_000 + n * 1000).toISOString();
  const header = (id: string) => ({
    type: "session", version: 3, id, cwd: tree.projectA, timestamp: at(0), studioOrigin: "studio-host", title: id,
  });
  const lines = (...rows: object[]) => rows.map(row => JSON.stringify(row) + "\n").join("");
  const message = (id: string, parentId: string | null, n: number, message: object) =>
    ({ type: "message", id, parentId, timestamp: at(n), message });
  const internal = { role: "user", content: "hidden steer", steering: true, attribution: "agent" };
  await writeFile(join(tree.sessionsRoot, "proj-a", "injected.jsonl"), lines(header("injected"),
    message("private", null, 30, { ...internal, content: "x".repeat(80_000) })));
  await writeFile(join(tree.sessionsRoot, "proj-a", "hidden.jsonl"), lines(header("hidden"),
    message("request", null, 30, { role: "user", synthetic: true, content: "private" })));
  const prefix = await scanSessionCatalog({
    ...options, locate: { sessionId: "hidd", allowPrefix: true, workspaces: [{ workspaceId: query.workspaceId, canonicalPath: tree.projectA }] },
  });
  assert.deepEqual(prefix.sessions, []);
  await writeFile(file, lines(header(sessionId),
    message("root", null, 1, { role: "user", content: "Root" }),
    message("peer", "root", 2, internal),
    message("steer", "root", 3, { ...internal, attribution: "user", content: "Correct this" }),
    { type: "custom_message", id: "continue", parentId: "root", timestamp: at(4),
      customType: "studio-computer-continue", display: true, attribution: "user", content: "Keep going" },
    message("internal", "continue", 5, { role: "user", synthetic: true, content: "hidden cleanup" }),
    { type: "custom_message", id: "notify", parentId: "internal", timestamp: at(6),
      display: true, customType: "async-result", content: "hidden result" },
  ));
  let index = new SessionCatalogIndex(options);
  const reader = new StudioSessionArchiveReader({ ...options, allowedCwd: tree.projectA });
  t.after(async () => {
    reader.clearCache();
    await index.dispose();
    await rm(tree.root, { recursive: true, force: true });
  });
  const legacy = async () => (await scanSessionCatalog({ ...options, allowedCwd: tree.projectA })).sessions;
  const details = async () => (await index.queryDirectoryDetails({ ...query, sessionIds: [sessionId] })).rows[0]!.branches;
  const expected = ["Correct this", "Keep going"];
  const cold = await index.queryDirectoryIndex(query);
  assert.deepEqual(cold.entries.map(row => row.sessionId), [sessionId]);
  assert.equal(cold.entries[0]?.lastActiveAt, at(4));
  assert.deepEqual((await details()).map(b => b.firstPrompt), expected);
  const list = await legacy();
  assert.deepEqual(list.map(row => row.sessionId), [sessionId]);
  assert.equal(list[0]?.lastActivityAt, at(4));
  assert.deepEqual(list[0]?.branches?.map(b => b.firstPrompt), expected);
  const { items } = await reader.readPage({ sessionId });
  assert.deepEqual(items.map(item => [item.itemId, item.kind === "message" && item.role]), [["root", "user"], ["continue", "user"]]);

  const append = async (...records: object[]) => {
    await appendFile(file, lines(...records));
    index.notifyMutated({ file, reason: "updated" });
    await index.flush();
    return (await index.queryDirectoryIndex(query)).entries[0]!;
  };
  const pending = await append(
    message("call", "notify", 7, { role: "assistant", content: [{ type: "toolCall", id: "job", name: "bash", arguments: {} }] }),
    message("result", "call", 8, { role: "toolResult", toolName: "bash", toolCallId: "job",
      details: { async: { jobId: "build", state: "running" } }, content: [{ type: "text", text: "started" }] }),
  );
  assert.equal(pending.waitingForApproval, undefined);
  const owner = (await reader.readPage({ sessionId })).items.find(item => item.itemId === "call");
  assert.ok(owner?.kind === "message");
  const result = owner.content.find(block => block.type === "toolResult");
  assert.deepEqual(result?.data, { async: { jobId: "build", state: "unknown" } });

  const wait = await append(
    { type: "custom", id: "ask", parentId: "result", customType: "tool_approval_requested", data: { toolCallId: "nested", parentToolCallId: "outer" } },
    message("failed", "ask", 9, { role: "assistant", stopReason: "error", content: [] }),
    message("ignored", "failed", 10, internal),
  );
  assert.deepEqual([wait.waitingForApproval, wait.lastTurnError, wait.lastActiveAt], [true, true, at(9)]);
  assert.equal((await legacy())[0]?.waitingForApproval, true);
  const repaired = await append(message("repair", "ignored", 11, { role: "toolResult", toolCallId: "outer", content: "Interrupted" }));
  assert.equal(repaired.waitingForApproval, undefined);
  assert.equal((await legacy())[0]?.waitingForApproval, undefined);

  // A persisted navigation target wins over the pointer record's parent.
  // A later append can select a different branch, or preserve it explicitly.
  const restored = await append({ type: "active_leaf", id: "back", parentId: "repair", targetId: "ask" });
  assert.equal(restored.waitingForApproval, true);
  assert.equal((await legacy())[0]?.waitingForApproval, true);
  assert.equal((await reader.readPage({ sessionId })).branchLeafId, "ask");
  const other = await append({ type: "active_leaf", id: "other", parentId: "ask", targetId: "steer" });
  assert.equal(other.waitingForApproval, undefined);
  assert.equal((await details()).find(row => row.isActive)?.leafId, "steer");
  assert.equal((await reader.readPage({ sessionId })).branchLeafId, "steer");
  await append({ type: "custom", id: "late", parentId: "ask", activeLeafId: "repair", customType: "job_result" });
  assert.equal((await reader.readPage({ sessionId })).branchLeafId, "repair");

  await index.dispose();
  index = new SessionCatalogIndex(options);
  assert.deepEqual((await index.queryDirectoryIndex(query)).entries, [repaired]);
  await index.whenWarmReconciled();
  assert.equal(index.stats().warmReconcileOpenedFiles, 0);
  assert.deepEqual((await details()).map(b => b.firstPrompt), expected);
});

test("directory discovers late first messages on append, archive and upgrade from a stale v2 cache", async t => {
  const tree = await createTestTree();
  const dbPath = catalogCacheFilePath(tree.cacheDir, tree.agentDir);
  const options = {
    sessionsRoot: tree.sessionsRoot, archiveRoot: tree.archiveRoot, agentDir: tree.agentDir,
    cacheDbPath: dbPath, watch: false, hasExclusiveAuthorityLock: true,
  };
  const query = { workspaceId: "ws", cwd: tree.projectA };
  const file = join(tree.sessionsRoot, "proj-a", "late.jsonl");
  const prefix = (id: string) => [
    { type: "title", title: id },
    { type: "session", id, cwd: tree.projectA, studioOrigin: "studio-host" },
    { type: "custom", id: "head", customType: "committed-head", data: "x".repeat(320_000) },
  ].map(row => JSON.stringify(row) + "\n").join("");
  const at = "2026-12-20T15:00:00.000Z";
  const prompt = JSON.stringify({ type: "message", id: "u", parentId: "head", timestamp: at, message: { role: "user", content: "hello" } }) + "\n";
  await writeFile(file, prefix("late"));
  await writeFile(join(tree.archiveRoot, "archived.jsonl.gz"), gzipSync(prefix("archived") + prompt));
  let index = new SessionCatalogIndex(options);
  t.after(async () => {
    await index.dispose();
    await rm(tree.root, { recursive: true, force: true });
  });
  const active = async () => (await index.queryDirectoryIndex(query)).entries.map(row => [row.sessionId, row.lastActiveAt]);
  assert.deepEqual(await active(), []);
  await appendFile(file, prompt + '{"type":"custom"');
  index.notifyMutated({ file, reason: "updated" });
  await index.flush();
  assert.deepEqual(await active(), [["late", at]]);
  assert.deepEqual((await index.queryDirectoryIndex({ ...query, status: "archived" })).entries.map(row => row.sessionId), ["archived"]);
  await index.dispose();

  // Simulate a previous Studio install that indexed the same files as empty.
  const { DatabaseSync } = await import("node:sqlite");
  const db = new DatabaseSync(dbPath);
  try {
    db.exec("UPDATE cache_meta SET value = '2' WHERE key = 'schema_version'; UPDATE sessions_meta SET has_conversation_message = 0;");
  } finally {
    db.close();
  }
  index = new SessionCatalogIndex(options);
  assert.deepEqual(await active(), [["late", at]]);
  assert.deepEqual((await index.queryDirectoryIndex({ ...query, status: "archived" })).entries.map(row => row.sessionId), ["archived"]);
  await index.dispose();
  index = new SessionCatalogIndex(options);
  assert.deepEqual(await active(), [["late", at]]);
  await index.whenWarmReconciled();
  assert.equal(index.stats().warmReconcileOpenedFiles, 0);
});

test("SessionCatalogCache roundtrips NTFS 64-bit bigint ino losslessly as TEXT", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "omp-catalog-ino-"));
  const dbPath = join(root, "ino-test.sqlite");
  const bigIno = "14636698792328910"; // > Number.MAX_SAFE_INTEGER (9007199254740991)
  const cache = new SessionCatalogCache({ dbPath, hasExclusiveAuthorityLock: true });
  let reopened: SessionCatalogCache | undefined;
  t.after(async () => {
    await reopened?.close();
    await cache.close();
    await rm(root, { recursive: true, force: true });
  });
  assert.equal(await cache.open(), true);
  assert.equal(cache.mode, "sqlite");
  const ok = await cache.applyBatch({
    upserts: [
      {
        meta: {
          file: join(root, "s1.jsonl"),
          archived: false,
          mtimeMs: 1700000000000.5,
          ctimeMs: 1700000000000.5,
          size: 512,
          ino: bigIno,
          hasConversationMessage: true,
          hasTitleSlot: false,
          workspaceKey: "ws-key",
          sessionId: "sess-ntfs",
          origin: "studio",
          title: "NTFS BigInt Inode",
          modifiedAt: "2026-08-23T00:00:00.000Z",
          lastActivityAt: "2026-08-23T00:00:01.000Z",
          waitingForApproval: false,
          lastTurnError: false,
          localBranchCount: 0,
          detailsHash: "",
        },
      },
    ],
    deletes: [],
  });
  assert.equal(ok, true);
  await cache.close();

  reopened = new SessionCatalogCache({ dbPath, hasExclusiveAuthorityLock: true });
  const rows = await reopened.loadMeta();
  assert.ok(rows);
  assert.equal(rows.length, 1);
  assert.equal(rows[0]!.ino, bigIno);
  assert.equal(rows[0]!.sessionId, "sess-ntfs");
});

test("SessionCatalogIndex two-phase warm SQLite boot serves cached metadata immediately with 0 opens and 0 jumps", async (t) => {
  const tree = await createTestTree();
  const indexes: SessionCatalogIndex[] = [];
  t.after(async () => {
    for (const item of indexes.reverse()) await item.dispose();
    await rm(tree.root, { recursive: true, force: true });
  });

  const file1 = join(tree.sessionsRoot, "proj-a", "2026-08-23_sess-1.jsonl");
  const file2 = join(tree.sessionsRoot, "proj-a", "2026-08-23_sess-2.jsonl");
  await writeFile(file1, makeSessionJsonl({ id: "sess-1", cwd: tree.projectA, timestamp: "2026-08-23T01:00:00.000Z", title: "First session" }));
  await writeFile(file2, makeSessionJsonl({ id: "sess-2", cwd: tree.projectA, timestamp: "2026-08-23T02:00:00.000Z", title: "Second session" }));

  // 1) Cold start populates SQLite cache.
  const cold = new SessionCatalogIndex({
    sessionsRoot: tree.sessionsRoot,
    agentDir: tree.agentDir,
    archiveRoot: tree.archiveRoot,
    cacheDirectory: tree.cacheDir,
    hasExclusiveAuthorityLock: true,
    watch: false,
  });
  indexes.push(cold);
  const coldRes = await cold.queryDirectoryIndex({ workspaceId: "ws-a", cwd: tree.projectA });
  assert.equal(coldRes.totalSessions, 2);
  assert.deepEqual(coldRes.entries.map((e) => e.sessionId), ["sess-2", "sess-1"]);
  await cold.flush();
  assert.equal(cold.cacheMode, "sqlite");
  await cold.dispose();

  // 2) Warm restart with unchanged disk: Phase A serves immediately, Phase B opens 0 files and emits 0 changes.
  const warm = new SessionCatalogIndex({
    sessionsRoot: tree.sessionsRoot,
    agentDir: tree.agentDir,
    archiveRoot: tree.archiveRoot,
    cacheDirectory: tree.cacheDir,
    hasExclusiveAuthorityLock: true,
    watch: false,
  });
  indexes.push(warm);
  const changes: CatalogChangeEvent[] = [];
  warm.onChanged((event) => changes.push(event));

  const warmRes = await warm.queryDirectoryIndex({ workspaceId: "ws-a", cwd: tree.projectA });
  assert.equal(warmRes.totalSessions, 2);
  assert.deepEqual(warmRes.entries.map((e) => e.sessionId), ["sess-2", "sess-1"]);
  assert.equal(warmRes.workspaceRevision, 1);

  await warm.whenWarmReconciled();
  assert.equal(warm.stats().warmReconcileCount, 1);
  assert.equal(warm.stats().warmReconcileOpenedFiles, 0);
  assert.equal(changes.length, 0);

  // 3) Warm restart after 1 external file change opens ONLY that 1 file and pushes 1 coalesced change.
  await warm.dispose();
  await appendFile(
    file1,
    `${JSON.stringify({
      type: "message",
      id: "m3",
      parentId: "m2",
      timestamp: "2026-08-23T03:00:00.000Z",
      message: { role: "user", content: [{ type: "text", text: "external follow-up" }] },
    })}\n`,
  );

  const warmChanged = new SessionCatalogIndex({
    sessionsRoot: tree.sessionsRoot,
    agentDir: tree.agentDir,
    archiveRoot: tree.archiveRoot,
    cacheDirectory: tree.cacheDir,
    hasExclusiveAuthorityLock: true,
    watch: false,
  });
  indexes.push(warmChanged);
  const deltaChanges: CatalogChangeEvent[] = [];
  warmChanged.onChanged((event) => deltaChanges.push(event));

  await warmChanged.queryDirectoryIndex({ workspaceId: "ws-a", cwd: tree.projectA });
  await warmChanged.whenWarmReconciled();
  assert.equal(warmChanged.stats().warmReconcileOpenedFiles, 1);
  assert.equal(deltaChanges.length, 1);
  assert.equal(deltaChanges[0]!.workspaceId, "ws-a");
  assert.deepEqual(deltaChanges[0]!.sessionIds, ["sess-1"]);
  const after = await warmChanged.queryDirectoryIndex({ workspaceId: "ws-a", cwd: tree.projectA });
  assert.equal(after.workspaceRevision, 2);
  assert.deepEqual(after.entries.map((e) => e.sessionId), ["sess-1", "sess-2"]);
});

test("5,000 long-Chinese sessions: concurrent writes never starve snapshotId continuation and Project A never disrupts Project B", async (t) => {
  const tree = await createTestTree();
  let cleanupIndex: SessionCatalogIndex | undefined;
  t.after(async () => {
    await cleanupIndex?.dispose();
    await rm(tree.root, { recursive: true, force: true });
  });

  const TOTAL = 5_000;
  const chinesePrefix = "这是一段用于压测侧栏目录字节预算与不可变快照分块续读的长中文对话标题内容示例";
  const projADir = join(tree.sessionsRoot, "proj-a");
  const projBDir = join(tree.sessionsRoot, "proj-b");

  // Seed 5,000 sessions in Project A and 40 sessions in Project B concurrently in batches.
  const writeBatches: Promise<void>[] = [];
  for (let i = 0; i < TOTAL; i += 1) {
    const id = `zh-sess-${String(i).padStart(4, "0")}`;
    const ts = new Date(Date.UTC(2026, 7, 1, 0, 0, i)).toISOString();
    const title = `${chinesePrefix} 编号 ${String(i).padStart(4, "0")} 性能基准校验文本`;
    const file = join(projADir, `2026-08-01_${id}.jsonl`);
    const body = makeSessionJsonl({ id, cwd: tree.projectA, timestamp: ts, title });
    writeBatches.push(writeFile(file, body));
    if (writeBatches.length >= 200) {
      await Promise.all(writeBatches.splice(0));
    }
  }
  for (let i = 0; i < 40; i += 1) {
    const id = `projb-sess-${String(i).padStart(2, "0")}`;
    const ts = new Date(Date.UTC(2026, 7, 1, 1, 0, i)).toISOString();
    const file = join(projBDir, `2026-08-01_${id}.jsonl`);
    writeBatches.push(writeFile(file, makeSessionJsonl({ id, cwd: tree.projectB, timestamp: ts, title: `Project B ${i}` })));
  }
  await Promise.all(writeBatches);

  let fakeNow = Date.now();
  const index = new SessionCatalogIndex({
    sessionsRoot: tree.sessionsRoot,
    agentDir: tree.agentDir,
    archiveRoot: tree.archiveRoot,
    cacheDirectory: tree.cacheDir,
    hasExclusiveAuthorityLock: true,
    watch: false,
    debounceMs: 5,
    now: () => fakeNow,
  });
  cleanupIndex = index;

  // Start chunked read on Project B (small byte budget to force multiple chunks) AND Project A.
  const bFirst = await index.queryDirectoryIndex({
    workspaceId: "ws-b",
    cwd: tree.projectB,
    maxEncodedBytes: 4_096,
  });
  assert.ok(bFirst.snapshotId);
  assert.ok(bFirst.nextCursor);
  const bInitialRev = bFirst.workspaceRevision;
  const bInitialDetailsRev = bFirst.detailsRevision;

  // Read Project A chunk 1 with an out-of-page `includeSessionIds`.
  const targetOutOfPage = "zh-sess-0000"; // oldest, guaranteed outside chunk 1
  const aFirst = await index.queryDirectoryIndex({
    workspaceId: "ws-a",
    cwd: tree.projectA,
    includeSessionIds: [targetOutOfPage],
  });
  assert.equal(aFirst.totalSessions, TOTAL);
  assert.ok(aFirst.snapshotId, "5,000 long-Chinese sessions must require multi-chunk snapshot");
  assert.ok(aFirst.nextCursor);
  assert.ok(
    aFirst.extraEntries.some((entry) => entry.sessionId === targetOutOfPage),
    "chunk 1 must include requested out-of-page session in extraEntries",
  );
  assert.ok(
    Buffer.byteLength(JSON.stringify(aFirst), "utf8") <= 256 * 1024,
    "chunk 1 encoded payload must stay within 256 KiB budget",
  );

  // Concurrently write new sessions into Project A while walking ALL remaining snapshot chunks!
  const collected = new Map<string, number>();
  for (const entry of aFirst.entries) collected.set(entry.sessionId, (collected.get(entry.sessionId) ?? 0) + 1);
  let cursor: string | undefined = aFirst.nextCursor;
  const snapshotId = aFirst.snapshotId!;
  const snapshotRev = aFirst.workspaceRevision;
  let chunkCount = 1;
  let concurrentWriteIndex = 0;

  while (cursor !== undefined) {
    // Mutate Project A concurrently between chunks and flush dirty queue!
    const newId = `zh-live-${concurrentWriteIndex++}`;
    const newFile = join(projADir, `2026-08-02_${newId}.jsonl`);
    await writeFile(
      newFile,
      makeSessionJsonl({
        id: newId,
        cwd: tree.projectA,
        timestamp: new Date(Date.UTC(2026, 7, 2, 0, 0, concurrentWriteIndex)).toISOString(),
        title: `并发新增会话 ${concurrentWriteIndex}`,
      }),
    );
    index.notifyMutated({ cwd: tree.projectA, file: newFile, reason: "created" });
    await index.flush();

    const next = await index.queryDirectoryIndex({
      workspaceId: "ws-a",
      cwd: tree.projectA,
      snapshotId,
      cursor,
    });
    chunkCount += 1;
    assert.equal(next.workspaceRevision, snapshotRev, "continuation chunk must report immutable snapshot revision");
    assert.ok(
      Buffer.byteLength(JSON.stringify(next), "utf8") <= 256 * 1024,
      `chunk ${chunkCount} must stay within 256 KiB budget`,
    );
    for (const entry of next.entries) {
      collected.set(entry.sessionId, (collected.get(entry.sessionId) ?? 0) + 1);
    }
    cursor = next.nextCursor;
    if (cursor === undefined) {
      assert.equal(next.snapshotId, undefined, "final chunk releases snapshotId");
    }
  }

  assert.ok(chunkCount >= 5, `expected multi-chunk read for 5,000 Chinese sessions, got ${chunkCount}`);
  assert.equal(collected.size, TOTAL, "every session from snapshot must be delivered once");
  for (const [id, count] of collected) {
    assert.equal(count, 1, `duplicate session ${id}`);
  }

  // Fresh query after atomic commit now sees the newer workspaceRevision + all concurrent writes.
  const aLatest = await index.queryDirectoryIndex({ workspaceId: "ws-a", cwd: tree.projectA });
  assert.ok(aLatest.workspaceRevision > snapshotRev);
  assert.equal(aLatest.totalSessions, TOTAL + concurrentWriteIndex);

  // Project B's workspaceRevision/detailsRevision were completely untouched by Project A's churn,
  // and its in-flight snapshot finishes cleanly.
  let bCursor: string | undefined = bFirst.nextCursor;
  const bSnapshotId = bFirst.snapshotId!;
  const bCollected = bFirst.entries.map((e) => e.sessionId);
  while (bCursor !== undefined) {
    const bNext = await index.queryDirectoryIndex({
      workspaceId: "ws-b",
      cwd: tree.projectB,
      snapshotId: bSnapshotId,
      cursor: bCursor,
      maxEncodedBytes: 4_096,
    });
    assert.equal(bNext.workspaceRevision, bInitialRev);
    assert.equal(bNext.detailsRevision, bInitialDetailsRev);
    bCollected.push(...bNext.entries.map((e) => e.sessionId));
    bCursor = bNext.nextCursor;
  }
  assert.equal(bCollected.length, 40);

  // Verify snapshot TTL expiry produces CURSOR_STALE cleanly.
  const expiring = await index.queryDirectoryIndex({ workspaceId: "ws-a", cwd: tree.projectA });
  assert.ok(expiring.snapshotId && expiring.nextCursor);
  const expiredSnapshotId = expiring.snapshotId;
  const expiredCursor = expiring.nextCursor;
  fakeNow += 31_000;
  await assert.rejects(
    () =>
      index.queryDirectoryIndex({
        workspaceId: "ws-a",
        cwd: tree.projectA,
        snapshotId: expiredSnapshotId,
        cursor: expiredCursor,
      }),
    (error: { code?: string }) => error?.code === "CURSOR_STALE",
  );
});

test("SQLite safety: SQLITE_BUSY degrades to memory without deleting DB; corrupt header rebuilds only under exclusive AuthorityLock; missing node:sqlite falls back silently", async (t) => {
  const tree = await createTestTree();
  let cleanupLocker: (() => Promise<void>) | undefined;
  t.after(async () => {
    await cleanupLocker?.();
    await rm(tree.root, { recursive: true, force: true });
  });

  const file = join(tree.sessionsRoot, "proj-a", "2026-08-23_safe.jsonl");
  await writeFile(file, makeSessionJsonl({ id: "safe-1", cwd: tree.projectA, timestamp: "2026-08-23T01:00:00.000Z", title: "Safe DB" }));

  const dbPath = catalogCacheFilePath(tree.cacheDir, tree.agentDir);

  // Seed initial valid SQLite DB.
  const seed = new SessionCatalogIndex({
    sessionsRoot: tree.sessionsRoot,
    agentDir: tree.agentDir,
    archiveRoot: tree.archiveRoot,
    cacheDbPath: dbPath,
    hasExclusiveAuthorityLock: true,
    watch: false,
  });
  await seed.queryDirectoryIndex({ workspaceId: "ws-a", cwd: tree.projectA });
  await seed.flush();
  assert.equal(seed.cacheMode, "sqlite");
  await seed.dispose();

  const shaBeforeLock = createHash("sha256").update(await readFile(dbPath)).digest("hex");

  // 1) External process holds BEGIN EXCLUSIVE lock -> SQLITE_BUSY must NEVER delete DB!
  const lockerScript = `
    import { DatabaseSync } from "node:sqlite";
    const db = new DatabaseSync(process.argv[1]);
    db.exec("PRAGMA busy_timeout = 100;");
    db.exec("BEGIN EXCLUSIVE;");
    process.stdout.write("LOCKED\\n");
    process.stdin.resume();
    process.stdin.on("data", () => {
      try { db.exec("COMMIT;"); db.close(); } catch {}
      process.exit(0);
    });
  `;
  const locker = spawn(process.execPath, ["--input-type=module", "-e", lockerScript, dbPath], {
    stdio: ["pipe", "pipe", "pipe"],
  });
  const lockerExit = new Promise<void>((resolve) => locker.once("exit", () => resolve()));
  cleanupLocker = async () => {
    if (locker.exitCode !== null) return;
    try { locker.stdin.write("release\n"); } catch {}
    await Promise.race([lockerExit, new Promise((r) => setTimeout(r, 1_500))]);
    if (locker.exitCode === null) locker.kill("SIGKILL");
  };

  await new Promise<void>((resolve, reject) => {
    let out = "";
    const onData = (chunk: Buffer) => {
      out += chunk.toString("utf8");
      if (out.includes("LOCKED")) {
        locker.stdout.off("data", onData);
        resolve();
      }
    };
    locker.stdout.on("data", onData);
    locker.once("exit", (code) => reject(new Error(`lock holder exited early (${code})`)));
  });

  const busyIndex = new SessionCatalogIndex({
    sessionsRoot: tree.sessionsRoot,
    agentDir: tree.agentDir,
    archiveRoot: tree.archiveRoot,
    cacheDbPath: dbPath,
    hasExclusiveAuthorityLock: true,
    cacheBusyTimeoutMs: 80,
    watch: false,
  });
  const busyRes = await busyIndex.queryDirectoryIndex({ workspaceId: "ws-a", cwd: tree.projectA });
  assert.equal(busyRes.totalSessions, 1);
  assert.equal(busyRes.entries[0]!.sessionId, "safe-1");
  assert.equal(busyIndex.cacheMode, "degraded-locked");
  assert.equal(busyIndex.cacheRebuiltCount, 0);
  await busyIndex.dispose();

  locker.stdin.write("release\n");
  await lockerExit;

  const shaAfterLock = createHash("sha256").update(await readFile(dbPath)).digest("hex");
  assert.equal(shaAfterLock, shaBeforeLock, "SQLITE_BUSY must NEVER delete or alter the SQLite database file");

  // 2) Corrupt header without exclusive AuthorityLock -> degrades without deleting DB.
  const handle = await open(dbPath, "r+");
  await handle.write(Buffer.alloc(128, 0x58), 0, 128, 0);
  await handle.close();
  const shaCorrupt = createHash("sha256").update(await readFile(dbPath)).digest("hex");

  const nonExclusive = new SessionCatalogIndex({
    sessionsRoot: tree.sessionsRoot,
    agentDir: tree.agentDir,
    archiveRoot: tree.archiveRoot,
    cacheDbPath: dbPath,
    hasExclusiveAuthorityLock: false,
    watch: false,
  });
  const nonExRes = await nonExclusive.queryDirectoryIndex({ workspaceId: "ws-a", cwd: tree.projectA });
  assert.equal(nonExRes.totalSessions, 1);
  assert.equal(nonExclusive.cacheMode, "degraded-corrupt");
  assert.equal(nonExclusive.cacheRebuiltCount, 0);
  await nonExclusive.dispose();
  assert.equal(createHash("sha256").update(await readFile(dbPath)).digest("hex"), shaCorrupt);

  // 3) Corrupt header WITH exclusive AuthorityLock -> cleanly rebuilt from JSONL!
  const rebuilt = new SessionCatalogIndex({
    sessionsRoot: tree.sessionsRoot,
    agentDir: tree.agentDir,
    archiveRoot: tree.archiveRoot,
    cacheDbPath: dbPath,
    hasExclusiveAuthorityLock: true,
    watch: false,
  });
  const rebuiltRes = await rebuilt.queryDirectoryIndex({ workspaceId: "ws-a", cwd: tree.projectA });
  assert.equal(rebuiltRes.totalSessions, 1);
  assert.equal(rebuiltRes.entries[0]!.sessionId, "safe-1");
  await rebuilt.flush();
  assert.equal(rebuilt.cacheMode, "sqlite");
  assert.equal(rebuilt.cacheRebuiltCount, 1);
  await rebuilt.dispose();

  // 4) Missing `node:sqlite` falls back silently to pure memory.
  const noSqlite = new SessionCatalogIndex({
    sessionsRoot: tree.sessionsRoot,
    agentDir: tree.agentDir,
    archiveRoot: tree.archiveRoot,
    cacheDbPath: join(tree.cacheDir, "missing-sqlite.sqlite"),
    hasExclusiveAuthorityLock: true,
    sqliteModuleSpecifier: "node:nonexistent-sqlite-test-only",
    watch: false,
  });
  const noSqliteRes = await noSqlite.queryDirectoryIndex({ workspaceId: "ws-a", cwd: tree.projectA });
  assert.equal(noSqliteRes.totalSessions, 1);
  assert.equal(noSqlite.cacheMode, "degraded-unavailable");
  await noSqlite.dispose();
});

test("Guards: ctime+hasTitleSlot untitled window, ino rewind, detailsRevision without branchCount change, and branchCursor pagination", async (t) => {
  const tree = await createTestTree();
  let cleanupIndex: SessionCatalogIndex | undefined;
  t.after(async () => {
    await cleanupIndex?.dispose();
    await rm(tree.root, { recursive: true, force: true });
  });

  const slotFile = join(tree.sessionsRoot, "proj-a", "2026-08-23_slot.jsonl");
  const initialSlotContent = makeSessionJsonl({
    id: "slot-1",
    cwd: tree.projectA,
    timestamp: "2026-08-23T01:00:00.000Z",
    title: "",
    titleSlotWidth: 160,
  });
  await writeFile(slotFile, initialSlotContent);
  const initialStat = await lstat(slotFile);

  // Branching session with 2 local leaves (and later we add a 60-branch session for cursor pagination).
  const branchFile = join(tree.sessionsRoot, "proj-a", "2026-08-23_branch.jsonl");
  await writeFile(
    branchFile,
    makeSessionJsonl({
      id: "branch-1",
      cwd: tree.projectA,
      timestamp: "2026-08-23T01:01:00.000Z",
      title: "Branching session",
      messages: [
        { id: "u1", parentId: null, role: "user", text: "Root prompt", timestamp: "2026-08-23T01:01:00.000Z" },
        { id: "a1", parentId: "u1", role: "assistant", text: "Reply 1", timestamp: "2026-08-23T01:01:01.000Z" },
        { id: "u2a", parentId: "a1", role: "user", text: "Branch A prompt", timestamp: "2026-08-23T01:01:02.000Z" },
        { id: "u2b", parentId: "a1", role: "user", text: "Branch B prompt", timestamp: "2026-08-23T01:01:03.000Z" },
      ],
    }),
  );

  const index = new SessionCatalogIndex({
    sessionsRoot: tree.sessionsRoot,
    agentDir: tree.agentDir,
    archiveRoot: tree.archiveRoot,
    cacheDirectory: tree.cacheDir,
    hasExclusiveAuthorityLock: true,
    watch: false,
    debounceMs: 5,
  });
  cleanupIndex = index;

  const changes: CatalogChangeEvent[] = [];
  index.onChanged((e) => changes.push(e));

  const first = await index.queryDirectoryIndex({ workspaceId: "ws-a", cwd: tree.projectA });
  assert.equal(first.entries.find((e) => e.sessionId === "slot-1")?.title, undefined);
  const branchEntry1 = first.entries.find((e) => e.sessionId === "branch-1");
  assert.equal(branchEntry1?.localBranchCount, 2);

  // 1) Fixed-width title slot overwrite preserving EXACT byte length and restored mtime (136206ab guard).
  const updatedSlotContent = makeSessionJsonl({
    id: "slot-1",
    cwd: tree.projectA,
    timestamp: "2026-08-23T01:00:00.000Z",
    title: "Resolved Title",
    titleSlotWidth: 160,
  });
  assert.equal(Buffer.byteLength(updatedSlotContent), Buffer.byteLength(initialSlotContent));
  await writeFile(slotFile, updatedSlotContent);
  await utimes(slotFile, initialStat.atime, initialStat.mtime);
  index.notifyMutated({ file: slotFile, reason: "title" });
  await index.flush();

  const afterTitle = await index.queryDirectoryIndex({ workspaceId: "ws-a", cwd: tree.projectA });
  assert.equal(afterTitle.entries.find((e) => e.sessionId === "slot-1")?.title, "Resolved Title");
  assert.ok(afterTitle.workspaceRevision > first.workspaceRevision);

  // 2) Semantic no-op flush: notifying unchanged file emits 0 changes and keeps revision identical.
  const changeCountBeforeNoop = changes.length;
  const revBeforeNoop = afterTitle.workspaceRevision;
  index.notifyMutated({ file: slotFile, reason: "updated" });
  index.notifyMutated({ file: slotFile, reason: "updated" });
  await index.flush();
  assert.equal(changes.length, changeCountBeforeNoop);
  assert.equal((await index.queryDirectoryIndex({ workspaceId: "ws-a", cwd: tree.projectA })).workspaceRevision, revBeforeNoop);

  // 3) Switching activeLeafId (`session.tree.navigate`) keeps `localBranchCount === 2`
  //    but bumps `detailsRevision` and emits `reason: "branches"`.
  const detailsBefore = await index.queryDirectoryDetails({
    workspaceId: "ws-a",
    cwd: tree.projectA,
    sessionIds: ["branch-1"],
  });
  assert.equal(detailsBefore.rows[0]!.branches.find((b) => b.leafId === "u2b")?.isActive, true);
  assert.equal(detailsBefore.rows[0]!.branches.find((b) => b.leafId === "u2a")?.isActive, false);

  await appendFile(
    branchFile,
    `${JSON.stringify({ type: "branch_navigation", id: "nav-1", parentId: "u2a", activeLeafId: "u2a", timestamp: "2026-08-23T01:01:04.000Z" })}\n`,
  );
  index.notifyMutated({ file: branchFile, reason: "branches" });
  await index.flush();

  const branchChange = changes.at(-1);
  assert.ok(branchChange);
  assert.equal(branchChange.reason, "branches");
  assert.ok((branchChange.detailsRevision ?? 0) > detailsBefore.detailsRevision);

  const detailsAfter = await index.queryDirectoryDetails({
    workspaceId: "ws-a",
    cwd: tree.projectA,
    sessionIds: ["branch-1"],
  });
  assert.ok(detailsAfter.detailsRevision > detailsBefore.detailsRevision);
  assert.equal(detailsAfter.rows[0]!.branches.find((b) => b.leafId === "u2a")?.isActive, true);
  assert.equal(detailsAfter.rows[0]!.branches.find((b) => b.leafId === "u2b")?.isActive, false);

  // 4) Atomic replacement with new inode & larger size (ino rewind guard): re-reads from byte 0.
  const tmpReplace = `${branchFile}.tmp`;
  await writeFile(
    tmpReplace,
    makeSessionJsonl({
      id: "branch-1",
      cwd: tree.projectA,
      timestamp: "2026-08-23T01:01:00.000Z",
      title: "Rewound Larger Session",
      messages: [
        { id: "r1", parentId: null, role: "user", text: "Fresh linear root after rewind ".repeat(20), timestamp: "2026-08-23T02:00:00.000Z" },
        { id: "r2", parentId: "r1", role: "assistant", text: "Clean single branch reply ".repeat(20), timestamp: "2026-08-23T02:00:01.000Z" },
      ],
    }),
  );
  await rename(tmpReplace, branchFile);
  index.notifyMutated({ file: branchFile, reason: "branches" });
  await index.flush();

  const afterRewind = await index.queryDirectoryIndex({ workspaceId: "ws-a", cwd: tree.projectA });
  const rewoundEntry = afterRewind.entries.find((e) => e.sessionId === "branch-1");
  assert.equal(rewoundEntry?.title, "Rewound Larger Session");
  assert.equal(rewoundEntry?.localBranchCount, 0, "ino rewind must drop old branches instead of appending");

  // 5) On-demand `branchCursor` pagination over a 60-branch session with tight byte budget.
  const giantFile = join(tree.sessionsRoot, "proj-a", "2026-08-23_giant.jsonl");
  const giantMessages: Parameters<typeof makeSessionJsonl>[0]["messages"] = [
    { id: "g-root", parentId: null, role: "user", text: "Giant family root", timestamp: "2026-08-23T03:00:00.000Z" },
  ];
  for (let i = 0; i < 60; i += 1) {
    giantMessages.push({
      id: `g-leaf-${i}`,
      parentId: "g-root",
      role: "user",
      text: `第 ${i} 条分支的首句提问内容，用于测试目录详情字节预算分页能力`,
      timestamp: new Date(Date.UTC(2026, 7, 23, 3, 1, i)).toISOString(),
    });
  }
  await writeFile(giantFile, makeSessionJsonl({ id: "giant-1", cwd: tree.projectA, timestamp: "2026-08-23T03:00:00.000Z", title: "Giant", messages: giantMessages }));
  index.notifyMutated({ file: giantFile, reason: "created" });
  await index.flush();

  const pagedBranches: string[] = [];
  let branchCursor: string | undefined;
  let pages = 0;
  do {
    const page = await index.queryDirectoryDetails({
      workspaceId: "ws-a",
      cwd: tree.projectA,
      sessionIds: ["giant-1"],
      ...(branchCursor === undefined ? {} : { branchCursor }),
      maxEncodedBytes: 2_048,
    });
    pages += 1;
    const row = page.rows[0]!;
    pagedBranches.push(...row.branches.map((b) => b.branchId));
    branchCursor = row.nextBranchCursor;
    if (branchCursor !== undefined) assert.equal(row.truncatedBranches, true);
  } while (branchCursor !== undefined);

  assert.ok(pages >= 3, `expected >= 3 branchCursor pages, got ${pages}`);
  assert.equal(new Set(pagedBranches).size, 60);
});
