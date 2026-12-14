import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { RepoPoolApi, RepoPoolEntry } from "../../../desktop/src/repo-pool-shared";
import { DockProvider } from "../dock/DockContext";
import { DockFloatingLayer } from "../dock/DockRegions";
import { I18nProvider } from "../i18n";
import { WORKBENCH_PANELS } from "../panels/registry";
import { PreviewSurface } from "../preview/PreviewContext";
import { gitClientDouble } from "../test/gitClientDouble";
import { ExplorerCloneInto } from "./ExplorerCloneInto";

const SSH = (name: string) => `ssh://git@git.example.invalid:2222/platform/${name}.git`;
const HTTP = (name: string) => `http://git.example.invalid/platform/${name}.git`;
const POOL: RepoPoolEntry[] = ["alpha", "bravo", "charlie", "delta"].map((name) => ({ id: name, name, urlSsh: SSH(name), urlHttp: HTTP(name) }));
const workspaceId = "workspace-1";

afterEach(() => { cleanup(); flush(); frame.clear(); globalThis.ompStudioRepoPool = undefined; vi.unstubAllGlobals(); vi.restoreAllMocks(); });

let frame = new Map<number, FrameRequestCallback>(), nextFrame = 0;
function flush() { act(() => { const batch = frame; frame = new Map(); batch.forEach(fn => fn(0)); }); }
function mount(element: React.ReactNode, preview = false) {
  vi.stubGlobal("requestAnimationFrame", (fn: FrameRequestCallback) => { const id = ++nextFrame; frame.set(id, fn); return id; });
  vi.stubGlobal("cancelAnimationFrame", (id: number) => { frame.delete(id); });
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockReturnValue(1200);
  vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockReturnValue(400);
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
    return this.classList.contains("adaptive-workbench") ? new DOMRect(0, 0, 1200, 800) : new DOMRect(0, 0, 600, 400);
  });
  const content = preview ? <PreviewSurface preview>{element}</PreviewSurface> : element;
  return render(<I18nProvider forcedLanguage="zh"><DockProvider definitions={WORKBENCH_PANELS}><div className="adaptive-workbench" />{content}<DockFloatingLayer /></DockProvider></I18nProvider>);
}

const button = (name: string) => screen.getByRole("button", { name }) as HTMLButtonElement;
/** 页脚按钮：弹窗标题栏也有一个「关闭」，同名时取最后一个。 */
const content = () => document.querySelector<HTMLElement>(".clone-into-content")!;
const footerButton = (name: string) => within(content()).getByRole("button", { name }) as HTMLButtonElement;
const textbox = (name: string) => screen.getByRole("textbox", { name }) as HTMLInputElement;
const picker = () => screen.getByRole("combobox", { name: "仓库" }) as HTMLInputElement;

/** 打开弹窗、手输一个地址，可带目录名和分支。 */
function submit(repository: string, folder = "", from = "", to = "") {
  fireEvent.click(button("克隆到此处"));
  flush(); flush();
  fireEvent.change(picker(), { target: { value: repository } });
  if (folder) fireEvent.change(textbox("目录名"), { target: { value: folder } });
  if (from) fireEvent.change(textbox("From 分支名"), { target: { value: from } });
  if (to) fireEvent.change(textbox("分支名"), { target: { value: to } });
  fireEvent.click(button("克隆"));
}

/** 打开弹窗并从仓库池勾选几个仓库。 */
async function pick(...names: string[]) {
  fireEvent.click(button("克隆到此处"));
  flush(); flush();
  fireEvent.focus(picker());
  const list = await screen.findByRole("listbox");
  for (const name of names) fireEvent.click(within(list).getByRole("option", { name: new RegExp(name) }));
}

function installPool() {
  globalThis.ompStudioRepoPool = {
    list: async () => POOL.map((entry) => ({ ...entry })),
    save: async () => { throw new Error("unused"); },
    remove: async () => undefined,
    importYaml: async () => ({ ok: false, cancelled: true }),
    exportYaml: async () => ({ ok: false, cancelled: true }),
    onChanged: () => () => undefined,
  } satisfies RepoPoolApi;
}

it("stays disabled until a project is selected", () => {
  mount(<ExplorerCloneInto client={gitClientDouble().client} workspaceId={undefined} parentPath={undefined} onCreated={() => {}} />);
  expect(button("克隆到此处").disabled).toBe(true);
});

it("clones into the selected folder, then refreshes the tree and follows the new directory", async () => {
  const { client, command, settle, listeners } = gitClientDouble();
  const onCreated = vi.fn(), onNotice = vi.fn();
  mount(<ExplorerCloneInto client={client} workspaceId={workspaceId} parentPath="libs" onCreated={onCreated} onNotice={onNotice} />);
  submit("https://example.invalid/acme/widgets.git");
  await vi.waitFor(() => expect(listeners.size).toBe(1));
  expect(command).toHaveBeenCalledWith("git.execute", {
    workspaceId, operation: { kind: "cloneInto", url: "https://example.invalid/acme/widgets.git", parentPath: "libs" },
  });
  expect(button("正在克隆…").disabled).toBe(true);

  settle({ requestId: "request-1", status: "completed", result: { operation: "cloneInto", message: "Repository cloned", workspaceId, path: "libs/widgets" } });
  await waitFor(() => expect(onCreated).toHaveBeenCalledWith("libs/widgets"));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(onNotice).not.toHaveBeenCalled();
});

it("sends the From and To branches with the clone", async () => {
  const { client, command, settle, listeners } = gitClientDouble();
  mount(<ExplorerCloneInto client={client} workspaceId={workspaceId} parentPath="libs" onCreated={() => {}} />);
  submit("https://example.invalid/acme/widgets.git", "", "develop", "feature/x");
  await vi.waitFor(() => expect(listeners.size).toBe(1));
  expect(command).toHaveBeenCalledWith("git.execute", {
    workspaceId, operation: { kind: "cloneInto", url: "https://example.invalid/acme/widgets.git", parentPath: "libs", fromBranch: "develop", toBranch: "feature/x" },
  });
  settle({ requestId: "request-1", status: "completed", result: { operation: "cloneInto", message: "Repository cloned", path: "libs/widgets" } });
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
});

it("keeps a failed clone open with the Host message", async () => {
  const { client, command, settle, listeners } = gitClientDouble();
  const onCreated = vi.fn();
  mount(<ExplorerCloneInto client={client} workspaceId={workspaceId} parentPath="libs" onCreated={onCreated} />);
  submit("https://example.invalid/acme/widgets.git");
  await vi.waitFor(() => expect(listeners.size).toBe(1));
  settle({ requestId: "request-1", status: "failed", error: { code: "INTERNAL_ERROR", message: "The clone destination is outside the project" } });
  await waitFor(() => expect(content().textContent).toContain("失败：The clone destination is outside the project"));
  expect(footerButton("关闭")).toBeTruthy();
  expect(onCreated).not.toHaveBeenCalled();
  expect(command).toHaveBeenCalledTimes(1);
});

it("cancels a running clone without reporting a failure", async () => {
  const { client, command, settle, listeners } = gitClientDouble();
  const onCreated = vi.fn();
  mount(<ExplorerCloneInto client={client} workspaceId={workspaceId} parentPath={undefined} onCreated={onCreated} />);
  submit("https://example.invalid/acme/widgets.git");
  await vi.waitFor(() => expect(listeners.size).toBe(1));
  fireEvent.click(button("取消克隆"));
  await vi.waitFor(() => expect(listeners.size).toBe(2));
  expect(command).toHaveBeenNthCalledWith(2, "git.execute", { workspaceId, operation: { kind: "cancel", requestId: "request-1" } });
  settle({ requestId: "request-2", status: "completed", result: { operation: "cancel", message: "Operation cancelled" } });
  settle({ requestId: "request-1", status: "failed", error: { code: "UNAVAILABLE", message: "Operation cancelled" } });
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(onCreated).not.toHaveBeenCalled();
});

it("runs at most three clones at once, skips the SSH probe for a host that fell back to HTTP, and closes when all succeeded", async () => {
  const { client, command, settle, listeners } = gitClientDouble();
  const onCreated = vi.fn();
  installPool();
  mount(<ExplorerCloneInto client={client} workspaceId={workspaceId} parentPath="libs" onCreated={onCreated} />);
  await pick("alpha", "bravo", "charlie", "delta");
  fireEvent.click(button("克隆（4）"));
  await vi.waitFor(() => expect(listeners.size).toBe(3));
  expect(command).toHaveBeenCalledTimes(3);
  expect(command).toHaveBeenNthCalledWith(1, "git.execute", { workspaceId, operation: { kind: "cloneInto", repository: { name: "alpha", urlSsh: SSH("alpha"), urlHttp: HTTP("alpha") }, parentPath: "libs" } });
  expect(command).toHaveBeenNthCalledWith(2, "git.execute", { workspaceId, operation: { kind: "cloneInto", repository: { name: "bravo", urlSsh: SSH("bravo"), urlHttp: HTTP("bravo") }, parentPath: "libs" } });

  // alpha 探测 SSH 不通、走了 HTTP：同一批里同主机的 delta 不再探测。
  settle({ requestId: "request-1", status: "completed", result: { operation: "cloneInto", message: "Repository cloned", path: "libs/alpha", via: "http" } });
  await vi.waitFor(() => expect(command).toHaveBeenCalledTimes(4));
  expect(command).toHaveBeenNthCalledWith(4, "git.execute", { workspaceId, operation: { kind: "cloneInto", repository: { name: "delta", urlSsh: SSH("delta"), urlHttp: HTTP("delta") }, skipSsh: true, parentPath: "libs" } });

  const completed = (requestId: string, path: string) => settle({ requestId, status: "completed", result: { operation: "cloneInto", message: "Repository cloned", path, via: "ssh" } });
  completed("request-2", "libs/bravo");
  completed("request-3", "libs/charlie");
  completed("request-4", "libs/delta");
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(onCreated).toHaveBeenCalledTimes(1);
  expect(onCreated).toHaveBeenCalledWith("libs/alpha");
});

it("clones only the picked repositories when the input holds a filter keyword", async () => {
  const { client, command } = gitClientDouble();
  installPool();
  mount(<ExplorerCloneInto client={client} workspaceId={workspaceId} parentPath="libs" onCreated={() => {}} />);
  await pick("alpha", "bravo");
  // 勾选之后输入框只是筛选关键字，不再当成第三个仓库去克隆。
  fireEvent.change(picker(), { target: { value: "alp" } });
  fireEvent.click(button("克隆（2）"));
  await vi.waitFor(() => expect(command).toHaveBeenCalledTimes(2));
  expect(command).toHaveBeenNthCalledWith(1, "git.execute", { workspaceId, operation: { kind: "cloneInto", repository: { name: "alpha", urlSsh: SSH("alpha"), urlHttp: HTTP("alpha") }, parentPath: "libs" } });
  expect(command).toHaveBeenNthCalledWith(2, "git.execute", { workspaceId, operation: { kind: "cloneInto", repository: { name: "bravo", urlSsh: SSH("bravo"), urlHttp: HTTP("bravo") }, parentPath: "libs" } });
});

it("keeps the dialog open with per-row errors when one repository fails while the others finish", async () => {
  const { client, command, settle, listeners } = gitClientDouble();
  const onCreated = vi.fn();
  installPool();
  mount(<ExplorerCloneInto client={client} workspaceId={workspaceId} parentPath="libs" onCreated={onCreated} />);
  await pick("alpha", "bravo");
  fireEvent.click(button("克隆（2）"));
  await vi.waitFor(() => expect(listeners.size).toBe(2));
  settle({ requestId: "request-1", status: "failed", error: { code: "INTERNAL_ERROR", message: "Remote branch 'develop' not found in upstream origin" } });
  settle({ requestId: "request-2", status: "completed", result: { operation: "cloneInto", message: "Repository cloned", path: "libs/bravo", via: "ssh" } });
  await waitFor(() => expect(screen.getByRole("status").textContent).toBe("克隆结束：成功 1，失败 1，已取消 0"));
  expect(content().textContent).toContain("失败：Remote branch 'develop' not found in upstream origin");
  expect(footerButton("关闭")).toBeTruthy();
  expect(onCreated).not.toHaveBeenCalled();
  expect(command).toHaveBeenCalledTimes(2);
});

it("cancels every clone in flight and never starts the rest", async () => {
  const { client, command, settle, listeners } = gitClientDouble();
  const onCreated = vi.fn();
  installPool();
  mount(<ExplorerCloneInto client={client} workspaceId={workspaceId} parentPath="libs" onCreated={onCreated} />);
  await pick("alpha", "bravo", "charlie", "delta");
  fireEvent.click(button("克隆（4）"));
  await vi.waitFor(() => expect(command).toHaveBeenCalledTimes(3));
  fireEvent.click(button("取消剩余的克隆"));
  await vi.waitFor(() => expect(command).toHaveBeenCalledTimes(6));
  for (const requestId of [1, 2, 3]) {
    expect(command).toHaveBeenNthCalledWith(3 + requestId, "git.execute", { workspaceId, operation: { kind: "cancel", requestId: `request-${requestId}` } });
  }
  for (const requestId of [4, 5, 6]) settle({ requestId: `request-${requestId}`, status: "completed", result: { operation: "cancel", message: "Operation cancelled" } });
  for (const requestId of [1, 2, 3]) settle({ requestId: `request-${requestId}`, status: "failed", error: { code: "UNAVAILABLE", message: "Operation cancelled" } });
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(onCreated).not.toHaveBeenCalled();
  expect(command).toHaveBeenCalledTimes(6);
});

it("only announces a demo clone in preview mode", async () => {
  const { client, command } = gitClientDouble();
  const onCreated = vi.fn(), onNotice = vi.fn();
  mount(<ExplorerCloneInto client={client} workspaceId={workspaceId} parentPath="libs" onCreated={onCreated} onNotice={onNotice} />, true);
  submit("https://example.invalid/acme/widgets.git", "widgets");
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(command).not.toHaveBeenCalled();
  expect(onNotice).toHaveBeenCalledWith("演示：已克隆到 libs/widgets");
  expect(onCreated).not.toHaveBeenCalled();
});

it("names the created branch in the demo notice", async () => {
  const { client } = gitClientDouble();
  const onNotice = vi.fn();
  mount(<ExplorerCloneInto client={client} workspaceId={workspaceId} parentPath="libs" onCreated={() => {}} onNotice={onNotice} />, true);
  await pick("billing-composite");
  fireEvent.change(textbox("目录名"), { target: { value: "widgets" } });
  fireEvent.change(textbox("分支名"), { target: { value: "feature/x" } });
  fireEvent.click(button("克隆"));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(onNotice).toHaveBeenCalledWith("演示：已克隆到 libs/widgets，分支 feature/x");
});

it("announces a whole demo batch in preview mode", async () => {
  const { client, command } = gitClientDouble();
  const onNotice = vi.fn();
  mount(<ExplorerCloneInto client={client} workspaceId={workspaceId} parentPath="libs" onCreated={() => {}} onNotice={onNotice} />, true);
  await pick("billing-settle-apack", "billing-composite", "order-center");
  fireEvent.click(button("克隆（3）"));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(command).not.toHaveBeenCalled();
  expect(onNotice).toHaveBeenCalledWith("演示：已克隆 3 个仓库到 libs");
});
