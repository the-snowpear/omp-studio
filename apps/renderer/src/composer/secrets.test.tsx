import { createRef } from "react";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { SessionId, StudioClient } from "@omp-studio/client-contract";
import { conversationPages } from "@omp-studio/testkit";
import type { RichTextPart, SecretAtom } from "@omp-studio/studio-protocol";
import { pasteNeedsSecrets } from "./secretPaste";
import { ChipComposer, type ChipComposerHandle } from "./ChipComposer";
import { RICH_TEXT_CLIPBOARD_TYPE } from "./richText";
import { promptInputFromSnapshot, richTextToComposerDoc, secretChip, snapshotFromRichText } from "./richTextAdapter";
import { readRichClipboard, writeRichClipboard } from "./richPaste";
import { composerDocToRichText, snapshotFromDoc } from "./serialize";
import { createComposerDraftBook } from "./draftStore";
import { I18nProvider } from "../i18n";
import { NamedSecretsPane } from "../settings/NamedSecretsPane";
import { PreviewModeProvider } from "../preview/PreviewContext";
import { previewNamedSecrets, previewSecretAtoms } from "../preview/secretsPreview";
import { ContentView, UserContentView } from "../content";
import { SubagentConversationPane } from "../conversation/SubagentConversationPane";
import { createSubagentViewState } from "../conversation/subagentViewState";
import { sessionReferenceChip } from "./sessionReference";
import * as ingest from "./ingest";

const sensitive = `ghp_${"aB3x9kQ7".repeat(5)}`;
const ephemeral: SecretAtom = { kind: "secret", id: "e-unit", n: 1, ephemeral: true };
const makeClipboard = (plain = "") => {
  const values = new Map([["text/plain", plain]]);
  return { getData: (type: string) => values.get(type) ?? "", setData: (type: string, value: string) => { values.set(type, value); }, files: [], values };
};
afterEach(() => { cleanup(); vi.restoreAllMocks(); window.history.replaceState({}, "", "/"); });

it("keeps code pastes local while high-entropy tokens still enter the cold-draft secret flow", async () => {
  expect(await pasteNeedsSecrets("HashMap<String,Option<usize>>", null)).toBe(false);
  expect(await pasteNeedsSecrets("Xk3-pQ9-aZ2-mRt-7Lw-vNc-4Hy", null)).toBe(true);
});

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
  await screen.findByText("Secret detection unavailable; paste not inserted");
});

it("pastes ordinary text into a cold draft without preparing a Runtime", async () => {
  const ref = createRef<ChipComposerHandle>();
  const prepare = vi.fn();
  render(<ChipComposer ref={ref} secrets={null} prepareSecrets={prepare} />);
  fireEvent.paste(screen.getByRole("textbox"), { clipboardData: makeClipboard("Review this project") });
  await act(async () => { await ref.current!.waitForAttachments?.(); });
  expect(ref.current!.getSnapshot().text).toBe("Review this project");
  expect(prepare).not.toHaveBeenCalled();
});

it("prepares only the target session for a cold draft's detected secret", async () => {
  const ref = createRef<ChipComposerHandle>();
  const query = vi.fn(async () => ({ detected: true, richText: [{ type: "secret", id: ephemeral.id, n: 1, ephemeral: true }], atoms: [ephemeral] }));
  const channel = { sessionId: "new-session", client: { query: query as unknown as StudioClient["query"] } };
  const prepare = vi.fn(async () => channel);
  const view = (ready: boolean) => <ChipComposer ref={ref} secrets={ready ? channel : null} prepareSecrets={prepare} />;
  const { rerender } = render(view(false));
  fireEvent.paste(screen.getByRole("textbox"), { clipboardData: makeClipboard(sensitive) });
  await act(async () => { await ref.current!.waitForAttachments?.(); });
  rerender(view(true));
  expect(prepare).toHaveBeenCalledOnce();
  expect(query).toHaveBeenCalledWith("secrets.detectPaste", { sessionId: "new-session", text: sensitive });
  expect(ref.current!.getSnapshot().doc.nodes).toEqual([expect.objectContaining({ type: "chip", chip: expect.objectContaining({ kind: "secret" }) })]);
  expect(document.body.textContent).not.toContain(sensitive);
  expect(JSON.stringify(ref.current!.getSnapshot())).not.toContain(sensitive);
});

it("discards a sensitive paste when its draft is cleared during session preparation", async () => {
  const ref = createRef<ChipComposerHandle>();
  const query = vi.fn();
  const pending = Promise.withResolvers<{ sessionId: string; client: Pick<StudioClient, "query"> }>();
  const prepare = vi.fn(() => pending.promise);
  render(<ChipComposer ref={ref} secrets={null} prepareSecrets={prepare} />);
  fireEvent.paste(screen.getByRole("textbox"), { clipboardData: makeClipboard(sensitive) });
  await waitFor(() => expect(prepare).toHaveBeenCalledOnce());
  act(() => ref.current!.clear());
  await act(async () => {
    pending.resolve({ sessionId: "new-session", client: { query } });
    await ref.current!.waitForAttachments?.();
  });
  expect(query).not.toHaveBeenCalled();
  expect(ref.current!.getSnapshot().doc.nodes).toEqual([]);
});

it("keeps subsequent ordinary paste while a cold draft adopts its prepared session", async () => {
  const ref = createRef<ChipComposerHandle>();
  const query = vi.fn(async () => ({ detected: true, richText: [{ type: "secret", id: ephemeral.id, ephemeral: true }], atoms: [ephemeral] }));
  const channel = { sessionId: "new-session", client: { query: query as unknown as StudioClient["query"] } };
  const pending = Promise.withResolvers<typeof channel>();
  const prepare = vi.fn(() => pending.promise);
  const view = (ready: boolean) => <ChipComposer ref={ref} secrets={ready ? channel : null} prepareSecrets={prepare} />;
  const { rerender } = render(view(false));
  const editor = screen.getByRole("textbox");
  fireEvent.paste(editor, { clipboardData: makeClipboard(sensitive) });
  fireEvent.paste(editor, { clipboardData: makeClipboard("follow-on text") });
  await waitFor(() => expect(prepare).toHaveBeenCalledOnce());
  rerender(view(true));
  await act(async () => {
    pending.resolve(channel);
    await ref.current!.waitForAttachments?.();
  });
  expect(ref.current!.getSnapshot().text).toContain("follow-on text");
  expect(ref.current!.getSnapshot().doc.nodes.some(node => node.type === "chip" && node.chip.kind === "secret")).toBe(true);
  expect(prepare).toHaveBeenCalledOnce();
});

it("preserves image order and bytes while protecting secret text in an HTML paste", async () => {
  const ref = createRef<ChipComposerHandle>();
  const image = { type: "image" as const, mimeType: "image/png" as const, data: "aW1hZ2U=" };
  vi.spyOn(ingest, "fileToPromptImage").mockResolvedValue(image);
  const query = vi.fn(async (_name: string, input: { text: string }) => ({
    detected: input.text.includes(sensitive),
    richText: input.text.includes(sensitive) ? ["before ", { type: "secret", id: ephemeral.id, ephemeral: true }] : [input.text],
    atoms: [],
  })) as unknown as StudioClient["query"];
  const view = (language: "en" | "zh") => <I18nProvider forcedLanguage={language}><ChipComposer ref={ref} secrets={{ sessionId: "session-a", client: { query } }} /></I18nProvider>;
  const { rerender } = render(view("zh"));
  const data = makeClipboard(`before ${sensitive} after`);
  data.setData("text/html", `<p>before ${sensitive}</p><img src="file:///clipboard.png"><p>after</p>`);
  fireEvent.paste(screen.getByRole("textbox"), { clipboardData: { ...data, files: [new File(["bytes"], "clipboard.png", { type: "image/png" })] } });
  await act(async () => { await ref.current!.waitForAttachments?.(); });
  const before = ref.current!.getSnapshot();
  expect(before.images).toEqual([image]);
  expect(before.doc.nodes.filter(node => node.type === "chip").map(node => node.chip.kind)).toEqual(["secret", "image"]);
  expect(before.text).toContain("after");
  expect(JSON.stringify(before)).not.toContain(sensitive);
  rerender(view("en"));
  expect(ref.current!.getSnapshot().images).toEqual(before.images);
  expect(ref.current!.getSnapshot().text).toBe(before.text);
  rerender(view("zh"));
  expect(ref.current!.getSnapshot().images).toEqual(before.images);
});

it("restores a copied session capsule through the rich clipboard detection path", async () => {
  const ref = createRef<ChipComposerHandle>();
  const query = vi.fn(async (_name: string, input: { text: string }) => ({ detected: false, richText: [input.text], atoms: [] })) as unknown as StudioClient["query"];
  render(<ChipComposer ref={ref} secrets={{ sessionId: "session-a", client: { query } }} />);
  const reference = { sessionId: "019344b4-5c01-7450-a3c4-fc7a91c3d6fb", messages: [] };
  act(() => ref.current!.setSnapshot(snapshotFromDoc({ nodes: [{ type: "chip", chip: sessionReferenceChip(reference, false) }] })));
  const editor = screen.getByRole("textbox");
  const range = document.createRange();
  range.selectNodeContents(editor);
  window.getSelection()!.removeAllRanges();
  window.getSelection()!.addRange(range);
  const copied = makeClipboard();
  fireEvent.copy(editor, { clipboardData: copied });
  act(() => ref.current!.clear());
  fireEvent.paste(editor, { clipboardData: copied });
  await act(async () => { await ref.current!.waitForAttachments?.(); });
  expect(ref.current!.getSnapshot().doc.nodes).toContainEqual(expect.objectContaining({ type: "chip", chip: expect.objectContaining({ kind: "session", sessionReference: reference }) }));
});

it("keeps a failed vault save open and leaves the ephemeral chip unchanged", async () => {
  const ref = createRef<ChipComposerHandle>();
  const query = vi.fn(async (name: string) => {
    if (name === "secrets.detectPaste") return { detected: true, richText: [{ type: "secret", id: ephemeral.id, n: 1, ephemeral: true }], atoms: [ephemeral] };
    if (name === "secrets.register") return { atom: { kind: "secret", id: "deploy" }, saved: false };
    return { optedIn: true, vaultAvailable: false, entries: [] };
  });
  const channel = { client: { query: query as unknown as StudioClient["query"] }, sessionId: "session-a" };
  render(<I18nProvider forcedLanguage="en"><ChipComposer ref={ref} secrets={channel} /></I18nProvider>);
  const editor = screen.getByRole("textbox");
  editor.focus();
  fireEvent.paste(editor, { clipboardData: makeClipboard(sensitive) });
  await screen.findByRole("dialog", { name: "Name secret" });
  const before = ref.current!.getSnapshot();
  fireEvent.change(screen.getByRole("textbox", { name: "Secret name" }), { target: { value: "deploy" } });
  fireEvent.click(screen.getByRole("button", { name: "Save to vault" }));
  await screen.findByText("Not saved; still a session-only chip");
  expect(screen.getByRole("dialog", { name: "Name secret" })).toBeTruthy();
  expect(ref.current!.getSnapshot()).toEqual(before);
  expect(query).toHaveBeenCalledWith("secrets.register", { sessionId: "session-a", atom: ephemeral, name: "deploy" });
});

it("does not replace restored chips or close a new naming form when an old-session registration completes", async () => {
  const ref = createRef<ChipComposerHandle>();
  const pending = Promise.withResolvers<{ atom: SecretAtom; saved: boolean }>();
  const query = vi.fn(async (name: string) => {
    if (name === "secrets.detectPaste") return { detected: true, richText: [{ type: "secret", id: ephemeral.id, n: 1, ephemeral: true }], atoms: [ephemeral] };
    if (name === "secrets.register") return pending.promise;
    return { optedIn: true, vaultAvailable: true, entries: [] };
  });
  const client = { query: query as unknown as StudioClient["query"] };
  const view = (sessionId: string) => <I18nProvider forcedLanguage="en"><ChipComposer ref={ref} secrets={{ client, sessionId }} /></I18nProvider>;
  const { rerender } = render(view("session-a"));
  const editor = screen.getByRole("textbox");
  editor.focus();
  fireEvent.paste(editor, { clipboardData: makeClipboard(sensitive) });
  await screen.findByRole("dialog", { name: "Name secret" });
  const oldDraft = ref.current!.getSnapshot();
  fireEvent.change(screen.getByRole("textbox", { name: "Secret name" }), { target: { value: "deploy" } });
  fireEvent.click(screen.getByRole("button", { name: "Save to vault" }));
  await waitFor(() => expect(query).toHaveBeenCalledWith("secrets.register", { sessionId: "session-a", atom: ephemeral, name: "deploy" }));
  rerender(view("session-b"));
  act(() => ref.current!.setSnapshot(oldDraft));
  editor.focus();
  fireEvent.paste(editor, { clipboardData: makeClipboard(sensitive) });
  await screen.findByRole("dialog", { name: "Name secret" });
  fireEvent.change(screen.getByRole("textbox", { name: "Secret name" }), { target: { value: "new-session-name" } });
  const before = ref.current!.getSnapshot();
  await act(async () => { pending.resolve({ atom: { kind: "secret", id: "deploy" }, saved: true }); });
  expect(ref.current!.getSnapshot()).toEqual(before);
  expect(screen.getByRole("dialog", { name: "Name secret" })).toBeTruthy();
  expect((screen.getByRole("textbox", { name: "Secret name" }) as HTMLInputElement).value).toBe("new-session-name");
});

it("a connected main session still fails closed when its detection request rejects", async () => {
  const ref = createRef<ChipComposerHandle>();
  const query = vi.fn(async () => { throw new Error("vault unavailable"); });
  render(<I18nProvider forcedLanguage="en"><ChipComposer ref={ref} secrets={{ sessionId: "session-a", client: { query: query as unknown as StudioClient["query"] } }} /></I18nProvider>);
  fireEvent.paste(screen.getByRole("textbox"), { clipboardData: makeClipboard(sensitive) });
  await screen.findByText("Secret detection unavailable; paste not inserted");
  expect(ref.current!.getSnapshot().text).toBe("");
});

it("connected subagent composers accept ordinary paste without a parent secrets channel", async () => {
  const parentSessionId = "parent" as SessionId;
  const viewState = createSubagentViewState();
  const query = vi.fn(async (name: string) => {
    if (name !== "conversation.open") throw new Error(`Unexpected query: ${name}`);
    return {
      target: { kind: "agent", parentSessionId, agentId: "worker", conversationSessionId: conversationPages.userAssistant.sessionId },
      page: { ...conversationPages.userAssistant, items: [] },
      live: { status: "complete", watermark: 0, events: [] },
    };
  });
  const command = vi.fn();
  const client = {
    query: query as unknown as StudioClient["query"],
    command: command as unknown as StudioClient["command"],
    subscribe: vi.fn(() => () => {}),
  };
  render(<I18nProvider forcedLanguage="en"><SubagentConversationPane
    target={{ agentId: "worker" }} preview={false} client={client} sendClient={client}
    agents={[{ agentId: "worker", kind: "task", status: "completed", generation: 1 }]}
    canSend runtimeConnected parentSessionId={parentSessionId} liveSessionId={parentSessionId} viewState={viewState}
  /></I18nProvider>);
  await waitFor(() => expect(query).toHaveBeenCalledWith("conversation.open", {
    target: { kind: "agent", parentSessionId, agentId: "worker" }, limit: 50,
  }));
  const editor = screen.getByRole("textbox");
  editor.focus();
  const values = new Map([["text/plain", "ordinary child paste"], ["text/html", "<h1>ordinary child paste</h1>"]]);
  const files: File[] = [];
  fireEvent.paste(editor, { clipboardData: { files, getData: (type: string) => values.get(type) ?? "" } });
  values.clear();
  files.splice(0);
  await waitFor(() => expect(viewState.draft.text).toBe("# ordinary child paste"));
  expect(screen.queryByText("Secret detection unavailable; paste not inserted")).toBeNull();
  expect(command).not.toHaveBeenCalled();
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
  const view = (sessionId: string) => <I18nProvider forcedLanguage="en"><ContentView text="See $$ATT1$$ and $$SEC1$$" atomReferences={references} sessionId={sessionId} /></I18nProvider>;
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
  const { container } = render(<I18nProvider forcedLanguage="en"><UserContentView text="" doc={doc} sessionId="session-a" /></I18nProvider>);
  const body = container.querySelector<HTMLElement>(".ev-user-rich")!;
  const range = document.createRange(); range.selectNodeContents(body); window.getSelection()!.removeAllRanges(); window.getSelection()!.addRange(range);
  const copied = makeClipboard(); fireEvent.copy(body, { clipboardData: copied });
  expect(copied.getData("text/plain")).toBe("");
  expect(copied.getData(RICH_TEXT_CLIPBOARD_TYPE)).toContain('"ephemeral":true');
  expect(snapshotFromDoc({ nodes: [{ type: "chip", chip: secretChip(ephemeral) }] }).text).toBe("");
});

it("edits a collapsed paste across language switches and protects new secrets before replacing the draft", async () => {
  const query = vi.fn(async () => ({ detected: true, richText: [{ type: "secret", id: ephemeral.id, n: 1, ephemeral: true }], atoms: [ephemeral] }));
  const channel = { client: { query: query as unknown as StudioClient["query"] }, sessionId: "session-a" };
  const ref = createRef<ChipComposerHandle>();
  const page = (language: "zh" | "en") => <I18nProvider forcedLanguage={language}><ChipComposer ref={ref} secrets={channel} /></I18nProvider>;
  const view = render(page("zh"));
  act(() => ref.current!.setSnapshot(snapshotFromRichText(["prefix ", { type: "paste", n: 1, ref: 7, content: ["old"], wrapped: true }], { sessionId: "session-a" })));
  const chip = view.container.querySelector<HTMLElement>(".cm-chip-paste")!;
  fireEvent.click(chip);
  fireEvent.click(screen.getByRole("button", { name: "编辑内容" }));
  fireEvent.change(screen.getByRole("textbox", { name: "粘贴内容" }), { target: { value: sensitive } });
  view.rerender(page("en"));
  expect(screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Pasted text" }).value).toBe(sensitive);
  view.rerender(page("zh"));
  fireEvent.click(screen.getByRole("button", { name: "保存修改" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(query).toHaveBeenCalledWith("secrets.detectPaste", { sessionId: "session-a", text: sensitive });
  expect(composerDocToRichText(ref.current!.getSnapshot().doc)).toEqual([
    "prefix ", { type: "paste", n: 1, wrapped: true, content: [{ type: "secret", id: ephemeral.id, n: 1, ephemeral: true }] }, " ",
  ]);
  expect(chip.dataset.chip).not.toContain(sensitive);
  fireEvent.click(chip);
  expect(screen.queryByRole("button", { name: "编辑内容" })).toBeNull();
  expect(screen.getByText("[受保护的秘密]")).toBeTruthy();
});
