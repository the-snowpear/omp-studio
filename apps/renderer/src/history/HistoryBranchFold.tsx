import { useId, useState } from "react";
import type { SessionHistoryBranchSummary } from "@omp-studio/client-contract";
import { Icon } from "../icons";
import { useI18n } from "../i18n";
import "./historyBranchFold.css";

/** Toggle for a history row whose session has several branches. */
export function HistoryBranchToggle({ count, open, controls, onToggle }: { count: number; open: boolean; controls: string; onToggle: () => void }) {
  const { t } = useI18n();
  return <button type="button" className={`hist-branch-toggle${open ? " open" : ""}`} aria-expanded={open} aria-controls={controls} onClick={onToggle}>
    <Icon name="fork" extra="xs" />{t("r195.histBranch.count", { count })}<Icon name="chevron-r" extra="xs hist-branch-chevron" />
  </button>;
}

/** Folded list of a session's branches under its history row; the active branch is marked. */
export function HistoryBranchList({ id, branches, onOpen }: { id: string; branches: readonly SessionHistoryBranchSummary[]; onOpen: (branch: SessionHistoryBranchSummary) => void }) {
  const { t, resolvedLanguage } = useI18n();
  const time = (iso: string) => new Date(iso).toLocaleString(resolvedLanguage === "zh" ? "zh-CN" : "en-US", { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });
  return <ul className="hist-branches" id={id} aria-label={t("r195.histBranch.list")}>
    {branches.map(branch => <li key={branch.branchId} style={{ ["--hb-depth" as string]: branch.depth }}>
      <button type="button" className={`hist-branch${branch.isActive ? " active" : ""}`} onClick={() => onOpen(branch)}>
        <span className="hist-branch-rail" aria-hidden />
        <span className="hist-branch-prompt">{branch.firstPrompt}</span>
        {branch.isActive ? <span className="chip blue xs">{t("r195.histBranch.active")}</span> : null}
        <span className="hist-branch-time">{time(branch.lastActiveAt)}</span>
      </button>
    </li>)}
  </ul>;
}

export function useBranchFold() {
  const id = useId();
  const [open, setOpen] = useState(false);
  return { id, open, toggle: () => setOpen(value => !value) };
}
