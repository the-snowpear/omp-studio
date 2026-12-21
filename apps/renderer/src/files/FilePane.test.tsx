import { useEffect } from "react";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { StudioClient, WorkspaceFileInfo } from "@omp-studio/client-contract";
import { I18nProvider } from "../i18n";
import type { FilePanelDescriptor } from "../dock/types";
import { PreviewSurface } from "../preview/PreviewContext";
import FilePane from "./FilePane";
import { replaceDraft } from "../test/fileDraft";
import { FileDocument } from "./fileDocuments";

const viewer = vi.hoisted(() => ({ start: vi.fn(), stop: vi.fn() }));
vi.mock("./PdfPane", () => ({ default: ({ url }: { url: string }) => { useEffect(() => { viewer.start(); return () => viewer.stop(); }, []); return <div data-testid="pdf-view">{url}</div>; } }));
vi.mock("./FileTextEditor", () => ({ default: ({ gitMarks }: { gitMarks?: { additions: number } }) => <div data-testid="text-view" data-git-additions={gitMarks?.additions ?? 0} /> }));
beforeEach(() => { vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} }); viewer.start.mockClear(); viewer.stop.mockClear(); });
afterEach(() => { cleanup(); vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

function setup(path = "report.pdf", preview = false) {
  let visibility: DocumentVisibilityState = "visible";
  vi.spyOn(document, "visibilityState", "get").mockImplementation(() => visibility);
  const file: WorkspaceFileInfo = { workspaceId: "workspace" as WorkspaceFileInfo["workspaceId"], id: "pdf", path, name: path, mime: path.endsWith("webm") ? "video/webm" : path.endsWith("pdf") ? "application/pdf" : "text/plain", size: 128, version: "v1", writable: true };
  const query = vi.fn(async (_name?: string, _input?: unknown): Promise<unknown> => file), client = { query } as unknown as StudioClient;
  const session = new FileDocument(file, async () => client, preview), setVisible = vi.spyOn(session, "setVisible");
  const open = vi.fn(async () => ({ id: "lease", url: "omp-file://viewer/lease", file })), release = vi.fn(async () => {});
  vi.stubGlobal("ompStudioChrome", { files: { open, release } });
  const descriptor: FilePanelDescriptor = { targetId: null, workspaceId: "workspace", path: file.path, fileId: file.id, title: file.name, scope: "conversation" };
  const onViewState = vi.fn();
  const pane = (visible: boolean, language: "zh" | "en" = "zh") => <I18nProvider forcedLanguage={language}><PreviewSurface preview={preview}><FilePane id="file-view:pdf" descriptor={descriptor} session={session} visible={visible} onSettings={() => {}} onViewState={onViewState} /></PreviewSurface></I18nProvider>;
  return { pane, descriptor, session, query, open, release, setVisible, onViewState, hideDocument: () => { visibility = "hidden"; document.dispatchEvent(new Event("visibilitychange")); } };
}

it.each([
  { cause: {}, zh: "无法读取或保存文件", en: "Unable to read or save file" },
  { cause: "EACCES /demo/a.txt", zh: "EACCES /demo/a.txt", en: "EACCES /demo/a.txt" },
  { cause: { message: "Permission denied: 项目/a.txt" }, zh: "Permission denied: 项目/a.txt", en: "Permission denied: 项目/a.txt" },
])("refreshes the error label without rereading the document ($zh)", async ({ cause, zh, en }) => {
  const source = setup("a.txt");
  const file = source.session.getSnapshot().file;
  source.query.mockImplementation(async name => {
    if (name === "workspace.file.readText") throw cause;
    return name === "git.repository.summary" ? { isRepository: false } : file;
  });
  const view = render(source.pane(true));
  await screen.findByText(zh);
  view.rerender(source.pane(true, "en"));
  expect(screen.getByText(en)).toBeTruthy();
  view.rerender(source.pane(true));
  expect(screen.getByText(zh)).toBeTruthy();
  expect(source.query.mock.calls.filter(([name]) => name === "workspace.file.readText")).toHaveLength(1);
  view.unmount(); source.session.dispose();
});

it("updates the missing desktop channel message in place without acquiring a file lease", async () => {
  const source = setup();
  vi.stubGlobal("ompStudioChrome", {});
  const view = render(source.pane(true));
  await screen.findByText("此连接没有桌面文件资源通道");
  view.rerender(source.pane(true, "en"));
  expect(screen.getByText("Desktop file resource channel unavailable on this connection")).toBeTruthy();
  view.rerender(source.pane(true));
  expect(screen.getByText("此连接没有桌面文件资源通道")).toBeTruthy();
  expect(source.open).not.toHaveBeenCalled();
  view.unmount(); source.session.dispose();
});

it("updates a preview Markdown fixture with the mounted language while retaining the file", async () => {
  const source = setup("docs/README.md", true), view = render(source.pane(true));
  await screen.findByRole("heading", { name: "文件窗口" });
  const fileId = source.session.getSnapshot().file.id;
  view.rerender(source.pane(true, "en"));
  await screen.findByRole("heading", { name: "File windows" });
  view.rerender(source.pane(true));
  await screen.findByRole("heading", { name: "文件窗口" });
  expect(source.session.getSnapshot().file.id).toBe(fileId);
  expect(source.query).not.toHaveBeenCalled();
  view.unmount(); source.session.dispose();
});

it("expires a demo comparison on a second disk edit and reloads the explicitly saved draft", async () => {
  const source = setup("src/main.ts", true), view = render(source.pane(true));
  const click = (name: string) => fireEvent.click(screen.getByText(name));
  await screen.findByTestId("text-view");
  act(() => replaceDraft(source.session, "draft"));
  const simulate = () => {
    fireEvent.click(screen.getByRole("button", { name: "更多操作" }));
    click("演示磁盘变更");
  };
  simulate();
  click("比较");
  expect(await screen.findByText("demo-2")).toBeTruthy();
  click("用草稿覆盖");
  expect(screen.getByText("确认覆盖")).toBeTruthy();
  simulate();
  expect(screen.queryByText("确认覆盖")).toBeNull();
  expect(screen.getByText("demo-2")).toBeTruthy();
  view.rerender(source.pane(true, "en"));
  expect(screen.getByText(/Comparison out of date/)).toBeTruthy();
  view.rerender(source.pane(true));
  click("更新比较");
  expect(await screen.findByText("demo-3")).toBeTruthy();
  click("用草稿覆盖"); click("确认覆盖");
  await waitFor(() => expect(source.session.getSnapshot().dirty).toBe(false));
  await act(() => source.session.load());
  expect(source.session.getSnapshot().text).toBe("draft");
  expect(source.query).not.toHaveBeenCalled();
  view.unmount(); source.session.dispose();
});

it("recovers an unknown demo save by reading its disk once the connection returns", async () => {
  const source = setup("lost-receipt.ts", true), view = render(source.pane(true));
  await screen.findByTestId("text-view");
  act(() => replaceDraft(source.session, "submitted"));
  await act(async () => { await source.session.save(); });
  expect(source.session.getSnapshot().verifying).toBe(true);
  expect(screen.getByText(/演示保存回执丢失/)).toBeTruthy();
  view.rerender(source.pane(true, "en"));
  expect(screen.getByText(/Simulated loss of the save receipt/)).toBeTruthy();
  expect(source.session.getSnapshot()).toMatchObject({ verifying: true, text: "submitted" });
  view.rerender(source.pane(true));
  expect(screen.getByText(/演示保存回执丢失/)).toBeTruthy();
  fireEvent.click(screen.getByText("重新核对"));
  await waitFor(() => expect(source.session.getSnapshot()).toMatchObject({ verifying: false, dirty: false, text: "submitted" }));
  expect(source.query).not.toHaveBeenCalled();
  view.unmount(); source.session.dispose();
});

it("opens a Markdown fragment in preview and keeps the reading position through language changes", async () => {
  const source = setup("README.md"), file = source.session.getSnapshot().file;
  source.descriptor.fragment = "installation-1";
  source.descriptor.mode = "source";
  source.query.mockImplementation(async name => name === "workspace.file.readText"
    ? { file, text: "# Guide\n\n## Installation\n\nFirst section.\n\n## Installation\n\nSecond section.\n", encoding: "utf8", bom: false, lineEnding: "lf" }
    : name === "git.repository.summary" ? { isRepository: false } : file);
  const original = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "scrollIntoView"), scroll = vi.fn();
  Object.defineProperty(HTMLElement.prototype, "scrollIntoView", { configurable: true, value: scroll });
  const view = render(source.pane(true));
  try {
    await waitFor(() => expect(scroll).toHaveBeenCalledTimes(1));
    const sections = screen.getAllByRole("heading", { name: "Installation" });
    expect(scroll.mock.contexts[0]).toBe(sections[1]);
    expect(scroll).toHaveBeenCalledWith({ block: "start", behavior: "auto" });
    view.rerender(source.pane(true, "en"));
    expect(scroll).toHaveBeenCalledTimes(1);
    view.rerender(source.pane(true, "zh"));
    expect(scroll).toHaveBeenCalledTimes(1);
    source.descriptor.jump = 1;
    view.rerender(source.pane(true));
    await waitFor(() => expect(scroll).toHaveBeenCalledTimes(2));
  } finally {
    view.unmount(); source.session.dispose();
    if (original) Object.defineProperty(HTMLElement.prototype, "scrollIntoView", original);
    else delete (HTMLElement.prototype as Partial<HTMLElement>).scrollIntoView;
  }
});

it("releases hidden PDF views, stops their reads, and reopens them on reveal", async () => {
  const source = setup(), view = render(source.pane(true));
  await waitFor(() => expect(screen.getByTestId("pdf-view")).toBeTruthy());
  view.rerender(source.pane(false));
  expect(source.release).toHaveBeenCalledWith("lease"); expect(viewer.stop).toHaveBeenCalledTimes(1);
  expect(source.setVisible).toHaveBeenLastCalledWith("file-view:pdf", false);
  const reads = source.query.mock.calls.length;
  vi.useFakeTimers(); await act(async () => { await vi.advanceTimersByTimeAsync(8000); }); vi.useRealTimers();
  expect(source.query).toHaveBeenCalledTimes(reads); expect(source.open).toHaveBeenCalledTimes(1);
  view.rerender(source.pane(true));
  await waitFor(() => expect(source.open).toHaveBeenCalledTimes(2));
  view.unmount(); source.session.dispose();
});

it("retains the playback position when hiding a playing media preview", async () => {
  vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => {});
  const source = setup("clip.webm"), view = render(source.pane(true));
  await waitFor(() => expect(view.container.querySelector("video")).toBeTruthy());
  view.container.querySelector("video")!.currentTime = 12.5;
  view.rerender(source.pane(false));
  expect(source.onViewState).toHaveBeenCalledWith({ time: 12.5 }); expect(source.release).toHaveBeenCalledWith("lease");
  view.unmount(); source.session.dispose();
});

it("pauses background polling and releases a PDF lease when the native document is minimized", async () => {
  const source = setup(), view = render(source.pane(true));
  await waitFor(() => expect(screen.getByTestId("pdf-view")).toBeTruthy());
  act(source.hideDocument);
  expect(source.setVisible).toHaveBeenLastCalledWith("file-view:pdf", false);
  expect(source.release).toHaveBeenCalledWith("lease");
  expect(viewer.stop).toHaveBeenCalledTimes(1);
  view.rerender(source.pane(false));
  expect(source.release).toHaveBeenCalledTimes(1);
  expect(viewer.stop).toHaveBeenCalledTimes(1);
  view.unmount(); source.session.dispose();
});

it.each(["mode", "binary", "partial", "failed", "large"])("keeps a discoverable and localized Diff view for %s results", async kind => {
  const source = setup(kind === "binary" ? "report.pdf" : "notes.txt"), file = source.session.getSnapshot().file;
  source.query.mockImplementation(async name => {
    if (name === "workspace.file.readText") return { file, text: "draft", encoding: "utf8", bom: false, lineEnding: "lf" };
    if (name === "git.repository.summary") return { isRepository: true };
    if (name !== "git.diff.get") return file;
    if (kind === "failed") throw new Error("Permission denied");
    if (kind === "large") throw { code: "INTERNAL_ERROR", reason: "diffTooLarge", message: "large" };
    return { patch: kind === "mode" ? "old mode 100644\nnew mode 100755\n" : "@@ -1 +1 @@\n-old\n+new",
      binary: kind === "binary", truncated: kind === "partial" };
  });
  const view = render(source.pane(true));
  fireEvent.click(await screen.findByRole("radio", { name: "Diff" }));
  expect(await screen.findByText("暂存区 → 磁盘")).toBeTruthy();
  if (kind === "mode") expect(screen.getByText("new mode 100755")).toBeTruthy();
  if (kind === "binary") expect(screen.getByText(/二进制文件/)).toBeTruthy();
  if (kind === "partial") {
    expect(screen.getByText("new")).toBeTruthy();
    expect(view.container.querySelector(".file-delta")).toBeNull();
  }
  if (kind === "failed") expect(screen.getByText("Permission denied")).toBeTruthy();
  if (kind === "large") expect(screen.getByText(/2 MiB/)).toBeTruthy();
  view.rerender(source.pane(true, "en"));
  expect(screen.getByText("Index → Working tree")).toBeTruthy();
  if (kind === "failed" || kind === "large") expect(screen.getByRole("button", { name: "Retry" })).toBeTruthy();
  view.rerender(source.pane(true));
  expect(screen.getByText("暂存区 → 磁盘")).toBeTruthy();
  view.unmount(); source.session.dispose();
});

it.each([false, true])("chooses a language with the keyboard and manages project rules across mounted locales (preview %s)", async preview => {
  const source = setup("solve.m", preview), file = source.session.getSnapshot().file;
  source.query.mockImplementation(async name => name === "workspace.file.readText"
    ? { file, text: "solve(x)", encoding: "utf8", bom: false, lineEnding: "lf" }
    : name === "git.repository.summary" ? { isRepository: false } : file);
  const view = render(source.pane(true));
  await screen.findByTestId("text-view");
  act(() => replaceDraft(source.session, "my draft"));
  const menu = () => fireEvent.click(view.container.querySelector(".file-language-trigger")!);
  menu();
  const search = screen.getByRole("combobox", { name: "选择文件语言" });
  fireEvent.change(search, { target: { value: "octav" } });
  fireEvent.keyDown(search, { key: "Enter" });
  expect(source.session.language()).toBe("octave");
  menu();
  view.rerender(source.pane(true, "en"));
  expect(screen.getByRole("combobox", { name: "Select file language" })).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Associate *.m" }));
  expect(screen.getByText("*.m → Octave")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Apply rule" }));
  expect(source.session.language()).toBeUndefined();
  expect(view.container.querySelector(".file-language-trigger")!.textContent).toContain("Octave");
  view.rerender(source.pane(true));
  menu();
  fireEvent.click(screen.getByText("移除关联 *.m"));
  fireEvent.click(screen.getByText("确认移除"));
  expect(view.container.querySelector(".file-language-trigger")!.textContent).toContain("选择语言");
  expect(source.session.getSnapshot().text).toBe("my draft");
  if (preview) expect(source.query).not.toHaveBeenCalled();
  view.unmount(); source.session.dispose();
});

it("reads a file gutter diff using the repository path for a subdirectory workspace", async () => {
  const source = setup("notes.txt"), file = source.session.getSnapshot().file;
  source.query.mockImplementation(async (name, input) => {
    if (name === "workspace.file.inspect") return file;
    if (name === "workspace.file.readText") return { file, text: "source\n", encoding: "utf8", bom: false, lineEnding: "lf" };
    if (name === "git.repository.summary") return { workspaceId: "workspace", isRepository: true, workspacePrefix: "src", changedFiles: 1 };
    if (name === "git.diff.get") {
      const path = (input as { path: string }).path;
      return { path, binary: false, patch: path === "src/notes.txt" ? "@@ -1 +1,2 @@\n source\n+added\n" : "" };
    }
    throw new Error(`Unexpected query ${name}`);
  });
  const view = render(source.pane(true));
  await waitFor(() => expect(source.query).toHaveBeenCalledWith("git.diff.get", { workspaceId: "workspace", path: "src/notes.txt", target: "working" }));
  await waitFor(() => expect(screen.getByTestId("text-view").getAttribute("data-git-additions")).toBe("1"));
  const patches = () => source.query.mock.calls.filter(([name]) => name === "git.diff.get").length;
  const initialReads = patches();
  act(() => replaceDraft(source.session, "mine"));
  expect(patches()).toBe(initialReads);
  act(() => source.session.syncIdentity({ ...file, version: "v2" }));
  await waitFor(() => expect(patches()).toBe(initialReads + 1));
  expect(source.session.getSnapshot().text).toBe("mine");
  view.unmount(); source.session.dispose();
});
