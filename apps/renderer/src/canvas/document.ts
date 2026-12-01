import type { Edge, Node, Viewport } from "@xyflow/react";
import {
  canvasRunActive as activeRun,
  canvasRunResumable as resumable,
  type CanvasDocument,
  type CanvasNode,
  type CanvasNodeKind,
  type CanvasPort,
  type CanvasProject,
} from "@omp-studio/studio-protocol";
import type { CanvasRepository } from "./useCanvasProjects";

export type FlowNode = Node<{ item: CanvasNode }, "item">;
/** What a wire needs to draw itself: the hue at each end, and whether the
 *  generator it feeds is running (the wire then carries a flowing light). */
export type FlowEdgeData = { from: CanvasNodeKind; to: CanvasNodeKind; live: boolean; result: boolean };
export type FlowEdge = Edge<FlowEdgeData, "flow">;
export function defaultWidth(kind: CanvasNodeKind) {
  return kind.startsWith("gen.") ? 304 : kind === "audio" ? 280 : kind === "text" ? 248 : 260;
}
export function toFlow(doc: CanvasDocument): { nodes: FlowNode[]; edges: FlowEdge[] } {
  const kinds = new Map(doc.nodes.map((n) => [n.id, n]));
  return {
    nodes: doc.nodes.map((item) => ({
      id: item.id,
      type: "item",
      data: { item },
      position: { x: item.x, y: item.y },
      style: {
        width: item.w ?? defaultWidth(item.kind),
        ...(item.h ? { height: item.h } : {}),
      },
    })),
    edges: doc.edges.map((e) => {
      const target = kinds.get(e.target);
      return {
        ...e,
        type: "flow" as const,
        sourceHandle: "out",
        targetHandle: e.targetPort,
        data: {
          from: kinds.get(e.source)?.kind ?? "text",
          to: target?.kind ?? "text",
          live: e.targetPort !== "result" && activeRun(target?.run?.state),
          result: e.targetPort === "result",
        },
      };
    }),
  };
}
export function fromFlow(
  nodes: FlowNode[],
  edges: Edge[],
  viewport: Viewport,
  revision: number,
): CanvasDocument {
  return {
    schemaVersion: 1,
    revision,
    viewport,
    nodes: nodes.map((n) => ({ ...n.data.item, ...n.position })),
    edges: edges.map((e) => ({
      id: e.id,
      source: e.source,
      target: e.target,
      targetPort: e.targetHandle as CanvasPort,
    })),
  };
}

type Edit = { before: CanvasDocument; after: CanvasDocument; group?: object };
// Undo just the user's edit. Jobs can add results or change state between that edit and undo.
function replay<T extends { id: string }>(
  live: readonly T[],
  from: readonly T[],
  to: readonly T[],
  merge: (item: T, desired: T) => T,
): T[] {
  const source = new Map(from.map((item) => [item.id, item]));
  const target = new Map(to.map((item) => [item.id, item]));
  const rows = live.flatMap((item) => {
    if (!source.has(item.id)) return [item];
    const next = target.get(item.id);
    return !next ? [] : [next === source.get(item.id) ? item : merge(item, next)];
  });
  return [...rows, ...to.filter((item) => !source.has(item.id))];
}

export type SaveStatus = "saved" | "pending" | "saving" | "failed";

/** Gesture previews stay in React Flow. Only committed edits enter history and the save queue. */
export class CanvasBuffer {
  private dirty = false;
  private status: SaveStatus = "saved";
  private statusListeners = new Set<() => void>();
  private saving?: Promise<void> | undefined;
  private timer?: ReturnType<typeof setTimeout>;
  private listeners = new Set<() => void>();
  private past: Edit[] = [];
  private future: Edit[] = [];
  private submitting = new Set<string>();
  constructor(
    private doc: CanvasDocument,
    readonly projectId: string,
    private repo: Pick<CanvasRepository, "read" | "save">,
    private saved: (project: CanvasProject) => void,
    private problem: (e: unknown) => void,
  ) {}
  get = () => this.doc;
  subscribe = (notify: () => void) => {
    this.listeners.add(notify);
    return () => {
      this.listeners.delete(notify);
    };
  };
  private publish() {
    for (const notify of this.listeners) notify();
  }
  /** Save state for the top bar, kept apart from the document so a status
   *  change does not re-render every node. */
  getStatus = () => this.status;
  subscribeStatus = (notify: () => void) => {
    this.statusListeners.add(notify);
    return () => {
      this.statusListeners.delete(notify);
    };
  };
  private setStatus(status: SaveStatus) {
    if (status === this.status) return;
    this.status = status;
    for (const notify of this.statusListeners) notify();
  }
  canUndo = () => this.past.length > 0;
  canRedo = () => this.future.length > 0;
  /** One action per node; an in-flight submission must keep its owner. */
  tryHold(id: string) {
    if (this.submitting.has(id)) return undefined;
    this.submitting.add(id);
    return () => this.submitting.delete(id);
  }
  isHeld(id: string) { return this.submitting.has(id); }
  private removesJob(next: CanvasDocument) {
    const ids = new Set(next.nodes.map((n) => n.id));
    return this.doc.nodes.some(
      (n) => !ids.has(n.id) && (this.submitting.has(n.id) || activeRun(n.run?.state) || resumable(n.run)),
    );
  }
  edit(change: (doc: CanvasDocument) => CanvasDocument, history = true, group?: object): boolean {
    const next = change(this.doc);
    if (next === this.doc) return true;
    if (this.removesJob(next)) return false;
    if (history) {
      const last = this.past.at(-1);
      // Non-history job updates must not become part of a typing undo.
      if (group && last?.group === group && last.after.nodes === this.doc.nodes && last.after.edges === this.doc.edges)
        last.after = next;
      else this.past = [...this.past.slice(-49), { before: this.doc, after: next, ...(group ? { group } : {}) }];
      this.future = [];
    }
    this.doc = next;
    this.dirty = true;
    if (!this.saving) this.setStatus("pending");
    this.publish();
    clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      void this.flush().catch(() => {});
    }, 800);
    return true;
  }
  patch(id: string, patch: Partial<CanvasNode>, history = true, group?: object) {
    return this.edit((d) => {
      if (!d.nodes.some((n) => n.id === id)) return d;
      return { ...d, nodes: d.nodes.map((n) => (n.id === id ? { ...n, ...patch } : n)) };
    }, history, group);
  }
  undo(redo = false): boolean {
    const source = redo ? this.future : this.past;
    const entry = source.at(-1);
    if (!entry) return true;
    const [from, to] = redo ? [entry.before, entry.after] : [entry.after, entry.before];
    const nodes = replay(this.doc.nodes, from.nodes, to.nodes, (live, desired) => ({
      ...desired,
      ...(live.run ? { run: live.run } : {}),
    }));
    const ids = new Set(nodes.map((n) => n.id));
    const edges = replay(this.doc.edges, from.edges, to.edges, (_, desired) => desired).filter(
      (e) => ids.has(e.source) && ids.has(e.target),
    );
    const next = { ...this.doc, nodes, edges };
    if (this.removesJob(next)) return false;
    source.pop();
    (redo ? this.past : this.future).push(entry);
    return this.edit(() => next, false);
  }
  flush(): Promise<void> {
    clearTimeout(this.timer);
    if (this.saving) return this.saving;
    if (!this.dirty) return Promise.resolve();
    this.saving = this.write().finally(() => {
      this.saving = undefined;
    });
    return this.saving;
  }
  async reload() {
    // Read completed results from another view before persisting our stale run state.
    const before = this.doc;
    const fresh = await this.repo.read(this.projectId);
    // Preserve local edits and pending results; the ordinary save-conflict path
    // reloads them from the now-durable copy before this view can start again.
    if (this.doc !== before || this.dirty) return;
    this.doc = fresh.document;
    this.past = [];
    this.future = [];
    this.saved(fresh.project);
    this.publish();
  }
  async refreshRun(nodeId: string, jobId: string) {
    const fresh = await this.repo.read(this.projectId);
    const remote = fresh.document.nodes.find(node => node.id === nodeId && node.run?.jobId === jobId);
    if (!remote?.run || activeRun(remote.run.state) || resumable(remote.run)) return false;
    // Another view durably collected this job before closing it. Merge those
    // results even while this view has unrelated unsaved edits.
    const resultEdges = fresh.document.edges.filter(edge => edge.source === nodeId && edge.targetPort === "result");
    const resultIds = new Set(resultEdges.map(edge => edge.target));
    this.edit(doc => {
      if (!doc.nodes.some(node => node.id === nodeId && node.run?.jobId === jobId)) return doc;
      const existing = new Set(doc.nodes.map(node => node.id));
      return { ...doc,
        nodes: [...doc.nodes.map(node => node.id === nodeId ? { ...node, run: remote.run! } : node),
          ...fresh.document.nodes.filter(node => resultIds.has(node.id) && !existing.has(node.id))],
        edges: [...doc.edges, ...resultEdges.filter(edge => !doc.edges.some(current => current.id === edge.id))],
      };
    }, false);
    return true;
  }
  private async write() {
    this.setStatus("saving");
    while (this.dirty) {
      const snapshot = this.doc;
      this.dirty = false;
      try {
        const { project, revision } = await this.repo.save(this.projectId, snapshot, snapshot.revision);
        this.doc = { ...this.doc, revision };
        this.saved(project);
        this.publish();
        if (!this.dirty) this.setStatus("saved");
      } catch (e) {
        this.dirty = true;
        this.setStatus("failed");
        if ((e as { code?: string })?.code === "STATE_VERSION_CONFLICT") {
          const fresh = await this.repo.read(this.projectId);
          this.doc = fresh.document;
          this.dirty = false;
          this.past = [];
          this.future = [];
          this.setStatus("saved");
          this.saved(fresh.project);
          this.publish();
        }
        this.problem(e);
        throw e;
      }
    }
  }
}
