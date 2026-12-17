import { act, fireEvent, screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { __resetComposerDraftBooksForTests, sessionComposerDraftBook } from "../composer/draftStore";
import { snapshotFromText } from "../composer/serialize";
import { forkKey, forkTreeMemory } from "./forkTree";
import { A, B, branch, delivery, entry, host, page, target, threads } from "./directory/__tests__/fixture";
import { mountSidebar } from "./directory/__tests__/sidebarFixture";

const source = entry("source", 3, { title: "源会话" });
const first = entry("a", 9, { title: "分叉甲", parentSessionId: source.sessionId });
const second = entry("b", 10, { title: "分叉乙", parentSessionId: source.sessionId });
const entries = [second, first, source];
const row = (name: RegExp) => screen.getByRole("button", { name }).closest<HTMLElement>(".thread-row")!;
function nestedUnder(name: RegExp) {
  const key = row(name).closest("[data-dir-key]")?.querySelector<HTMLElement>("[data-elbow]")?.dataset.wireKey;
  return [...document.querySelectorAll<HTMLElement>("[data-dir-key]")].find(node => node.dataset.dirKey === key)
    ?.querySelector(".t-scroll")?.textContent;
}
function openMenu(name: RegExp) {
  fireEvent.contextMenu(row(name), { clientX: 40, clientY: 60 });
  return within(screen.getByRole("menu"));
}
const fold = (name: RegExp) => fireEvent.click(within(row(name)).getByRole("button", { name: "收起分叉" }));

describe("AppSidebar flat fork tree", () => {
  it("nests forks under their source and counts only top-level families across folds", async () => {
    const others = Array.from({ length: 7 }, (_, i) => entry(`Other ${i}`, 8 - i));
    const view = await mountSidebar({ entries: [...entries, ...others] });
    expect(view.titles()).toEqual(["源会话", "分叉乙", "分叉甲", ...others.slice(0, 5).map(row => row.title)]);
    expect(nestedUnder(/分叉甲/)).toBe("源会话");
    expect(screen.getByRole("button", { name: /分叉甲/ }).getAttribute("aria-description")).toBe("分叉自「源会话」");
    expect(screen.getByText("+2")).toBeTruthy();
    fold(/源会话/);
    expect(view.titles()).toEqual(["源会话", ...others.slice(0, 5).map(row => row.title)]);
    expect(screen.getByRole("button", { name: "已收起 2 个分叉" })).toBeTruthy();
    expect(screen.getByText("+2")).toBeTruthy();
    fireEvent.click(openMenu(/源会话/).getByRole("menuitem", { name: "展开分叉（2）" }));
    expect(view.titles().slice(0, 3)).toEqual(["源会话", "分叉乙", "分叉甲"]);
  });

  it("moves a fork out and back from the same menu without remounting its row", async () => {
    const others = Array.from({ length: 5 }, (_, i) => entry(`其他会话${i + 1}`, 8 - i));
    const view = await mountSidebar({ entries: [second, ...others, source, first] });
    const node = row(/分叉甲/);
    expect(view.titles()).toEqual(["源会话", "分叉乙", "分叉甲", ...others.map(row => row.title)]);
    fireEvent.click(openMenu(/分叉甲/).getByRole("menuitem", { name: "移出「源会话」" }));
    expect(screen.queryByRole("menu")).toBeNull();
    expect(nestedUnder(/分叉甲/)).toBeUndefined();
    expect(row(/分叉甲/)).toBe(node);
    expect(node.hasAttribute("data-fork-arrive")).toBe(true);
    expect(nestedUnder(/分叉乙/)).toBe("源会话");
    expect(view.titles().slice(0, 4)).toEqual(["源会话", "分叉乙", "分叉甲", "其他会话1"]);
    expect(screen.getByText("+1")).toBeTruthy();
    fireEvent.click(openMenu(/分叉甲/).getByRole("menuitem", { name: "移回「源会话」" }));
    expect(nestedUnder(/分叉甲/)).toBe("源会话");
    expect(row(/分叉甲/)).toBe(node);
  });

  it("reveals ancestors once per selection and respects a manual fold", async () => {
    const view = await mountSidebar({ entries });
    fold(/源会话/);
    expect(screen.queryByText("分叉甲")).toBeNull();
    view.focus(first.sessionId);
    expect(row(/分叉甲/).querySelector(".thread.active")).not.toBeNull();
    fold(/源会话/);
    expect(screen.queryByText("分叉甲")).toBeNull();
    view.focus();
    view.focus(first.sessionId);
    expect(row(/分叉甲/).querySelector(".thread.active")).not.toBeNull();
  });

  it("reveals the entire path when reattaching an active grandchild", async () => {
    const leaf = entry("leaf", 11, { title: "孙会话", parentSessionId: first.sessionId });
    await mountSidebar({ entries: [leaf, first, source], active: leaf.sessionId });
    fireEvent.click(openMenu(/孙会话/).getByRole("menuitem", { name: /移出/ }));
    fold(/源会话/);
    expect(nestedUnder(/孙会话/)).toBeUndefined();
    fireEvent.click(openMenu(/孙会话/).getByRole("menuitem", { name: /移回/ }));
    expect(nestedUnder(/孙会话/)).toBe("分叉甲");
    expect(row(/孙会话/).querySelector(".thread.active")).not.toBeNull();
  });

  it("keeps an off-page source attached during the first delivery and atomic index refresh", async () => {
    const others = Array.from({ length: 5 }, (_, i) => entry("Other " + i, 8 - i));
    forkTreeMemory(false).recordFork(null, A, first.sessionId, source.sessionId);
    const view = await mountSidebar({ entries: [...others, source] });
    act(() => view.target.observeOutbox(delivery("dispatching", { sessionId: first.sessionId }), first.title));
    const before = row(/分叉甲/);
    expect(nestedUnder(/分叉甲/)).toBe("源会话");
    const tail = Promise.withResolvers<ReturnType<typeof page>>();
    view.server.index.mockReturnValueOnce(page(A, 2, [first, ...others], { snapshotId: "atomic", nextCursor: "tail" }))
      .mockReturnValueOnce(tail.promise);
    const refresh = view.target.reconcile(A);
    await act(async () => { await Promise.resolve(); });
    expect(nestedUnder(/分叉甲/)).toBe("源会话");
    await act(async () => { tail.resolve(page(A, 2, [source])); await refresh; });
    expect(row(/分叉甲/)).toBe(before);
    expect(nestedUnder(/分叉甲/)).toBe("源会话");
    expect(view.titles()).toHaveLength(7);
    expect(document.querySelector(".load-more")).toBeNull();
  });

  it("restores the source of an edited, never-sent fork after restart", async () => {
    const book = sessionComposerDraftBook(null, false);
    await book.hydrateMetadata();
    book.set("draft-x", snapshotFromText("First"), { kind: "new-chat", workspaceId: A, forkedFromSessionId: source.sessionId });
    book.bindSession("draft-x", "session-empty");
    book.set("session-empty", snapshotFromText("Edited"));
    await book.flush();
    __resetComposerDraftBooksForTests({ preservePersistence: true });
    await sessionComposerDraftBook(null, false).hydrateMetadata();
    await mountSidebar({ entries });
    expect(nestedUnder(/Edited/)).toBe("源会话");
  });

  it("keeps a manual fold when an off-page ancestor's title changes", async () => {
    const view = await mountSidebar({ entries: [first, source], active: first.sessionId });
    fold(/源会话/);
    view.server.index.mockReturnValue(page(A, 2, [first], { extraEntries: [{ ...source, title: "新标题" }] }));
    await act(async () => { await view.target.reconcile(A); });
    expect(view.titles()).toEqual(["新标题"]);
    expect(screen.getByRole("button", { name: "展开分叉（1）" })).toBeTruthy();
  });

  it("isolates folded, detached and provisional rows by project and execution target", async () => {
    const memory = forkTreeMemory(false);
    memory.recordFork(null, A, "new", source.sessionId);
    for (const [targetId, workspaceId] of [[null, A], ["ssh-a", A], [null, B]] as const) {
      const owner = target(targetId, { memory });
      const project = owner.project({ workspaceId, name: "A" });
      const server = host();
      server.index.mockReturnValue(page(workspaceId, 1, [...entries, entry("new", 1)]));
      await owner.connect(server.client);
      if (targetId === null && workspaceId === A) {
        expect(threads(project)[0]?.forks).toBe(3);
        memory.detach(forkKey(targetId, workspaceId, first.sessionId));
        memory.toggleFolded(forkKey(targetId, workspaceId, source.sessionId));
        expect(threads(project).map(item => item.depth)).toEqual([0, 0]);
      } else {
        expect(threads(project).map(item => item.depth)).toEqual([0, 1, 1, 0]);
      }
    }
  });

  it.each([false, true])("keeps a fold across live language changes (preview=%s)", async preview => {
    const view = await mountSidebar({ entries, preview });
    const button = screen.getAllByRole("button", { name: "收起分叉" })[0]!;
    fireEvent.click(button);
    view.setLanguage("en");
    expect(screen.getByRole("button", { name: /Show forks/, expanded: false })).toBe(button);
    view.setLanguage("zh");
    expect(screen.getByRole("button", { name: /展开分叉/, expanded: false })).toBe(button);
  });

  it("previews a local path, switches only on request and preserves forks through detach and restore", async () => {
    const left = { ...branch("left", "Left path"), isActive: true }, right = branch("right", "Right path");
    const owner = { ...source, localBranchCount: 2 };
    const view = await mountSidebar({ entries: [{ ...second, originLeafId: "right" }, first, owner], active: source.sessionId,
      configure(server) { server.details.mockReturnValue({ workspaceId: A, detailsRevision: 1,
        rows: [{ sessionId: source.sessionId, branches: [left, right, { ...left, sessionId: second.sessionId, firstPrompt: "Duplicate" }] }] }); } });
    await screen.findByText("Right path");
    expect(nestedUnder(/分叉乙/)).toBe("Right path");
    expect(nestedUnder(/分叉甲/)).toBe("源会话");
    expect(view.titles()).toEqual(["源会话", "Left path", "Right path", "分叉乙", "分叉甲"]);
    fireEvent.click(screen.getByRole("button", { name: /预览历史路径.*Right path/ }));
    expect(view.run).not.toHaveBeenCalled();
    view.setLanguage("en");
    fireEvent.click(screen.getByRole("button", { name: "Switch to this path" }));
    const expected = expect.objectContaining({ sessionId: source.sessionId, workspaceId: A, branch: right, leafId: "right" });
    expect(view.run).toHaveBeenCalledWith("switch", expected);
    view.setLanguage("zh");
    fireEvent.click(openMenu(/分叉乙/).getByRole("menuitem", { name: /移出/ }));
    expect(nestedUnder(/分叉乙/)).toBeUndefined();
    fold(/源会话/);
    fireEvent.click(openMenu(/分叉乙/).getByRole("menuitem", { name: /移回/ }));
    expect(nestedUnder(/分叉乙/)).toBe("Right path");
    fold(/预览历史路径.*Right path/);
    expect(screen.queryByText("分叉乙")).toBeNull();
    view.focus(second.sessionId);
    expect(nestedUnder(/分叉乙/)).toBe("Right path");
    expect(document.querySelector(".load-more")).toBeNull();
    fireEvent.click(openMenu(/预览历史路径.*Right path/).getByRole("menuitem", { name: "从此路径分叉" }));
    expect(view.run).toHaveBeenLastCalledWith("fork", expected);
  });

  it("keeps history-only rows compact and localizes untitled paths before double click", async () => {
    const paths = [{ ...branch("active", "Active"), isActive: true }, branch("alternative", " ")];
    const view = await mountSidebar({ entries: [{ ...source, localBranchCount: 2 }],
      configure(server) { server.details.mockReturnValue({ workspaceId: A, detailsRevision: 1,
        rows: [{ sessionId: source.sessionId, branches: paths }] }); } });
    expect(view.titles()).toEqual(["源会话"]);
    fireEvent.click(screen.getByRole("button", { name: "已收起 2 个分叉" }));
    await screen.findByText("分支 2");
    expect(view.run).not.toHaveBeenCalled();
    expect(view.titles()).toEqual(["源会话", "Active", "分支 2"]);
    view.focus(source.sessionId);
    view.setLanguage("en");
    fireEvent.doubleClick(screen.getByRole("button", { name: /Preview path.*Branch 2/ }));
    expect(view.run).toHaveBeenCalledWith("switch", expect.objectContaining({ sessionId: source.sessionId, branch: paths[1] }));
  });

  it("shows the demo fork family in preview", async () => {
    await mountSidebar({ preview: true });
    expect(nestedUnder(/上游同步：只改文档/)).toBe("先跑一遍测试再合并 v0.8.1");
    expect(nestedUnder(/上游同步：补回退步骤/)).toBe("上游同步：只改文档");
  });
});
