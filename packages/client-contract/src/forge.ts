import type { GitHubAuthReadModel } from "./git.js";
import type { GitHubFileDiff, GitHubFilesPage, GitHubItemDetail, GitHubItemInput, GitHubItemPage, GitHubListInput, GitHubRepositories, GitHubTarget } from "./github.js";

export interface ForgeRepository {
  readonly remote: string;
  readonly host: string;
  readonly ownerRepo: string;
  readonly url: string;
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
  "gitlab.repositories.list": GitHubTarget;
  "gitlab.auth.get": GitHubTarget;
  "gitlab.items.list": GitHubListInput;
  "gitlab.items.get": GitHubItemInput;
  "gitlab.discussion.list": GitHubItemInput & { readonly page?: number };
  "gitlab.mr.files": GitHubTarget & { readonly number: number; readonly headOid: string; readonly page?: number };
  "gitlab.mr.diff": GitHubTarget & { readonly number: number; readonly headOid: string; readonly path: string };
  "gitlab.pipelines.list": GitHubTarget;
  "gitlab.pipeline.get": GitHubTarget & { readonly id: number };
}

export interface GitLabQueryResultMap {
  "gitlab.repositories.list": GitHubRepositories;
  "gitlab.auth.get": GitHubAuthReadModel;
  "gitlab.items.list": GitHubItemPage;
  "gitlab.items.get": GitHubItemDetail;
  "gitlab.discussion.list": ForgeDiscussion;
  "gitlab.mr.files": GitHubFilesPage;
  "gitlab.mr.diff": GitHubFileDiff;
  "gitlab.pipelines.list": { readonly pipelines: readonly ForgePipeline[] };
  "gitlab.pipeline.get": { readonly pipeline: ForgePipeline; readonly checks: readonly ForgeCheck[] };
}

export type GitLabQuery = keyof GitLabQueryInputMap;
