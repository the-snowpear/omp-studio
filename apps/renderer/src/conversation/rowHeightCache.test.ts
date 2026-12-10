import { describe, expect, it } from "vitest";
import { DEFAULT_ROW_ESTIMATE, lastKnownRowHeightContext, rememberRowHeightContext, rememberRowHeight, resetRowHeightCache, rowHeightEstimate } from "./rowHeightCache";

describe("rowHeightCache", () => {
  it("seeds a remount with the last measured context and forgets it on font changes", () => {
    resetRowHeightCache();
    const context = { width: 800, typography: "14px", panel: "conversation-a" };
    rememberRowHeightContext(context);
    rememberRowHeight("row", 210, context);
    rememberRowHeightContext({ ...context, width: 0 });
    const other = { width: 400, typography: "14px", panel: "conversation-b" };
    rememberRowHeightContext(other);
    rememberRowHeight("row", 420, other);
    expect(rowHeightEstimate("row", lastKnownRowHeightContext("conversation-a"))).toBe(210);
    expect(rowHeightEstimate("row", lastKnownRowHeightContext("conversation-b"))).toBe(420);
    resetRowHeightCache();
    expect(lastKnownRowHeightContext("conversation-a")).toBeUndefined();
  });
  it("未记忆的键回退默认估高", () => {
    resetRowHeightCache();
    expect(rowHeightEstimate(undefined)).toBe(DEFAULT_ROW_ESTIMATE);
    expect(rowHeightEstimate("missing")).toBe(DEFAULT_ROW_ESTIMATE);
  });

  it("记忆行高后按行键取回，零与负值忽略", () => {
    resetRowHeightCache();
    rememberRowHeight("row-a", 218.5);
    expect(rowHeightEstimate("row-a")).toBe(218.5);
    rememberRowHeight("row-a", 0);
    rememberRowHeight("row-b", -3);
    expect(rowHeightEstimate("row-a")).toBe(218.5);
    expect(rowHeightEstimate("row-b")).toBe(DEFAULT_ROW_ESTIMATE);
  });

  it("keeps a bounded LRU and evicts the oldest context", () => {
    resetRowHeightCache();
    rememberRowHeight("keep", 100);
    for (let index = 0; index < 8192; index += 1) rememberRowHeight(`row-${index}`, 50);
    expect(rowHeightEstimate("keep")).toBe(DEFAULT_ROW_ESTIMATE);
    expect(rowHeightEstimate("row-0")).toBe(50);
    rememberRowHeight("fresh", 80);
    expect(rowHeightEstimate("fresh")).toBe(80);
  });
});
