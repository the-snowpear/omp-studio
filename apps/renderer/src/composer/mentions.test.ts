import { describe, expect, it, vi } from "vitest";

import type { ClientEvent, StudioClient, WorkspaceId } from "@omp-studio/client-contract";

import {
  createWorkspaceFileIndex,
  followWorkspaceFileIndex,
  filterMentions,
  loadAbsoluteFileMentions,
  loadMentions,
  previewMentions,
  type WorkspaceEntry,
} from "./mentions";

describe("filterMentions", () => {
  it("matches label, name and detail", () => {
    const items = [
      { kind: "skill" as const, id: "a", label: "commit-msg", name: "commit-msg", detail: "Conventional Commits" },
      { kind: "skill" as const, id: "b", label: "oss-audit", name: "oss-audit", detail: "license check" },
    ];
    expect(filterMentions(items, "commit").map((item) => item.name)).toEqual(["commit-msg"]);
    expect(filterMentions(items, "license").map((item) => item.name)).toEqual(["oss-audit"]);
  });
});

it("uses global skills for a cold composer and only Runtime skills for a bound session", async () => {
  const query = vi.fn(async (name: string) => name === "skills.get"
    ? { skills: [{ name: "global-review", enabled: true }] } : { agents: [] });
  const command = vi.fn(async () => ({ requestId: "skills" }));
  const client = { query, command, getState: () => ({ commands: {
    skills: { status: "completed", result: { result: { skills: [{ name: "runtime-review" }] } } },
  } }) } as unknown as StudioClient;
  expect((await loadMentions(client, "@", "review")).map(row => row.name)).toEqual(["global-review"]);
  query.mockClear();
  expect((await loadMentions(client, "@", "review", undefined, "saved")).map(row => row.name)).toEqual(["runtime-review"]);
  expect((await loadMentions(client, "@", "skill:review", undefined, "saved")).map(row => row.name)).toEqual(["runtime-review"]);
  expect(command).toHaveBeenCalledWith("session.skills.list", { sessionId: "saved" });
  expect(query).not.toHaveBeenCalledWith("skills.get", {});
});

it("shows enabled subagent roles beyond the mixed menu limit in the subagent tab", async () => {
  const agents = Array.from({ length: 16 }, (_, i) => ({ name: `role-${i}`, disabled: i === 0 }));
  const client = { query: async () => ({ agents }) } as unknown as StudioClient;
  const roles = await loadMentions(client, "@", "agent:");
  expect(roles.map(item => item.name)).toEqual(agents.slice(1).map(agent => agent.name));
});

it("filters workspace paths separately when a role has the same name", async () => {
  const client = { query: async () => ({ agents: [{ name: "review" }] }) } as unknown as StudioClient;
  const files = createWorkspaceFileIndex(async () => [{ name: "review.ts", path: "review.ts", type: "file" }]);
  expect((await loadMentions(client, "@", "file:review", files)).map(item => item.label)).toEqual(["review.ts"]);
  expect((await loadMentions(client, "@", "agent:review", files)).map(item => item.label)).toEqual(["review"]);
});

describe("previewMentions", () => {
  it("does not treat / as a skill mention; @ lists agents plus workspace paths", async () => {
    expect((await previewMentions("/", "commit"))).toEqual([]);
    expect((await previewMentions("@", "review")).some((item) => item.name === "code-reviewer")).toBe(true);
    const kinds = new Set((await previewMentions("@", "")).map((item) => item.kind));
    expect(kinds.has("agent")).toBe(true);
    expect(kinds.has("file")).toBe(true);
    expect(kinds.has("dir")).toBe(true);
    expect(kinds.has("skill")).toBe(false);
  });

  it("includes matching skills only after the user types a query", async () => {
    expect((await previewMentions("@", "commit")).some((item) => item.name === "commit-msg")).toBe(true);
  });
});

const TREE: Record<string, WorkspaceEntry[]> = {
  "": [
    { type: "dir", name: "apps", path: "apps" },
    { type: "dir", name: "node_modules", path: "node_modules" },
    { type: "file", name: "package.json", path: "package.json" },
  ],
  apps: [{ type: "dir", name: "renderer", path: "apps/renderer" }],
  "apps/renderer": [
    { type: "file", name: "App.tsx", path: "apps/renderer/App.tsx" },
    { type: "file", name: "appendix.md", path: "apps/renderer/appendix.md" },
  ],
  node_modules: [{ type: "file", name: "index.js", path: "node_modules/index.js" }],
};

function lister() {
  return vi.fn(async (path?: string) => TREE[path ?? ""] ?? []);
}

describe("createWorkspaceFileIndex", () => {
  it("finds nested files and folders, ranking basename prefixes first", async () => {
    const index = createWorkspaceFileIndex(lister());

    const hits = await index.search("app");

    expect(hits.map((item) => item.path)).toEqual([
      "apps",
      "apps/renderer/App.tsx",
      "apps/renderer/appendix.md",
      // Basename misses, matched only through the parent path, so it sorts last.
      "apps/renderer",
    ]);
    expect(hits[0]?.kind).toBe("dir");
    expect(hits[1]?.kind).toBe("file");
  });

  it("keeps generated directories and their contents out of the index", async () => {
    const index = createWorkspaceFileIndex(lister());

    expect(await index.search("index.js")).toEqual([]);
    expect(await index.search("node_modules")).toEqual([]);
  });

  it("carries the parent path as detail so truncated capsules stay identifiable", async () => {
    const index = createWorkspaceFileIndex(lister());

    const [hit] = await index.search("App.tsx");

    expect(hit?.label).toBe("App.tsx");
    expect(hit?.detail).toBe("apps/renderer/App.tsx");
  });

  it("lists a directory directly when the query holds a path", async () => {
    const list = lister();
    const index = createWorkspaceFileIndex(list);

    const hits = await index.search("apps/renderer/appe");

    expect(hits.map((item) => item.path)).toEqual(["apps/renderer/appendix.md"]);
    expect(list).toHaveBeenCalledWith("apps/renderer");
  });

  it("reuses one walk across keystrokes", async () => {
    const list = lister();
    const index = createWorkspaceFileIndex(list);

    await index.search("a");
    await index.search("ap");
    await index.search("app");

    const roots = list.mock.calls.filter(([path]) => path === undefined);
    expect(roots).toHaveLength(1);
  });

  it("refreshes created and deleted files after a workspace change notification", async () => {
    let rows: WorkspaceEntry[] = [{ type: "file", name: "old.ts", path: "old.ts" }];
    const list = vi.fn(async () => rows);
    const index = createWorkspaceFileIndex(list);
    let notify!: (event: ClientEvent) => void;
    const unsubscribe = vi.fn();
    const stop = followWorkspaceFileIndex({ subscribe: (_scope, listener) => { notify = listener; return unsubscribe; } }, "workspace" as WorkspaceId, index);
    expect((await index.search("old")).map(item => item.path)).toEqual(["old.ts"]);
    rows = [{ type: "file", name: "new.ts", path: "new.ts" }];
    notify({ kind: "git.repository.changed", repository: { workspaceId: "workspace" } } as ClientEvent);
    expect((await index.search("new")).map(item => item.path)).toEqual(["new.ts"]);
    expect(await index.search("old")).toEqual([]);
    stop();
    expect(unsubscribe).toHaveBeenCalledOnce();
  });

  it("refreshes non-Git folders after a short cache expiry", async () => {
    let now = 0;
    const clock = vi.spyOn(Date, "now").mockImplementation(() => now);
    try {
      let rows: WorkspaceEntry[] = [{ type: "file", name: "old.ts", path: "old.ts" }];
      const index = createWorkspaceFileIndex(async () => rows);
      await index.search("old");
      rows = [{ type: "file", name: "new.ts", path: "new.ts" }];
      expect(await index.search("new")).toEqual([]);
      now = 6_000;
      expect((await index.search("new")).map(item => item.path)).toEqual(["new.ts"]);
      expect(await index.search("old")).toEqual([]);
    } finally { clock.mockRestore(); }
  });

  it("retries a directory read after a temporary failure", async () => {
    const list = vi.fn().mockRejectedValueOnce(new Error("temporarily offline")).mockResolvedValue([{ type: "file", name: "new.ts", path: "new.ts" }]);
    const index = createWorkspaceFileIndex(list);
    expect(await index.search("new")).toEqual([]);
    expect((await index.search("new")).map(item => item.path)).toEqual(["new.ts"]);
    expect(list).toHaveBeenCalledTimes(2);
  });
});

function fakeModelMentionClient(
  available: Array<{ selector: string; name: string }> | Error,
): { client: StudioClient; calls: () => number } {
  const commands: Record<string, unknown> = {};
  let calls = 0;
  const client = {
    async command(commandName: string, _input: unknown) {
      calls += 1;
      if (available instanceof Error) throw available;
      const requestId = `req-${calls}`;
      commands[requestId] = {
        requestId,
        commandName,
        status: "completed",
        observedAt: "2026-09-19T00:00:00.000Z",
        result: { snapshot: {}, result: { available } },
      };
      return { requestId };
    },
    getState: () => ({ commands }),
    subscribe() {
      return () => {};
    },
    async query() {
      throw new Error("unused");
    },
    async bootstrap() {
      throw new Error("unused");
    },
    async close() {
      throw new Error("unused");
    },
  };
  return { client: client as unknown as StudioClient, calls: () => calls };
}

describe("loadMentions model triggers", () => {
  const available = [
    { selector: "openai/gpt-5", name: "GPT-5" },
    { selector: "anthropic/claude-opus", name: "Claude Opus" },
  ];

  it("fetches ^ candidates once per client and filters locally per keystroke", async () => {
    const { client, calls } = fakeModelMentionClient(available);

    const all = await loadMentions(client, "^", "");
    const narrowed = await loadMentions(client, "^", "claude");

    expect(calls()).toBe(1);
    expect(all.map((item) => item.name)).toEqual(["openai/gpt-5", "anthropic/claude-opus"]);
    expect(all[0]?.label).toBe("GPT-5");
    expect(narrowed.map((item) => item.name)).toEqual(["anthropic/claude-opus"]);
    expect(narrowed[0]?.kind).toBe("model");
  });

  it("caches a failing ^ fetch briefly instead of firing one command per keystroke", async () => {
    const { client, calls } = fakeModelMentionClient(new Error("unknown operation"));

    await expect(loadMentions(client, "^", "g")).rejects.toThrow("unknown operation");
    await expect(loadMentions(client, "^", "gp")).rejects.toThrow("unknown operation");

    expect(calls()).toBe(1);
  });
});


it("completes Chat file references from only the typed absolute directory", async () => {
  const list = vi.fn(async () => [
    { name: "Report 2026.pdf", type: "file" as const, path: "D:/Research files/Report 2026.pdf" },
    { name: "Reports", type: "dir" as const, path: "D:/Research files/Reports" },
    { name: "other.docx", type: "file" as const, path: "D:/Research files/other.docx" },
  ]);
  expect(await loadAbsoluteFileMentions("Research files/Rep", list)).toEqual([]);
  expect(list).not.toHaveBeenCalled();
  const candidates = await loadAbsoluteFileMentions('"D:/Research files/Rep', list);
  expect(list).toHaveBeenCalledWith("D:/Research files/");
  expect(await loadAbsoluteFileMentions('"~/Research files/Rep', list)).toEqual(candidates);
  expect(list).toHaveBeenLastCalledWith("~/Research files/");
  expect(candidates).toMatchObject([
    { kind: "file", path: "D:/Research files/Report 2026.pdf" },
    { kind: "dir", appendSpace: false, insertText: '@"D:/Research files/Reports/' },
  ]);
});
