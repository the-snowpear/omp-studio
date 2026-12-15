import { afterEach, describe, expect, it, vi } from "vitest";
import {
  CONVERSATION_LAYOUT_BEFORE_CHANGE,
  CONVERSATION_LAYOUT_CHANGE,
  cancelConversationReflow,
  isConversationReflowing,
  observeConversationReflow,
  registerConversationScroll,
} from "./conversationReflow";

/** jsdom has no layout, so the two reflow anchors are stubbed geometrically. */
const rect = (top: number, height: number, width = 900) => (
  { top, bottom: top + height, left: 0, right: width, width, height, x: 0, y: top, toJSON: () => ({}) }
) as DOMRect;

function mountConversation() {
  const scroller = document.createElement("div");
  const host = document.createElement("div");
  const row = document.createElement("div");
  row.dataset.rowKey = "row-1";
  row.dataset.index = "1";
  host.append(row);
  scroller.append(host);
  document.body.append(scroller);
  scroller.getBoundingClientRect = () => rect(0, 600);
  host.getBoundingClientRect = vi.fn(() => rect(0, 600));
  // Straddles the viewport top: the reader is parked inside this message.
  row.getBoundingClientRect = vi.fn(() => rect(-120, 400));
  const pinRow = vi.fn();
  const measure = vi.fn();
  const disposeScroll = registerConversationScroll(scroller, "thread-1", () => false);
  const observer = observeConversationReflow({
    scroller,
    host,
    beforeEvent: "test-before",
    changeEvent: "test-change",
    measureMargin: () => 900,
    measure,
    pinRow,
  });
  return { scroller, host, row, pinRow, measure, observer, dispose: () => { observer.dispose(); disposeScroll(); scroller.remove(); } };
}

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  document.body.replaceChildren();
});

describe("conversation reflow transaction", () => {
  it("ignores delayed row measurements during a wheel gesture and preserves the last visible width", () => {
    vi.useFakeTimers();
    const view = mountConversation();
    try {
      const { canAdjustAboveReader } = view.observer;
      expect(canAdjustAboveReader(0)).toBe(false);
      vi.runAllTimers();
      expect(canAdjustAboveReader(0)).toBe(true);
      expect(canAdjustAboveReader(1)).toBe(false);
      view.scroller.dispatchEvent(new WheelEvent("wheel", { deltaY: -700 }));
      expect(canAdjustAboveReader(0)).toBe(false);
      vi.runAllTimers();
      expect(canAdjustAboveReader(0)).toBe(true);
      vi.mocked(view.host.getBoundingClientRect).mockReturnValue(rect(0, 0, 0));
      window.dispatchEvent(new Event(CONVERSATION_LAYOUT_CHANGE));
      expect(view.measure.mock.calls).toEqual([[900]]);
    } finally { view.dispose(); }
  });

  it("leaves the switch frame free of anchor reads and drops the queued sample on close", () => {
    vi.useFakeTimers();
    const view = mountConversation();
    const release = registerConversationScroll(view.scroller, "thread-2", () => false);
    try {
      expect(view.measure.mock.calls).toEqual([[900]]);
      cancelConversationReflow(view.scroller);
      vi.advanceTimersToNextFrame();
      expect(view.row.getBoundingClientRect).not.toHaveBeenCalled();
      expect(view.host.getBoundingClientRect).not.toHaveBeenCalled();
      vi.advanceTimersByTime(1);
      expect(view.row.getBoundingClientRect).toHaveBeenCalled();
      cancelConversationReflow(view.scroller);
      vi.advanceTimersToNextFrame();
    } finally {
      release();
      view.dispose();
    }
    vi.mocked(view.row.getBoundingClientRect).mockClear();
    vi.runAllTimers();
    expect(view.row.getBoundingClientRect).not.toHaveBeenCalled();
  });

  it.each(["resize observer", "queued scroll snapshot"])("holds the same paragraph on native resize first seen by %s", (first) => {
    vi.useFakeTimers();
    let notify!: (entries: ResizeObserverEntry[]) => void;
    vi.stubGlobal("ResizeObserver", class {
      constructor(callback: typeof notify) { notify = callback; }
      observe() {} disconnect() {}
    });
    const view = mountConversation();
    const { host, row, scroller } = view;
    let width = 900; let wrap = 0;
    vi.mocked(host.getBoundingClientRect).mockImplementation(() => rect(0, 600, width));
    const entry = (target: Element, inlineSize: number): ResizeObserverEntry => ({
      target, borderBoxSize: [{ inlineSize, blockSize: 600 }], contentRect: rect(0, 600, inlineSize),
      contentBoxSize: [], devicePixelContentBoxSize: [],
    });
    const quote = document.createElement("blockquote");
    const firstParagraph = document.createElement("p"), reading = document.createElement("p");
    row.append(quote);
    quote.append(firstParagraph, reading);
    quote.getBoundingClientRect = () => rect(-120 - scroller.scrollTop, 270 + wrap);
    firstParagraph.getBoundingClientRect = () => rect(-120 - scroller.scrollTop, 110 + wrap);
    reading.getBoundingClientRect = () => rect(-10 + wrap - scroller.scrollTop, 160);
    try {
      notify([entry(host, width)]);
      notify([entry(scroller, 750), entry(host, width + 0.25)]);
      expect(host.getBoundingClientRect).not.toHaveBeenCalled();
      expect(view.measure.mock.calls).toEqual([[900]]);
      vi.advanceTimersByTime(32);
      scroller.dispatchEvent(new Event("scroll"));
      width = 600; wrap = 72;
      if (first === "queued scroll snapshot") vi.advanceTimersByTime(32);
      notify([entry(host, width)]);
      vi.advanceTimersByTime(96);
      expect(reading.getBoundingClientRect().top).toBe(-10);
      expect(scroller.scrollTop).toBe(72);
      expect(view.measure.mock.calls).toEqual([[900], [600]]);
    } finally { view.dispose(); }
  });

  it("releases a speculative resize start that never changes geometry", () => {
    vi.useFakeTimers();
    const conversation = mountConversation();
    try {
      // What a resizer pointerdown does: announce a layout change before knowing
      // whether the drag moves anything.
      window.dispatchEvent(new Event(CONVERSATION_LAYOUT_BEFORE_CHANGE));
      expect(isConversationReflowing(conversation.scroller)).toBe(true);
      expect(conversation.pinRow).toHaveBeenLastCalledWith("row-1");

      vi.advanceTimersByTime(32);

      // A stuck transaction would swallow every scroll event for the rest of the
      // session; the reader must be able to scroll again after a bare click.
      expect(isConversationReflowing(conversation.scroller)).toBe(false);
      expect(conversation.pinRow).toHaveBeenLastCalledWith(null);
    } finally {
      conversation.dispose();
    }
  });

  it("keeps the visible message anchored until late row measurements settle", () => {
    vi.useFakeTimers();
    const conversation = mountConversation();
    let shift = 0;
    conversation.row.getBoundingClientRect = () => rect(-120 + shift - conversation.scroller.scrollTop, 400);
    try {
      window.dispatchEvent(new Event(CONVERSATION_LAYOUT_BEFORE_CHANGE));
      shift = 40;
      window.dispatchEvent(new Event(CONVERSATION_LAYOUT_CHANGE));
      expect(isConversationReflowing(conversation.scroller)).toBe(true);
      expect(conversation.scroller.scrollTop).toBe(40);

      vi.advanceTimersToNextFrame();
      shift += 35;
      vi.advanceTimersToNextFrame();
      vi.advanceTimersToNextFrame();
      expect(isConversationReflowing(conversation.scroller)).toBe(true);
      expect(conversation.scroller.scrollTop).toBe(75);

      vi.advanceTimersByTime(64);
      expect(isConversationReflowing(conversation.scroller)).toBe(false);
      expect(conversation.pinRow).toHaveBeenLastCalledWith(null);
    } finally {
      conversation.dispose();
    }
  });
});
