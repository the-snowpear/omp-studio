import "./ssh.css";
import type { MouseEventHandler, Ref } from "react";
import { Icon } from "../icons";
import type { RemoteHostBadgeInfo } from "./remoteHostBadge";

export function RemoteHostLabel({ badge, size = "default", className = "", buttonRef, expanded, onClick }: {
  readonly badge: RemoteHostBadgeInfo;
  readonly size?: "default" | "compact" | undefined;
  readonly className?: string | undefined;
  readonly buttonRef?: Ref<HTMLButtonElement>;
  readonly expanded?: boolean;
  readonly onClick?: MouseEventHandler<HTMLButtonElement>;
}) {
  const attrs = {
    className: ["remote-host-pill", `is-${badge.kind}`, `is-${badge.tone}`, size === "compact" && "is-compact", onClick && "is-interactive", className].filter(Boolean).join(" "),
    "data-tip": expanded ? undefined : badge.tooltip,
    "data-remote-kind": badge.kind,
    "data-remote-tone": badge.tone,
    "aria-label": badge.tooltip,
  };
  const contents = <>
    <span className="rhp-dot" aria-hidden="true" />
    <Icon name={badge.kind === "wsl" ? "layers" : "server"} extra="sm" />
    <span className="rhp-name">{badge.name}</span>
    {size === "default" && badge.tone !== "connected" ? <span className="rhp-state">{badge.statusText}</span> : null}
  </>;
  return onClick
    ? <button {...attrs} ref={buttonRef} type="button" aria-haspopup="dialog" aria-expanded={expanded} onClick={onClick}>{contents}</button>
    : <span {...attrs}>{contents}</span>;
}
