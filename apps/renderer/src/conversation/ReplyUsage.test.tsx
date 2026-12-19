import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { projectRequestUsage } from "@omp-studio/studio-protocol";
import { I18nProvider } from "../i18n";
import type { AssistantRunEntry } from "./ConversationItemView";
import { ReplyUsage, ReplyUsageProvider } from "./ReplyUsage";
import { buildTimeline, emptyConversationState } from "./conversationViewModel";

afterEach(cleanup);

it("shows the whole turn across a tool call, excludes cache reads and preserves request details when switching languages", () => {
  const entries: AssistantRunEntry[] = ["toolUse", "stop"].map((stopReason, index) => ({
    row: { type: "assistant", itemId: String(index), createdAt: "2026-12-12T00:00:01Z", segments: [], status: "completed", presentation: "reply",
      requestUsage: projectRequestUsage({ stopReason, completedAt: Date.parse("2026-12-12T00:00:04Z"), usage: {
        input: 100, output: 20, cacheWrite: 4, orchestration: { input: 1, output: 2 }, cacheRead: 2500, cost: { total: .02 },
      } }),
    },
  }));
  const page = (lang: "zh" | "en", items: string[], partial = false) => <I18nProvider forcedLanguage={lang}>
    <ReplyUsageProvider rows={partial ? [entries[1]!.row] : [
      { type: "user", itemId: "start", createdAt: "2026-12-12T00:00:00Z", text: "go", blocks: [] }, ...entries.map(e => e.row),
    ]} items={items}>
      <ReplyUsage entries={entries} />
    </ReplyUsageProvider>
  </I18nProvider>;
  const items = ["turn.time", "turn.tokens", "turn.cost", "request.cache"];
  const view = render(page("zh", items));
  expect(screen.getByText("本轮 · 4.0s · 254 tokens · $0.04")).toBeTruthy();
  fireEvent.click(screen.getByText("请求明细 (2)"));
  view.rerender(page("en", items));
  expect(screen.getAllByText("Cache read 2,500")).toHaveLength(2);
  expect(screen.getByText("Request details (2)").closest("details")?.open).toBe(true);
  view.rerender(page("zh", items, true));
  expect(screen.queryByText(/^本轮/)).toBeNull();
  view.rerender(page("zh", []));
  expect(view.container.textContent).toBe("");
});

it("uses the initiating skill's clock across agent prompts and Live delegations", () => {
  const createdAt = "2026-12-12T00:00:01Z";
  const start = Date.parse(createdAt) - 500;
  const base = { kind: "message" as const, createdAt, parentId: null, content: [{ type: "text" as const, text: "go" }] };
  const usage = { input: 10, output: 3, cacheRead: 0, final: false };
  const rows = buildTimeline({ ...emptyConversationState(), items: [
    { ...base, itemId: "start", role: "extension", turnStartedAt: start },
    { ...base, itemId: "tool", role: "assistant", requestUsage: usage },
    { ...base, itemId: "other", role: "user", turnStartedAt: null },
    { ...base, itemId: "live", role: "extension", forwardedBy: "live" },
    { ...base, itemId: "answer", role: "assistant", requestUsage: { ...usage, final: true, completedAt: start + 4000 } },
  ] });
  const entries = rows.flatMap(row => row.type === "assistant" ? [{ row }] : []);
  render(<I18nProvider forcedLanguage="en"><ReplyUsageProvider rows={rows} items={["turn.time", "turn.tokens"]}>
    <ReplyUsage entries={entries} />
  </ReplyUsageProvider></I18nProvider>);
  expect(screen.getByText("This turn · 4.0s · 26 tokens")).toBeTruthy();
});
