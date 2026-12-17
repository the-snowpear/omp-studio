import { act, fireEvent, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { entry, id, resident } from "./directory/__tests__/fixture";
import { mountSidebar } from "./directory/__tests__/sidebarFixture";

const entries = [entry("Pinned", 1, { pinned: true }), entry("Working", 2), entry("Recent", 3)];
const completed = resident("Working", "idle", { lastTurnOutcome: "completed" });
const start = () => mountSidebar({ entries, residents: [resident("Working", "running")] });
const chip = () => screen.queryByRole("status", { name: "已完成" });
const natural = ["Pinned", "Recent", "Working"];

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

  it("clears on opening the conversation without moving the row", async () => {
    const view = await start();
    view.residents([completed]);
    const row = chip()!.closest(".thread-row");
    fireEvent.click(screen.getByText("Working"));
    expect(chip()).toBeNull();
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
    act(() => view.hub.setWindowFocused(false));
    view.residents([completed]);
    expect(chip()?.closest(".thread")).toBe(active);
    expect(active?.getAttribute("aria-current")).toBe("page");
    act(() => view.hub.setWindowFocused(true));
    expect(chip()).toBeNull();
    expect(view.rows()[2]?.querySelector(".thread")).toBe(active);
    expect(view.titles()).toEqual(natural);
  });

  it("quietly returns to relative time at ten minutes", async () => {
    vi.useFakeTimers();
    const view = await start();
    view.residents([completed]);
    const row = chip()!.closest(".thread-row");
    act(() => vi.advanceTimersByTime(599_999));
    expect(chip()).toBeTruthy();
    act(() => vi.advanceTimersByTime(1));
    expect(chip()).toBeNull();
    expect(view.rows()[2]).toBe(row);
    expect(row?.querySelector(".t-meta")).not.toBeNull();
    expect(view.titles()).toEqual(natural);
  });

  it.each(["compacting", "waiting", "interrupted", "failed", "unreported", "focused"] as const)(
    "does not mark a %s turn as completed", async reason => {
      const view = await mountSidebar({ entries,
        residents: [resident("Working", reason === "compacting" || reason === "waiting" ? reason : "running")] });
      if (reason === "focused") view.focus(id("Working"));
      view.residents([reason === "interrupted" ? resident("Working", "idle", { lastTurnOutcome: "interrupted" })
        : reason === "failed" ? { ...completed, lastTurnError: true }
        : reason === "unreported" ? resident("Working", "idle") : completed]);
      expect(chip()).toBeNull();
      expect(view.titles()).toEqual(natural);
    });
});
