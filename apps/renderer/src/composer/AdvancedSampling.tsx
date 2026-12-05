import { useEffect, useRef, useState } from "react";
import type { StudioClient } from "@omp-studio/client-contract";
import type { SamplingParameter, SamplingReadModel } from "@omp-studio/studio-protocol";
import { useI18n } from "../i18n";
import { hostErrorMessage, waitReceipt } from "../hostError";
import { usePreviewMode } from "../preview/PreviewContext";
import { PREVIEW_SAMPLING } from "../preview/sessionOptionsPreview";
import "./advancedSampling.css";

const PARAMETERS: readonly SamplingParameter[] = ["temperature", "topP", "topK"];

export function AdvancedSampling({ client, sessionId, modelSelector, preview, can }: {
  client: StudioClient;
  sessionId?: string | undefined;
  modelSelector?: string | undefined;
  preview: boolean;
  can: (kind: string) => boolean;
}) {
  const { t } = useI18n();
  const { marks } = usePreviewMode();
  const [open, setOpen] = useState(false);
  const [model, setModel] = useState<SamplingReadModel>();
  const [drafts, setDrafts] = useState<Partial<Record<SamplingParameter, string>>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>();
  const epoch = useRef(0);
  const lock = useRef(false);
  const readable = preview || !!sessionId && can("session.sampling.get");
  const writable = preview || !!sessionId && can("session.sampling.set");
  useEffect(() => {
    epoch.current++;
    lock.current = false;
    setBusy(false); setError(undefined); setDrafts({});
    setModel(preview ? PREVIEW_SAMPLING : undefined);
    return () => { epoch.current++; };
  }, [client, sessionId, preview]);
  useEffect(() => {
    if (!open || !readable || preview) return;
    let active = true;
    const current = epoch.current;
    void (async () => {
      const accepted = await client.command("session.sampling.get", { sessionId: sessionId! });
      const response = await waitReceipt<{ result: SamplingReadModel }>(client, accepted.requestId);
      if (active && current === epoch.current) { setModel(response.result); setError(undefined); }
    })().catch(cause => { if (active && current === epoch.current) setError(cause); });
    return () => { active = false; };
  }, [client, sessionId, modelSelector, open, readable, preview]);

  async function save(parameter: SamplingParameter, value: number | null) {
    if (lock.current || !writable) return;
    lock.current = true; setBusy(true); setError(undefined);
    const current = ++epoch.current;
    try {
      let next: SamplingReadModel;
      if (preview) next = { ...model!, [parameter]: { ...model![parameter], authored: value, effective: value ?? model![parameter].inherited } };
      else {
        const accepted = await client.command("session.sampling.set", { sessionId: sessionId!, parameter, value });
        next = (await waitReceipt<{ result: SamplingReadModel }>(client, accepted.requestId)).result;
      }
      if (current === epoch.current) {
        setModel(next);
        setDrafts(before => { const after = { ...before }; delete after[parameter]; return after; });
      }
    } catch (cause) { if (current === epoch.current) setError(cause); }
    finally { if (current === epoch.current) { lock.current = false; setBusy(false); } }
  }
  const display = (value: number | null) => value === null ? (t("sampling.providerDefault")) : String(value);
  return <details className="advanced-sampling" open={open} onToggle={event => setOpen(event.currentTarget.open)}>
    <summary>{t("sampling.title")}{preview && marks ? <span className="chip gray xs">{t("sampling.demo")}</span> : null}</summary>
    {open ? <div className="sampling-body">
      <p className="small muted">{t("sampling.description")}</p>
      {!readable ? <p className="small muted">{t("sampling.unavailable")}</p> : !model && !error ? <p role="status">{t("sampling.loading")}</p> : null}
      {error !== undefined ? <p role="alert">{hostErrorMessage(error, t("sampling.failed"))}</p> : null}
      {model ? PARAMETERS.map(parameter => {
        const row = model[parameter];
        const draft = drafts[parameter];
        return <form className="sampling-row" key={parameter} onSubmit={event => { event.preventDefault(); if (draft !== undefined) void save(parameter, draft === "" ? null : Number(draft)); }}>
          <label className="sampling-label">{parameter}<input className="input" type="number" step={parameter === "topK" ? "1" : "any"} aria-label={parameter} value={draft ?? (row.authored === null ? "" : String(row.authored))} placeholder={display(row.inherited)} onChange={event => setDrafts(before => ({ ...before, [parameter]: event.target.value }))} disabled={busy || !writable} /></label>
          <div className="sampling-values">
            <span className="chip gray xs">{t("sampling.authored")}: {row.authored === null ? (t("sampling.unset")) : display(row.authored)}</span>
            <span className="chip blue xs">{t("sampling.effective")}: {display(row.effective)}</span>
            <span className="chip gray xs">{t("sampling.inherited")}: {display(row.inherited)}</span>
          </div>
          <div className="sampling-actions"><button className="btn small primary" disabled={busy || !writable || draft === undefined}>{t("sampling.apply")}</button><button className="btn small ghost" type="button" aria-label={t("sampling.resetParameter", { parameter })} disabled={busy || !writable || row.authored === null} onClick={() => void save(parameter, null)}>{t("sampling.reset")}</button></div>
        </form>;
      }) : null}
    </div> : null}
  </details>;
}
