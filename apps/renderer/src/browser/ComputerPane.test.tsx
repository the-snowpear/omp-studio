import { selectOption } from "../test/selectOption";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { StudioClient } from "@omp-studio/client-contract";
import { I18nProvider } from "../i18n";
import { PreviewModeProvider } from "../preview/PreviewContext";
import { PREVIEW_MODE_STORAGE_KEY } from "../preview/mode";
import { ComputerPane } from "./ComputerPane";

afterEach(() => {
  cleanup();
  localStorage.clear();
  vi.unstubAllGlobals();
});

function pane(client: StudioClient, { visible = true, sessionId }: { visible?: boolean; sessionId?: string } = {}) {
  return <I18nProvider forcedLanguage="zh"><PreviewModeProvider switchEnabled>
    <ComputerPane client={client} available visible={visible} sessionId={sessionId} executionTarget={{ kind: "local" }} />
  </PreviewModeProvider></I18nProvider>;
}

it("previews capture and stop locally and drops the picture when hidden", async () => {
  localStorage.setItem(PREVIEW_MODE_STORAGE_KEY, "1");
  const client = { command: vi.fn(), query: vi.fn() } as unknown as StudioClient;
  const { rerender } = render(pane(client));

  fireEvent.click(screen.getByRole("button", { name: "刷新截图" }));
  await waitFor(() => expect(screen.getByAltText("电脑目标截图")).toBeTruthy());
  fireEvent.click(screen.getByRole("button", { name: "查看大图" }));
  expect(screen.getByRole("dialog")).toBeTruthy();
  fireEvent.keyDown(document, { key: "Escape" });
  expect(screen.queryByRole("dialog")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "停止电脑操作" }));
  await screen.findByText("本会话电脑操作已停止");

  fireEvent.click(screen.getByRole("button", { name: "查看大图" }));
  rerender(pane(client, { visible: false }));
  expect(screen.queryByAltText("电脑目标截图")).toBeNull();

  expect(screen.queryByRole("dialog")).toBeNull();
  expect(client.command).not.toHaveBeenCalled();
  expect(client.query).not.toHaveBeenCalled();
});

it("clears the old screenshot when the selected target or conversation changes", async () => {
  localStorage.setItem(PREVIEW_MODE_STORAGE_KEY, "1");
  const client = { command: vi.fn() } as unknown as StudioClient;
  const { rerender } = render(pane(client, { sessionId: "session-1" }));

  fireEvent.click(screen.getByRole("button", { name: "刷新截图" }));
  await screen.findByAltText("电脑目标截图");
  selectOption(screen.getByRole("combobox", { name: "观察模式和目标" }), "固定观察 · Display 1");
  expect(screen.queryByAltText("电脑目标截图")).toBeNull();

  fireEvent.click(screen.getByRole("button", { name: "刷新截图" }));
  await screen.findByAltText("电脑目标截图");
  rerender(pane(client, { sessionId: "session-2" }));
  await screen.findByAltText("电脑目标截图");
  expect(client.command).not.toHaveBeenCalled();
});

it("does not issue Computer Use commands to a Runtime without that capability", () => {
  localStorage.setItem(PREVIEW_MODE_STORAGE_KEY, "0");
  const client = { command: vi.fn(), query: vi.fn(), subscribe: vi.fn(() => () => {}) } as unknown as StudioClient;
  const { unmount } = render(pane(client, { sessionId: "older-runtime" }));
  expect(client.command).not.toHaveBeenCalled();
  expect(client.query).not.toHaveBeenCalled();
  unmount();
  expect(client.command).not.toHaveBeenCalled();
});
