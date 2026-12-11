import { useId, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useSurfaceDocument } from "../dock/SurfaceContext";
import { hostErrorMessage } from "../hostError";
import { Icon } from "../icons";
import { useI18n } from "../i18n";
import "./continueChat.css";

export function ContinueChatDialog({ title, projects, onConfirm, onClose }: {
  title: string;
  projects: readonly { id: string; name: string; root?: string | undefined }[];
  onConfirm: (project: string) => Promise<void>;
  onClose: () => void;
}) {
  const { t } = useI18n();
  const doc = useSurfaceDocument();
  const id = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  const [selected, setSelected] = useState(projects[0]?.id);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  useLayoutEffect(() => {
    const element = dialog.current!;
    const opener = doc.activeElement as HTMLElement | null;
    element.showModal();
    return () => { element.close(); if (opener?.isConnected) opener.focus(); };
  }, [doc]);
  const submit = async () => {
    if (!selected || busy) return;
    setBusy(true);
    setError("");
    try { await onConfirm(selected); onClose(); }
    catch (cause) { setError(hostErrorMessage(cause, t("pureChat.forkFailed"))); setBusy(false); }
  };
  return createPortal(<dialog ref={dialog} className="chat-project-dialog" aria-labelledby={id} aria-describedby={id + "-hint"}
    aria-busy={busy || undefined}
    onCancel={event => { event.preventDefault(); if (!busy) onClose(); }}>
    <form onSubmit={event => { event.preventDefault(); void submit(); }}>
      <header className="chat-project-head">
        <span className="chat-project-glyph" aria-hidden="true"><Icon name="fork" /></span>
        <div>
          <h2 id={id}>{t("pureChat.continue")}</h2>
          <p id={id + "-hint"}>{t("pureChat.continueHint")}</p>
        </div>
        <button type="button" className="icon-btn" aria-label={t("common.close")} disabled={busy} onClick={onClose}><Icon name="x" /></button>
      </header>
      <div className="chat-project-body">
        <div className="chat-project-source">
          <span className="chat-project-source-icon" aria-hidden="true"><Icon name="message" extra="sm" /></span>
          <span className="chat-project-source-label">{t("pureChat.continueSource")}</span>
          <strong title={title}>{title}</strong>
        </div>
        {projects.length ? <fieldset disabled={busy}><legend className="sr-only">{t("shell.project")}</legend>
          {projects.map((project, index) => <label key={project.id} className="chat-project-option"
            style={{ ["--beat" as string]: Math.min(index, 8) }}
            onDoubleClick={() => { setSelected(project.id); void submit(); }}>
            <input type="radio" name={id} value={project.id} checked={selected === project.id} onChange={() => setSelected(project.id)} />
            <span className="chat-project-folder" aria-hidden="true"><Icon name="folder" /></span>
            <span className="chat-project-text"><strong>{project.name}</strong>{project.root && <small>{project.root}</small>}</span>
            <span className="chat-project-check" aria-hidden="true"><Icon name="check" extra="sm" /></span>
          </label>)}
        </fieldset> : <p className="chat-project-empty"><Icon name="folder-open" />{t("pureChat.noProjects")}</p>}
        {error && <p className="chat-project-error" role="alert"><Icon name="alert-c" extra="sm" />{error}</p>}
      </div>
      <footer className="chat-project-foot">
        <button type="button" className="btn outline" disabled={busy} onClick={onClose}>{t("common.cancel")}</button>
        <button type="submit" className="btn primary" disabled={!selected || busy}>
          {busy ? <span className="spinner" aria-hidden="true" /> : <Icon name="fork" extra="sm" />}
          {busy ? t("common.loading") : t("shell.forkThread")}
        </button>
      </footer>
    </form>
  </dialog>, doc.body);
}
