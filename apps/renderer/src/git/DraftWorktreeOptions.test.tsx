import { useState } from "react";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { GitBranchRecord, GitRepositoryReadModel, StudioClient, WorkspaceId } from "@omp-studio/client-contract";
import type { DraftSessionPreset } from "../conversationWorkspace/model";
import { bindConnectionReads, secondaryRead } from "../conversationWorkspace/projectReads";
import { I18nProvider } from "../i18n";
import { PreviewSurface } from "../preview/PreviewContext";
import { previewWorktreeBranches } from "../preview/sessionWorktreesPreview";
import { WorkbenchBranchMenu } from "./WorkbenchBranchMenu";
import { useWorkbenchBranches } from "./useWorkbenchBranches";

const workspaceId = "draft-project" as WorkspaceId;
const records = previewWorktreeBranches("main");
const repository: GitRepositoryReadModel = {
  workspaceId, isRepository: true, branch: "main", headOid: records[0]!.headOid, detached: false,
  unborn: false, ahead: 0, behind: 0, stashCount: 0, changes: [],
};
const head = { kind: "head", expectedOid: repository.headOid };
const checkbox = () => screen.getByRole("menuitemcheckbox");
const more = () => screen.getByRole("menuitem", { name: "Worktree options" });
const copy = () => within(screen.getByRole("dialog")).getByRole("switch", { name: "Copy uncommitted changes" });
const escape = () => fireEvent.keyDown(document.activeElement!, { key: "Escape" });
const checked = (button: HTMLElement) => button.getAttribute("aria-checked");
const disabled = (button: HTMLElement) => (button as HTMLButtonElement).disabled;

afterEach(() => {
  cleanup();
  Reflect.deleteProperty(HTMLDialogElement.prototype, "showModal");
});

function mount({ preview = true, list = records, repo = repository, initial, bound = false, warmClient }: {
  preview?: boolean; list?: GitBranchRecord[]; repo?: GitRepositoryReadModel; initial?: DraftSessionPreset["worktree"]; bound?: boolean; warmClient?: StudioClient;
} = {}) {
  const query = vi.fn(async () => ({ workspaceId, branches: list }));
  const command = vi.fn(async () => ({ requestId: "switch" }));
  const client = warmClient ?? ({ query, command, getState: () => ({ commands: { switch: { status: "completed" } } }) } as unknown as StudioClient);
  const changed = vi.fn(), openGit = vi.fn();
  const git = { repository: repo, loading: false, refresh: vi.fn(async () => {}) };
  const owner = {};
  function Draft({ scope, starting, offline, visible }: { scope: object; starting: boolean; offline: boolean; visible: boolean }) {
    const [intent, setIntent] = useState(initial);
    const branches = useWorkbenchBranches({ client, scope, visible, sessionId: warmClient ? "warm" : undefined, gitWorkspaceId: preview ? undefined : workspaceId,
      realGit: git, preview, running: false, interactionPending: false });
    return <WorkbenchBranchMenu branches={branches} git={git} previewBranch={preview ? "main" : undefined} hasProject intent={intent}
      onIntentChange={bound ? undefined : value => { changed(value); setIntent(value); }} starting={starting} offline={offline}
      onOpen={vi.fn()} onOpenGit={openGit} />;
  }
  const view = ({ language = "en", scope = owner, offline = false, starting = false, visible = true }: {
    language?: "zh" | "en"; scope?: object; offline?: boolean; starting?: boolean; visible?: boolean;
  } = {}) => <I18nProvider forcedLanguage={language}><PreviewSurface preview={preview}>
    <Draft scope={scope} starting={starting} offline={offline} visible={visible} />
  </PreviewSurface></I18nProvider>;
  const app = render(view());
  const trigger = screen.getByRole("button");
  fireEvent.click(trigger);
  return { trigger, changed, openGit, query, command, view, rerender: app.rerender };
}

it("keeps the three footer actions together, with independent toggle, copy and Git targets", () => {
  const { trigger, changed, openGit, command, query } = mount();
  const menu = screen.getByRole("menu", { name: "Switch Branch" });
  const row = checkbox().parentElement!;
  expect(row.previousElementSibling?.classList.contains("menu-sep")).toBe(true);
  expect(row.parentElement).toBe(menu);
  expect(row.nextElementSibling).toBe(screen.getByRole("menuitem", { name: "New Branch…" }));
  const manage = screen.getByRole("menuitem", { name: "Branch Management (Git)" });
  expect(row.nextElementSibling?.nextElementSibling).toBe(manage);
  expect(manage.nextElementSibling).toBeNull();
  expect(checked(checkbox())).toBe("false");
  fireEvent.mouseEnter(more());
  expect(screen.queryByRole("dialog")).toBeNull();
  fireEvent.click(checkbox().querySelector(".switch")!);
  expect(changed).toHaveBeenCalledTimes(1);
  expect(changed).toHaveBeenCalledWith({ mode: "create", base: head, keepChanges: false });
  expect(screen.getByRole("menu", { name: "Select base branch" })).toBe(menu);
  expect(trigger.textContent).toContain("New worktree");
  expect(screen.queryByText("Copy uncommitted changes")).toBeNull();
  fireEvent.click(more());
  expect(changed).toHaveBeenCalledTimes(1);
  expect(document.activeElement).toBe(copy());
  fireEvent.click(copy());
  expect(changed).toHaveBeenLastCalledWith({ mode: "create", base: head, keepChanges: true });
  expect(checked(copy())).toBe("true");
  escape();
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(document.activeElement).toBe(more());
  fireEvent.click(more());
  expect(checked(copy())).toBe("true");
  fireEvent.click(more());
  expect(screen.queryByRole("dialog")).toBeNull();
  fireEvent.click(more());
  fireEvent.click(manage);
  expect(openGit).toHaveBeenCalledTimes(1);
  expect(screen.queryByRole("menu")).toBeNull();
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(query).not.toHaveBeenCalled();
  expect(command).not.toHaveBeenCalled();
});

it("returns keyboard focus one layer at a time and releases a popup on outside clicks and document changes", () => {
  const { trigger, changed, view, rerender } = mount();
  fireEvent.keyDown(screen.getByRole("menu"), { key: "Home" });
  expect(document.activeElement).toBe(checkbox());
  fireEvent.keyDown(checkbox(), { key: "ArrowDown" });
  expect(document.activeElement).toBe(more());
  fireEvent.click(more());
  expect(disabled(copy())).toBe(true);
  expect(document.activeElement).toBe(screen.getByRole("dialog"));
  expect(screen.getByText("Turn on Start in a new worktree first")).toBeTruthy();
  escape();
  expect(document.activeElement).toBe(more());
  escape();
  expect(document.activeElement).toBe(trigger);
  expect(screen.queryByRole("menu")).toBeNull();
  fireEvent.keyDown(trigger, { key: "ArrowUp" });
  expect(document.activeElement).toBe(screen.getByRole("menuitem", { name: "Branch Management (Git)" }));
  fireEvent.click(more());
  fireEvent.click(screen.getByRole("button", { name: "Close branch menu" }));
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(screen.queryByRole("menu")).toBeNull();
  fireEvent.click(trigger);
  fireEvent.click(more());
  rerender(view({ scope: {} }));
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(screen.queryByRole("menu")).toBeNull();
  fireEvent.click(trigger);
  fireEvent.click(more());
  rerender(view({ visible: false }));
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(changed).not.toHaveBeenCalled();
});

it("selects occupied and remote bases without checking out, and never silently restores copying", () => {
  const { trigger, changed, command, query } = mount();
  fireEvent.click(checkbox());
  fireEvent.click(more());
  fireEvent.click(copy());
  fireEvent.click(screen.getByRole("menuitem", { name: "origin/develop" }));
  expect(changed).toHaveBeenCalledTimes(3);
  expect(changed).toHaveBeenLastCalledWith({ mode: "create", base: { kind: "remote", name: "origin/develop", expectedOid: records[2]!.headOid }, keepChanges: false });
  expect(screen.queryByRole("menu")).toBeNull();
  expect(trigger.textContent).toContain("origin/develop");
  fireEvent.click(trigger);
  expect(screen.getByRole("menuitem", { name: "origin/develop" }).getAttribute("aria-current")).toBe("true");
  expect(screen.getByRole("menuitem", { name: /main.*Current/ }).hasAttribute("aria-current")).toBe(false);
  fireEvent.click(more());
  expect(checked(copy())).toBe("false");
  expect(disabled(copy())).toBe(true);
  expect(screen.getByText("Only available when starting from the current HEAD")).toBeTruthy();
  fireEvent.click(screen.getByRole("menuitem", { name: records[1]!.name }));
  expect(changed).toHaveBeenLastCalledWith({ mode: "create", base: { kind: "local", name: records[1]!.name, expectedOid: records[1]!.headOid }, keepChanges: false });
  fireEvent.click(trigger);
  fireEvent.click(screen.getByRole("menuitem", { name: /main.*Current/ }));
  fireEvent.click(trigger);
  fireEvent.click(more());
  expect(disabled(copy())).toBe(false);
  expect(checked(copy())).toBe("false");
  fireEvent.click(copy());
  fireEvent.click(screen.getByText("Start in a new worktree"));
  expect(changed).toHaveBeenLastCalledWith({ mode: "current" });
  expect(screen.queryByRole("dialog")).toBeNull();
  fireEvent.click(more());
  expect(disabled(copy())).toBe(true);
  expect(checked(copy())).toBe("false");
  expect(query).not.toHaveBeenCalled();
  expect(command).not.toHaveBeenCalled();
});

it("preserves a worktree name and copy choice across zh → en → zh and clears an explicit name without Git writes", () => {
  Object.defineProperty(HTMLDialogElement.prototype, "showModal", { configurable: true, value(this: HTMLDialogElement) { this.open = true; } });
  const { trigger, changed, view, rerender, command, query } = mount();
  rerender(view({ language: "zh" }));
  fireEvent.click(screen.getByRole("menuitemcheckbox", { name: "在新工作树中开始" }));
  fireEvent.click(screen.getByRole("menuitem", { name: "工作树选项" }));
  fireEvent.click(screen.getByRole("switch", { name: "复制未提交的修改" }));
  rerender(view());
  expect(checked(copy())).toBe("true");
  fireEvent.click(screen.getByRole("menuitem", { name: "New Branch…" }));
  const field = within(screen.getByRole("dialog", { name: "Worktree branch name" })).getByRole("textbox");
  fireEvent.change(field, { target: { value: "wt/保留" } });
  rerender(view({ language: "zh" }));
  expect(screen.getByRole("dialog", { name: "工作树分支名" })).toBeTruthy();
  expect(screen.getByDisplayValue("wt/保留")).toBe(field);
  fireEvent.click(screen.getByRole("button", { name: "确认" }));
  expect(changed).toHaveBeenLastCalledWith({ mode: "create", base: head, keepChanges: true, branch: "wt/保留" });
  fireEvent.click(trigger);
  fireEvent.click(screen.getByRole("menuitem", { name: "新建分支…" }));
  fireEvent.change(screen.getByDisplayValue("wt/保留"), { target: { value: "" } });
  fireEvent.click(screen.getByRole("button", { name: "确认" }));
  expect(changed).toHaveBeenLastCalledWith({ mode: "create", base: head, keepChanges: true });
  expect(query).not.toHaveBeenCalled();
  expect(command).not.toHaveBeenCalled();
});

it("uses full tracking ref names beyond the legacy display limit, preserving stale choices until explicitly reselected", async () => {
  const remote = { ...records[2]!, name: "remotes/origin/develop", refName: "origin/develop" };
  const list = [records[0]!, ...Array.from({ length: 16 }, (_, i) => ({ ...records[2]!, name: `origin/topic-${i}` })), remote];
  const { changed, command, query, trigger } = mount({ preview: false, list,
    initial: { mode: "create", branch: "wt/next", keepChanges: false, base: { kind: "local", name: "removed", expectedOid: "a".repeat(40) } } });
  expect(trigger.textContent).toContain("removed");
  const target = await screen.findByRole("menuitem", { name: remote.name });
  expect(changed).not.toHaveBeenCalled();
  fireEvent.click(target);
  expect(changed).toHaveBeenCalledWith({ mode: "create", branch: "wt/next", keepChanges: false,
    base: { kind: "remote", name: "origin/develop", expectedOid: remote.headOid } });
  expect(trigger.textContent).toContain(remote.name);
  expect(query.mock.calls).toEqual([["git.branches.list", { workspaceId }]]);
  expect(command).not.toHaveBeenCalled();
});

it("does not silently retarget a saved HEAD or copy files after HEAD moves", async () => {
  const { trigger, changed, command } = mount({ preview: false,
    initial: { mode: "create", base: { kind: "head", expectedOid: "c".repeat(40) }, keepChanges: true, branch: "wt/edit" } });
  const current = await screen.findByRole("menuitem", { name: /main.*Current/ });
  expect(trigger.textContent).toContain("cccccccc");
  expect(current.hasAttribute("aria-current")).toBe(false);
  fireEvent.click(more());
  expect(disabled(copy())).toBe(true);
  expect(changed).not.toHaveBeenCalled();
  fireEvent.click(current);
  expect(changed).toHaveBeenCalledWith({ mode: "create", base: head, keepChanges: false, branch: "wt/edit" });
  expect(command).not.toHaveBeenCalled();
});

it("allows returning to detached HEAD without carrying the previous copy choice", async () => {
  const { trigger, changed, command } = mount({ preview: false, repo: { ...repository, branch: "", detached: true }, list: records.slice(1),
    initial: { mode: "create", base: { kind: "remote", name: records[2]!.name, expectedOid: records[2]!.headOid }, keepChanges: false } });
  await screen.findByRole("menuitem", { name: "origin/develop" });
  fireEvent.click(screen.getByRole("menuitem", { name: /HEAD.*Current/ }));
  expect(trigger.textContent).toContain(repository.headOid!.slice(0, 8));
  expect(changed).toHaveBeenCalledWith({ mode: "create", base: head, keepChanges: false });
  expect(command).not.toHaveBeenCalled();
});

it.each([true, false])("preserves normal checkout behavior with worktrees off (bound=%s)", async bound => {
  const list = [...records, { ...records[0]!, name: "other", current: false }];
  const { command, changed } = mount({ preview: false, bound, list });
  const other = await screen.findByRole("menuitem", { name: "other" });
  if (bound) expect(screen.queryByRole("menuitemcheckbox")).toBeNull();
  else expect(checked(checkbox())).toBe("false");
  expect(disabled(screen.getByRole("menuitem", { name: /wt\/queue-recovery/ }))).toBe(true);
  expect(disabled(screen.getByRole("menuitem", { name: "origin/develop" }))).toBe(true);
  fireEvent.click(other);
  await waitFor(() => expect(command).toHaveBeenCalledWith("git.execute", { workspaceId, operation: { kind: "branch.switch", name: "other" } }));
  expect(changed).not.toHaveBeenCalled();
});

it("keeps immediate checkout in the existing branch dialog when worktree creation is off", async () => {
  Object.defineProperty(HTMLDialogElement.prototype, "showModal", { configurable: true, value(this: HTMLDialogElement) { this.open = true; } });
  const { changed, command } = mount({ preview: false });
  await screen.findByRole("menuitem", { name: "origin/develop" });
  fireEvent.click(screen.getByRole("menuitem", { name: "New Branch…" }));
  const dialog = within(screen.getByRole("dialog", { name: "Create and Checkout New Branch" }));
  const submit = dialog.getByRole("button", { name: "Create and switch" });
  expect(disabled(submit)).toBe(true);
  fireEvent.change(dialog.getByRole("textbox"), { target: { value: "feature/checkout" } });
  fireEvent.click(submit);
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(command).toHaveBeenCalledWith("git.execute", { workspaceId, operation: { kind: "branch.create", name: "feature/checkout", checkout: true } });
  expect(changed).not.toHaveBeenCalled();
});

it("shows a known create policy without writing a choice or starting Runtime, and allows an explicit opt-out", async () => {
  const query = vi.fn(async (name: string) => name === "settings.registry.read"
    ? { items: [{ id: "worktree.onStart", source: "global", effectiveValue: "create" }] }
    : { workspaceId, branches: [records[0]!] });
  const command = vi.fn();
  const client = { query, command, subscribe: () => () => {} } as unknown as StudioClient;
  bindConnectionReads(client, client);
  const source = secondaryRead(client, "settings.registry.read", { workspaceId, sessionId: "warm", locale: "zh" }, { sessionId: "warm" });
  await source.refresh();
  query.mockClear();
  const { changed, trigger } = mount({ preview: false, warmClient: client });
  await screen.findByRole("menuitem", { name: /main.*Current/ });
  expect(checked(checkbox())).toBe("true");
  expect(changed).not.toHaveBeenCalled();
  expect(screen.queryByText("Remote Branches")).toBeNull();
  expect(checkbox().parentElement?.previousElementSibling?.classList.contains("menu-sep")).toBe(true);
  fireEvent.click(checkbox());
  expect(changed).toHaveBeenCalledWith({ mode: "current" });
  escape();
  fireEvent.click(trigger);
  await screen.findByRole("menuitem", { name: /main.*Current/ });
  expect(checked(checkbox())).toBe("false");
  expect(query.mock.calls.every(([name]) => name === "git.branches.list")).toBe(true);
  expect(command).not.toHaveBeenCalled();
  source.invalidate();
});

it.each([false, true])("keeps the options explanation accessible without a usable HEAD (repository=%s)", async isRepository => {
  const { headOid, ...withoutHead } = repository;
  const { changed } = mount({ preview: false, repo: { ...withoutHead, isRepository, unborn: isRepository }, list: [] });
  if (isRepository) await screen.findByText("No local branches");
  expect(disabled(checkbox())).toBe(true);
  expect(checkbox().getAttribute("data-tip")).toBe(isRepository ? "The repository has no HEAD commit" : "Not a Git repository");
  fireEvent.click(more());
  expect(disabled(copy())).toBe(true);
  expect(changed).not.toHaveBeenCalled();
});

it("explains disabled startup choices without requiring cold Runtime capabilities", async () => {
  const { changed, rerender, view } = mount({ preview: false });
  await screen.findByRole("menuitem", { name: "origin/develop" });
  expect(disabled(checkbox())).toBe(false);
  expect(checkbox().getAttribute("data-tip")).toBe("Follows the startup setting");
  rerender(view({ offline: true }));
  expect(disabled(checkbox())).toBe(true);
  expect(checkbox().getAttribute("data-tip")).toContain("offline");
  rerender(view({ starting: true }));
  expect(disabled(checkbox())).toBe(true);
  fireEvent.click(checkbox());
  expect(changed).not.toHaveBeenCalled();
});
