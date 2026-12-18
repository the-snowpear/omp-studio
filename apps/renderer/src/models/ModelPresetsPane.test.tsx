import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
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
  }
});
