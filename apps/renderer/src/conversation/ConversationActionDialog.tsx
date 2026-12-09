import { useId, useLayoutEffect, useRef, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { useSurfaceDocument } from "../dock/SurfaceContext";
import { useI18n } from "../i18n";
import { Icon } from "../icons";
import "./conversationTree.css";

/** Shared Studio modal shell. Choices remain mounted when the locale changes. */
export function ConversationActionDialog({ kind, title, summary, busy, submitting, children, footer, onCancel }: {
  kind: "rewind" | "fork"; title: string; summary: string; busy: boolean; submitting: { readonly current: boolean };
  children: ReactNode; footer: ReactNode; onCancel: () => void;
}) {
  const { t } = useI18n();
  const doc = useSurfaceDocument();
  const id = useId();
  const ref = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    const opener = doc.activeElement as HTMLElement | null;
    const scope = opener?.closest("[data-conversation-owner]") ?? doc;
    ref.current?.focus();
    return () => {
      if (!submitting.current && opener?.isConnected) { opener.focus(); return; }
      // Successful forks may leave the opener in a different MDI window. Do not
      // raise that old window again while the destination is mounting.
      queueMicrotask(() => {
        const local = scope.querySelector<HTMLElement>('[contenteditable="true"], .convo-scroll[tabindex]');
        const active = doc.querySelector<HTMLElement>('.is-active-window [contenteditable="true"]') ?? doc.querySelector<HTMLElement>('.is-active-window[tabindex]');
        const next = active ?? (local?.isConnected ? local : doc.querySelector<HTMLElement>('[contenteditable="true"]'));
        next?.focus();
      });
    };
  }, [doc]);
  return createPortal(<div className="modal-backdrop create-project-backdrop" role="presentation" onMouseDown={busy ? undefined : onCancel}>
    <section ref={ref} tabIndex={-1} role="dialog" aria-modal="true" aria-labelledby={`${id}-title`} aria-describedby={`${id}-summary`} aria-busy={busy}
      className="modal create-project-modal create-branch-modal conversation-action-dialog" data-tree-dialog={kind}
      onMouseDown={event => event.stopPropagation()} onKeyDown={event => {
        if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); if (!busy) onCancel(); }
        if (event.key !== "Tab") return;
        const controls = [...event.currentTarget.querySelectorAll<HTMLElement>('button:enabled, input:enabled:not([type="radio"]), input[type="radio"]:enabled:checked, [tabindex="0"]')];
        const first = controls[0], last = controls.at(-1);
        if (!first || !last) event.preventDefault();
        else if (event.shiftKey && (doc.activeElement === first || doc.activeElement === ref.current)) { event.preventDefault(); last.focus(); }
        else if (!event.shiftKey && (doc.activeElement === last || doc.activeElement === ref.current)) { event.preventDefault(); first.focus(); }
      }}>
      <div className="create-project-head"><div>
        <span className="create-project-kicker">{t(`conversationTree.${kind}Kicker`)}</span>
        <h2 id={`${id}-title`}>{title}</h2><p className="create-branch-sub" id={`${id}-summary`}>{summary}</p>
      </div><button type="button" className="icon-btn" disabled={busy} aria-label={t("common.close")} onClick={onCancel}><Icon name="x" /></button></div>
      <div className="create-project-body conversation-action-body">{children}</div>
      <div className="create-project-foot"><button type="button" className="btn outline" disabled={busy} onClick={onCancel}>{t("common.cancel")}</button>{footer}</div>
    </section>
  </div>, doc.body);
}
