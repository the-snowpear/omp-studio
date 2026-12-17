import { expect, it } from "vitest";
import { GraphicLeasePool, graphicLeasePool, graphicParsePool } from "./graphic-pool";
it("limits live previews and never starts a hidden queued preview", async () => {
  const pool = new GraphicLeasePool(1, 2);
  const starts: string[] = [];
  const first = pool.request(() => starts.push("first"));
  const hidden = pool.request(() => starts.push("hidden"));
  pool.request(() => starts.push("next"));
  expect(() => pool.request(() => starts.push("overflow"))).toThrow();
  await Promise.resolve();
  expect(starts).toEqual(["first"]);
  hidden();
  first();
  await Promise.resolve();
  expect(starts).toEqual(["first", "next"]);
});

it("limits mounted GPU previews to two without blocking background parsing", async () => {
  const started: string[] = [];
  const leases = ["a", "b", "c"].map(id => graphicLeasePool.request(() => started.push(id)));
  const parser = graphicParsePool.request(() => started.push("parse"));
  try {
    await Promise.resolve();
    expect(started).toEqual(["a", "b", "parse"]);
    leases[0]!();
    await Promise.resolve();
    expect(started).toEqual(["a", "b", "parse", "c"]);
    expect(graphicLeasePool.active).toBe(2);
  } finally { parser(); leases.forEach(release => release()); }
});
