import { fireEvent } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { entry, resident } from "./directory/__tests__/fixture";
import { mountSidebar } from "./directory/__tests__/sidebarFixture";

const entryOf = (name: string, title: string, lastTurnError = false) => entry(name, 100, { title, lastTurnError });
const residentOf = (name: string, phase: "running" | "idle", lastTurnError: boolean) =>
  resident(name, phase, { lastTurnError, ...(phase === "idle" && !lastTurnError && { lastTurnOutcome: "completed" as const }) });

describe("AppSidebar API-error icon indicator", () => {
  it("shows the error icon instead of the completed chip when a running session stops with an API error, and clears on retry/success", async () => {
    const entries = [entryOf("s1", "API 会话"), entryOf("s2", "正常会话")];
    const view = await mountSidebar({
      entries,
      residents: [residentOf("s1", "running", false), residentOf("s2", "idle", false)],
    });

    expect(view.container.querySelectorAll(".t-spin")).toHaveLength(1);
    expect(view.container.querySelectorAll(".t-err")).toHaveLength(0);

    // Running → idle with API error: shows red error icon, does NOT show "已完成".
    view.residents([residentOf("s1", "idle", true), residentOf("s2", "idle", false)]);
    const errorIcons = view.container.querySelectorAll(".t-err");
    expect(errorIcons).toHaveLength(1);
    expect(errorIcons[0]?.getAttribute("aria-label")).toBe("API 报错停止");
    expect(errorIcons[0]?.getAttribute("data-tip")).toBe("API 报错停止");
    expect(view.container.querySelector(".t-wait")).toBeNull();

    // Retry starts: spinner replaces error icon.
    view.residents([residentOf("s1", "running", false), residentOf("s2", "idle", false)]);
    expect(view.container.querySelectorAll(".t-spin")).toHaveLength(1);
    expect(view.container.querySelectorAll(".t-err")).toHaveLength(0);

    // Retry succeeds: error stays cleared even if catalog still has stale lastTurnError.
    view.replace([entryOf("s1", "API 会话", true), entryOf("s2", "正常会话")]);
    view.residents([residentOf("s1", "idle", false), residentOf("s2", "idle", false)]);
    expect(view.container.querySelectorAll(".t-err")).toHaveLength(0);
    expect(view.container.querySelector(".t-wait")?.textContent).toBe("已完成");
  });

  it("shows the error icon for persisted errored sessions and updates tooltip text across zh -> en -> zh", async () => {
    const entries = [entryOf("s-err", "离线报错会话", true)];
    const view = await mountSidebar({ entries, residents: [], language: "zh" });

    expect(view.container.querySelector(".t-err")?.getAttribute("aria-label")).toBe("API 报错停止");
    expect(view.container.querySelector(".t-err")?.getAttribute("data-tip")).toBe("API 报错停止");

    view.setLanguage("en");
    expect(view.container.querySelector(".t-err")?.getAttribute("aria-label")).toBe("Stopped due to API error");
    expect(view.container.querySelector(".t-err")?.getAttribute("data-tip")).toBe("Stopped due to API error");

    view.setLanguage("zh");
    expect(view.container.querySelector(".t-err")?.getAttribute("aria-label")).toBe("API 报错停止");
  });

  it("shows the error icon in preview mode when expanded", async () => {
    const view = await mountSidebar({
      preview: true,
      language: "zh",
      limit: 16,
    });
    const icon = view.container.querySelector(".t-err");
    expect(icon).not.toBeNull();
    expect(icon?.getAttribute("data-tip")).toBe("API 报错停止");
    expect(icon?.closest(".thread-row")?.classList.contains("has-error")).toBe(true);
    // Hover action buttons remain accessible on errored rows.
    const row = icon?.closest(".thread-row");
    expect(row?.querySelector(".t-actions")).not.toBeNull();
    fireEvent.mouseEnter(row!);
    expect(row?.querySelector(".t-err")).not.toBeNull();
  });
});
