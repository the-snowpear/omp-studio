import type { RemoteConnectionProfile, RemoteConnectionStatus, RemoteTargetKind } from "../../../desktop/src/remote/shared";
import { remoteStatusLabel } from "./remoteStatus";

export type RemoteHostBadgeTone = "connected" | "pulsing" | "degraded" | "offline";

export type RemoteOsBrandId =
  | "os-linux"
  | "os-windows"
  | "os-macos"
  | "os-ubuntu"
  | "os-debian"
  | "os-arch"
  | "os-fedora"
  | "os-alpine"
  | "os-opensuse"
  | "os-kali"
  | "os-nixos";

export type RemoteHostIconId = RemoteOsBrandId | "server" | "layers";

export function isRemoteOsBrand(id: string): id is RemoteOsBrandId {
  return id.startsWith("os-");
}

export interface RemoteHostBadgeInfo {
  readonly kind: RemoteTargetKind;
  readonly targetId: string;
  readonly name: string;
  /** Sanitized display target (e.g. `dev@prod-01:2222` or `WSL · Ubuntu-24.04`). Never contains secrets. */
  readonly targetLabel: string;
  readonly tone: RemoteHostBadgeTone;
  readonly statusText: string;
  readonly tooltip: string;
  /** Resolved official OS / distro brand icon (`os-linux`, `os-windows`, `os-macos`, `os-ubuntu`, etc.) with fallback. */
  readonly icon: RemoteHostIconId;
  readonly platform?: "linux" | "win32" | "darwin";
  readonly platformLabel?: string;
  readonly detailMessage?: string;
  readonly networkMessage?: string;
  readonly isPreview?: boolean;
}

const WSL_DISTRO_BRANDS = new Map<string, RemoteOsBrandId>([
  ["ubuntu", "os-ubuntu"],
  ["debian", "os-debian"],
  ["arch", "os-arch"],
  ["archlinux", "os-arch"],
  ["arch-linux", "os-arch"],
  ["fedora", "os-fedora"],
  ["fedoralinux", "os-fedora"],
  ["fedora-linux", "os-fedora"],
  ["alpine", "os-alpine"],
  ["opensuse", "os-opensuse"],
  ["opensuse-leap", "os-opensuse"],
  ["opensuse-tumbleweed", "os-opensuse"],
  ["kali", "os-kali"],
  ["kali-linux", "os-kali"],
  ["nixos", "os-nixos"],
]);

export function resolveRemoteHostIcon(input: {
  readonly kind?: RemoteTargetKind | undefined;
  readonly platform?: "linux" | "win32" | "darwin" | undefined;
  readonly distro?: string | undefined;
}): RemoteHostIconId {
  if (input.kind === "wsl") {
    const distro = input.distro?.trim().toLowerCase();
    if (distro) {
      // WSL lists registration names, so match known names and their release suffixes.
      const name = distro.replace(/-\d+(?:\.\d+)*$/u, "");
      return WSL_DISTRO_BRANDS.get(name) ?? "os-linux";
    }
    return input.platform === "linux" ? "os-linux" : "layers";
  }
  switch (input.platform) {
    case "linux":
      return "os-linux";
    case "win32":
      return "os-windows";
    case "darwin":
      return "os-macos";
    default:
      return "server";
  }
}

/**
 * Strip any accidental inline password (`user:pass@host`) from host text so
 * titles, badges, and tooltips can never leak credentials.
 */
function sanitizeHostSpec(raw: string): string {
  const trimmed = raw.trim();
  const atIndex = trimmed.lastIndexOf("@");
  if (atIndex === -1) return trimmed;
  const userPart = trimmed.slice(0, atIndex);
  const hostPart = trimmed.slice(atIndex + 1);
  const colonIndex = userPart.indexOf(":");
  const safeUser = colonIndex === -1 ? userPart : userPart.slice(0, colonIndex);
  return safeUser ? `${safeUser}@${hostPart}` : hostPart;
}

export interface RemoteBadgeProfileInput {
  readonly id: string;
  readonly kind?: RemoteTargetKind | undefined;
  readonly distro?: string | undefined;
  readonly name: string;
  readonly host: string;
  readonly user?: string | undefined;
  readonly port?: number | undefined;
  readonly platform?: "linux" | "win32" | "darwin" | undefined;
  readonly arch?: string | undefined;
}

export interface RemoteBadgeStatusInput {
  readonly id: string;
  readonly state: RemoteConnectionStatus["state"];
  readonly operation?: RemoteConnectionStatus["operation"] | undefined;
  readonly platform?: "linux" | "win32" | "darwin" | undefined;
  readonly arch?: string | undefined;
  readonly attempt?: number | undefined;
  readonly maxAttempts?: number | undefined;
  readonly message?: string | undefined;
  readonly networkMessage?: string | undefined;
}

export function formatSafeSshTarget(
  profile: Pick<RemoteBadgeProfileInput, "kind" | "distro" | "name" | "host" | "user" | "port">,
): string {
  if (profile.kind === "wsl") {
    return `WSL · ${profile.distro || profile.name}`;
  }
  const host = sanitizeHostSpec(profile.host || profile.name);
  const hasUser = host.includes("@");
  const user = !hasUser && profile.user?.trim() ? profile.user.trim().split(":")[0] : undefined;
  const base = user ? `${user}@${host}` : host;
  if (profile.port && profile.port !== 22) {
    return `${base}:${profile.port}`;
  }
  return base;
}

export function formatRemotePlatform(
  platform: RemoteConnectionProfile["platform"] | RemoteConnectionStatus["platform"],
  arch?: string,
): string | undefined {
  const os = platform === "win32"
    ? "Windows"
    : platform === "darwin"
      ? "macOS"
      : platform === "linux"
        ? "Linux"
        : undefined;
  if (!os) return undefined;
  return arch ? `${os} ${arch}` : os;
}

export function resolveRemoteBadgeTone(status?: RemoteBadgeStatusInput): RemoteHostBadgeTone {
  if (status?.operation === "installing-runtime") return "pulsing";
  switch (status?.state) {
    case "connected":
      return "connected";
    case "connecting":
    case "awaiting-approval":
    case "recovering":
    case "synchronizing":
      return "pulsing";
    case "degraded":
      return "degraded";
    case "failed":
    case "disconnected":
    default:
      return "offline";
  }
}

export function remoteBadgeTooltip(badge: Pick<RemoteHostBadgeInfo, "kind" | "name" | "targetLabel" | "platformLabel" | "statusText">): string {
  const { kind, name, targetLabel, platformLabel, statusText } = badge;
  const host = kind === "wsl" ? targetLabel : name === targetLabel ? `SSH · ${targetLabel}` : `${name} (${targetLabel})`;
  return [host, platformLabel, statusText].filter(Boolean).join(" · ");
}

export function buildRemoteHostBadge(
  profile: RemoteBadgeProfileInput,
  status: RemoteBadgeStatusInput | undefined,
  zh: boolean,
  options?: { readonly syncError?: string; readonly isPreview?: boolean },
): RemoteHostBadgeInfo {
  const kind: RemoteTargetKind = profile.kind === "wsl" ? "wsl" : "ssh";
  const targetLabel = formatSafeSshTarget(profile);
  const effectiveStatus: RemoteBadgeStatusInput | undefined = options?.syncError && status?.state === "connected"
    ? { ...status, state: "failed", message: options.syncError }
    : status;
  const tone = resolveRemoteBadgeTone(effectiveStatus);
  const statusText = remoteStatusLabel(effectiveStatus as RemoteConnectionStatus | undefined, zh);
  const platform = effectiveStatus?.platform ?? profile.platform;
  const platformLabel = formatRemotePlatform(platform, effectiveStatus?.arch ?? profile.arch);
  const icon = resolveRemoteHostIcon({ kind, platform, distro: profile.distro ?? (kind === "wsl" ? profile.name : undefined) });
  const detailMessage = effectiveStatus?.message;
  const networkMessage = effectiveStatus?.networkMessage;
  const name = sanitizeHostSpec(profile.name || targetLabel);
  const parts = [remoteBadgeTooltip({ kind, name, targetLabel, ...(platformLabel ? { platformLabel } : {}), statusText })];
  if (effectiveStatus?.attempt && effectiveStatus.maxAttempts) {
    parts.push(zh
      ? `第 ${effectiveStatus.attempt}/${effectiveStatus.maxAttempts} 次恢复`
      : `Retry ${effectiveStatus.attempt}/${effectiveStatus.maxAttempts}`);
  }

  return {
    kind,
    targetId: profile.id,
    name,
    targetLabel,
    tone,
    statusText,
    tooltip: parts.join(" · "),
    icon,
    ...(platform ? { platform } : {}),
    ...(platformLabel ? { platformLabel } : {}),
    ...(detailMessage ? { detailMessage } : {}),
    ...(networkMessage ? { networkMessage } : {}),
    ...(options?.isPreview ? { isPreview: true } : {}),
  };
}
