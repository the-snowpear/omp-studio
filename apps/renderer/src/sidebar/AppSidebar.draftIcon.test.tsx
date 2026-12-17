import { act, fireEvent, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { sessionComposerDraftBook } from "../composer/draftStore";
import { snapshotFromText } from "../composer/serialize";
import { emptySnapshot } from "../composer/types";
import { getPreviewProjects } from "../preview/fixtures";
import { A as workspaceId, entry, id, resident } from "./directory/__tests__/fixture";
import { mountSidebar } from "./directory/__tests__/sidebarFixture";

const saved = entry("session-a", 5, { title: "Saved conversation" });

describe("AppSidebar draft trailing states", () => {
  it("immediately replaces the active history row time with an accessible draft icon, then restores the time when cleared", async () => {
    const view = await mountSidebar({ entries: [saved], active: saved.sessionId });
    const book = sessionComposerDraftBook(null, false);
    const row = view.rows()[0]!;
    expect(row.querySelector(".thread.active")).not.toBeNull();
    expect(row.querySelector(".t-meta:not(.is-draft)")).not.toBeNull();
    await act(async () => book.set("session-a", snapshotFromText("a"), { workspaceId }));
    const icon = within(row).getByRole("img", { name: "有未发送草稿" });
    expect(icon.className).toBe("t-meta is-draft");
    expect(icon.hasAttribute("data-tip")).toBe(false);
    expect(row.dataset.trailingHover).toBe("reveal");
    await act(async () => book.set("session-a", emptySnapshot()));
    expect(within(row).queryByRole("img", { name: "有未发送草稿" })).toBeNull();
    expect(row.querySelector(".t-meta:not(.is-draft)")).not.toBeNull();
  });

  it("keeps a waiting chip on hover and gives running and completed states priority over the draft icon", async () => {
    const book = sessionComposerDraftBook(null, false);
    book.set("session-a", snapshotFromText("pending"), { workspaceId });
    const view = await mountSidebar({ entries: [saved], residents: [resident("session-a", "idle")] });
    view.residents([resident("session-a", "waiting")]);
    let row = view.rows()[0]!;
    expect(within(row).getByRole("status", { name: "待确认" })).toBeTruthy();
    expect(row.dataset.trailingHover).toBe("keep");
    fireEvent.mouseEnter(row);
    expect(within(row).getByRole("status", { name: "待确认" })).toBeTruthy();
    expect(row.querySelector(".t-meta.is-draft")).toBeNull();
    view.residents([resident("session-a", "running")]);
    row = view.rows()[0]!;
    expect(row.dataset.trailingHover).toBe("reveal");
    expect(row.querySelector(".t-wait, .t-meta")).toBeNull();
    expect(within(row).getByRole("img", { name: "运行中" })).toBeTruthy();
    view.residents([resident("session-a", "idle", { lastTurnOutcome: "completed" })]);
    expect(within(view.rows()[0]!).getByRole("status", { name: "已完成" })).toBeTruthy();
    expect(view.rows()[0]!.querySelector(".t-meta.is-draft")).toBeNull();
  });

  it("opens a bound new draft with its original identity and only offers discard", async () => {
    const book = sessionComposerDraftBook(null, false);
    book.set("new-draft", snapshotFromText("Unsent conversation"), { kind: "new-chat", workspaceId, noContextFiles: true });
    book.bindSession("new-draft", "empty-session");
    const draft = book.getNewChatsSnapshot()[0]!;
    const onSelectDraft = vi.fn(), onDiscardDraft = vi.fn();
    const view = await mountSidebar({ active: id("empty-session"),
      chrome: { onSelectDraft, onDiscardDraft } });
    const row = view.rows()[0]!;
    const button = within(row).getByRole("button", { name: "Unsent conversation" });
    expect(button.classList.contains("active")).toBe(true);
    expect(button.getAttribute("aria-current")).toBe("page");
    expect(within(row).getByRole("status", { name: "草稿" })).toBeTruthy();
    fireEvent.click(button);
    expect(onSelectDraft).toHaveBeenCalledWith(draft);
    fireEvent.contextMenu(row, { clientX: 200, clientY: 120 });
    const menu = screen.getByRole("menu");
    expect(within(menu).getAllByRole("menuitem")).toHaveLength(1);
    fireEvent.click(within(menu).getByRole("menuitem", { name: "丢弃草稿" }));
    expect(onDiscardDraft).toHaveBeenCalledWith(draft);
  });

  it("sorts new drafts by latest edit and includes them in the shared pagination count", async () => {
    const now = vi.spyOn(Date, "now").mockReturnValue(10);
    const book = sessionComposerDraftBook(null, false);
    for (const [index, key] of ["old", "middle", "latest"].entries()) {
      now.mockReturnValue(10 + index);
      book.set(key, snapshotFromText(key), { kind: "new-chat", workspaceId });
    }
    const history = Array.from({ length: 5 }, (_, i) => entry("History " + String.fromCharCode(65 + i), 5 - i));
    const view = await mountSidebar({ entries: history, limit: 2 });
    expect(view.rows().map(row => row.querySelector(".t-scroll")?.textContent)).toEqual(["latest", "middle"]);
    const more = view.container.querySelector<HTMLButtonElement>(".load-more")!;
    expect(more.querySelector(".lm-count")?.textContent).toBe("+6");
    fireEvent.click(more);
    expect(view.titles()).toEqual(["latest", "middle", "old", ...history.map(row => row.title)]);
    expect(view.container.querySelector(".load-more")).toBeNull();
  });

  it("updates the icon label and an open discard menu through zh → en → zh without remounting", async () => {
    const book = sessionComposerDraftBook(null, false);
    book.set("session-a", snapshotFromText("next"), { workspaceId });
    book.set("new", snapshotFromText("new draft"), { kind: "new-chat", workspaceId });
    const view = await mountSidebar({ entries: [saved] });
    fireEvent.contextMenu(view.rows()[0]!);
    const icon = screen.getByRole("img", { name: "有未发送草稿" });
    expect(screen.getByRole("menuitem", { name: "丢弃草稿" })).toBeTruthy();
    view.setLanguage("en");
    expect(screen.getByRole("img", { name: "Unsent draft" })).toBe(icon);
    expect(screen.getByRole("menuitem", { name: "Discard draft" })).toBeTruthy();
    view.setLanguage("zh");
    expect(screen.getByRole("img", { name: "有未发送草稿" })).toBe(icon);
    expect(screen.getByRole("menuitem", { name: "丢弃草稿" })).toBeTruthy();
    expect(book.get("new")?.text).toBe("new draft");
  });

  it("uses the isolated preview book for fixture history icons and hot language switching", async () => {
    sessionComposerDraftBook(null, false).set("t14", snapshotFromText("real data"));
    const view = await mountSidebar({ preview: true, limit: 30 });
    const title = getPreviewProjects(true)[0]!.threads.find(thread => thread.id === "t14")!.title;
    const row = view.rows().find(row => row.querySelector(".t-scroll")?.textContent === title)!;
    expect(row).toBeDefined();
    expect(row.querySelector(".t-meta.is-draft")).toBeNull();
    const book = sessionComposerDraftBook(null, true);
    await act(async () => book.set("t14", snapshotFromText("preview draft")));
    const icon = within(row).getByRole("img", { name: "有未发送草稿" });
    view.setLanguage("en");
    expect(within(row).getByRole("img", { name: "Unsent draft" })).toBe(icon);
    view.setLanguage("zh");
    expect(within(row).getByRole("img", { name: "有未发送草稿" })).toBe(icon);
    await act(async () => book.set("t14", emptySnapshot()));
    expect(row.querySelector(".t-meta.is-draft")).toBeNull();
    expect(sessionComposerDraftBook(null, false).get("t14")?.text).toBe("real data");
  });
});
