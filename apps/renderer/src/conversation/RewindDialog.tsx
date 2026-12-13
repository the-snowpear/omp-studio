import { useEffect, useId, useRef, useState } from "react";
import type { SessionRewindExecuteInput, SessionRewindPreview } from "@omp-studio/studio-protocol";
import { useI18n } from "../i18n";
import { Icon } from "../icons";
import { Callout } from "../workspaces/StatusBits";
import { hostErrorMessage } from "../hostError";
import { ConversationActionDialog } from "./ConversationActionDialog";

export function RewindDialog({ targetId, supported, loadPreview, onConfirm, onCancel, onOpenMap, demo = false, conversationOnly = false }: {
  onOpenMap?: (() => void) | undefined;
  targetId: string; supported: boolean; loadPreview: () => Promise<SessionRewindPreview | null>;
  onConfirm: (input: SessionRewindExecuteInput) => Promise<void>; onCancel: () => void; demo?: boolean; conversationOnly?: boolean;
}) {
  const { t } = useI18n();
  const id = useId();
  const [preview, setPreview] = useState<SessionRewindPreview>();
  const [unsupported, setUnsupported] = useState(false);
  const available = supported && !unsupported;
  const [loading, setLoading] = useState(supported);
  const [revision, setRevision] = useState(0);
  const [restoreFiles, setRestoreFiles] = useState(true);
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
  const [busy, setBusy] = useState(false);
  const submitting = useRef(false);
  const [error, setError] = useState<unknown>();
  const [stale, setStale] = useState(false);
  const load = useRef(loadPreview); load.current = loadPreview;
  useEffect(() => {
    if (!supported) { setLoading(false); setPreview(undefined); setError(undefined); setStale(false); return; }
    let active = true;
    setLoading(true); setError(undefined); setStale(false); setUnsupported(false);
    void load.current().then(value => {
      if (!active) return;
      if (value === null) { setUnsupported(true); setPreview(undefined); setLoading(false); return; }
      setPreview(value); setSelected(new Set(value.files.filter(file => file.status === "clean").map(file => file.path)));
      setRestoreFiles(value.files.length > 0); setLoading(false);
    }, cause => { if (active) { setError(cause); setLoading(false); } });
    return () => { active = false; };
  }, [supported, targetId, revision]);
  const files = supported && !conversationOnly ? preview?.files ?? [] : [];
  const paths = files.length && restoreFiles ? [...selected] : [];
  const execute = async () => {
    if (submitting.current || loading || stale || (available && !preview)) return;
    submitting.current = true;
    setBusy(true); setError(undefined);
    try {
      // Selecting a known conflict authorizes only the bytes hashed by this preview.
      // Never set allowStaleOverwrite implicitly; newer disk writes require another preview.
      await onConfirm({ targetId, restoreFiles: paths.length > 0, ...(paths.length ? { selectedPaths: paths } : {}), ...(preview ? { previewToken: preview.previewToken } : {}) });
    } catch (cause) {
      submitting.current = false;
      setError(cause);
      if ((cause as { code?: string })?.code === "REWIND_CONFLICT" || hostErrorMessage(cause, "").includes("REWIND_CONFLICT")) setStale(true);
    } finally { setBusy(false); }
  };
  return <ConversationActionDialog kind="rewind" title={t("conversationTree.rewind")} summary={t("conversationTree.rewindSummary")} busy={busy} submitting={submitting} onCancel={onCancel}
    footer={<button type="button" className="btn primary" disabled={busy || loading || stale || (available && !preview)} onClick={() => void execute()} data-action="confirm-rewind">
      {busy ? t("conversationTree.working") : paths.length ? t("conversationTree.confirmFiles", { count: paths.length }) : t("conversationTree.conversationOnly")}
    </button>}>
    {onOpenMap && available ? <button type="button" className="btn small outline" disabled={busy || loading} onClick={onOpenMap}>
      <Icon name="branch" extra="sm" />{t("r195.branch.title")}
    </button> : null}
    {loading ? <div className="conversation-action-loading" role="status"><span className="spinner" aria-hidden="true" />{t(conversationOnly ? "chatComposer.rewindLoading" : "conversationTree.loading")}</div> : null}
    {!available && !conversationOnly ? <Callout>{t("conversationTree.legacyRewind")}</Callout> : null}
    {supported && preview && !loading ? <>
      <p className="muted small">{t("conversationTree.dropped", { count: preview.droppedTurns })}</p>
      {!conversationOnly ? <>
        {files.length ? <fieldset className="project-removal-options" disabled={busy}>
          <legend className="sr-only">{t("conversationTree.rewind")}</legend>
          <div className={`rewind-choice${restoreFiles ? " selected" : ""}`}>
            <label className="project-removal-option"><input type="radio" name={id} checked={restoreFiles} onChange={() => setRestoreFiles(true)} />
              <span className="project-removal-option-icon"><Icon name="file" /></span><span><strong>{t("conversationTree.restoreFiles")}</strong><small>{t("conversationTree.restoreFilesDetail")}</small></span>
            </label>
            {restoreFiles ? <div className="rewind-files">{files.map(file => {
              const disabled = file.status === "unrevertible" || file.status === "already_reverted";
              return <label className="rewind-file" key={file.path} data-status={file.status}>
                <input type="checkbox" checked={selected.has(file.path)} disabled={disabled} aria-label={file.path} onChange={event => {
                  const checked = event.currentTarget.checked;
                  setSelected(current => { const next = new Set(current); if (checked) next.add(file.path); else next.delete(file.path); return next; });
                }} />
                <span className="rewind-file-name"><span className="mono" data-tip={file.path}>{file.path}</span>{file.reason ? <small>{["unsafe_path", "history_gap", "binary_or_too_large", "too_large", "binary", "unreadable"].includes(file.reason) ? t(`conversationTree.reasons.${file.reason}`) : file.reason}</small> : null}</span>
                <span className={`rewind-file-badge ${file.action}`}>{t(`conversationTree.${file.action}`)}</span>
                {file.status !== "clean" ? <span className={`rewind-file-badge ${file.status}`}>{t(`conversationTree.${file.status === "already_reverted" ? "alreadyReverted" : file.status}`)}</span> : null}
                {file.added || file.removed ? <span className="rewind-file-stat"><span>+{file.added}</span><span>−{file.removed}</span></span> : null}
              </label>;
            })}</div> : null}
          </div>
          <label className="project-removal-option"><input type="radio" name={id} checked={!restoreFiles} onChange={() => setRestoreFiles(false)} />
            <span className="project-removal-option-icon"><Icon name="message" /></span><span><strong>{t("conversationTree.conversationOnly")}</strong><small>{t("conversationTree.conversationOnlyDetail")}</small></span>
          </label>
        </fieldset> : <Callout>{t("conversationTree.noFiles")}</Callout>}
        {restoreFiles && files.some(file => file.status === "conflict") ? <Callout tone="warn">{t("conversationTree.conflictHint")}</Callout> : null}
        {preview.approximate ? <Callout>{t("conversationTree.approximate")}</Callout> : null}
        {preview.hasUntrackedShellCommands ? <Callout>{t("conversationTree.shellWarning")}</Callout> : null}
      </> : null}
    </> : null}
    {error !== undefined ? <Callout tone="error" role="alert">{stale ? t(conversationOnly ? "chatComposer.rewindStale" : "conversationTree.stale") : hostErrorMessage(error, t(preview ? "conversationTree.failed" : "conversationTree.loadFailed"))}
      {supported ? <button type="button" className="btn small outline" disabled={busy} onClick={() => setRevision(value => value + 1)}>{t("conversationTree.refresh")}</button> : null}
    </Callout> : null}
    {demo ? <p className="muted small">{t("conversationTree.demo")}</p> : null}
  </ConversationActionDialog>;
}
