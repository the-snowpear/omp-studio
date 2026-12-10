import { useEffect, useId, useMemo, useState } from "react";
import type { SessionHistoryEntry, SessionHistoryReadModel, StudioClient, TokenUsageReadModel, WorkspaceId } from "@omp-studio/client-contract";
import { CHAT_WORKSPACE_ID } from "@omp-studio/client-contract";
import type { SessionKind } from "@omp-studio/studio-protocol";
import { getPreviewChatProject } from "../preview/fixtures";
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
import "./chatWelcome.css";

export function greetingPart(now = new Date(), lang: "zh" | "en" = "zh"): string {
  const hour = now.getHours();
  if (hour < 5) return lang === "en" ? "Good late night" : "夜深了";
  if (hour < 11) return lang === "en" ? "Good morning" : "上午好";
  if (hour < 13) return lang === "en" ? "Good day" : "中午好";
  if (hour < 18) return lang === "en" ? "Good afternoon" : "下午好";
  return lang === "en" ? "Good evening" : "晚上好";
}

type ConversationEmptyProps = {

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
  sessionKind?: SessionKind;
  chatAvailable?: boolean;
  ssh?: boolean;
  canChangeKind?: boolean;
  onChangeSessionKind?: ((kind: SessionKind) => void) | undefined;
  onChooseAgentWorkspace?: (() => void) | undefined;
};

export function ConversationEmpty(props: ConversationEmptyProps) {
  const { t } = useI18n();
  const panelId = useId();
  const sessionKind = props.sessionKind ?? "agent";
  const switchable = props.canChangeKind && props.onChangeSessionKind !== undefined;
  const content = sessionKind === "chat" || switchable && !props.workspaceId
    ? <ConversationDraftWelcome {...props} />
    : <AgentWelcome {...props} />;
  if (!switchable) return content;
  return <div className="conversation-draft-welcome">
    <ConversationKindTabs {...props} panelId={panelId} />
    <div role="tabpanel" id={panelId} aria-labelledby={panelId + "-" + sessionKind}>
      {props.chatAvailable === false ? <p className="chat-welcome-note">{t(props.ssh ? "chatComposer.sshUnavailable" : "chatComposer.chatUnavailable")}</p> : null}
      {content}
    </div>
  </div>;
}

const SESSION_KINDS = ["agent", "chat"] as const;

function ConversationKindTabs({
  sessionKind = "agent", chatAvailable = true, ssh, onChangeSessionKind, panelId,
}: Pick<ConversationEmptyProps, "sessionKind" | "chatAvailable" | "ssh" | "onChangeSessionKind"> & { panelId: string }) {
  const { t } = useI18n();
  if (!onChangeSessionKind) return null;
  const isChat = sessionKind === "chat";
  const unavailable = t(ssh ? "chatComposer.sshUnavailable" : "chatComposer.chatUnavailable");
  return <div className="chat-welcome-switch" role="tablist"
    aria-label={t("chatComposer.sessionType")}
    onKeyDown={event => {
      if (event.key !== "ArrowLeft" && event.key !== "ArrowRight" && event.key !== "Home" && event.key !== "End") return;
      event.preventDefault();
      const next = !chatAvailable || event.key === "Home" ? "agent" : event.key === "End" || !isChat ? "chat" : "agent";
      event.currentTarget.querySelector<HTMLButtonElement>(next === "agent" ? '[data-kind="agent"]' : '[data-kind="chat"]')?.focus();
      onChangeSessionKind(next);
    }}>
    {SESSION_KINDS.map(kind => {
      const disabled = kind === "chat" && !chatAvailable;
      return <button key={kind} id={panelId + "-" + kind} type="button" role="tab"
        data-kind={kind} aria-selected={sessionKind === kind} aria-controls={panelId}
        aria-disabled={disabled || undefined} tabIndex={sessionKind === kind ? 0 : -1}
        data-tip={disabled ? unavailable : undefined} onClick={() => { if (!disabled) onChangeSessionKind(kind); }}>
        <Icon name={kind === "chat" ? "message" : "terminal"} extra="sm" />
        <span>{kind === "chat" ? "Chat" : "Agent"}</span>
        <small>{t(kind === "chat" ? "chatComposer.chatDetail" : "chatComposer.agentDetail")}</small>
      </button>;
    })}
  </div>;
}

function ConversationDraftWelcome({
  sessionKind = "agent",
  onChooseAgentWorkspace,
  client,
  workspaceId,
  runningSessionId,
  hiddenPreviewThreadIds,
  onSelectThread,
  onSelectPreviewThread,
  onOpenHistory,
  runtimeConnected,
}: ConversationEmptyProps) {
  const { t, resolvedLanguage } = useI18n();
  const { preview, marks } = usePreviewMode();
  const headingId = useId();
  const isChat = sessionKind === "chat";
  const projectMissing = !isChat && !workspaceId;
  const [history, setHistory] = useState<readonly SessionHistoryEntry[]>([]);

  useEffect(() => {
    if (!isChat || preview || !client) return;
    let active = true;
    void client.query("history.list", { workspaceId: CHAT_WORKSPACE_ID, limit: 3, status: "active" }).then(
      result => { if (active) setHistory(result.entries); },
      () => { if (active) setHistory([]); },
    );
    return () => { active = false; };
  }, [client, isChat, preview, resolvedLanguage]);

  const recents = !isChat ? [] : preview
    ? getPreviewChatProject(resolvedLanguage === "zh").threads
      .filter(thread => thread.status !== "archived" && !hiddenPreviewThreadIds?.has(thread.id))
      .slice(0, 3).map(thread => ({ id: thread.id, title: thread.title, time: thread.time, open: () => onSelectPreviewThread?.(thread.id) }))
    : collectHistoryRecents({ entries: history, projectName: "", lang: resolvedLanguage, ...(runningSessionId ? { runningSessionId } : {}) })
      .map(row => ({ ...row, open: () => { if (row.entry) onSelectThread?.(row.entry); } }));

  return <div className="chat-welcome" role="region" aria-labelledby={headingId}>
    <div className="chat-welcome-panel">
      <div className="chat-welcome-hero" data-kind={sessionKind}>
        <span className="chat-welcome-glyph" aria-hidden="true">{isChat ? <Icon name="message" /> : "π"}</span>
        <h1 id={headingId}>{t(isChat ? "chatComposer.chatWelcome" : "chatComposer.agentWelcome")}</h1>
        <p>{t(isChat ? "chatComposer.chatDescription" : "chatComposer.agentDescription")}</p>
      </div>
      {projectMissing ? <div className="chat-welcome-project">
        <p>{t("chatComposer.noProject")}</p>
        {onChooseAgentWorkspace ? <button type="button" className="btn outline" onClick={onChooseAgentWorkspace}>
          <Icon name="folder-open" extra="sm" />{t("chatComposer.chooseFolder")}
        </button> : null}
      </div> : null}
      {!preview && runtimeConnected === false ? <p className="chat-welcome-note">{t("home.disconnectedSubtitle")}</p> : null}
      {recents.length ? <section className="chat-welcome-recents" aria-labelledby={headingId + "-recent"}>
        <header>
          <h2 id={headingId + "-recent"}>{t("chatComposer.recent")}{preview && marks ? <span className="chip gray xs">{t("common.demo")}</span> : null}</h2>
          <button type="button" className="ce-history" onClick={onOpenHistory}>{t("conversation.allHistory")}</button>
        </header>
        {recents.map(row => <button key={row.id} type="button" className="chat-welcome-recent" onClick={row.open}>
          <Icon name="message" extra="sm" /><span>{row.title}</span><time>{row.time}</time><Icon name="chevron-r" extra="xs" />
        </button>)}
      </section> : null}
    </div>
  </div>;
}

function AgentWelcome({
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
}: ConversationEmptyProps) {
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
