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
  const { t, resolvedLanguage } = useI18n();
  const zh = resolvedLanguage === "zh";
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
    catch (cause) { setError(hostErrorMessage(cause, zh ? "分叉失败" : "Could not fork this chat")); setBusy(false); }
  };
  return createPortal(<dialog ref={dialog} className="chat-project-dialog" aria-labelledby={id}
    onCancel={event => { event.preventDefault(); if (!busy) onClose(); }}>
    <form onSubmit={event => { event.preventDefault(); void submit(); }}>
      <header><Icon name="fork" /><h2 id={id}>{t("pureChat.continue")}</h2></header>
      <p>{zh ? "选择项目，以新的 Agent 会话继续" : "Choose a project to continue in a new Agent session"} · <strong>{title}</strong></p>
      <fieldset disabled={busy}><legend className="sr-only">{t("shell.project")}</legend>
        {projects.map(project => <label key={project.id}>
          <input type="radio" name={id} value={project.id} checked={selected === project.id} onChange={() => setSelected(project.id)} />
          <Icon name="folder" /><span><strong>{project.name}</strong>{project.root && <small>{project.root}</small>}</span>
        </label>)}
      </fieldset>
      {!projects.length && <p>{zh ? "先打开一个本地项目，再将对话分叉到该项目。" : "Open a local project before continuing this chat."}</p>}
      {error && <p role="alert">{error}</p>}
      <footer><button type="button" className="btn outline" disabled={busy} onClick={onClose}>{t("common.cancel")}</button>
        <button type="submit" className="btn primary" disabled={!selected || busy}>{busy ? t("common.loading") : t("shell.forkThread")}</button></footer>
    </form>
  </dialog>, doc.body);
}
