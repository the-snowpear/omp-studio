/** Browser entry only for scripts/sidebar-directory-perf.mjs --phase4.
 * Load an isolated roster via the actual Studio client, then measure React
 * separately from Host I/O, wire latency and initial store construction. */
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { MemoryClientTransport, StudioClientImpl } from "@omp-studio/client";
import type {
  ClientBootstrap, ClientEvent, ClientQueryResponse, EventCursor, HistoryEntryId, SessionDirectoryIndexEntry,
  SessionDirectoryIndexResult, SessionDirectoryDetailsResult, SessionHistoryBranchSummary, SessionId, ThreadId, WorkspaceId,
} from "@omp-studio/client-contract";
import { contractFixtures } from "@omp-studio/testkit";
import { I18nProvider } from "../i18n";
import { sessionSwitchPerformance as recorder } from "../sessionSwitchPerformance";
import { ConversationDirectory } from "../sidebar/directory/ConversationDirectory";
import { ConversationDirectoryHub } from "../sidebar/directory/directoryHub";
import { DIRECTORY_OVERSCAN, DIRECTORY_ROW_HEIGHT } from "../sidebar/directory/useDirectoryRows";
import type { ExecutionInventorySnapshot } from "../workspaces/ExecutionTargets";

const now = Date.now();
const time = (i: number) => new Date(now - i * 60_000).toISOString();
const workspace = (i: number) => `project-${String(i).padStart(2, "0")}` as WorkspaceId;
const session = (i: number) => `session-${i}` as SessionId;
const actions = { createProject() {}, pickProject() {}, run() {} };
const frame = () => new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
const mounted = () => document.querySelectorAll(".directory-item").length;
const title = "工作区会话目录索引与分支路径增量刷新性能检测".repeat(6);
const giant = session(1);
const count = 15;

async function prepare(scale: number) {
  const workspaces = Array.from({ length: count }, (_, i) => ({
    workspaceId: workspace(i), name: workspace(i), active: i === 1, lastOpenedAt: time(i),
  }));
  const entries = new Map(workspaces.map(row => [row.workspaceId, [] as SessionDirectoryIndexEntry[]]));
  for (let i = 0; i < scale; i++) {
    const project = i % count;
    const depth = Math.floor(i / count);
    entries.get(workspace(project))!.push({
      sessionId: session(i), threadId: `t-${i}` as ThreadId, historyId: `h-${i}` as HistoryEntryId,
      status: "active", title: `[${i}] ${title}`.slice(0, 120), pinned: false,
      localBranchCount: session(i) === giant ? 100 : 0, startedAt: time(scale), lastActiveAt: time(i),
      ...(project === 0 && depth > 1 && depth <= 8 && { parentSessionId: session(i - count) }),
    });
  }
  const branches: SessionHistoryBranchSummary[] = Array.from({ length: 100 }, (_, i) => ({
    branchId: String(i), leafId: String(i), depth: 1, firstPrompt: String(i), isActive: i === 0, lastActiveAt: time(i),
  }));
  let cursor = 0, revision = 1;
  const boot: ClientBootstrap = {
    ...contractFixtures.bootstrap, cursor: "0" as EventCursor, historyDirectory: true,
    residents: { residents: [], generatedAt: time(0) }, runtime: { status: "unavailable", classification: "unavailable" },
  };
  const transport = new MemoryClientTransport({
    bootstrap: () => boot,
    query: async ({ queryName, input }) => {
      const { workspaceId } = input as { workspaceId: WorkspaceId };
      const rows = entries.get(workspaceId)!;
      const result: unknown = queryName === "history.directoryIndex" ? {
        ...boot.authority, workspaceId, workspaceRevision: revision, detailsRevision: 1,
        entries: structuredClone(rows), totalSessions: rows.length, extraEntries: [],
      } satisfies SessionDirectoryIndexResult : queryName === "history.directoryDetails" ? {
        workspaceId, detailsRevision: 1, rows: [{ sessionId: giant, branches }],
      } satisfies SessionDirectoryDetailsResult : [];
      return { ok: true, queryName, result } as ClientQueryResponse<typeof queryName>;
    },
  });
  const client = new StudioClientImpl(transport);
  const inventory: ExecutionInventorySnapshot = {
    inventory: { profiles: [], statuses: [] },
    targetCatalogs: new Map([[null, { activeWorkspaceId: workspace(1), workspaces }]]),
    connected: [{ targetId: null, client, generation: 1 }],
  };
  const directory = new ConversationDirectoryHub({ language: "zh", targets: {
    getInventorySnapshot: () => inventory, subscribeInventory: () => () => {},
    listConnectedTargets: () => inventory.connected, readyClient: async () => client,
  } });
  const target = directory.getTarget(null)!;
  await target.connect(client, 1);
  const stores = [...target.projects.values()];
  for (const store of stores) store.setExpanded(true, scale);
  directory.setFocused({ targetId: null, workspaceId: workspace(1), sessionId: giant });
  await frame();
  const rows = directory.getRows();
  if (rows.filter(row => row.kind === "thread").length !== scale || rows.filter(row => row.kind === "path").length !== 100
    || !rows.some(row => row.kind === "thread" && row.depth === 7)) throw new Error("Incomplete performance corpus");
  const emit = (payload: object) => transport.emit({
    ...payload, authorityEpoch: boot.authority.authorityEpoch, stateVersion: boot.stateVersion, occurredAt: time(0), cursor: String(++cursor),
  } as ClientEvent);
  const recomputations = () => stores.reduce((total, store) => total + store.recomputations, 0);
  async function check() {
    const before = recomputations();
    recorder.start();
    for (let i = 0; i < 32; i++) emit({ kind: "state.changed" });
    await frame();
    await frame();
    recorder.stop();
    const heartbeatCommits = recorder.snapshot().events.filter(e => e.event.startsWith("directory.")).length;
    const heartbeatUpdates = recomputations() - before;
    const first = entries.get(workspace(0))!;
    const renamed = "已修改的会话标题";
    const originalNode = document.querySelector(".thread-row .t-scroll");
    first[0] = { ...first[0]!, title: renamed };
    recorder.start();
    emit({ kind: "history.changed", change: { workspaceId: workspace(0), globalRevision: ++revision,
      workspaceRevision: revision, sessionIds: [session(0)], reason: "title", detailsRevision: 1 } });
    await frame();
    await frame();
    recorder.stop();
    if (!originalNode?.isConnected || originalNode.textContent !== renamed) throw new Error("Title update failed in place");
    const titleRowCommits = recorder.snapshot().events.filter(e => e.event === "directory.thread.commit").length;
    return { heartbeatCommits, heartbeatUpdates, titleRowCommits, titleProjectUpdates: recomputations() - before };
  }
  return { directory, check, dispose: async () => { directory.dispose(); await client.close(); } };
}

let release: (() => Promise<void>) | undefined;
let inspect: () => Promise<object>;

// Sample after scroll events and before paint. Keep forced geometry reads
// separate from the timing run so they cannot distort the frame percentiles.
async function verifyViewport(host: HTMLElement) {
  const bounds = host.getBoundingClientRect();
  const maxScroll = host.scrollHeight - host.clientHeight;
  const samples = 24;
  let uncoveredFrames = 0;
  for (let i = 1; i <= samples; i++) {
    host.scrollTop = Math.round(maxScroll * i / (samples + 1));
    await frame();
    const items = host.querySelectorAll(".directory-item");
    if (!items.length || items[0]!.getBoundingClientRect().top > bounds.top + 1
      || items[items.length - 1]!.getBoundingClientRect().bottom < bounds.bottom - 1) uncoveredFrames++;
  }
  return { samples, uncoveredFrames };
}

async function mountDirectory(scale: number) {
  await release?.();
  const model = await prepare(scale);
  const root = createRoot(document.querySelector(".sidebar")!);
  const start = performance.now();
  flushSync(() => root.render(<I18nProvider forcedLanguage="zh">
    <ConversationDirectory directory={model.directory} actions={actions} />
  </I18nProvider>));
  const host = document.getElementById("projectList")!;
  if (!host.querySelector(".thread")) throw new Error("First layout did not paint any sessions");
  const mountBudget = Math.ceil(host.clientHeight / DIRECTORY_ROW_HEIGHT) + 2 * DIRECTORY_OVERSCAN;
  const mountMs = Number((performance.now() - start).toFixed(2));
  let peakMounted = mounted();
  const observer = new MutationObserver(() => { peakMounted = Math.max(peakMounted, mounted()); });
  observer.observe(host, { childList: true, subtree: true });
  release = async () => { observer.disconnect(); root.unmount(); await model.dispose(); };
  inspect = async () => ({ ...await model.check(), ...await verifyViewport(host), peakMounted, mountBudget, viewportHeight: host.clientHeight });
  await frame();
  await frame();
  return { mountMs, mountedDomRows: mounted() };
}

declare const window: Window & { __bench: object };
Object.assign(window.__bench, {
  mountDirectory,
  async returnToTop() {
    document.getElementById("projectList")!.scrollTop = 0;
    await frame();
    await frame();
    await frame();
  },
  checkDirectory: () => inspect(),
  release: () => release?.(),
});
