import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent } from "react";
import type { SessionHistoryEntry, SessionHistoryReadModel, StudioClient, TokenUsageReadModel, WorkspaceId } from "@omp-studio/client-contract";
import { CHAT_WORKSPACE_ID } from "@omp-studio/client-contract";
import type { SessionKind } from "@omp-studio/studio-protocol";
import { getPreviewChatProject } from "../preview/fixtures";
import { getCachedUsage, readCachedUsage } from "../conversationWorkspace/projectReads";
import { Icon } from "../icons";
import { MOTION_EASE, MOTION_MS, MOTION_SLACK_MS, motionReduced } from "../motion";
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
  hiddenRecentIds?: ReadonlySet<string>;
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
  /** The draft page draws one shared watermark that morphs between kinds;
      each page then leaves an empty slot where its own mark would be. */
  sharedMark?: boolean;
};

export function ConversationEmpty(props: ConversationEmptyProps) {
  const { t } = useI18n();
  const panelId = useId();
  const sessionKind = props.sessionKind ?? "agent";
  const switchable = props.canChangeKind && props.onChangeSessionKind !== undefined;
  const swap = useKindSwap(sessionKind);
  if (!switchable) {
    return <div className="conversation-welcome-solo" data-welcome-kind={sessionKind}>
      <WelcomeFor {...props} kind={sessionKind} />
    </div>;
  }
  const layers: { kind: SessionKind; key: string; leaving: boolean }[] = [];
  if (swap.outgoing) layers.push({ kind: swap.outgoing.kind, key: swap.outgoing.kind + ":" + swap.outgoing.gen, leaving: true });
  layers.push({ kind: sessionKind, key: sessionKind + ":" + swap.gen, leaving: false });
  return <div className="conversation-draft-welcome" data-kind={sessionKind} data-welcome-kind={sessionKind}>
    <ConversationKindTabs {...props} panelId={panelId} />
    {props.chatAvailable === false ? <p className="ce-note">
      <Icon name="info" extra="sm" />{t(props.ssh ? "chatComposer.sshUnavailable" : "chatComposer.chatUnavailable")}
    </p> : null}
    {/* The two kinds share one grid cell. During a switch the old page stays
        for one short exit (aria-hidden, inert) under the new one, so every
        part crossfades in place instead of the column collapsing and
        regrowing. */}
    <div role="tabpanel" id={panelId} aria-labelledby={panelId + "-" + sessionKind}
      className="cw-stage" data-dir={swap.dir}>
      <MorphMark kind={sessionKind} />
      {layers.map(layer => <div key={layer.key} className="cw-layer"
        data-state={layer.leaving ? "leave" : "enter"}
        data-swap={swap.gen > 0 ? "" : undefined}
        aria-hidden={layer.leaving || undefined} inert={layer.leaving || undefined}>
        <WelcomeFor {...props} kind={layer.kind} sharedMark />
      </div>)}
    </div>
  </div>;
}

type KindSwap = {
  readonly kind: SessionKind;
  /** How many switches so far: keys the entering page so it mounts fresh. */
  readonly gen: number;
  /** The page on its way out, kept for one exit. */
  readonly outgoing: { readonly kind: SessionKind; readonly gen: number } | null;
  /** fwd: towards Chat (the right-hand tab); back: towards Agent. */
  readonly dir: "fwd" | "back";
};

function useKindSwap(kind: SessionKind): KindSwap {
  const [swap, setSwap] = useState<KindSwap>(() => ({ kind, gen: 0, outgoing: null, dir: "fwd" }));
  let current = swap;
  if (swap.kind !== kind) {
    current = {
      kind,
      gen: swap.gen + 1,
      outgoing: motionReduced() ? null : { kind: swap.kind, gen: swap.gen },
      dir: kind === "chat" ? "fwd" : "back",
    };
    setSwap(current);
  }
  const outgoingGen = current.outgoing?.gen;
  useEffect(() => {
    if (outgoingGen === undefined) return;
    // The longest exit is the watermark's crossfade (--dur-slow).
    const timer = window.setTimeout(() => {
      setSwap(prev => prev.outgoing?.gen === outgoingGen ? { ...prev, outgoing: null } : prev);
    }, MOTION_MS.slow + MOTION_SLACK_MS);
    return () => window.clearTimeout(timer);
  }, [outgoingGen]);
  return current;
}

function WelcomeFor(props: ConversationEmptyProps & { kind: SessionKind }) {
  const switchable = props.canChangeKind && props.onChangeSessionKind !== undefined;
  if (props.kind === "chat") return <ChatWelcome {...props} />;
  if (switchable && !props.workspaceId) return <AgentSetupWelcome {...props} />;
  return <AgentWelcome {...props} />;
}

const SESSION_KINDS = ["agent", "chat"] as const;

function ConversationKindTabs({
  sessionKind = "agent", chatAvailable = true, ssh, onChangeSessionKind, panelId,
}: Pick<ConversationEmptyProps, "sessionKind" | "chatAvailable" | "ssh" | "onChangeSessionKind"> & { panelId: string }) {
  const { t } = useI18n();
  if (!onChangeSessionKind) return null;
  const isChat = sessionKind === "chat";
  const unavailable = t(ssh ? "chatComposer.sshUnavailable" : "chatComposer.chatUnavailable");
  return <div className="chat-welcome-switch" role="tablist" data-active={sessionKind}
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

/* The two watermarks share one viewBox and one size, so a switch swaps one
   line drawing for the other in exactly the same place. */
function PiMark() {
  return <svg className="ce-pi ce-mark ce-anim" style={{ ["--beat" as string]: 0 }} viewBox="0 0 321 309" aria-hidden="true">
    <defs>
      <linearGradient id="piStroke" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0" stopColor="#a78bf0" stopOpacity=".95" />
        <stop offset=".5" stopColor="#a78bf0" stopOpacity=".75" />
        <stop offset="1" stopColor="#a78bf0" stopOpacity=".55" />
      </linearGradient>
    </defs>
    <path className="ce-pi-glyph" d="M20 20 H301 V79 H231 V289 H173 V79 H116 V219 H58 V79 H20 Z" />
  </svg>;
}

/* One outline, two shapes. Both are written as the same fourteen cubic
   segments (a zero-length segment stands in where one shape has a corner the
   other lacks), so CSS can interpolate `d` between them: the π's crossbar
   underside drops to become the bubble's floor, its right leg shortens into
   the tail and its left leg folds away. Colour and line joins travel with it. */
const MARK_PATHS = {
  agent: "M20 20 C113.67 20 207.33 20 301 20 C301 39.67 301 59.33 301 79 C277.67 79 254.33 79 231 79 C231 79 231 79 231 79 C231 79 231 79 231 79 C231 149 231 219 231 289 C211.67 289 192.33 289 173 289 C173 219 173 149 173 79 C154 79 135 79 116 79 C116 125.67 116 172.33 116 219 C96.67 219 77.33 219 58 219 C58 172.33 58 125.67 58 79 C45.33 79 32.67 79 20 79 C20 59.33 20 39.67 20 20 Z",
  chat: "M64 20 C128.33 20 192.67 20 257 20 C286.33 20 301 34.67 301 64 C301 101 301 138 301 175 C301 204.33 286.33 219 257 219 C248.33 219 239.67 219 231 219 C231 239.67 231 260.33 231 281 C231 281 231 281 231 281 C211.67 260.33 192.33 239.67 173 219 C154 219 135 219 116 219 C116 219 116 219 116 219 C98.67 219 81.33 219 64 219 C34.67 219 20 204.33 20 175 C20 138 20 101 20 64 C20 34.67 34.67 20 64 20 Z",
} as const;

function MorphMark({ kind }: { kind: SessionKind }) {
  const svg = useRef<SVGSVGElement>(null);
  const shown = useRef(kind);
  useEffect(() => {
    if (shown.current === kind) return;
    shown.current = kind;
    const node = svg.current;
    if (!node || motionReduced() || typeof node.animate !== "function") return;
    // A small turn and dip while the outline reshapes, so the change reads as
    // one object transforming rather than two drawings swapping.
    const turn = kind === "chat" ? "-6deg" : "6deg";
    node.animate([
      { rotate: "0deg", scale: "1" },
      { rotate: turn, scale: "0.92", offset: 0.42 },
      { rotate: "0deg", scale: "1" },
    ], { duration: MOTION_MS.hero, easing: MOTION_EASE.emphasis });
  }, [kind]);
  return <div className="cw-mark" data-kind={kind} aria-hidden="true">
    <svg ref={svg} className="ce-pi cw-mark-svg" viewBox="0 0 321 309">
      <defs>
        <linearGradient id="markStroke" gradientUnits="userSpaceOnUse" x1="0" y1="20" x2="0" y2="285">
          <stop className="cw-mark-stop" offset="0" stopOpacity=".95" />
          <stop className="cw-mark-stop" offset=".5" stopOpacity=".75" />
          <stop className="cw-mark-stop" offset="1" stopOpacity=".55" />
        </linearGradient>
      </defs>
      {/* The CSS `d` property (not the attribute) is what transitions. */}
      <path className="cw-mark-outline" d={MARK_PATHS[kind]} style={{ ["d" as string]: `path("${MARK_PATHS[kind]}")` }} />
      <path className="cw-mark-bar" d="M82 94 H239" pathLength={1} />
      <path className="cw-mark-bar" d="M82 150 H186" pathLength={1} />
    </svg>
  </div>;
}

/** Holds the watermark's place in a page when the shared MorphMark draws it. */
function MarkSlot() {
  return <div className="ce-pi ce-mark-slot" aria-hidden="true" />;
}

function ChatMark() {
  return <svg className="ce-pi ce-mark ce-anim" style={{ ["--beat" as string]: 0 }} viewBox="0 0 321 309" aria-hidden="true">
    <defs>
      <linearGradient id="chatStroke" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0" stopColor="#7fb6ea" stopOpacity=".95" />
        <stop offset=".5" stopColor="#7fb6ea" stopOpacity=".75" />
        <stop offset="1" stopColor="#7fb6ea" stopOpacity=".55" />
      </linearGradient>
    </defs>
    <path className="ce-chat-glyph"
      d="M64 20 H257 Q301 20 301 64 V175 Q301 219 257 219 H134 L76 281 V219 H64 Q20 219 20 175 V64 Q20 20 64 20 Z M82 94 H239 M82 150 H186" />
  </svg>;
}

function beat(n: number) {
  return { ["--beat" as string]: n };
}

function ChatWelcome({
  client,
  runningSessionId,
  hiddenRecentIds,
  onSelectThread,
  onSelectPreviewThread,
  onOpenHistory,
  runtimeConnected,
  sharedMark,
}: ConversationEmptyProps) {
  const { t, resolvedLanguage } = useI18n();
  const { preview, marks } = usePreviewMode();
  const headingId = useId();
  const [history, setHistory] = useState<readonly SessionHistoryEntry[]>([]);

  useEffect(() => {
    if (preview || !client) return;
    let active = true;
    void client.query("history.list", { workspaceId: CHAT_WORKSPACE_ID, limit: 3, status: "active" }).then(
      result => { if (active) setHistory(result.entries); },
      () => { if (active) setHistory([]); },
    );
    return () => { active = false; };
  }, [client, preview, resolvedLanguage]);

  const recents = preview
    ? getPreviewChatProject(resolvedLanguage === "zh").threads
      .filter(thread => thread.status !== "archived" && !hiddenRecentIds?.has(thread.id))
      .slice(0, 3).map(thread => ({ id: thread.id, title: thread.title, time: thread.time, running: thread.status === "running", open: () => onSelectPreviewThread?.(thread.id) }))
    : collectHistoryRecents({ entries: history, hiddenIds: hiddenRecentIds, projectName: "", lang: resolvedLanguage, ...(runningSessionId ? { runningSessionId } : {}) })
      .map(row => ({ id: row.id, title: row.title, time: row.time, running: row.status === "running", open: () => { if (row.entry) onSelectThread?.(row.entry); } }));

  const focusRecent = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp" && event.key !== "Home" && event.key !== "End") return;
    const rows = [...event.currentTarget.querySelectorAll<HTMLButtonElement>(".ce-row")];
    const current = rows.indexOf(event.target as HTMLButtonElement);
    if (current < 0) return;
    event.preventDefault();
    const next = event.key === "Home" ? 0 : event.key === "End" ? rows.length - 1
      : (current + (event.key === "ArrowDown" ? 1 : -1) + rows.length) % rows.length;
    rows[next]?.focus();
  };

  return <div className="convo-empty" data-kind="chat" role="region" aria-labelledby={headingId}>
    <div className="ce-hero">
      {sharedMark ? <MarkSlot /> : <ChatMark />}
      <h1 id={headingId} className="ce-greet ce-anim" style={beat(3)}>{t("chatComposer.chatWelcome")}</h1>
      <p className="ce-sub ce-anim" style={beat(4)}>{t("chatComposer.chatDescription")}</p>
    </div>
    {!preview && runtimeConnected === false
      ? <p className="ce-note ce-anim" style={beat(5)}><span className="dot amber" aria-hidden="true" />{t("home.disconnectedSubtitle")}</p>
      : null}
    <section className="ce-recent ce-anim" style={beat(6)} aria-labelledby={headingId + "-recent"}>
      <div className="ce-recent-head">
        <h2 id={headingId + "-recent"}>{t("chatComposer.recent")}{preview && marks ? <span className="chip gray xs">{t("common.demo")}</span> : null}</h2>
        <button type="button" className="ce-history" onClick={onOpenHistory}>
          <Icon name="history" extra="sm" />{t("conversation.allHistory")}
        </button>
      </div>
      <div className="ce-rows" onKeyDown={focusRecent}>
        {recents.length ? recents.map(row => <button key={row.id} type="button" className="ce-row" onClick={row.open}>
          <span className={row.running ? "dot green pulse" : "dot blue"} aria-hidden="true" />
          <span className="ce-row-title">{row.title}</span>
          <span className="ce-row-meta">{row.time}</span>
        </button>) : <div className="ce-recent-empty">{t("chatComposer.noRecent")}</div>}
      </div>
    </section>
  </div>;
}

/** Agent picked, but no project folder yet: the same page, asking for one. */
function AgentSetupWelcome({ onChooseAgentWorkspace, runtimeConnected, sharedMark }: ConversationEmptyProps) {
  const { t } = useI18n();
  const { preview } = usePreviewMode();
  const headingId = useId();
  return <div className="convo-empty" data-kind="agent" role="region" aria-labelledby={headingId}>
    <div className="ce-hero">
      {sharedMark ? <MarkSlot /> : <PiMark />}
      <h1 id={headingId} className="ce-greet ce-anim" style={beat(3)}>{t("chatComposer.agentWelcome")}</h1>
      <p className="ce-sub ce-anim" style={beat(4)}>{t("chatComposer.agentDescription")}</p>
    </div>
    {!preview && runtimeConnected === false
      ? <p className="ce-note ce-anim" style={beat(5)}><span className="dot amber" aria-hidden="true" />{t("home.disconnectedSubtitle")}</p>
      : null}
    <div className="ce-setup ce-anim" style={beat(6)}>
      <span className="ce-setup-icon" aria-hidden="true"><Icon name="folder-open" /></span>
      <p>{t("chatComposer.noProject")}</p>
      {onChooseAgentWorkspace ? <button type="button" className="btn primary" onClick={onChooseAgentWorkspace}>
        {t("chatComposer.chooseFolder")}
      </button> : null}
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
  hiddenRecentIds,
  onSelectThread,
  onSelectPreviewThread,
  onOpenHistory,
  runtimeConnected = true,
  sharedMark,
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
  const cells = useMemo(() => heatmap.cells.map((cell) => (
    <span
      key={cell.ts}
      className={cell.future || cell.pad ? "ce-hc is-future" : "ce-hc"}
      data-l={cell.level}
      data-tip={heatCellTip(cell, resolvedLanguage)}
      style={{ ["--cw" as string]: cell.week, ["--cd" as string]: cell.dow }}
    />
  )), [heatmap, resolvedLanguage]);
  const recents = useMemo((): EmptyRecentRow[] => {
    if (preview) return collectPreviewRecents(hiddenRecentIds ?? new Set(), resolvedLanguage);
    const entries = (history ?? fetchedHistory)?.entries ?? [];
    return collectHistoryRecents({
      entries,
      hiddenIds: hiddenRecentIds,
      projectName: effectiveProjectName,
      ...(runningSessionId === undefined ? {} : { runningSessionId }),
      ...(waitingSessionId === undefined ? {} : { waitingSessionId }),
      lang: resolvedLanguage,
    });
  }, [effectiveProjectName, fetchedHistory, hiddenRecentIds, history, resolvedLanguage, preview, runningSessionId, waitingSessionId]);

  const greet = `${greetingPart(new Date(), resolvedLanguage)}，${profile.displayName}`;
  const usageReason = !preview && liveUsage?.unavailableReason ? liveUsage.unavailableReason : undefined;

  return (
    <div className="convo-empty" data-kind="agent" role="region" aria-labelledby="ceGreet">
      <div className="ce-hero">
        {sharedMark ? <MarkSlot /> : <PiMark />}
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
            {cells}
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
