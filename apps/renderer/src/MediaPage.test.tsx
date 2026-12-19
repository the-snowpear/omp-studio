import { selectOption } from "./test/selectOption";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { CapabilityManifest } from "@omp-studio/studio-protocol";
import type { StudioClient } from "@omp-studio/client-contract";
import { MediaPage } from "./MediaPage";
import { I18nProvider } from "./i18n";
import { PreviewModeProvider } from "./preview/PreviewContext";
import { PREVIEW_MODE_STORAGE_KEY } from "./preview/mode";
import { setMediaIntent } from "./pageIntents";

beforeEach(() => {
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  localStorage.setItem(PREVIEW_MODE_STORAGE_KEY, "1");
});
afterEach(() => {
  cleanup();
  localStorage.clear();
  sessionStorage.clear();
  vi.unstubAllGlobals();
});

it("shares one paged catalog and one input read across all editors, with one visible task poll", async () => {
  const capabilities: CapabilityManifest = {
    profile: "limited", generatedAt: "2026-12-18", hash: "media",
    capabilities: [{ id: "runtime.views.workbenchRead", grade: "stable", version: 1, evidence: "test" }],
  };
  const command = vi.fn();
  let finish!: () => void;
  const pending = new Promise<void>(resolve => { finish = resolve; });
  const query = vi.fn(async (kind: string, input: { limit?: number; cursor?: string }, _signal?: AbortSignal) => {
    if (kind === "artifacts.list") return { artifacts: [] };
    if (kind === "media.models") return { available: true, models: [], nextCursor: input.cursor ? undefined : "page2" };
    if (kind === "media.list") { await pending; return { available: true, jobs: [] }; }
    throw new Error(kind);
  });
  const client = { query, command } as unknown as StudioClient;
  const page = (language: "zh" | "en") => <I18nProvider forcedLanguage={language}>
    <MediaPage client={client} workspaceId="w" sessionId="s" runtimeAvailable capabilities={capabilities} />
  </I18nProvider>;
  const view = render(page("zh"));
  const requests = (name: string) => query.mock.calls.filter(([kind]) => kind === name);
  await waitFor(() => expect(requests("media.models").map(([, input]) => input)).toEqual([
    { sessionId: "s" }, { sessionId: "s", cursor: "page2" },
  ]));
  view.rerender(page("en"));
  view.rerender(page("zh"));
  fireEvent(document, new Event("visibilitychange"));
  expect(requests("artifacts.list").filter(([, input]) => input.limit === 200)).toHaveLength(1);
  expect(requests("media.models")).toHaveLength(2);
  expect(requests("media.list")).toHaveLength(1);
  expect(command).not.toHaveBeenCalled();
  view.unmount();
  expect(requests("media.list")[0]![2]?.aborted).toBe(true);
  await act(async () => { finish(); await pending; });
  fireEvent(document, new Event("visibilitychange"));
  expect(requests("media.list")).toHaveLength(1);
});

function open() {
  const client = {
    command: vi.fn(),
    query: vi.fn(),
  } as unknown as StudioClient;
  render(
    <I18nProvider forcedLanguage="zh">
      <PreviewModeProvider switchEnabled>
        <MediaPage client={client} />
      </PreviewModeProvider>
    </I18nProvider>,
  );
  return client;
}

it("keeps a generation draft while switching workspaces and does not call Host for preview actions", () => {
  const client = open();
  fireEvent.change(screen.getByLabelText("提示词"), {
    target: { value: "Keep this image draft" },
  });
  fireEvent.click(screen.getByRole("tab", { name: "语音" }));
  expect(
    screen.getByRole("tab", { name: "转写音频" }).getAttribute("aria-selected"),
  ).toBe("true");
  fireEvent.click(screen.getByRole("tab", { name: "产物库" }));
  expect(
    screen.getByRole("button", { name: /workspace-preview.png/ }),
  ).toBeTruthy();
  fireEvent.click(screen.getByRole("tab", { name: "生成" }));
  expect(screen.getByDisplayValue("Keep this image draft")).toBeTruthy();
  expect(client.command).not.toHaveBeenCalled();
  expect(client.query).not.toHaveBeenCalled();
});

it("opens the Live controls without starting a call when the shortcut is used", () => {
  setMediaIntent("live");
  const client = open();
  expect(screen.getByRole("tab", { name: "Live" }).getAttribute("aria-selected")).toBe("true");
  expect(screen.getByRole("region", { name: "Live 实时语音" })).toBeTruthy();
  expect(client.command).not.toHaveBeenCalled();
});

it("routes a transcription shortcut to voice and releases the Live surface when leaving it", () => {
  setMediaIntent("transcription");
  open();
  expect(
    screen.getByRole("tab", { name: "语音" }).getAttribute("aria-selected"),
  ).toBe("true");
  expect(screen.queryByRole("region", { name: "Live 实时语音" })).toBeNull();
  fireEvent.click(screen.getByRole("tab", { name: "Live" }));
  expect(screen.getByRole("region", { name: "Live 实时语音" })).toBeTruthy();
  fireEvent.click(screen.getByRole("tab", { name: "生成" }));
  expect(screen.queryByRole("region", { name: "Live 实时语音" })).toBeNull();
});

it("releases library media when hidden while keeping the selected artifact and filter", () => {
  open();
  fireEvent.click(screen.getByRole("tab", { name: "产物库" }));
  selectOption(screen.getByRole("combobox", { name: "文件类型" }), "音频");
  fireEvent.click(screen.getByRole("button", { name: /review-notes.wav/ }));
  expect(document.querySelector(".media-inspector audio")).not.toBeNull();
  fireEvent.click(screen.getByRole("tab", { name: "生成" }));
  expect(document.querySelector(".media-inspector audio")).toBeNull();
  fireEvent.click(screen.getByRole("tab", { name: "产物库" }));
  expect(document.querySelector(".media-inspector audio")).not.toBeNull();
  expect(
    (screen.getByRole("combobox", { name: "文件类型" }) as HTMLButtonElement)
      .textContent,
  ).toBe("音频");
});
