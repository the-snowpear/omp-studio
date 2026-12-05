import type { WorkspaceId } from "./ids.js";
import type { GitHubCheckRecord } from "./git.js";
import type { ForgeComment, ForgeDiscussion, ForgeItem, ForgeItemKind, ForgeRepository } from "./forge.js";

export interface GitHubTarget { readonly workspaceId: WorkspaceId; readonly remote?: string }
export type GitHubRepository = ForgeRepository;
export interface GitHubRepositories { readonly workspaceId: WorkspaceId; readonly repositories: readonly GitHubRepository[] }
export type GitHubItemKind = ForgeItemKind;
export interface GitHubListInput extends GitHubTarget {
  readonly kind: GitHubItemKind;
  readonly state?: "open" | "closed" | "merged" | "all";
  readonly search?: string;
  readonly label?: string;
  readonly assignedToMe?: boolean;
  readonly reviewRequested?: boolean;
  readonly cursor?: string;
}
export interface GitHubItemInput extends GitHubTarget { readonly kind: GitHubItemKind; readonly number: number }
export type GitHubItem = ForgeItem;
export interface GitHubItemPage {
  readonly repository: GitHubRepository;
  readonly items: readonly GitHubItem[];
  readonly totalCount: number;
  readonly nextCursor?: string;
}
export interface GitHubItemDetail { readonly repository: GitHubRepository; readonly item: GitHubItem; readonly checks: readonly GitHubCheckRecord[] }
export type GitHubComment = ForgeComment;
export type GitHubDiscussionPage = ForgeDiscussion;
export interface GitHubFile { readonly path: string; readonly previousPath?: string; readonly status: string; readonly additions: number; readonly deletions: number }
export interface GitHubFilesPage { readonly files: readonly GitHubFile[]; readonly nextPage?: number; readonly headOid: string }
export interface GitHubFileDiff { readonly path: string; readonly patch: string; readonly headOid: string; readonly unavailableReason?: string }

/** Self-contained source material; no credentials or executable instructions. */
export interface GitHubReference {
  readonly repository: GitHubRepository;
  readonly item: GitHubItem;
  readonly capturedAt: string;
  readonly comments: readonly GitHubComment[];
  readonly checks: readonly GitHubCheckRecord[];
  readonly diffs: readonly GitHubFileDiff[];
}
