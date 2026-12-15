import { AppSelect } from "../AppSelect";
import { previewMediaUrl } from "../preview/mediaFixtureUrls";
import { GraphicPreview } from "../graphics/GraphicPreview";
import { graphicFormat } from "../graphics/graphic-types";
import { PREVIEW_GRAPHICS } from "../preview/mediaPreview";
import { useCallback, useEffect, useRef, useState, type CSSProperties } from "react";
import { OpenAnnotationArtifact } from "../annotations/Annotations";
import { DeferredPanel, lazyPanel } from "../DeferredPanel";
const RecordingPlayer = lazyPanel(() => import("../recordings/RecordingPlayer").then(module => ({ default: module.RecordingPlayer })));
import { PREVIEW_RECORDING } from "../preview/recordingsPreview";
import type {
  ArtifactKind,
  ArtifactRecord,
  ArtifactStorageState,
  StudioClient,
} from "@omp-studio/client-contract";
import { usePreviewMode } from "../preview/PreviewContext";
import { PREVIEW_ARTIFACTS } from "../preview/mediaPreview";
import { useI18n } from "../i18n";
import { hostErrorMessage, waitReceipt } from "../hostError";
import { SettingRow, SettingSection } from "../settings/SettingRow";
import { Icon, type IconName } from "../icons";
import "./media.css";

import { artifactUrl } from "./artifactUrl";
export { artifactUrl } from "./artifactUrl";
function bytesLabel(bytes: number): string {
  return bytes < 1024 * 1024
    ? `${(bytes / 1024).toFixed(1)} KiB`
    : `${(bytes / 1024 / 1024).toFixed(1)} MiB`;
}

export function ArtifactStorageSettings({
  client,
}: {
  client?: StudioClient | undefined;
}) {
  const { preview, marks } = usePreviewMode();
  const { t } = useI18n();
  const [state, setState] = useState<ArtifactStorageState>();
  const [error, setError] = useState("");
  useEffect(() => {
    let active = true;
    if (preview) {
      setState({
        locationName: "Studio Media",
        writable: true,
        total: PREVIEW_ARTIFACTS.length,
        totalBytes: PREVIEW_ARTIFACTS.reduce(
          (sum, item) => sum + item.bytes,
          0,
        ),
      });
      return;
    }
    setState(undefined);
    if (client)
      void client
        .query("artifacts.storage.get", {})
        .then((value) => {
          if (active) setState(value);
        })
        .catch((cause) => {
          if (active) setError(hostErrorMessage(cause, t("media.unavailable")));
        });
    return () => {
      active = false;
    };
  }, [client, preview, t]);
  return (
    <SettingSection title={t("media.storage")}>
      <SettingRow
        label={t("media.location")}
        desc={t("media.locationDesc")}
        source={state ? "user" : "unavailable"}
      >
        <span className="small muted">
          {state?.locationName ?? t("media.unavailable")}
          {preview && marks ? ` · ${t("common.demo")}` : ""}
        </span>
        <button
          type="button"
          className="btn small outline"
          disabled={
            !preview && !globalThis.ompStudioChrome?.chooseArtifactDirectory
          }
          onClick={() => {
            if (preview) {
              setState((current) =>
                current ? { ...current, locationName: "Media" } : current,
              );
              return;
            }
            void globalThis.ompStudioChrome
              ?.chooseArtifactDirectory?.()
              .then((result) => {
                if (!result.ok) setError(result.message);
                else if (result.storage) {
                  setState(result.storage);
                  setError("");
                }
              })
              .catch((cause) =>
                setError(hostErrorMessage(cause, t("media.failed"))),
              );
          }}
        >
          {t("media.chooseLocation")}
        </button>
      </SettingRow>
      {state ? (
        <p className="small muted">
          {state.total} · {bytesLabel(state.totalBytes)}
          {state.writable ? "" : ` · ${t("media.readOnly")}`}
        </p>
      ) : null}
      {error ? <p role="alert">{error}</p> : null}
    </SettingSection>
  );
}

export function ArtifactLibraryPane({
  client,
  workspaceId,
  sessionId,
  refreshKey = 0,
  visible = true,
}: {
  client: StudioClient;
  workspaceId?: string | undefined;
  sessionId?: string | undefined;
  refreshKey?: number;
  visible?: boolean;
}) {
  const { preview, marks } = usePreviewMode();
  const { t, resolvedLanguage } = useI18n();
  const zh = resolvedLanguage === "zh";
  const [rows, setRows] = useState<readonly ArtifactRecord[]>([]);
  const [kind, setKind] = useState<ArtifactKind | "">("");
  const [cursor, setCursor] = useState<string>();
  const [selected, setSelected] = useState<ArtifactRecord>();
  const [confirmDelete, setConfirmDelete] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const generation = useRef(0);
  const tRef = useRef(t);
  tRef.current = t;
  const load = useCallback(
    async (after?: string) => {
      const token = ++generation.current;
      setBusy(true);
      setError("");
      try {
        if (preview) {
          setRows(
            PREVIEW_ARTIFACTS.filter((row) => !kind || row.kind === kind),
          );
          setCursor(undefined);
          return;
        }
        const page = await client.query("artifacts.list", {
          ...(workspaceId ? { workspaceId } : {}),
          ...(kind ? { kind } : {}),
          ...(after ? { cursor: after } : {}),
          limit: 50,
        });
        if (generation.current !== token) return;
        setRows((current) =>
          after ? [...current, ...page.artifacts] : page.artifacts,
        );
        setCursor(page.nextCursor);
      } catch (cause) {
        if (generation.current === token)
          setError(hostErrorMessage(cause, tRef.current("media.unavailable")));
      } finally {
        if (generation.current === token) setBusy(false);
      }
    },
    [client, workspaceId, kind, preview],
  );
  useEffect(() => {
    setRows([]);
    setSelected(undefined);
    setConfirmDelete(undefined);
    void load();
    return () => {
      generation.current++;
    };
  }, [load, refreshKey]);
  const remove = async (row: ArtifactRecord) => {
    setBusy(true);
    setError("");
    try {
      if (preview)
        setRows((current) =>
          current.filter((item) => item.artifactId !== row.artifactId),
        );
      else {
        const handle = await client.command("artifacts.delete", {
          artifactId: row.artifactId,
        });
        await waitReceipt(client, handle.requestId);
        await load();
      }
      if (selected?.artifactId === row.artifactId) setSelected(undefined);
      setConfirmDelete(undefined);
    } catch (cause) {
      setError(hostErrorMessage(cause, t("media.failed")));
    } finally {
      setBusy(false);
    }
  };
  const importFile = async () => {
    if (preview) {
      setRows(PREVIEW_ARTIFACTS);
      return;
    }
    setBusy(true);
    setError("");
    try {
      const result = await globalThis.ompStudioChrome?.importArtifact?.({
        kind: kind || "image",
        ...(workspaceId ? { workspaceId } : {}),
        ...(sessionId ? { sessionId } : {}),
      });
      if (!result) throw new Error(t("media.unavailable"));
      if (!result.ok) throw new Error(result.message);
      if (!result.cancelled) await load();
    } catch (cause) {
      setError(hostErrorMessage(cause, t("media.failed")));
    } finally {
      setBusy(false);
    }
  };
  const fileChannelReady = preview || !!globalThis.ompStudioChrome?.exportArtifact;
  const srcFor = (row: ArtifactRecord) =>
    preview ? previewMediaUrl(row.kind) : artifactUrl(row.artifactId);
  const thumbFor = (row: ArtifactRecord) =>
    row.kind === "image" && visible && fileChannelReady ? srcFor(row) : undefined;
  const extOf = (name: string) => {
    const dot = name.lastIndexOf(".");
    return dot > 0 ? name.slice(dot + 1).toUpperCase().slice(0, 10) : "";
  };
  const dateOf = (value: string) =>
    new Date(value).toLocaleString(zh ? "zh-CN" : "en-US", {
      year: "numeric",
      month: "short",
      day: "numeric",
      hour: "2-digit",
      minute: "2-digit",
    });
  const deleteControls = (row: ArtifactRecord) =>
    confirmDelete === row.artifactId ? (
      <span className="row al-confirm">
        <button
          type="button"
          className="btn small"
          onClick={() => setConfirmDelete(undefined)}
        >
          {t("common.cancel")}
        </button>
        <button
          type="button"
          className="btn small danger al-confirm-go"
          disabled={busy}
          onClick={() => void remove(row)}
        >
          <Icon name="trash" extra="sm" />
          {t("media.confirmDelete")}
        </button>
      </span>
    ) : null;
  return (
    <section className="artifact-library" aria-label={t("media.library")}>
      <header className="al-head">
        <div className="al-head-copy">
          <span className="al-eyebrow">{zh ? "媒体产物" : "ARTIFACTS"}</span>
          <h3>
            {t("media.library")}
            <span className="mw-rail-count">{rows.length}</span>
            {preview && marks ? <span className="chip gray">{t("common.demo")}</span> : null}
          </h3>
          <p>
            {zh
              ? "生成结果、录音与导入的素材都保存在这里，可预览、另存为或删除。"
              : "Generated results, recordings and imported files live here. Preview, save a copy or delete them."}
          </p>
        </div>
        <div className="al-head-actions">
          {busy ? (
            <span className="al-loading" role="status">
              <Icon name="refresh" extra="sm" />
              {t("common.loading")}
            </span>
          ) : null}
          <button
            type="button"
            className="btn small outline"
            disabled={busy}
            onClick={() => void load()}
          >
            <Icon name="refresh" extra="sm" />
            {t("media.refresh")}
          </button>
          <button
            type="button"
            className="btn small primary al-import"
            disabled={
              busy || (!preview && !globalThis.ompStudioChrome?.importArtifact)
            }
            onClick={() => void importFile()}
          >
            <Icon name="download" extra="sm" />
            {t("media.import")}
          </button>
        </div>
      </header>
      <div className="al-filters">
        <div
          className="al-quick"
          role="group"
          aria-label={zh ? "快速筛选" : "Quick filters"}
        >
          {QUICK_KINDS.map((value) => (
            <button
              type="button"
              key={value || "all"}
              className="al-quick-chip"
              aria-pressed={kind === value}
              onClick={() => setKind(value)}
            >
              <Icon name={value ? KIND_ICON[value] ?? "file" : "layers"} extra="sm" />
              {value ? t(`media.kind.${value}`) : t("media.all")}
            </button>
          ))}
        </div>
        <label className="al-type">
          <Icon name="filter" extra="sm" />
          <AppSelect
            className="select"
            aria-label={t("media.filter")}
            value={kind}
            onChange={(event) => setKind(event.target.value as ArtifactKind | "")}
          >
            <option value="">{t("media.all")}</option>
            {ALL_KINDS.map((value) => (
              <option key={value} value={value}>
                {t(`media.kind.${value}`)}
              </option>
            ))}
          </AppSelect>
        </label>
      </div>
      {error ? (
        <p role="alert" className="media-error mw-callout tone-red">
          <Icon name="alert" extra="sm" />
          <span>{error}</span>
        </p>
      ) : null}
      <div className="media-library-layout">
        <div className="media-file-list al-grid" key={kind || "all"}>
          {busy && !rows.length
            ? [0, 1, 2, 3, 4, 5].map((index) => (
                <div
                  key={index}
                  className="al-card al-skeleton"
                  aria-hidden="true"
                  style={{ "--i": index } as CSSProperties}
                >
                  <span className="al-thumb" />
                  <span className="al-card-copy">
                    <i />
                    <i />
                  </span>
                </div>
              ))
            : null}
          {!busy && !error && !rows.length ? (
            <div className="al-empty">
              <span className="mw-empty-tile">
                <Icon name="folder-open" />
              </span>
              <strong>{t("media.empty")}</strong>
              <p>
                {zh
                  ? "在「生成」或「语音」中完成任务后，结果会自动出现在这里；也可以直接导入文件。"
                  : "Finished Generate or Voice tasks land here automatically. You can also import a file."}
              </p>
              <button
                type="button"
                className="btn small outline"
                disabled={!preview && !globalThis.ompStudioChrome?.importArtifact}
                onClick={() => void importFile()}
              >
                <Icon name="download" extra="sm" />
                {t("media.import")}
              </button>
            </div>
          ) : null}
          {rows.map((row, index) => {
            const thumb = thumbFor(row);
            return (
              <div
                key={row.artifactId}
                className={`media-file-row al-card${selected?.artifactId === row.artifactId ? " is-selected" : ""}`}
                data-kind={row.kind}
                data-confirm={confirmDelete === row.artifactId || undefined}
                style={{ "--i": Math.min(index, 10) } as CSSProperties}
              >
                <button
                  type="button"
                  className="media-file-select al-card-main"
                  aria-pressed={selected?.artifactId === row.artifactId}
                  onClick={() => setSelected(row)}
                >
                  <span className="al-thumb" data-kind={row.kind}>
                    {thumb ? (
                      <img src={thumb} alt="" loading="lazy" />
                    ) : row.kind === "audio" ? (
                      <span className="al-wave" aria-hidden="true">
                        {WAVE.map((height, bar) => (
                          <i key={bar} style={{ "--h": height } as CSSProperties} />
                        ))}
                      </span>
                    ) : (
                      <Icon name={KIND_ICON[row.kind] ?? "file"} />
                    )}
                    {extOf(row.name) ? (
                      <span className="al-ext" aria-hidden="true">
                        {extOf(row.name)}
                      </span>
                    ) : null}
                  </span>
                  <span className="al-card-copy">
                    <strong>{row.name}</strong>
                    <small>
                      {t(`media.kind.${row.kind}`)} · {bytesLabel(row.bytes)}
                    </small>
                  </span>
                </button>
                {confirmDelete === row.artifactId ? (
                  deleteControls(row)
                ) : (
                  <button
                    type="button"
                    className="btn small icon al-delete"
                    aria-label={t("common.delete")}
                    disabled={busy}
                    onClick={() => setConfirmDelete(row.artifactId)}
                  >
                    <Icon name="trash" extra="sm" />
                  </button>
                )}
              </div>
            );
          })}
        </div>
        <aside className="al-inspector-slot" aria-label={zh ? "产物预览" : "Artifact preview"}>
          {selected ? (
            <div className="media-inspector" key={selected.artifactId}>
              {selected.kind === "annotation" ? (
                <OpenAnnotationArtifact artifactId={selected.artifactId} />
              ) : null}
              <div className="al-inspector-head">
                <span className="al-thumb sm" data-kind={selected.kind} aria-hidden="true">
                  <Icon name={KIND_ICON[selected.kind] ?? "file"} />
                </span>
                <div className="al-inspector-title">
                  <strong>{selected.name}</strong>
                  <small>
                    {t(`media.kind.${selected.kind}`)} · {bytesLabel(selected.bytes)}
                  </small>
                </div>
              </div>
              <div className="al-stage">
                {!visible ? null : !preview &&
                  !globalThis.ompStudioChrome?.exportArtifact ? (
                  <p className="muted al-stage-note">{t("media.unavailable")}</p>
                ) : selected.kind === "graphic" || graphicFormat(selected.name) ? (
                  <GraphicPreview
                    key={selected.artifactId}
                    name={selected.name}
                    {...(preview
                      ? { text: PREVIEW_GRAPHICS[selected.name] ?? "" }
                      : { src: artifactUrl(selected.artifactId) })}
                  />
                ) : selected.kind === "recording" ? (
                  <DeferredPanel><RecordingPlayer
                    key={selected.artifactId}
                    {...(preview
                      ? { demoText: PREVIEW_RECORDING }
                      : { artifactId: selected.artifactId })}
                  /></DeferredPanel>
                ) : selected.kind === "image" ? (
                  <div className="mw-frame">
                    <img src={srcFor(selected)} alt={selected.name} />
                  </div>
                ) : selected.kind === "video" ? (
                  <div className="mw-frame">
                    <video
                      key={selected.artifactId}
                      controls
                      preload="metadata"
                      src={srcFor(selected)}
                    />
                  </div>
                ) : selected.kind === "audio" ? (
                  <div className="mw-audio-card">
                    <span className="al-wave lg" aria-hidden="true">
                      {WAVE.map((height, bar) => (
                        <i key={bar} style={{ "--h": height } as CSSProperties} />
                      ))}
                    </span>
                    <audio
                      key={selected.artifactId}
                      controls
                      preload="metadata"
                      src={srcFor(selected)}
                    />
                  </div>
                ) : (
                  <div className="mw-frame mw-frame-empty">
                    <Icon name={KIND_ICON[selected.kind] ?? "file"} />
                    <span>{t("media.exportToView")}</span>
                  </div>
                )}
              </div>
              <dl className="al-facts">
                <div>
                  <dt>{zh ? "创建于" : "Created"}</dt>
                  <dd>{dateOf(selected.createdAt)}</dd>
                </div>
                <div>
                  <dt>{zh ? "大小" : "Size"}</dt>
                  <dd>{bytesLabel(selected.bytes)}</dd>
                </div>
                <div>
                  <dt>{zh ? "类型" : "Type"}</dt>
                  <dd className="mono">{selected.mimeType}</dd>
                </div>
              </dl>
              <div className="media-toolbar al-inspector-actions">
                <button
                  type="button"
                  className="btn small primary"
                  disabled={
                    !preview && !globalThis.ompStudioChrome?.exportArtifact
                  }
                  onClick={() => {
                    if (preview) return;
                    void globalThis.ompStudioChrome
                      ?.exportArtifact?.({ artifactId: selected.artifactId })
                      .then((result) => {
                        if (!result.ok) setError(result.message);
                      })
                      .catch((cause) =>
                        setError(hostErrorMessage(cause, t("media.failed"))),
                      );
                  }}
                >
                  <Icon name="export" extra="sm" />
                  {t("media.saveAs")}
                </button>
                <button
                  type="button"
                  className="btn small"
                  onClick={() => setSelected(undefined)}
                >
                  {zh ? "关闭预览" : "Close preview"}
                </button>
              </div>
            </div>
          ) : (
            <div className="al-inspector-empty">
              <span className="mw-empty-tile">
                <Icon name="eye" />
              </span>
              <strong>{zh ? "选择一个产物预览" : "Select an artifact to preview"}</strong>
              <p>
                {zh
                  ? "图片、视频、音频、3D 图形与终端录制可以直接在这里查看。"
                  : "Images, video, audio, 3D graphics and terminal recordings preview right here."}
              </p>
            </div>
          )}
        </aside>
      </div>
      {cursor ? (
        <div className="al-more">
          <button
            type="button"
            className="btn small outline"
            disabled={busy}
            onClick={() => void load(cursor)}
          >
            {t("media.more")}
          </button>
        </div>
      ) : null}
    </section>
  );
}

const ALL_KINDS = [
  "graphic",
  "image",
  "video",
  "audio",
  "judgment",
  "benchmark",
  "transcript",
  "recording",
  "annotation",
  "export",
] as const satisfies readonly ArtifactKind[];
const QUICK_KINDS: ReadonlyArray<ArtifactKind | ""> = ["", "image", "video", "audio", "graphic"];
const KIND_ICON: Partial<Record<ArtifactKind, IconName>> = {
  graphic: "hexagon",
  image: "image",
  video: "play",
  audio: "speaker",
  judgment: "check",
  benchmark: "chart",
  transcript: "transcribe",
  recording: "terminal",
  annotation: "pen-nib",
  export: "export",
};
const WAVE = [0.4, 0.7, 0.5, 0.9, 0.6, 0.35, 0.8, 0.55, 0.95, 0.45, 0.7, 0.3, 0.6, 0.85, 0.5, 0.4];
