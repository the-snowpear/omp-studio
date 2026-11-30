import { useEffect, useState } from "react";
import type { StudioClient } from "@omp-studio/client-contract";
import type { ArtifactRecord, CanvasAssetKind } from "@omp-studio/studio-protocol";
import { useI18n } from "../i18n";
import { Icon } from "../icons";
import { artifactUrl } from "../media/artifactUrl";
import { canvasPreviewLibrary } from "../preview/canvasPreview";
import { previewMediaUrl } from "../preview/mediaFixtureUrls";
import { hostErrorMessage } from "../hostError";

export const dragType = "application/x-omp-canvas-artifact";
export type CanvasAsset = Pick<ArtifactRecord, "artifactId" | "name" | "mimeType"> & { kind: CanvasAssetKind };
export function asAsset(a: ArtifactRecord): CanvasAsset | undefined {
  const { artifactId, kind, name, mimeType } = a;
  if (kind === "image" || kind === "video" || kind === "audio") return { artifactId, kind, name, mimeType };
}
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
  const [all, setAll] = useState(false);
  return (
    <aside className="cv-drawer">
      <header>
        <b>{t("canvas.library")}</b>
        <button aria-label={t("canvas.close")} onClick={close}>
          <Icon name="x" />
        </button>
      </header>
      <div className="cv-scope">
        {[false, true].map((v) => (
          <button key={String(v)} aria-pressed={v === all} onClick={() => setAll(v)}>
            {t(v ? "canvas.allMedia" : "canvas.projectMedia")}
          </button>
        ))}
      </div>
      <LibraryRows key={String(all)} {...{ client, preview, add }} workspace={all ? undefined : workspaceId} />
    </aside>
  );
}
function LibraryRows({
  client,
  workspace,
  preview,
  add,
}: {
  client: StudioClient;
  workspace: string | undefined;
  preview: boolean;
  add(a: CanvasAsset): void;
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
  return (
    <div className="cv-media-list">
      {rows.map((a) => (
        <button
          key={a.artifactId}
          draggable
          onDragStart={(e) => e.dataTransfer.setData(dragType, JSON.stringify(a))}
          onClick={() => add(a)}
        >
          {a.kind === "image" ? (
            <img
              draggable={false}
              alt=""
              src={preview ? previewMediaUrl("image") : artifactUrl(a.artifactId)}
            />
          ) : (
            <Icon name={a.kind === "video" ? "play" : "pulse"} />
          )}
          <span>{a.name}</span>
        </button>
      ))}
      {busy && <small>{t("canvas.loading")}</small>}
      {!rows.length && !busy && !error && <p>{t("canvas.noMedia")}</p>}
      {!!error && <p role="alert">{hostErrorMessage(error, t("canvas.error"))}</p>}
      {more && (
        <button disabled={busy} onClick={() => setCursor(more)}>
          {t("canvas.more")}
        </button>
      )}
    </div>
  );
}
