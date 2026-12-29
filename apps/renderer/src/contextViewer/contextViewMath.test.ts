import { describe, expect, it } from "vitest";
import type { ContextCategorySummary, ContextEntrySummary, ContextViewIndex } from "@omp-studio/studio-protocol";
import {
  allocateTokens,
  allocateUsage,
  compactTokens,
  contextSourceLabel,
  contextUsageBreakdown,
  serverToolLabel,
  entryTokenLabel,
  formatShare,
  groupEntries,
  meterSegments,
} from "./contextViewMath";

const category = (id: ContextCategorySummary["id"], tokens: number, extra: Partial<ContextCategorySummary> = {}): ContextCategorySummary => ({ id, label: id, tokens, entries: 1, ...extra });

const index = (extra: Partial<ContextViewIndex> = {}): ContextViewIndex => ({
  sessionId: "s",
  snapshotId: "snap",
  capturedAt: "2026-11-01T10:00:00.000Z",
  contextWindow: 100,
  usedTokens: 60,
  freeTokens: 30,
  bufferTokens: 10,
  thresholdTokens: null,
  savedTokens: 0,
  truncated: false,
  categories: [category("system-prompt", 40), category("skills", 20)],
  ...extra,
});

const entry = (id: string, extra: Partial<ContextEntrySummary> = {}): ContextEntrySummary => ({ id, label: id, tokens: 100, bytes: 10, ...extra });

describe("contextViewMath", () => {
  it("splits a total by weight without losing or inventing tokens", () => {
    expect(allocateTokens([3, 1, 1], 10)).toEqual([6, 2, 2]);
    expect(allocateTokens([1, 1, 1], 10)).toEqual([4, 3, 3]);
    expect(allocateTokens([1, 1], 10)!.reduce((sum, value) => sum + value, 0)).toBe(10);
    expect(allocateTokens([0, 0], 10)).toBeUndefined();
  });

  it("attributes usage to categories and their tool groups", () => {
    const allocation = allocateUsage(
      [
        category("tool-output", 30, {
          children: [{ id: "tool-output", label: "bash", key: "tool-output/tool-0", tokens: 20, entries: 1 }],
        }),
        category("user-messages", 10),
      ],
      60,
    )!;
    expect(allocation.get("tool-output")).toBe(45);
    expect(allocation.get("tool-output/tool-0")).toBe(45);
    expect(allocation.get("user-messages")).toBe(15);
  });

  it("attributes smaller server occupancy once, including instruction files but not tool request counts", () => {
    const usage = { contextWindow: 1000, usedTokens: 50, percent: 5, anchored: true, contextTokensSource: "server" as const,
      serverContextTokens: 45, messagesTokens: 50, instructionFilesTokens: 30, systemContextTokens: 10,
      systemPromptTokens: 10, skillsTokens: 0, systemToolsTokens: 0 };
    const { rows, segments, freeTokens } = contextUsageBreakdown(usage, false);
    expect(rows.find(row => row.id === "instructions")?.tokens).toBe(15);
    expect(segments.reduce((sum, group) => sum + group.tokens, freeTokens)).toBe(1000);
    expect(contextSourceLabel(usage, false)).toBe("Server report + estimated tail");
    expect(contextSourceLabel(usage, false, "persisted")).toBe("Archive · Last observed");
    expect(contextSourceLabel(usage, true, "archive-recomputed")).toBe("归档 · 重新估算");
    expect(serverToolLabel({ webFetch: 3 }, true)).toBe("上次响应 · 服务端工具 · 抓取 3 次");
  });

  it("keeps legacy category counts and meters only the missing usage as unattributed", () => {
    const usage = { contextWindow: 1000, usedTokens: 200, percent: 20, anchored: true,
      messagesTokens: 60, systemContextTokens: 10, systemPromptTokens: 10, skillsTokens: 5, systemToolsTokens: 15 };
    const { rows, segments, freeTokens } = contextUsageBreakdown(usage, false);
    expect(Object.fromEntries(rows.map(row => [row.id, row.tokens]))).toEqual({
      messages: 60, tools: 15, context: 10, prompt: 10, skills: 5, unattributed: 100,
    });
    expect(segments.find(segment => segment.id === "unattributed")).toMatchObject({ label: "Unattributed", tokens: 100 });
    expect(segments.reduce((sum, group) => sum + group.tokens, freeTokens)).toBe(1000);
    expect(freeTokens).toBe(800);
    for (const complete of [{ instructionFilesTokens: 0 }, { contextTokensSource: "server" as const, serverContextTokens: 200 }]) {
      const calibrated = contextUsageBreakdown({ ...usage, ...complete }, true);
      expect(calibrated.rows.find(row => row.id === "messages")?.tokens).toBe(120);
      expect(calibrated.rows.some(row => row.id === "unattributed")).toBe(false);
    }
  });

  it("shows usage even when an old snapshot supplies no nonzero category weights", () => {
    const { rows, segments } = contextUsageBreakdown({ contextWindow: 100, usedTokens: 20, percent: 20, anchored: false,
      messagesTokens: 0, systemContextTokens: 0, systemPromptTokens: 0, skillsTokens: 0, systemToolsTokens: 0 }, true);
    expect(rows.find(row => row.id === "unattributed")).toMatchObject({ label: "未归属", tokens: 20 });
    expect(segments.reduce((sum, part) => sum + part.tokens, 0)).toBe(20);
  });

  it("formats shares and small values", () => {
    expect(formatShare(220_400, 1_000_000)).toBe("22.0%");
    expect(formatShare(449, 1_000_000)).toBe("<0.1%");
    expect(formatShare(0, 1_000_000)).toBe("0.0%");
    expect(formatShare(1, 0)).toBe("—");
    expect(compactTokens(1_234_567)).toBe("1.23M");
    expect(compactTokens(12_345)).toBe("12.3k");
    expect(compactTokens(987)).toBe("987");
  });

  it("groups native prompt weights without counting source placeholders twice and keeps the window whole", () => {
    const segments = meterSegments(index(), undefined);
    expect(segments.map(segment => segment.key)).toEqual(["system", "buffer", "free"]);
    expect(segments[0]?.tokens).toBe(60);
    expect(segments.reduce((sum, segment) => sum + segment.tokens, 0)).toBe(100);
    expect(segments.at(-2)?.striped).toBe(true);
  });

  it("never reports zero tokens for members of a thinking group", () => {
    const group = { id: "thinking-1", label: "Message 4", tokens: 15_000 };
    expect(entryTokenLabel(entry("a", { tokens: 0, thinkingGroup: group }), true)).toBe("—");
    expect(entryTokenLabel(entry("b", { interrupted: true }), true)).toBe("N/A · 已中断");
    expect(entryTokenLabel(entry("c", { tokens: 1 }), true)).toBe("1 token");
    expect(entryTokenLabel(entry("d", { tokens: 1_200 }), false)).toBe("1,200 tokens");
  });

  it("groups consecutive thinking entries and repeats the heading across page breaks", () => {
    const group = { id: "thinking-1", label: "Message 4", tokens: 15_000 };
    const groups = groupEntries([
      entry("a", { thinkingGroup: group }),
      entry("b", { thinkingGroup: group }),
      entry("c"),
      entry("d", { thinkingGroup: group }),
    ]);
    expect(groups.map(item => [item.group?.id ?? item.key, item.entries.length])).toEqual([
      ["thinking-1", 2],
      ["c", 1],
      ["thinking-1", 1],
    ]);
  });
});
