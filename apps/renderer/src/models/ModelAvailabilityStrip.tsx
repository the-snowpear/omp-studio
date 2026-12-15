import type { ReactNode } from "react";
import type { ModelAvailability } from "@omp-studio/client-contract";
import { Icon } from "../icons";
import { useI18n } from "../i18n";
import "./modelServices.css";

/**
 * Header of the provider list: the counts, where `availableModels` came from,
 * and the page's single refresh. Static recommendations and saved credentials
 * never make a model verified; only the current Runtime registry does.
 */
export function ModelAvailabilityStrip({ counts, availability, refreshing, canRefresh, runtimeRefresh, demo, onRefresh, children }: {
  counts: string;
  availability: ModelAvailability | undefined;
  refreshing: boolean;
  canRefresh: boolean;
  /** Whether the page already has a Runtime connection. */
  runtimeRefresh: boolean;
  demo: boolean;
  onRefresh(): void;
  /** Primary actions after the refresh button. */
  children?: ReactNode;
}) {
  const { resolvedLanguage } = useI18n(), zh = resolvedLanguage === "zh";
  const tr = (zhText: string, enText: string) => zh ? zhText : enText;
  const verified = availability?.status === "verified" && availability.source === "runtime";
  const total = availability?.total;
  const title = verified
    ? tr("可用模型来自当前 Runtime", "Available models come from the current Runtime")
    : tr("未经 Runtime 验证", "Not verified by a Runtime");
  const detail = verified
    ? [
        total === undefined ? undefined : tr(`${total.toLocaleString()} 个已授权模型`, `${total.toLocaleString()} authorized models`),
        availability?.truncated ? tr("仅显示部分模型", "Only part of the catalog is shown") : undefined,
        availability?.version ? `${tr("代次", "generation")} ${availability.version.slice(0, 8)}` : undefined,
      ].filter(Boolean).join(" · ")
    : availability?.reason ?? tr("下面是本地配置与静态推荐目录，可以照常编辑，但不代表已授权或可调用。", "Below are local configuration and static recommendations. You can edit them, but they do not mean a model is authorized or callable.");
  const refreshTip = runtimeRefresh
    ? tr("让当前 Runtime 重新拉取在线目录与凭据授权，完成后重读", "Ask the current Runtime to re-fetch online catalogs and credential grants, then reload")
    : tr("尝试连接当前工作区的 Runtime 并刷新授权目录。没有工作区时仅更新本地缓存。", "Connect to the workspace Runtime and refresh authorized models. Without a workspace, only the local cache is updated.");
  /* Verified is the normal state: fold the model total into the counts and keep the rest in a tip.
     Unverified means the list below is not authoritative, so it gets its own visible line. */
  const verifiedCounts = verified && total !== undefined ? `${counts} · ${tr(`${total.toLocaleString()} 个已授权模型`, `${total.toLocaleString()} authorized models`)}` : counts;
  return <div className="mc-pv-head">
    <div className="mc-pv-head-text">
      <b className="mc-pv-counts" role="status" data-tip={verified ? `${title} · ${detail}` : undefined}>
        {verifiedCounts}
        {verified ? <Icon name="shield" extra="sm" /> : null}
        {demo ? <span className="chip gray xs">{tr("演示", "Demo")}</span> : null}
      </b>
      {!verified ? <p className="mc-availability is-unverified" role="status">
        <Icon name="alert" extra="sm" />
        <span><span className="mc-availability-title">{title}</span><span className="mc-availability-detail"> · {detail}</span></span>
      </p> : null}
    </div>
    <div className="mc-pv-head-acts">
      <button type="button" className="btn outline" disabled={!canRefresh || refreshing} data-tip={refreshTip} onClick={onRefresh}>
        {refreshing ? <span className="spinner" aria-hidden="true" /> : <Icon name="refresh" extra="sm" />}
        {runtimeRefresh ? tr("刷新授权目录", "Refresh authorized models") : tr("刷新模型状态", "Refresh model status")}
      </button>
      {children}
    </div>
  </div>;
}
