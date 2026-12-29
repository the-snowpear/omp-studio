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

it.each(["redeemed", "refused", "unknown", "lost"])("confirms the exact credit and only reads to reconcile %s", async state => {
  const snapshot = getPreviewAccountStatus(false);
  const account = snapshot.accounts[0]!;
  const creditId = account.resets.credits[0]!.creditId;
  const status = { ...snapshot, accounts: [account] };
  const commands: Record<string, unknown> = {};
  const command = vi.fn(async (name: string, _input: unknown) => {
    const requestId = String(Object.keys(commands).length);
    if (name === "accounts.reset.redeem") {
      commands[requestId] = state === "lost" ? { status: "outcome_unknown", reason: "disconnected" }
        : { status: "completed", result: { result: { state, code: state === "refused" ? "offer_changed" : "reset" } } };
    } else commands[requestId] = { status: "completed", result: { result: status } };
    return { requestId };
  });
  const client = { command, getState: () => ({ commands }), subscribe: () => () => {} } as unknown as StudioClient;
  const capabilities = { capabilities: ["accounts.status", "accounts.status.details", "accounts.reset.redeem"].map(id => ({ id, grade: "stable" })) } as ClientBootstrap["capabilityManifest"];
  const page = (language: "zh" | "en") => <I18nProvider forcedLanguage={language}><AccountStatusPane standalone sessionId="s" capabilities={capabilities} client={client} /></I18nProvider>;
  const view = render(page("zh"));
  fireEvent.click(await screen.findByRole("button", { name: "使用此券" }));
  fireEvent.click(screen.getByRole("button", { name: "取消" }));
  expect(command).toHaveBeenCalledTimes(1);
  fireEvent.click(screen.getByRole("button", { name: "使用此券" }));
  view.rerender(page("en"));
  const dialog = screen.getByRole("dialog", { name: "Confirm saved reset" });
  expect(dialog.textContent).toContain("anthropic · mira@studio.dev");
  expect(dialog.textContent).toContain("Credential #1");
  expect(dialog.textContent).toContain("#00000001");
  view.rerender(page("zh"));
  const spend = screen.getByRole("button", { name: "确认消耗一张" });
  fireEvent.click(spend); fireEvent.click(spend);
  await waitFor(() => expect(command).toHaveBeenCalledTimes(3));
  expect(command.mock.calls[1]).toEqual(["accounts.reset.redeem", { sessionId: "s", provider: "anthropic", credentialId: 1, creditId, confirmed: true }]);
  expect(command.mock.calls[2]).toEqual(["accounts.status.details", { refresh: true }]);
  expect(await screen.findByText(state === "redeemed" ? /已使用一张/ : state === "refused" ? /账户或券已变化/ : /不要重复提交/)).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "刷新额度" }));
  await waitFor(() => expect(command).toHaveBeenCalledTimes(4));
  expect(command.mock.calls[3]).toEqual(["accounts.status.details", { refresh: true }]);
});

it("keeps reset preview local and localizes the same confirmation, overages, provenance and shared windows", async () => {
  localStorage.setItem(PREVIEW_MODE_STORAGE_KEY, "1");
  const client = { command: vi.fn(), query: vi.fn() } as unknown as StudioClient;
  const page = (language: "zh" | "en") => <I18nProvider forcedLanguage={language}><PreviewModeProvider switchEnabled><AccountStatusPane client={client} standalone /></PreviewModeProvider></I18nProvider>;
  const view = render(page("zh"));
  fireEvent.click(await screen.findByRole("button", { name: "使用此券" }));
  expect(screen.getByText("125.0%")).toBeTruthy();
  expect(screen.getByText(/剩余 -2.5 kWh/)).toBeTruthy();
  view.rerender(page("en"));
  expect(screen.getByText(/Environment · NEURALWATT_API_KEY/)).toBeTruthy();
  expect(screen.getByText("Rolling 5-hour window")).toBeTruthy();
  expect(screen.getByText(/Metered this month/)).toBeTruthy();
  expect(screen.getByRole("dialog").textContent).toContain("Saved session reset");
  view.rerender(page("zh"));
  fireEvent.click(screen.getByRole("button", { name: "确认消耗一张" }));
  expect(await screen.findByText(/已使用一张/)).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "刷新额度" }));
  expect(screen.queryByRole("button", { name: "使用此券" })).toBeNull();
  expect(client.command).not.toHaveBeenCalled();
  expect(client.query).not.toHaveBeenCalled();
});

it("preserves negative USD as debt, reports native provenance and keeps legacy reset peers read-only", async () => {
  const snapshot = getPreviewAccountStatus(false);
  const status = { ...snapshot, currentSource: { provider: "neuralwatt", description: "env (over local store)" },
    accounts: [{ ...snapshot.accounts[0]!, limits: [{ id: "neuralwatt:credits", label: "API credits", status: "exhausted", amount: { unit: "usd", remaining: -1.25 } }] }] };
  const command = vi.fn(async () => ({ requestId: "read" }));
  const client = { command, getState: () => ({ commands: { read: { status: "completed", result: { result: status } } } }), subscribe: () => () => {} } as unknown as StudioClient;
  const capabilities = { capabilities: ["accounts.status", "accounts.status.details"].map(id => ({ id, grade: "stable" })) } as ClientBootstrap["capabilityManifest"];
  const page = (language: "zh" | "en") => <I18nProvider forcedLanguage={language}><AccountStatusPane standalone sessionId="s" capabilities={capabilities} client={client} /></I18nProvider>;
  const view = render(page("zh"));
  expect(await screen.findByText(/欠费.*1.25/)).toBeTruthy();
  expect(screen.getByText(/env \(over local store\)/)).toBeTruthy();
  expect(screen.queryByRole("button", { name: "使用此券" })).toBeNull();
  view.rerender(page("en"));
  expect(screen.getByText(/Debt.*1.25/)).toBeTruthy();
  expect(screen.getByText(/Saved resets are read-only/)).toBeTruthy();
  view.rerender(page("zh"));
  expect(screen.getByText(/欠费.*1.25/)).toBeTruthy();
  expect(command).toHaveBeenCalledOnce();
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
