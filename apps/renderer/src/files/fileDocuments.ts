import { ChangeSet, type Text } from "@codemirror/state";
import type { StudioClient } from "@omp-studio/client-contract";
import { initialDocument, isUnresolved, reduceDocument, validConfirmation, type Confirmation, type DocumentEvent, type DocumentState, type FileDocumentIdentity } from "./documentReducer";
import { PreviewFileDisk } from "../preview/filesPreview";
import { inspectFileBackend } from "./fileBackend";
import { watchVisibleDocument } from "./fileChangeCoordinator";
import { fileConnection, watchFileConnection } from "./fileConnection";
import { runDocumentEffect } from "./documentEffects";

export { isUnresolved, type FileDocumentIdentity, type TextFormat } from "./documentReducer";

function snapshot(state: DocumentState) {
  let text: string | undefined;
  return {
    ...state,
    get text() { return text ??= state.draft.toString(); },
    get baseline() { return state.base.toString(); },
    loading: state.reads.has("load") || state.reads.has("adopt"),
    saving: !!state.write && !state.write.verifying,
    verifying: !!state.write?.verifying,
  };
}
export type FileDocumentSnapshot = ReturnType<typeof snapshot>;
type Listener = () => void;
export type DocumentChange = { revision: number; changes?: ChangeSet; origin?: string | undefined };
function subscribe<T>(listeners: Set<T>, listener: T) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export class FileDocument {
  private readonly demo?: PreviewFileDisk;
  private state: DocumentState;
  private current: FileDocumentSnapshot;
  private listeners = new Set<Listener>();
  private status = new Set<Listener>();
  private manualLanguage: string | undefined;
  private languageListeners = new Set<Listener>();
  language = () => this.manualLanguage;
  onLanguageChange = (listener: Listener) => subscribe(this.languageListeners, listener);
  setLanguage(language?: string) {
    this.manualLanguage = language;
    for (const listener of this.languageListeners) listener();
  }
  private gitListeners = new Set<Listener>();
  private gitGeneration = 0;
  onGitChange = (listener: Listener) => subscribe(this.gitListeners, listener);
  gitRevision = () => this.gitGeneration;
  invalidateGit() {
    this.gitGeneration++;
    for (const listener of this.gitListeners) listener();
  }
  private edits = new Set<(event: DocumentChange) => void>();
  private closedViews = new Set<string>();
  private viewClosures = new Set<(view: string) => void>();
  onCloseView = (listener: (view: string) => void) => subscribe(this.viewClosures, listener);
  retainInput(text: Text) { void this.dispatch({ type: "retainInput", text }); }
  acknowledgeInput(text: Text) { void this.dispatch({ type: "acknowledgeInput", text }); }
  private counter = 0;
  private connection: { client: StudioClient; generation: number; stop: () => void } | undefined;
  private binding: string | undefined;
  get bindingKey() { return this.binding; }
  private disposed = false;
  private reads = new Map<number, AbortController>();
  private saving: Promise<void> | undefined;
  private watching: ReturnType<typeof watchVisibleDocument> | undefined;
  private visible = new Set<string>();

  constructor(file: FileDocumentIdentity, public client: () => Promise<StudioClient>, readonly preview = false, readonly target: string | null = null, binding?: string) {
    if (preview) this.demo = new PreviewFileDisk(file.path, file.workspaceId);
    this.binding = preview ? "preview" : binding;
    this.state = initialDocument(file);
    this.current = snapshot(this.state);
  }
  private attach = (client: StudioClient): boolean => {
    if (this.disposed) return false;
    const { generation, key, available, installation } = fileConnection(client, this.target);
    if (this.connection?.client === client && generation === this.connection.generation) return !this.state.blocked;
    const first = !this.connection;
    this.stopWatching();
    const stop = this.connection?.client === client ? this.connection.stop : watchFileConnection(client, () => this.attach(client));
    if (this.connection?.client !== client) this.connection?.stop();
    this.connection = { client, generation, stop };
    if (!first || !available || (this.binding && this.binding !== key)) {
      void this.dispatch({ type: "reset", id: this.nextId(), blocked: true });
      if (available && !this.binding && !this.state.loaded && !isUnresolved(this.state)) this.binding = key;
      if (available && this.binding === key) void this.reconnect();
      return false;
    }
    this.binding = key;
    void this.dispatch({ type: "bound", installation });
    this.startWatching(client);
    return true;
  };
  async reconnect() {
    const connection = this.connection;
    if (!connection || this.disposed || !this.state.blocked) return;
    const { key, available, installation } = fileConnection(connection.client, this.target);
    if (!available || key !== this.binding) return;
    try {
      const file = await inspectFileBackend(connection.client, this.state.file);
      if (connection !== this.connection || file.id !== this.state.file.id || !this.state.blocked) return;
      void this.dispatch({ type: "reset", id: this.nextId(), blocked: false });
      void this.dispatch({ type: "bound", installation });
      this.syncIdentity(file);
      this.startWatching(connection.client);
      if (this.state.write?.verifying) await this.refresh();
      else if (!this.state.loaded && this.visible.size) await this.load();
    } catch { /* Keep the original draft frozen until the original source can be verified. */ }
  }
  getSnapshot = () => this.current;
  subscribe = (listener: Listener) => subscribe(this.listeners, listener);
  subscribeStatus = (listener: Listener) => subscribe(this.status, listener);
  onChange = (listener: (event: DocumentChange) => void) => subscribe(this.edits, listener);
  private nextId = () => ++this.counter;
  private dispatch = (event: DocumentEvent): Promise<void> => {
    if (this.disposed) return Promise.resolve();
    const previous = this.state;
    const { state, effect } = reduceDocument(previous, event);
    if (state === previous) return Promise.resolve();
    this.state = state;
    const before = this.current, next = this.current = snapshot(state);
    if (next.blocked && !before.blocked) this.stopWatching();
    if (state.reads !== previous.reads) {
      for (const [key, read] of previous.reads) {
        if (state.reads.get(key) !== read && (!("read" in event) || event.read !== read)) {
          this.reads.get(read.id)?.abort();
          this.reads.delete(read.id);
        }
      }
    }
    if (previous.revision !== state.revision) {
      const change = event.type === "edit" ? { changes: event.changes, origin: event.origin, revision: state.revision } : { revision: state.revision };
      for (const listener of this.edits) listener(change);
    }
    for (const listener of this.listeners) listener();
    if (before.comparisons.size !== next.comparisons.size || before.recovery !== next.recovery || before.dirty !== next.dirty || before.saving !== next.saving || before.verifying !== next.verifying ||
      before.loading !== next.loading || before.reads.has("verify") !== next.reads.has("verify") || before.error !== next.error || before.blocked !== next.blocked) {
      for (const listener of this.status) listener();
    }
    if (!effect || this.disposed) return Promise.resolve();
    const controller = effect.kind === "write" ? undefined : new AbortController();
    if (controller) this.reads.set(effect.id, controller);
    return runDocumentEffect({
      client: this.client, preview: this.demo, signal: controller?.signal, attach: this.attach,
      state: () => this.state, dispatch: this.dispatch, nextId: this.nextId,
    }, effect).finally(() => this.reads.delete(effect.id));
  };

  apply(origin: string, revision: number, changes: ChangeSet) {
    if (revision !== this.state.revision || this.disposed) return false;
    void this.dispatch({ type: "edit", changes, revision, origin });
    return true;
  }
  edit(text: string) {
    this.apply("external", this.state.revision, ChangeSet.of({ from: 0, to: this.state.draft.length, insert: text }, this.state.draft.length));
  }
  load(discard = false, zh?: boolean) { return this.dispatch({ type: "load", id: this.nextId(), discard, zh }); }
  simulateDiskChange(zh: boolean) {
    if (this.demo && !this.state.write) void this.dispatch({ type: "identity", id: this.nextId(), file: this.demo.change(zh) });
  }
  refresh() { return this.preview && !this.state.write?.verifying ? Promise.resolve() : this.dispatch({ type: "refresh", id: this.nextId() }); }
  compare(view: string) { return this.dispatch({ type: "compare", view, id: this.nextId() }); }
  hideComparison(view: string) { void this.dispatch({ type: "hide", view, id: this.nextId() }); }
  confirmation(view: string): Confirmation | undefined {
    const snapshot = this.state.comparisons.get(view);
    if (!snapshot) return;
    const confirmation = { view, snapshot, revision: this.state.revision };
    return validConfirmation(this.state, confirmation) ? confirmation : undefined;
  }
  adopt(confirmation: Confirmation) { return this.dispatch({ type: "adopt", id: this.nextId(), confirmation }); }
  async save(confirmation?: Confirmation): Promise<boolean> {
    if (this.disposed) return false;
    if (this.state.write?.verifying) {
      await this.refresh();
      return !isUnresolved(this.state);
    }
    if (this.state.write && confirmation) return false;
    const event = { type: "save" as const, id: this.nextId(), confirmation };
    // Reserve the completion before publishing: a status subscriber may request the same save.
    if (this.saving && this.state.write) {
      const task = this.saving;
      void this.dispatch(event);
      await task;
    } else {
      let finish!: () => void;
      const task = this.saving = new Promise<void>(resolve => { finish = resolve; });
      try { await this.dispatch(event); }
      finally {
        if (this.saving === task) this.saving = undefined;
        finish();
      }
    }
    return !isUnresolved(this.state);
  }
  discard(revision = this.state.revision) { void this.dispatch({ type: "discard", revision }); }
  syncIdentity(file: FileDocumentIdentity) {
    if (this.preview || file.id !== this.state.file.id || file.workspaceId !== this.state.file.workspaceId || file.source !== this.state.file.source) return;
    void this.dispatch({ type: "identity", id: this.nextId(), file });
  }
  private startWatching(client: StudioClient) {
    if (this.visible.size && !this.watching && !this.preview && !this.state.blocked) {
      this.watching = watchVisibleDocument(this, client);
    }
  }
  private stopWatching() {
    this.watching?.release();
    this.watching = undefined;
  }
  focus = () => this.watching?.focus();
  setVisible(id: string, visible: boolean) {
    const wasVisible = this.visible.size > 0;
    if (visible) this.visible.add(id); else this.visible.delete(id);
    if (this.preview || this.disposed || wasVisible === (this.visible.size > 0)) return;
    if (this.visible.size) {
      if (this.connection) {
        if (this.state.blocked) void this.reconnect();
        else this.startWatching(this.connection.client);
      } else void this.refresh();
    } else {
      this.stopWatching();
      if (this.state.reads.size) void this.dispatch({ type: "cancelReads" });
    }
  }
  closeView(id: string) {
    this.closedViews.add(id);
    for (const release of this.viewClosures) release(id);
    this.hideComparison(id);
  }
  isViewClosed(id: string) { return this.closedViews.has(id); }
  dispose() {
    this.disposed = true;
    this.connection?.stop();
    for (const read of this.reads.values()) read.abort();
    this.reads.clear();
    this.stopWatching();
    this.listeners.clear();
    this.edits.clear();
    this.status.clear();
    this.gitListeners.clear();
    this.viewClosures.clear();
    this.languageListeners.clear();
  }
}
