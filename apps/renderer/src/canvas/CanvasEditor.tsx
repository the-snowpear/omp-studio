import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type CSSProperties,
  type KeyboardEvent,
  type MouseEvent as ReactMouseEvent,
} from "react";
import { createPortal } from "react-dom";
import {
  Background,
  BackgroundVariant,
  MiniMap,
  ReactFlow,
  ReactFlowProvider,
  SelectionMode,
  useEdgesState,
  useNodesState,
  useReactFlow,
  type XYPosition,
} from "@xyflow/react";
import "@xyflow/react/dist/base.css";
import type {
  CanvasDocument,
  CanvasEdge,
  CanvasGenKind,
  CanvasNode,
  CanvasNodeKind,
  CanvasPort,
  CanvasProject,
} from "@omp-studio/studio-protocol";
import type { StudioClient } from "@omp-studio/client-contract";
import { useI18n } from "../i18n";
import { Icon, type IconName } from "../icons";
import { motionReduced, MOTION_MS } from "../motion";
import { hostErrorMessage } from "../hostError";
import { uploadMediaBlob } from "../media/audio";
import { AudioCapturePane } from "../media/AudioCapturePane";
import { usePreviewMode } from "../preview/PreviewContext";
import { alignNodes, autoArrangeGraph, distributeNodes, matchNodeWidth, type MeasuredSize } from "./arrange";
import { CanvasContextMenu, type CanvasContextTarget, type CanvasMenuCommands } from "./CanvasContextMenu";
import { CanvasDialog } from "./CanvasDialog";
import { ConnectionWire, FlowEdgeView } from "./CanvasEdge";
import { CanvasInspector } from "./CanvasInspector";
import { CanvasLibraryDrawer, asAsset, dragType, type CanvasAsset } from "./CanvasLibraryDrawer";
import { CanvasBuffer, defaultWidth, toFlow, type FlowEdge, type FlowNode } from "./document";
import {
  applyNodeResize,
  buildExtractedPrompt,
  buildMergedTextNode,
  buildSplitTextNodes,
  findComparablePair,
  instantiateClipboard,
  mergePastedGenSettings,
  orderImagePair,
  renameCanvasNode,
  resetNodeDimensions,
  snapshotGenSettings,
  snapshotSelection,
  stripGenParams,
  swapCompareEdges,
  type GenSettingsClipboard,
  type NodeClipboard,
} from "./graphOps";
import { KIND, consumers, openCompareSlot, portFor, producers } from "./kinds";
import {
  copyImageFromUrl,
  nodeMediaUrl,
  readCompareSettings,
  renderCompareSnapshotPng,
  saveArtifactFile,
  savePngBytes,
  saveTextAsFile,
  type CompareSettings,
} from "./mediaClipboard";
import { CanvasNodeView } from "./nodes/CanvasNodeView";
import { resolveCompareImages } from "./nodes/CompareNodeFrame";
import { GenerationContext } from "./nodes/GenNodeFrame";
import {
  ActionsContext,
  BufferContext,
  nodeTitle,
  type CanvasActions,
  type GenCardHandle,
  type ResizeCommit,
  type ResizePreview,
  type VideoCardHandle,
} from "./nodes/NodeFields";
import { connectionError, type CanvasInputKind } from "./ports";
import {
  CANVAS_CLIPBOARD_MIME,
  buildPastedNodes,
  classifyPastedFile,
  extractClipboardFiles,
  pasteScopeForTarget,
  type PastedCardDraft,
} from "./paste";
import { QuickAdd, type QuickPick } from "./QuickAdd";
import { compiledPrompt } from "./requests";
import { ESTIMATED_CARD_H, estimatedHeight } from "./sizing";
import { useCanvasJobs } from "./useCanvasJobs";
import type { CanvasRepository } from "./useCanvasProjects";
import { useCanvasSession, useMediaModels } from "./useCanvasSession";

const nodeTypes = { item: CanvasNodeView };
const edgeTypes = { flow: FlowEdgeView };
const MINIMAP_KEY = "omp.canvas.minimap";
const RECIPE_LABEL = { "gen.image": "recipeImage", "gen.video": "recipeVideo", "gen.speech": "recipeSpeech" } as const;

type EditorProps = {
  client: StudioClient;
  project: CanvasProject;
  initial: CanvasDocument;
  repository: CanvasRepository;
  saved(p: CanvasProject): void;
  runtimeAvailable: boolean;
  /** Where the editor draws its save and session status, in the top bar. */
  statusSlot: HTMLElement | null;
};
/** A wire dropped on empty canvas: what it came from, so the palette can offer
 *  only what fits and the new card arrives already connected. */
type Link = { node: string; handle: "source" | "target"; port?: CanvasPort };
type Palette = { anchor: XYPosition; point: XYPosition; link?: Link };

export function CanvasEditor(props: EditorProps) {
  return (
    <ReactFlowProvider>
      <Editor {...props} />
    </ReactFlowProvider>
  );
}

function Editor({ client, project, initial, repository, saved, runtimeAvailable, statusSlot }: EditorProps) {
  const { t, resolvedLanguage } = useI18n(),
    { preview, marks } = usePreviewMode();
  const [error, setError] = useState<unknown>(),
    [notice, setNotice] = useState("");
  const [buffer] = useState(() => new CanvasBuffer(initial, project.projectId, repository, saved, setError));
  const doc = useSyncExternalStore(buffer.subscribe, buffer.get);
  const saveStatus = useSyncExternalStore(buffer.subscribeStatus, buffer.getStatus);
  const { media, error: sessionError } = useCanvasSession(client, project, preview, runtimeAvailable);
  const models = useMediaModels(media, setError),
    wake = useCanvasJobs(buffer, media, preview, setError);
  const reason = media
    ? ""
    : sessionError
      ? hostErrorMessage(sessionError, t("canvas.runtime"))
      : t(runtimeAvailable ? "canvas.connecting" : "canvas.runtime");
  const generation = useMemo(
    () => ({ media, models, reason, problem: setError, refresh: () => wake.current() }),
    [media, models, reason, wake],
  );
  const refused = useRef<string | undefined>(undefined);
  const [nodes, setNodes, onNodesChange] = useNodesState<FlowNode>([]),
    [edges, setEdges, onEdgesChange] = useEdgesState<FlowEdge>([]);
  const flow = useReactFlow<FlowNode, FlowEdge>();
  const frame = useRef<HTMLDivElement>(null),
    file = useRef<HTMLInputElement>(null);
  const [drawer, setDrawer] = useState(false),
    [record, setRecord] = useState(false),
    [minimap, setMinimap] = useState(() => localStorage.getItem(MINIMAP_KEY) !== "off");
  const [palette, setPalette] = useState<Palette>();
  const [contextMenu, setContextMenu] = useState<CanvasContextTarget>();
  const [inspectingId, setInspectingId] = useState<string>();
  const [renamingId, setRenamingId] = useState<string>();
  const [zoom, setZoom] = useState(initial.viewport.zoom);
  /** Where an asset that is still being chosen (library, import, recording) goes,
   *  and what it connects to once it arrives. */
  const pending = useRef<{ point: XYPosition; link?: Link } | undefined>(undefined);
  const pointer = useRef<XYPosition | undefined>(undefined);
  const selectNext = useRef<string[] | undefined>(undefined);
  const known = useRef<Set<string> | null>(null);
  const dragging = useRef(false);
  const resizingId = useRef<string | null>(null);
  const importLifetime = useRef<AbortController | null>(null);
  const nodeClipboard = useRef<{ readonly token: string; readonly clip: NodeClipboard } | null>(null);
  const genSettingsClipboard = useRef<GenSettingsClipboard | null>(null);
  const genHandles = useRef(new Map<string, GenCardHandle>());
  const videoHandles = useRef(new Map<string, VideoCardHandle>());
  const nodesRef = useRef(nodes);
  nodesRef.current = nodes;
  const rendered = useMemo(() => toFlow(doc), [doc.nodes, doc.edges]);

  /* Sync the document into React Flow. Cards that were not there a moment ago
     (added here, by undo, or a finished job) get `is-fresh` for one entrance. */
  useLayoutEffect(() => {
    const before = known.current;
    known.current = new Set(rendered.nodes.map((n) => n.id));
    const fresh = before ? new Set(rendered.nodes.filter((n) => !before.has(n.id)).map((n) => n.id)) : new Set<string>();
    const chosen = selectNext.current ? new Set(selectNext.current) : undefined;
    selectNext.current = undefined;
    setNodes((prev) => {
      const old = new Map(prev.map((n) => [n.id, n]));
      return rendered.nodes.map((n) => {
        const was = old.get(n.id);
        let next: FlowNode;
        if (was && resizingId.current === n.id) {
          // Keep live resize preview geometry intact even if a background job updates `data.item`.
          next = { ...was, data: n.data };
        } else if (was?.data.item === n.data.item) {
          next = was;
        } else {
          const { height: _oldH, width: _oldW, resizing: _oldR, style: _oldS, ...restWas } = was ?? {};
          next = {
            ...restWas,
            ...n,
            ...(n.width !== undefined ? { width: n.width } : {}),
            ...(n.height !== undefined ? { height: n.height } : {}),
            resizing: false,
          };
        }
        if (fresh.has(n.id)) next = { ...next, className: "is-fresh" };
        if (chosen) next = { ...next, selected: chosen.has(n.id) };
        return next;
      });
    });
    setEdges((prev) => {
      const picked = new Set(prev.filter((e) => e.selected).map((e) => e.id));
      return rendered.edges.map((e) => (picked.has(e.id) ? { ...e, selected: true } : e));
    });
    if (!fresh.size) return;
    const timer = setTimeout(
      () =>
        setNodes((ns) =>
          ns.map((n) => {
            if (!fresh.has(n.id) || !n.className) return n;
            const { className: _done, ...rest } = n;
            return rest;
          }),
        ),
      MOTION_MS.hero * 2,
    );
    return () => clearTimeout(timer);
  }, [rendered, setNodes, setEdges]);

  useEffect(() => {
    frame.current?.style.setProperty("--cnv-zoom", String(initial.viewport.zoom || 1));
  }, [initial.viewport.zoom]);

  useEffect(() => {
    const lifetime = new AbortController();
    importLifetime.current = lifetime;
    return () => {
      lifetime.abort();
      void buffer.flush().catch(() => {});
    };
  }, [buffer]);
  useEffect(() => {
    if (flow.viewportInitialized) void flow.setViewport(doc.viewport);
  }, [doc.viewport, flow.viewportInitialized]);
  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => setNotice(""), 4200);
    return () => clearTimeout(timer);
  }, [notice]);

  const duration = (ms: number) => (motionReduced() ? 0 : ms);
  const measuredMap = useCallback((): ReadonlyMap<string, MeasuredSize> => {
    const map = new Map<string, MeasuredSize>();
    for (const n of nodesRef.current) {
      const w = n.measured?.width ?? n.width;
      const h = n.measured?.height ?? n.height;
      if (w && h) map.set(n.id, { width: w, height: h });
    }
    return map;
  }, []);

  const center = useCallback(() => {
    const r = frame.current!.getBoundingClientRect();
    return flow.screenToFlowPosition({ x: r.left + r.width / 2 - 130, y: r.top + r.height / 2 - 90 });
  }, [flow]);
  /** Bring a card into view if it landed outside it; leave the view alone otherwise. */
  const reveal = useCallback(
    (point: XYPosition, width: number, height = ESTIMATED_CARD_H) => {
      const r = frame.current?.getBoundingClientRect();
      if (!r) return;
      const a = flow.flowToScreenPosition(point),
        b = flow.flowToScreenPosition({ x: point.x + width, y: point.y + height });
      if (a.x >= r.left + 24 && a.y >= r.top + 24 && b.x <= r.right - 24 && b.y <= r.bottom - 96) return;
      void flow.setCenter(point.x + width / 2, point.y + height / 2, {
        zoom: flow.getZoom(),
        duration: duration(MOTION_MS.hero),
      });
    },
    [flow],
  );
  /** The first spot at or below `point` that no card covers. */
  const free = (point: XYPosition, kind: CanvasNodeKind, d = buffer.get()) => {
    const w = defaultWidth(kind);
    const h = estimatedHeight({ kind });
    let { x, y } = point;
    for (let i = 0; i < 24; i++) {
      const hit = d.nodes.find((n) => {
        const nw = n.w ?? defaultWidth(n.kind);
        const nh = estimatedHeight(n);
        return x < n.x + nw && x + w > n.x && y < n.y + nh && y + h > n.y;
      });
      if (!hit) break;
      y = hit.y + estimatedHeight(hit) + 32;
    }
    return { x: Math.round(x / 16) * 16, y: Math.round(y / 16) * 16 };
  };
  const linkEdge = (link: Link | undefined, created: CanvasNode): CanvasEdge | undefined => {
    if (!link) return undefined;
    const other = buffer.get().nodes.find((n) => n.id === link.node);
    if (!other) return undefined;
    const [source, target] = link.handle === "source" ? [other, created] : [created, other];
    const port = link.port ?? portFor(target.kind, source.kind);
    const prospective = { ...buffer.get(), nodes: [...buffer.get().nodes, created] };
    if (!port || connectionError(prospective, source.id, target.id, port)) return undefined;
    return { id: crypto.randomUUID(), source: source.id, target: target.id, targetPort: port };
  };
  const add = (kind: CanvasNodeKind, point = center(), asset?: CanvasAsset, link?: Link) => {
    const node: CanvasNode = { id: crypto.randomUUID(), kind, ...point, ...asset };
    const edge = linkEdge(link, node);
    buffer.edit((d) => ({ ...d, nodes: [...d.nodes, node], edges: edge ? [...d.edges, edge] : d.edges }));
    selectNext.current = [node.id];
    setPalette(undefined);
    return node;
  };
  const remove = useCallback(
    (ids: readonly string[], links: readonly string[] = []) => {
      if (!ids.length && !links.length) return;
      const gone = new Set(ids),
        cut = new Set(links);
      const applied = buffer.edit((d) => {
        const nextNodes = d.nodes.filter((n) => !gone.has(n.id));
        const nextEdges = d.edges.filter((e) => !cut.has(e.id) && !gone.has(e.source) && !gone.has(e.target));
        return nextNodes.length === d.nodes.length && nextEdges.length === d.edges.length
          ? d
          : { ...d, nodes: nextNodes, edges: nextEdges };
      });
      if (applied === false) setNotice("canvas.removeBusy");
    },
    [buffer],
  );
  const commitPositions = useCallback(
    (positions: ReadonlyMap<string, XYPosition>) => {
      if (!positions.size) return;
      buffer.edit((d) => {
        let changed = false;
        const nextNodes = d.nodes.map((n) => {
          const p = positions.get(n.id);
          if (!p || (p.x === n.x && p.y === n.y)) return n;
          changed = true;
          return { ...n, ...p };
        });
        return changed ? { ...d, nodes: nextNodes } : d;
      });
    },
    [buffer],
  );

  const previewResize = useCallback(
    (id: string, next: ResizePreview) => {
      resizingId.current = id;
      setNodes((prev) =>
        prev.map((n) => {
          if (n.id !== id) return n;
          const pos = { x: next.x ?? n.position.x, y: next.y ?? n.position.y };
          const w = next.w ?? n.width;
          const { height: _prevH, width: _prevW, ...rest } = n;
          return {
            ...rest,
            position: pos,
            ...(w !== undefined ? { width: w } : {}),
            ...(next.h !== undefined ? { height: next.h } : {}),
            resizing: true,
          };
        }),
      );
    },
    [setNodes],
  );

  const cancelResize = useCallback(
    (id: string) => {
      if (resizingId.current === id) resizingId.current = null;
      const item = buffer.get().nodes.find((n) => n.id === id);
      if (!item) return;
      setNodes((prev) =>
        prev.map((n) => {
          if (n.id !== id) return n;
          const { height: _prevH, width: _prevW, ...rest } = n;
          return {
            ...rest,
            position: { x: item.x, y: item.y },
            width: item.w ?? defaultWidth(item.kind),
            ...(item.h !== undefined ? { height: item.h } : {}),
            resizing: false,
          };
        }),
      );
    },
    [buffer, setNodes],
  );

  const commitResize = useCallback(
    (id: string, next: ResizeCommit) => {
      if (resizingId.current === id) resizingId.current = null;
      let mutated = false;
      buffer.edit((d) => {
        const res = applyNodeResize(d.nodes, id, next);
        mutated = res.changed;
        return res.changed ? { ...d, nodes: res.nodes } : d;
      });
      if (!mutated) cancelResize(id);
    },
    [buffer, cancelResize],
  );

  const resetSizes = useCallback(
    (ids: readonly string[], axes: "w" | "h" | "both" = "both") => {
      buffer.edit((d) => {
        const nextNodes = resetNodeDimensions(d.nodes, ids, axes);
        return nextNodes === d.nodes ? d : { ...d, nodes: nextNodes };
      });
    },
    [buffer],
  );

  const swapCompare = useCallback(
    (compareId: string) => {
      buffer.edit((d) => {
        const nextEdges = swapCompareEdges(d.edges, compareId);
        return nextEdges === d.edges ? d : { ...d, edges: nextEdges };
      });
    },
    [buffer],
  );

  const disconnectPort = useCallback(
    (nodeId: string, port: CanvasPort) => {
      buffer.edit((d) => {
        const nextEdges = d.edges.filter((e) => !(e.target === nodeId && e.targetPort === port));
        return nextEdges.length === d.edges.length ? d : { ...d, edges: nextEdges };
      });
    },
    [buffer],
  );

  const undo = (redo = false) => {
    if (buffer.undo(redo) === false) setNotice("canvas.removeBusy");
  };

  const duplicateNodes = useCallback(
    (ids: readonly string[]) => {
      const clip = snapshotSelection(buffer.get(), ids);
      if (!clip) return;
      const cloned = instantiateClipboard(clip, { mode: "offset", dx: 32, dy: 32 });
      buffer.edit((d) => ({ ...d, nodes: [...d.nodes, ...cloned.nodes], edges: [...d.edges, ...cloned.edges] }));
      selectNext.current = cloned.nodes.map((c) => c.id);
    },
    [buffer],
  );

  const copyNodesToBuffer = useCallback(
    (ids: readonly string[], clipboardData?: DataTransfer | null) => {
      const clip = snapshotSelection(buffer.get(), ids);
      if (!clip) return;
      const token = crypto.randomUUID();
      nodeClipboard.current = { token, clip };
      if (clipboardData) {
        clipboardData.setData(CANVAS_CLIPBOARD_MIME, token);
        if (clip.nodes.length === 1 && clip.nodes[0]!.kind === "text" && clip.nodes[0]!.text) {
          clipboardData.setData("text/plain", clip.nodes[0]!.text);
        }
      }
      setNotice("canvas.copiedNodes");
    },
    [buffer],
  );

  const pasteNodesAt = useCallback(
    (point: XYPosition) => {
      const entry = nodeClipboard.current;
      if (!entry?.clip.nodes.length) return false;
      const pasted = instantiateClipboard(entry.clip, { mode: "anchor", point });
      buffer.edit((d) => ({ ...d, nodes: [...d.nodes, ...pasted.nodes], edges: [...d.edges, ...pasted.edges] }));
      selectNext.current = pasted.nodes.map((n) => n.id);
      return true;
    },
    [buffer],
  );

  const extendWithPort = useCallback(
    (from: string, kind: CanvasNodeKind, port?: CanvasPort) => {
      const source = buffer.get().nodes.find((n) => n.id === from);
      if (!source) return;
      const point = free({ x: source.x + (source.w ?? defaultWidth(source.kind)) + 112, y: source.y }, kind);
      add(kind, point, undefined, { node: from, handle: "source", ...(port ? { port } : {}) });
      reveal(point, defaultWidth(kind), estimatedHeight({ kind }));
    },
    // `add`/`free` read the live buffer.
    [buffer, reveal],
  );

  const actions = useMemo<CanvasActions>(
    () => ({
      extend(from, kind: CanvasInputKind) {
        extendWithPort(from, kind);
      },
      duplicate: duplicateNodes,
      remove,
      getZoom: () => flow.getZoom(),
      previewResize,
      commitResize,
      cancelResize,
      resetSize: (id, axes = "both") => resetSizes([id], axes),
      inspect: (id) => setInspectingId(id),
      renameNode: (id) => setRenamingId(id),
      swapCompare,
      disconnectPort,
      registerGen: (id, handle) => {
        if (handle) genHandles.current.set(id, handle);
        else genHandles.current.delete(id);
      },
      registerVideo: (id, handle) => {
        if (handle) videoHandles.current.set(id, handle);
        else videoHandles.current.delete(id);
      },
    }),
    [extendWithPort, duplicateNodes, remove, flow, previewResize, commitResize, cancelResize, resetSizes, swapCompare, disconnectPort],
  );

  // Capped, so fitting two small cards does not blow them up to fill the window.
  const fit = () => void flow.fitView({ padding: 0.2, maxZoom: 1.1, duration: duration(MOTION_MS.slow) });
  const focusNode = useCallback(
    (nodeId: string) => {
      const node = buffer.get().nodes.find((n) => n.id === nodeId);
      if (!node) return;
      const m = measuredMap().get(nodeId);
      const w = node.w ?? m?.width ?? defaultWidth(node.kind);
      const h = node.h ?? m?.height ?? estimatedHeight(node);
      void flow.setCenter(node.x + w / 2, node.y + h / 2, {
        zoom: Math.max(0.75, Math.min(1.15, flow.getZoom())),
        duration: duration(MOTION_MS.slow),
      });
    },
    [buffer, flow, measuredMap],
  );

  const imports = async (files: File[], point: XYPosition, link?: Link) => {
    const signal = importLifetime.current?.signal;
    if (preview || !signal || signal.aborted) return;
    for (const [i, f] of files.entries()) {
      if (signal.aborted) return;
      if (!/^(image|audio|video)\//u.test(f.type) || f.size > 64 * 1024 * 1024) {
        setNotice("canvas.fileLimit");
        continue;
      }
      try {
        const a = asAsset(
          await uploadMediaBlob(f, f.name, { workspaceId: project.workspaceId, sessionId: media?.sessionId ?? project.sessionId }, signal),
        );
        if (signal.aborted) return;
        if (a) add(a.kind, { x: point.x + i * 288, y: point.y }, a, i === 0 ? link : undefined);
      } catch (e) {
        if (signal.aborted) return;
        setError(e);
      }
    }
  };

  const commitPastedDrafts = (drafts: readonly PastedCardDraft[], point: XYPosition) => {
    if (!drafts.length) return;
    const created = buildPastedNodes(drafts, point, (pt, kind) => free(pt, kind));
    buffer.edit((d) => ({ ...d, nodes: [...d.nodes, ...created] }));
    selectNext.current = created.map((n) => n.id);
    const first = created[0]!;
    reveal({ x: first.x, y: first.y }, first.w ?? defaultWidth(first.kind), estimatedHeight(first));
  };

  const pasteFilesAsCards = async (files: readonly File[], point: XYPosition) => {
    const signal = importLifetime.current?.signal;
    if (!signal || signal.aborted) return false;

    const mediaFiles: File[] = [];
    const textFiles: File[] = [];
    let skippedOversize = 0;
    let skippedUnsupported = 0;

    for (const f of files) {
      const classified = classifyPastedFile(f);
      if (classified.category === "media") mediaFiles.push(classified.file);
      else if (classified.category === "text") textFiles.push(classified.file);
      else if (classified.category === "oversize") skippedOversize += 1;
      else skippedUnsupported += 1;
    }

    const drafts: PastedCardDraft[] = [];
    for (const tf of textFiles) {
      if (signal.aborted) return true;
      try {
        const text = await tf.text();
        if (text.trim()) drafts.push({ kind: "text", text, title: tf.name });
        else skippedUnsupported += 1;
      } catch {
        skippedUnsupported += 1;
      }
    }

    if (mediaFiles.length) {
      if (preview) {
        if (drafts.length) commitPastedDrafts(drafts, point);
        setNotice("canvas.demoDisabled");
        return true;
      }
      setNotice("canvas.pastingMedia");
      for (const f of mediaFiles) {
        if (signal.aborted) return true;
        try {
          const asset = asAsset(
            await uploadMediaBlob(f, f.name, { workspaceId: project.workspaceId, sessionId: media?.sessionId ?? project.sessionId }, signal),
          );
          if (signal.aborted) return true;
          if (asset) drafts.push(asset);
        } catch (e) {
          if (signal.aborted) return true;
          setError(e);
        }
      }
    }

    if (drafts.length) {
      commitPastedDrafts(drafts, point);
      if (skippedOversize > 0) setNotice("canvas.fileLimit");
      else if (skippedUnsupported > 0) setNotice("canvas.pasteUnsupported");
      else if (mediaFiles.length) setNotice("");
      return true;
    }
    if (skippedOversize > 0) {
      setNotice("canvas.fileLimit");
      return true;
    }
    if (skippedUnsupported > 0) {
      setNotice("canvas.pasteUnsupported");
      return true;
    }
    return false;
  };

  const pasteFromDesktopOs = async (point: XYPosition, options?: { readonly filesOnly?: boolean }): Promise<boolean> => {
    const pasteMedia = globalThis.ompStudioChrome?.pasteClipboardMedia;
    if (!pasteMedia || preview) return false;
    const signal = importLifetime.current?.signal;
    if (!signal || signal.aborted) return false;
    let showedBusy = false;
    const busyTimer = setTimeout(() => {
      if (!signal.aborted) {
        showedBusy = true;
        setNotice("canvas.pastingMedia");
      }
    }, 150);
    const clearBusy = () => {
      clearTimeout(busyTimer);
      if (showedBusy) setNotice((prev) => (prev === "canvas.pastingMedia" ? "" : prev));
    };
    try {
      const result = await pasteMedia({
        workspaceId: project.workspaceId,
        ...(media?.sessionId ?? project.sessionId ? { sessionId: media?.sessionId ?? project.sessionId } : {}),
        ...(options?.filesOnly ? { filesOnly: true } : {}),
      });
      clearBusy();
      if (signal.aborted) return true;
      if (!result.ok) {
        setError(new Error(result.message));
        return true;
      }
      const drafts: PastedCardDraft[] = [];
      for (const entry of result.items) {
        if (entry.kind === "artifact") {
          const asset = asAsset(entry.artifact);
          if (asset) drafts.push(asset);
        } else if (entry.text.trim()) {
          drafts.push({ kind: "text", text: entry.text, ...(entry.title ? { title: entry.title } : {}) });
        }
      }
      if (drafts.length) {
        commitPastedDrafts(drafts, point);
        if (result.skippedOversize > 0) setNotice("canvas.fileLimit");
        else if (result.skippedUnsupported > 0) setNotice("canvas.pasteUnsupported");
        return true;
      }
      if (result.skippedOversize > 0) {
        setNotice("canvas.fileLimit");
        return true;
      }
      if (result.skippedUnsupported > 0) {
        setNotice("canvas.pasteUnsupported");
        return true;
      }
      return false;
    } catch (e) {
      clearBusy();
      if (!signal.aborted) setError(e);
      return true;
    } finally {
      clearTimeout(busyTimer);
    }
  };

  const smartPaste = async (
    point: XYPosition,
    snapshot?: { readonly files: readonly File[]; readonly text: string },
  ) => {
    // 1. Desktop OS clipboard first when available: streams copied Explorer/Finder files
    //    directly from disk (avoids Finder QuickLook icon PNGs and renderer RAM copies).
    //    Pass `filesOnly: true` when plain text is present so Office/Excel text stays text
    //    rather than turning into a clipboard bitmap, while copied files still win.
    if (await pasteFromDesktopOs(point, { filesOnly: Boolean(snapshot?.text.trim()) })) return;

    // 2. Native DataTransfer files (screenshots, browser mode, or files not covered above).
    if (snapshot?.files.length && (await pasteFilesAsCards(snapshot.files, point))) return;

    // 3. Web Async Clipboard media fallback (when triggered from context menu or without DataTransfer).
    if (!snapshot) {
      try {
        if (navigator.clipboard?.read) {
          const items = await navigator.clipboard.read();
          const files: File[] = [];
          for (const item of items) {
            const mediaType = item.types.find((type) => /^(image|video|audio)\//u.test(type));
            if (mediaType) {
              const blob = await item.getType(mediaType);
              const ext = mediaType.split("/")[1]?.replace(/[^a-z0-9]/gi, "") || "png";
              files.push(new File([blob], `clipboard.${ext}`, { type: mediaType }));
            }
          }
          if (files.length && (await pasteFilesAsCards(files, point))) return;
        }
      } catch { /* fall through to plain text */ }
    }

    // 4. Plain text -> Text card.
    const inlineText = snapshot?.text ?? "";
    if (inlineText.trim()) {
      commitPastedDrafts([{ kind: "text", text: inlineText }], point);
      return;
    }
    if (!snapshot) {
      try {
        if (navigator.clipboard?.readText) {
          const text = await navigator.clipboard.readText();
          if (text.trim()) {
            commitPastedDrafts([{ kind: "text", text }], point);
            return;
          }
        }
        setNotice("canvas.clipboardEmpty");
      } catch {
        setNotice("canvas.clipboardDenied");
      }
      return;
    }
    setNotice("canvas.clipboardEmpty");
  };

  const pasteHandlersRef = useRef({
    copy: (_e: ClipboardEvent) => {},
    paste: (_e: ClipboardEvent) => {},
  });
  pasteHandlersRef.current = {
    copy: (event: ClipboardEvent) => {
      const scope = pasteScopeForTarget(event.target, frame.current);
      if (scope.kind !== "canvas") return;
      if (window.getSelection()?.toString()) return;
      const chosen = nodesRef.current.filter((n) => n.selected).map((n) => n.id);
      if (!chosen.length) return;
      event.preventDefault();
      copyNodesToBuffer(chosen, event.clipboardData);
    },
    paste: (event: ClipboardEvent) => {
      const scope = pasteScopeForTarget(event.target, frame.current);
      if (scope.kind === "ignore") return;
      const data = event.clipboardData;
      // Snapshot DataTransfer synchronously; Chromium clears it once the event handler yields.
      const files = extractClipboardFiles(data);
      const text = data?.getData("text/plain") ?? "";
      const html = data?.getData("text/html") ?? "";
      const marker = data?.getData(CANVAS_CLIPBOARD_MIME) ?? "";

      if (scope.kind === "editable") {
        // Plain text stays in the focused textarea/input; media files become cards beside it.
        const mediaFiles = files.filter((f) => classifyPastedFile(f).category === "media");
        const hasText = !!(text || html);
        if (!mediaFiles.length && (hasText || preview || !globalThis.ompStudioChrome?.pasteClipboardMedia)) return;
        event.preventDefault();
        const host = scope.nodeId ? buffer.get().nodes.find((n) => n.id === scope.nodeId) : undefined;
        const point = host
          ? { x: host.x + (host.w ?? defaultWidth(host.kind)) + 96, y: host.y }
          : center();
        void (async () => {
          if (!(await pasteFromDesktopOs(point)) && mediaFiles.length) {
            await pasteFilesAsCards(mediaFiles, point);
          }
        })();
        return;
      }

      event.preventDefault();
      const at = pointer.current ? flow.screenToFlowPosition(pointer.current) : center();
      if (marker && nodeClipboard.current?.token === marker) {
        pasteNodesAt(at);
        return;
      }
      void smartPaste(at, { files, text });
    },
  };

  useEffect(() => {
    const onCopy = (e: ClipboardEvent) => pasteHandlersRef.current.copy(e);
    const onPaste = (e: ClipboardEvent) => pasteHandlersRef.current.paste(e);
    window.addEventListener("copy", onCopy);
    window.addEventListener("paste", onPaste);
    return () => {
      window.removeEventListener("copy", onCopy);
      window.removeEventListener("paste", onPaste);
    };
  }, []);

  /** Place an asset that was picked in the drawer, the file dialog or the recorder. */
  const landAsset = (a: CanvasAsset) => {
    const target = pending.current;
    pending.current = undefined;
    const point = target?.point ?? free(center(), a.kind);
    add(a.kind, point, a, target?.link);
    reveal(point, defaultWidth(a.kind));
  };
  const openPalette = (clientX: number, clientY: number, link?: Link) => {
    const r = frame.current!.getBoundingClientRect();
    setContextMenu(undefined);
    setPalette({
      point: flow.screenToFlowPosition({ x: clientX, y: clientY }),
      anchor: {
        x: Math.max(12, Math.min(clientX - r.left, r.width - 332)),
        y: Math.max(12, Math.min(clientY - r.top, r.height - 420)),
      },
      ...(link ? { link } : {}),
    });
  };
  const choose = (id: QuickPick) => {
    const p = palette;
    if (!p) return;
    setPalette(undefined);
    if (id === "library" || id === "import" || id === "record") {
      pending.current = { point: p.point, ...(p.link ? { link: p.link } : {}) };
      if (id === "library") setDrawer(true);
      else if (id === "import") file.current?.click();
      else setRecord(true);
      return;
    }
    const point =
      p.link?.handle === "target" ? { x: p.point.x - defaultWidth(id) - 24, y: p.point.y - 40 } : { x: p.point.x, y: p.point.y - 40 };
    add(id, point, undefined, p.link);
    reveal(point, defaultWidth(id), estimatedHeight({ kind: id }));
  };
  const paletteOnly = (link?: Link): QuickPick[] | undefined => {
    if (!link) return undefined;
    const from = buffer.get().nodes.find((n) => n.id === link.node);
    if (!from) return undefined;
    if (link.handle === "source") return consumers(from.kind);
    if (!link.port) return [];
    const kinds = producers(link.port);
    const picks: QuickPick[] = kinds.includes("text") ? ["text"] : [];
    if (kinds.some((k) => k !== "text")) picks.push("library", "import");
    if (kinds.includes("audio")) picks.push("record");
    return picks;
  };
  /** Ready-made starting chains for an empty canvas. */
  const recipe = (gen: CanvasGenKind) => {
    const origin = center();
    const text: CanvasNode = { id: crypto.randomUUID(), kind: "text", x: origin.x - 180, y: origin.y, text: "" };
    const target: CanvasNode = { id: crypto.randomUUID(), kind: gen, x: origin.x + 160, y: origin.y - 48 };
    const port = portFor(gen, "text");
    buffer.edit((d) => ({
      ...d,
      nodes: [...d.nodes, text, target],
      edges: port ? [...d.edges, { id: crypto.randomUUID(), source: text.id, target: target.id, targetPort: port }] : d.edges,
    }));
    selectNext.current = [text.id];
    setTimeout(() => fit(), MOTION_MS.fast);
  };

  const comparePairIds = (pair: readonly [string, string]) => {
    const d = buffer.get();
    const ordered = orderImagePair(d, pair);
    if (!ordered) return;
    const [a, b] = ordered;
    const rightEdge = Math.max(a.x + (a.w ?? defaultWidth(a.kind)), b.x + (b.w ?? defaultWidth(b.kind)));
    const point = free({ x: rightEdge + 112, y: Math.round((a.y + b.y) / 2) }, "compare", d);
    const compareNode: CanvasNode = { id: crypto.randomUUID(), kind: "compare", ...point };
    buffer.edit((cur) => ({
      ...cur,
      nodes: [...cur.nodes, compareNode],
      edges: [
        ...cur.edges,
        { id: crypto.randomUUID(), source: a.id, target: compareNode.id, targetPort: "imageA" },
        { id: crypto.randomUUID(), source: b.id, target: compareNode.id, targetPort: "imageB" },
      ],
    }));
    selectNext.current = [compareNode.id];
    reveal(point, defaultWidth("compare"), estimatedHeight({ kind: "compare" }));
  };

  const copyImageNode = async (node: CanvasNode) => {
    const url = nodeMediaUrl("image", node.artifactId, preview);
    if (!url) return;
    try {
      const result = await copyImageFromUrl(url, node.mimeType);
      if (result.ok) setNotice("canvas.copiedImage");
      else setError(new Error(result.message ?? t("canvas.clipboardDenied")));
    } catch (e) {
      setError(e);
    }
  };

  const saveArtifactById = async (artifactId: string) => {
    if (preview) return;
    try {
      const result = await saveArtifactFile(artifactId);
      const cancelled = "cancelled" in result && result.cancelled;
      if (result.ok && !cancelled) setNotice("canvas.savedFile");
      else if (!result.ok && !cancelled) setError(result);
    } catch (e) {
      setError(e);
    }
  };

  const saveCompareSnapshot = async (compareId: string) => {
    if (preview) return;
    const d = buffer.get();
    const node = d.nodes.find((n) => n.id === compareId && n.kind === "compare");
    if (!node) return;
    const { a, b } = resolveCompareImages(node, d, preview);
    if (!a?.url && !b?.url) return;
    try {
      const bytes = await renderCompareSnapshotPng(a?.url, b?.url, readCompareSettings(node.params));
      const result = await savePngBytes(bytes, `${nodeTitle(node, "compare")}.png`);
      if (result.ok) setNotice("canvas.savedFile");
      else if (!result.cancelled && result.message) setError(new Error(result.message));
    } catch (e) {
      setError(e);
    }
  };

  const patchCompare = (compareId: string, patch: Partial<CompareSettings>) => {
    const current = buffer.get().nodes.find((n) => n.id === compareId)?.params ?? {};
    buffer.patch(compareId, { params: { ...current, ...patch } }, false);
  };

  const buildMenuCommands = (): CanvasMenuCommands => ({
    addNodeAt: (kind, point) => {
      add(kind, { x: Math.round(point.x), y: Math.round(point.y) });
    },
    openQuickAdd: (client) => openPalette(client.x, client.y),
    openLibrary: (point) => {
      pending.current = point ? { point } : undefined;
      setDrawer(true);
    },
    openImport: (point) => {
      pending.current = point ? { point } : undefined;
      file.current?.click();
    },
    openRecord: (point) => {
      pending.current = point ? { point } : undefined;
      setRecord(true);
    },
    pasteNodesAt: (point) => {
      pasteNodesAt(point);
    },
    smartPaste: (point) => void smartPaste(point),
    canPasteNodes: !!nodeClipboard.current?.clip.nodes.length,
    copyNodes: (ids) => copyNodesToBuffer(ids),
    duplicateNodes,
    deleteNodes: (ids) => remove(ids),
    deleteEdge: (edgeId) => remove([], [edgeId]),
    focusNode,
    fitView: fit,
    fitNodes: (ids) => {
      void flow.fitView({ nodes: ids.map((id) => ({ id })), padding: 0.25, maxZoom: 1.15, duration: duration(MOTION_MS.slow) });
    },
    resetZoom: () => void flow.zoomTo(1, { duration: duration(MOTION_MS.slow) }),
    toggleMinimap: () => {
      localStorage.setItem(MINIMAP_KEY, minimap ? "off" : "on");
      setMinimap(!minimap);
    },
    minimap,
    selectAll: () => {
      setNodes((ns) => ns.map((n) => ({ ...n, selected: true })));
      setEdges((es) => es.map((e) => ({ ...e, selected: true })));
    },
    undo: () => undo(false),
    redo: () => undo(true),
    canUndo: buffer.canUndo(),
    canRedo: buffer.canRedo(),
    autoArrange: () => {
      const m = measuredMap();
      buffer.edit((d) => {
        const arranged = autoArrangeGraph(d.nodes, d.edges, m);
        return arranged === d.nodes ? d : { ...d, nodes: arranged };
      });
      setTimeout(() => fit(), MOTION_MS.fast);
    },
    align: (ids, axis) => {
      const m = measuredMap();
      buffer.edit((d) => {
        const nextNodes = alignNodes(d.nodes, ids, axis, m);
        return nextNodes === d.nodes ? d : { ...d, nodes: nextNodes };
      });
    },
    distribute: (ids, axis) => {
      const m = measuredMap();
      buffer.edit((d) => {
        const nextNodes = distributeNodes(d.nodes, ids, axis, m);
        return nextNodes === d.nodes ? d : { ...d, nodes: nextNodes };
      });
    },
    matchWidth: (ids) => {
      const m = measuredMap();
      buffer.edit((d) => {
        const nextNodes = matchNodeWidth(d.nodes, ids, m);
        return nextNodes === d.nodes ? d : { ...d, nodes: nextNodes };
      });
    },
    resetSizes: (ids) => resetSizes(ids, "both"),
    renameNode: (id) => setRenamingId(id),
    disconnectNode: (id) => {
      buffer.edit((d) => {
        const nextEdges = d.edges.filter((e) => e.targetPort === "result" || (e.source !== id && e.target !== id));
        return nextEdges.length === d.edges.length ? d : { ...d, edges: nextEdges };
      });
    },
    inspectNode: (id) => setInspectingId(id),
    copyImage: (node) => void copyImageNode(node),
    saveArtifact: (artifactId) => void saveArtifactById(artifactId),
    copyText: (text, noticeKey = "canvas.copied") => {
      void navigator.clipboard?.writeText(text).then(
        () => setNotice(noticeKey),
        () => setNotice("canvas.clipboardDenied"),
      );
    },
    pasteAppendText: (nodeId) => {
      void navigator.clipboard?.readText().then(
        (clip) => {
          if (!clip) return;
          const node = buffer.get().nodes.find((n) => n.id === nodeId);
          if (!node) return;
          buffer.patch(nodeId, { text: (node.text ? `${node.text}\n${clip}` : clip).slice(0, 20000) });
        },
        () => setNotice("canvas.clipboardDenied"),
      );
    },
    saveTextNode: (node) => {
      if (!node.text) return;
      saveTextAsFile(node.text, nodeTitle(node, "note"));
      setNotice("canvas.savedFile");
    },
    splitTextCard: (nodeId) => {
      const node = buffer.get().nodes.find((n) => n.id === nodeId);
      const split = node ? buildSplitTextNodes(node) : null;
      if (!split) return;
      buffer.edit((d) => ({
        ...d,
        nodes: [...d.nodes.map((n) => (n.id === nodeId ? { ...n, text: split.firstText } : n)), ...split.extras],
      }));
      selectNext.current = [nodeId, ...split.extras.map((e) => e.id)];
    },
    clearTextCard: (nodeId) => buffer.patch(nodeId, { text: "" }),
    mergeTextCards: (ids) => {
      const d = buffer.get();
      const created = buildMergedTextNode(d, ids, (origin) => free(origin, "text", d));
      if (!created) return;
      buffer.edit((cur) => ({ ...cur, nodes: [...cur.nodes, created] }));
      selectNext.current = [created.id];
      reveal({ x: created.x, y: created.y }, defaultWidth("text"));
    },
    captureVideoFrame: (nodeId) => {
      if (preview) return;
      const handle = videoHandles.current.get(nodeId);
      const source = buffer.get().nodes.find((n) => n.id === nodeId);
      if (!handle || !source) return;
      void handle.captureFrame().then((frameFile) => {
        if (!frameFile) {
          setNotice("canvas.captureFrameFailed");
          return;
        }
        const point = free({ x: source.x + (source.w ?? defaultWidth(source.kind)) + 96, y: source.y }, "image");
        void imports([frameFile], point);
      });
    },
    extendWithPort,
    sendToCompare: (imageId, compareNodeId) => {
      if (compareNodeId) {
        const d = buffer.get();
        const slot = openCompareSlot(d.edges, compareNodeId);
        if (slot && !connectionError(d, imageId, compareNodeId, slot)) {
          buffer.edit((cur) => ({
            ...cur,
            edges: [...cur.edges, { id: crypto.randomUUID(), source: imageId, target: compareNodeId, targetPort: slot }],
          }));
          selectNext.current = [compareNodeId];
          focusNode(compareNodeId);
          return;
        }
      }
      extendWithPort(imageId, "compare", "imageA");
    },
    compareImages: comparePairIds,
    compareGeneratorOutputs: (genId) => {
      const pair = findComparablePair(buffer.get(), genId);
      if (pair) comparePairIds(pair);
    },
    hasComparableOutputs: (genId) => !!findComparablePair(buffer.get(), genId),
    compiledPrompt: (genId) => {
      const d = buffer.get();
      const node = d.nodes.find((n) => n.id === genId);
      return node ? compiledPrompt(node, d) : "";
    },
    extractGenPrompt: (genId) => {
      const d = buffer.get();
      const node = d.nodes.find((n) => n.id === genId);
      const extracted = node ? buildExtractedPrompt(node, (origin) => free(origin, "text", d)) : null;
      if (!extracted) return;
      buffer.edit((cur) => ({
        ...cur,
        nodes: [...cur.nodes.map((n) => (n.id === genId ? { ...n, params: extracted.nextParams } : n)), extracted.created],
        edges: [...cur.edges, { id: crypto.randomUUID(), source: extracted.created.id, target: genId, targetPort: extracted.port }],
      }));
      selectNext.current = [extracted.created.id];
      reveal({ x: extracted.created.x, y: extracted.created.y }, defaultWidth("text"));
    },
    copyGenSettings: (genId) => {
      const node = buffer.get().nodes.find((n) => n.id === genId);
      const snap = node ? snapshotGenSettings(node) : null;
      if (!snap) return;
      genSettingsClipboard.current = snap;
      setNotice("canvas.copiedSettings");
    },
    pasteGenSettings: (genId) => {
      const clip = genSettingsClipboard.current;
      const node = buffer.get().nodes.find((n) => n.id === genId);
      const patch = clip && node ? mergePastedGenSettings(node, clip) : null;
      if (patch) buffer.patch(genId, patch);
    },
    canPasteGenSettings: (kind) => genSettingsClipboard.current?.kind === kind,
    resetGenParams: (genId) => {
      const node = buffer.get().nodes.find((n) => n.id === genId);
      if (node) buffer.patch(genId, { params: stripGenParams(node) });
    },
    genHandle: (genId) => genHandles.current.get(genId),
    patchCompare,
    swapCompare,
    saveCompareSnapshot: (compareId) => void saveCompareSnapshot(compareId),
  });

  const onKeyDown = (event: KeyboardEvent) => {
    if ((event.target as HTMLElement).closest("input,textarea,select,[contenteditable=true],[role=combobox],dialog,.cnv-palette,.cnv-ctx"))
      return;
    const key = event.key.toLowerCase(),
      mod = event.ctrlKey || event.metaKey;
    const chosen = nodes.filter((n) => n.selected).map((n) => n.id);
    if (mod && key === "z") undo(event.shiftKey);
    else if (mod && key === "y") undo(true);
    else if (mod && key === "a") {
      setNodes((ns) => ns.map((n) => ({ ...n, selected: true })));
      setEdges((es) => es.map((e) => ({ ...e, selected: true })));
    } else if (mod && key === "d") duplicateNodes(chosen);
    else if (key === "delete" || key === "backspace") {
      remove(chosen, edges.filter((e) => e.selected).map((e) => e.id));
    } else if (key === "f" && !mod) fit();
    else if ((key === "tab" || key === "/") && !mod) {
      const r = frame.current!.getBoundingClientRect();
      const at = pointer.current ?? { x: r.left + r.width / 2, y: r.top + r.height / 2 };
      openPalette(at.x, at.y);
    } else if (key === "escape") {
      setPalette(undefined);
      setContextMenu(undefined);
      setDrawer(false);
    } else return;
    event.preventDefault();
    event.stopPropagation();
  };

  const onNodeContextMenu = (event: ReactMouseEvent, node: FlowNode) => {
    event.preventDefault();
    setPalette(undefined);
    const chosen = nodesRef.current.filter((n) => n.selected).map((n) => n.id);
    if (chosen.length >= 2 && chosen.includes(node.id)) {
      setContextMenu({ kind: "selection", client: { x: event.clientX, y: event.clientY }, nodeIds: chosen });
      return;
    }
    setNodes((ns) => ns.map((n) => ({ ...n, selected: n.id === node.id })));
    let selectedText = "";
    const active = event.target as HTMLElement | null;
    if (active instanceof HTMLTextAreaElement || active instanceof HTMLInputElement) {
      if (active.selectionStart !== null && active.selectionEnd !== null && active.selectionEnd > active.selectionStart) {
        selectedText = active.value.slice(active.selectionStart, active.selectionEnd);
      }
    }
    setContextMenu({
      kind: "node",
      client: { x: event.clientX, y: event.clientY },
      nodeId: node.id,
      ...(selectedText ? { selectedText } : {}),
    });
  };

  const tool = (key: string, icon: IconName, run: () => void, opts: { disabled?: boolean; pressed?: boolean; hue?: string } = {}) => (
    <button
      type="button"
      className="cnv-dock-btn"
      aria-label={t(`canvas.${key}`)}
      aria-pressed={opts.pressed}
      data-tip={t(opts.disabled && preview && marks ? "canvas.demoDisabled" : `canvas.${key}`)}
      style={opts.hue ? ({ "--k": opts.hue } as CSSProperties) : undefined}
      onClick={run}
      disabled={opts.disabled}
    >
      <Icon name={icon} />
    </button>
  );
  const message =
    (error as { code?: string })?.code === "STATE_VERSION_CONFLICT"
      ? t("canvas.conflict")
      : error
        ? hostErrorMessage(error, t("canvas.error"))
        : notice
          ? t(notice)
          : "";
  const session = preview ? "ready" : media ? "ready" : sessionError || !runtimeAvailable ? "offline" : "connecting";
  const status = statusSlot
    ? createPortal(
        <>
          <span className="cnv-chip" data-tone={saveStatus === "failed" ? "bad" : saveStatus === "saved" ? "ok" : "live"} role="status">
            <i aria-hidden="true" />
            {t(
              saveStatus === "saved"
                ? "canvas.saved"
                : saveStatus === "failed"
                  ? "canvas.saveFailed"
                  : saveStatus === "saving"
                    ? "canvas.saving"
                    : "canvas.unsaved",
            )}
          </span>
          <span
            className="cnv-chip"
            data-tone={session === "ready" ? "ok" : session === "offline" ? "bad" : "live"}
            data-tip={reason || t("canvas.sessionReady")}
          >
            <Icon name="cpu" extra="sm" />
            {t(session === "ready" ? "canvas.sessionOn" : session === "offline" ? "canvas.sessionOff" : "canvas.sessionWait")}
          </span>
        </>,
        statusSlot,
      )
    : null;

  const inspectingNode = inspectingId ? doc.nodes.find((n) => n.id === inspectingId) : undefined;
  const renamingNode = renamingId ? doc.nodes.find((n) => n.id === renamingId) : undefined;

  return (
    <BufferContext.Provider value={buffer}>
      <GenerationContext.Provider value={generation}>
        <ActionsContext.Provider value={actions}>
          {status}
          <div
            className="cnv-editor"
            ref={frame}
            tabIndex={0}
            data-empty={!doc.nodes.length || undefined}
            onKeyDownCapture={onKeyDown}
            onPointerMove={(e) => {
              pointer.current = { x: e.clientX, y: e.clientY };
              const r = frame.current!.getBoundingClientRect();
              frame.current!.style.setProperty("--mx", `${e.clientX - r.left}px`);
              frame.current!.style.setProperty("--my", `${e.clientY - r.top}px`);
            }}
            onPointerLeave={() => frame.current?.style.removeProperty("--mx")}
            onPointerDown={(e) => {
              if (!(e.target as HTMLElement).closest("button,input,textarea,select,video,audio,[tabindex],dialog,.cnv-palette,.cnv-ctx"))
                frame.current?.focus({ preventScroll: true });
            }}
            onDoubleClick={(e) => {
              if ((e.target as Element).classList.contains("react-flow__pane")) openPalette(e.clientX, e.clientY);
            }}
            onDragOver={(e) => {
              if (e.dataTransfer.types.includes(dragType) || e.dataTransfer.types.includes("Files")) {
                e.preventDefault();
                frame.current!.dataset.dropping = "true";
              }
            }}
            onDragLeave={(e) => {
              if (e.currentTarget === e.target || !e.currentTarget.contains(e.relatedTarget as Node))
                delete frame.current!.dataset.dropping;
            }}
            onDrop={(e) => {
              e.preventDefault();
              delete frame.current!.dataset.dropping;
              const point = flow.screenToFlowPosition({ x: e.clientX, y: e.clientY });
              const raw = e.dataTransfer.getData(dragType);
              if (raw) {
                try {
                  const a = asAsset(JSON.parse(raw));
                  if (a) add(a.kind, point, a);
                } catch {
                  setNotice("canvas.uploadError");
                }
              } else void imports(Array.from(e.dataTransfer.files), point);
            }}
          >
            <div className="cnv-aura" aria-hidden="true">
              <i />
              <i />
            </div>
            <ReactFlow<FlowNode, FlowEdge>
              nodes={nodes}
              edges={edges}
              nodeTypes={nodeTypes}
              edgeTypes={edgeTypes}
              connectionLineComponent={ConnectionWire}
              onNodesChange={(changes) => {
                onNodesChange(changes);
                if (dragging.current || resizingId.current) return;
                commitPositions(
                  new Map(
                    changes.flatMap((c) =>
                      c.type === "position" && c.dragging === false && c.position ? [[c.id, c.position] as const] : [],
                    ),
                  ),
                );
              }}
              onEdgesChange={onEdgesChange}
              ariaLabelConfig={{
                "node.a11yDescription.default": t("canvas.nodeKeys"),
                "node.a11yDescription.keyboardDisabled": t("canvas.selectNode"),
                "edge.a11yDescription.default": t("canvas.edgeKeys"),
                "handle.ariaLabel": t("canvas.port"),
                "minimap.ariaLabel": t("canvas.minimap"),
                "node.a11yDescription.ariaLiveMessage": ({ x, y }) =>
                  resolvedLanguage === "zh" ? `节点位置 ${x}, ${y}` : `Node position ${x}, ${y}`,
              }}
              onConnectStart={() => {
                refused.current = undefined;
                setPalette(undefined);
                setContextMenu(undefined);
              }}
              isValidConnection={(c) => {
                refused.current = connectionError(buffer.get(), c.source, c.target, c.targetHandle as CanvasPort | null);
                return !refused.current;
              }}
              onConnectEnd={(event, state) => {
                if (state.isValid) return;
                if (refused.current) {
                  setNotice(refused.current);
                  return;
                }
                const target = event.target as Element | null;
                if (!state.fromHandle || !state.fromNode || !target?.classList.contains("react-flow__pane")) return;
                const at = "changedTouches" in event ? event.changedTouches[0]! : (event as globalThis.MouseEvent);
                const link: Link = {
                  node: state.fromNode.id,
                  handle: state.fromHandle.type,
                  ...(state.fromHandle.type === "target" && state.fromHandle.id ? { port: state.fromHandle.id as CanvasPort } : {}),
                };
                if (paletteOnly(link)?.length) openPalette(at.clientX, at.clientY, link);
              }}
              onConnect={(c) =>
                buffer.edit((d) => ({
                  ...d,
                  edges: [...d.edges, { id: crypto.randomUUID(), source: c.source, target: c.target, targetPort: c.targetHandle as CanvasPort }],
                }))
              }
              onPaneContextMenu={(event) => {
                event.preventDefault();
                setPalette(undefined);
                setContextMenu({
                  kind: "pane",
                  client: { x: event.clientX, y: event.clientY },
                  flow: flow.screenToFlowPosition({ x: event.clientX, y: event.clientY }),
                });
              }}
              onNodeContextMenu={onNodeContextMenu}
              onSelectionContextMenu={(event, selectedNodes) => {
                event.preventDefault();
                setPalette(undefined);
                const ids = selectedNodes.map((n) => n.id);
                if (ids.length >= 2) {
                  setContextMenu({ kind: "selection", client: { x: event.clientX, y: event.clientY }, nodeIds: ids });
                } else if (ids.length === 1) {
                  setContextMenu({ kind: "node", client: { x: event.clientX, y: event.clientY }, nodeId: ids[0]! });
                }
              }}
              onEdgeContextMenu={(event, edge) => {
                event.preventDefault();
                setPalette(undefined);
                setEdges((es) => es.map((e) => ({ ...e, selected: e.id === edge.id })));
                setContextMenu({ kind: "edge", client: { x: event.clientX, y: event.clientY }, edgeId: edge.id });
              }}
              defaultViewport={initial.viewport}
              onlyRenderVisibleElements
              minZoom={0.1}
              maxZoom={4}
              snapToGrid={false}
              selectionOnDrag
              selectionMode={SelectionMode.Partial}
              panOnDrag={[1]}
              panActivationKeyCode="Space"
              panOnScroll={false}
              zoomOnDoubleClick={false}
              deleteKeyCode={null}
              onPaneClick={() => {
                setPalette(undefined);
                setContextMenu(undefined);
                frame.current?.focus({ preventScroll: true });
              }}
              onNodeDragStart={() => {
                dragging.current = true;
                setContextMenu(undefined);
              }}
              onNodeDragStop={(_, node, group) => {
                commitPositions(new Map((group.length ? group : [node]).map((n) => [n.id, n.position])));
                dragging.current = false;
              }}
              onMove={(_, v) => {
                setZoom(v.zoom);
                frame.current?.style.setProperty("--cnv-zoom", String(v.zoom || 1));
              }}
              onMoveEnd={(_, v) => {
                const old = buffer.get().viewport;
                if (old.x !== v.x || old.y !== v.y || old.zoom !== v.zoom) buffer.edit((d) => ({ ...d, viewport: v }), false);
              }}
            >
              <Background id="cnv-dots" variant={BackgroundVariant.Dots} gap={20} size={1.2} color="var(--cv-dot)" />
              <Background id="cnv-lit" className="cnv-lit-dots" variant={BackgroundVariant.Dots} gap={20} size={1.8} color="var(--accent)" />
              {minimap && (
                <MiniMap
                  pannable
                  zoomable
                  className="cnv-minimap"
                  nodeBorderRadius={6}
                  nodeColor={(n) => KIND[(n as FlowNode).data.item.kind].hue}
                  maskColor="var(--cv-mask)"
                />
              )}
            </ReactFlow>

            {!doc.nodes.length && (
              <div className="cnv-board-empty">
                <span className="cnv-orb" aria-hidden="true">
                  <Icon name="sparkles" />
                </span>
                <h2>{t("canvas.emptyBoard")}</h2>
                <p>{t("canvas.boardHint")}</p>
                <div className="cnv-recipes">
                  {(["gen.image", "gen.video", "gen.speech"] as const).map((g, i) => (
                    <button
                      key={g}
                      type="button"
                      className="cnv-recipe"
                      style={{ "--k": KIND[g].hue, "--i": i } as CSSProperties}
                      onClick={() => recipe(g)}
                    >
                      <span className="cnv-recipe-flow" aria-hidden="true">
                        <span className="cnv-tile cnv-tile-sm" style={{ "--k": KIND.text.hue } as CSSProperties}>
                          <Icon name="type" extra="sm" />
                        </span>
                        <i />
                        <span className="cnv-tile cnv-tile-sm">
                          <Icon name={KIND[g].icon} extra="sm" />
                        </span>
                      </span>
                      <b>{t(`canvas.${RECIPE_LABEL[g]}`)}</b>
                      <small>{t(`canvas.${KIND[g].hint}`)}</small>
                    </button>
                  ))}
                </div>
                <p className="cnv-keys">
                  <kbd>{t("canvas.keyDouble")}</kbd> / <kbd>Tab</kbd> {t("canvas.keyAdd")} · <kbd>F</kbd> {t("canvas.fit")} ·{" "}
                  {t("canvas.keyDrop")}
                </p>
              </div>
            )}

            <nav className="cnv-dock" aria-label={t("canvas.tools")}>
              <button
                type="button"
                className="cnv-dock-add"
                aria-haspopup="dialog"
                aria-expanded={!!palette}
                onClick={(e) => {
                  if (palette) setPalette(undefined);
                  else {
                    const r = e.currentTarget.getBoundingClientRect();
                    const f = frame.current!.getBoundingClientRect();
                    setPalette({
                      point: free(center(), "gen.image"),
                      anchor: { x: Math.max(12, r.left - f.left + r.width / 2 - 160), y: Math.max(12, r.top - f.top - 412) },
                    });
                  }
                }}
              >
                <Icon name="plus" />
                <span>{t("canvas.add")}</span>
              </button>
              <i aria-hidden="true" />
              {tool("text", "type", () => add("text", free(center(), "text")), { hue: KIND.text.hue })}
              {tool("compare", KIND.compare.icon, () => add("compare", free(center(), "compare")), { hue: KIND.compare.hue })}
              {tool("genImage", KIND["gen.image"].icon, () => add("gen.image", free(center(), "gen.image")), { hue: KIND["gen.image"].hue })}
              {tool("genVideo", KIND["gen.video"].icon, () => add("gen.video", free(center(), "gen.video")), { hue: KIND["gen.video"].hue })}
              {tool("speech", KIND["gen.speech"].icon, () => add("gen.speech", free(center(), "gen.speech")), { hue: KIND["gen.speech"].hue })}
              <i aria-hidden="true" />
              {tool("library", "layers", () => setDrawer(!drawer), { pressed: drawer })}
              {tool("import", "folder-open", () => file.current?.click(), { disabled: preview })}
              {tool("record", "mic", () => setRecord(true), { disabled: preview })}
            </nav>

            <div className="cnv-zoom" role="toolbar" aria-label={t("canvas.view")}>
              <button type="button" aria-label={t("canvas.undo")} data-tip={t("canvas.undo")} onClick={() => undo()}>
                <Icon name="undo" extra="sm" />
              </button>
              <button type="button" aria-label={t("canvas.redo")} data-tip={t("canvas.redo")} onClick={() => undo(true)}>
                <Icon name="undo" extra="sm cnv-flip" />
              </button>
              <i aria-hidden="true" />
              <button type="button" aria-label={t("canvas.zoomOut")} onClick={() => void flow.zoomOut({ duration: duration(MOTION_MS.fast) })}>
                <span aria-hidden="true">−</span>
              </button>
              <button
                type="button"
                className="cnv-zoom-level"
                data-tip={t("canvas.zoomReset")}
                aria-label={t("canvas.zoomReset")}
                onClick={() => void flow.zoomTo(1, { duration: duration(MOTION_MS.slow) })}
              >
                {Math.round(zoom * 100)}%
              </button>
              <button type="button" aria-label={t("canvas.zoomIn")} onClick={() => void flow.zoomIn({ duration: duration(MOTION_MS.fast) })}>
                <span aria-hidden="true">+</span>
              </button>
              <i aria-hidden="true" />
              <button type="button" aria-label={t("canvas.fit")} data-tip={`${t("canvas.fit")} · F`} onClick={fit}>
                <Icon name="expand" extra="sm" />
              </button>
              <button
                type="button"
                aria-label={t("canvas.minimap")}
                data-tip={t("canvas.minimap")}
                aria-pressed={minimap}
                onClick={() => {
                  localStorage.setItem(MINIMAP_KEY, minimap ? "off" : "on");
                  setMinimap(!minimap);
                }}
              >
                <Icon name="grip-dots" extra="sm" />
              </button>
            </div>

            {palette && (
              <QuickAdd
                anchor={palette.anchor}
                {...(paletteOnly(palette.link) ? { only: paletteOnly(palette.link)! } : {})}
                {...(palette.link ? { title: t(palette.link.handle === "source" ? "canvas.wireOut" : "canvas.wireIn") } : {})}
                disabled={preview ? ["import", "record"] : []}
                pick={choose}
                close={() => setPalette(undefined)}
              />
            )}
            {contextMenu && (
              <CanvasContextMenu
                target={contextMenu}
                doc={doc}
                commands={buildMenuCommands()}
                close={() => setContextMenu(undefined)}
              />
            )}
            {inspectingNode && (
              <CanvasInspector
                node={inspectingNode}
                doc={doc}
                onPatchCompare={(patch: Partial<CompareSettings>) => patchCompare(inspectingNode.id, patch)}
                onSwapCompare={() => swapCompare(inspectingNode.id)}
                onCopyImage={(url, mime) => {
                  void copyImageFromUrl(url, mime).then(
                    (res) => {
                      if (res.ok) setNotice("canvas.copiedImage");
                      else setError(new Error(res.message ?? t("canvas.clipboardDenied")));
                    },
                    setError,
                  );
                }}
                onSaveArtifact={(artifactId) => void saveArtifactById(artifactId)}
                onSaveCompareSnapshot={() => void saveCompareSnapshot(inspectingNode.id)}
                onCaptureVideoFrame={(frameFile) => {
                  const point = free(
                    { x: inspectingNode.x + (inspectingNode.w ?? defaultWidth(inspectingNode.kind)) + 96, y: inspectingNode.y },
                    "image",
                  );
                  void imports([frameFile], point);
                }}
                close={() => setInspectingId(undefined)}
              />
            )}
            {renamingNode && (
              <CanvasDialog
                title={t("canvas.ctxRenameCard")}
                icon="pencil"
                close={() => setRenamingId(undefined)}
              >
                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    const raw = String(new FormData(e.currentTarget).get("title") ?? "");
                    buffer.edit((d) => {
                      const nextNodes = renameCanvasNode(d.nodes, renamingNode.id, raw);
                      return nextNodes === d.nodes ? d : { ...d, nodes: nextNodes };
                    });
                    setRenamingId(undefined);
                  }}
                >
                  <label className="cnv-field">
                    <span>{t("canvas.cardTitle")}</span>
                    <input
                      name="title"
                      defaultValue={renamingNode.title ?? ""}
                      placeholder={t(`canvas.${KIND[renamingNode.kind].label}`)}
                      maxLength={200}
                      autoFocus
                      onFocus={(e) => e.target.select()}
                    />
                  </label>
                  <footer>
                    <button type="button" className="cnv-ghost" onClick={() => setRenamingId(undefined)}>
                      {t("canvas.cancel")}
                    </button>
                    <button type="submit" className="cnv-run">
                      {t("canvas.confirm")}
                    </button>
                  </footer>
                </form>
              </CanvasDialog>
            )}
            {message && (
              <div className="cnv-toast" role="status" data-tone={error ? "bad" : "info"}>
                <Icon name={error ? "alert" : "info"} extra="sm" />
                <span>{message}</span>
                <button
                  type="button"
                  aria-label={t("canvas.close")}
                  onClick={() => {
                    setError(undefined);
                    setNotice("");
                  }}
                >
                  <Icon name="x" extra="sm" />
                </button>
              </div>
            )}
            <input
              hidden
              type="file"
              ref={file}
              multiple
              accept="image/*,audio/*,video/*"
              onChange={(e) => {
                const target = pending.current;
                pending.current = undefined;
                void imports(Array.from(e.target.files ?? []), target?.point ?? free(center(), "image"), target?.link);
                e.target.value = "";
              }}
            />
            {drawer && (
              <CanvasLibraryDrawer
                {...{ client, preview }}
                workspaceId={project.workspaceId}
                close={() => {
                  pending.current = undefined;
                  setDrawer(false);
                }}
                add={landAsset}
              />
            )}
            {record && (
              <CanvasDialog
                title={t("canvas.record")}
                icon="mic"
                close={() => {
                  pending.current = undefined;
                  setRecord(false);
                }}
              >
                <AudioCapturePane
                  workspaceId={project.workspaceId}
                  sessionId={media?.sessionId ?? project.sessionId}
                  onSaved={(saved) => {
                    const a = asAsset(saved);
                    if (a) landAsset(a);
                    setRecord(false);
                  }}
                />
              </CanvasDialog>
            )}
          </div>
        </ActionsContext.Provider>
      </GenerationContext.Provider>
    </BufferContext.Provider>
  );
}
