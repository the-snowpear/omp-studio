import { useEffect, useRef, useState } from "react";
import type { CanvasDocument, CanvasProject } from "@omp-studio/studio-protocol";
import type { StudioClient } from "@omp-studio/client-contract";
import { useI18n } from "../i18n";
import { Icon } from "../icons";
import { usePreviewMode } from "../preview/PreviewContext";
import { hostErrorMessage } from "../hostError";
import { takeCanvasIntent } from "../pageIntents";
import { CanvasProjectList, Cover, projectName } from "./CanvasProjectList";
import { CanvasDialog } from "./CanvasDialog";
import { CanvasEditor } from "./CanvasEditor";
import { useCanvasProjects } from "./useCanvasProjects";
import "./canvas.css";

type Props = { client: StudioClient; runtimeAvailable: boolean };
export default function CanvasWorkspace(props: Props) {
  const { preview } = usePreviewMode();
  return <Workspace key={String(preview)} {...props} preview={preview} />;
}
function Workspace({ client, preview, runtimeAvailable }: Props & { preview: boolean }) {
  const { t } = useI18n(),
    { marks } = usePreviewMode();
  const { projects, repository, unavailable, update, forget } = useCanvasProjects(client, preview);
  const memory = `omp.canvas.selected.${preview ? "preview" : "local"}`;
  const [selected, setSelected] = useState<string | null>(() => sessionStorage.getItem(memory));
  const [entry, setEntry] = useState<{ project: CanvasProject; document: CanvasDocument }>();
  const [collapsed, setCollapsed] = useState(() => window.innerWidth < 760),
    [error, setError] = useState<unknown>();
  const [dialog, setDialog] = useState<
    { kind: "create"; seeds?: string[] } | { kind: "delete"; project: CanvasProject }
  >();
  const [busy, setBusy] = useState(false),
    lock = useRef(false);
  const open = (id: string | null) => {
    setSelected(id);
    setError(undefined);
    if (id) sessionStorage.setItem(memory, id);
    else sessionStorage.removeItem(memory);
  };
  const available = projects !== undefined;
  useEffect(() => {
    if (!available) return;
    const consume = () => {
      const intent = takeCanvasIntent();
      if (!intent) return;
      if (intent.seedArtifactIds === undefined) {
        setDialog({ kind: "create" });
        return;
      }
      void repository.create(t("canvas.untitled"), intent.seedArtifactIds).then((p) => {
        update(p);
        open(p.projectId);
      }, setError);
    };
    consume();
    window.addEventListener("omp-canvas-intent", consume);
    return () => window.removeEventListener("omp-canvas-intent", consume);
  }, [available, repository, t]);
  const exists = projects?.some((p) => p.projectId === selected);
  useEffect(() => {
    let current = true;
    if (!selected || !exists) {
      setEntry(undefined);
      return;
    }
    repository.read(selected).then(
      (value) => {
        if (current) setEntry(value);
      },
      (e) => {
        if (current) setError(e);
      },
    );
    return () => {
      current = false;
    };
  }, [selected, exists, repository]);
  async function submit(form: FormData) {
    if (lock.current || !dialog) return;
    lock.current = true;
    setBusy(true);
    try {
      if (dialog.kind === "create") {
        const p = await repository.create(String(form.get("name")).trim(), dialog.seeds);
        update(p);
        open(p.projectId);
      } else {
        const id = dialog.project.projectId;
        await repository.delete(id, form.has("assets"));
        forget(id);
        if (selected === id) open(null);
      }
      setDialog(undefined);
    } catch (e) {
      setError(e);
    } finally {
      lock.current = false;
      setBusy(false);
    }
  }
  const current = projects?.find((p) => p.projectId === selected);
  const newButton = (
    <button className="cv-primary" disabled={!available} onClick={() => setDialog({ kind: "create" })}>
      <Icon name="plus" />
      {t("canvas.create")}
    </button>
  );
  const message = error ? hostErrorMessage(error, t("canvas.error")) : "";
  return (
    <section className="cv-workspace" data-collapsed={collapsed}>
      {!collapsed && (
        <aside className="cv-sidebar">
          <header>
            <b>{t("canvas.projects")}</b>
            <button
              className="icon-btn"
              aria-label={t("canvas.hideProjects")}
              onClick={() => setCollapsed(true)}
            >
              <Icon name="chevron-l" />
            </button>
          </header>
          {newButton}
          <CanvasProjectList
            rows={projects ?? []}
            selected={selected}
            preview={preview}
            open={open}
            rename={async (p, name) => {
              try {
                update(await repository.rename(p.projectId, name));
              } catch (e) {
                setError(e);
              }
            }}
            remove={(project) => setDialog({ kind: "delete", project })}
          />
        </aside>
      )}
      <main className="cv-main">
        <header className="cv-head">
          {collapsed && (
            <button
              className="icon-btn"
              aria-label={t("canvas.showProjects")}
              onClick={() => setCollapsed(false)}
            >
              <Icon name="panel" />
            </button>
          )}
          <button className="cv-crumb" onClick={() => open(null)}>
            <Icon name="canvas" />
            {t("nav.canvas")}
          </button>
          {current && (
            <>
              <Icon name="chevron-r" />
              <b>{projectName(current, t)}</b>
            </>
          )}
          {preview && marks && <small>{t("canvas.preview")}</small>}
        </header>
        {message && !dialog && (
          <div className="cv-notice" role="alert">
            {message}
          </div>
        )}
        {current && entry?.project.projectId === selected ? (
          <CanvasEditor
            key={current.projectId}
            client={client}
            project={current}
            initial={entry.document}
            repository={repository}
            saved={update}
            runtimeAvailable={runtimeAvailable}
          />
        ) : (
          <section className="cv-landing">
            {unavailable ? (
              <>
                <Icon name="canvas" />
                <h2>{t("canvas.unavailable")}</h2>
                <p>{hostErrorMessage(unavailable, t("canvas.unavailable"))}</p>
              </>
            ) : !available || current ? (
              <p>{t("canvas.loading")}</p>
            ) : (
              <>
                <h1>{t("canvas.recent")}</h1>
                {projects?.length ? (
                  <div className="cv-gallery">
                    {projects.map((p) => (
                      <button key={p.projectId} onClick={() => open(p.projectId)}>
                        <Cover project={p} preview={preview} />
                        <b>{projectName(p, t)}</b>
                        <small>{t("canvas.nodes", { count: p.nodeCount })}</small>
                      </button>
                    ))}
                  </div>
                ) : (
                  <div className="cv-empty">
                    <Icon name="canvas" />
                    <h2>{t("canvas.empty")}</h2>
                    <p>{t("canvas.emptyHint")}</p>
                    {newButton}
                  </div>
                )}
              </>
            )}
          </section>
        )}
      </main>
      {dialog && (
        <CanvasDialog
          title={t(`canvas.${dialog.kind === "create" ? "create" : "remove"}`)}
          close={() => {
            if (!busy) setDialog(undefined);
          }}
        >
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void submit(new FormData(e.currentTarget));
            }}
          >
            {dialog.kind === "create" ? (
              <label>
                {t("canvas.name")}
                <input
                  name="name"
                  defaultValue={t("canvas.untitled")}
                  autoFocus
                  onFocus={(e) => e.target.select()}
                  maxLength={80}
                  required
                />
              </label>
            ) : (
              <>
                <strong>{projectName(dialog.project, t)}</strong>
                <p>{t("canvas.removeHint")}</p>
                <label className="cv-check">
                  <input name="assets" type="checkbox" />
                  {t("canvas.removeAssets")}
                </label>
              </>
            )}
            {message && <p role="alert">{message}</p>}
            <footer>
              <button type="button" onClick={() => setDialog(undefined)} disabled={busy}>
                {t("canvas.cancel")}
              </button>
              <button className="cv-primary" disabled={busy}>
                {t(dialog.kind === "create" ? "canvas.create" : "canvas.remove")}
              </button>
            </footer>
          </form>
        </CanvasDialog>
      )}
    </section>
  );
}
