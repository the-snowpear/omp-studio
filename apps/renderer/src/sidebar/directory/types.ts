import type {
  ClientBootstrap, HistoryEntryId, OutboxEntry, ResidentWaitKind, SessionDirectoryIndexEntry,
  SessionHistoryBranchSummary, SessionHistoryEntry, SessionId, StudioClient, ThreadId, WorkspaceId,
} from "@omp-studio/client-contract";
import type { SessionKind } from "@omp-studio/studio-protocol";
import type { RemoteHostBadgeInfo } from "../../workspaces/remoteHostBadge";

export type TargetId = string | null;
export type SessionScopeKey = `s:${string}\0${string}\0${string}`;
export type DraftScopeKey = `d:${string}\0${string}`;
export type SubmissionScopeKey = `sub:${string}\0${string}`;
export type PathScopeKey = `p:${SessionScopeKey}\0${string}`;
export type RowKey = `row:d:${DraftScopeKey}` | `row:s:${SessionScopeKey}` | `row:s:history:${string}`;

export interface ProjectScope {
  readonly targetId: TargetId;
  readonly workspaceId: WorkspaceId;
}
export interface SessionScope extends ProjectScope {
  readonly sessionId: SessionId;
}
export interface DirectoryProject extends ProjectScope {
  readonly name: string;
  readonly root?: string;
  readonly targetKind?: "local" | "ssh" | "wsl";
  readonly badge?: RemoteHostBadgeInfo;
  readonly unavailable?: boolean;
}

export type DirectoryConnection = "connected" | "offline-cached" | "offline-empty";
export type DirectoryLifecycle = "Draft" | "Submitting" | "Bound" | "AwaitingCatalog" | "Persisted" | "Archiving";
export interface DirectoryCapabilities {
  readonly source: "real" | "preview";
  readonly connection: DirectoryConnection;
  readonly generation: number;
  readonly surface?: ClientBootstrap["surface"];
  readonly manifest?: ClientBootstrap["capabilityManifest"];
  readonly localFiles: boolean;
}

/** A menu/drag captures the owning project and its capabilities, never the selected tab. */
export interface DirectoryActionTarget extends ProjectScope {
  readonly workspaceName: string;
  readonly rowKey: string;
  readonly capabilities: DirectoryCapabilities;
  readonly sessionId?: SessionId;
  readonly sessionKind?: SessionKind;
  readonly historyId?: HistoryEntryId;
  readonly threadId?: ThreadId;
  readonly draftId?: string;
  readonly leafId?: string;
  readonly archived?: boolean;
}
export type DirectoryAction = "open" | "newChat" | "rename" | "pin" | "fork" | "handoff" | "compact"
  | "export" | "archive" | "delete" | "reveal" | "openEditor" | "navigate";
export type DirectoryActionHandlers = Partial<Record<DirectoryAction,
  (target: DirectoryActionTarget, scopedClient: StudioClient) => void | Promise<void>>>;

export interface DirectoryRank {
  readonly pinned: boolean;
  readonly wait?: ResidentWaitKind;
  readonly running: boolean;
  readonly activeAt: number;
  readonly sortId: string;
}

/** Only the sidebar-safe metadata survives a handoff, never a prompt body or attachment. */
export interface DirectoryTransition {
  readonly rowKey: RowKey;
  readonly workspaceId: WorkspaceId;
  readonly lifecycle: Exclude<DirectoryLifecycle, "Archiving">;
  readonly sessionId?: SessionId;
  readonly draftId?: string;
  readonly sessionKind?: SessionKind;
  readonly title?: string;
  readonly forkedFromSessionId?: SessionId;
  readonly activeAt: number;
  readonly delivery?: OutboxEntry;
}

export type DirectoryEntry = SessionDirectoryIndexEntry;
export type SessionMutationEntry = Pick<SessionHistoryEntry, "sessionId" | "threadId" | "historyId" | "title" | "sessionKind">;
export type DirectoryBranches = ReadonlyMap<SessionId, readonly SessionHistoryBranchSummary[]>;
export interface DirectoryCatalog {
  readonly entries: readonly DirectoryEntry[];
  readonly workspaceRevision: number;
  readonly detailsRevision: number;
  readonly details?: DirectoryBranches;
  /** Older history.list rows sometimes have only a history and thread ID. */
  readonly historyOnly?: readonly SessionHistoryEntry[];
  readonly legacyEntries?: ReadonlyMap<string, SessionHistoryEntry>;
}

export interface DirectoryThread extends DirectoryActionTarget, DirectoryRank {
  readonly kind: "thread";
  readonly rowKey: RowKey;
  readonly title: string;
  readonly lifecycle: DirectoryLifecycle;
  readonly completed: boolean;
  readonly compacting?: boolean;
  readonly leaving?: boolean;
  readonly errored: boolean;
  readonly active: boolean;
  readonly hasDraft: boolean;
  readonly parentSessionId?: SessionId;
  readonly originLeafId?: string;
  readonly localBranchCount: number;
  readonly deliveryPhase?: OutboxEntry["phase"];
}

export interface WireColumn {
  readonly key: string;
  readonly elbow: boolean;
  readonly continues: boolean;
}
export interface TreePosition {
  readonly depth: number;
  readonly wireColumns: readonly WireColumn[];
  readonly hasStemDown: boolean;
  readonly folded: boolean;
  readonly forks: number;
  readonly foldKey?: string;
  readonly source?: { readonly rowKey: RowKey; readonly title: string; readonly attached: boolean; readonly path: readonly string[] };
}

export interface UnifiedConversationRow extends DirectoryThread, TreePosition {
  readonly pathsExpanded: boolean;
}
export interface DirectoryPathRow extends DirectoryActionTarget, TreePosition {
  readonly kind: "path";
  readonly rowKey: PathScopeKey;
  readonly sessionId: SessionId;
  readonly leafId: string;
  readonly branch: SessionHistoryBranchSummary;
  readonly number: number;
  readonly active: boolean;
  readonly running: boolean;
}
export interface ProjectHeaderRow extends DirectoryActionTarget {
  readonly kind: "project-head";
  readonly project: DirectoryProject;
  readonly expanded: boolean;
  readonly current: boolean;
  readonly demoLabel?: string;
}
export interface OfflineBannerRow extends ProjectScope {
  readonly kind: "offline";
  readonly rowKey: string;
  readonly connection: Exclude<DirectoryConnection, "connected">;
}
export interface DirectoryLoadMoreRow extends ProjectScope {
  readonly kind: "more";
  readonly rowKey: string;
  readonly remainingFamilies: number;
}
export interface DirectoryStatusRow extends ProjectScope {
  readonly kind: "status";
  readonly rowKey: string;
  readonly status: "loading" | "empty" | "error" | "unavailable";
}
export type DirectoryBodyRow = UnifiedConversationRow | DirectoryPathRow;
export type FlatDirectoryItem = ProjectHeaderRow | OfflineBannerRow | DirectoryBodyRow | DirectoryLoadMoreRow | DirectoryStatusRow;

export interface ProjectDirectoryProjection {
  readonly headerRow: ProjectHeaderRow;
  readonly offlineBannerRow?: OfflineBannerRow;
  readonly bodyRows: readonly DirectoryBodyRow[];
  readonly loadMoreRow?: DirectoryLoadMoreRow;
  readonly statusRow?: DirectoryStatusRow;
  readonly runningCount: number;
  readonly waitingCount: number;
  readonly remainingFamilies: number;
  readonly activeWireKeys: ReadonlySet<string>;
  readonly version: number;
}
