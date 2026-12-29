import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { ClientBootstrap, StudioClient } from "@omp-studio/client-contract";
import { I18nProvider } from "../i18n";
import { PreviewModeProvider } from "../preview/PreviewContext";
import { PREVIEW_MODE_STORAGE_KEY } from "../preview/mode";
import { ModelPresetsPane } from "./ModelPresetsPane";

afterEach(() => { cleanup(); localStorage.clear(); });

it.each([false, true])("leaves the preset without deleting it and keeps confirmation across language changes (preview %s)", async preview => {
  if (preview) localStorage.setItem(PREVIEW_MODE_STORAGE_KEY, "1");
  let active = true;
  const capabilities = {
    capabilities: ["models.presets.list", "models.presets.clear", "runtime.views.workbenchRead"].map(id => ({ id, grade: "stable" })),
  } as ClientBootstrap["capabilityManifest"];
  const query = vi.fn(async () => ({
    presets: [{ name: "everyday", active, source: "global", roles: { default: "a/b", review: null } }], canClear: active,
    ...(active && { unsavedPreset: { name: "everyday", roles: ["review"], thinking: "high" } }),
  }));
  const command = vi.fn(async () => { active = false; return { requestId: "switch" }; });
  const client = {
    query, command,
    subscribe(_scope: unknown, receive: (event: unknown) => void) {
      queueMicrotask(() => receive({ kind: "command.receipt", receipt: { requestId: "switch", status: "completed", result: { result: { outcome: "switched" } } } }));
      return () => {};
    },
  } as unknown as StudioClient;
  const page = (lang: "zh" | "en") => <I18nProvider forcedLanguage={lang}><PreviewModeProvider switchEnabled>
    <ModelPresetsPane client={client} sessionId="s" available capabilities={capabilities} />
  </PreviewModeProvider></I18nProvider>;
  const view = render(page("zh"));
  fireEvent.click(await screen.findByRole("button", { name: "停用预设" }));
  view.rerender(page("en"));
  expect(screen.getByText(/Default thinking High/).textContent).toContain(preview ? "task" : "review");
  expect(screen.getByRole("dialog", { name: "Confirm preset action" }).textContent).toContain("Saved presets remain available");
  view.rerender(page("zh"));
  fireEvent.click(screen.getByRole("button", { name: "确认" }));
  await waitFor(() => expect(screen.queryByRole("button", { name: "停用预设" })).toBeNull());
  expect(screen.getByRole("heading", { name: "everyday" })).toBeTruthy();
  expect(screen.queryByText(/有未保存的修改/)).toBeNull();
  if (preview) {
    expect(query).not.toHaveBeenCalled();
    expect(command).not.toHaveBeenCalled();
  } else {
    expect(command).toHaveBeenCalledExactlyOnceWith("models.presets.clear", { sessionId: "s" });
    expect(query).toHaveBeenCalledTimes(2);
  }
});

it("does not repeat a completed preset change if the list refresh fails or an older list arrives late", async () => {
  const capabilities = {
    capabilities: ["models.presets.list", "models.presets.clear", "runtime.views.workbenchRead"].map(id => ({ id, grade: "stable", version: 1 })),
  } as ClientBootstrap["capabilityManifest"];
  const initial = { presets: [{ name: "work", active: true, source: "global", roles: { default: "a/b" } }], canClear: true };
  let resolveOlder!: (list: typeof initial) => void;
  const older = new Promise<typeof initial>(resolve => { resolveOlder = resolve; });
  const query = vi.fn().mockResolvedValueOnce(initial).mockReturnValueOnce(older)
    .mockRejectedValueOnce(new Error("Reload interrupted"))
    .mockResolvedValue({ presets: [{ ...initial.presets[0], active: false }], canClear: false });
  const command = vi.fn(async () => ({ requestId: "clear" }));
  const client = {
    query, command,
    getState: () => ({ commands: { clear: { requestId: "clear", status: "completed", result: { result: { outcome: "switched" } } } } }),
  } as unknown as StudioClient;
  const page = (language: "zh" | "en", visible = true) => <I18nProvider forcedLanguage={language}><PreviewModeProvider switchEnabled>
    <ModelPresetsPane client={client} sessionId="s" available visible={visible} capabilities={capabilities} />
  </PreviewModeProvider></I18nProvider>;
  const view = render(page("zh"));
  fireEvent.click(await screen.findByRole("button", { name: "停用预设" }));
  view.rerender(page("en", false));
  view.rerender(page("en", true));
  fireEvent.click(screen.getByRole("button", { name: "Confirm" }));
  expect((await screen.findByRole("alert")).textContent).toContain("Reload interrupted");
  expect(screen.getByText("Model configuration updated")).toBeTruthy();
  expect(screen.queryByRole("dialog")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Retry" }));
  expect(await screen.findByText("Current setup matches no preset")).toBeTruthy();
  await act(async () => { resolveOlder(initial); await older; });
  expect(screen.queryByRole("button", { name: "Stop using preset" })).toBeNull();
  expect(screen.queryByRole("alert")).toBeNull();
  expect(command).toHaveBeenCalledExactlyOnceWith("models.presets.clear", { sessionId: "s" });
});

it("refreshes the list without resetting role drafts when deleting an inactive preset", async () => {
  const capabilities = {
    capabilities: ["models.presets.list", "models.presets.delete", "runtime.views.workbenchRead"].map(id => ({ id, grade: "stable" })),
  } as ClientBootstrap["capabilityManifest"];
  const models = ["coding-router", "coding-router:max"].map(id => ({ id, selector: `nanogpt/${id}` }));
  const current = { name: "current", active: true, source: "global", roles: { plan: "nanogpt/coding-router:max" } };
  const unused = { ...current, name: "unused", active: false };
  const onChanged = vi.fn();
  const client = {
    query: vi.fn().mockResolvedValueOnce({ presets: [current, unused] }).mockResolvedValueOnce({ presets: [current] }).mockResolvedValue({ presets: [] }),
    command: vi.fn(async () => ({ requestId: "delete" })),
    getState: () => ({ commands: { delete: { requestId: "delete", status: "completed", result: { result: { outcome: "deleted" } } } } }),
  } as unknown as StudioClient;
  render(<I18nProvider forcedLanguage="en"><ModelPresetsPane client={client} sessionId="s" available
    capabilities={capabilities} models={models} onChanged={onChanged} /></I18nProvider>);
  fireEvent.click(await screen.findByRole("button", { name: "unused" }));
  const remove = () => {
    fireEvent.click(screen.getByRole("button", { name: "Delete" }));
    fireEvent.click(screen.getByRole("button", { name: "Confirm" }));
  };
  remove();
  await waitFor(() => expect(screen.queryByRole("button", { name: "unused" })).toBeNull());
  expect(screen.getByRole("list", { name: "Role chain" }).textContent).toContain("coding-router:max");
  expect(onChanged).not.toHaveBeenCalled();
  remove();
  await waitFor(() => expect(onChanged).toHaveBeenCalledOnce());
});

it("invalidates the pending save confirmation when the preset name changes", async () => {
  localStorage.setItem(PREVIEW_MODE_STORAGE_KEY, "1");
  const client = { command: vi.fn() } as unknown as StudioClient;
  render(<I18nProvider forcedLanguage="zh"><PreviewModeProvider switchEnabled>
    <ModelPresetsPane client={client} sessionId="s" available />
  </PreviewModeProvider></I18nProvider>);
  const name = screen.getByRole("textbox");
  fireEvent.change(name, { target: { value: "everyday" } });
  fireEvent.click(screen.getByRole("button", { name: "保存预设" }));
  expect(screen.getByRole("dialog").textContent).toContain("everyday");
  fireEvent.change(name, { target: { value: "weekend" } });
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(client.command).not.toHaveBeenCalled();
});

it("blocks legacy preset switches in session storage and drops an old transcript's confirmation and name", async () => {
  const query = vi.fn(async () => ({
    presets: [{ name: "everyday", active: true, source: "global", roles: { default: "a/b" } }], canClear: true,
  }));
  const command = vi.fn();
  const client = { query, command } as unknown as StudioClient;
  const page = (sessionId: string, modern: boolean) => {
    const ids = ["runtime.views.workbenchRead", "models.presets.list", "models.presets.clear", "models.presets.apply"];
    if (modern) ids.push("session.modelRoles.get");
    const capabilities = { capabilities: ids.map(id => ({ id, grade: "stable" })) } as ClientBootstrap["capabilityManifest"];
    return <I18nProvider forcedLanguage="en">
      <ModelPresetsPane client={client} sessionId={sessionId} available capabilities={capabilities} sessionStorage />
    </I18nProvider>;
  };
  const view = render(page("first", true));
  fireEvent.change(screen.getByRole("textbox"), { target: { value: "private" } });
  fireEvent.click(await screen.findByRole("button", { name: "Apply preset" }));
  expect(screen.getByRole("dialog").textContent).toContain("without changing the startup preset");
  view.rerender(page("second", false));
  expect(screen.queryByRole("dialog")).toBeNull();
  expect((screen.getByRole("textbox") as HTMLInputElement).value).toBe("");
  for (const name of ["Apply preset", "Stop using preset"]) {
    const button = await screen.findByRole("button", { name });
    expect(button.hasAttribute("disabled")).toBe(true);
    fireEvent.click(button);
  }
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(command).not.toHaveBeenCalled();
});
