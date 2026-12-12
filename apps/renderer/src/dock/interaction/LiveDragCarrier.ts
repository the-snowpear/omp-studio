import type { DockRect } from "../types";
import type { DropZone } from "./SpatialHitIndex";
import type { ConversationHostSlots } from "../../conversationWorkspace/hosts";
import type { WindowTint } from "../windowTint";

export type DragAppearance = {
  title: string;
  tint: WindowTint;
  frame?: HTMLElement | null | undefined;
  external?: HTMLElement | undefined;
  borrow?: ((slots: ConversationHostSlots) => () => void) | undefined;
  loadingLabel?: string;
};

function size(node: HTMLElement, r: DockRect) {
  Object.assign(node.style, { left: r.x + "px", top: r.y + "px", width: r.width + "px", height: r.height + "px" });
}

export class LiveDragCarrier {
  private nodes: HTMLElement[] = [];
  private release?: () => void;
  private created?: HTMLElement;
  private collapsed = false;
  constructor(doc: Document, rect: DockRect, appearance: DragAppearance) {
    if (appearance.frame) {
      this.nodes.push(appearance.frame);
      if (appearance.external && !appearance.frame.contains(appearance.external)) this.nodes.push(appearance.external);
    } else {
      const element = doc.createElement("div");
      this.created = element;
      element.className = "dock-drag-preview dock-float" + (appearance.loadingLabel ? " dock-conversation-window" : "");
      element.dataset.windowTint = appearance.tint;
      size(element, rect);
      const header = doc.createElement("header");
      header.className = "dock-float-titlebar";
      const title = doc.createElement("span"), actions = doc.createElement("div");
      title.className = "dock-float-title";
      const body = doc.createElement("div");
      body.className = "dock-carrier-body";
      header.append(title, actions);
      element.append(header, body);
      doc.body.append(element);
      if (appearance.borrow) this.release = appearance.borrow({ title, actions, element: body });
      else {
        const loading = doc.createElement("span");
        loading.className = "dock-carrier-loading";
        loading.textContent = appearance.loadingLabel ?? appearance.title;
        body.append(loading);
      }
      if (!title.childNodes.length) title.textContent = appearance.title;
      this.nodes.push(element);
    }
    for (const node of this.nodes) node.classList.add("dock-in-flight");
  }

  move(dx: number, dy: number, capsule: boolean) {
    const transform = "translate3d(" + dx + "px," + dy + "px,0)";
    for (const node of this.nodes) {
      node.style.transform = transform;
      if (this.collapsed !== capsule) node.classList.toggle("is-capsule", capsule);
    }
    this.collapsed = capsule;
  }

  dispose() {
    for (const node of this.nodes) {
      node.classList.remove("dock-in-flight", "is-capsule");
      node.style.removeProperty("transform");
    }
    this.release?.();
    this.created?.remove();
  }
}

export class DropGhostOverlay {
  private element: HTMLElement;
  private previous: DropZone | null = null;
  constructor(doc: Document) {
    this.element = doc.createElement("div");
    this.element.className = "dock-drop-ghost";
    this.element.setAttribute("aria-hidden", "true");
  }

  show(zone: DropZone | null) {
    const prev = this.previous;
    if (prev?.key === zone?.key && prev?.rect.x === zone?.rect.x && prev?.rect.y === zone?.rect.y
      && prev?.rect.width === zone?.rect.width && prev?.rect.height === zone?.rect.height) return;
    this.previous = zone;
    prev?.shifts?.forEach((_, card) => {
      if (!zone?.shifts?.has(card)) card.style.removeProperty("transform");
    });
    if (!zone) { this.element.remove(); return; }
    zone.shifts?.forEach((dy, card) => { card.style.transform = "translateY(" + dy + "px)"; });
    size(this.element, zone.rect);
    this.element.dataset.destination = zone.target?.region ?? "snap";
    if (!this.element.isConnected) this.element.ownerDocument.body.append(this.element);
  }
}
