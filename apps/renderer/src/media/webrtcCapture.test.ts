import { afterEach, expect, it, vi } from "vitest";
import type { StudioClient } from "@omp-studio/client-contract";
import { openWebRtcCapture } from "./webrtcCapture";

const originalMedia = Object.getOwnPropertyDescriptor(navigator, "mediaDevices");
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); vi.unstubAllGlobals(); if (originalMedia) Object.defineProperty(navigator, "mediaDevices", originalMedia); else Reflect.deleteProperty(navigator, "mediaDevices"); });

function fixture() {
  let peer!: Peer;
  const track = { enabled: true, stop: vi.fn(), addEventListener: vi.fn() };
  const stream = { getTracks: () => [track], getAudioTracks: () => [track] };
  class Peer {
    connectionState = "new"; iceGatheringState = "complete"; localDescription: { sdp: string } | null = null;
    onconnectionstatechange: (() => void) | null = null; ontrack: unknown;
    addTrack = vi.fn(); close = vi.fn(); createDataChannel = vi.fn();
    addEventListener = vi.fn(); removeEventListener = vi.fn();
    constructor() { peer = this; }
    createOffer = async () => ({ type: "offer", sdp: "browser-offer" });
    setLocalDescription = async (offer: { sdp: string }) => { this.localDescription = offer; };
    setRemoteDescription = vi.fn(async () => { this.connectionState = "connected"; });
  }
  vi.stubGlobal("RTCPeerConnection", Peer);
  vi.stubGlobal("Audio", class { autoplay = false; srcObject: unknown; pause() {} play() { return Promise.resolve(); } });
  const getUserMedia = vi.fn(async () => stream);
  Object.defineProperty(navigator, "mediaDevices", { configurable: true, value: { getUserMedia } });
  const query = vi.fn<(kind: string, input?: unknown) => Promise<unknown>>(async kind => kind === "live.webrtc.connect" ? { audioId: "call", sdpAnswer: "runtime-answer", state: { available: true, attached: true, voice: "sol", phase: "listening", muted: false, inputLevel: 0, outputLevel: 0, transcripts: [] } } : {});
  const client = { query } as unknown as StudioClient;
  const controller = new AbortController(), fault = vi.fn();
  const options = { client, sessionId: "session", audioId: "call", voice: "sol", signal: controller.signal, onFault: fault };
  return { options, controller, fault, query, getUserMedia, track, stream, peer: () => peer };
}

it("owns microphone tracks in the browser, tolerates brief ICE disconnects, and releases after sustained disconnect", async () => {
  vi.useFakeTimers();
  const f = fixture(); const capture = await openWebRtcCapture(f.options);
  expect(f.query).toHaveBeenCalledWith("live.webrtc.connect", { sessionId: "session", audioId: "call", voice: "sol", sdpOffer: "browser-offer" });
  expect(f.peer().setRemoteDescription).toHaveBeenCalledWith({ type: "answer", sdp: "runtime-answer" });
  capture.setMuted(true); expect(f.track.enabled).toBe(false);
  capture.setMuted(false); expect(f.track.enabled).toBe(true);
  // Transient disconnect that recovers within the 6s grace period does not tear down the call.
  f.peer().connectionState = "disconnected"; f.peer().onconnectionstatechange?.();
  await vi.advanceTimersByTimeAsync(3000);
  expect(f.fault).not.toHaveBeenCalled();
  expect(f.track.stop).not.toHaveBeenCalled();
  f.peer().connectionState = "connected"; f.peer().onconnectionstatechange?.();
  await vi.advanceTimersByTimeAsync(5000);
  expect(f.fault).not.toHaveBeenCalled();
  // Sustained disconnect past the 6s grace period faults and releases idempotently.
  f.peer().connectionState = "disconnected"; f.peer().onconnectionstatechange?.();
  await vi.advanceTimersByTimeAsync(6000);
  capture.stop();
  expect(f.track.stop).toHaveBeenCalledOnce(); expect(f.peer().close).toHaveBeenCalledOnce();
  expect(f.query.mock.calls.filter(([kind]) => kind === "live.webrtc.release")).toHaveLength(1);
  expect(f.fault).toHaveBeenCalledWith("Live audio disconnected", "disconnected");
});

it("samples only this peer, respects playback and idle changes, and clears its meter on stop", async () => {
  vi.useFakeTimers();
  const f = fixture();
  let output = .2;
  const levels = vi.fn(), idle = vi.fn();
  const capture = await openWebRtcCapture({ ...f.options, onLevels: levels, onIdle: idle });
  Object.assign(f.peer(), { getStats: async () => [
    { type: "media-source", kind: "audio", audioLevel: .1 },
    { type: "inbound-rtp", kind: "audio", audioLevel: output },
  ] });
  capture.update!({ ...capture.state, idleStopMinutes: .01 });
  await vi.advanceTimersByTimeAsync(1200);
  expect(levels).toHaveBeenLastCalledWith(.4, .8);
  expect(idle).not.toHaveBeenCalled();
  output = 0; capture.setMuted(true);
  capture.update!({ ...capture.state, idleStopMinutes: 0 });
  await vi.advanceTimersByTimeAsync(1200);
  expect(levels).toHaveBeenLastCalledWith(0, 0);
  expect(idle).not.toHaveBeenCalled();
  capture.update!({ ...capture.state, idleStopMinutes: .01 });
  await vi.advanceTimersByTimeAsync(800);
  expect(idle).toHaveBeenCalledWith(.01);
  expect(f.track.stop).toHaveBeenCalledOnce();
  expect(f.query.mock.calls.map(row => row[0])).toEqual(["live.webrtc.connect", "live.webrtc.release"]);
});

it("uses the selected microphone, output and processing settings on the calling device", async () => {
  const f = fixture();
  const setSinkId = vi.fn(async () => {});
  vi.stubGlobal("Audio", class { autoplay = false; srcObject: unknown; setSinkId = setSinkId; pause() {} });
  const capture = await openWebRtcCapture({ ...f.options, deviceId: "input-2", speakerId: "speaker-1",
    processing: { echoCancellation: false, autoGain: false, noiseSuppression: true } });
  expect(setSinkId).toHaveBeenCalledWith("speaker-1");
  expect(f.getUserMedia).toHaveBeenCalledWith({ audio: { deviceId: { exact: "input-2" },
    echoCancellation: false, autoGainControl: false, noiseSuppression: true } });
  capture.stop();
});

it("late microphone consent after cancellation closes the tracks without signaling a Runtime", async () => {
  const f = fixture(); let grant!: (stream: typeof f.stream) => void;
  f.getUserMedia.mockImplementation(() => new Promise(resolve => { grant = resolve; }));
  const pending = openWebRtcCapture(f.options); const rejected = expect(pending).rejects.toMatchObject({ name: "AbortError" });
  f.controller.abort(); grant(f.stream); await rejected;
  expect(f.track.stop).toHaveBeenCalledOnce(); expect(f.query).not.toHaveBeenCalled();
});

it("cancellation during SDP negotiation releases its allocated id and ignores the late answer", async () => {
  const f = fixture(); let answer!: (value: unknown) => void;
  f.query.mockImplementation(async kind => kind === "live.webrtc.connect" ? new Promise(resolve => { answer = resolve; }) : {});
  const pending = openWebRtcCapture(f.options); const rejected = expect(pending).rejects.toMatchObject({ name: "AbortError" });
  await vi.waitFor(() => expect(answer).toBeTypeOf("function")); f.controller.abort();
  answer({ audioId: "call", sdpAnswer: "late", state: {} }); await rejected;
  expect(f.query).toHaveBeenCalledWith("live.webrtc.release", { sessionId: "session", audioId: "call" });
  expect(f.peer().setRemoteDescription).not.toHaveBeenCalled(); expect(f.track.stop).toHaveBeenCalledOnce();
});

it("emits structured fault codes for playback failure and microphone disconnect", async () => {
  const f = fixture();
  vi.stubGlobal("Audio", class {
    autoplay = false; srcObject: unknown; pause() {}
    play() { return Promise.reject(new Error("autoplay blocked")); }
  });
  let onEnded!: () => void;
  f.track.addEventListener.mockImplementation((event: string, cb: () => void) => {
    if (event === "ended") onEnded = cb;
  });
  const capture = await openWebRtcCapture(f.options);
  (f.peer().ontrack as (event: { streams: unknown[] }) => void)?.({ streams: [{}] });
  await vi.waitFor(() => expect(f.fault).toHaveBeenCalledWith("Audio playback could not start", "playback_failed"));

  const f2 = fixture();
  f2.track.addEventListener.mockImplementation((event: string, cb: () => void) => {
    if (event === "ended") onEnded = cb;
  });
  await openWebRtcCapture(f2.options);
  onEnded();
  expect(f2.fault).toHaveBeenCalledWith("Microphone disconnected", "microphone_disconnected");
  capture.stop();
});
