/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { I18nProvider } from "../i18n";
import { WorktreeLaunchCard, type WorktreeLaunchState } from "./WorktreeLaunchCard";

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

const launch: WorktreeLaunchState = {
  phase: "checking-out",
  phases: ["preparing", "checking-out"],
  startedAt: 1000,
  project: "studio",
  sourceBranch: "main",
  base: { kind: "remote", name: "origin/develop", expectedOid: "a1b2c3d4".repeat(5) },
  branch: "wt/task",
  directory: "/projects/studio/.worktrees/wt-task",
  keepChanges: false,
};

function setup(initial: WorktreeLaunchState = launch) {
  const actions = { onCancel: vi.fn(), onContinueHere: vi.fn(), onProceed: vi.fn(), onRetry: vi.fn() };
  const card = (state: WorktreeLaunchState, language: "en" | "zh" = "en") => (
    <I18nProvider forcedLanguage={language}><WorktreeLaunchCard {...actions} state={state} /></I18nProvider>
  );
  const view = render(card(initial));
  return { ...actions, update: (state: WorktreeLaunchState, language?: "en" | "zh") => view.rerender(card(state, language)) };
}

const button = (name: string) => screen.getByRole("button", { name });

it("only exposes percentages for measured work, including zero and non-100 totals", () => {
  const { update } = setup();
  const bar = () => screen.getByRole("progressbar", { name: "Checking out files" });
  expect(bar().hasAttribute("aria-valuenow")).toBe(false);
  update({ ...launch, completed: 28, total: 100 });
  expect(bar().getAttribute("aria-valuenow")).toBe("28");
  expect(screen.getByText("28%")).toBeTruthy();
  update({ ...launch, completed: 0, total: 4 });
  expect(bar().getAttribute("aria-valuenow")).toBe("0");
  update({ ...launch, completed: 3, total: 4 });
  expect(bar().getAttribute("aria-valuenow")).toBe("75");
  update({ ...launch, completed: 3 });
  expect(bar().hasAttribute("aria-valuenow")).toBe(false);
  expect(screen.queryByText(/%$/)).toBeNull();
  update({ ...launch, completed: 0, total: 0 });
  expect(bar().hasAttribute("aria-valuenow")).toBe(false);
});

it("uses the original start time without putting elapsed time or progress in the phase announcement", () => {
  vi.useFakeTimers();
  vi.setSystemTime(60000);
  const { update } = setup();
  const status = () => screen.getByRole("status").textContent;
  const initial = status();
  expect(initial).toContain("Checking out files");
  expect(screen.getByRole("timer").textContent).toBe("59s");
  act(() => vi.advanceTimersByTime(2000));
  update({ ...launch, completed: 28, total: 100 });
  expect(screen.getByRole("timer").textContent).toBe("1m 01s");
  expect(status()).toBe(initial);
  update({ ...launch, phase: "opening-session" });
  expect(status()).toContain("Opening session");
});

it("expands only visited steps and keeps the selected base and copy setting through language switches", () => {
  const state: WorktreeLaunchState = {
    ...launch, phase: "registering", phases: ["preparing", "checking-out", "created", "registering"],
  };
  const { update } = setup(state);
  expect(screen.getByText("Worktree created")).toBeTruthy();
  expect(screen.queryByText("Checking out files")).toBeNull();
  expect(screen.queryByText("origin/develop")).toBeNull();
  update(state, "zh");
  fireEvent.click(button("更多详情"));
  expect(screen.getByText("准备工作区")).toBeTruthy();
  update(state, "en");
  expect(button("Hide details").getAttribute("aria-expanded")).toBe("true");
  expect(screen.getByText("Checking out files")).toBeTruthy();
  expect(screen.queryByText("Running setup hook")).toBeNull();
  expect(screen.getByText("origin/develop")).toBeTruthy();
  expect(screen.getByText("a1b2c3d")).toBeTruthy();
  expect(screen.getByText("wt/task")).toBeTruthy();
  expect(screen.getByText(launch.directory!)).toBeTruthy();
  expect(screen.getByText("No")).toBeTruthy();
  update(state, "zh");
  expect(screen.getByText("复制未提交的修改")).toBeTruthy();
  fireEvent.click(button("收起详情"));
  expect(screen.queryByText("origin/develop")).toBeNull();
});

it("requires explicit confirmation for the source checkout, not the worktree base or destination", () => {
  const { onContinueHere, onCancel } = setup();
  const trigger = button("Continue without worktree");
  fireEvent.click(trigger);
  const dialog = screen.getByRole("dialog");
  expect(within(dialog).getByText("studio")).toBeTruthy();
  expect(within(dialog).getByText("main")).toBeTruthy();
  expect(dialog.textContent).not.toMatch(/origin\/develop|wt\/task/);
  expect(document.activeElement).toBe(button("Back"));
  fireEvent.keyDown(button("Back"), { key: "Escape" });
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(document.activeElement).toBe(trigger);
  fireEvent.click(trigger);
  fireEvent.click(button("Back"));
  expect(onContinueHere).not.toHaveBeenCalled();
  expect(onCancel).not.toHaveBeenCalled();
  fireEvent.click(trigger);
  fireEvent.click(button("Confirm and continue here"));
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(onContinueHere).toHaveBeenCalledTimes(1);
  expect(onCancel).not.toHaveBeenCalled();
});

it("invalidates an open confirmation when the source or launch changes", () => {
  const { update, onContinueHere } = setup();
  fireEvent.click(button("Continue without worktree"));
  const detached = { ...launch, sourceBranch: "981afde" };
  update(detached);
  expect(screen.queryByRole("dialog")).toBeNull();
  fireEvent.click(button("Continue without worktree"));
  expect(within(screen.getByRole("dialog")).getByText("981afde")).toBeTruthy();
  update({ ...detached, startedAt: 2000 });
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(onContinueHere).not.toHaveBeenCalled();
});

it("shows the short HEAD commit for a detached checkout and dismisses a native cancel without switching", () => {
  const { onContinueHere } = setup({ ...launch, sourceBranch: "HEAD", base: { kind: "head", expectedOid: "cf3ea47a".repeat(8) } });
  fireEvent.click(button("Continue without worktree"));
  const dialog = screen.getByRole("dialog");
  expect(within(dialog).getByText("cf3ea47")).toBeTruthy();
  fireEvent(dialog, new Event("cancel", { cancelable: true }));
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(onContinueHere).not.toHaveBeenCalled();
});

it("removes launch actions while cancellation settles and preserves the retained directory", () => {
  const { update, onCancel } = setup();
  fireEvent.click(button("Cancel"));
  expect(onCancel).toHaveBeenCalledTimes(1);
  update({ ...launch, phase: "cancelling", completed: 28, total: 100 });
  expect(screen.getByRole("progressbar").hasAttribute("aria-valuenow")).toBe(false);
  expect(screen.queryByRole("button", { name: "Cancel" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Continue without worktree" })).toBeNull();
  update({ ...launch, phase: "cancelled" });
  expect(screen.queryByRole("progressbar")).toBeNull();
  expect(screen.getByText(/worktree manager/)).toBeTruthy();
  fireEvent.click(button("More details"));
  expect(screen.getByText(launch.directory!)).toBeTruthy();
});

it("separates opening retries from hook warnings and stops the clock while waiting for recovery", () => {
  vi.useFakeTimers();
  vi.setSystemTime(6000);
  const { update, onProceed, onRetry } = setup({ ...launch, phase: "failed", error: "Workspace offline" });
  expect(screen.getByRole("alert").textContent).toContain("Workspace offline");
  expect(screen.queryByRole("progressbar")).toBeNull();
  act(() => vi.advanceTimersByTime(5000));
  expect(screen.getByRole("timer").textContent).toBe("5s");
  expect(screen.queryByRole("button", { name: "Continue conversation" })).toBeNull();
  fireEvent.click(button("Retry opening"));
  expect(onRetry).toHaveBeenCalledTimes(1);
  update({ ...launch, phase: "warning", hook: {
    state: "warning", startedAt: 2000, finishedAt: 3200, durationMs: 1200, warnings: ["Setup exited with code 1"],
    refreshed: { skillsCount: 3, commandsCount: 7, addedSkills: [], addedCommands: [], removedSkills: [], removedCommands: [] },
  } });
  expect(screen.queryByRole("button", { name: "Retry opening" })).toBeNull();
  fireEvent.click(button("View details"));
  expect(screen.getByText("post-checkout")).toBeTruthy();
  expect(screen.getByText(/1\.2 s/)).toBeTruthy();
  expect(screen.getByText("3 skills · 7 commands")).toBeTruthy();
  expect(screen.getByText("Setup exited with code 1")).toBeTruthy();
  expect(onProceed).not.toHaveBeenCalled();
  fireEvent.click(button("Continue conversation"));
  expect(onProceed).toHaveBeenCalledTimes(1);
  expect(onRetry).toHaveBeenCalledTimes(1);
});

it("preserves a previously failed attempt when showing an opening retry", () => {
  setup({ ...launch, phase: "opening-session", phases: ["opening-session", "failed", "opening-session"] });
  expect(screen.getByText("Worktree setup failed")).toBeTruthy();
  expect(screen.queryByRole("alert")).toBeNull();
  fireEvent.click(button("More details"));
  expect(screen.getAllByText("Opening session")).toHaveLength(2);
  expect(screen.queryByRole("button", { name: "Retry opening" })).toBeNull();
});

it("does not assume success or offer unprovided recovery actions when the hook result is missing", () => {
  render(<I18nProvider forcedLanguage="en"><WorktreeLaunchCard state={{ ...launch, phase: "warning" }} /></I18nProvider>);
  expect(screen.getByText("Setup result unknown")).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Continue conversation" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Continue without worktree" })).toBeNull();
  expect(screen.queryByRole("progressbar")).toBeNull();
});

it("collapses immediately on success and cannot accept a pending fallback afterwards", () => {
  const { update, onContinueHere } = setup();
  fireEvent.click(button("Continue without worktree"));
  update({ ...launch, phase: "ready" });
  expect(screen.getByRole("status").textContent).toBe("Worktree ready · wt/task");
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(screen.queryByRole("button")).toBeNull();
  expect(screen.queryByRole("progressbar")).toBeNull();
  expect(screen.queryByRole("timer")).toBeNull();
  expect(onContinueHere).not.toHaveBeenCalled();
});
