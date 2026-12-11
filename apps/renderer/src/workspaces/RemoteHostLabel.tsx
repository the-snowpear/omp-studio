import "./ssh.css";
import type { MouseEventHandler, Ref } from "react";
import { Brand } from "../brands";
import { Icon } from "../icons";
import { isRemoteOsBrand, type RemoteHostBadgeInfo, type RemoteHostIconId } from "./remoteHostBadge";

export type RemoteTargetIconSize = "sm" | "md" | "lg" | "tile";

/** Renders the official colored OS / distro SVG once detected, or falls back to server / layers. */
export function RemoteTargetIcon({ icon, size = "md", extra }: {
  readonly icon: RemoteHostIconId;
  readonly size?: RemoteTargetIconSize;
  readonly extra?: string | undefined;
}) {
  const sizeClass = size === "md" ? "" : size === "tile" ? "lg" : size;
  const classes = [sizeClass, extra].filter(Boolean).join(" ");
  if (isRemoteOsBrand(icon)) {
    return <Brand id={icon} extra={size === "tile" ? `${classes} is-os-tile` : classes} />;
  }
  return <Icon name={icon} extra={classes} />;
}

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
    "data-remote-icon": badge.icon,
    "aria-label": badge.tooltip,
  };
  const contents = <>
    <span className="rhp-dot" aria-hidden="true" />
    <RemoteTargetIcon icon={badge.icon} size="sm" />
    <span className="rhp-name">{badge.name}</span>
    {size === "default" && badge.tone !== "connected" ? <span className="rhp-state">{badge.statusText}</span> : null}
  </>;
  return onClick
    ? <button {...attrs} ref={buttonRef} type="button" aria-haspopup="dialog" aria-expanded={expanded} onClick={onClick}>{contents}</button>
    : <span {...attrs}>{contents}</span>;
}
