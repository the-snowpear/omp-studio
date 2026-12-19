import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { StudioClientImpl } from "@omp-studio/client";
import { contractFixtures } from "@omp-studio/testkit";
import type { ClientCommandRequest, ClientEvent, ClientTransport, CommandName, ConversationRuntimeEvent, OperatorInvokeOutcome } from "@omp-studio/client-contract";
import type { ConversationOpenResult, OperatorCommandManifest, SelectiveCommitDraft } from "@omp-studio/studio-protocol";
import { App } from "./App";
import { __resetAppSettingsForTests } from "./settings/appSettings";
import { STARTUP_NOTICE_ID, STARTUP_NOTICE_STORAGE_KEY } from "./settings/startupNotice";
import { PREVIEW_MODE_STORAGE_KEY } from "./preview/mode";
import { setSlashUiIntent, takeSlashUiIntent } from "./workbench/slashUiIntent";

const clients: StudioClientImpl[] = [];
const rangeRects = Object.getOwnPropertyDescriptor(Range.prototype, "getClientRects");
const rangeBounds = Object.getOwnPropertyDescriptor(Range.prototype, "getBoundingClientRect");
afterEach(async () => {
  cleanup();
  window.dispatchEvent(new Event("pagehide"));
  for (const client of clients.splice(0)) await client.close();
  localStorage.clear();
  sessionStorage.clear();
  window.history.replaceState(null, "", "/");
  __resetAppSettingsForTests(null);
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  if (rangeRects) Object.defineProperty(Range.prototype, "getClientRects", rangeRects); else Reflect.deleteProperty(Range.prototype, "getClientRects");
  if (rangeBounds) Object.defineProperty(Range.prototype, "getBoundingClientRect", rangeBounds); else Reflect.deleteProperty(Range.prototype, "getBoundingClientRect");
});

type CommandRequest = ClientCommandRequest<CommandName>;
type EntryPoint = "Composer" | "CapabilitiesPage";
const NOTES = "Keep the selected change; do not include unrelated edits.";

function createHarness(literalPrompt = false) {
  const fixture = structuredClone(contractFixtures.bootstrap);
  const snapshot = fixture.snapshot!;
  const workspaceId = fixture.residents!.residents[0]!.workspaceId;
  const manifestFixture = contractFixtures.queryResponses["commands.getManifest"];
  if (!manifestFixture.ok) throw new Error("Missing manifest fixture");
  const commandManifest: OperatorCommandManifest = {
    ...manifestFixture.result,
    commands: ["pin", "compact", "commit", "local"].map(name => ({
      ...manifestFixture.result.commands[0]!, id: `builtin.${name}`, name,
      description: `Native ${name}`, aliases: [],
    })),
  };
  const capabilities = {
    ...fixture.capabilityManifest,
    capabilities: [
      ...fixture.capabilityManifest.capabilities,
      ...(literalPrompt ? [{ id: "turn.submit", grade: "stable" as const, version: 2, evidence: "literal-turn" }] : []),
      ...["operator.invoke", "core.abort", "commit.draft.prepare", "commit.draft.read", "commit.draft.select", "commit.draft.preview", "commit.draft.execute", "resource.local.list", "resource.local.open"].map(id => ({ id, grade: "stable" as const, version: 1, evidence: "slash-regression" })),
    ],
  };
  const draft: SelectiveCommitDraft = {
    sessionId: snapshot.sessionId!, runtimeEpoch: snapshot.runtimeEpoch, expiresAt: Date.now() + 300_000,
    view: {
      id: "native-slash-draft", revision: 7, head: "1111111", branch: "slash-tests", caller: "main", scope: ["main"], agents: [], state: "open", staged: [], skipped: [],
      paths: [{
        path: "selected.ts", kind: "text", change: "modified", beforeMode: "100644", afterMode: "100644", workBytes: 20, staged: false, selected: "all", ownership: ["own"],
        hunks: [{ id: "h1", headStart: 1, headCount: 1, workStart: 1, workCount: 1, units: [{ id: "u1", actor: "main", opIds: [1], ownership: ["own"], selected: "all", added: 1, removed: 1, likely: false, reasons: [] }] }],
      }],
    },
  };
  const calls: CommandRequest[] = [];
  const listeners = new Set<(event: ClientEvent) => void>();
  let cursor = 0;
  let pinned = false;
  let conversation: ConversationOpenResult | undefined;
  const emitReceipt = (request: CommandRequest, result: unknown, failure?: string) => {
    const receipt = {
      requestId: request.requestId, commandName: request.commandName, observedAt: new Date().toISOString(),
      ...(failure ? { status: "failed", error: { code: "INTERNAL_ERROR", message: failure } } : { status: "completed", result }),
    };
    const event = { kind: "command.receipt", authorityEpoch: fixture.authority.authorityEpoch, cursor: String(++cursor), occurredAt: new Date().toISOString(), receipt } as ClientEvent;
    for (const listener of listeners) listener(event);
  };
  const query = vi.fn(async (request: { queryName: string; input: unknown }) => {
    const name = request.queryName;
    let result: unknown;
    if (name === "commands.getManifest") result = commandManifest;
    else if (name === "conversation.outbox.get") result = [];
    else if (name === "capabilities.get") result = capabilities;
    else if (name === "conversation.open" && conversation) result = conversation;
    else if (name === "projects.list") result = { activeWorkspaceId: workspaceId, workspaces: [{ workspaceId, name: "Slash workspace", lastOpenedAt: "2026-12-01T00:00:00.000Z", active: true }] };
    else if (name === "history.list") {
      const history = contractFixtures.queryResponses["history.list"];
      if (!history.ok) throw new Error("Missing history fixture");
      result = { ...history.result, entries: history.result.entries.map(entry => ({ ...entry, pinned })) };
    } else if (name === "commit.draft.read") result = { draft };
    else if (name === "commit.draft.preview") result = { draftId: draft.view.id, revision: draft.view.revision, previewId: "frozen-slash-draft", head: draft.view.head, tree: "native-tree", bytes: 20, paths: ["selected.ts"], expiresAt: draft.expiresAt };
    else return structuredClone((contractFixtures.queryResponses as Record<string, unknown>)[name]) as never;
    return { ok: true, queryName: name, result } as never;
  });
  const transport: ClientTransport = {
    bootstrap: async () => ({ ...fixture, ...(literalPrompt && { literalPrompt: true as const, conversationSubmit: true as const }),
      capabilityManifest: capabilities, cursor: "0" as never, selected: { ...fixture.selected, workspaceId }, residents: { ...fixture.residents!, residents: [] } }),
    query,
    command: async request => {
      calls.push(request);
      if (request.commandName !== "operator.invoke") {
        const input = request.input as Record<string, unknown>;
        const result = request.commandName === "conversation.submit"
          ? { id: input.id, workspaceId, sessionId: snapshot.sessionId, phase: "submitted" }
          : request.commandName === "resource.local.list"
          ? { result: { files: [{ name: "first.md", uri: "local://first.md", bytes: 20, modifiedAt: 1 }, { name: "notes.md", uri: "local://notes.md", bytes: 20, modifiedAt: 1 }], truncated: false } }
          : request.commandName === "resource.local.open"
            ? { result: { uri: input.uri, version: "1".repeat(64), text: `Native file: ${input.uri}` } }
            : {};
        emitReceipt(request, result);
      }
      return { commandName: request.commandName, requestId: request.requestId, status: "accepted", acceptedAt: new Date().toISOString() };
    },
    subscribe: (_scope, listener) => { listeners.add(listener); return () => listeners.delete(listener); },
    close: async () => { listeners.clear(); },
  };
  const client = new StudioClientImpl(transport);
  clients.push(client);
  const invokes = (name: string) => calls.filter(request => request.commandName === "operator.invoke" && (request.input as { commandId?: string }).commandId === `builtin.${name}`);
  return {
    client, calls, query, invokes, sessionId: snapshot.sessionId,
    setConversation(value: ConversationOpenResult) { conversation = value; },
    finish(name: string, output: string[] = [], failure?: string) {
      const request = invokes(name).at(-1);
      if (!request) throw new Error(`No /${name} invocation to finish`);
      if (name === "pin" && !failure) pinned = true;
      const outcome: OperatorInvokeOutcome = {
        snapshot, output,
        result: name === "commit" ? { requiresConfirmation: true, selectiveCommit: { draftId: draft.view.id, revision: draft.view.revision, runtimeEpoch: snapshot.runtimeEpoch, expiresAt: draft.expiresAt }, instructions: NOTES } : {},
      };
      emitReceipt(request, outcome, failure);
    },
  };
}

async function mountApp(harness: ReturnType<typeof createHarness>) {
  localStorage.setItem(STARTUP_NOTICE_STORAGE_KEY, STARTUP_NOTICE_ID);
  localStorage.setItem(PREVIEW_MODE_STORAGE_KEY, "0");
  __resetAppSettingsForTests(JSON.stringify({ language: "en", startupPage: "workbench", restoreLastSession: false, rememberLayout: false }));
  vi.stubGlobal("matchMedia", () => ({ matches: true, addEventListener() {}, removeEventListener() {} }));
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  HTMLElement.prototype.scrollIntoView = vi.fn();
  HTMLElement.prototype.scrollTo = vi.fn();
  // jsdom has no layout. Give the shell its desktop width and native Dock
  // slots measurable boxes so lazy panel bodies mount as they do on screen.
  vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockImplementation(function (this: HTMLElement) { return this.matches(".app-body") ? 1440 : 640; });
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) { return new DOMRect(0, 0, this.matches(".app-body") ? 1440 : 640, 760); });
  vi.spyOn(HTMLElement.prototype, "getClientRects").mockReturnValue([new DOMRect(0, 0, 640, 760)] as unknown as DOMRectList);
  Object.defineProperty(Range.prototype, "getClientRects", { configurable: true, value: () => [] });
  Object.defineProperty(Range.prototype, "getBoundingClientRect", { configurable: true, value: () => new DOMRect() });
  render(<App client={harness.client} />);
  await waitFor(() => expect(document.querySelector("#composerInput")).not.toBeNull());
  const expandSidebar = screen.queryByRole("button", { name: "Expand Sidebar" });
  if (expandSidebar) fireEvent.click(expandSidebar);
  await waitFor(() => expect(harness.query.mock.calls.some(([request]) => request.queryName === "commands.getManifest")).toBe(true));
}

async function openWorkbench() {
  fireEvent.click(within(screen.getByRole("navigation", { name: "Primary" })).getByRole("button", { name: "Chat" }));
  await waitFor(() => expect(document.querySelector("#workbench")?.closest(".adaptive-workbench")?.hasAttribute("hidden")).toBe(false));
}

async function executeFrom(entryPoint: EntryPoint, name: string, args = "") {
  if (entryPoint === "Composer") {
    const editor = document.querySelector<HTMLElement>("#composerInput")!;
    editor.focus();
    editor.textContent = `/${name}${args ? ` ${args}` : ""}`;
    fireEvent.input(editor);
    await act(async () => { fireEvent.keyDown(editor, { key: "Enter" }); });
  } else {
    fireEvent.click(within(screen.getByRole("navigation", { name: "Primary" })).getByRole("button", { name: "Capabilities" }));
    fireEvent.click(await screen.findByRole("tab", { name: /Slash Commands/ }, { timeout: 5_000 }));
    const row = await waitFor(() => {
      const row = document.querySelector<HTMLElement>(`[data-name="/${name}"]`);
      expect(row).not.toBeNull();
      return row!;
    });
    fireEvent.click(within(row).getByRole("button", { name: "Run" }));
  }
}

for (const entryPoint of ["Composer", "CapabilitiesPage"] as const) {
  describe(`${entryPoint} shared slash execution`, () => {
    it("refreshes the real sidebar pin only after the native /pin receipt completes", async () => {
      const harness = createHarness();
      await mountApp(harness);
      await waitFor(() => expect(document.querySelector(".thread .t-scroll")?.textContent).toBe("Fixture session"));
      await executeFrom(entryPoint, "pin");
      await waitFor(() => expect(harness.invokes("pin")).toHaveLength(1));
      expect(document.querySelector(".thread .t-pin")).toBeNull();
      await act(async () => { harness.finish("pin", ["Pinned current session"]); });
      if (entryPoint === "CapabilitiesPage") await openWorkbench();
      await waitFor(() => expect(document.querySelector('.thread-row .t-pin[aria-label="Pinned"]')).not.toBeNull());
      expect(harness.calls.some(request => request.commandName === "session.history.pin" || request.commandName === "core.prompt")).toBe(false);
    });

    it("shows /compact pending state, then completion, without sending a prompt", async () => {
      const harness = createHarness();
      await mountApp(harness);
      await executeFrom(entryPoint, "compact", entryPoint === "Composer" ? "soft preserve decisions" : "");
      await waitFor(() => expect(harness.invokes("compact")).toHaveLength(1));
      expect(harness.invokes("compact")[0]!.input).toEqual({ commandId: "builtin.compact", ...(entryPoint === "Composer" ? { arguments: "soft preserve decisions" } : {}) });
      if (entryPoint === "CapabilitiesPage") await openWorkbench();
      await waitFor(() => expect(document.querySelector('.tb-compact.is-pending[aria-label="Cancel"]')).not.toBeNull());
      await act(async () => { harness.finish("compact", ["Native compaction completed"]); });
      await screen.findByText("Context compacted");
      await waitFor(() => expect(document.querySelector(".tb-compact.is-pending")).toBeNull());
      expect(harness.calls.some(request => request.commandName === "core.prompt")).toBe(false);
    });

    it("shows a native compaction failure instead of reporting success", async () => {
      const harness = createHarness();
      await mountApp(harness);
      await executeFrom(entryPoint, "compact");
      await waitFor(() => expect(harness.invokes("compact")).toHaveLength(1));
      await act(async () => { harness.finish("compact", ["Compaction failed: session too small"]); });
      await screen.findByText("No older messages to compact (roughly the latest 20k tokens are kept verbatim)");
      expect(screen.queryByText("Context compacted")).toBeNull();
      expect(document.querySelector(".tb-compact.is-pending")).toBeNull();
    });

    it.each(["completed", "failed"] as const)("keeps cancellation authoritative when /compact later receives a %s receipt", async terminal => {
      const harness = createHarness();
      await mountApp(harness);
      await executeFrom(entryPoint, "compact");
      await waitFor(() => expect(harness.invokes("compact")).toHaveLength(1));
      if (entryPoint === "CapabilitiesPage") await openWorkbench();
      const cancel = await waitFor(() => {
        const button = document.querySelector<HTMLButtonElement>(".tb-compact.is-pending");
        expect(button).not.toBeNull();
        return button!;
      });
      fireEvent.click(cancel);
      await waitFor(() => expect(harness.calls.filter(request => request.commandName === "core.abort")).toHaveLength(1));
      await act(async () => { harness.finish("compact", ["Native compaction completed"], terminal === "failed" ? "Native abort interrupted compaction" : undefined); });
      await screen.findByText("Compaction cancelled");
      await waitFor(() => expect(document.querySelector(".tb-compact.is-pending")).toBeNull());
      expect(screen.queryByText("Context compacted")).toBeNull();
      expect(screen.queryByText("Native abort interrupted compaction")).toBeNull();
    });

  });
}

it.each([true, false])("returns to idle after topbar compact reloads a finished conversation (turn end present: %s)", async terminalPresent => {
  const harness = createHarness();
  await mountApp(harness);
  await waitFor(() => expect(document.querySelector(".activity-line")).toBeNull());
  fireEvent.click(document.querySelector<HTMLButtonElement>(".tb-compact")!);
  await waitFor(() => expect(harness.invokes("compact")).toHaveLength(1));
  const response = contractFixtures.queryResponses["conversation.open"];
  if (!response.ok) throw new Error("Missing conversation fixture");
  const opened = response.result;
  const message = opened.page.items.find(item => item.kind === "message" && item.role === "assistant");
  if (message?.kind !== "message") throw new Error("Missing assistant fixture");
  const compaction = { kind: "compaction" as const, itemId: "topbar-compaction", parentId: message.itemId, createdAt: "2026-12-03T00:00:00.000Z", summary: "Finished conversation summary" };
  const sessionId = harness.sessionId!;
  const updates: ConversationRuntimeEvent[] = [
    { kind: "conversation.message.completed", sessionId, turnId: "old-turn", messageId: message.itemId, item: message },
    ...(terminalPresent ? [{ kind: "conversation.turn.completed" as const, sessionId, turnId: "old-turn" }] : []),
    { kind: "conversation.compaction.started", sessionId, action: "compact" },
    { kind: "conversation.compaction.completed", sessionId, aborted: false, item: compaction },
  ];
  harness.setConversation({
    ...opened,
    page: { ...opened.page, items: [...opened.page.items, compaction] },
    live: { status: "complete", watermark: updates.length, events: updates.map((update, index) => ({ streamSeq: index + 1, eventSeq: index + 1, stateVersion: 1, occurredAt: compaction.createdAt, update })) },
  });
  const readsBefore = harness.query.mock.calls.filter(([request]) => request.queryName === "conversation.open").length;
  await act(async () => { harness.finish("compact", ["Compaction complete"]); });
  await screen.findByText("Context compacted");
  await waitFor(() => expect(harness.query.mock.calls.filter(([request]) => request.queryName === "conversation.open").length).toBeGreaterThan(readsBefore));
  await waitFor(() => expect(document.querySelector(".tb-compact.is-pending")).toBeNull());
  await waitFor(() => expect(document.querySelector(".activity-line")).toBeNull());
  expect(harness.calls.some(request => request.commandName === "core.prompt" || request.commandName === "core.abort")).toBe(false);
});

it.each(["Composer", "CapabilitiesPage"] as const)("opens the handed-off /commit selective draft from %s without preparing or committing again", async entryPoint => {
  const harness = createHarness();
  await mountApp(harness);
  await executeFrom(entryPoint, "commit", entryPoint === "Composer" ? NOTES : "");
  await waitFor(() => expect(harness.invokes("commit")).toHaveLength(1));
  await act(async () => { harness.finish("commit", ["Native draft prepared"]); });
  await waitFor(() => expect(harness.query).toHaveBeenCalledWith({ queryName: "commit.draft.read", input: { sessionId: harness.sessionId, draftId: "native-slash-draft", revision: 7 } }));
  fireEvent.click(await screen.findByRole("button", { name: "Freeze preview" }));
  await screen.findByText(NOTES);
  expect(screen.getByText("Notes passed to /commit")).toBeTruthy();
  expect(harness.query.mock.calls.some(([request]) => request.queryName === "commit.draft.prepare")).toBe(false);
  expect(harness.calls.some(request => request.commandName === "commit.draft.execute" || request.commandName === "core.prompt")).toBe(false);
  expect(harness.invokes("commit")).toHaveLength(1);
});

it("sends an explicitly quoted command once through the outbox without invoking it", async () => {
  const harness = createHarness(true);
  await mountApp(harness);
  const editor = document.querySelector<HTMLElement>("#composerInput")!;
  const text = "/compact decisions\nand examples";
  editor.textContent = text;
  fireEvent.input(editor);
  fireEvent.click(screen.getByRole("button", { name: "Send as text" }));
  await waitFor(() => expect(harness.calls.filter(call => call.commandName === "conversation.submit")).toHaveLength(1));
  expect(harness.calls.find(call => call.commandName === "conversation.submit")?.input)
    .toMatchObject({ literal: true, prompt: { text } });
  expect(harness.invokes("compact")).toHaveLength(0);
});

it("keeps mistyped commands in the editor and requires explicit literal support before sending", async () => {
  const harness = createHarness();
  await mountApp(harness);
  await executeFrom("Composer", "comapct", "my notes");
  expect(await screen.findByText("Unknown command /comapct")).toBeTruthy();
  const editor = document.querySelector<HTMLElement>("#composerInput")!;
  const text = editor.textContent;
  fireEvent.click(screen.getByRole("button", { name: "Send as text" }));
  await screen.findByText(/Upgrade the Host/);
  expect(editor.textContent).toBe(text);
  expect(harness.calls.some(call => ["operator.invoke", "core.prompt", "conversation.submit"].includes(call.commandName))).toBe(false);
  editor.textContent = "Updated";
  fireEvent.input(editor);
  expect(screen.queryByText("Unknown command /comapct")).toBeNull();
});

it("opens /local notes.md in the native file window rather than invoking a Runtime slash or selecting the first file", async () => {
  const harness = createHarness();
  await mountApp(harness);
  await executeFrom("Composer", "local", "notes.md");
  await act(async () => { await vi.dynamicImportSettled(); });
  const editor = await screen.findByRole("textbox", { name: "Local file content" });
  await waitFor(() => expect(editor.textContent).toContain("Native file: local://notes.md"));
  const opened = harness.calls.filter(request => request.commandName === "resource.local.open");
  expect(opened.map(request => (request.input as { uri: string }).uri)).toEqual(["local://notes.md"]);
  expect(harness.calls.some(request => request.commandName === "operator.invoke" || request.commandName === "core.prompt")).toBe(false);
});

it("does not restore /compact into the composer when a cancelled compaction fails while the user is typing", async () => {
  const harness = createHarness();
  await mountApp(harness);
  await executeFrom("Composer", "compact");
  await waitFor(() => expect(harness.invokes("compact")).toHaveLength(1));
  const editor = document.querySelector<HTMLElement>("#composerInput")!;
  editor.textContent = "Next user prompt";
  fireEvent.input(editor);
  const cancel = await waitFor(() => {
    const button = document.querySelector<HTMLButtonElement>(".tb-compact.is-pending");
    expect(button).not.toBeNull();
    return button!;
  });
  fireEvent.click(cancel);
  await waitFor(() => expect(harness.calls.filter(request => request.commandName === "core.abort")).toHaveLength(1));
  await act(async () => { harness.finish("compact", [], "Native abort interrupted compaction"); });
  await screen.findByText("Compaction cancelled");
  expect(editor.textContent).toBe("Next user prompt");
});

it("routes slash UI intents through the explicit target window rather than only the main window", () => {
  const storage = new Map<string, string>();
  const events: CustomEvent[] = [];
  const popupWindow = {
    sessionStorage: {
      getItem: (key: string) => storage.get(key) ?? null,
      setItem: (key: string, value: string) => { storage.set(key, value); },
      removeItem: (key: string) => { storage.delete(key); },
    },
    dispatchEvent: (event: Event) => { events.push(event as CustomEvent); return true; },
  } as unknown as Window;
  const mainEvents: Event[] = [];
  const onMain = (event: Event) => mainEvents.push(event);
  window.addEventListener("omp-studio-slash-ui", onMain);
  try {
    setSlashUiIntent({ ui: "local-files", name: "notes.md" }, popupWindow);
    expect(mainEvents).toHaveLength(0);
    expect(events).toHaveLength(1);
    expect(events[0]?.detail).toEqual({ ui: "local-files", name: "notes.md" });
    expect(takeSlashUiIntent(popupWindow)).toEqual({ ui: "local-files", name: "notes.md" });
    expect(takeSlashUiIntent(popupWindow)).toBeUndefined();
  } finally {
    window.removeEventListener("omp-studio-slash-ui", onMain);
  }
});
