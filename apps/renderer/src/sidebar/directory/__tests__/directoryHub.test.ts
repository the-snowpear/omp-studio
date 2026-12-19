import { CHAT_WORKSPACE_ID, type StudioClient, type WorkspaceId } from "@omp-studio/client-contract";
import { describe, expect, it, vi } from "vitest";
import { createComposerDraftBook } from "../../../composer/draftStore";
import { createMemoryDraftPersistence } from "../../../composer/draftPersistence";
import { PreviewDirectorySource } from "../../../preview/directoryPreview";
import { getPreviewChatProject, previewSessionId } from "../../../preview/fixtures";
import { collectRendererResources } from "../../../rendererResources";
import type { ExecutionInventorySnapshot } from "../../../workspaces/ExecutionTargets";
import { forkKey } from "../../forkTree";
import { ConversationDirectoryHub } from "../directoryHub";
import type { TargetId } from "../types";
import { A, B, delivery, draft, entry, host, id, page, threads, time, titles, track } from "./fixture";

async function inventory(bookmarked = true) {
  const local = host(), remote = host(), wsl = host(), scoped = host();
  local.index.mockImplementation(({ workspaceId }) => page(workspaceId, 1, [entry("s", 1000, { title: "Local" })]));
  remote.index.mockReturnValue(page(A, 1, [entry("s", 1000, { title: "Remote" })]));
  wsl.index.mockReturnValue(page(A, 1, [entry("s", 1000, { title: "WSL" })]));
  remote.bootstrap({ ...remote.boot, surface: { ...remote.boot.surface, fileReveal: true } });
  wsl.bootstrap({ ...wsl.boot, surface: { ...wsl.boot.surface, fileReveal: true, terminalAttach: true } });
  const listeners = new Set<() => void>();
  const workspaces = [{ workspaceId: A, name: "A", lastOpenedAt: time(0), active: true }];
  const snapshot = (online: boolean, generation: number): ExecutionInventorySnapshot => ({
    inventory: {
      profiles: [
        { id: "ssh", name: "remote", host: "example", kind: "ssh", workspaces: bookmarked ? [{ workspaceId: A, name: "A", root: "/a" }] : [] },
        { id: "wsl", name: "Ubuntu", host: "wsl://Ubuntu", kind: "wsl", distro: "Ubuntu", workspaces: [{ workspaceId: A, name: "WSL A", root: "/home/a" }] },
      ],
      statuses: [
        { id: "ssh", state: online ? "connected" : "disconnected", generation },
        { id: "wsl", state: "connected", generation: 1 },
      ],
    },
    targetCatalogs: new Map([[null, { workspaces: [...workspaces,
      { workspaceId: B, name: "Worktree", lastOpenedAt: time(0), active: false }],
      chatWorkspaceId: CHAT_WORKSPACE_ID }], ["ssh", { workspaces }], ["wsl", { workspaces }]]),
    connected: [{ targetId: null, client: local.client, generation: 0 },
      ...(online ? [{ targetId: "ssh", client: remote.client, generation }] : []),
      { targetId: "wsl", client: wsl.client, generation: 1 }],
  });
  let state = snapshot(true, 1);
  const update = (online: boolean, generation = 1) => {
    state = snapshot(online, generation);
    for (const listener of listeners) listener();
  };
  const readyClient = vi.fn(async (target: TargetId): Promise<StudioClient> => target === null ? local.client : target === "wsl" ? wsl.client : remote.client);
  const connect = vi.fn(async (_id: string) => { update(true, 2); });
  const open = vi.fn(), archive = vi.fn(), reveal = vi.fn();
  vi.spyOn(remote.client, "supportsContexts", "get").mockReturnValue(true);
  vi.spyOn(wsl.client, "supportsContexts", "get").mockReturnValue(true);
  const context = vi.spyOn(remote.client, "openContext").mockResolvedValue(scoped.client);
  vi.spyOn(wsl.client, "openContext").mockResolvedValue(scoped.client);
  const localContext = vi.spyOn(local.client, "openContext");
  const close = vi.spyOn(scoped.client, "close");
  const hub = track(new ConversationDirectoryHub({
    targets: {
      getInventorySnapshot: () => state,
      listConnectedTargets: () => state.connected,
      subscribeInventory: listener => { listeners.add(listener); return () => { listeners.delete(listener); }; },
      readyClient,
    },
    language: "zh", connect, actions: { open, archive, reveal },
    draftBook: targetId => track(createComposerDraftBook({ targetId, persistence: createMemoryDraftPersistence() })),
  }));
  await Promise.all(state.connected.map(link => hub.getTarget(link.targetId)!.connect(link.client, link.generation)));
  const project = hub.getProject("ssh", A)!;
  return { hub, project, update, local, remote, wsl, scoped, readyClient, context, localContext, connect, close, open, archive, reveal, listeners };
}

describe("cross-target routing", () => {
  it("publishes a cross-workspace binding once with exactly one surviving draft key", async () => {
    const { hub } = await inventory();
    const controller = hub.getTarget(null)!;
    controller.setDrafts([draft("draft")]);
    const original = threads(hub.getProject(null, A)!).find(row => row.draftId === "draft")!;
    const changes: WorkspaceId[][] = [];
    hub.subscribe(() => changes.push(hub.getRows().filter(row => row.rowKey === original.rowKey).map(row => row.workspaceId)));
    controller.observeOutbox(delivery("dispatching", { sessionId: id("bound"), sourceWorkspaceId: A, workspaceId: B }));
    expect(changes).toEqual([[B]]);
  });

  it("preserves an already loaded remote workspace even when its profile has no bookmarks", async () => {
    const { hub, project, update } = await inventory(false);
    update(false);
    expect(hub.getProject("ssh", A)).toBe(project);
    expect(project.getSnapshot().offlineBannerRow?.connection).toBe("offline-cached");
    expect(titles(project)).toEqual(["Remote"]);
  });

  it("uses only the target's ready client and context, rejects remote file actions and closes owned contexts", async () => {
    const { hub, project, readyClient, context, localContext, close, archive, reveal, scoped } = await inventory();
    const row = threads(project)[0]!;
    expect(row).toMatchObject({ targetId: "ssh", workspaceId: A, sessionId: "s", historyId: "h:s", threadId: "t:s" });
    expect(row.capabilities.localFiles).toBe(false);
    expect(await hub.dispatch("reveal", row)).toBe(false);
    expect(reveal).not.toHaveBeenCalled();
    const wslRow = hub.getProject("wsl", A)!.getSnapshot().headerRow;
    expect(wslRow.capabilities.localFiles).toBe(true);
    expect(await hub.dispatch("reveal", wslRow)).toBe(true);
    expect(reveal).toHaveBeenCalledWith(wslRow, scoped.client);
    expect(await hub.dispatch("archive", row)).toBe(true);
    expect(readyClient).toHaveBeenCalledWith("ssh");
    expect(context).toHaveBeenCalledWith({ workspaceId: A, sessionId: "s" });
    expect(archive).toHaveBeenCalledWith(row, scoped.client);
    expect(close).toHaveBeenCalledTimes(2);
    expect(localContext).not.toHaveBeenCalled();
    expect(await hub.dispatch("archive", { ...row, workspaceId: B })).toBe(false);
    expect(await hub.dispatch("archive", { ...row, historyId: "wrong" as never })).toBe(false);
    hub.tombstone({ targetId: "ssh", workspaceId: A, sessionId: id("s") });
    expect(titles(project)).toEqual([]);
    expect(titles(hub.getProject(null, A)!)).toEqual(["Local"]);
  });

  it("reconnects an offline open, keeps stale menus read-only and rejects delayed navigation after a focus change", async () => {
    const { hub, project, update, connect, open, context, archive } = await inventory();
    const old = threads(project)[0]!;
    update(false);
    const cached = threads(project)[0]!;
    expect(cached.capabilities.connection).toBe("offline-cached");
    expect(await hub.dispatch("archive", cached)).toBe(false);
    expect(connect).not.toHaveBeenCalled();
    expect(await hub.dispatch("open", cached)).toBe(true);
    expect(connect).toHaveBeenCalledWith("ssh");
    expect(open).toHaveBeenCalledTimes(1);
    expect(await hub.dispatch("archive", old)).toBe(false);
    expect(archive).not.toHaveBeenCalled();
    update(false);
    const pending = Promise.withResolvers<void>();
    connect.mockImplementationOnce(async () => { await pending.promise; update(true, 3); });
    const delayed = hub.dispatch("open", threads(project)[0]!);
    hub.setFocused({ targetId: null, workspaceId: A, sessionId: id("s") });
    pending.resolve();
    expect(await delayed).toBe(false);
    expect(context).toHaveBeenCalledTimes(1);
  });

  it("never dispatches through an unexpected client, even when its session ID matches", async () => {
    const { hub, project, local, readyClient, archive } = await inventory();
    readyClient.mockResolvedValueOnce(local.client);
    expect(await hub.dispatch("archive", threads(project)[0]!)).toBe(false);
    expect(archive).not.toHaveBeenCalled();
  });

  it("releases subscriptions, resource counters and the single relative-time clock", async () => {
    vi.useFakeTimers();
    const before = collectRendererResources()["stores.active"];
    const { hub, listeners, remote } = await inventory();
    const tick = vi.fn();
    hub.subscribeClock(tick);
    const timestamp = hub.getTime();
    await vi.advanceTimersByTimeAsync(30_000);
    expect(tick).toHaveBeenCalledTimes(1);
    expect(hub.getTime() - timestamp).toBe(30_000);
    expect(collectRendererResources()["stores.directoryProjects"]).toBe(5);
    hub.dispose();
    expect(listeners.size).toBe(0);
    expect(collectRendererResources()["stores.active"]).toBe(before);
    remote.ready();
    remote.change(A, 2);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(tick).toHaveBeenCalledTimes(1);
    expect(remote.index).toHaveBeenCalledTimes(1);
  });
});

describe("independent preview directory", () => {
  it("switches zh → en → zh and marks on/off in place, without disturbing folds, page size, reads or real state", async () => {
    const { hub, remote, local, project } = await inventory();
    const real = hub.getSnapshot();
    const remoteCalls = remote.index.mock.calls.length, localCalls = local.index.mock.calls.length;
    const preview = track(new PreviewDirectorySource("zh", true));
    const p1 = "p1" as WorkspaceId;
    const store = preview.getProject(null, p1)!;
    const chat = preview.getProject(null, CHAT_WORKSPACE_ID)!;
    const remoteProject = preview.getProject("demo-linux", "p4" as WorkspaceId)!;
    const t1 = id(previewSessionId("t1"));
    const recentlyEnded = threads(store).find(row => row.threadId === "t15")!;
    expect(recentlyEnded.completed).toBe(true);
    expect(store.getSnapshot().headerRow.demoLabel).toBe("演示");
    expect(store.getSnapshot().bodyRows.some(row => row.kind === "path")).toBe(true);
    expect(chat.getSnapshot().headerRow.workspaceName).toBe("纯对话");
    expect(titles(chat)[0]).toBe(getPreviewChatProject(true).threads[0]?.title);
    store.loadMore();
    preview.markViewed({ targetId: null, workspaceId: p1, sessionId: recentlyEnded.sessionId! });
    preview.memory.toggleFolded(forkKey(null, p1, t1));
    const keys = threads(store).map(row => row.rowKey);
    preview.setLanguage("en", false);
    expect(preview.getProject(null, p1)).toBe(store);
    expect(preview.getSnapshot().every(item => !item.headerRow.demoLabel)).toBe(true);
    expect(chat.getSnapshot().headerRow.workspaceName).toBe("Chat");
    expect(titles(chat)[0]).toBe(getPreviewChatProject(false).threads[0]?.title);
    expect(threads(store).map(row => row.rowKey)).toEqual(keys);
    expect(threads(store).find(row => row.sessionId === t1)?.folded).toBe(true);
    expect(threads(store).find(row => row.threadId === "t15")?.completed).toBe(false);
    expect(threads(remoteProject)[0]?.title).toContain("gRPC");
    expect(preview.getProject("demo-windows", "p6" as WorkspaceId)?.getSnapshot().offlineBannerRow?.connection).toBe("offline-empty");
    preview.setLanguage("en", true);
    expect(store.getSnapshot().headerRow.demoLabel).toBe("Demo");
    preview.setLanguage("zh", false);
    expect(titles(chat)[0]).toBe(getPreviewChatProject(true).threads[0]?.title);
    preview.memory.toggleFolded(forkKey(null, p1, t1));
    const remoteCopy = threads(remoteProject).find(row => row.threadId === "t17")!;
    const localCopy = threads(store).find(row => row.threadId === "t17")!;
    expect(remoteCopy.sessionId).toBe(localCopy.sessionId);
    expect(remoteCopy.rowKey).not.toBe(localCopy.rowKey);
    preview.tombstone({ targetId: null, workspaceId: p1, sessionId: localCopy.sessionId! });
    expect(threads(remoteProject).some(row => row.rowKey === remoteCopy.rowKey)).toBe(true);
    expect(await hub.dispatch("open", localCopy)).toBe(false);
    expect(hub.getSnapshot()).toBe(real);
    expect(titles(project)).toEqual(["Remote"]);
    expect(remote.index).toHaveBeenCalledTimes(remoteCalls);
    expect(local.index).toHaveBeenCalledTimes(localCalls);
    hub.setLanguage("en");
    expect(hub.getProject(null, CHAT_WORKSPACE_ID)?.getSnapshot().headerRow.workspaceName).toBe("Chat");
    hub.setLanguage("zh");
    expect(hub.getProject(null, CHAT_WORKSPACE_ID)?.getSnapshot().headerRow.workspaceName).toBe("纯对话");
  });
});
