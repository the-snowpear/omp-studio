import type { SessionTitleRow } from "@omp-studio/studio-protocol";
import type { PanelHosts } from "../dock/hosts";
import type { DockStore } from "../dock/store";
import type { PanelDefinition } from "../dock/types";
import type { RemoteHostBadgeInfo } from "../workspaces/remoteHostBadge";

type Part = "element" | "title" | "actions";
export type ConversationHost = {
  element: HTMLDivElement; title: HTMLDivElement; actions: HTMLDivElement;
  surface: Document; listeners: Set<() => void>;
  tools?: { hosts: PanelHosts; store: DockStore };
};
export type ConversationHostSlots = Record<Part, HTMLElement>;
/** What a conversation's tab shows. The conversation publishes it; it is never persisted. */
export type ConversationTabInfo = {
  title: string;
  titleRow: SessionTitleRow | undefined;
  status: { tone: "running" | "waiting" | "error"; label: string } | undefined;
  remoteBadge?: RemoteHostBadgeInfo | undefined;
};
/** What a tool window's tab shows, published by the dock that owns the window. */
export type ToolTabInfo = { windowId: string; title: string; mark: PanelDefinition; count: number; closeTip: string; focus: () => void; close: () => void };

const NON_SCROLLABLE_TAGS = new Set(["SPAN", "CODE", "A", "I", "B", "EM", "STRONG", "SMALL", "MARK", "TIME", "KBD", "ABBR", "BR", "HR", "IMG", "SVG", "PATH", "CIRCLE", "RECT", "LINE", "POLYLINE", "POLYGON", "G", "DEFS", "USE"]);

function sameConversationTab(a: ConversationTabInfo | undefined, b: ConversationTabInfo): boolean {
  if (!a || a.title !== b.title) return false;
  if ((a.status?.tone ?? "") !== (b.status?.tone ?? "") || (a.status?.label ?? "") !== (b.status?.label ?? "")) return false;
  if (
    (a.remoteBadge?.targetId ?? "") !== (b.remoteBadge?.targetId ?? "")
    || (a.remoteBadge?.name ?? "") !== (b.remoteBadge?.name ?? "")
    || (a.remoteBadge?.tone ?? "") !== (b.remoteBadge?.tone ?? "")
    || (a.remoteBadge?.tooltip ?? "") !== (b.remoteBadge?.tooltip ?? "")
  ) return false;
  if (a.titleRow === b.titleRow) return true;
  if (!a.titleRow || !b.titleRow || a.titleRow.state !== b.titleRow.state) return false;
  if (a.titleRow.state !== "available" || b.titleRow.state !== "available") return true;
  return a.titleRow.title === b.titleRow.title
    && a.titleRow.source === b.titleRow.source
    && a.titleRow.card?.code === b.titleRow.card?.code
    && a.titleRow.card?.emoji === b.titleRow.card?.emoji
    && a.titleRow.card?.nf === b.titleRow.card?.nf;
}

function sameToolTabs(a: readonly ToolTabInfo[], b: readonly ToolTabInfo[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    const x = a[i]!, y = b[i]!;
    if (
      x.windowId !== y.windowId
      || x.title !== y.title
      || x.count !== y.count
      || x.closeTip !== y.closeTip
      || x.mark.id !== y.mark.id
      || x.mark.title !== y.mark.title
      || x.mark.icon !== y.mark.icon
      || x.mark.agentId !== y.mark.agentId
      || x.mark.glyph !== y.mark.glyph
      || x.mark.status !== y.mark.status
      || Boolean(x.mark.stale) !== Boolean(y.mark.stale)
    ) return false;
  }
  return true;
}

function captureScrollPositions(root: HTMLElement): Array<{ node: HTMLElement; top: number; left: number }> {
  const saved: Array<{ node: HTMLElement; top: number; left: number }> = [];
  const stack: Element[] = [root];
  while (stack.length > 0) {
    const current = stack.pop()!;
    if (current instanceof HTMLElement && (current.scrollTop || current.scrollLeft)) {
      saved.push({ node: current, top: current.scrollTop, left: current.scrollLeft });
    }
    const children = current.children;
    for (let i = children.length - 1; i >= 0; i--) {
      const child = children[i]!;
      if (!NON_SCROLLABLE_TAGS.has(child.tagName)) stack.push(child);
    }
  }
  return saved;
}

export class DocumentHosts {
  private hosts = new Map<string, ConversationHost>();
  private owners = new Map<string, symbol>();
  private views = new Map<string, { documentId: string; host: ConversationHost }>();
  private viewSlots = new Map<string, HTMLElement>();
  private viewOwners = new Map<string, symbol>();
  private detachListeners = new Map<string, Set<() => void>>();
  existing(id: string) { return this.hosts.get(id); }
  /** A cold selection can still be pending. Capture the document actually on screen. */
  captureViewReading(viewId: string) {
    const bound = this.views.get(viewId);
    if (bound) for (const listener of this.detachListeners.get(bound.documentId) ?? []) listener();
  }
  /** Commit only: a view keeps its DOM while document-scoped consumers rebind. */
  bindView(viewId: string, documentId: string): ConversationHost {
    const previous = this.views.get(viewId);
    if (previous?.documentId === documentId) return previous.host;
    const host = previous?.host ?? this.get(documentId);
    if (previous) {
      if (this.hosts.get(previous.documentId) === host) this.hosts.delete(previous.documentId);
      this.owners.delete(previous.documentId);
      this.slots.delete(previous.documentId); this.previews.delete(previous.documentId);
      this.detachListeners.delete(previous.documentId);
      this.tabs.delete(previous.documentId); this.toolTabs.delete(previous.documentId);
      delete host.tools;
    }
    const displaced = this.hosts.get(documentId);
    if (displaced && displaced !== host) {
      displaced.element.remove(); displaced.title.remove(); displaced.actions.remove();
    }
    // An outgoing tool-only owner may release after this commit. Its token no
    // longer owns the document's new view host.
    this.owners.delete(documentId);
    host.element.dataset.conversationDocument = documentId;
    host.title.dataset.conversationOwner = host.actions.dataset.conversationOwner = documentId;
    this.hosts.set(documentId, host);
    for (const [id, view] of this.views) {
      if (id !== viewId && view.host === host) { this.views.delete(id); this.viewOwners.delete(id); }
    }
    this.views.set(viewId, { documentId, host });
    for (const part of ["element", "title", "actions"] as const) this.place(documentId, part);
    this.notifyTabs();
    return host;
  }
  /** A replacement view mount fences the cleanup of an older mount. */
  retainView(viewId: string): () => void {
    const token = Symbol();
    this.viewOwners.set(viewId, token);
    return () => {
      if (this.viewOwners.get(viewId) !== token) return;
      this.viewOwners.delete(viewId);
      const view = this.views.get(viewId);
      this.views.delete(viewId);
      if (!view || this.hosts.get(view.documentId) !== view.host) return;
      this.releaseDocument(view.documentId);
    };
  }
  onBeforeDetach(id: string, listener: () => void) {
    const listeners = this.detachListeners.get(id) ?? new Set<() => void>();
    listeners.add(listener); this.detachListeners.set(id, listeners);
    return () => {
      listeners.delete(listener);
      if (!listeners.size && this.detachListeners.get(id) === listeners) this.detachListeners.delete(id);
    };
  }
  /** A replacement mount may claim the same identity before the old cleanup runs. */
  retain(id: string) {
    const owner = Symbol();
    this.owners.set(id, owner);
    return () => {
      if (this.owners.get(id) !== owner) return;
      this.owners.delete(id);
      this.releaseDocument(id);
    };
  }
  private releaseDocument(id: string): void {
    const host = this.hosts.get(id);
    if (host) {
      host.element.remove(); host.title.remove(); host.actions.remove();
      host.listeners.clear(); delete host.tools;
    }
    this.hosts.delete(id); this.slots.delete(id); this.previews.delete(id);
    this.detachListeners.delete(id);
    this.tabs.delete(id); this.toolTabs.delete(id);
    this.notifyTabs();
  }
  private slots = new Map<string, Partial<ConversationHostSlots>>();
  private previews = new Map<string, Partial<ConversationHostSlots>>();
  private tabs = new Map<string, ConversationTabInfo>();
  private toolTabs = new Map<string, readonly ToolTabInfo[]>();
  private tabListeners = new Set<() => void>();
  private tabRevision = 0;
  getDiagnostics(deep = false) {
    const result = { hosts: this.hosts.size, viewHosts: this.views.size, detachedHosts: 0, detachedNodes: 0 };
    for (const host of this.hosts.values()) {
      if (host.element.isConnected) continue;
      result.detachedHosts++;
      // Enumerate full subtrees only during an explicit diagnostic export.
      if (deep) result.detachedNodes += host.element.querySelectorAll("*").length;
    }
    return result;
  }
  tab(id: string) { return this.tabs.get(id); }
  setTab(id: string, info: ConversationTabInfo) {
    if (sameConversationTab(this.tabs.get(id), info)) return;
    this.tabs.set(id, info); this.notifyTabs();
  }
  toolTab(windowId: string) {
    for (const tabs of this.toolTabs.values()) { const tab = tabs.find(item => item.windowId === windowId); if (tab) return tab; }
    return undefined;
  }
  /** Listeners hear about visible changes only; the stored callbacks are always the latest. */
  setToolTabs(documentId: string, tabs: readonly ToolTabInfo[]) {
    const previous = this.toolTabs.get(documentId) ?? [];
    const changed = !sameToolTabs(previous, tabs);
    if (tabs.length) this.toolTabs.set(documentId, tabs); else this.toolTabs.delete(documentId);
    if (changed) this.notifyTabs();
  }
  private notifyTabs() {
    this.tabRevision++;
    for (const listener of this.tabListeners) listener();
  }
  subscribeTabs = (listener: () => void) => { this.tabListeners.add(listener); return () => { this.tabListeners.delete(listener); }; };
  tabsRevision = () => this.tabRevision;
  get(id: string) {
    let host = this.hosts.get(id);
    if (!host) {
      const element = document.createElement("div"), title = document.createElement("div"), actions = document.createElement("div");
      element.className = "cw-document"; element.dataset.conversationDocument = id;
      title.className = "cw-window-title-content"; actions.className = "cw-window-actions-content";
      title.dataset.conversationOwner = actions.dataset.conversationOwner = id;
      host = { element, title, actions, surface: document, listeners: new Set() };
      this.hosts.set(id, host);
    }
    return host;
  }
  attach(id: string, slot: HTMLElement, part: Part = "element") {
    this.get(id);
    const slots = this.slots.get(id) ?? {};
    slots[part] = slot; this.slots.set(id, slots);
    this.place(id, part);
    return () => {
      if (this.slots.get(id) !== slots || slots[part] !== slot) return;
      delete slots[part]; this.place(id, part);
    };
  }
  /** A main/float slot belongs to the view. Switching documents in the same
   * slot must not remove the editor, lose focus, or reinsert its transcript. */
  attachView(viewId: string, slot: HTMLElement) {
    this.viewSlots.set(viewId, slot);
    const view = this.views.get(viewId);
    if (view) this.place(view.documentId, "element");
    return () => {
      if (this.viewSlots.get(viewId) !== slot) return;
      this.viewSlots.delete(viewId);
      const current = this.views.get(viewId);
      if (current) this.place(current.documentId, "element");
    };
  }
  borrowToCarrier(id: string, slots: Partial<ConversationHostSlots>) {
    this.get(id);
    this.previews.set(id, slots);
    for (const part of ["element", "title", "actions"] as const) this.place(id, part);
    return () => {
      if (this.previews.get(id) !== slots) return;
      this.previews.delete(id);
      for (const part of ["element", "title", "actions"] as const) this.place(id, part);
    };
  }
  registerTools(id: string, hosts: PanelHosts, store: DockStore) {
    const host = this.get(id), tools = { hosts, store };
    host.tools = tools;
    return () => { if (host.tools === tools) delete host.tools; };
  }
  private place(id: string, part: Part) {
    const host = this.hosts.get(id);
    if (!host) return; // Late slot cleanup must not recreate a released host.
    const element = host[part];
    const viewSlot = part === "element" ? this.slotForView(id) : undefined;
    const destination = this.previews.get(id)?.[part] ?? viewSlot ?? this.slots.get(id)?.[part];
    const inPlace = destination ? element.parentElement === destination : !element.parentNode && element.ownerDocument === document;
    if (inPlace && (part !== "element" || host.surface === element.ownerDocument)) return;
    if (part === "element" && element.isConnected && element.parentElement !== destination) {
      for (const listener of this.detachListeners.get(id) ?? []) listener();
    }
    if (destination && element.parentElement !== destination) {
      const scroll = captureScrollPositions(element);
      const movable = destination as HTMLElement & { moveBefore?: (node: Node, before: Node | null) => void };
      if (movable.moveBefore && element.isConnected && destination.isConnected && element.ownerDocument === destination.ownerDocument) movable.moveBefore(element, null);
      else destination.append(element);
      for (const position of scroll) { position.node.scrollTop = position.top; position.node.scrollLeft = position.left; }
    } else if (!destination) {
      element.remove();
      if (element.ownerDocument !== document) document.adoptNode(element);
    }
    if (part === "element" && host.surface !== element.ownerDocument) {
      host.surface = element.ownerDocument;
      for (const listener of host.listeners) listener();
    }
    if (part === "element") host.tools?.hosts.flush();
    else host.tools?.hosts.schedule();
  }
  private slotForView(documentId: string): HTMLElement | undefined {
    for (const [id, view] of this.views) if (view.documentId === documentId) return this.viewSlots.get(id);
    return undefined;
  }
}
