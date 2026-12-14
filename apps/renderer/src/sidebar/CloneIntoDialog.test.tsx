import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { ComponentProps } from "react";
import type { RepoPoolApi, RepoPoolEntry } from "../../../desktop/src/repo-pool-shared";
import { I18nProvider } from "../i18n";
import { CloneIntoDialog, type CloneIntoRow } from "./CloneIntoDialog";

const POOL: RepoPoolEntry[] = [
  { id: "a", name: "order-center", urlSsh: "ssh://git@git.example.invalid:2222/platform/order-center.git", urlHttp: "http://git.example.invalid/platform/order-center.git" },
  { id: "b", name: "settle-engine", urlHttp: "http://git.example.invalid/platform/settle-engine.git" },
];
const bridge: RepoPoolApi = {
  list: async () => POOL.map((entry) => ({ ...entry })),
  save: async () => { throw new Error("unused"); },
  remove: async () => undefined,
  importYaml: async () => ({ ok: false, cancelled: true }),
  exportYaml: async () => ({ ok: false, cancelled: true }),
  onChanged: () => () => undefined,
};

afterEach(() => { cleanup(); globalThis.ompStudioRepoPool = undefined; });

function tree(language: "zh" | "en", overrides: Partial<ComponentProps<typeof CloneIntoDialog>> = {}) {
  return <I18nProvider forcedLanguage={language}><CloneIntoDialog parentPath="libs" rows={undefined} busy={false} onConfirm={() => {}} onCancelClone={() => {}} onClose={() => {}} {...overrides} /></I18nProvider>;
}

const dialog = () => document.querySelector<HTMLElement>(".clone-into-content")!;
const button = (name: string) => screen.getByRole("button", { name }) as HTMLButtonElement;
const footerButton = (name: string) => within(dialog()).getByRole("button", { name }) as HTMLButtonElement;
const textbox = (name: string) => screen.getByRole("textbox", { name }) as HTMLInputElement;
const picker = () => screen.getByRole("combobox", { name: "仓库" }) as HTMLInputElement;

it("states the destination, needs a repository or a typed address, and keeps typed values across a language switch", () => {
  const confirm = vi.fn();
  const view = render(tree("zh", { onConfirm: confirm }));
  expect(dialog().textContent).toContain("将克隆到：libs");
  expect(button("克隆").disabled).toBe(true);
  // 没有桥：仓库池不可用，写明原因，手输地址照旧。
  expect(screen.getByText("仓库池仅在桌面应用中可用，仍可直接输入仓库地址。")).toBeTruthy();

  fireEvent.change(picker(), { target: { value: " https://example.invalid/acme/widgets " } });
  fireEvent.change(textbox("目录名"), { target: { value: "shared widgets" } });
  fireEvent.change(textbox("From 分支名"), { target: { value: "develop" } });
  fireEvent.change(textbox("分支名"), { target: { value: " feature/x " } });
  view.rerender(tree("en", { onConfirm: confirm }));

  expect(screen.getByRole("combobox", { name: "Repository" })).toHaveProperty("value", " https://example.invalid/acme/widgets ");
  expect(textbox("Folder name").value).toBe("shared widgets");
  expect(textbox("From branch").value).toBe("develop");
  expect(textbox("Branch name").value).toBe(" feature/x ");
  expect(button("Clone").disabled).toBe(false);
  fireEvent.click(button("Clone"));
  expect(confirm).toHaveBeenCalledTimes(1);
  expect(confirm).toHaveBeenCalledWith({ repositories: [], url: "https://example.invalid/acme/widgets", directoryName: "shared widgets", fromBranch: "develop", toBranch: "feature/x" });
});

it("submits the repositories picked from the pool as a batch and drops the folder name", async () => {
  globalThis.ompStudioRepoPool = bridge;
  const confirm = vi.fn();
  render(tree("zh", { onConfirm: confirm }));
  fireEvent.focus(picker());
  const list = await screen.findByRole("listbox");
  fireEvent.click(within(list).getByRole("option", { name: /order-center/ }));
  fireEvent.click(within(list).getByRole("option", { name: /settle-engine/ }));
  expect(within(screen.getByRole("list", { name: "已选（2）" })).getAllByRole("listitem")).toHaveLength(2);
  expect(screen.queryByRole("textbox", { name: "目录名" })).toBeNull();
  expect(dialog().textContent).toContain("From 与「分支名」对每个选中的仓库生效。");
  fireEvent.click(button("克隆（2）"));
  expect(confirm).toHaveBeenCalledTimes(1);
  expect(confirm.mock.calls[0]?.[0]).toEqual({ repositories: [POOL[0], POOL[1]], url: "", directoryName: "", fromBranch: "", toBranch: "" });
});

it("treats the typed text as a filter, not as another repository, once repositories are picked", async () => {
  globalThis.ompStudioRepoPool = bridge;
  const confirm = vi.fn();
  render(tree("zh", { onConfirm: confirm }));
  fireEvent.focus(picker());
  const list = await screen.findByRole("listbox");
  fireEvent.click(within(list).getByRole("option", { name: /order-center/ }));
  // 勾选之后输入框只是筛选关键字：不算仓库，也不再提示可以输入地址。
  fireEvent.change(picker(), { target: { value: "http://git.example.invalid/platform/order-center.git" } });
  expect(picker().placeholder).toBe("已选 1 个仓库，输入关键字可继续筛选");
  expect(button("克隆").disabled).toBe(false);
  fireEvent.click(button("克隆"));
  expect(confirm.mock.calls[0]?.[0]).toEqual({ repositories: [POOL[0]], url: "", directoryName: "", fromBranch: "", toBranch: "" });
});

it("keeps the folder name for a single repository and passes it along", async () => {
  globalThis.ompStudioRepoPool = bridge;
  const confirm = vi.fn();
  render(tree("zh", { onConfirm: confirm }));
  fireEvent.focus(picker());
  const list = await screen.findByRole("listbox");
  fireEvent.click(within(list).getByRole("option", { name: /order-center/ }));
  fireEvent.change(textbox("目录名"), { target: { value: "orders" } });
  fireEvent.click(button("克隆"));
  expect(confirm.mock.calls[0]?.[0]).toEqual({ repositories: [POOL[0]], url: "", directoryName: "orders", fromBranch: "", toBranch: "" });
});

it("shows per-repository progress while busy, cancels instead of closing, and offers only Close after a failure", () => {
  const rows: CloneIntoRow[] = [
    { key: "a", name: "order-center", status: "done", path: "libs/order-center", via: "ssh" },
    { key: "b", name: "settle-engine", status: "running" },
    { key: "c", name: "invoice-service", status: "waiting" },
  ];
  const cancelClone = vi.fn(), close = vi.fn(), confirm = vi.fn();
  const view = render(tree("zh", { busy: true, rows, onConfirm: confirm, onCancelClone: cancelClone, onClose: close }));
  expect(dialog().getAttribute("aria-busy")).toBe("true");
  expect(screen.getByRole("status").textContent).toBe("已完成 1/3，进行中 1");
  expect([...document.querySelectorAll(".clone-into-row")].map((row) => row.textContent)).toEqual(["order-center完成：libs/order-center（ssh）", "settle-engine克隆中…", "invoice-service等待"]);
  expect(picker().disabled).toBe(true);
  expect(textbox("From 分支名").disabled).toBe(true);
  fireEvent.click(button("取消剩余的克隆"));
  fireEvent.keyDown(dialog(), { key: "Escape" });
  expect(cancelClone).toHaveBeenCalledTimes(2);
  expect(close).not.toHaveBeenCalled();

  view.rerender(tree("zh", { busy: false, rows: [...rows.slice(0, 1), { key: "b", name: "settle-engine", status: "failed", message: "Remote branch 'develop' not found in upstream origin" }, { key: "c", name: "invoice-service", status: "cancelled" }], onConfirm: confirm, onCancelClone: cancelClone, onClose: close }));
  expect(screen.getByRole("status").textContent).toBe("克隆结束：成功 1，失败 1，已取消 1");
  expect(dialog().textContent).toContain("失败：Remote branch 'develop' not found in upstream origin");
  expect(screen.queryByRole("button", { name: "克隆" })).toBeNull();
  fireEvent.click(footerButton("关闭"));
  expect(close).toHaveBeenCalledTimes(1);
});
