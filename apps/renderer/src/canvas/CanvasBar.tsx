import { useEffect, useRef, useState, type ReactNode } from "react";
import type { CanvasProject } from "@omp-studio/studio-protocol";
import { useI18n } from "../i18n";
import { Icon } from "../icons";
import { Cover, projectName, useAge } from "./CanvasHome";

/**
 * The canvas owns the window below the title bar, so it draws its own bar:
 * where you are (all canvases › this one), the live status the editor reports
 * into `statusSlot`, and the theme toggle the page header would have held,
 * plus the same trailing home button the conversation topbar ends with.
 * Switching back to chat is the rail's job.
 */
export function CanvasBar({
  project,
  projects,
  preview,
  marks,
  theme,
  setSlot,
  home,
  onHome,
  open,
  create,
  rename,
  onToggleTheme,
}: {
  project: CanvasProject | undefined;
  projects: CanvasProject[];
  preview: boolean;
  marks: boolean;
  theme: "light" | "dark";
  setSlot(node: HTMLElement | null): void;
  home(): void;
  onHome(): void;
  open(id: string): void;
  create(): void;
  rename(p: CanvasProject, name: string): Promise<void>;
  onToggleTheme(): void;
}) {
  const { t } = useI18n();
  const [editing, setEditing] = useState(false);
  return (
    <header className="cnv-bar">
      <nav className="cnv-crumbs" aria-label={t("canvas.where")}>
        {project ? (
          <button type="button" className="cnv-crumb" onClick={home}>
            <Icon name="grip-dots" extra="sm" />
            {t("canvas.allCanvases")}
          </button>
        ) : (
          <span className="cnv-crumb is-here" aria-current="page">
            <Icon name="grip-dots" extra="sm" />
            {t("canvas.allCanvases")}
          </span>
        )}
        {project && (
          <>
            <Icon name="chevron-r" extra="sm" />
            {editing ? (
              <form
                className="cnv-title-edit"
                onSubmit={async (e) => {
                  e.preventDefault();
                  const name = String(new FormData(e.currentTarget).get("name")).trim();
                  if (name && name !== project.name) await rename(project, name);
                  setEditing(false);
                }}
              >
                <input
                  name="name"
                  autoFocus
                  required
                  maxLength={80}
                  aria-label={t("canvas.name")}
                  defaultValue={projectName(project, t)}
                  onFocus={(e) => e.target.select()}
                  onBlur={(e) => e.currentTarget.form?.requestSubmit()}
                  onKeyDown={(e) => {
                    if (e.key === "Escape") setEditing(false);
                  }}
                />
              </form>
            ) : (
              <Switcher
                project={project}
                projects={projects}
                preview={preview}
                open={open}
                create={create}
                rename={() => setEditing(true)}
              />
            )}
          </>
        )}
      </nav>
      <span className="spacer" />
      <div className="cnv-bar-status" ref={setSlot} />
      {preview && marks && <span className="cnv-demo">{t("canvas.preview")}</span>}
      <button
        type="button"
        className="cnv-icon-btn"
        data-tip={t("shell.theme")}
        aria-label={t("shell.toggleTheme")}
        onClick={onToggleTheme}
      >
        <Icon name={theme === "dark" ? "moon" : "light"} />
      </button>
      <button
        type="button"
        className="cnv-icon-btn"
        data-tip={t("nav.home")}
        aria-label={t("nav.home")}
        onClick={onHome}
      >
        <Icon name="home" />
      </button>
    </header>
  );
}

/** The current canvas's name, opening a list of the others. Double-click renames. */
function Switcher({
  project,
  projects,
  preview,
  open,
  create,
  rename,
}: {
  project: CanvasProject;
  projects: CanvasProject[];
  preview: boolean;
  open(id: string): void;
  create(): void;
  rename(): void;
}) {
  const { t } = useI18n();
  const age = useAge();
  const [shown, setShown] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!shown) return;
    const away = (e: PointerEvent) => {
      if (!root.current?.contains(e.target as Node)) setShown(false);
    };
    window.addEventListener("pointerdown", away);
    return () => window.removeEventListener("pointerdown", away);
  }, [shown]);
  return (
    <div className="cnv-picker" ref={root}>
      <button
        type="button"
        className="cnv-switch-btn"
        aria-haspopup="menu"
        aria-expanded={shown}
        data-tip={t("canvas.renameHint")}
        onClick={() => setShown(!shown)}
        onDoubleClick={() => {
          setShown(false);
          rename();
        }}
      >
        <Cover project={project} preview={preview} />
        <b>{projectName(project, t)}</b>
        <Icon name="chevron-d" extra="sm" />
      </button>
      {shown && (
        <div className="cnv-menu" role="menu" onKeyDown={(e) => e.key === "Escape" && setShown(false)}>
          <MenuItem
            onClick={() => {
              setShown(false);
              rename();
            }}
            icon={<Icon name="pencil" extra="sm" />}
          >
            {t("canvas.rename")}
          </MenuItem>
          <MenuItem
            onClick={() => {
              setShown(false);
              create();
            }}
            icon={<Icon name="plus" extra="sm" />}
          >
            {t("canvas.create")}
          </MenuItem>
          <h3>{t("canvas.recent")}</h3>
          <div className="cnv-menu-list">
            {projects.map((p) => (
              <MenuItem
                key={p.projectId}
                current={p.projectId === project.projectId}
                onClick={() => {
                  setShown(false);
                  open(p.projectId);
                }}
                icon={<Cover project={p} preview={preview} />}
              >
                <span>
                  <b>{projectName(p, t)}</b>
                  <small>
                    {t("canvas.nodes", { count: p.nodeCount })} · {age(p.updatedAt)}
                  </small>
                </span>
              </MenuItem>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

function MenuItem({
  icon,
  current,
  onClick,
  children,
}: {
  icon: ReactNode;
  current?: boolean;
  onClick(): void;
  children: ReactNode;
}) {
  return (
    <button type="button" role="menuitem" className="cnv-menu-item" aria-current={current || undefined} onClick={onClick}>
      {icon}
      {children}
      {current && <Icon name="check" extra="sm" />}
    </button>
  );
}
