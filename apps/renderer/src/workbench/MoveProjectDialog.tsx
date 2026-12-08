import { useId, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useSurfaceDocument } from "../dock/SurfaceContext";
import { Icon } from "../icons";
import { useI18n } from "../i18n";
import "./moveProject.css";

export function MoveProjectDialog({ root, busy, error, onConfirm, onCancel }: {
  root: string;
  busy: boolean;
  error?: string | undefined;
  onConfirm(destination: string): void;
  onCancel(): void;
}) {
  const { resolvedLanguage } = useI18n();
  const zh = resolvedLanguage === "zh";
  const doc = useSurfaceDocument();
  const id = useId();
  const [destination, setDestination] = useState("");
  const field = useRef<HTMLInputElement>(null);
  const form = useRef<HTMLFormElement>(null);
  useLayoutEffect(() => {
    const previous = doc.activeElement as HTMLElement | null;
    field.current?.focus();
    return () => { if (previous?.isConnected) previous.focus(); };
  }, [doc]);
  useLayoutEffect(() => { if (busy) form.current?.focus(); else if (doc.activeElement === form.current) field.current?.focus(); }, [busy, doc]);

  return createPortal(<div className="modal-backdrop create-project-backdrop" onMouseDown={busy ? undefined : onCancel}>
    <form ref={form} tabIndex={-1} className="modal create-project-modal project-move-dialog" role="dialog"
      aria-modal="true" aria-busy={busy} aria-labelledby={id + "-title"} aria-describedby={id + "-summary"}
      onMouseDown={event => event.stopPropagation()}
      onSubmit={event => { event.preventDefault(); if (!busy && destination.trim()) onConfirm(destination); }}
      onKeyDown={event => {
        if (event.key === "Escape") {
          event.stopPropagation();
          if (!busy) onCancel();
        }
        if (event.key !== "Tab") return;
        const controls = event.currentTarget.querySelectorAll<HTMLElement>("button:enabled, input:enabled");
        const first = controls[0];
        const last = controls[controls.length - 1];
        if (!first || (event.shiftKey ? doc.activeElement === first : doc.activeElement === last)) {
          event.preventDefault();
          (event.shiftKey ? last : first)?.focus();
        }
      }}>
      <div className="create-project-head project-move-head">
        <span className="project-move-icon" aria-hidden="true"><Icon name="folder-open" /></span>
        <div className="project-move-title">
          <h2 id={id + "-title"}>{zh ? "移动项目文件夹" : "Move project folder"}</h2>
          <p id={id + "-summary"} className="create-branch-sub">{zh ? "Studio 会关闭该项目的常驻会话，并将文件夹和会话记录一起迁移。" : "Studio will close the project’s resident sessions and move its folder and session history together."}</p>
        </div>
        <button type="button" className="icon-btn" aria-label={zh ? "关闭" : "Close"} disabled={busy} onClick={onCancel}><Icon name="x" /></button>
      </div>
      <div className="create-project-body">
        <ol className="project-move-route">
          <li className="project-move-stop is-from">
            <span className="project-move-node" aria-hidden="true" />
            <div className="project-move-stop-body">
              <span className="project-move-label">{zh ? "当前位置" : "Current location"}</span>
              <code className="project-move-path">{root}</code>
            </div>
          </li>
          <li className="project-move-stop is-to">
            <span className="project-move-node" aria-hidden="true"><Icon name="arrow-d" extra="xs" /></span>
            <div className="project-move-stop-body">
              <label className="project-move-label" htmlFor={id + "-destination"}>{zh ? "目标文件夹" : "Destination folder"}</label>
              <div className="project-move-input">
                <Icon name="folder" />
                <input id={id + "-destination"} ref={field} value={destination} disabled={busy} autoComplete="off" spellCheck={false}
                  aria-describedby={id + "-hint"} onChange={event => setDestination(event.target.value)} />
              </div>
              <small id={id + "-hint"}><Icon name="info" extra="xs" />{zh ? "输入完整路径。目标文件夹必须尚未创建，且与项目位于同一文件系统。" : "Enter the full path of a new folder on the same filesystem."}</small>
            </div>
          </li>
        </ol>
        {error ? <div className="create-project-error" role="alert"><Icon name="alert" extra="sm" />{error}</div> : null}
      </div>
      <div className="create-project-foot">
        <button type="button" className="btn outline" disabled={busy} onClick={onCancel}>{zh ? "取消" : "Cancel"}</button>
        <button type="submit" className="btn solid primary" disabled={busy || !destination.trim()}>
          {busy ? <span className="spinner" aria-hidden="true" /> : <Icon name="folder" extra="sm" />}
          {busy ? zh ? "正在迁移…" : "Moving…" : zh ? "移动项目" : "Move project"}
        </button>
      </div>
    </form>
  </div>, doc.body);
}
