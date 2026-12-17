import { act, fireEvent, screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { delivery, draft, id } from "./directory/__tests__/fixture";
import { mountSidebar } from "./directory/__tests__/sidebarFixture";

describe("AppSidebar first submission", () => {
  it("keeps the streaming row selectable and archivable before history takes over", async () => {
    const { target, run } = await mountSidebar();
    const title = "正在流式输出的会话";
    const sessionId = id("session-streaming");
    act(() => target.observeOutbox(delivery("dispatching", { sessionId }), title));
    const button = screen.getByRole("button", { name: title });
    const row = within(button.closest<HTMLElement>(".thread-row")!);
    const expected = expect.objectContaining({ sessionId, title, lifecycle: "Bound", targetId: null });
    fireEvent.click(button);
    expect(run).toHaveBeenCalledWith("open", expected);
    expect(row.queryByRole("status")).toBeNull();
    expect(row.getByRole("button", { name: "更多操作" }).hasAttribute("disabled")).toBe(false);
    fireEvent.click(row.getByRole("button", { name: "归档会话" }));
    expect(run).toHaveBeenCalledWith("archive", expected);
  });

  it("opens an unsent draft without exposing persisted-session actions", async () => {
    const { target, run } = await mountSidebar();
    const title = "未发送的草稿";
    act(() => target.setDrafts([draft(title)]));
    const button = screen.getByRole("button", { name: title });
    fireEvent.click(button);
    expect(run).toHaveBeenCalledWith("open", expect.objectContaining({ draftId: title, lifecycle: "Draft" }));
    expect(screen.queryByRole("button", { name: "归档会话" })).toBeNull();
    expect(within(button.closest<HTMLElement>(".thread-row")!).getByRole("status", { name: "草稿" })).toBeTruthy();
  });
});
