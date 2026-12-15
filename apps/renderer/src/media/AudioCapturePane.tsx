import { useEffect, useRef, useState, type CSSProperties } from "react";
import { Icon } from "../icons";
import type { ArtifactRecord } from "@omp-studio/studio-protocol";
import { usePreviewMode } from "../preview/PreviewContext";
import { useI18n } from "../i18n";
import { normalizeAudio, uploadMediaBlob } from "./audio";
import { MicrophoneDeniedError, MicrophoneSettingsButton, ensureMicrophoneAccess } from "./microphoneAccess";

export function AudioCapturePane({ workspaceId, sessionId, onSaved }: { workspaceId?: string | undefined; sessionId?: string | undefined; onSaved(artifact: ArtifactRecord): void }) {
  const { preview, marks } = usePreviewMode(); const { resolvedLanguage } = useI18n(); const zh = resolvedLanguage === "zh";
  const [recording, setRecording] = useState(false); const [busy, setBusy] = useState(false); const [error, setError] = useState(""); const [seconds, setSeconds] = useState(0); const [micDenied, setMicDenied] = useState(false);
  const recorder = useRef<MediaRecorder | undefined>(undefined); const stream = useRef<MediaStream | undefined>(undefined); const epoch = useRef(0); const abort = useRef<AbortController | undefined>(undefined); const saving = useRef(false); const acquiring = useRef(false);
  const callback = useRef(onSaved); callback.current = onSaved;
  const stop = () => { if (recorder.current?.state === "recording") recorder.current.stop(); stream.current?.getTracks().forEach(track => track.stop()); stream.current = undefined; setRecording(false); };
  useEffect(() => {
    epoch.current++; setError(""); setBusy(false); saving.current = false; acquiring.current = false;
    const hide = () => { if (document.hidden) stop(); };
    document.addEventListener("visibilitychange", hide);
    return () => { epoch.current++; abort.current?.abort(); stop(); document.removeEventListener("visibilitychange", hide); };
  }, [sessionId, workspaceId, preview]);
  useEffect(() => { if (!recording) return; const started = Date.now(); const timer = setInterval(() => { const elapsed = Math.floor((Date.now() - started) / 1000); setSeconds(elapsed); if (elapsed >= 600) stop(); }, 250); return () => clearInterval(timer); }, [recording]);
  const save = async (blob: Blob, name: string, generation: number) => {
    if (generation !== epoch.current || saving.current) return;
    saving.current = true; setBusy(true); setError(""); const controller = new AbortController(); abort.current = controller;
    try { const wav = await normalizeAudio(blob, controller.signal); const artifact = await uploadMediaBlob(wav, name.replace(/\.[^.]+$/u, "") + ".wav", { workspaceId, sessionId }, controller.signal); if (epoch.current === generation) callback.current(artifact); }
    catch (cause) { if (epoch.current === generation && !controller.signal.aborted) setError(cause instanceof Error ? cause.message : String(cause)); }
    finally { if (epoch.current === generation) { setBusy(false); saving.current = false; } }
  };
  const begin = async () => {
    if (recording || busy || saving.current || acquiring.current) return;
    if (preview) { setRecording(true); setSeconds(0); return; }
    const generation = epoch.current; acquiring.current = true; setError(""); setBusy(true);
    try {
      const access = ensureMicrophoneAccess(zh); if (access) { await access; setMicDenied(false); }
      const input = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true }, video: false });
      if (generation !== epoch.current || document.hidden) { input.getTracks().forEach(track => track.stop()); return; }
      stream.current = input;
      const mimeType = ["audio/webm;codecs=opus", "audio/webm", "audio/ogg;codecs=opus"].find(type => MediaRecorder.isTypeSupported(type));
      const capture = new MediaRecorder(input, mimeType ? { mimeType } : undefined); recorder.current = capture;
      const chunks: Blob[] = []; let bytes = 0;
      capture.ondataavailable = event => { if (!event.data.size) return; bytes += event.data.size; if (bytes > 25 * 1024 * 1024) { setError("Recording reached the 25 MiB limit; the captured prefix will be saved"); stop(); return; } chunks.push(event.data); };
      capture.onstop = () => { input.getTracks().forEach(track => track.stop()); if (recorder.current === capture) recorder.current = undefined; if (generation === epoch.current) { setRecording(false); void save(new Blob(chunks, { type: capture.mimeType || "audio/webm" }), "recording.wav", generation); } };
      capture.onerror = () => { setError("Audio recording failed"); stop(); };
      capture.start(1000); setSeconds(0); setRecording(true);
    } catch (cause) { stream.current?.getTracks().forEach(track => track.stop()); stream.current = undefined; if (generation === epoch.current) { setMicDenied(cause instanceof MicrophoneDeniedError); setError(cause instanceof Error ? cause.message : String(cause)); } }
    finally { if (generation === epoch.current) { acquiring.current = false; setBusy(false); } }
  };
  const available = preview || (!!globalThis.ompStudioChrome?.beginMediaUpload && !!navigator.mediaDevices?.getUserMedia && typeof MediaRecorder !== "undefined");
  const clock = (value: number) => `${Math.floor(value / 60)}:${String(value % 60).padStart(2, "0")}`;
  const recordLabel = recording ? zh ? "停止录音并保存" : "Stop and save audio" : zh ? "开始录音" : "Record audio";
  const fileDisabled = busy || recording || (!preview && !globalThis.ompStudioChrome?.beginMediaUpload);
  return <section className="media-audio-input" aria-label={zh ? "录音和音频导入" : "Record or import audio"}>
    <div className="mac-tiles">
      <button type="button" className="mac-tile mac-record" data-recording={recording || undefined} aria-label={recordLabel} disabled={!available || busy} onClick={() => recording ? (preview ? (setRecording(false), marks ? setError(zh ? "演示录音结束，请选择演示音频。" : "Demo recording ended; select demo audio.") : undefined) : stop()) : void begin()}>
        <span className="mac-orb" aria-hidden="true"><Icon name={recording ? "stop" : "mic"} /></span>
        <span className="mac-copy">
          <strong>{recordLabel}</strong>
          <small>{recording ? <><i className="mac-live" aria-hidden="true" />{clock(seconds)} / 10:00</> : zh ? "最长 10 分钟 · 保存为 WAV" : "Up to 10 minutes · saved as WAV"}</small>
        </span>
        {recording ? <span className="mac-meter" aria-hidden="true" style={{ "--p": Math.min(1, seconds / 600) } as CSSProperties} /> : null}
      </button>
      <label className="mac-tile mac-drop" data-disabled={fileDisabled || undefined}>
        <input type="file" className="mac-file" accept="audio/*" disabled={fileDisabled} onChange={event => { const file = event.target.files?.[0]; if (file) { if (preview) setError(marks ? (zh ? "演示模式不上传音频；使用下方演示音频。" : "Demo does not upload files; use demo audio below.") : (zh ? "当前不上传音频；请使用下方音频。" : "Uploads are unavailable; use the audio below.")); else void save(file, file.name, epoch.current); } event.target.value = ""; }} />
        <span className="mac-orb" aria-hidden="true"><Icon name="download" /></span>
        <span className="mac-copy">
          <strong>{zh ? "导入音频" : "Import audio"}</strong>
          <small>{zh ? "拖入文件，或点击选择 · 最大 25 MiB" : "Drop a file here or click to choose · up to 25 MiB"}</small>
        </span>
      </label>
    </div>
    <p className="mw-hint">{zh ? "先保存音频，再由你发起转写。最多 10 分钟 / 25 MiB；导入后转换为 16 kHz 单声道 WAV。隐藏窗口或切换会话会停止麦克风。" : "Save audio first, then request transcription. Up to 10 minutes / 25 MiB; normalized to 16 kHz mono WAV. Hiding the window or switching sessions stops capture."}</p>
    {!available ? <p className="mw-hint">{zh ? "当前客户端没有桌面录音 / 文件上传通道。" : "Desktop capture/upload is unavailable in this client."}</p> : null}
    {busy ? <p role="status" className="mac-status"><Icon name="refresh" extra="sm mac-spin" />{zh ? "正在处理和保存音频…" : "Processing and saving audio…"}</p> : null}
    {error ? <p role="alert" className="mw-callout tone-amber"><Icon name="info" extra="sm" /><span>{error}</span></p> : null}
    {micDenied ? <MicrophoneSettingsButton zh={zh} /> : null}
  </section>;
}
