import { act, cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useRef } from "react";
import {
  LeavingSlot,
  MessageArrivalProvider,
  UserArrival,
  armComposerLaunch,
  updateArrivals,
  useMessageArrivals,
} from "./messageMotion";
import { addedTailChars } from "./streamingInk";
import { useConversationScroll } from "./useConversationScroll";
import type { TimelineRow } from "./conversationViewModel";

const AT = "2026-12-13T09:00:00.000Z";

function userRow(id: string, pending?: "pending"): TimelineRow {
  return {
    type: "user",
    itemId: id,
    createdAt: AT,
    text: id,
    ...(pending ? { pending, requestId: id } : {}),
  };
}

function assistantRow(id: string, status: "streaming" | "completed"): TimelineRow {
  return {
    type: "assistant",
    itemId: id,
    createdAt: AT,
    segments: [{ type: "text", key: "t0", text: "hi" }],
    status,
  };
}

afterEach(() => {
  cleanup();
  document.documentElement.removeAttribute("data-perf-tier");
  vi.restoreAllMocks();
  vi.useRealTimers();
});

it("does not replay a pending bubble entrance when its Host session binds", () => {
  function Transcript({ id }: { id: string }) {
    const arrivals = useMessageArrivals([userRow(id, "pending")]);
    return <MessageArrivalProvider arrivals={arrivals}>
      <UserArrival itemId={id} data-submission={id}><div className="ev-body">Hello</div></UserArrival>
    </MessageArrivalProvider>;
  }
  const view = render(<Transcript key="draft" id="first-send" />);
  expect(view.container.querySelector('[data-motion="arrive"]')).toBeTruthy();
  view.rerender(<Transcript key="bound" id="first-send" />);
  expect(view.container.querySelector('[data-motion="arrive"]')).toBeNull();
  view.rerender(<Transcript key="next" id="second-send" />);
  expect(view.container.querySelector('[data-motion="arrive"]')).toBeTruthy();
});

describe("useConversationScroll glide fractional-DPI guard", () => {
  it("stops rAF loop when browser clamps scrollTop slightly below integer scrollHeight - clientHeight", () => {
    vi.useFakeTimers();
    const callbacks: FrameRequestCallback[] = [];
    const raf = vi.spyOn(globalThis, "requestAnimationFrame").mockImplementation((cb) => {
      callbacks.push(cb);
      return callbacks.length;
    });
    vi.spyOn(globalThis, "cancelAnimationFrame").mockImplementation(() => {});

    let clampedScrollTop = 490;
    const scroller = document.createElement("div");
    Object.defineProperty(scroller, "isConnected", { value: true, configurable: true });
    Object.defineProperty(scroller, "clientHeight", { value: 500, configurable: true });
    Object.defineProperty(scroller, "scrollHeight", { value: 1000, configurable: true });
    // Simulate Windows 125%/150% DPI where max scrollTop clamps 0.6px below target (500).
    Object.defineProperty(scroller, "scrollTop", {
      get: () => clampedScrollTop,
      set: (value: number) => {
        clampedScrollTop = Math.min(499.4, Math.max(0, value));
      },
      configurable: true,
    });

    function Harness({ contentKey }: { contentKey: string }) {
      const ref = useRef<HTMLElement | null>(scroller);
      useConversationScroll({
        scrollerRef: ref,
        identityKey: "s1",
        itemCount: 1,
        loadingOlder: false,
        contentKey,
      });
      return null;
    }

    const view = render(<Harness contentKey="a" />);
    // Advance past GLIDE_AFTER_OPEN_MS so subsequent growth glides instead of snapping.
    vi.advanceTimersByTime(1000);
    clampedScrollTop = 499.4;
    raf.mockClear();
    callbacks.length = 0;

    act(() => {
      view.rerender(<Harness contentKey="b" />);
    });

    // At 499.4 vs target 500, remaining is 0.6 (> 0.5) so glide schedules 1 frame,
    // observes scrollTop did not advance, and stops immediately instead of spinning.
    let ran = 0;
    while (callbacks.length > 0 && ran < 10) {
      const next = callbacks.shift()!;
      next(performance.now() + ran * 16);
      ran += 1;
    }
    expect(ran).toBeLessThanOrEqual(2);
    expect(callbacks.length).toBe(0);
  });
});

describe("streamingInk addedTailChars", () => {
  it("computes exact appended characters across normal deltas and inline markdown collapse", () => {
    expect(addedTailChars("hello", "hello world", " world")).toBe(6);
    expect(addedTailChars("hello ", "hello bold", "**bold**")).toBe(4);
    expect(addedTailChars("hello **", "hello bold", "bold**")).toBe(4);
    expect(addedTailChars("hello world", "hello world", "**")).toBe(0);
    const repeated = "a".repeat(512);
    expect(addedTailChars(repeated, repeated, "aaa")).toBe(3);
  });
});

describe("messageMotion arrivals, launches and LeavingSlot", () => {
  it("skips rescan when shapeToken is unchanged and does not replay streaming arrival on session switch", () => {
    const tokenA = {};
    const tokenB = {};
    const registry = { seen: new Map(), fresh: new Map(), rows: null as readonly TimelineRow[] | null };
    const rowsA = [userRow("u1"), assistantRow("a1", "completed")];
    updateArrivals(registry, rowsA, 1000, tokenA, "session-a");
    expect(registry.fresh.size).toBe(0);

    // Same shapeToken with new rows array reference is a streaming no-op.
    const rowsA2 = [...rowsA];
    updateArrivals(registry, rowsA2, 1050, tokenA, "session-a");
    expect(registry.rows).toBe(rowsA);

    // Switching scope into an already-streaming session must not mark it fresh.
    const rowsB = [userRow("u2"), assistantRow("a2", "streaming")];
    updateArrivals(registry, rowsB, 1100, tokenB, "session-b");
    expect(registry.fresh.has("a2")).toBe(false);

    // Appending a new reply inside the active session marks it fresh.
    const tokenB2 = {};
    const rowsB2 = [...rowsB, assistantRow("a3", "streaming")];
    updateArrivals(registry, rowsB2, 1200, tokenB2, "session-b");
    expect(registry.fresh.has("a3")).toBe(true);
  });

  it("cancels an armed composer launch immediately without leaving a ghost over the composer", () => {
    const host = document.createElement("div");
    const composer = document.createElement("div");
    const editor = document.createElement("div");
    editor.className = "chip-composer-editor";
    editor.textContent = "hello world";
    composer.appendChild(editor);
    host.appendChild(composer);
    document.body.appendChild(host);

    const cancel = armComposerLaunch(composer);
    expect(host.querySelector(".msg-flight")).not.toBeNull();
    cancel();
    expect(host.querySelector(".msg-flight")).toBeNull();
    host.remove();
  });

  it("carries an image-only draft through a mid-flight Runtime replacement and reveals it once", async () => {
    const draft = { nodes: [] };
    const draftImage = <figure className="cm-thumb"><img src="data:image/png;base64,cGlj" alt="" /></figure>;
    function Scene({ id }: { id?: string }) {
      const arrivals = useMessageArrivals(id ? [userRow(id, id === "pending" ? "pending" : undefined)] : []);
      return <div className="convo-wrap">
        <div className="convo-scroll">
          <MessageArrivalProvider arrivals={arrivals}>
            {id && <UserArrival key={id} className="ev-user" itemId={id} draft={draft}>
              <div className="ev-thumbs">{draftImage}</div>
              <div className="ev-body">{id === "pending" ? "图1" : "图1 Runtime"}</div>
            </UserArrival>}
          </MessageArrivalProvider>
        </div>
        <div id="composer">
          {!id && <div className="cm-thumbs">{draftImage}<button>Remove</button></div>}
          <div className="chip-composer-editor" />
        </div>
      </div>;
    }
    vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
      if (this.matches("#composer img")) return new DOMRect(10, 200, 72, 72);
      if (this.matches(".ev-thumbs .cm-thumb")) return new DOMRect(300, 100, 64, 64);
      if (this.matches(".ev-body")) return new DOMRect(290, 170, 74, 40);
      return new DOMRect(0, 0, 400, 300);
    });
    let finish!: () => void;
    const finished = new Promise<void>(resolve => { finish = resolve; });
    const original = Object.getOwnPropertyDescriptor(Element.prototype, "animate");
    Object.defineProperty(Element.prototype, "animate", { configurable: true, value: () => ({ finished }) });
    try {
      const view = render(<Scene />);
      armComposerLaunch(view.container.querySelector("#composer"));
      const ghost = view.container.querySelector(".msg-flight")!;
      expect(ghost.querySelector("img")).toBeTruthy();
      expect(ghost.querySelector("button")).toBeNull();
      for (const id of ["pending", "saved"]) {
        view.rerender(<Scene id={id} />);
        expect(view.container.querySelector(".convo-scroll .ev-user")?.getAttribute("data-motion")).toBe("flight");
        expect(ghost.isConnected && ghost.querySelector("img")).toBeTruthy();
      }
      finish();
      await finished;
      expect(ghost.isConnected).toBe(false);
      expect(view.container.querySelector('[data-motion="landed"] .ev-thumbs img')).toBeTruthy();
    } finally {
      if (original) Object.defineProperty(Element.prototype, "animate", original);
      else Reflect.deleteProperty(Element.prototype, "animate");
    }
  });

  it("never leaves a real user bubble permanently hidden when startFlight encounters direct text nodes or lacks WAAPI", () => {
    const rows = [userRow("pending:u1", "pending")];
    function Scene() {
      const arrivals = useMessageArrivals(rows, {}, "s1");
      return (
        <div className="convo-wrap">
          <div className="convo-scroll">
            <MessageArrivalProvider arrivals={arrivals}>
              <UserArrival className="ev ev-user" itemId="pending:u1">
                <div className="ev-body">plain text node</div>
              </UserArrival>
            </MessageArrivalProvider>
          </div>
          <div id="composer">
            <div className="chip-composer-editor">plain text node</div>
          </div>
        </div>
      );
    }

    const host = document.createElement("div");
    document.body.appendChild(host);
    const view = render(<Scene />, { container: host });
    const composer = host.querySelector<HTMLElement>("#composer");
    const cancel = armComposerLaunch(composer);
    // Remount a fresh user row while WAAPI `.animate` is absent in jsdom:
    // the row must fall back to "arrive", never stay stuck at "flight" (visibility: hidden).
    const row = view.container.querySelector<HTMLElement>(".ev-user")!;
    expect(row.dataset.motion).not.toBe("flight");
    cancel();
    host.remove();
  });

  it("unmounts LeavingSlot synchronously under reduced motion with no leaving flash", () => {
    document.documentElement.setAttribute("data-perf-tier", "L1");
    const view = render(
      <LeavingSlot value="working" className="msg-leaving">
        {(value) => <span>{value}</span>}
      </LeavingSlot>,
    );
    expect(view.container.textContent).toBe("working");
    view.rerender(
      <LeavingSlot value={undefined} className="msg-leaving">
        {(value) => <span>{value}</span>}
      </LeavingSlot>,
    );
    expect(view.container.querySelector("[data-leaving]")).toBeNull();
    expect(view.container.firstChild).toBeNull();
  });
});
