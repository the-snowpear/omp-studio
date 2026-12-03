import { useState, type ReactNode } from "react";
import { Icon, type IconName } from "./icons";

/** How loud a notice is. `info` / `busy` are states that resolve on their own
 *  (Runtime not started yet, preparing); `warn` / `danger` need the user. */
export type NoticeTone = "info" | "busy" | "warn" | "danger";

const TONE_ICON: Record<NoticeTone, IconName> = { info: "info", busy: "info", warn: "alert", danger: "alert" };

/**
 * One notice, two layers:
 *
 * - a status capsule that lives in chrome (the page header, or floating over
 *   the conversation) and never pushes content down;
 * - a card that grows out of the capsule with the full explanation and the
 *   actions. Notices that need the user (`warn` / `danger`) open it on their
 *   own, once per `noticeKey`; quiet ones keep it folded until asked.
 *
 * `placement="inline"` drops the capsule and draws the card in the flow, for a
 * surface that explains a state in its own context (Agent Hub roster).
 */
export function StatusNotice({
  tone,
  noticeKey,
  label,
  title,
  detail,
  actions,
  quickAction,
  footer,
  placement = "header",
  autoOpen,
  expand = false,
  onFold,
  busy = false,
  zh,
}: {
  tone: NoticeTone;
  /** Identity of the situation: a new key re-opens a notice the user folded. */
  noticeKey: string;
  /** Capsule text; defaults to `title`. */
  label?: string;
  title: string;
  detail: ReactNode;
  actions?: ReactNode;
  /** One action that stays on the capsule itself (e.g. 「立即连接」). */
  quickAction?: ReactNode;
  /** Progress or a result line under the card copy. */
  footer?: ReactNode;
  placement?: "header" | "float" | "inline";
  /** Defaults to true for `warn` / `danger`. */
  autoOpen?: boolean;
  /** Keeps the card open while something the user started is reporting back. */
  expand?: boolean;
  /** Folding also dismisses whatever `expand` was holding open. */
  onFold?: () => void;
  busy?: boolean;
  zh: boolean;
}) {
  const loud = tone === "warn" || tone === "danger";
  const [openFor, setOpenFor] = useState<string | null>(null);
  const [foldedFor, setFoldedFor] = useState<string | null>(null);
  const open = placement === "inline" || expand || openFor === noticeKey || ((autoOpen ?? loud) && foldedFor !== noticeKey);
  const role = loud ? "alert" : "status";
  const fold = () => {
    onFold?.();
    setOpenFor(null);
    setFoldedFor(noticeKey);
  };
  const toggle = () => {
    if (open) fold();
    else {
      setFoldedFor(null);
      setOpenFor(noticeKey);
    }
  };

  const card = (
    <div className={`notice-card tone-${tone}${placement === "inline" ? " is-inline" : ""}`}>
      <span className="nc-icon" aria-hidden="true">
        {tone === "busy" || busy ? <span className="spinner" /> : <Icon name={TONE_ICON[tone]} extra="sm" />}
      </span>
      <div className="nc-body">
        <b className="nc-title">{title}</b>
        <div className="nc-detail">{detail}</div>
        {actions ? <div className="nc-actions">{actions}</div> : null}
        {footer}
      </div>
      {placement === "inline" ? null : (
        <button type="button" className="icon-btn small nc-close" aria-label={zh ? "收起" : "Collapse"} data-tip={zh ? "收起" : "Collapse"} onClick={fold}>
          <Icon name="x" extra="sm" />
        </button>
      )}
    </div>
  );

  if (placement === "inline") {
    return <div role={role} aria-busy={busy || undefined}>{card}</div>;
  }

  return (
    <div className={`notice-anchor is-${placement}`} role={role} aria-busy={busy || tone === "busy" || undefined}>
      <span className={`notice-pill tone-${tone}`}>
        <button type="button" className="np-main" aria-label={label ?? title} aria-expanded={open} onClick={toggle}>
          {tone === "busy" || busy ? <span className="spinner" aria-hidden="true" /> : <span className={`dot np-dot${tone === "danger" ? " pulse" : ""}`} aria-hidden="true" />}
          <span className="np-label">{label ?? title}</span>
          <Icon name={open ? "chevron-u" : "chevron-d"} extra="sm" />
        </button>
        {quickAction && !open ? <span className="np-quick">{quickAction}</span> : null}
      </span>
      {open ? card : <span className="sr-only">{detail}</span>}
    </div>
  );
}
