import { act, cleanup, fireEvent, render, renderHook, screen, waitFor } from "@testing-library/react";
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
  expect(command).toHaveBeenCalledWith("models.auth.login", { sessionId: "owner", providerId: "otari" });
  expect(client.query).not.toHaveBeenCalledWith("models.auth.deviceCode.read", expect.anything());
});

it("preview credentials and login never send secrets or requests to Host", async () => {
  const client = { query: vi.fn(), command: vi.fn() } as unknown as StudioClient;
  const { result } = renderHook(() => useModelAuth({ client }, true, true));
  await act(async () => { await vi.dynamicImportSettled(); });
  expect(result.current.providers?.some(row => row.id === "liquid")).toBe(true);
  await act(async () => { await result.current.key("liquid", "preview-entered-secret"); });
  expect(JSON.stringify(result.current.providers)).not.toContain("preview-entered-secret");
  expect(client.query).not.toHaveBeenCalled(); expect(client.command).not.toHaveBeenCalled();
});

function loginClient() {
  const provider = { ...status.providers[0], id: "github-copilot", name: "GitHub Copilot", kind: "oauth" };
  const deviceCode = { url: "https://github.com/login/device", userCode: "ABCD-1234" };
  const readCode = vi.fn(async () => ({ deviceCode }));
  const query = vi.fn(async (name: string) => name === "models.auth.deviceCode.read"
    ? readCode() : { ...status, providers: [provider] });
  const command = vi.fn(async (name: string, _input: unknown) => ({ requestId: name }));
  const listeners = new Map<string, (event: ClientEvent) => void>();
  const client = {
    query, command,
    subscribe: ({ requestId }: { requestId: string }, listener: (event: ClientEvent) => void) => {
      listeners.set(requestId, listener);
      return () => { listeners.delete(requestId); };
    },
  } as unknown as StudioClient;
  const context = {
    client, sessionId: "owner", available: true,
    capabilities: { capabilities: [...capabilities!.capabilities, { id: "models.auth.deviceCode.read", grade: "stable" }] } as ClientBootstrap["capabilityManifest"],
  };
  const complete = (requestId: string, result: unknown) => act(async () => {
    listeners.get(requestId)!({ kind: "command.receipt", receipt: { requestId, status: "completed", result } } as ClientEvent);
  });
  const writeText = vi.fn(async (_text: string) => {});
  const openUrl = vi.fn(async () => {});
  vi.stubGlobal("navigator", Object.create(navigator, { clipboard: { value: { writeText } } }));
  vi.stubGlobal("ompStudioChrome", { openUrl });
  const page = (language: "zh" | "en") => <I18nProvider forcedLanguage={language}><SignInBox context={context} /></I18nProvider>;
  const start = async () => {
    const { rerender } = render(page("zh"));
    const button = screen.getByRole("button", { name: "原生登录" }) as HTMLButtonElement;
    await waitFor(() => expect(button.disabled).toBe(false));
    fireEvent.click(button);
    return (language: "zh" | "en") => rerender(page(language));
  };
  return { start, deviceCode, readCode, writeText, openUrl, complete, command, query, context };
}

it("leaves the clipboard alone until requested, then copies before opening the sign-in page", async () => {
  const { start, deviceCode, writeText, openUrl, command, query, complete } = loginClient();
  const language = await start();
  await screen.findByText(deviceCode.userCode);
  const signIn = command.mock.calls[0]![1];
  expect(signIn).toEqual({ sessionId: "owner", providerId: "github-copilot", attemptId: expect.any(String) });
  expect(query).toHaveBeenCalledWith("models.auth.deviceCode.read", signIn);
  expect(writeText).not.toHaveBeenCalled();
  expect(openUrl).not.toHaveBeenCalled();
  language("en");
  expect(screen.getByRole("link", { name: "Open without copying" }).getAttribute("href")).toBe(deviceCode.url);
  fireEvent.click(screen.getByRole("button", { name: "Copy code" }));
  await screen.findByRole("button", { name: "Copied" });
  expect(openUrl).not.toHaveBeenCalled();
  language("zh");
  fireEvent.click(screen.getByRole("button", { name: "复制并打开登录页" }));
  await waitFor(() => expect(openUrl).toHaveBeenCalledExactlyOnceWith({ url: deviceCode.url }));
  expect(writeText).toHaveBeenLastCalledWith(deviceCode.userCode);
  expect(writeText.mock.invocationCallOrder[1]).toBeLessThan(openUrl.mock.invocationCallOrder[0]!);
  await complete("models.auth.login", { providerId: "github-copilot", authenticated: true, cancelled: false });
  expect(screen.queryByText(deviceCode.userCode)).toBeNull();
});

it("keeps the code and direct link available when clipboard access is denied", async () => {
  const { start, writeText, openUrl, deviceCode } = loginClient();
  writeText.mockRejectedValueOnce(new Error("denied"));
  const language = await start();
  fireEvent.click(await screen.findByRole("button", { name: "复制并打开登录页" }));
  await screen.findByText(/复制失败/);
  language("en");
  expect(screen.getByText(/copy it manually/)).toBeTruthy();
  expect(screen.getByText(deviceCode.userCode)).toBeTruthy();
  expect(screen.getByRole("link", { name: "Open without copying" })).toBeTruthy();
  expect(openUrl).not.toHaveBeenCalled();
});

it("keeps the direct link when the system browser fails to open", async () => {
  const { start, openUrl, writeText, deviceCode, complete } = loginClient();
  openUrl.mockRejectedValueOnce(new Error("No browser"));
  await start();
  fireEvent.click(await screen.findByRole("button", { name: "复制并打开登录页" }));
  await screen.findByText(/代码已复制/);
  expect(screen.getByRole("link", { name: "仅打开登录页" }).getAttribute("href")).toBe(deviceCode.url);
  expect(writeText).toHaveBeenCalledExactlyOnceWith(deviceCode.userCode);
  await complete("models.auth.login", { providerId: "github-copilot", authenticated: false, cancelled: true });
});

it("stops repeated failures, then retries the same login in the current language", async () => {
  const { start, readCode, deviceCode, command, complete } = loginClient();
  for (let i = 0; i < 3; i++) readCode.mockRejectedValueOnce(new Error("offline"));
  const language = await start();
  await screen.findByText("无法读取设备码", {}, { timeout: 4000 });
  language("en");
  fireEvent.click(screen.getByRole("button", { name: "Retry" }));
  await screen.findByText(deviceCode.userCode);
  language("zh");
  expect(screen.queryByText("无法读取设备码")).toBeNull();
  expect(command).toHaveBeenCalledTimes(1);
  await complete("models.auth.login", { providerId: "github-copilot", authenticated: false, cancelled: true });
});

it("cancelling while a clipboard write is in progress prevents a late browser launch", async () => {
  const { start, writeText, openUrl, command, complete } = loginClient();
  const clipboard = Promise.withResolvers<void>();
  writeText.mockReturnValueOnce(clipboard.promise);
  await start();
  fireEvent.click(await screen.findByRole("button", { name: "复制并打开登录页" }));
  fireEvent.click(screen.getByRole("button", { name: "取消登录" }));
  expect(command).toHaveBeenCalledWith("models.auth.cancel", command.mock.calls[0]![1]);
  await act(async () => clipboard.resolve());
  expect(openUrl).not.toHaveBeenCalled();
  await complete("models.auth.cancel", { cancelled: true });
  expect(screen.queryByText("ABCD-1234")).toBeNull();
  await complete("models.auth.login", { providerId: "github-copilot", authenticated: false, cancelled: true });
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
  expect(screen.getByText(/剩余 \d+:\d+/)).toBeTruthy();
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
