import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { NodeProps } from "@xyflow/react";
import type { CanvasNode } from "@omp-studio/studio-protocol";
import { I18nProvider } from "../../i18n";
import type { FlowNode } from "../document";
import { CanvasNodeView } from "./CanvasNodeView";

vi.mock("@xyflow/react", () => ({ Handle: () => null, Position: {}, NodeToolbar: () => null }));
vi.mock("../CanvasEdge", () => ({ useWireSource: () => undefined }));
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });
function page(item: CanvasNode, language: "en" | "zh" = "en") {
  return <I18nProvider forcedLanguage={language}><CanvasNodeView {...({ data: { item }, selected: true } as NodeProps<FlowNode>)} /></I18nProvider>;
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
