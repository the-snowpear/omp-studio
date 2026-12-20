import { useState } from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { I18nProvider } from "../i18n";
import { DiffDisplayMode } from "../conversation/ChangesPanel";
import { highlightSources } from "../review/ReviewRows";
import { parsePatch } from "./parsePatch";
import { GitPatch } from "./GitPatch";

afterEach(cleanup);

it("switches Git patches between unified and split views while keeping text and old/new line numbers", () => {
  const patch = "diff --git a/sample.ts b/sample.ts\n--- a/sample.ts\n+++ b/sample.ts\n@@ -7,2 +7,3 @@\n unchanged\n-old\n+new\n+++content\n\\ No newline at end of file\n@@ -20 +21 @@\n-last\n+latest\n";
  function Preview() {
    const [split, setSplit] = useState(false);
    return <I18nProvider forcedLanguage="en"><DiffDisplayMode split={split} onSplit={setSplit} /><div className={split ? "diff-split" : ""}><GitPatch patch={patch} split={split} /></div></I18nProvider>;
  }
  render(<Preview />);
  const oldRow = () => screen.getByText("old").closest(".dl")!;
  expect(oldRow().querySelectorAll(".ln")[0]?.textContent).toBe("8");
  expect(oldRow().querySelectorAll(".ln")[1]?.textContent).toBe("");
  expect(screen.getByText("++content").closest(".dl")?.querySelectorAll(".ln")[1]?.textContent).toBe("9");
  expect(screen.getByText("latest").closest(".dl")?.querySelectorAll(".ln")[1]?.textContent).toBe("21");

  fireEvent.click(screen.getByRole("radio", { name: "Split Diff" }));
  expect(screen.getByRole("radio", { name: "Split Diff" }).getAttribute("aria-checked")).toBe("true");
  expect(oldRow().querySelector(".half:first-child")?.textContent).toBe("8old");
  expect(oldRow().querySelector(".half:last-child")?.textContent).toBe("");
  expect(screen.getByText("new").closest(".half")?.previousElementSibling?.textContent).toBe("");
  expect(screen.getAllByText("unchanged")).toHaveLength(2);

  fireEvent.click(screen.getByRole("radio", { name: "Unified Diff" }));
  expect(screen.getByRole("radio", { name: "Unified Diff" }).getAttribute("aria-checked")).toBe("true");
  expect(screen.getAllByText("unchanged")).toHaveLength(1);
  expect(oldRow().querySelector(".half")).toBeNull();
});

it("keeps separate old and new syntax contexts without including signs or line numbers", () => {
  const result = parsePatch("rename from src/a.py\nrename to src/a.lua\n@@ -1,2 +1,2 @@\n same\n-before\n+after\n@@ -9 +9 @@\n-old\n+new");
  expect(result.originalPath).toBe("src/a.py");
  expect(highlightSources(result.rows, "python", "lua").map(({ language, text }) => [language, text])).toEqual([
    ["python", "same\nbefore"], ["python", "old"], ["lua", "same\nafter"], ["lua", "new"],
  ]);
  expect(result.marks.modified).toEqual([2, 9]);
});

it("bounds the mounted lines and preserves the current page while switching modes", () => {
  const patch = "@@ -0,0 +1,1500 @@\n" + Array.from({ length: 1500 }, (_, index) => "+added-" + index).join("\n");
  const pane = (split: boolean) => <I18nProvider forcedLanguage="en"><GitPatch patch={patch} split={split} /></I18nProvider>;
  const view = render(pane(false));
  expect(view.container.querySelectorAll(".dl").length).toBeLessThan(700);
  fireEvent.click(screen.getByRole("button", { name: "Next" }));
  view.rerender(pane(true));
  expect(screen.getByText("added-700").closest(".half")?.textContent).toBe("701added-700");
  expect(screen.queryByText("added-1")).toBeNull();
});

it("keeps old and new line numbers aligned across empty context lines inside a hunk", () => {
  const patch = "@@ -10,3 +10,3 @@\n before\n\n-after-old\n+after-new\n";
  render(<I18nProvider forcedLanguage="en"><GitPatch patch={patch} split={false} /></I18nProvider>);
  const oldRow = screen.getByText("after-old").closest(".dl")!;
  const newRow = screen.getByText("after-new").closest(".dl")!;
  expect(oldRow.querySelectorAll(".ln")[0]?.textContent).toBe("12");
  expect(newRow.querySelectorAll(".ln")[1]?.textContent).toBe("12");
});
