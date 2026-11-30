import { createContext, useContext, useState, useSyncExternalStore } from "react";
import { Handle, Position } from "@xyflow/react";
import {
  mediaInputArtifacts,
  type CanvasGenKind,
  type CanvasNode,
  type MediaModelChoice,
  type MediaRequest,
} from "@omp-studio/studio-protocol";
import { AppSelect } from "../../AppSelect";
import { useI18n } from "../../i18n";
import { Icon } from "../../icons";
import { usePreviewMode } from "../../preview/PreviewContext";
import { previewMediaUrl } from "../../preview/mediaFixtureUrls";
import { artifactUrl } from "../../media/artifactUrl";
import { CanvasDialog } from "../CanvasDialog";
import { inputs } from "../ports";
import { buildMediaRequest } from "../requests";
import { activeRun, resumable, runState } from "../useCanvasJobs";
import type { CanvasMedia } from "../useCanvasSession";
import { BufferContext, DraftText } from "./NodeFields";

type Generation = {
  media: CanvasMedia | undefined;
  models: MediaModelChoice[];
  reason: string;
  submitting: Set<string>;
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
export function GenNodeFrame({ item }: { item: CanvasNode }) {
  const { t } = useI18n(),
    { preview } = usePreviewMode();
  const buffer = useContext(BufferContext)!,
    gen = useContext(GenerationContext)!;
  const doc = useSyncExternalStore(buffer.subscribe, buffer.get);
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
  const reason = gen.reason || ("error" in built ? t(built.error) : "");
  const setParam = (k: string, v: unknown) => {
    const p = { ...buffer.get().nodes.find((n) => n.id === item.id)?.params };
    if (v === "" || v === undefined) delete p[k];
    else p[k] = v;
    buffer.patch(item.id, { params: p });
  };
  async function action(which: "start" | "resume" | "cancel" | "close") {
    const media = gen.media;
    if (!media || gen.submitting.has(item.id)) return;
    gen.submitting.add(item.id);
    setBusy(true);
    try {
      if (which === "start" && review) {
        const job = await media.start(review);
        buffer.patch(item.id, { run: { ...runState(job), state: "queued" } }, false);
      } else if (item.run) {
        if (which === "close") {
          await media.read(item.run.jobId);
          buffer.patch(item.id, { run: { ...item.run, state: "cancelled", canResume: false } }, false);
          await buffer.flush();
          await media.close(item.run.jobId);
        }
        if (which === "resume")
          buffer.patch(item.id, { run: runState(await media.resume(item.run.jobId)) }, false);
        if (which === "cancel") await media.cancel(item.run.jobId);
      }
      await buffer.flush();
      gen.refresh();
    } catch (e) {
      gen.problem(e);
    } finally {
      gen.submitting.delete(item.id);
      setBusy(false);
      setReview(undefined);
    }
  }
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
  return (
    <>
      <div className="cv-ports">
        {inputs[kind].map((port) => (
          <div key={port}>
            <Handle type="target" position={Position.Left} id={port} />
            <span>{t(`canvas.${port}`)}</span>
          </div>
        ))}
      </div>
      <div className="cv-gen nodrag nowheel">
        <label>
          {t("canvas.model")}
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
            label={t(`canvas.${textKey}`)}
            value={String(params[textKey] ?? "")}
            commit={(v) => setParam(textKey, v)}
          />
        )}
        {fields.length > 0 && (
          <details>
            <summary>{t("canvas.parameters")}</summary>
            <div className="cv-fields">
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
                  <label key={k}>
                    {t(`canvas.${k}`)}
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
        {item.run && (
          <small role="status">
            {t(`canvas.${item.run.state}`)}
            {item.run.cost !== undefined && ` · $${item.run.cost}`}
            {item.run.error && ` · ${item.run.error}`}
          </small>
        )}
        {canResume ? (
          <div className="cv-run-actions">
            <button disabled={!gen.media || busy} onClick={() => void action("resume")}>
              {t("canvas.resume")}
            </button>
            <button disabled={!gen.media || busy} onClick={() => void action("close")}>
              {t("canvas.closeJob")}
            </button>
          </div>
        ) : (
          <button
            className="cv-primary"
            disabled={busy || pending || !!reason}
            onClick={() => {
              if ("request" in built) setReview(built.request);
            }}
          >
            <Icon name="play" />
            {t(pending ? "canvas.running" : "canvas.run")}
          </button>
        )}
        {pending && (
          <button disabled={!gen.media || busy} onClick={() => void action("cancel")}>
            {t("canvas.stop")}
          </button>
        )}
        {reason && !pending && <small>{reason}</small>}
      </div>
      {review && (
        <CanvasDialog
          title={t("canvas.review")}
          close={() => {
            if (!busy) setReview(undefined);
          }}
        >
          <p>
            {t("canvas.model")} · <strong>{choice?.name ?? item.model ?? t("canvas.defaultModel")}</strong>
          </p>
          {(("prompt" in review && review.prompt) || ("text" in review && review.text)) && (
            <p className="cv-review-prompt">
              {"text" in review ? review.text : "prompt" in review ? review.prompt : ""}
            </p>
          )}
          <div className="cv-review-inputs">
            {mediaInputArtifacts(review).map((id) => {
              const n = doc.nodes.find((node) => node.artifactId === id);
              return (
                <span key={id}>
                  {n?.kind === "image" && (
                    <img alt="" src={preview ? previewMediaUrl("image") : artifactUrl(id)} />
                  )}{" "}
                  {n?.name ?? id}
                </span>
              );
            })}
          </div>
          {!mediaInputArtifacts(review).length && <small>{t("canvas.noInputs")}</small>}
          <p>{t("canvas.costHint")}</p>
          {type === "video" && <p>{t("canvas.videoCost")}</p>}
          <footer>
            <button disabled={busy} onClick={() => setReview(undefined)}>
              {t("canvas.cancel")}
            </button>
            <button disabled={busy} className="cv-primary" onClick={() => void action("start")}>
              {t("canvas.run")}
            </button>
          </footer>
        </CanvasDialog>
      )}
    </>
  );
}
