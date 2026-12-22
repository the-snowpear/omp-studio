import { useId, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { wheelDelta } from "../dock/scrollChain";
import { useI18n } from "../i18n";
import { Icon } from "../icons";
import { afterConversationLayoutChange, beforeConversationLayoutChange } from "./conversationReflow";
import type { TimelineRow } from "./conversationViewModel";
import { BUBBLE_LINES, type UserBubbleMemory } from "./userBubbleMemory";

type Mode = "short" | "folded" | "fits" | "expanded";
const WHEEL_STEP_PX = 80;
const GESTURE_GAP_MS = 220;

// Native listeners run before the transcript interprets upward wheels as leaving the tail.
function bindResizeWheel(body: HTMLElement, resize: (steps: number) => void) {
  const win = body.ownerDocument.defaultView!;
  let remainder = 0, lastWheel = 0, steps = 0, frame = 0;
  const wheel = (event: WheelEvent) => {
    if (!event.altKey || event.ctrlKey || event.metaKey || event.shiftKey || !event.cancelable || event.defaultPrevented) return;
    const { x, y } = wheelDelta(event, { width: body.clientWidth, height: body.clientHeight });
    if (Math.abs(y) <= Math.abs(x)) return;
    event.preventDefault();
    event.stopPropagation();
    if (event.timeStamp - lastWheel > GESTURE_GAP_MS || remainder * y < 0) remainder = 0;
    lastWheel = event.timeStamp;
    remainder += y;
    const ticks = Math.trunc(remainder / WHEEL_STEP_PX);
    if (!ticks) return;
    remainder -= ticks * WHEEL_STEP_PX;
    steps -= ticks;
    if (!frame) frame = win.requestAnimationFrame(() => {
      frame = 0;
      resize(steps);
      steps = 0;
    });
  };
  body.addEventListener("wheel", wheel, { passive: false });
  return () => {
    body.removeEventListener("wheel", wheel);
    if (frame) win.cancelAnimationFrame(frame);
  };
}

/** The body stays mounted for selection, rich copy and arrival motion. Only controls rerender. */
export function UserBubbleFold({ children, row, memory }: {
  children: ReactNode;
  row: Extract<TimelineRow, { type: "user" }>;
  memory: UserBubbleMemory;
}) {
  const { t } = useI18n();
  const id = useId();
  const bodyRef = useRef<HTMLDivElement>(null);
  const [mode, setMode] = useState<Mode>("short");
  const toggle = useRef<() => void>(undefined);
  const layoutPending = useRef(false);
  const { itemId, requestId, clientSubmissionId } = row;

  useLayoutEffect(() => {
    const body = bodyRef.current;
    const content = body?.firstElementChild;
    if (!body || !content) return;
    const { state, save } = memory.open({ itemId, requestId, clientSubmissionId });
    const win = body.ownerDocument.defaultView!;
    let current: Mode = "short";
    let naturalLines = 0;
    let releaseWheel: (() => void) | undefined;

    const updateFade = () => {
      body.toggleAttribute("data-bubble-above", current === "folded" && body.scrollTop > 1);
      body.toggleAttribute("data-bubble-more", current === "folded" && body.scrollHeight - body.clientHeight - body.scrollTop > 1);
    };
    const scroll = () => {
      if (current !== "folded" || !body.clientHeight) return;
      state.scrollTop = body.scrollTop;
      save();
      updateFade();
    };
    const resize = (steps: number) => {
      const upper = Math.min(naturalLines, BUBBLE_LINES.max);
      const next = Math.min(upper, Math.max(BUBBLE_LINES.min, Math.min(upper, state.lines) + steps));
      if (next === state.lines) return;
      state.lines = next;
      apply();
      save();
    };
    const apply = () => {
      const next: Mode = naturalLines <= BUBBLE_LINES.threshold ? "short" : state.expanded ? "expanded"
        : state.lines >= naturalLines ? "fits" : "folded";
      if (next === "short" && current === next) {
        setMode("short");
        return;
      }
      const wasFolded = current === "folded";
      current = next;
      if (next === "folded") {
        body.style.setProperty("--bubble-lines", String(state.lines));
        body.setAttribute("data-bubble-folded", "");
        if (!wasFolded) body.scrollTop = state.scrollTop;
      } else {
        body.removeAttribute("data-bubble-folded");
        body.style.removeProperty("--bubble-lines");
      }
      if (next === "folded" || next === "fits") {
        releaseWheel ??= bindResizeWheel(body, resize);
      } else {
        releaseWheel?.();
        releaseWheel = undefined;
      }
      updateFade();
      setMode(next);
    };
    const measure = () => {
      const height = content.clientHeight;
      if (!height && !body.clientWidth) return;
      const lineHeight = parseFloat(win.getComputedStyle(body).lineHeight);
      // Ignore fractional-pixel rounding at exact line boundaries.
      naturalLines = Math.ceil((height - 1) / lineHeight);
      apply();
    };
    toggle.current = () => {
      beforeConversationLayoutChange();
      layoutPending.current = true;
      if (current === "fits") state.lines = BUBBLE_LINES.initial;
      else state.expanded = !state.expanded;
      apply();
      save();
    };
    body.addEventListener("scroll", scroll, { passive: true });
    measure();
    const observer = win.ResizeObserver && new win.ResizeObserver(measure);
    observer?.observe(content);
    return () => {
      observer?.disconnect();
      releaseWheel?.();
      body.removeEventListener("scroll", scroll);
      body.removeAttribute("data-bubble-above");
      body.removeAttribute("data-bubble-more");
      body.removeAttribute("data-bubble-folded");
      body.style.removeProperty("--bubble-lines");
    };
  }, [memory, itemId, requestId, clientSubmissionId]);

  useLayoutEffect(() => {
    if (!layoutPending.current) return;
    layoutPending.current = false;
    afterConversationLayoutChange();
  }, [mode]);

  const expanded = mode === "expanded";
  return <>
    <div className="user-bubble-text" ref={bodyRef} id={id}>{children}</div>
    {mode !== "short" && <div className="user-fold-controls">
      <button type="button" aria-controls={id} aria-expanded={expanded || mode === "fits"} onClick={() => toggle.current?.()}>
        {t(expanded ? "conversation.bubble.collapse" : mode === "fits" ? "conversation.bubble.reset" : "conversation.bubble.expand")}
        <Icon name="chevron-d" extra="sm" />
      </button>
    </div>}
  </>;
}
