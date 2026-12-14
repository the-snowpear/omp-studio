import { describe, expect, it } from "vitest";
import { COMMAND_FRECENCY_KEY, frecencyScore, readFrecency, recordCommandUse, sortByFrecency } from "./commandFrecency";

function memory() {
  const data = new Map<string, string>();
  return { getItem: (key: string) => data.get(key) ?? null, setItem: (key: string, value: string) => { data.set(key, value); }, data };
}
const DAY = 24 * 60 * 60 * 1000;

describe("command frecency", () => {
  it("records uses without the slash and case-insensitively", () => {
    const store = memory();
    recordCommandUse("/Move", 1000, store);
    recordCommandUse("move", 2000, store);
    expect(readFrecency(store).move?.count).toBeCloseTo(2, 3);
    expect(readFrecency(store).move?.last).toBe(2000);
  });

  it("halves a score every week", () => {
    expect(frecencyScore({ count: 4, last: 0 }, 7 * DAY)).toBeCloseTo(2, 5);
    expect(frecencyScore(undefined, 0)).toBe(0);
  });

  it("orders recent commands first and keeps catalog order for the rest", () => {
    const store = memory();
    const now = 30 * DAY;
    recordCommandUse("tree", now - 40 * DAY + 30 * DAY, store);
    recordCommandUse("perf", now - DAY, store);
    recordCommandUse("perf", now - DAY, store);
    const names = ["compact", "tree", "move", "perf", "loop"];
    expect(sortByFrecency(names, name => name, readFrecency(store), now)).toEqual(["perf", "tree", "compact", "move", "loop"]);
  });

  it("ignores corrupt storage instead of throwing", () => {
    const store = memory();
    store.data.set(COMMAND_FRECENCY_KEY, "{not json");
    expect(readFrecency(store)).toEqual({});
    store.data.set(COMMAND_FRECENCY_KEY, JSON.stringify({ ok: { count: 1, last: 1 }, bad: { count: "x" }, zero: { count: 0, last: 1 } }));
    expect(Object.keys(readFrecency(store))).toEqual(["ok"]);
  });

  it("keeps at most 64 commands", () => {
    const store = memory();
    for (let index = 0; index < 80; index++) recordCommandUse(`cmd${index}`, index, store);
    expect(Object.keys(readFrecency(store))).toHaveLength(64);
    expect(readFrecency(store).cmd79).toBeDefined();
  });
});
