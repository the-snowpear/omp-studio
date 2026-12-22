import { InlineBtwNotes } from "../btw/InlineBtwNote";
import { toolOwnerKey, type StudioAgentSnapshot } from "@omp-studio/studio-protocol";
import { blockReaderKey } from "../content/blockReader";
import { matchesPlanReview, planSteps, type PlanBody, type PlanSource } from "./planExtraction";
import { useI18n } from "../i18n";
import { AssistantRunView, ConversationItemView, type AssistantRunEntry, type RowPlanBind } from "./ConversationItemView";
import { timelineRowKey, timelineShapeToken, timelineStructureToken, transcriptRenderItems, type AssistantSegment, type TimelineRow, type TranscriptRenderItem } from "./conversationViewModel";
import { collectTurnFileChanges, sessionChangeTurnIdForRange, sessionChangeTurnRanges, type TurnFileChange } from "./turnChanges";
import type { SubagentHubTarget } from "./subagentMeta";
import { PlanCreatedCard, type PlanCreatedLink } from "../deck/PlanCreatedCard";
import { memo, useCallback, useEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from "react";
import { CONVERSATION_REVEAL, type ConversationRevealRequest } from "./conversationReveal";
import { ConversationVirtualList, type RevealVirtualRow } from "./ConversationVirtualList";
import { BatchDisclosureContext, type BatchDisclosure } from "./BatchChain";
import { UserBubbleMemory, type UserBubbleBook } from "./userBubbleMemory";
import { MessageArrivalProvider, useMessageArrivals } from "./messageMotion";
import type { ConversationTreeActionsProps } from "./BranchNavPill";
import { usePreviewMode } from "../preview/PreviewContext";

/** One rendered transcript item plus the inputs it was built from. */
type RenderedItem = { readonly deps: readonly unknown[]; readonly element: ReactNode };

// A rendered row owns callbacks into the workbench. Keep it only as long as
// the virtualizer mounts this row, even when its transcript data stays in history.
const MountedTranscriptItem = memo(function MountedTranscriptItem({ index, render }: {
  index: number; render: (index: number, previous?: RenderedItem) => RenderedItem;
}) {
  const cached = useRef<RenderedItem>(undefined);
  const item = render(index, cached.current);
  cached.current = item;
  return item.element;
});

function sameDeps(previous: readonly unknown[], next: readonly unknown[]): boolean {
  if (previous.length !== next.length) return false;
  for (let index = 0; index < next.length; index += 1) {
    if (previous[index] !== next[index]) return false;
  }
  return true;
}

type TurnChangeBind = {
  readonly files: readonly TurnFileChange[];
  readonly defaultOpen: boolean;
  readonly turnId: string;
};

function lastAssistantIndex(rows: readonly TimelineRow[]): number {
  for (let index = rows.length - 1; index >= 0; index -= 1) {
    if (rows[index]?.type === "assistant") return index;
  }
  return -1;
}

function collectAssistantSegments(rows: readonly TimelineRow[]): AssistantSegment[] {
  const segments: AssistantSegment[] = [];
  for (const row of rows) {
    if (row.type === "assistant") segments.push(...row.segments);
  }
  return segments;
}

function turnSliceClosed(slice: readonly TimelineRow[]): boolean {
  const last = slice[slice.length - 1];
  if (last?.type !== "assistant" || last.status === "streaming") return false;
  return !slice.some((row) => row.type === "assistant" && row.turnOpen === true);
}

export type TurnChangeCacheEntry = {
  readonly sliceRows: readonly TimelineRow[];
  readonly defaultOpen: boolean;
  readonly turnId: string;
  readonly bind: TurnChangeBind | undefined;
};

/** Attach one change card to the last assistant row of each completed turn. */
export function turnChangeBinds(
  rows: readonly TimelineRow[],
  cache?: Map<string, TurnChangeCacheEntry>,
): ReadonlyArray<TurnChangeBind | undefined> {
  const binds: Array<TurnChangeBind | undefined> = rows.map(() => undefined);
  const ranges = sessionChangeTurnRanges(rows);
  const latest = lastAssistantIndex(rows);
  const seenKeys = cache ? new Set<string>() : undefined;

  for (const range of ranges) {
    const slice = rows.slice(range.start, range.end + 1);
    if (!turnSliceClosed(slice)) continue;
    const defaultOpen = range.end === latest;
    const turnId = sessionChangeTurnIdForRange(rows, range, ranges);
    const cacheKey = `${timelineRowKey(rows[range.start]!)}:${turnId}`;
    seenKeys?.add(cacheKey);
    const previous = cache?.get(cacheKey);
    if (
      previous !== undefined
      && previous.defaultOpen === defaultOpen
      && previous.turnId === turnId
      && sameDeps(previous.sliceRows, slice)
    ) {
      binds[range.end] = previous.bind;
      continue;
    }
    const files = collectTurnFileChanges(collectAssistantSegments(slice));
    const bind: TurnChangeBind | undefined = files.length === 0 ? undefined : { files, defaultOpen, turnId };
    cache?.set(cacheKey, { sliceRows: slice, defaultOpen, turnId, bind });
    binds[range.end] = bind;
  }
  if (cache && seenKeys) {
    for (const key of cache.keys()) {
      if (!seenKeys.has(key)) cache.delete(key);
    }
  }
  return binds;
}

function resolvedPlanLink(planLink: PlanCreatedLink, title: string, source?: PlanBody, planFilePath?: string, latest = true): PlanCreatedLink {
  return {
    onOpen: planLink.onOpen,
    title, latest, planFilePath, onSelect: planLink.onSelect,
    ...(matchesPlanReview(latest, planFilePath, title, planLink.planFilePath, planLink.title) && { liveBody: planLink.liveBody }),
    ...(typeof source === "object" ? { deferred: source } : source !== undefined && { body: source }),
    ...(planLink.demo === true && { demo: true }),
  };
}

export type PlanBindCacheEntry = {
  readonly sig: readonly string[];
  readonly linkRef: PlanCreatedLink;
  readonly bind: RowPlanBind;
};

/** Represent a submission at its owning call, even in a merged assistant run. */
export function planCreatedBinds(
  rows: readonly TimelineRow[],
  planLink?: PlanCreatedLink,
  cache?: Map<string, PlanBindCacheEntry>,
): ReadonlyArray<RowPlanBind | undefined> {
  const binds: Array<RowPlanBind | undefined> = rows.map(() => undefined);
  if (planLink === undefined) return binds;

  type MatchedProposal = {
    readonly rowIndex: number;
    readonly owner: string;
    readonly rawTitle: string | undefined;
    readonly body: PlanBody | undefined;
    readonly planFilePath?: string | undefined;
  };
  const proposals: MatchedProposal[] = [];
  let previousPlan: PlanSource | undefined;
  for (const [rowIndex, row] of rows.entries()) {
    if (row.type !== "assistant") {
      previousPlan = undefined;
      continue;
    }
    for (const step of planSteps(row.segments, previousPlan)) {
      previousPlan = step;
      if (!step.proposal) continue;
      proposals.push({
        rowIndex,
        owner: toolOwnerKey(step.call.itemId ?? row.itemId, step.call.toolCallId),
        rawTitle: step.title,
        body: step.body,
        planFilePath: step.planFilePath,
      });
    }
  }

  if (proposals.length > 0) {
    const grouped = new Map<number, { sigParts: string[]; map: Record<string, PlanCreatedLink> }>();
    for (let index = 0; index < proposals.length; index += 1) {
      const proposal = proposals[index]!;
      const isLast = index === proposals.length - 1;
      const title = proposal.rawTitle || (isLast ? planLink.title?.trim() : undefined) || "Plan";
      const body = proposal.body ?? (isLast ? planLink.body : undefined);
      let entry = grouped.get(proposal.rowIndex);
      if (entry === undefined) {
        entry = { sigParts: [], map: {} };
        grouped.set(proposal.rowIndex, entry);
      }
      // Keep full markdown by reference instead of serializing it into a second cache key.
      const signature = typeof body === "object" ? [body.kind, body.toolName, blockReaderKey("", body.target)] : typeof body;
      entry.sigParts.push(JSON.stringify([proposal.owner, title, proposal.planFilePath, isLast, signature]), typeof body === "string" ? body : "");
      entry.map[proposal.owner] = resolvedPlanLink(planLink, title, body, proposal.planFilePath, isLast);
    }
    for (const [rowIndex, entry] of grouped) {
      const row = rows[rowIndex];
      const cacheKey = row?.type === "assistant" ? `inline:${row.itemId}` : `inline:${rowIndex}`;
      const sig = entry.sigParts;
      const previous = cache?.get(cacheKey);
      if (previous?.linkRef === planLink && previous.sig.length === sig.length && previous.sig.every((part, i) => part === sig[i])) {
        binds[rowIndex] = previous.bind;
      } else {
        const bind: RowPlanBind = { byOwner: entry.map };
        cache?.set(cacheKey, { sig, linkRef: planLink, bind });
        binds[rowIndex] = bind;
      }
    }
    return binds;
  }

  if (planLink.attachEvenWithoutPropose === true) {
    const last = lastAssistantIndex(rows);
    if (last >= 0) {
      const title = planLink.title?.trim() || "Plan";
      const body = planLink.body;
      const row = rows[last];
      const cacheKey = row?.type === "assistant" ? `fallback:${row.itemId}` : `fallback:${last}`;
      const sig = [title, body ?? ""];
      const previous = cache?.get(cacheKey);
      if (previous?.linkRef === planLink && previous.sig[0] === title && previous.sig[1] === sig[1]) {
        binds[last] = previous.bind;
      } else {
        const bind: RowPlanBind = { fallback: resolvedPlanLink(planLink, title, body) };
        cache?.set(cacheKey, { sig, linkRef: planLink, bind });
        binds[last] = bind;
      }
    }
  }
  return binds;
}

export function ConvoTranscript({
  scrollerRef,
  rows,
  stateScopeKey = "",
  bubbleBook,
  rowHeightPanelKey,
  sessionId,
  demo,
  onRestore,
  onRestoreUserMessage,
  onBranchUserMessage,
  userRestoreDisabledReason,
  userBranchDisabledReason,
  onReviewChanges,
  onInspectSubagent,
  liveAgents,
  planLink,
  onRetryTurn,
  retryTurnDisabledReason,
  onForkAssistant,
  assistantForkDisabledReason,
  onNavigateBranch,
  branchNavigateDisabledReason,
}: ConversationTreeActionsProps & {
  scrollerRef?: RefObject<HTMLElement | null>;
  rows: readonly TimelineRow[];
  /** UI disclosure state belongs to one conversation, independently of virtual row mounts. */
  stateScopeKey?: string;
  bubbleBook?: UserBubbleBook;
  rowHeightPanelKey?: string;
  sessionId?: string;
  demo?: boolean;
  onRestore?: (requestId: string) => void;
  onRestoreUserMessage?: (itemId: string, text: string) => void;
  onBranchUserMessage?: (itemId: string, text: string) => void;
  userRestoreDisabledReason?: string;
  userBranchDisabledReason?: string;
  onReviewChanges?: (turnId: string) => void;
  onInspectSubagent?: (target: SubagentHubTarget) => void;
  liveAgents?: readonly StudioAgentSnapshot[];
  planLink?: PlanCreatedLink;
  /** 链尾 assistant 轮失败/中止时出现的「重试上一轮」；预览模式由父级不传。 */
  onRetryTurn?: () => void;
  retryTurnDisabledReason?: string;
}) {
  const { resolvedLanguage } = useI18n(), zh = resolvedLanguage === "zh";
  const { marks } = usePreviewMode();
  const structureToken = timelineStructureToken(rows);
  // Recheck row budgets when messages arrive, never on a streaming delta.
  const shapeToken = timelineShapeToken(rows);
  const disclosureScope = `${demo === true ? "preview" : "real"}:${stateScopeKey}`;
  const bubbleScope = demo ? stateScopeKey : sessionId;
  const bubbleMemory = useMemo(() => bubbleBook && new UserBubbleMemory(bubbleBook, bubbleScope, demo === true),
    [bubbleBook, bubbleScope, demo]);
  const [advisorState, setAdvisorState] = useState(() => ({ scope: disclosureScope, overrides: new Map<string, boolean>() }));
  if (advisorState.scope !== disclosureScope) setAdvisorState({ scope: disclosureScope, overrides: new Map() });
  const advisorOverrides = advisorState.overrides;
  const onToggleAdvisor = useCallback((itemId: string, defaultOpen: boolean) => {
    setAdvisorState(current => ({ ...current, overrides: new Map(current.overrides).set(itemId, !(current.overrides.get(itemId) ?? defaultOpen)) }));
  }, []);
  useEffect(() => {
    const ids = new Set(rows.filter(row => row.type === "advisor").map(row => row.itemId));
    setAdvisorState(current => {
      const overrides = new Map([...current.overrides].filter(([id]) => ids.has(id)));
      return overrides.size === current.overrides.size ? current : { ...current, overrides };
    });
  }, [shapeToken, disclosureScope]);
  const turnBindCacheRef = useRef<Map<string, TurnChangeCacheEntry>>(new Map());
  const binds = useMemo(() => turnChangeBinds(rows, turnBindCacheRef.current), [structureToken]);
  const planBindCacheRef = useRef<Map<string, PlanBindCacheEntry>>(new Map());
  const createdBinds = useMemo(() => {
    const cache = planBindCacheRef.current;
    const result = planCreatedBinds(rows, planLink, cache);
    if (cache.size > rows.length + 8) {
      const liveIds = new Set<string>();
      for (const row of rows) {
        if (row.type === "assistant") {
          liveIds.add(`inline:${row.itemId}`);
          liveIds.add(`fallback:${row.itemId}`);
        }
      }
      for (const key of cache.keys()) {
        if (!liveIds.has(key)) cache.delete(key);
      }
    }
    return result;
  }, [planLink, structureToken]);
  const visualItems = useMemo(() => transcriptRenderItems(rows), [shapeToken]);
  // Preserve only explicit disclosure choices across virtual unmounts.
  const disclosures = useMemo(() => new Map<string, Map<string, BatchDisclosure>>(), [disclosureScope]);
  useEffect(() => {
    const keys = new Set(visualItems.map(item => item.key));
    for (const key of disclosures.keys()) if (!keys.has(key)) disclosures.delete(key);
  }, [disclosures, visualItems]);
  const arrivals = useMessageArrivals(rows, shapeToken, stateScopeKey);
  const revealRef = useRef<RevealVirtualRow | null>(null);
  const revealData = useRef({ rows, visualItems });
  revealData.current = { rows, visualItems };
  // The parent attaches its scroller ref after child layout effects. Register
  // once React has committed that ref and before the next reveal animation frame.
  useEffect(() => {
    const scroller = scrollerRef?.current;
    if (!scroller) return;
    const reveal = (event: Event) => {
      event.preventDefault();
      const request = (event as CustomEvent<ConversationRevealRequest>).detail;
      const current = revealData.current;
      let rowIndex = -1;
      if (request.toolCallId === undefined) {
        rowIndex = current.rows.findIndex(row => timelineRowKey(row) === request.itemId);
      } else {
        for (const [i, row] of current.rows.entries()) {
          if (row.type !== "assistant" || (request.itemId && row.itemId !== request.itemId)) continue;
          const ownsCall = row.segments.some(segment => segment.type === "batch" && segment.tools.some(
            tool => tool.toolCallId === request.toolCallId && (!request.itemId || (tool.itemId ?? row.itemId) === request.itemId),
          ));
          if (!ownsCall) continue;
          // An older caller without a message id may only select a unique card.
          if (rowIndex !== -1) { request.finish(false); return; }
          rowIndex = i;
        }
      }
      const row = current.rows[rowIndex];
      const index = current.visualItems.findIndex(item => item.kind === "row" ? item.index === rowIndex : item.start <= rowIndex && item.end >= rowIndex);
      if (row === undefined || index < 0 || revealRef.current === null) { request.finish(false); return; }
      const item = current.visualItems[index]!;
      const owner = item.kind === "assistantRun" && request.toolCallId === undefined ? current.rows[item.start]! : row;
      revealRef.current(index, scroller, { ...request, itemId: timelineRowKey(owner) });
    };
    scroller.addEventListener(CONVERSATION_REVEAL, reveal);
    return () => scroller.removeEventListener(CONVERSATION_REVEAL, reveal);
  }, [scrollerRef]);
  /**
   * Element identity per transcript item.
   *
   * The virtualizer re-renders once per measurement it takes: once per animation
   * frame while a tool card's height transitions, and once per published frame
   * while streaming — and each of those calls `renderItem` for every mounted
   * row. Building the elements inside `renderItem` therefore re-created and
   * re-compared the entire mounted window every frame, and rows whose props
   * carry a freshly allocated callback (`onReviewChanges`) re-rendered outright
   * however deep their tool cards went. Reusing the element makes React skip the
   * subtree on reference equality alone, so a frame that only moved one row's
   * height costs one row.
   */
  const itemKeys = useMemo(() => visualItems.map(item => item.key), [visualItems]);
  // 只有尾行的链尾能跟随流式，上一轮的链在正文行出现后自动折叠。
  const latestAssistant = useMemo(() => lastAssistantIndex(rows), [structureToken]);
  const buildItem = useCallback(
    (visualItem: TranscriptRenderItem): ReactNode => {
      if (visualItem.kind === "assistantRun") {
        const entries: AssistantRunEntry[] = [];
        for (let rowIndex = visualItem.start; rowIndex <= visualItem.end; rowIndex += 1) {
          const candidate = rows[rowIndex];
          if (candidate?.type !== "assistant") continue;
          const bind = binds[rowIndex];
          const rowPlanBind = createdBinds[rowIndex];
          entries.push({
            row: candidate,
            ...(bind === undefined ? {} : { fileChanges: bind.files, changesDefaultOpen: bind.defaultOpen, turnId: bind.turnId }),
            ...(rowPlanBind === undefined ? {} : { planBind: rowPlanBind }),
          });
        }
        // 「重试上一轮」只挂在链尾 run 上，且仅当其最后一个 assistant 行以
        // 出错/中止收场；可见性近似，Runtime 侧 turn.retry 仍做权威判定。
        const lastRow = rows[visualItem.end];
        const retryEligible =
          onRetryTurn !== undefined
          && visualItem.end === latestAssistant
          && lastRow?.type === "assistant"
          && (lastRow.status === "error" || lastRow.status === "aborted");
        const retryTurnHere =
          retryEligible && onRetryTurn !== undefined
            ? {
                ...(retryTurnDisabledReason === undefined
                  ? {}
                  : { disabled: true as const, reason: retryTurnDisabledReason }),
                onRetry: onRetryTurn,
              }
            : undefined;
        let memory = disclosures.get(visualItem.key);
        if (!memory) {
          memory = new Map();
          disclosures.set(visualItem.key, memory);
        }
        return (
          <BatchDisclosureContext.Provider value={memory}>
            <AssistantRunView
              continued={visualItem.continued}
              continues={visualItem.continues}
              onForkAssistant={onForkAssistant} assistantForkDisabledReason={assistantForkDisabledReason} onNavigateBranch={onNavigateBranch} branchNavigateDisabledReason={branchNavigateDisabledReason}
              entries={entries}
              {...(sessionId === undefined ? {} : { sessionId })}
              {...(visualItem.end === latestAssistant ? {} : { tail: false })}
              {...(demo === true ? { expandAll: true, demo: true } : {})}
              {...(onReviewChanges === undefined ? {} : { onReviewChanges })}
              {...(onInspectSubagent === undefined ? {} : { onInspectSubagent })}
              {...(liveAgents === undefined ? {} : { liveAgents })}
              {...(retryTurnHere === undefined ? {} : { retryTurn: retryTurnHere })}
            />
          </BatchDisclosureContext.Provider>
        );
      }
      const row = rows[visualItem.index]!;
      const bind = binds[visualItem.index];
      const rowPlanBind = createdBinds[visualItem.index];
      return (
        <ConversationItemView
          onForkAssistant={onForkAssistant} assistantForkDisabledReason={assistantForkDisabledReason} onNavigateBranch={onNavigateBranch} branchNavigateDisabledReason={branchNavigateDisabledReason}
          row={row}
          {...(sessionId === undefined ? {} : { sessionId })}
          {...(row.type === "user" && bubbleMemory ? { bubbleMemory } : {})}
          {...(row.type === "advisor" ? { advisorOpen: advisorOverrides.get(row.itemId) ?? row.notes.some(note => note.severity === "blocker"), onToggleAdvisor } : {})}
          {...(visualItem.index === latestAssistant ? {} : { tail: false })}
          {...(demo === true ? { expandAll: true, demo: true } : {})}
          {...(onRestore === undefined ? {} : { onRestore })}
          {...(onRestoreUserMessage === undefined ? {} : { onRestoreUserMessage })}
          {...(onBranchUserMessage === undefined ? {} : { onBranchUserMessage })}
          {...(userRestoreDisabledReason === undefined ? {} : { userRestoreDisabledReason })}
          {...(userBranchDisabledReason === undefined ? {} : { userBranchDisabledReason })}
          {...(bind === undefined ? {} : { fileChanges: bind.files, changesDefaultOpen: bind.defaultOpen })}
          {...(onReviewChanges === undefined || bind === undefined ? {} : { onReviewChanges: () => onReviewChanges(bind.turnId) })}
          {...(onInspectSubagent === undefined ? {} : { onInspectSubagent })}
          {...(liveAgents === undefined ? {} : { liveAgents })}
          {...(rowPlanBind === undefined ? {} : { planBind: rowPlanBind })}
        />
      );
    },
    [
      advisorOverrides,
      bubbleMemory,
      onToggleAdvisor,
      binds,
      createdBinds,
      disclosures,
      demo,
      latestAssistant,
      liveAgents,
      onBranchUserMessage,
      onForkAssistant, assistantForkDisabledReason, onNavigateBranch, branchNavigateDisabledReason,
      onInspectSubagent,
      onRestore,
      onRestoreUserMessage,
      onReviewChanges,
      onRetryTurn,
      retryTurnDisabledReason,
      rows,
      sessionId,
      userBranchDisabledReason,
      userRestoreDisabledReason,
    ],
  );
  const renderMountedItem = useCallback(
    (index: number, cached?: RenderedItem): RenderedItem => {
      const visualItem = visualItems[index]!;
      const deps: unknown[] = [demo, sessionId, onInspectSubagent, liveAgents, onReviewChanges, onForkAssistant, assistantForkDisabledReason, onNavigateBranch, branchNavigateDisabledReason];
      if (visualItem.kind === "assistantRun") {
        deps.push(disclosures, visualItem.continued, visualItem.continues, visualItem.end === latestAssistant, onRetryTurn, retryTurnDisabledReason);
        for (let rowIndex = visualItem.start; rowIndex <= visualItem.end; rowIndex += 1) {
          deps.push(rows[rowIndex], binds[rowIndex], createdBinds[rowIndex]);
        }
      } else {
        const row = rows[visualItem.index]!;
        if (row.type === "user") deps.push(bubbleMemory);
        if (row.type === "advisor") deps.push(advisorOverrides.get(row.itemId), onToggleAdvisor);
        deps.push(
          visualItem.index === latestAssistant,
          rows[visualItem.index],
          binds[visualItem.index],
          createdBinds[visualItem.index],
          onRestore,
          onRestoreUserMessage,
          onBranchUserMessage,
          userRestoreDisabledReason,
          userBranchDisabledReason,
        );
      }
      if (cached !== undefined && sameDeps(cached.deps, deps)) return cached;
      const anchoredRows = visualItem.kind === "assistantRun" ? rows.slice(visualItem.start, visualItem.end + 1) : [rows[visualItem.index]!];
      const ids = anchoredRows.flatMap(row => "itemId" in row ? [row.itemId] : []);
      const element = <>{buildItem(visualItem)}<InlineBtwNotes itemIds={ids} /></>;
      return { deps, element };
    },
    [
      advisorOverrides,
      bubbleMemory,
      onToggleAdvisor,
      binds,
      buildItem,
      createdBinds,
      disclosures,
      demo,
      latestAssistant,
      liveAgents,
      onBranchUserMessage,
      onForkAssistant, assistantForkDisabledReason, onNavigateBranch, branchNavigateDisabledReason,
      onInspectSubagent,
      onRestore,
      onRestoreUserMessage,
      onReviewChanges,
      onRetryTurn,
      retryTurnDisabledReason,
      rows,
      userBranchDisabledReason,
      userRestoreDisabledReason,
      visualItems,
    ],
  );
  const renderItem = useCallback((index: number) => <MountedTranscriptItem index={index} render={renderMountedItem} />, [renderMountedItem]);
  return (
    <>
      {demo === true && marks ? (
        <div className="convo-demo-banner">
          <span className="chip gray xs">{zh ? "演示" : "Demo"}</span>
        </div>
      ) : null}
      <MessageArrivalProvider arrivals={arrivals}>
        <ConversationVirtualList
          key={rowHeightPanelKey}
          {...(rowHeightPanelKey === undefined ? {} : { rowHeightPanelKey })}
          revealRef={revealRef}
          {...(scrollerRef === undefined || demo ? {} : { scrollerRef })}
          itemKeys={itemKeys}
          renderItem={renderItem}
        />
      </MessageArrivalProvider>
      {planLink !== undefined && planLink.attachEvenWithoutPropose === true && latestAssistant < 0 ? (
        <PlanCreatedCard
          {...planLink}
          title={planLink.title ?? "Plan"}
          {...(planLink.demo === true || demo === true ? { demo: true } : {})}
        />
      ) : null}
    </>
  );
}
