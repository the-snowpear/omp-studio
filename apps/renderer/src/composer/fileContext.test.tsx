import { createRef } from "react";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { RichTextPart } from "@omp-studio/studio-protocol";
import type { StudioClient } from "@omp-studio/client-contract";
import { I18nProvider } from "../i18n";
import type { ContextInsert, InsertOutcome } from "../files/fileActions";
import { SELECTION_LIMIT } from "../files/selectionContext";
import { ChipComposer, type ChipComposerHandle } from "./ChipComposer";
import { richTextToPlainCopy } from "./richText";
import { promptInputFromSnapshot, snapshotFromRichText } from "./richTextAdapter";
import { sanitizeDraftSnapshot } from "./draftSanitize";

afterEach(() => { cleanup(); vi.restoreAllMocks(); });
const selection: Extract<ContextInsert, { kind: "selection" }> = {
  kind: "selection", name: "src/solve.m", text: "  a = 1\nb = 2", source: "draft", revision: 2, targetId: null, lines: [6, 7],
};
const caption = "Draft selection · solve.m · L6–L7\n";
const plain = async (): Promise<{ detected: boolean; richText: readonly RichTextPart[] }> => ({ detected: false, richText: [] });

function fixture(query = vi.fn(plain)) {
  const ref = createRef<ChipComposerHandle>(), submit = vi.fn(), upload = vi.fn();
  const client = { query } as unknown as StudioClient;
  const pane = (owner: string) => <I18nProvider forcedLanguage="en"><ChipComposer ref={ref} ownerKey={owner}
    secrets={{ client, sessionId: owner }} onSubmit={submit} importAttachment={upload} /></I18nProvider>;
  const view = render(pane("a"));
  const insert = async (request: ContextInsert = selection, current = () => true) => {
    let result: InsertOutcome | undefined;
    await act(async () => { result = await ref.current!.insertFileContext(request, current); });
    return result;
  };
  return { ref, insert, query, submit, upload, changeOwner: () => view.rerender(pane("b")) };
}

it("inserts one file reference with the verified disk lines in a single edit", async () => {
  const { ref, insert, query, submit } = fixture();
  expect(await insert({ kind: "location", path: "src/solve.m", label: "solve.m", lines: [4, 5], targetId: null })).toBe("inserted");
  const snapshot = ref.current!.getSnapshot();
  expect(snapshot.doc.nodes.filter(node => node.type === "chip")).toHaveLength(1);
  expect(promptInputFromSnapshot(snapshot).text).toBe("@src/solve.m L4-L5");
  expect(query).not.toHaveBeenCalled();
  expect(submit).not.toHaveBeenCalled();
});

it("keeps an exact inline excerpt through detection, persistence, copy and resend, and relabels an edit", async () => {
  const { ref, insert, query, submit, upload } = fixture();
  expect(await insert()).toBe("inserted");
  expect(query).toHaveBeenCalledWith("secrets.detectPaste", { sessionId: "a", text: caption + selection.text });
  const snapshot = ref.current!.getSnapshot();
  const prompt = promptInputFromSnapshot(snapshot);
  expect(prompt.richText).toContainEqual({ type: "paste", n: 1, content: [caption + selection.text], wrapped: false });
  expect(prompt.text).toBe(caption + selection.text);
  const restored = sanitizeDraftSnapshot(snapshot);
  expect(richTextToPlainCopy(restored.richText!).trimEnd()).toBe(caption + selection.text);
  expect(promptInputFromSnapshot(snapshotFromRichText(restored.richText!)).richText).toEqual(prompt.richText);
  fireEvent.click(screen.getByRole("button", { name: "Paste1" }));
  fireEvent.click(await screen.findByRole("button", { name: "Edit text" }));
  fireEvent.change(screen.getByLabelText("Pasted text"), { target: { value: caption + "edited" } });
  fireEvent.click(screen.getByRole("button", { name: "Save changes" }));
  await waitFor(() => expect(ref.current!.getSnapshot().text).toContain("Edited excerpt · solve.m · L6–L7\nedited"));
  expect(query).toHaveBeenLastCalledWith("secrets.detectPaste", { sessionId: "a", text: "Edited excerpt · solve.m · L6–L7\nedited" });
  expect(upload).not.toHaveBeenCalled();
  expect(submit).not.toHaveBeenCalled();
});

it("drops the original-source claim when expanding a selection to editable text", async () => {
  const { ref, insert, submit } = fixture();
  expect(await insert()).toBe("inserted");
  fireEvent.click(screen.getByRole("button", { name: "Paste1" }));
  fireEvent.click(await screen.findByRole("button", { name: "Expand to editable" }));
  const text = ref.current!.getSnapshot().text;
  expect(text).toContain("Edited excerpt · solve.m · L6–L7");
  expect(text).toContain(selection.text);
  expect(submit).not.toHaveBeenCalled();
});

it("never persists or copies secret values in a nested selection", async () => {
  const { query, insert, ref } = fixture();
  const sensitive = "private-value";
  query.mockResolvedValueOnce({ detected: true, richText: [caption, { type: "secret", id: "temp-unit", n: 1, ephemeral: true }] });
  expect(await insert({ ...selection, text: sensitive })).toBe("inserted");
  const snapshot = ref.current!.getSnapshot();
  expect(JSON.stringify(snapshot)).not.toContain(sensitive);
  expect(document.body.innerHTML).not.toContain(sensitive);
  expect(JSON.stringify(sanitizeDraftSnapshot(snapshot))).not.toContain("temp-unit");
  expect(richTextToPlainCopy(snapshot.richText!)).not.toContain(sensitive);
  expect(JSON.stringify(promptInputFromSnapshot(snapshot).richText)).toContain("temp-unit");
});

it("blocks oversized text, fails closed on scan errors and never falls back to a file", async () => {
  const { insert, ref, query, upload, submit } = fixture();
  expect(await insert({ ...selection, text: "a".repeat(SELECTION_LIMIT) })).toBe("blocked");
  expect(query).not.toHaveBeenCalled();
  query.mockRejectedValueOnce(new Error("no scanner"));
  expect(await insert()).toBe("failed");
  expect(ref.current!.isEmpty()).toBe(true);
  expect(upload).not.toHaveBeenCalled();
  expect(submit).not.toHaveBeenCalled();
});

it.each(["owner", "typing", "destination"])("cancels after a change of %s during secret detection", async change => {
  const { query, ref, changeOwner } = fixture();
  let resume!: () => void;
  const gate = new Promise<void>(resolve => { resume = resolve; });
  query.mockImplementationOnce(async () => { await gate; return plain(); });
  let current = true;
  const pending = ref.current!.insertFileContext(selection, () => current);
  await waitFor(() => expect(query).toHaveBeenCalledTimes(1));
  if (change === "owner") changeOwner();
  if (change === "typing") act(() => ref.current!.insertText("later text"));
  if (change === "destination") current = false;
  resume();
  expect(await pending).toBe("cancelled");
  expect(ref.current!.getSnapshot().text.trim()).toBe(change === "typing" ? "later text" : "");
});
