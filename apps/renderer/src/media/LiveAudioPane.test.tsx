import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { StudioClient } from "@omp-studio/client-contract";
import { I18nProvider } from "../i18n";
import { PreviewModeProvider } from "../preview/PreviewContext";
import { PREVIEW_MODE_STORAGE_KEY } from "../preview/mode";
import { LiveAudioPane } from "./LiveAudioPane";
import { getPreviewLiveAudio } from "../preview/liveAudioPreview";
afterEach(() => { cleanup(); localStorage.clear(); });
it("demo Live reviews before activation and mute/stop never use the microphone or Host", () => {
  localStorage.setItem(PREVIEW_MODE_STORAGE_KEY, "1");
  const client = { command: vi.fn(), query: vi.fn() } as unknown as StudioClient;
  render(<I18nProvider forcedLanguage="zh"><PreviewModeProvider switchEnabled><LiveAudioPane client={client} available={false} /></PreviewModeProvider></I18nProvider>);
  fireEvent.click(screen.getByRole("button", { name: "准备开始 Live" }));
  expect(screen.getByLabelText("确认 Live 调用")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "确认打开麦克风并连接" }));
  fireEvent.click(screen.getByRole("button", { name: "静音" })); expect(screen.getByRole("button", { name: "取消静音" })).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "停止 Live" })); expect((screen.getByRole("button",{name:"停止 Live"}) as HTMLButtonElement).disabled).toBe(true);
  expect(client.command).not.toHaveBeenCalled(); expect(client.query).not.toHaveBeenCalled();
});
it("shared Web does not claim microphone capability from Runtime availability", () => {
  const client = { command: vi.fn() } as unknown as StudioClient;
  render(<I18nProvider forcedLanguage="zh"><PreviewModeProvider switchEnabled={false}><LiveAudioPane client={client} available sessionId="s" /></PreviewModeProvider></I18nProvider>);
  expect(screen.getByRole("button", { name: "准备开始 Live" }).hasAttribute("disabled")).toBe(true);
  expect(screen.getByText(/桌面音频通道或安全来源中的 WebRTC/)).toBeTruthy(); expect(client.command).not.toHaveBeenCalled();
});

it("loads the Runtime voice catalog without a microphone and keeps raw IDs and drafts through zh/en/zh", async () => {
  const state = getPreviewLiveAudio(false);
  const client = { query: vi.fn(async () => state) } as unknown as StudioClient;
  const page = (language: "zh" | "en") => <I18nProvider forcedLanguage={language}><PreviewModeProvider switchEnabled={false}><LiveAudioPane client={client} available sessionId="s" /></PreviewModeProvider></I18nProvider>;
  const view = render(page("zh"));
  const voices = await screen.findByRole("combobox", { name: "音色" });
  expect(screen.getByText(/计费时长 1 分 4 秒/)).toBeTruthy();
  fireEvent.click(voices);
  expect(screen.getAllByRole("option").map(option => option.textContent)).toEqual(["服务默认音色", ...state.voices!]);
  expect(state.voices).toHaveLength(26);
  fireEvent.click(screen.getByRole("option", { name: "haetsal" }));
  view.rerender(page("en"));
  expect(screen.getByText(/Billable duration 1m 4s/)).toBeTruthy();
  expect(screen.getByRole("combobox", { name: "Voice" }).textContent).toContain("haetsal");
  view.rerender(page("zh"));
  expect(screen.getByText(/预算估算/)).toBeTruthy();
  expect(screen.getByRole("combobox", { name: "音色" }).textContent).toContain("haetsal");
  expect(client.query).toHaveBeenCalledTimes(1);
});
