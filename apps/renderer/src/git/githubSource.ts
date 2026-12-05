import type { GitLabQuery, QueryInput, QueryResult, StudioClient } from "@omp-studio/client-contract";

export type GitHubQuery = "github.repositories.list" | "github.auth.get" | "github.items.list" | "github.items.get" | "github.discussion.list" | "github.pr.files" | "github.pr.diff";
export interface GitHubSource {
  query<K extends GitHubQuery>(name: K, input: QueryInput<K>): Promise<QueryResult<K>>;
}
export function githubSource(client: StudioClient): GitHubSource {
  return { query: (name, input) => client.query(name, input) };
}

const gitlabNames = {
  "github.repositories.list": "gitlab.repositories.list",
  "github.auth.get": "gitlab.auth.get",
  "github.items.list": "gitlab.items.list",
  "github.items.get": "gitlab.items.get",
  "github.discussion.list": "gitlab.discussion.list",
  "github.pr.files": "gitlab.mr.files",
  "github.pr.diff": "gitlab.mr.diff",
} as const satisfies Record<GitHubQuery, GitLabQuery>;

export function gitlabSource(client: StudioClient): GitHubSource {
  return { query: async <K extends GitHubQuery>(name: K, input: QueryInput<K>) =>
    await client.query<GitLabQuery>(gitlabNames[name], input as QueryInput<GitLabQuery>) as QueryResult<K> };
}
