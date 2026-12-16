import type { ResidentSessionRow, SessionHistoryBranchSummary, SessionHistoryEntry, SessionId } from "@omp-studio/client-contract";
import { forkKey, type ForkTreeSnapshot } from "../forkTree";
import { residentIsRunning } from "../threadRunning";
import { isPlaceholderSessionTitle, sidebarThreadTitle } from "../sessionTitle";
import { historyRowKey, pathKey, sessionKey, sessionRowKey } from "./identity";
import { compareId, compareRank, deliveryActivity, familyRank } from "./sorting";
import type {
  DirectoryBodyRow, DirectoryBranches, DirectoryCapabilities, DirectoryEntry, DirectoryProject, DirectoryRank,
  DirectoryThread, DirectoryTransition, RowKey, TreePosition, WireColumn,
} from "./types";

export interface ProjectInputs {
  readonly project: DirectoryProject;
  readonly capabilities: DirectoryCapabilities;
  readonly entries: ReadonlyMap<SessionId, DirectoryEntry>;
  readonly historyOnly: readonly SessionHistoryEntry[];
  readonly transitions: readonly DirectoryTransition[];
  readonly residents: ReadonlyMap<SessionId, ResidentSessionRow>;
  readonly activeSessionId: SessionId | undefined;
  readonly activeDraftId: string | undefined;
  readonly liveTitle?: { sessionId: SessionId; title: string } | undefined;
  readonly draftSessions: ReadonlySet<SessionId>;
  readonly archiving: ReadonlySet<SessionId | RowKey>;
  readonly untitled: string;
  readonly completed: (id: SessionId) => boolean;
  readonly excluded: (id: SessionId) => boolean;
}

/** Fold the target's project-local slices into one row per conversation. */
export function mergeThreads(input: ProjectInputs): DirectoryThread[] {
  const { project, entries, residents, transitions, capabilities } = input;
  const { targetId, workspaceId } = project;
  const pending = new Map<SessionId, DirectoryTransition>();
  const rows: DirectoryThread[] = [];
  function add(id: SessionId | undefined, transition?: DirectoryTransition, legacy?: SessionHistoryEntry) {
    if (id && input.excluded(id)) return;
    const entry = id ? entries.get(id) : legacy;
    const resident = id ? residents.get(id) : undefined;
    const delivery = transition?.delivery;
    const status = delivery && deliveryActivity(delivery);
    const wait = status === "waiting" ? "approval"
      : resident ? resident.phase === "waiting" ? resident.waitKind ?? "approval" : undefined
      : entry?.waitingForApproval ? "approval" : undefined;
    const running = !wait && (residentIsRunning(resident) || status === "running"
      || (!resident && transition?.lifecycle === "AwaitingCatalog"));
    const errored = !running && !wait && (status === "error"
      || (resident?.lastTurnError ?? (resident?.lastTurnOutcome === "completed" ? false : entry?.lastTurnError)) === true);
    const key = id && sessionKey(targetId, workspaceId, id);
    const rowKey = transition?.rowKey ?? (key ? sessionRowKey(key) : historyRowKey(targetId, workspaceId, legacy!.historyId));
    const parent = entry?.parentSessionId ?? entry?.forkedFromSessionId ?? transition?.forkedFromSessionId;
    const sessionKind = entry?.sessionKind ?? resident?.sessionKind ?? transition?.sessionKind;
    const draftId = transition?.draftId;
    const fallback = transition?.title || input.untitled;
    const live = id && input.liveTitle?.sessionId === id ? input.liveTitle.title : resident?.title;
    const title = entry
      ? sidebarThreadTitle(entry, id && { sessionId: id, title: fallback }, input.untitled, live)
      : !isPlaceholderSessionTitle(live) ? live!.trim() : fallback;
    // A title, read acknowledgement or badge expiry never contributes a timestamp.
    const activeAt = entry ? Math.max(Date.parse(entry.lastActiveAt), delivery ? transition!.activeAt : 0)
      : transition?.activeAt ?? Date.parse(resident!.lastActivityAt);
    rows.push({
      kind: "thread", targetId, workspaceId, workspaceName: project.name, rowKey, capabilities, title,
      lifecycle: input.archiving.has(id ?? rowKey) ? "Archiving" : entry ? "Persisted" : transition?.lifecycle ?? "Bound",
      sortId: key || rowKey, activeAt, running, errored, pinned: !!entry?.pinned,
      completed: !!id && !running && !wait && !errored && input.completed(id),
      ...(resident?.phase === "compacting" && { compacting: true }),
      active: (!!id && id === input.activeSessionId) || (!!draftId && draftId === input.activeDraftId),
      hasDraft: transition?.lifecycle === "Draft" || (!!id && input.draftSessions.has(id)),
      localBranchCount: entry && "localBranchCount" in entry ? entry.localBranchCount : 0,
      ...(entry && { historyId: entry.historyId, threadId: entry.threadId, archived: entry.status === "archived" }),
      ...(entry?.originLeafId && { originLeafId: entry.originLeafId }),
      ...(id && { sessionId: id }),
      ...(draftId && { draftId }),
      ...(parent && { parentSessionId: parent }),
      ...(sessionKind && { sessionKind }),
      ...(delivery && { deliveryPhase: delivery.phase }),
      ...(wait && { wait }),
    });
  }
  for (const row of transitions) {
    if (row.sessionId) pending.set(row.sessionId, row);
    else add(undefined, row);
  }
  for (const id of entries.keys()) add(id, pending.get(id));
  for (const entry of input.historyOnly) add(undefined, undefined, entry);
  for (const [id, row] of pending) if (!entries.has(id)) add(id, row);
  for (const [id, resident] of residents) {
    // Idle, empty Runtime sessions are created before the first keystroke.
    if (resident.phase !== "idle" && !entries.has(id) && !pending.has(id)) add(id);
  }
  return rows;
}

interface Node {
  readonly row: DirectoryThread;
  readonly key?: string;
  readonly children: Node[];
  source?: Node;
  parent?: Node;
  rank: DirectoryRank;
  forks: number;
}

function buildForest(threads: readonly DirectoryThread[], memory: ForkTreeSnapshot) {
  const nodes = threads.map((row): Node => ({
    row, rank: row, children: [], forks: row.localBranchCount,
    ...(row.sessionId && { key: forkKey(row.targetId, row.workspaceId, row.sessionId) }),
  }));
  const bySession = new Map(nodes.flatMap(node => node.row.sessionId ? [[node.row.sessionId, node] as const] : []));
  for (const node of nodes) {
    const id = node.row.parentSessionId ?? (node.key && memory.sources.get(node.key));
    const parent = id && bySession.get(id as SessionId);
    if (!parent || parent === node) continue;
    node.source = parent;
    if (!node.key || !memory.detached.has(node.key)) node.parent = parent;
  }

  // Break only the cycle, preserving valid descendants. Process each edge once.
  const visited = new Set<Node>();
  for (const node of nodes) {
    const chain = new Set<Node>();
    let at: Node | undefined = node;
    while (at && !visited.has(at)) {
      visited.add(at);
      chain.add(at);
      at = at.parent;
    }
    if (at && chain.has(at)) {
      while (at?.parent) {
        const parent: Node = at.parent;
        delete at.parent;
        delete at.source;
        at = parent;
      }
    }
  }
  const roots: Node[] = [];
  for (const node of nodes) {
    if (node.parent) node.parent.children.push(node);
    else roots.push(node);
  }
  const order = [...roots];
  for (const node of order) for (const child of node.children) order.push(child);
  const compare = (a: Node, b: Node) => compareRank(a.rank, b.rank);
  for (const node of order.reverse()) {
    if (node.parent) {
      node.parent.rank = familyRank(node.parent.rank, node.rank);
      node.parent.forks += 1 + node.forks;
    }
    node.children.sort(compare);
  }
  return { roots: roots.sort(compare), selected: nodes.find(node => node.row.active) };
}

function localPaths(id: SessionId, branches: readonly SessionHistoryBranchSummary[]) {
  const paths = new Map<string, SessionHistoryBranchSummary>();
  for (const branch of branches) {
    if (branch.leafId && (!branch.sessionId || branch.sessionId === id)) paths.set(branch.leafId, branch);
  }
  return [...paths].sort(([a, x], [b, y]) => compareId(y.lastActiveAt, x.lastActiveAt) || compareId(a, b));
}

function sourceOf(node: Node): TreePosition["source"] {
  if (!node.source) return;
  const path: string[] = [];
  let child = node;
  for (let parent: Node | undefined = node.source; parent; parent = parent.parent) {
    if (child.row.originLeafId) path.push(JSON.stringify([parent.key, child.row.originLeafId]));
    path.push(parent.key!);
    child = parent;
  }
  return { rowKey: node.source.row.rowKey, title: node.source.row.title, attached: !!node.parent, path };
}

function childWires(columns: readonly WireColumn[], key: string, continues: boolean): WireColumn[] {
  return [...columns.map(column => column.elbow ? { ...column, elbow: false } : column), { key, elbow: true, continues }];
}

/** Pagination is over roots of the final forest, independent of path data or folds. */
export function projectTree(
  threads: readonly DirectoryThread[], memory: ForkTreeSnapshot, details: DirectoryBranches, limit: number,
) {
  const { roots, selected } = buildForest(threads, memory);
  const bodyRows: DirectoryBodyRow[] = [];
  const activeWireKeys = new Set<string>();
  const requestedDetails = new Set<SessionId>();
  // A selected independent fork can itself belong to a path. Keep only its
  // ancestors revealed when focus leaves the source and follows that fork.
  const activePath = selected?.parent ? [...sourceOf(selected)!.path] : [];
  const activeAncestors = new Set(activePath);

  function visit(node: Node, columns: readonly WireColumn[]) {
    const { row, key, children } = node;
    const folded = !!key && memory.folded.has(key);
    const showPaths = !!row.sessionId && row.localBranchCount > 0 && !folded
      && (row.active || activeAncestors.has(key!) || memory.expanded.has(key!));
    if (showPaths) requestedDetails.add(row.sessionId!);
    const paths = showPaths ? localPaths(row.sessionId!, details.get(row.sessionId!) ?? []) : [];
    const byLeaf = new Map(paths.map(([leaf]) => [leaf, [] as Node[]]));
    const direct: Node[] = [];
    for (const child of children) (byLeaf.get(child.row.originLeafId ?? "") ?? direct).push(child);
    const source = sourceOf(node);
    bodyRows.push({
      ...row, depth: columns.length, wireColumns: columns, pathsExpanded: showPaths,
      ...(key && { foldKey: key }), ...(source && { source }),
      forks: node.forks,
      folded: folded || (!children.length && row.localBranchCount > 0 && !showPaths),
      hasStemDown: !folded && children.length + paths.length > 0,
    });
    if (row.active) for (const column of columns) activeWireKeys.add(column.key);
    if (folded) return;
    const { targetId, workspaceId, workspaceName, capabilities } = row;
    for (const [index, [leafId, branch]] of paths.entries()) {
      const sessionId = row.sessionId!;
      const id = pathKey(sessionKey(targetId, workspaceId, sessionId), leafId);
      const foldKey = JSON.stringify([key, leafId]);
      const group = byLeaf.get(leafId)!;
      const closed = memory.folded.has(foldKey);
      const wires = childWires(columns, row.rowKey, index + 1 < paths.length || direct.length > 0);
      bodyRows.push({
        kind: "path", rowKey: id, foldKey, leafId, branch, number: index + 1, sessionId,
        targetId, workspaceId, workspaceName, capabilities, active: row.active && branch.isActive, running: row.running,
        ...(row.threadId && { threadId: row.threadId }), ...(row.historyId && { historyId: row.historyId }),
        ...(row.sessionKind && { sessionKind: row.sessionKind }),
        depth: wires.length, wireColumns: wires, forks: group.reduce((sum, child) => sum + 1 + child.forks, 0),
        folded: closed, hasStemDown: !closed && group.length > 0,
      });
      if (row.active && branch.isActive) activeWireKeys.add(row.rowKey);
      if (!closed) group.forEach((child, i) => visit(child, childWires(wires, id, i + 1 < group.length)));
    }
    direct.forEach((child, i) => visit(child, childWires(columns, row.rowKey, i + 1 < direct.length)));
  }
  for (const root of roots.slice(0, limit)) visit(root, []);
  if (selected?.key && selected.row.localBranchCount) activePath.push(selected.key);
  return { bodyRows, activeWireKeys, activePath, requestedDetails, remainingFamilies: Math.max(0, roots.length - limit) };
}
