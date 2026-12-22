export const CONVERSATION_LAYOUT_BEFORE_CHANGE = "omp-conversation-layout-before-change";
export const CONVERSATION_LAYOUT_CHANGE = "omp-conversation-layout-change";

/** Call around committed geometry changes, not around transcript/token updates. */
export function beforeConversationLayoutChange(): void {
  window.dispatchEvent(new Event(CONVERSATION_LAYOUT_BEFORE_CHANGE));
}
export function afterConversationLayoutChange(): void {
  window.dispatchEvent(new Event(CONVERSATION_LAYOUT_CHANGE));
}

const SCROLL_RESET = "omp-conversation-scroll-reset";
const SCROLL_INTENT = "omp-conversation-scroll-intent";
type ScrollOwner = { readonly identity: string; readonly following: () => boolean };
const owners = new WeakMap<HTMLElement, ScrollOwner>();
const reflowing = new WeakSet<HTMLElement>();
const compensationTop = new WeakMap<HTMLElement, number>();

/** The follow hook remains the authority, including its gesture-unpin grace period. */
export function registerConversationScroll(scroller: HTMLElement, identity: string, following: () => boolean): () => void {
  const owner = { identity, following };
  owners.set(scroller, owner);
  scroller.dispatchEvent(new Event(SCROLL_RESET));
  return () => {
    if (owners.get(scroller) !== owner) return;
    owners.delete(scroller);
    scroller.dispatchEvent(new Event(SCROLL_RESET));
  };
}
export function conversationScrollIdentity(scroller: HTMLElement): string {
  return owners.get(scroller)?.identity ?? "";
}
export function conversationIsFollowing(scroller: HTMLElement): boolean {
  return owners.get(scroller)?.following() ?? scroller.scrollHeight - scroller.clientHeight - scroller.scrollTop <= 1;
}
/** Prepending invalidates measurements but isn't a request to change the reading position. */
export function cancelConversationReflow(scroller: HTMLElement, source: "navigation" | "prepend" = "navigation"): void {
  compensationTop.delete(scroller);
  scroller.dispatchEvent(new Event(source === "prepend" ? SCROLL_RESET : SCROLL_INTENT));
}

/** Both reflow and history restoration yield to the same reader gestures,
 * including minimap navigation and the jump-to-latest button. */
export function observeScrollIntent(scroller: HTMLElement, intent: () => void): () => void {
  const wheel = (event: WheelEvent) => { if (event.deltaY !== 0) intent(); };
  const key = (event: KeyboardEvent) => { if (["ArrowUp", "ArrowDown", "PageUp", "PageDown", "Home", "End", " "].includes(event.key)) intent(); };
  scroller.addEventListener(SCROLL_INTENT, intent);
  scroller.addEventListener("wheel", wheel, { passive: true });
  scroller.addEventListener("keydown", key);
  scroller.addEventListener("pointerdown", intent, { passive: true });
  scroller.addEventListener("touchstart", intent, { passive: true });
  return () => {
    scroller.removeEventListener(SCROLL_INTENT, intent);
    scroller.removeEventListener("wheel", wheel);
    scroller.removeEventListener("keydown", key);
    scroller.removeEventListener("pointerdown", intent);
    scroller.removeEventListener("touchstart", intent);
  };
}
export function isConversationReflowScroll(scroller: HTMLElement): boolean {
  const top = compensationTop.get(scroller);
  if (top !== undefined) compensationTop.delete(scroller);
  return reflowing.has(scroller) || (top !== undefined && Math.abs(top - scroller.scrollTop) < 1);
}
export function isConversationReflowing(scroller: HTMLElement): boolean {
  return reflowing.has(scroller);
}

/** A message plus one visible semantic block. No text copies, character Ranges,
 * or transcript-wide queries: the row window is sorted normal-flow DOM. */
export type ConversationReflowAnchor = {
  readonly rowKey: string;
  readonly row: HTMLElement;
  readonly rowOffset: number;
  readonly block: HTMLElement;
  readonly blockOffset: number;
  readonly blockPath: readonly number[];
  readonly scrollTop: number;
};
const BLOCK = "p,pre,table,h1,h2,h3,h4,h5,h6,.ev-head";
const BLOCK_CONTAINER = "li,blockquote,.md-code,.tl-card";

function childAtViewport(parent: Element, top: number, bottom: number): HTMLElement | null {
  const children = parent.children;
  let low = 0; let high = children.length - 1;
  // Rows and prose blocks are in document order. Binary search avoids reading
  // every paragraph of a single very long assistant response on every scroll.
  while (low <= high) {
    const mid = (low + high) >>> 1;
    const rect = children[mid]!.getBoundingClientRect();
    if (rect.bottom <= top) low = mid + 1;
    else high = mid - 1;
  }
  const child = children[low];
  if (!(child instanceof HTMLElement)) return null;
  const rect = child.getBoundingClientRect();
  return rect.height > 0 && rect.top < bottom ? child : null;
}
function pathTo(row: HTMLElement, block: HTMLElement): number[] {
  const path: number[] = [];
  let node: Element = block;
  while (node !== row && node.parentElement !== null) {
    const parent = node.parentElement;
    path.push(Array.prototype.indexOf.call(parent.children, node) as number);
    node = parent;
  }
  return path.reverse();
}
function visibleBlock(row: HTMLElement, top: number, bottom: number): HTMLElement {
  // Follow normal-flow boxes, including the next block when the top falls in a
  // gap. Hit testing would force Chromium to build its PrePaint tree here.
  let node = row; let container: HTMLElement | null = null;
  for (;;) {
    const child = childAtViewport(node, top, bottom);
    if (child === null) return container ?? node;
    node = child;
    if (node.matches(BLOCK)) return node;
    if (node.matches(BLOCK_CONTAINER)) container = node;
  }
}
export function captureConversationReflowAnchor(scroller: HTMLElement, host: HTMLElement): ConversationReflowAnchor | null {
  const viewport = scroller.getBoundingClientRect();
  const row = childAtViewport(host, viewport.top, viewport.bottom);
  const rowKey = row?.dataset.rowKey;
  if (!row || rowKey === undefined) return null;
  const rowRect = row.getBoundingClientRect();
  const block = visibleBlock(row, Math.max(viewport.top, rowRect.top), Math.min(viewport.bottom, rowRect.bottom));
  return {
    rowKey, row, block, blockPath: pathTo(row, block), scrollTop: scroller.scrollTop,
    rowOffset: rowRect.top - viewport.top,
    blockOffset: block.getBoundingClientRect().top - viewport.top,
  };
}

/** Apply the measured difference without turning it into a follow gesture. */
export function compensateRowOffset(scroller: HTMLElement, delta: number) {
  if (Math.abs(delta) > 0.5) {
    scroller.scrollTop += delta;
    compensationTop.set(scroller, scroller.scrollTop);
  }
}

/** Only restore the anchor that survived reflow. Growth below the reader
 * has no bearing on its position. */
export function restoreConversationReflowAnchor(scroller: HTMLElement, host: HTMLElement, anchor: ConversationReflowAnchor): boolean {
  const row = anchor.row.parentElement === host ? anchor.row : Array.from(host.children).find((node) => (node as HTMLElement).dataset.rowKey === anchor.rowKey);
  if (!(row instanceof HTMLElement)) return false;
  let block: Element | undefined = anchor.block;
  if (!row.contains(block)) {
    block = row;
    for (const index of anchor.blockPath) block = block?.children[index];
    if (block?.tagName !== anchor.block.tagName) block = undefined;
  }
  const node = block ?? row;
  const offset = block === undefined ? anchor.rowOffset : anchor.blockOffset;
  compensateRowOffset(scroller, node.getBoundingClientRect().top - scroller.getBoundingClientRect().top - offset);
  return true;
}

type StableLayout = {
  readonly owner: ScrollOwner | undefined;
  readonly following: boolean;
  readonly anchor: ConversationReflowAnchor | null;
};
type PendingReflow = { readonly saved: StableLayout; remaining: number; expectedTop: number };
export type ConversationReflowObserver = {
  canAdjustAboveReader: (rowIndex: number) => boolean;
  afterCommit: () => void;
  dispose: () => void;
};

/** One observer for the host/scroller/parent, shared with margin measurement.
 * Native resize starts from a previously saved stable layout/scroll snapshot —
 * the ResizeObserver callback is already too late to capture the old geometry. */
export function observeConversationReflow({ scroller, host, beforeEvent, changeEvent, measureMargin, measure, pinRow }: {
  scroller: HTMLElement;
  host: HTMLElement;
  beforeEvent: string;
  changeEvent: string;
  measureMargin: () => number | undefined;
  measure: (width: number) => void;
  pinRow: (key: string | null) => void;
}): ConversationReflowObserver {
  let stable: StableLayout | null = null;
  let pending: PendingReflow | null = null;
  let width: number | undefined;
  let measuredOwner: ScrollOwner | undefined;
  const ownerWin = host.ownerDocument.defaultView ?? window;
  let settleFrame = 0; let snapshotFrame = 0; let snapshotTask = 0; let watchdogFrame = 0;
  let disposed = false;
  const measureAt = (nextWidth: number) => {
    width = nextWidth;
    measuredOwner = owners.get(scroller);
    measure(nextWidth);
  };
  const readStable = (following = conversationIsFollowing(scroller)) => {
    stable = { owner: owners.get(scroller), following, anchor: following ? null : captureConversationReflowAnchor(scroller, host) };
  };
  const snapshot = () => {
    snapshotTask = 0;
    if (disposed || pending !== null) return;
    const following = conversationIsFollowing(scroller);
    const nextWidth = following && width !== undefined ? width : host.getBoundingClientRect().width;
    // A queued scroll snapshot can beat RO during native resize. The previous
    // anchor still describes the old width; restore it before replacing it.
    if (width !== undefined && Math.abs(nextWidth - width) >= 0.5) { applyChange(nextWidth); return; }
    if (width === undefined || measuredOwner !== owners.get(scroller)) measureAt(nextWidth);
    readStable(following);
  };
  const scheduleSnapshot = () => {
    if (snapshotFrame || snapshotTask || disposed) return;
    // rAF runs before paint. Yield to the window's next task before sampling
    // the resting reader; an explicit `before` still captures synchronously.
    snapshotFrame = ownerWin.requestAnimationFrame(() => {
      snapshotFrame = 0;
      snapshotTask = ownerWin.setTimeout(snapshot, 0);
    });
  };
  const cancel = () => {
    cancelAnimationFrame(settleFrame); settleFrame = 0;
    cancelAnimationFrame(watchdogFrame); watchdogFrame = 0;
    pending = null;
    reflowing.delete(scroller);
    pinRow(null);
  };
  /** A `before` is speculative: a resizer click without a drag, a clamped
   * keyboard nudge, a panel toggle that changes nothing. None of those are
   * followed by `changed`, and an open transaction suppresses every scroll
   * event until the reader makes an unrelated gesture. Release it next frame. */
  const watchdog = () => {
    watchdogFrame = 0;
    if (pending === null || settleFrame) return;
    cancel();
    readStable();
  };
  const intent = () => {
    cancel();
    stable = null;
    scheduleSnapshot();
  };
  const restore = () => {
    if (pending === null) return;
    if (pending.saved.owner !== owners.get(scroller)) { intent(); return; }
    const anchor = pending.saved.anchor;
    const previousTop = scroller.scrollTop;
    if (anchor !== null) restoreConversationReflowAnchor(scroller, host, anchor);
    pending.expectedTop = scroller.scrollTop;
    // A correction can mount different rows, whose measurements arrive next
    // frame. Release only once the reader's position has actually settled.
    if (Math.abs(pending.expectedTop - previousTop) > 0.5) pending.remaining = 2;
  };
  const settle = () => {
    settleFrame = 0;
    if (pending === null || disposed) return;
    // The virtualizer defers its own row RO measurements one frame. Keep the
    // anchor through those commits, then release without a final scroll write.
    if (pending.remaining-- > 0) {
      restore();
      settleFrame = requestAnimationFrame(settle);
    } else {
      cancel();
      readStable();
    }
  };
  const begin = (saved: StableLayout | null) => {
    if (pending !== null || saved === null) return;
    if (saved.owner !== owners.get(scroller)) return;
    // No tail writer here. The existing useConversationScroll observes the
    // final document and owns every follow-to-tail write.
    if (saved.following || saved.anchor === null) return;
    pending = { saved, remaining: 2, expectedTop: scroller.scrollTop };
    reflowing.add(scroller);
    pinRow(saved.anchor.rowKey);
  };
  const before = () => {
    if (pending === null && (stable === null || width === undefined || Math.abs(host.getBoundingClientRect().width - width) < 0.5)) readStable();
    begin(stable);
    if (pending !== null && !watchdogFrame && !settleFrame) watchdogFrame = requestAnimationFrame(watchdog);
  };
  const applyChange = (nextWidth: number) => {
    if (nextWidth === 0) return;
    cancelAnimationFrame(watchdogFrame); watchdogFrame = 0;
    begin(stable);
    measureMargin();
    measureAt(nextWidth);
    restore();
    if (pending !== null) {
      pending.remaining = 2;
      if (!settleFrame) settleFrame = requestAnimationFrame(settle);
    } else scheduleSnapshot();
  };
  const changed = () => applyChange(host.getBoundingClientRect().width);
  const resized = (entries: ResizeObserverEntry[]) => {
    const entry = entries.find(entry => entry.target === host);
    if (entry) {
      const nextWidth = entry.borderBoxSize?.[0]?.inlineSize ?? entry.contentRect.width;
      if (width !== undefined && Math.abs(nextWidth - width) >= 0.5) { applyChange(nextWidth); return; }
      if (width === undefined) measureAt(nextWidth);
    }
    measureMargin();
    scheduleSnapshot();
  };
  const scroll = () => {
    // Scrollbar/minimap momentum can continue after pointerup with no new
    // gesture event. Only our own exact correction may keep a transaction alive.
    if (pending !== null && Math.abs(scroller.scrollTop - pending.expectedTop) > 1) intent();
    scheduleSnapshot();
  };
  window.addEventListener(CONVERSATION_LAYOUT_BEFORE_CHANGE, before);
  window.addEventListener(CONVERSATION_LAYOUT_CHANGE, changed);
  window.addEventListener(beforeEvent, before);
  window.addEventListener(changeEvent, changed);
  if (ownerWin !== window) {
    ownerWin.addEventListener(CONVERSATION_LAYOUT_BEFORE_CHANGE, before);
    ownerWin.addEventListener(CONVERSATION_LAYOUT_CHANGE, changed);
    ownerWin.addEventListener(beforeEvent, before);
    ownerWin.addEventListener(changeEvent, changed);
  }
  scroller.addEventListener(SCROLL_RESET, intent);
  const stopObservingIntent = observeScrollIntent(scroller, intent);
  scroller.addEventListener("scroll", scroll, { passive: true });
  const ResizeObserverCtor = (ownerWin as Window & { ResizeObserver?: typeof ResizeObserver }).ResizeObserver ?? globalThis.ResizeObserver;
  const observer = typeof ResizeObserverCtor === "function" ? new ResizeObserverCtor(resized) : null;
  observer?.observe(host, { box: "border-box" });
  observer?.observe(scroller);
  if (host.parentElement !== null) observer?.observe(host.parentElement);
  // Seed heights while the first rows are still mounted. The existing margin
  // measurement already has their column width; only the reader snapshot waits.
  const initialWidth = measureMargin();
  if (initialWidth !== undefined) measureAt(initialWidth);
  scheduleSnapshot();
  return {
    // A wheel gesture can reach a newly rendered paragraph before the previous
    // frame's measurements. Only compensate above a settled, visible reader.
    canAdjustAboveReader: rowIndex => {
      const row = stable?.anchor?.row;
      return pending === null && stable?.owner === owners.get(scroller)
        && row?.isConnected === true && rowIndex < Number(row.dataset.index);
    },
    afterCommit: () => { restore(); },
    dispose: () => {
      disposed = true;
      cancel();
      ownerWin.cancelAnimationFrame(snapshotFrame);
      ownerWin.clearTimeout(snapshotTask);
      observer?.disconnect();
      window.removeEventListener(CONVERSATION_LAYOUT_BEFORE_CHANGE, before);
      window.removeEventListener(CONVERSATION_LAYOUT_CHANGE, changed);
      window.removeEventListener(beforeEvent, before);
      window.removeEventListener(changeEvent, changed);
      if (ownerWin !== window) {
        ownerWin.removeEventListener(CONVERSATION_LAYOUT_BEFORE_CHANGE, before);
        ownerWin.removeEventListener(CONVERSATION_LAYOUT_CHANGE, changed);
        ownerWin.removeEventListener(beforeEvent, before);
        ownerWin.removeEventListener(changeEvent, changed);
      }
      scroller.removeEventListener(SCROLL_RESET, intent);
      stopObservingIntent();
      scroller.removeEventListener("scroll", scroll);
    },
  };
}
