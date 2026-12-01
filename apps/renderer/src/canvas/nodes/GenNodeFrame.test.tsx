import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { useSyncExternalStore, type ReactNode } from "react";
import { afterEach, expect, it, vi } from "vitest";
import type { CanvasDocument, CanvasProject, MediaRequest } from "@omp-studio/studio-protocol";
import { I18nProvider } from "../../i18n";
import { PreviewSurface } from "../../preview/PreviewContext";
import { CanvasBuffer } from "../document";
import type { CanvasMedia } from "../useCanvasSession";
import { BufferContext } from "./NodeFields";
import { GenerationContext, GenNodeFrame } from "./GenNodeFrame";

vi.mock("@xyflow/react", () => ({ Handle: () => null, Position: {} }));
vi.mock("../CanvasEdge", () => ({ useWireSource: () => undefined }));
vi.mock("../../lux/LuxOrbit", () => ({ LuxOrbit: () => null }));
vi.mock("../CanvasDialog", () => ({ CanvasDialog: ({ children }: { children: ReactNode }) => <div role="dialog">{children}</div> }));
afterEach(cleanup);
const initial: CanvasDocument = { schemaVersion: 1, revision: 0, viewport: { x: 0, y: 0, zoom: 1 },
  nodes: [{ id: "g", kind: "gen.image", x: 0, y: 0, params: { prompt: "User's original prompt" } }], edges: [] };
const project = { projectId: "p" } as CanvasProject;
function fixture() {
  let persisted = initial, fails = true;
  const problem = vi.fn();
  const buffer = new CanvasBuffer(initial, "p", {
    read: async () => ({ project, document: persisted }),
    save: async (_id, doc, revision) => {
      if (fails) throw Error("Disk full");
      persisted = { ...doc, revision: revision + 1 }; return { project, revision: revision + 1 };
    },
  }, vi.fn(), problem);
  const media: CanvasMedia = { sessionId: "s", models: vi.fn(), list: vi.fn(), runs: vi.fn(), read: vi.fn(),
    start: vi.fn(async (_request: MediaRequest) => ({ jobId: "paid", state: "submitting" as const, startedAt: 1 })),
    cancel: vi.fn(), resume: vi.fn(), close: vi.fn() };
  return { buffer, media, problem, recover: () => { fails = false; } };
}
function Card({ buffer, media, language, preview }: { buffer: CanvasBuffer; media: CanvasMedia; language: "en" | "zh"; preview: boolean }) {
  const doc = useSyncExternalStore(buffer.subscribe, buffer.get);
  return <I18nProvider forcedLanguage={language}><PreviewSurface preview={preview}><BufferContext.Provider value={buffer}>
    <GenerationContext.Provider value={{ media, models: [], reason: "", problem: () => {}, refresh: () => {} }}>
      <GenNodeFrame item={doc.nodes[0]!} />
    </GenerationContext.Provider>
  </BufferContext.Provider></PreviewSurface></I18nProvider>;
}

it.each([false, true])("blocks payment on failed save, keeps drafts through zh/en/zh, and resumes after save retry (preview=%s)", async preview => {
  const f = fixture();
  f.buffer.patch("g", { params: { prompt: "Keep this draft" } });
  const view = render(<Card {...f} language="en" preview={preview} />);
  fireEvent.click(screen.getByRole("button", { name: "Run" }));
  fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Run" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(f.media.start).not.toHaveBeenCalled();
  view.rerender(<Card {...f} language="zh" preview={preview} />);
  expect(screen.getByRole("button", { name: "重试保存" })).toBeTruthy();
  view.rerender(<Card {...f} language="en" preview={preview} />);
  expect(screen.getByRole("button", { name: "Retry saving" })).toBeTruthy();
  view.rerender(<Card {...f} language="zh" preview={preview} />);
  expect((screen.getByRole("textbox", { name: "提示词" }) as HTMLTextAreaElement).value).toBe("Keep this draft");
  f.recover();
  fireEvent.click(screen.getByRole("button", { name: "重试保存" }));
  await waitFor(() => expect(screen.queryByRole("button", { name: "重试保存" })).toBeNull());
  fireEvent.click(screen.getByRole("button", { name: "运行" }));
  fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "运行" }));
  await waitFor(() => expect(f.media.start).toHaveBeenCalledTimes(1));
  await act(async () => { await f.buffer.flush(); });
});
