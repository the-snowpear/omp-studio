import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { I18nProvider } from "../../i18n";
import { ContentView } from "../ContentView";

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

it("preserves exact code and wrap/fold state through language and theme switches", async () => {
  const code = Array.from({ length: 45 }, (_, i) => "const x" + i + " = 1;").join("\n");
  const text = '```tsx file="src/My View.tsx"\n' + code + '\n```';
  const view = (language: "en" | "zh") => <I18nProvider forcedLanguage={language}><ContentView text={text} /></I18nProvider>;
  const mounted = render(view("zh"));
  const pre = mounted.container.querySelector("pre")!;
  expect(screen.getByText("src/My View.tsx")).toBeTruthy();
  expect(pre.closest(".is-folded")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "自动折行" }));
  fireEvent.click(screen.getByText("展开全部 45 行"));
  mounted.rerender(view("en"));
  expect(pre.closest(".is-folded")).toBeNull();
  expect(pre.closest(".is-wrapped")).toBeTruthy();
  const writeText = vi.fn(async () => {});
  Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
  fireEvent.click(screen.getByRole("button", { name: "Copy code" }));
  await waitFor(() => expect(writeText).toHaveBeenCalledWith(code));
  mounted.rerender(view("zh"));
  expect(mounted.container.querySelector("pre")).toBe(pre);
  expect(screen.getByRole("button", { name: "收起代码" })).toBeTruthy();
});

it("shows line-level diff tones even if colour computation is unavailable", () => {
  const code = "@@ -1 +1 @@\n-old\n+new";
  const view = render(<ContentView text={"```diff\n" + code + "\n```"} />);
  expect(view.container.querySelector(".md-diff-line.hunk")?.textContent).toContain("@@");
  expect(view.container.querySelector(".md-diff-line.add")?.textContent).toBe("+new\n");
  expect(view.container.querySelector(".md-diff-line.del")?.textContent).toBe("-old\n");
  expect(view.container.querySelector("pre")?.textContent).toBe(code + "\n");
});

it("falls back to readable SVG source without mounting an unsafe image or an error notice", async () => {
  const code = '<svg><image href="https://example.org/image"/></svg>';
  const view = render(<ContentView text={"```svg\n" + code + "\n```"} />);
  await waitFor(() => expect(view.container.querySelector("pre")?.textContent).toBe(code + "\n"));
  expect(view.container.querySelector("img,[role=alert]")).toBeNull();
});

it("copies Markdown or tab-separated cells without taking the chart controls", async () => {
  const text = "| item | status |\n|:---|---:|\n| **one** | no |\n| two | yes |";
  const writeText = vi.fn(async () => {});
  Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
  render(<ContentView text={text} />);
  fireEvent.click(screen.getByRole("button", { name: "复制 Markdown 表格" }));
  fireEvent.click(screen.getByRole("button", { name: "复制制表符分隔的数据" }));
  await waitFor(() => expect(writeText.mock.calls).toEqual([[text], ["item\tstatus\none\tno\ntwo\tyes"]]));
});
