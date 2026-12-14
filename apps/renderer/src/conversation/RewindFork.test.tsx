import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useState } from "react";
import type { SessionRewindPreview } from "@omp-studio/studio-protocol";
import { I18nProvider } from "../i18n";
import { RewindDialog } from "./RewindDialog";
import { ForkDialog } from "./ForkDialog";
import { BranchNavPill, RootBranchBanner } from "./BranchNavPill";
import { ConvoTranscript } from "./ConvoTranscript";
import { ConversationStore } from "./conversationStore";
import { buildTimeline, emptyConversationState } from "./conversationViewModel";
import { snapshotFromEditorFill, userMessageRestoreDisabledReason } from "./userMessageRestore";
import { createMemoryThumbStore } from "./userMessageThumbs";
import { createRewindForkHost, REWIND_RICH, REWIND_SOURCE_ID, REWIND_SVG, REWIND_WORKSPACE_ID } from "../test/rewindForkHost";
import { App } from "../App";
import { ConversationWorkspaceStore } from "../conversationWorkspace/store";
import { __resetAppSettingsForTests, updateAppSettings } from "../settings/appSettings";
import { sessionComposerDraftBook } from "../composer/draftStore";
import { emptySnapshot, type ComposerSnapshot } from "../composer/types";
import { clearPreviewConversationTrees, getPreviewConversationTree } from "../preview/conversationFixtures";
import { STARTUP_NOTICE_ID, STARTUP_NOTICE_STORAGE_KEY } from "../settings/startupNotice";

const preview: SessionRewindPreview = {
  targetId: "user", previousLeafId: "reply", newLeafId: null, droppedTurns: 1, droppedMessages: 2, droppedTurnIds: ["user"],
  hasUntrackedShellCommands: true, approximate: false, previewToken: "disk-v1",
  files: [
    { path: "clean.ts", action: "restore", status: "clean", added: 1, removed: 2 },
    { path: "conflict.ts", action: "delete", status: "conflict", added: 0, removed: 10 },
    { path: "binary.png", action: "recreate", status: "unrevertible", added: 0, removed: 0, reason: "binary" },
    { path: "restored.ts", action: "restore", status: "already_reverted", added: 0, removed: 0 },
  ],
};
vi.setConfig({ testTimeout: 15_000 });
const clients: ReturnType<typeof createRewindForkHost>["client"][] = [];
beforeEach(() => { for (const id of [REWIND_SOURCE_ID, "fork-1"]) sessionComposerDraftBook(null, false).set(id, emptySnapshot()); localStorage.clear(); clearPreviewConversationTrees(); window.history.replaceState(null, "", "/"); __resetAppSettingsForTests(JSON.stringify({ language: "en", startupPage: "workbench", restoreLastSession: true })); });
afterEach(async () => { cleanup(); for (const client of clients.splice(0)) await client.close(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

describe("rewind confirmation", () => {
  it("does not require an already-running conversation when the tree target can be activated", () => {
    expect(userMessageRestoreDisabledReason({
      preview: false,
      running: false,
      compacting: false,
      resyncRequired: false,
      sessionCreating: false,
      gated: false,
      canNavigateTree: true,
    }, false)).toBeUndefined();
  });
  it("loads asynchronously, selects only clean files and never authorizes stale overwrites", async () => {
    let resolve!: (value: SessionRewindPreview) => void;
    const confirm = vi.fn(async () => {});
    render(<I18nProvider forcedLanguage="en"><RewindDialog targetId="user" supported loadPreview={() => new Promise(done => { resolve = done; })} onConfirm={confirm} onCancel={() => {}} /></I18nProvider>);
    expect(screen.getByText("Checking tracked file changes…")).toBeTruthy();
    await act(async () => resolve(preview));
    expect((screen.getByRole("checkbox", { name: "clean.ts" }) as HTMLInputElement).checked).toBe(true);
    expect((screen.getByRole("checkbox", { name: "conflict.ts" }) as HTMLInputElement).checked).toBe(false);
    expect((screen.getByRole("checkbox", { name: "binary.png" }) as HTMLInputElement).disabled).toBe(true);
    expect((screen.getByRole("checkbox", { name: "restored.ts" }) as HTMLInputElement).disabled).toBe(true);
    fireEvent.click(screen.getByRole("checkbox", { name: "conflict.ts" }));
    fireEvent.click(screen.getByRole("button", { name: "Rewind & revert 2 file(s)" }));
    await waitFor(() => expect(confirm).toHaveBeenCalledWith({ targetId: "user", restoreFiles: true, selectedPaths: ["clean.ts", "conflict.ts"], previewToken: "disk-v1" }));
  });
  it("keeps shell side-effect warning with no files and supports conversation-only legacy", async () => {
    const confirm = vi.fn(async () => {});
    const mounted = render(<I18nProvider forcedLanguage="en"><RewindDialog targetId="user" supported loadPreview={async () => ({ ...preview, files: [] })} onConfirm={confirm} onCancel={() => {}} /></I18nProvider>);
    await screen.findByText(/No agent-tracked/);
    expect(screen.queryByRole("radio")).toBeNull();
    expect(screen.getByText(/External shell commands/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Rewind conversation only" }));
    await waitFor(() => expect(confirm).toHaveBeenCalledWith({ targetId: "user", restoreFiles: false, previewToken: "disk-v1" }));
    const load = vi.fn();
    mounted.rerender(<I18nProvider forcedLanguage="en"><RewindDialog targetId="user" supported={false} loadPreview={load} onConfirm={confirm} onCancel={() => {}} /></I18nProvider>);
    expect(load).not.toHaveBeenCalled(); expect(screen.getByText(/Upgrade Runtime/)).toBeTruthy();
  });
  it("requires refresh and review after a stale-disk error, preserving choices over language switches", async () => {
    const load = vi.fn(async () => preview);
    const confirm = vi.fn(async () => { throw { code: "REWIND_CONFLICT", message: "disk changed" }; });
    const view = (language: "zh" | "en") => <I18nProvider forcedLanguage={language}><RewindDialog targetId="user" supported loadPreview={load} onConfirm={confirm} onCancel={() => {}} /></I18nProvider>;
    const mounted = render(view("zh"));
    await screen.findByRole("checkbox", { name: "conflict.ts" });
    fireEvent.click(screen.getByRole("checkbox", { name: "conflict.ts" }));
    mounted.rerender(view("en"));
    expect(screen.getByText("Binary file has no recoverable text")).toBeTruthy();
    expect((screen.getByRole("checkbox", { name: "conflict.ts" }) as HTMLInputElement).checked).toBe(true);
    mounted.rerender(view("zh"));
    expect(screen.getByText("二进制文件没有可恢复文本")).toBeTruthy(); expect(load).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole("button", { name: "回退并恢复 2 个文件" }));
    await screen.findByText(/预览后文件/);
    expect((screen.getByRole("button", { name: "回退并恢复 2 个文件" }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "刷新预览" }));
    await waitFor(() => expect(load).toHaveBeenCalledTimes(2));
    expect((screen.getByRole("checkbox", { name: "conflict.ts" }) as HTMLInputElement).checked).toBe(false);
  });
  it("surfaces a preview failure and retries without executing", async () => {
    const load = vi.fn().mockRejectedValueOnce({ message: "unreadable journal" }).mockResolvedValue(preview);
    const confirm = vi.fn();
    render(<I18nProvider forcedLanguage="en"><RewindDialog targetId="user" supported loadPreview={load} onConfirm={confirm} onCancel={() => {}} /></I18nProvider>);
    await screen.findByText("unreadable journal");
    fireEvent.click(screen.getByRole("button", { name: "Refresh preview" }));
    await screen.findByRole("checkbox", { name: "clean.ts" }); expect(confirm).not.toHaveBeenCalled();
  });
});

describe("fork confirmation and transcript controls", () => {
  it("always confirms single-window forks, traps focus and restores the opener", () => {
    function Demo() { const [open, setOpen] = useState(false); return <><button onClick={() => setOpen(true)}>Open fork</button>{open ? <ForkDialog source="session-head" mdi={false} streaming capability={{ status: "modern" }} onConfirm={async () => {}} onCancel={() => setOpen(false)} /> : null}</>; }
    render(<I18nProvider forcedLanguage="en"><Demo /></I18nProvider>);
    const opener = screen.getByRole("button", { name: "Open fork" }); opener.focus(); fireEvent.click(opener);
    const dialog = screen.getByRole("dialog"); expect(document.activeElement).toBe(dialog);
    expect(screen.queryByRole("radio")).toBeNull(); expect(screen.getByText(/will continue without interruption/)).toBeTruthy();
    fireEvent.keyDown(dialog, { key: "Tab", shiftKey: true }); expect(document.activeElement).toBe(screen.getByRole("button", { name: "Confirm fork" }));
    fireEvent.keyDown(document.activeElement!, { key: "Tab" }); expect(document.activeElement).toBe(screen.getByRole("button", { name: "Close" }));
    fireEvent.keyDown(dialog, { key: "Escape" }); expect(screen.queryByRole("dialog")).toBeNull(); expect(document.activeElement).toBe(opener);
  });
  it("focuses the destination after confirming rather than raising a retained source window", async () => {
    function Demo() {
      const [open, setOpen] = useState(false), [destination, setDestination] = useState(false);
      return <><button onClick={() => setOpen(true)}>Source fork</button>{destination ? <div className="is-active-window"><div role="textbox" contentEditable suppressContentEditableWarning aria-label="Destination composer" /></div> : null}
        {open ? <ForkDialog source="session-head" mdi={false} streaming={false} capability={{ status: "modern" }} onCancel={() => setOpen(false)} onConfirm={async () => { setDestination(true); setOpen(false); }} /> : null}</>;
    }
    render(<I18nProvider forcedLanguage="en"><Demo /></I18nProvider>);
    const source = screen.getByRole("button", { name: "Source fork" }); source.focus(); fireEvent.click(source);
    fireEvent.click(screen.getByRole("button", { name: "Confirm fork" }));
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("textbox", { name: "Destination composer" })));
  });
  it("preserves the modern MDI choice across locale changes and remembers it separately from preview", async () => {
    const confirm = vi.fn(async () => {});
    const view = (language: "en" | "zh", demo = false) => <I18nProvider forcedLanguage={language}><ForkDialog source="user-before" mdi streaming capability={{ status: "modern" }} preview={demo} onConfirm={confirm} onCancel={() => {}} /></I18nProvider>;
    const mounted = render(view("zh"));
    const radios = screen.getAllByRole("radio") as HTMLInputElement[]; expect(radios[0]!.checked).toBe(true); fireEvent.click(radios[1]!);
    mounted.rerender(view("en")); expect((screen.getAllByRole("radio")[1] as HTMLInputElement).checked).toBe(true);
    expect(screen.getByText(/will continue without interruption/)).toBeTruthy(); expect(screen.queryByText(/may stop the original turn/)).toBeNull();
    mounted.rerender(view("zh")); fireEvent.click(screen.getByRole("button", { name: "确认分叉" }));
    await waitFor(() => expect(confirm).toHaveBeenCalledWith("current"));
    expect(localStorage.getItem("omp.fork.open.real")).toBe("current"); mounted.unmount();
    render(view("en", true)); expect((screen.getAllByRole("radio")[0] as HTMLInputElement).checked).toBe(true);
  });
  it("offers only the current window on legacy Runtime without changing the saved modern choice", async () => {
    localStorage.setItem("omp.fork.open.real", "new-window");
    const confirm = vi.fn(async () => {});
    const view = (language: "en" | "zh") => <I18nProvider forcedLanguage={language}><ForkDialog source="user-before" mdi streaming capability={{ status: "legacy" }} onConfirm={confirm} onCancel={() => {}} /></I18nProvider>;
    const mounted = render(view("zh"));
    const current = screen.getByRole("radio", { name: /在当前窗口切换/ }) as HTMLInputElement;
    expect(current.checked).toBe(true);
    mounted.rerender(view("en"));
    expect(screen.getAllByRole("radio")).toEqual([current]);
    expect(screen.getByRole("radio", { name: /Switch in current window/ })).toBe(current);
    expect(current.checked).toBe(true);
    expect(screen.getByText(/may stop the original turn/)).toBeTruthy(); expect(screen.queryByText(/will continue without interruption/)).toBeNull();
    mounted.rerender(view("zh")); fireEvent.click(screen.getByRole("button", { name: "确认分叉" }));
    await waitFor(() => expect(confirm).toHaveBeenCalledWith("current"));
    expect(localStorage.getItem("omp.fork.open.real")).toBe("new-window");
  });
  it("uses one-based sibling leaves and root navigation; live replies cannot fork but saved historical replies can", () => {
    const navigate = vi.fn(), fork = vi.fn();
    const nav = { index: 2, total: 3, siblingLeaves: ["leaf-a", "leaf-b", "leaf-c"] };
    const state = { ...emptyConversationState(), items: [{ kind: "message" as const, role: "assistant" as const, itemId: "saved", parentId: null, createdAt: "", content: [{ type: "text" as const, text: "saved reply" }], branchNav: nav }] };
    const rows = [...buildTimeline(state), { type: "assistant" as const, itemId: "live", createdAt: "", status: "streaming" as const, segments: [{ type: "text" as const, key: "live-text", text: "live reply", streaming: true }] }];
    render(<I18nProvider forcedLanguage="en"><BranchNavPill nav={nav} onNavigateBranch={navigate} /><RootBranchBanner nav={{ total: 3, latestLeafId: "root-leaf" }} onNavigateBranch={navigate} /><ConvoTranscript rows={rows} onForkAssistant={fork} onNavigateBranch={navigate} /></I18nProvider>);
    fireEvent.click(screen.getAllByRole("button", { name: "Previous branch" })[0]!); expect(navigate).toHaveBeenLastCalledWith("leaf-a");
    fireEvent.click(screen.getAllByRole("button", { name: "Next branch" })[0]!); expect(navigate).toHaveBeenLastCalledWith("leaf-c");
    fireEvent.click(screen.getByRole("button", { name: "Return to previous branch" })); expect(navigate).toHaveBeenLastCalledWith("root-leaf");
    const forks = screen.getAllByRole("button", { name: "Fork from this reply" }) as HTMLButtonElement[];
    expect(forks[0]!.disabled).toBe(false); expect(forks[1]!.disabled).toBe(true); fireEvent.click(forks[0]!); expect(fork).toHaveBeenCalledWith("saved", "saved reply");
  });
  it("shows newly persisted live sibling navigation without reloading or dropping the older prefix", async () => {
    const store = new ConversationStore({ target: { sessionId: "source" }, identity: { sessionId: "source" as never }, generation: 1 });
    const prior = { kind: "message" as const, itemId: "prior", parentId: null, createdAt: "", role: "user" as const, content: [{ type: "text" as const, text: "older loaded content" }] };
    store.hydrate({ items: [prior], headCursor: "head" as never, hasMoreBefore: true, olderCursor: "older" as never });
    const earlier = store.getSnapshot().rows[0];
    const item = { ...prior, itemId: "new-sibling", parentId: "prior", branchNav: { index: 2, total: 2, siblingLeaves: ["old-leaf", "new-sibling"] } };
    store.applyEvent({ kind: "conversation.message.completed", sessionId: "source" as never, turnId: "turn", messageId: item.itemId, item }, 1);
    await waitFor(() => expect(store.getSnapshot().rows).toHaveLength(2));
    const rows = store.getSnapshot().rows;
    expect(rows[0]).toBe(earlier); expect(rows[1]).toMatchObject({ branchNav: item.branchNav });
    expect(store.getSnapshot().state.olderCursor).toBe("older");
    store.dispose();
  });
  it("preserves rich atoms, SVG bytes and secret identities in reconstructed destination drafts", () => {
    const draft = snapshotFromEditorFill({ richText: REWIND_RICH, images: [REWIND_SVG] }, "fork-1", false);
    const chips = draft.doc.nodes.filter(node => node.type === "chip").map(node => node.chip);
    expect(chips.map(chip => chip.kind)).toEqual(["file", "skill", "secret", "paste", "image"]);
    expect(chips.find(chip => chip.kind === "secret")?.secretAtom).toMatchObject({ id: "e-locked", ref: "secret-ref" });
    expect(chips.find(chip => chip.kind === "secret")?.sessionRef?.sessionId).toBe("fork-1");
    expect(draft.images).toEqual([REWIND_SVG]);
  });
  it("copies thumbnails only for retained item ids", async () => {
    const store = createMemoryThumbStore();
    const thumb = { label: "图1", image: { type: "image" as const, mimeType: "image/png" as const, data: "small-bytes" } };
    await store.save("source", "kept", [thumb]); await store.save("source", "dropped", [thumb]);
    await store.copySession("source", "fork", ["kept"]);
    expect(await store.load("fork", ["kept", "dropped"])).toEqual({ kept: [thumb] });
    expect(Object.keys(await store.load("source", ["kept", "dropped"]))).toEqual(["kept", "dropped"]);
  });
  it("preview rewind, navigation, undo and cloning use independent local branch memory", () => {
    const tree = getPreviewConversationTree("t2", true);
    const before = tree.page().items;
    const user = before.find(item => item.kind === "message" && item.role === "user")!;
    const fork = tree.fork("before-user", user.itemId);
    expect(tree.page().items.map(item => item.itemId)).toEqual(before.map(item => item.itemId));
    expect(fork.tree.page().items.length).toBeLessThan(before.length);
    const result = tree.rewind(user.itemId);
    const landing = tree.currentLeaf();
    tree.navigate(before.at(-1)!.itemId);
    expect(tree.currentLeaf()).toBe(landing);
    tree.undo(result.rewindId); expect(tree.page().items.map(item => item.itemId)).toEqual(before.map(item => item.itemId));
    const linear = tree.fork("head").tree;
    linear.rewind(user.itemId);
    expect(linear.page().rootBranchNav).toBeUndefined();
    linear.append({ ...user, itemId: "replacement" });
    expect(linear.page().items.at(-1)).not.toHaveProperty("branchNav");
  });
});

type MountOptions = NonNullable<Parameters<typeof createRewindForkHost>[0]> & { mdi?: boolean; previewMode?: boolean };
async function mountApp({ mdi = false, previewMode = false, ...hostOptions }: MountOptions = {}) {
  const host = createRewindForkHost(hostOptions); clients.push(host.client);
  localStorage.setItem(STARTUP_NOTICE_STORAGE_KEY, STARTUP_NOTICE_ID);
  if (previewMode) window.history.replaceState(null, "", "/?preview=1&marks=off");
  const store = new ConversationWorkspaceStore({ getItem: () => null, setItem: (key, value) => localStorage.setItem(key, value) });
  const view = store.open({ targetId: null, workspaceId: REWIND_WORKSPACE_ID, sessionId: REWIND_SOURCE_ID,
    ...(hostOptions.cold ? { historyId: `history:${REWIND_SOURCE_ID}`, threadId: `thread:${REWIND_SOURCE_ID}` } : {}) }, "current");
  if (mdi) store.float(view, { x: 0, y: 0, width: 800, height: 700 }); store.flush();
  vi.stubGlobal("matchMedia", () => ({ matches: true, addEventListener() {}, removeEventListener() {} }));
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  HTMLElement.prototype.scrollIntoView = vi.fn(); HTMLElement.prototype.scrollTo = vi.fn();
  render(<App client={host.client} />);
  await screen.findAllByRole("button", { name: "Fork before this message" });
  // Session skill inventory is a read-only command issued by App initialization.
  // Wait for it so action assertions start after the known bootstrap work.
  if (!previewMode && !hostOptions.cold) await waitFor(() => expect(host.calls.some(call => call.name === "session.skills.list")).toBe(true));
  return host;
}

async function openHistoryBranches() {
  fireEvent.click(document.querySelector('.app-rail-btn[data-route="history"]')!);
  // Wait on the lazy catalog only. Scanning the parked transcript on each DOM
  // mutation can starve the import while the preview stream is animating.
  const toggle = await waitFor(() => {
    const element = document.querySelector<HTMLButtonElement>("#pageBody .hist-branch-toggle");
    if (!element) throw new Error("Waiting for the History branch toggle");
    return element;
  }, { timeout: 6000 });
  fireEvent.click(toggle);
  return within(screen.getByRole("tree", { name: "Session branches" }));
}

describe("full application fork routing", () => {
  it("opens a preview path from History while the demo stream is visible without commanding the Host", async () => {
    const host = await mountApp({ previewMode: true });
    const history = await openHistoryBranches();
    fireEvent.click(history.getByRole("treeitem", { name: /Different idea/ }));
    await waitFor(() => expect(document.querySelector('[data-item-id="ph1-first"]')).toBeTruthy());
    expect(document.querySelector(".fork-path:has(.t-path-current) .t-title")?.textContent).toContain("package.json");
    expect(host.calls.some(call => call.name === "session.tree.navigate")).toBe(false);
  });

  it("routes a History branch through the selected workspace and reloads its exact leaf", async () => {
    const host = await mountApp({ paths: true });
    const history = await openHistoryBranches();
    fireEvent.click(history.getByRole("treeitem", { name: /Investigate another approach/ }));
    await waitFor(() => expect(document.querySelector('[data-item-id="user-second-alternative"]')).toBeTruthy());
    expect(host.calls.filter(call => call.name === "session.tree.navigate")).toEqual([
      expect.objectContaining({ sessionId: REWIND_SOURCE_ID, input: { targetId: "user-second-alternative", exactLeaf: true } }),
    ]);
  });

  it.each([true, false])("previews a sidebar path, switches the exact leaf and keeps the draft (cold=%s)", async cold => {
    const host = await mountApp({ paths: true, cold });
    const editor = document.querySelector<HTMLElement>('.chip-composer-editor[contenteditable="true"]')!;
    editor.textContent = "keep this draft"; fireEvent.input(editor);
    const project = (await screen.findByText("Acceptance", { selector: ".p-name" })).closest("button")!;
    if (project.getAttribute("aria-expanded") === "false") fireEvent.click(project);
    await waitFor(() => expect(document.querySelector("#projectList .t-fold")).toBeTruthy());
    const toggle = document.querySelector('#projectList .t-fold[aria-expanded="false"]');
    if (toggle) fireEvent.click(toggle);
    const path = await screen.findByRole("button", { name: /Preview path.*Investigate another approach/ });
    fireEvent.click(path);
    expect(host.calls.some(call => call.name === "session.tree.navigate")).toBe(false);
    fireEvent.click(screen.getByRole("button", { name: "Switch to this path" }));
    await waitFor(() => expect(host.calls.filter(call => call.name === "session.tree.navigate").map(call => call.input))
      .toEqual([{ targetId: "user-second-alternative", exactLeaf: true }]));
    await waitFor(() => expect(document.querySelector('[data-item-id="user-second-alternative"]')).toBeTruthy());
    expect(document.querySelector('.chip-composer-editor')?.textContent).toContain("keep this draft");
    expect(host.calls.some(call => call.name === "session.rewind.execute" || call.name === "session.fork")).toBe(false);
  });

  it("routes topbar and all three slash actions through confirmation without early commands", async () => {
    const host = await mountApp();
    const initialCommands = host.calls.filter(call => call.kind === "command");
    fireEvent.click(screen.getAllByRole("button", { name: "Fork Thread" })[0]!);
    expect(await screen.findByRole("dialog")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    for (const command of ["fork", "branch", "rewind"]) {
      const editor = document.querySelector<HTMLElement>('.chip-composer-editor[contenteditable="true"]')!;
      editor.textContent = `/${command}`; fireEvent.input(editor);
      fireEvent.keyDown(editor, { key: "Enter" });
      const dialog = await screen.findByRole("dialog");
      expect(dialog.getAttribute("data-tree-dialog")).toBe(command === "rewind" ? "rewind" : "fork");
      fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    }
    expect(host.calls.filter(call => call.kind === "command")).toEqual(initialCommands);
  });
  it.each([false, true])("prewrites an empty fork draft before opening in MDI=%s, then survives locale/identity changes", async mdi => {
    const host = await mountApp({ mdi });
    let draftAtOpen: ComposerSnapshot | undefined;
    host.observeContext(id => { if (id === "fork-1") draftAtOpen = sessionComposerDraftBook(null, false).get(id); });
    const user = document.querySelector('[data-item-id="user-first"]')!;
    fireEvent.click(within(user as HTMLElement).getByRole("button", { name: "Fork before this message" }));
    const dialog = await screen.findByRole("dialog");
    expect(host.calls.some(call => call.name === "session.fork")).toBe(false);
    if (mdi) expect((within(dialog).getAllByRole("radio")[0] as HTMLInputElement).checked).toBe(true);
    fireEvent.click(within(dialog).getByRole("button", { name: "Confirm fork" }));
    await waitFor(() => expect(host.calls.some(call => call.kind === "context" && (call.input as { sessionId?: string }).sessionId === "fork-1")).toBe(true));
    const draft = sessionComposerDraftBook(null, false).get("fork-1")!;
    expect(sessionComposerDraftBook(null, false).getRecord("fork-1")?.forkedFromSessionId).toBe(REWIND_SOURCE_ID);
    expect(draftAtOpen?.images).toEqual([REWIND_SVG]);
    // The reconstructed document already carries its terminal editing spacer;
    // remounting the Composer must preserve it without adding a duplicate.
    expect(draft.doc.nodes).toEqual(draftAtOpen!.doc.nodes);
    expect(draft.images).toEqual([REWIND_SVG]); expect(host.sessions.get("fork-1")!.page().items).toHaveLength(0);
    expect(host.calls.filter(call => call.name === "history.list").some(call => (call.input as { workspaceId?: string }).workspaceId === REWIND_WORKSPACE_ID)).toBe(true);
    const nodes = draft.doc.nodes;
    act(() => updateAppSettings({ language: "zh" })); act(() => updateAppSettings({ language: "en" })); act(() => updateAppSettings({ language: "zh" }));
    expect(sessionComposerDraftBook(null, false).get("fork-1")?.doc.nodes).toEqual(nodes);
    expect(host.calls.filter(call => call.name === "session.fork")[0]?.input).toEqual({ mode: "before-user", targetId: "user-first" });
  });
  it("rewinds to root without a branch and restores the original messages through Undo", async () => {
    const host = await mountApp();
    fireEvent.click(within(document.querySelector('[data-item-id="user-first"]') as HTMLElement).getByRole("button", { name: "Rewind to this message" }));
    await screen.findByRole("checkbox", { name: "src/session.ts" });
    fireEvent.click(screen.getByRole("button", { name: "Rewind & revert 3 file(s)" }));
    const undo = await screen.findByRole("button", { name: "Undo" });
    expect(screen.queryByRole("button", { name: "Return to previous branch" })).toBeNull();
    const draft = sessionComposerDraftBook(null, false).get(REWIND_SOURCE_ID);
    expect(draft?.images).toEqual([REWIND_SVG]);
    fireEvent.click(undo);
    await waitFor(() => expect(document.querySelector('[data-item-id="assistant-second"]')).toBeTruthy());
    expect(host.calls.some(call => call.name === "session.rewind.undo")).toBe(true);
    expect(host.calls.some(call => call.name === "session.tree.navigate")).toBe(false);
    expect(sessionComposerDraftBook(null, false).get(REWIND_SOURCE_ID)).toBe(draft);
    expect(host.calls.filter(call => call.name === "session.rewind.execute")).toHaveLength(1);
  });
  it("keeps the original stream when MDI current-window forks a saved reply and return-to-source reopens it", async () => {
    const host = await mountApp({ mdi: true, streaming: true });
    const buttons = screen.getAllByRole("button", { name: "Fork from this reply" }) as HTMLButtonElement[];
    expect(buttons.at(-1)!.disabled).toBe(true);
    fireEvent.click(buttons[0]!);
    const dialog = await screen.findByRole("dialog");
    fireEvent.click(within(dialog).getAllByRole("radio")[1]!);
    fireEvent.click(within(dialog).getByRole("button", { name: "Confirm fork" }));
    await screen.findByRole("button", { name: "Return to original" });
    expect(host.streams.has(REWIND_SOURCE_ID)).toBe(true);
    expect(host.calls.find(call => call.name === "session.fork")?.input).toEqual({ mode: "after-entry", targetId: "assistant-first" });
    expect(sessionComposerDraftBook(null, false).get("fork-1")).toBeUndefined();
    fireEvent.click(screen.getByRole("button", { name: "Return to original" }));
    await waitFor(() => expect(document.querySelector('[data-item-id="user-first"]')).not.toBeNull());
  });
  it("single-client empty forks bind immediately and explicitly locate their execution thread", async () => {
    const host = await mountApp({ singleClient: true });
    fireEvent.click(within(document.querySelector('[data-item-id="user-first"]') as HTMLElement).getByRole("button", { name: "Fork before this message" }));
    fireEvent.click(await screen.findByRole("button", { name: "Confirm fork" }));
    await waitFor(() => expect(host.calls.some(call => call.name === "session.resume" && (call.input as { threadId?: string }).threadId === "thread:fork-1")).toBe(true));
    expect(host.calls.filter(call => call.name === "history.list").some(call => (call.input as { sessionId?: string }).sessionId === "fork-1")).toBe(true);
    expect(sessionComposerDraftBook(null, false).get("fork-1")?.images).toEqual([REWIND_SVG]);
  });
  it("legacy rewind uses only tree navigation and does not request an unsupported file preview", async () => {
    const host = await mountApp({ legacy: true });
    const initialCalls = host.calls.length;
    fireEvent.click(within(document.querySelector('[data-item-id="user-first"]') as HTMLElement).getByRole("button", { name: "Rewind to this message" }));
    expect(await screen.findByText(/Upgrade Runtime/)).toBeTruthy();
    expect(screen.queryByRole("radio")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Rewind conversation only" }));
    await screen.findByRole("button", { name: "Return to previous branch" });
    expect(host.calls.slice(initialCalls).filter(call => call.kind === "command").map(call => ({ name: call.name, input: call.input }))).toEqual([
      { name: "session.tree.navigate", input: { targetId: "user-first" } },
    ]);
    expect(host.calls.some(call => call.name === "session.rewind.preview")).toBe(false);
    expect(sessionComposerDraftBook(null, false).get(REWIND_SOURCE_ID)?.doc.nodes.some(node => node.type === "chip" && node.chip.kind === "secret")).toBe(true);
  });
  it("legacy user fork sends only old fields and never promises uninterrupted streaming", async () => {
    const host = await mountApp({ legacy: true, streaming: true });
    fireEvent.click(screen.getAllByRole("button", { name: "Fork before this message" })[0]!);
    expect(await screen.findByText(/may stop the original turn/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Confirm fork" }));
    await waitFor(() => expect(host.calls.some(call => call.name === "session.tree.branch")).toBe(true));
    expect(host.calls.find(call => call.name === "session.tree.branch")?.input).toEqual({ targetId: "user-first" });
    expect(host.calls.filter(call => call.name === "session.fork")).toHaveLength(0);
  });
  it.each([
    { itemId: "assistant-first", label: "Fork from this reply", mode: "after-entry" },
    { itemId: "user-first", label: "Fork before this message", mode: "before-user" },
  ])("resumes the cold viewed session before issuing a modern $mode fork", async ({ itemId, label, mode }) => {
    const host = await mountApp({ cold: true });
    expect(host.calls.some(call => call.name === "session.resume")).toBe(false);
    const initialCalls = host.calls.length;
    const opener = within(document.querySelector(`[data-item-id="${itemId}"]`) as HTMLElement).getByRole("button", { name: label }) as HTMLButtonElement;
    expect(opener.disabled).toBe(false);
    fireEvent.click(opener);
    const dialog = within(screen.getByRole("dialog"));
    expect(dialog.getByRole("status").textContent).toBe("Checking fork support for this session…");
    expect(dialog.queryByText(/older Runtime|requires a newer Runtime/)).toBeNull();
    const confirm = dialog.getByRole("button", { name: "Confirm fork" }) as HTMLButtonElement;
    expect(confirm.disabled).toBe(true);
    await waitFor(() => expect(confirm.disabled).toBe(false));
    const probe = host.calls.slice(initialCalls);
    expect(probe.find(call => call.name === "session.resume")).toEqual({ kind: "command", name: "session.resume", input: { threadId: `thread:${REWIND_SOURCE_ID}` }, sessionId: REWIND_SOURCE_ID });
    expect(probe.findIndex(call => call.name === "capabilities.get" && call.sessionId === REWIND_SOURCE_ID)).toBeGreaterThan(probe.findIndex(call => call.name === "session.resume"));
    expect(probe.some(call => call.name === "session.fork" || call.name === "session.tree.branch")).toBe(false);
    fireEvent.click(confirm);
    await screen.findByText("Forked and opened the new session");
    expect(host.calls.filter(call => call.name === "session.fork" || call.name === "session.tree.branch")).toEqual([
      { kind: "command", name: "session.fork", sessionId: REWIND_SOURCE_ID, input: { mode, targetId: itemId } },
    ]);
  });
  it("blocks a saved assistant fork only after the cold target negotiates legacy support", async () => {
    const host = await mountApp({ cold: true, mdi: true, legacy: true });
    const opener = screen.getAllByRole("button", { name: "Fork from this reply" })[0] as HTMLButtonElement;
    expect(opener.disabled).toBe(false);
    fireEvent.click(opener);
    const dialog = within(screen.getByRole("dialog"));
    expect(dialog.getByRole("status").textContent).toBe("Checking fork support for this session…");
    await dialog.findByText(/requires a newer Runtime/);
    const confirm = dialog.getByRole("button", { name: "Confirm fork" }) as HTMLButtonElement;
    expect(confirm.disabled).toBe(true);
    expect(dialog.queryByRole("radio")).toBeNull();
    fireEvent.click(confirm);
    expect(host.calls.filter(call => call.name === "session.resume").map(call => call.input)).toEqual([{ threadId: `thread:${REWIND_SOURCE_ID}` }]);
    expect(host.calls.some(call => call.name === "session.fork" || call.name === "session.tree.branch")).toBe(false);
  });
  it("fails closed when the resumed Runtime does not return a fork manifest", async () => {
    const host = await mountApp({ cold: true, unknownForkSupport: true });
    fireEvent.click(screen.getAllByRole("button", { name: "Fork before this message" })[0]!);
    const dialog = within(screen.getByRole("dialog"));
    expect((await dialog.findByRole("alert")).textContent).toContain("Could not verify fork support for this session");
    expect(dialog.queryByText(/older Runtime|requires a newer Runtime/)).toBeNull();
    const confirm = dialog.getByRole("button", { name: "Confirm fork" }) as HTMLButtonElement;
    expect(confirm.disabled).toBe(true);
    fireEvent.click(confirm);
    expect(host.calls.some(call => call.name === "session.resume")).toBe(true);
    expect(host.calls.some(call => call.name === "session.fork" || call.name === "session.tree.branch")).toBe(false);
  });
  it("preview actions with marks off keep product confirmations but issue no Host commands", async () => {
    const host = await mountApp({ previewMode: true });
    fireEvent.click(screen.getAllByRole("button", { name: "Fork before this message" })[0]!);
    expect(await screen.findByRole("dialog")).toBeTruthy(); expect(screen.queryByText(/Demo: changes stay/)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Confirm fork" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(host.calls.filter(call => call.kind === "command")).toEqual([]);
    expect(screen.getByText("Forked and opened the new session")).toBeTruthy();
  });
});

it("rewinds a Chat transcript without presenting or restoring workspace files", async () => {
  const confirm = vi.fn(async () => undefined);
  render(<I18nProvider forcedLanguage="en">
    <RewindDialog targetId="user" supported conversationOnly loadPreview={async () => preview}
      onConfirm={confirm} onCancel={() => undefined} />
  </I18nProvider>);
  const apply = await screen.findByRole("button", { name: "Rewind conversation only" });
  await waitFor(() => expect((apply as HTMLButtonElement).disabled).toBe(false));
  expect(screen.queryByRole("radio")).toBeNull();
  expect(screen.queryByRole("checkbox")).toBeNull();
  expect(screen.queryByText(/External shell commands/)).toBeNull();
  fireEvent.click(apply);
  await waitFor(() => expect(confirm).toHaveBeenCalledWith({
    targetId: "user", restoreFiles: false, previewToken: "disk-v1",
  }));
});
