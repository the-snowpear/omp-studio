import { act, cleanup, fireEvent, render, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { UserContentView } from "../content";
import { I18nProvider } from "../i18n";
import { ConvoTranscript } from "./ConvoTranscript";
import { buildTimeline, emptyConversationState, type TimelineRow } from "./conversationViewModel";
import type { UserBubbleBook } from "./userBubbleMemory";

const text = "Same message in both windows";
const user = (itemId: string): TimelineRow => ({ type: "user", itemId, createdAt: "", text });
const transcript = (book: UserBubbleBook, rows: TimelineRow[], session = "a", demo = false, language: "en" | "zh" = "en") =>
  <I18nProvider forcedLanguage={language}>
    <ConvoTranscript rows={rows} sessionId={session} stateScopeKey={session} bubbleBook={book} demo={demo} />
  </I18nProvider>;

let lines = 60;
const sheet = document.createElement("style");
beforeEach(() => {
  lines = 60;
  sheet.textContent = ".user-bubble-text { line-height: 20px; }";
  document.head.appendChild(sheet);
  vi.spyOn(Element.prototype, "clientHeight", "get").mockImplementation(function (this: Element) {
    return this.matches(".ev-user .convo-md") ? lines * 20 : 0;
  });
});
afterEach(() => {
  cleanup();
  sheet.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

function wheel(body: HTMLElement, deltaY: number, options: WheelEventInit = {}) {
  const event = new WheelEvent("wheel", { bubbles: true, cancelable: true, altKey: true, deltaY, ...options });
  act(() => { body.dispatchEvent(event); vi.advanceTimersByTime(20); });
  return event.defaultPrevented;
}

it("leaves eight lines and non-transcript surfaces alone, and folds nine lines without replacing the body", async () => {
  lines = 8;
  const book: UserBubbleBook = new Map();
  const view = render(transcript(book, [user("eight")]));
  expect(view.queryByText("Expand message")).toBeNull();
  lines = 9;
  view.rerender(transcript(book, [user("nine")]));
  const button = view.getByRole("button", { name: "Expand message" });
  const body = document.getElementById(button.getAttribute("aria-controls")!)!;
  expect(body.style.getPropertyValue("--bubble-lines")).toBe("6");
  expect(book.size).toBe(0);
  const bubble = body.closest(".ev-body")!;
  expect(bubble.contains(button)).toBe(true);
  expect(body.contains(button)).toBe(false);
  expect(bubble.textContent).not.toMatch(/Alt|Option/);
  const writeText = vi.fn().mockResolvedValue(undefined);
  vi.stubGlobal("navigator", Object.assign(Object.create(navigator), { clipboard: { writeText } }));
  await act(async () => { fireEvent.click(view.getByRole("button", { name: "Copy message" })); });
  expect(writeText).toHaveBeenCalledWith(text);
  fireEvent.click(button);
  expect(button.getAttribute("aria-expanded")).toBe("true");
  expect(body.hasAttribute("data-bubble-folded")).toBe(false);
  view.rerender(transcript(book, [user("nine")], "a", false, "zh"));
  expect(view.getByRole("button", { name: "收起" })).toBe(button);
  fireEvent.click(button);
  expect(view.container.querySelector(".user-bubble-text")).toBe(body);
  view.rerender(<UserContentView text={text} />);
  expect(view.container.querySelector(".user-fold-controls")).toBeNull();
});

it("fades only the sides where more text is available, leaving the last line readable", () => {
  const view = render(transcript(new Map(), [user("log")]));
  const body = view.container.querySelector<HTMLElement>(".user-bubble-text")!;
  Object.defineProperties(body, { clientHeight: { value: 120 }, scrollHeight: { value: 1200 } });
  fireEvent.scroll(body, { target: { scrollTop: 200 } });
  expect(body.hasAttribute("data-bubble-above")).toBe(true);
  expect(body.hasAttribute("data-bubble-more")).toBe(true);
  fireEvent.scroll(body, { target: { scrollTop: 1080 } });
  expect(body.hasAttribute("data-bubble-more")).toBe(false);
  fireEvent.click(view.getByRole("button", { name: "Expand message" }));
  expect(body.hasAttribute("data-bubble-above")).toBe(false);
});

it("only consumes vertical Alt wheels, including at both limits, without scrolling the parent", () => {
  vi.useFakeTimers();
  const view = render(transcript(new Map(), [user("first"), user("second")]));
  const [first, second] = view.container.querySelectorAll<HTMLElement>(".user-bubble-text");
  const outer = vi.fn();
  view.container.addEventListener("wheel", outer);
  for (const options of [{ altKey: false }, { ctrlKey: true }, { shiftKey: true }, { metaKey: true }, { deltaX: 150 }]) {
    expect(wheel(first!, -100, options)).toBe(false);
  }
  expect(outer).toHaveBeenCalledTimes(5);
  outer.mockClear();
  const size = () => first!.style.getPropertyValue("--bubble-lines");
  expect(wheel(first!, -40)).toBe(true);
  expect(size()).toBe("6");
  wheel(first!, -40);
  expect(size()).toBe("7");
  for (const [delta, expected] of [[-1000, "12"], [-80, "12"], [80, "11"], [1200, "3"], [80, "3"]] as const) {
    expect(wheel(first!, delta)).toBe(true);
    expect(size()).toBe(expected);
  }
  expect(outer).not.toHaveBeenCalled();
  expect(second!.style.getPropertyValue("--bubble-lines")).toBe("6");
});

it("allows immediate reverse adjustment even when all nine lines fit", () => {
  vi.useFakeTimers();
  lines = 9;
  const view = render(transcript(new Map(), [user("nine")]));
  const body = view.container.querySelector<HTMLElement>(".user-bubble-text")!;
  wheel(body, -1000);
  expect(view.getByRole("button", { name: "Reset height" })).toBeTruthy();
  wheel(body, 80);
  expect(body.style.getPropertyValue("--bubble-lines")).toBe("8");
});

it("restores height and inner offset after expansion and unmount, isolated by session and preview", () => {
  vi.useFakeTimers();
  const book: UserBubbleBook = new Map();
  const rows = [user("log")];
  const view = render(transcript(book, rows));
  const body = () => view.container.querySelector<HTMLElement>(".user-bubble-text")!;
  Object.defineProperty(body(), "clientHeight", { value: 200 });
  wheel(body(), -320);
  fireEvent.scroll(body(), { target: { scrollTop: 310 } });
  fireEvent.click(view.getByRole("button", { name: "Expand message" }));
  body().scrollTop = 0;
  fireEvent.click(view.getByRole("button", { name: "Collapse" }));
  expect(body().scrollTop).toBe(310);
  view.rerender(transcript(book, []));
  view.rerender(transcript(book, rows, "b"));
  expect(body().style.getPropertyValue("--bubble-lines")).toBe("6");
  view.rerender(transcript(book, rows, "a", true));
  expect(body().scrollTop).toBe(0);
  view.rerender(transcript(book, rows));
  expect(body().style.getPropertyValue("--bubble-lines")).toBe("10");
  expect(body().scrollTop).toBe(310);
});

it("carries a pending choice only to its own receipt, even when identical messages settle out of order", () => {
  const book: UserBubbleBook = new Map();
  const pending = buildTimeline({ ...emptyConversationState(), pendingUsers: ["one", "two"].map(requestId =>
    ({ requestId, status: "pending", draft: text, text })) });
  const view = render(transcript(book, pending));
  fireEvent.click(view.getAllByRole("button", { name: "Expand message" })[0]!);
  const rows = buildTimeline({ ...emptyConversationState(), items: ["two", "one"].map(id => ({
    itemId: "item-" + id, kind: "message", parentId: null, role: "user", createdAt: "", clientSubmissionId: id,
    content: [{ type: "text", text }],
  })) });
  view.rerender(transcript(book, rows));
  const item = (id: string) => within(view.container.querySelector<HTMLElement>('[data-item-id="item-' + id + '"]')!);
  expect(item("two").getByRole("button", { name: "Expand message" })).toBeTruthy();
  expect(item("one").getByRole("button", { name: "Collapse" })).toBeTruthy();
  expect(book.size).toBe(1);
});
