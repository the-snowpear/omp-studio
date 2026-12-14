import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import type { StudioClient } from "@omp-studio/client-contract";
import type { ExtensionLayerEntry, ExtensionLayersReadResult } from "@omp-studio/studio-protocol";
import { Icon, type IconName } from "../icons";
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
  const { t, resolvedLanguage } = useI18n();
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
  const zh = resolvedLanguage === "zh";
  const all = data?.items ?? [];
  const enabledCount = all.filter(item => item.enabled).length;
  const lockedCount = all.filter(item => item.locked).length;
  const groups = SOURCE_ORDER.map(source => ({ source, rows: items.filter(item => item.source === source) })).filter(group => group.rows.length > 0);
  let order = 0;

  return <div className="ext-layers">
    <div className="ext-toolbar">
      <div className="seg ext-scope" role="group" aria-label={t("r195.ext.scopeAria")}>
        <button type="button" className={scope === "global" ? "active" : ""} aria-pressed={scope === "global"} onClick={() => setScope("global")}><Icon name="globe" extra="xs" />{t("r195.ext.global")}</button>
        <button type="button" className={scope === "project" ? "active" : ""} aria-pressed={scope === "project"} disabled={!projectAvailable}
          data-tip={projectAvailable ? undefined : t("r195.ext.noProject")} onClick={() => setScope("project")}><Icon name="folder" extra="xs" />{t("r195.ext.project")}</button>
      </div>
      <label className="ext-search">
        <Icon name="search" extra="sm" />
        <input type="search" value={filter} onChange={event => setFilter(event.target.value)}
          placeholder={t("r195.ext.search")} aria-label={t("r195.ext.search")} />
      </label>
      <DemoMark marks={preview && marks} />
      {data ? <div className="ext-stats" aria-live="polite">
        <span className="cap-sum-stat"><Icon name="layers" extra="xs" /><strong>{all.length}</strong><span className="muted">{zh ? "项" : "total"}</span></span>
        <span className="cap-sum-stat"><span className="dot green" /><strong>{enabledCount}</strong><span className="muted">{zh ? "已启用" : "enabled"}</span></span>
        {lockedCount ? <span className="cap-sum-stat"><Icon name="lock" extra="xs" /><strong>{lockedCount}</strong><span className="muted">{zh ? "已锁定" : "locked"}</span></span> : null}
      </div> : null}
    </div>
    <p className="ext-layers-hint" key={`${scope}-hint`}><Icon name="info" extra="xs" />{scope === "global" ? t("r195.ext.globalHint") : t("r195.ext.projectHint")}</p>
    {error ? <p className="r195-error" role="alert">{error}</p> : null}
    {loading && !data ? <div className="ext-empty" role="status"><span className="spinner" aria-hidden="true" /><span>{t("r195.common.loading")}</span></div> : null}
    {data && items.length === 0 ? <div className="ext-empty">
      <span className="ext-tile is-lg" data-source="none" aria-hidden="true"><Icon name={filter ? "search" : "puzzle"} /></span>
      <strong>{filter ? t("r195.ext.noMatch") : t("r195.ext.empty")}</strong>
      {filter ? <button type="button" className="btn small outline" onClick={() => setFilter("")}>{zh ? "清除搜索" : "Clear search"}</button> : null}
    </div> : null}
    <div className="ext-groups" key={`${scope}-groups`}>
      {groups.map(group => <section className="ext-group" key={group.source} aria-label={t(`r195.ext.source.${group.source}`)}>
        <header className="ext-group-head">
          <span className="ext-group-title">{t(`r195.ext.source.${group.source}`)}</span>
          <span className="ext-group-count">{group.rows.length}</span>
          <span className="ext-group-rule" aria-hidden="true" />
        </header>
        <ul className="ext-layers-list">
          {group.rows.map(item => {
            const state = scope === "global" ? item.globalState : item.projectState;
            const lockText = item.locked ? t(`r195.ext.lock.${item.lockReason ?? "policy-locked"}`) : "";
            return <li key={item.id} className={`ext-layer-row${item.locked ? " locked" : ""}${item.enabled ? " is-on" : ""}${pending === item.id ? " is-pending" : ""}`}
              style={{ "--i": Math.min(order++, 8) } as CSSProperties}>
              <div className="ext-layer-summary">
                <span className="ext-tile" data-source={item.source} aria-hidden="true"><Icon name={SOURCE_ICON[item.source]} extra="sm" /></span>
                <div className="ext-layer-main">
                  <div className="ext-layer-title">
                    <span className="ext-layer-name">{item.name}</span>
                    <span className={`r195-pill ${SOURCE_TONE[item.source]}`}>{t(`r195.ext.source.${item.source}`)}</span>
                    {state !== "default" ? <span className="ext-layer-state" data-state={state}>{t(`r195.ext.state.${state}`)}</span> : null}
                  </div>
                  {item.description ? <p className="ext-layer-desc">{item.description}</p> : null}
                </div>
                <div className="ext-layer-actions">
                  <span className="ext-layer-live" data-on={item.enabled ? "" : undefined}>
                    {pending === item.id ? <span className="spinner" aria-hidden="true" /> : <i aria-hidden="true" />}
                    {item.enabled ? (zh ? "生效中" : "Active") : (zh ? "未生效" : "Inactive")}
                  </span>
                  <span data-tip={lockText || undefined}>
                    <Switch checked={item.enabled} disabled={item.locked || pending !== null || !runtime.has("extensions.layers.set")} label={t("r195.ext.toggle", { name: item.name })} onChange={next => void toggle(item, next)} />
                  </span>
                </div>
              </div>
              {item.locked ? <p className="ext-layer-lock"><Icon name="lock" extra="xs" /><span>{lockText}</span>{item.lockedByLayer ? <span className="ext-layer-lock-by">{LOCK_LAYER[item.lockedByLayer]?.[zh ? 0 : 1] ?? item.lockedByLayer}</span> : null}</p> : null}
            </li>;
          })}
        </ul>
      </section>)}
    </div>
  </div>;
}

const SOURCE_ORDER: ExtensionLayerEntry["source"][] = ["builtin", "user", "project", "plugin"];
const SOURCE_ICON: Record<ExtensionLayerEntry["source"], IconName> = { builtin: "shield", user: "user", project: "folder", plugin: "puzzle" };
const LOCK_LAYER: Record<string, readonly [string, string]> = { global: ["来自全局层", "Global layer"], project: ["来自项目层", "Project layer"], env: ["来自环境变量", "Environment"], overlay: ["来自覆盖层", "Overlay"], policy: ["来自策略", "Policy"] };
const SOURCE_TONE: Record<ExtensionLayerEntry["source"], string> = { builtin: "blue", user: "green", project: "purple", plugin: "amber" };
