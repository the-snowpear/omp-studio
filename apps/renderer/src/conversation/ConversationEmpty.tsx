import { useEffect, useMemo, useState } from "react";
import type { SessionHistoryEntry, SessionHistoryReadModel, StudioClient, TokenUsageReadModel, WorkspaceId } from "@omp-studio/client-contract";
import { getCachedUsage, readCachedUsage } from "../conversationWorkspace/projectReads";
import { Icon } from "../icons";
import { useI18n } from "../i18n";
import { usePreviewMode } from "../preview/PreviewContext";
import { useOperatorProfile } from "../settings/operatorProfile";
import {
  EMPTY_USAGE,
  buildPreviewUsage,
  fmtTokens,
  totalsByDayFromUsage,
} from "../usage/tokenUsage";
import { startUsagePolling } from "../usage/usagePolling";
import { buildActivityHeatmap, heatCellTip } from "./activityHeatmap";
import { collectHistoryRecents, collectPreviewRecents, type EmptyRecentRow } from "./emptyRecents";

export function greetingPart(now = new Date(), lang: "zh" | "en" = "zh"): string {
  const hour = now.getHours();
  if (hour < 5) return lang === "en" ? "Good late night" : "夜深了";
  if (hour < 11) return lang === "en" ? "Good morning" : "上午好";
  if (hour < 13) return lang === "en" ? "Good day" : "中午好";
  if (hour < 18) return lang === "en" ? "Good afternoon" : "下午好";
  return lang === "en" ? "Good evening" : "晚上好";
}

export function ConversationEmpty({
  client,
  history,
  workspaceId,
  projectName,
  runningSessionId,
  waitingSessionId,
  hiddenPreviewThreadIds,
  onSelectThread,
  onSelectPreviewThread,
  onOpenHistory,
  runtimeConnected = true,
}: {
  client?: StudioClient;
  history?: SessionHistoryReadModel;
  workspaceId?: WorkspaceId;
  projectName?: string;
  runningSessionId?: string;
  waitingSessionId?: string;
  hiddenPreviewThreadIds?: ReadonlySet<string>;
  onSelectThread?: (entry: SessionHistoryEntry) => void;
  onSelectPreviewThread?: (threadId: string) => void;
  onOpenHistory: () => void;
  /** Real-mode subtitle: do not claim Runtime is ready when it is not. */
  runtimeConnected?: boolean;
}) {
  const { t, resolvedLanguage } = useI18n();
  const effectiveProjectName = projectName ?? t("conversation.noProjectSelected");
  const { preview, marks } = usePreviewMode();
  const { profile } = useOperatorProfile();
  const previewUsage = useMemo(() => buildPreviewUsage(), []);
  const [liveUsage, setLiveUsage] = useState<TokenUsageReadModel | null>(() =>
    !preview && client ? getCachedUsage(client, resolvedLanguage) ?? null : null);
  const [fetchedHistory, setFetchedHistory] = useState<SessionHistoryReadModel | undefined>(undefined);

  useEffect(() => {
    if (preview || !client) {
      setLiveUsage(null);
      return;
    }
    setLiveUsage(getCachedUsage(client, resolvedLanguage) ?? null);
    let cancelled = false;
    const load = async () => {
      try {
        const next = await readCachedUsage(client, resolvedLanguage);
        if (!cancelled) setLiveUsage(next);
      } catch {
        if (!cancelled && !getCachedUsage(client, resolvedLanguage)) {
          setLiveUsage({
            ...EMPTY_USAGE,
            generatedAt: new Date().toISOString(),
            unavailableReason: resolvedLanguage === "en" ? "Failed to load usage." : "用量读取失败。",
          });
        }
      }
    };
    let timer: ReturnType<typeof setTimeout> | undefined;
    let stopPolling: (() => void) | undefined;
    const frame = requestAnimationFrame(() => {
      timer = setTimeout(() => { stopPolling = startUsagePolling({ load }); }, 0);
    });
    return () => {
      cancelled = true;
      cancelAnimationFrame(frame);
      clearTimeout(timer);
      stopPolling?.();
    };
  }, [preview, client, resolvedLanguage]);

  useEffect(() => {
    if (preview || !client || history !== undefined) {
      setFetchedHistory(undefined);
      return;
    }
    let cancelled = false;
    void client.query("history.list", { limit: 20, status: "active", ...(workspaceId === undefined ? {} : { workspaceId }) }).then(
      (next) => { if (!cancelled) setFetchedHistory(next); },
      () => { if (!cancelled) setFetchedHistory({ entries: [], total: 0 }); },
    );
    return () => { cancelled = true; };
  }, [preview, client, history, workspaceId]);

  const usage = preview ? previewUsage : (liveUsage ?? EMPTY_USAGE);
  const heatmap = useMemo(
    () => buildActivityHeatmap(totalsByDayFromUsage(usage), Date.now(), resolvedLanguage),
    [usage, resolvedLanguage],
  );
  const recents = useMemo((): EmptyRecentRow[] => {
    if (preview) return collectPreviewRecents(hiddenPreviewThreadIds ?? new Set(), resolvedLanguage);
    const entries = (history ?? fetchedHistory)?.entries ?? [];
    return collectHistoryRecents({
      entries,
      projectName: effectiveProjectName,
      ...(runningSessionId === undefined ? {} : { runningSessionId }),
      ...(waitingSessionId === undefined ? {} : { waitingSessionId }),
      lang: resolvedLanguage,
    });
  }, [effectiveProjectName, fetchedHistory, hiddenPreviewThreadIds, history, resolvedLanguage, preview, runningSessionId, waitingSessionId]);

  const greet = `${greetingPart(new Date(), resolvedLanguage)}，${profile.displayName}`;
  const usageReason = !preview && liveUsage?.unavailableReason ? liveUsage.unavailableReason : undefined;

  return (
    <div className="convo-empty" role="region" aria-labelledby="ceGreet">
      <div className="ce-hero">
        <svg className="ce-pi ce-anim" style={{ ["--beat" as string]: 0 }} viewBox="0 0 321 309" aria-hidden="true">
          <defs>
            <linearGradient id="piStroke" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0" stopColor="#a78bf0" stopOpacity=".95" />
              <stop offset=".5" stopColor="#a78bf0" stopOpacity=".75" />
              <stop offset="1" stopColor="#a78bf0" stopOpacity=".55" />
            </linearGradient>
          </defs>
          <path className="ce-pi-glyph" d="M20 20 H301 V79 H231 V289 H173 V79 H116 V219 H58 V79 H20 Z" />
        </svg>
        <h1 className="ce-greet ce-anim" style={{ ["--beat" as string]: 3 }} id="ceGreet">{greet}</h1>
        <p className="ce-sub ce-anim" style={{ ["--beat" as string]: 4 }}>
          {preview && marks
            ? t("home.previewSubtitle")
            : runtimeConnected
              ? t("home.readySubtitle")
              : t("home.disconnectedSubtitle")}
        </p>
      </div>

      <section className="ce-heat" aria-labelledby="ceHeatH">
        <div className="ce-heat-head ce-anim" style={{ ["--beat" as string]: 6 }}>
          <h2 id="ceHeatH"><span className="ce-heat-pi" aria-hidden="true">π</span>{t("home.activityHeatmap")}{preview && marks ? <span className="chip purple xs">{t("common.demo")}</span> : null}</h2>
          <span className="ce-heat-stats">
            {usageReason
              ? usageReason
              : <>{t("home.thisYear")} · <b>{fmtTokens(heatmap.tokens)}</b> tok · <b>{heatmap.activeDays}</b> {t("home.activeDays")}</>}
          </span>
        </div>
        <div className="ce-heat-board" style={{ ["--ce-weeks" as string]: String(heatmap.weeks) }}>
          <div className="ce-heat-months" aria-hidden="true">
            {heatmap.months.map((month) => (
              <span key={`${month.week}-${month.label}`} style={{ ["--mw" as string]: String(month.week) }}>{month.label}</span>
            ))}
          </div>
          <div className="ce-heat-days" aria-hidden="true">
            <span style={{ gridRowStart: 1 }}>{resolvedLanguage === "en" ? "Mon" : "一"}</span>
            <span style={{ gridRowStart: 3 }}>{resolvedLanguage === "en" ? "Wed" : "三"}</span>
            <span style={{ gridRowStart: 5 }}>{resolvedLanguage === "en" ? "Fri" : "五"}</span>
          </div>
          <div className="ce-heat-cells">
            {heatmap.cells.map((cell) => (
              <span
                key={cell.ts}
                className={cell.future || cell.pad ? "ce-hc is-future" : "ce-hc"}
                data-l={cell.level}
                data-tip={heatCellTip(cell, resolvedLanguage)}
                style={{ ["--cw" as string]: cell.week, ["--cd" as string]: cell.dow }}
              />
            ))}
          </div>
          <div className="ce-heat-legend" aria-hidden="true">
            {t("home.less")}{[0, 1, 2, 3, 4].map((level) => <i key={level} data-l={level} />)}{t("home.more")}
          </div>
        </div>
      </section>

      <section className="ce-recent ce-anim" style={{ ["--beat" as string]: 9 }} aria-labelledby="ceRecentH">
        <div className="ce-recent-head">
          <h2 id="ceRecentH">{t("conversation.recentConversations")}</h2>
          <button type="button" className="ce-history" onClick={onOpenHistory}>
            <Icon name="history" extra="sm" />{t("conversation.allHistory")}
          </button>
        </div>
        <div className="ce-rows">
          {recents.length ? recents.map((row) => {
            const dot = row.status === "running" ? "green pulse" : row.status === "approval" ? "amber" : "gray";
            return (
              <button
                key={row.id}
                type="button"
                className="ce-row"
                aria-label={`${t("conversation.continueConversation", { title: row.title })} (${row.statusLabel}, ${row.time})`}
                onClick={() => {
                  if (preview) {
                    if (row.previewThreadId) onSelectPreviewThread?.(row.previewThreadId);
                    return;
                  }
                  if (row.entry) onSelectThread?.(row.entry);
                }}
              >
                <span className={`dot ${dot}`} aria-hidden="true" />
                <span className="ce-row-title">{row.title}</span>
                <span className="ce-row-meta">
                  <span className="ce-meta-proj">{row.project}</span>
                  <span className="ce-meta-sep" aria-hidden="true" />
                  {row.time}
                </span>
              </button>
            );
          }) : (
            <div className="ce-recent-empty">{t("conversation.noRecentConversations")}</div>
          )}
        </div>
      </section>
    </div>
  );
}
