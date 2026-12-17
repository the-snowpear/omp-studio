import { act } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { entry, id, resident } from "./directory/__tests__/fixture";
import { mountSidebar } from "./directory/__tests__/sidebarFixture";

describe("AppSidebar resident-title projection", () => {
  it("shows a background resident title immediately over a stale placeholder", async () => {
    const view = await mountSidebar({ entries: [entry("a", 2, { title: "未命名会话" }), entry("b", 1, { title: "会话 B" })] });
    const second = view.rows()[1];
    view.residents([resident("a", "idle", { title: "📨 RATE: Telegram 限频", titleSource: "auto" }), resident("b", "idle")]);
    expect(view.titles()).toEqual(["📨 RATE: Telegram 限频", "会话 B"]);
    expect(view.rows()[1]).toBe(second);
  });

  it("keeps the row title while the resident reports only a placeholder", async () => {
    const view = await mountSidebar({ entries: [entry("会话 A")],
      residents: [resident("会话 A", "idle", { title: "未命名会话", titleSource: "auto" })] });
    expect(view.titles()).toEqual(["会话 A"]);
  });

  it("prefers a user-sourced resident title over the catalog title", async () => {
    const view = await mountSidebar({ entries: [entry("会话 A")],
      residents: [resident("会话 A", "idle", { title: "用户重命名", titleSource: "user" })] });
    expect(view.titles()).toEqual(["用户重命名"]);
  });

  it("keeps the live snapshot title above the roster for the selected session", async () => {
    const view = await mountSidebar({ active: id("s"), entries: [entry("s", 0, { title: "未命名会话" })],
      residents: [resident("s", "idle", { title: "RESIDENT 标题", titleSource: "auto" })] });
    act(() => view.store.setLiveTitle(id("s"), "LIVE 标题"));
    expect(view.titles()).toEqual(["LIVE 标题"]);
  });
});
