import { defaultRangeExtractor, observeElementRect, useVirtualizer, type Range, type Rect, type VirtualizerOptions, type VirtualItem } from "@tanstack/react-virtual";
import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from "react";
import { knownRowHeight, lastKnownRowHeightContext, rememberRowHeightContext, rememberRowHeight, rowHeightEstimate, type RowHeightContext } from "./rowHeightCache";
import { TYPOGRAPHY_BEFORE_CHANGE, TYPOGRAPHY_CHANGE } from "../settings/typography";
import { conversationIsFollowing, conversationScrollIdentity, isConversationReflowing, observeConversationReflow, type ConversationReflowObserver } from "./conversationReflow";

export const MAX_MOUNTED_CONVERSATION_ROWS = 120;
export const CONVERSATION_OVERSCAN = 6;
const UNMEASURED_TAIL_ROWS = 8;
const INITIAL_OVERSCAN = 2;

// The scroll element survives a document change. Reuse its last observed box
// while the first batch of rows commits, including in a native float window.
const viewportRects = new WeakMap<HTMLElement, Rect>();
const observeViewport: VirtualizerOptions<HTMLElement, HTMLElement>["observeElementRect"] = (instance, notify) => {
  const element = instance.scrollElement;
  const Observer = element?.ownerDocument.defaultView?.ResizeObserver;
  if (!element || !Observer) return observeElementRect(instance, notify);
  let previous = viewportRects.get(element);
  if (previous) notify(previous);
  const observer = new Observer(([entry]) => {
    if (!entry) return;
    const box = entry.borderBoxSize?.[0];
    const width = Math.round(box?.inlineSize ?? entry.contentRect.width);
    const height = Math.round(box?.blockSize ?? entry.contentRect.height);
    if (previous?.width === width && previous.height === height) return;
    previous = { width, height };
    viewportRects.set(element, previous);
    notify(previous);
  });
  observer.observe(element, { box: "border-box" });
  return () => observer.disconnect();
};

/** The transcript is anchored at the bottom, so when the virtualizer hands back
 *  more rows than we are willing to mount, the ones worth keeping are the last
 *  ones — those are what the reader is looking at. Slicing the head instead
 *  leaves the bottom of the viewport blank. */
export function capVirtualItems(items: readonly VirtualItem[], max = MAX_MOUNTED_CONVERSATION_ROWS): readonly VirtualItem[] {
  if (items.length <= max) return items;
  return items.slice(items.length - max);
}

/** Keep a continuous normal-flow window: adding an isolated pinned row would
 * omit the gap between it and the viewport from the DOM's geometry. */
export function conversationRange(range: Range, anchorIndex = -1): number[] {
  const indexes = defaultRangeExtractor(range);
  let start = indexes[0] ?? 0;
  let end = indexes.at(-1) ?? -1;
  if (anchorIndex >= 0 && anchorIndex < range.count) {
    if (anchorIndex < start) start = Math.max(0, anchorIndex - range.overscan);
    if (anchorIndex > end) end = Math.min(range.count - 1, anchorIndex + range.overscan);
    if (end - start + 1 > MAX_MOUNTED_CONVERSATION_ROWS) {
      start = Math.max(start, Math.min(anchorIndex - range.overscan, end - MAX_MOUNTED_CONVERSATION_ROWS + 1));
      end = Math.min(end, start + MAX_MOUNTED_CONVERSATION_ROWS - 1);
    }
  } else start = Math.max(start, end - MAX_MOUNTED_CONVERSATION_ROWS + 1);
  return Array.from({ length: Math.max(0, end - start + 1) }, (_, offset) => start + offset);
}

function precedingSiblings(host: Element): Element[] {
  const siblings: Element[] = [];
  for (let node = host.previousElementSibling; node; node = node.previousElementSibling) siblings.push(node);
  return siblings;
}

type Reveal = { key: string; finish: (mounted: boolean) => void };
export type RevealVirtualRow = (index: number, finish: Reveal["finish"]) => void;

export const ConversationVirtualList = memo(function ConversationVirtualList({
  scrollerRef,
  itemKeys,
  renderItem,
  revealRef,
  rowHeightPanelKey,
  initialReadingOffset,
}: {
  scrollerRef?: RefObject<HTMLElement | null>;
  itemKeys: readonly string[];
  renderItem: (index: number) => ReactNode;
  revealRef?: RefObject<RevealVirtualRow | null>;
  rowHeightPanelKey?: string;
  initialReadingOffset?: number | undefined;
}) {
  const hostRef = useRef<HTMLDivElement>(null);
  const [scrollMargin, setScrollMargin] = useState(0);
  const enabled = scrollerRef !== undefined;
  // The panel keeps its geometry. Only the active document owns a pending
  // reveal or measured rows, even when two documents use the same row IDs.
  const column = useRef<RowHeightContext | undefined>(undefined);
  const scope = useMemo(() => {
    const context = column.current ?? lastKnownRowHeightContext(rowHeightPanelKey);
    return {
      panel: rowHeightPanelKey,
      context: { width: context?.width ?? 0, typography: context?.typography ?? "", panel: rowHeightPanelKey ?? "" },
      pending: null as Reveal | null,
    };
  }, [rowHeightPanelKey]);
  const committedScope = useRef(scope);
  const virtualKeys = useMemo(() => itemKeys.map(key => JSON.stringify([rowHeightPanelKey, key])), [itemKeys, rowHeightPanelKey]);
  const getItemKey = useCallback((index: number) => virtualKeys[index]!, [virtualKeys]);
  const [overscan, setOverscan] = useState(INITIAL_OVERSCAN);
  useEffect(() => {
    let frame = requestAnimationFrame(() => {
      frame = requestAnimationFrame(() => setOverscan(CONVERSATION_OVERSCAN));
    });
    return () => cancelAnimationFrame(frame);
  }, []);
  const [anchor, setAnchor] = useState<{ scope: typeof scope; key: string } | null>(null);
  const [reveal, setReveal] = useState<Reveal | null>(null);
  const reflow = useRef<ConversationReflowObserver | null>(null);
  const revealKey = reveal !== null && reveal === scope.pending ? reveal.key : null;
  const pinnedKey = revealKey ?? (anchor?.scope === scope ? anchor.key : null);
  const anchorIndex = pinnedKey === null ? -1 : itemKeys.indexOf(pinnedKey);
  const rangeExtractor = useCallback((range: Range) => conversationRange(range, anchorIndex), [anchorIndex]);
  const marginSiblings = useRef<Element[]>([]);
  /** Offset from the scroller's scroll origin to the top of the list. Measured
   *  against the scroller itself rather than via `offsetTop`, whose reference is
   *  whichever ancestor happens to be positioned. */
  const measureMargin = useCallback(() => {
    const host = hostRef.current; const scroller = scrollerRef?.current;
    if (host === null || scroller === null || scroller === undefined) return;
    const bounds = host.getBoundingClientRect();
    const next = bounds.top - scroller.getBoundingClientRect().top + scroller.scrollTop;
    marginSiblings.current = precedingSiblings(host);
    setScrollMargin((current) => Math.abs(current - next) < 0.5 ? current : next);
    return bounds.width;
  }, [scrollerRef]);
  const virtualizer = useVirtualizer<HTMLElement, HTMLElement>({
    count: itemKeys.length,
    getScrollElement: () => scrollerRef?.current ?? null,
    getItemKey,
    // 行高记忆（rowHeightCache）：重挂时未测量的行拿上次量到的真实高度当估高，
    // 首次布局就接近最终值，压掉「估高 → 实测 → 贴底」的修正链。
    estimateSize: (index: number) => rowHeightEstimate(itemKeys[index], scope.context),
    rangeExtractor,
    measureElement: (element, entry) => {
      const key = element.dataset.rowKey;
      // A remounted row already has an observed height for this column and font.
      // Its new observer will correct it if its content has changed.
      if (!entry) {
        const known = knownRowHeight(key, scope.context);
        if (known !== undefined) return known;
      }
      const height = entry?.borderBoxSize?.[0]?.blockSize ?? element.getBoundingClientRect().height;
      if (key !== undefined && scope.context.width > 0) rememberRowHeight(key, height, scope.context);
      return height;
    },
    overscan,
    enabled,
    observeElementRect: observeViewport,
    // The first render can happen before ResizeObserver has reported the
    // scroller (and jsdom never reports one). Seed a viewport so the list does
    // not flash empty; real measurements replace it immediately.
    initialRect: { width: 0, height: 800 },
    scrollMargin,
    // 行高测量按 rAF 延后一帧（库默认行为）在这里是安全的：可见行走普通流，行的位置
    // 与容器高度都由浏览器的布局给出，测量只影响未挂载区域的 padding（见下方 render），
    // 而 padding 的两端在同一次提交里等量增减、净变化为零。
    useAnimationFrameWithResizeObserver: true,
  });
  let visible = capVirtualItems(virtualizer.getVirtualItems());
  let incomingOffset: number | undefined;
  if (enabled && committedScope.current !== scope) {
    // The outgoing pixel offset may point into the middle of the new document.
    // Build this commit's window from its own estimated tail or saved position.
    const viewport = virtualizer.scrollRect?.height ?? virtualizer.options.initialRect.height;
    const bottom = Math.max(0, virtualizer.getTotalSize() + scrollMargin - viewport);
    incomingOffset = Math.min(initialReadingOffset ?? bottom, bottom);
    const first = virtualizer.getVirtualItemForOffset(incomingOffset);
    const last = virtualizer.getVirtualItemForOffset(incomingOffset + viewport);
    if (first && last) {
      const range = { startIndex: first.index, endIndex: last.index, count: itemKeys.length, overscan };
      visible = conversationRange(range).map(index => virtualizer.measurementsCache[index]!);
    }
  }
  // TanStack's measurement compensation must not race either the unique tail
  // writer or our detached-reader block anchor during a reflow transaction.
  virtualizer.shouldAdjustScrollPositionOnItemSizeChange = (item) => {
    const scroller = scrollerRef?.current;
    return committedScope.current === scope && scroller != null && !conversationIsFollowing(scroller) && !isConversationReflowing(scroller)
      && item.end <= scroller.scrollTop && virtualizer.scrollDirection !== "backward";
  };
  useLayoutEffect(() => {
    // Publish the new offset only once React commits this document. The
    // existing scroll owner performs the real DOM write and reports its result.
    if (incomingOffset !== undefined) {
      virtualizer.scrollOffset = incomingOffset;
      virtualizer.scrollAdjustments = 0;
    }
    committedScope.current = scope;
    setAnchor(null);
    setReveal(null);
    rememberRowHeightContext(scope.context);
    return () => { scope.pending?.finish(false); scope.pending = null; };
  }, [scope]);
  useLayoutEffect(() => {
    // TanStack retains heights after rows unmount. Only the bounded external
    // cache should retain measurements for previous documents and pages.
    const live = new Set(virtualKeys);
    for (const key of virtualizer.itemSizeCache.keys()) {
      if (!live.has(String(key))) virtualizer.itemSizeCache.delete(key);
    }
  }, [virtualizer, virtualKeys]);
  useLayoutEffect(() => {
    if (!revealRef) return;
    revealRef.current = (index, finish) => {
      scope.pending?.finish(false);
      if (!enabled) { finish(true); return; }
      const key = itemKeys[index];
      if (key === undefined) { finish(false); return; }
      scope.pending = { key, finish };
      setReveal(scope.pending);
      // Approach once. The pinned row supplies the exact position next frame,
      // without leaving a scrollToIndex retry attached to an obsolete index.
      const offset = virtualizer.getOffsetForIndex(index, "start");
      if (offset) scrollerRef?.current?.scrollTo?.({ top: offset[0], behavior: "auto" });
    };
    return () => { revealRef.current = null; };
  }, [enabled, itemKeys, revealRef, scope, scrollerRef, virtualizer]);
  useLayoutEffect(() => {
    if (!reveal || scope.pending !== reveal) return;
    const finish = (mounted: boolean) => {
      if (scope.pending !== reveal) return;
      scope.pending = null;
      reveal.finish(mounted);
      setReveal(null);
    };
    if (anchorIndex < 0) { finish(false); return; }
    const frame = requestAnimationFrame(() => finish(true));
    return () => cancelAnimationFrame(frame);
  }, [anchorIndex, reveal, scope]);
  useLayoutEffect(() => {
    const host = hostRef.current; const scroller = scrollerRef?.current;
    if (!enabled || host === null || scroller == null) return;
    const observer = observeConversationReflow({
      scroller, host, beforeEvent: TYPOGRAPHY_BEFORE_CHANGE, changeEvent: TYPOGRAPHY_CHANGE,
      measureMargin, pinRow: key => setAnchor(key === null ? null : { scope: committedScope.current, key }),
      measure: (width) => {
        const ownerDoc = host.ownerDocument ?? document;
        const ownerWin = ownerDoc.defaultView ?? window;
        const style = ownerWin.getComputedStyle(host);
        const root = ownerWin.getComputedStyle(ownerDoc.documentElement);
        const active = committedScope.current;
        const initial = active.context.width === 0;
        active.context = {
          width,
          panel: active.panel ?? `${scroller.className}:${conversationScrollIdentity(scroller)}`,
          typography: [style.fontFamily, style.fontSize, style.lineHeight,
            root.getPropertyValue("--font-output"), root.getPropertyValue("--font-output-code"),
            root.getPropertyValue("--output-font-scale"), root.getPropertyValue("--ui-font-scale")].join("|"),
        };
        column.current = active.context;
        rememberRowHeightContext(active.context);
        // The first render precedes hostRef, so seed cross-mount estimates once
        // its real context is known. Never repeat this reset during reflow.
        if (initial && width > 0 && conversationIsFollowing(scroller) && !isConversationReflowing(scroller)) virtualizer.measure();
        // Retain offscreen measurements even in a new width bucket. Resetting
        // the prefix can move the range thousands of rows away from the anchor.
        // Only the mounted bounded window is remeasured at its actual width.
        for (const row of virtualizer.elementsCache.values()) {
          if (row.isConnected) virtualizer.measureElement(row);
        }
      },
    });
    reflow.current = observer;
    return () => { reflow.current = null; observer.dispose(); };
  }, [enabled, scrollerRef, virtualizer, measureMargin]);
  // Padding and the pinned range can commit after the synchronous change event.
  // Restore again before paint, but only while the same transaction is active.
  useLayoutEffect(() => {
    reflow.current?.afterCommit();
  });
  // Row count alone cannot move the list start. ResizeObserver handles size
  // changes; catch banners inserted or removed in this commit as well.
  useLayoutEffect(() => {
    if (!enabled || !hostRef.current) return;
    const siblings = precedingSiblings(hostRef.current);
    const previous = marginSiblings.current;
    if (siblings.length !== previous.length || siblings.some((node, i) => node !== previous[i])) measureMargin();
  }, [enabled, itemKeys, measureMargin]);
  if (!enabled) return <>{itemKeys.map((_, index) => <div key={virtualKeys[index]}>{renderItem(index)}</div>)}</>;
  // A newly opened/animated panel can be mounted before it has a non-zero
  // viewport. Render only a small tail until measurement arrives; never mount
  // the full long transcript as a fallback. `hostRef` stays attached here so
  // the margin effect can still measure and observe.
  if (visible.length === 0 && itemKeys.length > 0) {
    const requested = revealKey === null ? -1 : itemKeys.indexOf(revealKey);
    const start = requested < 0 ? Math.max(0, itemKeys.length - UNMEASURED_TAIL_ROWS) : Math.max(0, requested - overscan);
    return <div ref={hostRef} className="convo-virtual-list">{itemKeys.slice(start, start + UNMEASURED_TAIL_ROWS).map((key, offset) => <div key={virtualKeys[start + offset]} ref={virtualizer.measureElement} data-index={start + offset} data-row-key={key} className="convo-virtual-row">{renderItem(start + offset)}</div>)}</div>;
  }
  /**
   * 挂载的行走**普通流**，未挂载的头尾由容器 padding 占位——不是绝对定位 + 容器高度。
   *
   * 这是「贴底时展开中段工具卡，下方内容先往下再归位」的根治。绝对定位下：行内长高的那
   * 一帧，容器高度还是 virtualizer 上一次提交的旧值（行 RO → rAF → React 异步提交，晚
   * 2~3 帧），scrollHeight 不变，唯一的贴底写手无从补偿；而同一行内展开点下方的内容是
   * 流内的、当帧就被推下去。真 Chromium 实测（`npm run perf:streaming` 的
   * expand-below-card-hold-position-px）：绝对定位 35.8px、走流 0.5px。
   *
   * 走流以后：长高当帧就把下方内容连同整篇文档一起推下去 → `.convo-doc` 的 ResizeObserver
   * 在同一帧的绘制前窗口触发 `stickToTail` → scrollTop 补上同样的量，净位移为零。虚拟化的
   * 职责退回到「挂多少行」和两端 padding：
   *   - `paddingTop`    = 首个已挂载行的 start（`capVirtualItems` 砍掉的头也算在里面）
   *   - `paddingBottom` = 总高 − 末个已挂载行的 end
   * 行长高时这两个值都不变（start 在它之前，end 与总高等量增长），所以 virtualizer 迟到的
   * 提交在几何上是空操作，不会二次补偿。行盒必须自成 BFC（CSS 里的 `display: flow-root`），
   * 否则 `.ev` 的 margin 会穿出行盒，实测高度与它在流里真正占的位置就差一段。
   */
  // 空列表（例如 Agent Hub 里还没有任何行的预览面）没有已挂载行可推算，两端 padding 归零。
  const first = visible[0];
  const last = visible[visible.length - 1];
  const paddingTop = first === undefined ? 0 : Math.max(0, first.start - virtualizer.options.scrollMargin);
  const paddingBottom = last === undefined ? 0 : Math.max(0, virtualizer.getTotalSize() - last.end);
  return (
    <div ref={hostRef} className="convo-virtual-list" style={{ paddingBottom, paddingTop, position: "relative" }}>
      {visible.map((item) => (
        <div
          key={item.key}
          ref={virtualizer.measureElement}
          data-index={item.index}
          data-row-key={itemKeys[item.index]}
          className="convo-virtual-row"
        >
          {renderItem(item.index)}
        </div>
      ))}
    </div>
  );
});
