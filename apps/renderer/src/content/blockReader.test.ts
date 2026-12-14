import { expect, it, vi } from "vitest";
import { readBlockSlice, type DeferredContentRef, type SessionTranscriptReadBlockInput } from "@omp-studio/studio-protocol";
import { BlockReader, type BlockPage, type BlockScope, type OmittedField } from "./blockReader";
import { ExpandedBlocksCache, INLINE_BLOCK_BYTES } from "./expandedBlocksCache";

const scope: BlockScope = { sessionId: "parent" as never, agentId: "agent" as never, childSessionId: "child" as never };
const location = { itemId: "message", part: "text", blockIndex: 2 } as const;
function projection(text: string, version: string, source: "runtime" | "archive") {
  const bytes = new TextEncoder().encode(text);
  const ref: DeferredContentRef = { source, version, part: "text", ref: source + ".private", totalBytes: bytes.length };
  const target: OmittedField = { location, omission: { state: "deferred", ref } };
  return { target, slice: (input: SessionTranscriptReadBlockInput) => readBlockSlice(ref, bytes, input)! };
}

it("reassembles escaped scalars through the legacy locator and the newly issued handle", async () => {
  const text = "\ufeff" + '中文😺\n\\"'.repeat(17000);
  const record = projection(text, "v1", "archive");
  const query = vi.fn(async (input: SessionTranscriptReadBlockInput) => record.slice(input));
  const page = await new BlockReader(query, scope, { location }).read(0, true);
  expect(page.text).toBe(text);
  expect(page.offset).toBe(0);
  expect(query.mock.calls.length).toBeGreaterThan(2);
  expect(query.mock.calls[0]![0]).toMatchObject({ ...scope, relocate: location });
  expect(query.mock.calls.slice(1).every(([input]) => input.ref === "archive.private" && !input.relocate)).toBe(true);
});

it("discards a partial inline result if the authority replaces the record between slices", async () => {
  const old = projection("x".repeat(150000), "old", "runtime");
  const current = projection("海".repeat(60000), "new", "archive");
  const query = vi.fn(async (input: SessionTranscriptReadBlockInput) => {
    if (!input.offset) return old.slice(input);
    if (input.ref === "runtime.private") throw { code: "CURSOR_STALE" };
    return current.slice(input);
  });
  const reader = new BlockReader(query, scope, old.target);
  expect((await reader.read(0, true)).text).toBe("海".repeat(60000));
  expect(query.mock.calls[2]![0]).toMatchObject({ ...scope, relocate: { ...location, previousVersion: "old" } });
  expect(query.mock.calls[2]![0].ref).toBeUndefined();
  expect(query.mock.calls.at(-1)![0].version).toBe("new");
});

it("stops at one page for a large legacy block and aborts the previous request on replacement", async () => {
  const record = projection("a".repeat(INLINE_BLOCK_BYTES + 1), "v", "archive");
  const pending = Promise.withResolvers<BlockPage>();
  const query = vi.fn(async (input: SessionTranscriptReadBlockInput, _signal: AbortSignal) => record.slice(input))
    .mockImplementationOnce(() => pending.promise);
  const reader = new BlockReader(query, scope, { location });
  const late = reader.read(0, true);
  reader.invalidate();
  expect(query.mock.calls[0]![1].aborted).toBe(true);
  const page = await reader.read(0, true);
  expect(page.nextOffset).toBeGreaterThan(0);
  expect(query).toHaveBeenCalledTimes(2);
  pending.resolve(page);
  await expect(late).rejects.toMatchObject({ name: "AbortError" });
});

it("shares a 16 MiB budget across ten sessions and evicts inactive projections first", () => {
  const cache = new ExpandedBlocksCache();
  const client = {};
  const scopes = Array.from({ length: 10 }, (_, i) => cache.scope(client, String(i)));
  const active = scopes[0]!;
  expect(new Set([active, cache.scope({}, "0"), cache.scope(client, "0", "agent"), cache.scope(client, "0", "agent", "child")]).size).toBe(4);
  const release = cache.retain(active);
  const body = "x".repeat(INLINE_BLOCK_BYTES);
  for (const scope of scopes) for (let i = 0; i < 10; i++) cache.put(scope, scope + i, body);
  expect(cache.diagnostics().expandedBytes).toBeLessThanOrEqual(16 * 1024 * 1024);
  expect(cache.get(active + 0)).toBe(body);
  expect(cache.get(scopes[1]! + 0)).toBeUndefined();
  expect(cache.get(scopes[9]! + 9)).toBe(body);
  cache.put(active, "oversized", body + "x");
  expect(cache.get("oversized")).toBeUndefined();
  release();
  expect(cache.diagnostics().expandedActiveScopes).toBe(0);
  for (let i = 0; i < 600; i++) cache.put(active, String(i), "😺");
  expect(cache.diagnostics().expandedEntries).toBe(512);
});
