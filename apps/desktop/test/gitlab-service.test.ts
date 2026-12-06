import assert from "node:assert/strict";
import { test } from "node:test";
import type { ClientError, WorkspaceId } from "@omp-studio/client-contract";
import type { HostGitService } from "@omp-studio/host-client-api";
import type { WorkspaceRegistry } from "@omp-studio/studio-host";
import { DesktopGitLabService } from "../src/gitlab-service.js";
import { HostProcessError, HostProcessRunner, type ProcessRunOptions, type ProcessRunResult } from "../src/git-process.js";
import { getDesktopLanguage, setDesktopLanguage } from "../src/desktop-language-shared.js";

const workspaceId = "workspace" as WorkspaceId;
const remote = { name: "origin", host: "code.example.org", repository: "Group/team/project",
  fetchUrl: "https://code.example.org/Group/team/project.git", pushUrl: "" };
const git = {
  repository: () => ({ isRepository: true }),
  remotes: () => ({ workspaceId, remotes: [remote] }),
} as unknown as Pick<HostGitService, "repository" | "remotes">;
const registry = { get: () => ({ canonicalPath: "D:/projects/workspace" }) } as unknown as WorkspaceRegistry;

test("reads a self-hosted GitLab project and pipeline jobs without exposing inherited tokens", async () => {
  const calls: ProcessRunOptions[] = [];
  const runner = {
    async run(options: ProcessRunOptions) {
      calls.push(options);
      const endpoint = options.args.at(-1);
      const row = { id: 11, ref: "main", sha: "head", status: "failed",
        web_url: "https://code.example.org/Group/team/project/-/pipelines/11", updated_at: "2026-12-05" };
      const item = { iid: 123, title: "Ship it", state: "opened", description: "", labels: [], user_notes_count: 0, updated_at: "2026-12-05" };
      const data = options.command === "git" ? "gitlab" : endpoint === "user" ? { username: "maintainer" }
        : endpoint?.includes("/merge_requests?") ? [item] : endpoint?.includes("/jobs?")
          ? [{ name: "build", status: "failed", stage: "test", web_url: row.web_url }] : row;
      return { stdout: typeof data === "string" ? data : JSON.stringify(data), stderr: "", exitCode: 0 };
    },
  } as HostProcessRunner;
  const service = new DesktopGitLabService(registry, git, runner);
  assert.equal((await service.query("gitlab.repositories.list", { workspaceId })).repositories[0]?.ownerRepo, "Group/team/project");
  assert.equal((await service.query("gitlab.auth.get", { workspaceId })).account, "maintainer");
  const items = await service.query("gitlab.items.list", { workspaceId, kind: "pr", search: "rc & review" });
  assert.equal(items.items[0]?.number, 123);
  const result = await service.query("gitlab.pipeline.get", { workspaceId, id: 11 });
  assert.equal(result.checks[0]?.bucket, "fail");
  const requests = calls.filter(call => call.command === "glab");
  assert(requests.some(call => call.args.at(-1)?.startsWith("projects/Group%2Fteam%2Fproject/merge_requests?")));
  assert(requests.some(call => call.args.at(-1)?.includes("search=rc+%26+review")));
  for (const call of requests) {
    assert.deepEqual(call.args.slice(0, 3), ["api", "--hostname", "code.example.org"]);
    assert.equal(call.env?.GITLAB_TOKEN, undefined);
  }
});

test("reports missing CLI separately from missing GitLab login", async () => {
  for (const missing of [true, false]) {
    const runner = {
      async run(options: ProcessRunOptions) {
        if (options.command === "git") return { stdout: "gitlab", stderr: "", exitCode: 0 };
        if (missing) throw Object.assign(new Error("missing executable"), { code: "ENOENT" });
        throw new HostProcessError("exit 1", 1, "", "HTTP 401");
      },
    } as HostProcessRunner;
    const auth = await new DesktopGitLabService(registry, git, runner).query("gitlab.auth.get", { workspaceId });
    assert.equal(auth.available, !missing);
    assert.equal(auth.authenticated, false);
  }
});

test("missing approvals leave the review status unknown", async () => {
  for (const approvals of [{}, { approved_by: null }]) {
    const runner = {
      async run(options: ProcessRunOptions) {
        const endpoint = options.args.at(-1) ?? "";
        const data = options.command === "git" ? "gitlab" : endpoint === "user" ? { username: "maintainer" }
          : endpoint.endsWith("/approvals") ? approvals
          : { iid: 7, title: "Review", state: "opened", description: null, labels: [], user_notes_count: 0, updated_at: "2026-12-05" };
        return { stdout: typeof data === "string" ? data : JSON.stringify(data), stderr: "", exitCode: 0 };
      },
    } as HostProcessRunner;
    const result = await new DesktopGitLabService(registry, git, runner).query("gitlab.items.get", { workspaceId, kind: "pr", number: 7 });
    assert.equal(result.item.number, 7);
    assert.equal(result.item.reviewDecision, undefined);
  }
});

test("account-filtered lists require login instead of returning unfiltered items", async () => {
  const endpoints: string[] = [];
  const runner = {
    async run(options: ProcessRunOptions) {
      if (options.command === "git") return { stdout: "gitlab", stderr: "", exitCode: 0 };
      const endpoint = options.args.at(-1) ?? "";
      endpoints.push(endpoint);
      if (endpoint === "user") throw new HostProcessError("unauthenticated", 1, "", "HTTP 401");
      return { stdout: "[]", stderr: "", exitCode: 0 };
    },
  } as HostProcessRunner;
  const service = new DesktopGitLabService(registry, git, runner);
  for (const filter of [{ assignedToMe: true }, { reviewRequested: true }]) {
    await assert.rejects(service.query("gitlab.items.list", { workspaceId, kind: "pr", ...filter }),
      (error: unknown) => (error as ClientError).code === "CAPABILITY_UNAVAILABLE");
  }
  assert.deepEqual(endpoints, ["user", "user"]);
});

test("diff pagination terminates honestly and retains stale-head fencing", async context => {
  const previousLocale = getDesktopLanguage();
  context.after(() => setDesktopLanguage(previousLocale));
  const pages: number[] = [];
  let head = "expected-head";
  const runner = {
    async run(options: ProcessRunOptions) {
      const endpoint = options.args.at(-1) ?? "";
      if (options.command === "git") return { stdout: "gitlab", stderr: "", exitCode: 0 };
      if (endpoint.includes("/diffs?")) {
        pages.push(Number(new URL(`https://example.test/${endpoint}`).searchParams.get("page")));
        const row = { old_path: "other.txt", new_path: "other.txt", diff: "+other" };
        return { stdout: JSON.stringify(Array.from({ length: 50 }, () => row)), stderr: "", exitCode: 0 };
      }
      return { stdout: JSON.stringify({ sha: head }), stderr: "", exitCode: 0 };
    },
  } as HostProcessRunner;
  const service = new DesktopGitLabService(registry, git, runner);
  const input = { workspaceId, number: 7, path: "not-found.txt", headOid: head };
  for (const locale of ["zh", "en", "zh"] as const) {
    setDesktopLanguage(locale);
    pages.length = 0;
    const result = await service.query("gitlab.mr.diff", input);
    assert.deepEqual(pages, Array.from({ length: 20 }, (_, index) => index + 1));
    assert.equal(result.patch, "");
    assert.match(result.unavailableReason ?? "", locale === "zh" ? /分页上限/ : /page limit/);
  }
  head = "changed-head";
  await assert.rejects(service.query("gitlab.mr.diff", input), (error: unknown) => (error as ClientError).code === "STATE_VERSION_CONFLICT");
});

test("malformed remote URLs are skipped while scp-style remotes remain readable", async () => {
  const remotes = { ...git, remotes: () => ({ workspaceId, remotes: [
    { ...remote, name: "invalid", fetchUrl: "https://[broken" },
    { ...remote, fetchUrl: "git@code.example.org:Group/team/project.git" },
  ] }) } as unknown as Pick<HostGitService, "repository" | "remotes">;
  const runner = { async run(_options: ProcessRunOptions) { return { stdout: "gitlab", stderr: "", exitCode: 0 }; } } as HostProcessRunner;
  const result = await new DesktopGitLabService(registry, remotes, runner).query("gitlab.repositories.list", { workspaceId });
  assert.deepEqual(result.repositories.map(row => row.remote), ["origin"]);
});

test("GitLab native read failures are typed and do not expose host paths", async () => {
  const runner = { async run(_options: ProcessRunOptions): Promise<ProcessRunResult> { throw new Error("native failure at C:/private/profile"); } } as HostProcessRunner;
  await assert.rejects(new DesktopGitLabService(registry, git, runner).query("gitlab.repositories.list", { workspaceId }),
    (error: unknown) => {
      const failure = error as ClientError;
      assert.equal(failure.code, "UNAVAILABLE");
      assert.doesNotMatch(failure.message, /private\/profile/);
      return true;
    });
});
