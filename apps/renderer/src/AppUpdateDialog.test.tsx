import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { AppUpdateDialog } from "./AppUpdateDialog";
import { I18nProvider } from "./i18n";

afterEach(cleanup);

for (const preview of [false, true]) it(`keeps the Linux installer dialog and its notice localized while switching languages (${preview ? "preview" : "real"})`, () => {
  const update = { currentVersion: "0.2.1", version: "0.2.2", manualInstallUrl: "https://github.com/the-snowpear/omp-studio/releases/download/v0.2.2/OMP-Studio-0.2.2-linux-x64.deb" };
  const view = (language: "zh" | "en") => <I18nProvider forcedLanguage={language}><AppUpdateDialog preview={preview} update={update} onClose={vi.fn()} /></I18nProvider>;
  const { rerender } = render(view("zh"));
  expect(screen.getByRole("button", { name: "下载安装包" })).toBeTruthy();
  if (preview) fireEvent.click(screen.getByRole("button", { name: "下载安装包" }));
  rerender(view("en"));
  expect(screen.getByRole("button", { name: "Download installer" })).toBeTruthy();
  expect(screen.getByText(/Download the new version, close OMP Studio/)).toBeTruthy();
  if (preview) expect(screen.getByText("(Demo)")).toBeTruthy();
  expect(screen.getByRole("dialog").textContent).toContain("0.2.2");
  rerender(view("zh"));
  expect(screen.getByRole("button", { name: "下载安装包" })).toBeTruthy();
  expect(screen.getByText(/下载新版本后，关闭 OMP Studio/)).toBeTruthy();
  if (preview) expect(screen.getByText("（演示）")).toBeTruthy();
});

for (const preview of [false, true]) it(`preserves the prepared deb update and authorization hint while switching languages (${preview ? "preview" : "real"})`, async () => {
  vi.useFakeTimers();
  try {
    const update = { component: "app" as const, currentVersion: "0.2.2", version: "0.2.3", requiresSystemAuthorization: true };
    const view = (language: "zh" | "en") => <I18nProvider forcedLanguage={language}><AppUpdateDialog preview={preview} update={update} readyToApply={!preview} onClose={vi.fn()} onApply={vi.fn()} /></I18nProvider>;
    const { rerender } = render(view("zh"));
    if (preview) {
      fireEvent.click(screen.getByRole("button", { name: "下载更新" }));
      await act(async () => vi.advanceTimersByTime(1600));
    }
    expect(screen.getByRole("button", { name: "重启更新" })).toBeTruthy();
    expect(screen.getByText("重启安装时，系统会请求管理员授权。")).toBeTruthy();
    rerender(view("en"));
    expect(screen.getByRole("button", { name: "Restart to update" })).toBeTruthy();
    expect(screen.getByText("The system will request administrator authorization when you restart to install.")).toBeTruthy();
    rerender(view("zh"));
    expect(screen.getByRole("button", { name: "重启更新" })).toBeTruthy();
    expect(screen.getByText("重启安装时，系统会请求管理员授权。")).toBeTruthy();
  } finally { vi.useRealTimers(); }
});

it("renders GitHub Markdown nesting and fences without exposing raw HTML, images, or links", () => {
  const releaseNotes = [
    "## Changes",
    "",
    "- `# comment`",
    "  - `- flag`",
    "",
    "```sh",
    "# comment",
    "- flag",
    "```",
    "",
    "<span data-unsafe=\"1\">unsafe markup</span>",
    "",
    "![private image](https://example.invalid/private.png)",
    "",
    "[release link](https://example.invalid/release)",
  ].join("\n");
  render(<I18nProvider forcedLanguage="en"><AppUpdateDialog update={{ currentVersion: "0.2.1", version: "0.2.2", releaseNotes }} onClose={vi.fn()} /></I18nProvider>);
  const notes = document.querySelector(".upd-notes-body");
  expect(notes).toBeTruthy();
  expect(notes?.querySelector("h4")?.textContent).toBe("Changes");
  expect(notes?.querySelectorAll("ul ul li")).toHaveLength(1);
  expect(notes?.querySelector("pre code")?.textContent).toContain("# comment\n- flag");
  expect(notes?.querySelector("img")).toBeNull();
  expect(notes?.querySelector("a")).toBeNull();
  expect(notes?.querySelector("[data-unsafe]")).toBeNull();
  expect(notes?.textContent).toContain("unsafe markup");
});

it("opens the Linux manual installer without preparing or restarting the app", async () => {
  const download = vi.fn(), apply = vi.fn();
  const open = vi.spyOn(window, "open").mockImplementation(() => null);
  const url = "https://github.com/the-snowpear/omp-studio/releases/download/v0.2.2/OMP-Studio-0.2.2-linux-x64.deb";
  try {
    render(<AppUpdateDialog update={{ currentVersion: "0.2.1", version: "0.2.2", manualInstallUrl: url }} onClose={vi.fn()} onDownloadAndInstall={download} onApply={apply} />);
    fireEvent.click(screen.getByRole("button", { name: "下载安装包" }));
    await waitFor(() => expect(open).toHaveBeenCalledWith(url, "_blank", "noopener,noreferrer"));
    expect(download).not.toHaveBeenCalled();
    expect(apply).not.toHaveBeenCalled();
  } finally { open.mockRestore(); }
});

it("prepares signed updates without an exposed URL and restarts only when ready", async () => {
  const download = vi.fn().mockResolvedValue(false);
  const apply = vi.fn().mockResolvedValue(false);
  const props = { update: { currentVersion: "0.1.3", version: "0.1.4", reason: "restart-update" }, onClose: vi.fn(), onDownloadAndInstall: download, onApply: apply };
  const { rerender } = render(<AppUpdateDialog {...props} />);
  const button = screen.getByRole("button", { name: "下载更新" }) as HTMLButtonElement;
  expect(button.disabled).toBe(false);
  fireEvent.click(button);
  await waitFor(() => expect(download).toHaveBeenCalledOnce());
  expect(apply).not.toHaveBeenCalled();
  rerender(<AppUpdateDialog {...props} readyToApply />);
  fireEvent.click(screen.getByRole("button", { name: "重启更新" }));
  await waitFor(() => expect(apply).toHaveBeenCalledOnce());
});

it("offers skipping for desktop updates but not for Runtime-only updates", () => {
  const props = { update: { component: "runtime" as const, currentVersion: "18.0.0-studio.1", version: "18.0.0-studio.2" }, onClose: vi.fn(), onSkip: vi.fn() };
  const { rerender } = render(<AppUpdateDialog {...props} />);
  expect(screen.queryByRole("button", { name: "跳过此版本" })).toBeNull();
  rerender(<AppUpdateDialog {...props} update={{ component: "app", currentVersion: "0.1.5", version: "0.1.6" }} />);
  expect(screen.getByRole("button", { name: "跳过此版本" })).toBeTruthy();
});

it("exposes the GitHub release link as an icon without a visible label", () => {
  render(<AppUpdateDialog isDownloading update={{ currentVersion: "0.1.5", version: "0.1.6", htmlUrl: "https://github.com/the-snowpear/omp-studio/releases" }} onClose={vi.fn()} onCancel={vi.fn()} onSkip={vi.fn()} />);
  const link = screen.getByRole("link", { name: "前往 GitHub 查看" });
  expect(link.textContent).toBe("");
  expect(link.getAttribute("data-tip")).toBe("前往 GitHub 查看");
  expect(screen.queryByText("前往 GitHub 查看")).toBeNull();
  for (const label of ["取消", "跳过此版本", "稍后提醒", "正在下载…"]) {
    expect(screen.getByRole("button", { name: label })).toBeTruthy();
  }
});

it("shows restart blockers as a waiting status and retries application without downloading", async () => {
  const download = vi.fn(), apply = vi.fn().mockResolvedValue(false);
  render(<AppUpdateDialog update={{ currentVersion: "0.1.5", version: "0.1.6" }} readyToApply applyNotice="请处理待确认的交互后重试" onClose={vi.fn()} onDownloadAndInstall={download} onApply={apply} />);
  expect(screen.getByRole("status").textContent).toContain("待确认的交互");
  expect(screen.queryByRole("alert")).toBeNull();
  expect(screen.queryByText(/下载失败/)).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "重启更新" }));
  await waitFor(() => expect(apply).toHaveBeenCalledOnce());
  expect(download).not.toHaveBeenCalled();
});

it("uses a restart status without download progress while applying", async () => {
  let finishApply!: (value: boolean) => void;
  const apply = vi.fn(() => new Promise<boolean>(resolve => { finishApply = resolve; }));
  render(<AppUpdateDialog update={{ currentVersion: "0.1.5", version: "0.1.6" }} readyToApply receivedBytes={50} totalBytes={100} onClose={vi.fn()} onApply={apply} />);
  fireEvent.click(screen.getByRole("button", { name: "重启更新" }));
  expect(screen.getByRole("status").textContent).toBe("正在重启…");
  expect(screen.queryByText(/正在下载/)).toBeNull();
  expect(screen.queryByText("50%")).toBeNull();
  expect((screen.getByRole("button", { name: "正在重启…" }) as HTMLButtonElement).disabled).toBe(true);
  await act(async () => finishApply(false));
});

it("labels checks, downloads and application errors by their stage", () => {
  const props = { update: { currentVersion: "0.1.5", version: "0.1.6" }, onClose: vi.fn() };
  const { rerender } = render(<AppUpdateDialog {...props} applyError="Installer unavailable" />);
  expect(screen.getByRole("alert").textContent).toBe("应用更新失败: Installer unavailable");
  expect(screen.queryByText(/下载失败/)).toBeNull();
  rerender(<AppUpdateDialog {...props} checkError="HTTP 403" />);
  expect(screen.getByRole("alert").textContent).toBe("检查更新失败: HTTP 403");
  rerender(<AppUpdateDialog {...props} downloadError="Connection reset" />);
  expect(screen.getByRole("alert").textContent).toBe("下载失败: Connection reset");
});

it("explains Runtime compatibility and disables downloading until the blocker clears", async () => {
  const download = vi.fn().mockResolvedValue(false);
  const update = { component: "runtime" as const, currentVersion: "18.10.4-studio.8", version: "18.12.6-studio.1", blockedReason: "Runtime 至少需要桌面 0.1.11，请先更新桌面" };
  const props = { update, onClose: vi.fn(), onDownloadAndInstall: download };
  const { rerender } = render(<AppUpdateDialog {...props} />);
  expect(screen.getByRole("status").textContent).toContain("请先更新桌面");
  const button = screen.getByRole("button", { name: "下载更新" }) as HTMLButtonElement;
  expect(button.disabled).toBe(true);
  fireEvent.click(button);
  expect(download).not.toHaveBeenCalled();
  expect(screen.queryByText(/下载失败/)).toBeNull();
  rerender(<AppUpdateDialog {...props} update={{ ...update, blockedReason: undefined }} />);
  expect(button.disabled).toBe(false);
  fireEvent.click(button);
  await waitFor(() => expect(download).toHaveBeenCalledOnce());
});

it("simulates preparation and restarting locally in preview", async () => {
  vi.useFakeTimers();
  const download = vi.fn(), apply = vi.fn();
  try {
    render(<AppUpdateDialog preview update={{ currentVersion: "0.1.5", version: "0.1.6" }} onClose={vi.fn()} onApply={apply} onDownloadAndInstall={download} />);
    fireEvent.click(screen.getByRole("button", { name: "下载更新" }));
    await act(async () => vi.advanceTimersByTime(1600));
    fireEvent.click(screen.getByRole("button", { name: "重启更新" }));
    expect(screen.getByRole("status").textContent).toBe("正在重启…");
    await act(async () => vi.advanceTimersByTime(600));
    expect(screen.getByText(/已模拟重启更新/)).toBeTruthy();
    expect(download).not.toHaveBeenCalled();
    expect(apply).not.toHaveBeenCalled();
  } finally { vi.useRealTimers(); }
});
