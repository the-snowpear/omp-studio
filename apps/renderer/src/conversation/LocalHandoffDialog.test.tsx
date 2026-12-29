import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { StudioClient } from "@omp-studio/client-contract";
import type { CapabilityManifest } from "@omp-studio/studio-protocol";
import { afterEach, expect, it, vi } from "vitest";
import { Runtime195Provider } from "../client/Runtime195Context";
import { resolveRuntimeCapabilities } from "../client/runtimeCapabilities";
import { I18nProvider } from "../i18n";
import { LocalHandoffDialog } from "./LocalHandoffDialog";

afterEach(cleanup);

function fixture({ preview = false, legacy = false } = {}) {
  const query = vi.fn().mockResolvedValue({ brief: "Original", source: "local", sessionId: "s" });
  const command = vi.fn(async (kind: string) => ({ requestId: kind }));
  const getState = () => ({ commands: {
    "session.handoff.local.save": { status: "completed", result: { result: { savedPath: "/artifacts/brief.json" } } },
    "session.handoff.local.commit": { status: "completed", result: { result: { newSessionId: "new" } } },
  } });
  const client = { query, command, getState } as unknown as StudioClient;
  const ids = legacy ? ["session.handoff.local"] : ["session.handoff.local", "session.handoff.local.save"];
  const manifest = { capabilities: ids.map(id => ({ id, grade: "available" })) } as unknown as CapabilityManifest;
  const runtime = resolveRuntimeCapabilities({ version: "19.8.14", manifest });
  const onClose = vi.fn(), onHandedOff = vi.fn();
  const dialog = (language: "zh" | "en") => <I18nProvider forcedLanguage={language}>
    <Runtime195Provider value={runtime}>
      <LocalHandoffDialog client={client} sessionId="s" preview={preview} marks={false} onClose={onClose} onHandedOff={onHandedOff} />
    </Runtime195Provider>
  </I18nProvider>;
  return { query, command, onClose, onHandedOff, dialog };
}

it("saves the native branch without switching, and keeps the edited new-session draft across language changes", async () => {
  const { dialog, query, command, onClose, onHandedOff } = fixture();
  const view = render(dialog("zh"));
  fireEvent.change(await screen.findByRole("textbox"), { target: { value: "Edited" } });
  fireEvent.click(screen.getByRole("button", { name: "仅保存" }));
  await screen.findByText("/artifacts/brief.json");
  expect(command).toHaveBeenCalledWith("session.handoff.local.save", { sessionId: "s" });
  expect(onClose).not.toHaveBeenCalled();
  expect(onHandedOff).not.toHaveBeenCalled();
  view.rerender(dialog("en"));
  expect(screen.getByRole("status").textContent).toContain("Original brief saved to");
  view.rerender(dialog("zh"));
  expect(screen.getByDisplayValue("Edited")).toBeTruthy();
  expect(query).toHaveBeenCalledOnce();
  fireEvent.click(screen.getByRole("button", { name: "开始新会话" }));
  await vi.waitFor(() => expect(onHandedOff).toHaveBeenCalledWith("new"));
  expect(command).toHaveBeenLastCalledWith("session.handoff.local.commit", { sessionId: "s", brief: "Edited" });
});

it("keeps commit available without advertising save to legacy endpoints", async () => {
  const { dialog } = fixture({ legacy: true });
  render(dialog("en"));
  await screen.findByRole("textbox");
  expect(screen.queryByRole("button", { name: "Save only" })).toBeNull();
  expect(screen.getByRole("button", { name: "Start new session" })).toBeTruthy();
  expect(resolveRuntimeCapabilities({ version: "19.8.14" }).has("session.handoff.local.save")).toBe(false);
});

it("previews save locally, without writing an artifact or changing sessions", async () => {
  const { dialog, command, query, onHandedOff } = fixture({ preview: true });
  const view = render(dialog("zh"));
  await screen.findByRole("textbox");
  view.rerender(dialog("en"));
  fireEvent.click(screen.getByRole("button", { name: "Save only" }));
  view.rerender(dialog("zh"));
  expect(screen.getByRole("status").textContent).toContain("原始摘要已保存到");
  expect(query).not.toHaveBeenCalled();
  expect(command).not.toHaveBeenCalled();
  expect(onHandedOff).not.toHaveBeenCalled();
});
