import { useEffect, useState, type CSSProperties } from "react";
import type { StudioClient } from "@omp-studio/client-contract";
import type { ArtifactRecord, CanvasAssetKind } from "@omp-studio/studio-protocol";
import { useI18n } from "../i18n";
import { Icon } from "../icons";
import { artifactUrl } from "../media/artifactUrl";
import { canvasPreviewLibrary, canvasPreviewUrl } from "../preview/canvasPreview";
import { hostErrorMessage } from "../hostError";
import { KIND } from "./kinds";

export const dragType = "application/x-omp-canvas-artifact";
export type CanvasAsset = Pick<ArtifactRecord, "artifactId" | "name" | "mimeType"> & { kind: CanvasAssetKind };
export function asAsset(a: ArtifactRecord): CanvasAsset | undefined {
  const { artifactId, kind, name, mimeType } = a;
  if (kind === "image" || kind === "video" || kind === "audio") return { artifactId, kind, name, mimeType };
}
type Filter = "all" | CanvasAssetKind;

/** The artifact library as a tray on the canvas's right edge: thumbnails to
 *  click (placed in view) or drag (placed where dropped). */
export function CanvasLibraryDrawer({
  client,
  workspaceId,
  preview,
  add,
  close,
}: {
  client: StudioClient;
  workspaceId: string;
  preview: boolean;
  add(a: CanvasAsset): void;
  close(): void;
}) {
  const { t } = useI18n();
  const [all, setAll] = useState(false),
    [filter, setFilter] = useState<Filter>("all");
  return (
    <aside className="cnv-drawer" aria-label={t("canvas.library")} onKeyDown={(e) => e.key === "Escape" && close()}>
      <header>
        <span className="cnv-tile cnv-tile-md" style={{ "--k": "var(--tint-indigo)" } as CSSProperties} aria-hidden="true">
          <Icon name="layers" extra="sm" />
        </span>
        <b>{t("canvas.library")}</b>
        <button type="button" className="cnv-icon-btn" aria-label={t("canvas.close")} onClick={close}>
          <Icon name="x" />
        </button>
      </header>
      <div className="cnv-seg" role="tablist" aria-label={t("canvas.library")}>
        {[false, true].map((v) => (
          <button key={String(v)} type="button" role="tab" aria-selected={v === all} onClick={() => setAll(v)}>
            {t(v ? "canvas.allMedia" : "canvas.projectMedia")}
          </button>
        ))}
      </div>
      <div className="cnv-filters">
        {(["all", "image", "video", "audio"] as const).map((f) => (
          <button
            key={f}
            type="button"
            aria-pressed={filter === f}
            style={f === "all" ? undefined : ({ "--k": KIND[f].hue } as CSSProperties)}
            onClick={() => setFilter(f)}
          >
            {f !== "all" && <Icon name={KIND[f].icon} extra="sm" />}
            {t(f === "all" ? "canvas.filterAll" : `canvas.${f}`)}
          </button>
        ))}
      </div>
      <LibraryRows key={String(all)} {...{ client, preview, add, filter }} workspace={all ? undefined : workspaceId} />
      <p className="cnv-drawer-hint">{t("canvas.dragHint")}</p>
    </aside>
  );
}
function LibraryRows({
  client,
  workspace,
  preview,
  add,
  filter,
}: {
  client: StudioClient;
  workspace: string | undefined;
  preview: boolean;
  add(a: CanvasAsset): void;
  filter: Filter;
}) {
  const { t } = useI18n();
  const [rows, setRows] = useState<CanvasAsset[]>([]),
    [cursor, setCursor] = useState<string>(),
    [more, setMore] = useState<string>(),
    [busy, setBusy] = useState(true),
    [error, setError] = useState<unknown>();
  useEffect(() => {
    let current = true;
    setBusy(true);
    const page = preview
      ? Promise.resolve({ artifacts: canvasPreviewLibrary(workspace), nextCursor: undefined })
      : client.query("artifacts.list", {
          limit: 200,
          ...(workspace ? { workspaceId: workspace } : {}),
          ...(cursor ? { cursor } : {}),
        });
    page
      .then(
        (p) => {
          if (current) {
            const media = p.artifacts.flatMap((a) => asAsset(a) ?? []);
            setRows((before) => (cursor ? [...before, ...media] : media));
            setMore(p.nextCursor);
          }
        },
        (e) => {
          if (current) setError(e);
        },
      )
      .finally(() => {
        if (current) setBusy(false);
      });
    return () => {
      current = false;
    };
  }, [client, workspace, preview, cursor]);
  const shown = filter === "all" ? rows : rows.filter((a) => a.kind === filter);
  return (
    <div className="cnv-shelf">
      <div className="cnv-shelf-grid">
        {shown.map((a, i) => (
          <button
            key={a.artifactId}
            type="button"
            draggable
            className="cnv-thumb"
            data-kind={a.kind}
            style={{ "--k": KIND[a.kind].hue, "--i": Math.min(i, 12) } as CSSProperties}
            onDragStart={(e) => {
              e.dataTransfer.setData(dragType, JSON.stringify(a));
              e.dataTransfer.effectAllowed = "copy";
            }}
            onClick={() => add(a)}
            title={a.name}
          >
            {a.kind === "image" ? (
              <img
                draggable={false}
                alt=""
                loading="lazy"
                src={preview ? canvasPreviewUrl("image") : artifactUrl(a.artifactId)}
              />
            ) : (
              <span className="cnv-thumb-glyph" aria-hidden="true">
                <Icon name={KIND[a.kind].icon} />
              </span>
            )}
            <small>{a.name}</small>
          </button>
        ))}
        {busy &&
          !shown.length &&
          Array.from({ length: 6 }, (_, i) => <span key={i} className="cnv-thumb skeleton" aria-hidden="true" />)}
      </div>
      {!shown.length && !busy && !error && (
        <p className="cnv-shelf-empty">
          <Icon name="image" />
          {t("canvas.noMedia")}
        </p>
      )}
      {!!error && <p role="alert">{hostErrorMessage(error, t("canvas.error"))}</p>}
      {more && (
        <button type="button" className="cnv-ghost" disabled={busy} onClick={() => setCursor(more)}>
          {t("canvas.more")}
        </button>
      )}
    </div>
  );
}
