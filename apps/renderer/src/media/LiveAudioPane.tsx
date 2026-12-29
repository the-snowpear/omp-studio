import { LiveUsage } from "./LiveUsage";
import { LiveCaptureError, openWebRtcCapture, type LiveCaptureFaultCode } from "./webrtcCapture";
import { AppSelect } from "../AppSelect";
import { useCallback, useEffect, useRef, useState, useSyncExternalStore, type CSSProperties } from "react";
import { AudioLevels } from "./audioLevels";
import "./liveAudio.css";
import type { CommandInput, StudioClient } from "@omp-studio/client-contract";
import type { LiveAudioResultMap, LiveAudioState, LiveAudioOperation } from "@omp-studio/studio-protocol";
import { Icon } from "../icons";
import { WorkspaceStatus } from "../workspaces/Workspace";
import { useI18n } from "../i18n";
import { usePreviewMode } from "../preview/PreviewContext";
import { getPreviewLiveAudio } from "../preview/liveAudioPreview";
import { hostErrorMessage, waitReceipt } from "../hostError";
import { readWorkbench } from "../workbenchRead";
import { openLiveCapture } from "./liveCapture";
import { openDeviceCall } from "./deviceCall";
import type { LiveDeviceControl } from "@omp-studio/studio-protocol";
import { MicrophoneDeniedError, MicrophoneSettingsButton, ensureMicrophoneAccess } from "./microphoneAccess";

const LIVE_AUDIO_ERRORS = {
  disconnected: ["实时语音连接已断开", "Live disconnected"],
  input: ["Runtime 未准备好音频输入", "Runtime did not prepare an audio input"],
  changed: ["实时语音会话已变更", "Live session changed"],
  attach: ["无法连接麦克风", "Microphone could not attach"],
  start: ["无法启动 Live", "Unable to start Live"],
  devices: ["无法读取音频设备", "Devices unavailable"],
  mute: ["静音操作失败", "Mute failed"],
  save: ["无法保存设置", "Could not save settings"],
} satisfies Readonly<Record<string, readonly [string, string]>>;
const LIVE_CAPTURE_FAULTS = {
  playback_failed: ["无法开始播放音频", "Audio playback could not start"],
  disconnected: ["实时语音连接已断开", "Live audio disconnected"],
  microphone_disconnected: ["麦克风已断开", "Microphone disconnected"],
  connection_failed: ["实时语音连接失败", "Live audio connection failed"],
  connection_timed_out: ["实时语音连接超时", "Live audio connection timed out"],
  connection_cancelled: ["实时语音已取消", "Live audio cancelled"],
} satisfies Readonly<Record<LiveCaptureFaultCode, readonly [string, string]>>;
type LiveAudioErrorKind = keyof typeof LIVE_AUDIO_ERRORS;
class LocalLiveAudioError extends Error {
  constructor(readonly kind: LiveAudioErrorKind) { super(kind); }
}

export function LiveAudioPane({ client, sessionId, available, visible = true, remote = false, webrtcAvailable = false, nativeAvailable = false }: { remote?: boolean; webrtcAvailable?: boolean; nativeAvailable?: boolean; client: StudioClient; sessionId?: string | undefined; available: boolean; visible?: boolean }) {
  const { preview, marks } = usePreviewMode(); const { resolvedLanguage } = useI18n(); const zh = resolvedLanguage === "zh";
  const t = (cn: string, en: string) => zh ? cn : en;
  const [providerDraft, setProviderDraft] = useState<LiveAudioState["provider"]>();
  const [speaker, setSpeaker] = useState("");
  const [endpointDraft, setEndpointDraft] = useState<string | undefined>();
  const [keyDraft, setKeyDraft] = useState("");
  const [settingsSaved, setSettingsSaved] = useState(false);
  const [state, setState] = useState<LiveAudioState>(); const [voiceDraft, setVoice] = useState<string>();
  const [levels] = useState(() => new AudioLevels());
  const [modelDraft, setModelDraft] = useState<string>();
  const [idleDraft, setIdleDraft] = useState<string>();
  const [idleEnd, setIdleEnd] = useState<number>();
  const model = state?.endpoint ? undefined : state?.models?.find(row => row.id === (modelDraft ?? state.model));
  const native = preview || (!remote && nativeAvailable && webrtcAvailable && !!globalThis.ompStudioChrome?.controlLiveAudio && !!globalThis.ompStudioChrome.attachLiveAudio && !!globalThis.ompStudioChrome.detachLiveAudio);
  const hostRoute = native && !!model && !state?.endpoint;
  const voiceOptions = model?.voices ?? state?.voices ?? [];
  const requestedVoice = voiceDraft ?? state?.voice ?? "";
  const defaultVoice = model?.hostOnly ? voiceOptions[0] ?? "" : "";
  const voiceId = requestedVoice.trim().toLowerCase();
  const voice = !model || endpointDraft?.trim() ? requestedVoice
    : state?.attached && model.id !== state.model ? defaultVoice
    : model.hostOnly ? voiceOptions.find(id => id === voiceId) ?? ""
    : state?.models?.some(row => row.hostOnly && row.voices.includes(voiceId)) ? "" : requestedVoice;
  const provider = providerDraft ?? state?.provider ?? "codex";
  const providerLabel = (id: LiveAudioState["provider"]) => id === "stencil" ? "Stencil Cloud" : id === "auto" ? t("自动选择", "Automatic") : "Codex";
  const service = state?.endpoint ? t("自定义服务端", "Custom endpoint") : providerLabel(state?.provider);
  const [device, setDevice] = useState(""); const [devices, setDevices] = useState<MediaDeviceInfo[]>([]);
  const blockReason = (row: NonNullable<LiveAudioState["models"]>[number]) => {
    if (row.hostOnly && !native) return t("仅限本机桌面麦克风和扬声器", "Requires local desktop audio");
    if (row.blocked === "account") return t("需要登录", "Sign in first");
    if (row.blocked === "offline") return t("离线模式不可用", "Unavailable offline");
    if (!native && row.id !== state?.model) return t("请在设置中更改服务和模型", "Change provider and model in settings");
    return "";
  };
  const changeVoice = (id: string) => { setVoice(id); setSettingsSaved(false); };
  const [review, setReview] = useState(false);
  const [pending, setPending] = useState<"start" | "mute" | "save" | "switch">();
  const busy = !!pending;
  const [error, setError] = useState<string | { cause: unknown; kind: LiveAudioErrorKind } | { fault: LiveCaptureFaultCode }>(""); const [micDenied, setMicDenied] = useState(false);
  const generation = useRef(0); const lock = useRef(false); const capture = useRef<{ stop(): void | Promise<LiveAudioState | undefined>; setMuted?(muted: boolean): void; update?(state: LiveAudioState): void; control?(input: LiveDeviceControl): Promise<LiveAudioState> } | undefined>(undefined); const abort = useRef<AbortController | undefined>(undefined); const audioId = useRef<string | undefined>(undefined); const confirm = useRef<HTMLButtonElement>(null);
  const zhRef = useRef(zh); zhRef.current = zh;
  const errorMessage = typeof error === "string" ? error
    : "fault" in error ? t(...LIVE_CAPTURE_FAULTS[error.fault])
    : hostErrorMessage(error.cause, t(...LIVE_AUDIO_ERRORS[error.kind]));
  const desktop = !remote && !!globalThis.ompStudioChrome?.attachLiveAudio && !!navigator.mediaDevices?.getUserMedia;
  const useWebRtc = preview || webrtcAvailable;
  const supported = useWebRtc || desktop;
  const hasCapture = hostRoute ? desktop : useWebRtc ? typeof RTCPeerConnection === "function" && !!navigator.mediaDevices?.getUserMedia : desktop;
  const enabled = visible && (preview || (hasCapture && available && !!sessionId));
  const active = !!state && !["off", "error"].includes(state.phase);
  const invoke = useCallback(async <K extends keyof LiveAudioResultMap>(kind: K, input: CommandInput<K>): Promise<LiveAudioState> => {
    if (useWebRtc) {
      const operation = { ...input, kind } as LiveAudioOperation;
      if (operation.kind === "live.audio.status") return client.query("live.webrtc.status", { sessionId: operation.sessionId, ...(audioId.current ? { audioId: audioId.current } : {}) });
      if (operation.kind === "live.audio.mute") return client.query("live.webrtc.mute", { sessionId: operation.sessionId, audioId: operation.audioId, muted: operation.muted });
      if (operation.kind === "live.audio.release") return client.query("live.webrtc.release", { sessionId: operation.sessionId, audioId: operation.audioId });
    }
    if (kind === "live.audio.status") {
      return readWorkbench(client, "live.audio.status", input as CommandInput<"live.audio.status">, undefined, 30000);
    }
    const handle = await client.command(kind, input); return (await waitReceipt<{ result: LiveAudioState }>(client, handle.requestId, 30000)).result;
  }, [client, useWebRtc]);
  const release = useCallback(() => {
    abort.current?.abort();
    abort.current = undefined;
    levels.set(0);
    const closed = capture.current?.stop();
    capture.current = undefined;
    const id = audioId.current; audioId.current = undefined;
    if (id && sessionId && !useWebRtc) return invoke("live.audio.release", { sessionId, audioId: id }).catch(() => undefined);
    return closed;
  }, [invoke, sessionId, useWebRtc]);
  useEffect(() => {
    if (!preview) return;
    const localized = getPreviewLiveAudio(zh);
    setState(previous => previous ? { ...previous, transcripts: localized.transcripts } : localized);
  }, [preview, zh]);
  const stop = useCallback(() => {
    const epoch = ++generation.current;
    lock.current = false;
    setPending(undefined);
    setReview(false);
    const closed = release();
    setModelDraft(undefined);
    setState(previous => previous && { ...previous, phase: "off", ended: "ended", attached: false, muted: false, inputLevel: 0, outputLevel: 0 });
    if (closed) void closed.then(next => {
      if (next && epoch === generation.current) setState(next);
    });
  }, [release]);

  const refresh = useCallback(async () => {
    if (preview || !visible || !available || !supported || !sessionId || document.hidden) return;
    const epoch = generation.current;
    try {
      const next = await invoke("live.audio.status", { sessionId });
      if (epoch !== generation.current || lock.current) return;
      setState(next);
      setError("");
    } catch (cause) {
      if (epoch === generation.current) setError({ cause, kind: "disconnected" });
    }
  }, [preview, visible, available, supported, sessionId, invoke]);

  useEffect(() => {
    generation.current++;
    lock.current = false;
    setModelDraft(undefined);
    setIdleDraft(undefined);
    setIdleEnd(undefined);
    setMicDenied(false);
    setEndpointDraft(undefined);
    setProviderDraft(undefined);
    setKeyDraft("");
    setVoice(undefined);
    setSettingsSaved(false);
    setPending(undefined);
    setError("");
    setReview(false);
    setState(preview ? getPreviewLiveAudio(zhRef.current) : undefined);
    const visibilityChanged = () => { if (document.hidden) stop(); else void refresh(); };
    document.addEventListener("visibilitychange", visibilityChanged);
    void refresh();
    return () => {
      generation.current++;
      document.removeEventListener("visibilitychange", visibilityChanged);
      release();
    };
  }, [preview, remote, nativeAvailable, refresh, release, stop]);
  useEffect(() => {
    if (preview || !enabled || !active || !sessionId) return;
    let alive = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const poll = async () => {
      const epoch = generation.current;
      try {
        if (!document.hidden) {
          const next = await invoke("live.audio.status", { sessionId });
          if (!alive || epoch !== generation.current) return;
          if (!lock.current) {
            if (audioId.current && next.audioId && next.audioId !== audioId.current) { stop(); setError({ kind: "changed", cause: undefined }); return; }
            capture.current?.update?.(next);
            setState(next);
            if (!next.attached || ["off", "error"].includes(next.phase)) {
              if (capture.current) release();
              return;
            }
          }
        }
      } catch (cause) {
        if (alive && epoch === generation.current) { stop(); setError({ cause, kind: "disconnected" }); }
        return;
      }
      if (alive && !document.hidden) timer = setTimeout(() => void poll(), 1000);
    };
    timer = setTimeout(() => void poll(), 1000);
    return () => { alive = false; if (timer !== undefined) clearTimeout(timer); };
  }, [preview, enabled, active, sessionId, invoke, release, stop]);
  useEffect(() => { if (review) confirm.current?.focus(); }, [review]);
  const start = async () => {
    if (lock.current || startDisabled) return;
    const epoch = ++generation.current;
    lock.current = true;
    setPending("start");
    setError("");
    setIdleEnd(undefined);
    if (preview) {
      setState({ ...getPreviewLiveAudio(zh), ...state, ...(model ? { model: model.id, voices: model.voices,
        ...(model.id !== state?.model ? { provider: model.provider } : {}) } : {}), route: hostRoute ? "host" : "webrtc",
        voice: voice || defaultVoice, phase: "listening", attached: true, inputLevel: 0.2 });
      setModelDraft(undefined); setVoice(undefined); setReview(false); setPending(undefined); lock.current = false; return;
    }
    const access = ensureMicrophoneAccess(zh);
    if (access) {
      try { await access; if (epoch === generation.current) setMicDenied(false); }
      catch (cause) { if (epoch === generation.current) { setMicDenied(cause instanceof MicrophoneDeniedError); setError(cause instanceof Error ? cause.message : String(cause)); setPending(undefined); lock.current = false; } return; }
    }
    if (epoch !== generation.current) return;
    const controller = new AbortController(); abort.current = controller;
    const onFault = (message: string, code?: LiveCaptureFaultCode) => {
      if (epoch !== generation.current) return;
      stop();
      setError(code ? { fault: code } : message);
    };
    try {
      if (hostRoute && model) {
        const input = await openDeviceCall({ sessionId: sessionId!, model: model.id, voice, signal: controller.signal,
          prepare: () => invoke("live.audio.prepare", { sessionId: sessionId!, route: "host" }),
          cancelPreparation: id => invoke("live.audio.release", { sessionId: sessionId!, audioId: id }),
          status: id => client.query("live.webrtc.status", { sessionId: sessionId!, ...(id ? { audioId: id } : {}) }),
        });
        if (epoch !== generation.current || controller.signal.aborted) { void input.stop(); return; }
        audioId.current = input.audioId;
        capture.current = input;
        setState(input.state);
        setModelDraft(undefined);
        setVoice(undefined);
        setReview(false);
        return;
      }
      if (useWebRtc) {
        const id = crypto.randomUUID(); audioId.current = id;
        const input = await openWebRtcCapture({ client, sessionId: sessionId!, audioId: id, voice, processing: state?.processing, ...(speaker ? { speakerId: speaker } : {}), ...(device ? { deviceId: device } : {}), signal: controller.signal, onFault,
          onLevels: (mic, output) => { if (epoch === generation.current && id === audioId.current) levels.set(mic, output); },
          onIdle: minutes => { if (epoch === generation.current && id === audioId.current) { setIdleEnd(minutes); stop(); } },
        });
        if (epoch !== generation.current || controller.signal.aborted) { void input.stop(); return; }
        capture.current = input;
        setState(input.state);
        setReview(false);
        return;
      }
      const input = await openLiveCapture({ ...(device ? { deviceId: device } : {}), signal: controller.signal,
        onFault,
        attach: async () => {
          const next = await invoke("live.audio.prepare", { sessionId: sessionId!, voice });
          if (!next.audioId) throw new LocalLiveAudioError("input");
          if (controller.signal.aborted || epoch !== generation.current) { void invoke("live.audio.release", { sessionId: sessionId!, audioId: next.audioId }).catch(() => {}); controller.signal.throwIfAborted(); throw new LocalLiveAudioError("changed"); }
          audioId.current = next.audioId;
          const result = await globalThis.ompStudioChrome!.attachLiveAudio!({ audioId: next.audioId, sessionId: sessionId! });
          if (!result.ok) throw result.message ? new Error(result.message) : new LocalLiveAudioError("attach"); return next.audioId;
        },
      });
      if (epoch !== generation.current || controller.signal.aborted) { input.stop(); return; }
      capture.current = input;
      const next = await invoke("live.audio.start", { sessionId: sessionId!, audioId: input.audioId });
      if (epoch === generation.current && !controller.signal.aborted) { setState(next); setReview(false); }
    } catch (cause) {
      const cancelled = controller.signal.aborted;
      if (epoch === generation.current) {
        release();
        if (!cancelled) {
          if (cause instanceof LiveCaptureError) setError({ fault: cause.code });
          else setError({ cause: cause instanceof LocalLiveAudioError ? undefined : cause, kind: cause instanceof LocalLiveAudioError ? cause.kind : "start" });
        }
      }
    }
    finally { if (epoch === generation.current) { setPending(undefined); lock.current = false; } }
  };
  const level = Math.max(state?.inputLevel ?? 0, state?.outputLevel ?? 0);
  const phase = state?.phase ?? "off";
  const unsavedConnection = (endpointDraft ?? state?.endpoint ?? "") !== (state?.endpoint ?? "") ||
    (state?.provider !== undefined && provider !== state.provider) || !!keyDraft || (idleDraft !== undefined && Number(idleDraft) !== state?.idleStopMinutes);
  const startDisabled = !enabled || !state?.available || busy || active || unsavedConnection || !!(model && blockReason(model));
  const saveDisabled = !visible || (!preview && (!available || !sessionId)) || !state || busy || active;
  const ownsCall = preview || !!audioId.current && (!state?.audioId || audioId.current === state.audioId);
  const switching = active && !!model && model.id !== state?.model;
  const reconnect = async () => {
    if (!model || !state || !ownsCall || lock.current || blockReason(model)) return;
    if (preview) {
      setState({ ...state, model: model.id, provider: model.provider, voice: defaultVoice, voices: model.voices });
      setVoice(undefined); setModelDraft(undefined); return;
    }
    if (!capture.current?.control) return;
    const epoch = generation.current;
    lock.current = true; setPending("switch"); setError("");
    try {
      const next = await capture.current.control({ kind: "switch", model: model.id });
      if (epoch === generation.current) { setState(next); setVoice(undefined); setModelDraft(undefined); }
    } catch (cause) {
      if (epoch === generation.current) { setModelDraft(undefined); setError(cause instanceof LiveCaptureError ? { fault: cause.code } : { cause, kind: "start" }); void refresh(); }
    } finally { if (epoch === generation.current) { lock.current = false; setPending(undefined); } }
  };
  const toggleMute = async () => {
    if (!state || lock.current) return;
    const muted = !state.muted;
    if (preview) { setState({ ...state, muted, inputLevel: muted ? 0 : 0.2, phase: muted ? "muted" : "listening" }); return; }
    const id = audioId.current;
    if (!id || !sessionId) return;
    const epoch = generation.current;
    lock.current = true;
    setPending("mute");
    setError("");
    // Silence immediately. Only the current call's successful acknowledgement may reopen the track.
    if (muted) capture.current?.setMuted?.(true);
    try {
      const next = capture.current?.control
        ? await capture.current.control({ kind: "mute", muted })
        : await invoke("live.audio.mute", { sessionId, audioId: id, muted });
      if (epoch !== generation.current) return;
      if (!muted && !next.muted) capture.current?.setMuted?.(false);
      setState(next);
    } catch (cause) {
      if (epoch !== generation.current) return;
      stop();
      setError(cause instanceof LiveCaptureError ? { fault: cause.code } : { cause, kind: "mute" });
    } finally {
      if (epoch === generation.current) { lock.current = false; setPending(undefined); }
    }
  };
  const muteButton = <button type="button" className="btn small outline"
    disabled={!ownsCall || !active || busy || state?.phase === "prepared" || state?.phase === "connecting"}
    onClick={() => void toggleMute()}>
    <Icon name={state?.muted ? "mic" : "speaker"} extra="sm" />{state?.muted ? t("取消静音", "Unmute") : t("静音", "Mute")}
  </button>;
  const currentModel = state?.models?.find(row => row.id === state.model);
  const endedAfter = idleEnd ?? state?.endedIdleAfterMinutes;
  return <section className="live-audio-pane" aria-label={t("Live 实时语音", "Live realtime audio")} data-phase={phase} data-active={active || undefined}>
    <div className="la-grid">
      <div className="la-main">
        <div className="la-hero">
          <span className="la-hero-light" aria-hidden="true"><i /><i /></span>
          <div className="la-hero-top">
            <span className="la-orb" aria-hidden="true" style={{ "--lv": level } as CSSProperties}>
              <i className="la-orb-ring" /><i className="la-orb-ring" /><i className="la-orb-ring" />
              <span className="la-orb-core"><Icon name={state?.muted ? "speaker" : "mic"} /></span>
            </span>
            <div className="la-hero-copy">
              <div className="media-toolbar la-title"><h3>{t("Live 实时语音", "Live realtime audio")}</h3>{preview && marks ? <span className="chip gray">{t("演示", "Demo")}</span> : null}<WorkspaceStatus state={state?.phase ?? "disconnected"} /></div>
              <p>{hostRoute ? t("本机 Runtime 将使用电脑的麦克风和扬声器。离开页面或断开连接会结束通话。", "Local Runtime uses this computer’s microphone and speakers. Leaving or disconnecting ends the call.") : t("语音任务在当前会话执行，收音和播放使用此窗口的设备。离开页面或断开连接后，麦克风会自动关闭。", "Tasks run in this session using this window’s microphone and speakers. Leaving this page or disconnecting turns off the microphone.")}</p>
            </div>
          </div>
          {!enabled ? <p className="mw-callout tone-amber la-callout"><Icon name="plug" extra="sm" /><span>{t("Live 需要麦克风权限、支持实时语音的 Runtime，以及桌面音频通道或安全来源中的 WebRTC。", "Live requires microphone access, a supported Runtime, and desktop audio or WebRTC on a secure origin.")}</span></p> : null}
          {active && !ownsCall ? <p className="mw-review-note">{t("另一窗口正在通话。请在发起通话的窗口中控制麦克风。", "Another window owns this call. Use that window to control the microphone.")}</p> : null}
          {state && ownsCall && active ? <LiveMeters levels={levels} state={state} local={useWebRtc && !preview && state.route !== "host"} /> : null}
          <div role="status" aria-atomic="true" className="mw-review-note la-status">
            {pending === "switch" ? t("正在重新连接语音模型…", "Reconnecting the voice model…")
              : active ? currentModel?.label
              : endedAfter !== undefined ? t(`空闲 ${endedAfter} 分钟，通话已自动结束。`, `Call ended after ${endedAfter} minutes of inactivity.`)
              : state?.ended === "idle" ? t("空闲超时，通话已结束。", "Call ended due to inactivity.")
              : state?.ended === "error" ? t("连接中断，通话已结束。", "Call ended after a connection error.")
              : state?.ended ? t("通话已结束。", "Call ended.") : null}
          </div>
          <div className="la-actions">
            <button type="button" className="btn primary la-go" disabled={startDisabled} aria-expanded={review} onClick={() => setReview(true)}><Icon name="zap" extra="sm" />{t("准备开始 Live", "Review Live call")}</button>
            {muteButton}
            <button type="button" className="btn small outline" disabled={pending !== "start" && (!active || !ownsCall)} onClick={stop}><Icon name="stop" extra="sm" />{t("停止 Live", "Stop Live")}</button>
          </div>
          {unsavedConnection ? <p className="mw-review-note">{t("请先保存连接设置，再开始通话。", "Save connection changes before starting a call.")}</p> : null}
          {review && !unsavedConnection ? (
            <section className="media-review mw-review la-review" aria-label={t("确认 Live 调用", "Confirm Live call")}>
              <div className="mw-review-head"><span className="mw-kind-tile sm" aria-hidden="true"><Icon name="mic" /></span><h4>{t("开始实时语音", "Start realtime audio")} · <span className="mono">{hostRoute ? `${model?.label} · ${providerLabel(model?.provider)}` : service} · {voice || t("默认音色", "Default voice")}</span></h4></div>
              <p className="mw-review-note"><Icon name="info" extra="sm" /><span>
                {state?.endpoint ? t("将连接自定义服务端，可能产生费用。", "Your custom endpoint may charge for this call.")
                  : hostRoute && model?.provider === "stencil" ? t("Stencil Cloud 会将此次通话计入 omp pass。", "Stencil Cloud bills this call to your omp pass.")
                  : hostRoute ? t("使用已登录的 Codex 账号，可能产生费用。", "This call uses your Codex account and may incur charges.")
                  : state?.provider === "auto" ? t("优先使用已登录的 Codex，否则使用 Stencil Cloud 并计入 omp pass。", "Uses Codex when signed in. Otherwise Stencil Cloud bills your omp pass.")
                  : state?.provider === "stencil" ? t("Stencil Cloud 会将此次通话计入 omp pass。", "Stencil Cloud bills this call to your omp pass.")
                  : t("使用已登录的 Codex 账号，可能产生费用。", "This call uses your Codex account and may incur charges.")}
                {" "}{t("会话会保存转写和用量，语音任务仍需遵守当前审批设置。", "The session saves transcripts and usage. Voice tasks follow your approval settings.")}
              </span></p>
              <div className="mw-review-actions">
                <button type="button" className="btn small" disabled={busy} onClick={() => setReview(false)}>{t("返回", "Back")}</button>
                <button type="button" ref={confirm} className="btn primary mw-go" disabled={startDisabled} onClick={() => void start()}><Icon name="mic" extra="sm" />{t("确认打开麦克风并连接", "Open microphone and connect")}</button>
              </div>
            </section>
          ) : null}
          {state?.error || error ? <p role="alert" className="media-error mw-callout tone-red la-callout"><Icon name="alert" extra="sm" /><span>{errorMessage || state?.error}</span></p> : null}
          {error && !state && supported ? <button className="btn small outline" type="button" onClick={() => void refresh()}>{t("重试", "Retry")}</button> : null}
          {micDenied ? <MicrophoneSettingsButton zh={zh} /> : null}
        </div>
        {state ? <div className="la-transcript-card">
          <div className="la-card-head"><Icon name="message" extra="sm" /><strong>{t("实时转写", "Live transcripts")}</strong><span className="mw-rail-count">{state.transcripts.length}</span></div>
          {!active && state.lastUsage && <LiveUsage usage={state.lastUsage} />}
          <div className="live-audio-transcripts" aria-label={t("实时转写", "Live transcripts")}>
            {state.transcripts.map((item, index) => <p key={item.role + ":" + item.turn} className="la-line" data-role={item.role} style={{ "--i": Math.min(index, 8) } as CSSProperties}>
              <span className="la-avatar" aria-hidden="true"><Icon name={item.role === "user" ? "user" : "bot"} /></span>
              <span className="la-bubble"><strong>{item.role === "user" ? t("你", "You") : t("语音助手", "Voice assistant")}</strong><span>{item.text}{item.final ? "" : <i className="la-typing"> …</i>}</span></span>
            </p>)}
            {!state.transcripts.length ? <div className="la-empty"><span className="mw-empty-tile"><Icon name="message" /></span><p>{t("开始后显示最近 40 段转写；长段落保留末尾。音频不会写入对话记录。", "After starting, the latest 40 transcript segments appear here; long segments keep their ending. Audio is not stored in the conversation.")}</p></div> : null}
          </div>
        </div> : null}
      </div>
      <aside className="la-side">
        <div className="la-card">
          <div className="la-card-head"><Icon name="sliders" extra="sm" /><strong>{t("设备与音色", "Device and voice")}</strong>
            {!hostRoute && <button type="button" className="btn small la-head-btn" disabled={!enabled || busy || active} onClick={() => { if (preview) return; void navigator.mediaDevices.enumerateDevices().then(rows => setDevices(rows)).catch(cause => setError({ cause, kind: "devices" })); }}><Icon name="refresh" extra="sm" />{t("刷新设备", "Refresh devices")}</button>}
          </div>
          <div className="media-parameter-grid">
            {state?.models?.length && !state.endpoint ? <label>{t("通话模型", "Call model")}
              <AppSelect className="select" aria-label={t("通话模型", "Call model")} value={model?.id ?? ""}
                disabled={busy || (active && (!ownsCall || state.route !== "host")) || unsavedConnection}
                onChange={event => {
                  setModelDraft(event.target.value); setReview(false);
                  if (!active) changeVoice("");
                }}>
                {state.models.map(row => {
                  const reason = blockReason(row);
                  return <option key={row.id} value={row.id} disabled={!!reason}>{row.label} · {providerLabel(row.provider)}{reason ? ` · ${reason}` : ""}</option>;
                })}
              </AppSelect>
              <small>{model && blockReason(model) || (model?.hostOnly ? t("轮流说话，仅使用本机设备。", "Takes turns using local devices only.") : t("可在说话时继续聆听。", "Listens while speaking."))}</small>
            </label> : null}
            {switching && ownsCall && <section className="mw-review" aria-label={t("确认切换模型", "Confirm model switch")}>
              <p className="mw-review-note">{t(`将通过 ${providerLabel(model?.provider)} 重新连接 ${model?.label}，保留对话上下文，使用新模型的默认音色。新连接可能单独计费，选择仅在本会话生效。`, `Reconnect to ${model?.label} via ${providerLabel(model?.provider)} with the conversation so far and the new model’s default voice. New charges may apply. This choice is for this session only.`)}</p>
              <div className="mw-review-actions">
                <button type="button" className="btn small" disabled={busy} onClick={() => setModelDraft(undefined)}>{t("取消", "Cancel")}</button>
                <button type="button" className="btn primary" disabled={busy} onClick={() => void reconnect()}>{t("确认重连", "Reconnect")}</button>
              </div>
            </section>}
            {hostRoute ? <p className="mw-hint">{t("使用本机 Live 设置中的麦克风和扬声器，未指定时使用系统默认设备。", "Uses the microphone and speaker in local Live settings, or the system defaults.")}</p> : <>
            <label>{t("麦克风", "Microphone")}<AppSelect className="select" value={device} disabled={active || busy} onChange={event => setDevice(event.target.value)}><option value="">{t("系统默认", "System default")}</option>{devices.filter(item => item.kind === "audioinput" && item.deviceId).map((item, index) => <option key={item.deviceId} value={item.deviceId}>{item.label || t("麦克风", "Microphone") + " " + (index + 1)}</option>)}</AppSelect></label>
            {useWebRtc && (preview || "setSinkId" in HTMLMediaElement.prototype) ? <label>{t("扬声器", "Speaker")}
              <AppSelect className="select" value={speaker} disabled={active || busy} onChange={event => setSpeaker(event.target.value)}>
                <option value="">{t("系统默认", "System default")}</option>
                {devices.filter(item => item.kind === "audiooutput" && item.deviceId).map((item, index) =>
                  <option key={item.deviceId} value={item.deviceId}>{item.label || t("扬声器", "Speaker") + " " + (index + 1)}</option>)}
              </AppSelect>
            </label> : null}
            </>}
            <label>{t("音色", "Voice")}
              <AppSelect className="select" aria-label={t("音色", "Voice")} value={voice} disabled={active || busy || !voiceOptions.length} onChange={event => changeVoice(event.target.value)}>
                {state?.provider !== undefined || !voice ? <option value="">{t("服务默认音色", "Provider default")}</option> : null}
                {voice && !voiceOptions.includes(voice) ? <option value={voice}>{voice}</option> : null}
                {voiceOptions.map(id => <option key={id} value={id}>{id}</option>)}
              </AppSelect>
            </label>
          </div>
        </div>
    <form className="live-connection" aria-label={t("服务端连接", "Server connection")} onSubmit={async event => {
      event.preventDefault();
      if (lock.current || saveDisabled) return;
      lock.current = true;
      const endpoint = (endpointDraft ?? state.endpoint ?? "").trim();
      const epoch = ++generation.current; setPending("save"); setError("");
      try {
        if (!preview) {
          const settings: ["live.endpoint" | "live.voice" | "live.apiKey" | "live.provider", string][] = [];
          if (endpoint !== (state.endpoint ?? "")) settings.push(["live.endpoint", endpoint]);
          if (voiceDraft !== undefined && voice !== state.voice) settings.push(["live.voice", voice]);
          if (state.provider !== undefined && state.provider !== provider) settings.push(["live.provider", provider]);
          if (keyDraft) settings.push(["live.apiKey", keyDraft]);
          for (const [key, value] of settings) {
            if (epoch !== generation.current) return;
            const handle = await client.command("preferences.features.set", { sessionId: sessionId!, key, value, scope: "global" });
            await waitReceipt(client, handle.requestId);
          }
          if (epoch !== generation.current) return;
          if (idleDraft !== undefined && Number(idleDraft) !== state.idleStopMinutes) {
            const handle = await client.command("settings.value.set", { sessionId: sessionId!, id: "live.idleStopMinutes", value: Number(idleDraft), scope: "global" });
            await waitReceipt(client, handle.requestId);
            if (epoch !== generation.current) return;
          }
          // Read back the effective settings. A session override can still take precedence.
          const effective = await invoke("live.audio.status", { sessionId: sessionId! });
          if (epoch !== generation.current) return;
          setState(effective);
        } else {
          const selected = state.models?.find(row => row.id === state.model);
          const nextModel = provider === "auto" || selected?.provider !== provider
            ? state.models?.find(row => row.provider === (provider === "auto" ? "codex" : provider)) : selected;
          setState({ ...state, endpoint, voice, provider, ...(nextModel ? { model: nextModel.id, voices: nextModel.voices } : {}), ...(idleDraft !== undefined ? { idleStopMinutes: Number(idleDraft) } : {}), apiKeyConfigured: !!keyDraft || !!state.apiKeyConfigured });
        }
        setIdleDraft(undefined);
        setModelDraft(undefined);
        setEndpointDraft(undefined);
        setProviderDraft(undefined);
        setVoice(undefined);
        setKeyDraft("");
        setSettingsSaved(true);
      } catch (cause) { if (epoch === generation.current) setError({ cause, kind: "save" }); }
      finally { if (epoch === generation.current) { setPending(undefined); lock.current = false; } }
    }}>
      <div className="live-connection-head">
        <Icon name="server" extra="sm" />
        <strong>{t("服务端连接", "Server connection")}</strong>
        <span className={`chip xs ${(endpointDraft ?? state?.endpoint) ? "purple" : "gray"}`}>{(endpointDraft ?? state?.endpoint) ? t("自定义服务端", "Custom endpoint") : providerLabel(provider)}</span>
        {settingsSaved ? <span className="live-connection-saved" role="status"><Icon name="check" extra="xs" />{t("已保存", "Saved")}</span> : null}
      </div>
      <div className="media-parameter-grid">
        {state?.idleStopMinutes !== undefined && <label>{t("空闲自动挂断（分钟）", "Idle timeout (minutes)")}
          <input className="input mono" type="number" min="0" step="any" required disabled={busy || active} value={idleDraft ?? state.idleStopMinutes}
            onChange={event => { setIdleDraft(event.target.value); setSettingsSaved(false); }} />
          <small>{t("没有语音或代理活动时自动结束通话。设为 0 不自动结束；静音仍可能计费。", "Ends calls without speech or agent activity. Set to 0 to keep calls open. Muted calls may still incur charges.")}</small>
        </label>}
        {state?.provider !== undefined ? <label>{t("语音服务", "Voice provider")}
          <AppSelect className="select" value={provider} disabled={active || busy || !!(endpointDraft ?? state?.endpoint)} onChange={event => {
            setProviderDraft(event.target.value as LiveAudioState["provider"]);
            setSettingsSaved(false);
          }}>
            {(["auto", "codex", "stencil"] as const).map(id => <option key={id} value={id}>{providerLabel(id)}</option>)}
          </AppSelect>
          <small>{t("自动模式优先选择 Codex，其次使用 Stencil Cloud。", "Automatic prefers Codex, then Stencil Cloud.")}</small>
        </label> : null}
        <label>{t("自定义服务端", "Live endpoint")}<input className="input mono" value={endpointDraft ?? state?.endpoint ?? ""} disabled={active || busy} placeholder="https://…" onChange={event => { setEndpointDraft(event.target.value); setSettingsSaved(false); }} /><small>{t("填写后优先连接该地址，留空使用所选服务。", "A compatible WebRTC endpoint overrides the selected provider.")}</small></label>
        <label><span className="live-connection-label">API Key{state?.apiKeyConfigured ? <span className="chip green xs">{t("已配置", "Configured")}</span> : null}</span><input className="input mono" type="password" autoComplete="off" value={keyDraft} disabled={active || busy} placeholder={state?.apiKeyConfigured ? "••••••••" : t("密钥、环境变量名或 !command", "Key, environment variable or !command")} onChange={event => { setKeyDraft(event.target.value); setSettingsSaved(false); }} /><small>{t("留空保留已保存的密钥", "Leave empty to keep the saved key")}</small></label>
      </div>
      {(endpointDraft ?? state?.endpoint) || (provider === "stencil" && !model?.hostOnly) ? <label>{t("服务端音色 ID", "Endpoint voice ID")}<input className="input mono" value={voiceDraft ?? voice} disabled={active || busy} onChange={event => changeVoice(event.target.value)} /></label> : null}
      <div className="live-connection-foot"><button className="btn small" disabled={saveDisabled}><Icon name="save" extra="sm" />{t("保存连接与音色", "Save connection and voice")}</button></div>
    </form>
      </aside>
    </div>
  </section>;
}

const LEVEL_BARS = Array.from({ length: 24 }, (_, index) => index);

function LiveMeters({ levels, state, local }: { levels: AudioLevels; state: LiveAudioState; local: boolean }) {
  const zh = useI18n().resolvedLanguage === "zh";
  const sample = useSyncExternalStore(levels.subscribe, levels.read, levels.read);
  const meter = (label: string, value: number, tone: "in" | "out") => <div className="la-level" data-tone={tone}>
    <span className="la-level-head"><span>{label}</span><span className="la-level-value">{Math.round(value * 100)}</span></span>
    <span className="la-bars" aria-hidden="true">{LEVEL_BARS.map(bar => <i key={bar} data-on={bar < Math.ceil(value * LEVEL_BARS.length) || undefined} style={{ "--i": bar } as CSSProperties} />)}</span>
    <meter className="sr-only" aria-label={label} min={0} max={1} value={value} />
  </div>;
  return <div className="live-audio-levels">
    {meter(zh ? "麦克风电平" : "Microphone level", state.muted ? 0 : local ? sample.input : state.inputLevel, "in")}
    {meter(zh ? "播放电平" : "Output level", local ? sample.output : state.outputLevel, "out")}
  </div>;
}
