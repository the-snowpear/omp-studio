import { useState, type CSSProperties, type PointerEvent } from "react";
import type { CanvasProject } from "@omp-studio/studio-protocol";
import { useI18n } from "../i18n";
import { Icon } from "../icons";
import { artifactUrl } from "../media/artifactUrl";
import { canvasPreviewUrl } from "../preview/canvasPreview";

export function projectName(p: CanvasProject, t: (key: string) => string) {
  return (p.projectId === "poster" || p.projectId === "storyboard") && p.name === `@${p.projectId}`
    ? t(`canvas.${p.projectId}`)
    : p.name;
}

/** "3 minutes ago" in the current language. */
export function useAge() {
  const { resolvedLanguage } = useI18n();
  const relative = new Intl.RelativeTimeFormat(resolvedLanguage, { numeric: "auto" });
  return (time: string) => {
    const minutes = Math.min(0, Math.round((Date.parse(time) - Date.now()) / 60000));
    return Math.abs(minutes) < 60
      ? relative.format(minutes, "minute")
      : Math.abs(minutes) < 1440
        ? relative.format(Math.round(minutes / 60), "hour")
        : relative.format(Math.round(minutes / 1440), "day");
  };
}

const HUES = [
  "var(--accent)",
  "var(--tint-cyan)",
  "var(--tint-pink)",
  "var(--tint-teal)",
  "var(--tint-orange)",
  "var(--tint-indigo)",
  "var(--tint-rose)",
  "var(--tint-blue)",
];
function hues(seed: string) {
  let h = 0;
  for (let i = 0; i < seed.length; i++) h = (h * 31 + seed.charCodeAt(i)) >>> 0;
  return [HUES[h % HUES.length]!, HUES[(h >>> 4) % HUES.length]!, (h % 360) as number];
}

/** A project's cover: its first image, or a gradient drawn from its id, so
 *  every canvas is recognisable before it has any pictures. */
export function Cover({ project, preview }: { project: CanvasProject; preview: boolean }) {
  const [a, b, angle] = hues(project.projectId);
  return (
    <span className="cnv-cover" style={{ "--c1": a, "--c2": b, "--a": `${angle}deg` } as CSSProperties}>
      {project.coverArtifactId ? (
        <img alt="" loading="lazy" src={preview ? canvasPreviewUrl("image") : artifactUrl(project.coverArtifactId)} />
      ) : (
        <span className="cnv-cover-art" aria-hidden="true">
          <i />
          <i />
          <i />
        </span>
      )}
    </span>
  );
}

/** The sheen on a hovered card follows the pointer. */
function track(e: PointerEvent<HTMLElement>) {
  const r = e.currentTarget.getBoundingClientRect();
  e.currentTarget.style.setProperty("--sx", `${((e.clientX - r.left) / r.width) * 100}%`);
  e.currentTarget.style.setProperty("--sy", `${((e.clientY - r.top) / r.height) * 100}%`);
}

export function CanvasHome({
  projects,
  preview,
  disabled,
  open,
  create,
  rename,
  remove,
}: {
  projects: CanvasProject[];
  preview: boolean;
  disabled: boolean;
  open(id: string): void;
  create(): void;
  rename(p: CanvasProject, name: string): Promise<void>;
  remove(p: CanvasProject): void;
}) {
  const { t } = useI18n();
  const age = useAge();
  const [search, setSearch] = useState(""),
    [editing, setEditing] = useState("");
  const q = search.trim().toLowerCase();
  const visible = q ? projects.filter((p) => projectName(p, t).toLowerCase().includes(q)) : projects;
  return (
    <section className="cnv-home">
      <div className="cnv-home-glow" aria-hidden="true" />
      <header className="cnv-home-head">
        <div>
          <h1>{t("canvas.projects")}</h1>
          <p>{t("canvas.homeHint")}</p>
        </div>
        <label className="cnv-search">
          <Icon name="search" extra="sm" />
          <input
            aria-label={t("canvas.search")}
            placeholder={t("canvas.search")}
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
        </label>
      </header>
      <div className="cnv-gallery">
        {!q && (
          <button type="button" className="cnv-card cnv-card-new" disabled={disabled} onClick={create} style={{ "--i": 0 } as CSSProperties}>
            <span className="cnv-card-new-art" aria-hidden="true">
              <span className="cnv-orb">
                <Icon name="plus" />
              </span>
            </span>
            <b>{t("canvas.create")}</b>
            <small>{t("canvas.emptyHint")}</small>
          </button>
        )}
        {visible.map((p, i) => (
          <article
            key={p.projectId}
            className="cnv-card"
            style={{ "--i": Math.min(i + 1, 10) } as CSSProperties}
            onPointerMove={track}
          >
            {editing === p.projectId ? (
              <form
                className="cnv-card-rename"
                onSubmit={async (e) => {
                  e.preventDefault();
                  const name = String(new FormData(e.currentTarget).get("name")).trim();
                  if (name) await rename(p, name);
                  setEditing("");
                }}
              >
                <Cover project={p} preview={preview} />
                <input
                  name="name"
                  autoFocus
                  required
                  maxLength={80}
                  aria-label={t("canvas.name")}
                  defaultValue={projectName(p, t)}
                  onFocus={(e) => e.target.select()}
                  onBlur={(e) => e.currentTarget.form?.requestSubmit()}
                  onKeyDown={(e) => {
                    if (e.key === "Escape") setEditing("");
                  }}
                />
              </form>
            ) : (
              <button type="button" className="cnv-card-open" onClick={() => open(p.projectId)}>
                <Cover project={p} preview={preview} />
                <b>{projectName(p, t)}</b>
                <small>
                  {t("canvas.nodes", { count: p.nodeCount })} · {age(p.updatedAt)}
                </small>
              </button>
            )}
            {editing !== p.projectId && (
              <span className="cnv-card-actions">
                <button
                  type="button"
                  aria-label={t("canvas.rename")}
                  data-tip={t("canvas.rename")}
                  onClick={() => setEditing(p.projectId)}
                >
                  <Icon name="pencil" extra="sm" />
                </button>
                <button
                  type="button"
                  className="cnv-quick-danger"
                  aria-label={t("canvas.remove")}
                  data-tip={t("canvas.remove")}
                  onClick={() => remove(p)}
                >
                  <Icon name="trash" extra="sm" />
                </button>
              </span>
            )}
          </article>
        ))}
      </div>
      {q && !visible.length && <p className="cnv-home-none">{t("canvas.noMatches")}</p>}
    </section>
  );
}
