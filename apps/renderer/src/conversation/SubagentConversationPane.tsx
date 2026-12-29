import { RuntimeToolProvider } from "./ShellView";
import { useContext, useEffect, useId, useMemo, useRef, useState } from "react";
import { SHORTCUTS, formatShortcut } from "../keyboard/shortcuts";
import type { SessionId } from "@omp-studio/client-contract";
import { ChipComposer } from "../composer/ChipComposer";
import type { MentionCandidate } from "../composer/types";
import { Icon } from "../icons";
import { MessageQueueBar } from "../MessageQueueBar";
import { InternalResourceRouter, MessagePreset, TranscriptContentProvider } from "../content";
import { ConvoTranscript } from "./ConvoTranscript";
import { ConversationReplayNotice } from "./ConversationReplayNotice";
import {
  findSubagentComposerAgent,
  subagentComposerVisible,
  subagentTurnRunning,
  type SubagentComposerAgent,
} from "./subagentComposerGate";
import { useSubagentComposer, type SubagentComposerClient } from "./useSubagentComposer";
import { conversationFollowKey, useConversationScroll } from "./useConversationScroll";
import { useSubagentConversation } from "./useSubagentConversation";
import type { SubagentConversationClient } from "./subagentConversationEngine";
import type { SubagentHubTarget } from "./subagentMeta";
import { useConversationViewLease } from "./conversationViews";
import { createSubagentViewBook, subagentViewKey, type SubagentViewState } from "./subagentViewState";
import { useExecutionTarget } from "../workspaces/ExecutionTargets";
import { useConversationReading } from "./useConversationReading";
import { useI18n } from "../i18n";


export function SubagentConversationPane(props: Parameters<typeof SubagentConversationSurface>[0]) {
  const execution = useExecutionTarget();
  const [book] = useState(createSubagentViewBook);
  const key = subagentViewKey(JSON.stringify([execution.id, props.preview, props.parentSessionId ?? props.liveSessionId]), props.target.agentId);
  return <SubagentConversationSurface key={key} {...props} viewState={props.viewState ?? book.get(key)} />;
}

function queuePlaceholder(editing: boolean, running: boolean, zh: boolean): string {
  if (editing) return zh ? "正在编辑排队消息…" : "Editing queued message…";
  if (running) return zh ? "子 Agent 进行中，Enter 排队…" : "Subagent running, press Enter to queue…";
  return zh ? "发给子 Agent… @ 引用文件、Agent 或 Skill" : "Message subagent… @ to reference files, agents, or skills";
}

function SubagentConversationSurface({
  target,
  preview,
  client,
  sendClient,
  agents,
  canSend,
  runtimeConnected,
  parentSessionId,
  liveSessionId,
  pendingInteraction,
  workspaceId,
  loadMentions,
  nativeMentionsAvailable = false,
  mentionCatalogAvailable = false,
  composerId,
  autoFocusComposer,
  previewComposer,
  visible = true,
  viewState,
  pendingInteractionSessionId,
}: {
  readonly target: SubagentHubTarget;
  readonly preview: boolean;
  readonly client: SubagentConversationClient | null;
  readonly sendClient: SubagentComposerClient | null;
  readonly agents: readonly SubagentComposerAgent[];
  readonly canSend: boolean;
  readonly runtimeConnected: boolean;
  readonly parentSessionId?: SessionId;
  readonly liveSessionId?: SessionId;
  readonly pendingInteraction?: boolean;
  readonly workspaceId?: string;
  readonly nativeMentionsAvailable?: boolean;
  readonly mentionCatalogAvailable?: boolean;
  readonly loadMentions?: (trigger: "@" | "/" | "^", query: string) => Promise<readonly MentionCandidate[]>;
  readonly composerId?: string;
  readonly autoFocusComposer?: boolean;
  readonly previewComposer?: boolean;
  readonly visible?: boolean;
  readonly viewState?: SubagentViewState;
  readonly pendingInteractionSessionId?: string;
}) {
  const { resolvedLanguage } = useI18n();
  const zh = resolvedLanguage === "zh";
  const generatedId = useId();
  const composerDomId = composerId ?? `subagentComposer${generatedId}`;
  const hintId = `${composerDomId}Hint`;
  const scrollerRef = useRef<HTMLElement | null>(null);
  const agent = findSubagentComposerAgent(agents, target.agentId);
  const snapshot = useSubagentConversation({
    preview,
    client,
    target,
    runtimeConnected,
    visible,
    ...(agent?.generation === undefined ? {} : { agentGeneration: agent.generation }),
    ...(parentSessionId === undefined ? {} : { parentSessionId }),
    ...(liveSessionId === undefined ? {} : { liveSessionId }),
  });
  useConversationViewLease(snapshot.state.identity, preview, scrollerRef, visible && runtimeConnected);
  const composerAllowed = subagentComposerVisible({
    preview,
    runtimeConnected,
    hasClient: sendClient !== null,
    canSend,
    agent,
    ...(previewComposer === undefined ? {} : { previewComposer }),
  });
  const running = subagentTurnRunning(snapshot.state);
  const owner = useContext(InternalResourceRouter);
  const resources = useMemo(() => owner && { ...owner, child: true }, [owner]);
  const bubbleBook = useMemo(() => viewState ? (viewState.bubbleBook ??= new Map()) : new Map(), [viewState]);
  const readyToSend = visible && snapshot.state.hydrateStatus === "ready" && (preview || runtimeConnected && (parentSessionId === undefined || parentSessionId === liveSessionId));
  const composer = useSubagentComposer({
    enabled: composerAllowed && readyToSend,
    supportsRichText: nativeMentionsAvailable,
    running,
    pendingInteraction: pendingInteractionSessionId === undefined ? pendingInteraction === true : pendingInteractionSessionId === snapshot.state.identity?.sessionId,
    client: sendClient,
    agent,
    sessionId: snapshot.state.identity?.sessionId,
    ...(preview ? { preview: true } : {}),
    ...(viewState === undefined ? {} : { viewState }),
  });
  const queueDraft = running && !composer.commandDraft;
  const scroll = useConversationScroll({
    scrollerRef,
    identityKey: snapshot.identityKey,
    itemCount: snapshot.rows.length,
    loadingOlder: snapshot.loadingOlder,
    contentKey: conversationFollowKey(snapshot.state),
  });
  const prevLoading = useRef(snapshot.loadingOlder);
  useEffect(() => {
    if (!prevLoading.current && snapshot.loadingOlder) scroll.preparePrepend();
    prevLoading.current = snapshot.loadingOlder;
  }, [snapshot.loadingOlder, scroll]);

  useConversationReading({ memory: viewState, visible, snapshot, scrollerRef,
    follow: scroll.follow, detachFromLatest: scroll.detachFromLatest, loadOlder: snapshot.loadOlder });

  /* Anchor on the click, before the prepended page can reach the DOM. */
  function loadOlder(): void {
    scroll.preparePrepend();
    snapshot.loadOlder();
  }

  useEffect(() => {
    if (autoFocusComposer !== true || !composerAllowed) return;
    composer.composerRef.current?.focus({ preventScroll: true });
  }, [autoFocusComposer, composer.composerRef, composerAllowed, target.agentId, target.itemId, target.toolCallId]);

  const { state } = snapshot;
  return (
    <div className={`subagent-convo${composerAllowed ? " has-composer" : ""}`}>
      <section
        className="convo-scroll sa-inspect-scroll conversation-surface"
        ref={scrollerRef}
        tabIndex={-1}
        aria-label={zh ? "子 Agent 对话" : "Subagent conversation"}
        onScroll={scroll.onScroll}
      >
        <div className="convo-doc sa-inspect-doc" role="log" aria-live="off">
          {!preview && !runtimeConnected && snapshot.rows.length > 0 ? (
            <div className="convo-notice info" role="status">
              {zh ? "已离线，显示已读取的对话。" : "Offline; showing loaded conversation."}
            </div>
          ) : null}
          {state.error !== undefined ? (
            <div className="convo-notice error" role="alert">{state.error.message}</div>
          ) : null}
          <ConversationReplayNotice
            replayState={state.replayState}
            hydrateStatus={state.hydrateStatus}
            onResync={() => { void snapshot.reload(); }}
            onViewSavedHistory={() => { void snapshot.viewSavedHistory(); }}
          />
          {state.hydrateStatus === "unavailable" && state.unavailableReason !== undefined ? (
            <div className="empty" style={{ paddingTop: 48 }}>
              <p>{state.unavailableReason}</p>
            </div>
          ) : null}
          {state.hasMoreBefore && (state.hydrateStatus === "ready" || (state.hydrateStatus === "resyncing" && snapshot.rows.length > 0)) ? (
            <div className="convo-load-earlier">
              <button type="button" className="btn small outline" disabled={snapshot.loadingOlder || state.hydrateStatus !== "ready"} onClick={loadOlder}>
                {snapshot.loadingOlder
                  ? (zh ? "正在加载更早消息…" : "Loading earlier messages…")
                  : (zh ? "加载更早消息" : "Load earlier messages")}
              </button>
            </div>
          ) : null}
          {snapshot.rows.length === 0 && state.hydrateStatus === "loading" ? (
            <div className="empty" style={{ paddingTop: 48 }}>
              <span className="spinner" aria-hidden="true" />
              <p>{zh ? "正在读取子 Agent 对话…" : "Loading subagent conversation…"}</p>
            </div>
          ) : (
            <RuntimeToolProvider client={client} actions={sendClient} sessionId={liveSessionId} sourceSessionId={snapshot.state.identity?.sessionId} agentId={parentSessionId !== undefined && parentSessionId === liveSessionId ? target.agentId : undefined} enabled={visible && (preview || runtimeConnected)}><TranscriptContentProvider
              client={preview ? null : client} sessionId={parentSessionId ?? liveSessionId} agentId={target.agentId}
              childSessionId={snapshot.state.identity?.sessionId} rows={snapshot.rows} generation={snapshot.state.generation} visible={visible} live={runtimeConnected} loadContent={snapshot.loadContent}>
              <InternalResourceRouter.Provider value={resources}>
              <MessagePreset.Provider value="subagent"><ConvoTranscript bubbleBook={bubbleBook} scrollerRef={scrollerRef} rows={snapshot.rows} {...(snapshot.state.identity && { sessionId: snapshot.state.identity.sessionId })} stateScopeKey={snapshot.state.identity?.sessionId ?? target.agentId} {...(snapshot.demo ? { demo: true } : {})} /></MessagePreset.Provider>
              </InternalResourceRouter.Provider>
            </TranscriptContentProvider></RuntimeToolProvider>
          )}
          {state.hydrateStatus === "resyncing" ? (
            <div className="convo-notice info" role="status">{zh ? "正在同步" : "Syncing"}</div>
          ) : null}
        </div>
      </section>
      {scroll.hasNewContent && (composerAllowed !== true || composer.queued.length === 0) ? (
        <button
          type="button"
          className="new-content-pill"
          onClick={scroll.jumpToLatest}
          aria-label={zh ? "回到最新" : "Jump to latest"}
          data-tip={zh ? "回到最新" : "Jump to latest"}
        >
          <Icon name="chevron-d" />
        </button>
      ) : null}
      {composerAllowed ? (
        <div className="sa-inspect-composer">
          <div className="agent-recipient">
            {zh ? <>发送给 <strong>{agent?.displayName ?? target.agentId}</strong></> : <>Send to <strong>{agent?.displayName ?? target.agentId}</strong></>}
          </div>
          {composer.staleQueue ? (
            <p className="small muted" role="status">
              {zh
                ? "待发消息来自此前的运行，已暂停自动发送。请逐条选择发送或移除。"
                : "Pending messages are from a previous run; auto-send is paused. Choose to send or remove each one."}
            </p>
          ) : null}
          <MessageQueueBar
            messages={composer.queued}
            running={running}
            sendEnabled={readyToSend && (running ? composer.steerEnabled : true)}
            {...(composer.queueEdit === undefined ? {} : { editingId: composer.queueEdit.entryId })}
            {...(scroll.hasNewContent && composer.queued.length > 0 ? {
              headerSlot: (
                <button
                  type="button"
                  className="new-content-pill queue-jump-latest"
                  onClick={scroll.jumpToLatest}
                  aria-label={zh ? "回到最新" : "Jump to latest"}
                  data-tip={zh ? "回到最新" : "Jump to latest"}
                >
                  <Icon name="chevron-d" />
                </button>
              ),
            } : {})}
            onEdit={composer.editQueued}
            onSendNow={composer.sendQueuedNow}
            onRemove={composer.removeQueued}
          />
          <label className="sr-only" htmlFor={composerDomId}>{zh ? "发给子 Agent 的消息" : "Message to subagent"}</label>
          <ChipComposer
            ref={composer.composerRef}
            secrets={false}
            sessionReferences
            nativeMentionsAvailable={preview || nativeMentionsAvailable}
            mentionCatalogAvailable={preview || mentionCatalogAvailable}
            id={composerDomId}
            placeholder={queuePlaceholder(composer.queueEdit !== undefined, running, zh)}
            describedBy={hintId}
            compact={running}
            {...(workspaceId === undefined ? {} : { workspaceId })}
            {...(loadMentions === undefined ? {} : { loadMentions })}
            slashCatalog={composer.slashCatalog}
            onRunCommand={composer.runCommand}
            onChange={composer.setDraft}
            onSubmit={composer.submitPrompt}
            onQueue={composer.enqueueDraft}
            onFollowUp={composer.submitFollowUp}
            {...(composer.queueEdit === undefined ? {} : { onEscape: composer.cancelEdit })}
            running={running}
            onError={(message) => composer.setError(message)}
          />
          <div className="composer-bar">
            <div className="cb-group">
              <button
                type="button"
                className="icon-btn small"
                data-tip={zh ? "附件" : "Attachments"}
                aria-label={zh ? "附件 / 图片" : "Attachments / Images"}
                onClick={() => composer.composerRef.current?.openFilePicker()}
              >
                <Icon name="attach" extra="sm" />
              </button>
            </div>
            <div className="cb-group">
              <button type="button" className="send-btn" disabled={queueDraft ? !composer.queueEnabled : !composer.promptEnabled}
                aria-label={running && !composer.commandDraft
                  ? (zh ? `排队发送给 ${target.agentId}` : `Queue message for ${target.agentId}`)
                  : (zh ? `发送给 ${target.agentId}` : `Send to ${target.agentId}`)}
                data-tip={queueDraft ? (zh ? "排队发送" : "Queue") : (zh ? "发送" : "Send")} onClick={queueDraft ? composer.enqueueDraft : composer.submitPrompt}>
                <Icon name="arrow-u" extra="sm" />
              </button>
            </div>
          </div>
          <p className="sr-only" id={hintId}>{
            composer.queueEdit !== undefined
              ? (zh ? "正在编辑排队消息。Enter 写回原位，Escape 取消。" : "Editing queued message. Press Enter to save in place, or Escape to cancel.")
              : queueDraft
                ? (zh
                    ? `按 Enter 将消息加入排队栏，本轮结束后发给子 Agent。${formatShortcut(SHORTCUTS.followUp, "hint")} 作为后续消息发送。`
                    : `Press Enter to queue for subagent after this turn. ${formatShortcut(SHORTCUTS.followUp, "hint")} to send as follow-up.`)
                : (zh
                    ? `按 Enter 发给子 Agent，${formatShortcut(SHORTCUTS.followUp, "hint")} 作为后续消息发送，Shift+Enter 换行`
                    : `Press Enter to send to subagent, ${formatShortcut(SHORTCUTS.followUp, "hint")} for follow-up, Shift+Enter for new line`)
          }</p>
          {composer.error ? (
            <div className="composer-error" role="alert">
              <Icon name="alert" extra="sm" />
              <span>{composer.error}</span>
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
