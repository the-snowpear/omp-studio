import { defaultRangeExtractor, observeElementRect, useVirtualizer, type Range, type Rect, type VirtualizerOptions, type VirtualItem } from "@tanstack/react-virtual";
import { memo, useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import { knownRowHeight, lastKnownRowHeightContext, rememberRowHeightContext, rememberRowHeight, rowHeightEstimate, type RowHeightContext } from "./rowHeightCache";
import { TYPOGRAPHY_BEFORE_CHANGE, TYPOGRAPHY_CHANGE } from "../settings/typography";
import { revealMountedConversationItem, type ConversationRevealRequest } from "./conversationReveal";
import { compensateRowOffset, conversationIsFollowing, conversationScrollIdentity, isConversationReflowing, observeConversationReflow, type ConversationReflowObserver } from "./conversationReflow";

export const MAX_MOUNTED_CONVERSATION_ROWS = 120;
export const CONVERSATION_OVERSCAN = 6;
const UNMEASURED_TAIL_ROWS = 8;
const INITIAL_OVERSCAN = 2;

export type RevealVirtualRow = (index: number, scroller: HTMLElement, request: ConversationRevealRequest) => void;
type PendingReveal = { key: string; scroller: HTMLElement; request: ConversationRevealRequest };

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
    if (width === 0 || height === 0) return;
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

export const ConversationVirtualList = memo(function ConversationVirtualList({
  scrollerRef,
  itemKeys,
  renderItem,
  revealRef,
  rowHeightPanelKey,
}: {
  scrollerRef?: RefObject<HTMLElement | null>;
  itemKeys: readonly string[];
  renderItem: (index: number) => ReactNode;
  revealRef?: RefObject<RevealVirtualRow | null>;
  rowHeightPanelKey?: string;
}) {
  const hostRef = useRef<HTMLDivElement>(null);
  const [scrollMargin, setScrollMargin] = useState(0);
  const enabled = scrollerRef !== undefined;
  const keysRef = useRef(itemKeys);
  keysRef.current = itemKeys;
  const mountedRows = useRef(new Map<string, HTMLElement>());
  const heightContext = useRef<RowHeightContext>(lastKnownRowHeightContext(rowHeightPanelKey) ?? { width: 0, typography: "", panel: rowHeightPanelKey ?? "" });
  const [overscan, setOverscan] = useState(INITIAL_OVERSCAN);
  useEffect(() => {
    let frame = requestAnimationFrame(() => {
      frame = requestAnimationFrame(() => setOverscan(CONVERSATION_OVERSCAN));
    });
    return () => cancelAnimationFrame(frame);
  }, []);
  const contextInitialized = useRef(false);
  const [anchorKey, setAnchorKey] = useState<string | null>(null);
  const [reveal, setReveal] = useState<PendingReveal | null>(null);
  const revealKey = reveal?.key ?? null;
  const reflow = useRef<ConversationReflowObserver | null>(null);
  const pinnedKey = revealKey ?? anchorKey;
  const anchorIndex = pinnedKey === null ? -1 : itemKeys.indexOf(pinnedKey);
  const [openingRows, setOpeningRows] = useState(UNMEASURED_TAIL_ROWS);
  const rangeExtractor = useCallback((range: Range) => {
    if (anchorIndex >= 0) return conversationRange(range, anchorIndex);
    const scroller = scrollerRef?.current;
    // A page replacing the previous one can leave the estimated range far
    // above the tail. Mount the destination directly instead of rendering
    // intermediate windows as each new measurement corrects the scroll offset.
    const opening = overscan === INITIAL_OVERSCAN;
    const following = scroller && conversationScrollIdentity(scroller) !== "" && conversationIsFollowing(scroller);
    if (!opening && (!following || range.endIndex + range.overscan >= range.count - 1)) return conversationRange(range);
    const count = opening ? openingRows : Math.max(UNMEASURED_TAIL_ROWS, range.endIndex - range.startIndex + 1 + range.overscan);
    const start = Math.max(0, range.count - Math.min(count, MAX_MOUNTED_CONVERSATION_ROWS));
    return Array.from({ length: range.count - start }, (_, offset) => start + offset);
  }, [anchorIndex, overscan, openingRows, scrollerRef]);
  // Short rows in a tall panel may need more than the unmeasured tail.
  useLayoutEffect(() => {
    const host = hostRef.current, scroller = scrollerRef?.current;
    const first = host?.firstElementChild, last = host?.lastElementChild;
    if (overscan !== INITIAL_OVERSCAN || anchorIndex >= 0 || openingRows >= Math.min(itemKeys.length, MAX_MOUNTED_CONVERSATION_ROWS)
      || !scroller || !first || !last) return;
    const height = last.getBoundingClientRect().bottom - first.getBoundingClientRect().top;
    if (height > 0 && height < scroller.clientHeight) {
      const needed = Math.ceil(openingRows * scroller.clientHeight / height) + INITIAL_OVERSCAN;
      setOpeningRows(Math.min(needed, MAX_MOUNTED_CONVERSATION_ROWS));
    }
  }, [scrollerRef, anchorIndex, overscan, openingRows, itemKeys.length]);
  const marginRowCount = useRef(-1);
  /** Offset from the scroller's scroll origin to the top of the list. Measured
   *  against the scroller itself rather than via `offsetTop`, whose reference is
   *  whichever ancestor happens to be positioned. */
  const measureMargin = useCallback(() => {
    const host = hostRef.current; const scroller = scrollerRef?.current;
    if (host === null || scroller === null || scroller === undefined) return;
    const bounds = host.getBoundingClientRect();
    const next = bounds.top - scroller.getBoundingClientRect().top + scroller.scrollTop;
    marginRowCount.current = keysRef.current.length;
    setScrollMargin((current) => Math.abs(current - next) < 0.5 ? current : next);
    return bounds.width;
  }, [scrollerRef]);
  const getItemKey = useCallback((index: number) => itemKeys[index]!, [itemKeys]);
  const virtualizer = useVirtualizer<HTMLElement, HTMLElement>({
    count: itemKeys.length,
    getScrollElement: () => scrollerRef?.current ?? null,
    getItemKey,
    // 行高记忆（rowHeightCache）：重挂时未测量的行拿上次量到的真实高度当估高，
    // 首次布局就接近最终值，压掉「估高 → 实测 → 贴底」的修正链。
    estimateSize: (index: number) => rowHeightEstimate(keysRef.current[index], heightContext.current),
    rangeExtractor,
    measureElement: (element, entry, instance) => {
      const key = element.dataset.rowKey;
      // A remounted row already has an observed height for this column and font.
      // Its new observer will correct it if its content has changed.
      if (!entry) {
        const known = knownRowHeight(key, heightContext.current);
        if (known !== undefined) return known;
      }
      const height = entry?.borderBoxSize?.[0]?.blockSize ?? element.getBoundingClientRect().height;
      // ResizeObserver reports 0 × 0 for every mounted row when its tab is
      // hidden. Keep real measurements so showing the tab cannot double-count them.
      if (key !== undefined && height === 0 && (entry?.contentRect.width ?? element.offsetWidth) === 0) {
        return instance.itemSizeCache.get(key) ?? rowHeightEstimate(key, heightContext.current);
      }
      if (key !== undefined && contextInitialized.current) rememberRowHeight(key, height, heightContext.current);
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
  // TanStack's measurement compensation must not race either the unique tail
  // writer or our detached-reader block anchor during a reflow transaction.
  virtualizer.shouldAdjustScrollPositionOnItemSizeChange = (item) => {
    const scroller = scrollerRef?.current;
    return scroller != null && !conversationIsFollowing(scroller) && virtualizer.scrollDirection !== "backward"
      && reflow.current?.canAdjustAboveReader(item.index) === true;
  };
  useLayoutEffect(() => {
    if (!revealRef) return;
    revealRef.current = (index, scroller, request) => {
      if (!enabled) { revealMountedConversationItem(scroller, request); return; }
      setReveal({ key: keysRef.current[index]!, scroller, request });
      virtualizer.scrollToIndex(index, { align: "start" });
    };
    return () => { revealRef.current = null; };
  }, [enabled, revealRef, virtualizer]);
  useLayoutEffect(() => {
    if (!reveal) return;
    const { scroller, request } = reveal;
    // A collapsed tool needs another commit after its virtual row mounts.
    // Keep that row pinned through the entire reveal, including lazy cards.
    let cancel: (() => void) | undefined;
    let finished = false;
    const frame = requestAnimationFrame(() => {
      cancel = revealMountedConversationItem(scroller, {
        ...request,
        finish(found) {
          finished = true;
          virtualizer.scrollToOffset(scroller.scrollTop, { align: "start" });
          request.finish(found);
          setReveal(null);
        },
      });
    });
    return () => {
      cancelAnimationFrame(frame);
      cancel?.();
      if (!finished) request.finish(false);
    };
  }, [reveal, virtualizer]);
  /** Record on mount and on TanStack's existing row observer; do not create a
   * second per-row observer. Keep a bounded mounted-node registry for reflows. */
  const measureRow = useCallback((el: HTMLElement | null) => {
    if (el !== null && el.isConnected) {
      const index = Number(el.dataset.index);
      const key = el.dataset.rowKey;
      if (key !== undefined && keysRef.current[index] === key) {
        mountedRows.current.set(key, el);
        // A fresh overscan row can leave the range before its deferred
        // observer runs. Record its height once to avoid a mount / clamp loop.
        if (virtualizer.isScrolling && !virtualizer.itemSizeCache.has(key)) {
          const height = virtualizer.options.measureElement(el, undefined, virtualizer);
          if (height > 0) virtualizer.resizeItem(index, height);
        }
      }
    } else {
      for (const [key, node] of mountedRows.current) if (!node.isConnected) mountedRows.current.delete(key);
    }
    virtualizer.measureElement(el);
  }, [virtualizer]);
  useLayoutEffect(() => {
    const host = hostRef.current; const scroller = scrollerRef?.current;
    if (!enabled || host === null || scroller == null) return;
    const observer = observeConversationReflow({
      scroller, host, beforeEvent: TYPOGRAPHY_BEFORE_CHANGE, changeEvent: TYPOGRAPHY_CHANGE,
      measureMargin, pinRow: setAnchorKey,
      measure: (width) => {
        const ownerDoc = host.ownerDocument ?? document;
        const ownerWin = ownerDoc.defaultView ?? window;
        const style = ownerWin.getComputedStyle(host);
        const root = ownerWin.getComputedStyle(ownerDoc.documentElement);
        heightContext.current = {
          width,
          panel: rowHeightPanelKey ?? `${scroller.className}:${conversationScrollIdentity(scroller)}`,
          typography: [style.fontFamily, style.fontSize, style.lineHeight,
            root.getPropertyValue("--font-output"), root.getPropertyValue("--font-output-code"),
            root.getPropertyValue("--output-font-scale"), root.getPropertyValue("--ui-font-scale")].join("|"),
        };
        rememberRowHeightContext(heightContext.current);
        // The first render precedes hostRef, so seed cross-mount estimates once
        // its real context is known. Never repeat this reset during reflow.
        if (!contextInitialized.current && width > 0) {
          contextInitialized.current = true;
          if (conversationIsFollowing(scroller) && !isConversationReflowing(scroller)) virtualizer.measure();
        }
        // Retain offscreen measurements even in a new width bucket. Resetting
        // the prefix can move the range thousands of rows away from the anchor.
        // Only the mounted bounded window is remeasured at its actual width.
        for (const [key, row] of mountedRows.current) {
          if (!row.isConnected) mountedRows.current.delete(key);
          else measureRow(row);
        }
      },
    });
    reflow.current = observer;
    return () => { reflow.current = null; observer.dispose(); };
  }, [enabled, scrollerRef, virtualizer, measureMargin, measureRow, rowHeightPanelKey]);
  // Padding and the pinned range can commit after the synchronous change event.
  // Restore again before paint, but only while the same transaction is active.
  useLayoutEffect(() => {
    for (const [key, row] of mountedRows.current) if (!row.isConnected) mountedRows.current.delete(key);
    reflow.current?.afterCommit();
  });
  // `scrollMargin` 取决于列表上方每个兄弟（banner、notice、「加载更早」按钮）的高度。
  // 原实现无依赖、每次渲染都重测（两次 rect + 一次 scrollTop = 三次强制同步布局读）：
  // 流式期间每帧渲染 → 每秒上百次布局读 → RecalcStyle/Layout 风暴（实测 ~200 次/秒），
  // 既把主线程压死在原生布局上（点击迟滞、minimap 卡顿），又让原生分配高水位持续上涨
  // （长审查会话吃到 GB 级内存）。下方 ResizeObserver 已观察 host / scroller / parent，
  // 任何上方兄弟高度变化都会触发回调重测 margin；此处只需挂载时定初值、并在行集
  // 变化（结构重挂）时补一次。
  useLayoutEffect(() => { if (enabled && marginRowCount.current !== itemKeys.length) measureMargin(); }, [enabled, measureMargin, itemKeys.length]);
  const visible = capVirtualItems(virtualizer.getVirtualItems());
  const first = visible[0];
  const last = visible[visible.length - 1];
  const paddingTop = first === undefined ? 0 : Math.max(0, first.start - virtualizer.options.scrollMargin);
  // When the reader scrolls up, previously estimated rows enter normal flow
  // above the viewport. Keep the old leading row at the same document offset
  // relative to the gesture. Prepending history and explicit reveals own theirs.
  const leading = useRef<{ key: string; index: number; top: number } | null>(null);
  useLayoutEffect(() => {
    const previous = leading.current;
    leading.current = first ? { key: String(first.key), index: first.index, top: paddingTop } : null;
    if (!previous || !first || first.index >= previous.index || !virtualizer.isScrolling || anchorIndex >= 0) return;
    const scroller = scrollerRef?.current, host = hostRef.current;
    const row = mountedRows.current.get(previous.key);
    if (!scroller || !host || row?.parentElement !== host || itemKeys[previous.index] !== previous.key
      || conversationIsFollowing(scroller) || isConversationReflowing(scroller)) return;
    compensateRowOffset(scroller, row.getBoundingClientRect().top - host.getBoundingClientRect().top - previous.top);
  }, [first, paddingTop, scrollerRef, virtualizer, anchorIndex, itemKeys]);
  if (!enabled) return <>{itemKeys.map((key, index) => <div key={key}>{renderItem(index)}</div>)}</>;
  // A newly opened/animated panel can be mounted before it has a non-zero
  // viewport. Render only a small tail until measurement arrives; never mount
  // the full long transcript as a fallback. `hostRef` stays attached here so
  // the margin effect can still measure and observe.
  if (visible.length === 0 && itemKeys.length > 0) {
    const requested = revealKey === null ? -1 : itemKeys.indexOf(revealKey);
    const start = requested < 0 ? Math.max(0, itemKeys.length - UNMEASURED_TAIL_ROWS) : Math.max(0, requested - overscan);
    return <div ref={hostRef} className="convo-virtual-list">{itemKeys.slice(start, start + UNMEASURED_TAIL_ROWS).map((key, offset) => <div key={key} ref={measureRow} data-index={start + offset} data-row-key={key} className="convo-virtual-row">{renderItem(start + offset)}</div>)}</div>;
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
  const paddingBottom = last === undefined ? 0 : Math.max(0, virtualizer.getTotalSize() - last.end);
  return (
    <div ref={hostRef} className="convo-virtual-list" style={{ paddingBottom, paddingTop, position: "relative" }}>
      {visible.map((item) => (
        <div
          key={item.key}
          ref={measureRow}
          data-index={item.index}
          data-row-key={String(item.key)}
          className="convo-virtual-row"
        >
          {renderItem(item.index)}
        </div>
      ))}
    </div>
  );
});
