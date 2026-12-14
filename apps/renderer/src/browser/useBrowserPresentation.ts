import { useLayoutEffect, useRef, type RefObject } from "react";
import type { ManagedBrowserApi, ManagedBrowserPresentation } from "@omp-studio/studio-protocol";
import { surfaceWindow } from "../dock/SurfaceContext";

type Rectangle = ManagedBrowserPresentation["bounds"];
function intersect(first: Rectangle, second: Rectangle): Rectangle {
  const x = Math.max(first.x, second.x), y = Math.max(first.y, second.y);
  return { x, y, width: Math.max(0, Math.min(first.x + first.width, second.x + second.width) - x), height: Math.max(0, Math.min(first.y + first.height, second.y + second.height) - y) };
}
const GEOMETRY = ".dock-panel-content, .dock-host-layer, .adaptive-workbench, .dock-drag-preview, [data-dock-slot], [data-dock-region], [data-dock-group], [data-dock-float]";
const OVERLAY = "[role='menu'], .menu, .app-select-popup, dialog[open], [data-dock-modal], .modal-backdrop";

export function useBrowserPresentation(options: { api?: ManagedBrowserApi | undefined; document: Document; viewport: RefObject<HTMLDivElement | null>; sessionId: string; surfaceId: string; pageId: string | null; readyDocument?: string | null; visible: boolean; onError(message: string): void }) {
  const current = useRef(options); current.current = options;
  const queue = useRef<Promise<void>>(Promise.resolve());
  const refreshDocument = useRef<() => void>(() => {});
  useLayoutEffect(() => {
    const api = options.api, element = options.viewport.current, document = options.document;
    // A hidden pane parks its page (the previous run's cleanup) and watches nothing.
    if (!api || !element || !options.visible) return;
    const view = surfaceWindow(document);
    let disposed = false, frame = 0, signature = "", revision = 0;
    let last: ManagedBrowserPresentation | undefined;
    let dragging = false;
    const still = document.createElement("img");
    still.className = "mb-drag-snapshot";
    still.alt = "";
    still.hidden = true;
    let snapshotRequest = 0, warmed = false;
    let readyDocument = options.readyDocument;
    const loadStill = () => {
      const pageId = options.pageId, request = ++snapshotRequest;
      if (!pageId || !api.snapshot || readyDocument === null) return;
      void api.snapshot({ sessionId: options.sessionId, pageId }).then(url => {
        if (disposed || request !== snapshotRequest || !url) return;
        still.src = url;
        if (dragging) still.hidden = false;
      }).catch(() => { /* Keep the last good frame during navigation. */ });
    };
    // Navigation can finish after the first presentation. Never show a still
    // from the previous document while a new page is loading in the same tab.
    refreshDocument.current = () => {
      if (readyDocument === current.current.readyDocument) return;
      readyDocument = current.current.readyDocument;
      snapshotRequest++;
      still.hidden = true;
      still.removeAttribute("src");
      if (warmed || dragging) loadStill();
    };
    let ancestors: Element[] = [];
    const send = (payload: ManagedBrowserPresentation) => {
      const generation = ++revision;
      queue.current = queue.current.then(async () => {
        if (payload.visible && (disposed || generation !== revision)) return;
        await api.present(payload);
        if (!payload.visible || disposed || generation !== revision) return;
        if (!warmed) { warmed = true; loadStill(); }
        if (still.isConnected) view.requestAnimationFrame(() => {
          if (!dragging && generation === revision) still.remove();
        });
      }).catch(error => { if (!disposed) current.current.onError(error instanceof Error ? error.message : String(error)); });
    };
    const schedule = () => { if (!dragging && !disposed && !frame) frame = view.requestAnimationFrame(measure); };
    const resize = new view.ResizeObserver(schedule);
    const ancestorObserver = new view.MutationObserver(schedule);
    const overlayObserver = new view.MutationObserver(records => {
      if (records.some(record => {
        if (record.type === "attributes") {
          const target = record.target as Element;
          return target.matches?.(`${GEOMETRY}, ${OVERLAY}`) ?? false;
        }
        return [...record.addedNodes, ...record.removedNodes].some(node => node instanceof view.Element && (node.contains(element) || node.matches(`${GEOMETRY}, ${OVERLAY}`) || (node.childElementCount > 0 && node.querySelector(OVERLAY) !== null)));
      })) schedule();
    });
    const onScroll = (event: Event) => {
      const target = event.target;
      if (target === document || (target instanceof view.Node && target.contains(element))) schedule();
    };
    const interaction = () => {
      const active = document.body.dataset.windowInteracting === "drag";
      if (active === dragging) return;
      dragging = active;
      signature = "";
      if (!active) { schedule(); return; }
      view.cancelAnimationFrame(frame);
      frame = 0;
      still.hidden = !still.src;
      element.append(still);
      loadStill();
      if (last?.visible) {
        last = { ...last, visible: false };
        send(last);
      }
    };
    const gestures = new view.MutationObserver(interaction);
    gestures.observe(document.body, { attributes: true, attributeFilter: ["data-window-interacting"] });
    interaction();
    function measure() {
      frame = 0;
      if (disposed || dragging) return;
      const chain: Element[] = [];
      for (let parent: Element | null = element!; parent; parent = parent.parentElement) chain.push(parent);
      if (chain.length !== ancestors.length || chain.some((parent, index) => parent !== ancestors[index])) {
        ancestors = chain;
        resize.disconnect();
        ancestorObserver.disconnect();
        for (const parent of ancestors) {
          resize.observe(parent);
          ancestorObserver.observe(parent, { attributes: true, attributeFilter: ["class", "style", "hidden", "inert"] });
        }
      }
      const bounds = element!.getBoundingClientRect();
      let clip = intersect(bounds, { x: 0, y: 0, width: view.innerWidth, height: view.innerHeight });
      let visible = current.current.visible && element!.isConnected && !document.hidden;
      for (const parent of ancestors) {
        const css = view.getComputedStyle(parent), rect = parent.getBoundingClientRect();
        if (css.display === "none" || css.visibility === "hidden" || css.opacity === "0" || parent.hasAttribute("hidden") || parent.hasAttribute("inert") || parent.closest(".dock-drag-preview")) visible = false;
        const horizontal = /auto|scroll|hidden|clip/u.test(css.overflowX), vertical = /auto|scroll|hidden|clip/u.test(css.overflowY);
        if (horizontal || vertical) clip = intersect(clip, { x: horizontal ? rect.x : clip.x, y: vertical ? rect.y : clip.y, width: horizontal ? rect.width : clip.width, height: vertical ? rect.height : clip.height });
        const inset = /^inset\(([^)]*)\)/u.exec(css.clipPath);
        if (inset) {
          const values = inset[1]!.split(/\s+round\s+/u)[0]!.trim().split(/\s+/u);
          const length = (value: string, extent: number) => Number.parseFloat(value) * (value.endsWith("%") ? extent / 100 : 1);
          const top = length(values[0]!, rect.height), right = length(values[1] ?? values[0]!, rect.width), bottom = length(values[2] ?? values[0]!, rect.height), left = length(values[3] ?? values[1] ?? values[0]!, rect.width);
          if ([top, right, bottom, left].every(Number.isFinite)) clip = intersect(clip, { x: rect.x + left, y: rect.y + top, width: Math.max(0, rect.width - left - right), height: Math.max(0, rect.height - top - bottom) });
        }
      }
      if ([...document.querySelectorAll(OVERLAY)].some(overlay => { if (overlay.contains(element!)) return false; const css = view.getComputedStyle(overlay), overlap = intersect(clip, overlay.getBoundingClientRect()); return css.display !== "none" && css.visibility !== "hidden" && overlap.width > 0 && overlap.height > 0; })) visible = false;
      const key = new URL(document.URL).searchParams.get("dockHost");
      const payload: ManagedBrowserPresentation = { sessionId: options.sessionId, surfaceId: options.surfaceId, pageId: options.pageId, visible: visible && clip.width > 0 && clip.height > 0, bounds: { x: bounds.x, y: bounds.y, width: bounds.width, height: bounds.height }, clip, ...(key ? { windowKey: key } : {}) };
      const next = JSON.stringify(payload);
      if (signature !== next) { signature = next; last = payload; send(payload); }
      if (ancestors.some(parent => parent.getAnimations?.().some(animation => animation.playState === "running"))) schedule();
    }
    overlayObserver.observe(document.documentElement, { subtree: true, childList: true, attributes: true, attributeFilter: ["open", "data-dock-modal"] });
    document.addEventListener("scroll", onScroll, true); document.addEventListener("visibilitychange", schedule); view.addEventListener("resize", schedule);
    measure();
    return () => {
      disposed = true;
      refreshDocument.current = () => {};
      gestures.disconnect(); still.remove();
      resize.disconnect(); ancestorObserver.disconnect(); overlayObserver.disconnect();
      view.cancelAnimationFrame(frame);
      document.removeEventListener("scroll", onScroll, true);
      document.removeEventListener("visibilitychange", schedule);
      view.removeEventListener("resize", schedule);
      if (last?.visible) send({ ...last, visible: false });
    };
  }, [options.api, options.document, options.sessionId, options.surfaceId, options.viewport, options.visible, options.pageId]);
  useLayoutEffect(() => refreshDocument.current(), [options.readyDocument]);
}
