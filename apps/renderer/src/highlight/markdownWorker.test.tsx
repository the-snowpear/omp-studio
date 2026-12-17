import { act, cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { HIGHLIGHT_MAX_UNITS } from "./protocol";
import { MarkdownText } from "../conversation/markdown";
import type { HighlightResult } from "./pool";

const mock = vi.hoisted(() => ({ request: vi.fn(), onSlot: vi.fn(), peek: vi.fn() }));
vi.mock("../performanceOptions", () => ({ performanceOptions: { highlightWorker: true, boundedMermaid: false } }));
vi.mock("./service", () => ({ highlightPool: mock }));
let complete: (result: HighlightResult) => void;
beforeEach(() => {
  mock.peek.mockReturnValue(undefined);
  mock.onSlot.mockReturnValue(() => {});
  mock.request.mockImplementation((_language, _code, subscriber) => { complete = subscriber.result; return { status: "accepted", cancel: vi.fn() }; });
});
afterEach(() => { cleanup(); vi.clearAllMocks(); });

it("paints cached code colors on the first commit without requesting a worker", () => {
  mock.peek.mockReturnValue({ ok: true, tokens: [{ type: "span", classes: ["syn-keyword"], children: [{ type: "text", value: "const" }] }, { type: "text", value: " a = 1;\n" }] });
  const { container } = render(<MarkdownText text={'```ts\nconst a = 1;\n```'} />);
  expect(container.querySelector(".syn-keyword")?.textContent).toBe("const");
  expect(container.querySelector("code")?.getAttribute("data-highlight-state")).toBe("ready");
  expect(mock.request).not.toHaveBeenCalled();
});

it("shows an open streaming fence immediately and does not start highlight computation", () => {
  const { container } = render(<MarkdownText text={'```ts\nconst a ='} streaming />);
  expect(container.querySelector(".md-code")).not.toBeNull();
  expect(container.querySelector(".md-code-lang")?.textContent).toBe("ts");
  expect(container.querySelector("pre code")?.textContent).toBe("const a =");
  expect(mock.request).not.toHaveBeenCalled();
});
it("keeps the frame, exact copy text and scroll position as colors arrive", async () => {
  const writeText = vi.fn(async () => {});
  Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
  const { container } = render(<MarkdownText text={'```ts\nconst a = 1;\n```'} />);
  await waitFor(() => expect(mock.request).toHaveBeenCalledOnce());
  const frame = container.querySelector(".md-code");
  const pre = container.querySelector("pre")!;
  expect(pre.textContent).toBe("const a = 1;\n");
  pre.scrollTop = 37;
  act(() => complete({ ok: true, tokens: [{ type: "span", classes: ["syn-keyword"], children: [{ type: "text", value: "const" }] }, { type: "text", value: " a = 1;\n" }] }));
  expect(container.querySelector(".md-code")).toBe(frame);
  expect(pre.scrollTop).toBe(37);
  expect(container.querySelector(".syn-keyword")?.textContent).toBe("const");
  fireEvent.click(container.querySelector(".md-code-copy")!);
  await act(async () => {});
  expect(writeText).toHaveBeenCalledWith("const a = 1;");
});
it("ignores stale results after source changes and retries a full queue on a slot signal", async () => {
  let slot!: () => void;
  mock.onSlot.mockImplementation((callback) => { slot = callback; return () => {}; });
  mock.request.mockReturnValueOnce({ status: "full", cancel: () => {} });
  const view = render(<MarkdownText text={'```ts\nfirst\n```'} />);
  await waitFor(() => expect(mock.request).toHaveBeenCalledOnce());
  act(() => slot());
  const stale = complete;
  expect(mock.request).toHaveBeenCalledTimes(2);
  view.rerender(<MarkdownText text={'```ts\nsecond\n```'} />);
  act(() => stale({ ok: true, tokens: [{ type: "text", value: "first\n" }] }));
  expect(view.container.querySelector("pre")?.textContent).toBe("second\n");
});
it("keeps oversize blocks plain and only repaints colours on a theme change", async () => {
  const code = "x".repeat(HIGHLIGHT_MAX_UNITS + 1);
  const view = render(<MarkdownText text={"```ts\n" + code + "\n```"} />);
  expect(view.container.querySelector("pre")?.textContent).toBe(code + "\n");
  expect(mock.request).not.toHaveBeenCalled();
  const small = "```ts\nplain\n```";
  view.rerender(<MarkdownText text={small} />);
  await waitFor(() => expect(mock.request).toHaveBeenCalledOnce());
  act(() => complete({ ok: true, tokens: [{ type: "text", value: "plain\n" }] }));
  const codeNode = view.container.querySelector("code");
  document.documentElement.dataset.theme = "dark";
  view.rerender(<MarkdownText text={small} historical />);
  document.documentElement.dataset.theme = "light";
  expect(view.container.querySelector("code")).toBe(codeNode);
  expect(mock.request).toHaveBeenCalledOnce();
});

it("only schedules small open fences after the streaming throttle", async () => {
  const view = render(<MarkdownText text={"```tsx\nconst x ="} streaming />);
  expect(mock.request).not.toHaveBeenCalled();
  await waitFor(() => expect(mock.request).toHaveBeenCalledOnce());
  view.rerender(<MarkdownText text={"```tsx\n" + "x".repeat(16 * 1024 + 1)} streaming />);
  expect(mock.request).toHaveBeenCalledOnce();
  view.rerender(<MarkdownText text={"```ts\na\n```"} />);
  await waitFor(() => expect(mock.request).toHaveBeenCalledTimes(2));
  act(() => complete({ ok: false, reason: "timeout" }));
  expect(view.container.querySelector("pre")?.textContent).toBe("a\n");
});
