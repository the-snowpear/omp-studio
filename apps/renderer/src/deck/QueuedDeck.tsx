import { useCallback, useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type RefObject } from "react";
import { AskActions, AskBody, AskHead } from "./AskCard";
import { ASK_GENIE_HOLD_MS, ASK_GENIE_MS } from "./askGenie";
import { MOTION_SLACK_MS, motionReduced } from "../motion";
import { TAB_PANE_MS } from "../pageTransition";
import { askAnswered, askCardShortcut, initialAskAnswer, nextPicked, patchAskAnswer, questionSummary } from "./askContent";
import { lazyPanel } from "../DeferredPanel";
const PlanCard = lazyPanel(() => import("./PlanCard").then(module => ({ default: module.PlanCard })));
import { type DeckQueue } from "./PromptHead";
import { NO_ASK_ANSWER, type AskHeader, type DeckAskAnswer, type DeckAskQuestion } from "./types";
import type { SlideDir } from "../pageTransition";
import type { FormSubmitValue, FormDismissValue } from "@omp-studio/studio-protocol";
import { FormCard } from "./FormCard";
import { QuestionHeightHandle } from "./QuestionHeightHandle";
import type { FormSession } from "./FormSession";
import { useI18n } from "../i18n/I18nContext";

export type QueuedDeckItem =
  | {
      readonly kind: "plan";
      readonly id: string;
      readonly meta?: string;
      readonly title: string;
      readonly body: string;
    }
  | {
      readonly kind: "ask";
      readonly id: string;
      readonly meta?: string;
      readonly question: DeckAskQuestion;
    }
  | {
      readonly kind: "form";
      readonly id: string;
      readonly meta?: string;
      readonly title: string;
      readonly summary: string;
      readonly session: FormSession;
    };

export type QueuedAskItem = Extract<QueuedDeckItem, { kind: "ask" }>;
export type QueuedFormItem = Extract<QueuedDeckItem, { kind: "form" }>;
const askLike = (item: QueuedDeckItem | undefined) => item?.kind === "ask" || item?.kind === "form";

/* ask 卡之间切换（队列 1/N 翻页 / 标题行 header 胶囊跳转）：
   · 卡片外壳常驻 —— 标题行（Agent 提问 / 胶囊 / 1-N）与底部操作行（取消 / 提交）
     是同一批 DOM 节点，换页时只就地更新状态（高亮、计数、「提交」可用性），
     不平移也不淡出；只有中间的问题正文那一段做方向性交叉溶解（往后翻新的从右
     来，往前翻从左来）。整卡横推 + 同时改高度会读成「斜向平移」，钉住这两行
     之后只剩正文在动；
   · 两段正文高低不同时，先锁住旧高度、下一帧再过渡到新高度。Deck 贴着输入框
     底部，所以底部操作行原地不动、卡片朝上生长 / 收起；过渡结束把锁释放回
     auto，之后改窗口 / 侧栏宽度仍由内容自然高度决定，不会停在过期像素值上；
   · 焦点：外壳不重建，翻页后焦点本来就还在原按钮上；只有它翻到边界被禁用
     （首页的「上一个」/ 末页的「下一个」）才会掉焦点，这时按 data-dk-focus
     退到另一侧，键盘连翻不断。
   卡片被处理掉（提交 / 取消 / 批准）不算「切换」：外壳可能整张换掉（计划卡 ⇄
   ask 卡），不留旧内容，把高度锁挪到舞台上过渡整卡高度。 */
/* 撤旧内容 / 释放高度锁：.dk-cell-enter-* 与标签页面板是同一组动画，等它播完再多留一帧。 */
const DECK_SETTLE_MS = TAB_PANE_MS + MOTION_SLACK_MS;

type DeckSwap = {
  /** 仍需在场淡出的旧卡正文；null = 整卡换掉，只过渡高度。 */
  readonly out: QueuedAskItem | null;
  readonly dir: SlideDir;
};

/** 高度锁挂在哪一层：换页只有正文段变高变矮，整卡换掉才锁舞台。 */
type LockLayer = "stage" | "swap";

/** 舞台里当前那张卡（整卡换掉时用它量新卡的自然高度）。 */
function stageCard(stage: HTMLElement | null): HTMLElement | null {
  const node = stage?.querySelector<HTMLElement>(":scope > :not([hidden])");
  return node ?? null;
}

/** 焦点落回 data-dk-focus 相同的控件；队列按钮翻到边界被禁用时退到另一侧。 */
function restoreFocus(scope: HTMLElement | null, slot: string) {
  if (!scope) return;
  const order = slot === "queue-next"
    ? [slot, "queue-prev"]
    : slot === "queue-prev" ? [slot, "queue-next"] : [slot];
  for (const name of order) {
    const node = [...scope.querySelectorAll<HTMLElement>(`[data-dk-focus="${name}"]:not([disabled])`)].find(candidate => !candidate.closest("[hidden]"));
    if (node) {
      node.focus();
      return;
    }
  }
}

/**
 * Shared composer Deck: ver1-style 1/N queue, body-only cross-fade.
 * Preview and live Ask both render through this shell so paging matches.
 */
export function QueuedDeck({
  items,
  demo,
  disabled,
  submitError,
  regionLabel,
  previewMark,
  planExpanded,
  onPlanExpandedChange,
  planOriginRef,
  onCurrentKind,
  readAskDraft,
  skipSignal,
  onAskSubmit,
  onAskCancel,
  onFormRespond,
  onPlanAction,
  onPlanSaveAndQuit,
  leaving,
}: {
  readonly items: readonly QueuedDeckItem[];
  readonly demo?: boolean;
  readonly disabled?: boolean;
  readonly submitError?: boolean;
  readonly regionLabel: string;
  readonly previewMark?: boolean;
  readonly leaving?: boolean;
  readonly planExpanded?: boolean;
  readonly onPlanExpandedChange?: (open: boolean) => void;
  readonly planOriginRef?: RefObject<HTMLElement | null>;
  readonly readAskDraft?: ((answers: Readonly<Record<string, DeckAskAnswer>>) => void) | undefined;
  readonly skipSignal?: number | undefined;
  readonly onCurrentKind?: (kind: "plan" | "ask" | null) => void;
  readonly onAskSubmit?: (item: QueuedAskItem, answer: DeckAskAnswer) => boolean | Promise<boolean>;
  readonly onAskCancel?: (item: QueuedAskItem) => boolean | Promise<boolean>;
  readonly onFormRespond?: (item: QueuedFormItem, decision: "submit" | "cancel", value?: FormSubmitValue | FormDismissValue) => void | Promise<boolean>;
  readonly onPlanAction?: (item: Extract<QueuedDeckItem, { kind: "plan" }>) => void;
  readonly onPlanSaveAndQuit?: (item: Extract<QueuedDeckItem, { kind: "plan" }>) => void;
}) {
  const { resolvedLanguage } = useI18n();
  const zh = resolvedLanguage === "zh";
  const [remaining, setRemaining] = useState<readonly QueuedDeckItem[]>(() => items);
  const remainingRef = useRef(remaining);
  remainingRef.current = remaining;
  const prevItemsRef = useRef(items);
  const dismissedIdsRef = useRef(new Set<string>());
  const presentedForms = useRef(new Set<string>());
  const [pos, setPos] = useState(0);
  const posRef = useRef(pos);
  const previousSkip = useRef(skipSignal);
  const [answers, setAnswers] = useState<Readonly<Record<string, DeckAskAnswer>>>({});
  const [swap, setSwap] = useState<DeckSwap | null>(null);
  const [busy, setBusy] = useState(false);
  const [collapsed, setCollapsed] = useState(false);
  const [attachmentBusy,setAttachmentBusy]=useState(false);
  /** 像素高度锁；null = 跟随自然高度。锁在哪一层见 lockOn。 */
  const [lockH, setLockH] = useState<number | null>(null);
  const [smoothH, setSmoothH] = useState(false);
  const stageRef = useRef<HTMLDivElement>(null);
  const swapRef = useRef<HTMLDivElement>(null);
  const liveRef = useRef<HTMLDivElement>(null);
  const focusSlot = useRef<string | null>(null);
  const leaveTimerRef = useRef<number | undefined>(undefined);
  const [askPhase, setAskPhase] = useState<"enter" | "open" | "leave" | "idle">(
    () => askLike(items[0]) && !motionReduced() ? "enter" : askLike(items[0]) ? "open" : "idle",
  );
  const prevKindRef = useRef(items[0]?.kind);

  const total = remaining.length;
  const index = total === 0 ? 0 : Math.min(pos, total - 1);
  const current = remaining[index];
  useEffect(() => {
    if (current?.kind === "form") presentedForms.current.add(current.id);
  }, [current?.kind, current?.id]);
  useEffect(() => {
    const prevItems = prevItemsRef.current;
    if (prevItems === items) return;
    prevItemsRef.current = items;
    if (items.length === 0) {
      dismissedIdsRef.current.clear();
      presentedForms.current.clear();
      remainingRef.current = [];
      posRef.current = 0;
      setRemaining([]);
      setPos(0);
      setAnswers({});
      setSwap(null);
      setLockH(null);
      setSmoothH(false);
      return;
    }
    const prevIds = new Set(prevItems.map((item) => item.id));
    const hasOverlap = items.some((item) => prevIds.has(item.id));
    if (!hasOverlap) {
      dismissedIdsRef.current.clear();
      presentedForms.current.clear();
      remainingRef.current = items;
      posRef.current = 0;
      setRemaining(items);
      setPos(0);
      setAnswers({});
      setSwap(null);
      setLockH(null);
      setSmoothH(false);
      setCollapsed(false);
      setAskPhase(askLike(items[0]) && !motionReduced() ? "enter" : askLike(items[0]) ? "open" : "idle");
      return;
    }
    const byId = new Map(items.map((item) => [item.id, item]));
    const kept: QueuedDeckItem[] = [];
    const present = new Set<string>();
    for (const existing of remainingRef.current) {
      const updated = byId.get(existing.id);
      if (updated && !dismissedIdsRef.current.has(updated.id)) {
        kept.push(updated);
        present.add(updated.id);
      }
    }
    for (const incoming of items) {
      if (!present.has(incoming.id) && !prevIds.has(incoming.id) && !dismissedIdsRef.current.has(incoming.id)) {
        kept.push(incoming);
      }
    }
    remainingRef.current = kept;
    const maxPos = Math.max(0, kept.length - 1);
    if (posRef.current > maxPos) {
      posRef.current = maxPos;
      setPos(maxPos);
    }
    if (leaveTimerRef.current === undefined) {
      setRemaining(kept);
    } else {
      setRemaining((prev) => prev.map((existing) => byId.get(existing.id) ?? existing));
    }
  }, [items]);
  useEffect(() => { setCollapsed(false); }, [items[0]?.id]);
  useEffect(() => {
    if (current?.kind !== "ask" || leaving) return;
    const toggle = (event: KeyboardEvent) => {
      // Option+H produces a different character on macOS keyboard layouts.
      const isH = event.code ? event.code === "KeyH" : event.key.toLowerCase() === "h";
      if (event.altKey && !event.ctrlKey && !event.metaKey && !event.shiftKey && isH && !event.isComposing && !event.repeat) {
        event.preventDefault(); setCollapsed(value => !value);
      }
    };
    window.addEventListener("keydown", toggle);
    return () => window.removeEventListener("keydown", toggle);
  }, [current?.kind, leaving]);
  const deckRef = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const deck = deckRef.current;
    const area = deck?.closest(".convo-wrap");
    const anchor = deck?.parentElement;
    if (!current || !deck || !area || !anchor) return;
    const update = () => {
      // Use the positioned bottom edge, including the offset above an active composer.
      const bottom = anchor.getBoundingClientRect().bottom - Number.parseFloat(getComputedStyle(deck).bottom);
      const available = bottom - area.getBoundingClientRect().top - 8;
      deck.style.setProperty("--deck-max-height", `${Math.max(64, available)}px`);
    };
    update();
    const observer = typeof ResizeObserver === "undefined" ? undefined : new ResizeObserver(update);
    observer?.observe(area);
    observer?.observe(anchor);
    window.addEventListener("resize", update);
    return () => { observer?.disconnect(); window.removeEventListener("resize", update); };
  }, [Boolean(current)]);

  const editsLocked = busy || askPhase === "leave" || leaving === true;
  const actionsLocked = editsLocked || disabled === true;
  const kind = current?.kind;
  useLayoutEffect(() => {
    const prev = prevKindRef.current;
    if ((kind === "ask" || kind === "form") && prev !== "ask" && prev !== "form") {
      setAskPhase(motionReduced() ? "open" : "enter");
    } else if (kind === "plan") {
      setAskPhase("idle");
    }
    prevKindRef.current = kind;
  }, [kind]);
  useEffect(() => {
    if (askPhase !== "enter") return;
    const timer = window.setTimeout(() => setAskPhase("open"), ASK_GENIE_MS);
    return () => window.clearTimeout(timer);
  }, [askPhase]);
  useEffect(() => () => {
    if (leaveTimerRef.current !== undefined) window.clearTimeout(leaveTimerRef.current);
  }, []);
  useEffect(() => {
    if (onCurrentKind === undefined) return;
    onCurrentKind(current === undefined ? null : current.kind === "plan" ? "plan" : "ask");
  }, [current, onCurrentKind]);
  const lockOn: LockLayer | null = swap === null ? null : swap.out === null ? "stage" : "swap";
  const lockStyle = (layer: LockLayer) => (lockOn === layer && lockH !== null ? { height: lockH } : undefined);
  const lockSmooth = (layer: LockLayer) => (lockOn === layer && smoothH ? " smooth" : "");

  /* 换页当帧：先按锁定的旧高度画一帧，再在下一帧过渡到新内容的自然高度。
     同一帧内写两个值不会触发过渡（浏览器只看到终点），所以必须隔一帧。 */
  useLayoutEffect(() => {
    if (!swap) return;
    const slot = focusSlot.current;
    focusSlot.current = null;
    if (slot) restoreFocus(stageRef.current, slot);
    const measured = swap.out === null ? stageCard(stageRef.current) : liveRef.current;
    const height = measured ? measured.offsetHeight : 0;
    if (height <= 0) return;
    const raf = requestAnimationFrame(() => {
      setSmoothH(true);
      setLockH(height);
    });
    return () => cancelAnimationFrame(raf);
  }, [swap]);

  /* 过渡结束：撤掉旧正文、释放高度锁 */
  useEffect(() => {
    if (!swap) return;
    const timer = window.setTimeout(() => {
      setSwap(null);
      setLockH(null);
      setSmoothH(false);
    }, DECK_SETTLE_MS);
    return () => window.clearTimeout(timer);
  }, [swap]);

  /** 锁住当前高度并登记这次切换；reduce motion 下直接换。 */
  const beginSwap = useCallback((out: QueuedAskItem | null, dir: SlideDir) => {
    if (motionReduced()) {
      focusSlot.current = null;
      setSwap(null);
      setLockH(null);
      return;
    }
    const from = out === null ? stageRef.current : swapRef.current;
    const height = from ? from.offsetHeight : 0;
    setSmoothH(false);
    setLockH(height > 0 ? height : null);
    setSwap({ out, dir });
  }, []);

  const navigate = useCallback((next: number) => {
    const at = total === 0 ? 0 : Math.min(pos, total - 1);
    const target = Math.max(0, Math.min(total - 1, next));
    if (target === at || attachmentBusy || actionsLocked) return;
    const from = remaining[at];
    const to = remaining[target];
    const active = document.activeElement;
    focusSlot.current = active instanceof HTMLElement ? active.getAttribute("data-dk-focus") : null;
    /* 只有 ask ⇄ ask 共用外壳，能只换正文；跨类型（计划卡）整卡过渡高度 */
    const keep = from?.kind === "ask" && to?.kind === "ask" ? from : null;
    beginSwap(keep, target > at ? "fwd" : "back");
    posRef.current = target;
    setPos(target);
  }, [beginSwap, pos, remaining, total, attachmentBusy, actionsLocked]);

  const drop = useCallback((id: string) => {
    const gone = remainingRef.current.find((item) => item.id === id);
    if (!gone) return;
    dismissedIdsRef.current.add(id);
    const selected = remainingRef.current[Math.min(posRef.current, remainingRef.current.length - 1)]?.id;
    const next = remainingRef.current.filter((item) => item.id !== id);
    remainingRef.current = next;
    const retained = next.findIndex(item => item.id === selected);
    posRef.current = retained >= 0 ? retained : Math.max(0, Math.min(posRef.current, next.length - 1));
    setPos(posRef.current);
    const lastAsk = askLike(gone) && next.length === 0;
    if (lastAsk && !motionReduced()) {
      if (askPhase === "leave") return;
      setAskPhase("leave");
      leaveTimerRef.current = window.setTimeout(() => {
        leaveTimerRef.current = undefined;
        setRemaining(next);
        setAskPhase("idle");
      }, ASK_GENIE_HOLD_MS);
      return;
    }
    beginSwap(null, "fwd");
    setRemaining(next);
  }, [askPhase, beginSwap]);

  useEffect(() => { readAskDraft?.(answers); }, [answers, readAskDraft]);
  useEffect(() => {
    if (skipSignal === previousSkip.current) return;
    previousSkip.current = skipSignal;
    if (current && current.kind !== "plan") drop(current.id);
  }, [skipSignal, current, drop]);

  const dismissAsk = useCallback(async (item: QueuedAskItem, reason: "submit" | "cancel", chosen?: DeckAskAnswer) => {
    if (actionsLocked || (reason === "submit" && attachmentBusy)) return;
    if (reason === "submit" && onAskSubmit) {
      setBusy(true);
      try {
        const ok = await onAskSubmit(item, chosen ?? answers[item.id] ?? initialAskAnswer(item.question));
        if (ok === false) return;
      } finally {
        setBusy(false);
      }
    }
    if (reason === "cancel" && onAskCancel) {
      setBusy(true);
      try {
        const ok = await onAskCancel(item);
        if (ok === false) return;
      } finally {
        setBusy(false);
      }
    }
    drop(item.id);
  }, [answers, drop, actionsLocked, attachmentBusy, onAskCancel, onAskSubmit]);

  const pick = useCallback((item: QueuedAskItem, label: string) => {
    if (editsLocked) return;
    setAnswers((prev) => {
      const at = prev[item.id] ?? initialAskAnswer(item.question);
      const picked = nextPicked(item.question, at.picked, label);
      return { ...prev, [item.id]: patchAskAnswer(item.question, at, { picked }) };
    });
  }, [editsLocked]);

  const patchAnswer = useCallback((item: QueuedAskItem, patch: Partial<DeckAskAnswer>) => {
    if (editsLocked) return;
    setAnswers(prev => ({ ...prev, [item.id]: patchAskAnswer(item.question, prev[item.id] ?? initialAskAnswer(item.question), patch) }));
  }, [editsLocked]);

  if (!current) {
    return <div ref={deckRef} className="deck" role="region" aria-label={regionLabel} />;
  }

  const headers: AskHeader[] = remaining.flatMap((item, at) => {
    if (item.kind !== "ask") return [];
    return [{
      header: item.question.header || String(at + 1), active: at === index, index: at,
      summary: questionSummary(item.question.question),
    }];
  });

  const handleAskKeys = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (headers.length < 2 || actionsLocked || attachmentBusy) return;
    const action = askCardShortcut(event);
    if (!action) return;
    if (action === "note") {
      const note = liveRef.current?.querySelector<HTMLElement>('.ask-field--note [contenteditable="true"]');
      if (!note) return;
      note.focus();
    } else {
      // Skipping only changes the visible question. No draft is submitted or cancelled.
      const at = headers.findIndex(header => header.active);
      const next = action === "skip" ? (at + 1) % headers.length : at - 1;
      if (next < 0) return;
      event.currentTarget.focus({ preventScroll: true });
      navigate(headers[next]!.index);
    }
    event.preventDefault();
    event.stopPropagation();
  };

  const queue: DeckQueue | undefined = total > 1
    ? { index, total, onPrev: () => navigate(index - 1), onNext: () => navigate(index + 1) }
    : undefined;
  const out = swap?.out ?? null;
  const dir = swap?.dir ?? "fwd";
  const askBody = (item: QueuedAskItem, live = true) => (
    <AskBody
      key={item.id}
      {...(live ? { onBusy: setAttachmentBusy } : {})}
      question={item.question}
      answer={answers[item.id] ?? initialAskAnswer(item.question)}
      {...(editsLocked || !live ? { disabled: true } : {})}
      onPick={(label) => pick(item, label)}
      {...(item.question.toggleList ? { onChoose: (label: string) => { void dismissAsk(item, "submit", { ...NO_ASK_ANSWER, picked: [label] }); } } : {})}
      onCustom={custom => patchAnswer(item, { custom })}
      onPatch={patch => patchAnswer(item, patch)}
      onSubmit={() => { void dismissAsk(item, "submit"); }}
    />
  );

  const askShell = askLike(current) || askPhase === "leave" || leaving === true;
  const askEnter = askPhase === "enter" && leaving !== true;
  const askLeave = askPhase === "leave" || leaving === true;
  return (
    <div
      ref={deckRef}
      className={`deck active preview-queue${askShell ? " is-ask" : ""}${askEnter ? " is-ask-enter" : ""}${askLeave ? " is-ask-leave" : ""}`}
      {...(previewMark === true ? { "data-preview-deck": true } : {})}
      role="region"
      aria-label={regionLabel}
      aria-live="polite"
    >
      {collapsed && current.kind === "ask" ? <div className="ask-collapsed-bar"><span>{zh ? "待回答" : "Pending"}</span><strong>{current.question.question}</strong><button className="btn small outline" type="button" autoFocus onClick={() => setCollapsed(false)}>{zh ? "展开" : "Show"}</button></div> : null}
      <div className="deck-card" hidden={collapsed && current.kind === "ask"}>
        <div ref={stageRef} className={`dk-stage${lockSmooth("stage")}`} style={lockStyle("stage")}>
          {current.kind === "plan" ? (
            <PlanCard
              key={current.id}
              title={current.title}
              body={current.body}
              {...(demo === true ? { demo: true } : {})}
              {...(current.meta ? { meta: current.meta } : {})}
              {...(planExpanded === undefined ? {} : { expanded: planExpanded })}
              {...(onPlanExpandedChange === undefined ? {} : { onExpandedChange: onPlanExpandedChange })}
              {...(planOriginRef === undefined ? {} : { originRef: planOriginRef })}
              onAction={() => {
                onPlanAction?.(current);
                drop(current.id);
              }}
              {...(onPlanSaveAndQuit === undefined ? {} : { onSaveAndQuit: () => onPlanSaveAndQuit(current) })}
            />
          ) : current.kind === "form" ? null : (
            <div className="ask-card" tabIndex={-1} onKeyDown={handleAskKeys}>
              <QuestionHeightHandle visible={!collapsed} />
              {/* 标题行：队列位置与胶囊高亮始终是当前卡的，不随离场正文回退 */}
              <AskHead
                {...(demo === true ? { demo: true } : {})}
                {...(current.meta ? { meta: current.meta } : {})}
                {...(queue ? { queue } : {})}
                headers={headers}
                onJump={navigate}
                onCollapse={() => setCollapsed(true)}
              />
              <div ref={swapRef} className={`dk-swap${lockSmooth("swap")}`} style={lockStyle("swap")}>
                {out ? (
                  <div key={out.id} className={`dk-cell dk-cell-out dk-cell-leave-${dir}`} aria-hidden inert>
                    {askBody(out, false)}
                  </div>
                ) : null}
                <div key={current.id} ref={liveRef} className={`dk-cell${out ? ` dk-cell-enter-${dir}` : ""}`}>
                  {askBody(current, true)}
                </div>
              </div>
              {submitError === true ? (
                <p className="ask-error" role="alert">
                  {zh ? "提交失败，卡片已保留。请重试。" : "Submission failed; the card was kept. Please try again."}
                </p>
              ) : null}
              <AskActions
                {...(actionsLocked ? { disabled: true } : {})}
                canSubmit={!attachmentBusy && askAnswered(answers[current.id] ?? (current.kind === "ask" ? initialAskAnswer(current.question) : NO_ASK_ANSWER))}
                onCancel={() => { void dismissAsk(current, "cancel"); }}
                onSubmit={() => { void dismissAsk(current, "submit"); }}
              />
            </div>
          )}
          {remaining.filter((item): item is QueuedFormItem => item.kind === "form" && (current.id === item.id || presentedForms.current.has(item.id))).map(item => <div key={item.id} className="dk-form-cell" hidden={current.id !== item.id}>
            <FormCard
              session={item.session}
              title={item.title}
              summary={item.summary}
              demo={demo}
              meta={item.meta}
              queue={queue}
              active={current.id === item.id}
              disabled={actionsLocked}
              onRespond={async (decision, value) => {
                setBusy(true);
                try {
                  const ok = onFormRespond ? await onFormRespond(item, decision, value) : true;
                  if (ok === false) return false;
                  drop(item.id);
                  return true;
                } finally { setBusy(false); }
              }}
            />
          </div>)}
        </div>
      </div>
    </div>
  );
}
