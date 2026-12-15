import { useLayoutEffect, useRef } from "react";
import { MOTION_EASE, MOTION_MS, MOTION_SLACK_MS, motionReduced } from "./motion";

interface Readout {
  text: string;
  order: number | undefined;
}

interface Display extends Readout {
  timer?: number;
  glide?: Animation | undefined;
}

const pending = new Map<HTMLElement, Readout & { display: Display }>();

/**
 * A readout that rolls to its next value like a counter (`styles/motion.css`,
 * "Readouts"). Only the glyphs that changed move, up when the value grew and
 * down when it shrank, and the box glides to its new width on the same clock,
 * so whatever sits beside it slides over instead of jumping.
 *
 * Glyphs pair up from the right, the way a number's places line up when it
 * grows a digit: units under units, the "k" under the "k". At rest the readout
 * is one plain text node. The glyph spans, and the ghosts of the glyphs being
 * replaced, exist only while it rolls; a ghost draws its glyph from an
 * attribute, so the readout's text is always exactly the current value.
 *
 * A value that arrives mid-roll takes over from what is painted, never from
 * rest: a glyph that stays finishes its turn, one that goes leaves from where
 * it is, and the width glides on from its current size.
 */
export function RollingText({ text, order, className }: {
  text: string;
  /**
   * Where the value stands in its own order; it decides which way the glyphs
   * roll. Leave it out while there is no value: a value arriving rolls up, one
   * going away rolls down.
   */
  order?: number | undefined;
  className?: string | undefined;
}) {
  const ref = useRef<HTMLSpanElement>(null);
  const shown = useRef<Display | null>(null);

  useLayoutEffect(() => {
    const host = ref.current!;
    const display = shown.current;
    if (!display) {
      shown.current = { text, order };
      host.textContent = text;
      return;
    }
    if (display.text === text) {
      display.order = order;
      return;
    }
    if (!host.isConnected || typeof host.animate !== "function" || motionReduced()) {
      window.clearTimeout(display.timer);
      display.text = text;
      display.order = order;
      rest(host, display);
      return;
    }
    if (!pending.size) queueMicrotask(flushReadouts);
    pending.set(host, { display, text, order });
    return () => { pending.delete(host); };
  }, [text, order]);

  useLayoutEffect(() => () => {
    window.clearTimeout(shown.current?.timer);
    shown.current?.glide?.cancel();
    shown.current = null;
  }, []);

  return <span ref={ref} className={className ? `rolling-text ${className}` : "rolling-text"} />;
}

/** One pre-paint batch for all readouts committed together. Never measure a
 * sibling between DOM writes, including when a previous glide is interrupted. */
function flushReadouts() {
  const changes = Array.from(pending, ([host, { display, text, order }]) => {
    const box = host.getClientRects()[0];
    const nodes = box && prepareRoll(host, box, display.text, text, direction(display.order, order));
    return { host, display, text, order, box, nodes };
  });
  pending.clear();

  for (const { host, display, text, order, nodes } of changes) {
    window.clearTimeout(display.timer);
    display.text = text;
    display.order = order;
    if (!nodes) {
      rest(host, display);
      continue;
    }
    display.glide?.cancel();
    // Moving a ghost would restart its leave.
    for (const node of Array.from(host.childNodes)) if (!isGhost(node)) node.remove();
    host.prepend(...nodes.flow);
    host.append(...nodes.ghosts);
    display.timer = window.setTimeout(() => rest(host, display), MOTION_MS.slower + MOTION_SLACK_MS);
  }

  const widths = changes.map(({ host, box }) => box && host.getBoundingClientRect().width);
  changes.forEach(({ host, display, box }, index) => {
    const width = widths[index];
    if (box && width !== undefined) display.glide = glide(host, box.width, width);
  });
}

function direction(from: number | undefined, to: number | undefined): 1 | -1 {
  if (from === undefined) return 1;
  if (to === undefined) return -1;
  return to < from ? -1 : 1;
}

function rest(host: HTMLElement, display: Display) {
  display.glide?.cancel();
  display.glide = undefined;
  host.classList.remove("is-gliding");
  host.replaceChildren(display.text);
}

function isGhost(node: Node): boolean {
  return (node as Element).classList?.contains("roll-ghost") === true;
}

/** A glyph of the current text as it is painted now, and the glyph span still rolling it in, if any. */
interface Painted { box: DOMRect; rolling: HTMLElement | null }

/** Every glyph of the current text, mid-roll included. Ghosts carry no text, so only the live glyphs are walked. */
function paintedGlyphs(host: HTMLElement): Painted[] {
  const doc = host.ownerDocument;
  const range = doc.createRange();
  const walker = doc.createTreeWalker(host, NodeFilter.SHOW_TEXT);
  const painted: Painted[] = [];
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const parent = node.parentElement;
    const rolling = parent !== host && parent?.getAnimations().length ? parent : null;
    const data = (node as Text).data;
    let offset = 0;
    for (const glyph of data) {
      range.setStart(node, offset);
      range.setEnd(node, offset + glyph.length);
      painted.push({ box: range.getBoundingClientRect(), rolling });
      offset += glyph.length;
    }
  }
  return painted;
}

/** A glyph that stays through the next value finishes the turn it was making instead of snapping to rest. */
function continued(rolling: HTMLElement): HTMLElement {
  const glyph = rolling.cloneNode(true) as HTMLElement;
  glyph.style.animationDelay = `${-Number(rolling.getAnimations()[0]?.currentTime ?? 0)}ms`;
  return glyph;
}

function rollingSpan(doc: Document, className: string, dir: 1 | -1): HTMLSpanElement {
  const span = doc.createElement("span");
  span.className = className;
  // On the glyph itself: a ghost still leaving keeps its own direction when the next roll turns round.
  span.style.setProperty("--roll", String(dir));
  return span;
}

function prepareRoll(host: HTMLElement, box: DOMRect, from: string, to: string, dir: 1 | -1) {
  const doc = host.ownerDocument;
  const painted = paintedGlyphs(host);
  const before = Array.from(from), after = Array.from(to);
  const flow: Node[] = [];
  const ghosts: HTMLElement[] = [];
  let still = "";
  const place = (node: Node) => {
    if (still) flow.unshift(doc.createTextNode(still));
    still = "";
    flow.unshift(node);
  };
  for (let i = 1; i <= Math.max(before.length, after.length); i += 1) {
    const was = before[before.length - i], now = after[after.length - i];
    const at = painted[before.length - i];
    if (was === now) {
      if (at?.rolling) place(continued(at.rolling));
      else still = now + still;
      continue;
    }
    if (now !== undefined) {
      const glyph = rollingSpan(doc, "roll-in", dir);
      glyph.textContent = now;
      place(glyph);
    }
    if (was !== undefined && at) {
      const ghost = rollingSpan(doc, "roll-ghost roll-out", dir);
      ghost.dataset.glyph = was;
      ghost.setAttribute("aria-hidden", "true");
      // A steady stream of updates can postpone the host's settle timer indefinitely.
      ghost.addEventListener("animationend", () => ghost.remove(), { once: true });
      ghost.style.right = `${box.right - at.box.right}px`;
      if (at.rolling) {
        // Caught mid-turn: leave from where it is painted, not from rest.
        const { translate, opacity } = getComputedStyle(at.rolling);
        Object.assign(ghost.style, { translate, opacity });
      }
      ghosts.push(ghost);
    }
  }
  if (still) flow.unshift(doc.createTextNode(still));
  return { flow, ghosts };
}

/** Width from what is painted now (a glide in flight included) to what the new text needs. */
function glide(host: HTMLElement, from: number, to: number) {
  if (Math.abs(to - from) < 0.5) return;
  host.classList.add("is-gliding");
  return host.animate({ width: [`${from}px`, `${to}px`] }, { duration: MOTION_MS.slower, easing: MOTION_EASE.emphasis });
}
