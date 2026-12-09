import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useSubagentComposer } from "./useSubagentComposer";
import { createSubagentViewBook, createSubagentViewState, subagentViewKey } from "./subagentViewState";
import { snapshotFromText } from "../composer/serialize";
import type { ChipComposerHandle } from "../composer/ChipComposer";
import { I18nProvider } from "../i18n";
import type { ReactNode } from "react";

afterEach(cleanup);
const agent = { agentId: "deps", kind: "task", status: "running", generation: 1 };

describe("child composer ownership", () => {
  it("keeps draft and queued messages when hidden/disabled and flushes only after returning", async () => {
    const viewState = createSubagentViewState();
    const { result, rerender } = renderHook(({ enabled, running }) => useSubagentComposer({ enabled, running, agent, sessionId: "child", client: null, preview: true, viewState }),
      { initialProps: { enabled: true, running: true } });
    act(() => result.current.setDraft(snapshotFromText("queued for deps")));
    act(() => result.current.enqueueDraft());
    act(() => result.current.setDraft(snapshotFromText("unfinished draft")));
    rerender({ enabled: false, running: false });
    expect(viewState.draft.text).toBe("unfinished draft");
    expect(viewState.queued).toHaveLength(1);
    rerender({ enabled: true, running: false });
    await waitFor(() => expect(viewState.queued).toHaveLength(0));
    expect(viewState.draft.text).toBe("unfinished draft");
  });

  it("waits for session lookup before sending an edited queued message", async () => {
    const viewState = createSubagentViewState();
    const { result } = renderHook(() => useSubagentComposer({ enabled: true, running: true, agent, sessionId: "child", client: null, preview: true, viewState }));
    act(() => result.current.setDraft(snapshotFromText("original queued text")));
    act(() => result.current.enqueueDraft());
    const entry = viewState.queued[0]!;
    let current = snapshotFromText(entry.text);
    const pending = Promise.withResolvers<boolean>();
    const editor = {
      getSnapshot: () => current,
      setSnapshot: (snapshot: typeof current) => { current = snapshot; },
      waitForAttachments: () => pending.promise,
      focus: vi.fn(), clear: vi.fn(),
    } as unknown as ChipComposerHandle;
    act(() => { result.current.composerRef.current = editor; result.current.editQueued(entry); });
    current = snapshotFromText("session://019344b4-5c01-7450-a3c4-fc7a91c3d6fb");
    let send!: Promise<void>;
    act(() => { send = result.current.sendQueuedNow(entry); });
    expect(viewState.queued[0]?.text).toBe("original queued text");
    expect(viewState.queueEdit).toBeDefined();
    await act(async () => { pending.resolve(true); await send; });
    expect(viewState.queued).toEqual([]);
    expect(viewState.queueEdit).toBeUndefined();
  });

  it("does not send a queued message if its edit is cancelled during lookup", async () => {
    const viewState = createSubagentViewState();
    const { result } = renderHook(() => useSubagentComposer({ enabled: true, running: true, agent, sessionId: "child", client: null, preview: true, viewState }));
    act(() => result.current.setDraft(snapshotFromText("keep queued")));
    act(() => result.current.enqueueDraft());
    const entry = viewState.queued[0]!;
    const pending = Promise.withResolvers<boolean>();
    const editor = {
      getSnapshot: () => snapshotFromText("edited while locating"),
      setSnapshot: vi.fn(), waitForAttachments: () => pending.promise,
      focus: vi.fn(), clear: vi.fn(),
    } as unknown as ChipComposerHandle;
    act(() => { result.current.composerRef.current = editor; result.current.editQueued(entry); });
    let send!: Promise<void>;
    act(() => { send = result.current.sendQueuedNow(entry); });
    act(() => result.current.cancelEdit());
    await act(async () => { pending.resolve(true); await send; });
    expect(viewState.queueEdit).toBeUndefined();
    expect(viewState.queued.map(item => item.text)).toEqual(["keep queued"]);
  });

  it("does not commit or enqueue a cancelled edit when enqueueDraft waits for lookup", async () => {
    const viewState = createSubagentViewState();
    const { result } = renderHook(() => useSubagentComposer({ enabled: true, running: true, agent, sessionId: "child", client: null, preview: true, viewState }));
    act(() => result.current.setDraft(snapshotFromText("original item")));
    act(() => result.current.enqueueDraft());
    const entry = viewState.queued[0]!;
    const pending = Promise.withResolvers<boolean>();
    const editor = {
      getSnapshot: () => snapshotFromText("edited draft"),
      setSnapshot: vi.fn(), waitForAttachments: () => pending.promise,
      focus: vi.fn(), clear: vi.fn(),
    } as unknown as ChipComposerHandle;
    act(() => { result.current.composerRef.current = editor; result.current.editQueued(entry); });
    act(() => result.current.enqueueDraft());
    act(() => result.current.cancelEdit());
    await act(async () => { pending.resolve(true); await Promise.resolve(); });
    expect(viewState.queueEdit).toBeUndefined();
    expect(viewState.queued.map(item => item.text)).toEqual(["original item"]);
  });

  it("never automatically sends a previous generation's queue to a revived agent", async () => {
    const viewState = createSubagentViewState();
    const { result, rerender } = renderHook(({ generation, running }) => useSubagentComposer({ enabled: true, running, agent: { ...agent, generation }, sessionId: "child", client: null, preview: true, viewState }),
      { initialProps: { generation: 1, running: true } });
    act(() => result.current.setDraft(snapshotFromText("old run")));
    act(() => result.current.enqueueDraft());
    rerender({ generation: 2, running: false });
    await act(async () => {});
    expect(result.current.staleQueue).toBe(true);
    expect(viewState.queued).toHaveLength(1);
    await act(async () => { await result.current.sendQueuedNow(viewState.queued[0]!); });
    await waitFor(() => expect(viewState.queued).toHaveLength(0));
  });

  it("separates drafts by execution target, parent and agent across editor remounts", () => {
    const book = createSubagentViewBook();
    const deps = book.get(subagentViewKey("local:parent-a", "deps"));
    const first = renderHook(() => useSubagentComposer({ enabled: true, running: false, agent, sessionId: "child-a", client: null, preview: true, viewState: deps }));
    act(() => first.result.current.setDraft(snapshotFromText("only parent-a deps")));
    first.unmount();
    expect(book.get(subagentViewKey("remote:parent-a", "deps")).draft.text).toBe("");
    expect(book.get(subagentViewKey("local:parent-b", "deps")).draft.text).toBe("");
    expect(book.get(subagentViewKey("local:parent-a", "preview")).draft.text).toBe("");
    const again = renderHook(() => useSubagentComposer({ enabled: true, running: false, agent, sessionId: "child-a", client: null, preview: true, viewState: book.get(subagentViewKey("local:parent-a", "deps")) }));
    expect(again.result.current.draft.text).toBe("only parent-a deps");
  });

  it("does not send or enqueue while permission or hydration is unavailable", () => {
    const command = vi.fn();
    const { result } = renderHook(() => useSubagentComposer({ enabled: false, running: true, agent, sessionId: undefined, client: { command, subscribe: vi.fn() } as never }));
    act(() => result.current.setDraft(snapshotFromText("keep this")));
    act(() => { result.current.enqueueDraft(); result.current.submitPrompt(); });
    expect(command).not.toHaveBeenCalled();
    expect(result.current.queued).toEqual([]);
    expect(result.current.draft.text).toBe("keep this");
  });

  it("runs a whitelisted command on the child generation, even while it is busy", async () => {
    const command = vi.fn(async () => ({ requestId: "invoke-1" }));
    const client = { command, subscribe: vi.fn(), getState: () => ({ commands: { "invoke-1": { status: "completed", result: { result: { ok: true, command: "session", output: "Child session", snapshot: agent } } } } }) };
    const { result } = renderHook(() => useSubagentComposer({ enabled: true, running: true, agent, sessionId: "child", client: client as never }));
    act(() => result.current.setDraft(snapshotFromText("/session info")));
    expect(result.current.promptEnabled).toBe(true);
    expect(result.current.queueEnabled).toBe(false);
    act(() => result.current.submitPrompt());
    await waitFor(() => expect(result.current.draft.text).toBe(""));
    expect(command.mock.calls).toEqual([["agent.command.invoke", { agentId: "deps", expectedGeneration: 1, command: "session", args: "info" }]]);
    expect(result.current.queued).toEqual([]);
  });

  it("resolves advertised aliases to the child command and retains a Runtime-rejected draft", async () => {
    const command = vi.fn(async () => ({ requestId: "invoke-1" }));
    const client = { command, subscribe: vi.fn(), getState: () => ({ commands: { "invoke-1": { status: "completed", result: { result: { ok: false, command: "model", message: "No matching model", snapshot: agent } } } } }) };
    const { result } = renderHook(() => useSubagentComposer({ enabled: true, running: false, agent, sessionId: "child", client: client as never }));
    act(() => result.current.setDraft(snapshotFromText("/models test-model")));
    act(() => result.current.submitPrompt());
    await waitFor(() => expect(result.current.error).toContain("No matching model"));
    expect(command.mock.calls).toEqual([["agent.command.invoke", { agentId: "deps", expectedGeneration: 1, command: "model", args: "test-model" }]]);
    expect(result.current.draft.text).toBe("/models test-model");
  });

  it("keeps rejected commands and queued user text through zh → en → zh without a main-session fallback", async () => {
    let language: "zh" | "en" = "zh";
    const wrapper = ({ children }: { children: ReactNode }) => <I18nProvider forcedLanguage={language}>{children}</I18nProvider>;
    const command = vi.fn();
    const viewState = createSubagentViewState();
    const { result, rerender } = renderHook(() => useSubagentComposer({ enabled: true, running: true, agent, sessionId: "child", client: { command, subscribe: vi.fn() } as never, viewState }), { wrapper });
    act(() => result.current.setDraft(snapshotFromText("queued work")));
    act(() => result.current.enqueueDraft());
    const queued = result.current.queued;
    act(() => result.current.setDraft(snapshotFromText("/compact keep my draft")));
    act(() => result.current.submitPrompt());
    await waitFor(() => expect(result.current.error).toContain("此命令仅适用于主会话"));
    expect(result.current.error).toContain("/session");
    expect(result.current.slashCatalog.some(entry => entry.name === "compact")).toBe(false);
    language = "en"; rerender();
    expect(result.current.error).toContain("main-session only");
    language = "zh"; rerender();
    expect(result.current.error).toContain("此命令仅适用于主会话");
    expect(result.current.draft.text).toBe("/compact keep my draft");
    expect(result.current.queued).toBe(queued);
    expect(command).not.toHaveBeenCalled();
  });

  it("honors the child's advertised command subset and previews allowed commands without Host writes", async () => {
    const command = vi.fn();
    const { result } = renderHook(() => useSubagentComposer({ enabled: true, preview: true, running: false,
      agent: { ...agent, allowedSlashCommands: ["session"] }, sessionId: "child", client: { command, subscribe: vi.fn() } as never }));
    expect(result.current.slashCatalog.map(entry => entry.name)).toEqual(["session"]);
    act(() => result.current.setDraft(snapshotFromText("/model")));
    act(() => result.current.submitPrompt());
    await waitFor(() => expect(result.current.error).toContain("/session"));
    expect(result.current.draft.text).toBe("/model");
    act(() => result.current.setDraft(snapshotFromText("/session info")));
    act(() => result.current.submitPrompt());
    await waitFor(() => expect(result.current.draft.text).toBe(""));
    expect(result.current.error).toBeUndefined();
    expect(command).not.toHaveBeenCalled();
  });
});
