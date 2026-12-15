import { setAskText } from "../test/askEditor";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { ClientInteraction, InteractionId, SessionId } from "@omp-studio/client-contract";
import { InteractionDeck } from "../InteractionDeck";
import { selectOption } from "../test/selectOption";

afterEach(cleanup);

function mountAsk(multiple = false) {
  const onRespond = vi.fn(() => Promise.resolve(true));
  const interaction: ClientInteraction = {
    kind: "ask", interactionId: "ask-flow" as InteractionId, sessionId: "s" as SessionId,
    leaseGeneration: 1, title: "Choose", acceptImages: true,
    questions: [{ id: "q", question: "Which approach?", multiple, options: [{ id: "a", label: "Keep" }, { id: "b", label: "Compress" }] }],
  };
  render(<InteractionDeck interaction={interaction} onRespond={onRespond} disabled={false} />);
  return onRespond;
}

it("makes a typed single answer visibly replace the selected option", async () => {
  const respond = mountAsk();
  fireEvent.click(screen.getByRole("radio", { name: "Keep" }));
  setAskText(screen.getByRole("textbox", { name: "自定义回答" }), "Another approach");
  expect(screen.getByRole("radio", { name: "Keep" }).getAttribute("aria-checked")).toBe("false");
  expect(screen.getByRole("radio", { name: "自定义回答选项" }).getAttribute("aria-checked")).toBe("true");
  fireEvent.click(screen.getByRole("button", { name: "提交" }));
  await waitFor(() => expect(respond).toHaveBeenCalledWith("submit", { results: [{ id: "q", selectedOptions: [], customInput: "Another approach" }] }));
});

it("choosing an option replaces custom text and clears a note tied to that custom answer", async () => {
  const respond = mountAsk();
  setAskText(screen.getByRole("textbox", { name: "自定义回答" }), "Other");
  setAskText(screen.getByRole("textbox", { name: "备注 / Note" }), "Only for Other");
  fireEvent.click(screen.getByRole("radio", { name: "Compress" }));
  expect(screen.getByRole("textbox", { name: "自定义回答" }).textContent).toBe("");
  expect(screen.getByRole("textbox", { name: "备注 / Note" }).textContent).toBe("");
  expect(screen.getByRole("radio", { name: "自定义回答选项" }).getAttribute("aria-checked")).toBe("false");
  expect(screen.getByRole("radio", { name: "Compress" }).getAttribute("aria-checked")).toBe("true");
  fireEvent.click(screen.getByRole("radio", { name: "Compress" }));
  expect(screen.getByRole("radio", { name: "Compress" }).getAttribute("aria-checked")).toBe("true");
  fireEvent.click(screen.getByRole("button", { name: "提交" }));
  await waitFor(() => expect(respond).toHaveBeenCalledWith("submit", { results: [{ id: "q", selectedOptions: ["Compress"] }] }));
});

it("keeps multiple selections alongside a custom answer and its explicitly assigned note", async () => {
  const respond = mountAsk(true);
  fireEvent.click(screen.getByRole("checkbox", { name: "Keep" }));
  setAskText(screen.getByRole("textbox", { name: "备注 / Note" }), "Extra detail");
  fireEvent.click(screen.getByRole("checkbox", { name: "Compress" }));
  setAskText(screen.getByRole("textbox", { name: "自定义回答" }), "Also archive");
  for (const name of ["Keep", "Compress", "自定义回答选项"]) expect(screen.getByRole("checkbox", { name }).getAttribute("aria-checked")).toBe("true");
  selectOption(screen.getByRole("combobox", { name: "备注对象 / Note on" }), "自定义回答");
  expect(screen.getByRole("textbox", { name: "备注 / Note" }).textContent).toBe("Extra detail");
  fireEvent.click(screen.getByRole("button", { name: "提交" }));
  await waitFor(() => expect(respond).toHaveBeenCalledWith("submit", { results: [{ id: "q", selectedOptions: ["Keep", "Compress"], customInput: "Also archive", note: "Extra detail" }] }));
});

it("does not silently move an option note when its owner is deselected", () => {
  mountAsk(true);
  fireEvent.click(screen.getByRole("checkbox", { name: "Keep" }));
  setAskText(screen.getByRole("textbox", { name: "备注 / Note" }), "Only for Keep");
  fireEvent.click(screen.getByRole("checkbox", { name: "Compress" }));
  expect(screen.getByRole("textbox", { name: "备注 / Note" }).textContent).toBe("Only for Keep");
  fireEvent.click(screen.getByRole("checkbox", { name: "Keep" }));
  expect(screen.getByRole("textbox", { name: "备注 / Note" }).textContent).toBe("");
});

it("selects image-only custom answers and clears their images when choosing an option", async () => {
  const respond = mountAsk();
  fireEvent.click(screen.getByRole("radio", { name: "Keep" }));
  const file = new File(["x"], "clipboard.png", { type: "image/png" });
  Object.defineProperty(file, "arrayBuffer", { value: async () => new Uint8Array([0]).buffer });
  fireEvent.paste(screen.getByRole("textbox", { name: "自定义回答" }), { clipboardData: { files: [file] } });
  await screen.findByRole("button", { name: "预览图1" });
  await waitFor(() => expect((screen.getByRole("radio", { name: "Compress" }) as HTMLButtonElement).disabled).toBe(false));
  expect(screen.getByRole("radio", { name: "Keep" }).getAttribute("aria-checked")).toBe("false");
  expect(screen.getByRole("radio", { name: "自定义回答选项" }).getAttribute("aria-checked")).toBe("true");
  fireEvent.click(screen.getByRole("radio", { name: "Compress" }));
  expect(screen.queryByRole("button", { name: "预览图1" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "提交" }));
  await waitFor(() => expect(respond).toHaveBeenCalledWith("submit", { results: [{ id: "q", selectedOptions: ["Compress"] }] }));
});

it("drops video paths as text into both the answer and note without reading bytes", async () => {
  const respond = mountAsk();
  const file = new File(["x"], "clip.mp4", { type: "video/mp4" });
  const read = vi.fn();
  Object.defineProperty(file, "arrayBuffer", { value: read });
  const original = window.ompStudioChrome;
  const path = "D:\\Videos\\take one.mp4";
  try {
    window.ompStudioChrome = { ...original, getPathForFile: () => path } as typeof original;
    for (const name of ["自定义回答", "备注 / Note"]) {
      const field = screen.getByRole("textbox", { name });
      fireEvent.drop(field, { dataTransfer: { files: [file] } });
      expect(field.textContent).toBe(path);
    }
    expect(read).not.toHaveBeenCalled();
    expect(screen.queryByRole("alert")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "提交" }));
    await waitFor(() => expect(respond).toHaveBeenCalledWith("submit", {
      results: [{ id: "q", selectedOptions: [], customInput: path, note: path }],
    }));
  } finally {
    window.ompStudioChrome = original;
  }
});

it("toggles a clipped question from the focused card without hiding its answer", () => {
  const height = vi.spyOn(Element.prototype, "scrollHeight", "get").mockImplementation(function (this: Element) {
    return this.classList.contains("dk-sub") ? 240 : 0;
  });
  try {
    mountAsk();
    const answer = screen.getByRole("radio", { name: "Keep" });
    fireEvent.click(answer);
    expect(screen.getByRole("button", { name: /展开问题/ }).getAttribute("aria-expanded")).toBe("false");
    fireEvent.keyDown(answer, { key: "o", ctrlKey: true });
    const toggle = screen.getByRole("button", { name: /收起问题/ });
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    fireEvent.keyDown(toggle, { key: "o", ctrlKey: true });
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    expect(answer.getAttribute("aria-checked")).toBe("true");
  } finally {
    height.mockRestore();
  }
});

it("keeps drafts while skipping, revisiting, and jumping between questions", () => {
  const respond = vi.fn();
  const interaction: ClientInteraction = {
    kind: "ask", interactionId: "cards" as InteractionId, sessionId: "s" as SessionId,
    leaseGeneration: 1, title: "Choose", acceptImages: true,
    questions: ["One", "Two", "Three"].map(id => ({
      id, header: id, question: `Choose for ${id}?`, multiple: false, options: [{ id: "yes", label: "Yes" }],
    })),
  };
  render(<InteractionDeck interaction={interaction} onRespond={respond} disabled={false} />);
  const yes = screen.getByRole("radio", { name: "Yes" });
  fireEvent.click(yes);
  const note = screen.getByRole("textbox", { name: "备注 / Note" });
  for (const key of ["ArrowUp", "k"]) {
    yes.focus();
    fireEvent.keyDown(yes, { key });
    expect(document.activeElement).toBe(note);
  }
  setAskText(note, "kept");
  fireEvent.keyDown(note, { key: "s" });
  expect(screen.getByText("1/3")).toBeTruthy();
  fireEvent.keyDown(yes, { key: "s" });
  expect(screen.getByText("2/3")).toBeTruthy();
  fireEvent.keyDown(document.activeElement!, { key: "ArrowDown" });
  expect(screen.getByText("1/3")).toBeTruthy();
  expect(screen.getByRole("radio", { name: "Yes" }).getAttribute("aria-checked")).toBe("true");
  expect(screen.getByRole("textbox", { name: "备注 / Note" }).textContent).toBe("kept");
  const last = screen.getByRole("tab", { name: "Three" });
  expect(last.getAttribute("data-tip")).toBe("Choose for Three?");
  fireEvent.click(last);
  expect(screen.getByText("3/3")).toBeTruthy();
  expect(respond).not.toHaveBeenCalled();
});
