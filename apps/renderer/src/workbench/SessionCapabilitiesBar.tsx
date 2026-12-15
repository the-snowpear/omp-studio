import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { SessionEnabledCapabilities } from "@omp-studio/studio-protocol";
import { Icon, type IconName } from "../icons";
import { useI18n } from "../i18n";
import { MenuItem } from "../menus";
import { MOTION_MS } from "../motion";
import { useRegionPresence } from "../pageTransition";
import "../client/runtime195.css";
import "./sessionCapabilitiesBar.css";

export type SessionCapabilityTarget =
  | { kind: "browser" }
  | { kind: "computer" }
  | { kind: "integration"; name: string };

interface Entry {
  key: string;
  target: SessionCapabilityTarget;
  icon: IconName;
  tone: "blue" | "purple" | "green" | "amber" | "red";
  label: string;
  detail: string;
  live: boolean;
}

/**
 * Replaces the topbar browser slot: what this conversation has switched on
 * (`snapshot.sessionCapabilities`), as one pill, or a stacked pill with a menu
 * when there is more than one. Pressing an entry focuses its Dock panel; it
 * never opens a new one.
 *
 * The slot opens and closes its width (sessionCapabilitiesBar.css), so the
 * topbar slides aside rather than jumping when a session with different
 * capabilities comes into view; the last pill stays for the close.
 */
export function SessionCapabilitiesBar({ capabilities, browserFallback, onFocus }: {
  capabilities: SessionEnabledCapabilities | undefined;
  /** Older Runtimes report no `sessionCapabilities`; the open browser pages still count. */
  browserFallback?: { pageCount: number; agentActive: boolean; title?: string | undefined } | undefined;
  onFocus: (target: SessionCapabilityTarget) => void;
}) {
  const { t } = useI18n();
  const [anchor, setAnchor] = useState<{ top: number; right: number } | null>(null);
  const root = useRef<HTMLDivElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!anchor) return;
    const view = root.current?.ownerDocument.defaultView;
    const close = (event: Event) => { if (!root.current?.contains(event.target as Node) && !menu.current?.contains(event.target as Node)) setAnchor(null); };
    const key = (event: KeyboardEvent) => { if (event.key === "Escape") setAnchor(null); };
    view?.addEventListener("mousedown", close);
    view?.addEventListener("keydown", key);
    return () => { view?.removeEventListener("mousedown", close); view?.removeEventListener("keydown", key); };
  }, [anchor]);

  const entries: Entry[] = [];
  const browser = capabilities?.browser;
  const pages = browser?.pageCount ?? browserFallback?.pageCount ?? 0;
  if (browser?.active || (!capabilities?.browser && pages > 0)) {
    entries.push({
      key: "browser", target: { kind: "browser" }, icon: "globe", tone: "blue",
      label: t("r195.caps.browser"),
      detail: [pages > 0 ? t("r195.caps.pages", { count: pages }) : t("r195.caps.noPages"), browser?.mode === "relay" ? t("r195.caps.relay") : browser?.mode === "managed" ? t("r195.caps.managed") : undefined].filter(Boolean).join(" · "),
      live: browser?.active ?? browserFallback?.agentActive ?? false,
    });
  }
  if (capabilities?.computer?.active) {
    entries.push({
      key: "computer", target: { kind: "computer" }, icon: "monitor", tone: "purple",
      label: t("r195.caps.computer"),
      detail: capabilities.computer.observing ? t("r195.caps.observing") : t("r195.caps.ready"),
      live: capabilities.computer.observing === true,
    });
  }
  for (const integration of capabilities?.integrations ?? []) {
    if (integration.status === "disconnected") continue;
    entries.push({
      key: `int:${integration.name}`, target: { kind: "integration", name: integration.name }, icon: "plug",
      tone: integration.status === "error" ? "red" : integration.status === "connecting" ? "amber" : "green",
      label: integration.label ?? integration.name,
      detail: t(`r195.caps.status.${integration.status}`),
      live: integration.status === "connected",
    });
  }
  const present = entries.length > 0;
  const held = useRef<Entry[]>([]);
  const phase = useRegionPresence(present, MOTION_MS.slower);
  // Only the outgoing label may survive a handoff. The portal belongs to the live list.
  const open = entries.length > 1 && anchor !== null;
  useLayoutEffect(() => {
    if (present || phase !== "leave") held.current = entries;
    if (anchor && !open) setAnchor(null);
  });
  if (!present && phase !== "leave") return null;
  const shown = present ? entries : held.current;
  const slot = {
    className: "tb-caps",
    ref: root,
    ...(phase === "enter" ? { "data-entering": "" } : {}),
    ...(present ? {} : { "data-leaving": "", "aria-hidden": true }),
  };

  if (shown.length === 1) {
    const entry = shown[0]!;
    return (
      <div {...slot}>
        <button type="button" disabled={!present} className={`tb-caps-pill tone-${entry.tone}`} data-tip={`${entry.label} · ${entry.detail}`}
          aria-label={t("r195.caps.focus", { name: entry.label })} onClick={() => onFocus(entry.target)}>
          <Icon name={entry.icon} extra="sm" />
          <span className="tb-caps-dot" data-live={entry.live || undefined} aria-hidden="true" />
          <span className="tb-caps-label">{entry.label}</span>
        </button>
      </div>
    );
  }

  const icons = shown.slice(0, 3);
  return (
    <div {...slot}>
      <button type="button" disabled={!present} className={`tb-caps-pill stacked${open ? " open" : ""}`} aria-haspopup="menu" aria-expanded={open}
        data-tip={t("r195.caps.combinedTip", { count: shown.length })} aria-label={t("r195.caps.combinedTip", { count: shown.length })}
        onClick={event => {
          if (open) { setAnchor(null); return; }
          const box = event.currentTarget.getBoundingClientRect(), view = event.currentTarget.ownerDocument.defaultView;
          setAnchor({ top: box.bottom + 4, right: (view?.innerWidth ?? box.right) - box.right });
        }}>
        <span className="tb-caps-stack" aria-hidden="true">
          {icons.map(entry => <span key={entry.key} className={`tb-caps-chip tone-${entry.tone}`}><Icon name={entry.icon} extra="xs" /></span>)}
        </span>
        <span className="tb-caps-dot" data-live={shown.some(entry => entry.live) || undefined} aria-hidden="true" />
        <span className="tb-caps-label">{t("r195.caps.count", { count: shown.length })}</span>
        <Icon name="chevron-d" extra="xs" />
      </button>
      {open && root.current ? createPortal(
        <div ref={menu} className="menu tb-caps-menu" role="menu" aria-label={t("r195.caps.menuTitle")} style={{ position: "fixed", top: anchor.top, right: anchor.right }}>
          <div className="menu-label">{t("r195.caps.menuTitle")}</div>
          {entries.map(entry => (
            <MenuItem key={entry.key} icon={entry.icon} hint={entry.detail} onClick={() => { setAnchor(null); onFocus(entry.target); }}>
              <span className={`tb-caps-menu-name tone-${entry.tone}`}>{entry.label}</span>
            </MenuItem>
          ))}
        </div>, root.current.ownerDocument.body,
      ) : null}
    </div>
  );
}
