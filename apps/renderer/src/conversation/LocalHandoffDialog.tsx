import { useEffect, useRef, useState } from "react";
import type { CommandResult, StudioClient } from "@omp-studio/client-contract";
import type { LocalHandoffBrief } from "@omp-studio/studio-protocol";
import { useI18n } from "../i18n";
import { Icon } from "../icons";
import { hostErrorMessage, waitReceipt } from "../hostError";
import { R195Dialog } from "../client/R195Dialog";
import { DemoMark, UpgradeNotice, useRuntime195 } from "../client/Runtime195Context";
import { PREVIEW_HANDOFF_PATH } from "../preview/runtime195Preview";


const PREVIEW_BRIEF = {
  zh: "## 目标\n把设置页迁移到 v19.5.0 的注册表。\n\n## 已完成\n- 删除 7 个废弃键，新增 18 个键\n- 预览数据与中英文文案已对齐\n\n## 下一步\n- 补齐扩展页的锁定原因\n- 跑 check:selects 与 check:motion",
  en: "## Goal\nMove the settings page onto the v19.5.0 registry.\n\n## Done\n- Removed 7 retired keys, added 18 new ones\n- Preview data and zh/en copy are aligned\n\n## Next\n- Finish lock reasons on the Extensions tab\n- Run check:selects and check:motion",
};

/**
 * `/handoff --local`: the Runtime drafts a brief from the current branch
 * (`session.handoff.local.prepare`), the user edits it, and
 * `session.handoff.local.commit` starts a new local session from it.
 */
export function LocalHandoffDialog({ client, sessionId, instructions = "", preview, marks, onClose, onHandedOff }: {
  client: StudioClient;
  sessionId: string | undefined;
  instructions?: string;
  preview: boolean;
  marks: boolean;
  onClose: () => void;
  onHandedOff: (newSessionId: string) => void;
}) {
  const { t, resolvedLanguage } = useI18n();
  const runtime = useRuntime195();
  const supported = preview || runtime.has("session.handoff.local");
  const canSave = preview || runtime.has("session.handoff.local.save");
  const [brief, setBrief] = useState<string | null>(null);
  const [savedPath, setSavedPath] = useState("");
  const [copiedPath, setCopiedPath] = useState(false);
  const [phase, setPhase] = useState<"preparing" | "ready" | "saving" | "committing">("preparing");
  const [error, setError] = useState("");
  const draftRevision = useRef(0);

  useEffect(() => {
    draftRevision.current++;
    if (!supported) return;
    setPhase("preparing"); setBrief(null); setError(""); setSavedPath("");
    let live = true;
    if (preview) {
      const timer = window.setTimeout(() => { if (live) { setBrief(PREVIEW_BRIEF[resolvedLanguage === "zh" ? "zh" : "en"]); setPhase("ready"); } }, 600);
      return () => { live = false; window.clearTimeout(timer); };
    }
    if (!sessionId) return;
    client.query("session.handoff.local.prepare", { sessionId, ...(instructions ? { customInstructions: instructions } : {}) })
      .then(result => { if (live) { setBrief((result as LocalHandoffBrief).brief); setPhase("ready"); } })
      .catch(cause => { if (live) { setError(hostErrorMessage(cause, t("r195.handoff.prepareFailed"))); setPhase("ready"); } });
    return () => { live = false; };
    // Language only seeds the preview text once; switching zh/en keeps the edited brief.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [client, sessionId, instructions, preview, supported]);

  const save = async () => {
    if (!canSave || phase !== "ready" || brief === null) return;
    if (preview) { setSavedPath(PREVIEW_HANDOFF_PATH); return; }
    if (!sessionId) return;
    const revision = draftRevision.current;
    setPhase("saving"); setError(""); setSavedPath("");
    try {
      const handle = await client.command("session.handoff.local.save", { sessionId });
      const { result } = await waitReceipt<CommandResult<"session.handoff.local.save">>(client, handle.requestId, 60_000);
      if (revision === draftRevision.current) setSavedPath(result.savedPath);
    } catch (cause) {
      if (revision === draftRevision.current) setError(hostErrorMessage(cause, t("r195.handoff.saveFailed")));
    } finally {
      if (revision === draftRevision.current) setPhase("ready");
    }
  };

  const commit = async () => {
    if (!brief?.trim() || phase !== "ready") return;
    if (preview) { onHandedOff("preview-handoff"); onClose(); return; }
    if (!sessionId) return;
    setPhase("committing"); setError("");
    try {
      const handle = await client.command("session.handoff.local.commit", { sessionId, brief });
      const { result } = await waitReceipt<CommandResult<"session.handoff.local.commit">>(client, handle.requestId, 60_000);
      onHandedOff(result.newSessionId);
      onClose();
    } catch (cause) { setError(hostErrorMessage(cause, t("r195.handoff.commitFailed"))); setPhase("ready"); }
  };

  const busy = phase === "committing" || phase === "saving";
  const zh = resolvedLanguage === "zh";
  const copySavedPath = () => {
    if (!savedPath) return;
    void navigator.clipboard?.writeText(savedPath).then(() => setCopiedPath(true), () => undefined);
  };
  return <R195Dialog kicker="/handoff --local" title={t("r195.handoff.title")} onClose={onClose} busy={busy}
    footer={supported ? <>
      <DemoMark marks={preview && marks} />
      <span className="r195-foot-note">{t("r195.handoff.note")}</span>
      <button type="button" className="btn outline" disabled={busy} onClick={onClose}>{t(savedPath ? "common.close" : "common.cancel")}</button>
      {canSave ? <button type="button" className="btn outline" disabled={phase !== "ready" || brief === null} data-tip={t("r195.handoff.saveHint")} onClick={() => { setCopiedPath(false); void save(); }}><Icon name="save" extra="sm" />{t(phase === "saving" ? "r195.handoff.saving" : "r195.handoff.save")}</button> : null}
      <button type="button" className="btn primary" disabled={phase !== "ready" || !brief?.trim()} onClick={() => void commit()}>{t(phase === "committing" ? "r195.handoff.committing" : "r195.handoff.submit")}</button>
    </> : undefined}>
    {!supported ? <UpgradeNotice /> : <>
      <p className="muted small">{t("r195.handoff.hint")} {canSave ? t("r195.handoff.saveHint") : null}</p>
      {phase === "preparing" ? <div className="r195-handoff-skeleton" role="status" aria-label={t("r195.handoff.preparing")}>
        <span /><span /><span /><span />
        <p className="muted small">{t("r195.handoff.preparing")}</p>
      </div> : <label className="r195-field">
        <span>{t("r195.handoff.brief")}</span>
        <textarea className="input mono r195-handoff-brief" value={brief ?? ""} disabled={busy} spellCheck={false} rows={12}
          onChange={event => setBrief(event.target.value)}
          onKeyDown={event => { if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) { event.preventDefault(); void commit(); } }} />
      </label>}
      {savedPath ? (
        <div className="r195-handoff-saved" role="status">
          <div className="r195-handoff-saved-head">
            <Icon name="check" extra="sm" />
            <span>{t("r195.handoff.saved")}</span>
            <button
              type="button"
              className="icon-btn small"
              data-tip={copiedPath ? (zh ? "已复制路径" : "Path copied") : (zh ? "复制路径" : "Copy path")}
              aria-label={copiedPath ? (zh ? "已复制路径" : "Path copied") : (zh ? "复制路径" : "Copy path")}
              onMouseLeave={() => setCopiedPath(false)}
              onClick={copySavedPath}
            >
              <Icon name={copiedPath ? "check" : "copy"} extra="xs" />
            </button>
          </div>
          <code className="r195-move-cwd">{savedPath}</code>
        </div>
      ) : null}
      {error ? <p className="r195-error" role="alert">{error}</p> : null}
    </>}
  </R195Dialog>;
}
