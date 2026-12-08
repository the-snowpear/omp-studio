import { useId, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { StudioClient } from "@omp-studio/client-contract";
import { useSurfaceDocument } from "../dock/SurfaceContext";
import { hostErrorMessage, waitReceipt } from "../hostError";
import { useI18n } from "../i18n";
import { Icon } from "../icons";
import { usePreviewMode } from "../preview/PreviewContext";
import { invalidateRuntimeSkills } from "./runtimeSkills";
import "./managedSkills.css";

export function ForgetSkillDialog({ name, client, sessionId, onForgot, onCancel }: {
  name: string;
  client: StudioClient;
  sessionId?: string | null | undefined;
  onForgot: () => void;
  onCancel: () => void;
}) {
  const { t } = useI18n();
  const { preview, marks } = usePreviewMode();
  const doc = useSurfaceDocument();
  const titleId = useId();
  const descriptionId = useId();
  const cancel = useRef<HTMLButtonElement>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>();
  useLayoutEffect(() => {
    const previous = doc.activeElement as HTMLElement | null;
    cancel.current?.focus();
    return () => { if (previous?.isConnected) previous.focus(); };
  }, [doc]);

  const forget = async () => {
    setBusy(true);
    setError(undefined);
    try {
      if (!preview) {
        const handle = await client.command("skills.managed.delete", { sessionId: sessionId!, name });
        await waitReceipt(client, handle.requestId);
        invalidateRuntimeSkills(client);
      }
      onForgot();
      onCancel();
    } catch (error) {
      setError(error);
    } finally {
      setBusy(false);
    }
  };

  return createPortal(
    <div className="modal-backdrop" onMouseDown={busy ? undefined : onCancel}>
      <section className="modal managed-skill-confirm" role="dialog" aria-modal="true" aria-labelledby={titleId} aria-describedby={descriptionId}
        onMouseDown={event => event.stopPropagation()} onKeyDown={event => {
          if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); if (!busy) onCancel(); }
          if (event.key === "Tab") {
            const controls = event.currentTarget.querySelectorAll<HTMLButtonElement>("button:enabled");
            const first = controls[0];
            const last = controls[controls.length - 1];
            if (!first || !last) event.preventDefault();
            else if (event.shiftKey && doc.activeElement === first) { event.preventDefault(); last.focus(); }
            else if (!event.shiftKey && doc.activeElement === last) { event.preventDefault(); first.focus(); }
          }
        }}>
        <div className="msc-head">
          <span className="msc-icon" aria-hidden="true"><Icon name="trash" /></span>
          <div className="msc-copy">
            <h2 id={titleId}>{t("skills.forgetTitle")}</h2>
            <p id={descriptionId}>{t("skills.forgetDescription", { name })}</p>
          </div>
        </div>
        {preview && marks ? <p className="msc-note">{t("skills.forgetDemo")}</p> : null}
        {!preview && !sessionId ? <p className="msc-note">{t("skills.forgetUnavailable")}</p> : null}
        {error !== undefined ? <p className="msc-error" role="alert">{hostErrorMessage(error, t("skills.forgetFailed"))}</p> : null}
        <div className="dk-actions">
          <button ref={cancel} className="btn outline" type="button" disabled={busy} onClick={onCancel}>{t("common.cancel")}</button>
          <button className="btn danger solid" type="button" disabled={busy || (!preview && !sessionId)} onClick={() => void forget()}><Icon name="trash" extra="xs" />{t(busy ? "skills.forgetting" : "skills.forget")}</button>
        </div>
      </section>
    </div>, doc.body,
  );
}
