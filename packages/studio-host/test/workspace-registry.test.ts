/**
 * WorkspaceRegistry contract tests.
 *
 * Uses a throwaway temp profile so no real user state is touched. The
 * registry is a Host-internal module, so tests may assert `canonicalPath`
 * directly here; the client-facing list must never carry paths (that is the
 * adapter's job, covered by the facade tests).
 */

import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import fsPromises from "node:fs/promises";
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { join, parse } from "node:path";
import { test } from "node:test";

import { WorkspaceRegistry } from "../src/index.js";

const T0 = "2026-08-14T00:00:00.000Z";

async function withRegistry(run: (registry: WorkspaceRegistry, profile: string) => Promise<void>): Promise<void> {
  const profile = await mkdtemp(join(tmpdir(), "omp-workspace-registry-"));
  try {
    const registry = new WorkspaceRegistry(join(profile, "workspaces.json"));
    await registry.load();
    await run(registry, profile);
  } finally {
    await rm(profile, { recursive: true, force: true });
  }
}

test("upserting the same path twice yields the same workspace id", async () => {
  await withRegistry(async (registry, profile) => {
    const dir = join(profile, "alpha");
    await import("node:fs/promises").then((fs) => fs.mkdir(dir, { recursive: true }));
    const first = await registry.upsertByPath(dir, T0);
    const second = await registry.upsertByPath(dir, "2026-08-14T01:00:00.000Z");
    assert.equal(second.workspaceId, first.workspaceId);
    assert.equal(second.name, "alpha");
    assert.equal(second.lastOpenedAt, "2026-08-14T01:00:00.000Z");
    assert.equal(registry.list().length, 1);
  });
});

test("a filesystem root remains named and active across restarts", async () => {
  await withRegistry(async (registry, profile) => {
    const root = await registry.upsertByPath(parse(profile).root, T0);
    assert.equal(root.name, root.canonicalPath);
    await registry.upsertByPath(root.canonicalPath, T0, "");
    const restarted = new WorkspaceRegistry(registry.path);
    await restarted.load();
    assert.equal(restarted.activeWorkspaceId, root.workspaceId);
    assert.equal(restarted.get(root.workspaceId)?.name, root.name);
  });
});

test("repairs legacy empty names and a removed active id in one recovery write", async () => {
  await withRegistry(async (registry, profile) => {
    const kept = await registry.upsertByPath(profile, T0, "Named project");
    const root = await registry.upsertByPath(parse(profile).root, "2026-08-14T01:00:00.000Z");
    const original = JSON.stringify({ activeWorkspaceId: "removed", workspaces: [kept, { ...root, name: "" }] });
    await writeFile(registry.path, original);
    const restarted = new WorkspaceRegistry(registry.path);
    await restarted.load();
    assert.equal(restarted.activeWorkspaceId, root.workspaceId);
    assert.equal(restarted.get(kept.workspaceId)?.name, kept.name);
    assert.equal(JSON.parse(await readFile(registry.path, "utf8")).workspaces[0].name, root.canonicalPath);
    await new WorkspaceRegistry(registry.path).load();
    const copies = (await readdir(profile)).filter(name => name.startsWith("workspaces.json.recovery-"));
    assert.equal(copies.length, 1);
    assert.equal(await readFile(join(profile, copies[0]!), "utf8"), original);
  });
});

test("a missing directory throws and registers nothing", async () => {
  await withRegistry(async (registry, profile) => {
    const missing = join(profile, "does-not-exist");
    await assert.rejects(() => registry.upsertByPath(missing, T0), /does not exist/u);
    assert.deepEqual(registry.list(), []);
  });
});

test("a regular file is rejected as a workspace directory", async () => {
  await withRegistry(async (registry, profile) => {
    const file = join(profile, "file.txt");
    await writeFile(file, "not a directory");
    await assert.rejects(() => registry.upsertByPath(file, T0), /not a directory/u);
  });
});

test("list() returns records including the Host-only canonicalPath", async () => {
  await withRegistry(async (registry, profile) => {
    const dirA = join(profile, "aaa");
    const dirB = join(profile, "bbb");
    const fs = await import("node:fs/promises");
    await fs.mkdir(dirA, { recursive: true });
    await fs.mkdir(dirB, { recursive: true });
    await registry.upsertByPath(dirA, "2026-08-14T02:00:00.000Z");
    await registry.upsertByPath(dirB, "2026-08-14T03:00:00.000Z");
    const list = registry.list();
    // Newest first.
    assert.equal(list[0]!.name, "bbb");
    assert.equal(list[1]!.name, "aaa");
    for (const entry of list) {
      assert.equal(typeof entry.canonicalPath, "string");
      assert.ok(entry.canonicalPath.length > 0, "Host list must carry the canonical path");
      assert.equal(entry.workspaceId.length > 0, true);
    }
  });
});

test("touch updates lastOpenedAt and makes the workspace active", async () => {
  await withRegistry(async (registry, profile) => {
    const dir = join(profile, "alpha");
    const fs = await import("node:fs/promises");
    await fs.mkdir(dir, { recursive: true });
    const stored = await registry.upsertByPath(dir, T0);
    assert.equal(registry.activeWorkspaceId, stored.workspaceId);
    const touched = await registry.touch(stored.workspaceId, "2026-08-14T04:00:00.000Z");
    assert.equal(touched.lastOpenedAt, "2026-08-14T04:00:00.000Z");
    assert.equal(registry.activeWorkspaceId, stored.workspaceId);
  });
});

test("touch throws for an unknown id and for a vanished directory", async () => {
  await withRegistry(async (registry, profile) => {
    await assert.rejects(() => registry.touch("nope", T0), /unknown workspace id/u);
    const dir = join(profile, "alpha");
    const fs = await import("node:fs/promises");
    await fs.mkdir(dir, { recursive: true });
    const stored = await registry.upsertByPath(dir, T0);
    await fs.rm(dir, { recursive: true, force: true });
    await assert.rejects(() => registry.touch(stored.workspaceId, T0), /no longer exists/u);
  });
});

test("a fresh registry reloads the persisted file", async () => {
  await withRegistry(async (registry, profile) => {
    const dir = join(profile, "alpha");
    const fs = await import("node:fs/promises");
    await fs.mkdir(dir, { recursive: true });
    await registry.upsertByPath(dir, T0);
    const reloaded = new WorkspaceRegistry(registry.path);
    await reloaded.load();
    const list = reloaded.list();
    assert.equal(list.length, 1);
    assert.equal(list[0]!.name, "alpha");
    assert.equal(list[0]!.canonicalPath.length > 0, true);
    assert.equal(reloaded.activeWorkspaceId, registry.activeWorkspaceId);
  });
});

test("startup selects the most recent usable workspace when the active directory disappeared", async () => {
  await withRegistry(async (registry, profile) => {
    const usable = join(profile, "project"), vanished = join(profile, "old-install", "runtime");
    await mkdir(usable);
    await mkdir(vanished, { recursive: true });
    const project = await registry.upsertByPath(usable, T0);
    const stale = await registry.upsertByPath(vanished, "2026-08-14T01:00:00.000Z");
    await rm(join(profile, "old-install"), { recursive: true });

    const reloaded = new WorkspaceRegistry(registry.path);
    await reloaded.load();
    assert.equal(reloaded.activeWorkspaceId, project.workspaceId);
    assert.equal(reloaded.list().length, 2, "old records remain available for recovery");
    assert.equal(reloaded.get(stale.workspaceId)?.unavailable, true);
    assert.equal(JSON.parse(await readFile(registry.path, "utf8")).activeWorkspaceId, project.workspaceId);
    const copy = (await readdir(profile)).find(name => name.startsWith("workspaces.json.recovery-"))!;
    assert.equal(JSON.parse(await readFile(join(profile, copy), "utf8")).activeWorkspaceId, stale.workspaceId);
  });
});

test("forgetting stale records preserves session files and a record whose directory returned", async () => {
  await withRegistry(async (registry, profile) => {
    const missing = join(profile, "missing"), restored = join(profile, "restored"), live = join(profile, "live");
    await Promise.all([missing, restored, live].map(dir => mkdir(dir)));
    const stale = await registry.upsertByPath(missing, T0);
    const returning = await registry.upsertByPath(restored, T0);
    const project = await registry.upsertByPath(live, T0);
    const session = join(profile, "session.jsonl");
    await writeFile(session, "history to preserve\n");
    await Promise.all([missing, restored].map(dir => rm(dir, { recursive: true })));
    await registry.refreshAvailability();
    assert.equal(registry.get(returning.workspaceId)?.unavailable, true);
    await mkdir(restored);

    await registry.forgetUnavailable();
    assert.equal(registry.get(stale.workspaceId), undefined);
    assert.equal(registry.get(returning.workspaceId)?.unavailable, undefined);
    assert.equal(registry.activeWorkspaceId, project.workspaceId);
    assert.equal(await readFile(session, "utf8"), "history to preserve\n");
    const copy = (await readdir(profile)).find(name => name.startsWith("workspaces.json.recovery-"))!;
    assert.equal(JSON.parse(await readFile(join(profile, copy), "utf8")).workspaces.length, 3);
  });
});

test("remove drops the record only, keeping the directory and sessions on disk", async () => {
  await withRegistry(async (registry, profile) => {
    const dirA = join(profile, "aaa"), dirB = join(profile, "bbb");
    await Promise.all([dirA, dirB].map(dir => mkdir(dir)));
    const session = join(profile, "session.jsonl");
    await writeFile(session, "history to preserve\n");
    const kept = await registry.upsertByPath(dirA, T0);
    const removed = await registry.upsertByPath(dirB, "2026-08-14T01:00:00.000Z");

    await registry.remove(removed.workspaceId);

    assert.equal(registry.get(removed.workspaceId), undefined);
    assert.equal(registry.activeWorkspaceId, kept.workspaceId);
    assert.ok(existsSync(dirA) && existsSync(dirB));
    assert.equal(await readFile(session, "utf8"), "history to preserve\n");
    const copy = (await readdir(profile)).find(name => name.startsWith("workspaces.json.recovery-"))!;
    assert.equal(JSON.parse(await readFile(join(profile, copy), "utf8")).workspaces.length, 2);
    const reloaded = new WorkspaceRegistry(registry.path);
    await reloaded.load();
    assert.equal(reloaded.list().length, 1);
    assert.equal(reloaded.list()[0]!.name, "aaa");
  });
});

test("remove rejects an unknown id without touching the registry", async () => {
  await withRegistry(async (registry, profile) => {
    const dir = join(profile, "alpha");
    await mkdir(dir);
    await registry.upsertByPath(dir, T0);
    const before = (await readdir(profile)).filter(name => name.startsWith("workspaces.json.recovery-")).length;
    await assert.rejects(() => registry.remove("nope"), /unknown workspace id/u);
    assert.equal((await readdir(profile)).filter(name => name.startsWith("workspaces.json.recovery-")).length, before);
    assert.equal(registry.list().length, 1);
  });
});

test("remove migrates activity through each surviving record down to none", async () => {
  await withRegistry(async (registry, profile) => {
    const dirA = join(profile, "aaa"), dirB = join(profile, "bbb"), dirC = join(profile, "ccc");
    await Promise.all([dirA, dirB, dirC].map(dir => mkdir(dir)));
    const a = await registry.upsertByPath(dirA, T0);
    const b = await registry.upsertByPath(dirB, "2026-08-14T01:00:00.000Z");
    const c = await registry.upsertByPath(dirC, "2026-08-14T02:00:00.000Z");
    assert.equal(registry.activeWorkspaceId, c.workspaceId);

    await registry.remove(c.workspaceId);
    assert.equal(registry.activeWorkspaceId, b.workspaceId);
    await registry.remove(b.workspaceId);
    assert.equal(registry.activeWorkspaceId, a.workspaceId);
    await registry.remove(a.workspaceId);
    assert.equal(registry.activeWorkspaceId, undefined);

    const reloaded = new WorkspaceRegistry(registry.path);
    await reloaded.load();
    assert.equal(reloaded.list().length, 0);
    assert.equal(reloaded.activeWorkspaceId, undefined);
  });
});

test("removing an active record whose directory vanished migrates to a live record", async () => {
  await withRegistry(async (registry, profile) => {
    const live = join(profile, "live"), vanished = join(profile, "old-install");
    await Promise.all([live, vanished].map(dir => mkdir(dir)));
    const liveRecord = await registry.upsertByPath(live, T0);
    const stale = await registry.upsertByPath(vanished, "2026-08-14T01:00:00.000Z");
    await rm(vanished, { recursive: true, force: true });
    assert.equal(registry.activeWorkspaceId, stale.workspaceId, "no refreshAvailability ran");

    await registry.remove(stale.workspaceId);
    assert.equal(registry.activeWorkspaceId, liveRecord.workspaceId);
  });
});

test("startup with only stale workspaces leaves the project picker available without an active dead path", async () => {
  await withRegistry(async (registry, profile) => {
    const vanished = join(profile, "old-install");
    await mkdir(vanished);
    await registry.upsertByPath(vanished, T0);
    await rm(vanished, { recursive: true });

    const reloaded = new WorkspaceRegistry(registry.path);
    await reloaded.load();
    assert.equal(reloaded.activeWorkspaceId, undefined);
    assert.equal(reloaded.list().length, 1);
  });
});

test("availability refreshes share one scan, cache briefly, and allow forced refreshes", async (t) => {
  await withRegistry(async (_registry, profile) => {
    let clock = 0;
    const registry = new WorkspaceRegistry(join(profile, "cached-workspaces.json"), { now: () => clock });
    const dir = join(profile, "project");
    await mkdir(dir);
    const stored = await registry.upsertByPath(dir, T0);
    const probes = t.mock.method(fsPromises, "lstat");
    syncBuiltinESMExports();
    try {
      const first = registry.refreshAvailability();
      assert.equal(registry.refreshAvailability(), first);
      await first;
      assert.equal(probes.mock.callCount(), 1);
      await rm(dir, { recursive: true });
      clock = 4_999;
      await registry.refreshAvailability();
      assert.equal(probes.mock.callCount(), 1);
      assert.equal(registry.get(stored.workspaceId)?.unavailable, undefined, "inside the TTL reads reuse memory");

      const forced = registry.refreshAvailability({ force: true });
      assert.equal(registry.refreshAvailability({ force: true }), forced);
      await forced;
      assert.equal(probes.mock.callCount(), 2);
      assert.equal(registry.get(stored.workspaceId)?.unavailable, true);
      await mkdir(dir);
      clock += 5_000;
      await registry.refreshAvailability();
      assert.equal(probes.mock.callCount(), 3);
      assert.equal(registry.get(stored.workspaceId)?.unavailable, undefined);
    } finally {
      t.mock.restoreAll();
      syncBuiltinESMExports();
    }
  });
});

test("a forced refresh arriving during a regular scan checks disk again after that scan", async (t) => {
  await withRegistry(async (registry, profile) => {
    const dir = join(profile, "project");
    await mkdir(dir);
    const stored = await registry.upsertByPath(dir, T0);
    const lstat = fsPromises.lstat;
    let release = () => {};
    let started = () => {};
    const gate = new Promise<void>(resolve => { release = resolve; });
    const checking = new Promise<void>(resolve => { started = resolve; });
    let checks = 0;
    t.mock.method(fsPromises, "lstat", async (...args: Parameters<typeof lstat>) => {
      checks += 1;
      const metadata = await lstat(...args);
      if (checks === 1) {
        started();
        await gate;
      }
      return metadata;
    });
    syncBuiltinESMExports();
    try {
      const first = registry.refreshAvailability();
      await checking;
      await rm(dir, { recursive: true });
      const forced = registry.refreshAvailability({ force: true });
      assert.equal(registry.refreshAvailability({ force: true }), forced);
      release();
      await Promise.all([first, forced]);
      assert.equal(checks, 2);
      assert.equal(registry.get(stored.workspaceId)?.unavailable, true);
    } finally {
      release();
      t.mock.restoreAll();
      syncBuiltinESMExports();
    }
  });
});

test("load forces a new availability check within the previous refresh TTL", async () => {
  await withRegistry(async (registry, profile) => {
    const dir = join(profile, "project");
    await mkdir(dir);
    const stored = await registry.upsertByPath(dir, T0);
    await registry.refreshAvailability();
    await rm(dir, { recursive: true });
    await registry.load();
    assert.equal(registry.get(stored.workspaceId)?.unavailable, true);
    assert.equal(registry.activeWorkspaceId, undefined);
  });
});

test("removing the active workspace refreshes surviving paths before selecting a fallback", async () => {
  await withRegistry(async (registry, profile) => {
    const live = join(profile, "live"), stale = join(profile, "stale"), active = join(profile, "active");
    await Promise.all([live, stale, active].map(dir => mkdir(dir)));
    const kept = await registry.upsertByPath(live, T0);
    const removed = await registry.upsertByPath(stale, "2026-08-14T01:00:00.000Z");
    const current = await registry.upsertByPath(active, "2026-08-14T02:00:00.000Z");
    await registry.refreshAvailability();
    await rm(stale, { recursive: true });
    await registry.remove(current.workspaceId);
    assert.equal(registry.get(removed.workspaceId)?.unavailable, true);
    assert.equal(registry.activeWorkspaceId, kept.workspaceId);
  });
});
