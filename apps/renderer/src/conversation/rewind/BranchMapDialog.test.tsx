import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { StudioClient } from "@omp-studio/client-contract";
import { I18nProvider } from "../../i18n";
import { Runtime195Provider } from "../../client/Runtime195Context";
import { resolveRuntimeCapabilities } from "../../client/runtimeCapabilities";
import { BranchMapDialog } from "./BranchMapDialog";

const scrollIntoView = HTMLElement.prototype.scrollIntoView;
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  HTMLElement.prototype.scrollIntoView = scrollIntoView;
});

it("reprojects the open preview comparison at the selected fork on zh → en → zh", () => {
  vi.stubGlobal("CSS", { escape: String });
  HTMLElement.prototype.scrollIntoView = vi.fn();
  const query = vi.fn();
  const client = { query } as unknown as StudioClient;
  const view = (language: "zh" | "en") => <I18nProvider forcedLanguage={language}>
    <BranchMapDialog client={client} sessionId="s1" preview marks={false} streaming={false} onClose={vi.fn()} onRewound={vi.fn()} />
  </I18nProvider>;
  const { rerender } = render(view("zh"));
  fireEvent.click(screen.getByRole("button", { name: /edit.*2/ }));
  const card = screen.getByText("测试分支").closest("section")!;
  expect(card.textContent).toContain("测试有 2 处失败");
  rerender(view("en"));
  expect(screen.getByText("Test branch").closest("section")).toBe(card);
  expect(card.textContent).toContain("Two tests failed");
  expect(card.textContent).toContain("Let slash commands work");
  rerender(view("zh"));
  expect(card.textContent).toContain("测试有 2 处失败");
  fireEvent.click(screen.getByRole("treeitem", { name: /只在第一行支持/ }));
  fireEvent.keyDown(screen.getByRole("tree"), { key: "Enter" });
  expect(screen.queryByRole("button", { name: "回退到这里" })).toBeNull();
  expect(screen.getByText("已另存为独立会话")).toBeTruthy();
  expect(query).not.toHaveBeenCalled();
});

it("opens the owning session for an external message and keeps shared messages rewindable", async () => {
  vi.stubGlobal("CSS", { escape: String });
  HTMLElement.prototype.scrollIntoView = vi.fn();
  const runtime = resolveRuntimeCapabilities({ version: "19.5.0" });
  const query = vi.fn().mockResolvedValue({
    sessionId: "local", activeLeafId: "current", emptyBranchesFiltered: 0, supportsFineGrainedRewind: true,
    nodes: [
      { id: "shared", messageId: "shared", parentId: null, kind: "user", label: "User", preview: "Shared request",
        createdAt: "2026-12-12T08:00:00Z", onActivePath: true, lane: 0, branchCount: 2, forkedSessionIds: ["fork"] },
      { id: "external", messageId: "external", parentId: "shared", kind: "user", label: "User", preview: "Fork only",
        createdAt: "2026-12-12T08:01:00Z", onActivePath: false, lane: 1, branchCount: 1, ownerSessionId: "fork" },
    ],
  });
  const client = { query } as unknown as StudioClient;
  const open = vi.fn();
  const view = (language: "zh" | "en") => <I18nProvider forcedLanguage={language}>
    <Runtime195Provider value={runtime}>
      <BranchMapDialog client={client} sessionId="local" preview={false} marks={false} streaming={false}
        initialMode="rewind" initialTargetId="external" onOpenSession={open} onClose={vi.fn()} onRewound={vi.fn()} />
    </Runtime195Provider>
  </I18nProvider>;
  const { rerender } = render(view("zh"));
  await screen.findByRole("button", { name: "打开所属会话" });
  expect(screen.queryByRole("button", { name: "回退到这里" })).toBeNull();
  rerender(view("en"));
  fireEvent.click(screen.getByRole("button", { name: "Open containing session" }));
  expect(open).toHaveBeenCalledWith("fork");
  rerender(view("zh"));
  fireEvent.keyDown(screen.getByRole("tree"), { key: "Enter" });
  expect(open).toHaveBeenCalledTimes(2);
  fireEvent.click(screen.getByRole("treeitem", { name: /Shared request/ }));
  expect(screen.getByRole("button", { name: "回退到这里" })).toBeTruthy();
  expect(screen.getByRole("button", { name: "打开分叉会话" })).toBeTruthy();
  expect(query).toHaveBeenCalledTimes(1);
});
