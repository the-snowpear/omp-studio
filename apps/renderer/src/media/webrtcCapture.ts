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
}): Promise<WebRtcCapture> {
  const peer = new RTCPeerConnection();
  const speaker = new Audio(); speaker.autoplay = true;
  let input: MediaStream | undefined, closed = false, signaled = false;
  let disconnectTimer: ReturnType<typeof setTimeout> | undefined;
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
    return { audioId: result.audioId, state: result.state, stop, setMuted: muted => input?.getAudioTracks().forEach(track => { track.enabled = !muted; }) };
  } catch (error) { stop(); throw error; }
}
