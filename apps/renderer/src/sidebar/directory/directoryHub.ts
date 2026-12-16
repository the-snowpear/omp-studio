import { CHAT_WORKSPACE_ID, type SessionId, type StudioClient, type WorkspaceId } from "@omp-studio/client-contract";
import { sessionComposerDraftBook, type ComposerDraftBook } from "../../composer/draftStore";
import type { Outbox } from "../../composer/outbox";
import { translate, type Locale } from "../../i18n";
import { registerRendererResource } from "../../rendererResources";
import type { TargetRegistry } from "../../workspaces/ExecutionTargets";
import { forkTreeMemory, type ForkTreeMemory } from "../forkTree";
import { projectKey } from "./identity";
import { flatProjectRows, type ProjectDirectoryStore } from "./projectStore";
import { compareId } from "./sorting";
import { TargetDirectoryController, type DirectoryClient } from "./targetController";
import type {
  DirectoryAction, DirectoryActionHandlers, DirectoryActionTarget, DirectoryProject, FlatDirectoryItem,
  ProjectDirectoryProjection, ProjectScope, SessionScope, TargetId,
} from "./types";

type Listener = () => void;

/** Shared read surface only. Preview has its own stores and never receives a client. */
export class DirectoryCollection {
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
  protected disposed = false;

  constructor(protected readonly now: () => number = Date.now) {
    this.timestamp = now();
    this.timer = setInterval(() => {
      this.timestamp = now();
      this.tick();
      for (const listener of this.clockListeners) listener();
    }, 30_000);
    this.unregister = registerRendererResource("stores", () => ({
      directoryProjects: this.stores.size,
      directorySessions: [...this.stores.values()].reduce((sum, store) => sum + store.catalogSize, 0),
      directorySubscribers: this.listeners.size + this.clockListeners.size,
    }));
  }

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
type DirectoryFocus = ProjectScope & { sessionId?: SessionId; draftId?: string };
export interface DirectoryHubOptions {
  readonly targets: Inventory;
  readonly language: Locale;
  readonly connect?: (id: string) => Promise<void>;
  readonly actions?: DirectoryActionHandlers;
  readonly now?: () => number;
  readonly memory?: ForkTreeMemory;
  readonly draftBook?: (targetId: TargetId) => ComposerDraftBook;
  readonly outbox?: (targetId: TargetId) => Pick<Outbox, "subscribe" | "read"> | undefined;
}

export class ConversationDirectoryHub extends DirectoryCollection {
  private readonly controllers = new Map<TargetId, TargetDirectoryController>();
  private readonly offInventory: () => void;
  private readonly memory: ForkTreeMemory;
  private language: Locale;
  private focused: DirectoryFocus | undefined;
  private navigation = 0;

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
      let controller = this.controllers.get(targetId);
      if (!controller) {
        const outbox = this.options.outbox?.(targetId);
        controller = new TargetDirectoryController(targetId, {
          language: this.language, memory: this.memory, now: this.now, batch: this.batch,
          book: this.options.draftBook?.(targetId) ?? sessionComposerDraftBook(targetId, false),
          ...(outbox && { outbox }),
        });
        this.controllers.set(targetId, controller);
      }
      const link = connected.get(targetId);
      if (!link) controller.disconnect();
      const model = targetCatalogs.get(targetId);
      const profile = targetId === null ? undefined : profiles.get(targetId);
      const current = new Map<WorkspaceId, DirectoryProject>();
      const targetKind = targetId === null ? "local" : profile?.kind ?? "ssh";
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
        if (!link && profile?.workspaces && !current.has(row.workspaceId) && !controller.getProject(row.workspaceId)?.hasCatalog) continue;
        current.set(row.workspaceId, {
          targetId, targetKind, workspaceId: row.workspaceId, name: row.name,
          ...(row.root && { root: row.root }), ...(row.unavailable && { unavailable: true }),
        });
      }
      for (const id of controller.projects.keys()) if (!current.has(id)) controller.removeProject(id);
      for (const project of current.values()) {
        const store = controller.project(project);
        if (this.focused?.targetId === targetId && this.focused.workspaceId === project.workspaceId) {
          controller.setFocused(project.workspaceId, this.focused.sessionId);
          store.setActive(this.focused.sessionId, this.focused.draftId);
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
    if (language === this.language) return;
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
    target?.setFocused(ref.workspaceId, ref.sessionId);
    target?.getProject(ref.workspaceId)?.setActive(ref.sessionId, ref.draftId);
  }

  markViewed(ref: SessionScope) { this.controllers.get(ref.targetId)?.markViewed(ref.workspaceId, ref.sessionId); }
  tombstone(ref: SessionScope) { this.controllers.get(ref.targetId)?.tombstone(ref.workspaceId, ref.sessionId); }
  restore(ref: SessionScope) { return this.controllers.get(ref.targetId)?.restore(ref.workspaceId, ref.sessionId); }

  protected override tick() {
    for (const target of this.controllers.values()) target.tick();
  }

  cancelNavigation() { this.navigation++; }

  async dispatch(action: DirectoryAction, target: DirectoryActionTarget): Promise<boolean> {
    const { targetId, workspaceId, rowKey, capabilities } = target;
    const handler = this.options.actions?.[action];
    const owner = this.controllers.get(targetId);
    if (!handler || !owner || capabilities.source !== "real" || this.disposed) return false;
    const opening = action === "open";
    const navigation = opening ? ++this.navigation : this.navigation;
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
      const link = this.options.targets.listConnectedTargets().find(item => item.targetId === targetId);
      if (!link || client !== link.client) return false;
      await owner.connect(client, link.generation);
    }
    const row = this.getProject(targetId, workspaceId)?.getRow(rowKey);
    if (!current() || !row || !("capabilities" in row) || client !== owner.client
      || row.sessionId !== target.sessionId || row.historyId !== target.historyId || row.threadId !== target.threadId
      || row.draftId !== target.draftId || row.leafId !== target.leafId) return false;
    if (!opening && (capabilities.connection !== "connected" || capabilities.generation !== owner.connectionGeneration)) return false;
    if ((action === "reveal" || action === "openEditor") && !row.capabilities.localFiles) return false;
    const generation = owner.connectionGeneration;
    const valid = () => current() && client === owner.client && generation === owner.connectionGeneration
      && !!this.getProject(targetId, workspaceId)?.getRow(rowKey);
    const performed = await withScopedWorkspace(client, row, async scoped => {
      if (!valid()) return false;
      await handler(row, scoped);
      return true;
    });
    if (performed && opening && row.sessionId && valid()) owner.markViewed(workspaceId, row.sessionId);
    return performed;
  }

  override dispose() {
    this.offInventory();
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
