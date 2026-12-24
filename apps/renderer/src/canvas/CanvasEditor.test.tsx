import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { ComponentType, ReactNode } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { ReactFlowProps } from "@xyflow/react";
import type { StudioClient } from "@omp-studio/client-contract";
import type { ArtifactRecord, CanvasDocument, CanvasNode, CanvasProject } from "@omp-studio/studio-protocol";
import { I18nProvider } from "../i18n";
import { uploadMediaBlob } from "../media/audio";
import { CanvasEditor } from "./CanvasEditor";
import type { FlowEdge, FlowNode } from "./document";
import type { CanvasRepository } from "./useCanvasProjects";

let flowProps: ReactFlowProps<FlowNode, FlowEdge>;
const flow = vi.hoisted(() => ({
  viewportInitialized: false,
  screenToFlowPosition: (p: { x: number; y: number }) => p,
  flowToScreenPosition: (p: { x: number; y: number }) => p,
  getZoom: () => 1,
  setCenter: vi.fn(), setViewport: vi.fn(), fitView: vi.fn(),
  zoomOut: vi.fn(), zoomIn: vi.fn(), zoomTo: vi.fn(),
}));
// JSDOM has no graph layout. Keep Flow's real change reducers, and drive the
// callbacks it sends for keyboard moves and mouse gestures at the renderer seam.
vi.mock("@xyflow/react", async (original) => ({
  ...await original<typeof import("@xyflow/react")>(),
  ReactFlowProvider: ({ children }: { children: ReactNode }) => children,
  useReactFlow: () => flow,
  Background: () => null,
  MiniMap: () => null,
  ReactFlow: (props: ReactFlowProps<FlowNode, FlowEdge>) => {
    flowProps = props;
    const Card = props.nodeTypes!.item as ComponentType<{ data: FlowNode["data"] }>;
    return <div className="react-flow__pane">{props.nodes?.map((n) => <Card key={n.id} data={n.data} />)}{props.children}</div>;
  },
}));
vi.mock("./nodes/CanvasNodeView", async () => {
  const { useContext } = await import("react");
  const { ActionsContext } = await import("./nodes/NodeFields");
  return {
    KindTile: () => null,
    CanvasNodeView: ({ data: { item } }: { data: { item: CanvasNode } }) => {
      const actions = useContext(ActionsContext)!;
      return (
        <div className="react-flow__node" data-id={item.id}>
          {item.kind === "text" ? <textarea defaultValue={item.text ?? ""} aria-label={`Text ${item.id}`} /> : null}
          <button onClick={() => actions.extend(item.id, "gen.image")}>Extend {item.id}</button>
          <button onClick={() => actions.previewResize(item.id, { x: item.x, y: item.y, w: 420, h: 360, setsH: true })}>
            PreviewResize {item.id}
          </button>
          <button onClick={() => actions.commitResize(item.id, { x: item.x, y: item.y, w: 420, h: 360, setsW: true, setsH: true })}>
            CommitResize {item.id}
          </button>
          <button onClick={() => actions.cancelResize(item.id)}>CancelResize {item.id}</button>
        </div>
      );
    },
  };
});
vi.mock("./useCanvasSession", () => ({
  useCanvasSession: () => ({}), useMediaModels: () => [],
}));
vi.mock("./useCanvasJobs", async (original) => ({
  ...await original<typeof import("./useCanvasJobs")>(), useCanvasJobs: () => ({ current: () => {} }),
}));
vi.mock("../media/audio", async (original) => ({
  ...await original<typeof import("../media/audio")>(), uploadMediaBlob: vi.fn(),
}));

const project: CanvasProject = {
  projectId: "p", workspaceId: "w", name: "Board", createdAt: "", updatedAt: "", nodeCount: 1,
};
const note: CanvasNode = { id: "note", kind: "text", text: "Forest", x: 0, y: 0 };
function document(nodes: CanvasDocument["nodes"] = [note], edges: CanvasDocument["edges"] = []): CanvasDocument {
  return { schemaVersion: 1, revision: 0, viewport: { x: 0, y: 0, zoom: 1 }, nodes, edges };
}
function repository(initial: CanvasDocument) {
  let persisted = initial;
  const repo = {
    list: async () => [project], read: async () => ({ project, document: persisted }),
    create: async () => project, rename: async () => project, delete: async () => {},
    save: vi.fn(async (_id: string, doc: CanvasDocument, revision: number) => {
      persisted = structuredClone({ ...doc, revision: revision + 1 });
      return { project, revision: persisted.revision };
    }),
  } satisfies CanvasRepository;
  return { repo, saved: () => persisted };
}
function mount(initial: CanvasDocument, repo: CanvasRepository) {
  return render(
    <I18nProvider forcedLanguage="en">
      <CanvasEditor client={{} as StudioClient} project={project} initial={initial}
        repository={repo} saved={vi.fn()} runtimeAvailable={false} statusSlot={null} />
    </I18nProvider>,
  );
}
const editor = () => window.document.querySelector<HTMLElement>(".cnv-editor")!;
async function autosave() {
  await act(async () => { await vi.advanceTimersByTimeAsync(850); });
}
beforeEach(() => {
  vi.useFakeTimers();
  vi.clearAllMocks();
});
afterEach(async () => {
  await act(async () => { cleanup(); });
  vi.clearAllTimers();
  vi.useRealTimers();
});

it("connects a generator created by the source card's quick extension", async () => {
  const initial = document(), { repo, saved } = repository(initial);
  mount(initial, repo);
  fireEvent.click(screen.getByRole("button", { name: "Extend note" }));
  await autosave();
  const generator = saved().nodes.find((n) => n.kind === "gen.image")!;
  expect(generator).toBeDefined();
  expect(saved().edges).toEqual([expect.objectContaining({ source: "note", target: generator.id, targetPort: "prompt" })]);
});

it("persists keyboard nudges, but saves a mouse drag only once at its end", async () => {
  const initial = document(), { repo, saved } = repository(initial);
  mount(initial, repo);
  act(() => flowProps.onNodesChange!([{ id: "note", type: "position", position: { x: 16, y: 32 }, dragging: false }]));
  await autosave();
  expect(saved().nodes[0]).toMatchObject({ x: 16, y: 32 });
  const calls = repo.save.mock.calls.length;
  const node = flowProps.nodes![0]!;
  const event = {} as Parameters<NonNullable<typeof flowProps.onNodeDragStart>>[0];
  act(() => flowProps.onNodeDragStart!(event, node, [node]));
  act(() => flowProps.onNodesChange!([{ id: "note", type: "position", position: { x: 64, y: 96 }, dragging: true }]));
  await autosave();
  expect(repo.save).toHaveBeenCalledTimes(calls);
  act(() => {
    flowProps.onNodesChange!([{ id: "note", type: "position", position: { x: 128, y: 144 }, dragging: false }]);
    const final = { ...node, position: { x: 128, y: 144 } };
    flowProps.onNodeDragStop!(event, final, [final]);
  });
  await autosave();
  expect(repo.save).toHaveBeenCalledTimes(calls + 1);
  expect(saved().nodes[0]).toMatchObject({ x: 128, y: 144 });
  fireEvent.click(screen.getByRole("button", { name: "Undo" }));
  await autosave();
  expect(saved().nodes[0]).toMatchObject({ x: 16, y: 32 });
  fireEvent.click(screen.getByRole("button", { name: "Undo" }));
  await autosave();
  expect(saved().nodes[0]).toMatchObject({ x: 0, y: 0 });
});

it("restores selected nodes and their connections with one undo after Delete", async () => {
  const generator: CanvasNode = { id: "gen", kind: "gen.image", x: 320, y: 0 };
  const initial = document([note, generator], [{ id: "edge", source: "note", target: "gen", targetPort: "prompt" }]);
  const { repo, saved } = repository(initial);
  mount(initial, repo);
  fireEvent.keyDown(editor(), { key: "a", ctrlKey: true });
  fireEvent.keyDown(editor(), { key: "Delete" });
  await autosave();
  expect(saved().nodes).toEqual([]);
  expect(saved().edges).toEqual([]);
  fireEvent.keyDown(editor(), { key: "z", ctrlKey: true });
  await autosave();
  expect(saved().nodes).toEqual(initial.nodes);
  expect(saved().edges).toEqual(initial.edges);
});

it("does not put an empty Delete ahead of the previous edit in undo history", async () => {
  const initial = document(), { repo, saved } = repository(initial);
  mount(initial, repo);
  fireEvent.click(screen.getByRole("button", { name: "Text" }));
  act(() => flowProps.onNodesChange!(flowProps.nodes!.map((n) => ({ type: "select", id: n.id, selected: false }))));
  fireEvent.keyDown(editor(), { key: "Delete" });
  fireEvent.keyDown(editor(), { key: "z", ctrlKey: true });
  await autosave();
  expect(saved().nodes).toEqual(initial.nodes);
});

it("aborts pending imports and ignores late upload completion after switching away", async () => {
  const initial = document(), { repo, saved } = repository(initial);
  let finish!: (artifact: ArtifactRecord) => void;
  vi.mocked(uploadMediaBlob).mockReturnValue(new Promise((resolve) => { finish = resolve; }));
  const first = mount(initial, repo);
  const files = [new File(["image"], "first.png", { type: "image/png" }), new File(["image"], "second.png", { type: "image/png" })];
  fireEvent.change(window.document.querySelector("input[type=file]")!, { target: { files } });
  expect(uploadMediaBlob).toHaveBeenCalledTimes(1);
  const signal = vi.mocked(uploadMediaBlob).mock.calls[0]![3]!;
  expect(signal.aborted).toBe(false);
  first.unmount();
  expect(signal.aborted).toBe(true);
  mount(initial, repo);
  await act(async () => {
    finish({ artifactId: "image", kind: "image", name: "first.png", mimeType: "image/png", bytes: 5, sha256: "hash", createdAt: "" });
  });
  await autosave();
  expect(uploadMediaBlob).toHaveBeenCalledTimes(1);
  expect(repo.save).not.toHaveBeenCalled();
  expect(saved().nodes).toEqual(initial.nodes);
});

it("previews node resizing without saving, commits once, and clears height cleanly on undo", async () => {
  const initial = document(), { repo, saved } = repository(initial);
  mount(initial, repo);

  fireEvent.click(screen.getByRole("button", { name: "PreviewResize note" }));
  await autosave();
  expect(repo.save).not.toHaveBeenCalled();
  expect(flowProps.nodes![0]).toMatchObject({ width: 420, height: 360, resizing: true });

  fireEvent.click(screen.getByRole("button", { name: "CancelResize note" }));
  await autosave();
  expect(repo.save).not.toHaveBeenCalled();
  expect(flowProps.nodes![0]!.height).toBeUndefined();

  fireEvent.click(screen.getByRole("button", { name: "PreviewResize note" }));
  fireEvent.click(screen.getByRole("button", { name: "CommitResize note" }));
  await autosave();
  expect(repo.save).toHaveBeenCalledTimes(1);
  expect(saved().nodes[0]).toMatchObject({ w: 420, h: 360 });

  fireEvent.keyDown(editor(), { key: "z", ctrlKey: true });
  await autosave();
  expect(saved().nodes[0]!.w).toBeUndefined();
  expect(saved().nodes[0]!.h).toBeUndefined();
  expect(flowProps.nodes![0]!.height).toBeUndefined();
});

it("offers tailored context menus for cards, multi-selection image compare, and empty pane actions", async () => {
  const imgA: CanvasNode = { id: "img-a", kind: "image", artifactId: "a", name: "a.png", x: 0, y: 0 };
  const imgB: CanvasNode = { id: "img-b", kind: "image", artifactId: "b", name: "b.png", x: 0, y: 320 };
  const multiText: CanvasNode = { id: "txt", kind: "text", text: "First scene\n\nSecond scene", x: 300, y: 0 };
  const initial = document([imgA, imgB, multiText]);
  const { repo, saved } = repository(initial);
  mount(initial, repo);

  // Multi-select the two images and open selection context menu -> one-click compare card wired to A & B.
  act(() => flowProps.onSelectionContextMenu!(
    { preventDefault: vi.fn(), clientX: 120, clientY: 120 } as unknown as React.MouseEvent,
    [flowProps.nodes![0]!, flowProps.nodes![1]!],
  ));
  fireEvent.click(screen.getByRole("menuitem", { name: "Compare selected 2 images" }));
  await autosave();
  const cmp = saved().nodes.find((n) => n.kind === "compare")!;
  expect(cmp).toBeDefined();
  expect(saved().edges).toEqual(expect.arrayContaining([
    expect.objectContaining({ source: "img-a", target: cmp.id, targetPort: "imageA" }),
    expect.objectContaining({ source: "img-b", target: cmp.id, targetPort: "imageB" }),
  ]));

  // Right-click text card -> split by blank lines into two cards.
  act(() => flowProps.onNodeContextMenu!(
    { preventDefault: vi.fn(), clientX: 200, clientY: 200, target: window.document.body } as unknown as React.MouseEvent,
    flowProps.nodes!.find((n) => n.id === "txt")!,
  ));
  fireEvent.click(screen.getByRole("menuitem", { name: "Split by blank lines" }));
  await autosave();
  const texts = saved().nodes.filter((n) => n.kind === "text");
  expect(texts.map((n) => n.text)).toEqual(["First scene", "Second scene"]);
});

it("copies selected nodes and their internal wires via native copy/paste and lets external pastes override cleanly", async () => {
  const gen: CanvasNode = { id: "gen", kind: "gen.image", x: 360, y: 0, w: 400 };
  const initial = document([note, gen], [{ id: "e1", source: "note", target: "gen", targetPort: "prompt" }]);
  const { repo, saved } = repository(initial);
  mount(initial, repo);

  fireEvent.keyDown(editor(), { key: "a", ctrlKey: true });
  const clip = new Map<string, string>();
  const copyData = { setData: (k: string, v: string) => clip.set(k, v), getData: (k: string) => clip.get(k) ?? "", files: [], items: [] };
  fireEvent.copy(editor(), { clipboardData: copyData });
  fireEvent.paste(editor(), { clipboardData: copyData });
  await autosave();
  expect(saved().nodes.length).toBe(4);
  expect(saved().edges.length).toBe(2);
  expect(saved().nodes.filter((n) => n.kind === "gen.image").map((n) => n.w)).toEqual([400, 400]);

  // External paste (no internal canvas token) spawns a new Text card instead of re-pasting old canvas nodes.
  const longPrompt = "Cinematic lighting ".repeat(16);
  const extText = { getData: (k: string) => (k === "text/plain" ? longPrompt : ""), files: [], items: [] };
  fireEvent.paste(editor(), { clipboardData: extText });
  await autosave();
  const pastedNote = saved().nodes.find((n) => n.kind === "text" && n.text === longPrompt);
  expect(pastedNote).toBeDefined();
  expect(pastedNote?.w).toBe(340);
});

it("pastes clipboard images and videos directly as corresponding cards (native files and desktop OS files)", async () => {
  const initial = document([], []);
  const { repo, saved } = repository(initial);
  vi.mocked(uploadMediaBlob)
    .mockResolvedValueOnce({ artifactId: "art-img", kind: "image", name: "shot.png", mimeType: "image/png", bytes: 5, sha256: "h1", createdAt: "" })
    .mockResolvedValueOnce({ artifactId: "art-vid", kind: "video", name: "clip.mp4", mimeType: "video/mp4", bytes: 9, sha256: "h2", createdAt: "" });
  mount(initial, repo);

  const imgFile = new File(["image"], "shot.png", { type: "image/png" });
  const vidFile = new File(["video"], "clip.mp4", { type: "video/mp4" });
  fireEvent.paste(editor(), {
    clipboardData: { getData: () => "", files: [imgFile, vidFile], items: [] },
  });
  await act(async () => { await Promise.resolve(); await Promise.resolve(); });
  await autosave();
  expect(saved().nodes.map((n) => n.kind)).toEqual(["image", "video"]);

  // Single undo removes the whole multi-file paste batch.
  fireEvent.keyDown(editor(), { key: "z", ctrlKey: true });
  await autosave();
  expect(saved().nodes).toEqual([]);

  // Desktop OS clipboard paste (e.g. Windows Explorer Ctrl+C on a .mp4 video) ingests directly via chrome bridge.
  const pasteClipboardMedia = vi.fn(async () => ({
    ok: true as const,
    items: [
      {
        kind: "artifact" as const,
        artifact: { artifactId: "os-vid", kind: "video" as const, name: "explorer.mp4", mimeType: "video/mp4", bytes: 1024, sha256: "h3", createdAt: "" },
      },
    ],
    skippedOversize: 0,
    skippedUnsupported: 0,
  }));
  vi.stubGlobal("ompStudioChrome", { pasteClipboardMedia });
  try {
    fireEvent.paste(editor(), { clipboardData: { getData: () => "", files: [], items: [] } });
    await act(async () => { await Promise.resolve(); await Promise.resolve(); });
    await autosave();
    expect(pasteClipboardMedia).toHaveBeenCalledTimes(1);
    expect(saved().nodes).toEqual([expect.objectContaining({ kind: "video", artifactId: "os-vid", name: "explorer.mp4" })]);
  } finally {
    vi.unstubAllGlobals();
  }
});

it("keeps plain text paste inside a focused text card while turning pasted media into a sibling card", async () => {
  const initial = document([{ id: "t1", kind: "text", x: 100, y: 120, w: 248, text: "hello" }], []);
  const { repo, saved } = repository(initial);
  vi.mocked(uploadMediaBlob).mockResolvedValueOnce({
    artifactId: "art-side",
    kind: "image",
    name: "clip.png",
    mimeType: "image/png",
    bytes: 6,
    sha256: "h4",
    createdAt: "",
  });
  mount(initial, repo);

  const textarea = window.document.querySelector("textarea")!;
  expect(textarea).toBeTruthy();

  // Plain text paste inside textarea is NOT hijacked into a second card.
  const textPaste = fireEvent.paste(textarea, {
    clipboardData: { getData: (t: string) => (t === "text/plain" ? " world" : ""), files: [], items: [] },
  });
  expect(textPaste).toBe(true);
  await act(async () => { await Promise.resolve(); });
  expect(saved().nodes).toHaveLength(1);

  // Image paste inside textarea creates a new image card to the right of the text card.
  const imgFile = new File(["bitmap"], "clip.png", { type: "image/png" });
  const mediaPaste = fireEvent.paste(textarea, {
    clipboardData: { getData: () => "", files: [imgFile], items: [] },
  });
  expect(mediaPaste).toBe(false);
  await act(async () => { await Promise.resolve(); await Promise.resolve(); });
  await autosave();
  expect(saved().nodes).toHaveLength(2);
  const created = saved().nodes.find((n) => n.kind === "image")!;
  expect(created.artifactId).toBe("art-side");
  expect(created.x).toBeGreaterThan(100 + 248);
});
