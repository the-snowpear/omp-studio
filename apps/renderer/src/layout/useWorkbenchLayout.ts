import { useConversationDom } from "../conversationWorkspace/Context";
import { useCallback, useLayoutEffect, useRef, useState } from "react";
import { beforeConversationLayoutChange, afterConversationLayoutChange } from "../conversation/conversationReflow";
import { fitWorkbench, type LayoutPanel, type WorkbenchLayout, type WorkbenchPreferences } from "./workbenchLayout";

type Geometry = { width: number; height: number; composerHeight: number };
type RootMeasurement = { geometry?: Geometry; layout?: WorkbenchLayout };
const rootMeasurements = new WeakMap<HTMLElement, RootMeasurement>();
const observedSizes = new WeakMap<Element, { width: number; height: number }>();

type LayoutVisibility = Pick<WorkbenchLayout, "sidebarShown" | "sideShown" | "bottomVisible" | "bottomOpen" | "overlay" | "railMode">;
function visibilityOf(layout: WorkbenchLayout): LayoutVisibility {
  return { sidebarShown: layout.sidebarShown, sideShown: layout.sideShown, bottomVisible: layout.bottomVisible, bottomOpen: layout.bottomOpen, overlay: layout.overlay, railMode: layout.railMode };
}
function sameVisibility(a: LayoutVisibility, b: LayoutVisibility): boolean {
  return a.sidebarShown === b.sidebarShown && a.sideShown === b.sideShown && a.bottomVisible === b.bottomVisible && a.bottomOpen === b.bottomOpen && a.overlay === b.overlay && a.railMode === b.railMode;
}
function initialGeometry(window: Window): Geometry {
  return { width: window.innerWidth, height: window.innerHeight - 80, composerHeight: 160 };
}

export function useWorkbenchLayout(prefs: WorkbenchPreferences, active: boolean) {
  const { document, window } = useConversationDom();
  const [root, rootRef] = useState<HTMLDivElement | null>(null);
  const [priority, setPriority] = useState<LayoutPanel | null>(null);
  const [visibility, setVisibility] = useState<LayoutVisibility>(() => visibilityOf(fitWorkbench(prefs, initialGeometry(window))));
  const priorityRef = useRef(priority);
  priorityRef.current = priority;
  const wasActive = useRef(active);
  useLayoutEffect(() => {
    if (wasActive.current !== active) {
      wasActive.current = active;
      priorityRef.current = null;
      setPriority(null);
    }
  }, [active]);
  /* `priorityRef` is written synchronously here: one gesture can reach the same
     panel twice (topbar button + the dock region event it dispatches), and a
     second "show this panel" must not re-run the conversation reflow for a
     layout that is already in place. */
  const focusPanel = useCallback((panel: LayoutPanel | null) => {
    if (priorityRef.current === panel) return;
    priorityRef.current = panel;
    beforeConversationLayoutChange();
    setPriority(panel);
  }, []);
  /* Closing a panel only drops the priority that panel itself holds. Clearing it
     unconditionally would also release whichever drawer a narrow window is
     currently showing — closing the bottom bar must not hide the side panel. */
  const releaseFocus = useCallback((panel: LayoutPanel | null) => {
    if (panel === null || priorityRef.current !== panel) return;
    priorityRef.current = null;
    beforeConversationLayoutChange();
    setPriority(null);
  }, []);
  const dismissOverlay = useCallback(() => focusPanel(null), [focusPanel]);
  /* A priority is the gesture that just asked for a panel ("show this even if it
     has to float"). A window resize is a new layout negotiation, not that gesture:
     keeping it would turn a docked panel into a focus-trapping drawer whenever the
     window crosses the overlay threshold. */
  useLayoutEffect(() => {
    const dropPriority = () => {
      if (priorityRef.current === null) return;
      priorityRef.current = null;
      beforeConversationLayoutChange();
      setPriority(null);
    };
    window.addEventListener("resize", dropPriority);
    return () => window.removeEventListener("resize", dropPriority);
  }, []);

  useLayoutEffect(() => {
    if (!root || !active) return;
    const cache = rootMeasurements.get(root) ?? {};
    rootMeasurements.set(root, cache);
    let frame = 0;
    const apply = (geometry: Geometry) => {
      const previous = cache.layout;
      const layout = fitWorkbench(prefs, geometry, priorityRef.current, previous);
      const visibilityChanged = !previous || !sameVisibility(layout, previous);
      const properties = [
        ["--sidebar-w", "sidebarWidth", "#sbResizer"], ["--panel-w", "panelWidth", "#spResizer"],
        ["--bottom-panel-h", "bottomHeight", "#bpResizer"], ["--dock-rail-w", "railWidth", null],
      ] as const;
      const changes = properties.filter(([name, field]) => {
        const current = root.style.getPropertyValue(name);
        // A drag owns its inline width until pointerup commits the preference.
        return (!current || previous?.[field] !== layout[field]) && current !== `${layout[field]}px`;
      });
      if (changes.length || visibilityChanged) beforeConversationLayoutChange();
      for (const [name, field] of changes) root.style.setProperty(name, `${layout[field]}px`);
      for (const [, field, selector] of properties) {
        const resizer = selector && root.querySelector(selector);
        const value = String(Math.round(layout[field]));
        if (resizer && !root.ownerDocument.body.classList.contains("is-resizing") && resizer.getAttribute("aria-valuenow") !== value) resizer.setAttribute("aria-valuenow", value);
      }
      cache.layout = layout;
      const next = visibilityOf(layout);
      setVisibility(current => sameVisibility(current, next) ? current : next);
      if (changes.length || visibilityChanged) afterConversationLayoutChange();
    };
    const measure = (force = false) => {
      frame = 0;
      const workbench = root.querySelector<HTMLElement>("#workbench");
      const composer = root.querySelector<HTMLElement>(".composer-region");
      const rect = root.getBoundingClientRect();
      const width = (!force && observedSizes.get(root)?.width) || rect.width;
      if (!width) return;
      // A drag can restore the original host before its ResizeObserver fires.
      // The following visit to the same narrow preview must still be a change.
      if (force) observedSizes.set(root, { width, height: rect.height });
      const geometry = {
        width, height: Math.max(0, rect.bottom - (workbench?.getBoundingClientRect().top ?? rect.top + 44)),
        composerHeight: composer ? ((!force && observedSizes.get(composer)?.height) || composer.offsetHeight) : 160,
      };
      cache.geometry = geometry;
      apply(geometry);
    };
    // A changed draft or attachment often resizes only the composer.
    // The observer already measured it. Reuse the last workbench bounds
    // unless a resize, slot change or drag also invalidated them.
    let pendingHeight: number | undefined;
    const schedule = (composerHeight?: number) => {
      if (!frame || pendingHeight !== undefined) pendingHeight = composerHeight;
      if (frame) return;
      frame = window.requestAnimationFrame(() => {
        frame = 0;
        if (pendingHeight !== undefined && cache.geometry) {
          cache.geometry = { ...cache.geometry, composerHeight: pendingHeight };
          apply(cache.geometry);
        } else measure();
      });
    };
    const resized = () => schedule();
    const Observer = root.ownerDocument.defaultView?.ResizeObserver ?? globalThis.ResizeObserver;
    const observer = Observer && new Observer(entries => {
      for (const entry of entries) {
        const box = entry.borderBoxSize?.[0];
        const width = box?.inlineSize ?? entry.contentRect.width;
        const height = box?.blockSize ?? entry.contentRect.height;
        const previous = observedSizes.get(entry.target);
        if (previous?.width === width && previous.height === height) continue;
        observedSizes.set(entry.target, { width, height });
        schedule(entry.target.classList.contains("composer-region") && previous?.width === width ? height : undefined);
      }
    });
    if (cache.geometry) apply(cache.geometry);
    else {
      const initial = visibilityOf(fitWorkbench(prefs, initialGeometry(window), priorityRef.current));
      setVisibility(current => sameVisibility(current, initial) ? current : initial);
      schedule();
    }
    observer?.observe(root, { box: "border-box" });
    let regions: Element[] = [];
    // The canvas or composer can appear after the shell (bootstrap/empty MDI).
    // Watch only their parent slots; transcript row mutations stay outside it.
    const structure = new MutationObserver(() => observeRegions());
    function observeRegions() {
      const next = [...root!.querySelectorAll("#workbench, .composer-region, .topbar")];
      if (next.length === regions.length && next.every((node, index) => node === regions[index])) return;
      for (const node of regions) if (!next.includes(node)) observer?.unobserve(node);
      for (const node of next) if (!regions.includes(node)) observer?.observe(node, { box: "border-box" });
      if (regions.length) schedule();
      regions = next;
      structure.disconnect();
      structure.observe(root!.querySelector(".main-col") ?? root!, { childList: true });
      const wrap = root!.querySelector(".convo-wrap");
      if (wrap) structure.observe(wrap, { childList: true });
    }
    structure.observe(root.querySelector(".main-col") ?? root, { childList: true });
    observeRegions();
    if (!observer) window.addEventListener("resize", resized);
    return () => {
      if (frame) window.cancelAnimationFrame(frame);
      observer?.disconnect();
      structure.disconnect();
      if (!observer) window.removeEventListener("resize", resized);
    };
  }, [root, active, prefs.collapsed, prefs.sidebarWidth, prefs.sideOpen, prefs.panelWidth, prefs.bottomVisible, prefs.bottomOpen, prefs.bottomHeight, prefs.railMode, prefs.railWidth, priority]);
  const previousVisibility = useRef(visibility);
  useLayoutEffect(() => {
    const previous = previousVisibility.current;
    previousVisibility.current = visibility;
    if (!root || !active) return;
    const focused = document.activeElement;
    if (!focused) return;
    // Dock panel contents live in a separate host layer. Tab strips stay visible when folded.
    const hostRegion = focused.closest<HTMLElement>(".dock-panel-content")?.dataset.dockRegion;
    const folded = previous.bottomOpen && !visibility.bottomOpen;
    for (const [closed, id, region] of [
      [previous.sidebarShown && !visibility.sidebarShown, "sidebar", "left"],
      [previous.sideShown && !visibility.sideShown, "sidePanel", "right"],
      [previous.bottomVisible && (!visibility.bottomVisible || folded), "bottomPanel", "bottom"],
    ] as const) {
      if (!closed) continue;
      const panel = root.querySelector(`#${id}`);
      if (!panel) continue;
      const inPanel = panel.contains(focused) && (region !== "bottom" || !visibility.bottomVisible ||
        focused.closest(".dock-group-body, .dock-launcher-body"));
      if (inPanel || hostRegion === region) {
        document.querySelector<HTMLElement>(`[aria-controls="${id}"]`)?.focus({ preventScroll: true });
        break;
      }
    }
  }, [root, active, visibility]);
  useLayoutEffect(() => {
    const panel = visibility.overlay;
    if (!root || !active || !panel) return;
    const drawerSelector = panel === "sidebar" ? "#sidebar" : panel === "side" ? "#sidePanel" : "#bottomPanel";
    const drawer = root.querySelector<HTMLElement>(drawerSelector);
    if (!drawer) return;
    const previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const hostNodes = () => [...drawer.querySelectorAll<HTMLElement>('[data-dock-slot]')].flatMap(slot => [...document.querySelectorAll<HTMLElement>(`[data-panel="${slot.dataset.dockSlot}"] button:not(:disabled), [data-panel="${slot.dataset.dockSlot}"] input:not(:disabled), [data-panel="${slot.dataset.dockSlot}"] textarea:not(:disabled), [data-panel="${slot.dataset.dockSlot}"] [tabindex="0"]`)]);
    const nodes = () => [...drawer.querySelectorAll<HTMLElement>('button:not(:disabled), input:not(:disabled), textarea:not(:disabled), [contenteditable="true"], [tabindex="0"]'), ...hostNodes()]
      .filter(node => !node.closest("[inert], [hidden]") && node.getClientRects().length > 0);
    if (!drawer.contains(document.activeElement)) nodes()[0]?.focus({ preventScroll: true });
    const backdrop = root.querySelector<HTMLElement>(".layout-overlay-backdrop");
    const restoreInert = () => {
      const visit = (parent: HTMLElement) => {
        for (const child of [...parent.children]) {
          if (!(child instanceof HTMLElement) || child === drawer || child === backdrop) continue;
          if (child.contains(drawer)) visit(child);
          else if (child.id === "sidebar") child.inert = child.classList.contains("collapsed");
          else if (child.id === "bottomPanel") child.inert = child.classList.contains("closed");
          else child.inert = false;
        }
      };
      visit(root);
    };
    const inertSiblings = (parent: HTMLElement) => {
      for (const child of [...parent.children]) {
        if (!(child instanceof HTMLElement) || child === drawer || child === backdrop) continue;
        if (child.contains(drawer)) inertSiblings(child);
        else child.inert = true;
      }
    };
    inertSiblings(root);
    const key = (event: KeyboardEvent) => {
      if (event.defaultPrevented || (event.key === "Escape" && document.body.classList.contains("dock-dragging")) || document.querySelector('[aria-modal="true"]') || document.querySelector('.menu:not([hidden]), .title-menu-popover')) return;
      if (event.key === "Escape") { event.preventDefault(); event.stopImmediatePropagation(); dismissOverlay(); }
      if (event.key !== "Tab") return;
      const available = nodes();
      const first = available[0]; const last = available[available.length - 1];
      if (!first || !last) return;
      if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus(); }
      else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
    };
    window.addEventListener("keydown", key, true);
    return () => {
      restoreInert();
      window.removeEventListener("keydown", key, true);
      if (previousFocus?.isConnected && !previousFocus.closest("[inert]")) previousFocus.focus({ preventScroll: true });
    };
  }, [root, active, visibility.overlay, dismissOverlay]);
  return { ...visibility, rootRef, focusPanel, releaseFocus, dismissOverlay };
}
