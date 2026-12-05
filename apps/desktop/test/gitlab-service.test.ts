import assert from "node:assert/strict";
import { test } from "node:test";
import type { WorkspaceId } from "@omp-studio/client-contract";
import type { HostGitService } from "@omp-studio/host-client-api";
import type { WorkspaceRegistry } from "@omp-studio/studio-host";
import { DesktopGitLabService } from "../src/gitlab-service.js";
import { HostProcessError, HostProcessRunner, type ProcessRunOptions } from "../src/git-process.js";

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
