import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useSyncExternalStore } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { CanvasDocument, CanvasProject } from "@omp-studio/studio-protocol";
import { CanvasBuffer } from "../document";
import { DraftText } from "./NodeFields";

const project: CanvasProject = {
  projectId: "p", workspaceId: "w", name: "Board", createdAt: "", updatedAt: "", nodeCount: 1,
};
const initial: CanvasDocument = {
  schemaVersion: 1, revision: 0, viewport: { x: 0, y: 0, zoom: 1 },
  nodes: [{ id: "note", kind: "text", x: 0, y: 0, text: "Original" }], edges: [],
};
function setup() {
  let persisted = initial;
  const repository = {
    read: async () => ({ project, document: persisted }),
    save: async (_id: string, document: CanvasDocument) => {
      persisted = structuredClone({ ...document, revision: document.revision + 1 });
      return { project, revision: persisted.revision };
    },
  };
  return { buffer: new CanvasBuffer(initial, "p", repository, vi.fn(), vi.fn()), saved: () => persisted };
}
function Note({ buffer }: { buffer: CanvasBuffer }) {
  const doc = useSyncExternalStore(buffer.subscribe, buffer.get);
  return (
    <>
      <DraftText label="Note" value={doc.nodes[0]!.text ?? ""}
        commit={(text, group) => buffer.patch("note", { text }, true, group)} />
      <button onClick={() => buffer.undo()}>Undo</button>
      <button onClick={() => buffer.undo(true)}>Redo</button>
    </>
  );
}
beforeEach(() => vi.useFakeTimers());
afterEach(() => {
  cleanup();
  vi.clearAllTimers();
  vi.useRealTimers();
});

it("keeps the latest focused text when its card unmounts without a blur", async () => {
  const { buffer, saved } = setup();
  const view = render(<Note buffer={buffer} />);
  const input = screen.getByRole("textbox", { name: "Note" });
  fireEvent.focus(input);
  fireEvent.change(input, { target: { value: "A new prompt" } });
  fireEvent.change(input, { target: { value: "A new prompt with detail" } });
  view.unmount();
  await act(async () => { await buffer.flush(); });
  expect(saved().nodes[0]?.text).toBe("A new prompt with detail");
  render(<DraftText label="Reopened note" value={saved().nodes[0]!.text!} commit={vi.fn()} />);
  expect((screen.getByRole("textbox") as HTMLTextAreaElement).value).toBe("A new prompt with detail");
});

it("undoes each focus session together and follows external undo and redo", () => {
  const { buffer } = setup();
  render(<Note buffer={buffer} />);
  const input = screen.getByRole("textbox", { name: "Note" }) as HTMLTextAreaElement;
  // A first change must also establish a group when no focus event was delivered.
  fireEvent.change(input, { target: { value: "First" } });
  fireEvent.change(input, { target: { value: "First session" } });
  fireEvent.blur(input);
  fireEvent.focus(input);
  fireEvent.change(input, { target: { value: "Second" } });
  fireEvent.change(input, { target: { value: "Second session" } });
  fireEvent.blur(input);
  fireEvent.click(screen.getByRole("button", { name: "Undo" }));
  expect(input.value).toBe("First session");
  fireEvent.click(screen.getByRole("button", { name: "Undo" }));
  expect(input.value).toBe("Original");
  fireEvent.click(screen.getByRole("button", { name: "Redo" }));
  expect(input.value).toBe("First session");
});
