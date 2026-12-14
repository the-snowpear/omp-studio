import { createContext, useContext, type ReactNode } from "react";
import { Icon } from "../icons";
import { useI18n } from "../i18n";
import { resolveRuntimeCapabilities, type RuntimeCapabilities } from "./runtimeCapabilities";
import "./runtime195.css";

const DISCONNECTED = resolveRuntimeCapabilities({ version: undefined });

/** What the connected Runtime can serve from the v19.5.0 surface; the shell provides it once per window. */
export const Runtime195Context = createContext<RuntimeCapabilities>(DISCONNECTED);

export function Runtime195Provider({ value, children }: { value: RuntimeCapabilities; children: ReactNode }) {
  return <Runtime195Context.Provider value={value}>{children}</Runtime195Context.Provider>;
}

export function useRuntime195(): RuntimeCapabilities {
  return useContext(Runtime195Context);
}

/** The one line a deliberately opened tab shows when the Runtime is older than v19.5.0. */
export function UpgradeNotice({ compact = false }: { compact?: boolean }) {
  const { t } = useI18n();
  return (
    <div className={`r195-upgrade${compact ? " compact" : ""}`} role="note">
      <Icon name="update" extra="sm" />
      <span>{t("r195.common.upgradeRequired")}</span>
    </div>
  );
}

/** Small "demo" mark for preview-only affordances; hidden with `?marks=off`. */
export function DemoMark({ marks }: { marks: boolean }) {
  const { t } = useI18n();
  return marks ? <span className="r195-demo-mark">{t("r195.common.demo")}</span> : null;
}

/** `12s`, `3m 04s`, `1h 02m` from milliseconds. */
export function formatElapsed(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(total / 3600), m = Math.floor((total % 3600) / 60), s = total % 60;
  if (h > 0) return `${h}h ${String(m).padStart(2, "0")}m`;
  if (m > 0) return `${m}m ${String(s).padStart(2, "0")}s`;
  return `${s}s`;
}
