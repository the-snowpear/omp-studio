import { AppSelect } from "../AppSelect";
import {
  WorkspaceEmpty,
  WorkspaceStatus,
  WorkspaceTabs,
} from "../workspaces/Workspace";
import { useCallback, useEffect, useId, useMemo, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { Icon, type IconName } from "../icons";
import type { CommandInput, StudioClient } from "@omp-studio/client-contract";
import {
  mediaInputArtifacts,
  type ArtifactRecord,
  type MediaDetail,
  type MediaJob,
  type MediaKind,
  type MediaModelChoice,
  type MediaRequest,
  type MediaResultMap,
} from "@omp-studio/studio-protocol";
import { useI18n } from "../i18n";
import { usePreviewMode } from "../preview/PreviewContext";
import { hostErrorMessage, waitReceipt } from "../hostError";
import {
  getPreviewMediaDetail,
  getPreviewMediaDetails,
  PREVIEW_MEDIA_INPUTS,
  PREVIEW_MEDIA_MODELS,
} from "../preview/mediaWorkbenchPreview";
import { AudioCapturePane } from "./AudioCapturePane";
import { previewMediaUrl } from "../preview/mediaFixtureUrls";
import { artifactUrl } from "./artifactUrl";
import "./mediaWorkbench.css";

import { takeMediaIntent } from "../pageIntents";
export { MEDIA_INTENT_KEY, setMediaIntent, takeMediaIntent } from "../pageIntents";
const active = (job: MediaJob) =>
  ["queued", "running", "waiting"].includes(job.state);
export function MediaWorkbench({
  client,
  workspaceId,
  sessionId,
  available,
  onInsert,
  onArtifactsChanged,
  kinds = ["image", "video", "transcription", "speech"],
  initialType,
  visible = true,
  onOpenLibrary,
  onOpenCanvas,
}: {
  kinds?: readonly MediaKind[];
  initialType?: MediaKind;
  visible?: boolean;
  onOpenLibrary?: () => void;
  onOpenCanvas?: ((artifactIds: string[]) => void) | undefined;
  client: StudioClient;
  workspaceId?: string | undefined;
  sessionId?: string | undefined;
  available: boolean;
  onInsert?: ((text: string) => void) | undefined;
  onArtifactsChanged(): void;
}) {
  const { preview, marks } = usePreviewMode();
  const { resolvedLanguage, t: translate } = useI18n();
  const zh = resolvedLanguage === "zh";
  const t = (cn: string, en: string) => (zh ? cn : en);
  const labels: Record<MediaKind, string> = zh
    ? {
        image: "生成图片",
        video: "生成视频",
        transcription: "转写音频",
        speech: "文本转语音",
      }
    : {
        image: "Image generation",
        video: "Video generation",
        transcription: "Transcription",
        speech: "Text to speech",
      };
  const [type, setType] = useState<MediaKind>(
    () => initialType ?? takeMediaIntent(),
  );
  const [models, setModels] = useState<MediaModelChoice[]>([]);
  const [model, setModel] = useState("");
  const [inputCursor, setInputCursor] = useState<string>();
  const demos = useRef(
    new Map(getPreviewMediaDetails(zh).map((value) => [value.job.id, value])),
  );
  const [inputs, setInputs] = useState<ArtifactRecord[]>([]);
  const [jobs, setJobs] = useState<MediaJob[]>([]);
  const [selected, setSelected] = useState<string>();
  const [detail, setDetail] = useState<MediaDetail>();
  const [detailError, setDetailError] = useState(false);
  const [prompt, setPrompt] = useState("");
  const [text, setText] = useState("");
  const [picked, setPicked] = useState<string[]>([]);
  const [audio, setAudio] = useState("");
  const [first, setFirst] = useState("");
  const [last, setLast] = useState("");
  const [aspect, setAspect] = useState("");
  const [size, setSize] = useState("");
  const [count, setCount] = useState(1);
  const [duration, setDuration] = useState("");
  const [resolution, setResolution] = useState("");
  const [withAudio, setWithAudio] = useState("");
  const [seed, setSeed] = useState("");
  const [creativity, setCreativity] = useState("");
  const [upscale, setUpscale] = useState("");
  const [options, setOptions] = useState("{}");
  const [voice, setVoice] = useState("");
  const [format, setFormat] = useState("wav");
  const [speed, setSpeed] = useState("");
  const [sampleRate, setSampleRate] = useState("");
  const [bitRate, setBitRate] = useState("");
  const [instructions, setInstructions] = useState("");
  const [language, setLanguage] = useState("");
  const [timestamps, setTimestamps] = useState("none");
  const [temperature, setTemperature] = useState("");
  const [review, setReview] = useState<MediaRequest>();
  const [closeId, setCloseId] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [fileChannel, setFileChannel] = useState(false);
  const [refresh, setRefresh] = useState(0);
  const [refsOpen, setRefsOpen] = useState(false);
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [kindDir, setKindDir] = useState<"fwd" | "back">();
  const fieldId = useId();
  const epoch = useRef(0);
  const lock = useRef(false);
  const confirm = useRef<HTMLButtonElement>(null);
  const invoke = useCallback(
    async <K extends keyof MediaResultMap>(
      kind: K,
      input: CommandInput<K>,
    ): Promise<MediaResultMap[K]> => {
      const handle = await client.command(kind, input);
      return (
        await waitReceipt<{ result: MediaResultMap[K] }>(
          client,
          handle.requestId,
          180000,
        )
      ).result;
    },
    [client],
  );
  const loadInputs = useCallback(
    async (cursor?: string) => {
      const generation = epoch.current;
      if (preview) {
        setInputs(PREVIEW_MEDIA_INPUTS);
        setInputCursor(undefined);
        return;
      }
      const page = await client.query("artifacts.list", {
        ...(workspaceId ? { workspaceId } : {}),
        limit: 200,
        ...(cursor ? { cursor } : {}),
      });
      if (generation === epoch.current) {
        setInputs(
          (rows) =>
            [
              ...(cursor ? rows : []),
              ...page.artifacts.filter((row) =>
                ["image", "audio", "video"].includes(row.kind),
              ),
            ] as ArtifactRecord[],
        );
        setInputCursor(page.nextCursor);
      }
    },
    [client, workspaceId, preview],
  );
  const zhRef = useRef(zh);
  zhRef.current = zh;
  const typeRef = useRef(type);
  typeRef.current = type;
  useEffect(() => {
    const previewDetails = getPreviewMediaDetails(zh);
    demos.current = new Map(
      previewDetails.map((value) => [value.job.id, value]),
    );
    if (!preview) return;
    setJobs(previewDetails.map((value) => value.job));
    setDetail((current) =>
      current ? demos.current.get(current.job.id) ?? current : undefined,
    );
  }, [preview, zh]);
  useEffect(() => {
    epoch.current++;
    const previewDetails = getPreviewMediaDetails(zhRef.current);
    demos.current = new Map(
      previewDetails.map((value) => [value.job.id, value]),
    );
    setInputs([]);
    setInputCursor(undefined);
    lock.current = false;
    setBusy(false);
    setError("");
    setModels([]);
    const example = previewDetails.find(
      (value) => value.job.type === typeRef.current,
    );
    setJobs(preview ? previewDetails.map((value) => value.job) : []);
    setSelected(preview ? example?.job.id : undefined);
    setDetail(preview ? example : undefined);
    setDetailError(false);
    setFileChannel(preview);
    setReview(undefined);
    setCloseId(undefined);
    setPicked([]);
    setAudio("");
    setFirst("");
    setLast("");
    setModel("");
    const generation = epoch.current;
    void loadInputs().catch((cause) => {
      if (epoch.current === generation)
        setError(hostErrorMessage(cause, "Media inputs unavailable"));
    });
    if (preview) {
      setModels(PREVIEW_MEDIA_MODELS);
      return () => {
        epoch.current++;
      };
    }
    if (!available || !sessionId)
      return () => {
        epoch.current++;
      };
    void (async () => {
      const rows: MediaModelChoice[] = [];
      let cursor: string | undefined;
      const seen = new Set<string>();
      do {
        const value = await invoke("media.models", {
          sessionId,
          ...(cursor ? { cursor } : {}),
        });
        if (generation !== epoch.current) return;
        setFileChannel(value.available);
        rows.push(...value.models);
        cursor = value.nextCursor;
        if (cursor && (seen.has(cursor) || seen.size >= 99))
          throw new Error("Media catalog exceeds its page limit");
        if (cursor) seen.add(cursor);
      } while (cursor);
      setModels(rows);
    })().catch((cause) => {
      if (generation === epoch.current)
        setError(hostErrorMessage(cause, "Media catalog unavailable"));
    });
    return () => {
      epoch.current++;
    };
  }, [available, sessionId, preview, invoke, loadInputs]);
  useEffect(() => {
    if (review) confirm.current?.focus();
  }, [review]);
  useEffect(() => {
    if (preview || !available || !sessionId || !visible) return;
    let alive = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const clearTimer = () => {
      if (timer !== undefined) {
        clearTimeout(timer);
        timer = undefined;
      }
    };
    const poll = async () => {
      clearTimer();
      if (!alive || document.hidden) return;
      let keepPolling = false;
      try {
        const value = await invoke("media.list", { sessionId });
        if (alive) {
          setJobs(value.jobs);
          setFileChannel(value.available);
          keepPolling = value.jobs.some(active);
        }
      } catch (cause) {
        if (alive) setError(hostErrorMessage(cause, "Cannot read media tasks"));
      } finally {
        if (alive && keepPolling && !document.hidden) {
          timer = setTimeout(() => void poll(), 3000);
        }
      }
    };
    const onVisibility = () => {
      if (document.hidden) clearTimer();
      else void poll();
    };
    void poll();
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      alive = false;
      clearTimer();
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [preview, available, sessionId, invoke, refresh, visible]);
  useEffect(() => {
    if (preview || !selected || !sessionId || !available || !visible) return;
    let alive = true;
    let timer: ReturnType<typeof setTimeout>;
    const poll = async () => {
      try {
        const value = await invoke("media.read", { sessionId, id: selected });
        if (!alive) return;
        setDetailError(false);
        setDetail(value);
        if (active(value.job)) timer = setTimeout(() => void poll(), 2000);
        else if (value.outputs.length) onArtifactsChanged();
      } catch (cause) {
        if (alive) {
          setDetailError(true);
          setError(hostErrorMessage(cause, "Cannot read media task"));
        }
      }
    };
    void poll();
    return () => {
      alive = false;
      clearTimeout(timer);
    };
  }, [selected, sessionId, available, preview, invoke, refresh, visible]);
  const run = async (action: (generation: number) => Promise<void>) => {
    if (lock.current) return;
    const generation = epoch.current;
    lock.current = true;
    setBusy(true);
    setError("");
    try {
      await action(generation);
    } catch (cause) {
      if (generation === epoch.current)
        setError(hostErrorMessage(cause, "Media operation failed"));
    } finally {
      if (generation === epoch.current) {
        lock.current = false;
        setBusy(false);
      }
    }
  };
  const matching = models.filter((row) => row.kind === type);
  const choice = matching.find((row) => row.selector === model);
  const parameters = useMemo(
    () =>
      new Set(
        choice?.parameters ??
          (type === "image"
            ? ["prompt", "inputArtifacts", "aspectRatio", "imageSize"]
            : type === "speech"
              ? ["text", "voice", "format"]
              : type === "transcription"
                ? ["audioArtifact", "language"]
                : []),
      ),
    [choice, type],
  );
  const show = (name: string) => parameters.has(name);
  const enabled = preview || (available && !!sessionId && fileChannel);
  const prepare = () => {
    try {
      const optionalNumber = (value: string) =>
        value.trim() ? Number(value) : undefined;
      const validImageAspect = aspect === "21:9" || aspect === "9:21" ? "" : aspect;
      const validSpeechFormat =
        choice?.formats?.length && !choice.formats.includes(format)
          ? choice.formats[0]!
          : format;
      const fields: Record<string, unknown> =
        type === "image"
          ? {
              prompt,
              inputArtifacts: picked,
              aspectRatio: validImageAspect || undefined,
              imageSize: size || undefined,
              count: show("count") ? count : undefined,
            }
          : type === "video"
            ? {
                prompt: prompt.trim() || undefined,
                duration: optionalNumber(duration),
                resolution: resolution || undefined,
                aspectRatio: aspect || undefined,
                size: size || undefined,
                firstFrame: first || undefined,
                lastFrame: last || undefined,
                references: picked.flatMap((artifactId) => {
                  const found = inputs.find((row) => row.artifactId === artifactId);
                  return found ? [{ artifactId, type: found.kind }] : [];
                }),
                generateAudio: withAudio ? withAudio === "yes" : undefined,
                seed: optionalNumber(seed),
                creativity: optionalNumber(creativity),
                upscaleFactor: optionalNumber(upscale),
                providerOptions:
                  options.trim() && options.trim() !== "{}"
                    ? JSON.parse(options)
                    : undefined,
              }
            : type === "speech"
              ? {
                  text,
                  voice: voice || undefined,
                  format: validSpeechFormat,
                  speed: show("speed") ? optionalNumber(speed) : undefined,
                  sampleRate: show("sampleRate")
                    ? optionalNumber(sampleRate)
                    : undefined,
                  bitRate: show("bitRate")
                    ? optionalNumber(bitRate)
                    : undefined,
                  instructions:
                    show("instructions") && instructions.trim()
                      ? instructions
                      : undefined,
                }
              : {
                  audioArtifact: audio,
                  language: language || undefined,
                  prompt: show("prompt") && prompt.trim() ? prompt : undefined,
                  timestamps:
                    show("timestamps") && timestamps !== "none"
                      ? timestamps
                      : undefined,
                  temperature: show("temperature")
                    ? optionalNumber(temperature)
                    : undefined,
                };
      const request: unknown = Object.fromEntries(
        Object.entries({ type, model: model || undefined, ...fields }).filter(
          ([, value]) => value !== undefined,
        ),
      );
      setReview(request as MediaRequest);
    } catch (cause) {
      setError(hostErrorMessage(cause, "Invalid media request"));
    }
  };
  const submit = () =>
    void run(async (generation) => {
      if (!review) return;
      if (preview) {
        const baseDetail = getPreviewMediaDetail(zh);
        const value: MediaDetail = {
          ...baseDetail,
          job: {
            ...baseDetail.job,
            id: crypto.randomUUID(),
            type: review.type,
            model: review.model ?? (marks ? "demo/role" : t("角色链", "Role chain")),
            createdAt: Date.now(),
            updatedAt: Date.now(),
            cost: 0,
          },
          request: review,
          outputs: [],
          ...(review.type === "transcription"
            ? { text: baseDetail.text! }
            : {
                text: marks
                  ? t(
                      "演示任务已完成。真实结果会保存到产物库。",
                      "Demo task completed. Real outputs are saved to the artifact library.",
                    )
                  : "",
              }),
        };
        demos.current.set(value.job.id, value);
        setJobs((rows) => [value.job, ...rows].slice(0, 50));
        setSelected(value.job.id);
        setDetail(value);
        setReview(undefined);
        return;
      }
      const result = await invoke("media.start", {
        sessionId: sessionId!,
        request: review,
      });
      if (generation !== epoch.current) return;
      setSelected(result.job.id);
      setDetail(undefined);
      setReview(undefined);
      setRefresh((value) => value + 1);
    });
  const updateDemo = (value: MediaDetail) => {
    demos.current.set(value.job.id, value);
    setDetail(value);
    setJobs((rows) =>
      rows.map((row) => (row.id === value.job.id ? value.job : row)),
    );
  };
  const changeType = (next: MediaKind) => {
    setType(next);
    setModel("");
    setPicked([]);
    setReview(undefined);
    setFormat("wav");
    if (next === "image" && (aspect === "21:9" || aspect === "9:21")) {
      setAspect("");
    }
  };
  const chooseJob = (job: MediaJob) => {
    setSelected(job.id);
    setDetail(preview ? demos.current.get(job.id) : undefined);
    setDetailError(false);
    setCloseId(undefined);
    setError("");
  };
  const imagePicker = (
    label: string,
    value: string,
    update: (value: string) => void,
  ) => (
    <label className="mw-field">
      <span className="mw-label">{label}</span>
      <AppSelect
        className="select"
        value={value}
        onChange={(event) => update(event.target.value)}
      >
        <option value="">{t("无", "None")}</option>
        {inputs
          .filter((row) => row.kind === "image")
          .map((row) => (
            <option key={row.artifactId} value={row.artifactId}>
              {row.name}
            </option>
          ))}
      </AppSelect>
    </label>
  );
  const inputList =
    type === "image" ? inputs.filter((row) => row.kind === "image") : inputs;
  const fileChannelReady = preview || !!globalThis.ompStudioChrome?.exportArtifact;
  const mediaSrc = (kind: string, artifactId: string) =>
    preview ? previewMediaUrl(kind) : artifactUrl(artifactId);
  const kindIcon: Record<MediaKind, IconName> = {
    image: "gen-image",
    video: "gen-video",
    transcription: "transcribe",
    speech: "speaker",
  };
  const kindHint: Record<MediaKind, string> = zh
    ? {
        image: "描述画面，挑选比例与尺寸，检查请求后再提交生成。",
        video: "描述镜头与动作，可设定首尾帧、时长与分辨率。",
        transcription: "录制或导入一段音频，保存后由你发起转写。",
        speech: "写下要朗读的文本，选择音色与输出格式。",
      }
    : {
        image: "Describe the picture, pick a ratio and size, then review before generating.",
        video: "Describe the shot and motion; set key frames, duration and resolution.",
        transcription: "Record or import audio, then start a transcription of the saved file.",
        speech: "Write the text to speak, then choose a voice and an output format.",
      };
  const dateLabel = (value: number) =>
    new Date(value).toLocaleString(zh ? "zh-CN" : "en-US", {
      month: "short",
      day: "numeric",
      hour: "2-digit",
      minute: "2-digit",
    });
  const costLabel = (job: MediaJob) =>
    job.cost === undefined
      ? t("费用未知", "Cost unknown")
      : "$" + job.cost.toFixed(4);
  const elapsedLabel = (job: MediaJob) => {
    const seconds = Math.max(0, Math.round((job.updatedAt - job.createdAt) / 1000));
    return seconds < 60
      ? `${seconds}s`
      : `${Math.floor(seconds / 60)}m ${seconds % 60}s`;
  };
  const visibleJobs = jobs.filter((job) => kinds.includes(job.type));
  const runningJobs = visibleJobs.filter(active).length;
  const stageDetail =
    detail && kinds.includes(detail.job.type) ? detail : undefined;
  const canvasButton = onOpenCanvas ? (
    <button
      type="button"
      className="btn small outline mw-canvas-btn"
      onClick={() =>
        onOpenCanvas(
          detail?.job.id === selected && detail
            ? detail.outputs
                .filter((output) => output.kind !== "transcript")
                .map((output) => output.artifactId)
            : [],
        )
      }
    >
      <Icon name="canvas" extra="sm" />
      {translate("canvas.inCanvas")}
    </button>
  ) : null;
  const demoChip =
    preview && marks ? (
      <span className="chip gray">{t("演示", "Demo")}</span>
    ) : null;
  const ratios = [
    "1:1",
    "16:9",
    "9:16",
    "4:3",
    "3:4",
    "3:2",
    "2:3",
    ...(type === "video" ? ["21:9", "9:21"] : []),
  ];
  const ratioGlyph = (value: string) => {
    const [w = 1, h = 1] = value.split(":").map(Number);
    const r = w / h;
    return (
      <i
        className="mw-ratio"
        aria-hidden="true"
        style={{
          width: `${r >= 1 ? 14 : Math.round(14 * r)}px`,
          height: `${r >= 1 ? Math.round(14 / r) : 14}px`,
        }}
      />
    );
  };
  const pickedRows = picked
    .map((id) => inputs.find((row) => row.artifactId === id))
    .filter((row): row is ArtifactRecord => !!row);
  const thumbFor = (row: ArtifactRecord) =>
    row.kind === "image" && visible && fileChannelReady
      ? mediaSrc(row.kind, row.artifactId)
      : undefined;
  const promptWell = (
    label: string,
    value: string,
    update: (value: string) => void,
    max: number,
    rows: number,
    placeholder: string,
    foot?: ReactNode,
  ) => (
    <div className="mw-prompt">
      <div className="mw-prompt-head">
        <label htmlFor={`${fieldId}-${type}-text`}>{label}</label>
        <span className="mw-count" aria-hidden="true">
          {value.length.toLocaleString()} / {max.toLocaleString()}
        </span>
      </div>
      <textarea
        id={`${fieldId}-${type}-text`}
        className="input mw-prompt-input"
        rows={rows}
        maxLength={max}
        value={value}
        placeholder={placeholder}
        onChange={(event) => update(event.target.value)}
      />
      {foot ? <div className="mw-prompt-foot">{foot}</div> : null}
    </div>
  );
  return (
    <section
      className="media-workbench"
      aria-label={t("媒体工作台", "Media workbench")}
    >
      {kinds.length > 1 ? (
        <WorkspaceTabs
          id={"media-kind-" + kinds[0]}
          label={t("媒体任务类型", "Media task kind")}
          value={type}
          onChange={(next) => {
            setKindDir(kinds.indexOf(next) >= kinds.indexOf(type) ? "fwd" : "back");
            changeType(next);
          }}
          items={kinds.map((kind) => ({
            id: kind,
            icon: kindIcon[kind],
            label: labels[kind],
          }))}
          actions={
            canvasButton || demoChip ? (
              <>
                {demoChip}
                {canvasButton}
              </>
            ) : undefined
          }
        />
      ) : null}
      {error ? (
        <p role="alert" className="media-error mw-callout tone-red">
          <Icon name="alert" extra="sm" />
          <span>{error}</span>
        </p>
      ) : null}
      {!enabled ? (
        <p className="mw-callout tone-amber">
          <Icon name="plug" extra="sm" />
          <span>
            {t(
              "连接支持私有文件通道的活动 Runtime 后可创建媒体任务。",
              "Connect an active Runtime with the private media file channel to create tasks.",
            )}
          </span>
        </p>
      ) : null}
      <div
        className="media-workbench-layout"
        role="tabpanel"
        id={"media-kind-" + kinds[0] + "-" + type + "-panel"}
        aria-labelledby={"media-kind-" + kinds[0] + "-" + type}
      >
        <div className="media-request-form mw-composer" data-kind={type}>
          <header className="mw-card-head">
            <span className="mw-kind-tile" data-kind={type} aria-hidden="true">
              <Icon name={kindIcon[type]} />
            </span>
            <div className="mw-card-title">
              {kinds.length > 1 ? (
                <strong>{labels[type]}</strong>
              ) : (
                <h3
                  id={"media-kind-" + kinds[0] + "-" + type}
                  className="media-section-title"
                >
                  {labels[type]}
                </h3>
              )}
              <span>{kindHint[type]}</span>
            </div>
            {kinds.length > 1 ? null : (
              <div className="mw-card-actions">
                {demoChip}
                {canvasButton}
              </div>
            )}
          </header>
          <div
            key={type}
            className="mw-composer-body"
            data-dir={kindDir}
          >
            {type === "image" || type === "video"
              ? promptWell(
                  t("提示词", "Prompt"),
                  prompt,
                  setPrompt,
                  32000,
                  type === "image" ? 5 : 4,
                  type === "image"
                    ? t(
                        "例如：黄昏时分的紫色山谷，薄雾，远处一轮低垂的月亮，柔和电影感光线",
                        "e.g. A purple valley at dusk, light mist, a low moon in the distance, soft cinematic light",
                      )
                    : t(
                        "例如：镜头缓慢横移掠过紫色山谷，云层流动，结尾停在远山",
                        "e.g. A slow pan across a purple valley, drifting clouds, ending on the far peaks",
                      ),
                  <>
                    <button
                      type="button"
                      className="mw-ref-toggle"
                      aria-expanded={refsOpen}
                      aria-controls={`${fieldId}-refs`}
                      onClick={() => setRefsOpen((value) => !value)}
                    >
                      <Icon name="attach" extra="sm" />
                      <span>
                        {type === "image"
                          ? t("参考图片 / 图片编辑", "Image references / editing")
                          : t(
                              "参考图片、音频或视频",
                              "Image, audio or video references",
                            )}
                      </span>
                      {picked.length ? (
                        <span className="mw-ref-count">{picked.length}</span>
                      ) : null}
                      <Icon name="chevron-d" extra="xs mw-chevron" />
                    </button>
                    <span className="mw-ref-strip" aria-hidden="true">
                      {pickedRows.slice(0, 5).map((row, index) => {
                        const src = thumbFor(row);
                        return (
                          <i key={row.artifactId} style={{ "--i": index } as CSSProperties}>
                            {src ? <img src={src} alt="" loading="lazy" decoding="async" /> : <Icon name={row.kind === "audio" ? "pulse" : row.kind === "video" ? "play" : "image"} extra="xs" />}
                          </i>
                        );
                      })}
                    </span>
                  </>,
                )
              : null}
            {type === "image" || type === "video" ? (
              <div
                className="mw-fold"
                data-open={refsOpen || undefined}
                id={`${fieldId}-refs`}
                inert={!refsOpen}
              >
                <div className="mw-fold-inner">
                  <div className="media-input-list mw-ref-grid">
                    {inputList.map((row, index) => {
                      const on = picked.includes(row.artifactId);
                      const src = refsOpen ? thumbFor(row) : undefined;
                      return (
                        <label
                          key={row.artifactId}
                          className="mw-ref-tile"
                          data-on={on || undefined}
                          style={{ "--i": Math.min(index, 8) } as CSSProperties}
                        >
                          <input
                            type="checkbox"
                            className="sr-only"
                            checked={on}
                            disabled={!on && picked.length >= 8}
                            onChange={(event) =>
                              setPicked((rows) =>
                                event.target.checked
                                  ? [...rows, row.artifactId]
                                  : rows.filter((id) => id !== row.artifactId),
                              )
                            }
                          />
                          <span className="mw-ref-thumb" data-kind={row.kind}>
                            {src ? (
                              <img src={src} alt="" loading="lazy" decoding="async" />
                            ) : (
                              <Icon
                                name={
                                  row.kind === "audio"
                                    ? "pulse"
                                    : row.kind === "video"
                                      ? "play"
                                      : "image"
                                }
                              />
                            )}
                            <span className="mw-ref-check" aria-hidden="true">
                              <Icon name="check" extra="xs" />
                            </span>
                          </span>
                          <span className="mw-ref-name">
                            {row.name} · {row.kind}
                          </span>
                        </label>
                      );
                    })}
                    {!inputList.length ? (
                      <p className="mw-hint mw-ref-empty">
                        {t(
                          "产物库中还没有可作参考的素材。先导入或生成，再刷新输入产物。",
                          "No reference files in the library yet. Import or generate some, then refresh inputs.",
                        )}
                      </p>
                    ) : null}
                  </div>
                  <p className="mw-hint">
                    {t("最多选择 8 个参考素材。", "Pick up to 8 references.")}
                  </p>
                </div>
              </div>
            ) : null}
            {type === "speech"
              ? promptWell(
                  t("要朗读的文本", "Text to speak"),
                  text,
                  setText,
                  15000,
                  5,
                  t(
                    "输入或粘贴要朗读的文字。",
                    "Type or paste the text to read aloud.",
                  ),
                )
              : null}
            {type === "transcription" ? (
              <>
                {visible ? (
                  <AudioCapturePane
                    workspaceId={workspaceId}
                    sessionId={sessionId}
                    onSaved={(artifact) => {
                      setInputs((rows) => [
                        artifact,
                        ...rows.filter(
                          (row) => row.artifactId !== artifact.artifactId,
                        ),
                      ]);
                      setAudio(artifact.artifactId);
                      onArtifactsChanged();
                    }}
                  />
                ) : null}
                <label className="mw-field">
                  <span className="mw-label">
                    {t("音频产物", "Audio artifact")}
                  </span>
                  <AppSelect
                    className="select"
                    value={audio}
                    onChange={(event) => setAudio(event.target.value)}
                  >
                    <option value="">
                      {t(
                        "选择已导入或录制的音频",
                        "Choose imported or recorded audio",
                      )}
                    </option>
                    {inputs
                      .filter((row) => row.kind === "audio")
                      .map((row) => (
                        <option key={row.artifactId} value={row.artifactId}>
                          {row.name}
                        </option>
                      ))}
                  </AppSelect>
                </label>
              </>
            ) : null}
            <div className="mw-section-label">
              <Icon name="sliders" extra="xs" />
              {t("参数", "Parameters")}
            </div>
            <div className="mw-params">
              <label className="mw-field wide">
                <span className="mw-label">{t("模型", "Model")}</span>
                <AppSelect
                  className="select"
                  value={model}
                  onChange={(event) => {
                    const nextModel = event.target.value;
                    const nextChoice = matching.find((row) => row.selector === nextModel);
                    setModel(nextModel);
                    setFormat(nextChoice?.formats?.[0] ?? "wav");
                    setReview(undefined);
                  }}
                >
                  <option value="">
                    {type === "video"
                      ? t("请选择视频模型", "Choose a video model")
                      : t("使用原生角色链", "Use the native role chain")}
                  </option>
                  {matching.map((row) => (
                    <option key={row.selector} value={row.selector}>
                      {row.name} · {row.selector}
                      {row.local ? " · local" : ""}
                    </option>
                  ))}
                </AppSelect>
                <small className="mw-hint">
                  {choice
                    ? `${choice.api}${choice.local ? t(" · 本地推理，首次使用可能下载模型", " · Local inference; first use may download weights") : ""}`
                    : t(
                        "参数随所选模型传输协议显示。角色链可自动回退；额外尝试也可能计费。",
                        "Parameters follow the selected transport. Native role fallback attempts may also be billed.",
                      )}
                </small>
              </label>
              {type === "image" || type === "video" ? (
                <>
                  <div className="mw-field wide">
                    <span className="mw-label" id={`${fieldId}-aspect`}>
                      {t("宽高比（可选）", "Aspect ratio (optional)")}
                    </span>
                    <ChoiceChips
                      labelledBy={`${fieldId}-aspect`}
                      value={aspect}
                      onChange={setAspect}
                      options={[
                        { value: "", label: t("默认", "Default") },
                        ...ratios.map((value) => ({
                          value,
                          label: value,
                          glyph: ratioGlyph(value),
                        })),
                      ]}
                    />
                  </div>
                  <label className="mw-field">
                    <span className="mw-label">
                      {t(
                        "尺寸（可选，按模型支持填写）",
                        "Size (optional, model supported)",
                      )}
                    </span>
                    <input
                      className="input"
                      placeholder={
                        choice?.api.startsWith("google")
                          ? "1K / 2K / 4K"
                          : "1024x1024"
                      }
                      maxLength={128}
                      value={size}
                      onChange={(event) => setSize(event.target.value)}
                    />
                  </label>
                  {type === "image" && show("count") ? (
                    <div className="mw-field">
                      <span className="mw-label" id={`${fieldId}-count`}>
                        {t("图片数（1–4）", "Image count (1–4)")}
                      </span>
                      <ChoiceChips
                        labelledBy={`${fieldId}-count`}
                        value={String(count)}
                        onChange={(value) => setCount(Number(value))}
                        options={["1", "2", "3", "4"].map((value) => ({
                          value,
                          label: value,
                        }))}
                      />
                    </div>
                  ) : null}
                  {type === "video" ? (
                    <>
                      <label className="mw-field">
                        <span className="mw-label">
                          {t("时长（秒，可选）", "Duration (seconds, optional)")}
                        </span>
                        <input
                          className="input"
                          type="number"
                          min={1}
                          max={120}
                          value={duration}
                          onChange={(event) => setDuration(event.target.value)}
                        />
                      </label>
                      <div className="mw-field wide">
                        <span className="mw-label" id={`${fieldId}-resolution`}>
                          {t("分辨率（可选）", "Resolution (optional)")}
                        </span>
                        <ChoiceChips
                          labelledBy={`${fieldId}-resolution`}
                          value={resolution}
                          onChange={setResolution}
                          options={[
                            { value: "", label: t("默认", "Default") },
                            ...[
                              "360p",
                              "480p",
                              "720p",
                              "768p",
                              "1080p",
                              "1K",
                              "2K",
                              "4K",
                            ].map((value) => ({ value, label: value })),
                          ]}
                        />
                      </div>
                      <div className="mw-field">
                        <span className="mw-label" id={`${fieldId}-audio`}>
                          {t("生成音频", "Generate audio")}
                        </span>
                        <ChoiceChips
                          labelledBy={`${fieldId}-audio`}
                          value={withAudio}
                          onChange={setWithAudio}
                          options={[
                            { value: "", label: t("模型默认", "Model default") },
                            { value: "yes", label: t("是", "Yes") },
                            { value: "no", label: t("否", "No") },
                          ]}
                        />
                      </div>
                      <div className="mw-field mw-frames">
                        {imagePicker(t("首帧", "First frame"), first, setFirst)}
                        <Icon name="arrow-r" extra="sm mw-frames-arrow" />
                        {imagePicker(t("尾帧", "Last frame"), last, setLast)}
                      </div>
                    </>
                  ) : null}
                </>
              ) : null}
              {type === "speech" ? (
                <>
                  <label className="mw-field">
                    <span className="mw-label">
                      {t("音色（留空用默认值）", "Voice (blank uses default)")}
                    </span>
                    <input
                      className="input"
                      value={voice}
                      list="media-voice-options"
                      placeholder={choice?.voices?.[0]?.id ?? t("默认音色", "Default voice")}
                      onChange={(event) => setVoice(event.target.value)}
                    />
                    <datalist id="media-voice-options">
                      {choice?.voices?.map((voice) => (
                        <option value={voice.id} key={voice.id}>
                          {voice.label}
                        </option>
                      ))}
                    </datalist>
                  </label>
                  <div className="mw-field">
                    <span className="mw-label" id={`${fieldId}-format`}>
                      {t("输出格式", "Output format")}
                    </span>
                    <ChoiceChips
                      labelledBy={`${fieldId}-format`}
                      value={
                        choice?.formats?.length && !choice.formats.includes(format)
                          ? choice.formats[0]!
                          : format
                      }
                      onChange={setFormat}
                      options={(choice?.formats ?? ["wav"]).map((value) => ({
                        value,
                        label: value,
                      }))}
                    />
                  </div>
                  {show("speed") ? (
                    <label className="mw-field">
                      <span className="mw-label">
                        {t("语速（0.25–4）", "Speed (0.25–4)")}
                      </span>
                      <input
                        className="input"
                        type="number"
                        step="0.1"
                        min="0.25"
                        max="4"
                        placeholder="1.0"
                        value={speed}
                        onChange={(event) => setSpeed(event.target.value)}
                      />
                    </label>
                  ) : null}
                  {show("sampleRate") ? (
                    <label className="mw-field">
                      <span className="mw-label">{t("采样率", "Sample rate")}</span>
                      <input
                        className="input"
                        type="number"
                        value={sampleRate}
                        onChange={(event) => setSampleRate(event.target.value)}
                      />
                    </label>
                  ) : null}
                  {show("bitRate") ? (
                    <label className="mw-field">
                      <span className="mw-label">{t("比特率", "Bit rate")}</span>
                      <input
                        className="input"
                        type="number"
                        value={bitRate}
                        onChange={(event) => setBitRate(event.target.value)}
                      />
                    </label>
                  ) : null}
                  {show("instructions") ? (
                    <label className="mw-field wide">
                      <span className="mw-label">
                        {t("朗读风格说明", "Speech instructions")}
                      </span>
                      <input
                        className="input"
                        maxLength={8000}
                        placeholder={t(
                          "例如：语气平静，语速稍慢",
                          "e.g. Calm tone, slightly slower",
                        )}
                        value={instructions}
                        onChange={(event) => setInstructions(event.target.value)}
                      />
                    </label>
                  ) : null}
                  {format === "pcm" ? (
                    <p className="mw-hint wide">
                      {t(
                        "原始 PCM 需要导出到支持的工具播放。",
                        "Raw PCM requires an external player after export.",
                      )}
                    </p>
                  ) : null}
                </>
              ) : null}
              {type === "transcription" ? (
                <>
                  <label className="mw-field">
                    <span className="mw-label">
                      {t("语言代码（可选）", "Language code (optional)")}
                    </span>
                    <input
                      className="input"
                      placeholder="zh / en"
                      maxLength={32}
                      value={language}
                      onChange={(event) => setLanguage(event.target.value)}
                    />
                  </label>
                  {show("timestamps") ? (
                    <div className="mw-field">
                      <span className="mw-label" id={`${fieldId}-stamps`}>
                        {t("时间戳", "Timestamps")}
                      </span>
                      <ChoiceChips
                        labelledBy={`${fieldId}-stamps`}
                        value={timestamps}
                        onChange={setTimestamps}
                        options={[
                          { value: "none", label: t("无", "None") },
                          { value: "segment", label: t("段落", "Segments") },
                          { value: "word", label: t("词", "Words") },
                        ]}
                      />
                    </div>
                  ) : null}
                  {show("temperature") ? (
                    <label className="mw-field">
                      <span className="mw-label">{t("温度", "Temperature")}</span>
                      <input
                        className="input"
                        type="number"
                        min="0"
                        max="1"
                        step="0.1"
                        placeholder="0"
                        value={temperature}
                        onChange={(event) => setTemperature(event.target.value)}
                      />
                    </label>
                  ) : null}
                  {show("prompt") ? (
                    <label className="mw-field wide">
                      <span className="mw-label">
                        {t("转写提示（可选）", "Transcription hint (optional)")}
                      </span>
                      <textarea
                        className="input"
                        rows={2}
                        maxLength={32000}
                        placeholder={t(
                          "专有名词、人名或上下文，帮助模型听写准确",
                          "Names, terms or context that help the model spell things right",
                        )}
                        value={prompt}
                        onChange={(event) => setPrompt(event.target.value)}
                      />
                    </label>
                  ) : null}
                </>
              ) : null}
            </div>
            {type === "video" ? (
              <>
                <button
                  type="button"
                  className="mw-fold-toggle"
                  aria-expanded={advancedOpen}
                  aria-controls={`${fieldId}-advanced`}
                  onClick={() => setAdvancedOpen((value) => !value)}
                >
                  <Icon name="chevron-r" extra="xs mw-chevron" />
                  {t("高级参数", "Advanced")}
                  <span className="mw-fold-meta">
                    Seed · {t("创造性", "Creativity")} · {t("放大", "Upscale")} ·{" "}
                    {t("供应商参数", "Provider options")}
                  </span>
                </button>
                <div
                  className="mw-fold"
                  data-open={advancedOpen || undefined}
                  id={`${fieldId}-advanced`}
                  inert={!advancedOpen}
                >
                  <div className="mw-fold-inner">
                    <div className="mw-params">
                      <label className="mw-field">
                        <span className="mw-label">Seed</span>
                        <input
                          className="input"
                          type="number"
                          value={seed}
                          onChange={(event) => setSeed(event.target.value)}
                        />
                      </label>
                      <label className="mw-field">
                        <span className="mw-label">
                          {t("创造性（0–1）", "Creativity (0–1)")}
                        </span>
                        <input
                          className="input"
                          type="number"
                          min={0}
                          max={1}
                          step={0.1}
                          value={creativity}
                          onChange={(event) => setCreativity(event.target.value)}
                        />
                      </label>
                      <label className="mw-field">
                        <span className="mw-label">
                          {t("放大倍数", "Upscale factor")}
                        </span>
                        <input
                          className="input"
                          type="number"
                          min={1}
                          max={4}
                          value={upscale}
                          onChange={(event) => setUpscale(event.target.value)}
                        />
                      </label>
                      <label className="mw-field wide">
                        <span className="mw-label">
                          {t("供应商高级参数", "Provider options")}
                        </span>
                        <textarea
                          className="input mono"
                          maxLength={16000}
                          rows={4}
                          value={options}
                          onChange={(event) => setOptions(event.target.value)}
                        />
                      </label>
                    </div>
                  </div>
                </div>
              </>
            ) : null}
          </div>
          <footer className="media-toolbar mw-actions">
            <button
              type="button"
              className="btn small"
              disabled={busy}
              onClick={() => void run(async () => loadInputs())}
            >
              <Icon name="refresh" extra="sm" />
              {t("刷新输入产物", "Refresh input artifacts")}
            </button>
            {inputCursor ? (
              <button
                type="button"
                className="btn small"
                disabled={busy}
                onClick={() => void run(async () => loadInputs(inputCursor))}
              >
                {t("加载更多输入产物", "Load more inputs")}
              </button>
            ) : null}
            <span className="mw-actions-gap" />
            {enabled && !matching.length ? (
              <span className="mw-hint mw-disabled-reason">
                {t("当前没有这类模型可用", "No model of this kind is available")}
              </span>
            ) : null}
            <button
              type="button"
              className="btn primary mw-go"
              disabled={busy || !enabled || !matching.length}
              aria-expanded={!!review}
              onClick={prepare}
            >
              <Icon name="wand" extra="sm" />
              {t("检查生成请求", "Review request")}
            </button>
          </footer>
          {review ? (
            <section
              className="media-review mw-review"
              aria-label={t("确认媒体请求", "Confirm media request")}
            >
              <div className="mw-review-head">
                <span className="mw-kind-tile sm" data-kind={review.type} aria-hidden="true">
                  <Icon name={kindIcon[review.type]} />
                </span>
                <h3>
                  {labels[review.type]} ·{" "}
                  <span className="mono">
                    {review.model ?? t("原生角色链", "Native role chain")}
                  </span>
                </h3>
              </div>
              <p className="mw-review-note">
                <Icon name="info" extra="sm" />
                <span>
                  {t(
                    "确认后才向模型提交。云端模型会产生费用，本地模型可能需要下载；视频停止等待不会取消上游任务或费用。",
                    "Confirmation submits the request. Cloud models incur charges; local models may download weights. Stopping video polling does not cancel the provider job or its cost.",
                  )}
                </span>
              </p>
              {mediaInputArtifacts(review).length ? (
                <p className="mw-review-inputs">
                  {mediaInputArtifacts(review).map((id) => (
                    <span className="chip gray" key={id}>
                      <Icon name="attach" extra="xs" />
                      {inputs.find((row) => row.artifactId === id)?.name ?? id}
                    </span>
                  ))}
                </p>
              ) : null}
              <details className="workspace-metadata">
                <summary>{t("请求详情", "Request details")}</summary>
                <pre>{JSON.stringify(review, null, 2)}</pre>
              </details>
              <div className="mw-review-actions">
                <button
                  type="button"
                  className="btn small"
                  disabled={busy}
                  onClick={() => setReview(undefined)}
                >
                  {t("返回修改", "Back to edit")}
                </button>
                <button
                  type="button"
                  ref={confirm}
                  className="btn primary mw-go"
                  disabled={busy || !enabled}
                  onClick={submit}
                >
                  <Icon name="sparkles" extra="sm" />
                  {t("确认提交媒体任务", "Confirm media task")}
                </button>
              </div>
            </section>
          ) : null}
        </div>
        <div className="media-job-column mw-side">
          <section
            className="mw-stage"
            aria-label={t("任务结果", "Task result")}
            data-state={stageDetail?.job.state}
          >
            {stageDetail ? (
              <>
                <header className="mw-card-head">
                  <span
                    className="mw-kind-tile"
                    data-kind={stageDetail.job.type}
                    aria-hidden="true"
                  >
                    <Icon name={kindIcon[stageDetail.job.type]} />
                  </span>
                  <div className="mw-card-title">
                    <strong>
                      {labels[stageDetail.job.type]}
                      <WorkspaceStatus state={stageDetail.job.state} />
                    </strong>
                    <span className="mw-stage-meta">
                      <span className="mono">
                        {stageDetail.job.model ?? t("角色链", "Role chain")}
                      </span>
                      <span>{costLabel(stageDetail.job)}</span>
                      {!active(stageDetail.job) ? (
                        <span>
                          {t("耗时", "Took")} {elapsedLabel(stageDetail.job)}
                        </span>
                      ) : null}
                    </span>
                  </div>
                </header>
                <div key={stageDetail.job.id} className="mw-stage-body">
                  {stageDetail.job.error ? (
                    <p role="status" className="mw-callout tone-red">
                      <Icon name="alert" extra="sm" />
                      <span>{stageDetail.job.error}</span>
                    </p>
                  ) : null}
                  {active(stageDetail.job) &&
                  !stageDetail.outputs.length &&
                  !stageDetail.text ? (
                    <div className="mw-frame mw-pending" aria-hidden="true">
                      <span className="mw-pending-orb">
                        <Icon name={kindIcon[stageDetail.job.type]} />
                      </span>
                      <span className="mw-pending-copy">
                        {stageDetail.job.state === "waiting"
                          ? t("等待上游任务完成…", "Waiting for the provider…")
                          : t("正在生成…", "Generating…")}
                      </span>
                      <span className="mw-sweep" />
                    </div>
                  ) : null}
                  {!active(stageDetail.job) &&
                  !stageDetail.outputs.length &&
                  !stageDetail.text &&
                  !stageDetail.job.error ? (
                    <div className="mw-frame mw-frame-empty">
                      <Icon name={kindIcon[stageDetail.job.type]} />
                      <span>{t("此任务没有可预览的产物", "This task has no output to preview")}</span>
                    </div>
                  ) : null}
                  {stageDetail.outputs.map((output, index) => (
                    <figure
                      className="media-job-output mw-output"
                      data-kind={output.kind}
                      key={output.artifactId}
                      style={{ "--i": Math.min(index, 6) } as CSSProperties}
                    >
                      {!visible ? null : (
                          preview
                            ? previewMediaUrl(output.kind)
                            : globalThis.ompStudioChrome?.exportArtifact
                        ) ? (
                        output.kind === "image" ? (
                          <div className="mw-frame">
                            <img
                              src={mediaSrc(output.kind, output.artifactId)}
                              alt={output.name}
                            />
                          </div>
                        ) : output.kind === "video" ? (
                          <div className="mw-frame">
                            <video
                              src={mediaSrc(output.kind, output.artifactId)}
                              controls
                              preload="metadata"
                            />
                          </div>
                        ) : output.kind === "audio" &&
                          output.mimeType !== "audio/pcm" ? (
                          <div className="mw-audio-card">
                            <span className="mw-audio-wave" aria-hidden="true">
                              {WAVE.map((height, bar) => (
                                <i key={bar} style={{ "--h": height, "--i": bar } as CSSProperties} />
                              ))}
                            </span>
                            <audio
                              src={mediaSrc(output.kind, output.artifactId)}
                              controls
                              preload="metadata"
                            />
                          </div>
                        ) : null
                      ) : (
                        <div className="mw-frame mw-frame-empty">
                          <Icon name="file" />
                          <span>
                            {preview && marks
                              ? t("演示产物", "Demo artifact")
                              : t(
                                  "文件预览需桌面文件通道。",
                                  "File preview needs the desktop file channel.",
                                )}
                          </span>
                        </div>
                      )}
                      <figcaption>
                        <Icon name={output.kind === "image" ? "image" : output.kind === "video" ? "play" : output.kind === "audio" ? "speaker" : "file"} extra="xs" />
                        <strong>{output.name}</strong>
                        <span>{(output.bytes / 1024).toFixed(1)} KiB</span>
                      </figcaption>
                    </figure>
                  ))}
                  {stageDetail.text ? (
                    <div className="mw-transcript">
                      <div className="mw-transcript-head">
                        <Icon name={stageDetail.job.type === "transcription" ? "transcribe" : "message"} extra="sm" />
                        <span>
                          {stageDetail.job.type === "transcription"
                            ? t("转写结果", "Transcript")
                            : t("结果说明", "Result note")}
                        </span>
                      </div>
                      <textarea
                        className="input mw-transcript-text"
                        rows={5}
                        readOnly
                        aria-label={t("媒体结果文本", "Media result text")}
                        value={stageDetail.text}
                      />
                      {stageDetail.textTruncated ? (
                        <p className="mw-hint">
                          {t(
                            "这里只显示结果摘要，完整转写结果已保存在产物中。",
                            "Showing a bounded excerpt. The transcript artifact holds the full result.",
                          )}
                        </p>
                      ) : null}
                      {stageDetail.job.type === "transcription" ? (
                        <div className="mw-transcript-actions">
                          <button
                            type="button"
                            className="btn small primary"
                            disabled={!onInsert}
                            onClick={() => onInsert?.(stageDetail.text!)}
                          >
                            <Icon name="send" extra="sm" />
                            {t("放入主对话输入框", "Insert into main Composer")}
                          </button>
                        </div>
                      ) : null}
                    </div>
                  ) : null}
                  <div className="media-toolbar mw-stage-actions">
                    <button
                      type="button"
                      className="btn small outline"
                      disabled={busy || !active(stageDetail.job)}
                      onClick={() =>
                        void run(async (generation) => {
                          if (preview) {
                            updateDemo({
                              ...stageDetail,
                              job: { ...stageDetail.job, state: "cancelled" },
                            });
                            return;
                          }
                          await invoke("media.cancel", {
                            sessionId: sessionId!,
                            id: stageDetail.job.id,
                          });
                          if (generation === epoch.current)
                            setRefresh((value) => value + 1);
                        })
                      }
                    >
                      <Icon name="stop" extra="sm" />
                      {stageDetail.job.type === "video"
                        ? t("停止本地等待", "Stop waiting locally")
                        : t("中止", "Abort")}
                    </button>
                    {stageDetail.job.canResume && !active(stageDetail.job) ? (
                      <button
                        type="button"
                        className="btn small outline"
                        disabled={busy}
                        onClick={() =>
                          void run(async (generation) => {
                            if (preview) {
                              updateDemo({
                                ...stageDetail,
                                job: { ...stageDetail.job, state: "waiting" },
                              });
                              return;
                            }
                            await invoke("media.resume", {
                              sessionId: sessionId!,
                              id: stageDetail.job.id,
                            });
                            if (generation === epoch.current)
                              setRefresh((value) => value + 1);
                          })
                        }
                      >
                        <Icon name="rotate" extra="sm" />
                        {t("继续查询原视频任务", "Resume original video job")}
                      </button>
                    ) : null}
                    <span className="mw-actions-gap" />
                    <button
                      type="button"
                      className="btn small"
                      disabled={busy || active(stageDetail.job)}
                      aria-expanded={closeId === stageDetail.job.id}
                      onClick={() => setCloseId(stageDetail.job.id)}
                    >
                      <Icon name="archive" extra="sm" />
                      {t("关闭任务记录", "Close task")}
                    </button>
                  </div>
                  {closeId === stageDetail.job.id ? (
                    <div className="media-review mw-confirm">
                      <p>
                        {t(
                          "关闭任务记录；已进入产物库的文件会保留。",
                          "Close this task record. Files already in the artifact library remain.",
                        )}
                      </p>
                      <div className="mw-review-actions">
                        <button
                          type="button"
                          className="btn small"
                          onClick={() => setCloseId(undefined)}
                        >
                          {t("返回", "Back")}
                        </button>
                        <button
                          type="button"
                          className="btn small danger"
                          disabled={busy}
                          onClick={() =>
                            void run(async (generation) => {
                              if (!preview)
                                await invoke("media.close", {
                                  sessionId: sessionId!,
                                  id: closeId,
                                });
                              if (generation === epoch.current) {
                                setJobs((rows) =>
                                  rows.filter((job) => job.id !== closeId),
                                );
                                setSelected(undefined);
                                setDetail(undefined);
                                setCloseId(undefined);
                                setRefresh((value) => value + 1);
                              }
                            })
                          }
                        >
                          {t("确认关闭", "Confirm close")}
                        </button>
                      </div>
                    </div>
                  ) : null}
                  <details className="workspace-metadata">
                    <summary>{t("任务详情", "Task details")}</summary>
                    <p className="small mono">{stageDetail.job.id}</p>
                  </details>
                </div>
              </>
            ) : selected && visibleJobs.some((job) => job.id === selected) ? (
              detailError ? (
                <div className="mw-stage-empty" role="alert">
                  <span className="mw-empty-tile">
                    <Icon name="alert" />
                  </span>
                  <strong>{t("无法读取任务详情", "Could not load task details")}</strong>
                  <button
                    type="button"
                    className="btn small outline"
                    disabled={busy}
                    onClick={() => {
                      setDetailError(false);
                      setError("");
                      setRefresh((value) => value + 1);
                    }}
                  >
                    <Icon name="refresh" extra="sm" />
                    {t("重试", "Retry")}
                  </button>
                </div>
              ) : (
                <div className="mw-stage-empty" role="status">
                  <span className="mw-pending-orb">
                    <Icon name="clock" />
                  </span>
                  <strong>{t("正在读取任务…", "Loading task…")}</strong>
                </div>
              )
            ) : (
              <div className="mw-stage-empty">
                <span className="mw-empty-tile">
                  <Icon name={kindIcon[type]} />
                </span>
                <strong>{t("结果会出现在这里", "Results appear here")}</strong>
                <p>
                  {t(
                    "提交请求后，或从下方任务列表选择一项，即可在这里预览图片、视频、音频与转写文本。",
                    "Submit a request, or pick a task below, to preview images, video, audio and transcripts here.",
                  )}
                </p>
              </div>
            )}
          </section>
          <section className="mw-rail" aria-label={t("媒体任务", "Media tasks")}>
            <header className="mw-rail-head">
              <h3>{t("媒体任务", "Media tasks")}</h3>
              <span className="mw-rail-count">{visibleJobs.length}</span>
              {runningJobs ? (
                <span className="mw-rail-live">
                  <i aria-hidden="true" />
                  {t(`${runningJobs} 个进行中`, `${runningJobs} running`)}
                </span>
              ) : null}
            </header>
            <div className="media-job-list">
              {visibleJobs.map((job, index) => (
                <button
                  type="button"
                  key={job.id}
                  className={`mw-job${selected === job.id ? " selected" : ""}`}
                  data-active={active(job) || undefined}
                  data-state={job.state}
                  aria-pressed={selected === job.id}
                  style={{ "--i": Math.min(index, 8) } as CSSProperties}
                  onClick={() => chooseJob(job)}
                >
                  <span className="mw-kind-tile sm" data-kind={job.type} aria-hidden="true">
                    <Icon name={kindIcon[job.type]} />
                  </span>
                  <span className="mw-job-main">
                    <strong>{labels[job.type]}</strong>
                    <span>
                      <WorkspaceStatus state={job.state} />
                      <span className="mw-job-model">
                        {job.model ?? t("角色链", "Role chain")}
                      </span>
                    </span>
                  </span>
                  <span className="mw-job-side">
                    <small>{dateLabel(job.createdAt)}</small>
                    <small className="mw-job-cost">{costLabel(job)}</small>
                  </span>
                  {active(job) ? <span className="mw-sweep" aria-hidden="true" /> : null}
                </button>
              ))}
              {!visibleJobs.length ? (
                <WorkspaceEmpty
                  icon="sparkles"
                  title={t("还没有媒体任务", "No media tasks yet")}
                >
                  {t(
                    "配置左侧请求，检查后开始生成。结果会保存在产物库。",
                    "Prepare a request on the left. Review it before starting; results are saved in the library.",
                  )}
                </WorkspaceEmpty>
              ) : null}
            </div>
            <footer className="media-library-link">
              <span>
                <Icon name="folder" extra="xs" />
                {t(
                  "参考素材与生成结果统一保存在产物库。",
                  "Reference files and generated results live in the library.",
                )}
              </span>
              {onOpenLibrary ? (
                <button type="button" className="btn small" onClick={onOpenLibrary}>
                  {t("打开产物库", "Open library")}
                  <Icon name="arrow-r" extra="sm" />
                </button>
              ) : null}
            </footer>
          </section>
        </div>
      </div>
    </section>
  );
}

/** A decorative waveform for an audio result; the real controls sit below it. */
const WAVE = [0.35, 0.6, 0.45, 0.8, 0.55, 0.95, 0.7, 0.4, 0.65, 0.85, 0.5, 0.3, 0.55, 0.75, 0.45, 0.9, 0.6, 0.35, 0.5, 0.7, 0.4, 0.62, 0.3, 0.48];

/** A single-choice row of chips (ratio, count, format…). Arrow keys move the
    choice like a native radio group; only the chosen chip is a tab stop. */
function ChoiceChips({
  labelledBy,
  value,
  options,
  onChange,
}: {
  labelledBy: string;
  value: string;
  options: ReadonlyArray<{ value: string; label: string; glyph?: ReactNode }>;
  onChange(value: string): void;
}) {
  const group = useRef<HTMLDivElement>(null);
  const matched = options.findIndex((option) => option.value === value);
  const focusIndex = matched >= 0 ? matched : 0;
  return (
    <div
      ref={group}
      className="mw-chips"
      role="radiogroup"
      aria-labelledby={labelledBy}
      onKeyDown={(event) => {
        if (!options.length) return;
        const step =
          event.key === "ArrowRight" || event.key === "ArrowDown"
            ? 1
            : event.key === "ArrowLeft" || event.key === "ArrowUp"
              ? -1
              : 0;
        if (!step) return;
        event.preventDefault();
        const next = (focusIndex + step + options.length) % options.length;
        onChange(options[next]!.value);
        group.current
          ?.querySelectorAll<HTMLButtonElement>("[role=radio]")
          [next]?.focus();
      }}
    >
      {options.map((option, index) => (
        <button
          type="button"
          role="radio"
          key={option.value || "default"}
          aria-checked={index === matched}
          tabIndex={index === focusIndex ? 0 : -1}
          className="mw-chip"
          onClick={() => onChange(option.value)}
        >
          {option.glyph}
          {option.label}
        </button>
      ))}
    </div>
  );
}
