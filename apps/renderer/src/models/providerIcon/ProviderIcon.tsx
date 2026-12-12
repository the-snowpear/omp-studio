import { usePreviewMode } from "../../preview/PreviewContext";
import { useSyncExternalStore, type CSSProperties, type ReactNode } from "react";
import { Brand } from "../../brands";
import { resolveProviderIcon, siteIconKey, siteIconUrl, type ProviderIconPref, type ProviderIconSubject, type ResolvedProviderIcon } from "./providerIconModel";
import { providerIconStore, type ProviderIconState } from "./providerIconStore";
import "./providerIcon.css";

export type ProviderIconVariant = "inline" | "tile" | "hero";

/** Fill in what the caller did not pass from the remembered provider directory. */
export function providerSubject(state: ProviderIconState, subject: ProviderIconSubject): ProviderIconSubject {
  return withDirectoryEntry(subject, state.directory[subject.id]);
}

function withDirectoryEntry(subject: ProviderIconSubject, known: ProviderIconState["directory"][string] | undefined): ProviderIconSubject {
  return {
    id: subject.id,
    name: subject.name || known?.name,
    website: subject.website ?? known?.website,
    endpointUrl: subject.endpointUrl ?? known?.endpointUrl,
  };
}

function useIconChoice(subject: ProviderIconSubject, override?: ProviderIconPref | null) {
  const { preview } = usePreviewMode();
  const store = providerIconStore(preview);
  const snapshot = store.getSnapshot;
  const known = useSyncExternalStore(store.subscribe, () => snapshot().directory[subject.id]);
  const pref = useSyncExternalStore(store.subscribe, () => snapshot().prefs[subject.id]);
  const full = withDirectoryEntry(subject, known);
  const key = siteIconKey(siteIconUrl(full));
  const site = useSyncExternalStore(store.subscribe, () => key ? snapshot().sites[key]?.icon : undefined);
  const choice = override === undefined ? pref : override;
  return { choice, icon: resolveProviderIcon(full, choice ?? undefined, site) };
}

export function ProviderIconView({ icon, variant = "inline" }: { icon: ResolvedProviderIcon; variant?: ProviderIconVariant }) {
  const size = variant === "inline" ? "sm" : "lg";
  const body = icon.kind === "brand"
    ? <Brand id={icon.brand} extra={size} />
    : icon.kind === "image"
      ? <img className={`brand ${size} prov-ic-img`} src={icon.src} alt="" draggable={false} />
      : null;
  if (icon.kind === "letters") {
    return (
      <span className={`prov-mono is-${variant}`} style={{ "--mono": icon.color } as CSSProperties} aria-hidden="true">
        {icon.text}
      </span>
    );
  }
  if (variant === "inline") return body;
  return <span className={`pv-brand prov-tile is-${variant}`} aria-hidden="true">{body}</span>;
}

/**
 * A provider's icon wherever providers appear. Pass what the caller knows
 * (name, URLs); the rest comes from the local provider directory.
 */
export function ProviderIcon({ variant = "inline", pref, fallback, ...subject }: ProviderIconSubject & {
  variant?: ProviderIconVariant;
  /** Runtime configuration is used when no local source is selected. */
  fallback?: ReactNode;
  /** Use this choice instead of the stored one (`null` = no choice), e.g. for a provider not saved yet. */
  pref?: ProviderIconPref | null | undefined;
}) {
  const { choice, icon } = useIconChoice(subject, pref);
  if (fallback && (!choice || choice.mode === "auto")) return <>{fallback}</>;
  return <ProviderIconView icon={icon} variant={variant} />;
}
