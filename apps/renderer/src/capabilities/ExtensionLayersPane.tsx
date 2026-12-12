import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { StudioClient } from "@omp-studio/client-contract";
import type { ExtensionLayerEntry, ExtensionLayersReadResult } from "@omp-studio/studio-protocol";
import { Icon } from "../icons";
import { useI18n } from "../i18n";
import { hostErrorMessage, waitReceipt } from "../hostError";
import { usePreviewMode } from "../preview/PreviewContext";
import { previewExtensionLayers } from "../preview/runtime195Preview";
import { Switch } from "../settings/SettingRow";
import { DemoMark, UpgradeNotice, useRuntime195 } from "../client/Runtime195Context";
import "../client/runtime195.css";
import "./extensionLayers.css";

type Scope = "global" | "project";

/**
 * Capabilities › Extensions. Reads `extensions.layers.get` for one scope and
 * writes `extensions.layers.set`; rows that a higher layer locks are shown
 * greyed out with the reason instead of a dead switch.
 */
export function ExtensionLayersPane({ client, sessionId, visible }: { client: StudioClient; sessionId?: string | undefined; visible: boolean }) {
  const { t } = useI18n();
  const { preview, marks } = usePreviewMode();
  const runtime = useRuntime195();
  const supported = preview || runtime.has("extensions.layers.get");
  const [scope, setScope] = useState<Scope>("global");
  const [remote, setData] = useState<ExtensionLayersReadResult | null>(null);
  const [demo, setDemo] = useState(previewExtensionLayers);
  const data = preview ? demo : remote;
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [pending, setPending] = useState<string | null>(null);
  const [filter, setFilter] = useState("");

  const epoch = useRef(0);
  const load = useCallback(async (nextScope: Scope) => {
    const current = ++epoch.current;
    if (preview) { setLoading(false); return; }
    setLoading(true); setError("");
    try {
      const result = await client.query("extensions.layers.get", { ...(sessionId ? { sessionId } : {}), scope: nextScope });
      if (epoch.current === current) setData(result);
    } catch (cause) { if (epoch.current === current) setError(hostErrorMessage(cause, t("r195.ext.loadFailed"))); }
    finally { if (epoch.current === current) setLoading(false); }
  }, [client, preview, sessionId, t]);

  useEffect(() => {
    if (visible && supported) {
      setError(""); setData(null);
      void load(scope);
    }
    return () => { epoch.current++; };
  }, [visible, supported, scope, load]);

  const toggle = async (entry: ExtensionLayerEntry, enabled: boolean) => {
    if (entry.locked) return;
    if (preview) {
      setDemo(current => ({ ...current, items: current.items.map(item => item.id !== entry.id ? item : { ...item, enabled, [scope === "global" ? "globalState" : "projectState"]: enabled ? "enabled" : "disabled" }) }));
      return;
    }
    const current = epoch.current;
    setPending(entry.id); setError("");
    try {
      const handle = await client.command("extensions.layers.set", { ...(sessionId ? { sessionId } : {}), id: entry.id, enabled, scope });
      await waitReceipt(client, handle.requestId, 15_000);
      if (current === epoch.current) await load(scope);
    } catch (cause) { setError(hostErrorMessage(cause, t("r195.ext.saveFailed"))); }
    finally { setPending(null); }
  };

  const items = useMemo(() => {
    const query = filter.trim().toLowerCase();
    return (data?.items ?? []).filter(item => !query || item.name.toLowerCase().includes(query) || (item.description ?? "").toLowerCase().includes(query));
  }, [data, filter]);

  if (!supported) return <div className="ext-layers"><UpgradeNotice /></div>;
  const projectAvailable = data?.projectAvailable ?? true;

  return <div className="ext-layers">
    <div className="ext-layers-head">
      <div className="seg" role="group" aria-label={t("r195.ext.scopeAria")}>
        <button type="button" className={scope === "global" ? "active" : ""} aria-pressed={scope === "global"} onClick={() => setScope("global")}>{t("r195.ext.global")}</button>
        <button type="button" className={scope === "project" ? "active" : ""} aria-pressed={scope === "project"} disabled={!projectAvailable}
          data-tip={projectAvailable ? undefined : t("r195.ext.noProject")} onClick={() => setScope("project")}>{t("r195.ext.project")}</button>
      </div>
      <input className="input ext-layers-search" type="search" value={filter} onChange={event => setFilter(event.target.value)}
        placeholder={t("r195.ext.search")} aria-label={t("r195.ext.search")} />
      <DemoMark marks={preview && marks} />
    </div>
    <p className="muted small ext-layers-hint">{scope === "global" ? t("r195.ext.globalHint") : t("r195.ext.projectHint")}</p>
    {error ? <p className="r195-error" role="alert">{error}</p> : null}
    {loading && !data ? <p className="r195-empty" role="status">{t("r195.common.loading")}</p> : null}
    {data && items.length === 0 ? <p className="r195-empty">{filter ? t("r195.ext.noMatch") : t("r195.ext.empty")}</p> : null}
    <ul className="ext-layers-list">
      {items.map(item => {
        const state = scope === "global" ? item.globalState : item.projectState;
        return <li key={item.id} className={`ext-layer-row${item.locked ? " locked" : ""}`}>
          <div className="ext-layer-main">
            <div className="ext-layer-title">
              <span className="ext-layer-name">{item.name}</span>
              <span className={`r195-pill ${SOURCE_TONE[item.source]}`}>{t(`r195.ext.source.${item.source}`)}</span>
              {state !== "default" ? <span className="ext-layer-state">{t(`r195.ext.state.${state}`)}</span> : null}
            </div>
            {item.description ? <p className="ext-layer-desc">{item.description}</p> : null}
            {item.locked ? <p className="ext-layer-lock"><Icon name="lock" extra="xs" />{t(`r195.ext.lock.${item.lockReason ?? "policy-locked"}`)}</p> : null}
          </div>
          <span data-tip={item.locked ? t(`r195.ext.lock.${item.lockReason ?? "policy-locked"}`) : undefined}>
            <Switch checked={item.enabled} disabled={item.locked || pending !== null || !runtime.has("extensions.layers.set")} label={t("r195.ext.toggle", { name: item.name })} onChange={next => void toggle(item, next)} />
          </span>
        </li>;
      })}
    </ul>
  </div>;
}

const SOURCE_TONE: Record<ExtensionLayerEntry["source"], string> = { builtin: "blue", user: "green", project: "purple", plugin: "amber" };
