import { useState } from "react";
import type { CanvasProject } from "@omp-studio/studio-protocol";
import { useI18n } from "../i18n";
import { Icon } from "../icons";
import { artifactUrl } from "../media/artifactUrl";
import { previewMediaUrl } from "../preview/mediaFixtureUrls";

export function projectName(p: CanvasProject, t: (key: string) => string) {
  return (p.projectId === "poster" || p.projectId === "storyboard") && p.name === `@${p.projectId}`
    ? t(`canvas.${p.projectId}`)
    : p.name;
}
export function Cover({ project, preview }: { project: CanvasProject; preview: boolean }) {
  return (
    <span className="cv-cover">
      {project.coverArtifactId ? (
        <img alt="" src={preview ? previewMediaUrl("image") : artifactUrl(project.coverArtifactId)} />
      ) : (
        <Icon name="canvas" />
      )}
    </span>
  );
}
export function CanvasProjectList({
  rows,
  selected,
  preview,
  open,
  rename,
  remove,
}: {
  rows: CanvasProject[];
  selected: string | null;
  preview: boolean;
  open(id: string): void;
  rename(p: CanvasProject, name: string): Promise<void>;
  remove(p: CanvasProject): void;
}) {
  const { t, resolvedLanguage } = useI18n();
  const [search, setSearch] = useState(""),
    [editing, setEditing] = useState("");
  const visible = rows.filter((p) => projectName(p, t).toLowerCase().includes(search.toLowerCase()));
  const relative = new Intl.RelativeTimeFormat(resolvedLanguage, { numeric: "auto" });
  function age(time: string) {
    const minutes = Math.min(0, Math.round((Date.parse(time) - Date.now()) / 60000));
    return Math.abs(minutes) < 60
      ? relative.format(minutes, "minute")
      : Math.abs(minutes) < 1440
        ? relative.format(Math.round(minutes / 60), "hour")
        : relative.format(Math.round(minutes / 1440), "day");
  }
  return (
    <>
      <label className="cv-search">
        <Icon name="search" />
        <input
          aria-label={t("canvas.search")}
          placeholder={t("canvas.search")}
          value={search}
          onChange={(e) => setSearch(e.target.value)}
        />
      </label>
      <div className="cv-list">
        {visible.map((p) => (
          <div key={p.projectId} className="cv-row" data-selected={p.projectId === selected}>
            {editing === p.projectId ? (
              <form
                onSubmit={async (e) => {
                  e.preventDefault();
                  await rename(p, String(new FormData(e.currentTarget).get("name")).trim());
                  setEditing("");
                }}
              >
                <input
                  name="name"
                  autoFocus
                  required
                  maxLength={80}
                  aria-label={t("canvas.name")}
                  defaultValue={projectName(p, t)}
                  onKeyDown={(e) => {
                    if (e.key === "Escape") setEditing("");
                  }}
                />
                <button>{t("canvas.confirm")}</button>
              </form>
            ) : (
              <>
                <button className="cv-project-link" onClick={() => open(p.projectId)}>
                  <Cover project={p} preview={preview} />
                  <span>
                    <b>{projectName(p, t)}</b>
                    <small>
                      {t("canvas.nodes", { count: p.nodeCount })} · {age(p.updatedAt)}
                    </small>
                  </span>
                </button>
                <span className="cv-row-actions">
                  <button
                    aria-label={t("canvas.rename")}
                    data-tip={t("canvas.rename")}
                    onClick={() => setEditing(p.projectId)}
                  >
                    <Icon name="pencil" />
                  </button>
                  <button
                    aria-label={t("canvas.remove")}
                    data-tip={t("canvas.remove")}
                    onClick={() => remove(p)}
                  >
                    <Icon name="trash" />
                  </button>
                </span>
              </>
            )}
          </div>
        ))}
        {search && !visible.length && <small>{t("canvas.noMatches")}</small>}
      </div>
    </>
  );
}
