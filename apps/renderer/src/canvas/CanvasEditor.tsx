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
import { CanvasBuffer, defaultWidth, toFlow, type FlowEdge, type FlowNode } from "./document";
import { ActionsContext, BufferContext, type CanvasActions } from "./nodes/NodeFields";
import { CanvasNodeView } from "./nodes/CanvasNodeView";
import { CanvasLibraryDrawer, asAsset, dragType, type CanvasAsset } from "./CanvasLibraryDrawer";
import { CanvasDialog } from "./CanvasDialog";
import { ConnectionWire, FlowEdgeView } from "./CanvasEdge";
import { usePreviewMode } from "../preview/PreviewContext";
import type { CanvasRepository } from "./useCanvasProjects";
import { GenerationContext } from "./nodes/GenNodeFrame";
import { connectionError } from "./ports";
import { useCanvasJobs } from "./useCanvasJobs";
import { useCanvasSession, useMediaModels } from "./useCanvasSession";
import { KIND, consumers, isGen, portFor, producers } from "./kinds";
import { QuickAdd, type QuickPick } from "./QuickAdd";

const nodeTypes = { item: CanvasNodeView };
const edgeTypes = { flow: FlowEdgeView };
const MINIMAP_KEY = "omp.canvas.minimap";
/** Rough card height, for placing new cards so they do not land on old ones. */
const CARD_H = 300;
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
    () => ({
      media,
      models,
      reason,
      problem: setError,
      refresh: () => wake.current(),
    }),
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
  const [zoom, setZoom] = useState(initial.viewport.zoom);
  /** Where an asset that is still being chosen (library, import, recording) goes,
   *  and what it connects to once it arrives. */
  const pending = useRef<{ point: XYPosition; link?: Link } | undefined>(undefined);
  const pointer = useRef<XYPosition | undefined>(undefined);
  const selectNext = useRef<string | undefined>(undefined);
  const known = useRef<Set<string> | null>(null);
  const dragging = useRef(false);
  const importLifetime = useRef<AbortController | null>(null);
  const rendered = useMemo(() => toFlow(doc), [doc.nodes, doc.edges]);

  /* Sync the document into React Flow. Cards that were not there a moment ago
     (added here, by undo, or a finished job) get `is-fresh` for one entrance. */
  useLayoutEffect(() => {
    const before = known.current;
    known.current = new Set(rendered.nodes.map((n) => n.id));
    const fresh = before ? new Set(rendered.nodes.filter((n) => !before.has(n.id)).map((n) => n.id)) : new Set<string>();
    const chosen = selectNext.current;
    selectNext.current = undefined;
    setNodes((prev) => {
      const old = new Map(prev.map((n) => [n.id, n]));
      return rendered.nodes.map((n) => {
        const was = old.get(n.id);
        let next = was?.data.item === n.data.item ? was : { ...was, ...n };
        if (fresh.has(n.id)) next = { ...next, className: "is-fresh" };
        if (chosen) next = { ...next, selected: n.id === chosen };
        return next;
      });
    });
    setEdges((prev) => {
      const picked = new Set(prev.filter((e) => e.selected).map((e) => e.id));
      return rendered.edges.map((e) => (picked.has(e.id) ? { ...e, selected: true } : e));
    });
    if (!fresh.size) return;
    // Drop the class once the entrance has played, so a card scrolled back into
    // view (React Flow only renders what is visible) does not replay it.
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
  const center = useCallback(() => {
    const r = frame.current!.getBoundingClientRect();
    return flow.screenToFlowPosition({ x: r.left + r.width / 2 - 130, y: r.top + r.height / 2 - 90 });
  }, [flow]);
  /** Bring a card into view if it landed outside it; leave the view alone otherwise. */
  const reveal = useCallback(
    (point: XYPosition, width: number) => {
      const r = frame.current?.getBoundingClientRect();
      if (!r) return;
      const a = flow.flowToScreenPosition(point),
        b = flow.flowToScreenPosition({ x: point.x + width, y: point.y + CARD_H });
      if (a.x >= r.left + 24 && a.y >= r.top + 24 && b.x <= r.right - 24 && b.y <= r.bottom - 96) return;
      void flow.setCenter(point.x + width / 2, point.y + CARD_H / 2, {
        zoom: flow.getZoom(),
        duration: duration(MOTION_MS.hero),
      });
    },
    [flow],
  );
  /** The first spot at or below `point` that no card covers. */
  const free = (point: XYPosition, kind: CanvasNodeKind, d = buffer.get()) => {
    const w = defaultWidth(kind);
    let { x, y } = point;
    for (let i = 0; i < 24; i++) {
      const hit = d.nodes.find(
        (n) => x < n.x + (n.w ?? defaultWidth(n.kind)) && x + w > n.x && y < n.y + CARD_H && y + CARD_H > n.y,
      );
      if (!hit) break;
      y = hit.y + CARD_H + 32;
    }
    return { x: Math.round(x / 16) * 16, y: Math.round(y / 16) * 16 };
  };
  const linkEdge = (link: Link | undefined, created: CanvasNode): CanvasEdge | undefined => {
    if (!link) return undefined;
    const other = buffer.get().nodes.find((n) => n.id === link.node);
    if (!other) return undefined;
    const [source, target] = link.handle === "source" ? [other, created] : [created, other];
    const port = link.handle === "target" ? link.port : portFor(target.kind, source.kind);
    const prospective = { ...buffer.get(), nodes: [...buffer.get().nodes, created] };
    if (!port || connectionError(prospective, source.id, target.id, port)) return undefined;
    return { id: crypto.randomUUID(), source: source.id, target: target.id, targetPort: port };
  };
  const add = (kind: CanvasNodeKind, point = center(), asset?: CanvasAsset, link?: Link) => {
    const node: CanvasNode = { id: crypto.randomUUID(), kind, ...point, ...asset };
    const edge = linkEdge(link, node);
    buffer.edit((d) => ({ ...d, nodes: [...d.nodes, node], edges: edge ? [...d.edges, edge] : d.edges }));
    selectNext.current = node.id;
    setPalette(undefined);
    return node;
  };
  const remove = useCallback((ids: readonly string[], links: readonly string[] = []) => {
    if (!ids.length && !links.length) return;
    const gone = new Set(ids), cut = new Set(links);
    const applied = buffer.edit((d) => {
      const nodes = d.nodes.filter((n) => !gone.has(n.id));
      const edges = d.edges.filter((e) => !cut.has(e.id) && !gone.has(e.source) && !gone.has(e.target));
      return nodes.length === d.nodes.length && edges.length === d.edges.length ? d : { ...d, nodes, edges };
    });
    if (applied === false) setNotice("canvas.removeBusy");
  }, [buffer]);
  const commitPositions = useCallback((positions: ReadonlyMap<string, XYPosition>) => {
    if (!positions.size) return;
    buffer.edit((d) => {
      let changed = false;
      const nodes = d.nodes.map((n) => {
        const p = positions.get(n.id);
        if (!p || (p.x === n.x && p.y === n.y)) return n;
        changed = true;
        return { ...n, ...p };
      });
      return changed ? { ...d, nodes } : d;
    });
  }, [buffer]);
  const undo = (redo = false) => {
    if (buffer.undo(redo) === false) setNotice("canvas.removeBusy");
  };
  const actions = useMemo<CanvasActions>(
    () => ({
      extend(from, kind) {
        const source = buffer.get().nodes.find((n) => n.id === from);
        if (!source) return;
        const point = free({ x: source.x + (source.w ?? defaultWidth(source.kind)) + 112, y: source.y }, kind);
        add(kind, point, undefined, { node: from, handle: "source" });
        reveal(point, defaultWidth(kind));
      },
      duplicate(ids) {
        const chosen = buffer.get().nodes.filter((n) => ids.includes(n.id));
        if (!chosen.length) return;
        const copies = chosen.map((n) => {
          const { run: _old, ...item } = n;
          return { ...item, id: crypto.randomUUID(), x: item.x + 32, y: item.y + 32 };
        });
        buffer.edit((d) => ({ ...d, nodes: [...d.nodes, ...copies] }));
        if (copies.length === 1) selectNext.current = copies[0]!.id;
      },
      remove,
    }),
    // `add`/`free`/`reveal` read the live buffer; they only change with it.
    [buffer, reveal, remove],
  );
  // Capped, so fitting two small cards does not blow them up to fill the window.
  const fit = () => void flow.fitView({ padding: 0.2, maxZoom: 1.1, duration: duration(MOTION_MS.slow) });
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
          await uploadMediaBlob(f, f.name, {
            workspaceId: project.workspaceId,
            sessionId: media?.sessionId ?? project.sessionId,
          }, signal),
        );
        if (signal.aborted) return;
        if (a) add(a.kind, { x: point.x + i * 288, y: point.y }, a, i === 0 ? link : undefined);
      } catch (e) {
        if (signal.aborted) return;
        setError(e);
      }
    }
  };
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
    // A card pulled backwards out of a port lands to the left of it.
    const point =
      p.link?.handle === "target" ? { x: p.point.x - defaultWidth(id) - 24, y: p.point.y - 40 } : { x: p.point.x, y: p.point.y - 40 };
    add(id, point, undefined, p.link);
    reveal(point, defaultWidth(id));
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
    selectNext.current = text.id;
    setTimeout(() => fit(), MOTION_MS.fast);
  };

  const onKeyDown = (event: KeyboardEvent) => {
    if ((event.target as HTMLElement).closest("input,textarea,select,[contenteditable=true],[role=combobox],dialog,.cnv-palette"))
      return;
    const key = event.key.toLowerCase(),
      mod = event.ctrlKey || event.metaKey;
    const chosen = nodes.filter((n) => n.selected).map((n) => n.id);
    if (mod && key === "z") undo(event.shiftKey);
    else if (mod && key === "y") undo(true);
    else if (mod && key === "a") {
      setNodes((ns) => ns.map((n) => ({ ...n, selected: true })));
      setEdges((es) => es.map((e) => ({ ...e, selected: true })));
    } else if (mod && key === "d") actions.duplicate(chosen);
    else if (key === "delete" || key === "backspace") {
      remove(chosen, edges.filter((e) => e.selected).map((e) => e.id));
    } else if (key === "f" && !mod) fit();
    else if ((key === "tab" || key === "/") && !mod) {
      const r = frame.current!.getBoundingClientRect();
      const at = pointer.current ?? { x: r.left + r.width / 2, y: r.top + r.height / 2 };
      openPalette(at.x, at.y);
    } else if (key === "escape") {
      setPalette(undefined);
      setDrawer(false);
    } else return;
    event.preventDefault();
    event.stopPropagation();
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
              // The spotlight follows the pointer through two custom properties;
              // no React state, so the canvas does not re-render as it moves.
              const r = frame.current!.getBoundingClientRect();
              frame.current!.style.setProperty("--mx", `${e.clientX - r.left}px`);
              frame.current!.style.setProperty("--my", `${e.clientY - r.top}px`);
            }}
            onPointerLeave={() => frame.current?.style.removeProperty("--mx")}
            onPointerDown={(e) => {
              if (!(e.target as HTMLElement).closest("button,input,textarea,select,video,audio,[tabindex],dialog,.cnv-palette"))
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
                if (dragging.current) return;
                // Arrow-key moves are committed changes too. Mouse gestures keep
                // their previews in Flow and commit once in onNodeDragStop.
                commitPositions(new Map(changes.flatMap((c) =>
                  c.type === "position" && c.dragging === false && c.position ? [[c.id, c.position] as const] : [],
                )));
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
                // Dropped on empty canvas: offer what could sit at the other end.
                const target = event.target as Element | null;
                if (!state.fromHandle || !state.fromNode || !target?.classList.contains("react-flow__pane")) return;
                const at = "changedTouches" in event ? event.changedTouches[0]! : (event as MouseEvent);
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
              defaultViewport={initial.viewport}
              onlyRenderVisibleElements
              minZoom={0.1}
              maxZoom={4}
              snapToGrid
              snapGrid={[16, 16]}
              selectionOnDrag
              selectionMode={SelectionMode.Partial}
              panOnDrag={[1]}
              panActivationKeyCode="Space"
              panOnScroll={false}
              zoomOnDoubleClick={false}
              deleteKeyCode={null}
              onPaneClick={() => {
                setPalette(undefined);
                frame.current?.focus({ preventScroll: true });
              }}
              onNodeDragStart={() => { dragging.current = true; }}
              onNodeDragStop={(_, node, group) => {
                commitPositions(new Map((group.length ? group : [node]).map((n) => [n.id, n.position])));
                dragging.current = false;
              }}
              onMove={(_, v) => setZoom(v.zoom)}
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
