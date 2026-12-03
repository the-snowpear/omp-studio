import { useEffect, useRef, useState } from "react";
import type { CanvasDocument, CanvasProject } from "@omp-studio/studio-protocol";
import type { StudioClient } from "@omp-studio/client-contract";
import { useI18n } from "../i18n";
import { Icon } from "../icons";
import { usePreviewMode } from "../preview/PreviewContext";
import { hostErrorMessage } from "../hostError";
import { takeCanvasIntent } from "../pageIntents";
import { CanvasBar } from "./CanvasBar";
import { CanvasDialog } from "./CanvasDialog";
import { CanvasEditor } from "./CanvasEditor";
import { CanvasHome, projectName } from "./CanvasHome";
import { useCanvasProjects } from "./useCanvasProjects";
import "./canvas.css";

type Props = {
  client: StudioClient;
  runtimeAvailable: boolean;
  theme: "light" | "dark";
  onToggleTheme(): void;
  onHome(): void;
};
export default function CanvasWorkspace(props: Props) {
  const { preview } = usePreviewMode();
  return <Workspace key={String(preview)} {...props} preview={preview} />;
}
function Workspace({ client, preview, runtimeAvailable, theme, onToggleTheme, onHome }: Props & { preview: boolean }) {
  const { t } = useI18n(),
    { marks } = usePreviewMode();
  const { projects, repository, unavailable, update, forget } = useCanvasProjects(client, preview);
  const memory = `omp.canvas.selected.${preview ? "preview" : "local"}`;
  const [selected, setSelected] = useState<string | null>(() => sessionStorage.getItem(memory));
  const [entry, setEntry] = useState<{ project: CanvasProject; document: CanvasDocument }>();
  const [error, setError] = useState<unknown>();
  const [slot, setSlot] = useState<HTMLElement | null>(null);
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
  const rename = async (p: CanvasProject, name: string) => {
    try {
      update(await repository.rename(p.projectId, name));
    } catch (e) {
      setError(e);
    }
  };
  const current = projects?.find((p) => p.projectId === selected);
  const message = error ? hostErrorMessage(error, t("canvas.error")) : "";
  const ready = current && entry && entry.project.projectId === selected ? { current, entry } : undefined;
  const editing = !!ready;
  return (
    <section className="cnv-studio" data-view={editing ? "editor" : "home"}>
      <CanvasBar
        project={current}
        projects={projects ?? []}
        preview={preview}
        marks={marks}
        theme={theme}
        setSlot={setSlot}
        home={() => open(null)}
        onHome={onHome}
        open={open}
        create={() => setDialog({ kind: "create" })}
        rename={rename}
        onToggleTheme={onToggleTheme}
      />
      {message && !dialog && (
        <div className="cnv-banner" role="alert">
          <Icon name="alert" extra="sm" />
          {message}
          <button type="button" className="cnv-icon-btn" aria-label={t("canvas.close")} onClick={() => setError(undefined)}>
            <Icon name="x" extra="sm" />
          </button>
        </div>
      )}
      <div className="cnv-stage">
        {ready ? (
          <CanvasEditor
            key={ready.current.projectId}
            client={client}
            project={ready.current}
            initial={ready.entry.document}
            repository={repository}
            saved={update}
            runtimeAvailable={runtimeAvailable}
            statusSlot={slot}
          />
        ) : unavailable ? (
          <div className="cnv-state-page">
            <span className="cnv-orb is-quiet" aria-hidden="true">
              <Icon name="canvas" />
            </span>
            <h2>{t("canvas.unavailable")}</h2>
            <p>{hostErrorMessage(unavailable, t("canvas.unavailable"))}</p>
          </div>
        ) : !available || current ? (
          <div className="cnv-state-page" aria-busy="true">
            <span className="cnv-spinner is-large" aria-hidden="true" />
            <p>{t("canvas.loading")}</p>
          </div>
        ) : (
          <CanvasHome
            projects={projects ?? []}
            preview={preview}
            disabled={!available}
            open={open}
            create={() => setDialog({ kind: "create" })}
            rename={rename}
            remove={(project) => setDialog({ kind: "delete", project })}
          />
        )}
      </div>
      {dialog && (
        <CanvasDialog
          title={t(dialog.kind === "create" ? "canvas.create" : "canvas.remove")}
          icon={dialog.kind === "create" ? "canvas" : "trash"}
          {...(dialog.kind === "delete" ? { tone: "danger" as const } : {})}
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
              <label className="cnv-field">
                <span>{t("canvas.name")}</span>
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
                <p className="cnv-dialog-lead">
                  <strong>{projectName(dialog.project, t)}</strong>
                  {t("canvas.removeHint")}
                </p>
                <label className="cnv-check">
                  <input name="assets" type="checkbox" className="cnv-switch" />
                  {t("canvas.removeAssets")}
                </label>
              </>
            )}
            {message && <p role="alert" className="cnv-gen-error">{message}</p>}
            <footer>
              <button type="button" className="cnv-ghost" onClick={() => setDialog(undefined)} disabled={busy}>
                {t("canvas.cancel")}
              </button>
              <button className={dialog.kind === "delete" ? "cnv-danger" : "cnv-run"} disabled={busy}>
                {busy && <span className="cnv-spinner" aria-hidden="true" />}
                {t(dialog.kind === "create" ? "canvas.create" : "canvas.remove")}
              </button>
            </footer>
          </form>
        </CanvasDialog>
      )}
    </section>
  );
}
