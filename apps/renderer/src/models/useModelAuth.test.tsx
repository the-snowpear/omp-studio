import { act, cleanup, fireEvent, render, renderHook, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { ClientBootstrap, ClientEvent, StudioClient } from "@omp-studio/client-contract";
import { I18nProvider } from "../i18n";
import { PreviewSurface } from "../preview/PreviewContext";
import { NativeModelAccessPane } from "./NativeModelAccessPane";
import { useModelAuth, type ModelServiceContext } from "./useModelAuth";

const capabilities = { capabilities: ["models.auth.providers.read", "models.auth.login", "models.auth.cancel", "models.auth.key.set", "models.auth.key.remove"].map(id => ({ id, grade: "stable" })) } as ClientBootstrap["capabilityManifest"];
const status = { sessionId: "owner", providers: [{ id: "otari", name: "Otari", kind: "api-key", available: true, authenticated: true, credentials: [] }] };

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function SignInBox({ context, preview = false }: { context: ModelServiceContext; preview?: boolean }) {
  const auth = useModelAuth(context, preview, true);
  return <PreviewSurface preview={preview}>
    <NativeModelAccessPane context={context} auth={auth} visible accounts selected={preview ? "kiro" : "github-copilot"} onSelect={() => {}} />
  </PreviewSurface>;
}

it("native credential reads are visibility-scoped and never replace an unavailable read with preview data", async () => {
  const query = vi.fn(async () => status);
  const client = { query } as unknown as StudioClient;
  const context = { client, sessionId: "owner", available: true, capabilities };
  const { result, rerender } = renderHook(({ visible }) => useModelAuth(context, false, visible), { initialProps: { visible: false } });
  expect(query).not.toHaveBeenCalled(); expect(result.current.providers).toBeUndefined();
  rerender({ visible: true });
  await waitFor(() => expect(result.current.providers?.[0]?.id).toBe("otari"));
  expect(query).toHaveBeenCalledWith("models.auth.providers.read", { sessionId: "owner" });
});

it("hiding a pending login sends native cancel for its session and never falls back to RPC or terminal login", async () => {
  let accept!: (value: { requestId: string }) => void;
  const commands: Record<string, unknown> = {};
  const command = vi.fn((kind: string) => {
    if (kind === "models.auth.login") return new Promise<{ requestId: string }>(resolve => { accept = resolve; });
    return Promise.resolve({ requestId: "cancel" });
  });
  const client = { query: vi.fn(async () => status), command, getState: () => ({ commands }) } as unknown as StudioClient;
  const context = { client, sessionId: "owner", available: true, capabilities };
  const { result, rerender } = renderHook(({ visible }) => useModelAuth(context, false, visible), { initialProps: { visible: true } });
  await waitFor(() => expect(result.current.providers).toBeDefined());
  let running!: Promise<boolean>;
  act(() => { running = result.current.login("otari"); });
  rerender({ visible: false });
  expect(command).toHaveBeenCalledWith("models.auth.cancel", { sessionId: "owner", providerId: "otari" });
  commands.login = { status: "completed", result: { providerId: "otari", authenticated: true, cancelled: false } };
  await act(async () => { accept({ requestId: "login" }); await running; });
  expect(result.current.providers).toBeUndefined();
  expect(command.mock.calls.map(([kind]) => kind)).toEqual(["models.auth.login", "models.auth.cancel"]);
});

it("preview credentials and login never send secrets or requests to Host", async () => {
  const client = { query: vi.fn(), command: vi.fn() } as unknown as StudioClient;
  const { result } = renderHook(() => useModelAuth({ client }, true, true));
  await waitFor(() => expect(result.current.providers?.some(row => row.id === "liquid")).toBe(true));
  await act(async () => { await result.current.key("liquid", "preview-entered-secret"); });
  expect(JSON.stringify(result.current.providers)).not.toContain("preview-entered-secret");
  expect(client.query).not.toHaveBeenCalled(); expect(client.command).not.toHaveBeenCalled();
});

it.each([true, false])("shows the live code beside the timer and handles automatic clipboard success=%s", async autoCopy => {
  const providerId = "github-copilot";
  const url = "https://github.com/login/device";
  const userCode = "ABCD-1234";
  const provider = { ...status.providers[0], id: providerId, name: "GitHub Copilot", kind: "oauth" };
  const query = vi.fn(async (name: string) => name === "models.auth.deviceCode.read"
    ? { deviceCode: { url, userCode } }
    : { ...status, providers: [provider] });
  let onReceipt: (event: ClientEvent) => void = () => {};
  const client = {
    query,
    command: vi.fn(async () => ({ requestId: "login" })),
    subscribe: vi.fn((_scope, listener: typeof onReceipt) => { onReceipt = listener; return () => {}; }),
  } as unknown as StudioClient;
  const context = {
    client, sessionId: "owner", available: true,
    capabilities: { ...capabilities, capabilities: [...capabilities!.capabilities, { id: "models.auth.deviceCode.read", grade: "stable" }] } as ClientBootstrap["capabilityManifest"],
  };
  const writeText = vi.fn(async (_text: string) => {});
  if (!autoCopy) writeText.mockRejectedValueOnce(new Error("Clipboard access denied"));
  const openUrl = vi.fn(async () => {});
  vi.stubGlobal("navigator", Object.create(navigator, { clipboard: { value: { writeText } } }));
  vi.stubGlobal("ompStudioChrome", { openUrl });
  const page = (language: "zh" | "en") => <I18nProvider forcedLanguage={language}><SignInBox context={context} /></I18nProvider>;
  const { rerender } = render(page("zh"));
  await waitFor(() => expect((screen.getByRole("button", { name: "原生登录" }) as HTMLButtonElement).disabled).toBe(false));
  fireEvent.click(screen.getByRole("button", { name: "原生登录" }));

  const code = await screen.findByText(userCode);
  const login = code.closest("[role=status]") as HTMLElement;
  expect(within(login).getByText(/剩余 \d+:\d+/)).toBeTruthy();
  expect(screen.queryByRole("dialog")).toBeNull();
  await waitFor(() => expect(openUrl).toHaveBeenCalledExactlyOnceWith({ url }));
  expect(writeText).toHaveBeenCalledExactlyOnceWith(userCode);
  expect(writeText.mock.invocationCallOrder[0]).toBeLessThan(openUrl.mock.invocationCallOrder[0]!);
  const signIn = vi.mocked(client.command).mock.calls.find(([name]) => name === "models.auth.login")?.[1];
  expect(query).toHaveBeenCalledWith("models.auth.deviceCode.read", signIn);
  expect(signIn).toEqual({ sessionId: "owner", providerId, attemptId: expect.any(String) });

  rerender(page("en"));
  expect(within(login).getByRole("link", { name: "Open sign-in page" }).getAttribute("href")).toBe(url);
  if (!autoCopy) fireEvent.click(within(login).getByRole("button", { name: "Copy code" }));
  expect(await within(login).findByRole("button", { name: "Copied" })).toBeTruthy();
  rerender(page("zh"));
  expect(within(login).getByText("设备代码")).toBeTruthy();
  expect(writeText).toHaveBeenCalledTimes(autoCopy ? 1 : 2);
  act(() => onReceipt({
    kind: "command.receipt",
    receipt: { requestId: "login", status: "completed", result: { providerId, authenticated: true, cancelled: false } },
  } as ClientEvent));
  await waitFor(() => expect(screen.queryByText(userCode)).toBeNull());
});

it("the preview shows a sign-in code and timer without opening a browser or writing the clipboard", async () => {
  const writeText = vi.fn(async () => {});
  const openUrl = vi.fn(async () => {});
  vi.stubGlobal("navigator", Object.create(navigator, { clipboard: { value: { writeText } } }));
  vi.stubGlobal("ompStudioChrome", { openUrl });
  const client = { command: vi.fn(), query: vi.fn() } as unknown as StudioClient;
  const context = { client };
  const page = (language: "zh" | "en") => <I18nProvider forcedLanguage={language}><SignInBox context={context} preview /></I18nProvider>;
  const { rerender } = render(page("zh"));
  await waitFor(() => expect((screen.getByRole("button", { name: "原生登录" }) as HTMLButtonElement).disabled).toBe(false));
  fireEvent.click(screen.getByRole("button", { name: "原生登录" }));
  const code = await screen.findByText("DEMO-1234");
  expect(within(code.closest("[role=status]") as HTMLElement).getByText(/剩余 \d+:\d+/)).toBeTruthy();
  rerender(page("en"));
  expect(screen.getByText("DEMO-1234")).toBe(code);
  expect(screen.getByText("Device code")).toBeTruthy();
  rerender(page("zh"));
  fireEvent.click(screen.getByRole("button", { name: "取消登录" }));
  await waitFor(() => expect(screen.queryByText("DEMO-1234")).toBeNull());
  expect(client.command).not.toHaveBeenCalled();
  expect(client.query).not.toHaveBeenCalled();
  expect(writeText).not.toHaveBeenCalled();
  expect(openUrl).not.toHaveBeenCalled();
});

it.each([false, true])("cancelling while copying prevents browser launch with cancel receipt settled=%s", async cancelSettled => {
  const providerId = "github-copilot";
  const clipboard = Promise.withResolvers<void>();
  const writeText = vi.fn(() => clipboard.promise);
  const openUrl = vi.fn(async () => {});
  vi.stubGlobal("navigator", Object.create(navigator, { clipboard: { value: { writeText } } }));
  vi.stubGlobal("ompStudioChrome", { openUrl });
  const listeners = new Map<string, (event: ClientEvent) => void>();
  const client = {
    query: vi.fn(async (name: string) => name === "models.auth.deviceCode.read"
      ? { deviceCode: { url: "https://github.com/login/device", userCode: "ABCD-1234" } }
      : status),
    command: vi.fn(async (name: string) => ({ requestId: name })),
    subscribe: ({ requestId }: { requestId: string }, listener: (event: ClientEvent) => void) => {
      listeners.set(requestId, listener);
      return () => { listeners.delete(requestId); };
    },
  } as unknown as StudioClient;
  const context = {
    client, sessionId: "owner", available: true,
    capabilities: { capabilities: [...capabilities!.capabilities, { id: "models.auth.deviceCode.read", grade: "stable" }] } as ClientBootstrap["capabilityManifest"],
  };
  const complete = (requestId: string, result: unknown) => listeners.get(requestId)!({
    kind: "command.receipt",
    receipt: { requestId, status: "completed", result },
  } as ClientEvent);
  const { result } = renderHook(() => useModelAuth(context, false, true));

  let login!: Promise<boolean>;
  act(() => { login = result.current.login(providerId); });
  await waitFor(() => expect(writeText).toHaveBeenCalledOnce());
  expect(result.current.deviceCode?.info.userCode).toBe("ABCD-1234");
  let cancel!: Promise<void>;
  await act(async () => { cancel = result.current.cancel(); });
  expect(client.command).toHaveBeenCalledWith("models.auth.cancel", { sessionId: "owner", providerId });
  const confirmCancel = async () => {
    await act(async () => { complete("models.auth.cancel", { cancelled: true }); await cancel; });
  };
  if (cancelSettled) await confirmCancel();
  await act(async () => { clipboard.resolve(); });
  expect(openUrl).not.toHaveBeenCalled();
  if (!cancelSettled) await confirmCancel();
  expect(result.current.deviceCode).toBeUndefined();
  expect(result.current.loginPending).toBe(false);
  await act(async () => {
    complete("models.auth.login", { providerId, authenticated: false, cancelled: true });
    expect(await login).toBe(false);
  });
});
