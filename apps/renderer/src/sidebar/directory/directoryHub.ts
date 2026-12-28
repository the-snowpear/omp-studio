import { CHAT_WORKSPACE_ID, type SessionId, type StudioClient, type WorkspaceId } from "@omp-studio/client-contract";
import { sessionComposerDraftBook, type ComposerDraftBook } from "../../composer/draftStore";
import type { Outbox } from "../../composer/outbox";
import { translate, type Locale } from "../../i18n";
import { registerRendererResource } from "../../rendererResources";
import { DEFAULT_APP_SETTINGS, type CompletionRetention } from "../../settings/appSettings";
import { ensureSelectedSessionActive } from "../../sessionLifecycle";
import type { TargetRegistry } from "../../workspaces/ExecutionTargets";
import { buildRemoteHostBadge } from "../../workspaces/remoteHostBadge";
import { unifiedProjectKey } from "../../workspaces/unifiedProjects";
import type { SidebarProjectList } from "../expandMemory";
import { forkTreeMemory, type ForkTreeMemory } from "../forkTree";
import { projectKey } from "./identity";
import { flatProjectRows, type ProjectDirectoryStore } from "./projectStore";
import { compareId, INITIAL_FAMILY_LIMIT } from "./sorting";
import { TargetDirectoryController, type DirectoryClient } from "./targetController";
import type {
  DirectoryAction, DirectoryActionHandlers, DirectoryActionTarget, DirectoryCatalog, DirectoryProject, FlatDirectoryItem,
  ProjectDirectoryProjection, ProjectScope, SessionScope, TargetId,
} from "./types";

type Listener = () => void;

/** Shared read surface only. Preview has its own stores and never receives a client. */
export abstract class DirectoryCollection {
  private completionRetention = DEFAULT_APP_SETTINGS.completionRetention;
  private readonly stores = new Map<string, ProjectDirectoryStore>();
  private readonly subscriptions = new Map<string, () => void>();
  private readonly listeners = new Set<Listener>();
  private readonly clockListeners = new Set<Listener>();
  private ordered: readonly string[] = [];
  private snapshot: readonly ProjectDirectoryProjection[] = [];
  private flat: readonly FlatDirectoryItem[] | undefined;
  private batchDepth = 0;
  private dirty = false;
  private timestamp: number;
  private readonly timer: ReturnType<typeof setInterval>;
  private readonly unregister: () => void;
  private layout: SidebarProjectList | undefined;
  private offLayout: (() => void) | undefined;
  protected disposed = false;

  constructor(protected readonly now: () => number = Date.now) {
    this.timestamp = now();
    this.timer = setInterval(() => {
      this.timestamp = now();
      this.applyRetention(this.timestamp);
      this.tick();
      for (const listener of this.clockListeners) listener();
    }, 30_000);
    this.unregister = registerRendererResource("stores", () => ({
      directoryProjects: this.stores.size,
      directorySessions: [...this.stores.values()].reduce((sum, store) => sum + store.catalogSize, 0),
      directorySubscribers: this.listeners.size + this.clockListeners.size,
    }));
  }

  setCompletionRetention(retention: CompletionRetention) {
    if (retention === this.completionRetention) return;
    // Settle the old policy too: the deadline can fall between clock ticks.
    const now = this.now();
    this.applyRetention(now);
    this.completionRetention = retention;
    this.applyRetention(now);
  }

  private applyRetention(now: number) {
    if (this.completionRetention === "10m") this.batch(() => this.expireCompletions(now - 10 * 60_000));
  }

  protected abstract expireCompletions(cutoff: number): void;
  protected tick() {}
  getSnapshot = () => this.snapshot;
  getRows = () => this.flat ??= this.snapshot.flatMap(flatProjectRows);
  getTime = () => this.timestamp;
  subscribe = (listener: Listener) => {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  };
  subscribeClock = (listener: Listener) => {
    this.clockListeners.add(listener);
    return () => { this.clockListeners.delete(listener); };
  };
  getProject(targetId: TargetId, workspaceId: WorkspaceId) {
    return this.stores.get(projectKey(targetId, workspaceId));
  }

  private layoutKey(store: ProjectDirectoryStore) {
    return store.workspaceId === CHAT_WORKSPACE_ID || store.getSnapshot().headerRow.capabilities.source === "preview"
      ? store.workspaceId : unifiedProjectKey(store.targetId, store.workspaceId);
  }

  bindLayout(layout: SidebarProjectList) {
    this.offLayout?.();
    this.layout = layout;
    this.offLayout = layout.subscribe(this.syncLayout);
    this.syncLayout();
  }

  private syncLayout = () => this.batch(() => {
    if (!this.layout) return;
    const { expanded, limits } = this.layout.snapshot();
    for (const store of this.stores.values()) {
      const key = this.layoutKey(store);
      store.setExpanded(expanded.has(key), limits[key] ?? INITIAL_FAMILY_LIMIT);
    }
  });

  toggle(store: ProjectDirectoryStore) {
    if (this.layout) this.layout.toggle(this.layoutKey(store));
    else store.setExpanded(!store.getSnapshot().headerRow.expanded);
  }

  loadMore(store: ProjectDirectoryStore) {
    if (this.layout) this.layout.showMore(this.layoutKey(store));
    else store.loadMore();
  }

  protected arrange(stores: readonly ProjectDirectoryStore[]) {
    const keys = stores.map(store => projectKey(store.targetId, store.workspaceId));
    const keep = new Set(keys);
    for (const [key, off] of this.subscriptions) if (!keep.has(key)) {
      off();
      this.subscriptions.delete(key);
      this.stores.delete(key);
    }
    stores.forEach((store, index) => {
      const key = keys[index]!;
      if (this.stores.get(key) === store) return;
      this.subscriptions.get(key)?.();
      this.stores.set(key, store);
      this.subscriptions.set(key, store.subscribe(() => this.publish()));
    });
    this.ordered = keys;
    this.syncLayout();
    this.publish();
  }

  /** A worktree handoff changes two independent stores in a single publication. */
  protected batch = (update: () => void) => {
    this.batchDepth++;
    try { update(); }
    finally {
      this.batchDepth--;
      if (!this.batchDepth && this.dirty) this.publish();
    }
  };

  private publish() {
    if (this.batchDepth) { this.dirty = true; return; }
    this.dirty = false;
    const next = this.ordered.map(key => this.stores.get(key)!.getSnapshot());
    if (next.length === this.snapshot.length && next.every((value, i) => value === this.snapshot[i])) return;
    this.snapshot = next;
    this.flat = undefined;
    for (const listener of this.listeners) listener();
  }

  dispose() {
    this.disposed = true;
    clearInterval(this.timer);
    this.offLayout?.();
    this.unregister();
    for (const off of this.subscriptions.values()) off();
    this.subscriptions.clear();
    this.stores.clear();
    this.listeners.clear();
    this.clockListeners.clear();
    this.ordered = [];
    this.snapshot = [];
    this.flat = undefined;
  }
}

type Inventory = Pick<TargetRegistry, "getInventorySnapshot" | "subscribeInventory" | "listConnectedTargets" | "readyClient">;
export type DirectoryFocus = ProjectScope & { sessionId?: SessionId; draftId?: string };
export interface DirectoryHubOptions {
  readonly targets: Inventory;
  readonly language: Locale;
  readonly connect?: (id: string) => Promise<void>;
  readonly actions?: DirectoryActionHandlers;
  /** In-memory, data-only checkpoint while the real workspace is parked. */
  readonly retained?: Map<string, DirectoryCatalog>;
  readonly now?: () => number;
  readonly memory?: ForkTreeMemory;
  readonly draftBook?: (targetId: TargetId) => ComposerDraftBook;
  readonly outbox?: (targetId: TargetId) => Pick<Outbox, "subscribe" | "read"> | undefined;
}

export class ConversationDirectoryHub extends DirectoryCollection {
  private readonly controllers = new Map<TargetId, TargetDirectoryController>();
  private readonly offInventory: () => void;
  readonly memory: ForkTreeMemory;
  private language: Locale;
  private focused: DirectoryFocus | undefined;
  private foreground = true;
  private navigation = 0;
  private waitingForInventory: (() => void) | undefined;

  constructor(private readonly options: DirectoryHubOptions) {
    super(options.now);
    this.language = options.language;
    this.memory = options.memory ?? forkTreeMemory(false);
    this.offInventory = options.targets.subscribeInventory(this.syncInventory);
    this.syncInventory();
  }

  getTarget(targetId: TargetId) { return this.controllers.get(targetId); }

  private syncInventory = () => this.batch(() => {
    const { targets } = this.options;
    const { inventory, targetCatalogs } = targets.getInventorySnapshot();
    const connected = new Map(targets.listConnectedTargets().map(target => [target.targetId, target]));
    const profiles = new Map(inventory.profiles.map(profile => [profile.id, profile]));
    for (const [id, target] of this.controllers) if (id !== null && !profiles.has(id)) {
      target.dispose();
      this.controllers.delete(id);
    }
    const projects: DirectoryProject[] = [];
    for (const targetId of [null, ...profiles.keys()]) {
      const profile = targetId === null ? undefined : profiles.get(targetId);
      const targetKind = targetId === null ? "local" : profile?.kind ?? "ssh";
      let controller = this.controllers.get(targetId);
      if (!controller) {
        const outbox = this.options.outbox?.(targetId);
        controller = new TargetDirectoryController(targetId, {
          targetKind, language: this.language, memory: this.memory, now: this.now, batch: this.batch,
          book: this.options.draftBook?.(targetId) ?? sessionComposerDraftBook(targetId, false),
          ...(outbox && { outbox }),
        });
        this.controllers.set(targetId, controller);
      } else controller.setTargetKind(targetKind);
      const link = connected.get(targetId);
      if (!link) controller.disconnect();
      const model = targetCatalogs.get(targetId);
      const current = new Map<WorkspaceId, DirectoryProject>();
      const badge = profile && buildRemoteHostBadge(profile, inventory.statuses.find(item => item.id === targetId), this.language === "zh");
      if (targetId === null && model?.chatWorkspaceId) {
        current.set(model.chatWorkspaceId, {
          targetId, targetKind, workspaceId: model.chatWorkspaceId, name: translate(this.language, "pureChat.group"),
        });
      }
      for (const row of profile?.workspaces ?? []) {
        const workspaceId = row.workspaceId as WorkspaceId;
        current.set(workspaceId, { targetId, targetKind, workspaceId, name: row.name, root: row.root });
      }
      for (const row of model?.workspaces ?? []) {
        if (!link && profile?.workspaces && !current.has(row.workspaceId) && !controller.getProject(row.workspaceId)?.hasCatalog
          && !this.options.retained?.has(projectKey(targetId, row.workspaceId))) continue;
        current.set(row.workspaceId, {
          targetId, targetKind, workspaceId: row.workspaceId, name: row.name,
          ...(row.root && { root: row.root }), ...(row.unavailable && { unavailable: true }),
        });
      }
      for (const id of controller.projects.keys()) if (!current.has(id)) controller.removeProject(id);
      for (const project of current.values()) {
        const store = controller.project(badge ? { ...project, badge } : project);
        const key = projectKey(targetId, project.workspaceId);
        const cached = this.options.retained?.get(key);
        if (!store.hasCatalog && cached) {
          controller.restoreCached(store, cached);
          this.options.retained?.delete(key);
        }
        if (this.focused?.targetId === targetId && this.focused.workspaceId === project.workspaceId) {
          if (this.foreground) controller.setFocused(project.workspaceId, this.focused.sessionId);
          store.setActive(this.focused.sessionId, this.focused.draftId, true);
        }
        projects.push(project);
      }
      if (link) void controller.connect(link.client, link.generation);
    }
    projects.sort((a, b) => Number(b.workspaceId === CHAT_WORKSPACE_ID) - Number(a.workspaceId === CHAT_WORKSPACE_ID)
      || a.name.localeCompare(b.name) || compareId(projectKey(a.targetId, a.workspaceId), projectKey(b.targetId, b.workspaceId)));
    this.arrange(projects.map(project => this.controllers.get(project.targetId)!.getProject(project.workspaceId)!));
  });

  setLanguage(language: Locale) {
    if (this.disposed || language === this.language) return;
    this.language = language;
    this.batch(() => {
      for (const controller of this.controllers.values()) controller.setLanguage(language);
      this.syncInventory();
    });
  }

  setFocused(ref?: DirectoryFocus) {
    this.cancelNavigation();
    if (this.focused && (this.focused.targetId !== ref?.targetId || this.focused.workspaceId !== ref?.workspaceId)) {
      const { targetId, workspaceId } = this.focused;
      const target = this.controllers.get(targetId);
      target?.setFocused();
      target?.getProject(workspaceId)?.setActive();
    }
    this.focused = ref;
    if (!ref) return;
    const target = this.controllers.get(ref.targetId);
    if (this.foreground) target?.setFocused(ref.workspaceId, ref.sessionId);
    target?.getProject(ref.workspaceId)?.setActive(ref.sessionId, ref.draftId, true);
  }

  /** Losing OS focus keeps the selected row highlighted, but a turn that
   * finishes while the operator is elsewhere is still unread. */
  setWindowFocused(foreground: boolean) {
    if (this.foreground === foreground) return;
    this.foreground = foreground;
    if (!this.focused) return;
    const { targetId, workspaceId, sessionId } = this.focused;
    const target = this.controllers.get(targetId);
    if (foreground) target?.setFocused(workspaceId, sessionId);
    else target?.setFocused();
  }

  markViewed(ref: SessionScope) { this.controllers.get(ref.targetId)?.markViewed(ref.workspaceId, ref.sessionId); }
  tombstone(ref: SessionScope) { this.controllers.get(ref.targetId)?.tombstone(ref.workspaceId, ref.sessionId); }
  restore(ref: SessionScope) { return this.controllers.get(ref.targetId)?.restore(ref.workspaceId, ref.sessionId); }

  protected override expireCompletions(cutoff: number) {
    for (const target of this.controllers.values()) target.expireCompletions(cutoff);
  }

  protected override tick() {
    for (const target of this.controllers.values()) target.tick();
  }

  cancelNavigation() {
    this.navigation++;
    this.waitingForInventory?.();
  }

  /** connect() completes transport synchronization before React commits its
   * inventory. Wait for that publication instead of racing it with a lookup. */
  private async committedLink(targetId: TargetId) {
    const { targets } = this.options;
    const read = () => targets.listConnectedTargets().find(item => item.targetId === targetId);
    if (!read()) await new Promise<void>(resolve => {
      const done = () => {
        off();
        this.waitingForInventory = undefined;
        resolve();
      };
      const off = targets.subscribeInventory(() => {
        const status = targets.getInventorySnapshot().inventory.statuses.find(item => item.id === targetId);
        if (read() || !status || status.state === "failed" || status.state === "disconnected") done();
      });
      this.waitingForInventory = done;
    });
    return read();
  }

  owns(target: DirectoryActionTarget) {
    const row = this.getProject(target.targetId, target.workspaceId)?.getRow(target.rowKey);
    return !this.disposed && !!row && "capabilities" in row && row.capabilities === target.capabilities
      && row.historyId === target.historyId && row.sessionId === target.sessionId && row.threadId === target.threadId
      && row.draftId === target.draftId && row.leafId === target.leafId;
  }

  async reconnect(targetId: string) {
    if (this.disposed || !this.options.connect) return false;
    await this.options.connect(targetId);
    if (this.disposed) return false;
    await this.options.targets.readyClient(targetId);
    return !this.disposed;
  }

  /** Navigation opens its own prepared document context, which must not be
   * closed by the short-lived command dispatcher. */
  async route(action: DirectoryAction, target: DirectoryActionTarget,
    run: (client: StudioClient, current: () => boolean) => Promise<boolean>): Promise<boolean> {
    const { targetId, workspaceId, rowKey, capabilities } = target;
    const owner = this.controllers.get(targetId);
    if (!owner || capabilities.source !== "real" || this.disposed) return false;
    const opening = action === "open";
    if (opening) this.cancelNavigation();
    const navigation = this.navigation;
    const current = () => !this.disposed && this.controllers.get(targetId) === owner
      && (!opening || navigation === this.navigation);
    if (!owner.connected) {
      if (!opening || targetId === null || !this.options.connect) return false;
      await this.options.connect(targetId);
      if (!current()) return false;
    }
    const client = await this.options.targets.readyClient(targetId);
    if (!current()) return false;
    if (!owner.connected && opening) {
      const link = await this.committedLink(targetId);
      if (!current() || !link || client !== link.client) return false;
      await owner.connect(client, link.generation);
    }
    const row = this.getProject(targetId, workspaceId)?.getRow(rowKey);
    if (!current() || !row || !("capabilities" in row) || client !== owner.client
      || row.sessionId !== target.sessionId || row.historyId !== target.historyId || row.threadId !== target.threadId
      || row.draftId !== target.draftId || row.leafId !== target.leafId) return false;
    if (!opening && (capabilities.connection !== "connected" || capabilities.generation !== owner.connectionGeneration)) return false;
    if ((action === "reveal" || action === "openEditor") && !row.capabilities.localFiles) return false;
    const generation = owner.connectionGeneration;
    const valid = () => current() && client === owner.client && generation === owner.connectionGeneration && this.owns(row);
    const performed = await run(client, valid);
    if (performed && opening && row.sessionId && valid()) owner.markViewed(workspaceId, row.sessionId);
    return performed;
  }

  async dispatch(action: DirectoryAction, target: DirectoryActionTarget, handler = this.options.actions?.[action]): Promise<boolean> {
    if (!handler) return false;
    return this.route(action, target, (client, current) => withScopedWorkspace(client, target, async scoped => {
      if (!current()) return false;
      if ((action === "rename" || action === "pin") && target.sessionId) {
        // A scoped selection may still be cold. The Runtime command must
        // execute in the session named by the menu, including a local Chat.
        const boot = (scoped as DirectoryClient).currentBootstrap?.() ?? await scoped.bootstrap();
        if (!current()) return false;
        if (boot.snapshot?.sessionId !== target.sessionId) {
          const threadId = target.threadId ?? (boot.selected.sessionId === target.sessionId ? boot.selected.threadId : undefined);
          await ensureSelectedSessionActive(scoped, { selectedSessionId: target.sessionId, ...(threadId && { selectedThreadId: threadId }) });
          if (!current()) return false;
        }
      }
      await handler(target, scoped);
      return true;
    }));
  }

  override dispose() {
    if (this.disposed) return;
    this.cancelNavigation();
    this.offInventory();
    const { retained } = this.options;
    if (retained) {
      retained.clear();
      for (const [id, controller] of this.controllers) {
        if (id === null) continue;
        for (const store of controller.projects.values()) {
          if (store.hasCatalog) retained.set(projectKey(id, store.workspaceId), store.cachedCatalog());
        }
      }
    }
    super.dispose();
    for (const target of this.controllers.values()) target.dispose();
    this.controllers.clear();
  }
}

/** No implicit fallback to the active project on older Hosts. */
async function withScopedWorkspace(client: DirectoryClient, target: DirectoryActionTarget, run: (client: StudioClient) => Promise<boolean>) {
  const { workspaceId, sessionId } = target;
  if (!client.openContext || client.supportsContexts === false) {
    const selected = client.getState?.().connection.selected ?? client.currentBootstrap?.()?.selected;
    if (selected?.workspaceId !== workspaceId || (sessionId && selected.sessionId !== sessionId)) return false;
    return run(client);
  }
  const scoped = await client.openContext({ workspaceId, ...(sessionId && { sessionId }) });
  try { return await run(scoped); }
  finally { await scoped.close().catch(() => {}); }
}
