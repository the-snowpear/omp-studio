import { conversationDockScope, conversationDocumentMemoryKey, conversationKey, conversationVisible, isCanvasView, type ConversationDocument, type ConversationRef, type ConversationView, type ConversationWorkspaceLayout, type MountedConversationView, type Rect } from "./model";
import { conversationPanelId, type DockPinMode, type DockTarget } from "../dock/types";
import { CHAT_WORKSPACE_ID } from "@omp-studio/client-contract";
import type { SessionHistoryEntry, StudioClient, WorkspaceListReadModel } from "@omp-studio/client-contract";
import { SessionArchiveCoordinator } from "../sidebar/sessionArchiveCoordinator";
import { WorkbenchWindows, type WindowLayout, type WorkbenchWindow } from "../dock/windows";
import { clampFloat } from "../dock/model";
import { DocumentHosts } from "./hosts";
import { WorkbenchShellBridge } from "./shellBridge";
import { sessionSwitchPerformance } from "../sessionSwitchPerformance";
import { activeLanguage, isZh, translate } from "../i18n";
import { createDraftId, hasPersistableDraft, sessionComposerDraftBook } from "../composer/draftStore";
import { BOTTOM_PANEL_LIMITS, SIDEBAR_LIMITS, SIDE_PANEL_LIMITS } from "../layout/workbenchLayout";
import { snapTree, WINDOW_MINIMUM, type SnapRatios, type SnapNode, type SnapTemplate, type WindowSnapLayout } from "../dock/snap";
import type { PathRequest } from "../workbench/types";
import type { SidebarDirectory } from "./useDirectory";
import type { ActionRow, RowAction } from "../sidebar/directory/view";

type ConversationActionKind = "rename" | "fork" | "handoff" | "compact" | "export" | "archive" | "delete";
export type ConversationAction = { id: string; kind: "path"; request: PathRequest }
  | { id: string; kind: "directory"; action: RowAction; target: ActionRow }
  | { id: string; kind: ConversationActionKind; entry: SessionHistoryEntry; workspaceId: string };
export const WORKSPACE_STORAGE_KEY = "omp.conversation-workspace.v1";
type WorkspaceMetadata = Omit<ConversationWorkspaceLayout, "views" | "snap" | "snapAssistCell">;
const initial = (): WorkspaceMetadata => ({
  version: 4, coordinateVersion: 1, documents: [], activeViewId: null, activeDocumentId: null,
  sidebarWidth: SIDEBAR_LIMITS.initial, sidebarVisible: true, panelWidth: SIDE_PANEL_LIMITS.initial,
  bottomHeight: BOTTOM_PANEL_LIMITS.initial, railCollapsed: false,
});
const viewsByWindow = new WeakMap<WorkbenchWindow, ConversationView>();
function asView(record: WorkbenchWindow): ConversationView {
  const cached = viewsByWindow.get(record);
  if (cached) return cached;
  const view: ConversationView = { id: record.id, documentId: record.content.documentId, placement: record.placement, rect: record.rect, minimized: record.minimized, maximized: record.maximized, pin: record.pin, ...(record.nativeRect ? { nativeRect: record.nativeRect } : {}), restoreSnap: record.restoreSnap };
  viewsByWindow.set(record, view);
  return view;
}
const conversationRefEqual = (first: ConversationRef, second: ConversationRef): boolean =>
  first.targetId === second.targetId
  && first.agentWorkspaceId === second.agentWorkspaceId
  && first.sessionKind === second.sessionKind
  && first.chatSystemPrompt?.mode === second.chatSystemPrompt?.mode
  && first.chatSystemPrompt?.text === second.chatSystemPrompt?.text
  && first.workspaceId === second.workspaceId
  && first.sessionId === second.sessionId
  && first.draftId === second.draftId
  && first.threadId === second.threadId
  && first.historyId === second.historyId
  && first.noContextFiles === second.noContextFiles
  && first.previewThreadId === second.previewThreadId
  && first.previewProjectId === second.previewProjectId;
const documentPatchChanged = (current: ConversationDocument, patch: Partial<Pick<ConversationDocument, "ref" | "title" | "projectName" | "route" | "page" | "pagePhase" | "toolsTransferred">>): boolean =>
  (patch.ref !== undefined && !conversationRefEqual(current.ref, patch.ref))
  || ("title" in patch && patch.title !== current.title)
  || ("projectName" in patch && patch.projectName !== current.projectName)
  || ("route" in patch && patch.route !== current.route)
  || ("page" in patch && patch.page !== current.page)
  || ("pagePhase" in patch && patch.pagePhase !== current.pagePhase)
  || ("toolsTransferred" in patch && patch.toolsTransferred !== current.toolsTransferred);

const cleanSnap = (snap: WindowSnapLayout | null | undefined, recordIds: ReadonlySet<string>): WindowSnapLayout | null => {
  if (!snap) return null;
  const members = Object.fromEntries(Object.entries(snap.members).filter(([, member]) => recordIds.has(member)));
  return Object.keys(members).length ? { ...snap, members } : null;
};

export class ConversationWorkspaceStore {
  sidebarScrollTop = 0;
  readonly manager = new WorkbenchWindows();
  readonly windows = this.manager.focus;
  readonly hosts = new DocumentHosts();
  readonly shellBridge = new WorkbenchShellBridge();
  private readonly directoryListeners = new Set<() => void>();
  private source: SidebarDirectory | undefined;
  get directory() { return this.source; }
  getDirectory = () => this.source;
  subscribeDirectory = (listener: () => void) => {
    this.directoryListeners.add(listener);
    return () => { this.directoryListeners.delete(listener); };
  };
  attachDirectory(directory: SidebarDirectory | undefined) {
    this.source = directory;
    for (const listener of this.directoryListeners) listener();
  }
  private catalogs = new Map<string | null, WorkspaceListReadModel>();
  private archives = new Map<string | null, SessionArchiveCoordinator>();
  private documentClients = new Map<string, { client: StudioClient; prepared: boolean }>();
  private readonly clientMounts = new WeakMap<StudioClient, { users: number }>();
  deletedPreviewSessions: ReadonlySet<string> = new Set();
  deletionNotice: { readonly title: string; readonly cleanupWarning?: string | undefined; readonly preview?: boolean } | null = null;
  catalog(target: string | null) { return this.catalogs.get(target); }
  rememberCatalog(target: string | null, value: WorkspaceListReadModel) { this.catalogs.set(target, value); }
  archive(target: string | null) {
    let coordinator = this.archives.get(target);
    if (!coordinator) {
      coordinator = new SessionArchiveCoordinator(target, () => {
        const active = this.state.activeDocumentId;
        return (active && this.hosts.existing(active)?.surface) || document;
      }, (workspaceId, ids) => {
        // A document awaiting its catalog entry may have acquired its final identity while the move ran.
        this.removeSessionViews(target, workspaceId, ids, translate(activeLanguage(), "menu.newThread"));
      }, () => this.directory);
      this.archives.set(target, coordinator);
    }
    return coordinator;
  }
  cancelDrag?: (() => void) | undefined;
  private legacyCoordinates = false;
  get geometry() { return this.manager.geometry; }
  private actions = new Map<string, ConversationAction>();
  private pendingDock = new Map<string, DockTarget>();
  private closedDocuments = new Set<string>();
  private restoredDraftDocuments = new Set<string>();
  private retainedToolViews = new Map<string, string>();
  private metadata = initial();
  private state: ConversationWorkspaceLayout;
  private listeners = new Set<() => void>();
  private timer: ReturnType<typeof setTimeout> | undefined;
  private batchDepth = 0;
  private dirty = false;
  private dirtySave = false;
  readonly demo: boolean;

  constructor(private storage: Pick<Storage, "getItem" | "setItem"> | null, demo = false, private persistenceEnabled = true,
    private draftPresence: (targetId: string | null, draftId: string | undefined) => boolean = hasPersistableDraft) {
    this.demo = demo;
    if (!demo) {
      try {
        const saved = JSON.parse(storage?.getItem(WORKSPACE_STORAGE_KEY) ?? "null") as (ConversationWorkspaceLayout & { windowLayout?: WindowLayout; focus?: ReturnType<WorkbenchWindows["focus"]["checkpoint"]> }) | null;
        if (saved && Array.isArray(saved.documents)) {
          this.restoredDraftDocuments = new Set(saved.documents.filter(doc => doc.ref.draftId && doc.ref.draftId !== "initial").map(doc => doc.id));
          const { views, snap, snapAssistCell, windowLayout, focus, ...metadata } = saved;
          const validDocs = new Set(saved.documents.map(doc => doc.id));
          this.legacyCoordinates = saved.coordinateVersion !== 1;
          this.metadata = { ...initial(), ...metadata, version: 4, coordinateVersion: this.legacyCoordinates ? 0 : 1 };
          if (windowLayout) {
            const records = (windowLayout.records ?? []).filter(record => validDocs.has(record.content.documentId));
            const recordIds = new Set(records.map(record => record.id));
            this.manager.restore({ records, snap: cleanSnap(windowLayout.snap, recordIds), assist: null });
          } else {
            let main = false;
            const records: WorkbenchWindow[] = (views ?? []).filter(view => validDocs.has(view.documentId)).map(view => {
              const embedded = view.placement === "main" || (view.placement as string) === "tile";
              const placement = embedded && !main ? "main" : view.placement === "native" ? "native" : view.placement === "docked" ? "docked" : "float";
              if (placement === "main") main = true;
              return { ...view, placement, content: { kind: "conversation", documentId: view.documentId }, minimum: WINDOW_MINIMUM, title: saved.documents.find(doc => doc.id === view.documentId)?.title ?? (isZh() ? "新对话" : "New conversation"), pin: view.pin ?? (placement === "native" ? "window" : "none") };
            });
            const recordIds = new Set(records.map(record => record.id));
            const legacySnap = snap as (WindowSnapLayout & { ratios?: SnapRatios }) | null;
            const restoredSnap = legacySnap ? { template: legacySnap.template, members: legacySnap.members, tree: legacySnap.tree ?? snapTree(legacySnap.template, legacySnap.ratios) } : null;
            this.manager.restore({ records, assist: null, snap: cleanSnap(restoredSnap, recordIds) });
          }
          if (focus) this.windows.restoreCheckpoint(focus);
        }
      } catch {}
    }
    this.state = this.snapshot();
    this.manager.visible = record => record.content.kind === "conversation" && record.placement === "float" && record.maximized
      ? this.frontCanvasView()?.id === record.id
      : conversationVisible(asView(record), this.state);
    this.windows.resolveOwner = (id, ownerId) => {
      const record = this.manager.get(id);
      if (record?.content.kind !== "tools") return ownerId;
      const { documentId, groupId } = record.content;
      const layout = this.hosts.existing(documentId)?.tools?.store.getSnapshot().layout;
      const group = layout?.floats.find(group => group.id === groupId);
      const file = group ? layout?.fileViews[group.active] : undefined;
      const active = this.metadata.documents.find(document => document.id === this.metadata.activeDocumentId);
      if (file && (file.scope === "workspace" || group?.pin?.mode === "workspace") && active?.ref.workspaceId === file.workspaceId && (active.ref.targetId ?? null) === file.targetId) return active.id;
      return ownerId;
    };
    this.manager.subscribe(() => {
      const records = this.manager.getSnapshot().records;
      const views = new Set(records.filter(record => record.content.kind === "conversation").map(record => record.id));
      const tools = new Set(records.filter(record => record.content.kind === "tools").map(record => record.content.documentId));
      for (const view of this.state.views) {
        if (!views.has(view.id) && tools.has(view.documentId)) this.retainedToolViews.set(view.documentId, view.id);
      }
      for (const documentId of this.retainedToolViews.keys()) if (!tools.has(documentId)) this.retainedToolViews.delete(documentId);
      this.pruneClosedDocuments();
      this.publish();
    });
    this.windows.subscribe(() => {
      const activeDocumentId = this.windows.getSnapshot().ownerId;
      if (!activeDocumentId) return;
      const activeViewId = this.state.views.find(view => view.documentId === activeDocumentId)?.id ?? null;
      if (activeDocumentId !== this.metadata.activeDocumentId || activeViewId !== this.metadata.activeViewId) {
        this.metadata = { ...this.metadata, activeDocumentId, activeViewId };
        this.publish();
      }
    });
    if (!this.manager.getSnapshot().records.length) this.open({ targetId: null, draftId: "initial" }, "current");
    else if (!this.windows.getSnapshot().activeId && this.state.activeViewId && !this.manager.get(this.state.activeViewId)?.minimized) {
      this.activate(this.state.activeViewId);
    }
  }
  private snapshot(): ConversationWorkspaceLayout {
    const layout = this.manager.getSnapshot();
    return { ...this.metadata, views: layout.records.filter(record => record.content.kind === "conversation").map(asView), snap: layout.snap, snapAssistCell: layout.assist };
  }
  getSnapshot = () => this.state;
  /** Stable UI lifetimes, including documents retained only by independent tools. */
  mountedViews(): MountedConversationView[] {
    const documents = new Map(this.state.documents.map(document => [document.id, document]));
    const viewed = new Set(this.state.views.map(view => view.documentId));
    const views = this.state.views.flatMap(view => {
      const document = documents.get(view.documentId);
      return document ? [{ key: `view:${view.id}`, document, view }] : [];
    });
    const tools = new Set(this.manager.getSnapshot().records.filter(record => record.content.kind === "tools").map(record => record.content.documentId));
    return [...views, ...[...tools].flatMap(id => {
      const document = documents.get(id);
      const retained = this.retainedToolViews.get(id);
      return document && !viewed.has(id) ? [{ key: retained ? `view:${retained}` : `tools:${id}`, document }] : [];
    })];
  }
  /** Keep lightweight identity/draft memory, not a mounted application per past selection. */
  mountedDocuments() {
    const referenced = new Set(this.manager.getSnapshot().records.map(record => record.content.documentId));
    return this.state.documents.filter(document => referenced.has(document.id));
  }
  clientForConversation(ref: ConversationRef) {
    const key = conversationKey(ref);
    const document = this.mountedDocuments().find(doc => conversationKey(doc.ref) === key);
    return document ? this.documentClients.get(document.id)?.client : undefined;
  }
  prepareDocumentClient(viewId: string, client: StudioClient) {
    this.documentClients.set(this.documentFor(viewId)!.id, { client, prepared: true });
  }
  preparedDocumentClient(documentId: string) {
    const entry = this.documentClients.get(documentId);
    return entry?.prepared ? entry.client : undefined;
  }
  mountDocumentClient(documentId: string, client: StudioClient, onDocumentReleased: () => void) {
    const entry = { client, prepared: false };
    this.documentClients.set(documentId, entry);
    const mounts = this.clientMounts.get(client) ?? { users: 0 };
    this.clientMounts.set(client, mounts);
    mounts.users++;
    return () => {
      if (this.documentClients.get(documentId) === entry) this.documentClients.delete(documentId);
      // A tool-only owner and the main view have different React keys. Let the
      // incoming layout effect retain this same client before dropping our use.
      setTimeout(() => {
        if (--mounts.users > 0) return;
        this.clientMounts.delete(client);
        void client.close().catch(() => {});
        if (!this.mountedViews().some(view => view.document.id === documentId)) onDocumentReleased();
      }, 0);
    };
  }
  releasePreparedClients(keep?: (documentId: string) => boolean) {
    for (const [id, entry] of this.documentClients) {
      if (!entry.prepared || keep?.(id)) continue;
      this.documentClients.delete(id);
      void entry.client.close().catch(() => {});
    }
  }
  getDiagnostics(deep = false) {
    const referenced = new Set(this.manager.getSnapshot().records.map(record => record.content.documentId));
    return { documents: this.state.documents.length, mountedDocuments: this.mountedDocuments().length, views: this.state.views.length,
      unreferencedDocuments: this.state.documents.filter(document => !referenced.has(document.id)).length, retainedToolOwners: this.retainedToolViews.size,
      listeners: this.listeners.size, ...this.hosts.getDiagnostics(deep) };
  }
  enablePersistence() { this.persistenceEnabled = true; }
  subscribe = (listener: () => void) => { this.listeners.add(listener); return () => { this.listeners.delete(listener); }; };
  batch<T>(fn: () => T): T {
    this.batchDepth++;
    try {
      return fn();
    } finally {
      this.batchDepth--;
      if (this.batchDepth === 0 && this.dirty) {
        const save = this.dirtySave;
        this.dirty = false;
        this.dirtySave = false;
        this.publish(save);
      }
    }
  }
  private publish(save = true) {
    this.state = this.snapshot();
    if (this.batchDepth > 0) {
      this.dirty = true;
      this.dirtySave ||= save;
      return;
    }
    this.releasePreparedClients(id => this.manager.getSnapshot().records.some(record => record.content.documentId === id));
    for (const listener of this.listeners) listener();
    if (!save || this.demo || !this.persistenceEnabled) return;
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.flush(), 200);
  }
  private pruneClosedDocuments() {
    if (!this.closedDocuments.size) return;
    const referenced = new Set(this.manager.getSnapshot().records.map(record => record.content.documentId));
    const removeIds = new Set<string>();
    for (const docId of this.closedDocuments) {
      if (referenced.has(docId)) continue;
      this.closedDocuments.delete(docId);
      this.actions.delete(docId);
      removeIds.add(docId);
    }
    if (removeIds.size > 0 && this.metadata.documents.some(doc => removeIds.has(doc.id))) {
      this.metadata = {
        ...this.metadata,
        documents: this.metadata.documents.filter(doc => !removeIds.has(doc.id)),
      };
    }
  }
  flush = () => {
    clearTimeout(this.timer); this.timer = undefined;
    if (this.demo || !this.persistenceEnabled) return;
    const windowLayout = this.manager.getSnapshot();
    const open = new Set(windowLayout.records.map(record => record.content.documentId));
    const documents = this.metadata.documents.filter(doc => open.has(doc.id)).map(({ page, pagePhase, route, initialWorkspaceId, ...doc }) => {
      const ref = { ...doc.ref };
      const persistentDraft = ref.draftId !== undefined && (this.draftPresence(ref.targetId, ref.draftId)
        || (this.restoredDraftDocuments.has(doc.id) && !sessionComposerDraftBook(ref.targetId, false).hydrated));
      if (!persistentDraft) delete ref.noContextFiles;
      return { ...doc, ref, ...(ref.sessionId || ref.historyId || persistentDraft ? {} : { title: isZh() ? "新对话" : "New conversation" }) };
    });
    const docById = new Map(documents.map(doc => [doc.id, doc]));
    const records = windowLayout.records.flatMap((record): WorkbenchWindow[] => {
      const doc = docById.get(record.content.documentId);
      if (!doc) return [];
      if (record.content.kind === "tools" && !doc.ref.sessionId && !doc.ref.historyId) return [];
      return [record.content.kind === "conversation" ? { ...record, title: doc.title } : record];
    });
    const recordIds = new Set(records.map(record => record.id));
    const state = { ...this.metadata, documents, windowLayout: { ...windowLayout, records, snap: cleanSnap(windowLayout.snap, recordIds), assist: null }, focus: this.windows.checkpoint() };
    try { this.storage?.setItem(WORKSPACE_STORAGE_KEY, JSON.stringify(state)); } catch {}
  };
  documentFor(viewId: string | null): ConversationDocument | undefined {
    return this.state.documents.find(doc => doc.id === this.manager.get(viewId ?? "")?.content.documentId);
  }
  viewFor(ref: ConversationRef) {
    const record = this.state.documents.find(doc => conversationKey(doc.ref) === conversationKey(ref));
    return this.state.views.find(view => view.documentId === record?.id);
  }
  actionFor(id: string) { return this.actions.get(id); }
  takeAction(id: string) { const value = this.actions.get(id); this.actions.delete(id); return value; }
  setDeletionNotice = (notice: ConversationWorkspaceStore["deletionNotice"]) => {
    this.deletionNotice = notice;
    this.publish(false);
  };
  removeSessionViews(
    targetId: string | null,
    workspaceId: string | undefined,
    identities: ReadonlySet<string>,
    draftTitle: string,
    keepPageDocument?: string,
  ) {
    const documents = this.metadata.documents.filter(({ ref }) => ref.targetId === targetId
      && (!workspaceId || !ref.workspaceId || ref.workspaceId === workspaceId) && (
      this.demo ? identities.has(ref.previewThreadId ?? "")
        : identities.has(ref.sessionId ?? "") || identities.has(ref.historyId ?? "") || identities.has(ref.threadId ?? "")
          || (!ref.sessionId && identities.has(ref.draftId ?? ""))
    ));
    if (documents.length === 0) return;
    this.batch(() => {
      const ids = new Set(documents.map(document => document.id));
      const active = documents.find(document => document.id === this.metadata.activeDocumentId);
      if (active && active.id === keepPageDocument) {
        this.updateDocument(active.id, {
          ref: { targetId, workspaceId: active.ref.workspaceId ?? workspaceId, draftId: createDraftId(), ...(this.demo ? { previewProjectId: active.ref.previewProjectId, previewThreadId: "t0" } : {}) },
          title: draftTitle,
        });
        ids.delete(active.id);
      } else if (active) {
        this.open({ targetId, workspaceId: active.ref.workspaceId ?? workspaceId, draftId: createDraftId() }, "current", undefined, draftTitle);
      }
      for (const view of this.state.views) {
        if (ids.has(view.documentId)) this.close(view.id);
      }
      for (const id of ids) this.closedDocuments.add(id);
      this.pruneClosedDocuments();
      this.publish();
    });
  }
  removeProjectViews(targetId: string | null, workspaceId: string, nextWorkspaceId: string | undefined) {
    const ids = new Set(this.metadata.documents
      .filter(({ ref }) => ref.targetId === targetId && ref.workspaceId === workspaceId)
      .map(document => document.id));
    if (ids.size === 0) return;
    this.batch(() => {
      if (this.metadata.activeDocumentId && ids.has(this.metadata.activeDocumentId)) {
        const survivor = this.state.views.find(view => !ids.has(view.documentId) && !view.minimized);
        if (survivor) this.focus(survivor.id);
        else this.open({ targetId, workspaceId: nextWorkspaceId, draftId: nextWorkspaceId ? createDraftId() : "initial" });
      }
      for (const view of this.state.views) if (ids.has(view.documentId)) this.close(view.id);
      for (const id of ids) this.closedDocuments.add(id);
      this.pruneClosedDocuments();
      this.publish();
    });
  }
  recordPreviewDeletion(ids: readonly string[]) {
    this.deletedPreviewSessions = new Set([...this.deletedPreviewSessions, ...ids]);
    this.publish(false);
  }
  requestPath(ref: ConversationRef, request: PathRequest, title?: string) {
    const view = this.openFromDirectory(ref, title);
    if (!view) return null;
    const document = this.documentFor(view)!;
    this.actions.set(document.id, { id: createDraftId(), kind: "path", request });
    this.publish(false);
    return view;
  }
  requestDirectoryAction(ref: ConversationRef, title: string, target: ActionRow, action: RowAction) {
    const view = this.openFromDirectory(ref, title);
    if (!view) return null;
    this.actions.set(this.documentFor(view)!.id, { id: createDraftId(), kind: "directory", target, action });
    this.publish(false);
    return view;
  }
  requestAction(ref: ConversationRef, entry: SessionHistoryEntry, kind: ConversationActionKind) {
    if (this.isArchiving(ref)) return;
    const viewId = this.open(ref), document = this.documentFor(viewId)!;
    this.actions.set(document.id, { id: createDraftId(), kind, entry, workspaceId: ref.workspaceId! });
    this.publish(false);
  }
  setGeometry(workbench: Rect, canvas: Rect) {
    const prev = this.geometry;
    const changed = prev.workbench.x !== workbench.x || prev.workbench.y !== workbench.y || prev.workbench.width !== workbench.width || prev.workbench.height !== workbench.height
      || prev.canvas.x !== canvas.x || prev.canvas.y !== canvas.y || prev.canvas.width !== canvas.width || prev.canvas.height !== canvas.height;
    if (changed) this.manager.geometry = { workbench, canvas };
    if (this.legacyCoordinates && canvas.width && canvas.height) {
      this.legacyCoordinates = false;
      this.metadata = { ...this.metadata, coordinateVersion: 1 };
      this.manager.transaction(() => { for (const record of this.manager.getSnapshot().records) {
        const rect = clampFloat(record.rect, { width: canvas.width, height: canvas.height }, 280);
        this.manager.patch(record.id, { rect: { ...rect, x: rect.x + canvas.x - workbench.x, y: rect.y + canvas.y - workbench.y } });
      } });
      this.publish(true);
    } else if (changed) this.publish(false);
  }
  activate(id: string) {
    const record = this.manager.get(id);
    if (record?.placement === "docked") this.hosts.existing(record.content.documentId)?.tools?.store.dispatch({ type: "open", panel: conversationPanelId(id) });
    this.manager.activate(id);
  }
  dockPanel(id: string, target: DockTarget) {
    const record = this.manager.get(id);
    if (!record) return;
    const tools = this.hosts.existing(record.content.documentId)?.tools;
    if (!tools) { this.pendingDock.set(id, target); return; }
    tools.store.dispatch({ type: "move", panels: [conversationPanelId(id)], target });
    if (target.region === "left") this.shared({ sidebarVisible: true });
    if (target.region === "bottom" && this.state.bottomHeight < 360) this.shared({ bottomHeight: 360 });
    this.manager.activate(id);
  }
  attachPendingDock(documentId: string) {
    const view = this.state.views.find(view => view.documentId === documentId);
    const target = view && this.pendingDock.get(view.id);
    if (!view || !target) return;
    this.pendingDock.delete(view.id);
    this.dockPanel(view.id, target);
  }
  focus(id: string) { this.activate(id); globalThis.window?.dispatchEvent(new CustomEvent("omp:conversation-focus", { detail: id })); }
  isWindowed() { return this.manager.hasVisibleConversationFloat(); }
  /** The main area holds no conversation: every conversation is in a window. Tool windows do not count. */
  allWindowed = () => this.state.views.length > 0 && !this.state.views.some(view => view.placement === "main");
  showsWindowTabs = () => this.allWindowed() || this.state.views.some(view =>
    view.placement === "float" && view.maximized && conversationVisible(view, this.state));
  /** A small window or a tool can take focus without changing the conversation underneath it. */
  frontCanvasView() {
    const layers = this.state.views.filter(view => isCanvasView(view) && conversationVisible(view, this.state));
    if (layers.length < 2) return layers[0];
    return this.recentViews(layers)[0];
  }
  /** Conversation views, most recently focused first. */
  recentViews(views = this.state.views) {
    const recent = this.windows.recentIds();
    const rank = (view: ConversationView) => { const index = recent.indexOf(`conversation:${view.id}`); return index < 0 ? recent.length : index; };
    return [...views].sort((first, second) => rank(first) - rank(second));
  }
  /** A new draft window that keeps the owner's project and connection (the active conversation by default). */
  openNewWindow(owner = this.state.documents.find(doc => doc.id === this.state.activeDocumentId), options?: { noContextFiles?: boolean }) {
    return this.open({ targetId: owner?.ref.targetId ?? null, workspaceId: owner?.ref.workspaceId, previewProjectId: owner?.ref.previewProjectId,
      sessionKind: owner?.ref.sessionKind, agentWorkspaceId: owner?.ref.agentWorkspaceId,
      draftId: createDraftId(), ...(options?.noContextFiles ? { noContextFiles: true } : {}) }, "float", this.nextWindowRect());
  }
  /** /new changes this view's conversation, retaining its window and workspace tools. */
  startDraftInView(viewId: string, transfer?: (previousDocumentId: string, documentId: string) => void, title?: string, options?: { noContextFiles?: boolean }): string {
    return this.batch(() => {
      const owner = this.documentFor(viewId)!;
      const tools = this.hosts.existing(owner.id)?.tools?.store;
      const ref: ConversationRef = { targetId: owner.ref.targetId, workspaceId: owner.ref.workspaceId ?? tools?.getSnapshot().scope.project ?? undefined,
        sessionKind: owner.ref.sessionKind, agentWorkspaceId: owner.ref.agentWorkspaceId, draftId: createDraftId(), ...(options?.noContextFiles ? { noContextFiles: true } : {}), ...(this.demo ? { previewProjectId: owner.ref.previewProjectId } : {}) };
      tools?.prepareDraft(conversationDockScope(ref, ref.draftId!, this.demo), tools.newDraftLayout());
      this.updateDocument(owner.id, { toolsTransferred: true });
      this.activate(viewId);
      const id = this.open(ref, "current", undefined, title);
      transfer?.(owner.id, this.manager.get(id)!.content.documentId);
      return id;
    });
  }
  nextWindowRect(size = { width: 720, height: 620 }): Rect {
    const { canvas, workbench } = this.geometry;
    const width = Math.min(size.width, canvas.width), height = Math.min(size.height, canvas.height);
    const count = this.manager.getSnapshot().records.filter(record => record.placement === "float" && !record.minimized).length;
    const offset = count % 5 * 24;
    return clampFloat({ x: canvas.x - workbench.x + (canvas.width - width) / 2 + offset, y: canvas.y - workbench.y + Math.min(64, (canvas.height - height) / 2) + offset, width, height }, { width: workbench.width, height: workbench.height }, 280);
  }
  isArchiving(ref: ConversationRef) {
    return this.archives.get(ref.targetId)?.isPending(ref) ?? false;
  }
  openFromDirectory(ref: ConversationRef, title?: string): string | null {
    if (this.isArchiving(ref)) return null;
    const finish = sessionSwitchPerformance.span("switch.dispatch");
    try {
      if (this.isWindowed() && !this.viewFor(ref)) return this.open(ref, "float", this.nextWindowRect(), title);
      return this.open(ref, "main", undefined, title);
    } finally { finish(); }
  }
  open(ref: ConversationRef, placement: "current" | "main" | "float" = "current", rect?: Rect, title?: string): string {
    return this.batch(() => {
      if (ref.workspaceId === CHAT_WORKSPACE_ID) ref = { ...ref, sessionKind: "chat" };
      if (this.demo && ref.draftId && ref.draftId !== "initial") ref = { ...ref, previewThreadId: "t0", previewProjectId: ref.workspaceId ?? this.documentFor(this.state.activeViewId)?.ref.previewProjectId };
      const key = conversationKey(ref);
      // Only the startup document defers to startupPage; an explicit open reveals the conversation, including cached documents.
      const found = this.state.documents.find(doc => conversationKey(doc.ref) === key);
      const route = !found && ref.draftId === "initial" ? undefined : ("workbench" as const);
      let document: ConversationDocument;
      if (!found) {
        document = { id: createDraftId(), ref, title: title ?? (isZh() ? "新对话" : "New conversation"), route };
        this.metadata = { ...this.metadata, documents: [...this.metadata.documents, document] };
      } else if (found.route !== route || (title !== undefined && found.title !== title)) {
        document = { ...found, route, ...(title !== undefined ? { title } : {}) };
        this.metadata = { ...this.metadata, documents: this.metadata.documents.map(doc => doc.id === found.id ? document : doc) };
      } else {
        document = found;
      }
      this.closedDocuments.delete(document.id);
      const existing = this.state.views.find(view => view.documentId === document.id);
      if (existing) {
        if (title !== undefined) this.manager.patch(existing.id, { title: document.title });
        if (placement === "float" && existing.placement === "main") this.float(existing.id, rect);
        if (placement !== "float" && existing.placement === "main" && existing.id === this.state.activeViewId && !existing.minimized) this.activate(existing.id);
        else this.focus(existing.id);
        this.publish();
        return existing.id;
      }
      // A minimized view is not "current": reusing it would swap out a conversation the user only put away.
      const current = placement === "main" ? this.state.views.find(view => view.placement === "main")
        : placement === "current" ? this.state.views.find(view => view.id === this.state.activeViewId && !view.minimized) : undefined;
      if (current) {
        this.hosts.captureViewReading(current.id);
        this.manager.patch(current.id, { content: { kind: "conversation", documentId: document.id }, title: document.title, minimized: false });
        this.activate(current.id);
        this.publish();
        return current.id;
      }
      const id = createDraftId();
      this.manager.register({ id, content: { kind: "conversation", documentId: document.id }, title: document.title, placement: placement === "float" ? "float" : "main", pin: "none", minimum: WINDOW_MINIMUM, rect: rect ?? { x: 40, y: 40, width: 640, height: 560 }, minimized: false, maximized: false });
      this.activate(id);
      this.publish();
      return id;
    });
  }
  updateDocument(id: string, patch: Partial<Pick<ConversationDocument, "ref" | "title" | "projectName" | "route" | "page" | "pagePhase" | "toolsTransferred">>) {
    const current = this.metadata.documents.find(doc => doc.id === id);
    if (!current || !documentPatchChanged(current, patch)) return;
    this.batch(() => {
      const next = { ...current, ...patch };
      // Reassigning a draft is distinct from selecting another document in the same view.
      const { ref } = current;
      if (patch.ref && ref.draftId && !ref.sessionId && !ref.historyId && (ref.targetId !== next.ref.targetId
        || (ref.workspaceId !== undefined && ref.workspaceId !== next.ref.workspaceId)
        || (ref.sessionKind !== "chat" && next.ref.sessionKind === "chat") || next.ref.sessionId || next.ref.historyId)) {
        sessionComposerDraftBook(ref.targetId, this.demo).clearWorktreeIntent(ref.draftId === "initial" ? id : ref.draftId);
      }
      // A first submission can adopt a newly created worktree. Its in-flight
      // prompt still belongs to this draft, including the original dispatcher.
      const adoptingDraft = current.ref.draftId && !current.ref.sessionId && patch.ref?.sessionId && current.ref.draftId === patch.ref.draftId;
      if (!adoptingDraft && patch.ref && current.ref.sessionKind === patch.ref.sessionKind && current.initialWorkspaceId === undefined && current.ref.workspaceId !== undefined && current.ref.workspaceId !== patch.ref.workspaceId) {
        next.initialWorkspaceId = current.ref.workspaceId;
      }
      const view = this.state.views.find(view => view.documentId === id);
      if (view && patch.ref && (next.ref.targetId !== current.ref.targetId || conversationDocumentMemoryKey(next) !== conversationDocumentMemoryKey(current))) {
        this.hosts.captureViewReading(view.id);
      }
      this.metadata = { ...this.metadata, documents: this.metadata.documents.map(doc => doc.id === id ? next : doc) };
      if (view && patch.title !== undefined) this.manager.patch(view.id, { title: patch.title });
      this.publish();
    });
  }
  close(id: string) {
    this.pendingDock.delete(id);
    const record = this.manager.get(id);
    if (record) {
      if (record.content.kind === "conversation") {
        this.hosts.captureViewReading(id);
        this.closedDocuments.add(record.content.documentId);
      }
      this.hosts.existing(record.content.documentId)?.tools?.store.removeConversationPanel(id);
    }
    this.manager.remove(id); this.pruneClosedDocuments(); this.settleActive();
  }
  discardDraft(documentId: string) {
    this.batch(() => {
      for (const record of this.manager.getSnapshot().records.filter(record => record.content.documentId === documentId)) this.close(record.id);
      this.closedDocuments.add(documentId);
      this.pruneClosedDocuments();
      this.publish();
    });
  }
  /** Nothing visible is left: minimized conversations stay (and keep the shared chrome); only an empty workspace starts a new conversation. */
  private settleActive() {
    if (this.windows.getSnapshot().activeId || this.manager.getSnapshot().records.some(record => !record.minimized)) return;
    const next = this.recentViews()[0];
    if (!next) { this.open({ targetId: null, draftId: createDraftId() }); return; }
    if (next.documentId === this.metadata.activeDocumentId && next.id === this.metadata.activeViewId) return;
    this.metadata = { ...this.metadata, activeDocumentId: next.documentId, activeViewId: next.id };
    this.publish();
  }
  float(id: string, rect?: Rect, native = false) {
    const record = this.manager.get(id);
    if (record?.placement === "docked") this.hosts.existing(record.content.documentId)?.tools?.store.removeConversationPanel(id);
    this.manager.transaction(() => { this.manager.float(id, rect, native); this.manager.patch(id, { pin: native ? "window" : record?.pin === "window" || record?.pin === "topmost" ? "none" : record?.pin ?? "none" }); });
    this.activate(id);
  }
  dock(id: string) {
    const record = this.manager.get(id);
    if (record?.placement === "docked") this.hosts.existing(record.content.documentId)?.tools?.store.removeConversationPanel(id);
    this.manager.transaction(() => {
      for (const record of this.manager.getSnapshot().records) if (record.placement === "main" && record.id !== id) {
        this.hosts.captureViewReading(record.id);
        this.manager.remove(record.id);
      }
      this.manager.float(id);
      this.manager.patch(id, { placement: "main", pin: "none" });
    });
    this.activate(id);
  }
  setPin(id: string, pin: DockPinMode) {
    this.manager.setPin(id, pin);
  }
  setWindow(id: string, patch: Partial<Pick<ConversationView, "rect" | "nativeRect" | "minimized" | "maximized">>) {
    if (patch.minimized) this.hosts.captureViewReading(id);
    this.manager.transaction(() => {
      if (patch.rect) this.manager.float(id, patch.rect);
      if (patch.minimized) this.manager.minimize(id);
      else if (patch.minimized === false) this.manager.activate(id);
      this.manager.patch(id, { ...(patch.nativeRect ? { nativeRect: patch.nativeRect } : {}), ...(patch.maximized !== undefined ? { maximized: patch.maximized } : {}) });
    });
    if (patch.minimized) this.settleActive();
  }
  snapCell(id: string) { return this.manager.cell(id); }
  snapView(id: string, template: SnapTemplate, cell: number) { this.manager.snap(id, { template, cell }); }
  resizeSnap(geometry: SnapRatios | SnapNode) { const snap = this.manager.getSnapshot().snap; if (snap) this.manager.resize("columns" in geometry ? snapTree(snap.template, geometry) : geometry); }
  dismissSnapAssist() { this.manager.dismissAssist(); }
  shared(patch: Partial<Pick<ConversationWorkspaceLayout, "sidebarWidth" | "sidebarVisible" | "panelWidth" | "bottomHeight" | "railCollapsed">>) {
    if (Object.entries(patch).every(([key, value]) => this.metadata[key as keyof WorkspaceMetadata] === value)) return;
    this.metadata = { ...this.metadata, ...patch }; this.publish();
  }
}
