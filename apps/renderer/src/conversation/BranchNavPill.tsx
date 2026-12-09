import type { ConversationBranchNav, ConversationRootBranchNav } from "@omp-studio/studio-protocol";
import { useI18n } from "../i18n";
import { Icon } from "../icons";
import "./conversationTree.css";

export type BranchNavigationProps = {
  onNavigateBranch?: ((leafId: string) => void) | undefined;
  branchNavigateDisabledReason?: string | undefined;
};
export type ConversationTreeActionsProps = BranchNavigationProps & {
  onForkAssistant?: ((itemId: string, text: string) => void) | undefined;
  assistantForkDisabledReason?: string | undefined;
};
export function BranchNavPill({ nav, onNavigateBranch, branchNavigateDisabledReason }: BranchNavigationProps & { nav: ConversationBranchNav }) {
  const { t } = useI18n();
  if (nav.total < 2) return null;
  return <span className="branch-nav" aria-label={t("conversationTree.branchCount", { index: nav.index, total: nav.total })}>
    {([-1, 1] as const).map((step, i) => <span className="branch-nav-part" key={step}>
      {i === 1 ? <span className="branch-nav-count">{nav.index} / {nav.total}</span> : null}
      <button type="button" aria-label={t(step === -1 ? "conversationTree.previousBranch" : "conversationTree.nextBranch")}
        data-tip={branchNavigateDisabledReason ?? t(step === -1 ? "conversationTree.previousBranch" : "conversationTree.nextBranch")}
        disabled={!onNavigateBranch || !!branchNavigateDisabledReason || nav.index + step < 1 || nav.index + step > nav.total}
        onClick={() => { const leaf = nav.siblingLeaves[nav.index - 1 + step]; if (leaf) onNavigateBranch?.(leaf); }}>
        <Icon name={step === -1 ? "chevron-l" : "chevron-r"} extra="xs" />
      </button>
    </span>)}
  </span>;
}
export function RootBranchBanner({ nav, onNavigateBranch, branchNavigateDisabledReason }: BranchNavigationProps & { nav: ConversationRootBranchNav }) {
  const { t } = useI18n();
  return <div className="root-branch-banner"><span><Icon name="branch" extra="sm" />{t("conversationTree.root", { count: nav.total })}</span>
    <button type="button" className="btn small outline" disabled={!onNavigateBranch || !!branchNavigateDisabledReason} data-tip={branchNavigateDisabledReason}
      onClick={() => onNavigateBranch?.(nav.latestLeafId)}>{t("conversationTree.returnBranch")}</button>
  </div>;
}
