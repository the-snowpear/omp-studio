import assert from "node:assert/strict";
import test from "node:test";
import { SharedArchiveTelemetry, SharedProjectReads } from "../src/shared-reads.js";
import { createDefaultHostDiagnosticsFactory, StudioHostClientFacade, type HostExtensibilityService } from "../src/index.js";
import type { HostBackend } from "@omp-studio/studio-host";
import { hostText } from "../src/locale.js";

test("bootstrap starts manifests and resident reads before any one finishes", async () => {
  const started: string[] = [];
  let finishCapabilities!: (value: undefined) => void;
  const capabilities = new Promise<undefined>(resolve => { finishCapabilities = resolve; });
  const facade = new StudioHostClientFacade({
    authority: { authorityId: "authority" as never, authorityEpoch: 1 as never }, platform: "win32", arch: "x64", backend: {} as HostBackend,
    capabilityManifest: () => { started.push("capabilities"); return capabilities; },
    commandManifest: () => { started.push("commands"); return undefined; },
    residents: { list: async () => { started.push("residents"); return { residents: [], generatedAt: "2026-12-08T00:00:00Z" }; } },
    catalog: { list: () => [] }, diagnostics: createDefaultHostDiagnosticsFactory(),
    install: async () => ({ status: "installed", signature: "unknown" }),
  });
  try {
    const pending = facade.bootstrap();
    assert.deepEqual(started, ["capabilities", "commands", "residents"]);
    finishCapabilities(undefined);
    await pending;
  } finally { finishCapabilities(undefined); await facade.close(); }
});

test("switching language refreshes localized Skills reads without a configuration write", async () => {
  const previous = process.env.OMP_STUDIO_LOCALE;
  let reads = 0;
  const facade = new StudioHostClientFacade({
    authority: { authorityId: "authority" as never, authorityEpoch: 1 as never }, platform: "win32", arch: "x64", backend: {} as HostBackend,
    capabilityManifest: () => undefined, commandManifest: () => undefined, catalog: { list: () => [] },
    diagnostics: createDefaultHostDiagnosticsFactory(), install: async () => ({ status: "installed", signature: "unknown" }),
    workspaceCwd: () => "project", projectReads: new SharedProjectReads(),
    extensibility: { get: async () => {
      reads++;
      return { skills: [], plugins: [], warnings: [], generatedAt: "2026-11-15T00:00:00Z", unavailableReason: hostText("技能不可用", "Skills unavailable") };
    } } as unknown as HostExtensibilityService,
  });
  try {
    process.env.OMP_STUDIO_LOCALE = "zh";
    const zh = await facade.query({ queryName: "skills.get", input: {} });
    process.env.OMP_STUDIO_LOCALE = "en";
    const en = await facade.query({ queryName: "skills.get", input: {} });
    const cached = await facade.query({ queryName: "skills.get", input: {} });
    assert.ok(zh.ok && en.ok && cached.ok);
    assert.equal(zh.result.unavailableReason, "技能不可用");
    assert.equal(en.result.unavailableReason, "Skills unavailable");
    assert.equal(cached.result.unavailableReason, "Skills unavailable");
    assert.equal(reads, 2);
  } finally {
    await facade.close();
    if (previous === undefined) delete process.env.OMP_STUDIO_LOCALE; else process.env.OMP_STUDIO_LOCALE = previous;
  }
});

test("switching projects before a queued read starts cannot cache the next project's settings under the previous project", async () => {
  let workspace = "project-a", reads = 0;
  const extensibility = Object.defineProperty({}, "get", { get() {
    const selected = workspace;
    return () => { reads++; return { skills: [], plugins: [], warnings: [], generatedAt: "2026-11-10T00:00:00Z", unavailableReason: selected }; };
  } }) as HostExtensibilityService;
  const facade = new StudioHostClientFacade({
    authority: { authorityId: "authority" as never, authorityEpoch: 1 as never }, platform: "win32", arch: "x64", backend: {} as HostBackend,
    capabilityManifest: () => undefined, commandManifest: () => undefined, catalog: { list: () => [] },
    diagnostics: createDefaultHostDiagnosticsFactory(), install: async () => ({ status: "installed", signature: "unknown" }),
    workspaceCwd: () => workspace, extensibility, projectReads: new SharedProjectReads(),
  });
  try {
    const first = facade.query({ queryName: "skills.get", input: {} });
    workspace = "project-b";
    const second = facade.query({ queryName: "skills.get", input: {} });
    const firstResult = await first, secondResult = await second;
    assert.ok(firstResult.ok); assert.equal(firstResult.result.unavailableReason, "project-a");
    assert.ok(secondResult.ok); assert.equal(secondResult.result.unavailableReason, "project-b");
    workspace = "project-a";
    const cached = await facade.query({ queryName: "skills.get", input: {} });
    assert.ok(cached.ok); assert.equal(cached.result.unavailableReason, "project-a"); assert.equal(reads, 2);
  } finally { await facade.close(); }
});

test("environment changes bypass old telemetry flights and invalidate their completed results", async () => {
  const reads = new SharedArchiveTelemetry<number>(), signal = new AbortController().signal;
  let finish!: (n: number) => void;
  const first = reads.read("session:revision", signal, () => new Promise<number>(resolve => { finish = resolve; }));
  await new Promise(resolve => setImmediate(resolve));
  reads.invalidate();
  const second = reads.read("session:revision", signal, async () => 2);
  finish(1); assert.equal(await first, 1); assert.equal(await second, 2);
  assert.equal(await reads.read("session:revision", signal, async () => 3), 2);
  reads.invalidate(); assert.equal(await reads.read("session:revision", signal, async () => 4), 4);
  await reads.dispose();
});

test("two views share project reads; invalidated in-flight results cannot repopulate the cache", async () => {
  const reads = new SharedProjectReads();
  let resolve!: (value: number) => void, calls = 0;
  const run = () => { calls++; return new Promise<number>(done => { resolve = done; }); };
  const a = reads.read("workspace:models", run), b = reads.read("workspace:models", run);
  await Promise.resolve();
  assert.equal(calls, 1);
  reads.invalidate(); resolve(1);
  assert.deepEqual(await Promise.all([a, b]), [1, 1]);
  assert.equal(await reads.read("workspace:models", async () => 2), 2);
});

test("closing one view keeps another view's telemetry; last consumer cancels and serial cleanup completes before next probe", async () => {
  const reads = new SharedArchiveTelemetry<number>();
  const first = new AbortController(), second = new AbortController(), third = new AbortController();
  let calls = 0, cleaned = false;
  let finishCleanup!: () => void;
  const run = (signal: AbortSignal) => new Promise<number>(resolve => {
    calls++;
    signal.addEventListener("abort", () => { finishCleanup = () => { cleaned = true; resolve(1); }; });
  });
  const a = reads.read("a", first.signal, run), b = reads.read("a", second.signal, run);
  const aRejected = assert.rejects(a), bRejected = assert.rejects(b);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(calls, 1);
  first.abort(); await aRejected; assert.equal(typeof finishCleanup, "undefined");
  second.abort(); await bRejected;
  const c = reads.read("b", third.signal, async () => { assert.equal(cleaned, true); return 2; });
  finishCleanup(); assert.equal(await c, 2);
});

test("an abandoned queued telemetry read never starts; explicit refresh bypasses successful cache", async () => {
  const reads = new SharedArchiveTelemetry<number>();
  const active = new AbortController(), queued = new AbortController();
  let finish!: (n: number) => void, calls = 0;
  const a = reads.read("a", active.signal, () => new Promise<number>(resolve => { finish = resolve; }));
  const b = reads.read("b", queued.signal, async () => { calls++; return 4; });
  const rejected = assert.rejects(b); queued.abort(); await rejected;
  await new Promise(resolve => setImmediate(resolve)); finish(1); await a;
  assert.equal(await reads.read("a", active.signal, async () => 2), 1);
  assert.equal(await reads.read("a", active.signal, async () => 3, true), 3);
  assert.equal(calls, 0);
});
