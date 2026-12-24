import { createContext, useContext, useEffect, useRef, useState, useSyncExternalStore, type CSSProperties } from "react";
import { Handle, Position } from "@xyflow/react";
import {
  canvasRunActive as activeRun,
  canvasRunFromJob as runState,
  canvasRunResumable as resumable,
  mediaInputArtifacts,
  type CanvasGenKind,
  type CanvasNode,
  type CanvasPort,
  type MediaModelChoice,
  type MediaRequest,
} from "@omp-studio/studio-protocol";
import { AppSelect } from "../../AppSelect";
import { useI18n } from "../../i18n";
import { Icon } from "../../icons";
import { LuxOrbit } from "../../lux/LuxOrbit";
import { usePreviewMode } from "../../preview/PreviewContext";
import { canvasPreviewUrl } from "../../preview/canvasPreview";
import { artifactUrl } from "../../media/artifactUrl";
import { CanvasDialog } from "../CanvasDialog";
import { useWireSource } from "../CanvasEdge";
import { ACCEPTS, KIND } from "../kinds";
import { inputs } from "../ports";
import { buildMediaRequest } from "../requests";
import { reconcileJob } from "../jobs";
import type { CanvasMedia } from "../useCanvasSession";
import { ActionsContext, BufferContext, DraftText } from "./NodeFields";

type Generation = {
  media: CanvasMedia | undefined;
  models: MediaModelChoice[];
  reason: string;
  problem(e: unknown): void;
  refresh(): void;
};
export const GenerationContext = createContext<Generation | null>(null);
const mediaKind = {
  "gen.image": "image",
  "gen.video": "video",
  "gen.speech": "speech",
  "gen.transcribe": "transcription",
} as const;
const fieldNames = {
  image: ["aspectRatio", "imageSize", "count"],
  video: ["duration", "resolution", "aspectRatio", "generateAudio", "seed"],
  speech: ["voice", "format", "speed", "instructions"],
  transcription: ["language", "timestamps"],
};
/** How many inputs a port takes, where the limit is worth showing. */
const PORT_LIMIT: Partial<Record<CanvasPort, number>> = {
  inputs: 8,
  references: 8,
  firstFrame: 1,
  lastFrame: 1,
  audio: 1,
};

function formatClockDuration(ms: number): string {
  const seconds = Math.max(0, Math.round(ms / 1000));
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}:${String(seconds % 60).padStart(2, "0")}`;
  const hours = Math.floor(minutes / 60);
  return `${hours}:${String(minutes % 60).padStart(2, "0")}:${String(seconds % 60).padStart(2, "0")}`;
}

function formatRunDuration(startedAt: number, finishedAt: number | undefined): string {
  if (finishedAt === undefined || !Number.isFinite(startedAt) || !Number.isFinite(finishedAt) || finishedAt < startedAt)
    return "";
  const ms = finishedAt - startedAt;
  return ms < 1000 ? "<1s" : formatClockDuration(ms);
}

function formatRunTime(at: number | undefined, language: string): { short: string; full: string } | undefined {
  if (at === undefined || !Number.isFinite(at)) return undefined;
  const date = new Date(at);
  if (Number.isNaN(date.getTime())) return undefined;
  const now = new Date();
  const locale = language === "zh" ? "zh-CN" : "en-US";
  const sameYear = date.getFullYear() === now.getFullYear();
  const sameDay = sameYear && date.getMonth() === now.getMonth() && date.getDate() === now.getDate();
  const short = new Intl.DateTimeFormat(
    locale,
    sameDay
      ? { hour: "2-digit", minute: "2-digit", hour12: false }
      : sameYear
        ? { month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hour12: false }
        : { year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hour12: false },
  ).format(date);
  const full = new Intl.DateTimeFormat(locale, {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  }).format(date);
  return { short, full };
}

function useElapsed(since: number | undefined, live: boolean) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!live) return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [live]);
  if (!live || since === undefined) return "";
  return formatClockDuration(now - since);
}

export function GenNodeFrame({ item }: { item: CanvasNode }) {
  const { t, resolvedLanguage } = useI18n(),
    { preview } = usePreviewMode();
  const buffer = useContext(BufferContext)!,
    gen = useContext(GenerationContext)!,
    actions = useContext(ActionsContext);
  const detailsRef = useRef<HTMLDetailsElement>(null);
  const doc = useSyncExternalStore(buffer.subscribe, buffer.get);
  const saveStatus = useSyncExternalStore(buffer.subscribeStatus, buffer.getStatus);
  const wire = useWireSource();
  const kind = item.kind as CanvasGenKind,
    type = mediaKind[kind],
    models = gen.models.filter((m) => m.kind === type),
    choice = models.find((m) => m.selector === item.model);
  const params = item.params ?? {},
    textKey = kind === "gen.speech" ? "text" : "prompt";
  const built = buildMediaRequest(item, doc),
    pending = activeRun(item.run?.state),
    canResume = resumable(item.run);
  const [review, setReview] = useState<MediaRequest>(),
    [busy, setBusy] = useState(false);
  const elapsed = useElapsed(item.run?.startedAt, pending);
  const reason = gen.reason || (saveStatus === "failed" ? t("canvas.saveBeforeRun") : "") || ("error" in built ? t(built.error) : "");
  const setParam = (k: string, v: unknown, group?: object) => {
    const p = { ...buffer.get().nodes.find((n) => n.id === item.id)?.params };
    if (v === "" || v === undefined) delete p[k];
    else p[k] = v;
    buffer.patch(item.id, { params: p }, true, group);
  };
  async function action(which: "start" | "resume" | "cancel" | "close") {
    const media = gen.media;
    if (!media) return;
    const release = buffer.tryHold(item.id);
    if (!release) return;
    setBusy(true);
    try {
      if (which === "start" && review) {
        await buffer.flush();
        const run = await media.start(review, resolvedLanguage === "zh", { nodeId: item.id, baseRevision: buffer.get().revision });
        buffer.patch(item.id, { run }, false);
      } else if (item.run) {
        if (which === "close") {
          const detail = await media.read(item.run.jobId);
          await reconcileJob(buffer, media, item.id, detail.job, () => true);
          const current = buffer.get().nodes.find(node => node.id === item.id)?.run;
          buffer.patch(item.id, { run: { ...current!, state: "cancelled", finishedAt: current?.finishedAt ?? Date.now(), canResume: false } }, false);
          await buffer.flush();
          await media.close(item.run.jobId);
        }
        if (which === "resume")
          buffer.patch(item.id, { run: runState(await media.resume(item.run.jobId), item.run.collected) }, false);
        if (which === "cancel") await media.cancel(item.run.jobId);
      }
      await buffer.flush();
    } catch (e) {
      gen.problem(e);
      if ((e as { code?: string })?.code === "STATE_VERSION_CONFLICT")
        await buffer.reload().catch(gen.problem);
    } finally {
      // The provider may already have accepted the job even when persisting its handle failed.
      gen.refresh();
      release();
      setBusy(false);
      setReview(undefined);
    }
  }
  const actionRef = useRef(action);
  actionRef.current = action;
  const builtRef = useRef(built);
  builtRef.current = built;
  const canRun = !busy && !reason && !pending && !canResume && "request" in built;

  useEffect(() => {
    if (!actions?.registerGen) return;
    actions.registerGen(item.id, {
      run: () => {
        if ("request" in builtRef.current) setReview(builtRef.current.request);
      },
      cancel: () => void actionRef.current("cancel"),
      resume: () => void actionRef.current("resume"),
      closeJob: () => void actionRef.current("close"),
      toggleParams: () => {
        const el = detailsRef.current;
        if (el) el.open = !el.open;
      },
      canRun,
      get paramsOpen() {
        return !!detailsRef.current?.open;
      },
    });
    return () => actions.registerGen?.(item.id, null);
  }, [actions, item.id, canRun]);

  const fields = fieldNames[type].filter((k) =>
    (
      choice?.parameters ??
      (type === "image"
        ? ["aspectRatio", "imageSize"]
        : type === "speech"
          ? ["voice", "format"]
          : type === "transcription"
            ? ["language"]
            : [])
    ).includes(k),
  );
  const setCount = fields.filter((k) => params[k] !== undefined && params[k] !== "").length;
  const state = item.run?.state;
  const runAt = !pending && item.run ? (item.run.finishedAt ?? item.run.startedAt) : undefined;
  const runTime = formatRunTime(runAt, resolvedLanguage);
  const runDuration = !pending && item.run ? formatRunDuration(item.run.startedAt, item.run.finishedAt) : "";
  const runCost = item.run?.cost !== undefined ? `$${item.run.cost}` : "";
  const tone =
    state === "completed"
      ? "ok"
      : state === "failed" || state === "lost"
        ? "bad"
        : pending
          ? "live"
          : canResume || state === "paused" || state === "interrupted"
            ? "hold"
            : "idle";
  return (
    <div className="cnv-gen" data-tone={tone}>
      <LuxOrbit state={pending ? "running" : "idle"} />
      <header className="cnv-gen-head">
        <span className="cnv-tile cnv-tile-md" aria-hidden="true">
          <Icon name={KIND[kind].icon} extra="sm" />
        </span>
        <span className="cnv-gen-title">
          <b>{item.title ?? t(`canvas.${KIND[kind].label}`)}</b>
          <small>{choice?.name ?? item.model ?? t(type === "video" ? "canvas.chooseModel" : "canvas.defaultModel")}</small>
        </span>
        {state && (
          <span className="cnv-state" data-tone={tone} role="status">
            <i aria-hidden="true" />
            {state === "lost" ? t("canvas.lostShort") : t(`canvas.${state}`)}
            {pending && elapsed && <em>{elapsed}</em>}
          </span>
        )}
      </header>
      <div className="cnv-ports">
        {inputs[kind].map((port) => {
          const linked = doc.edges.filter((e) => e.target === item.id && e.targetPort === port).length;
          const limit = PORT_LIMIT[port];
          const eligible =
            wire && wire.handle === "source" && wire.node !== item.id
              ? ACCEPTS[port].includes(wire.kind)
                ? "yes"
                : "no"
              : undefined;
          const hue = KIND[ACCEPTS[port][0] ?? "text"].hue;
          return (
            <div
              key={port}
              className="cnv-port"
              data-eligible={eligible}
              data-linked={linked > 0 || undefined}
              style={{ "--p": hue } as CSSProperties}
            >
              <Handle type="target" position={Position.Left} id={port} />
              <span>{t(`canvas.${port}`)}</span>
              {limit && limit > 1 ? (
                <em>
                  {linked}/{limit}
                </em>
              ) : linked > 0 ? (
                <Icon name="check" extra="sm" />
              ) : null}
            </div>
          );
        })}
      </div>
      <div className="cnv-gen-body nodrag nowheel">
        <label className="cnv-field">
          <span>{t("canvas.model")}</span>
          <AppSelect
            value={item.model ?? ""}
            onChange={(e) => {
              const { prompt, text } = params;
              buffer.patch(item.id, {
                model: e.target.value,
                params: { ...(prompt ? { prompt } : {}), ...(text ? { text } : {}) },
              });
            }}
          >
            <option value="">{t(type === "video" ? "canvas.chooseModel" : "canvas.defaultModel")}</option>
            {models.map((m) => (
              <option key={m.selector} value={m.selector}>
                {m.name} · {m.selector}
              </option>
            ))}
          </AppSelect>
        </label>
        {type !== "transcription" && (
          <DraftText
            className="cnv-prompt"
            label={t(`canvas.${textKey}`)}
            placeholder={t(kind === "gen.speech" ? "canvas.speechPlaceholder" : "canvas.promptPlaceholder")}
            value={String(params[textKey] ?? "")}
            commit={(v, group) => setParam(textKey, v, group)}
          />
        )}
        {fields.length > 0 && (
          <details ref={detailsRef} className="cnv-params">
            <summary data-marker="none">
              <Icon name="sliders" extra="sm" />
              {t("canvas.parameters")}
              {setCount > 0 && <em>{setCount}</em>}
              <Icon name="chevron-d" extra="sm" />
            </summary>
            <div className="cnv-fields">
              {fields.map((k) => {
                const options =
                  k === "format"
                    ? (choice?.formats ?? ["mp3"]).map((v) => [v, v])
                    : k === "voice" && choice?.voices?.length
                      ? choice.voices.map((v) => [v.id, v.label])
                      : k === "timestamps"
                        ? ["none", "segment", "word"].map((v) => [v, t(`canvas.${v}`)])
                        : undefined;
                const numeric = ["speed", "seed", "duration", "count"].includes(k);
                return (
                  <label key={k} className={k === "generateAudio" ? "cnv-field cnv-field-inline" : "cnv-field"}>
                    <span>{t(`canvas.${k}`)}</span>
                    {options ? (
                      <AppSelect
                        value={String(params[k] ?? (k === "format" ? "mp3" : k === "timestamps" ? "none" : ""))}
                        onChange={(e) => setParam(k, e.target.value)}
                      >
                        {k === "voice" && <option value="">—</option>}
                        {options.map(([id, label]) => (
                          <option key={id} value={id}>
                            {label}
                          </option>
                        ))}
                      </AppSelect>
                    ) : k === "generateAudio" ? (
                      <input
                        type="checkbox"
                        className="cnv-switch"
                        checked={!!params[k]}
                        onChange={(e) => setParam(k, e.target.checked)}
                      />
                    ) : (
                      <input
                        key={`${k}:${String(params[k] ?? "")}`}
                        type={numeric ? "number" : "text"}
                        step={k === "count" ? 1 : "any"}
                        {...(k === "count" ? { min: 1, max: 4 } : {})}
                        defaultValue={String(params[k] ?? "")}
                        onBlur={(e) => {
                          const v = e.target.value;
                          if (String(params[k] ?? "") !== v) setParam(k, numeric && v ? Number(v) : v);
                        }}
                      />
                    )}
                  </label>
                );
              })}
            </div>
          </details>
        )}
        {item.run?.error && (
          <p className="cnv-gen-error" role="alert">
            <Icon name="alert" extra="sm" />
            {item.run.error}
          </p>
        )}
        {state === "lost" && <p className="cnv-gen-note">{t("canvas.lost")}</p>}
        <footer className="cnv-gen-foot">
          {canResume ? (
            <>
              <button type="button" className="cnv-ghost" disabled={!gen.media || busy} onClick={() => void action("close")}>
                {t("canvas.closeJob")}
              </button>
              <button type="button" className="cnv-run" disabled={!gen.media || busy} onClick={() => void action("resume")}>
                <Icon name="refresh" extra="sm" />
                {t("canvas.resume")}
              </button>
            </>
          ) : pending ? (
            <>
              <button type="button" className="cnv-ghost" disabled={!gen.media || busy || state === "submitting"} onClick={() => void action("cancel")}>
                <Icon name="stop" extra="sm" />
                {t("canvas.stop")}
              </button>
              <button type="button" className="cnv-run is-live" disabled>
                <span className="cnv-spinner" aria-hidden="true" />
                {t(state === "submitting" ? "canvas.submitting" : "canvas.generating")}
              </button>
            </>
          ) : (
            <button
              type="button"
              className="cnv-run"
              disabled={busy || !!reason}
              data-tip={reason || undefined}
              onClick={() => {
                if ("request" in built) setReview(built.request);
              }}
            >
              <Icon name="sparkles" extra="sm" />
              {t(state === "completed" ? "canvas.runAgain" : "canvas.run")}
            </button>
          )}
        </footer>
        {reason && !pending && !canResume && <small className="cnv-gen-reason">{reason}</small>}
        {saveStatus === "failed" && <button type="button" className="cnv-ghost" disabled={busy}
          onClick={() => void buffer.flush().catch(gen.problem)}>{t("canvas.retrySave")}</button>}
        {(runTime || runDuration || runCost) && (
          <div className="cnv-gen-meta">
            {runTime && runAt !== undefined && (
              <time dateTime={new Date(runAt).toISOString()} data-tip={t("canvas.generatedAt", { time: runTime.full })}>
                <Icon name="clock" extra="sm" />
                {runTime.short}
              </time>
            )}
            {runDuration && (
              <span data-tip={t("canvas.runDurationTip", { duration: runDuration })}>
                {t("canvas.runDuration", { duration: runDuration })}
              </span>
            )}
            {runCost && <span data-tip={t("canvas.runCostTip", { cost: runCost })}>{runCost}</span>}
          </div>
        )}
      </div>
      <span className="cnv-gen-out" aria-hidden="true" />
      {review && (
        <CanvasDialog
          title={t("canvas.review")}
          icon={KIND[kind].icon}
          close={() => {
            if (!busy) setReview(undefined);
          }}
        >
          <dl className="cnv-review">
            <dt>{t("canvas.model")}</dt>
            <dd>
              <strong>{choice?.name ?? item.model ?? t("canvas.defaultModel")}</strong>
            </dd>
            {(("prompt" in review && review.prompt) || ("text" in review && review.text)) && (
              <>
                <dt>{t(`canvas.${textKey}`)}</dt>
                <dd className="cnv-review-prompt">
                  {"text" in review ? review.text : "prompt" in review ? review.prompt : ""}
                </dd>
              </>
            )}
            <dt>{t("canvas.inputsLabel")}</dt>
            <dd className="cnv-review-inputs">
              {mediaInputArtifacts(review).map((id) => {
                const n = doc.nodes.find((node) => node.artifactId === id);
                return (
                  <span key={id} style={{ "--k": KIND[n?.kind ?? "image"].hue } as CSSProperties}>
                    {n?.kind === "image" ? (
                      <img alt="" src={preview ? canvasPreviewUrl("image", id) : artifactUrl(id)} />
                    ) : (
                      <Icon name={KIND[n?.kind ?? "image"].icon} extra="sm" />
                    )}
                    <small>{n?.name ?? id}</small>
                  </span>
                );
              })}
              {!mediaInputArtifacts(review).length && <small>{t("canvas.noInputs")}</small>}
            </dd>
          </dl>
          <p className="cnv-review-cost">
            <Icon name="info" extra="sm" />
            <span>
              {t("canvas.costHint")}
              {type === "video" && ` ${t("canvas.videoCost")}`}
            </span>
          </p>
          <footer>
            <button type="button" className="cnv-ghost" disabled={busy} onClick={() => setReview(undefined)}>
              {t("canvas.cancel")}
            </button>
            <button type="button" disabled={busy} className="cnv-run" onClick={() => void action("start")}>
              <Icon name="sparkles" extra="sm" />
              {t("canvas.run")}
            </button>
          </footer>
        </CanvasDialog>
      )}
    </div>
  );
}
