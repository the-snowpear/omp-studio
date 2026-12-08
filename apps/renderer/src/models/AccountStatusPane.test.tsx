import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { ClientBootstrap, ClientEvent, StudioClient } from "@omp-studio/client-contract";
import type { OperatorStateSnapshot } from "@omp-studio/studio-protocol";
import { act } from "@testing-library/react";

it.each(["credits", "requests"] as const)("displays Copilot %s with the native unit through zh/en/zh", async unit => {
  const previewStatus = getPreviewAccountStatus(false);
  const status = { ...previewStatus, accounts: [{ ...previewStatus.accounts[0]!, provider: "github-copilot",
    limits: [{ id: "copilot:premium", label: "Native quota", status: "ok", amount: { unit, used: 500, limit: 1500, remaining: 1000 } }] }], unassigned: [] };
  const commands: Record<string, unknown> = {};
  const client = { command: vi.fn(async () => {
    commands.status = { status: "completed", result: { result: status } };
    return { requestId: "status" };
  }), getState: () => ({ commands }), subscribe: () => () => {} } as unknown as StudioClient;
  const capabilities = { capabilities: [{ id: "accounts.status", grade: "stable" }] } as ClientBootstrap["capabilityManifest"];
  const page = (language: "zh" | "en") => <I18nProvider forcedLanguage={language}><AccountStatusPane client={client} sessionId="s" capabilities={capabilities} standalone /></I18nProvider>;
  const view = render(page("zh"));
  expect(await screen.findByText(unit === "credits" ? "AI 积分" : "高级请求")).toBeTruthy();
  view.rerender(page("en"));
  expect(screen.getByText(unit === "credits" ? "AI Credits" : "Premium Requests")).toBeTruthy();
  expect(screen.getByText(unit === "credits" ? /500.*1,500.*credits/ : /500.*1,500.*requests/)).toBeTruthy();
  view.rerender(page("zh"));
  expect(screen.getByText(unit === "credits" ? "AI 积分" : "高级请求")).toBeTruthy();
});
import { getPreviewAccountStatus, PREVIEW_SESSION_OAUTH } from "../preview/accountsPreview";
import { I18nProvider } from "../i18n";
import { PreviewModeProvider } from "../preview/PreviewContext";
import { PREVIEW_MODE_STORAGE_KEY } from "../preview/mode";
import { AccountStatusPane } from "./AccountStatusPane";
afterEach(() => {
  cleanup();
  localStorage.clear();
});
it("retains a failed provider revocation warning after the automatic refresh and hot language switches", async () => {
  const status = getPreviewAccountStatus(false);
  const commands: Record<string, unknown> = {};
  let sequence = 0;
  const client = {
    command: vi.fn(async (name: string) => {
      const requestId = String(++sequence);
      commands[requestId] = { status: "completed", result: name === "accounts.logout" ? { loggedOut: true, signOutError: "Provider unavailable" } : { result: status } };
      return { requestId };
    }), getState: () => ({ commands }), subscribe: () => () => {},
  } as unknown as StudioClient;
  const capabilities = { capabilities: ["accounts.status", "accounts.logout"].map(id => ({ id, grade: "stable" })) } as ClientBootstrap["capabilityManifest"];
  const page = (language: "zh" | "en") => <I18nProvider forcedLanguage={language}><AccountStatusPane client={client} sessionId="s" capabilities={capabilities} standalone /></I18nProvider>;
  const view = render(page("zh"));
  fireEvent.click((await screen.findAllByRole("button", { name: "退出登录" }))[0]!);
  fireEvent.click(screen.getByRole("button", { name: "确认退出" }));
  expect(await screen.findByText("Provider unavailable")).toBeTruthy();
  await waitFor(() => expect(client.command).toHaveBeenCalledTimes(3));
  for (const language of ["en", "zh"] as const) {
    view.rerender(page(language));
    expect(screen.getByRole("alert").textContent).toContain("Provider unavailable");
  }
});
it("preview sign-out requires confirmation and never removes a native credential", async () => {
  localStorage.setItem(PREVIEW_MODE_STORAGE_KEY, "1");
  const client = {
    command: vi.fn(),
    query: vi.fn(),
  } as unknown as StudioClient;
  render(
    <I18nProvider forcedLanguage="zh">
      <PreviewModeProvider switchEnabled>
        <AccountStatusPane client={client} standalone />
      </PreviewModeProvider>
    </I18nProvider>,
  );
  fireEvent.click((await screen.findAllByRole("button", { name: "退出登录" }))[0]!);
  expect(
    screen.getByText("mira@studio.dev", { selector: "span" }),
  ).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "取消" }));
  expect(screen.queryByRole("dialog")).toBeNull();
  fireEvent.click(screen.getAllByRole("button", { name: "退出登录" })[0]!);
  fireEvent.click(screen.getByRole("button", { name: "确认退出" }));
  await waitFor(() =>
    expect(screen.queryByText("mira@studio.dev", { selector: ".account-status-toolbar > span" })).toBeNull(),
  );
  expect(client.command).not.toHaveBeenCalled();
  expect(client.query).not.toHaveBeenCalled();
});
it("USD key/user budgets do not become token quotas and unknown budget amounts are not displayed as zero", async () => {
  localStorage.setItem(PREVIEW_MODE_STORAGE_KEY, "1");
  const client = { command: vi.fn(), query: vi.fn() } as unknown as StudioClient;
  render(<I18nProvider forcedLanguage="en"><PreviewModeProvider switchEnabled><AccountStatusPane client={client} standalone /></PreviewModeProvider></I18nProvider>);
  const table = await screen.findByRole("table");
  const userRow = within(table).getByRole("rowheader", { name: "User budget" }).closest("tr")!;
  expect(within(userRow).getAllByText("Unknown")).toHaveLength(2);
  expect(within(userRow).queryByText(/\$0(?:\.00)?/)).toBeNull();
  expect(within(table).getByText(/25\.00/)).toBeTruthy();
  expect(client.command).not.toHaveBeenCalled();
});

it("automatic reset consent is confirmed for exactly one native window and preview never writes it to Runtime", async () => {
  localStorage.setItem(PREVIEW_MODE_STORAGE_KEY, "1");
  const client = { command: vi.fn(), query: vi.fn() } as unknown as StudioClient;
  render(<I18nProvider forcedLanguage="zh"><PreviewModeProvider switchEnabled><AccountStatusPane client={client} standalone /></PreviewModeProvider></I18nProvider>);
  const picker = await screen.findByRole("combobox", { name: "anthropic 5 小时 重置策略" });
  fireEvent.click(picker);
  fireEvent.click(await screen.findByRole("option", { name: "允许自动使用" }));
  const confirm = screen.getByRole("dialog", { name: "确认自动使用重置券" });
  expect(confirm.textContent).toContain("claudeResets.autoRedeem5h");
  fireEvent.click(within(confirm).getByRole("button", { name: "允许此窗口" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(picker.textContent).toContain("允许自动使用");
  expect(screen.getByRole("combobox", { name: "anthropic Fable 重置策略" }).textContent).toContain("使用前询问");
  expect(client.command).not.toHaveBeenCalled(); expect(client.query).not.toHaveBeenCalled();
});

it("preview account Pin is distinct from cache affinity and survives zh to en to zh without native writes", async () => {
  history.replaceState(null, "", "/?preview=1&marks=off");
  const client = { command: vi.fn(), query: vi.fn() } as unknown as StudioClient;
  const page = (language: "zh" | "en") => <I18nProvider forcedLanguage={language}><PreviewModeProvider switchEnabled><AccountStatusPane client={client} standalone /></PreviewModeProvider></I18nProvider>;
  const view = render(page("zh"));
  const card = await screen.findByRole("region", { name: "anthropic · review@studio.dev" });
  expect(screen.getByText(/已保存的会话重置券/)).toBeTruthy();
  expect(screen.getByRole("region", { name: "litellm · Studio 网关" })).toBeTruthy();
  fireEvent.click(within(card).getByRole("button", { name: "固定账户 Pin" }));
  await waitFor(() => expect(within(card).getByText("已固定（显式 Pin）")).toBeTruthy());
  view.rerender(page("en"));
  expect(within(card).getByText("Pinned (explicit)")).toBeTruthy();
  expect(screen.getByText(/Saved session reset/)).toBeTruthy();
  expect(screen.getByRole("region", { name: "litellm · Studio gateway" })).toBeTruthy();
  expect(screen.getByText("Auto cache affinity", { selector: ".chip" })).toBeTruthy();
  expect(screen.queryByText(/ · Demo/)).toBeNull();
  view.rerender(page("zh"));
  expect(screen.getByText(/已保存的会话重置券/)).toBeTruthy();
  expect(screen.getByRole("region", { name: "litellm · Studio 网关" })).toBeTruthy();
  fireEvent.click(within(card).getByRole("button", { name: "取消账户 Pin" }));
  await waitFor(() => expect(within(card).queryByText("已固定（显式 Pin）")).toBeNull());
  expect(client.command).not.toHaveBeenCalled();
  history.replaceState(null, "", "/");
});

it("real OAuth Pin uses credential identity, disables writes while streaming, and hot-switches without refetching", async () => {
  let oauth = { ...PREVIEW_SESSION_OAUTH, sessionId: "s" };
  const listeners = new Set<(event: ClientEvent) => void>();
  const commands: Record<string, unknown> = {};
  const client = {
    command: vi.fn(async (name: string, input: { credentialId?: number }) => {
      if (name === "session.accounts.pin") oauth = { ...oauth, accounts: oauth.accounts.map(row => ({ ...row, selection: row.credentialId === input.credentialId ? "pinned" : "available" })) };
      if (name === "session.accounts.unpin") oauth = { ...oauth, accounts: oauth.accounts.map(row => ({ ...row, selection: "available" })) };
      const requestId = String(Object.keys(commands).length);
      commands[requestId] = { status: "completed", result: { result: name.startsWith("session.accounts.") ? oauth : getPreviewAccountStatus(false) } };
      return { requestId };
    }), getState: () => ({ commands }),
    subscribe: (_scope: unknown, listener: (event: ClientEvent) => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; },
  } as unknown as StudioClient;
  const capabilities = { capabilities: ["accounts.status", "session.accounts.oauth.list", "session.accounts.pin", "session.accounts.unpin"].map(id => ({ id, grade: "stable" })) } as ClientBootstrap["capabilityManifest"];
  const page = (language: "zh" | "en") => <I18nProvider forcedLanguage={language}><AccountStatusPane client={client} sessionId="s" capabilities={capabilities} standalone /></I18nProvider>;
  const view = render(page("zh"));
  const card = await screen.findByRole("region", { name: "anthropic · review@studio.dev" });
  await waitFor(() => expect((within(card).getByRole("button", { name: "固定账户 Pin" }) as HTMLButtonElement).disabled).toBe(false));
  fireEvent.click(within(card).getByRole("button", { name: "固定账户 Pin" }));
  await waitFor(() => expect(client.command).toHaveBeenCalledWith("session.accounts.pin", { sessionId: "s", provider: "anthropic", credentialId: 3 }));
  await within(card).findByText("已固定（显式 Pin）");
  const publish = (streaming: boolean) => act(() => { for (const listener of listeners) listener({ kind: "snapshot", snapshot: { sessionId: "s", isStreaming: streaming } as OperatorStateSnapshot } as ClientEvent); });
  publish(true);
  expect((within(card).getByRole("button", { name: "取消账户 Pin" }) as HTMLButtonElement).disabled).toBe(true);
  const count = (client.command as ReturnType<typeof vi.fn>).mock.calls.length;
  view.rerender(page("en"));
  expect(within(card).getByText("Pinned (explicit)")).toBeTruthy();
  expect((within(card).getByRole("button", { name: "Unpin account" }) as HTMLButtonElement).disabled).toBe(true);
  view.rerender(page("zh"));
  expect((client.command as ReturnType<typeof vi.fn>).mock.calls.length).toBe(count);
  publish(false);
  fireEvent.click(within(card).getByRole("button", { name: "取消账户 Pin" }));
  await waitFor(() => expect(client.command).toHaveBeenCalledWith("session.accounts.unpin", { sessionId: "s", provider: "anthropic" }));
});

it("old runtimes are not sent account commands", async () => {
  const client = { command: vi.fn() } as unknown as StudioClient;
  render(
    <I18nProvider forcedLanguage="zh">
      <PreviewModeProvider switchEnabled>
        <AccountStatusPane client={client} sessionId="s" standalone />
      </PreviewModeProvider>
    </I18nProvider>,
  );
  expect(await screen.findByRole("alert")).toBeTruthy();
  expect(client.command).not.toHaveBeenCalled();
});

it("localizes the native routing policy and timestamps without another account read", async () => {
  const time = Date.parse("2026-08-20T15:04:05Z");
  const previewStatus = getPreviewAccountStatus(false);
  const status = { ...previewStatus, refreshedAt: time, accounts: [{ ...previewStatus.accounts[0]!,
    policy: { priority: 1250, reservePct: 3.5, reserveSource: "override", state: "inside-reserve", remainingPct: 12.5 },
    limits: [{ id: "5h", label: "Native window", status: "ok", resetsAt: time }],
    resets: { ...previewStatus.accounts[0]!.resets, credits: [{ ...previewStatus.accounts[0]!.resets.credits[0]!, expiresAt: new Date(time).toISOString() }] },
  }], unassigned: [] };
  const commands: Record<string, unknown> = {};
  const command = vi.fn(async () => {
    commands.status = { status: "completed", result: { result: status } };
    return { requestId: "status" };
  });
  const client = { command, getState: () => ({ commands }), subscribe: () => () => {} } as unknown as StudioClient;
  const capabilities = { capabilities: [{ id: "accounts.status", grade: "stable" }] } as ClientBootstrap["capabilityManifest"];
  const page = (language: "zh" | "en") => <I18nProvider forcedLanguage={language}><AccountStatusPane client={client} capabilities={capabilities} standalone /></I18nProvider>;
  const view = render(page("zh"));
  expect(await screen.findByText(/优先级 1,250.*保留 3.5%.*账户覆盖.*处于保留额度内.*剩余 12.5%/)).toBeTruthy();
  expect(view.container.querySelector(".account-status-time")!.textContent).toContain(new Date(time).toLocaleString("zh-CN"));
  view.rerender(page("en"));
  expect(screen.getByText(/Priority 1,250.*Reserve 3.5%.*override.*Inside reserve.*12.5% left/)).toBeTruthy();
  for (const selector of [".account-status-time", ".account-quota-status", ".account-credits .tiny"]) {
    expect(view.container.querySelector(selector)!.textContent).toContain(new Date(time).toLocaleString("en-US"));
  }
  view.rerender(page("zh"));
  expect(screen.getByText(/优先级 1,250.*剩余 12.5%/)).toBeTruthy();
  expect(command).toHaveBeenCalledOnce();
});
