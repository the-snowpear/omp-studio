import type { SessionBranchComparison } from "@omp-studio/studio-protocol";
import { Icon } from "../../icons";
import { useI18n } from "../../i18n";

/** Side-by-side columns for every branch out of one fork point. */
export function BranchCompare({ comparison, activeLeafId, onOpenSession }: {
  comparison: SessionBranchComparison;
  activeLeafId: string | null;
  onOpenSession?: (sessionId: string) => void;
}) {
  const { t, resolvedLanguage } = useI18n();
  const time = (iso: string) => new Date(iso).toLocaleTimeString(resolvedLanguage === "zh" ? "zh-CN" : "en-US", { hour: "2-digit", minute: "2-digit" });
  return <div className="bm-compare" role="list" aria-label={t("r195.branch.compare")}>
    {comparison.branches.map(branch => <section key={branch.branchLeafId} role="listitem" className={`bm-compare-col${branch.branchLeafId === activeLeafId ? " current" : ""}`}>
      <header>
        <strong>{branch.label}</strong>
        {branch.branchLeafId === activeLeafId ? <span className="r195-pill blue">{t("r195.branch.current")}</span> : null}
        <span className="muted small">{time(branch.createdAt)}</span>
      </header>
      <p className="bm-compare-prompt">{branch.firstPrompt}</p>
      <ol>
        {branch.entries.map(entry => <li key={entry.id} className={`role-${entry.role}${entry.isError ? " error" : ""}`}>
          <span className="bm-compare-role">{entry.toolName ?? (entry.role === "user" ? t("r195.branch.you") : entry.kind === "ask" ? t("r195.branch.ask") : "Claude")}</span>
          <span className="bm-compare-text">{entry.preview}</span>
          {entry.isError ? <Icon name="alert" extra="xs" /> : null}
        </li>)}
      </ol>
      {branch.forkedSessionId && onOpenSession ? <button type="button" className="btn small ghost" onClick={() => onOpenSession(branch.forkedSessionId!)}>
        <Icon name="external" extra="sm" />{t("r195.branch.openFork")}
      </button> : null}
    </section>)}
  </div>;
}
