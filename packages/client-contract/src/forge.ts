import type { WorkspaceId } from "./ids.js";

export interface ForgeRepository {
  readonly remote: string;
  readonly host: string;
  readonly ownerRepo: string;
  readonly url: string;
}

export interface ForgeTarget { readonly workspaceId: WorkspaceId; readonly remote?: string }
export interface ForgeRepositories { readonly workspaceId: WorkspaceId; readonly repositories: readonly ForgeRepository[] }

export interface ForgeAuthReadModel {
  readonly available: boolean;
  readonly authenticated: boolean;
  readonly host?: string;
  readonly account?: string;
  readonly gitProtocol?: "https" | "ssh";
  readonly unavailableReason?: string;
}

export type ForgeItemKind = "issue" | "pr";
export interface ForgeItem {
  readonly kind: ForgeItemKind;
  readonly number: number;
  readonly title: string;
  readonly body: string;
  readonly url: string;
  readonly state: "open" | "closed" | "merged";
  readonly author: string;
  readonly updatedAt: string;
  readonly labels: readonly string[];
  readonly commentCount: number;
  readonly draft?: boolean;
  readonly headBranch?: string;
  readonly baseBranch?: string;
  readonly headOid?: string;
  readonly reviewDecision?: string;
  readonly checkState?: string;
  readonly additions?: number;
  readonly deletions?: number;
  readonly changedFiles?: number;
}

export interface ForgeListInput extends ForgeTarget {
  readonly kind: ForgeItemKind;
  readonly state?: "open" | "closed" | "merged" | "all";
  readonly search?: string;
  readonly label?: string;
  readonly assignedToMe?: boolean;
  readonly reviewRequested?: boolean;
  readonly cursor?: string;
}
export interface ForgeItemInput extends ForgeTarget { readonly kind: ForgeItemKind; readonly number: number }
export interface ForgeItemPage {
  readonly repository: ForgeRepository;
  readonly items: readonly ForgeItem[];
  readonly totalCount: number;
  readonly nextCursor?: string;
}
export interface ForgeItemDetail { readonly repository: ForgeRepository; readonly item: ForgeItem; readonly checks: readonly ForgeCheck[] }
export interface ForgeFile { readonly path: string; readonly previousPath?: string; readonly status: string; readonly additions: number; readonly deletions: number }
export interface ForgeFilesPage { readonly files: readonly ForgeFile[]; readonly nextPage?: number; readonly headOid: string }
export interface ForgeFileDiff { readonly path: string; readonly patch: string; readonly headOid: string; readonly unavailableReason?: string }

export interface ForgeComment {
  readonly id: string;
  readonly kind: "comment" | "review" | "inline";
  readonly author: string;
  readonly body: string;
  readonly createdAt: string;
  readonly url: string;
  readonly state?: string;
  readonly path?: string;
  readonly line?: number;
}
export interface ForgeDiscussion { readonly comments: readonly ForgeComment[]; readonly nextPage?: number }
export interface ForgeCheck {
  readonly name: string;
  readonly state: string;
  readonly bucket: "pass" | "fail" | "pending" | "skipping" | "cancel";
  readonly link?: string;
  readonly workflow?: string;
}

export interface ForgePipeline {
  readonly id: number;
  readonly ref: string;
  readonly status: string;
  readonly sha: string;
  readonly url: string;
  readonly updatedAt: string;
}

export interface GitLabQueryInputMap {
  "gitlab.repositories.list": ForgeTarget;
  "gitlab.auth.get": ForgeTarget;
  "gitlab.items.list": ForgeListInput;
  "gitlab.items.get": ForgeItemInput;
  "gitlab.discussion.list": ForgeItemInput & { readonly page?: number };
  "gitlab.mr.files": ForgeTarget & { readonly number: number; readonly headOid: string; readonly page?: number };
  "gitlab.mr.diff": ForgeTarget & { readonly number: number; readonly headOid: string; readonly path: string };
  "gitlab.pipelines.list": ForgeTarget;
  "gitlab.pipeline.get": ForgeTarget & { readonly id: number };
}

export interface GitLabQueryResultMap {
  "gitlab.repositories.list": ForgeRepositories;
  "gitlab.auth.get": ForgeAuthReadModel;
  "gitlab.items.list": ForgeItemPage;
  "gitlab.items.get": ForgeItemDetail;
  "gitlab.discussion.list": ForgeDiscussion;
  "gitlab.mr.files": ForgeFilesPage;
  "gitlab.mr.diff": ForgeFileDiff;
  "gitlab.pipelines.list": { readonly pipelines: readonly ForgePipeline[] };
  "gitlab.pipeline.get": { readonly pipeline: ForgePipeline; readonly checks: readonly ForgeCheck[] };
}

export type GitLabQuery = keyof GitLabQueryInputMap;
