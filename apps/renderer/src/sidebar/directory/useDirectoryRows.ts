import { useCallback, useLayoutEffect, useMemo, useRef, type RefObject } from "react";
import { CHAT_WORKSPACE_ID } from "@omp-studio/client-contract";
import { defaultRangeExtractor, observeElementOffset, observeElementRect, useVirtualizer, type Range } from "@tanstack/react-virtual";
import { MOTION_EASE, MOTION_MS, MOTION_SLACK_MS, motionReduced } from "../../motion";
import { captureScrollAnchor, restoreScrollAnchor, type ScrollRow } from "./scrollAnchor";
import type { FlatDirectoryItem, ProjectHeaderRow } from "./types";

const PROJECTS = { kind: "section", rowKey: "projects" } as const;
const EMPTY = { kind: "no-projects", rowKey: "no-projects" } as const;
export const DIRECTORY_OVERSCAN = 5;
export const DIRECTORY_ROW_HEIGHT = 32;
const DEFAULT_PREVIEW_PATH_HEIGHT = 116;
type Item = FlatDirectoryItem | typeof PROJECTS | typeof EMPTY;

function rowHeight(item: Item, previewPath?: string, previewHeight?: number) {
  switch (item.kind) {
    case "no-projects": return 88;
    case "offline": return item.connection === "offline-cached" ? 36 : 60;
    case "path": return item.rowKey === previewPath ? (previewHeight ?? DEFAULT_PREVIEW_PATH_HEIGHT) : DIRECTORY_ROW_HEIGHT;
    case "status": return 44;
    case "project-head": case "section": return 34;
    default: return DIRECTORY_ROW_HEIGHT;
  }
}

/** Single-line rows keep deterministic heights; the at-most-one expanded inline
 * path preview reports its measured intrinsic height so rows below never clip
 * or leave dead whitespace. */
function layoutOf(rows: readonly FlatDirectoryItem[], previewPath?: string, previewHeight?: number, errorKey?: string) {
  const items: Item[] = [...rows];
  const firstProject = rows.findIndex(row => row.workspaceId !== CHAT_WORKSPACE_ID);
  if (firstProject < 0) items.push(PROJECTS, EMPTY);
  else items.splice(firstProject, 0, PROJECTS);
  let start = 0, projectHeadKey = "";
  const indices = new Map<string, number>();
  const collapsedHeads = new Set<string>();
  const leaving: number[] = [];
  const positions = items.map((item, index): ScrollRow => {
    if (item.kind === "project-head") {
      projectHeadKey = item.rowKey;
      if (!item.expanded) collapsedHeads.add(projectHeadKey);
    }
    if (item.kind === "section") projectHeadKey = "";
    if (item.kind === "thread" && item.lifecycle === "Archiving") leaving.push(index);
    const measuredPreview = item.kind === "path" && item.rowKey === previewPath ? previewHeight : undefined;
    const size = measuredPreview ?? (rowHeight(item, previewPath) + (item.rowKey === errorKey ? 56 : 0));
    const position = { rowKey: item.rowKey, projectHeadKey, start, size };
    indices.set(item.rowKey, index);
    start += size;
    return position;
  });
  return { items, positions, indices, collapsedHeads, leaving };
}

type Layout = ReturnType<typeof layoutOf>;
type Interaction = {
  focused?: string | undefined; menu?: string | undefined; dragging?: string | undefined;
  error?: string | undefined; previewPath?: string | undefined; previewHeight?: number | undefined;
  arrived?: string | undefined;
};

export function useDirectoryRows(list: RefObject<HTMLDivElement | null>, rows: readonly FlatDirectoryItem[],
  { focused, menu, dragging, error, previewPath, previewHeight, arrived }: Interaction, initialOffset: number) {
  const layout = useMemo(() => layoutOf(rows, previewPath, previewHeight, error), [rows, previewPath, previewHeight, error]);
  const last = useRef<Layout | undefined>(undefined);
  const offset = useRef(initialOffset);
  const viewportHeight = useRef(0);
  const scrolling = useRef(false);
  const notifyOffset = useRef<((value: number, scrolling: boolean) => void) | undefined>(undefined);
  const batch = useRef<{ header: ProjectHeaderRow; before: Layout; top: number } | undefined>(undefined);
  const endBatch = useRef<(() => void) | undefined>(undefined);
  const scrollingTimer = useRef<number | undefined>(undefined);
  const lastArrival = useRef<string | undefined>(undefined);
  const retain = useCallback((range: Range) => {
    // Predict the compensated range before reconciliation. Otherwise inserting
    // more than overscan rows at once would unmount the reader's entire page
    // for one commit, even though it stays visible after compensation.
    const previous = last.current;
    if (previous && previous !== layout && !scrolling.current && !dragging && !arrived) {
      const anchor = captureScrollAnchor(previous.positions, offset.current);
      const top = restoreScrollAnchor(anchor, layout.positions, offset.current, { collapsedHeads: layout.collapsedHeads });
      if (top !== offset.current) {
        const first = captureScrollAnchor(layout.positions, top);
        if (first) {
          const count = range.endIndex - range.startIndex;
          range = { ...range, startIndex: first.index, endIndex: Math.min(range.count - 1, first.index + count) };
        }
      }
    }
    // Two partially visible edges can span one more row than fits in the
    // viewport. Charge it to overscan before adding retained interactions.
    const budget = Math.ceil(viewportHeight.current / DIRECTORY_ROW_HEIGHT) + 2 * range.overscan;
    const indexes = new Set(defaultRangeExtractor(range).slice(0, budget));
    // In an inactive Electron window focus() updates activeElement without
    // firing focusin. Preserve that pending keyboard target on the next scroll.
    const active = list.current?.ownerDocument.activeElement;
    const focusKey = focused ?? (active && list.current?.contains(active)
      ? active.closest<HTMLElement>("[data-dir-key]")?.dataset.dirKey : undefined);
    for (const key of [focusKey, menu, dragging]) {
      const index = key && layout.indices.get(key);
      if (typeof index === "number") indexes.add(index);
    }
    for (const index of layout.leaving) indexes.add(index);
    return [...indexes].sort((a, b) => a - b);
  }, [list, focused, menu, dragging, arrived, layout]);
  const virtual = useVirtualizer({
    count: layout.items.length,
    getScrollElement: () => list.current,
    getItemKey: useCallback((index: number) => layout.positions[index]!.rowKey, [layout]),
    estimateSize: index => layout.positions[index]!.size,
    rangeExtractor: retain,
    overscan: DIRECTORY_OVERSCAN,
    initialOffset,
    // A scrollbar drag can move an entire viewport before the next paint.
    // Commit range changes in the scroll event so no empty frame is exposed.
    useFlushSync: true,
    observeElementRect(instance, update) {
      return observeElementRect(instance, rect => {
        const element = instance.scrollElement!;
        // A hidden/restoring surface may not have its first layout yet.
        viewportHeight.current = rect.height || element.clientHeight || element.ownerDocument.defaultView!.innerHeight;
        update({ width: rect.width, height: viewportHeight.current });
      });
    },
    observeElementOffset(instance, update) {
      notifyOffset.current = update;
      return observeElementOffset(instance, (top, moving) => {
        offset.current = top;
        if (!moving) scrolling.current = false;
        update(top, moving);
      });
    },
    scrollToFn(top, { adjustments }, instance) {
      if (instance.scrollElement) instance.scrollElement.scrollTop = top + (adjustments ?? 0);
    },
  });
  const visible = virtual.getVirtualItems();

  useLayoutEffect(() => {
    const container = list.current!;
    const previous = last.current;
    last.current = layout;
    if (!arrived) lastArrival.current = undefined;
    const target = arrived && arrived !== lastArrival.current
      && layout.items.findIndex(item => (item.kind === "thread" || item.kind === "path") && item.foldKey === arrived);
    const arrival = typeof target === "number" && target >= 0 ? layout.positions[target] : undefined;
    const height = container.clientHeight || virtual.scrollRect?.height || 0;
    const before = offset.current;
    let top = before;
    if (arrival) {
      lastArrival.current = arrived;
      if (arrival.start < top) top = arrival.start;
      else if (arrival.start + arrival.size > top + height) top = arrival.start + arrival.size - height;
    } else if (previous && layout !== previous) {
      top = restoreScrollAnchor(captureScrollAnchor(previous.positions, before), layout.positions, before, {
        scrolling: scrolling.current, dragging: !!dragging, collapsedHeads: layout.collapsedHeads,
      });
    }
    // A shrinking list (or closing Explorer) cannot clamp the last readable
    // line upward. Pay back the temporary bottom space as the user scrolls up.
    container.style.setProperty("--sb-scroll-floor", `${top}px`);
    if (top !== container.scrollTop && !scrolling.current && !dragging) {
      container.scrollTop = top;
      offset.current = container.scrollTop;
      notifyOffset.current?.(container.scrollTop, false);
    }
  }, [list, layout, arrived, dragging, virtual]);

  const beginToggle = (header: ProjectHeaderRow) => {
    endBatch.current?.();
    if (!motionReduced()) batch.current = { header, before: layout, top: offset.current };
  };
  useLayoutEffect(() => {
    if (!batch.current) return;
    const { header, before, top } = batch.current;
    batch.current = undefined;
    const container = list.current!;
    const index = layout.indices.get(header.rowKey);
    if (index === undefined || motionReduced()) return;
    const entered: HTMLElement[] = [];
    const moving: Animation[] = [];
    const height = virtual.scrollRect?.height ?? 0;
    for (const node of container.querySelectorAll<HTMLElement>("[data-dir-index]")) {
      const at = Number(node.dataset.dirIndex);
      if (at <= index) continue;
      const pos = layout.positions[at]!;
      if (pos.start >= offset.current + height || pos.start + pos.size <= offset.current) continue;
      if (!header.expanded && pos.projectHeadKey === header.rowKey && entered.length < 10) {
        node.style.setProperty("--entry", String(entered.length));
        node.dataset.directoryEnter = "";
        entered.push(node);
      } else if (pos.projectHeadKey !== header.rowKey && typeof node.animate === "function") {
        const old = before.indices.get(pos.rowKey);
        if (old === undefined) continue;
        const delta = before.positions[old]!.start - top - (pos.start - offset.current);
        if (delta) moving.push(node.animate([
          { translate: `0 ${Math.sign(delta) * Math.min(Math.abs(delta), height)}px` }, { translate: "0 0" },
        ], { duration: MOTION_MS.slower, easing: MOTION_EASE.nav }));
      }
    }
    if (!entered.length && !moving.length) return;
    const clear = () => {
      for (const node of entered) { delete node.dataset.directoryEnter; node.style.removeProperty("--entry"); }
      for (const animation of moving) animation.cancel();
      endBatch.current = undefined;
    };
    const timer = window.setTimeout(clear, MOTION_MS.slower + MOTION_SLACK_MS);
    endBatch.current = () => { window.clearTimeout(timer); clear(); };
  }, [list, layout, virtual]);

  useLayoutEffect(() => () => {
    endBatch.current?.();
    window.clearTimeout(scrollingTimer.current);
  }, []);
  const markScrolling = () => {
    scrolling.current = true;
    window.clearTimeout(scrollingTimer.current);
    // Also reset at a scroll boundary, where a wheel gesture emits no scroll event.
    scrollingTimer.current = window.setTimeout(() => { scrolling.current = false; }, MOTION_MS.base);
  };
  return { layout, visible, virtual, beginToggle, markScrolling, offset };
}
