import { useState } from "react";
import type { ManagedSkillProvenanceView } from "@omp-studio/studio-protocol";
import { useConversationWorkspace } from "../conversationWorkspace/Context";
import { useI18n } from "../i18n";
import { Icon } from "../icons";
import { usePreviewMode } from "../preview/PreviewContext";
import { useExecutionTarget } from "../workspaces/ExecutionTargets";
import "./managedSkills.css";

/** Jump targets are exclusively Studio-authorized IDs supplied by the Host. */
export function ManagedSkillProvenance({ provenance }: { provenance: ManagedSkillProvenanceView }) {
  const { t, resolvedLanguage } = useI18n();
  const { preview } = usePreviewMode();
  const workspace = useConversationWorkspace();
  const target = useExecutionTarget();
  const [selected, setSelected] = useState<string | null>(null);
  const date = (value: string) => new Date(value).toLocaleString(resolvedLanguage === "zh" ? "zh-CN" : "en-US", { dateStyle: "medium", timeStyle: "short" });

  return (
    <section className="managed-skill-provenance" aria-label={t("skills.provenance")} onClick={event => event.stopPropagation()} onKeyDown={event => event.stopPropagation()}>
      <header className="msp-head">
        <span className="msp-icon" aria-hidden="true"><Icon name="sparkles" extra="xs" /></span>
        <strong>{t("skills.provenance")}</strong>
        <span className="msp-counts">{t("skills.sourceCounts", { projects: provenance.projectCount, sessions: provenance.sessionCount })}</span>
      </header>
      <dl className="msp-facts">
        <div><dt>{t("skills.generator")}</dt><dd><code>{provenance.generator}</code></dd></div>
        {provenance.created ? <div><dt>{t("skills.created")}</dt><dd><time dateTime={provenance.created}>{date(provenance.created)}</time></dd></div> : null}
        <div><dt>{t("skills.updated")}</dt><dd><time dateTime={provenance.updated}>{date(provenance.updated)}</time></dd></div>
      </dl>
      {provenance.sessions.length ? (
        <div className="managed-skill-sessions" role="group" aria-label={t("skills.contributingSessions")}>
          {provenance.sessions.map((session, index) => {
            const key = `${session.workspaceId}:${session.sessionId}`;
            const label = session.label ?? t("skills.sourceSession", { index: index + 1 });
            return <button key={key} type="button" className="msp-session" aria-label={t("skills.openSourceSession", { name: label })}
              aria-pressed={preview ? selected === key : undefined} disabled={!preview && !workspace}
              data-tip={!preview && !workspace ? t("skills.sessionNavigationUnavailable") : undefined}
              onClick={() => {
                if (preview) { setSelected(key); return; }
                workspace?.store.openFromDirectory({ targetId: target.id, workspaceId: session.workspaceId, sessionId: session.sessionId }, label);
              }}><Icon name="message" extra="xs" /><span>{label}</span></button>;
          })}
        </div>
      ) : <p className="msp-unavailable"><Icon name="lock" extra="xs" />{t("skills.sourceUnavailable")}</p>}
    </section>
  );
}
