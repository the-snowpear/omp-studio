import type { Edge, Node, Viewport } from "@xyflow/react";
import type { CanvasDocument, CanvasNode, CanvasPort, CanvasProject } from "@omp-studio/studio-protocol";
import type { CanvasRepository } from "./useCanvasProjects";

export type FlowNode = Node<{ item: CanvasNode }, "item">;
export function toFlow(doc: CanvasDocument): { nodes: FlowNode[]; edges: Edge[] } {
  return {
    nodes: doc.nodes.map((item) => ({
      id: item.id,
      type: "item",
      data: { item },
      position: { x: item.x, y: item.y },
      style: {
        width: item.w ?? (item.kind.startsWith("gen.") ? 280 : 240),
        ...(item.h ? { height: item.h } : {}),
      },
    })),
    edges: doc.edges.map((e) => ({
      ...e,
      sourceHandle: "out",
      targetHandle: e.targetPort,
      className: e.targetPort === "result" ? "cv-result-edge" : "",
    })),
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

type Edit = { before: CanvasDocument; after: CanvasDocument };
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

/** Gesture previews stay in React Flow. Only committed edits enter history and the save queue. */
export class CanvasBuffer {
  private dirty = false;
  private saving?: Promise<void> | undefined;
  private timer?: ReturnType<typeof setTimeout>;
  private listeners = new Set<() => void>();
  private past: Edit[] = [];
  private future: Edit[] = [];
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
  edit(change: (doc: CanvasDocument) => CanvasDocument, history = true) {
    const next = change(this.doc);
    if (next === this.doc) return;
    if (history) {
      this.past = [...this.past.slice(-49), { before: this.doc, after: next }];
      this.future = [];
    }
    this.doc = next;
    this.dirty = true;
    this.publish();
    clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      void this.flush().catch(() => {});
    }, 800);
  }
  patch(id: string, patch: Partial<CanvasNode>, history = true) {
    this.edit((d) => ({ ...d, nodes: d.nodes.map((n) => (n.id === id ? { ...n, ...patch } : n)) }), history);
  }
  undo(redo = false) {
    const entry = (redo ? this.future : this.past).pop();
    if (!entry) return;
    const [from, to] = redo ? [entry.before, entry.after] : [entry.after, entry.before];
    (redo ? this.past : this.future).push(entry);
    this.edit((d) => {
      const nodes = replay(d.nodes, from.nodes, to.nodes, (live, desired) => ({
        ...desired,
        ...(live.run ? { run: live.run } : {}),
      }));
      const ids = new Set(nodes.map((n) => n.id));
      const edges = replay(d.edges, from.edges, to.edges, (_, desired) => desired).filter(
        (e) => ids.has(e.source) && ids.has(e.target),
      );
      return { ...d, nodes, edges };
    }, false);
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
  private async write() {
    while (this.dirty) {
      const snapshot = this.doc;
      this.dirty = false;
      try {
        const { project, revision } = await this.repo.save(this.projectId, snapshot, snapshot.revision);
        this.doc = { ...this.doc, revision };
        this.saved(project);
        this.publish();
      } catch (e) {
        this.dirty = true;
        if ((e as { code?: string })?.code === "STATE_VERSION_CONFLICT") {
          const fresh = await this.repo.read(this.projectId);
          this.doc = fresh.document;
          this.dirty = false;
          this.past = [];
          this.future = [];
          this.saved(fresh.project);
          this.publish();
        }
        this.problem(e);
        throw e;
      }
    }
  }
}
