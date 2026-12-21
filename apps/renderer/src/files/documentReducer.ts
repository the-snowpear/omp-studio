import { ChangeSet, Text, type ChangeDesc } from "@codemirror/state";
import type { WorkspaceFileInfo, WorkspaceFileText } from "@omp-studio/client-contract";
import type { DocumentFileInfo, DocumentFileText } from "./fileBackend";

export type FileDocumentIdentity = Pick<WorkspaceFileInfo, "workspaceId" | "path" | "id" | "name">
  & Partial<Pick<WorkspaceFileInfo, "mime" | "size" | "version" | "writable">> & { source?: "system" };
export type TextFormat = Pick<WorkspaceFileText, "encoding" | "bom" | "lineEnding">;
export type Comparison = Readonly<DocumentFileText & { epoch: number }>;
export type Confirmation = Readonly<{ view: string; snapshot: Comparison; revision: number }>;

type ReadKind = "load" | "inspect" | "compare" | "adopt" | "verify";
type Read = {
  kind: ReadKind; id: number; key: string; file: FileDocumentIdentity;
  revision: number; confirmation?: Confirmation; zh?: boolean | undefined;
};
type SavePoint = { id: number; draft: Text; revision: number; after: ChangeDesc };
export type Write = SavePoint & {
  kind: "write"; file: FileDocumentIdentity; expectedVersion: string; format: TextFormat;
  confirmation?: Confirmation | undefined; sent: boolean; verifying: boolean; requestId?: string;
};
export type DocumentEffect = Read | Write;

export interface DocumentState {
  file: FileDocumentIdentity;
  base: Text;
  draft: Text;
  recovery: readonly Text[];
  mapping: ChangeDesc;
  revision: number;
  loaded: boolean;
  dirty: boolean;
  format: TextFormat;
  mixedLineEndings?: boolean;
  error: string;
  frame?: "write" | "read" | undefined;
  external: DocumentFileInfo | undefined;
  /** A monotonic local clock. Host versions themselves have no ordering. */
  observedAt: number;
  epoch: number;
  comparisons: ReadonlyMap<string, Comparison>;
  reads: ReadonlyMap<string, Read>;
  write: Write | undefined;
  queued: SavePoint | undefined;
  blocked: boolean;
  installation: string | undefined;
  bound: boolean;
}

export const isUnresolved = (state: DocumentState) => state.dirty || !!state.write || state.recovery.length > 0;
const unchanged = (text: Text) => ChangeSet.empty(text.length).desc;
export function initialDocument(file: FileDocumentIdentity): DocumentState {
  return {
    file, base: Text.empty, draft: Text.empty, recovery: [], mapping: unchanged(Text.empty), revision: 0,
    loaded: false, dirty: false, format: { encoding: "utf8", bom: false, lineEnding: "lf" },
    error: "", external: undefined, observedAt: 0, epoch: 0, comparisons: new Map(),
    reads: new Map(), write: undefined, queued: undefined, blocked: false, installation: undefined, bound: false,
  };
}

export type DocumentEvent =
  | { type: "edit"; changes: ChangeSet; revision: number; origin?: string }
  | { type: "retainInput" | "acknowledgeInput"; text: Text }
  | { type: "discard"; revision: number }
  | { type: "load"; id: number; discard: boolean; zh?: boolean | undefined }
  | { type: "refresh"; id: number }
  | { type: "identity"; id: number; file: FileDocumentIdentity }
  | { type: "compare" | "hide"; view: string; id: number }
  | { type: "adopt"; id: number; confirmation: Confirmation }
  | { type: "observed"; read: Read; file: DocumentFileInfo }
  | { type: "received"; read: Read; disk: DocumentFileText }
  | { type: "cancelReads" }
  | { type: "readFailed"; read: Read; error: string; frame?: boolean }
  | { type: "save"; id: number; confirmation?: Confirmation | undefined }
  | { type: "sending"; id: number }
  | { type: "submitted"; id: number; requestId: string }
  | { type: "written"; id: number; saved: boolean; file: DocumentFileInfo }
  | { type: "writeFailed"; id: number; checkId: number; error: string; frame?: boolean }
  | { type: "bound"; installation: string | undefined }
  | { type: "reset"; id: number; blocked: boolean };

type Transition = { state: DocumentState; effect?: DocumentEffect };
const done = (state: DocumentState): Transition => ({ state });
function without<T>(map: ReadonlyMap<string, T>, key: string) {
  const copy = new Map(map);
  copy.delete(key);
  return copy;
}
const comparisonKey = (view: string) => "comparison:" + view;
function startRead(s: DocumentState, kind: ReadKind, id: number, options: Pick<Read, "confirmation" | "zh"> & { view?: string } = {}): Transition {
  const key = options.view ? comparisonKey(options.view) : kind;
  const effect: Read = { id, kind, key, file: s.file, revision: s.revision, ...options };
  return { state: { ...s, reads: new Map(s.reads).set(key, effect) }, effect };
}
function observe(s: DocumentState, file: DocumentFileInfo, id: number): DocumentState {
  if (id < s.observedAt) return s;
  const changed = (s.external ?? s.file).version !== file.version;
  const external = s.loaded && file.version !== s.file.version ? file : undefined;
  return {
    ...s, observedAt: id, external, epoch: s.epoch + Number(changed), error: "",
    file: external ? { ...s.file, writable: file.writable } : file,
  };
}
function accept(s: DocumentState, disk: DocumentFileText, id: number): Transition {
  const draft = Text.of(disk.text.split("\n"));
  const { encoding, bom, lineEnding } = disk;
  return done({
    ...s, base: draft, draft, file: disk.file, loaded: true, dirty: false, revision: s.revision + 1,
    mapping: unchanged(draft), format: { encoding, bom, lineEnding }, mixedLineEndings: !!disk.mixedLineEndings, external: undefined, error: "",
    observedAt: id, epoch: s.epoch + 1, reads: new Map(), comparisons: new Map(),
  });
}
export function validConfirmation(s: DocumentState, { view, snapshot, revision }: Confirmation) {
  return s.comparisons.get(view) === snapshot && snapshot.epoch === s.epoch && s.revision === revision
    && snapshot.file.version === s.external?.version && !s.reads.has(comparisonKey(view)) && !s.blocked;
}
export function canSend(s: DocumentState, intent: Write) {
  return !s.blocked && s.file.writable && s.write?.id === intent.id && !s.write.sent
    && (intent.confirmation ? validConfirmation(s, intent.confirmation) : !s.external && s.file.version === intent.expectedVersion);
}

function startWrite(s: DocumentState, point: SavePoint, confirmation?: Confirmation): Transition {
  const expectedVersion = confirmation ? confirmation.snapshot.file.version : s.file.version;
  if (!s.loaded || !expectedVersion || !s.file.writable || s.blocked ||
    (confirmation ? !validConfirmation(s, confirmation) : !!s.external)) return done(s);
  const effect: Write = {
    ...point, kind: "write", file: s.file, expectedVersion, format: s.format,
    sent: false, verifying: false, confirmation,
  };
  return { state: { ...s, write: effect, error: "", reads: new Map() }, effect };
}
function commit(s: DocumentState, write: Write, file: DocumentFileInfo, id: number, allowQueue: boolean): Transition {
  const dirty = !s.draft.eq(write.draft);
  const later = s.observedAt > id && s.external?.version !== file.version ? s.external : undefined;
  const next: DocumentState = {
    ...s, file, base: write.draft, dirty, mixedLineEndings: false, mapping: dirty ? write.after : unchanged(s.draft),
    external: later, error: "", write: undefined, queued: undefined, observedAt: Math.max(s.observedAt, id),
    reads: new Map(), comparisons: new Map(), epoch: s.epoch + 1,
  };
  if (allowQueue && s.queued && !s.queued.draft.eq(write.draft)) return startWrite(next, s.queued);
  return done(next);
}
function received(s: DocumentState, read: Read, disk: DocumentFileText): Transition {
  const write = s.write;
  if (read.kind === "verify" && write?.verifying) {
    const { encoding, bom, lineEnding } = write.format;
    // A file without line breaks has no observable LF/CRLF distinction.
    const sameEndings = !disk.mixedLineEndings && (disk.lineEnding === lineEnding || !disk.text.includes("\n"));
    if (sameEndings && disk.encoding === encoding && disk.bom === bom && disk.text === write.draft.toString()) {
      return commit(s, write, disk.file, read.id, false);
    }
    return done({ ...observe(s, disk.file, read.id), write: undefined, queued: undefined, error: s.error });
  }
  if (read.kind === "compare") {
    const next = observe(s, disk.file, read.id);
    const view = read.key.slice("comparison:".length);
    return done({ ...next, comparisons: new Map(next.comparisons).set(view, { ...disk, epoch: next.epoch }) });
  }
  if (s.revision !== read.revision || write || (s.dirty && read.kind === "load" && disk.file.version !== (s.external ?? s.file).version) || (read.confirmation &&
    (!validConfirmation(s, read.confirmation) || disk.file.version !== read.confirmation.snapshot.file.version))) {
    return done(observe(s, disk.file, read.id));
  }
  return accept(s, disk, read.id);
}

/** No clock, client or UI access. Only a transition can authorize an I/O operation. */
export function reduceDocument(s: DocumentState, event: DocumentEvent): Transition {
  switch (event.type) {
    case "edit": {
      if (event.revision !== s.revision || event.changes.empty) return done(s);
      const draft = event.changes.apply(s.draft), dirty = !draft.eq(s.base);
      const advance = <T extends SavePoint>(point: T): T => ({ ...point, after: point.after.composeDesc(event.changes.desc) });
      return done({
        ...s, draft, dirty, revision: s.revision + 1,
        mapping: dirty ? s.mapping.composeDesc(event.changes.desc) : unchanged(draft),
        write: s.write && advance(s.write), queued: s.queued && advance(s.queued),
      });
    }
    case "retainInput":
      return done({ ...s, recovery: [...s.recovery, event.text] });
    case "acknowledgeInput":
      return done({ ...s, recovery: s.recovery.filter(text => text !== event.text) });
    case "discard":
      if (s.write || s.recovery.length || event.revision !== s.revision) return done(s);
      return done({ ...s, draft: s.base, revision: s.revision + 1, dirty: false, mapping: unchanged(s.base),
        reads: new Map(), comparisons: new Map(), epoch: s.epoch + 1 });
    case "load":
      if (s.blocked || s.write || s.reads.has("load") || (s.dirty && !event.discard)) return done(s);
      return startRead({ ...s, error: "", reads: new Map() }, "load", event.id, { zh: event.zh });
    case "refresh":
      if (s.blocked || s.reads.has("verify") || s.reads.has("load") || s.reads.has("inspect")) return done(s);
      if (s.write) return s.write.verifying ? startRead(s, "verify", event.id) : done(s);
      return startRead(s, "inspect", event.id);
    case "identity":
      if (!event.file.version || s.blocked) return done(s);
      return observeIdentity(s, event.file as DocumentFileInfo, event.id);
    case "compare":
      if (s.blocked || s.write?.sent) return done(s);
      return startRead(s, "compare", event.id, { view: event.view });
    case "hide":
      return done({ ...s, reads: without(s.reads, comparisonKey(event.view)), comparisons: without(s.comparisons, event.view) });
    case "adopt":
      if (s.write || !validConfirmation(s, event.confirmation)) return done(s);
      return startRead(s, "adopt", event.id, { confirmation: event.confirmation });
    case "cancelReads":
      return done({ ...s, reads: new Map([...s.reads].filter(([, read]) => read.kind === "verify")) });
    case "received":
    case "observed":
    case "readFailed": {
      const { read } = event;
      if (s.reads.get(read.key) !== read) return done(s);
      const next = { ...s, reads: without(s.reads, read.key) };
      if (read.id < s.observedAt) return done(next);
      if (event.type === "readFailed") return done({ ...next, error: event.error, frame: event.frame ? "read" : undefined, epoch: s.epoch + 1 });
      const file = event.type === "observed" ? event.file : event.disk.file;
      if (s.loaded && (file.id !== s.file.id || file.workspaceId !== s.file.workspaceId || file.source !== s.file.source)) {
        return reduceDocument(next, { type: "reset", id: read.id, blocked: true });
      }
      if (event.type === "observed") return observeIdentity(next, event.file, read.id);
      return received(next, read, event.disk);
    }
    case "save": {
      if (s.recovery.length) return done(s);
      const point = { id: event.id, revision: s.revision, draft: s.draft, after: unchanged(s.draft) };
      if (s.write) {
        if (s.write.verifying || s.write.revision === s.revision || event.confirmation) return done(s);
        return done({ ...s, queued: point });
      }
      return s.dirty ? startWrite(s, point, event.confirmation) : done(s);
    }
    case "sending":
      if (s.write?.id !== event.id || s.write.sent) return done(s);
      if (!canSend(s, s.write)) return done({ ...s, write: undefined, queued: undefined });
      return done({ ...s, write: { ...s.write, sent: true } });
    case "submitted":
      return s.write?.id === event.id ? done({ ...s, write: { ...s.write, requestId: event.requestId } }) : done(s);
    case "written":
      if (s.write?.id !== event.id || !s.write.sent || s.write.verifying) return done(s);
      return event.saved ? commit(s, s.write, event.file, event.id, true)
        : done({ ...observe(s, event.file, event.id), write: undefined, queued: undefined });
    case "writeFailed": {
      if (s.write?.id !== event.id || s.write.verifying) return done(s);
      if (event.frame) return done({ ...s, frame: "write", error: event.error, write: undefined, queued: undefined });
      const next = { ...s, frame: undefined, error: event.error, queued: undefined };
      if (!s.write.sent) return done({ ...next, write: undefined });
      return startRead({ ...next, write: { ...s.write, verifying: true } }, "verify", event.checkId);
    }
    case "bound":
      return done({ ...s, bound: true, installation: event.installation });
    case "reset":
      return done({ ...s, blocked: event.blocked, bound: false, installation: undefined, epoch: s.epoch + 1, observedAt: event.id, reads: new Map(),
        queued: undefined, write: s.write?.sent ? { ...s.write, verifying: true } : undefined });
  }
}

function observeIdentity(s: DocumentState, file: DocumentFileInfo, id: number): Transition {
  const next = observe(s, file, id);
  if (s.reads.has("load") && !s.loaded && !isUnresolved(s)) return startRead(next, "load", id);
  if (!next.external || isUnresolved(s) || s.comparisons.size || s.reads.has("adopt")) return done(next);
  return startRead(next, "load", id);
}
