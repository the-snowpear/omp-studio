import { useCallback, useEffect, useRef, useState } from "react";
import type { BtwSnapshot, PromptImageInput, StudioClient } from "@omp-studio/client-contract";
import type { AgentBtwOperation, AgentBtwState } from "@omp-studio/studio-protocol";
import { useSurfaceDocument } from "../dock/SurfaceContext";
import { usePreviewMode } from "../preview/PreviewContext";
import { agentBtwPreview, getPreviewChildBtwTurns } from "../preview/agentBtwPreview";
import { previewBtwConversation } from "../preview/btwPreview";
import { useI18n } from "../i18n";
import { hostErrorMessage, waitReceipt } from "../hostError";
import { emptySnapshot, type ComposerSnapshot } from "../composer/types";
import { snapshotFromText } from "../composer/serialize";
import { sendBtwQuestion } from "../composer/promptImages";
import { readWorkbench } from "../workbenchRead";
import { BtwPanel } from "./BtwPanel";
import { btwInputServices, type BtwSessionApi } from "./useBtwSession";
import type { SubagentBtwViewState } from "../conversation/subagentViewState";

export function AgentBtwPane({ client, sessionId, agentId, available, visible = true, viewState, showTarget = true }: {
  client: StudioClient | undefined; sessionId: string | undefined; agentId: string; available: boolean; visible?: boolean; viewState?: SubagentBtwViewState;
  /** The `agentId · target session` line; the Agent Hub shows the id in its own technical details instead. */
  showTarget?: boolean;
}) {
  const surfaceDoc = useSurfaceDocument();
  const { preview, marks } = usePreviewMode();
  const { resolvedLanguage } = useI18n();
  const zh = resolvedLanguage === "zh";
  const zhRef = useRef(zh);
  zhRef.current = zh;
  const prevZhRef = useRef(zh);
  const [docVisible, setDocVisible] = useState(() => !surfaceDoc.hidden);
  const [state, setState] = useState<AgentBtwState | undefined>(() => preview ? viewState?.previewState : undefined);
  const [draft, setDraftValue] = useState<ComposerSnapshot>(() => viewState?.draft ?? emptySnapshot());
  const [topic, setTopicValue] = useState(() => viewState?.topic ?? "");
  const setDraft = (next: ComposerSnapshot) => { if (viewState) viewState.draft = next; setDraftValue(next); };
  const setTopic = (next: string) => { if (viewState) viewState.topic = next; setTopicValue(next); };
  const [error, setError] = useState<string>();
  const [notice, setNotice] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(false);
  const rootRef = useRef<HTMLElement>(null);
  const demoHistory = useRef<Record<string, AgentBtwState["turns"]>>({ "demo-child-topic": [...getPreviewChildBtwTurns(zh)] });
  const epoch = useRef(0);
  const binding = useRef<string | undefined>(undefined);
  const stopped = useRef(false);
  const action = useRef(false);
  const reading = useRef(false);
  const pendingRead = useRef(false);
  const pollTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const topicRef = useRef(topic); topicRef.current = topic;
  const availableRef = useRef(available); availableRef.current = available;
  const visibleRef = useRef(visible); visibleRef.current = visible;
  const stateRef = useRef(state); stateRef.current = state;
  const historyTopic = useRef("");
  const historyVersion = useRef("");
  const isShown = useCallback(() => {
    if (!visibleRef.current || surfaceDoc.hidden) return false;
    return rootRef.current?.closest("[hidden]") === null || rootRef.current === null;
  }, [surfaceDoc]);
  const clearPoll = useCallback(() => {
    if (pollTimer.current !== undefined) {
      clearTimeout(pollTimer.current);
      pollTimer.current = undefined;
    }
  }, []);
  const execute = useCallback(async (operation: AgentBtwOperation) => {
    if (!client) throw Error("Host unavailable");
    const { kind, ...input } = operation;
    if (kind === "agent.btw.read") return readWorkbench(client, kind, input);
    const handle = await client.command(kind, input as never);
    return (await waitReceipt<{ result: AgentBtwState }>(client, handle.requestId)).result;
  }, [client]);
  const readOnce = useCallback(async (): Promise<void> => {
    clearPoll();
    if (preview || !client || !sessionId || !availableRef.current || !isShown() || stopped.current || action.current) return;
    if (reading.current) {
      pendingRead.current = true;
      return;
    }
    reading.current = true;
    pendingRead.current = false;
    const generation = epoch.current;
    const requestedTopic = topicRef.current;
    const current = stateRef.current?.snapshot;
    const version = current ? current.ephemeralId + ":" + current.status : "idle";
    const includeHistory = !!requestedTopic && (historyTopic.current !== requestedTopic || historyVersion.current !== version);
    let nextRunning = false;
    try {
      const result = await execute({ kind: "agent.btw.read", sessionId, agentId, ...(binding.current ? { binding: binding.current } : {}), ...(includeHistory ? { topicId: requestedTopic } : {}) });
      if (generation === epoch.current) {
        binding.current = result.binding;
        nextRunning = result.snapshot?.status === "running";
        if (requestedTopic === topicRef.current) {
          if (includeHistory) { historyTopic.current = requestedTopic; historyVersion.current = result.snapshot ? result.snapshot.ephemeralId + ":" + result.snapshot.status : "idle"; }
          setState(previous => includeHistory ? result : {
            ...result, turns: previous?.turns ?? [], ...(previous?.conversation && { conversation: previous.conversation }),
          });
          setLoading(false);
        } else {
          pendingRead.current = true;
        }
      }
    } catch (cause) {
      if (generation === epoch.current) {
        stopped.current = true;
        setLoading(false);
        setError(hostErrorMessage(cause, zhRef.current ? "子代理 BTW 不可用；请重新打开此目标" : "Child BTW unavailable; reopen this target"));
      }
    } finally {
      reading.current = false;
      if (generation === epoch.current && !preview && availableRef.current && isShown() && !stopped.current && !action.current) {
        if (pendingRead.current) {
          pendingRead.current = false;
          void readOnce();
        } else if (nextRunning) {
          pollTimer.current = setTimeout(() => {
            pollTimer.current = undefined;
            void readOnce();
          }, 500);
        }
      }
    }
  }, [agentId, clearPoll, client, execute, isShown, preview, sessionId]);

  useEffect(() => {
    const onVisibility = () => {
      const next = !surfaceDoc.hidden;
      setDocVisible(next);
      if (!next) clearPoll();
    };
    surfaceDoc.addEventListener("visibilitychange", onVisibility);
    return () => surfaceDoc.removeEventListener("visibilitychange", onVisibility);
  }, [clearPoll, surfaceDoc]);

  useEffect(() => {
    epoch.current++;
    clearPoll();
    reading.current = false; pendingRead.current = false;
    binding.current = undefined; stopped.current = false; action.current = false;
    historyTopic.current = ""; historyVersion.current = "";
    const nextTopic = viewState?.topic ?? "";
    topicRef.current = nextTopic;
    setState(preview ? viewState?.previewState ?? agentBtwPreview(agentId, zhRef.current) : undefined);
    setTopic(nextTopic); setDraft(viewState?.draft ?? emptySnapshot()); setError(undefined); setNotice(undefined); setBusy(false); setLoading(false);
    demoHistory.current = viewState?.previewHistory ?? { "demo-child-topic": [...getPreviewChildBtwTurns(zhRef.current)] };
    if (preview && viewState) viewState.previewHistory = demoHistory.current;
    if (!preview) void readOnce();
    return () => { epoch.current++; clearPoll(); };
  }, [client, sessionId, agentId, preview, clearPoll, readOnce]);

  const prevGateRef = useRef({ available, visible, docVisible });
  useEffect(() => {
    const prev = prevGateRef.current;
    prevGateRef.current = { available, visible, docVisible };
    if (prev.available === available && prev.visible === visible && prev.docVisible === docVisible) return;
    if (!available || !visible || !docVisible) {
      clearPoll();
      return;
    }
    if (!prev.available && available) {
      stopped.current = false;
      setError(undefined);
    }
    if (!preview) void readOnce();
  }, [available, visible, docVisible, preview, clearPoll, readOnce]);

  useEffect(() => {
    if (prevZhRef.current === zh) return;
    const oldZh = prevZhRef.current;
    prevZhRef.current = zh;
    if (!preview) return;
    const prevTurn = getPreviewChildBtwTurns(oldZh)[0]!;
    const nextTurn = getPreviewChildBtwTurns(zh)[0]!;
    const demoTurns = demoHistory.current["demo-child-topic"];
    if (demoTurns) {
      demoHistory.current["demo-child-topic"] = demoTurns.map(turn =>
        turn.question === prevTurn.question && turn.answer === prevTurn.answer
          ? { ...turn, question: nextTurn.question, answer: nextTurn.answer }
          : turn,
      );
    }
    setState(current => {
      if (!current) return current;
      const updatedTopics = current.topics.map(item =>
        item.topicId === "demo-child-topic" && item.question === prevTurn.question
          ? { ...item, question: nextTurn.question }
          : item,
      );
      const updatedTurns = topicRef.current === "demo-child-topic"
        ? (demoHistory.current["demo-child-topic"] ?? current.turns)
        : current.turns;
      return { ...current, topics: updatedTopics, turns: updatedTurns };
    });
  }, [preview, zh]);

  useEffect(() => { if (preview && viewState && state) viewState.previewState = state; }, [preview, viewState, state]);

  const choose = (next: string) => {
    topicRef.current = next; setTopic(next); setDraft(emptySnapshot()); setNotice(undefined);
    setLoading(!!next && !preview);
    setState(current => {
      if (!current) return current;
      const { conversation, ...rest } = current;
      return { ...rest, turns: preview ? demoHistory.current[next] ?? [] : [] };
    });
    if (next && !preview) void readOnce();
  };
  const running = state?.snapshot?.status === "running";
  const refreshHistory = async () => {
    if (preview || !available || !sessionId || !binding.current || stopped.current) return;
    const generation = epoch.current, requestedTopic = topicRef.current;
    try {
      const result = await execute({ kind: "agent.btw.read", sessionId, agentId, binding: binding.current, ...(requestedTopic ? { topicId: requestedTopic } : {}) });
      if (generation === epoch.current && requestedTopic === topicRef.current) setState(result);
    } catch (cause) { if (generation === epoch.current) setError(hostErrorMessage(cause, zh ? "无法刷新 BTW 历史" : "Could not refresh BTW history")); }
  };
  const ask = async (question: string, _newTopic = false, images?: PromptImageInput[]) => {
    if (action.current || running || !question.trim()) return false;
    if (preview) {
      const now = Date.now(), topicId = topic || "demo-topic-" + now;
      const answer = marks ? (zh ? "演示：本话题只使用所选子代理的上下文，不会发往 Host。" : "Demo: using only this child's context; no Host call.") : getPreviewChildBtwTurns(zh)[0]!.answer;
      const turns = [...(demoHistory.current[topicId] ?? []), { question, ...(images?.length ? { images } : {}), answer, status: "complete" as const, createdAt: now, updatedAt: now }];
      demoHistory.current[topicId] = turns;
      setState(current => ({ ...current!, snapshot: { ephemeralId: "demo-child-" + now, topicId, question, text: answer, status: "completed", turnIndex: turns.length - 1 }, topics: [{ topicId, question: turns[0]!.question, status: "complete", updatedAt: now, turnCount: turns.length }, ...current!.topics.filter(item => item.topicId !== topicId)], turns }));
      setTopic(topicId); return true;
    }
    const target = binding.current;
    if (!client || !available || !sessionId || !target || stopped.current) return false;
    const generation = epoch.current;
    const currentSession = () => generation === epoch.current && target === binding.current ? sessionId : undefined;
    let sent = false;
    action.current = true; setBusy(true); setError(undefined);
    try {
      const result = await sendBtwQuestion(client, question.trim(), images, currentSession, zh, message => {
        sent = true;
        return execute({ kind: "agent.btw.ask", sessionId, agentId, binding: target, ...(topic && { topicId: topic }), ...message });
      });
      if (generation !== epoch.current) return false;
      setState(result); setTopic(result.snapshot?.topicId ?? topic); setLoading(false);
      if (result.snapshot?.status === "running" && availableRef.current && isShown() && !stopped.current) {
        clearPoll();
        pollTimer.current = setTimeout(() => {
          pollTimer.current = undefined;
          void readOnce();
        }, 500);
      }
      return true;
    } catch (cause) {
      if (generation === epoch.current) { stopped.current = sent; setError(hostErrorMessage(cause, zh ? "目标失效或回执不确定，请检查后重新打开" : "Target invalid or outcome uncertain; reopen it")); }
      return false;
    } finally { if (generation === epoch.current) { action.current = false; setBusy(false); } }
  };
  const abort = async () => {
    if (!running || action.current) return;
    if (preview) { setState(current => ({ ...current!, snapshot: { ...current!.snapshot!, status: "aborted" } })); return; }
    if (!available || !sessionId || !binding.current || stopped.current) return;
    const generation = epoch.current;
    action.current = true; setBusy(true);
    try {
      const result = await execute({ kind: "agent.btw.abort", sessionId, agentId, binding: binding.current, ephemeralId: state!.snapshot!.ephemeralId });
      if (generation === epoch.current) setState(current => ({ ...result, turns: current?.turns ?? [] }));
    } catch (cause) {
      if (generation === epoch.current) setError(hostErrorMessage(cause, zh ? "中止失败" : "Could not stop the answer"));
    } finally { if (generation === epoch.current) { action.current = false; setBusy(false); } }
  };
  const turns = topic ? state?.turns ?? [] : [];
  const last = turns.at(-1);
  const snapshot: BtwSnapshot | null = state?.snapshot?.topicId === topic ? state.snapshot : last ? {
    ephemeralId: "history:" + topic, topicId: topic, question: last.question, text: last.answer, turnIndex: turns.length - 1,
    status: last.status === "complete" ? "completed" : last.status === "running" ? "running" : last.status === "error" ? "failed" : "aborted",
    ...(last.error ? { error: { code: "INTERNAL_ERROR", message: last.error } } : {}),
  } : null;
  const copyText = snapshot?.text.trim() ? snapshot.text : [...turns].reverse().find(turn => turn.answer.trim())?.answer ?? "";
  const conversation = snapshot?.status === "running" || loading || !turns.length ? undefined
    : preview ? previewBtwConversation(topic, turns, false) : state?.conversation;
  const session: BtwSessionApi = {
    ...(conversation && { conversation }),
    historyAvailable: preview || available, topics: state?.topics ?? [], turns, selectedTopicId: topic || null,
    historyLoading: loading, selectTopic: async id => choose(id), newTopic: () => choose(""),
    refreshHistory,
    ...(snapshot?.ephemeralId.startsWith("history:") && last ? { historyStatus: last.status } : {}),
    snapshot, question: snapshot?.question ?? "", questionImages: turns[snapshot?.turnIndex ?? turns.length - 1]?.images ?? [],
    draft: draft.text, composerDraft: draft, setComposerDraft: setDraft, setDraft: text => setDraft(snapshotFromText(text)),
    running, canAsk: !busy && !running && !loading && (preview || (available && !!state && !stopped.current)),
    ...(state?.snapshot?.topicId ? { activeTopicId: state.snapshot.topicId } : {}),
    startedAt: null, canAbort: !!running && !busy && (preview || available), canBranch: false, branchAvailable: false,
    branchBlockedReason: undefined, pending: busy, error, notice, ask, abort,
    canCopy: !!copyText, copy: async () => { try { await navigator.clipboard.writeText(copyText); setNotice(zh ? "已复制答案" : "Answer copied"); } catch { setError(zh ? "剪贴板不可用" : "Clipboard unavailable"); } },
    branch: async () => {}, dismissNotice: () => setNotice(undefined),
    draftScope: "agent-btw:" + agentId,
    ...(available && btwInputServices(client, sessionId, preview)),
  };
  const paneVisible = visible && docVisible && (preview || available || rootRef.current?.closest("[hidden]") === null);
  return <section ref={rootRef} className="btw-child-pane" aria-label={zh ? "子代理 BTW" : "Child agent BTW"}>
    {showTarget ? <p className="btw-child-context">{agentId} · {preview && marks ? (zh ? "演示" : "Demo") : state?.targetSessionId ?? "—"}</p> : null}
    {!preview && !available ? <p role="status" className="btw-child-context">{zh ? "当前 Runtime 或目标不支持子代理 BTW" : "This Runtime or target does not support child BTW"}</p> : null}
    <BtwPanel session={session} demo={preview} visible={paneVisible} />
  </section>;
}
