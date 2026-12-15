import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { AppUpdateDialog } from "./AppUpdateDialog";
import { I18nProvider } from "./i18n";
import { resetPreviewUpdate } from "./preview/updatePreview";
import type { AppUpdateComponents } from "./settings/appUpdate";

afterEach(() => { cleanup(); resetPreviewUpdate(); });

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
    const view = (language: "zh" | "en") => <I18nProvider forcedLanguage={language}><AppUpdateDialog preview={preview} update={update} {...(!preview && { readyToApply: true })} onClose={vi.fn()} onApply={vi.fn()} /></I18nProvider>;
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

it("keeps manual installs, release links and skip actions inside the preview", () => {
  const openUrl = vi.fn(), skip = vi.fn(), close = vi.fn();
  const open = vi.spyOn(window, "open").mockImplementation(() => null);
  vi.stubGlobal("ompStudioChrome", { openUrl });
  try {
    render(<AppUpdateDialog preview update={{ currentVersion: "1.0", version: "1.1", htmlUrl: "https://example.invalid/release", manualInstallUrl: "https://example.invalid/installer.deb" }} onClose={close} onSkip={skip} />);
    expect(screen.queryByRole("link")).toBeNull(); // No URL for the browser to open on middle-click either.
    fireEvent.click(screen.getByRole("button", { name: "前往 GitHub 查看" }));
    fireEvent.click(screen.getByRole("button", { name: "下载安装包" }));
    fireEvent.click(screen.getByRole("button", { name: "跳过此版本" }));
    expect(openUrl).not.toHaveBeenCalled();
    expect(open).not.toHaveBeenCalled();
    expect(skip).not.toHaveBeenCalled();
    expect(close).toHaveBeenCalledOnce();
  } finally { vi.unstubAllGlobals(); open.mockRestore(); }
});

it("submits preparation once and waits for a ready snapshot, not the acceptance receipt, to offer restart", async () => {
  let accept!: (accepted: boolean) => void;
  const download = vi.fn(() => new Promise<boolean>(resolve => { accept = resolve; }));
  const apply = vi.fn().mockResolvedValue(false);
  const props = { update: { currentVersion: "0.1.3", version: "0.1.4", reason: "restart-update" }, onClose: vi.fn(), onDownloadAndInstall: download, onApply: apply };
  const { rerender } = render(<AppUpdateDialog {...props} />);
  const button = screen.getByRole("button", { name: "下载更新" }) as HTMLButtonElement;
  fireEvent.click(button);
  expect(button.disabled).toBe(true);
  fireEvent.click(button);
  expect(download).toHaveBeenCalledOnce();
  rerender(<AppUpdateDialog {...props} isDownloading />);
  await act(async () => accept(true));
  expect(screen.getByRole("progressbar")).toBeTruthy();
  expect(screen.queryByText(/更新已验证/)).toBeNull();
  expect(screen.queryByRole("button", { name: "重启更新" })).toBeNull();
  expect(apply).not.toHaveBeenCalled();
  rerender(<AppUpdateDialog {...props} readyToApply />);
  fireEvent.click(screen.getByRole("button", { name: "重启更新" }));
  await waitFor(() => expect(apply).toHaveBeenCalledOnce());
});

it("keeps the dialog open and allows retry when saving a skipped version fails", async () => {
  const close = vi.fn(), skip = vi.fn().mockResolvedValueOnce(false).mockResolvedValueOnce(true);
  render(<AppUpdateDialog update={{ currentVersion: "1.0", version: "1.1" }} onClose={close} onSkip={skip} />);
  const button = screen.getByRole("button", { name: "跳过此版本" });
  await act(async () => fireEvent.click(button));
  expect(screen.getByRole("alert").textContent).toContain("未能保存");
  expect(close).not.toHaveBeenCalled();
  await act(async () => fireEvent.click(button));
  expect(screen.queryByRole("alert")).toBeNull();
  expect(skip).toHaveBeenCalledTimes(2);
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
  for (const label of ["取消", "跳过此版本", "后台下载", "正在下载…"]) {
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

it("allows closing a download without cancelling or skipping it", () => {
  const close = vi.fn(), cancel = vi.fn(), skip = vi.fn(), manage = vi.fn(), download = vi.fn();
  render(<AppUpdateDialog isDownloading update={{ currentVersion: "0.1.5", version: "0.1.6" }} onClose={close} onCancel={cancel} onSkip={skip} onOpenComponents={manage} onDownloadAndInstall={download} />);
  const dialog = screen.getByRole("dialog");
  fireEvent.mouseDown(dialog);
  expect(close).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "关闭" }));
  fireEvent.mouseDown(dialog.parentElement!);
  fireEvent.keyDown(window, { key: "Escape" });
  fireEvent.click(screen.getByRole("button", { name: "后台下载" }));
  expect(close).toHaveBeenCalledTimes(4);
  expect(cancel).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "正在下载…" }));
  fireEvent.click(screen.getByRole("button", { name: "跳过此版本" }));
  expect(download).not.toHaveBeenCalled();
  expect(skip).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "管理可选组件" }));
  fireEvent.click(screen.getByRole("button", { name: "取消" }));
  expect(manage).toHaveBeenCalledOnce();
  expect(cancel).toHaveBeenCalledOnce();
});

it("locks every close route and shows restart status only while applying", async () => {
  let finishApply!: (value: boolean) => void;
  const apply = vi.fn(() => new Promise<boolean>(resolve => { finishApply = resolve; }));
  const close = vi.fn(), manage = vi.fn();
  const props = { update: { currentVersion: "0.1.5", version: "0.1.6" }, readyToApply: true, receivedBytes: 50, totalBytes: 100, onClose: close, onOpenComponents: manage, onApply: apply };
  const { rerender } = render(<AppUpdateDialog {...props} />);
  fireEvent.click(screen.getByRole("button", { name: "重启更新" }));
  rerender(<AppUpdateDialog {...props} isApplying />);
  expect(screen.getByRole("status").textContent).toBe("正在重启…");
  expect(screen.queryByRole("progressbar")).toBeNull();
  expect(screen.queryByRole("button", { name: "关闭" })).toBeNull();
  expect((screen.getByRole("button", { name: "正在重启…" }) as HTMLButtonElement).disabled).toBe(true);
  const later = screen.getByRole("button", { name: "稍后提醒" }) as HTMLButtonElement;
  expect(later.disabled).toBe(true);
  fireEvent.mouseDown(screen.getByRole("dialog").parentElement!);
  fireEvent.keyDown(window, { key: "Escape" });
  fireEvent.click(later);
  fireEvent.click(screen.getByRole("button", { name: "管理可选组件" }));
  expect(close).not.toHaveBeenCalled();
  expect(manage).not.toHaveBeenCalled();
  await act(async () => finishApply(false));
  rerender(<AppUpdateDialog {...props} applyNotice="等待任务完成" />);
  expect(screen.getByRole("status").textContent).toBe("等待任务完成");
  fireEvent.keyDown(window, { key: "Escape" });
  expect(close).toHaveBeenCalledOnce();
});

it("keeps a verified package retryable without reporting a successful restart after an install failure", () => {
  const props = { update: { currentVersion: "0.1.5", version: "0.1.6" }, onClose: vi.fn(), onApply: vi.fn(), readyToApply: true };
  const { rerender } = render(<AppUpdateDialog {...props} />);
  expect(screen.getByText("更新已就绪，待重启")).toBeTruthy();
  rerender(<AppUpdateDialog {...props} applyError="Installer unavailable" />);
  expect(screen.queryByText("更新已就绪，待重启")).toBeNull();
  expect(screen.getByRole("alert").textContent).toContain("Installer unavailable");
  fireEvent.click(screen.getByRole("button", { name: "重启更新" }));
  expect(props.onApply).toHaveBeenCalledOnce();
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

it.each([false, true])("keeps component progress and methods localized on the mounted dialog (preview=%s)", preview => {
  const components: AppUpdateComponents = {
    app: { component: "app", currentVersion: "0.2.1", version: "0.2.2", phase: "ready", method: "differential" },
    runtime: { component: "runtime", currentVersion: "18.1", version: "18.2", phase: "downloading", method: "full", receivedBytes: 45, totalBytes: 100 },
  };
  const view = (language: "zh" | "en") => <I18nProvider forcedLanguage={language}><AppUpdateDialog
    preview={preview} update={{ currentVersion: "0.2.1", version: "0.2.2" }} components={components} activeComponent="runtime" isDownloading
    progressRatio={0.725} onClose={vi.fn()} /></I18nProvider>;
  const { rerender } = render(view("zh"));
  for (const lang of ["zh", "en", "zh"] as const) {
    rerender(view(lang));
    const [app, runtime] = screen.getAllByRole("listitem").map(row => within(row));
    const zh = lang === "zh";
    expect(app!.getByText(zh ? "桌面应用" : "Desktop app")).toBeTruthy();
    expect(app!.getByText("v0.2.1 → v0.2.2")).toBeTruthy();
    expect(app!.getByText(zh ? "增量下载" : "Incremental download")).toBeTruthy();
    expect(app!.getByText(zh ? "已就绪" : "Ready")).toBeTruthy();
    expect(runtime!.getByText(zh ? "完整下载" : "Full download")).toBeTruthy();
    expect(runtime!.getByText(zh ? "下载中 45%" : "Downloading 45%")).toBeTruthy();
    expect(screen.getByRole("button", { name: zh ? "后台下载" : "Download in background" })).toBeTruthy();
    expect(screen.getByRole("progressbar").getAttribute("aria-valuenow")).toBe("73");
    expect(screen.getByText("Runtime · 45 B / 100 B")).toBeTruthy();
  }
});

it("attributes a partial failure to its component and separates retrying from applying the verified update", async () => {
  const components: AppUpdateComponents = {
    app: { component: "app", version: "0.2.2", phase: "ready", method: "reuse" },
    runtime: { component: "runtime", version: "18.2", phase: "failed", message: "Digest mismatch", errorStage: "prepare" },
  };
  const download = vi.fn().mockResolvedValue(true), apply = vi.fn().mockResolvedValue(false);
  const props = { components, readyToApply: true, allTargetsReady: false, downloadError: "Digest mismatch", onDownloadAndInstall: download, onApply: apply, onClose: vi.fn(),
    update: { currentVersion: "0.2.1", version: "0.2.2", requiresSystemAuthorization: true } };
  const view = (language: "zh" | "en") => <I18nProvider forcedLanguage={language}><AppUpdateDialog {...props} /></I18nProvider>;
  const { rerender } = render(view("zh"));
  for (const lang of ["zh", "en", "zh"] as const) {
    rerender(view(lang));
    const zh = lang === "zh";
    const [app, runtime] = screen.getAllByRole("listitem");
    expect(within(app!).getByText(zh ? "使用已有文件" : "Using existing files")).toBeTruthy();
    expect(within(runtime!).getByText(zh ? "失败" : "Failed")).toBeTruthy();
    expect(within(runtime!).getByRole("alert")).toBe(screen.getByRole("alert"));
    expect(screen.getByRole("alert").textContent).toBe(zh ? "下载失败: Digest mismatch" : "Download failed: Digest mismatch");
    expect(screen.queryByText(zh ? /更新已验证/ : /Update verified/)).toBeNull();
    expect(screen.getByText(zh ? /系统会请求管理员授权/ : /system will request administrator authorization/)).toBeTruthy();
    expect(screen.getByRole("button", { name: zh ? "重启并仅更新桌面应用" : "Restart to update Desktop app only" })).toBeTruthy();
  }
  await act(async () => { fireEvent.click(screen.getByRole("button", { name: "重试下载" })); });
  expect(download).toHaveBeenCalledOnce();
  expect(apply).not.toHaveBeenCalled();
  await act(async () => { fireEvent.click(screen.getByRole("button", { name: "重启并仅更新桌面应用" })); });
  expect(apply).toHaveBeenCalledOnce();
  expect(download).toHaveBeenCalledOnce();
});

it("shows an unknown single-component transfer without a list or a fabricated percentage", () => {
  const components: AppUpdateComponents = { app: { component: "app", phase: "idle" }, runtime: { component: "runtime", version: "18.2", phase: "verifying", method: "full" } };
  render(<AppUpdateDialog update={{ component: "runtime", currentVersion: "18.1", version: "18.2" }} components={components} activeComponent="runtime" receivedBytes={45} totalBytes={100} isDownloading onClose={vi.fn()} />);
  expect(screen.queryByRole("list")).toBeNull();
  expect(screen.getByText("完整下载")).toBeTruthy();
  expect(screen.getByRole("progressbar", { name: "校验中" }).hasAttribute("aria-valuenow")).toBe(false);
  expect(screen.queryByText("45%")).toBeNull();
});

it("cancels in the preview store, finishes a background download while unmounted and simulates restart", async () => {
  vi.useFakeTimers();
  const download = vi.fn(), cancel = vi.fn(), apply = vi.fn(), close = vi.fn();
  const dialog = <AppUpdateDialog preview update={{ currentVersion: "0.1.5", version: "0.1.6" }} onClose={close} onApply={apply} onCancel={cancel} onDownloadAndInstall={download} />;
  try {
    const { unmount } = render(dialog);
    fireEvent.click(screen.getByRole("button", { name: "下载更新" }));
    fireEvent.click(screen.getByRole("button", { name: "取消" }));
    expect(screen.queryByRole("progressbar")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "下载更新" }));
    fireEvent.click(screen.getByRole("button", { name: "后台下载" }));
    expect(close).toHaveBeenCalledOnce();
    unmount();
    await act(async () => vi.advanceTimersByTime(1600));
    render(dialog);
    fireEvent.click(screen.getByRole("button", { name: "重启更新" }));
    expect(screen.getByRole("status").textContent).toBe("正在重启…");
    await act(async () => vi.advanceTimersByTime(600));
    expect(screen.getByText(/已模拟重启更新/)).toBeTruthy();
    expect(download).not.toHaveBeenCalled();
    expect(cancel).not.toHaveBeenCalled();
    expect(apply).not.toHaveBeenCalled();
  } finally { vi.useRealTimers(); }
});
