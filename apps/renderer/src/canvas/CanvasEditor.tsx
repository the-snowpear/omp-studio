import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type KeyboardEvent,
} from "react";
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
  type Edge,
  type XYPosition,
} from "@xyflow/react";
import "@xyflow/react/dist/base.css";
import type { CanvasDocument, CanvasNodeKind, CanvasPort, CanvasProject } from "@omp-studio/studio-protocol";
import type { StudioClient } from "@omp-studio/client-contract";
import { useI18n } from "../i18n";
import { Icon, type IconName } from "../icons";
import { motionReduced, MOTION_MS } from "../motion";
import { hostErrorMessage } from "../hostError";
import { uploadMediaBlob } from "../media/audio";
import { AudioCapturePane } from "../media/AudioCapturePane";
import { CanvasBuffer, toFlow, type FlowNode } from "./document";
import { BufferContext } from "./nodes/NodeFields";
import { CanvasNodeView, nodeIcons, nodeLabels } from "./nodes/CanvasNodeView";
import { CanvasLibraryDrawer, asAsset, dragType, type CanvasAsset } from "./CanvasLibraryDrawer";
import { CanvasDialog } from "./CanvasDialog";
import { usePreviewMode } from "../preview/PreviewContext";
import type { CanvasRepository } from "./useCanvasProjects";
import { GenerationContext } from "./nodes/GenNodeFrame";
import { connectionError } from "./ports";
import { useCanvasJobs } from "./useCanvasJobs";
import { useCanvasSession, useMediaModels } from "./useCanvasSession";

const types = { item: CanvasNodeView };
type EditorProps = {
  client: StudioClient;
  project: CanvasProject;
  initial: CanvasDocument;
  repository: CanvasRepository;
  saved(p: CanvasProject): void;
  runtimeAvailable: boolean;
};
export function CanvasEditor(props: EditorProps) {
  return (
    <ReactFlowProvider>
      <Editor {...props} />
    </ReactFlowProvider>
  );
}
function Editor({ client, project, initial, repository, saved, runtimeAvailable }: EditorProps) {
  const { t, resolvedLanguage } = useI18n(),
    { preview, marks } = usePreviewMode();
  const [error, setError] = useState<unknown>(),
    [notice, setNotice] = useState("");
  const [buffer] = useState(() => new CanvasBuffer(initial, project.projectId, repository, saved, setError));
  const doc = useSyncExternalStore(buffer.subscribe, buffer.get);
  const { media, error: sessionError } = useCanvasSession(client, project, preview, runtimeAvailable);
  const models = useMediaModels(media, setError),
    wake = useCanvasJobs(buffer, media, preview, setError);
  const reason = media
    ? ""
    : sessionError
      ? hostErrorMessage(sessionError, t("canvas.runtime"))
      : t(runtimeAvailable ? "canvas.connecting" : "canvas.runtime");
  const submitting = useRef(new Set<string>());
  const generation = useMemo(
    () => ({
      media,
      models,
      reason,
      submitting: submitting.current,
      problem: setError,
      refresh: () => wake.current(),
    }),
    [media, models, reason, wake],
  );
  const refused = useRef<string | undefined>(undefined);
  const [nodes, setNodes, onNodesChange] = useNodesState<FlowNode>([]),
    [edges, setEdges, onEdgesChange] = useEdgesState<Edge>([]);
  const flow = useReactFlow<FlowNode>();
  const frame = useRef<HTMLDivElement>(null),
    file = useRef<HTMLInputElement>(null);
  const [drawer, setDrawer] = useState(false),
    [record, setRecord] = useState(false);
  const [menu, setMenu] = useState<{ point: XYPosition; anchor?: XYPosition }>();
  const [zoom, setZoom] = useState(initial.viewport.zoom);
  const rendered = useMemo(() => toFlow(doc), [doc.nodes, doc.edges]);
  useLayoutEffect(() => {
    setNodes((before) => {
      const known = new Map(before.map((n) => [n.id, n]));
      return rendered.nodes.map((n) => {
        const old = known.get(n.id);
        return old?.data.item === n.data.item ? old : { ...old, ...n };
      });
    });
    setEdges((before) => {
      const chosen = new Set(before.filter((e) => e.selected).map((e) => e.id));
      return rendered.edges.map((e) => (chosen.has(e.id) ? { ...e, selected: true } : e));
    });
  }, [rendered, setNodes, setEdges]);
  useEffect(
    () => () => {
      void buffer.flush().catch(() => {});
    },
    [buffer],
  );
  useEffect(() => {
    if (flow.viewportInitialized) void flow.setViewport(doc.viewport);
  }, [doc.viewport, flow.viewportInitialized]);
  const center = () => {
    const r = frame.current!.getBoundingClientRect();
    return flow.screenToFlowPosition({ x: r.left + r.width / 2 - 110, y: r.top + r.height / 2 - 55 });
  };
  const add = (kind: CanvasNodeKind, point = center(), asset?: CanvasAsset) => {
    buffer.edit((d) => ({ ...d, nodes: [...d.nodes, { id: crypto.randomUUID(), kind, ...point, ...asset }] }));
    setMenu(undefined);
  };
  const fit = () => void flow.fitView({ padding: 0.18, duration: motionReduced() ? 0 : MOTION_MS.slow });
  const imports = async (files: File[], point: XYPosition) => {
    if (preview) return;
    for (const [i, f] of files.entries()) {
      if (!/^(image|audio|video)\//u.test(f.type) || f.size > 64 * 1024 * 1024) {
        setNotice("canvas.fileLimit");
        continue;
      }
      try {
        const a = asAsset(
          await uploadMediaBlob(f, f.name, {
            workspaceId: project.workspaceId,
            sessionId: media?.sessionId ?? project.sessionId,
          }),
        );
        if (a) add(a.kind, { x: point.x + i * 272, y: point.y }, a);
      } catch (e) {
        setError(e);
      }
    }
  };
  const onKeyDown = (event: KeyboardEvent) => {
    if ((event.target as HTMLElement).closest("input,textarea,[contenteditable=true],[role=combobox],dialog"))
      return;
    const key = event.key.toLowerCase(),
      mod = event.ctrlKey || event.metaKey;
    if (mod && key === "z") buffer.undo(event.shiftKey);
    else if (mod && key === "y") buffer.undo(true);
    else if (mod && key === "a") {
      setNodes((ns) => ns.map((n) => ({ ...n, selected: true })));
      setEdges((es) => es.map((e) => ({ ...e, selected: true })));
    } else if (mod && key === "d") {
      const chosen = nodes.filter((n) => n.selected);
      buffer.edit((d) => ({
        ...d,
        nodes: [
          ...d.nodes,
          ...chosen.map((n) => {
            const { run: _old, ...item } = n.data.item;
            return { ...item, id: crypto.randomUUID(), x: item.x + 24, y: item.y + 24 };
          }),
        ],
      }));
    } else if (key === "delete" || key === "backspace") {
      const ids = new Set(nodes.filter((n) => n.selected).map((n) => n.id)),
        links = new Set(edges.filter((e) => e.selected).map((e) => e.id));
      buffer.edit((d) => ({
        ...d,
        nodes: d.nodes.filter((n) => !ids.has(n.id)),
        edges: d.edges.filter((e) => !ids.has(e.source) && !ids.has(e.target) && !links.has(e.id)),
      }));
    } else if (key === "f" && !mod) fit();
    else if (key === "escape") setMenu(undefined);
    else return;
    event.preventDefault();
    event.stopPropagation();
  };
  const button = (key: string, icon: IconName, run: () => void, disabled = false) => (
    <button
      type="button"
      aria-label={t(`canvas.${key}`)}
      data-tip={t(disabled && preview && marks ? "canvas.demoDisabled" : `canvas.${key}`)}
      onClick={run}
      disabled={disabled}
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
  return (
    <BufferContext.Provider value={buffer}>
      <GenerationContext.Provider value={generation}>
        <div
          className="cv-editor"
          ref={frame}
          tabIndex={0}
          onKeyDownCapture={onKeyDown}
          onPointerDown={(e) => {
            if (!(e.target as HTMLElement).closest("button,input,textarea,video,audio,[tabindex],dialog"))
              frame.current?.focus({ preventScroll: true });
          }}
          onDoubleClick={(e) => {
            if (!(e.target as Element).classList.contains("react-flow__pane")) return;
            const r = frame.current!.getBoundingClientRect();
            setMenu({
              point: flow.screenToFlowPosition({ x: e.clientX, y: e.clientY }),
              anchor: {
                x: Math.min(e.clientX - r.left, r.width - 190),
                y: Math.min(e.clientY - r.top, r.height - 220),
              },
            });
          }}
          onDragOver={(e) => {
            if (e.dataTransfer.types.includes(dragType) || e.dataTransfer.types.includes("Files"))
              e.preventDefault();
          }}
          onDrop={(e) => {
            e.preventDefault();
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
          <ReactFlow<FlowNode>
            nodes={nodes}
            edges={edges}
            nodeTypes={types}
            onNodesChange={onNodesChange}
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
            }}
            isValidConnection={(c) => {
              refused.current = connectionError(
                buffer.get(),
                c.source,
                c.target,
                c.targetHandle as CanvasPort | null,
              );
              return !refused.current;
            }}
            onConnectEnd={(_, state) => {
              if (!state.isValid && refused.current) setNotice(refused.current);
            }}
            onConnect={(c) =>
              buffer.edit((d) => ({
                ...d,
                edges: [
                  ...d.edges,
                  {
                    id: crypto.randomUUID(),
                    source: c.source,
                    target: c.target,
                    targetPort: c.targetHandle as CanvasPort,
                  },
                ],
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
              setMenu(undefined);
              frame.current?.focus({ preventScroll: true });
            }}
            onNodeDragStop={(_, node, group) => {
              const positions = new Map((group.length ? group : [node]).map((n) => [n.id, n.position]));
              buffer.edit((d) => ({
                ...d,
                nodes: d.nodes.map((n) => (positions.has(n.id) ? { ...n, ...positions.get(n.id)! } : n)),
              }));
            }}
            onMoveEnd={(_, v) => {
              setZoom(v.zoom);
              const old = buffer.get().viewport;
              if (old.x !== v.x || old.y !== v.y || old.zoom !== v.zoom)
                buffer.edit((d) => ({ ...d, viewport: v }), false);
            }}
          >
            <Background variant={BackgroundVariant.Dots} gap={16} size={1.25} color="var(--border-strong)" />
            <MiniMap pannable zoomable nodeColor="var(--accent-border)" maskColor="var(--surface-hover)" />
          </ReactFlow>
          <div className="cv-tools">
            {button("text", "type", () => add("text"))}
            <button className="cv-add" onClick={() => setMenu(menu ? undefined : { point: center() })}>
              <Icon name="wand" />
              {t("canvas.add")}
              <Icon name="chevron-d" />
            </button>
            <i />
            {button("library", "layers", () => setDrawer(!drawer))}
            {button("import", "folder-open", () => file.current?.click(), preview)}
            {button("record", "mic", () => setRecord(true), preview)}
            <i />
            {button("fit", "expand", fit)}
          </div>
          {menu && (
            <div
              className="cv-add-menu"
              style={menu.anchor ? { left: menu.anchor.x, top: menu.anchor.y } : undefined}
            >
              {(["text", "gen.image", "gen.video", "gen.speech", "gen.transcribe"] as const).map((k) => (
                <button key={k} onClick={() => add(k, menu.point)}>
                  <Icon name={nodeIcons[k]} />
                  {t(`canvas.${nodeLabels[k]}`)}
                </button>
              ))}
            </div>
          )}
          {!doc.nodes.length && (
            <div className="cv-board-empty">
              <Icon name="canvas" />
              <h2>{t("canvas.emptyBoard")}</h2>
              <p>{t("canvas.boardHint")}</p>
            </div>
          )}
          <div className="cv-view-tools">
            {button("undo", "undo", () => buffer.undo())}
            {button("redo", "rotate", () => buffer.undo(true))}
            <i />
            <button aria-label={t("canvas.zoomOut")} onClick={() => void flow.zoomOut()}>
              −
            </button>
            <span>{Math.round(zoom * 100)}%</span>
            <button aria-label={t("canvas.zoomIn")} onClick={() => void flow.zoomIn()}>
              +
            </button>
          </div>
          {message && (
            <div className="cv-feedback" role="status">
              {message}
              <button
                aria-label={t("canvas.close")}
                onClick={() => {
                  setError(undefined);
                  setNotice("");
                }}
              >
                <Icon name="x" />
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
              void imports(Array.from(e.target.files ?? []), center());
              e.target.value = "";
            }}
          />
          {drawer && (
            <CanvasLibraryDrawer
              {...{ client, preview }}
              workspaceId={project.workspaceId}
              close={() => setDrawer(false)}
              add={(a) => add(a.kind, center(), a)}
            />
          )}
          {record && (
            <CanvasDialog title={t("canvas.record")} close={() => setRecord(false)}>
              <AudioCapturePane
                workspaceId={project.workspaceId}
                sessionId={media?.sessionId ?? project.sessionId}
                onSaved={(record) => {
                  const a = asAsset(record);
                  if (a) add(a.kind, center(), a);
                  setRecord(false);
                }}
              />
            </CanvasDialog>
          )}
        </div>
      </GenerationContext.Provider>
    </BufferContext.Provider>
  );
}
