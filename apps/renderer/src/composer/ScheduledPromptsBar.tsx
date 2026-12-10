import { useSessionLifetime, useOwnerState, useOwnerRef } from "../conversationWorkspace/SessionSurface";
import { useEffect, useImperativeHandle, useRef, type ComponentProps, type CSSProperties, type Ref } from "react";
import type { CommandInput } from "@omp-studio/client-contract";
import type { ScheduledPromptsOperation, ScheduledPromptsReadModel, ScheduledPromptsResultMap, ScheduledPromptWhen } from "@omp-studio/studio-protocol";
import { AppSelect } from "../AppSelect";
import { hostErrorMessage, waitReceipt } from "../hostError";
import { Icon } from "../icons";
import { useI18n } from "../i18n";
import { usePreviewMode } from "../preview/PreviewContext";
import { scheduledPromptsPreview } from "../preview/runtimeQueuePreview";
import type { RuntimeQueueBar } from "./RuntimeQueueBar";
import "./scheduledPrompts.css";

type ScheduleMutationKind = Exclude<ScheduledPromptsOperation["kind"], "session.schedule.list">;
export type ScheduledPromptAction = {
  [K in ScheduleMutationKind]: Omit<Extract<ScheduledPromptsOperation, { kind: K }>, "sessionId">;
}[ScheduleMutationKind];
export interface ScheduledPromptsHandle {
  run(action: ScheduledPromptAction): Promise<boolean>;
}
export type ScheduledPromptsBarProps = ComponentProps<typeof RuntimeQueueBar> & {
  ref?: Ref<ScheduledPromptsHandle>;
  openRequest?: { view: "add" | "list" } | undefined;
};

function countdown(dueAt: number, now: number, t: ReturnType<typeof useI18n>["t"]): string {
  const seconds = Math.max(0, Math.ceil((dueAt - now) / 1000));
  if (!seconds) return t("schedule.due");
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  const clock = `${hours ? `${hours}:` : ""}${hours ? String(minutes).padStart(2, "0") : minutes}:${String(seconds % 60).padStart(2, "0")}`;
  return t("schedule.countdown", { clock });
}

/** Preview only: real schedules are parsed and resolved by Runtime. */
function previewDeadline(kind: "duration" | "clock" | "reset", value: string): number {
  const now = Date.now();
  if (kind === "reset") return now + 45 * 60_000 + 30_000;
  if (kind === "clock") {
    const [hours, minutes] = value.split(":").map(Number);
    const date = new Date(now);
    date.setHours(hours!, minutes!, 0, 0);
    if (date.getTime() <= now) date.setDate(date.getDate() + 1);
    return date.getTime();
  }
  const units: Record<string, number> = { s: 1000, m: 60_000, h: 3_600_000, d: 86_400_000 };
  return now + [...value.matchAll(/(\d+(?:\.\d+)?)([smhd])/gu)].reduce((sum, match) => sum + Number(match[1]) * units[match[2]!]!, 0);
}

export function ScheduledPromptsBar({ client, sessionId, capabilities, available, pending, running, showDemo = true, ref, openRequest }: ScheduledPromptsBarProps) {
  const { scope } = useSessionLifetime();
  const { preview, marks } = usePreviewMode();
  const { t, resolvedLanguage } = useI18n();
  const zh = resolvedLanguage === "zh";
  const locale = useRef(zh);
  locale.current = zh;
  const [model, setModel] = useOwnerState<ScheduledPromptsReadModel>(scope, { sessionId: "", prompts: [] });
  const [open, setOpen] = useOwnerState(scope, false);
  const [adding, setAdding] = useOwnerState(scope, false);
  const [kind, setKind] = useOwnerState<"duration" | "clock" | "reset">(scope, "duration");
  const [duration, setDuration] = useOwnerState(scope, "10m");
  const [clock, setClock] = useOwnerState(scope, "09:00");
  const [text, setText] = useOwnerState(scope, "");
  const [now, setNow] = useOwnerState(scope, Date.now);
  const [busy, setBusy] = useOwnerState(scope, false);
  const [error, setError] = useOwnerState<unknown>(scope);
  const epoch = useRef(0);
  const lock = useOwnerRef(scope, false);
  const requested = useOwnerRef<ScheduledPromptsBarProps["openRequest"]>(scope, undefined);
  const promptInput = useRef<HTMLTextAreaElement>(null);
  const can = (id: string) => preview || !!(available && sessionId && capabilities?.capabilities.some(row => row.id === id && row.grade !== "unavailable"));
  const supported = can("session.schedule.list");
  const hasPrompts = model.prompts.length > 0;

  async function invoke<K extends keyof ScheduledPromptsResultMap>(operation: K, input: CommandInput<K>) {
    const handle = await client.command(operation, input);
    return (await waitReceipt<{ result: ScheduledPromptsReadModel }>(client, handle.requestId)).result;
  }
  useEffect(() => {
    epoch.current++;
    lock.current = false;
    setBusy(false);
    setError(undefined);
    setModel(preview && showDemo ? scheduledPromptsPreview(locale.current) : { sessionId: sessionId ?? "", prompts: [] });
    setText("");
    setAdding(false);
    return () => { epoch.current++; };
  }, [client, sessionId, preview, showDemo]);

  const previousZh = useOwnerRef(scope, zh);
  useEffect(() => {
    const oldZh = previousZh.current;
    previousZh.current = zh;
    if (!preview || oldZh === zh) return;
    const before = scheduledPromptsPreview(oldZh).prompts;
    const after = scheduledPromptsPreview(zh).prompts;
    setModel(current => ({ ...current, prompts: current.prompts.map(row => {
      const index = before.findIndex(item => item.id === row.id && item.text === row.text);
      return index < 0 ? row : { ...row, text: after[index]!.text };
    }) }));
  }, [scope, preview, zh]);

  useEffect(() => {
    if (preview || !supported) return;
    let active = true, reading = false;
    const refresh = async () => {
      if (reading || lock.current || document.hidden) return;
      reading = true;
      const current = epoch.current;
      try {
        const next = await invoke("session.schedule.list", { sessionId: sessionId! });
        if (active && current === epoch.current) { setModel(next); setError(undefined); }
      } catch (cause) { if (active && current === epoch.current) setError(cause); }
      finally { reading = false; }
    };
    void refresh();
    const timer = open || hasPrompts || pending > 0 || running ? setInterval(() => void refresh(), 2000) : undefined;
    const visible = () => { if (!document.hidden) void refresh(); };
    document.addEventListener("visibilitychange", visible);
    return () => { active = false; clearInterval(timer); document.removeEventListener("visibilitychange", visible); };
  }, [client, sessionId, preview, supported, open, hasPrompts, pending, running]);
  useEffect(() => {
    if (!hasPrompts) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [scope, hasPrompts]);

  useEffect(() => {
    if (!(supported || preview) || !openRequest || requested.current === openRequest) return;
    requested.current = openRequest;
    if (openRequest.view === "add" && can("session.schedule.add")) setAdding(true);
    else setOpen(true);
  }, [scope, openRequest, supported, preview]);
  useEffect(() => { if (adding) promptInput.current?.focus(); }, [scope, adding]);

  async function act(action: ScheduledPromptAction): Promise<boolean> {
    if (lock.current || !can(action.kind)) return false;
    lock.current = true;
    setBusy(true); setError(undefined);
    const current = ++epoch.current;
    try {
      let next: ScheduledPromptsReadModel;
      if (preview) {
        let prompts = model.prompts;
        if (action.kind === "session.schedule.cancelAll") prompts = [];
        else if (action.kind === "session.schedule.cancel") prompts = prompts.filter(row => row.id !== action.id);
        else {
          const value = typeof action.when === "string" ? action.when : action.when.kind === "reset" ? "reset" : action.when.value;
          const timeKind = value === "reset" ? "reset" : value.includes(":") ? "clock" : "duration";
          const dueAt = previewDeadline(timeKind, value);
          if (!Number.isFinite(dueAt) || dueAt <= Date.now() || !action.text.trim()) {
            throw new Error(t("schedule.missingDetails"));
          }
          prompts = [...prompts, { id: Math.max(0, ...prompts.map(row => row.id)) + 1, text: action.text, createdAt: Date.now(), dueAt }]
            .sort((a, b) => a.dueAt - b.dueAt);
        }
        next = { ...model, prompts };
      } else if (action.kind === "session.schedule.add") next = await invoke(action.kind, { sessionId: sessionId!, when: action.when, text: action.text });
      else if (action.kind === "session.schedule.cancel") next = await invoke(action.kind, { sessionId: sessionId!, id: action.id });
      else next = await invoke(action.kind, { sessionId: sessionId! });
      if (current === epoch.current) {
        setModel(next); setNow(Date.now());
        setOpen(true);
        if (action.kind === "session.schedule.add") { setText(""); setAdding(false); }
      }
      return current === epoch.current;
    } catch (cause) { if (current === epoch.current) setError(cause); return false; }
    finally { if (current === epoch.current) { lock.current = false; setBusy(false); } }
  }
  useImperativeHandle(ref, () => ({ run: act }));

  // Runtime keeps its own order; the bar always reads soonest first.
  const rows = [...model.prompts].sort((a, b) => a.dueAt - b.dueAt);
  const next = rows[0];
  const timeLabel = kind === "clock" ? t("schedule.localTime") : t("schedule.duration");
  return <section className="scheduled-prompts" aria-label={t("schedule.title")} data-active={open || adding}>
    <div className="scheduled-head">
      <button type="button" className="scheduled-toggle" aria-expanded={open} onClick={() => setOpen(!open)}>
        <Icon name="chevron-r" extra="sm" />
        <span className="scheduled-glyph" aria-hidden="true"><Icon name="clock" extra="sm" /></span>
        <b>{t("schedule.title")}</b><span className="scheduled-count" data-some={model.prompts.length > 0}>{model.prompts.length}</span>
        {preview && marks ? <span className="chip gray xs">{t("schedule.demo")}</span> : null}
      </button>
      {/* Collapsed, the head still says what goes out next and when. */}
      {!open && next ? <span className="scheduled-next">
        <span className="scheduled-next-label">{t("schedule.next")}</span>
        <span className="scheduled-next-text">{next.text}</span>
        <time dateTime={new Date(next.dueAt).toISOString()}>{countdown(next.dueAt, now, t)}</time>
      </span> : null}
      <button type="button" className="btn small ghost scheduled-add" aria-expanded={adding} disabled={!can("session.schedule.add")} onClick={() => setAdding(!adding)}><Icon name="plus" extra="sm" />{t("schedule.openForm")}</button>
    </div>
    {!supported ? <p className="scheduled-note">{t("schedule.unavailable")}</p> : null}
    {error !== undefined ? <p className="scheduled-error" role="alert">{hostErrorMessage(error, t("schedule.failed"))}</p> : null}
    {open || adding ? <p className="scheduled-note"><Icon name="info" extra="sm" /><span>{t("schedule.description")}</span></p> : null}
    {adding ? <form className="scheduled-form" aria-label={t("schedule.formTitle")} onSubmit={event => {
      event.preventDefault();
      const when: ScheduledPromptWhen = kind === "reset" ? { kind } : { kind, value: kind === "clock" ? clock : duration };
      void act({ kind: "session.schedule.add", when, text });
    }}>
      <div className="scheduled-when">
        <label className="scheduled-field"><span>{t("schedule.when")}</span><AppSelect className="select" aria-label={t("schedule.when")} value={kind} onChange={event => setKind(event.target.value as typeof kind)}>
          <option value="duration">{t("schedule.delay")}</option><option value="clock">{t("schedule.clock")}</option><option value="reset">{t("schedule.reset")}</option>
        </AppSelect></label>
        {kind === "reset" ? <p className="scheduled-reset-note"><Icon name="info" extra="sm" /><span>{t("schedule.resetDelay")}</span></p>
          : <label className="scheduled-field"><span>{timeLabel}</span><input className="input" aria-label={timeLabel} type={kind === "clock" ? "time" : "text"} value={kind === "clock" ? clock : duration} placeholder="10m / 1h30m" onChange={event => kind === "clock" ? setClock(event.target.value) : setDuration(event.target.value)} /></label>}
        {kind === "duration" ? <div className="scheduled-presets" role="group" aria-label={t("schedule.presets")}>
          {DURATION_PRESETS.map(value => <button type="button" key={value} aria-pressed={duration === value} onClick={() => setDuration(value)}>{value}</button>)}
        </div> : null}
      </div>
      <label className="scheduled-field"><span>{t("schedule.prompt")}</span><textarea ref={promptInput} className="input" aria-label={t("schedule.prompt")} value={text} onChange={event => setText(event.target.value)} /></label>
      <div className="scheduled-actions">
        <button type="button" className="btn small ghost" onClick={() => setAdding(false)}>{t("schedule.hide")}</button>
        <button className="btn small primary" disabled={busy || !text.trim() || (kind !== "reset" && !(kind === "clock" ? clock : duration).trim())}><Icon name="plus" extra="sm" />{t("schedule.add")}</button>
      </div>
    </form> : null}
    {open ? <div className="scheduled-list">
      {rows.length ? <ol className="scheduled-rows">{rows.map(row => {
        // How much of the wait has passed since the prompt was scheduled; drawn inside its countdown pill.
        const progress = Math.min(1, Math.max(0, (now - row.createdAt) / Math.max(1, row.dueAt - row.createdAt)));
        return <li className="scheduled-row" key={row.id} data-next={row === next} data-due={row.dueAt <= now}>
          <span className="scheduled-dot" aria-hidden="true" />
          <span className="scheduled-text">{row.text}</span>
          <time className="scheduled-eta" style={{ "--progress": progress } as CSSProperties} dateTime={new Date(row.dueAt).toISOString()} data-tip={new Date(row.dueAt).toLocaleString(resolvedLanguage)}>{countdown(row.dueAt, now, t)}</time>
          <button type="button" className="icon-btn small scheduled-cancel" disabled={busy || !can("session.schedule.cancel")} aria-label={t("schedule.cancelOne", { id: row.id })} onClick={() => void act({ kind: "session.schedule.cancel", id: row.id })}><Icon name="x" extra="sm" /></button>
        </li>;
      })}</ol> : <p className="scheduled-empty"><Icon name="clock" extra="sm" />{t("schedule.empty")}</p>}
      {rows.length ? <div className="scheduled-foot"><button type="button" className="btn small ghost scheduled-cancel-all" disabled={busy || !can("session.schedule.cancelAll")} onClick={() => void act({ kind: "session.schedule.cancelAll" })}>{t("schedule.cancelAll")}</button></div> : null}
    </div> : null}
  </section>;
}

/** Shortcuts for the duration field; Runtime still parses whatever is typed. */
const DURATION_PRESETS = ["5m", "10m", "30m", "1h"] as const;
