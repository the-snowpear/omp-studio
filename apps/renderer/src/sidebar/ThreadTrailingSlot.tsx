import { useI18n } from "../i18n";
import { Icon } from "../icons";
import { resolveThreadTrailingState, trailingHoverMode, type ThreadTrailingState } from "./threadTrailing";
import { THREAD_WAIT_TONE } from "./threadWait";

const CHIP_VISUAL = {
  approval: { tone: THREAD_WAIT_TONE.approval, key: "sidebar.waitingApproval" },
  plan: { tone: THREAD_WAIT_TONE.plan, key: "sidebar.waitingPlan" },
  ask: { tone: THREAD_WAIT_TONE.ask, key: "sidebar.waitingAsk" },
  completed: { tone: "gray", key: "sidebar.completed" },
  "new-draft": { tone: "gray", key: "sidebar.draftTag" },
} as const;

export type ThreadTrailingSlotProps = { readonly state: ThreadTrailingState };

/** The single right-hand metadata/status slot for every sidebar thread row. */
export function ThreadTrailingSlot({ state }: ThreadTrailingSlotProps) {
  const { t } = useI18n();
  if (state.kind === "archiving") return <span className="spinner" role="status" aria-label={t("sidebar.archiving")} />;
  if (state.kind === "running" || state.kind === "none") return null;
  if (state.kind === "time") return <span className="t-meta">{state.label}</span>;
  if (state.kind === "draft-icon") {
    return (
      <span className="t-meta is-draft" role="img" aria-label={t("sidebar.unsentDraft")}>
        <Icon name="draft-pencil" extra="sm" />
      </span>
    );
  }
  const visual = CHIP_VISUAL[state.kind === "wait" ? state.waitKind : state.kind];
  const label = t(visual.key);
  return (
    <span className={`t-wait chip ${visual.tone} xs`} role="status" aria-label={label}>
      {label}
    </span>
  );
}

/** Keep the row in its tree slot without live menus, drag or resume handlers. */
export function ArchivingThreadRow({ title, leaving }: { title: string; leaving: boolean }) {
  const state = resolveThreadTrailingState({ archiving: true });
  return (
    <div className={`thread-row is-archiving${leaving ? " is-leaving" : ""}`} data-trailing-hover={trailingHoverMode(state)}
      onContextMenu={event => event.preventDefault()}>
      <button type="button" className="thread" disabled aria-busy="true">
        <span className="t-gutter" />
        <span className="t-title"><span className="t-scroll">{title}</span></span>
        <ThreadTrailingSlot state={state} />
      </button>
    </div>
  );
}
