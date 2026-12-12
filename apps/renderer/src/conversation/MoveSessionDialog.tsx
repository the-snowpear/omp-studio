import { useState } from "react";
import type { StudioClient } from "@omp-studio/client-contract";
import { Icon } from "../icons";
import { useI18n } from "../i18n";
import { hostErrorMessage, waitReceipt } from "../hostError";
import { R195Dialog } from "../client/R195Dialog";
import { DemoMark, UpgradeNotice, useRuntime195 } from "../client/Runtime195Context";

type MoveResult = { moved: true; cwd: string; silent: boolean };

/**
 * `/move` and `/cd`: moves the session's working directory with `session.move`.
 * The desktop shell offers its native folder picker; the web build (no
 * `pickDirectory`) asks for a typed path instead.
 */
export function MoveSessionDialog({ client, sessionId, currentCwd, initialPath = "", preview, marks, onClose, onMoved }: {
  client: StudioClient;
  sessionId: string | undefined;
  currentCwd?: string | undefined;
  initialPath?: string;
  preview: boolean;
  marks: boolean;
  onClose: () => void;
  onMoved: (cwd: string, silent: boolean) => void;
}) {
  const { t } = useI18n();
  const runtime = useRuntime195();
  const supported = preview || runtime.has("session.move");
  const picker = typeof window !== "undefined" ? window.ompStudioChrome?.pickDirectory : undefined;
  const [path, setPath] = useState(initialPath);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const target = path.trim();
  const same = currentCwd !== undefined && target.replace(/[\\/]+$/u, "") === currentCwd.replace(/[\\/]+$/u, "");

  const browse = async () => {
    if (!picker) return;
    try { const chosen = await picker(); if (chosen) { setPath(chosen); setError(""); } }
    catch (cause) { setError(hostErrorMessage(cause, t("r195.move.pickFailed"))); }
  };
  const submit = async () => {
    if (!target || same || busy) return;
    if (preview) { onMoved(target, false); onClose(); return; }
    if (!sessionId) return;
    setBusy(true); setError("");
    try {
      const handle = await client.command("session.move", { sessionId, targetPath: target });
      const result = await waitReceipt<MoveResult>(client, handle.requestId, 30_000);
      onMoved(result.cwd, result.silent);
      onClose();
    } catch (cause) { setError(hostErrorMessage(cause, t("r195.move.failed"))); }
    finally { setBusy(false); }
  };

  return <R195Dialog kicker="/move" title={t("r195.move.title")} onClose={onClose} busy={busy}
    footer={supported ? <>
      <DemoMark marks={preview && marks} />
      <span className="r195-foot-note">{t("r195.move.note")}</span>
      <button type="button" className="btn outline" disabled={busy} onClick={onClose}>{t("common.cancel")}</button>
      <button type="button" className="btn" disabled={!target || same || busy || (!preview && !sessionId)} onClick={() => void submit()}>{busy ? t("r195.move.moving") : t("r195.move.submit")}</button>
    </> : undefined}>
    {!supported ? <UpgradeNotice /> : <form onSubmit={event => { event.preventDefault(); void submit(); }} className="r195-move">
      {currentCwd ? <div className="r195-field"><span>{t("r195.move.current")}</span><code className="r195-mono r195-move-cwd">{currentCwd}</code></div> : null}
      <label className="r195-field">
        <span>{t("r195.move.target")}</span>
        <div className="r195-path-row">
          <input className="input mono" autoFocus value={path} spellCheck={false} autoComplete="off" placeholder={t("r195.move.placeholder")}
            onChange={event => { setPath(event.target.value); setError(""); }} />
          {picker ? <button type="button" className="btn outline" disabled={busy} onClick={() => void browse()}><Icon name="folder" extra="sm" />{t("r195.move.browse")}</button> : null}
        </div>
      </label>
      {!picker ? <p className="muted small">{t("r195.move.webHint")}</p> : null}
      {same ? <p className="muted small">{t("r195.move.same")}</p> : null}
      {error ? <p className="r195-error" role="alert">{error}</p> : null}
    </form>}
  </R195Dialog>;
}
