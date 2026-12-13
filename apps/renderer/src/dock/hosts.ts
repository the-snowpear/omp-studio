import { planScroll, readChain, scrollChain } from "./scrollChain";
import type { PanelId, PanelVisibility } from "./types";
import { isFocusWindowPanel, panelBaseId } from "./types";

type PendingScrollEntry = { ref: WeakRef<Element>; top: number; left: number };
type Host = { element: HTMLDivElement; surface: Document; surfaceSnapshot: () => Document; visibility: PanelVisibility; toolbar: HTMLElement | null; listeners: Set<() => void>; subscribe: (listener: () => void) => () => void; snapshot: () => PanelVisibility; toolbarSnapshot: () => HTMLElement | null; signature: string; pendingScroll?: PendingScrollEntry[] };
type MoveTarget = HTMLElement & { moveBefore?: (node: Node, before: Node | null) => void };
const EMPTY: PanelVisibility = { visible: false, width: 0, height: 0 };
const BODY = "dock-panel-content";
const BODY_SELECTOR = ".dock-panel-content";
let nextContentId = 0;
const NON_SCROLLABLE_TAGS = new Set(["SPAN", "CODE", "A", "I", "B", "EM", "STRONG", "SMALL", "MARK", "TIME", "KBD", "ABBR", "BR", "HR", "IMG", "SVG", "PATH", "CIRCLE", "RECT", "LINE", "POLYLINE", "POLYGON", "G", "DEFS", "USE"]);

function capturePanelScroll(root: Element): PendingScrollEntry[] {
  const saved: PendingScrollEntry[] = [];
  const stack: Element[] = [root];
  while (stack.length > 0) {
    const current = stack.pop()!;
    const top = current.scrollTop;
    const left = current.scrollLeft;
    if (top !== 0 || left !== 0) saved.push({ ref: new WeakRef(current), top, left });
    const children = current.children;
    for (let i = children.length - 1; i >= 0; i--) {
      const child = children[i]!;
      if (!NON_SCROLLABLE_TAGS.has(child.tagName)) stack.push(child);
    }
  }
  return saved;
}
function moveHost(parent: HTMLElement, element: HTMLElement) {
  if (parent === element.parentElement) return;
  const movable = parent as MoveTarget;
  if (parent.isConnected && element.isConnected && element.ownerDocument === parent.ownerDocument && movable.moveBefore) {
    movable.moveBefore(element, null);
  } else parent.append(element);
}

function createParking(layer: HTMLElement) {
  const doc = layer.ownerDocument;
  const handoff = doc.createElement("div"), parking = doc.createElement("div");
  handoff.className = "dock-handoff-layer";
  parking.className = "dock-parking-layer";
  parking.hidden = parking.inert = true;
  layer.append(handoff, parking);
  return { handoff, parking };
}

/** Intersect a rail frame's bottom corners with the scrolling viewport. */
function railClip(width: number, height: number, left: number, top: number, right: number, bottom: number, radius: number, overlap: number) {
  const start = height - overlap;
  const first = Math.max(top, start);
  const angle = (y: number) => Math.asin(Math.max(0, Math.min(1, (y - start) / radius)));
  const begin = angle(first), end = angle(bottom);
  const points = Array.from({ length: 13 }, (_, i) => {
    const theta = begin + (end - begin) * i / 12;
    const y = start + radius * Math.sin(theta);
    const edge = radius * (1 - Math.cos(theta));
    return { y, left: Math.max(left, edge), right: Math.min(right, width - edge) };
  });
  const pixel = (n: number) => `${Math.round(n * 100) / 100}px`;
  const pair = (x: number, y: number) => `${pixel(x)} ${pixel(y)}`;
  const leftTop = points[0]!.left, rightTop = points[0]!.right;
  return `polygon(${[
    pair(leftTop, top), pair(rightTop, top),
    ...points.map(p => pair(p.right, p.y)),
    ...points.reverse().map(p => pair(p.left, p.y)),
  ].join(", ")})`;
}

/** One read/write batch owns the geometry of panel hosts outside their slots. */
export class PanelHosts {
  private hosts = new Map<PanelId, Host>();
  private slots = new Map<PanelId, HTMLElement>();
  private previewSlots = new Map<PanelId, HTMLElement>();
  private autoHeightOwners = new Map<PanelId, Set<symbol>>();
  private previewAutoHeight = new Map<PanelId, boolean>();
  private detachListeners = new Set<() => void>();
  private layer: HTMLElement | null = null;
  private localLayer: HTMLElement | null = null;
  attachLocalLayer(layer: HTMLElement): () => void {
    this.localLayer = layer;
    for (const id of this.hosts.keys()) this.placeHost(id);
    this.schedule();
    return () => { this.localLayer = null; };
  }
  private observer: ResizeObserver | undefined;
  private externalGeometry?: MutationObserver;
  private observeExternalSlots() {
    this.externalGeometry?.disconnect();
    for (const slot of this.slots.values()) {
      if ((slot as MoveTarget).moveBefore) continue;
      const observer = this.externalGeometry ??= new MutationObserver(this.schedule);
      for (let node: HTMLElement | null = slot; node && node !== slot.ownerDocument.body; node = node.parentElement) {
        observer.observe(node, { childList: true, attributes: true, attributeFilter: ["hidden", "inert", "class", "style"] });
      }
    }
  }
  private parking = new Map<Document, ReturnType<typeof createParking>>();
  private pending = new Map<PanelId, symbol>();
  private frame = 0;
  private windows = new Map<Document, { layer: HTMLElement; dispose: () => void }>();
  get(id: PanelId): Host {
    let host = this.hosts.get(id);
    if (!host) {
      const element = document.createElement("div");
      element.className = BODY;
      element.dataset.panel = id;
      element.dataset.dockBase = panelBaseId(id);
      if (isFocusWindowPanel(id)) element.id = `dock-${id}-content-${++nextContentId}`;
      element.inert = true;
      element.hidden = true;
      host = { element, surface: document, surfaceSnapshot: () => host!.surface, visibility: EMPTY, toolbar: null, listeners: new Set(), subscribe: listener => { host!.listeners.add(listener); return () => { host!.listeners.delete(listener); }; }, snapshot: () => host!.visibility, toolbarSnapshot: () => host!.toolbar, signature: "0|" };
      this.hosts.set(id, host);
      this.layer?.append(element);
    }
    return host;
  }
  /** Dynamic Agent views release their portal host when closed or leaving scope. */
  release(id: PanelId, element: HTMLElement): void {
    const host = this.hosts.get(id);
    if (!host || host.element !== element) return;
    const slot = this.slots.get(id);
    if (slot) this.observer?.unobserve(slot);
    this.slots.delete(id);
    this.observeExternalSlots();
    this.previewSlots.delete(id);
    this.autoHeightOwners.delete(id);
    this.previewAutoHeight.delete(id);
    delete host.pendingScroll;
    host.element.remove();
    this.hosts.delete(id);
    this.pending.delete(id);
  }
  attach(layer: HTMLElement) {
    this.layer = layer;
    const layers = createParking(layer);
    this.parking.set(layer.ownerDocument, layers);
    for (const id of this.hosts.keys()) this.placeHost(id);
    this.observer = typeof ResizeObserver === "undefined" ? undefined : new ResizeObserver(this.schedule);
    this.observer?.observe(document.documentElement);
    for (const slot of this.slots.values()) this.observer?.observe(slot);
    layer.addEventListener("wheel", this.wheel, { passive: false });
    document.addEventListener("scroll", this.scrolled, true);
    window.addEventListener("resize", this.schedule);
    this.schedule();
    return () => {
      for (const listener of this.detachListeners) listener();
      const previews = [...this.previewSlots.keys()];
      this.previewSlots.clear(); this.previewAutoHeight.clear();
      for (const id of previews) this.syncAutoHeight(id);
      layer.removeEventListener("wheel", this.wheel);
      this.observer?.disconnect();
      this.externalGeometry?.disconnect();
      this.observer = undefined;
      this.pending.clear();
      this.parking.delete(layer.ownerDocument);
      layers.handoff.remove(); layers.parking.remove();
      document.removeEventListener("scroll", this.scrolled, true);
      window.removeEventListener("resize", this.schedule);
      cancelAnimationFrame(this.frame); this.frame = 0; this.layer = null;
    };
  }
  slot(id: PanelId, node: HTMLElement) {
    this.get(id);
    this.slots.set(id, node); this.observeExternalSlots(); this.placeHost(id); this.observer?.observe(node); this.schedule();
    return () => {
      if (this.slots.get(id) === node) {
        this.slots.delete(id);
        this.observeExternalSlots();
        if (!this.previewSlots.has(id)) this.handoff(id);
      }
      this.observer?.unobserve(node); this.schedule();
    };
  }
  /** The actual body painted over this particular slot, not another document's copy of the panel. */
  contentForSlot(slot: HTMLElement): HTMLElement | undefined {
    const id = slot.dataset.dockSlot as PanelId;
    return this.slots.get(id) === slot && !this.previewSlots.has(id) ? this.hosts.get(id)?.element : undefined;
  }
  private rememberScroll(id: PanelId): void {
    const host = this.hosts.get(id);
    if (!host || host.element.hidden || host.pendingScroll) return;
    host.pendingScroll = capturePanelScroll(host.element);
  }
  /** Bridge the gap between layout-effect cleanup and the next slot's claim. */
  private handoff(id: PanelId, defer: (park: () => void) => void = queueMicrotask) {
    const host = this.hosts.get(id);
    if (!host) return;
    const { element, surface } = host;
    const layers = this.parking.get(surface);
    this.rememberScroll(id);
    if (!layers || !element.hasAttribute("data-dock-embedded")) { this.placeHost(id); return; }
    const token = Symbol();
    this.pending.set(id, token);
    const { width, height } = element.getBoundingClientRect();
    element.style.width = (width || host.visibility.width) + "px";
    element.style.height = (height || host.visibility.height) + "px";
    moveHost(layers.handoff, element);
    defer(() => {
      if (this.pending.get(id) !== token) return;
      this.pending.delete(id);
      this.placeHost(id);
      this.schedule();
    });
  }

  private placeHost(id: PanelId): void {
    const host = this.hosts.get(id);
    if (!host) return;
    const slot = this.previewSlots.get(id) ?? this.slots.get(id);
    const doc = slot?.ownerDocument ?? (this.windows.has(host.surface) ? host.surface : document);
    const embedded = !!slot && (!!(slot as MoveTarget).moveBefore || slot.classList.contains("dock-carrier-body"));
    const local = slot?.closest("[data-conversation-document]") && this.localLayer?.ownerDocument === doc ? this.localLayer : null;
    const layer = local ?? (doc === document ? this.layer : this.windows.get(doc)?.layer);
    const parent = embedded ? slot : !slot && (doc.documentElement as MoveTarget).moveBefore ? this.parking.get(doc)?.parking : layer;
    if (!parent) return;
    this.pending.delete(id);
    const { element } = host;
    if (element.parentElement !== parent || element.hasAttribute("data-dock-embedded") !== embedded) {
      this.rememberScroll(id);
      moveHost(parent, element);
      element.toggleAttribute("data-dock-embedded", embedded);
      element.removeAttribute("style");
      host.signature = "";
      if (embedded && !element.hidden && host.pendingScroll) this.restoreScroll(host);
    }
    if (host.surface !== doc) {
      host.surface = doc;
      for (const listener of host.listeners) listener();
    }
  }
  /** Hosts stay the same DOM/React nodes when their owning document changes. */
  attachWindow(doc: Document): () => void {
    const view = doc.defaultView!;
    const layer = doc.createElement("div"); layer.className = "dock-host-layer"; if (this.layer?.dataset.conversationOwner) layer.dataset.conversationOwner = this.layer.dataset.conversationOwner; doc.body.append(layer);
    const resize = new ResizeObserver(this.schedule); resize.observe(doc.documentElement);
    this.parking.set(doc, createParking(layer));
    layer.addEventListener("wheel", this.wheel, { passive: false });
    doc.addEventListener("scroll", this.scrolled, true); doc.addEventListener("visibilitychange", this.schedule); view.addEventListener("resize", this.schedule);
    const dispose = () => {
      this.windows.delete(doc);
      this.parking.delete(doc);
      for (const [id, slot] of this.slots) if (slot.ownerDocument === doc) {
        this.observer?.unobserve(slot);
        this.slots.delete(id);
      }
      this.observeExternalSlots();
      for (const [id, host] of this.hosts) if (host.surface === doc) this.placeHost(id);
      resize.disconnect(); layer.removeEventListener("wheel", this.wheel);
      doc.removeEventListener("scroll", this.scrolled, true); doc.removeEventListener("visibilitychange", this.schedule); view.removeEventListener("resize", this.schedule);
      layer.remove(); this.schedule();
    };
    this.windows.set(doc, { layer, dispose });
    return dispose;
  }
  toolbar(id: PanelId, node: HTMLElement) {
    const host = this.get(id);
    host.toolbar = node;
    for (const listener of host.listeners) listener();
    return () => {
      if (host.toolbar !== node) return;
      host.toolbar = null;
      for (const listener of host.listeners) listener();
    };
  }
  private syncAutoHeight(id: PanelId) {
    const element = this.hosts.get(id)?.element;
    if (!element) return;
    const automatic = this.previewAutoHeight.get(id) ?? !!this.autoHeightOwners.get(id)?.size;
    if (automatic !== element.hasAttribute("data-dock-auto-height")) {
      if (automatic) element.dataset.dockAutoHeight = "true"; else delete element.dataset.dockAutoHeight;
    }
  }
  autoHeight(id: PanelId) {
    this.get(id);
    const owners = this.autoHeightOwners.get(id) ?? new Set<symbol>();
    const owner = Symbol();
    owners.add(owner); this.autoHeightOwners.set(id, owners); this.syncAutoHeight(id);
    return () => {
      owners.delete(owner);
      if (!owners.size && this.autoHeightOwners.get(id) === owners) this.autoHeightOwners.delete(id);
      this.syncAutoHeight(id);
    };
  }
  borrowToCarrier(id: PanelId, node: HTMLElement) {
    const release = this.previewSlot(id, node);
    this.flush();
    return () => { release(); if (this.slots.has(id)) this.flush(); };
  }
  previewSlot(id: PanelId, node: HTMLElement, autoHeight = false) {
    this.previewSlots.set(id, node); this.previewAutoHeight.set(id, autoHeight); this.syncAutoHeight(id);
    this.placeHost(id); this.observer?.observe(node); this.schedule();
    return () => {
      if (this.previewSlots.get(id) === node) {
        this.previewSlots.delete(id); this.previewAutoHeight.delete(id); this.syncAutoHeight(id);
        if (this.slots.has(id)) this.placeHost(id);
        // An inactive tab has no source slot. Its drop dispatch queues React's
        // commit after this release, so let it claim the body before the next paint.
        else this.handoff(id, requestAnimationFrame);
      }
      this.observer?.unobserve(node); this.schedule();
    };
  }
  onDetach(listener: () => void) {
    this.detachListeners.add(listener);
    return () => { this.detachListeners.delete(listener); };
  }
  /** Chromium can drop alternate wheel steps at a nested scrollport's edge. */
  attachEmbeddedScroll(list: HTMLElement): () => void {
    let remainder = 0;
    let previousHost: Element | null = null;
    const wheel = (event: WheelEvent) => {
      const target = event.target instanceof list.ownerDocument.defaultView!.Element ? event.target : null;
      const host = target?.closest<HTMLElement>('.dock-panel-content[data-dock-embedded]');
      if (!target || !host || !event.cancelable || event.shiftKey) { remainder = 0; previousHost = null; return; }
      if (host !== previousHost) { remainder = 0; previousHost = host; }
      const inside = scrollChain(target, host).filter(element => /auto|scroll|overlay/.test(getComputedStyle(element).overflowY));
      // An intentionally contained scrollport (such as an open menu) keeps its wheel.
      if (!inside.some(element => element !== host) || inside.some(element => /^(contain|none)$/.test(getComputedStyle(element).overscrollBehaviorY))) { remainder = 0; return; }
      const view = target.ownerDocument.defaultView!;
      const plan = planScroll(event, readChain(inside), readChain([list]), { width: view.innerWidth, height: view.innerHeight });
      if (!plan.handled) { remainder = 0; return; }
      event.preventDefault();
      const desired = plan.top + remainder;
      list.scrollTop = desired;
      // Scroll offsets can be rounded to pixels; retain trackpad fractions.
      remainder = desired - list.scrollTop;
    };
    list.addEventListener("wheel", wheel, { passive: false });
    return () => list.removeEventListener("wheel", wheel);
  }
  schedule = () => { if (!this.frame) this.frame = requestAnimationFrame(this.measure); };
  private hasSlotInside(container: Element): boolean {
    for (const slot of this.slots.values()) if (container.contains(slot)) return true;
    for (const slot of this.previewSlots.values()) if (container.contains(slot)) return true;
    return false;
  }
  private scrolled = (event: Event) => {
    const target = event.target;
    if (target instanceof Element) {
      if (target.closest(BODY_SELECTOR) || (target.matches('.dock-card-list') && (target as MoveTarget).moveBefore && !this.previewSlots.size)) return;
      if (target !== target.ownerDocument.documentElement && target !== target.ownerDocument.body && !this.hasSlotInside(target)) return;
    }
    this.schedule();
  };
  /** Measure inside the caller's frame instead of the next one. A slot can move
   *  without resizing (an animated rail width pushing the sidebar right does
   *  exactly that), and then a one-frame delay shows up as the panel body
   *  trailing its slot by a dozen pixels. */
  flush = () => {
    if (this.frame) { cancelAnimationFrame(this.frame); this.frame = 0; }
    this.measure();
  };
  private restoreScroll(host: Host) {
    for (const position of host.pendingScroll ?? []) {
      const node = position.ref.deref();
      if (node && host.element.contains(node)) {
        node.scrollTop = position.top;
        node.scrollLeft = position.left;
      }
    }
    delete host.pendingScroll;
  }
  private wheel = (event: WheelEvent) => {
    if (!this.layer || event.defaultPrevented || event.ctrlKey || event.metaKey) return;
    const target = (event.target as Node | null)?.nodeType === 1 ? event.target as Element : null;
    const host = target?.closest<HTMLElement>(BODY_SELECTOR);
    const id = host?.dataset.panel as PanelId | undefined;
    const slot = id === undefined ? undefined : this.previewSlots.get(id) ?? this.slots.get(id);
    if (!target || !host || !slot) return;
    const view = target.ownerDocument.defaultView!;
    const plan = planScroll(event, readChain(scrollChain(target, host)), readChain(scrollChain(slot.parentElement)), { width: view.innerWidth, height: view.innerHeight });
    const destination = plan.target;
    if (!plan.handled || !destination) return;
    event.preventDefault();
    destination.element.scrollTop = plan.top;
    if (plan.left !== destination.scrollLeft) destination.element.scrollLeft = plan.left;
  };
  private measure = () => {
    this.frame = 0;
    if (!this.hosts.size) return;
    // Read every rect and ancestor style first, then write once per host.
    const readings = [];
    const pixel = (value: number) => Math.round(value * 100) / 100;
    // Sibling slots share their clip ancestors. These caches live for one
    // measurement only, including explicit synchronous drag measurements.
    const styles = new Map<Element, CSSStyleDeclaration>();
    const boxes = new Map<Element, DOMRect>();
    const styleOf = (element: Element) => {
      let style = styles.get(element);
      if (!style) { style = element.ownerDocument.defaultView!.getComputedStyle(element); styles.set(element, style); }
      return style;
    };
    const boxOf = (element: Element) => {
      let box = boxes.get(element);
      if (!box) { box = element.getBoundingClientRect(); boxes.set(element, box); }
      return box;
    };
    for (const [id, host] of this.hosts) {
      if (this.pending.has(id)) continue;
      const slot = this.previewSlots.get(id) ?? this.slots.get(id);
      const preview = this.previewSlots.has(id);
      const doc = slot?.ownerDocument ?? host.surface;
      const embedded = host.element.hasAttribute("data-dock-embedded");
      const rect = slot?.isConnected && !slot.closest('[inert], [hidden]') && (doc === document || !doc.hidden) ? boxOf(slot) : undefined;
      let visible = !!rect && rect.width > 0 && rect.height > 0;
      let left = rect?.left ?? 0, right = rect?.right ?? 0, top = rect?.top ?? 0, bottom = rect?.bottom ?? 0;
      if (slot && embedded) {
        const floating = slot.closest<HTMLElement>("[data-dock-float]");
        const container = slot.closest<HTMLElement>("[data-dock-cards], [data-dock-region]");
        const region = floating || preview ? "float" : container?.dataset.dockCards ?? container?.dataset.dockRegion ?? "";
        visible = visible && styleOf(slot).visibility !== "hidden";
        readings.push({ host, visible, width: rect?.width ?? 0, height: rect?.height ?? 0, shown: visible,
          style: "", preview, region, maximized: !!floating?.classList.contains("is-maximized"),
          workbenchSurface: !preview && (!floating || floating.hasAttribute("data-workbench-surface")), windowId: floating?.dataset.dockWindow });
        continue;
      }
      if (slot && visible) {
        for (let parent = slot.parentElement; parent && parent !== doc.body; parent = parent.parentElement) {
          const css = styleOf(parent);
          if (css.visibility === "hidden" || css.display === "none") { visible = false; break; }
          const clipsX = /auto|scroll|hidden|clip/.test(css.overflowX);
          const clipsY = /auto|scroll|hidden|clip/.test(css.overflowY);
          if (!clipsX && !clipsY) continue;
          const box = boxOf(parent);
          if (clipsX) { left = Math.max(left, box.left); right = Math.min(right, box.right); }
          if (clipsY) { top = Math.max(top, box.top); bottom = Math.min(bottom, box.bottom); }
        }
      }
      // A full-screen group is portalled to the body (DockLauncher.tsx): above the workbench, below menus.
      const fullscreen = !!slot?.closest("[data-dock-fullscreen]");
      const width = rect?.width ?? host.visibility.width;
      const height = rect?.height ?? host.visibility.height;
      const shown = visible && right > left && bottom > top;
      const floating = slot?.closest<HTMLElement>("[data-dock-float]");
      const overlay = slot?.closest(".dock-rail-overlay, .dock-rail-expanded");
      // The host is portalled outside the rail's rounded frame. Account for the
      // expanded card's resize strip when matching the inner bottom corners.
      const railFrame = slot?.closest<HTMLElement>(".dock-rail-overlay, .dock-card-region-rail .dock-card");
      let railRadius = 0, railOverlap = 0;
      if (shown && railFrame && rect) {
        const css = styleOf(railFrame);
        const border = Number.parseFloat(css.borderBottomWidth) || 0;
        railRadius = pixel(Math.max(0, (Number.parseFloat(css.borderBottomLeftRadius) || 0) - border));
        const inset = boxOf(railFrame).bottom - border - rect.bottom;
        railOverlap = pixel(Math.max(0, railRadius - Math.max(0, inset)));
      }
      const drawer = slot?.closest(".adaptive-workbench[data-layout-overlay]");
      const regionNode = slot?.closest<HTMLElement>("[data-dock-cards], [data-dock-region]");
      const region = floating ? "float" : regionNode?.dataset.dockCards ?? regionNode?.dataset.dockRegion ?? "";
      const maximized = floating?.classList.contains("is-maximized") ?? false;
      const z = preview ? 58 : fullscreen ? 53 : floating?.hasAttribute("data-dock-modal") ? 82 : floating ?32 + Number(floating.dataset.dockOrder ?? 0) * 2 : overlay ? 30 : drawer ? 42 : 12;
      const clippedLeft = rect ? Math.max(0, left - rect.left) : 0;
      const clippedTop = rect ? Math.max(0, top - rect.top) : 0;
      const clippedRight = rect ? Math.min(width, right - rect.left) : width;
      const clippedBottom = rect ? Math.min(height, bottom - rect.top) : height;
      const clip = railOverlap && clippedBottom > height - railOverlap
        ? railClip(width, height, clippedLeft, clippedTop, clippedRight, clippedBottom, railRadius, railOverlap)
        : `inset(${clippedTop}px ${width - clippedRight}px ${height - clippedBottom}px ${clippedLeft}px)`;
      const style = rect && shown
        ? `left:${rect.left}px;top:${rect.top}px;width:${width}px;height:${height}px;z-index:${z};clip-path:${clip}`
        : "";
      const workbenchSurface = !preview && (!floating || floating.hasAttribute("data-workbench-surface"));
      readings.push({ host, visible, width, height, shown, style, preview, region, maximized, workbenchSurface, windowId: floating?.dataset.dockWindow });
    }
    for (const { host, visible, width, height, shown, style, preview, region, maximized, workbenchSurface, windowId } of readings) {
      const { element } = host;
      if (element.hasAttribute("data-workbench-surface") !== workbenchSurface) element.toggleAttribute("data-workbench-surface", workbenchSurface);
      if (element.dataset.dockWindow !== windowId) {
        if (windowId) element.dataset.dockWindow = windowId; else delete element.dataset.dockWindow;
      }
      if (element.dataset.dockRegion !== region) element.dataset.dockRegion = region;
      if (element.hasAttribute("data-dock-maximized") !== maximized) element.toggleAttribute("data-dock-maximized", maximized);
      if (element.classList.contains("is-drag-preview") !== preview) element.classList.toggle("is-drag-preview", preview);
      const signature = `${shown ? 1 : 0}|${style}`;
      if (signature !== host.signature) {
        host.signature = signature;
        if (element.hidden !== !shown) element.hidden = !shown;
        if (element.inert !== !shown) element.inert = !shown;
        if (style && element.getAttribute("style") !== style) element.setAttribute("style", style);
      }
      // Moving a hidden scroll container resets its offsets even with moveBefore.
      // Restore them once its destination has its real size and is visible.
      if (shown && host.pendingScroll) this.restoreScroll(host);
      // Clipping a card during scroll is not a business hide.
      if (host.visibility.visible !== visible || (visible && (host.visibility.width !== width || host.visibility.height !== height))) {
        host.visibility = { visible, width: visible ? width : host.visibility.width, height: visible ? height : host.visibility.height };
        for (const listener of host.listeners) listener();
      }
    }
  };
}
