import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { StudioClient } from "@omp-studio/client-contract";
import { I18nProvider } from "../i18n";
import { PreviewModeProvider } from "../preview/PreviewContext";
import { PREVIEW_MODE_STORAGE_KEY } from "../preview/mode";
import { ComposerTray } from "./ComposerTray";
import { SessionNotices } from "./SessionNotices";

afterEach(() => { cleanup(); localStorage.clear(); });

it.each([false, true])("keeps the pending method and unsaved roles visible when the locale changes (preview %s)", async preview => {
  if (preview) localStorage.setItem(PREVIEW_MODE_STORAGE_KEY, "1");
  const command = vi.fn(async () => ({ requestId: "cancel" }));
  const client = {
    command,
    subscribe(_: unknown, receive: (event: unknown) => void) {
      queueMicrotask(() => receive({ kind: "command.receipt", receipt: { requestId: "cancel", status: "completed", result: { result: {} } } }));
      return () => {};
    },
  } as unknown as StudioClient;
  const open = vi.fn();
  const page = (lang: "zh" | "en", pending = true) => <I18nProvider forcedLanguage={lang}>
    <PreviewModeProvider switchEnabled><ComposerTray>
      <SessionNotices client={client} sessionId="s" showDemo canCancel onPresets={open} state={{
        ...(pending && { pendingCompaction: { id: "cold", reason: "model-switch", method: "spotlight", contextTokens: 50000, thresholdTokens: 45000, targetTokens: 16384 } }),
        unsavedPreset: { name: "ops", roles: ["deploy"], thinking: "high" },
      }} />
    </ComposerTray></PreviewModeProvider>
  </I18nProvider>;
  const view = render(page("zh"));
  fireEvent.click(await screen.findByRole("button", { name: "会话提示 2" }));
  expect(screen.getByText(/已切换模型/)).toBeTruthy();
  expect(view.container.textContent).toContain(preview ? "shake" : "spotlight");
  view.rerender(page("en"));
  expect(screen.getByText(/Default thinking High/).textContent).toContain(preview ? "task" : "deploy");
  fireEvent.click(screen.getByRole("button", { name: "Manage presets" }));
  expect(open).toHaveBeenCalledOnce();
  view.rerender(page("zh"));
  fireEvent.click(screen.getByRole("button", { name: "跳过本次压缩" }));
  if (preview) expect(command).not.toHaveBeenCalled();
  else {
    expect(command).toHaveBeenCalledExactlyOnceWith("session.compaction.cancel", { sessionId: "s", id: "cold" });
    view.rerender(page("zh", false));
  }
  expect(await screen.findByRole("button", { name: "会话提示 1" })).toBeTruthy();
  expect(screen.queryByText(/已切换模型/)).toBeNull();
});
