import { useEffect, useId, useRef, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { Icon } from "../icons";
import { useI18n } from "../i18n";
import "./runtime195.css";

/**
 * Modal shell shared by the v19.5.0 dialogs (`/move`, `/handoff --local`,
 * `/tree`). Uses the existing `.modal` sheet motion, closes on Escape and on a
 * backdrop press, and returns focus to whatever opened it.
 */
export function R195Dialog({ kicker, title, wide = false, className = "", onClose, children, footer, busy = false }: {
  kicker?: string;
  title: string;
  wide?: boolean;
  className?: string;
  onClose: () => void;
  children: ReactNode;
  footer?: ReactNode;
  busy?: boolean;
}) {
  const { t } = useI18n();
  const titleId = useId();
  const ref = useRef<HTMLElement>(null);
  useEffect(() => {
    const opener = document.activeElement as HTMLElement | null;
    const first = ref.current?.querySelector<HTMLElement>("[autofocus], input:not(:disabled), textarea:not(:disabled), button:not(:disabled)");
    (first ?? ref.current)?.focus({ preventScroll: true });
    return () => { opener?.focus?.({ preventScroll: true }); };
  }, []);
  return createPortal(
    <div className="modal-backdrop r195-dialog-backdrop" role="presentation" onMouseDown={() => { if (!busy) onClose(); }}>
      <section ref={ref} tabIndex={-1} className={`modal r195-dialog${wide ? " wide" : ""} ${className}`} role="dialog" aria-modal="true" aria-labelledby={titleId}
        onMouseDown={event => event.stopPropagation()}
        onKeyDown={event => { if (event.key === "Escape" && !busy) { event.preventDefault(); event.stopPropagation(); onClose(); } }}>
        <header className="r195-dialog-head">
          <div className="r195-dialog-titles">
            {kicker ? <span className="r195-dialog-kicker">{kicker}</span> : null}
            <h2 id={titleId}>{title}</h2>
          </div>
          <button type="button" className="icon-btn" aria-label={t("common.close")} disabled={busy} onClick={onClose}><Icon name="x" /></button>
        </header>
        <div className="r195-dialog-body">{children}</div>
        {footer ? <footer className="r195-dialog-foot">{footer}</footer> : null}
      </section>
    </div>,
    document.body,
  );
}
