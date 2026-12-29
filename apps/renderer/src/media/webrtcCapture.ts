import type { StudioClient } from "@omp-studio/client-contract";
import type { LiveAudioState } from "@omp-studio/studio-protocol";

export type LiveCaptureFaultCode =
  | "playback_failed"
  | "disconnected"
  | "microphone_disconnected"
  | "connection_failed"
  | "connection_timed_out"
  | "connection_cancelled";

const LIVE_CAPTURE_FAULT_MESSAGES: Record<LiveCaptureFaultCode, string> = {
  playback_failed: "Audio playback could not start",
  disconnected: "Live audio disconnected",
  microphone_disconnected: "Microphone disconnected",
  connection_failed: "Live audio connection failed",
  connection_timed_out: "Live audio connection timed out",
  connection_cancelled: "Live audio cancelled",
};

export class LiveCaptureError extends Error {
  constructor(readonly code: LiveCaptureFaultCode, message = LIVE_CAPTURE_FAULT_MESSAGES[code]) {
    super(message);
    this.name = "LiveCaptureError";
  }
}

export interface WebRtcCapture {
  audioId: string;
  state: LiveAudioState;
  update?(state: LiveAudioState): void;
  setMuted(muted: boolean): void;
  stop(): Promise<LiveAudioState | undefined> | undefined;
}

const DISCONNECT_GRACE_MS = 6000;

function waitForPeer(peer: RTCPeerConnection, event: "icegatheringstatechange" | "connectionstatechange", ready: () => boolean, signal: AbortSignal): Promise<void> {
  if (ready()) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const finish = (error?: unknown) => { clearTimeout(timer); peer.removeEventListener(event, changed); signal.removeEventListener("abort", aborted); error ? reject(error) : resolve(); };
    const changed = () => { if (ready()) finish(); else if (["failed", "closed"].includes(peer.connectionState)) finish(new LiveCaptureError("connection_failed")); };
    const aborted = () => finish(signal.reason);
    const timer = setTimeout(() => finish(new LiveCaptureError("connection_timed_out")), 30000);
    peer.addEventListener(event, changed); signal.addEventListener("abort", aborted, { once: true });
    if (signal.aborted) aborted(); else changed();
  });
}

/** The browser owns both audio tracks; Runtime owns credentials and the Live task session. */
export async function openWebRtcCapture(options: {
  client: StudioClient;
  sessionId: string;
  audioId: string;
  voice: string;
  deviceId?: string;
  speakerId?: string;
  processing?: LiveAudioState["processing"];
  signal: AbortSignal;
  onFault(message: string, code?: LiveCaptureFaultCode): void;
  onLevels?(input: number, output: number): void;
  onIdle?(minutes: number): void;
}): Promise<WebRtcCapture> {
  const peer = new RTCPeerConnection();
  const speaker = new Audio(); speaker.autoplay = true;
  let input: MediaStream | undefined, closed = false, signaled = false;
  let disconnectTimer: ReturnType<typeof setTimeout> | undefined;
  let levelTimer: ReturnType<typeof setTimeout> | undefined;
  let muted = false;
  // Runtime's caller-owned SDP peer cannot see playback. Sample only this peer, not a second mic.
  let lastActivity = performance.now(), idleMinutes = 0, working = false, lastTurn = "";
  const update = (state: LiveAudioState) => {
    const last = state.transcripts.at(-1);
    const turn = last ? `${last.role}:${last.turn}:${last.text}` : "";
    const busy = state.agentWorking || state.phase === "working";
    if (state.idleStopMinutes !== idleMinutes || turn !== lastTurn || (working && !busy) || state.phase === "speaking") lastActivity = performance.now();
    lastTurn = turn; working = busy; idleMinutes = state.idleStopMinutes ?? 0;
  };
  const sample = async () => {
    let mic = 0, output = 0;
    try {
      const stats = await peer.getStats();
      stats.forEach(row => {
        if (row.kind !== "audio" || !Number.isFinite(row.audioLevel)) return;
        if (row.type === "media-source" && !muted) mic = row.audioLevel;
        if (row.type === "inbound-rtp") output = row.audioLevel;
      });
    } catch { /* A device may not supply statistics. Transcripts still report activity. */ }
    if (closed) return;
    options.onLevels?.(Math.min(1, mic * 4), Math.min(1, output * 4));
    const now = performance.now();
    if (output > .005) lastActivity = now;
    const wait = idleMinutes * 60_000 * (working ? 3 : 1) + (mic > .01 ? 15_000 : 0);
    if (idleMinutes > 0 && now - lastActivity >= wait) { options.onIdle?.(idleMinutes); stop(); return; }
    levelTimer = setTimeout(sample, 120);
  };
  const clearDisconnectTimer = () => {
    if (disconnectTimer !== undefined) {
      clearTimeout(disconnectTimer);
      disconnectTimer = undefined;
    }
  };
  let released: Promise<LiveAudioState | undefined> | undefined;
  const stop = () => {
    if (closed) return released;
    closed = true;
    clearTimeout(levelTimer);
    options.onLevels?.(0, 0);
    clearDisconnectTimer();
    input?.getTracks().forEach(track => track.stop());
    peer.close(); speaker.pause(); speaker.srcObject = null;
    options.signal.removeEventListener("abort", stop);
    if (signaled) released = options.client.query("live.webrtc.release", { sessionId: options.sessionId, audioId: options.audioId }).catch(() => undefined);
    return released;
  };
  options.signal.addEventListener("abort", stop, { once: true });
  peer.ontrack = event => {
    if (closed) return;
    speaker.srcObject = event.streams[0] ?? new MediaStream([event.track]);
    void speaker.play().catch(() => { options.onFault(LIVE_CAPTURE_FAULT_MESSAGES.playback_failed, "playback_failed"); stop(); });
  };
  peer.onconnectionstatechange = () => {
    if (closed) return;
    const state = peer.connectionState;
    if (state === "connected" || state === "connecting") {
      clearDisconnectTimer();
      return;
    }
    if (state === "failed" || state === "closed") {
      clearDisconnectTimer();
      options.onFault(LIVE_CAPTURE_FAULT_MESSAGES.disconnected, "disconnected");
      stop();
      return;
    }
    if (state === "disconnected" && disconnectTimer === undefined) {
      disconnectTimer = setTimeout(() => {
        disconnectTimer = undefined;
        if (!closed && peer.connectionState === "disconnected") {
          options.onFault(LIVE_CAPTURE_FAULT_MESSAGES.disconnected, "disconnected");
          stop();
        }
      }, DISCONNECT_GRACE_MS);
    }
  };
  try {
    options.signal.throwIfAborted();
    if (options.speakerId) await speaker.setSinkId(options.speakerId);
    options.signal.throwIfAborted();
    input = await navigator.mediaDevices.getUserMedia({
      audio: {
        ...(options.deviceId ? { deviceId: { exact: options.deviceId } } : {}),
        echoCancellation: options.processing?.echoCancellation ?? true,
        noiseSuppression: options.processing?.noiseSuppression ?? true,
        autoGainControl: options.processing?.autoGain ?? true,
      },
    });
    if (closed || options.signal.aborted) { input.getTracks().forEach(track => track.stop()); options.signal.throwIfAborted(); throw new LiveCaptureError("connection_cancelled"); }
    for (const track of input.getAudioTracks()) {
      track.addEventListener("ended", () => { if (!closed) { options.onFault(LIVE_CAPTURE_FAULT_MESSAGES.microphone_disconnected, "microphone_disconnected"); stop(); } }, { once: true });
      peer.addTrack(track, input);
    }
    peer.createDataChannel("oai-events");
    await peer.setLocalDescription(await peer.createOffer());
    await waitForPeer(peer, "icegatheringstatechange", () => peer.iceGatheringState === "complete", options.signal);
    options.signal.throwIfAborted();
    signaled = true;
    const result = await options.client.query("live.webrtc.connect", { sessionId: options.sessionId, audioId: options.audioId, voice: options.voice, sdpOffer: peer.localDescription!.sdp });
    options.signal.throwIfAborted();
    await peer.setRemoteDescription({ type: "answer", sdp: result.sdpAnswer });
    await waitForPeer(peer, "connectionstatechange", () => peer.connectionState === "connected", options.signal);
    update(result.state);
    if (options.onLevels || options.onIdle) void sample();
    return { audioId: result.audioId, state: result.state, stop, update, setMuted: value => {
      if (muted !== value) lastActivity = performance.now();
      muted = value;
      input?.getAudioTracks().forEach(track => { track.enabled = !muted; });
      if (muted) options.onLevels?.(0, 0);
    } };
  } catch (error) { stop(); throw error; }
}
