import { useState } from "react";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { GitHubItem, StudioClient, WorkspaceId } from "@omp-studio/client-contract";
import { I18nProvider } from "../i18n";
import { PreviewModeProvider } from "../preview/PreviewContext";
import { previewGithubSource } from "../preview/githubPreview";
import { GitHubPanel } from "./GitHubPanel";
import { GitQuickCard } from "./GitQuickCard";
import { GitWorkspaceProvider, useGitWorkspace } from "./GitWorkspaceContext";

afterEach(() => { cleanup(); window.history.replaceState({}, "", "/"); localStorage.clear(); });

function realGithubClient() {
  const state = { authenticated: true, ready: false, revision: 0, receiptError: "", headOid: "preview-head-44" };
  const command = vi.fn(async (_name: string, _input: unknown) => ({ requestId: "github-action" }));
  const updateItem = (item: GitHubItem) => item.number === 44 ? { ...item, title: `${state.ready ? "Ready" : "Draft"} model hub v${state.revision}`, draft: !state.ready, headOid: state.headOid } : item;
  const query = vi.fn(async (name, input) => {
    if (name === "git.repository.get") return { workspaceId: input.workspaceId, isRepository: true, branch: "feat/model-hub", headOid: "local-head", changes: [], ahead: 0, behind: 0 };
    if (name === "github.auth.get") return { available: true, authenticated: state.authenticated, host: "github.com" };
    if (name === "github.items.list") {
      const page = await previewGithubSource.query("github.items.list", input);
      return { ...page, items: page.items.map(updateItem) };
    }
    if (name === "github.items.get") {
      const detail = await previewGithubSource.query("github.items.get", input);
      return { ...detail, item: updateItem(detail.item) };
    }
    if (name === "github.pr.files") return { ...await previewGithubSource.query("github.pr.files", input), headOid: state.headOid };
    if (name === "github.pr.diff") return { ...await previewGithubSource.query("github.pr.diff", input), headOid: state.headOid };
    return previewGithubSource.query(name, input);
  });
  const client = { query, command, subscribe: vi.fn(() => () => {}), getState: () => ({ commands: {
    "github-action": state.receiptError ? { status: "failed", error: { message: state.receiptError } } : { status: "completed", result: { message: "Completed" } },
  } }) } as unknown as StudioClient;
  return { client, query, command, state };
}

async function selectUpstream() {
  fireEvent.click(await screen.findByRole("combobox", { name: "Remote repository" }));
  fireEvent.click(await screen.findByRole("option", { name: "upstream/omp-studio · upstream" }));
}

it("previews PR discussion and selected diffs as a reference without invoking the real client", async () => {
  window.history.replaceState({}, "", "/?preview=1");
  const client = { query: vi.fn(), command: vi.fn() } as unknown as StudioClient;
  const insert = vi.fn();
  render(<I18nProvider forcedLanguage="en"><PreviewModeProvider><GitHubPanel client={client} kind="pr" onReference={insert} /></PreviewModeProvider></I18nProvider>);
  fireEvent.click(await screen.findByText("Fix Mermaid theme switching and add regression test"));
  fireEvent.click(await screen.findByRole("tab", { name: "Discussion (2)" }));
  expect(screen.getByText("components/MermaidBlock.tsx:146")).toBeTruthy();
  fireEvent.click(screen.getByRole("tab", { name: "Files" }));
  fireEvent.click(await screen.findByRole("button", { name: /components\/MermaidBlock.tsx/ }));
  const checkbox = await screen.findByLabelText("Include this file diff in the reference");
  expect((checkbox as HTMLInputElement).checked).toBe(false);
  fireEvent.click(checkbox);
  fireEvent.click(screen.getByRole("button", { name: "Add to composer" }));
  await waitFor(() => expect(insert).toHaveBeenCalledTimes(1));
  expect(insert.mock.calls[0]![0]).toMatchObject({ repository: { remote: "origin" }, item: { number: 47 }, comments: expect.any(Array), diffs: [expect.objectContaining({ path: "components/MermaidBlock.tsx" })] });
  expect(client.query).not.toHaveBeenCalled(); expect(client.command).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Back to list" }));
  expect(screen.getByText("Fix Mermaid theme switching and add regression test")).toBeTruthy();
});

it("queries only the selected repository and preserves a loaded list when selecting details", async () => {
  const query = vi.fn((name, input) => previewGithubSource.query(name, input));
  const client = { query, command: vi.fn() } as unknown as StudioClient;
  render(<I18nProvider forcedLanguage="en"><GitHubPanel client={client} workspaceId={"workspace" as WorkspaceId} kind="issue" onReference={vi.fn()} /></I18nProvider>);
  fireEvent.click(await screen.findByText("切换主题后 Mermaid 图表没有更新"));
  await screen.findByRole("button", { name: "Add to composer" });
  expect(query.mock.calls.filter(([name]) => name === "github.items.list")).toHaveLength(1);
  fireEvent.click(screen.getByRole("combobox", { name: "Remote repository" }));
  fireEvent.click(await screen.findByRole("option", { name: "upstream/omp-studio · upstream" }));
  await waitFor(() => expect(query).toHaveBeenCalledWith("github.items.list", expect.objectContaining({ remote: "upstream" })));
  expect(client.command).not.toHaveBeenCalled();
});

it("shows the host's bounded diff search reason instead of claiming no patch exists", async () => {
  const reason = "The diff file search reached its page limit before finding this file. Open it on GitHub.";
  const query = vi.fn((name, input) => name === "github.pr.diff"
    ? Promise.resolve({ path: input.path, headOid: input.headOid, patch: "", unavailableReason: reason })
    : previewGithubSource.query(name, input));
  const client = { query, command: vi.fn() } as unknown as StudioClient;
  render(<I18nProvider forcedLanguage="en"><GitHubPanel client={client} workspaceId={"workspace" as WorkspaceId} kind="pr" onReference={vi.fn()} /></I18nProvider>);
  fireEvent.click(await screen.findByText("修复 Mermaid 主题切换并补充回归验证"));
  fireEvent.click(await screen.findByRole("tab", { name: "Files" }));
  fireEvent.click(await screen.findByRole("button", { name: /components\/MermaidBlock.tsx/ }));
  expect(await screen.findByText(reason)).toBeTruthy();
  expect(screen.queryByLabelText("Include this file diff in the reference")).toBeNull();
});

it("refreshes a standalone non-origin action without a shared provider", async () => {
  const { client, command, state } = realGithubClient();
  const workspaceId = "github-standalone-action" as WorkspaceId;
  command.mockImplementation(async () => { state.ready = true; state.revision++; return { requestId: "github-action" }; });
  render(<I18nProvider forcedLanguage="en"><GitHubPanel client={client} workspaceId={workspaceId} kind="pr" onReference={vi.fn()} /></I18nProvider>);
  await selectUpstream();
  fireEvent.click(await screen.findByRole("button", { name: /Draft model hub v0.*#44/ }));
  fireEvent.click(await screen.findByRole("button", { name: "Mark ready" }));
  await screen.findByRole("heading", { name: "Ready model hub v1" });
  expect(command).toHaveBeenCalledWith("github.execute", { workspaceId, remote: "upstream", operation: { kind: "pr.ready", number: 44 } });
});

it("keeps preview PR actions local even inside the shared provider", async () => {
  window.history.replaceState({}, "", "/?preview=1&marks=off");
  const client = { query: vi.fn(), command: vi.fn() } as unknown as StudioClient;
  function Revision() { return <output aria-label="GitHub revision">{useGitWorkspace().githubRevision}</output>; }
  render(<I18nProvider forcedLanguage="en"><PreviewModeProvider><GitWorkspaceProvider client={client}>
    <Revision /><GitHubPanel client={client} kind="pr" onReference={vi.fn()} />
  </GitWorkspaceProvider></PreviewModeProvider></I18nProvider>);
  fireEvent.click(await screen.findByRole("button", { name: /Refine model and MCP entry points.*#44/ }));
  fireEvent.click(await screen.findByRole("button", { name: "Mark ready" }));
  expect(await screen.findByRole("button", { name: "Merge" })).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Mark ready" })).toBeNull();
  expect(screen.getByRole("status", { name: "GitHub revision" }).textContent).toBe("0");
  expect(client.query).not.toHaveBeenCalled(); expect(client.command).not.toHaveBeenCalled();
});

it("does not insert a late reference from the repository the user has left", async () => {
  let release!: (value: Awaited<ReturnType<typeof previewGithubSource.query<"github.items.get">>>) => void;
  const delayed = new Promise<Awaited<ReturnType<typeof previewGithubSource.query<"github.items.get">>>>(resolve => { release = resolve; });
  const query = vi.fn((name, input) => name === "github.items.get" && input.remote === "origin" ? delayed : previewGithubSource.query(name, input));
  const client = { query, command: vi.fn() } as unknown as StudioClient;
  const insert = vi.fn();
  const workspaceId = "workspace" as WorkspaceId;
  render(<I18nProvider forcedLanguage="en"><GitHubPanel client={client} workspaceId={workspaceId} kind="issue" onReference={insert} /></I18nProvider>);
  fireEvent.click(await screen.findByRole("button", { name: "Add to composer #42" }));
  fireEvent.click(screen.getByRole("combobox", { name: "Remote repository" }));
  fireEvent.click(await screen.findByRole("option", { name: "upstream/omp-studio · upstream" }));
  await waitFor(() => expect(query).toHaveBeenCalledWith("github.items.list", expect.objectContaining({ remote: "upstream" })));
  release(await previewGithubSource.query("github.items.get", { workspaceId, remote: "origin", kind: "issue", number: 42 }));
  await waitFor(() => expect((screen.getByRole("button", { name: "Add to composer #42" }) as HTMLButtonElement).disabled).toBe(false));
  expect(insert).not.toHaveBeenCalled();
});

it("runs non-origin PR actions through the shared owner and refreshes both views without losing filters or file choices", async () => {
  const { client, query, command, state } = realGithubClient();
  const workspaceId = "github-shared-ready" as WorkspaceId;
  let finish!: () => void;
  command.mockImplementationOnce(() => new Promise(resolve => { finish = () => { state.ready = true; state.revision++; resolve({ requestId: "github-action" }); }; }));
  command.mockImplementation(async () => { state.revision++; return { requestId: "github-action" }; });
  function OtherAction() {
    const shared = useGitWorkspace();
    return <button onClick={() => void shared.executeGithub({ kind: "pr.comment", number: 44, body: "updated elsewhere" }, "upstream")}>Update shared PR</button>;
  }
  render(<I18nProvider forcedLanguage="en"><GitWorkspaceProvider client={client} workspaceId={workspaceId}>
    <OtherAction /><GitQuickCard client={client} workspaceId={workspaceId} visible worktrees={null} onOpen={vi.fn()} onReference={vi.fn()} onCommitReference={vi.fn()} />
    <GitHubPanel client={client} workspaceId={workspaceId} kind="pr" onReference={vi.fn()} />
  </GitWorkspaceProvider></I18nProvider>);
  const card = within(screen.getByRole("region", { name: "Git quick card" }));
  await card.findByRole("button", { name: /#44.*Draft model hub v0/ });
  await selectUpstream();
  await waitFor(() => expect(query).toHaveBeenCalledWith("github.items.list", expect.objectContaining({ remote: "upstream", search: "head:feat/model-hub" })));
  const panel = document.querySelector(".github-panel") as HTMLElement;
  const full = within(panel);
  const search = full.getByRole("textbox", { name: "Search title, number or content" });
  fireEvent.change(search, { target: { value: "44" } });
  fireEvent.click(full.getByRole("button", { name: "Search title, number or content" }));
  const label = full.getByRole("textbox", { name: "Label" });
  fireEvent.change(label, { target: { value: "enhancement" } }); fireEvent.blur(label);
  await waitFor(() => expect(query).toHaveBeenCalledWith("github.items.list", expect.objectContaining({ remote: "upstream", search: "44", label: "enhancement" })));
  fireEvent.change(search, { target: { value: "unfinished search draft" } });
  fireEvent.click(await full.findByRole("button", { name: /Draft model hub v0.*#44/ }));
  fireEvent.click(await full.findByRole("tab", { name: "Files" }));
  fireEvent.click(await full.findByRole("button", { name: /components\/MermaidBlock.tsx/ }));
  fireEvent.click(await full.findByRole("checkbox", { name: "Include this file diff in the reference" }));
  const authReads = query.mock.calls.filter(([name]) => name === "github.auth.get").length;
  fireEvent.click(full.getByRole("button", { name: "Mark ready" }));
  await waitFor(() => expect(command).toHaveBeenCalledWith("github.execute", { workspaceId, remote: "upstream", operation: { kind: "pr.ready", number: 44 } }));
  expect((full.getByRole("button", { name: "Checkout" }) as HTMLButtonElement).disabled).toBe(true);
  await act(async () => { finish(); });
  await full.findByRole("heading", { name: "Ready model hub v1" });
  await card.findByRole("button", { name: /#44.*Ready model hub v1/ });
  expect((full.getByRole("textbox", { name: "Search title, number or content" }) as HTMLInputElement).value).toBe("unfinished search draft");
  expect((full.getByRole("textbox", { name: "Label" }) as HTMLInputElement).value).toBe("enhancement");
  expect(full.getByRole("tab", { name: "Files" }).getAttribute("aria-selected")).toBe("true");
  expect((full.getByRole("checkbox", { name: "Include this file diff in the reference" }) as HTMLInputElement).checked).toBe(true);
  expect(query.mock.calls.filter(([name]) => name === "github.auth.get").length).toBeGreaterThan(authReads);
  expect((full.getByRole("button", { name: "Checkout" }) as HTMLButtonElement).disabled).toBe(false);
  fireEvent.click(screen.getByRole("button", { name: "Update shared PR" }));
  await full.findByRole("heading", { name: "Ready model hub v2" });
  expect((full.getByRole("textbox", { name: "Search title, number or content" }) as HTMLInputElement).value).toBe("unfinished search draft");
  expect(full.getByRole("tab", { name: "Files" }).getAttribute("aria-selected")).toBe("true");
  expect((full.getByRole("checkbox", { name: "Include this file diff in the reference" }) as HTMLInputElement).checked).toBe(true);
  state.headOid = "new-pr-head";
  fireEvent.click(screen.getByRole("button", { name: "Update shared PR" }));
  await full.findByRole("heading", { name: "Ready model hub v3" });
  expect(full.getByRole("tab", { name: "Files" }).getAttribute("aria-selected")).toBe("true");
  expect((await full.findByRole("button", { name: /components\/MermaidBlock.tsx/ })).getAttribute("aria-expanded")).toBe("false");
  expect(full.queryByRole("checkbox", { name: "Include this file diff in the reference" })).toBeNull();
  expect(query).toHaveBeenCalledWith("github.pr.files", { workspaceId, remote: "upstream", number: 44, headOid: "new-pr-head", page: 1 });
});

it("shares non-origin login completion with the quick card and keeps sign-in busy until the receipt", async () => {
  const { client, query, command, state } = realGithubClient();
  state.authenticated = false;
  const workspaceId = "github-shared-login" as WorkspaceId;
  let finish!: () => void;
  command.mockImplementationOnce(() => new Promise(resolve => { finish = () => { state.authenticated = true; resolve({ requestId: "github-action" }); }; }));
  render(<I18nProvider forcedLanguage="en"><GitWorkspaceProvider client={client} workspaceId={workspaceId}>
    <GitQuickCard client={client} workspaceId={workspaceId} visible worktrees={null} onOpen={vi.fn()} onReference={vi.fn()} onCommitReference={vi.fn()} />
    <GitHubPanel client={client} workspaceId={workspaceId} kind="pr" onReference={vi.fn()} />
  </GitWorkspaceProvider></I18nProvider>);
  await selectUpstream();
  await waitFor(() => expect(query).toHaveBeenCalledWith("github.auth.get", { workspaceId, remote: "upstream" }));
  const button = await screen.findByRole("button", { name: "Sign in to GitHub" });
  fireEvent.click(button);
  expect((button as HTMLButtonElement).disabled).toBe(true);
  expect(command).toHaveBeenCalledWith("github.execute", { workspaceId, remote: "upstream", operation: { kind: "auth.login", host: "github.com" } });
  await act(async () => { finish(); });
  await within(screen.getByRole("region", { name: "Git quick card" })).findByRole("button", { name: /#44.*Draft model hub v0/ });
  expect(await screen.findByRole("textbox", { name: "Search title, number or content" })).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Sign in to GitHub" })).toBeNull();
});

it("keeps shared receipt errors visible and does not treat a locked no-op as a completed action", async () => {
  const { client, query, command, state } = realGithubClient();
  const workspaceId = "github-shared-failure" as WorkspaceId;
  let finishGit!: () => void;
  command.mockImplementation(async (name: string) => name === "git.execute" ? new Promise(resolve => { finishGit = () => resolve({ requestId: "github-action" }); }) : { requestId: "github-action" });
  function CompetingAction() {
    const shared = useGitWorkspace();
    const [blocked, setBlocked] = useState(false);
    return <><button onClick={() => {
      void shared.execute({ kind: "stage", paths: ["src/a.ts"] });
      void shared.executeGithub({ kind: "pr.ready", number: 44 }, "upstream").then(result => setBlocked(!result.completed));
    }}>Competing actions</button><output aria-label="Blocked action">{String(blocked)}</output><output aria-label="GitHub revision">{shared.githubRevision}</output></>;
  }
  render(<I18nProvider forcedLanguage="en"><GitWorkspaceProvider client={client} workspaceId={workspaceId}>
    <CompetingAction /><GitHubPanel client={client} workspaceId={workspaceId} kind="pr" onReference={vi.fn()} />
  </GitWorkspaceProvider></I18nProvider>);
  await selectUpstream();
  fireEvent.click(await screen.findByRole("button", { name: /Draft model hub v0.*#44/ }));
  await screen.findByRole("button", { name: "Mark ready" });
  const githubReads = () => query.mock.calls.filter(([name]) => name.startsWith("github.")).length;
  const reads = githubReads();
  state.receiptError = "PR_HEAD_CHANGED: cannot mark this PR ready";
  fireEvent.click(screen.getByRole("button", { name: "Mark ready" }));
  await screen.findByRole("alert");
  expect(screen.getByRole("alert").textContent).toContain("This PR has new commits.");
  await waitFor(() => expect((screen.getByRole("button", { name: "Mark ready" }) as HTMLButtonElement).disabled).toBe(false));
  expect(screen.getByRole("status", { name: "GitHub revision" }).textContent).toBe("0");
  expect(githubReads()).toBe(reads);
  state.receiptError = "";
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "Competing actions" }));
    fireEvent.click(screen.getByRole("button", { name: "Mark ready" }));
  });
  await waitFor(() => expect(screen.getByRole("status", { name: "Blocked action" }).textContent).toBe("true"));
  expect(screen.getByRole("alert").textContent).toContain("This PR has new commits.");
  expect(command.mock.calls.filter(([name]) => name === "github.execute")).toHaveLength(1);
  expect((screen.getByRole("button", { name: "Mark ready" }) as HTMLButtonElement).disabled).toBe(true);
  await act(async () => { finishGit(); });
  await waitFor(() => expect((screen.getByRole("button", { name: "Mark ready" }) as HTMLButtonElement).disabled).toBe(false));
  expect(screen.getByRole("status", { name: "GitHub revision" }).textContent).toBe("0");
  expect(screen.getByRole("alert").textContent).toContain("This PR has new commits.");
  expect(githubReads()).toBe(reads);
});

it("does not leak a failed shared action into the remote the user selected later", async () => {
  const { client, command } = realGithubClient();
  const workspaceId = "github-shared-stale-action" as WorkspaceId;
  let reject!: (cause: Error) => void;
  command.mockImplementationOnce(() => new Promise((_resolve, fail) => { reject = fail; }));
  render(<I18nProvider forcedLanguage="en"><GitWorkspaceProvider client={client} workspaceId={workspaceId}>
    <GitHubPanel client={client} workspaceId={workspaceId} kind="pr" onReference={vi.fn()} />
  </GitWorkspaceProvider></I18nProvider>);
  await selectUpstream();
  fireEvent.click(await screen.findByRole("button", { name: /Draft model hub v0.*#44/ }));
  fireEvent.click(await screen.findByRole("button", { name: "Mark ready" }));
  fireEvent.click(screen.getByRole("combobox", { name: "Remote repository" }));
  fireEvent.click(await screen.findByRole("option", { name: "studio/omp-studio · origin" }));
  fireEvent.click(await screen.findByRole("button", { name: /Draft model hub v0.*#44/ }));
  await screen.findByRole("heading", { name: "Draft model hub v0" });
  await act(async () => { reject(Error("failure from upstream")); });
  await waitFor(() => expect((screen.getByRole("button", { name: "Mark ready" }) as HTMLButtonElement).disabled).toBe(false));
  expect(screen.queryByRole("alert")).toBeNull();
  expect(command).toHaveBeenCalledWith("github.execute", { workspaceId, remote: "upstream", operation: { kind: "pr.ready", number: 44 } });
});

it("clears stale auth errors when switching to a workspace with no GitHub remote and omits empty remote on execute", async () => {
  const { client, query, command } = realGithubClient();
  query.mockImplementation(async (name, input) => {
    if (name === "git.repository.get") return { workspaceId: input.workspaceId, isRepository: true, branch: "main", headOid: "head", changes: [], ahead: 0, behind: 0 };
    if (name === "github.repositories.list") {
      return input.workspaceId === "ws-no-remote"
        ? { workspaceId: input.workspaceId, repositories: [] }
        : previewGithubSource.query(name, input);
    }
    if (name === "github.auth.get") throw new Error("gh auth failed");
    return previewGithubSource.query(name, input);
  });
  function ExecuteEmptyRemote() {
    const shared = useGitWorkspace();
    return <button onClick={() => void shared.executeGithub({ kind: "auth.login", host: "github.com" }, "")}>Login empty remote</button>;
  }
  const view = (workspaceId: WorkspaceId) => (
    <I18nProvider forcedLanguage="en">
      <GitWorkspaceProvider client={client} workspaceId={workspaceId}>
        <ExecuteEmptyRemote />
        <GitHubPanel client={client} workspaceId={workspaceId} kind="pr" onReference={vi.fn()} />
      </GitWorkspaceProvider>
    </I18nProvider>
  );
  const { rerender } = render(view("ws-with-auth-error" as WorkspaceId));
  expect((await screen.findByRole("alert")).textContent).toContain("gh auth failed");

  rerender(view("ws-no-remote" as WorkspaceId));
  await screen.findByText("This project has no GitHub remote.");
  expect(screen.queryByRole("alert")).toBeNull();

  fireEvent.click(screen.getByRole("button", { name: "Login empty remote" }));
  await waitFor(() => expect(command).toHaveBeenCalledWith("github.execute", {
    workspaceId: "ws-no-remote",
    operation: { kind: "auth.login", host: "github.com" },
  }));
});

