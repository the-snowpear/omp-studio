import { createElement } from "react";
import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { I18nProvider } from "../i18n";
import { ThreadTrailingSlot } from "./ThreadTrailingSlot";
import {
  forkBadgeClearPx,
  resolveThreadTrailingState,
  trailingClearPx,
  trailingHoverMode,
  type ThreadTrailingInput,
  type ThreadTrailingState,
} from "./threadTrailing";
import type { ThreadWaitKind } from "./threadWait";

afterEach(cleanup);

describe("thread trailing priority", () => {
  it("resolves every combination in wait, running, completed, new draft, draft, time order", () => {
    const waits: (ThreadWaitKind | undefined)[] = [undefined, "approval", "plan", "ask"];
    for (const wait of waits) {
      for (let mask = 0; mask < 32; mask += 1) {
        const input: ThreadTrailingInput = {
          wait,
          running: Boolean(mask & 1),
          completed: Boolean(mask & 2),
          unsentNewChat: Boolean(mask & 4),
          hasDraft: Boolean(mask & 8),
          timeLabel: mask & 16 ? "2h" : undefined,
        };
        const candidates: [boolean, ThreadTrailingState][] = [
          [wait !== undefined, { kind: "wait", waitKind: wait ?? "approval" }],
          [Boolean(input.running), { kind: "running" }],
          [Boolean(input.completed), { kind: "completed" }],
          [Boolean(input.unsentNewChat), { kind: "new-draft" }],
          [Boolean(input.hasDraft), { kind: "draft-icon" }],
          [Boolean(input.timeLabel), { kind: "time", label: "2h" }],
        ];
        const expected = candidates.find(([present]) => present)?.[1] ?? { kind: "none" };
        expect(resolveThreadTrailingState(input), JSON.stringify(input)).toEqual(expected);
      }
    }
  });

  it("treats an empty time label as an empty slot", () => {
    expect(resolveThreadTrailingState({ timeLabel: "" })).toEqual({ kind: "none" });
  });

  it("keeps only blocking wait states visible on hover", () => {
    const states: ThreadTrailingState[] = [
      { kind: "wait", waitKind: "approval" },
      { kind: "wait", waitKind: "plan" },
      { kind: "wait", waitKind: "ask" },
      { kind: "running" },
      { kind: "completed" },
      { kind: "new-draft" },
      { kind: "draft-icon" },
      { kind: "time", label: "3d" },
      { kind: "none" },
    ];
    expect(states.map(trailingHoverMode)).toEqual([
      "keep", "keep", "keep", "reveal", "reveal", "reveal", "reveal", "reveal", "reveal",
    ]);
  });

  it("scales title fade clearance to short timestamps, dates, status chips, and folded fork counts", () => {
    const shortTime = trailingClearPx({ kind: "time", label: "7m" }, true);
    const fullDate = trailingClearPx({ kind: "time", label: "2026/12/10" }, true);
    expect(shortTime).toBeLessThan(28);
    expect(fullDate).toBeGreaterThan(56);
    expect(trailingClearPx({ kind: "time", label: "7m" }, true, 6)).toBe(forkBadgeClearPx(6));
    expect(forkBadgeClearPx(12)).toBeGreaterThan(forkBadgeClearPx(6));
    expect(trailingClearPx({ kind: "completed" }, true)).toBeLessThan(trailingClearPx({ kind: "completed" }, false));
  });
});

describe("ThreadTrailingSlot", () => {
  const localizedSlot = (state: ThreadTrailingState, language: "zh" | "en" = "zh") =>
    createElement(I18nProvider, {
      forcedLanguage: language,
      children: createElement(ThreadTrailingSlot, { state }),
    });

  it.each([
    [{ kind: "wait", waitKind: "approval" }, "amber", "待确认"],
    [{ kind: "wait", waitKind: "plan" }, "purple", "待审核"],
    [{ kind: "wait", waitKind: "ask" }, "blue", "待回答"],
    [{ kind: "completed" }, "gray", "已完成"],
    [{ kind: "new-draft" }, "gray", "草稿"],
  ] as const)("renders %j as an accessible %s status capsule", (state, tone, label) => {
    const { getByRole } = render(localizedSlot(state));
    const slot = getByRole("status", { name: label });
    expect(slot.textContent).toBe(label);
    expect(slot.className).toBe(`t-wait chip ${tone} xs`);
  });

  it("renders a named draft icon without an unreachable hover tooltip", () => {
    const { getByRole } = render(localizedSlot({ kind: "draft-icon" }));
    const slot = getByRole("img", { name: "有未发送草稿" });
    expect(slot.className).toBe("t-meta is-draft");
    expect(slot.hasAttribute("data-tip")).toBe(false);
    expect(slot.querySelector("[data-tip]")).toBeNull();
    expect(slot.querySelector("svg")?.getAttribute("aria-hidden")).toBe("true");
  });

  it("preserves a relative time label and leaves running/none slots empty", () => {
    const { container, rerender } = render(localizedSlot({ kind: "time", label: "3d" }));
    expect(container.querySelector(".t-meta")?.textContent).toBe("3d");
    rerender(localizedSlot({ kind: "running" }));
    expect(container.childElementCount).toBe(0);
    rerender(localizedSlot({ kind: "none" }));
    expect(container.childElementCount).toBe(0);
  });

  it("updates draft and wait labels on the same mounted zh → en → zh view", () => {
    const states: ThreadTrailingState[] = [
      { kind: "draft-icon" },
      { kind: "new-draft" },
      { kind: "completed" },
      { kind: "wait", waitKind: "plan" },
    ];
    const view = (language: "zh" | "en") => createElement(I18nProvider, {
      forcedLanguage: language,
      children: createElement("div", null, states.map(state =>
        createElement(ThreadTrailingSlot, { key: state.kind, state }),
      )),
    });
    const { container, getByRole, getAllByRole, rerender } = render(view("zh"));
    const icon = getByRole("img", { name: "有未发送草稿" });
    expect(getAllByRole("status").map(slot => slot.textContent)).toEqual(["草稿", "已完成", "待审核"]);

    rerender(view("en"));
    expect(getByRole("img", { name: "Unsent draft" })).toBe(icon);
    expect(getAllByRole("status").map(slot => slot.textContent)).toEqual(["Draft", "Completed", "Pending Review"]);

    rerender(view("zh"));
    expect(getByRole("img", { name: "有未发送草稿" })).toBe(icon);
    expect(getAllByRole("status").map(slot => slot.textContent)).toEqual(["草稿", "已完成", "待审核"]);
    expect(container.querySelectorAll(".t-meta.is-draft")).toHaveLength(1);
  });
});
