import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { useViewedConversation } from "../notifications/useActivityCoordinator";
import { A, entry, id, resident } from "./directory/__tests__/fixture";
import { mountSidebar } from "./directory/__tests__/sidebarFixture";

const entries = [entry("Pinned", 1, { pinned: true }), entry("Working", 2), entry("Recent", 3)];
const completed = resident("Working", "idle", { lastTurnOutcome: "completed" });
const start = () => mountSidebar({ entries, residents: [resident("Working", "running")] });
const chip = () => screen.queryByRole("status", { name: "已完成" });
const natural = ["Pinned", "Recent", "Working"];

function Viewer({ hub }: { hub: Awaited<ReturnType<typeof start>>["hub"] }) {
  useViewedConversation(null, "Working", () => hub.viewSession({ targetId: null, workspaceId: A, sessionId: id("Working") }));
  return null;
}

describe("AppSidebar unread completion badge", () => {
  it("returns the same row to its natural activity rank, below newer idle rows and user pins", async () => {
    const view = await start();
    const row = screen.getByText("Working").closest(".thread-row");
    expect(view.titles()).toEqual(["Pinned", "Working", "Recent"]);
    expect(chip()).toBeNull();
    view.residents([completed]);
    expect(view.titles()).toEqual(natural);
    expect(chip()?.closest(".thread-row")).toBe(row);
    expect(row?.classList.contains("has-completed")).toBe(true);
  });

  it("keeps the marker if opening fails and clears it when the session actually gains focus", async () => {
    const view = await start();
    view.residents([completed]);
    const row = chip()!.closest(".thread-row");
    view.run.mockRejectedValueOnce(new Error("Connection lost"));
    await act(async () => fireEvent.click(screen.getByText("Working")));
    expect(view.run).toHaveBeenCalledWith("open", expect.objectContaining({ sessionId: "Working" }));
    expect(chip()?.closest(".thread-row")).toBe(row);
    view.focus(id("Working"));
    expect(row?.querySelector(".thread.active")).toBeTruthy();
    expect(chip()).toBeTruthy();
    vi.spyOn(document, "hasFocus").mockReturnValue(true);
    render(<Viewer hub={view.hub} />);
    expect(chip()).toBeNull();
    expect(row?.querySelector(".t-unread")).toBeNull();
    expect(view.rows()[2]).toBe(row);
    expect(row?.querySelector(".t-meta")).not.toBeNull();
    expect(view.titles()).toEqual(natural);
  });

  it("clears on starting another turn", async () => {
    const view = await start();
    view.residents([completed]);
    expect(chip()).toBeTruthy();
    view.residents([resident("Working", "running")]);
    expect(chip()).toBeNull();
    expect(view.titles()).toEqual(["Pinned", "Working", "Recent"]);
  });

  it("keeps the selection while the OS window is in the background, then clears in place on focus", async () => {
    const view = await start();
    view.focus(id("Working"));
    const active = screen.getByText("Working").closest(".thread");
    const focused = vi.spyOn(document, "hasFocus").mockReturnValue(true);
    render(<Viewer hub={view.hub} />);
    focused.mockReturnValue(false);
    fireEvent.blur(window);
    view.residents([completed]);
    expect(chip()?.closest(".thread")).toBe(active);
    expect(active?.getAttribute("aria-current")).toBe("page");
    focused.mockReturnValue(true);
    fireEvent.focus(window);
    await waitFor(() => expect(chip()).toBeNull());
    expect(view.rows()[2]?.querySelector(".thread")).toBe(active);
    expect(view.titles()).toEqual(natural);
  });

  it.each([false, true])("keeps the unread dot until viewed across language changes by default (preview=%s)", async preview => {
    vi.useFakeTimers();
    const view = preview ? await mountSidebar({ preview, marks: false, limit: 30 }) : await start();
    if (!preview) view.residents([completed]);
    const row = chip()!.closest(".thread-row")!;
    const dot = row.querySelector(".t-gutter .t-unread");
    expect(dot?.getAttribute("data-tip")).toBe("已完成，尚未查看");
    act(() => vi.advanceTimersByTime(30 * 60_000));
    view.setLanguage("en");
    expect(screen.getByRole("status", { name: "Completed" }).closest(".thread-row")).toBe(row);
    expect(dot?.getAttribute("data-tip")).toBe("Completed, unread");
    view.setLanguage("zh");
    expect(dot?.getAttribute("data-tip")).toBe("已完成，尚未查看");
    expect(chip()?.closest(".thread-row")).toBe(row);
  });

  it.each([false, true])("applies mode changes to existing results using their original completion time (preview=%s)", async preview => {
    vi.useFakeTimers();
    const view = preview ? await mountSidebar({ preview }) : await start();
    const source = view.preview || view.hub;
    source.setCompletionRetention("10m");
    if (!preview) view.residents([completed]);
    act(() => vi.advanceTimersByTime(5 * 60_000));
    act(() => source.setCompletionRetention("untilViewed"));
    act(() => vi.advanceTimersByTime(6 * 60_000));
    expect(chip()).toBeTruthy();
    act(() => source.setCompletionRetention("10m"));
    expect(chip()).toBeNull();
    act(() => source.setCompletionRetention("untilViewed"));
    expect(chip()).toBeNull();
  });

  it("does not extend a timed marker past its deadline between directory ticks", async () => {
    vi.useFakeTimers();
    const view = await start();
    view.hub.setCompletionRetention("10m");
    act(() => vi.advanceTimersByTime(1_000));
    view.residents([completed]);
    act(() => vi.advanceTimersByTime(10 * 60_000));
    act(() => view.hub.setCompletionRetention("untilViewed"));
    expect(chip()).toBeNull();
  });

  it("quietly returns to relative time at ten minutes when selected", async () => {
    vi.useFakeTimers();
    const view = await start();
    view.hub.setCompletionRetention("10m");
    view.residents([completed]);
    const beforeExpiry = view.store.recomputations;
    const row = chip()!.closest(".thread-row");
    act(() => vi.advanceTimersByTime(599_999));
    expect(chip()).toBeTruthy();
    act(() => vi.advanceTimersByTime(1));
    expect(view.store.recomputations).toBe(beforeExpiry);
    expect(chip()).toBeNull();
    expect(view.rows()[2]).toBe(row);
    expect(row?.querySelector(".t-meta")).not.toBeNull();
    expect(view.titles()).toEqual(natural);
  });

  it.each(["compacting", "waiting", "interrupted", "failed", "unreported", "focused"] as const)(
    "does not mark a %s turn as completed", async reason => {
      const view = await mountSidebar({ entries,
        residents: [resident("Working", reason === "compacting" || reason === "waiting" ? reason : "running")] });
      if (reason === "focused") {
        view.focus(id("Working"));
        vi.spyOn(document, "hasFocus").mockReturnValue(true);
        render(<Viewer hub={view.hub} />);
      }
      view.residents([reason === "interrupted" ? resident("Working", "idle", { lastTurnOutcome: "interrupted" })
        : reason === "failed" ? { ...completed, lastTurnError: true }
        : reason === "unreported" ? resident("Working", "idle") : completed]);
      expect(chip()).toBeNull();
      expect(view.titles()).toEqual(natural);
    });
});
