import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { I18nProvider } from "../i18n";
import { PreviewModeProvider } from "../preview/PreviewContext";
import { projectTaskDockFiles, splitTaskDockFileName, TaskProgressDock } from "./TaskProgressDock";
import { collectLatestTodos } from "./todoState";
import { collectTurnFileChanges } from "./turnChanges";
import { splitDisplayPath } from "./filePathMeta";
import type { AssistantSegment, ToolView } from "./conversationViewModel";

const initialUrl = window.location.href;
beforeEach(() => { vi.spyOn(document, "hidden", "get").mockReturnValue(false); });
afterEach(() => { cleanup(); vi.restoreAllMocks(); localStorage.clear(); window.history.replaceState({}, "", initialUrl); });
const batch = (tool: ToolView): AssistantSegment[] => [{ type: "batch", key: "tools", tools: [tool] }];
const changedFile = (path: string) => ({ path, ...splitDisplayPath(path), add: 1, del: 0 });

function todo(status: "blocked" | "pending", failed = false): ToolView {
  return {
    toolCallId: "todo", toolName: "todo", status: failed ? "failed" : "succeeded",
    arguments: { op: "view", phases: [{ name: "History", tasks: [{ content: "Resume old work", status: "blocked" }] }] },
    result: { type: "toolResult", toolCallId: "todo", isError: failed, data: { op: "view", phases: [{ name: "History", tasks: [{ content: "Resume old work", status }] }] } },
  };
}

it("keeps old blocked todos read-only and lets the native restored pending snapshot replace them without accepting a failed update", () => {
  const old = collectLatestTodos(batch(todo("blocked")));
  const restored = collectLatestTodos(batch(todo("pending")));
  const mounted = render(<I18nProvider forcedLanguage="zh"><TaskProgressDock todos={old} files={[]} /></I18nProvider>);
  fireEvent.click(screen.getByRole("button", { name: /展开任务与文件修改/ }));
  expect(screen.getByText("旧记录")).toBeTruthy();
  expect(screen.getByText(/原生恢复会将其转为待办/)).toBeTruthy();
  expect(screen.queryByRole("checkbox")).toBeNull();
  expect(restored[0]?.status).toBe("pending");
  mounted.rerender(<I18nProvider forcedLanguage="zh"><TaskProgressDock todos={restored} files={[]} /></I18nProvider>);
  expect(screen.queryByText("旧记录")).toBeNull();
  expect(screen.queryByText(/阻塞状态仅供回看/)).toBeNull();
  expect(screen.getByText("Resume old work")).toBeTruthy();
  const afterFailed = collectLatestTodos([...batch(todo("pending")), ...batch(todo("blocked", true))]);
  expect(afterFailed[0]?.status).toBe("pending");
});

it("shows only confirmed-applied files and a partial warning, while native empty error results create no dock", () => {
  const partial: ToolView = {
    toolCallId: "edit", toolName: "edit", status: "failed", arguments: { path: "src/input.ts", diff: "+1|not written" },
    result: { type: "toolResult", toolCallId: "edit", isError: true, data: { perFileResults: [
      { path: "src/applied.ts", diff: "-1|old\n+1|new" },
      { path: "src/rejected.ts", isError: true, diff: "+1|not written" },
    ] } },
  };
  const onOpen = vi.fn();
  const mounted = render(<I18nProvider forcedLanguage="zh"><TaskProgressDock todos={[]} files={collectTurnFileChanges(batch(partial))} onOpen={onOpen} /></I18nProvider>);
  fireEvent.click(screen.getByRole("button", { name: /1 个文件已更改.*部分编辑/ }));
  const files = screen.getByRole("region", { name: "文件修改" });
  expect(within(files).getByText(/仅显示已确认落盘的文件/)).toBeTruthy();
  expect(within(files).queryByRole("button", { name: /rejected\.ts|input\.ts/ })).toBeNull();
  fireEvent.click(within(files).getByRole("button", { name: "打开 src/applied.ts" }));
  expect(onOpen).toHaveBeenCalledWith("src/applied.ts");
  const empty: ToolView = { ...partial, result: { type: "toolResult", toolCallId: "edit", isError: true, data: { perFileResults: [] } } };
  mounted.rerender(<I18nProvider forcedLanguage="zh"><TaskProgressDock todos={[]} files={collectTurnFileChanges(batch(empty))} /></I18nProvider>);
  expect(screen.queryByRole("button")).toBeNull();
});

it("marks=off hides only demo chrome while retaining the partial warning and ordinary file-open labels", () => {
  window.history.replaceState({}, "", "/?preview=1&marks=off");
  const onOpen = vi.fn();
  render(<I18nProvider forcedLanguage="zh"><PreviewModeProvider switchEnabled><TaskProgressDock todos={[]} demo files={[
    { path: "src/applied.ts", name: "applied.ts", dir: "src/", add: 1, del: 1, partial: true },
  ]} onOpen={onOpen} /></PreviewModeProvider></I18nProvider>);
  expect(screen.queryByText("演示")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: /部分编辑/ }));
  expect(screen.getByText(/部分编辑未应用/)).toBeTruthy();
  expect(screen.getByRole("button", { name: "打开 src/applied.ts" }).getAttribute("data-tip")).toBe("src/applied.ts");
  expect(screen.queryByText("演示")).toBeNull();
  expect(onOpen).not.toHaveBeenCalled();
});

it.each([false, true])("shows an external worktree and updates the expanded dock on language changes (demo=%s)", (demo) => {
  const root = "C:/Users/123/.codex/worktrees/omp-1943-integration";
  const relative = "packages/coding-agent/src/studio/services/options.ts";
  const originalPath = `${root}/${relative}`.replaceAll("/", "\\");
  const files = [changedFile(originalPath)];
  const onOpen = vi.fn();
  const view = (language: "zh" | "en") => (
    <I18nProvider forcedLanguage={language}>
      <TaskProgressDock todos={[]} files={files} workspaceRoot="D:/Project/omp-studio" demo={demo} onOpen={onOpen} />
    </I18nProvider>
  );

  const mounted = render(view("zh"));
  fireEvent.click(screen.getByRole("button", { name: /展开任务与文件修改/ }));
  const scope = screen.getByText("工作树").closest(".task-dock-scope");
  expect(scope?.textContent).toBe("工作树·omp-1943-integration");
  expect(scope?.getAttribute("data-tip")).toBe(root);

  const zhLabel = `打开 ${originalPath}${demo ? "（演示）" : ""}`;
  const file = screen.getByRole("button", { name: zhLabel });
  expect(file.querySelector(".task-dock-file-name")?.textContent).toBe("options.ts");
  expect(within(file).getByText("packages/coding-agent/src/studio/services")).toBeTruthy();
  expect(file.getAttribute("data-tip")).toBe(`${relative}${demo ? "（演示）" : ""}`);

  mounted.rerender(view("en"));
  expect(screen.getByText("Worktree").closest(".task-dock-scope")).toBe(scope);
  expect(screen.getByRole("button", { name: `Open ${originalPath}${demo ? " (Demo)" : ""}` })).toBe(file);
  expect(file.getAttribute("data-tip")).toBe(`${relative}${demo ? " (Demo)" : ""}`);
  mounted.rerender(view("zh"));
  expect(screen.getByText("工作树").closest(".task-dock-scope")).toBe(scope);
  expect(file.getAttribute("data-tip")).toBe(`${relative}${demo ? "（演示）" : ""}`);
  fireEvent.click(screen.getByRole("button", { name: zhLabel }));
  expect(onOpen).toHaveBeenCalledWith(originalPath);
});

it("displays workspace-relative directories and omits the scope bar for workspace files", () => {
  const path = "d:/Project/omp-studio/apps/renderer/index.html";
  render(<I18nProvider forcedLanguage="en">
    <TaskProgressDock todos={[]} files={[changedFile(path), changedFile("README.md")]}
      workspaceRoot={"D:\\Project\\omp-studio\\"} />
  </I18nProvider>);

  fireEvent.click(screen.getByRole("button", { name: /expand tasks and file changes/ }));
  const section = screen.getByRole("region", { name: "File changes" });
  const file = within(section).getByRole("button", { name: `Open ${path}` });
  expect(within(file).getByText("apps/renderer")).toBeTruthy();
  expect(file.getAttribute("data-tip")).toBe("apps/renderer/index.html");
  expect(section.querySelector(".task-dock-scope")).toBeNull();
});

it("extracts a shared external parent by path segments and keeps distinct paths in mixed lists", () => {
  const shared = "D:/work/app2";
  const first = changedFile(`${shared}/one/a.ts`);
  const second = changedFile("d:/work/app2/b.ts/");
  const worktree = changedFile("C:/Users/123/.omp/worktrees/feature/src/c.ts");
  const folder = projectTaskDockFiles([first, second], "D:/work/app");
  expect(folder.scope).toEqual({ kind: "folder", label: shared, rootPath: shared });
  expect(folder.rows.map(({ dir, tipPath }) => [dir, tipPath])).toEqual([["one", "one/a.ts"], ["", "b.ts"]]);

  const mixed = projectTaskDockFiles([changedFile("D:/work/app/src/d.ts"), first, worktree], "D:/work/app");
  expect(mixed.scope).toBeUndefined();
  expect(mixed.rows.map(({ dir, tipPath }) => [dir, tipPath])).toEqual([
    ["src", "src/d.ts"],
    [`${shared}/one`, first.path],
    ["feature/src", worktree.path],
  ]);
  expect(projectTaskDockFiles([changedFile("/Users/one/a.ts"), changedFile("/Users/two/b.ts")]).scope).toBeUndefined();
  expect(projectTaskDockFiles([changedFile("C:/one/a.ts"), changedFile("C:/two/b.ts")]).scope).toBeUndefined();
  expect(projectTaskDockFiles([changedFile("C:/work/app/a.ts"), changedFile("D:/work/app/b.ts")]).scope).toBeUndefined();
  const unix = projectTaskDockFiles([changedFile("/opt/build/one/a.ts"), changedFile("/opt/build/two/b.ts")]);
  expect(unix.scope).toEqual({ kind: "folder", label: "/opt/build", rootPath: "/opt/build" });
});

it("shares one worktree root across files, including root files, unless it is the active workspace", () => {
  const root = "/repo/.git/worktrees/feature";
  const files = [changedFile(`${root}/src/options.ts`), changedFile(`${root}/.gitignore`)];
  const external = projectTaskDockFiles(files);
  expect(external.scope).toEqual({ kind: "worktree", label: "feature", rootPath: root });
  expect(external.rows.map(({ dir, tipPath }) => [dir, tipPath])).toEqual([["src", "src/options.ts"], ["", ".gitignore"]]);
  expect(projectTaskDockFiles(files, `${root}/`).scope).toBeUndefined();
});

it("keeps the final extension and treats leading or trailing dots as part of the name", () => {
  expect(splitTaskDockFileName("TaskProgressDock.test.tsx")).toEqual({ stem: "TaskProgressDock.test", ext: ".tsx" });
  expect(splitTaskDockFileName(".gitignore")).toEqual({ stem: ".gitignore", ext: "" });
  expect(splitTaskDockFileName("Makefile")).toEqual({ stem: "Makefile", ext: "" });
  expect(splitTaskDockFileName("trailing.")).toEqual({ stem: "trailing.", ext: "" });
});
