import { describe, expect, it, vi } from "vitest";
import type { EnvironmentId, OutboxEntry, SessionDirectoryIndexResult } from "@omp-studio/client-contract";
import { isPlaceholderSessionTitle, provisionalThreadTitle, sidebarThreadTitle } from "../../sessionTitle";
import { A, B, delivery, draft, entry, host, id, page, resident, target, threads, titles } from "./fixture";

describe("title ownership across draft, submission and catalog", () => {
  it("normalizes whitespace, limits prompt labels to 20 Unicode code points and recognizes only built-in placeholders", () => {
    expect(provisionalThreadTitle("  一二三\n四五   六七八九十一二三四五六七八九十甲乙  ")).toBe("一二三 四五 六七八九十一二三四五六七八");
    expect(provisionalThreadTitle("😀".repeat(21))).toBe("😀".repeat(20));
    expect(provisionalThreadTitle(" \n\t ")).toBeUndefined();
    for (const placeholder of [undefined, "未命名会话", " Untitled   session "]) expect(isPlaceholderSessionTitle(placeholder)).toBe(true);
    expect(isPlaceholderSessionTitle("用户写的未命名会话修复")).toBe(false);
  });

  it("resolves a missing title by session, preferring a real Runtime title and then a saved name", () => {
    const sessionId = id("new");
    const fallback = { sessionId, title: "请帮我检查多项目会话切换" };
    for (const row of [{ sessionId }, { sessionId, title: "未命名会话" }, { sessionId, title: "Untitled session" }]) {
      expect(sidebarThreadTitle(row, fallback, "未命名会话")).toBe(fallback.title);
      expect(sidebarThreadTitle(row, fallback, "未命名会话", "实时生成标题")).toBe("实时生成标题");
    }
    expect(sidebarThreadTitle({ sessionId, title: "手动标题" }, fallback)).toBe("手动标题");
    expect(sidebarThreadTitle({ sessionId: id("other") }, fallback, "Untitled")).toBe("Untitled");
  });

  it("keeps an accepted prompt through the pre-selection window and a worktree move until the generated title arrives", async () => {
    const server = host();
    const controller = target();
    const first = controller.project({ workspaceId: A, name: "Source" });
    const second = controller.project({ workspaceId: B, name: "Worktree" });
    await controller.connect(server.client);
    const sessionId = id("session");
    controller.setResidents([resident("empty", "idle")]);
    expect(titles(first)).toEqual([]);
    controller.setDrafts([draft("draft")]);
    const key = threads(first)[0]?.rowKey;
    controller.setDrafts([]);
    expect(titles(first)).toEqual([]);
    controller.setDrafts([draft("draft")]);
    controller.observeOutbox(delivery("preparing", { revision: 1 }), "First prompt");
    controller.setFocused(B, id("old"));
    expect(titles(first)).toEqual(["First prompt"]);
    expect(titles(second)).toEqual([]);
    controller.observeOutbox(delivery("submitted", { sourceWorkspaceId: A, workspaceId: B, sessionId, revision: 2 }));
    controller.setDrafts([]);
    controller.setFocused();
    expect(titles(first)).toEqual([]);
    expect(threads(second)).toMatchObject([{ rowKey: key, sessionId, title: "First prompt", lifecycle: "AwaitingCatalog" }]);
    const stored = entry("session", 5, { title: "Untitled session" });
    server.index.mockReturnValue(page(B, 2, [stored]));
    await controller.reconcile(B);
    controller.setDrafts([{ ...draft("draft", 600, B), boundSessionId: sessionId, titlePreview: "Next prompt" }]);
    expect(threads(second)).toMatchObject([{ rowKey: key, title: "First prompt", lifecycle: "Persisted" }]);
    controller.setFocused(A, id("other"));
    expect(controller.findWorkspace(sessionId)).toBe(B);
    server.index.mockReturnValue(page(B, 3, [{ ...stored, title: "Generated" }]));
    await controller.reconcile(B);
    expect(threads(second)).toMatchObject([{ rowKey: key, title: "Generated" }]);
    controller.tombstone(B, sessionId);
    controller.observeOutbox(delivery("dispatching", { sessionId, workspaceId: B, revision: 3 }));
    expect(titles(second)).toEqual([]);
  });

  it("shares the first submitted title with a selected unnamed history row even when its acknowledgement arrived first", async () => {
    const server = host();
    server.index.mockReturnValue(page(A, 1, [entry("old", 1, { title: "未命名会话" })]));
    const controller = target();
    const project = controller.project({ workspaceId: A, name: "A" });
    await controller.connect(server.client);
    const sessionId = id("old");
    const rowKey = threads(project)[0]!.rowKey;
    const changed = vi.fn();
    const off = project.subscribeRow(rowKey, changed);
    project.setDraftSessions(new Set([sessionId]));
    expect(titles(project)).toEqual(["Untitled session"]);
    const receipt: OutboxEntry = { workspaceId: A, id: "turn", phase: "submitted", sessionId, revision: 3 };
    controller.observeOutbox(receipt);
    changed.mockClear();
    controller.observeOutbox(receipt, "First prompt");
    expect(changed).toHaveBeenCalledOnce();
    controller.observeOutbox({ ...receipt, id: "second" }, "Second prompt");
    expect(threads(project)).toMatchObject([{ rowKey, title: "First prompt" }]);
    project.setActive(sessionId);
    project.setLiveTitle(sessionId, "Live title");
    expect(titles(project)).toEqual(["Live title"]);
    off();
    project.setActive();
    expect(titles(project)).toEqual(["First prompt"]);
    project.setExpanded(false);
    expect(project.titleFor(sessionId)).toBe("First prompt");
    server.index.mockReturnValue(page(A, 2, [entry("old", 1, { title: "Named while folded" })]));
    await controller.reconcile(A);
    expect(project.titleFor(sessionId)).toBe("Named while folded");
  });
});

describe("per-project catalog reads", () => {
  it("includes six roots even when siblings occupy the first slots and reconciles only on a real change", async () => {
    vi.useFakeTimers();
    const server = host();
    const rows = ["a", "b", "source", "1", "2", "3", "4", "5"].map((name, i) =>
      entry(name, 100 - i, i < 2 ? { parentSessionId: id("source") } : {}));
    server.index.mockReturnValue(page(A, 1, rows));
    const controller = target();
    const project = controller.project({ workspaceId: A, name: "A" });
    await controller.connect(server.client);
    expect(threads(project).filter(row => !row.depth)).toHaveLength(6);
    expect(threads(project)).toHaveLength(8);
    expect(project.getSnapshot().loadMoreRow).toBeUndefined();
    const before = project.recomputations;
    for (let i = 0; i < 32; i++) server.emit({ kind: "state.changed" });
    await vi.advanceTimersByTimeAsync(9_000);
    expect(server.index).toHaveBeenCalledOnce();
    expect(server.reads["history.list"]).not.toHaveBeenCalled();
    expect(project.recomputations).toBe(before);
    server.index.mockReturnValue(page(A, 2, [entry("added"), ...rows]));
    server.change(A, 2, { reason: "created" });
    await vi.advanceTimersByTimeAsync(1);
    expect(server.index).toHaveBeenCalledTimes(2);
    expect(project.getSnapshot().remainingFamilies).toBe(1);
  });

  it("publishes out-of-order projects independently and replaces a cached empty project when its first session lands", async () => {
    const server = host();
    const late = Promise.withResolvers<SessionDirectoryIndexResult>();
    server.index.mockImplementation(({ workspaceId }) => workspaceId === A ? late.promise : page(B, 1, []));
    const controller = target();
    const first = controller.project({ workspaceId: A, name: "A" });
    const second = controller.project({ workspaceId: B, name: "B" });
    const opening = controller.connect(server.client);
    await vi.waitFor(() => expect(second.getSnapshot().statusRow?.status).toBe("empty"));
    expect(first.getSnapshot().statusRow?.status).toBe("loading");
    server.index.mockReturnValue(page(B, 2, [entry("shared", 2, { title: "B" })]));
    await controller.reconcile(B);
    expect(titles(second)).toEqual(["B"]);
    late.resolve(page(A, 1, [entry("shared", 3, { title: "A" })]));
    await opening;
    expect(titles(first)).toEqual(["A"]);
    expect(titles(second)).toEqual(["B"]);
    expect(controller.findWorkspace(id("shared"))).toBeUndefined();
    expect(controller.findWorkspace(id("shared"), B)).toBe(B);
  });

  it("keeps a legacy history-only row gone on stale reads without inventing a session ID", async () => {
    const server = host(false);
    const { sessionId: _, ...old } = entry("old");
    server.reads["history.list"].mockReturnValue({ total: 1, entries: [{ ...old, environmentId: "env" as EnvironmentId, messageCount: 1 }] });
    const controller = target();
    const project = controller.project({ workspaceId: A, name: "A" });
    await controller.connect(server.client);
    const key = threads(project)[0]!.rowKey;
    project.setArchiving(key, true);
    project.leave(key);
    expect(threads(project)).toMatchObject([{ rowKey: key, leaving: true, lifecycle: "Archiving" }]);
    project.setHistoryRemoved(old.historyId, true);
    project.setArchiving(key, false);
    await controller.reconcile(A);
    expect(titles(project)).toEqual([]);
    project.setHistoryRemoved(old.historyId, false);
    expect(threads(project)).toMatchObject([{ rowKey: key, title: "old" }]);
    expect(threads(project)[0]?.sessionId).toBeUndefined();
  });
});
