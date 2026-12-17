import { fireEvent, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { A, entry, id, page, resident } from "./directory/__tests__/fixture";
import { mountSidebar } from "./directory/__tests__/sidebarFixture";

describe("AppSidebar deterministic session ordering", () => {
  it("keeps both running rows ahead of idle forks moved out of a running family", async () => {
    const children = Array.from({ length: 5 }, (_, i) => entry(`Child ${i}`, 50 - i, { parentSessionId: id("Source") }));
    const view = await mountSidebar({
      entries: [entry("Source", 100), ...children, entry("Older", 10)],
      residents: [resident("Source", "running"), resident("Older", "running")],
    });
    for (const child of children) {
      fireEvent.contextMenu(screen.getByText(child.title!));
      fireEvent.click(screen.getByRole("menuitem", { name: /移出/ }));
    }
    expect(view.titles().slice(0, 2)).toEqual(["Source", "Older"]);
    expect(screen.getByText("+1")).toBeTruthy();
  });

  it("orders pinned, waiting, running, then idle, independent of index and resident arrival order", async () => {
    const entries = [entry("Idle", 900), entry("Running", 800), entry("Pinned", 1, { pinned: true }),
      entry("Waiting", 500), entry("Review", 500)];
    const residents = [resident("Running", "running"), resident("Waiting", "waiting"), resident("Review", "waiting", { waitKind: "plan" })];
    const view = await mountSidebar({ entries, residents });
    const expected = ["Pinned", "Review", "Waiting", "Running", "Idle"];
    expect(view.titles()).toEqual(expected);
    view.replace([...entries].reverse());
    view.residents([...residents].reverse());
    expect(view.titles()).toEqual(expected);
  });

  it("keeps a user's pin above idle rows in descending activity order", async () => {
    const view = await mountSidebar({ entries: [entry("C", 2), entry("A", 1, { pinned: true }), entry("B", 3)] });
    expect(view.titles()).toEqual(["A", "B", "C"]);
  });

  it("ranks a running session on a continuation page before trimming to six families", async () => {
    const entries = Array.from({ length: 6 }, (_, i) => entry(`Idle ${i}`, 100 - i));
    const view = await mountSidebar({
      residents: [resident("Older session", "running")],
      configure(server) {
        server.index.mockReturnValueOnce(page(A, 1, entries, { snapshotId: "index", nextCursor: "next" }))
          .mockReturnValueOnce(page(A, 1, [entry("Older session", 10)]));
      },
    });
    expect(view.titles()).toEqual(["Older session", "Idle 0", "Idle 1", "Idle 2", "Idle 3", "Idle 4"]);
    expect(view.server.index).toHaveBeenLastCalledWith(expect.objectContaining({ workspaceId: A, snapshotId: "index", cursor: "next" }));
    expect(view.server.reads["history.list"]).not.toHaveBeenCalled();
  });
});
