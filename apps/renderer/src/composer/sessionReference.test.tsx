import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { createRef, type ReactNode } from "react";
import { CHAT_WORKSPACE_ID, type ClientQueryRequest, type StudioClient, type WorkspaceId } from "@omp-studio/client-contract";
import { StudioClientImpl } from "@omp-studio/client";
import { createContractFixtureApi, contractFixtures } from "@omp-studio/testkit";
import type { RemoteApi, RemoteInventory } from "../../../desktop/src/remote/shared";
import { ExecutionTargets } from "../workspaces/ExecutionTargets";
import { PreviewModeProvider } from "../preview/PreviewContext";
import { previewSessionId } from "../preview/fixtures";
import { I18nProvider } from "../i18n";
import { UserContentView } from "../content";
import { selectOption } from "../test/selectOption";
import { ChipComposer, type ChipComposerHandle } from "./ChipComposer";
import { CopySessionMenuItem, SessionReferencesProvider } from "./SessionReferences";
import { nativeMentionCandidate } from "./mentionScopes";
import { previewMentions, previewSessionMentions } from "./mentions";
import { nextSessionReference, serializeSessionReference, sessionReferenceChip } from "./sessionReference";
import { hasSessionReadOptions } from "./sessionUri";
import { snapshotFromDoc, snapshotFromText } from "./serialize";
import { RICH_TEXT_CLIPBOARD_TYPE } from "./richText";
import { promptInputFromSnapshot } from "./richTextAdapter";
import { serializeGithubReference } from "./githubReference";
import { snapshotOfQueued } from "./queueEdit";
import { planComposerSend } from "./commands";

const sourceId = "019344b4-5c01-7450-a3c4-fc7a91c3d6fb";
const sourceWorkspace = "source-workspace" as WorkspaceId;
const localWorkspace = contractFixtures.bootstrap.selected!.workspaceId!;
const localClient = () => new StudioClientImpl(createContractFixtureApi());

function wrap(client: StudioClient, children: ReactNode, language: "zh" | "en" = "en") {
  return <I18nProvider forcedLanguage={language}><PreviewModeProvider>
    <ExecutionTargets client={client}>{() => <SessionReferencesProvider workspaceId={localWorkspace} onOpenLegacy={() => {}}>
      {children}
    </SessionReferencesProvider>}</ExecutionTargets>
  </PreviewModeProvider></I18nProvider>;
}

function paste(editor: HTMLElement, text: string) {
  fireEvent.paste(editor, { clipboardData: { files: [], getData: (type: string) => type === "text/plain" ? text : "" } });
}

async function finishPaste(ref: {current: ChipComposerHandle | null}) {
  await act(async () => { await ref.current!.waitForAttachments!(); });
}

function setClipboard() {
  const writeText = vi.fn<(text: string) => Promise<void>>().mockResolvedValue(undefined);
  Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
  return writeText;
}

function mockDialog() {
  Object.defineProperty(HTMLDialogElement.prototype, "showModal", {
    configurable: true,
    value(this: HTMLDialogElement) { this.setAttribute("open", ""); },
  });
}

afterEach(() => {
  cleanup();
  Reflect.deleteProperty(navigator, "clipboard");
  Reflect.deleteProperty(HTMLDialogElement.prototype, "showModal");
  globalThis.ompStudioRemote = undefined;
  window.history.replaceState(null, "", "/");
});

it("copies the row ID with feedback and pastes an inline reference without sending", async () => {
  const copiedId = "019344b4-5c01-7450-a3c4-fc7a91c3d600";
  const writeText = setClipboard();
  const client = localClient();
  const ref = createRef<ChipComposerHandle>();
  const submit = vi.fn();
  render(wrap(client, <>
    <CopySessionMenuItem identity={{ sessionId: copiedId, source: { targetId: null, workspaceId: sourceWorkspace, title: "Other chat" } }} onClose={() => {}} />
    <ChipComposer ref={ref} secrets={false} sessionReferences onSubmit={submit} />
  </>));
  const copy = screen.getByRole("menuitem", { name: "Copy session ID" });
  fireEvent.click(copy);
  await screen.findByText("Session ID copied");
  expect(writeText).toHaveBeenCalledWith(copiedId);
  writeText.mockRejectedValueOnce(new DOMException("denied", "NotAllowedError"));
  fireEvent.click(copy);
  await screen.findByText("Clipboard access was denied");

  const editor = screen.getByRole("textbox");
  act(() => ref.current!.setSnapshot(snapshotFromText("before after")));
  const range = document.createRange();
  range.setStart(editor.firstChild!, 7);
  range.collapse(true);
  window.getSelection()!.removeAllRanges();
  window.getSelection()!.addRange(range);
  paste(editor, copiedId);
  expect(ref.current!.getSnapshot().doc.nodes).toMatchObject([
    { type: "text", value: "before " },
    { type: "chip", chip: { kind: "session", label: "Other chat" } },
    { type: "text", value: " after" },
  ]);
  expect(nextSessionReference(ref.current!.getSnapshot().text, 0)?.reference).toEqual({ sessionId: copiedId, messages: [] });
  paste(editor, copiedId);
  expect(editor.querySelectorAll(".cm-chip-session")).toHaveLength(1);
  fireEvent.keyDown(editor, { key: "v", ctrlKey: true, shiftKey: true });
  paste(editor, copiedId);
  expect(editor.textContent).toContain(copiedId);
  expect(submit).not.toHaveBeenCalled();
});

it("preserves unknown UUIDs and ignores lookup results after switching drafts", async () => {
  const client = localClient();
  const ref = createRef<ChipComposerHandle>();
  let respond!: (result: unknown[]) => void;
  const locate = vi.spyOn(client, "query")
    .mockResolvedValueOnce([] as never)
    .mockImplementationOnce(() => new Promise(resolve => { respond = resolve; }) as never);
  render(wrap(client, <ChipComposer ref={ref} secrets={false} sessionReferences />));
  const editor = screen.getByRole("textbox");
  const unknown = "a1c086bd-6c5f-477f-a5ac-dfab346b7c52";
  paste(editor, unknown);
  await waitFor(() => expect(locate).toHaveBeenCalledWith("history.locate", { sessionId: unknown }));
  expect(ref.current!.getSnapshot().text).toBe(unknown);
  expect(editor.querySelector(".cm-chip-session")).toBeNull();
  paste(editor, unknown);
  await waitFor(() => expect(respond).toBeTypeOf("function"));
  let ready = true;
  const waiting = ref.current!.waitForAttachments!().then(value => { ready = value; });
  act(() => ref.current!.setSnapshot(snapshotFromText("another draft")));
  await act(async () => {
    respond([{
      workspaceId: sourceWorkspace, workspaceName: "Source project",
      entry: { title: "Late lookup", sessionId: unknown },
    }]);
    await waiting;
  });
  expect(ready).toBe(false);
  expect(ref.current!.getSnapshot().text).toBe("another draft");
  expect(editor.querySelector(".cm-chip-session")).toBeNull();
});

it("reads excerpts in the remote project's context and preserves the selection after disconnect and restore", async () => {
  mockDialog();
  const client = localClient();
  const localQuery = vi.spyOn(client, "query");
  const remoteId = "019344b4-5c01-7450-a3c4-fc7a91c3d6fc";
  // ExecutionTargets also reads the project catalog when the workbench mounts.
  localQuery.mockImplementation(async name => (name === "history.locate" ? [
    { workspaceId: localWorkspace, workspaceName: "Local project", entry: { sessionId: remoteId, title: "Local copy" } },
  ] : { workspaces: [] }) as never);
  const ref = createRef<ChipComposerHandle>();
  const fixture = createContractFixtureApi();
  const reply = "Keep @example.ts, /skill:review, ^provider/model, and +2k as literal text.\n\n**Important** review result.";
  let changed = () => {};
  let inventory: RemoteInventory = {
    profiles: [{ id: "ssh", name: "Dev SSH", host: "localhost", platform: "linux" }],
    statuses: [{ id: "ssh", state: "connected", generation: 1 }],
  };
  const remote = {
    list: async () => inventory,
    onChanged: (listener: () => void) => { changed = listener; return () => {}; },
    onEvent: () => () => {},
    bootstrap: () => fixture.bootstrap(),
    openContext: vi.fn(async () => "source-context"),
    closeContext: async () => {},
    query: vi.fn(async (_id: string, request: ClientQueryRequest) => {
      if (request.queryName === "history.locate") return { ok: true, queryName: "history.locate", result: [
        { workspaceId: sourceWorkspace, workspaceName: "Remote project", entry: { sessionId: remoteId, title: "Review changes" } },
      ] };
      if (request.queryName === "session.transcript.readPage") return { ok: true, queryName: request.queryName, result: { items: [
        { kind: "message", role: "user", content: [{ type: "text", text: "Analyze the diff." }] },
        { kind: "message", role: "assistant", content: [{ type: "thinking", text: "private thinking" }, { type: "text", text: reply }] },
      ] } };
      return fixture.query(request);
    }),
  } as unknown as RemoteApi;
  globalThis.ompStudioRemote = remote;
  render(wrap(client, <ChipComposer ref={ref} secrets={false} sessionReferences />));
  paste(await screen.findByRole("textbox"), remoteId);
  fireEvent.click(await screen.findByRole("button", { name: "Session 019344b4" }));
  const dialog = await screen.findByRole("dialog");
  expect(remote.openContext).not.toHaveBeenCalled();
  selectOption(within(dialog).getByRole("combobox", { name: "Choose a session source" }), "Dev SSH · Remote project · Review changes");
  const unchecked = await within(dialog).findAllByRole("checkbox");
  expect(unchecked).toHaveLength(2);
  expect(unchecked.every(checkbox => !(checkbox as HTMLInputElement).checked)).toBe(true);
  expect(within(dialog).queryByText("private thinking")).toBeNull();
  expect(remote.openContext).toHaveBeenCalledWith("ssh", { workspaceId: sourceWorkspace });
  expect(localQuery.mock.calls.some(([name]) => name === "session.transcript.readPage")).toBe(false);

  fireEvent.click(unchecked[1]!);
  fireEvent.click(within(dialog).getByRole("button", { name: "Apply" }));
  const snapshot = ref.current!.getSnapshot();
  expect(snapshot.text).not.toMatch(/Dev SSH|Remote project|Analyze the diff|@example|\/skill:|\^provider|\+2k/u);
  expect(nextSessionReference(snapshot.text, 0)?.reference).toEqual({
    sessionId: remoteId, messages: [{ role: "assistant", text: reply }],
  });
  const queued = snapshotOfQueued({ id: 1, text: snapshot.text });
  expect(planComposerSend(queued, undefined, true)).toMatchObject({ kind: "prompt", snapshot: { text: snapshot.text } });
  await act(async () => { inventory = { ...inventory, statuses: [{ id: "ssh", state: "disconnected" }] }; changed(); });
  fireEvent.click(screen.getByRole("button", { name: /Review changes.*1 attached/u }));
  const excerpt = within(await screen.findByRole("dialog"));
  await excerpt.findByText("Important");
  expect(excerpt.getByText(/Keep @example\.ts/u).textContent).toContain("literal text.");
  expect(screen.getByText("Source environment is unavailable")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
  act(() => ref.current!.setSnapshot(queued));
  expect(ref.current!.getSnapshot().text).toBe(snapshot.text);
});

it("keeps scoped session links read-only for excerpt selection across language changes", async () => {
  mockDialog();
  const client = localClient();
  const originalQuery = client.query.bind(client);
  const query = vi.spyOn(client, "query").mockImplementation((async (name: string, input: unknown) => {
    if (name === "history.locate") return [{ workspaceId: localWorkspace, workspaceName: "Local project", entry: { sessionId: sourceId, title: "Scoped session" } }] as never;
    if (name === "session.transcript.readPage") return { items: [
      { kind: "message", role: "user", content: [{ type: "text", text: "A turn outside the requested range" }] },
    ] } as never;
    return originalQuery(name as never, input as never);
  }) as typeof client.query);
  const ref = createRef<ChipComposerHandle>();
  const url = `session://${sourceId}?turns=1`;
  const view = (language: "zh" | "en") => wrap(client,
    <ChipComposer ref={ref} secrets={false} sessionReferences nativeMentionsAvailable />, language);
  const { rerender } = render(view("en"));
  expect(hasSessionReadOptions(url)).toBe(true);
  expect(hasSessionReadOptions(`session://${sourceId}:L2-L5`)).toBe(true);
  expect(hasSessionReadOptions(`session://${sourceId}`)).toBe(false);
  paste(screen.getByRole("textbox"), url);
  await finishPaste(ref);
  fireEvent.click(await screen.findByRole("button", { name: "Scoped session" }));
  const dialog = within(await screen.findByRole("dialog"));
  expect(await dialog.findByText("This link has read options. You can't add excerpts from its full transcript; the original link is preserved.")).toBeTruthy();
  expect(dialog.queryByText("A turn outside the requested range")).toBeNull();
  expect(dialog.queryAllByRole("checkbox")).toHaveLength(0);
  expect(query.mock.calls.some(([name]) => name === "session.transcript.readPage")).toBe(false);
  rerender(view("zh"));
  expect(await dialog.findByText("此链接带有读取选项，不会从完整会话新增摘录；原始链接会保留。")).toBeTruthy();
  fireEvent.click(dialog.getByRole("button", { name: "应用" }));
  expect(ref.current!.getSnapshot().text.trim()).toBe(url);
  expect(query.mock.calls.some(([name]) => name === "session.transcript.readPage")).toBe(false);
});

it("keeps selected preview messages through language switching and shows saved message excerpts", async () => {
  mockDialog();
  setClipboard();
  window.history.replaceState(null, "", "/?preview=1&marks=off");
  const client = localClient();
  const ref = createRef<ChipComposerHandle>();
  const sessionId = previewSessionId("t1");
  const renderView = (language: "zh" | "en") => wrap(client, <>
    <CopySessionMenuItem identity={{ sessionId, source: { targetId: null, workspaceId: "p1" as WorkspaceId, previewThreadId: "t1" } }} onClose={() => {}} />
    <ChipComposer ref={ref} secrets={false} sessionReferences />
  </>, language);
  const { rerender } = render(renderView("zh"));
  fireEvent.click(screen.getByRole("menuitem", { name: "复制会话 ID" }));
  await screen.findByText("已复制会话 ID");
  paste(screen.getByRole("textbox"), sessionId);
  fireEvent.click(screen.getByRole("button", { name: "跟踪上游 pi-web 更新到 omp-web" }));
  const check = await screen.findByRole("checkbox", { name: "附带第 1 条消息" });
  fireEvent.click(check);
  rerender(renderView("en"));
  expect((screen.getByRole("checkbox", { name: "Attach message 1" }) as HTMLInputElement).checked).toBe(true);
  expect(screen.queryByText("Demo")).toBeNull();
  rerender(renderView("zh"));
  expect((screen.getByRole("checkbox", { name: "附带第 1 条消息" }) as HTMLInputElement).checked).toBe(true);
  fireEvent.click(screen.getByRole("button", { name: "应用" }));
  const reference = nextSessionReference(ref.current!.getSnapshot().text, 0)!.reference;
  expect(reference.messages).toHaveLength(1);
  cleanup();
  render(<I18nProvider forcedLanguage="en"><UserContentView text={serializeSessionReference(reference)} /></I18nProvider>);
  fireEvent.click(screen.getByRole("button", { name: /1 attached/u }));
  expect(within(screen.getByRole("dialog")).getByText(reference.messages[0]!.text)).toBeTruthy();
});

it("unifies @ session mentions and pasted IDs into one session capsule with native/inline routing", async () => {
  mockDialog();
  const client = localClient();
  const originalQuery = client.query.bind(client);
  vi.spyOn(client, "query").mockImplementation((async (name: string, input: unknown) => {
    if (name === "history.locate") {
      return [{ workspaceId: localWorkspace, workspaceName: "Local project", entry: { sessionId: sourceId, title: "Design review" } }] as never;
    }
    if (name === "session.transcript.readPage") {
      return {
        items: [
          { kind: "message", role: "user", content: [{ type: "text", text: "Check the capsule layout." }] },
          { kind: "message", role: "assistant", content: [{ type: "text", text: "Capsule layout looks consistent." }] },
        ],
      } as never;
    }
    return originalQuery(name as never, input as never);
  }) as typeof client.query);
  const ref = createRef<ChipComposerHandle>();
  const loadMentions = vi.fn(async () => [
    nativeMentionCandidate({
      id: `session:${sourceId}`,
      label: "Design review",
      category: "chat",
      insertText: `session://${sourceId}`,
      detail: "Previous chat",
    }),
  ]);
  render(wrap(client, <ChipComposer ref={ref} secrets={false} sessionReferences nativeMentionsAvailable loadMentions={loadMentions} />));
  const editor = screen.getByRole("textbox");

  // 1. Select historical session via @ menu -> unified .cm-chip-session + native session:// atom
  act(() => ref.current!.openMention("@"));
  fireEvent.mouseDown(await screen.findByRole("option", { name: /Design review/ }));
  const chip = editor.querySelector<HTMLElement>(".cm-chip-session");
  expect(chip).not.toBeNull();
  await waitFor(() => {
    const snap = ref.current!.getSnapshot();
    expect(snap.text.trim()).toBe(`session://${sourceId}`);
    expect(snap.richText?.[0]).toMatchObject({ type: "mention", url: `session://${sourceId}`, category: "chat", label: "Design review" });
  });

  // 2. Selecting the same session again via @ deduplicates without adding a second capsule
  act(() => ref.current!.openMention("@"));
  fireEvent.mouseDown(await screen.findByRole("option", { name: /Design review/ }));
  await finishPaste(ref);
  expect(editor.querySelectorAll(".cm-chip-session")).toHaveLength(1);

  // 3. Clicking opens SessionReferenceDialog with native-read footer; selecting an excerpt switches to inline <session-reference>
  fireEvent.click(screen.getByRole("button", { name: "Design review" }));
  const dialog = await screen.findByRole("dialog");
  expect(within(dialog).getByText("Runtime reads the session on demand")).toBeTruthy();
  const checkboxes = await within(dialog).findAllByRole("checkbox");
  fireEvent.click(checkboxes[0]!);
  fireEvent.click(within(dialog).getByRole("button", { name: "Apply" }));
  const inlineSnap = ref.current!.getSnapshot();
  expect(inlineSnap.text).toContain("<session-reference ");
  expect(nextSessionReference(inlineSnap.text, 0)?.reference).toEqual({
    sessionId: sourceId,
    messages: [{ role: "user", text: "Check the capsule layout." }],
  });

  // 4. Clearing excerpts and applying switches back to native session://
  fireEvent.click(screen.getByRole("button", { name: /Design review.*1 attached/u }));
  const reopen = await screen.findByRole("dialog");
  fireEvent.click(within(reopen).getByRole("button", { name: "Clear selection" }));
  fireEvent.click(within(reopen).getByRole("button", { name: "Apply" }));
  const backToNative = ref.current!.getSnapshot();
  expect(backToNative.text.trim()).toBe(`session://${sourceId}`);
  expect(backToNative.richText?.[0]).toMatchObject({ type: "mention", url: `session://${sourceId}` });

  // 5. Same-environment paste also uses native session:// when nativeMentionsAvailable is true
  act(() => ref.current!.clear());
  paste(editor, sourceId);
  await finishPaste(ref);
  expect(editor.querySelectorAll(".cm-chip-session")).toHaveLength(1);
  expect(ref.current!.getSnapshot().text.trim()).toBe(`session://${sourceId}`);

  // 6. UserContentView renders native session:// mention as the same clickable .cm-chip-session with data-chip
  cleanup();
  render(wrap(client, <UserContentView
    text={`Check session://${sourceId}`}
    richText={["Check ", { type: "mention", url: `session://${sourceId}`, category: "chat", label: "Design review" }]}
  />));
  const bubbleChip = screen.getByRole("button", { name: "Design review" });
  expect(bubbleChip.classList.contains("cm-chip-session")).toBe(true);
  expect(bubbleChip.dataset.chip).toBeTruthy();
  fireEvent.click(bubbleChip);
  expect(within(await screen.findByRole("dialog")).getByText("Runtime reads the session on demand")).toBeTruthy();
});

it("keeps preview @chat: session mentions working across zh -> en -> zh switches", async () => {
  mockDialog();
  window.history.replaceState(null, "", "/?preview=1&marks=off");
  const client = localClient();
  const ref = createRef<ChipComposerHandle>();
  const renderView = (language: "zh" | "en") => wrap(
    client,
    <ChipComposer
      ref={ref}
      secrets={false}
      sessionReferences
      nativeMentionsAvailable
      loadMentions={async (trigger, query) => previewMentions(trigger, query, language === "zh")}
    />,
    language,
  );
  const { rerender } = render(renderView("zh"));
  act(() => ref.current!.openMention("@"));
  fireEvent.mouseDown(await screen.findByRole("tab", { name: "会话" }));
  fireEvent.mouseDown(await screen.findByRole("option", { name: /跟踪上游 pi-web 更新到 omp-web/ }));
  await waitFor(() => expect(screen.getByRole("button", { name: "跟踪上游 pi-web 更新到 omp-web" })).toBeTruthy());
  expect(ref.current!.getSnapshot().text.trim()).toBe(`session://${previewSessionId("t1")}`);
  rerender(renderView("en"));
  await waitFor(() => expect(screen.getByRole("button", { name: "Track upstream pi-web updates to omp-web" })).toBeTruthy());
  rerender(renderView("zh"));
  await waitFor(() => expect(screen.getByRole("button", { name: "跟踪上游 pi-web 更新到 omp-web" })).toBeTruthy());
});

it("keeps pasted prose containing session:// plain and falls back to ID-only when a session cannot be located", async () => {
  mockDialog();
  const client = localClient();
  vi.spyOn(client, "query").mockResolvedValue([] as never);
  const ref = createRef<ChipComposerHandle>();
  render(wrap(client, <ChipComposer ref={ref} secrets={false} sessionReferences nativeMentionsAvailable />));
  const editor = screen.getByRole("textbox");

  // Pasted prose mentioning session:// and @file must stay plain text, not turn into chips.
  const prose = `Docs: use session://${sourceId} and @src/App.tsx to inspect.`;
  paste(editor, prose);
  expect(editor.querySelectorAll(".cm-chip")).toHaveLength(0);
  expect(ref.current!.getSnapshot().text).toBe(prose);

  // A session capsule whose locate() returns no matches must not claim native on-demand reading,
  // and applying from the dialog persists the empty lookup so serialization becomes ID-only.
  act(() => ref.current!.setSnapshot(snapshotFromText(`session://${sourceId}`)));
  fireEvent.click(screen.getByRole("button", { name: "Session 019344b4" }));
  const dialog = await screen.findByRole("dialog");
  await within(dialog).findByText("Source session not found");
  expect(within(dialog).getByText("Session ID only")).toBeTruthy();
  expect(within(dialog).queryByText("Runtime reads the session on demand")).toBeNull();
  fireEvent.click(within(dialog).getByRole("button", { name: "Apply" }));
  const applied = ref.current!.getSnapshot();
  expect(applied.text).toContain("<session-reference ");
  expect(applied.richText?.some(part => typeof part !== "string")).toBe(false);
});

it("downgrades session:// capsules for legacy Runtimes, renders mixed native+inline richText, and round-trips clipboard/standalone URIs", async () => {
  mockDialog();
  const secondId = "019344b4-5c01-7450-a3c4-fc7a91c3d6fc";
  const client = localClient();
  const originalQuery = client.query.bind(client);
  vi.spyOn(client, "query").mockImplementation((async (name: string, input: unknown) => {
    if (name === "history.locate") {
      const id = (input as { sessionId?: string })?.sessionId;
      if (id === sourceId) {
        return [{ workspaceId: localWorkspace, workspaceName: "Local project", entry: { sessionId: sourceId, title: "Design review" } }] as never;
      }
      if (id === secondId) {
        return [
          { workspaceId: localWorkspace, workspaceName: "Local project", entry: { sessionId: secondId, title: "Local copy" } },
          { workspaceId: sourceWorkspace, workspaceName: "Other project", entry: { sessionId: secondId, title: "Other copy" } },
        ] as never;
      }
      return [] as never;
    }
    if (name === "session.transcript.readPage") {
      return {
        items: [{ kind: "message", role: "user", content: [{ type: "text", text: "Excerpt line" }] }],
      } as never;
    }
    return originalQuery(name as never, input as never);
  }) as typeof client.query);

  // 1. Legacy Runtime (nativeMentionsAvailable={false}) strips native atoms on setSnapshot so richText.submit is never triggered.
  const ref = createRef<ChipComposerHandle>();
  const { rerender } = render(wrap(client, <ChipComposer ref={ref} secrets={false} sessionReferences nativeMentionsAvailable={false} />));
  act(() => ref.current!.setSnapshot(snapshotFromText(`Check session://${sourceId}`)));
  const legacySnap = ref.current!.getSnapshot();
  expect(legacySnap.text).toContain("<session-reference ");
  expect(legacySnap.richText?.some(part => typeof part !== "string")).toBe(false);

  // 2. Copy/paste of a native session capsule with secrets={false} preserves the capsule and deduplicates; standalone session:// paste resolves.
  rerender(wrap(client, <ChipComposer ref={ref} secrets={false} sessionReferences nativeMentionsAvailable />));
  const editor = screen.getByRole("textbox");
  act(() => ref.current!.clear());
  paste(editor, `session://${sourceId}`);
  await finishPaste(ref);
  expect(editor.querySelectorAll(".cm-chip-session")).toHaveLength(1);
  expect(ref.current!.getSnapshot().text.trim()).toBe(`session://${sourceId}`);

  const clipValues = new Map<string, string>();
  const clipboardData = {
    files: [] as File[],
    getData: (type: string) => clipValues.get(type) ?? "",
    setData: (type: string, value: string) => { clipValues.set(type, value); },
  };
  const range = document.createRange();
  range.selectNodeContents(editor);
  window.getSelection()!.removeAllRanges();
  window.getSelection()!.addRange(range);
  fireEvent.copy(editor, { clipboardData });
  // Pasting over the selected session replaces it without dropping the capsule.
  fireEvent.paste(editor, { clipboardData });
  await finishPaste(ref);
  expect(editor.querySelectorAll(".cm-chip-session")).toHaveLength(1);
  // Pasting at a collapsed caret when the session is already present deduplicates instead of doubling it.
  const endRange = document.createRange();
  endRange.selectNodeContents(editor);
  endRange.collapse(false);
  window.getSelection()!.removeAllRanges();
  window.getSelection()!.addRange(endRange);
  fireEvent.paste(editor, { clipboardData });
  await finishPaste(ref);
  expect(editor.querySelectorAll(".cm-chip-session")).toHaveLength(1);
  // Pasting into a cleared editor restores the session capsule.
  act(() => ref.current!.clear());
  fireEvent.paste(editor, { clipboardData });
  await finishPaste(ref);
  expect(editor.querySelectorAll(".cm-chip-session")).toHaveLength(1);
  expect(ref.current!.getSnapshot().text.trim()).toBe(`session://${sourceId}`);

  // 3. Selecting a source from multiple matches in the dialog persists matches so reopening keeps the source switcher.
  act(() => ref.current!.setSnapshot(snapshotFromText(`session://${secondId}`)));
  fireEvent.click(screen.getByRole("button", { name: "Session 019344b4" }));
  const multiDialog = await screen.findByRole("dialog");
  selectOption(await within(multiDialog).findByRole("combobox", { name: "Choose a session source" }), "This computer · Local project · Local copy");
  fireEvent.click(within(multiDialog).getByRole("button", { name: "Apply" }));
  fireEvent.click(screen.getByRole("button", { name: "Local copy" }));
  expect(within(await screen.findByRole("dialog")).getByRole("combobox", { name: "Choose a session source" })).toBeTruthy();
  fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Cancel" }));

  // 4. Previously saved excerpts keep their range when restored and cleared.
  cleanup();
  const subRef = createRef<ChipComposerHandle>();
  const url = `session://${sourceId}?turns=-5`;
  const stashed = snapshotFromDoc({ nodes: [{ type: "chip", chip: sessionReferenceChip({
    sessionId: sourceId, nativeUrl: url, title: "Design review",
    source: { targetId: null, workspaceId: localWorkspace, sessionId: sourceId },
    messages: [{ role: "user", text: "Previously saved excerpt" }],
  }, false) }] });
  render(wrap(client, <ChipComposer ref={subRef} secrets={false} sessionReferences nativeMentionsAvailable />));
  act(() => subRef.current!.setSnapshot(stashed));
  fireEvent.click(screen.getByRole("button", { name: /Design review.*1 attached/u }));
  const clearDialog = await screen.findByRole("dialog");
  expect(within(clearDialog).getAllByRole("checkbox")).toHaveLength(1);
  fireEvent.click(within(clearDialog).getByRole("button", { name: "Clear selection" }));
  fireEvent.click(within(clearDialog).getByRole("button", { name: "Apply" }));
  expect(subRef.current!.getSnapshot().text.trim()).toBe(url);

  // 5. Mixed native session:// + excerpted <session-reference> renders both as capsules in UserContentView and round-trips queueEdit with richText.
  const excerptText = serializeSessionReference({ sessionId: secondId, messages: [{ role: "user", text: "Excerpt line" }] });
  const mixedRichText = [
    { type: "mention" as const, url: `session://${sourceId}`, category: "chat" as const, label: "Design review" },
    " ",
    excerptText,
  ];
  const queued = snapshotOfQueued({ id: 1, text: `session://${sourceId} ${excerptText}`, richText: mixedRichText });
  expect(queued.doc.nodes.filter(node => node.type === "chip" && node.chip.kind === "session")).toHaveLength(2);
  cleanup();
  render(wrap(client, <UserContentView text={`session://${sourceId} ${excerptText}`} richText={mixedRichText} />));
  expect(screen.getByRole("button", { name: "Design review" })).toBeTruthy();
  expect(screen.getByRole("button", { name: /1 attached/u })).toBeTruthy();
  expect(screen.queryByText(/<session-reference/u)).toBeNull();
});

it("uses the latest language when async @chat: session locate completes after a zh -> en switch", async () => {
  const client = localClient();
  let resolveLocate!: (matches: unknown[]) => void;
  vi.spyOn(client, "query").mockImplementation((async (name: string) => {
    if (name === "history.locate") return await new Promise<unknown[]>(resolve => { resolveLocate = resolve; }) as never;
    return [] as never;
  }) as typeof client.query);
  const ref = createRef<ChipComposerHandle>();
  const loadMentions = vi.fn(async () => [
    nativeMentionCandidate({
      id: `session:${sourceId}`,
      label: `session://${sourceId}`,
      category: "chat",
      insertText: `session://${sourceId}`,
    }),
  ]);
  const renderView = (language: "zh" | "en") => wrap(
    client,
    <ChipComposer ref={ref} secrets={false} sessionReferences nativeMentionsAvailable loadMentions={loadMentions} />,
    language,
  );
  const { rerender } = render(renderView("zh"));
  act(() => ref.current!.openMention("@"));
  fireEvent.mouseDown(await screen.findByRole("option"));
  await waitFor(() => expect(resolveLocate).toBeTypeOf("function"));
  rerender(renderView("en"));
  await act(async () => {
    resolveLocate([{ workspaceId: localWorkspace, workspaceName: "Local project", entry: { sessionId: sourceId } }]);
  });
  expect(screen.getByRole("button", { name: "Session 019344b4" })).toBeTruthy();
});

it("keeps a different project's copy inline through queue edits, without swallowing the local @ selection", async () => {
  const client = localClient();
  const query = vi.spyOn(client, "query");
  const ref = createRef<ChipComposerHandle>();
  const url = `session://${sourceId}`;
  const local = nativeMentionCandidate({ id: `session:${sourceId}`, label: "A copy", category: "chat", insertText: url });
  render(wrap(client, <ChipComposer ref={ref} workspaceId="A" sessionReferences secrets={false} nativeMentionsAvailable loadMentions={async () => [local]} />));
  act(() => ref.current!.insertChip({ kind: "session", label: "B copy", sessionReference: {
    sessionId: sourceId, nativeUrl: url, source: { targetId: null, workspaceId: "B" as WorkspaceId, title: "B copy" }, messages: [],
  } }));
  const saved = ref.current!.getSnapshot();
  expect(saved.text).toContain("<session-reference ");
  act(() => ref.current!.setSnapshot(snapshotOfQueued({ ...saved, id: 1 })));
  expect(screen.getByRole("button", { name: "B copy" })).toBeTruthy();
  act(() => ref.current!.openMention("@"));
  fireEvent.mouseDown(await screen.findByRole("option", { name: /A copy/ }));
  const both = ref.current!.getSnapshot();
  expect(both.richText).toContainEqual(expect.objectContaining({ type: "mention", url }));
  expect(both.text).toContain(saved.text.trim());
  expect(query.mock.calls.some(([name]) => name === "history.locate")).toBe(false);
  const input = promptInputFromSnapshot(both, "ultrathink");
  expect(input.text).toMatch(/^ultrathink\n/u);
  expect(input.richText?.[0]).toBe("ultrathink\n");
  // Wire-only history has no provenance: it must not invent a native link.
  act(() => ref.current!.setSnapshot(snapshotOfQueued({ text: saved.text, richText: saved.richText!, id: 2 })));
  expect(ref.current!.getSnapshot().text).toBe(saved.text);
});

it("waits for source lookup and retries an unavailable source after reopening", async () => {
  mockDialog();
  const client = localClient();
  const query = client.query.bind(client);
  let release!: (rows: unknown[]) => void;
  let delayed = true, online = false;
  vi.spyOn(client, "query").mockImplementation((async (name: string, input: unknown) => {
    if (name !== "history.locate") return query(name as never, input as never);
    if (delayed) return new Promise<unknown[]>(resolve => { release = resolve; });
    return online ? [{ workspaceId: localWorkspace, entry: { sessionId: sourceId, title: "Reconnected" } }] : [];
  }) as typeof client.query);
  const ref = createRef<ChipComposerHandle>();
  render(wrap(client, <ChipComposer ref={ref} secrets={false} sessionReferences nativeMentionsAvailable />));
  const url = `session://${sourceId}`;
  const atom = { type: "mention", url, category: "chat", label: "Imported" };
  const editor = screen.getByRole("textbox");
  fireEvent.paste(editor, { clipboardData: { files: [], getData: (type: string) => type === RICH_TEXT_CLIPBOARD_TYPE
    ? JSON.stringify({ version: 1, richText: [atom] }) : type === "text/plain" ? url : "" } });
  await waitFor(() => expect(release).toBeTypeOf("function"));
  let ready = false;
  const submission = ref.current!.waitForAttachments!().then(() => { ready = true; });
  await Promise.resolve();
  expect(ready).toBe(false);
  delayed = false;
  await act(async () => { release([]); await submission; });
  expect(ref.current!.getSnapshot().text).toContain("<session-reference ");
  fireEvent.click(screen.getByRole("button", { name: "Imported" }));
  await screen.findByText("Source session not found");
  fireEvent.click(screen.getByRole("button", { name: "Apply" }));
  online = true;
  fireEvent.click(screen.getByRole("button", { name: "Imported" }));
  expect(await screen.findByRole("heading", { name: "Reconnected" })).toBeTruthy();
});

it("preserves distinct excerpts and selectors, but replaces a keyed clipboard snapshot", async () => {
  const client = localClient();
  vi.spyOn(client, "query").mockResolvedValue([{ workspaceId: sourceWorkspace, entry: { sessionId: sourceId } }] as never);
  const ref = createRef<ChipComposerHandle>();
  render(wrap(client, <ChipComposer ref={ref} secrets={false} sessionReferences nativeMentionsAvailable workspaceId={sourceWorkspace} />));
  const editor = screen.getByRole("textbox");
  const frame = (text: string) => serializeSessionReference({ sessionId: sourceId, messages: [{ role: "user", text }] });
  const text = `${frame("first")} vs ${frame("second")}`;
  paste(editor, text);
  expect(ref.current!.getSnapshot().text).toBe(text);
  const first = `session://${sourceId}?turns=1`, second = `session://${sourceId}?turns=2`;
  paste(editor, first); paste(editor, second);
  await finishPaste(ref);
  expect(ref.current!.getSnapshot().text).toContain(first);
  expect(ref.current!.getSnapshot().text).toContain(second);

  act(() => ref.current!.clear());
  const issue = { kind: "issue" as const, number: 1, key: "repo/issue/1", title: "Example", url: "https://example.test/1", updatedAt: "now" };
  const clipboard = (body: string) => {
    const serialized = serializeGithubReference({ ...issue, text: body });
    fireEvent.paste(editor, { clipboardData: { files: [], getData: (type: string) => type === RICH_TEXT_CLIPBOARD_TYPE
      ? JSON.stringify({ version: 1, richText: [serialized, { type: "mention", url: first, category: "chat", label: "Previous chat" }] })
      : type === "text/plain" ? serialized : "" } });
  };
  clipboard("old discussion"); clipboard("new discussion");
  await finishPaste(ref);
  expect(editor.querySelectorAll(".cm-chip-github")).toHaveLength(1);
  expect(ref.current!.getSnapshot().text).not.toContain("old discussion");
  expect(ref.current!.getSnapshot().text).toContain("new discussion");
});

it("keeps a native session mention atom when pasting into a composer without session lookup", () => {
  const ref = createRef<ChipComposerHandle>();
  render(<I18nProvider forcedLanguage="en"><PreviewModeProvider switchEnabled={false}>
    <ChipComposer ref={ref} secrets={false} nativeMentionsAvailable />
  </PreviewModeProvider></I18nProvider>);
  const editor = screen.getByRole("textbox");
  const url = `session://${sourceId}?turns=-2`;
  fireEvent.paste(editor, { clipboardData: { files: [], getData: (type: string) => type === RICH_TEXT_CLIPBOARD_TYPE
    ? JSON.stringify({ version: 1, richText: [{ type: "mention", url, category: "chat", label: "Previous chat" }] })
    : type === "text/plain" ? url : "" } });
  const snapshot = ref.current!.getSnapshot();
  expect(snapshot.text).toBe(url);
  expect(snapshot.richText).toEqual([{ type: "mention", category: "chat", url, label: "Previous chat" }]);
});

it("pastes a local Chat ID as a native Agent link only when there is no competing project copy", async () => {
  setClipboard();
  const client = localClient();
  const original = client.query.bind(client);
  const query = vi.spyOn(client, "query");
  const ref = createRef<ChipComposerHandle>();
  const chat = { workspaceId: CHAT_WORKSPACE_ID, workspaceName: "Chat", entry: { sessionId: sourceId, title: "Workshop ideas" } };
  const active = { workspaceId: localWorkspace, workspaceName: "Agent project", entry: { sessionId: sourceId, title: "A copied ID" } };
  let collision = false;
  query.mockImplementation(async (name, input) => name === "history.locate"
    ? (collision ? [chat, active] : [chat]) as never : original(name, input));
  render(wrap(client, <>
    <CopySessionMenuItem identity={{ sessionId: sourceId, source: { targetId: null, workspaceId: CHAT_WORKSPACE_ID, title: chat.entry.title } }} onClose={() => undefined} />
    <ChipComposer workspaceId={localWorkspace} ref={ref} secrets={false} sessionReferences nativeMentionsAvailable />
  </>));
  fireEvent.click(screen.getByRole("menuitem", { name: "Copy session ID" }));
  await screen.findByText("Session ID copied");
  paste(screen.getByRole("textbox"), sourceId);
  await finishPaste(ref);
  expect(query).toHaveBeenCalledWith("history.locate", { sessionId: sourceId });
  expect(ref.current!.getSnapshot().richText).toContainEqual({
    type: "mention", category: "chat", url: "session://" + sourceId, label: chat.entry.title,
  });

  collision = true;
  act(() => ref.current!.clear());
  paste(screen.getByRole("textbox"), sourceId);
  await finishPaste(ref);
  const duplicate = ref.current!.getSnapshot();
  expect(duplicate.text).toContain("<session-reference ");
  expect(duplicate.richText?.some(part => typeof part !== "string")).toBe(false);
});

it("attaches excerpts for Chat consumers and preserves the chosen reference across language changes", async () => {
  window.history.replaceState(null, "", "/?preview=1&marks=off");
  const client = localClient();
  const ref = createRef<ChipComposerHandle>();
  const source = previewSessionMentions("invitation", false, "agent")[0]!.sessionReference!;
  const view = (language: "zh" | "en") => wrap(client,
    <ChipComposer workspaceId={CHAT_WORKSPACE_ID} sessionKind="chat" ref={ref} secrets={false} sessionReferences nativeMentionsAvailable />,
    language);
  const mounted = render(view("zh"));
  paste(screen.getByRole("textbox"), source.nativeUrl!);
  await finishPaste(ref);
  const sent = ref.current!.getSnapshot();
  const message = nextSessionReference(sent.text, 0)?.reference;
  expect(message?.messages.map(row => row.role)).toEqual(["user", "assistant"]);
  expect(message?.messages[1]?.text).toContain("周六下午");
  expect(sent.richText?.some(part => typeof part !== "string")).toBe(false);
  mounted.rerender(view("en"));
  expect(screen.getAllByText("An invitation to the book club").length).toBeGreaterThan(0);
  expect(nextSessionReference(ref.current!.getSnapshot().text, 0)?.reference).toEqual(message);
  mounted.rerender(view("zh"));
  expect(screen.getAllByText("给读书会写一封邀请信").length).toBeGreaterThan(0);
  expect(nextSessionReference(ref.current!.getSnapshot().text, 0)?.reference).toEqual(message);
});

it("turns an already-inserted native link into an excerpt when the draft switches to Chat", async () => {
  window.history.replaceState(null, "", "/?preview=1&marks=off");
  const client = localClient();
  const ref = createRef<ChipComposerHandle>();
  const view = (chat: boolean) => wrap(client,
    <ChipComposer workspaceId={chat ? CHAT_WORKSPACE_ID : "p1"} ownerKey="same-draft" sessionKind={chat ? "chat" : "agent"}
      ref={ref} secrets={false} sessionReferences nativeMentionsAvailable />);
  const mounted = render(view(false));
  const editor = screen.getByRole("textbox");
  const url = "session://" + previewSessionId("t1");
  paste(editor, url);
  await finishPaste(ref);
  expect(ref.current!.getSnapshot().richText).toContainEqual(expect.objectContaining({ type: "mention", url }));

  mounted.rerender(view(true));
  await finishPaste(ref);
  expect(screen.getByRole("textbox")).toBe(editor);
  const current = ref.current!.getSnapshot();
  expect(current.richText?.some(part => typeof part !== "string")).toBe(false);
  expect(nextSessionReference(current.text, 0)?.reference.messages.length).toBeGreaterThan(0);
});

it("looks up saved native links without source metadata before a Chat draft sends", async () => {
  window.history.replaceState(null, "", "/?preview=1&marks=off");
  const ref = createRef<ChipComposerHandle>();
  const id = previewSessionId("chat-ideas");
  const chip = sessionReferenceChip({ sessionId: id, nativeUrl: "session://" + id, messages: [] }, false, { native: true });
  const draft = snapshotFromDoc({ nodes: [{ type: "chip", chip }] });
  render(wrap(localClient(), <ChipComposer workspaceId={CHAT_WORKSPACE_ID} ownerKey="restored-draft" ownerDraft={draft}
    sessionKind="chat" ref={ref} secrets={false} sessionReferences nativeMentionsAvailable />));
  await finishPaste(ref);
  const current = ref.current!.getSnapshot();
  expect(current.richText?.some(part => typeof part !== "string")).toBe(false);
  expect(nextSessionReference(current.text, 0)?.reference.messages.map(message => message.role)).toEqual(["user", "assistant"]);
});
