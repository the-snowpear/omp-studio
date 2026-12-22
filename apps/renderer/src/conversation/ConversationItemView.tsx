import { LiveUsage } from "../media/LiveUsage";
import { ReplyUsage } from "./ReplyUsage";
import { BlockExpansionActions } from "../content/blocks/TruncatedBlockBar";
import { useBlockHydrationController } from "../content/blocks/blockHydrationController";
import type { OmittedField } from "../content/blockReader";
import "../client/runtime195.css";
import { BranchNavPill, type ConversationTreeActionsProps } from "./BranchNavPill";
import { AnnotationButton } from "../annotations/Annotations";
import { memo, useCallback, useContext, useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import type { ConversationMessageError } from "@omp-studio/client-contract";
import { toolOwnerKey, type ConversationAtomReferences, type StudioAgentSnapshot } from "@omp-studio/studio-protocol";
import { Icon } from "../icons";
import { PlanCreatedCard, type PlanCreatedLink } from "../deck/PlanCreatedCard";
import { useAppSettings, type ToolActivityDetail } from "../settings/appSettings";
import { useI18n } from "../i18n";
import { BatchChain, type ChainItem } from "./BatchChain";
import { TruncationMark } from "./tools/primitives";
import { ContentContinuation, MessagePreset, TruncatedBlockBar } from "../content";
import { MAX_CHAIN_ITEMS, omittedFields as fieldsForBlock } from "./conversationViewModel";
import { ContentView, UserContentView, type CopyRichMessage } from "../content";
import type { SubagentHubTarget } from "./subagentMeta";
import type { ThinkView } from "./tools/registry";
import type { TurnFileChange } from "./turnChanges";
import { TurnDiffCard } from "./TurnDiffCard";
import { compactRuleLabel, compactSummaryFoldable } from "./compactSummary";
import type { AssistantSegment, TimelineRow } from "./conversationViewModel";
import { SubmissionAction, SubmissionProgress } from "../composer/SubmissionProgress";
import { AssistantArrival, UserArrival } from "./messageMotion";
import { UserBubbleFold } from "./UserBubbleFold";
import type { UserBubbleMemory } from "./userBubbleMemory";
import { afterConversationLayoutChange, beforeConversationLayoutChange } from "./conversationReflow";

type UserRow = Extract<TimelineRow, { type: "user" }>;

export function userBlockText(row: UserRow, restored: ReadonlyMap<number, string>): string {
  if (!restored.size) return row.text;
  if (!row.blocks) return restored.size === 1 ? restored.values().next().value ?? row.text : row.text;
  return row.blocks.flatMap((block, index) =>
    block.type === "text" ? [restored.get(index) ?? block.text] : [],
  ).join("\n");
}

function UserField({ field, changed }: {
  field: OmittedField; changed: (index: number, text?: string) => void;
}) {
  const controller = useBlockHydrationController(field);
  const index = field.location.blockIndex ?? 0;
  useLayoutEffect(() => {
    changed(index, controller.text);
    return () => changed(index);
  }, [index, controller.text, changed]);
  return <BlockExpansionActions controller={controller} />;
}

function UserBlocks({ row, body }: { row: UserRow; body: (text: string, full?: boolean) => ReactNode }) {
  const [restored, setRestored] = useState<ReadonlyMap<number, string>>(() => new Map());
  const changed = useCallback((index: number, text?: string) => setRestored(previous => {
    if (previous.get(index) === text) return previous;
    const next = new Map(previous);
    if (text === undefined) next.delete(index);
    else next.set(index, text);
    return next;
  }), []);
  return <>
    {body(userBlockText(row, restored), restored.size > 0)}
    {row.omittedFields?.map(field => <UserField key={JSON.stringify([field.location, field.omission?.ref?.version])}
      field={field} changed={changed} />)}
  </>;
}

function formatTime(iso: string): string {
  if (!iso) return "";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  return date.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
}

function MessageBody({
  text,
  historical,
  atomReferences,
  sessionId,
  streaming,
  truncated,
  omittedFields,
  magicKeywords,
  copyText,
  restore,
  branch,
  treeActions,
}: {
  treeActions?: ReactNode;
  text: string;
  historical: boolean;
  atomReferences?: ConversationAtomReferences;
  sessionId?: string;
  streaming?: boolean;
  truncated?: boolean;
  omittedFields?: AssistantSegment["omittedFields"];
  magicKeywords?: boolean;
  copyText?: string;
  restore?: {
    disabled?: boolean;
    reason?: string;
    onRestore: () => void;
  };
  branch?: {
    disabled?: boolean;
    reason?: string;
    onBranch: () => void;
  };
}) {
  const preset = useContext(MessagePreset);
  const preview = (
    <ContentView preset={preset}
      text={text}
      historical={historical}
      {...(atomReferences === undefined ? {} : { atomReferences })}
      {...(sessionId === undefined ? {} : { sessionId })}
      {...(streaming === true ? { streaming: true } : {})}
      {...(!omittedFields?.length && truncated === true ? { truncated: true, mark: <TruncationMark /> } : {})}
      {...(magicKeywords === true ? { magicKeywords: true } : {})}
    />
  );
  const body = omittedFields?.length ? <TruncatedBlockBar fields={omittedFields}
    renderFull={full => <ContentView preset={preset} historical text={full} {...(sessionId && { sessionId })} {...(atomReferences && { atomReferences })} />}>
    {preview}
  </TruncatedBlockBar> : preview;
  if (restore !== undefined || branch !== undefined) {
    return (
      <div className="ev-copy-host">
        {body}
        <MessageUserActions
          text={copyText ?? ""}
          {...(restore === undefined ? {} : { restore })}
          {...(branch === undefined ? {} : { branch })}
        />
      </div>
    );
  }
  // Completing a reply only adds actions. Keep the body in the same React slot.
  if (copyText === undefined || copyText.length === 0) return <div className="ev-body-slot">{body}{treeActions ? <div className="ev-msg-actions">{treeActions}</div> : null}</div>;
  return (
    <div className="ev-copy-host">
      {body}
      <MessageCopyActions text={copyText} treeActions={treeActions} />
    </div>
  );
}

function AdvisorMessage({ row, open: controlledOpen, onToggle }: {
  row: Extract<TimelineRow, { type: "advisor" }>;
  open?: boolean;
  onToggle?: (itemId: string, defaultOpen: boolean) => void;
}) {
  const { t } = useI18n();
  const bodyId = useId();
  const defaultOpen = row.notes.some(note => note.severity === "blocker");
  const [localOpen, setLocalOpen] = useState(defaultOpen);
  const open = controlledOpen ?? localOpen;
  const previousOpen = useRef(open);
  useLayoutEffect(() => {
    if (previousOpen.current === open) return;
    previousOpen.current = open;
    afterConversationLayoutChange();
  }, [open]);
  const noteLabel = (note: (typeof row.notes)[number]) => [
    t("conversation.advisor"), note.advisor,
    note.severity && t(`conversation.advisorSeverity.${note.severity}`),
  ].filter(Boolean).join(" · ");

  if (row.notes.length <= 1) return <div className="ev ev-advisor-group" data-item-id={row.itemId}>
    {row.notes.map((note, index) => <aside className="ev-advisor" key={index} aria-label={noteLabel(note)}>
        <div className="ev-head">
          <span className="who"><Icon name="alert" extra="sm" />{noteLabel(note)}</span>
          <span>{formatTime(row.createdAt)}</span>
          <MessageCopyButton text={`${noteLabel(note)}\n${note.text}`} />
        </div>
        <div className="ev-advisor-text">{note.omissions || note.truncated ? <TruncatedBlockBar fields={fieldsForBlock(row.itemId, note, index)}>{note.text}</TruncatedBlockBar> : note.text}</div>
      </aside>)}
    {row.contentCursor && <ContentContinuation cursor={row.contentCursor} />}
  </div>;

  const source = row.notes[0]?.advisor;
  const label = [t("conversation.advisor"), source && row.notes.every(note => note.advisor === source) ? source : undefined].filter(Boolean).join(" · ");
  const counts = (["blocker", "concern", "nit", "note"] as const).flatMap(severity => {
    const count = row.notes.filter(note => (note.severity ?? "note") === severity).length;
    return count ? [{ severity, text: t(`conversation.advisorCount.${severity}${count === 1 ? "One" : "Other"}`, { count }) }] : [];
  });
  const summary = [label, ...counts.map(count => count.text)].join(" · ");
  return <aside className="ev ev-advisor ev-advisor-batch" data-item-id={row.itemId} data-severity={counts[0]?.severity} aria-label={summary}>
    <div className="ev-advisor-batch-head">
      <button type="button" className="ev-advisor-toggle" aria-expanded={open} aria-controls={bodyId}
        aria-label={t(open ? "conversation.advisorBatch.collapse" : "conversation.advisorBatch.expand", { summary })}
        onClick={() => {
          beforeConversationLayoutChange();
          if (onToggle) onToggle(row.itemId, defaultOpen);
          else setLocalOpen(!open);
        }}>
        <Icon name="chevron-r" extra="sm ev-advisor-chevron" />
        <span className="ev-advisor-summary">
          <span className="ev-advisor-title"><Icon name="alert" extra="sm" />{label}</span>
          <span className="ev-advisor-counts">{counts.map(count => <span key={count.severity} data-severity={count.severity}>{count.text}</span>)}</span>
        </span>
      </button>
      <span className="ev-advisor-batch-time">{formatTime(row.createdAt)}</span>
      <MessageCopyButton label={t("conversation.advisorBatch.copy")} text={row.notes.map(note => `${noteLabel(note)}\n${note.text}`).join("\n\n")} />
    </div>
    <div id={bodyId} hidden={!open}>
      {open ? <ol className="ev-advisor-notes">{row.notes.map((note, index) => <li className="ev-advisor-note" key={index} aria-label={noteLabel(note)}>
        <div className="ev-head">
          <span className="ev-advisor-note-label">{[note.advisor, note.severity && t(`conversation.advisorSeverity.${note.severity}`)].filter(Boolean).join(" · ")}</span>
          <MessageCopyButton text={`${noteLabel(note)}\n${note.text}`} />
        </div>
        <div className="ev-advisor-text">{note.omissions || note.truncated ? <TruncatedBlockBar fields={fieldsForBlock(row.itemId, note, index)}>{note.text}</TruncatedBlockBar> : note.text}</div>
      </li>)}</ol> : null}
    </div>
    {row.contentCursor && <ContentContinuation cursor={row.contentCursor} />}
  </aside>;
}

function AssistantStatus({ status }: { status: Extract<TimelineRow, { type: "assistant" }>["status"] }) {
  const { resolvedLanguage } = useI18n();
  const zh = resolvedLanguage === "zh";
  if (status === "aborted") return <span className="chip gray xs">{zh ? "已中止" : "Aborted"}</span>;
  if (status === "error") return <span className="chip red xs">{zh ? "出错" : "Error"}</span>;
  return null;
}

export function ProviderErrorDetail({ error }: { error: ConversationMessageError }) {
  const { resolvedLanguage, t } = useI18n();
  const zh = resolvedLanguage === "zh";
  const [open, setOpen] = useState(true);
  const [dismissed, setDismissed] = useState(false);
  const bodyId = useId();
  useEffect(() => {
    setOpen(true);
    setDismissed(false);
  }, [error.message, error.source, error.status, error.provider, error.model]);
  const meta = [error.status !== undefined ? String(error.status) : undefined, error.provider, error.model]
    .filter((part): part is string => part !== undefined && part.length > 0)
    .join(" · ");
  if (dismissed) return null;
  const summary = meta || t("conversation.providerError.label");
  return (
    <section className={`ev-provider-error${open ? " is-open" : " is-collapsed"}`} aria-label={summary}>
      <div className="ev-provider-error-head">
        <button
          type="button"
          className="ev-provider-error-toggle"
          aria-expanded={open}
          aria-controls={bodyId}
          aria-label={t(`conversation.providerError.${open ? "collapse" : "expand"}`)}
          onClick={() => setOpen((current) => !current)}
        >
          <Icon name="alert" extra="sm" />
          <span className="ev-provider-error-summary">
            {error.source === "agentLoop" ? <span className="chip amber xs">{zh ? "Agent 执行流程错误" : "Agent loop error"}</span> : null}
            <span className="muted small">{summary}</span>
          </span>
          <Icon name="chevron-d" extra="sm ev-provider-error-chevron" />
        </button>
        <button
          type="button"
          className="ev-msg-copy ev-provider-error-close"
          aria-label={t("conversation.providerError.dismiss")}
          data-tip={t("conversation.providerError.dismiss")}
          onClick={() => setDismissed(true)}
        >
          <Icon name="x" extra="sm" />
        </button>
      </div>
      <div id={bodyId} className="ev-provider-error-body">
        {open ? <p className="ev-provider-error-text">{error.message}</p> : null}
        {open && error.skippedFallbackModels?.length ? <div className="ev-fallback-skipped">
          <p className="ev-fallback-skipped-title">{t("r195.fallback.title", { count: error.skippedFallbackModels.length })}</p>
          <ul>{error.skippedFallbackModels.map(item => <li key={item.model}>
            <span className="mono">{item.model}</span>
            <span className="muted">{item.reason}</span>
            {item.contextWindow !== undefined ? <span className="ev-fallback-ctx">{t("r195.fallback.context", { tokens: item.contextWindow.toLocaleString() })}</span> : null}
          </li>)}</ul>
        </div> : null}
      </div>
    </section>
  );
}

function hasAssistantText(segments: readonly AssistantSegment[]): boolean {
  return segments.some((segment) => segment.type === "text" && segment.text.length > 0);
}

function concludingReplyText(segments: readonly AssistantSegment[]): Extract<AssistantSegment, { type: "text" }> | undefined {
  let last: Extract<AssistantSegment, { type: "text" }> | undefined;
  for (const segment of segments) {
    if (segment.type === "batch") {
      last = undefined;
      continue;
    }
    if (segment.type === "text" && segment.text.length > 0) last = segment;
  }
  return last;
}

export function MessageCopyButton({ text, label, copyRich }: { text: string; label?: string; copyRich?: CopyRichMessage | undefined }) {
  const { resolvedLanguage } = useI18n();
  const zh = resolvedLanguage === "zh";
  const [copied, setCopied] = useState(false);
  const timerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  useEffect(() => {
    return () => {
      if (timerRef.current !== undefined) clearTimeout(timerRef.current);
    };
  }, []);

  return (
    <button
      type="button"
      className="ev-msg-copy"
      aria-label={copied ? (zh ? "已复制" : "Copied") : label ?? (zh ? "复制消息" : "Copy message")}
      data-tip={copied ? (zh ? "已复制" : "Copied") : label ?? (zh ? "复制" : "Copy")}
      onClick={event => {
        const owner = event.currentTarget.ownerDocument;
        const write = copyRich?.(owner) ? Promise.resolve() : owner.defaultView?.navigator.clipboard?.writeText(text);
        write?.then(() => {
          setCopied(true);
          if (timerRef.current !== undefined) clearTimeout(timerRef.current);
          timerRef.current = setTimeout(() => setCopied(false), 1500);
        }).catch(() => {});
      }}
    >
      <Icon name={copied ? "check" : "copy"} extra="sm" />
    </button>
  );
}

function MessageCopyActions({ text, treeActions }: { text: string; treeActions?: ReactNode }) {
  if (text.length === 0) return null;
  return (
    <div className="ev-msg-actions">
      {treeActions}
      <MessageCopyButton text={text} />
      <AnnotationButton small source={{ kind: "message", label: "Reply", text }} />
    </div>
  );
}

function MessageUserActions({
  text,
  copyRich,
  restore,
  branch,
  nav,
}: {
  nav?: ReactNode;
  text: string;
  copyRich?: CopyRichMessage;
  restore?: {
    disabled?: boolean;
    reason?: string;
    onRestore: () => void;
  };
  branch?: {
    disabled?: boolean;
    reason?: string;
    onBranch: () => void;
  };
}) {
  const { t } = useI18n();
  if (text.length === 0 && restore === undefined && branch === undefined) return null;
  return (
    <div className="ev-msg-actions">
      {nav}
      {restore ? (
        <button
          type="button"
          className="ev-msg-copy"
          aria-label={t("conversationTree.rewind")}
          data-tip={restore.disabled === true ? (restore.reason ?? t("conversation.cannotRestore")) : t("conversationTree.rewind")}
          disabled={restore.disabled === true}
          onClick={() => restore.onRestore()}
        >
          <Icon name="undo" extra="sm" />
        </button>
      ) : null}
      {branch ? (
        <button
          type="button"
          className="ev-msg-copy"
          aria-label={t("conversationTree.forkUser")}
          data-tip={branch.disabled === true ? (branch.reason ?? t("conversation.cannotCreate")) : t("conversationTree.forkUser")}
          disabled={branch.disabled === true}
          onClick={() => branch.onBranch()}
        >
          <Icon name="branch" extra="sm" />
        </button>
      ) : null}
      {text.length > 0 ? <MessageCopyButton text={text} copyRich={copyRich} /> : null}
    </div>
  );
}

function AssistantTreeActions({ row, ...actions }: ConversationTreeActionsProps & { row: Extract<TimelineRow, { type: "assistant" }> }) {
  const { t } = useI18n();
  const reason = row.persisted !== true ? t("conversationTree.unpersisted") : actions.assistantForkDisabledReason;
  const text = row.segments.filter(segment => segment.type === "text").map(segment => segment.text).join("\n");
  return <>
    {row.branchNav ? <BranchNavPill nav={row.branchNav} {...actions} /> : null}
    {actions.onForkAssistant ? <button type="button" className="ev-msg-copy" aria-label={t("conversationTree.forkAssistant")} data-tip={reason ?? t("conversationTree.forkAssistant")}
      disabled={reason !== undefined} onClick={() => actions.onForkAssistant?.(row.itemId, text)}><Icon name="branch" extra="sm" /></button> : null}
  </>;
}

export type RowPlanBind = {
  /** Every merged segment keeps its original message and call identity. */
  readonly byOwner?: Readonly<Record<string, PlanCreatedLink>>;
  /** Row-tail fallback used only when `attachEvenWithoutPropose` has no `xd://propose` call. */
  readonly fallback?: PlanCreatedLink;
};

function renderAssistantSegments(
  segments: readonly AssistantSegment[],
  options: {
    expandAll?: boolean;
    standalone?: boolean;
    /** 仅 transcript 尾行且仍在流式输出时为 true。 */
    liveTail?: boolean;
    /** 设置 → 对话与交互：显示 Thinking 摘要。 */
    showThinking?: boolean;
    /** 设置 → 常规：工具活动显示（full 展开 / concise 默认 / hidden 隐藏工具链）。 */
    toolActivity?: ToolActivityDetail;
    /** 设置 → 对话与交互：显示工具调用意图。 */
    showToolIntent?: boolean;
    /** 设置 → 常规：流式输出（关闭后不带流式光标渲染）。 */
    showStreaming?: boolean;
    isHistory: (segment: AssistantSegment) => boolean;
    onInspectSubagent?: (target: SubagentHubTarget) => void;
    liveAgents?: readonly StudioAgentSnapshot[];
    allowCopy?: boolean;
    replyActions?: ReadonlyMap<AssistantSegment, ReactNode> | undefined;
    inlinePlans?: Readonly<Record<string, PlanCreatedLink>>;
    ownerOf?: (segment: AssistantSegment) => string | undefined;
    demo?: boolean;
    sessionId?: string;
  },
): ReactNode[] {
  const showThinking = options.showThinking !== false;
  const showStreaming = options.showStreaming !== false;
  const toolActivity = options.toolActivity ?? "concise";
  const lastText = options.allowCopy === true ? concludingReplyText(segments) : undefined;
  const nodes: ReactNode[] = [];
  let index = 0;
  // React key 用节点在该行里的序号，而不是 segment key：同一段内容在 live → 落盘之间
  // 会换 key（`m1:text:1` → `text-1`、`m1:thinking:0` → `thinking-0`），跟着 segment
  // key 会让正文和整条工具链在落盘那一刻卸载重挂载。
  let bodyCount = 0;
  let chainCount = 0;
  // 每个 batch 段是一次模型响应（一轮）的工具调用；链内按轮次奇偶交替左侧竖线颜色。
  let roundCount = 0;
  while (index < segments.length) {
    const segment = segments[index]!;
    if (segment.type === "text") {
      nodes.push(
        <MessageBody
          key={`body-${bodyCount}`}
          text={segment.text}
          omittedFields={segment.omittedFields}
          treeActions={options.replyActions?.get(segment)}
          historical={options.isHistory(segment) && segment.streaming !== true}
          {...(segment.atomReferences === undefined ? {} : { atomReferences: segment.atomReferences })}
          {...(options.sessionId === undefined ? {} : { sessionId: options.sessionId })}
          {...(showStreaming && segment.streaming === true ? { streaming: true } : {})}
          {...(segment.truncated === true ? { truncated: true } : {})}
          {...(lastText === segment ? { copyText: lastText.text } : {})}
        />,
      );
      bodyCount += 1;
      index += 1;
      continue;
    }
    // 一条链里的思考与工具保持模型产出顺序：只有中间没被工具打断的连续思考才合成
    // 一张卡，否则工具跑完之后的思考会被并进工具之前的思考里。
    // 遇到 `write xd://propose` 时先把规划阶段链收束输出，在提交处内联插入计划卡，
    // 批准后的执行阶段思考与工具链继续排在计划卡下方。
    let items: ChainItem[] = [];
    let pendingThink: ThinkView | undefined;
    const flushThink = () => {
      if (pendingThink === undefined) return;
      items.push({ kind: "think", think: pendingThink });
      pendingThink = undefined;
    };
    const flushChain = (isEndOfSegments: boolean) => {
      flushThink();
      if (items.length === 0) return;
      const batchKey = `chain-${chainCount}`;
      chainCount += 1;
      // 该组之后没有别的段落或内联计划卡（即 AI 尚未开始输出其后的段落），且该行是
      // transcript 尾行、仍在流式输出时，才视为流式尾部链。
      const liveTail = options.liveTail === true && isEndOfSegments;
      const chainExpandAll = options.expandAll === true || toolActivity === "full";
      nodes.push(
        <BatchChain
          key={batchKey}
          batchKey={batchKey}
          items={items}
          {...(chainExpandAll ? { expandAll: true } : {})}
          {...(options.standalone === true ? { standalone: true } : {})}
          {...(liveTail ? { liveTail: true } : {})}
          {...(options.showToolIntent === false ? { showDetail: false } : {})}
          {...(options.liveAgents === undefined ? {} : { liveAgents: options.liveAgents })}
          {...(options.onInspectSubagent === undefined ? {} : { onInspectSubagent: options.onInspectSubagent })}
        />,
      );
      items = [];
    };
    while (index < segments.length && segments[index]?.type !== "text") {
      const process = segments[index]!;
      if (process.type === "thinking") {
        const text = process.text.trim();
        if (text.length > 0 && items.some((item) => item.kind === "tool")) flushChain(false);
        if (showThinking && (text.length > 0 || process.omittedFields?.length)) {
          if (pendingThink?.omittedFields || process.omittedFields) flushThink();
          pendingThink =
            pendingThink === undefined
              ? { key: process.key, text, ...(process.omittedFields && { omittedFields: process.omittedFields }), ...(process.truncated === true ? { truncated: true } : {}) }
              : {
                  key: pendingThink.key,
                  text: `${pendingThink.text}\n\n${text}`,
                  ...(pendingThink.truncated === true || process.truncated === true ? { truncated: true } : {}),
                };
        }
      } else if (process.type === "batch" && process.tools.length > 0) {
        const round = roundCount;
        roundCount += 1;
        for (const tool of process.tools) {
          const itemId = tool.itemId ?? options.ownerOf?.(process);
          const owner = options.inlinePlans && itemId !== undefined ? toolOwnerKey(itemId, tool.toolCallId) : undefined;
          const inlinePlan = owner && options.inlinePlans?.[owner];
          if (inlinePlan) {
            flushChain(false);
            nodes.push(
              <PlanCreatedCard
                key={owner}
                {...inlinePlan}
                toolCallId={tool.toolCallId}
                itemId={itemId}
                title={inlinePlan.title ?? "Plan"}
                {...(inlinePlan.demo === true || options.demo === true ? { demo: true } : {})}
              />,
            );
            continue;
          }
          if (toolActivity !== "hidden") {
            flushThink();
            // A single assistant message may itself contain a large batch.
            if (items.length >= MAX_CHAIN_ITEMS) flushChain(false);
            items.push({ kind: "tool", tool, round });
          }
        }
      }
      index += 1;
    }
    flushChain(index >= segments.length);
  }
  return nodes;
}

export type AssistantRunEntry = {
  readonly row: Extract<TimelineRow, { type: "assistant" }>;
  readonly fileChanges?: readonly TurnFileChange[];
  readonly changesDefaultOpen?: boolean;
  readonly turnId?: string;
  readonly planBind?: RowPlanBind;
  readonly planLink?: PlanCreatedLink;
};

/** Render one visual assistant response for all assistant rows in a turn. */
function AssistantRunViewInner({
  entries,
  continued = false,
  continues = false,
  sessionId,
  expandAll = false,
  tail = true,
  demo,
  onReviewChanges,
  onInspectSubagent,
  liveAgents,
  retryTurn,
  ...treeActions
}: ConversationTreeActionsProps & {
  entries: readonly AssistantRunEntry[];
  continued?: boolean;
  continues?: boolean;
  sessionId?: string;
  expandAll?: boolean;
  tail?: boolean;
  demo?: boolean;
  onReviewChanges?: (turnId: string) => void;
  onInspectSubagent?: (target: SubagentHubTarget) => void;
  liveAgents?: readonly StudioAgentSnapshot[];
  /** 链尾失败/中止时的「重试上一轮」操作；父级只在最后一个 run 上提供。 */
  retryTurn?: {
    disabled?: boolean;
    reason?: string;
    onRetry: () => void;
  };
}) {
  const { t } = useI18n();
  const { settings: appSettings } = useAppSettings();
  const first = entries[0];
  const last = entries.at(-1);
  if (first === undefined || last === undefined) return null;
  const segments = entries.flatMap((entry) => entry.row.segments);
  const replyActions = new Map<AssistantSegment, ReactNode>();
  for (const { row } of entries) {
    const reply = [...row.segments].reverse().find(segment => segment.type === "text");
    if (reply) replyActions.set(reply, <AssistantTreeActions row={row} {...treeActions} />);
  }
  let inlinePlans: Record<string, PlanCreatedLink> | undefined;
  const planOwners = new Map<AssistantSegment, string>();
  let streamingSegments: Set<AssistantSegment> | undefined;
  for (const entry of entries) {
    if (entry.row.status === "streaming") {
      streamingSegments ??= new Set();
      for (const segment of entry.row.segments) streamingSegments.add(segment);
    }
    if (entry.planBind?.byOwner) {
      Object.assign(inlinePlans ??= {}, entry.planBind.byOwner);
      for (const segment of entry.row.segments) {
        if (segment.type === "batch") planOwners.set(segment, entry.row.itemId);
      }
    }
  }
  const displayOptions = {
    replyActions,
    isHistory: (segment: AssistantSegment) => !streamingSegments?.has(segment),
    showThinking: appSettings.showThinkingSummary,
    toolActivity: appSettings.toolActivity,
    showToolIntent: appSettings.showToolIntent,
    showStreaming: appSettings.streaming,
    ...(onInspectSubagent === undefined ? {} : { onInspectSubagent }),
    ...(liveAgents === undefined ? {} : { liveAgents }),
    ...(inlinePlans && { inlinePlans, ownerOf: (segment: AssistantSegment) => planOwners.get(segment) }),
    ...(demo === true ? { demo: true } : {}),
    ...(sessionId === undefined ? {} : { sessionId }),
  } as const;
  const process = entries.every((entry) => entry.row.presentation === "process");
  const gallery = !continued && !continues && entries.length === 1 && expandAll && !hasAssistantText(segments);
  const changes = entries.map((entry) => entry.fileChanges === undefined || entry.fileChanges.length === 0 ? null : (
    <TurnChanges
      key={`changes-${entry.row.itemId}`}
      files={entry.fileChanges}
      {...(entry.changesDefaultOpen === true ? { defaultOpen: true } : {})}
      {...(demo === true ? { demo: true } : {})}
      {...(onReviewChanges === undefined || entry.turnId === undefined ? {} : { onReview: () => onReviewChanges(entry.turnId as string) })}
    />
  ));
  const plans = entries.map((entry) => {
    const fallbackPlan = entry.planBind?.fallback ?? entry.planLink;
    return fallbackPlan === undefined ? null : (
      <PlanCreatedCard
        key={`plan-${entry.row.itemId}`}
        {...fallbackPlan}
        title={fallbackPlan.title ?? "Plan"}
        {...(fallbackPlan.demo === true || demo === true ? { demo: true } : {})}
      />
    );
  });
  const errors = entries.map((entry) => entry.row.error === undefined ? null : <ProviderErrorDetail key={`error-${entry.row.itemId}`} error={entry.row.error} />);
  const continuations = entries.map(({ row }) => row.contentCursor && <ContentContinuation key={row.itemId} cursor={row.contentCursor} />);
  const orphanBranchActions = entries.filter(entry => entry.row.branchNav && !entry.row.segments.some(segment => segment.type === "text")).map(entry => <div className="ev-msg-actions" key={`branches-${entry.row.itemId}`}><AssistantTreeActions row={entry.row} {...treeActions} /></div>);
  if (gallery) {
    return <div data-item-id={first.row.itemId}>{renderAssistantSegments(segments, { expandAll: true, standalone: true, ...displayOptions })}{continuations}{orphanBranchActions}{errors}{plans}{changes}{retryTurn === undefined ? null : (
      <div className="ev-msg-actions ev-retry-actions">
        <button
          type="button"
          className="ev-msg-copy"
          aria-label={t("conversation.retryTurn")}
          data-tip={
            retryTurn.disabled === true
              ? (retryTurn.reason ?? t("conversation.retryTurnUnavailable"))
              : t("conversation.retryTurn")
          }
          disabled={retryTurn.disabled === true}
          onClick={retryTurn.onRetry}
        >
          <Icon name="undo" extra="sm" />
        </button>
      </div>
    )}</div>;
  }
  if (process && orphanBranchActions.length === 0 && segments.length === 0 && errors.every((entry) => entry === null) && changes.every((entry) => entry === null) && plans.every((entry) => entry === null)) return null;
  return (
    <AssistantArrival className={`ev ev-assistant${process || continues ? " ev-process" : ""}`} itemId={first.row.itemId}>
      {/* A live run shows its head from its first block: adding it when the
          first message is saved pushed everything below it down. */}
      {continued ? <AssistantStatus status={last.row.status} /> : <div className="ev-head">
        <span className="who"><span className="role-badge a">π</span>OMP</span>
        <span className="muted">{formatTime(first.row.createdAt)}</span>
        <AssistantStatus status={last.row.status} />
      </div>}
      {renderAssistantSegments(segments, {
        ...(expandAll === true && !process ? { expandAll: true } : {}),
        /* liveTail 语义：轮次还在进行（streaming，或 item 已落盘但 turnOpen——
           两次模型请求之间的间隔）时尾链保持展开，直到下一条正文出现或轮次结束。 */
        ...((last.row.status === "streaming" || last.row.turnOpen === true) && tail ? { liveTail: true } : {}),
        ...displayOptions,
        ...(!continues && !process && last.row.status !== "streaming" ? { allowCopy: true } : {}),
      })}
      {continuations}{orphanBranchActions}
      <ReplyUsage entries={entries} />
      {errors}
      {plans}
      {changes}
      {retryTurn === undefined ? null : (
        <div className="ev-msg-actions ev-retry-actions">
          <button
            type="button"
            className="ev-msg-copy"
            aria-label={t("conversation.retryTurn")}
            data-tip={
              retryTurn.disabled === true
                ? (retryTurn.reason ?? t("conversation.retryTurnUnavailable"))
                : t("conversation.retryTurn")
            }
            disabled={retryTurn.disabled === true}
            onClick={retryTurn.onRetry}
          >
            <Icon name="undo" extra="sm" />
          </button>
        </div>
      )}
    </AssistantArrival>
  );
}

export const AssistantRunView = memo(AssistantRunViewInner, (previous, next) => {
  if (previous.continued !== next.continued || previous.continues !== next.continues) return false;
  if (previous.expandAll !== next.expandAll || previous.tail !== next.tail || previous.demo !== next.demo || previous.sessionId !== next.sessionId) return false;
  if (previous.onReviewChanges !== next.onReviewChanges || previous.onInspectSubagent !== next.onInspectSubagent || previous.liveAgents !== next.liveAgents) return false;
  if (previous.retryTurn?.disabled !== next.retryTurn?.disabled || previous.retryTurn?.reason !== next.retryTurn?.reason) return false;
  if (previous.retryTurn?.onRetry !== next.retryTurn?.onRetry) return false;
  if (previous.onForkAssistant !== next.onForkAssistant || previous.assistantForkDisabledReason !== next.assistantForkDisabledReason || previous.onNavigateBranch !== next.onNavigateBranch || previous.branchNavigateDisabledReason !== next.branchNavigateDisabledReason) return false;
  if (previous.entries.length !== next.entries.length) return false;
  for (let index = 0; index < previous.entries.length; index += 1) {
    const left = previous.entries[index]!;
    const right = next.entries[index]!;
    if (left.row !== right.row || left.fileChanges !== right.fileChanges || left.changesDefaultOpen !== right.changesDefaultOpen || left.turnId !== right.turnId || left.planBind !== right.planBind || left.planLink !== right.planLink) return false;
  }
  return true;
});

function TurnChanges({
  files,
  defaultOpen,
  demo,
  onReview,
}: {
  files?: readonly TurnFileChange[];
  defaultOpen?: boolean;
  demo?: boolean;
  onReview?: () => void;
}) {
  if (files === undefined || files.length === 0) return null;
  return (
    <TurnDiffCard
      files={files}
      {...(defaultOpen === true ? { defaultOpen: true } : {})}
      {...(demo === true ? { demo: true } : {})}
      {...(onReview === undefined ? {} : { onReview })}
    />
  );
}

function isCommittedUserRow(row: Extract<TimelineRow, { type: "user" }>): boolean {
  return row.pending === undefined && !row.itemId.startsWith("pending:");
}

function CompactionRule({ item }: { item: Extract<TimelineRow, { type: "compaction" }>["item"] }) {
  const { resolvedLanguage } = useI18n();
  const zh = resolvedLanguage === "zh";
  const [open, setOpen] = useState(false);
  const label = [compactRuleLabel(item, zh), item.nativeMethod, item.cold && (zh ? "冷启动" : "Cold")].filter(Boolean).join(" · ");
  const summary = (item.summary.trim() || item.shortSummary?.trim() || "");
  const foldable = compactSummaryFoldable(item, zh);
  const showBody = summary.length > 0 && (foldable ? open : summary !== label);
  return (
    <div className="ev" data-item-id={item.itemId}>
      {foldable ? (
        <button
          type="button"
          className={`compact-rule${open ? " is-open" : ""}`}
          aria-expanded={open}
          aria-label={zh ? `Compact · ${label}，${open ? "收起" : "展开"}详情` : `Compact · ${label}, ${open ? "collapse" : "expand"} details`}
          onClick={() => setOpen((current) => !current)}
        >
          <Icon name="minimize" extra="sm compact-rule-icon" />
          <span className="compact-rule-label"><b>Compact</b> · <span className="compact-rule-text">{label}</span></span>
          <Icon name="chevron-d" extra="sm compact-rule-chev" />
        </button>
      ) : (
        <div className="compact-rule">
          <Icon name="minimize" extra="sm compact-rule-icon" />
          <span className="compact-rule-label"><b>Compact</b> · <span className="compact-rule-text">{label}</span></span>
        </div>
      )}
      {item.warning ? <p className="muted small">{item.warning}</p> : null}
      {showBody ? <div className="compact-summary convo-plain small">{summary}</div> : null}
    </div>
  );
}

function noticeLabel(row: Extract<TimelineRow, { type: "extension" }>, zh: boolean) {
  if (row.forwardedBy) return `${row.forwardedBy === "btw" ? "BTW" : "Live"} → ${zh ? "主会话" : "main"}`;
  if (row.asyncNotify) return zh ? "后台输出通知" : "Background output";
  return zh ? "扩展通知" : "Extension notice";
}

export const ConversationItemView = memo(function ConversationItemView({
  row,
  sessionId,
  onRestore,
  onRestoreUserMessage,
  onBranchUserMessage,
  userRestoreDisabledReason,
  userBranchDisabledReason,
  expandAll = false,
  fileChanges,
  tail = true,
  changesDefaultOpen,
  demo,
  onReviewChanges,
  onInspectSubagent,
  liveAgents,
  planBind,
  planLink,
  advisorOpen,
  bubbleMemory,
  onToggleAdvisor,
  ...treeActions
}: ConversationTreeActionsProps & {
  row: TimelineRow;
  sessionId?: string;
  onRestore?: (requestId: string) => void;
  onRestoreUserMessage?: (itemId: string, text: string) => void;
  onBranchUserMessage?: (itemId: string, text: string) => void;
  userRestoreDisabledReason?: string;
  userBranchDisabledReason?: string;
  expandAll?: boolean;
  /** 该行是 transcript 里最后一个 assistant 行；只有它的链尾允许作为流式尾部自动展开/跟随。 */
  tail?: boolean;
  fileChanges?: readonly TurnFileChange[];
  changesDefaultOpen?: boolean;
  demo?: boolean;
  onReviewChanges?: () => void;
  onInspectSubagent?: (target: SubagentHubTarget) => void;
  liveAgents?: readonly StudioAgentSnapshot[];
  planBind?: RowPlanBind;
  planLink?: PlanCreatedLink;
  advisorOpen?: boolean;
  bubbleMemory?: UserBubbleMemory;
  onToggleAdvisor?: (itemId: string, defaultOpen: boolean) => void;
}) {
  const { settings: appSettings } = useAppSettings();
  const { resolvedLanguage } = useI18n();
  if (row.type === "advisor") return <AdvisorMessage row={row} {...(advisorOpen === undefined ? {} : { open: advisorOpen })} {...(onToggleAdvisor === undefined ? {} : { onToggle: onToggleAdvisor })} />;
  if (row.type === "extension" && row.liveNotice) {
    const notice = row.liveNotice;
    const zh = resolvedLanguage === "zh";
    const human = notice.kind === "speech" && notice.speaker === "user";
    return <div className="ev ev-extension ev-live" data-item-id={row.itemId} data-speaker={human ? "user" : "assistant"}>
      <div className="ev-head">
        <Icon name={human ? "mic" : "speaker"} extra="sm" />
        <span className="who">{notice.kind === "usage" ? "Live" : human ? (zh ? "你 · 语音" : "You · Voice") : (zh ? "语音助手" : "Voice assistant")}</span>
        <span>{formatTime(row.createdAt)}</span>
        {notice.kind === "speech" && <MessageCopyButton text={row.text} />}
      </div>
      {notice.kind === "usage" ? <LiveUsage usage={notice.usage} /> : <div className="ev-live-text">{row.text}</div>}
      {row.contentCursor && <ContentContinuation cursor={row.contentCursor} />}
    </div>;
  }
  if (row.type === "extension") return <div className="ev ev-extension" data-item-id={row.itemId}>
    <div className="ev-head"><span className="who">{noticeLabel(row, resolvedLanguage === "zh")}</span>{row.excludeFromContext && <span className="chip gray xs ev-context-excluded" data-tip={resolvedLanguage === "zh" ? "这条消息只显示在界面里，模型看不到" : "Shown here only. The model does not see this message."}><Icon name="eye-off" extra="xs" />{resolvedLanguage === "zh" ? "仅界面可见" : "UI only"}</span>}<span>{formatTime(row.createdAt)}</span></div>
    <MessageBody text={row.text} omittedFields={row.omittedFields} historical={row.historical === true} copyText={row.text} {...(row.atomReferences === undefined ? {} : { atomReferences: row.atomReferences })} {...(sessionId === undefined ? {} : { sessionId })} />
    {row.contentCursor && <ContentContinuation cursor={row.contentCursor} />}
  </div>;
  if (row.type === "user") {
    const committed = isCommittedUserRow(row);
    const restore =
      onRestoreUserMessage !== undefined && committed
        ? {
            ...(userRestoreDisabledReason === undefined
              ? {}
              : { disabled: true as const, reason: userRestoreDisabledReason }),
            onRestore: () => onRestoreUserMessage(row.itemId, row.text),
          }
        : undefined;
    // Branch has its own gate: unlike restore it stays available while a turn streams.
    const branchReason = userBranchDisabledReason;
    const branch =
      onBranchUserMessage !== undefined && committed
        ? {
            ...(branchReason === undefined
              ? {}
              : { disabled: true as const, reason: branchReason }),
            onBranch: () => onBranchUserMessage(row.itemId, row.text),
          }
        : undefined;
    const body = (text: string, full = false) => <UserContentView
        text={text}
        {...(row.pending === "pending" && row.requestId && {
          status: <SubmissionProgress id={row.requestId} />, cancelAction: <SubmissionAction id={row.requestId} />,
        })}
        historical={full || row.historical === true}
        {...(bubbleMemory && { wrapBody: content => (
          <UserBubbleFold memory={bubbleMemory} row={row}>{content}</UserBubbleFold>
        ) })}
        magicKeywords
        {...(full || row.doc === undefined ? {} : { doc: row.doc })}
        {...(full || row.richText === undefined ? {} : { richText: row.richText })}
        {...(sessionId === undefined ? {} : { sessionId })}
        {...(row.thumbs === undefined ? {} : { thumbs: row.thumbs })}
        restoringThumbs={row.restoringThumbs === true}
        {...(text.length > 0 ? { copyText: text } : {})}
        {...(restore === undefined && branch === undefined && text.length === 0
          ? {}
          : {
              actions: (copyRich: CopyRichMessage) => (
                <MessageUserActions
                  nav={row.branchNav ? <BranchNavPill nav={row.branchNav} {...treeActions} /> : null}
                  text={text}
                  copyRich={copyRich}
                  {...(restore === undefined ? {} : { restore })}
                  {...(branch === undefined ? {} : { branch })}
                />
              ),
            })}
      />;
    return (
      <UserArrival className="ev ev-user" itemId={row.itemId} draft={row.doc} data-submission={row.requestId}>
        <div className="ev-head">
          <span className="who"><span className="role-badge u">S</span>{resolvedLanguage === "zh" ? "你" : "You"}</span>
          <span>{formatTime(row.createdAt)}</span>
          {row.pending === "failed" ? <span className="chip red xs">{resolvedLanguage === "zh" ? "发送失败" : "Failed"}</span> : null}
        </div>
        {row.omittedFields?.length ? <UserBlocks row={row} body={body} /> : body(row.text)}
        {row.contentCursor && <ContentContinuation cursor={row.contentCursor} />}
        {row.pending === "failed" && row.requestId && onRestore ? (
          <div className="err-actions">
            {row.error ? <span className="muted small">{row.error}</span> : null}
            <button type="button" className="btn small outline" onClick={() => onRestore(row.requestId as string)}>
              {resolvedLanguage === "zh" ? "恢复到输入框" : "Restore to composer"}
            </button>
          </div>
        ) : null}
      </UserArrival>
    );
  }
  if (row.type === "assistant") {
    const changes = (
      <TurnChanges
        {...(fileChanges === undefined ? {} : { files: fileChanges })}
        {...(changesDefaultOpen === true ? { defaultOpen: true } : {})}
        {...(demo === true ? { demo: true } : {})}
        {...(onReviewChanges === undefined ? {} : { onReview: onReviewChanges })}
      />
    );
    const fallbackPlan = planBind?.fallback ?? planLink;
    const createdPlan = fallbackPlan === undefined ? null : (
      <PlanCreatedCard
        {...fallbackPlan}
        title={fallbackPlan.title ?? "Plan"}
        {...(fallbackPlan.demo === true || demo === true ? { demo: true } : {})}
      />
    );
    const latency = row.turnLatency;
    const timing = latency && [
      latency.ttftMs !== undefined && `${resolvedLanguage === "zh" ? "首个 token" : "First token"} ${latency.ttftMs} ms`,
      latency.requestId && `Request ID · ${latency.requestId}`,
      latency.maxSilenceMs !== undefined && `${resolvedLanguage === "zh" ? "最长静默" : "Longest silence"} ${latency.maxSilenceMs} ms`,
    ].filter(Boolean).join(" · ");
    const gallery = expandAll && !hasAssistantText(row.segments);
    const lastText = [...row.segments].reverse().find(segment => segment.type === "text");
    const displayOptions = {
      replyActions: lastText ? new Map([[lastText, <AssistantTreeActions row={row} {...treeActions} />]]) : undefined,
      isHistory: () => row.status !== "streaming",
      showThinking: appSettings.showThinkingSummary,
      toolActivity: appSettings.toolActivity,
      showToolIntent: appSettings.showToolIntent,
      showStreaming: appSettings.streaming,
      ...(onInspectSubagent === undefined ? {} : { onInspectSubagent }),
      ...(liveAgents === undefined ? {} : { liveAgents }),
      ...(planBind?.byOwner && { inlinePlans: planBind.byOwner, ownerOf: () => row.itemId }),
      ...(demo === true ? { demo: true } : {}),
      ...(sessionId === undefined ? {} : { sessionId }),
    } as const;
    if (gallery) {
      return (
        <div data-item-id={row.itemId}>
          {renderAssistantSegments(row.segments, { expandAll: true, standalone: true, ...displayOptions })}
          {row.contentCursor && <ContentContinuation cursor={row.contentCursor} />}
          {row.stepSummary ? <p className="muted small">{row.stepSummary}</p> : null}
          {row.error ? <ProviderErrorDetail error={row.error} /> : null}
          {createdPlan}
          {changes}
        </div>
      );
    }
    const process = row.presentation === "process";
    if (process && row.segments.length === 0 && row.error === undefined && (fileChanges === undefined || fileChanges.length === 0) && fallbackPlan === undefined) {
      return null;
    }
    // 每来一个 assistant item，同一轮里上一行就从 reply 降级成 process，身份头随之
    // 出现/消失。头部必须占住一个固定的子节点位置（process 时为 null），否则段落数组
    // 会整体前移一格，React 按位置比对时会把整组工具链卸载重挂载——展开状态和动画都丢。
    return (
      <div className={`ev ev-assistant${process ? " ev-process" : ""}`} data-item-id={row.itemId}>
        {process ? null : (
          <div className="ev-head">
            <span className="who"><span className="role-badge a">π</span>OMP</span>
            <span className="muted">{formatTime(row.createdAt)}</span>
            <AssistantStatus status={row.status} />
            {timing ? <span className="chip gray xs" data-tip={timing}>{latency?.totalMs !== undefined ? `${(latency.totalMs / 1000).toFixed(1)} s` : "TTFT"}</span> : null}
          </div>
        )}
        {renderAssistantSegments(row.segments, {
          ...(expandAll === true && !process ? { expandAll: true } : {}),
          ...((row.status === "streaming" || row.turnOpen === true) && tail ? { liveTail: true } : {}),
          ...displayOptions,
          ...(!process && row.status !== "streaming" ? { allowCopy: true } : {}),
        })}
        {row.contentCursor && <ContentContinuation cursor={row.contentCursor} />}
        {row.stepSummary ? <p className="muted small">{row.stepSummary}</p> : null}
        {row.error ? <ProviderErrorDetail error={row.error} /> : null}
        {createdPlan}
        {changes}
      </div>
    );
  }
  if (row.type === "compaction") {
    return <CompactionRule item={row.item} />;
  }
  if (row.type === "compacting") {
    return (
      <div className="ev" data-item-id="compacting">
        <div className="compact-rule is-pending" role="status" aria-live="polite">
          <span className="spinner" aria-hidden="true" />
          <span>{resolvedLanguage === "zh" ? "压缩中" : "Compacting"}</span>
        </div>
      </div>
    );
  }
  return (
    <div className="ev" data-item-id={row.item.itemId}>
      <div className="reset-boundary-bar">
        <Icon name="commit" extra="sm" />
        <span>{resolvedLanguage === "zh" ? "上下文边界" : "Context boundary"}</span>
        <span className="muted small">{formatTime(row.item.createdAt)}</span>
      </div>
    </div>
  );
});
