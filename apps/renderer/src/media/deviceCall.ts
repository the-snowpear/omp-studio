import type { LiveAudioState, LiveDeviceControl } from "@omp-studio/studio-protocol";
import { LiveCaptureError } from "./webrtcCapture";

/** The desktop owns only a control lease. The native Live controller opens both audio devices. */
export async function openDeviceCall(options: {
  sessionId: string;
  model: string;
  voice: string;
  signal: AbortSignal;
  prepare(): Promise<LiveAudioState>;
  cancelPreparation(audioId: string): Promise<unknown>;
  status(audioId: string): Promise<LiveAudioState>;
}) {
  const { signal, sessionId } = options;
  const api = globalThis.ompStudioChrome!;
  signal.throwIfAborted();
  // Use the same Chromium consent gate as WebRTC, releasing the probe before native capture.
  const permission = await navigator.mediaDevices.getUserMedia({ audio: true, video: false });
  permission.getTracks().forEach(track => track.stop());
  signal.throwIfAborted();
  const { audioId } = await options.prepare();
  if (!audioId) throw new LiveCaptureError("connection_failed");
  const detach = () => api.detachLiveAudio!({ audioId }).catch(() => undefined);
  try {
    signal.throwIfAborted();
    const attached = await api.attachLiveAudio!({ audioId, sessionId, route: "host" });
    if (!attached.ok) throw new Error(attached.message);
  } catch (error) {
    // Don't block dictation until descriptor expiry when preparation is cancelled.
    void options.cancelPreparation(audioId).catch(() => undefined);
    throw error;
  }
  let closing: Promise<LiveAudioState | undefined> | undefined;
  const stop = () => {
    signal.removeEventListener("abort", stop);
    return closing ??= detach().then(async () => {
      // Wait for the native call to save final usage; never refresh another call's lease.
      for (let attempt = 0; attempt < 12; ++attempt) {
        const state = await options.status("");
        if (!state.attached) return state;
        if (state.audioId && state.audioId !== audioId) return;
        await new Promise(resolve => setTimeout(resolve, 150));
      }
    }).catch(() => undefined);
  };
  const control = async (input: LiveDeviceControl) => {
    signal.throwIfAborted();
    const result = await api.controlLiveAudio!({ audioId, input });
    signal.throwIfAborted();
    if (!result.ok) throw new Error(result.message);
    const state = await options.status(audioId);
    signal.throwIfAborted();
    if (state.audioId !== audioId || !state.attached) throw new LiveCaptureError("disconnected");
    return state;
  };
  signal.addEventListener("abort", stop, { once: true });
  try {
    const state = await control({ kind: "start", model: options.model, voice: options.voice });
    return { audioId, state, stop, control };
  } catch (error) {
    void stop();
    throw error;
  }
}
