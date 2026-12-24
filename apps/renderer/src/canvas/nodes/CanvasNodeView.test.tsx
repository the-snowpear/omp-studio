import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { NodeProps } from "@xyflow/react";
import type { CanvasNode } from "@omp-studio/studio-protocol";
import { I18nProvider } from "../../i18n";
import type { FlowNode } from "../document";
import { ActionsContext, type CanvasActions } from "./NodeFields";
import { CanvasNodeView } from "./CanvasNodeView";

vi.mock("@xyflow/react", () => ({
  Handle: () => null,
  Position: {},
  NodeToolbar: ({ children }: { children?: React.ReactNode }) => <div data-testid="quickbar">{children}</div>,
}));
vi.mock("../CanvasEdge", () => ({ useWireSource: () => undefined }));
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });
function page(item: CanvasNode, language: "en" | "zh" = "en", actions?: CanvasActions) {
  const view = <CanvasNodeView {...({ data: { item }, selected: true } as NodeProps<FlowNode>)} />;
  return (
    <I18nProvider forcedLanguage={language}>
      {actions ? <ActionsContext.Provider value={actions}>{view}</ActionsContext.Provider> : view}
    </I18nProvider>
  );
}

it("labels a bounded transcript as an excerpt and retains a working full-result action through language changes", async () => {
  const exportArtifact = vi.fn(async () => ({ ok: true }));
  vi.stubGlobal("ompStudioChrome", { exportArtifact });
  const item: CanvasNode = { id: "text", kind: "text", x: 0, y: 0, text: "A bounded excerpt", textTruncated: true, artifactId: "complete-transcript" };
  const view = render(page(item, "zh"));
  expect(screen.getByRole("status").textContent).toContain("转写摘要");
  view.rerender(page(item, "en"));
  expect(screen.getByRole("status").textContent).toContain("transcript excerpt");
  fireEvent.click(screen.getByRole("button", { name: "Save full transcript" }));
  expect(exportArtifact).toHaveBeenCalledWith({ artifactId: "complete-transcript" });
  view.rerender(page(item, "zh"));
  expect(screen.getByRole("button", { name: "保存完整转写" })).toBeTruthy();
  expect((screen.getByRole("textbox") as HTMLTextAreaElement).value).toBe(item.text);
});

it("clears an export error when saving the full transcript is retried successfully", async () => {
  const exportArtifact = vi.fn()
    .mockResolvedValueOnce({ ok: false, message: "Destination is read-only" })
    .mockResolvedValueOnce({ ok: true });
  vi.stubGlobal("ompStudioChrome", { exportArtifact });
  render(page({ id: "text", kind: "text", x: 0, y: 0, text: "Excerpt", textTruncated: true, artifactId: "full-transcript" }));
  fireEvent.click(screen.getByRole("button", { name: "Save full transcript" }));
  expect((await screen.findByRole("alert")).textContent).toBe("Destination is read-only");
  fireEvent.click(screen.getByRole("button", { name: "Save full transcript" }));
  await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
  expect(exportArtifact).toHaveBeenCalledTimes(2);
});

it("offers a file action rather than a broken player for raw PCM speech", () => {
  vi.stubGlobal("ompStudioChrome", { exportArtifact: vi.fn() });
  const view = render(page({ id: "audio", kind: "audio", x: 0, y: 0, mimeType: "audio/pcm", artifactId: "pcm-output" }));
  expect(screen.queryByRole("button", { name: "Play" })).toBeNull();
  expect(view.container.querySelector("audio")).toBeNull();
  expect(screen.getByText(/Raw PCM cannot be played/)).toBeTruthy();
  expect(screen.getByRole("button", { name: "Save as" })).toBeTruthy();
});

it("renders 8 resize handles and exposes reset size in QuickBar across zh/en/zh when custom dimensions exist", () => {
  const resetSize = vi.fn();
  const actions: CanvasActions = {
    extend: vi.fn(),
    duplicate: vi.fn(),
    remove: vi.fn(),
    getZoom: () => 1,
    previewResize: vi.fn(),
    commitResize: vi.fn(),
    cancelResize: vi.fn(),
    resetSize,
    inspect: vi.fn(),
    renameNode: vi.fn(),
    swapCompare: vi.fn(),
    disconnectPort: vi.fn(),
  };
  const item: CanvasNode = { id: "note", kind: "text", x: 0, y: 0, w: 420, h: 360, text: "Resizable" };
  const view = render(page(item, "zh", actions));
  expect(view.container.querySelectorAll("[data-resize]").length).toBe(8);
  expect(view.container.querySelector(".cnv-node")?.getAttribute("data-fixed-h")).toBe("true");
  fireEvent.click(screen.getByRole("button", { name: "重置尺寸" }));
  expect(resetSize).toHaveBeenCalledWith("note", "both");
  view.rerender(page(item, "en", actions));
  expect(screen.getByRole("button", { name: "Reset size" })).toBeTruthy();
  view.rerender(page(item, "zh", actions));
  expect(screen.getByRole("button", { name: "重置尺寸" })).toBeTruthy();
});
