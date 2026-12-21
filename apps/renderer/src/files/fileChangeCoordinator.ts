import type { ClientEvent, StudioClient, WorkspaceFileSaveResult } from "@omp-studio/client-contract";
import { registerRendererResource } from "../rendererResources";
import { normalizeFileIdentityPath } from "./references";
import type { FileDocument } from "./fileDocuments";

const HOT = 4000, QUIET = 15_000, BURST = 150, CONCURRENCY = 4;
type Source = Pick<StudioClient, "subscribe">;
type EventListener = (event: ClientEvent) => void;
const streams = new WeakMap<Source, { listeners: Set<EventListener>; stop: () => void }>();

/** Share a root subscription even when the path classifier was never used. */
export function listenFileEvents(client: Source, listener: EventListener) {
  let entry = streams.get(client);
  if (!entry) {
    const listeners = new Set<EventListener>();
    const stop = client.subscribe({ scope: "all" }, event => {
      if (affectsFiles(event)) for (const callback of listeners) callback(event);
    });
    entry = { listeners, stop };
    streams.set(client, entry);
  }
  entry.listeners.add(listener);
  return () => {
    entry.listeners.delete(listener);
    if (!entry.listeners.size) { entry.stop(); streams.delete(client); }
  };
}
function affectsFiles(event: ClientEvent) {
  return event.kind === "runtime.changed" || event.kind === "git.repository.changed"
    || event.kind === "command.receipt" && /^(?:workspace\.file\.|fs\.)/.test(event.receipt.commandName)
    || event.kind === "conversation.changed" && (event.update.kind === "conversation.turn.completed"
      || event.update.kind === "conversation.tool.completed" &&
        !/^(?:read|grep|glob|find|ast_grep|web|web_search|think|todo)$/.test(event.update.result.toolName ?? ""));
}

type Entry = {
  session: FileDocument; due: number; period: number; sequence: number;
  running: boolean; git: boolean; attempts: number; stop: () => void;
};
const targets = new Set<FileChangeCoordinator>();
const metrics = { inspections: 0, coalesced: 0, trailing: 0 };
const unregister = registerRendererResource("stores", () => ({
  fileTargets: targets.size,
  fileInspections: metrics.inspections,
  fileHintsCombined: metrics.coalesced,
  fileChecksRepeated: metrics.trailing,
}));
import.meta.hot?.dispose(unregister);
function period(session: FileDocument) {
  const { dirty, write, comparisons } = session.getSnapshot();
  return dirty || write || comparisons.size ? HOT : QUIET;
}

export function watchVisibleDocument(session: FileDocument, client: StudioClient) {
  let target = [...targets].find(item => item.client === client && item.target === session.target);
  if (!target) {
    target = new FileChangeCoordinator(client, session.target);
    targets.add(target);
  }
  return target.add(session);
}

export function notifyFileEvent(target: string | null, workspaceId: string | undefined, event: ClientEvent, source: Source) {
  for (const item of targets) {
    // The shared root listener already handles these events.
    if (item.target === target && item.client !== source) item.receive(event, workspaceId);
  }
}

/** One bounded queue and one wake-up per target, regardless of the number of views. */
class FileChangeCoordinator {
  private entries = new Map<FileDocument, Entry>();
  private stop: () => void;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private active = 0;

  constructor(readonly client: StudioClient, readonly target: string | null) {
    this.stop = typeof client.subscribe === "function" ? listenFileEvents(client, event => this.receive(event)) : () => {};
  }

  add(session: FileDocument) {
    const interval = period(session);
    const entry: Entry = {
      session, period: interval, sequence: 0, running: false, git: false, attempts: 0,
      due: Date.now() + (session.getSnapshot().loaded ? 0 : interval),
      stop: session.subscribeStatus(() => {
        const next = period(session);
        if (next !== entry.period) {
          entry.period = next;
          entry.due = Math.min(entry.due, Date.now() + next);
        }
        this.schedule();
      }),
    };
    this.entries.set(session, entry);
    this.schedule();
    return {
      focus: () => { this.queue(entry, true, false); this.schedule(); },
      release: () => {
        entry.stop(); this.entries.delete(session);
        if (!this.entries.size) { targets.delete(this); this.stop(); }
        this.schedule();
      },
    };
  }

  receive(event: ClientEvent, workspace?: string) {
    let paths: Set<string> | undefined, fileId: string | undefined, own: string | undefined;
    let git = false;
    if (event.kind === "git.repository.changed") {
      workspace = event.repository.workspaceId;
      git = true;
    } else if (event.kind === "conversation.changed" && event.update.kind === "conversation.tool.completed") {
      const summary = event.update.result.changesSummary;
      if (summary?.state === "preview") return;
      if (summary?.state === "confirmed" && !summary.omittedFiles) {
        paths = new Set(summary.files.flatMap(item => item.sourcePath ? [item.sourcePath, item.path] : [item.path]).map(normalizeFileIdentityPath));
      }
    } else if (event.kind === "command.receipt" && event.receipt.status === "completed" &&
      (event.receipt.commandName === "workspace.file.writeText" || event.receipt.commandName === "fs.file.writeText")) {
      const result = event.receipt.result as WorkspaceFileSaveResult;
      fileId = result?.file?.id;
      own = event.receipt.requestId;
    }
    const scoped = [...this.entries.values()].filter(({ session }) => {
      const { file, write } = session.getSnapshot();
      if (own && write?.requestId === own) return false;
      if (fileId) return fileId === file.id;
      return !workspace || workspace === file.workspaceId || !!file.source && !git;
    });
    const exact = paths && scoped.filter(({ session }) => paths.has(normalizeFileIdentityPath(session.getSnapshot().file.path)));
    for (const entry of exact?.length ? exact : scoped) this.queue(entry, !!fileId || !!exact?.length, git);
    this.schedule();
  }

  private queue(entry: Entry, immediate: boolean, git: boolean) {
    if (entry.running || entry.due <= Date.now() + BURST) metrics.coalesced++;
    entry.sequence++;
    entry.git ||= git;
    entry.due = Math.min(entry.due, Date.now() + (immediate ? 0 : BURST));
  }

  private schedule() {
    clearTimeout(this.timer);
    if (this.active >= CONCURRENCY || !this.entries.size) return;
    let due = Infinity;
    for (const entry of this.entries.values()) {
      const { saving, loading, blocked, reads } = entry.session.getSnapshot();
      if (!entry.running && !saving && !loading && !blocked && !reads.has("verify")) due = Math.min(due, entry.due);
    }
    if (Number.isFinite(due)) this.timer = setTimeout(() => this.drain(), Math.max(0, due - Date.now()));
  }

  private drain() {
    const now = Date.now();
    for (const entry of [...this.entries.values()].sort((a, b) => a.due - b.due)) {
      if (this.active >= CONCURRENCY || entry.due > now) break;
      const { saving, loading, blocked, reads } = entry.session.getSnapshot();
      if (entry.running || saving || loading || blocked || reads.has("verify")) continue;
      if (reads.has("inspect")) { entry.due = now + BURST; continue; }
      if (entry.git) { entry.git = false; entry.session.invalidateGit(); }
      const sequence = entry.sequence;
      entry.running = true;
      entry.due = Infinity;
      this.active++;
      metrics.inspections++;
      void entry.session.refresh().finally(() => {
        this.active--;
        entry.running = false;
        entry.period = period(entry.session);
        entry.attempts = entry.session.getSnapshot().error ? Math.min(5, entry.attempts + 1) : 0;
        if (entry.attempts) entry.due = Date.now() + Math.min(30_000, 1000 * 2 ** entry.attempts);
        else if (sequence === entry.sequence) entry.due = Date.now() + entry.period;
        else { metrics.trailing++; entry.due = Math.max(entry.due, Date.now() + BURST); }
        this.schedule();
      });
    }
    this.schedule();
  }
}
