import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { StudioClient } from "@omp-studio/client-contract";
import { I18nProvider } from "../i18n";
import { PreviewModeProvider } from "../preview/PreviewContext";
import { PREVIEW_MODE_STORAGE_KEY } from "../preview/mode";
import { LiveAudioPane } from "./LiveAudioPane";
import { getPreviewLiveAudio } from "../preview/liveAudioPreview";
import { LiveCaptureError, openWebRtcCapture } from "./webrtcCapture";

vi.mock("./webrtcCapture", async importOriginal => {
  const actual = await importOriginal<typeof import("./webrtcCapture")>();
  return { ...actual, openWebRtcCapture: vi.fn() };
});
const mediaDevices = Object.getOwnPropertyDescriptor(navigator, "mediaDevices");
afterEach(() => {
  cleanup();
  localStorage.clear();
  vi.unstubAllGlobals();
  vi.resetAllMocks();
  if (mediaDevices) Object.defineProperty(navigator, "mediaDevices", mediaDevices);
  else Reflect.deleteProperty(navigator, "mediaDevices");
});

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
it("offers native Grok voices and confirms a model reconnect without restarting a preview call", () => {
  localStorage.setItem(PREVIEW_MODE_STORAGE_KEY, "1");
  const client = { command: vi.fn(), query: vi.fn() } as unknown as StudioClient;
  const page = (language: "zh" | "en") => <I18nProvider forcedLanguage={language}><PreviewModeProvider switchEnabled><LiveAudioPane client={client} available={false} /></PreviewModeProvider></I18nProvider>;
  const view = render(page("zh"));
  fireEvent.click(screen.getByRole("combobox", { name: "通话模型" }));
  fireEvent.click(screen.getByRole("option", { name: /Grok Voice/ }));
  fireEvent.click(screen.getByRole("combobox", { name: "音色" }));
  fireEvent.click(screen.getByRole("option", { name: "zenith" }));
  fireEvent.click(screen.getByRole("button", { name: "准备开始 Live" }));
  expect(screen.getByLabelText("确认 Live 调用").textContent).toContain("zenith");
  fireEvent.click(screen.getByRole("button", { name: "确认打开麦克风并连接" }));
  view.rerender(page("en"));
  fireEvent.click(screen.getByRole("combobox", { name: "Call model" }));
  fireEvent.click(screen.getByRole("option", { name: /GPT-Live.*Stencil/ }));
  expect(screen.getByLabelText("Confirm model switch").textContent).toContain("New charges");
  expect(screen.getByLabelText("Confirm model switch").textContent).toContain("default voice");
  expect(screen.getByRole("combobox", { name: "Voice" }).textContent).toContain("Provider default");
  view.rerender(page("zh"));
  expect(screen.getByLabelText("确认切换模型").textContent).toContain("默认音色");
  fireEvent.click(screen.getByRole("button", { name: "确认重连" }));
  expect(screen.getByRole("combobox", { name: "通话模型" }).textContent).toContain("GPT-Live");
  expect(screen.getByRole("combobox", { name: "音色" }).textContent).toContain("服务默认音色");
  fireEvent.click(screen.getByRole("combobox", { name: "通话模型" }));
  fireEvent.click(screen.getByRole("option", { name: /Grok Voice/ }));
  fireEvent.click(screen.getByRole("button", { name: "确认重连" }));
  expect(screen.getByRole("combobox", { name: "音色" }).textContent).toContain("eve");
  expect(screen.getByRole("meter", { name: "麦克风电平" })).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "停止 Live" }));
  expect(screen.getByText("通话已结束。")).toBeTruthy();
  expect(client.query).not.toHaveBeenCalled(); expect(client.command).not.toHaveBeenCalled();
});

it("shared Web does not claim microphone capability from Runtime availability", () => {
  const client = { command: vi.fn(), query: vi.fn() } as unknown as StudioClient;
  render(<I18nProvider forcedLanguage="zh"><PreviewModeProvider switchEnabled={false}><LiveAudioPane client={client} available sessionId="s" /></PreviewModeProvider></I18nProvider>);
  expect(screen.getByRole("button", { name: "准备开始 Live" }).hasAttribute("disabled")).toBe(true);
  expect(screen.getByText(/桌面音频通道或安全来源中的 WebRTC/)).toBeTruthy();
  expect(client.command).not.toHaveBeenCalled();
  expect(client.query).not.toHaveBeenCalled();
});

it("loads the Runtime voice catalog without a microphone and keeps raw IDs and drafts through zh/en/zh", async () => {
  const state = getPreviewLiveAudio(false);
  const client = { query: vi.fn(async () => state) } as unknown as StudioClient;
  const page = (language: "zh" | "en") => <I18nProvider forcedLanguage={language}><PreviewModeProvider switchEnabled={false}><LiveAudioPane client={client} available webrtcAvailable sessionId="s" /></PreviewModeProvider></I18nProvider>;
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

function liveCall() {
  vi.stubGlobal("RTCPeerConnection", class {});
  Object.defineProperty(navigator, "mediaDevices", { configurable: true, value: { getUserMedia: vi.fn() } });
  const idle = getPreviewLiveAudio(false);
  const listening = { ...idle, attached: true, phase: "listening" as const };
  const stop = vi.fn(async () => idle), setMuted = vi.fn();
  vi.mocked(openWebRtcCapture).mockImplementation(async ({ audioId }) => ({
    state: { ...listening, audioId }, audioId, stop, setMuted,
  }));
  const query = vi.fn(async () => idle);
  const command = vi.fn(async () => ({ requestId: "settings" }));
  const getState = () => ({ commands: { settings: {
    status: "completed", commandName: "preferences.features.set", requestId: "settings", result: {},
  } } });
  const client = { command, query, getState } as unknown as StudioClient;
  const page = (id = "session") => <I18nProvider forcedLanguage="en"><PreviewModeProvider switchEnabled={false}>
    <LiveAudioPane client={client} available webrtcAvailable sessionId={id} />
  </PreviewModeProvider></I18nProvider>;
  const button = (name: string) => screen.getByRole<HTMLButtonElement>("button", { name });
  const start = async () => {
    await waitFor(() => expect(button("Review Live call").disabled).toBe(false));
    fireEvent.click(button("Review Live call"));
    fireEvent.click(button("Open microphone and connect"));
    await waitFor(() => expect(button("Mute").disabled).toBe(false));
  };
  return { page, button, start, stop, setMuted, query, command, idle, listening };
}

it("waits for the provider before displaying billing confirmation or saving over its settings", async () => {
  const call = liveCall();
  const status = Promise.withResolvers<typeof call.idle>();
  call.query.mockReturnValueOnce(status.promise);
  render(call.page());
  expect(call.button("Review Live call").disabled).toBe(true);
  expect(call.button("Save connection and voice").disabled).toBe(true);
  await act(async () => { status.resolve({ ...call.idle, provider: "stencil" }); });
  fireEvent.click(call.button("Review Live call"));
  expect(screen.getByText(/Stencil Cloud bills this call/)).toBeTruthy();
  expect(openWebRtcCapture).not.toHaveBeenCalled();
});

it("does not let a late stop receipt hide the next call's controls", async () => {
  const call = liveCall();
  const stopped = Promise.withResolvers<typeof call.idle>();
  call.stop.mockReturnValueOnce(stopped.promise);
  render(call.page());
  await call.start();
  fireEvent.click(call.button("Stop Live"));
  await call.start();
  await act(async () => { stopped.resolve(call.idle); });
  expect(call.button("Stop Live").disabled).toBe(false);
  expect(call.button("Mute").disabled).toBe(false);
  fireEvent.click(call.button("Stop Live"));
  expect(call.stop).toHaveBeenCalledTimes(2);
});

it("keeps the microphone off until the matching unmute receipt and ignores an obsolete request", async () => {
  const call = liveCall();
  render(call.page());
  await call.start();
  const muted = { ...call.listening, muted: true, phase: "muted" as const };
  call.query.mockResolvedValueOnce(muted);
  fireEvent.click(call.button("Mute"));
  expect(call.setMuted).toHaveBeenCalledWith(true);
  await screen.findByRole("button", { name: "Unmute" });
  const unmute = Promise.withResolvers<typeof call.idle>();
  call.query.mockReturnValueOnce(unmute.promise);
  fireEvent.click(call.button("Unmute"));
  expect(call.setMuted).not.toHaveBeenCalledWith(false);
  fireEvent.click(call.button("Stop Live"));
  await act(async () => { unmute.resolve(call.listening); });
  expect(call.setMuted).not.toHaveBeenCalledWith(false);
  expect(call.button("Review Live call").disabled).toBe(false);
});

it("closes the call on a failed mute request and allows another call after a capture fault", async () => {
  const call = liveCall();
  render(call.page());
  await call.start();
  call.query.mockRejectedValueOnce(new Error("Connection lost"));
  fireEvent.click(call.button("Mute"));
  await screen.findByRole("alert");
  expect(call.stop).toHaveBeenCalledOnce();
  await call.start();
  const capture = vi.mocked(openWebRtcCapture).mock.calls.at(-1)![0];
  await act(async () => { capture.onFault("Microphone disconnected"); });
  expect(call.stop).toHaveBeenCalledTimes(2);
  expect(call.button("Review Live call").disabled).toBe(false);
});

it("only saves edited fields and stops sending connection details when the selected session changes", async () => {
  const call = liveCall();
  const saved = Promise.withResolvers<{ requestId: string }>();
  call.command.mockReturnValueOnce(saved.promise);
  const view = render(call.page());
  await waitFor(() => expect(call.button("Save connection and voice").disabled).toBe(false));
  fireEvent.change(screen.getByLabelText(/Live endpoint/), { target: { value: "https://example.invalid" } });
  fireEvent.change(screen.getByLabelText(/API Key/), { target: { value: "DEMO_KEY_NAME" } });
  fireEvent.click(call.button("Save connection and voice"));
  expect(call.command).toHaveBeenCalledWith("preferences.features.set", {
    sessionId: "session", key: "live.endpoint", value: "https://example.invalid", scope: "global",
  });
  view.rerender(call.page("other"));
  await act(async () => { saved.resolve({ requestId: "settings" }); });
  expect(call.command).toHaveBeenCalledOnce();
  expect(screen.getByLabelText<HTMLInputElement>(/API Key/).value).toBe("");
});

it("does not promote the effective voice and endpoint to global settings when only the provider was edited", async () => {
  const call = liveCall();
  render(call.page());
  await waitFor(() => expect(call.button("Save connection and voice").disabled).toBe(false));
  fireEvent.click(screen.getByRole("combobox", { name: /Voice provider/ }));
  fireEvent.click(screen.getByRole("option", { name: "Stencil Cloud" }));
  call.query.mockResolvedValueOnce({ ...call.idle, provider: "stencil" });
  fireEvent.click(call.button("Save connection and voice"));
  await screen.findByText("Saved");
  expect(call.command).toHaveBeenCalledOnce();
  expect(call.command).toHaveBeenCalledWith("preferences.features.set", {
    sessionId: "session", key: "live.provider", value: "stencil", scope: "global",
  });
  fireEvent.click(call.button("Review Live call"));
  expect(screen.getByText(/Stencil Cloud bills this call/)).toBeTruthy();
});

it("localizes WebRTC capture fault codes and LiveCaptureError reactively across zh/en/zh", async () => {
  const call = liveCall();
  const client = { query: call.query, command: call.command, getState: () => ({ commands: {} }) } as unknown as StudioClient;
  const page = (language: "zh" | "en", sessionId?: string) => <I18nProvider forcedLanguage={language}><PreviewModeProvider switchEnabled={false}>
    <LiveAudioPane client={client} available webrtcAvailable sessionId={sessionId} />
  </PreviewModeProvider></I18nProvider>;
  const view = render(page("zh", "session"));
  await waitFor(() => expect(screen.getByRole<HTMLButtonElement>("button", { name: "准备开始 Live" }).disabled).toBe(false));
  fireEvent.click(screen.getByRole("button", { name: "准备开始 Live" }));
  fireEvent.click(screen.getByRole("button", { name: "确认打开麦克风并连接" }));
  await waitFor(() => expect(screen.getByRole<HTMLButtonElement>("button", { name: "静音" }).disabled).toBe(false));
  const capture = vi.mocked(openWebRtcCapture).mock.calls.at(-1)![0];
  await act(async () => { capture.onFault("Microphone disconnected", "microphone_disconnected"); });
  expect(screen.getByRole("alert").textContent).toContain("麦克风已断开");
  view.rerender(page("en", "session"));
  expect(screen.getByRole("alert").textContent).toContain("Microphone disconnected");
  view.rerender(page("zh", "session"));
  expect(screen.getByRole("alert").textContent).toContain("麦克风已断开");

  vi.mocked(openWebRtcCapture).mockRejectedValueOnce(new LiveCaptureError("connection_timed_out"));
  fireEvent.click(screen.getByRole("button", { name: "准备开始 Live" }));
  fireEvent.click(screen.getByRole("button", { name: "确认打开麦克风并连接" }));
  expect((await screen.findByRole("alert")).textContent).toContain("实时语音连接超时");

  view.rerender(page("zh", undefined));
  expect(screen.getByRole<HTMLButtonElement>("button", { name: "保存连接与音色" }).disabled).toBe(true);
});

function nativeCall() {
  const idle = { ...getPreviewLiveAudio(false), model: "xai/grok-voice-3.0", provider: "stencil" as const };
  const audioId = "local-call";
  let state = idle;
  const stopTrack = vi.fn();
  const getUserMedia = vi.fn(async () => ({ getTracks: () => [{ stop: stopTrack }] }));
  Object.defineProperty(navigator, "mediaDevices", { configurable: true, value: { getUserMedia } });
  const attachLiveAudio = vi.fn(async () => ({ ok: true }));
  const detachLiveAudio = vi.fn(async () => { state = idle; return { ok: true }; });
  const controlLiveAudio = vi.fn(async ({ input }: { input: { kind: string; muted?: boolean; model?: string; voice?: string } }) => {
    state = { ...state, audioId, attached: true, route: "host", model: input.model ?? state.model, voice: input.voice ?? state.voice,
      muted: input.muted ?? state.muted, phase: input.muted ? "muted" : "listening" };
    return { ok: true };
  });
  vi.stubGlobal("ompStudioChrome", { attachLiveAudio, controlLiveAudio, detachLiveAudio });
  const query = vi.fn(async () => state);
  const command = vi.fn(async () => ({ requestId: "prepare" }));
  const client = { command, query, getState: () => ({ commands: { prepare: {
    status: "completed", commandName: "live.audio.prepare", requestId: "prepare", result: { result: { audioId } },
  } } }) } as unknown as StudioClient;
  const page = (lang: "zh" | "en", remote = false, nativeAvailable = true) => <I18nProvider forcedLanguage={lang}>
    <PreviewModeProvider switchEnabled={false}>
      <LiveAudioPane client={client} sessionId="s" available webrtcAvailable nativeAvailable={nativeAvailable} remote={remote} />
    </PreviewModeProvider>
  </I18nProvider>;
  return { page, query, command, controlLiveAudio, attachLiveAudio, detachLiveAudio, stopTrack, getUserMedia, audioId };
}

it("opens native audio only after confirmation and keeps microphone ownership through language and model changes", async () => {
  const call = nativeCall();
  const view = render(call.page("zh"));
  expect((await screen.findByRole<HTMLInputElement>("spinbutton", { name: /空闲自动挂断/ })).value).toBe("10");
  fireEvent.click(screen.getByRole("combobox", { name: "音色" }));
  fireEvent.click(screen.getByRole("option", { name: "zenith" }));
  fireEvent.click(screen.getByRole("button", { name: "准备开始 Live" }));
  expect(call.getUserMedia).not.toHaveBeenCalled();
  expect(call.command).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "确认打开麦克风并连接" }));
  await waitFor(() => expect(screen.getByRole<HTMLButtonElement>("button", { name: "静音" }).disabled).toBe(false));
  expect(call.stopTrack).toHaveBeenCalledOnce();
  expect(call.attachLiveAudio).toHaveBeenCalledWith({ audioId: call.audioId, sessionId: "s", route: "host" });
  expect(call.controlLiveAudio).toHaveBeenCalledWith({ audioId: call.audioId, input: { kind: "start", model: "xai/grok-voice-3.0", voice: "zenith" } });
  view.rerender(call.page("en"));
  fireEvent.click(screen.getByRole("button", { name: "Mute" }));
  await screen.findByRole("button", { name: "Unmute" });
  fireEvent.click(screen.getByRole("combobox", { name: "Call model" }));
  fireEvent.click(screen.getByRole("option", { name: /GPT-Live.*Stencil/ }));
  expect(call.controlLiveAudio).toHaveBeenCalledTimes(2);
  expect(screen.getByLabelText("Confirm model switch").textContent).toContain("default voice");
  view.rerender(call.page("zh"));
  expect(screen.getByLabelText("确认切换模型").textContent).toContain("默认音色");
  fireEvent.click(screen.getByRole("button", { name: "确认重连" }));
  await waitFor(() => expect(screen.queryByLabelText("确认切换模型")).toBeNull());
  expect(screen.getByRole("combobox", { name: "音色" }).textContent).toContain("服务默认音色");
  expect(screen.getByRole("button", { name: "取消静音" })).toBeTruthy();
  expect(call.controlLiveAudio).toHaveBeenLastCalledWith({ audioId: call.audioId, input: { kind: "switch", model: "openai/gpt-live-1.1" } });
  await act(async () => { fireEvent.click(screen.getByRole("button", { name: "停止 Live" })); });
  expect(call.detachLiveAudio).toHaveBeenCalledOnce();
  expect(call.command).toHaveBeenCalledOnce();
  expect(openWebRtcCapture).not.toHaveBeenCalled();
});

it.each([[true, true], [false, false]])("does not send Grok to WebRTC or open devices on remote=%s, nativeAvailable=%s", async (remote, native) => {
  vi.stubGlobal("RTCPeerConnection", class {});
  const call = nativeCall();
  render(call.page("en", remote, native));
  await screen.findByText("Requires local desktop audio");
  expect(screen.getByRole<HTMLButtonElement>("button", { name: "Review Live call" }).disabled).toBe(true);
  expect(call.getUserMedia).not.toHaveBeenCalled();
  expect(call.command).not.toHaveBeenCalled();
  expect(openWebRtcCapture).not.toHaveBeenCalled();
});

it("detaches immediately when stopped during native startup and ignores late success", async () => {
  const call = nativeCall();
  const starting = Promise.withResolvers<{ ok: boolean }>();
  call.controlLiveAudio.mockReturnValueOnce(starting.promise);
  render(call.page("en"));
  await screen.findByRole("spinbutton");
  fireEvent.click(screen.getByRole("button", { name: "Review Live call" }));
  fireEvent.click(screen.getByRole("button", { name: "Open microphone and connect" }));
  await waitFor(() => expect(call.controlLiveAudio).toHaveBeenCalledOnce());
  fireEvent.click(screen.getByRole("button", { name: "Stop Live" }));
  expect(call.detachLiveAudio).toHaveBeenCalledWith({ audioId: call.audioId });
  await act(async () => { starting.resolve({ ok: true }); });
  expect(call.detachLiveAudio).toHaveBeenCalledOnce();
  expect(screen.getByRole<HTMLButtonElement>("button", { name: "Review Live call" }).disabled).toBe(false);
  expect(screen.queryByRole("alert")).toBeNull();
});

it("cancels a late native reservation without opening devices after the window leaves", async () => {
  const call = nativeCall();
  const pending = Promise.withResolvers<{ requestId: string }>();
  call.command.mockReturnValueOnce(pending.promise);
  const view = render(call.page("en"));
  await screen.findByRole("spinbutton");
  fireEvent.click(screen.getByRole("button", { name: "Review Live call" }));
  fireEvent.click(screen.getByRole("button", { name: "Open microphone and connect" }));
  await waitFor(() => expect(call.command).toHaveBeenCalledOnce());
  view.unmount();
  await act(async () => { pending.resolve({ requestId: "prepare" }); });
  expect(call.query).toHaveBeenCalledWith("live.webrtc.release", { sessionId: "s", audioId: call.audioId });
  expect(call.attachLiveAudio).not.toHaveBeenCalled();
});
