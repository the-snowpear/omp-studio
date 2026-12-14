import { registeredComposer, type ComposerDropTarget } from "../../composer/composerDrop";
import { WindowSnapTracker, snapCells, type WindowSnapTarget } from "../snap";
import type { DockLayout, DockRect, DockTarget, PanelId } from "../types";
import type { WorkbenchWindows } from "../windows";
import type { DragPoint } from "../pointerDrag";

export type DropZone = {
  key: string; rect: DockRect;
  target?: DockTarget;
  snap?: WindowSnapTarget;
  composer?: ComposerDropTarget;
  shifts?: Map<HTMLElement, number>;
  commit?: () => void;
};
type Source = {
  surface: Document;
  initialCanvas?: DOMRect | undefined;
  frame?: HTMLElement | null | undefined;
  owner?: string | undefined;
  layout?: DockLayout | undefined;
  panels?: PanelId[];
  manager?: WorkbenchWindows | undefined;
  windowId?: string;
  minimum?: { width: number; height: number };
  conversation?: boolean;
  composer?: { documentId?: string | undefined; sessionId?: string | undefined; immediate?: boolean };
};
type Box = { element: HTMLElement; rect: DOMRect; frame: HTMLElement | null };
type BodyOccluder = Box & { order: number };
type Sample = { point: DragPoint; velocity: number; dwellMs: number; occluder: BodyOccluder | undefined };
export type DropZoneProvider = {
  id: string;
  priority: number;
  collect: (source: Source, box: (element: HTMLElement) => Box) => (sample: Sample) => DropZone | null;
};

const extensions = new WeakMap<Document, Set<DropZoneProvider>>();

/** Registration affects the next gesture. Return the cleanup from the owning effect. */
export function registerDropZone(surface: Document, provider: DropZoneProvider) {
  const all = extensions.get(surface) ?? new Set<DropZoneProvider>();
  extensions.set(surface, all);
  all.add(provider);
  return () => { all.delete(provider); };
}

const inside = ({ x, y }: DragPoint, r: DOMRect) => r.width > 0 && r.height > 0 && x >= r.left && x <= r.right && y >= r.top && y <= r.bottom;
const nodes = (root: ParentNode, selector: string) => [...root.querySelectorAll<HTMLElement>(selector)].filter(el => !el.closest("[hidden], [inert], .dock-drag-preview"));
const ownerOf = (el: HTMLElement) => {
  const owner = el.closest<HTMLElement>("[data-conversation-owner], [data-conversation-document]");
  return owner?.dataset.conversationOwner ?? owner?.dataset.conversationDocument;
};
const available = (box: Box, sample: Sample) => box.frame === (sample.occluder?.element ?? null) && inside(sample.point, box.rect);
const accepts = (source: Source, element: HTMLElement) => !source.owner || !ownerOf(element) || ownerOf(element) === source.owner;
const dock = (target: DockTarget, rect: DockRect): DropZone => ({
  target, rect, key: [target.region, target.groupId, target.index, target.split].join(":"),
});

const groups: DropZoneProvider = {
  id: "groups", priority: 80,
  collect(source, box) {
    const entries = nodes(source.surface, "[data-dock-group], [data-dock-float], .dock-conversation-window[data-conversation-view]")
      .filter(el => el !== source.frame && accepts(source, el)).map(el => {
        const frame = box(el);
        const region = el.dataset.dockRegion as DockTarget["region"];
        const groupId = el.dataset.dockGroup ?? el.dataset.dockFloat ?? "conversation:" + el.dataset.conversationView;
        const strip = el.querySelector<HTMLElement>(":scope > .dock-tab-strip");
        const tabs = strip ? nodes(strip, "[data-dock-tab]").map(box) : [];
        const container = el.closest<HTMLElement>("[data-dock-groups]");
        const siblings = container ? nodes(container, ":scope > [data-dock-group]") : [];
        return { frame, groupId, region, tabs, strip: strip && box(strip), area: container && box(container), siblings };
      });
    return sample => {
      const { x, y } = sample.point;
      for (const { frame, groupId, region, tabs, strip, area, siblings } of entries) {
        if (!available(frame, sample)) continue;
        const rect = frame.rect;
        if (strip && inside(sample.point, strip.rect) && y < strip.rect.top + 34) {
          const i = tabs.findIndex(tab => x < tab.rect.left + tab.rect.width / 2);
          const index = i < 0 ? tabs.length : i;
          const edge = tabs[index]?.rect.left ?? tabs.at(-1)?.rect.right ?? strip.rect.left;
          return dock({ region, groupId, index }, { x: edge - 2, y: strip.rect.top, width: 4, height: strip.rect.height });
        }
        if (region === "float" && y >= rect.top + 34) continue;
        if (area && (region === "right" || region === "bottom")) {
          const r = area.rect, vertical = region === "right";
          const offset = vertical ? y - r.top : x - r.left, size = vertical ? r.height : r.width;
          if (offset < 24 || size - offset < 24) {
            const before = offset < 24;
            const existing = siblings.length > 1 ? siblings[before ? 0 : 1] : null;
            const target: DockTarget = existing ? { region, groupId: existing.dataset.dockGroup! } : { region, split: before ? "before" : "after" };
            return dock(target, vertical ? { x: r.x, y: r.y + (before ? 0 : r.height / 2), width: r.width, height: r.height / 2 }
              : { x: r.x + (before ? 0 : r.width / 2), y: r.y, width: r.width / 2, height: r.height });
          }
        }
        return dock({ region, groupId }, rect);
      }
      return null;
    };
  },
};

const regions: DropZoneProvider = {
  id: "regions", priority: 70,
  collect(source, box) {
    let lastInsertion: { list: Box; index: number; zone: DropZone } | undefined;
    const lists = nodes(source.surface, ".dock-card-list, .dock-rail-icon-list").filter(el => accepts(source, el)).map(el => {
      const region = el.dataset.dockCards === "left" ? "left" : "rail";
      const rail = el.closest<HTMLElement>(".dock-rail-expanded, .dock-rail-compact");
      const cards = nodes(el, ":scope > [data-dock-card]").map(box);
      const order = source.layout?.[region].panels ?? cards.map(item => item.element.dataset.dockCard as PanelId);
      const list = box(el);
      list.rect.width -= el.offsetWidth - el.clientWidth;
      const railBox = rail && box(rail);
      const conversation = rail?.closest<HTMLElement>(".convo-wrap");
      if (railBox && conversation) railBox.rect.width = Math.max(railBox.rect.width, box(conversation).rect.right - railBox.rect.left - 16);
      return { list, rail: railBox, cards, order, region } as const;
    });
    const entries = nodes(source.surface, "[data-dock-entry], [data-dock-empty], .sidebar:not(.collapsed)")
      .filter(el => accepts(source, el)).map(el => ({
        ...box(el), sidebar: el.matches(".sidebar"), entry: !!el.dataset.dockEntry,
        region: (el.dataset.dockEntry ?? el.dataset.dockEmpty ?? "left") as DockTarget["region"],
      })).sort((a, b) => Number(a.sidebar) - Number(b.sidebar));
    const directories = nodes(source.surface, "#sbProjects, #projectList").map(box);
    const workbench = source.surface.querySelector<HTMLElement>(".cw-workbench");
    const main = source.surface.querySelector<HTMLElement>(".cw-shell-main");
    const side = workbench && box(workbench).rect, bottom = main && box(main).rect;
    return sample => {
      for (const { list, rail, cards, order, region } of lists) {
        if (!available(list, sample) && !(rail && available(rail, sample))) continue;
        if (region === "rail" && source.conversation) continue;
        const moving = (card: Box) => source.panels?.includes(card.element.dataset.dockCard as PanelId);
        const next = cards.find(card => !moving(card) && sample.point.y < card.rect.y + card.rect.height / 2);
        const index = next ? order.indexOf(next.element.dataset.dockCard as PanelId) : order.length;
        const r = list.rect;
        const y = Math.max(r.top, Math.min(r.bottom - 4, next?.rect.top ?? cards.at(-1)?.rect.bottom ?? r.top));
        if (lastInsertion?.list === list && lastInsertion.index === index && lastInsertion.zone.rect.y === y) return lastInsertion.zone;
        const original = cards.findIndex(moving);
        const gap = original < 0 ? 12 : cards[original]!.rect.height + 4;
        const shifts = new Map<HTMLElement, number>();
        cards.forEach((card, i) => {
          if (moving(card)) return;
          if (i >= index && (original < 0 || i < original)) shifts.set(card.element, gap);
          if (original >= 0 && i > original && i < index) shifts.set(card.element, -gap);
        });
        const zone = { ...dock({ region, index }, { x: r.left, y, width: r.width, height: 4 }), shifts };
        lastInsertion = { list, index, zone };
        return zone;
      }
      for (const entry of entries) {
        if (!available(entry, sample)) continue;
        if (entry.sidebar && directories.some(item => available(item, sample))) continue;
        const { region } = entry;
        if (source.conversation && region === "rail") continue;
        const layout = source.layout;
        if (layout && entry.entry) {
          if (region === "right" && side) {
            const width = Math.min(layout.right.size, side.width);
            return dock({ region }, { x: side.right - width, y: side.top, width, height: side.height });
          }
          if (region === "bottom" && bottom) {
            const height = Math.min(layout.bottom.size, bottom.height);
            return dock({ region }, { x: bottom.left, y: bottom.bottom - height, width: bottom.width, height });
          }
        }
        return dock({ region }, entry.rect);
      }
      return null;
    };
  },
};

const editors: DropZoneProvider = {
  id: "composer", priority: 90,
  collect(source, box) {
    const targets = nodes(source.surface, "[data-composer-drop]").flatMap(el => {
      const composer = registeredComposer(el);
      const exclude = source.composer;
      if (!composer || !exclude || (exclude.documentId && exclude.documentId === composer.documentId)
        || (exclude.sessionId && exclude.sessionId === composer.sessionId)) return [];
      return [{ composer, editor: box(composer.editor) }];
    });
    return sample => {
      const found = targets.find(item => available(item.editor, sample) && item.composer.accepts());
      return found ? { key: "composer", composer: found.composer, rect: found.editor.rect } : null;
    };
  },
};

type ScrollArea = { box: Box; x: number; y: number; maxX: number; maxY: number; horizontal: boolean };
export class SpatialHitIndex {
  private boxes = new Map<HTMLElement, Box>();
  private scrolls: ScrollArea[] = [];
  private blockers: BodyOccluder[] = [];
  private providers: ReturnType<DropZoneProvider["collect"]>[] = [];
  private cleanups: Array<() => void> = [];
  private canvas: DOMRect | undefined;
  private viewport: ScrollArea | undefined;
  private tracker = new WindowSnapTracker();
  private previous: { point: DragPoint; time: number } | undefined;
  private editor: ComposerDropTarget | undefined;
  private since = 0;
  private slowSince = 0;
  private settled = false;
  private dirty = false;
  private snapZone: DropZone | undefined;
  pending = false;

  constructor(private source: Source, private schedule: () => void) {
    this.collect();
  }

  private box = (element: HTMLElement) => {
    let box = this.boxes.get(element);
    if (!box) {
      const { x, y, width, height } = element.getBoundingClientRect();
      box = { element, rect: new DOMRect(x, y, width, height), frame: element.closest<HTMLElement>(".dock-float") };
      this.boxes.set(element, box);
    }
    return box;
  };

  private collect() {
    this.dispose();
    this.dirty = false;
    const { surface, manager, frame, layout, composer } = this.source;
    const canvas = surface.querySelector<HTMLElement>("[data-conversation-canvas]");
    this.canvas = this.source.initialCanvas ?? (canvas ? this.box(canvas).rect : undefined);
    delete this.source.initialCanvas;
    if (manager && this.canvas) {
      const { width, height, x, y } = this.canvas;
      manager.geometry.canvas = { width, height, x, y };
    }
    const order = manager?.focus.getSnapshot().order;
    this.blockers = nodes(surface, ".dock-float").filter(el => el !== frame).map(el => {
      const rank = order?.indexOf(el.dataset.dockWindow ?? "") ?? -1;
      return { ...this.box(el), order: rank >= 0 ? rank : Number(el.dataset.dockOrder ?? 0) };
    }).reverse().sort((a, b) => b.order - a.order);
    this.providers = [...(extensions.get(surface) ?? []), ...(layout ? [groups, regions] : []), ...(composer ? [editors] : [])]
      .sort((a, b) => b.priority - a.priority).map(provider => provider.collect(this.source, this.box));
    this.scrolls = nodes(surface, ".dock-card-list, .dock-rail-icon-list, .dock-tabs, .cw-snap-viewport").map(el => ({
      box: this.box(el), x: el.scrollLeft, y: el.scrollTop,
      maxX: el.scrollWidth - el.clientWidth, maxY: el.scrollHeight - el.clientHeight, horizontal: el.matches(".dock-tabs"),
    }));
    this.viewport = this.scrolls.find(area => area.box.element.matches(".cw-snap-viewport"));
    for (const area of this.scrolls) {
      const el = area.box.element;
      const children = [...this.boxes.values()].filter(child => child.element !== el && el.contains(child.element));
      const scroll = () => {
        const x = el.scrollLeft, y = el.scrollTop;
        for (const child of children) {
          child.rect.x -= x - area.x;
          child.rect.y -= y - area.y;
        }
        area.x = x; area.y = y;
        this.snapZone = undefined;
        this.schedule();
      };
      el.addEventListener("scroll", scroll, { passive: true });
      this.cleanups.push(() => el.removeEventListener("scroll", scroll));
    }
    const resize = () => { this.dirty = true; this.schedule(); };
    surface.defaultView!.addEventListener("resize", resize);
    this.cleanups.push(() => surface.defaultView!.removeEventListener("resize", resize));
  }

  private snap(point: DragPoint, velocity: number, rail: boolean) {
    const { manager, windowId, minimum } = this.source;
    const area = this.canvas;
    if (!manager || !windowId || !area) return null;
    if (rail && point.x < area.right - 16) { this.tracker.reset(); this.snapZone = undefined; return null; }
    if (velocity > 1.4 && !this.snapZone) {
      this.pending = point.x <= area.left + 72 || point.x >= area.right - 72 || point.y <= area.top + 20;
      return null;
    }
    const snap = this.tracker.hit(point.x, point.y, area, manager.getSnapshot().snap, !!manager.mainConversation(windowId));
    if (!snap) { this.snapZone = undefined; return null; }
    if ("maximize" in snap) return this.snapZone = { key: "maximize", rect: area, snap };
    const key = snap.template + ":" + snap.cell;
    if (this.snapZone?.key === key) return this.snapZone;
    const layout = manager.project(windowId, snap).snap!;
    const size = manager.size(layout, minimum ? { [snap.cell]: minimum } : {});
    const cell = snapCells(layout.template, layout.tree, size)[snap.cell]!;
    const rect = { ...cell, x: area.x + cell.x - (this.viewport?.x ?? 0), y: area.y + cell.y - (this.viewport?.y ?? 0) };
    return this.snapZone = { key, rect, snap };
  }

  hit(point: DragPoint, suspended: boolean, now = performance.now()): DropZone | null {
    if (this.dirty) this.collect();
    this.pending = false;
    const previous = this.previous;
    const velocity = previous ? Math.hypot(previous.point.x - point.x, previous.point.y - point.y) / Math.max(1, now - previous.time) : 0;
    this.previous = { point, time: now };
    if (suspended) {
      this.editor = undefined; this.settled = false; this.snapZone = undefined; this.tracker.reset();
      return null;
    }
    const occluder = this.blockers.find(item => inside(point, item.rect));
    const sample = { point, velocity, dwellMs: now - this.since, occluder };
    let zone: DropZone | null = null;
    for (const hit of this.providers) {
      zone = hit(sample);
      if (zone) break;
    }
    if (this.editor !== zone?.composer) {
      this.editor = zone?.composer;
      this.settled = false;
      this.since = this.slowSince = now;
    }
    if (velocity >= .25) this.slowSince = now;
    if (zone?.composer) {
      this.tracker.reset();
      this.snapZone = undefined;
      if (this.source.composer?.immediate || this.settled || now - this.since >= 110 || now - this.slowSince >= 80) {
        this.settled = true;
        return zone;
      }
      this.pending = true;
      return null;
    }
    const edge = this.snap(point, velocity, zone?.target?.region === "rail");
    if (edge) return edge;
    if (zone?.target?.region === "rail" && this.canvas && this.source.manager && point.x >= this.canvas.right - 16) return null;
    const area = this.scrolls.find(item => available(item.box, sample) && (item.maxY > 0 || item.maxX > 0));
    if (area) {
      const { rect, element } = area.box;
      const position = area.horizontal ? point.x - rect.left : point.y - rect.top;
      const extent = area.horizontal ? rect.width : rect.height;
      const offset = area.horizontal ? area.x : area.y;
      const max = area.horizontal ? area.maxX : area.maxY;
      const delta = position < 28 ? -10 : position > extent - 28 ? 10 : 0;
      const next = Math.min(max, Math.max(0, offset + delta));
      if (max > 0 && next !== offset) {
        if (area.horizontal) element.scrollLeft = next;
        else element.scrollTop = next;
      }
    }
    if (zone?.target && this.source.owner) zone.target.ownerId = this.source.owner;
    return zone;
  }

  dispose() {
    for (const cleanup of this.cleanups) cleanup();
    this.cleanups = [];
    this.boxes.clear();
    this.snapZone = undefined;
  }
}
