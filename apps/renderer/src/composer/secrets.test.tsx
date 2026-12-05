import { createRef } from "react";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { StudioClient } from "@omp-studio/client-contract";
import type { RichTextPart, SecretAtom } from "@omp-studio/studio-protocol";
import { ChipComposer, type ChipComposerHandle } from "./ChipComposer";
import { composerDocToRichText, promptInputFromSnapshot, RICH_TEXT_CLIPBOARD_TYPE, richTextToComposerDoc, secretChip, snapshotFromRichText } from "./richTextAdapter";
import { readRichClipboard, writeRichClipboard } from "./richPaste";
import { snapshotFromDoc } from "./serialize";
import { createComposerDraftBook } from "./draftStore";
import { I18nProvider } from "../i18n";
import { NamedSecretsPane } from "../settings/NamedSecretsPane";
import { PreviewModeProvider } from "../preview/PreviewContext";
import { previewNamedSecrets, previewSecretAtoms } from "../preview/secretsPreview";
import { MarkdownText } from "../conversation/markdown";
import { UserMessageBody } from "../conversation/UserMessageBody";

const sensitive = "synthetic-sensitive-paste-body";
const ephemeral: SecretAtom = { kind: "secret", id: "e-unit", n: 1, ephemeral: true };
const makeClipboard = (plain = "") => {
  const values = new Map([["text/plain", plain]]);
  return { getData: (type: string) => values.get(type) ?? "", setData: (type: string, value: string) => { values.set(type, value); }, files: [], values };
};
afterEach(() => { cleanup(); window.history.replaceState({}, "", "/"); });

it("round-trips Runtime atoms and image identities through draft, queue/send adapters", () => {
  const rich: RichTextPart[] = ["before ", { type: "image", n: 1, ref: 3 }, " ", { type: "video", n: 1, ref: 4, link: "/clip.mp4" },
    { type: "paste", n: 1, ref: 5, wrapped: true, content: ["source", { type: "secret", id: "e-unit", n: 1, ephemeral: true }] },
    { type: "model", selector: "provider/model", agent: "m1", name: "Model" }, { type: "secret", id: "deploy" }];
  const image = { type: "image" as const, mimeType: "image/png" as const, data: "aW1hZ2U=" };
  const snapshot = snapshotFromRichText(rich, { sessionId: "session-a", images: [image], zh: true });
  expect(composerDocToRichText(snapshot.doc)).toEqual(rich);
  expect(promptInputFromSnapshot(snapshot).richText).toEqual(rich);
  expect(snapshot.images).toEqual([image]);
  const book = createComposerDraftBook(); book.set("session-a", snapshot);
  expect(book.get("session-a")?.richText).toEqual(rich);
  expect(snapshot.doc.nodes.find(node => node.type === "chip" && node.chip.kind === "video")).toMatchObject({ chip: { sessionRef: { sessionId: "session-a", ref: 4 } } });
});

it("rich clipboard contains only public atom fields; ephemeral plain copy is empty and cannot cross sessions", () => {
  const data = makeClipboard();
  writeRichClipboard(data, [{ type: "secret", id: "e-unit", ephemeral: true, value: sensitive } as unknown as RichTextPart], "session-a");
  expect(data.getData("text/plain")).toBe("");
  expect(data.getData(RICH_TEXT_CLIPBOARD_TYPE)).not.toContain(sensitive);
  expect(readRichClipboard(data, "session-a")).toEqual([{ type: "secret", id: "e-unit", ephemeral: true }]);
  expect(readRichClipboard(data, "session-b")).toEqual([]);
  writeRichClipboard(data, { type: "secret", id: "deploy" }, "session-a");
  expect(data.getData("text/plain")).toBe("@s:deploy");
});

it("detected paste never reaches DOM, draft persistence, title, or plain clipboard; Esc keeps a session chip", async () => {
  const query = vi.fn(async (name: string) => {
    if (name === "secrets.detectPaste") return { detected: true, richText: [{ type: "secret", id: ephemeral.id, n: 1, ephemeral: true }], atoms: [ephemeral] };
    return { optedIn: false, vaultAvailable: false, entries: [] };
  }) as unknown as StudioClient["query"];
  const channel = { client: { query }, sessionId: "session-a" };
  const ref = createRef<ChipComposerHandle>();
  const view = (language: "zh" | "en") => <I18nProvider forcedLanguage={language}><ChipComposer ref={ref} secrets={channel} /></I18nProvider>;
  const { container, rerender } = render(view("zh"));
  const editor = screen.getByRole("textbox"); editor.focus();
  fireEvent.paste(editor, { clipboardData: makeClipboard(sensitive) });
  await screen.findByRole("dialog", { name: "命名秘密" });
  const before = ref.current!.getSnapshot();
  expect(JSON.stringify(before)).not.toContain(sensitive);
  expect(container.innerHTML).not.toContain(sensitive);
  expect(container.querySelector(".cm-chip-secret")?.getAttribute("title")).toBeNull();
  const book = createComposerDraftBook(); book.set("session-a", before);
  expect(JSON.stringify(book.get("session-a"))).not.toContain(sensitive);
  expect(JSON.stringify(localStorage)).not.toContain(sensitive);
  fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
  expect(screen.queryByRole("dialog")).toBeNull();
  rerender(view("en"));
  expect(container.textContent).toContain("Session secret");
  expect(ref.current!.getSnapshot().doc.nodes[0]).toMatchObject({ type: "chip", chip: { id: (before.doc.nodes[0] as { chip: { id: string } }).chip.id, secretAtom: ephemeral } });
  rerender(view("zh")); expect(container.textContent).toContain("临时秘密");
  const range = document.createRange(); range.selectNodeContents(editor); window.getSelection()!.removeAllRanges(); window.getSelection()!.addRange(range);
  const copied = makeClipboard(); fireEvent.copy(editor, { clipboardData: copied });
  expect(copied.getData("text/plain")).toBe("");
  expect(copied.getData(RICH_TEXT_CLIPBOARD_TYPE)).toContain('"type":"secret"');
  expect(copied.getData(RICH_TEXT_CLIPBOARD_TYPE)).not.toContain(sensitive);
});

it("unavailable detection fails closed instead of inserting a raw paste", async () => {
  const ref = createRef<ChipComposerHandle>();
  render(<I18nProvider forcedLanguage="en"><ChipComposer ref={ref} /></I18nProvider>);
  fireEvent.paste(screen.getByRole("textbox"), { clipboardData: makeClipboard(sensitive) });
  expect(ref.current!.getSnapshot().text).toBe("");
  expect(screen.getByRole("status").textContent).toContain("paste not inserted");
});

it("named secret metadata is opt-in, creates through the private query, and hot-switches without resetting the name draft", async () => {
  let rows = previewNamedSecrets();
  const queryMock = vi.fn(async (name: string, input: { optIn?: boolean; name?: string }) => {
    if (name === "secrets.register") { rows = [...rows, { id: input.name!, createdAt: 1, updatedAt: 1 }]; return { atom: { kind: "secret", id: input.name }, saved: true }; }
    return { optedIn: input.optIn !== false, vaultAvailable: true, entries: rows };
  });
  const channel = { client: { query: queryMock as unknown as StudioClient["query"] }, sessionId: "session-a" };
  const view = (language: "zh" | "en") => <I18nProvider forcedLanguage={language}><NamedSecretsPane channel={channel} /></I18nProvider>;
  const { container, rerender } = render(view("zh"));
  expect(queryMock).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "允许此会话访问保险库" }));
  await screen.findByText("@s:deploy-token");
  fireEvent.change(screen.getByRole("textbox", { name: "秘密名称" }), { target: { value: "new-secret" } });
  rerender(view("en"));
  expect((screen.getByRole("textbox", { name: "Secret name" }) as HTMLInputElement).value).toBe("new-secret");
  fireEvent.change(screen.getByLabelText("Secret value"), { target: { value: sensitive } });
  fireEvent.click(screen.getByRole("button", { name: "Create" }));
  await screen.findByText("@s:new-secret");
  expect((screen.getByLabelText("Secret value") as HTMLInputElement).value).toBe("");
  expect(container.innerHTML).not.toContain(sensitive);
  rerender(view("zh")); expect(screen.getByText("命名秘密管理")).toBeTruthy();
});

it("preview metadata and marks=off never contain secret values", async () => {
  window.history.replaceState({}, "", "/?preview=1&marks=off");
  const { container } = render(<I18nProvider forcedLanguage="en"><PreviewModeProvider switchEnabled><NamedSecretsPane /></PreviewModeProvider></I18nProvider>);
  await screen.findByText("@s:deploy-token");
  expect(screen.queryByText("Demo")).toBeNull();
  expect(JSON.stringify([previewNamedSecrets(), previewSecretAtoms])).not.toContain("value");
  expect(container.querySelector<HTMLInputElement>('input[type="password"]')?.disabled).toBe(true);
});

it("body references render chips only for the owning session, leaving naked SEC references literal", () => {
  const references = { "$$ATT1$$": { token: "$$ATT1$$", sessionId: "session-a", atom: { type: "paste" as const, n: 1, content: "source body", wrapped: true } } };
  const view = (sessionId: string) => <I18nProvider forcedLanguage="en"><MarkdownText text="See $$ATT1$$ and $$SEC1$$" atomReferences={references} sessionId={sessionId} /></I18nProvider>;
  const { container, rerender } = render(view("session-a"));
  expect(container.querySelector(".cm-chip-paste")).not.toBeNull();
  expect(container.textContent).toContain("$$SEC1$$");
  expect(container.querySelector(".atom-hover-card")?.textContent).toContain("source body");
  rerender(view("session-b"));
  expect(container.querySelector(".cm-chip-paste")).toBeNull();
  expect(container.textContent).toContain("$$ATT1$$");
});

it("user-body selection copies a session secret as empty plain text, with a value-free rich atom", () => {
  const doc = richTextToComposerDoc({ type: "secret", id: "e-unit", ephemeral: true }, { sessionId: "session-a", zh: false });
  const { container } = render(<I18nProvider forcedLanguage="en"><UserMessageBody text="" doc={doc} sessionId="session-a" /></I18nProvider>);
  const body = container.querySelector<HTMLElement>(".ev-user-rich")!;
  const range = document.createRange(); range.selectNodeContents(body); window.getSelection()!.removeAllRanges(); window.getSelection()!.addRange(range);
  const copied = makeClipboard(); fireEvent.copy(body, { clipboardData: copied });
  expect(copied.getData("text/plain")).toBe("");
  expect(copied.getData(RICH_TEXT_CLIPBOARD_TYPE)).toContain('"ephemeral":true');
  expect(snapshotFromDoc({ nodes: [{ type: "chip", chip: secretChip(ephemeral) }] }).text).toBe("");
});
