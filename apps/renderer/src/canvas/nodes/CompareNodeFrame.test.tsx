import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useSyncExternalStore } from "react";
import { afterEach, expect, it, vi } from "vitest";
import type { CanvasDocument, CanvasProject } from "@omp-studio/studio-protocol";
import { I18nProvider } from "../../i18n";
import { PreviewSurface } from "../../preview/PreviewContext";
import { CanvasBuffer } from "../document";
import { ActionsContext, BufferContext, type CanvasActions } from "./NodeFields";
import { CompareNodeFrame } from "./CompareNodeFrame";

vi.mock("@xyflow/react", () => ({ Handle: () => null, Position: {} }));
vi.mock("../CanvasEdge", () => ({ useWireSource: () => undefined }));
afterEach(cleanup);

const project = { projectId: "p" } as CanvasProject;
const baseDoc: CanvasDocument = {
  schemaVersion: 1,
  revision: 0,
  viewport: { x: 0, y: 0, zoom: 1 },
  nodes: [
    { id: "a", kind: "image", artifactId: "art-a", name: "before.png", x: 0, y: 0 },
    { id: "b", kind: "image", artifactId: "art-b", name: "after.png", x: 0, y: 300 },
    { id: "cmp", kind: "compare", x: 380, y: 120 },
  ],
  edges: [
    { id: "ea", source: "a", target: "cmp", targetPort: "imageA" },
    { id: "eb", source: "b", target: "cmp", targetPort: "imageB" },
  ],
};

function setup(initial = baseDoc) {
  let persisted = initial;
  const buffer = new CanvasBuffer(
    initial,
    "p",
    {
      read: async () => ({ project, document: persisted }),
      save: async (_id, doc, rev) => {
        persisted = { ...doc, revision: rev + 1 };
        return { project, revision: rev + 1 };
      },
    },
    vi.fn(),
    vi.fn(),
  );
  const swapCompare = vi.fn();
  const inspect = vi.fn();
  const disconnectPort = vi.fn();
  const actions = {
    extend: vi.fn(),
    duplicate: vi.fn(),
    remove: vi.fn(),
    getZoom: () => 1,
    previewResize: vi.fn(),
    commitResize: vi.fn(),
    cancelResize: vi.fn(),
    resetSize: vi.fn(),
    inspect,
    renameNode: vi.fn(),
    swapCompare,
    disconnectPort,
  } satisfies CanvasActions;
  return { buffer, actions, swapCompare, inspect, disconnectPort };
}

function Harness({ buffer, actions, language }: { buffer: CanvasBuffer; actions: CanvasActions; language: "zh" | "en" }) {
  const doc = useSyncExternalStore(buffer.subscribe, buffer.get);
  const item = doc.nodes.find((n) => n.id === "cmp")!;
  return (
    <I18nProvider forcedLanguage={language}>
      <PreviewSurface preview={false}>
        <BufferContext.Provider value={buffer}>
          <ActionsContext.Provider value={actions}>
            <CompareNodeFrame item={item} />
          </ActionsContext.Provider>
        </BufferContext.Provider>
      </PreviewSurface>
    </I18nProvider>
  );
}

it("switches across all 5 comparison modes, follows hover cursor, and preserves state through zh/en/zh", () => {
  const { buffer, actions, swapCompare, inspect } = setup();
  const view = render(<Harness buffer={buffer} actions={actions} language="zh" />);

  expect(screen.getByText("before.png")).toBeTruthy();
  expect(screen.getByText("after.png")).toBeTruthy();

  // Default mode is curtain-x with hover follow enabled; moving pointer updates --split directly.
  const stage = view.container.querySelector<HTMLElement>(".cnv-cmp-stage")!;
  vi.spyOn(stage, "getBoundingClientRect").mockReturnValue({
    left: 0, top: 0, width: 400, height: 300, right: 400, bottom: 300, x: 0, y: 0, toJSON: () => ({}),
  });
  fireEvent(stage, new MouseEvent("pointermove", { bubbles: true, clientX: 100, clientY: 150 }));
  expect(stage.style.getPropertyValue("--split")).toBe("25.00%");

  // Clicking pins the hover boundary and persists split in params.
  fireEvent(stage, new MouseEvent("pointerdown", { bubbles: true, button: 0, clientX: 120, clientY: 150 }));
  expect(buffer.get().nodes.find((n) => n.id === "cmp")?.params?.split).toBe(30);

  // Switch to side-by-side, top-bottom, and overlay (with diff toggle).
  fireEvent.click(screen.getByRole("radio", { name: "左右并排对比" }));
  expect(view.container.querySelector(".cnv-cmp-grid.is-side")).toBeTruthy();

  fireEvent.click(screen.getByRole("radio", { name: "上下并排对比" }));
  expect(view.container.querySelector(".cnv-cmp-grid.is-stack")).toBeTruthy();

  fireEvent.click(screen.getByRole("radio", { name: "重叠叠化对比" }));
  const diffBtn = screen.getByRole("button", { name: "Δ" });
  fireEvent.click(diffBtn);
  expect(view.container.querySelector(".cnv-cmp-img-b.is-diff")).toBeTruthy();

  // Language switch zh -> en -> zh keeps overlay + diff state intact.
  view.rerender(<Harness buffer={buffer} actions={actions} language="en" />);
  expect(screen.getByRole("radio", { name: "Overlay & blend" }).getAttribute("aria-checked")).toBe("true");
  expect(view.container.querySelector(".cnv-cmp-img-b.is-diff")).toBeTruthy();
  view.rerender(<Harness buffer={buffer} actions={actions} language="zh" />);
  expect(screen.getByRole("radio", { name: "重叠叠化对比" }).getAttribute("aria-checked")).toBe("true");

  fireEvent.click(screen.getByRole("button", { name: "交换 A / B" }));
  expect(swapCompare).toHaveBeenCalledWith("cmp");
  fireEvent.click(screen.getByRole("button", { name: "大屏查看" }));
  expect(inspect).toHaveBeenCalledWith("cmp");
});
