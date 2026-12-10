import type {
  ClientError, ForgeCheck, ForgeItem, ForgePipeline, ForgeRepository, ForgeComment, ForgeItemInput, ForgeListInput,
  ForgeTarget, GitLabQuery, GitRemoteRecord, QueryInput, QueryResult,
} from "@omp-studio/client-contract";
import type { HostGitLabService, HostGitService } from "@omp-studio/host-client-api";
import type { WorkspaceRegistry } from "@omp-studio/studio-host";
import { desktopText } from "./desktop-language-shared.js";
import { HostProcessError, HostProcessRunner } from "./git-process.js";

interface User { username: string }
interface GitLabRow {
  iid: number; title: string; description: string | null; web_url: string; state: "opened" | "closed" | "merged";
  author?: User; updated_at: string; labels: string[]; user_notes_count: number;
  draft?: boolean; source_branch?: string; target_branch?: string; sha?: string;
  head_pipeline?: GitLabPipeline;
}
interface GitLabPipeline { id: number; ref: string; sha: string; status: string; updated_at: string; web_url: string }
interface GitLabJob { name: string; status: string; stage: string; web_url: string }
interface GitLabNote {
  id: number; body: string; author?: User; system: boolean; created_at: string; resolvable?: boolean; resolved?: boolean;
  position?: { new_path?: string; old_path?: string; new_line?: number; old_line?: number };
}
interface GitLabDiff { old_path: string; new_path: string; new_file: boolean; deleted_file: boolean; renamed_file: boolean; diff: string }
type Repository = ForgeRepository & { cwd: string };
type Search = Record<string, string | number | undefined>;

const PAGE_SIZE = 50;
const MAX_DIFF_PAGES = 20;
const ENDPOINTS = { issue: "issues", pr: "merge_requests" } as const;

function repositoryFromRemote(remote: GitRemoteRecord): ForgeRepository | undefined {
  if (!remote.host || !remote.repository || !/^[a-z0-9.-]+$/iu.test(remote.host)) return undefined;
  const segments = remote.repository.split("/");
  if (segments.length < 2 || segments.some(segment => !/^[a-z0-9_][a-z0-9_.-]*$/iu.test(segment))) return undefined;
  let host = remote.host.toLowerCase();
  if (remote.fetchUrl.includes("://")) {
    try {
      const fetch = new URL(remote.fetchUrl);
      if (fetch.protocol === "https:") host = fetch.host;
    } catch {
      return undefined;
    }
  }
  return { remote: remote.name, host, ownerRepo: remote.repository, url: `https://${host}/${remote.repository}` };
}

function publicRepository({ cwd: _cwd, ...repository }: Repository): ForgeRepository { return repository; }

function httpsUrl(value: string, fallback = ""): string { return value?.startsWith("https://") ? value : fallback; }

function item(row: GitLabRow, kind: ForgeItem["kind"], repository: Repository): ForgeItem {
  return {
    kind, number: row.iid, title: row.title, body: row.description ?? "", state: row.state === "opened" ? "open" : row.state,
    author: row.author?.username ?? "", updatedAt: row.updated_at, labels: row.labels, commentCount: row.user_notes_count,
    url: httpsUrl(row.web_url, `${repository.url}/-/${ENDPOINTS[kind]}/${row.iid}`),
    ...(kind === "pr" ? {
      draft: row.draft ?? false, headBranch: row.source_branch ?? "", baseBranch: row.target_branch ?? "", headOid: row.sha ?? "",
      ...(row.head_pipeline ? { checkState: row.head_pipeline.status } : {}),
    } : {}),
  };
}

function pipeline(row: GitLabPipeline): ForgePipeline {
  return { id: row.id, ref: row.ref, status: row.status, sha: row.sha, updatedAt: row.updated_at, url: httpsUrl(row.web_url) };
}

function check(row: GitLabJob): ForgeCheck {
  const bucket = row.status === "success" ? "pass" : row.status === "failed" ? "fail"
    : row.status === "canceled" ? "cancel" : row.status === "skipped" ? "skipping" : "pending";
  return { name: row.name, state: row.status, bucket, workflow: row.stage, ...(httpsUrl(row.web_url) ? { link: row.web_url } : {}) };
}

function clientError(code: ClientError["code"], message: string): ClientError { return { code, message }; }

function normalizedGitLabHost(host = process.env.GITLAB_HOST): string | undefined {
  return host?.trim().toLowerCase().replace(/^https?:\/\//u, "").replace(/\/$/u, "");
}

function positiveInteger(value: number): number {
  if (!Number.isSafeInteger(value) || value < 1) throw clientError("INVALID_ARGUMENT", desktopText("无效的 GitLab 项目编号或页码", "Invalid GitLab item number or page"));
  return value;
}

function authEnvironment(host: string): NodeJS.ProcessEnv {
  const trusted = host === "gitlab.com" || normalizedGitLabHost() === normalizedGitLabHost(host);
  return {
    GLAB_NO_PROMPT: "1",
    NO_PROMPT: "1",
    ...(trusted ? {} : { GITLAB_TOKEN: undefined, GITLAB_ACCESS_TOKEN: undefined, OAUTH_TOKEN: undefined, CI_JOB_TOKEN: undefined }),
  };
}

export class DesktopGitLabService implements HostGitLabService {
  constructor(
    private readonly registry: WorkspaceRegistry,
    private readonly git: Pick<HostGitService, "repository" | "remotes">,
    private readonly runner: HostProcessRunner = new HostProcessRunner(),
  ) {}

  async query<K extends GitLabQuery>(name: K, input: QueryInput<K>): Promise<QueryResult<K>> {
    try {
      if (name === "gitlab.repositories.list") return await this.repositories(input) as QueryResult<K>;
      const repository = await this.repository(input);
      let result: QueryResult<GitLabQuery>;
      switch (name) {
        case "gitlab.auth.get": result = await this.auth(repository); break;
        case "gitlab.items.list": result = await this.items(repository, input as ForgeListInput); break;
        case "gitlab.items.get": result = await this.detail(repository, input as ForgeItemInput); break;
        case "gitlab.discussion.list": result = await this.discussion(repository, input as QueryInput<"gitlab.discussion.list">); break;
        case "gitlab.mr.files": result = await this.files(repository, input as QueryInput<"gitlab.mr.files">); break;
        case "gitlab.mr.diff": result = await this.diff(repository, input as QueryInput<"gitlab.mr.diff">); break;
        case "gitlab.pipelines.list":
          result = { pipelines: (await this.api<GitLabPipeline[]>(repository, "pipelines", { per_page: PAGE_SIZE })).map(pipeline) };
          break;
        case "gitlab.pipeline.get": {
          const pipelineInput = input as QueryInput<"gitlab.pipeline.get">;
          const endpoint = `pipelines/${positiveInteger(pipelineInput.id)}`;
          const [row, checks] = await Promise.all([this.api<GitLabPipeline>(repository, endpoint), this.checks(repository, endpoint)]);
          result = { pipeline: pipeline(row), checks };
          break;
        }
        default: throw clientError("INVALID_ARGUMENT", desktopText("未知的 GitLab 查询", "Unknown GitLab query"));
      }
      return result as QueryResult<K>;
    } catch (error) {
      // Domain services use plain ClientError values; do not expose native process errors or paths.
      if (!(error instanceof Error) && error !== null && typeof error === "object" && "code" in error && "message" in error) throw error;
      throw clientError("UNAVAILABLE", desktopText("无法读取 GitLab 项目数据", "Could not read GitLab project data"));
    }
  }

  private async repositories(input: ForgeTarget, cwd = this.workspaceCwd(input)): Promise<QueryResult<"gitlab.repositories.list">> {
    const local = await this.git.repository(input);
    if (!local.isRepository) return { workspaceId: input.workspaceId, repositories: [] };
    const { remotes } = await this.git.remotes(input);
    const repositories = await Promise.all(remotes.map(async remote => {
      const repo = repositoryFromRemote(remote);
      if (!repo) return undefined;
      if (/gitlab/iu.test(repo.host) || normalizedGitLabHost() === normalizedGitLabHost(repo.host)) return repo;
      if (/github|\.ghe\.com$|bitbucket/iu.test(repo.host)) return undefined;
      const configured = await this.runner.run({
        command: "git", args: ["config", "--get", `remote.${repo.remote}.forge`], cwd, readOnly: true, allowedExitCodes: [1],
      });
      if (configured.stdout.trim().toLowerCase() === "gitlab") return repo;
      const auth = await this.auth({ ...repo, cwd });
      return auth.authenticated ? repo : undefined;
    }));
    return { workspaceId: input.workspaceId, repositories: repositories.filter(repo => repo !== undefined) };
  }

  private workspaceCwd(input: ForgeTarget): string {
    const workspace = this.registry.get(input.workspaceId);
    if (!workspace || workspace.managed === "chat" || workspace.unavailable) throw clientError("UNAVAILABLE", desktopText("项目文件夹不可用", "The project folder is unavailable"));
    return workspace.canonicalPath;
  }

  private async repository(input: ForgeTarget): Promise<Repository> {
    const cwd = this.workspaceCwd(input);
    const { repositories } = await this.repositories(input, cwd);
    const name = input.remote ?? (repositories.find(repo => repo.remote === "origin") ?? repositories[0])?.remote;
    const repo = repositories.find(row => row.remote === name);
    if (!repo) throw clientError("CAPABILITY_UNAVAILABLE", desktopText("未找到 GitLab 远端", "No GitLab remote was found"));
    return { ...repo, cwd };
  }

  private async auth(repo: Repository): Promise<QueryResult<"gitlab.auth.get">> {
    try {
      const result = await this.runner.run({ command: "glab", args: ["api", "--hostname", repo.host, "user"],
        cwd: repo.cwd, readOnly: true, env: authEnvironment(repo.host) });
      const user = JSON.parse(result.stdout) as User;
      return { host: repo.host, available: true, authenticated: true, account: user.username };
    } catch (error) {
      const missing = error instanceof HostProcessError ? error.kind === "unavailable" : (error as NodeJS.ErrnoException).code === "ENOENT";
      return {
        host: repo.host, available: !missing, authenticated: false,
        unavailableReason: missing ? desktopText("未安装 GitLab CLI（glab）", "GitLab CLI (glab) is unavailable")
          : desktopText("无法通过 GitLab CLI 验证此服务器的登录状态", "GitLab CLI could not authenticate with this server"),
      };
    }
  }

  private async api<T>(repo: Repository, path: string, search: Search = {}): Promise<T> {
    const query = new URLSearchParams();
    for (const [key, value] of Object.entries(search)) if (value !== undefined && value !== "") query.set(key, String(value));
    const endpoint = `projects/${encodeURIComponent(repo.ownerRepo)}/${path}${query.size ? "?" + query : ""}`;
    try {
      const response = await this.runner.run({ command: "glab", args: ["api", "--hostname", repo.host, endpoint],
        cwd: repo.cwd, readOnly: true, env: authEnvironment(repo.host), timeoutMs: 30_000 });
      return JSON.parse(response.stdout) as T;
    } catch (error) {
      if ((error instanceof HostProcessError && error.kind === "unavailable") || (error as NodeJS.ErrnoException).code === "ENOENT") {
        throw clientError("CAPABILITY_UNAVAILABLE", desktopText("未安装 GitLab CLI（glab）", "GitLab CLI (glab) is unavailable"));
      }
      const reason = error instanceof HostProcessError ? error.stderr : "";
      if (/401|403|authenticat|not logged/iu.test(reason)) {
        throw clientError("CAPABILITY_UNAVAILABLE", desktopText("请使用 glab 登录并检查项目访问权限", "Sign in with glab and check your project access"));
      }
      throw clientError("UNAVAILABLE", desktopText("无法读取 GitLab 项目数据", "Could not read GitLab project data"));
    }
  }

  private async items(repo: Repository, input: ForgeListInput): Promise<QueryResult<"gitlab.items.list">> {
    const endpoint = ENDPOINTS[input.kind];
    if (!endpoint) throw clientError("INVALID_ARGUMENT", desktopText("无效的协作条目类型", "Unknown collaboration item type"));
    const page = input.cursor === undefined ? 1 : positiveInteger(Number(input.cursor));
    const head = /^head:(\S+)$/u.exec(input.search ?? "")?.[1];
    const account = input.assignedToMe || input.reviewRequested ? (await this.auth(repo)).account : undefined;
    if ((input.assignedToMe || input.reviewRequested) && !account) {
      throw clientError("CAPABILITY_UNAVAILABLE", desktopText("请先使用 glab 登录，再查看分配给您或请求您审阅的条目", "Sign in with glab before viewing items assigned to you or requesting your review"));
    }
    const rows = await this.api<GitLabRow[]>(repo, endpoint, {
      state: input.state === "open" || !input.state ? "opened" : input.state === "all" ? undefined : input.state,
      per_page: PAGE_SIZE, page, order_by: "updated_at", sort: "desc", labels: input.label, search: head ? undefined : input.search,
      ...(input.kind === "pr" ? { source_branch: head, scope: "all" } : {}),
      ...(input.assignedToMe ? { assignee_username: account } : {}), ...(input.reviewRequested ? { reviewer_username: account } : {}),
    });
    return { repository: publicRepository(repo), items: rows.map(row => item(row, input.kind, repo)),
      totalCount: (page - 1) * PAGE_SIZE + rows.length, ...(rows.length === PAGE_SIZE ? { nextCursor: String(page + 1) } : {}) };
  }

  private itemPath(input: ForgeItemInput): string {
    const endpoint = ENDPOINTS[input.kind];
    if (!endpoint) throw clientError("INVALID_ARGUMENT", desktopText("无效的协作条目类型", "Unknown collaboration item type"));
    return `${endpoint}/${positiveInteger(input.number)}`;
  }

  private async detail(repo: Repository, input: ForgeItemInput): Promise<QueryResult<"gitlab.items.get">> {
    const endpoint = this.itemPath(input);
    const row = await this.api<GitLabRow>(repo, endpoint);
    const mapped = item(row, input.kind, repo);
    const approvals = input.kind === "pr" ? await this.api<{ approved_by?: { user: User }[] | null }>(repo, endpoint + "/approvals").catch(() => undefined) : undefined;
    // A fork pipeline may belong to a different project. Do not use the target project's pipeline ID for it.
    const checks: ForgeCheck[] = row.head_pipeline ? [{
      ...check({ name: `#${row.head_pipeline.id} · ${row.head_pipeline.ref}`, status: row.head_pipeline.status, stage: "CI", web_url: row.head_pipeline.web_url }),
    }] : [];
    return { repository: publicRepository(repo), item: { ...mapped, ...(approvals?.approved_by?.length ? { reviewDecision: "APPROVED" } : {}) }, checks };
  }

  private async discussion(repo: Repository, input: QueryInput<"gitlab.discussion.list">): Promise<QueryResult<"gitlab.discussion.list">> {
    const endpoint = this.itemPath(input);
    const page = positiveInteger(input.page ?? 1);
    const discussions = await this.api<{ notes: GitLabNote[] }[]>(repo, endpoint + "/discussions", { per_page: PAGE_SIZE, page });
    const comments: ForgeComment[] = discussions.flatMap(group => group.notes.filter(note => !note.system).map(note => {
      const path = note.position?.new_path ?? note.position?.old_path;
      const line = note.position?.new_line ?? note.position?.old_line;
      return { id: String(note.id), kind: path ? "inline" : "comment", author: note.author?.username ?? "", body: note.body,
        createdAt: note.created_at, url: `${repo.url}/-/${endpoint}#note_${note.id}`,
        ...(path ? { path } : {}), ...(line ? { line } : {}), ...(note.resolvable ? { state: note.resolved ? "resolved" : "unresolved" } : {}) };
    }));
    return { comments, ...(discussions.length === PAGE_SIZE ? { nextPage: page + 1 } : {}) };
  }

  private async checks(repo: Repository, endpoint: string): Promise<ForgeCheck[]> {
    const jobs = await this.api<GitLabJob[]>(repo, endpoint + "/jobs", { per_page: 100 });
    return jobs.map(check);
  }

  private async diffPage(repo: Repository, number: number, page: number): Promise<GitLabDiff[]> {
    return this.api<GitLabDiff[]>(repo, `merge_requests/${positiveInteger(number)}/diffs`, { per_page: PAGE_SIZE, page });
  }

  private async ensureHead(repo: Repository, number: number, headOid: string): Promise<void> {
    const row = await this.api<GitLabRow>(repo, `merge_requests/${number}`);
    if (row.sha !== headOid) throw clientError("STATE_VERSION_CONFLICT", desktopText("合并请求的最新提交已变更，请刷新后重试", "The merge request head has changed. Refresh and try again"));
  }

  private async files(repo: Repository, input: QueryInput<"gitlab.mr.files">): Promise<QueryResult<"gitlab.mr.files">> {
    const page = positiveInteger(input.page ?? 1);
    const rows = await this.diffPage(repo, input.number, page);
    await this.ensureHead(repo, input.number, input.headOid);
    return { headOid: input.headOid, files: rows.map(row => ({
      path: row.new_path, status: row.new_file ? "added" : row.deleted_file ? "removed" : row.renamed_file ? "renamed" : "modified",
      ...(row.renamed_file ? { previousPath: row.old_path } : {}),
      additions: row.diff?.match(/^\+(?!\+\+)/gmu)?.length ?? 0, deletions: row.diff?.match(/^-(?!--)/gmu)?.length ?? 0,
    })), ...(rows.length === PAGE_SIZE ? { nextPage: page + 1 } : {}) };
  }

  private async diff(repo: Repository, input: QueryInput<"gitlab.mr.diff">): Promise<QueryResult<"gitlab.mr.diff">> {
    let row: GitLabDiff | undefined;
    let truncated = false;
    for (let page = 1; page <= MAX_DIFF_PAGES; page++) {
      const rows = await this.diffPage(repo, input.number, page);
      row = rows.find(candidate => candidate.new_path === input.path);
      if (row || rows.length < PAGE_SIZE) break;
      truncated = page === MAX_DIFF_PAGES;
    }
    await this.ensureHead(repo, input.number, input.headOid);
    return {
      path: input.path, headOid: input.headOid, patch: row?.diff ?? "",
      ...(!row?.diff ? { unavailableReason: truncated
        ? desktopText("差异文件搜索已达到分页上限，尚未找到此文件。请在 GitLab 上查看。", "The diff file search reached its page limit before finding this file. Open it on GitLab.")
        : desktopText("GitLab 未提供此文件的文本补丁，请在 GitLab 上查看。", "GitLab did not provide a text patch for this file. Open it on GitLab.") } : {}),
    };
  }
}
