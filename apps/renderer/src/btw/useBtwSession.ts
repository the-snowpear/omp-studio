import type { ClientState } from "@omp-studio/client";
import { invokeUpgrade, useUpgradeAvailable } from "../runtimeUpgrade";
import type { BtwConversation } from "@omp-studio/studio-protocol";
import { useI18n } from "../i18n";
import { usePreviewMode } from "../preview/PreviewContext";
import { createBtwPreviewHistory, getPreviewBtwTopics, getPreviewBtwTurns, PREVIEW_ASIDE_TOPIC, previewAsideAction, previewBtwConversation } from "../preview/btwPreview";
import type { BtwTopicSummary, BtwHistoryTurn } from "@omp-studio/client-contract";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type {
  BtwAskOutcome,
  BtwBranchOutcome,
  BtwSnapshot,
  PromptImageInput,
  CommandName,
  StudioClient,
} from "@omp-studio/client-contract";
import { hostErrorMessage, waitReceipt } from "../hostError";
import { emptySnapshot, type ComposerSnapshot } from "../composer/types";
import { snapshotFromText } from "../composer/serialize";
import { sendBtwQuestion } from "../composer/promptImages";

export interface BtwSessionInput {
  /** Live snapshot from `clientState.entities.btw`; null before the first ask. */
  readonly snapshot: BtwSnapshot | null;
  readonly client: StudioClient | null;
  /** Preview mode drives fixtures and must never reach the Host. */
  readonly preview: boolean;
  readonly sessionId?: string;
  readonly targetActive?: boolean;
  readonly prepareTarget?: () => Promise<void>;
  /** Fixture question shown while previewing; ignored outside preview mode. */
  readonly previewQuestion?: string;
  readonly canCommand: boolean;
  readonly mainStreaming?: boolean;
  /** After a successful branch, switch the workbench to the new session. */
  readonly onBranched?: (sessionId: string) => void | Promise<void>;
}

export interface BtwSessionApi {
  readonly draftScope?: string;
  readonly running?: boolean;
  readonly canAsk?: boolean;
  readonly canCopy?: boolean;
  readonly conversation?: BtwConversation;
  steer?(): Promise<void>;
  readonly branchAvailable?: boolean;
  readonly activeTopicId?: string;
  /** The live aside remains visible in the transcript while the panel browses another topic. */
  readonly activeAside?: BtwSnapshot;
  readonly historyLoading?: boolean;
  readonly questionImages?: readonly PromptImageInput[];
  readonly historyStatus?: BtwHistoryTurn["status"];
  resolveImagePaste?(text: string): Promise<readonly PromptImageInput[] | undefined>;
  readonly dictation?: { client: StudioClient; sessionId: string; available: boolean };
  readonly historyAvailable?: boolean;
  readonly topics?: readonly BtwTopicSummary[];
  readonly turns?: readonly BtwHistoryTurn[];
  readonly selectedTopicId?: string | null;
  selectTopic?(topicId: string): Promise<void>;
  newTopic?(): void;
  refreshHistory?(): Promise<void>;
  readonly snapshot: BtwSnapshot | null;
  /** Question text of the current round, kept locally: snapshots omit it. */
  readonly question: string;
  /** Compose field lives here so docking/undocking does not drop a half-typed ask. */
  readonly draft: string;
  setDraft(text: string): void;
  readonly composerDraft?: ComposerSnapshot;
  setComposerDraft?(snapshot: ComposerSnapshot): void;
  /** Wall clock of the first `running` sighting for this round; null when idle. */
  readonly startedAt: number | null;
  readonly canAbort: boolean;
  readonly canBranch: boolean;
  /** Why branching is unavailable, for the disabled button's tooltip. */
  readonly branchBlockedReason: string | undefined;
  readonly pending: boolean;
  readonly error: string | undefined;
  readonly notice: string | undefined;
  ask(question: string, newTopic?: boolean, images?: import("@omp-studio/client-contract").PromptImageInput[], command?: { name: string; arguments: string }, onTopic?: (topicId: string) => void): Promise<boolean>;
  askAside?(text: string, images: PromptImageInput[], onTopic: (topicId: string) => void): Promise<boolean>;
  abort(): Promise<void>;
  branch(): Promise<void>;
  inject?(id?: string): Promise<void>;
  copy(): Promise<void>;
  dismissNotice(): void;
}

export function btwInputServices(
  client: (StudioClient & { getState?: () => ClientState }) | null | undefined,
  sessionId: string | undefined,
  preview: boolean,
): Pick<BtwSessionApi, "dictation" | "resolveImagePaste"> {
  if (!client || !sessionId) return {};
  const manifest = client.getState?.()?.connection?.capabilityManifest;
  const supports = (id: CommandName) => manifest?.capabilities.some(row => row.id === id && row.grade !== "unavailable");
  return {
    ...(!preview && supports("btw.images.resolve") && {
      resolveImagePaste: async (text: string) => (await invokeUpgrade(client, "btw.images.resolve", { text })).images,
    }),
    // Voice input uses the connected session in both modes, including older clients without getState.
    ...((!manifest || supports("dictation.inspect")) && { dictation: { client, sessionId, available: true } }),
  };
}

/**
 * Data and actions for the BTW side channel.
 *
 * `branchToken` only ever travels on the `btw.ask` receipt, so it has to be
 * cached here; a client that merely observed `btw.changed` cannot branch. The
 * cache is keyed by `ephemeralId` because the Runtime service holds a single
 * slot — a new ask silently replaces the previous answer, and a token minted
 * for the old round must not be reused against the new one.
 */
export function useBtwSession(input: BtwSessionInput): BtwSessionApi {
  const { t, resolvedLanguage } = useI18n();
  const zh = resolvedLanguage === "zh";
  const zhRef = useRef(zh);
  zhRef.current = zh;
  const prevZhRef = useRef(zh);
  const { marks } = usePreviewMode();
  const [question, setQuestion] = useState("");
  const [composerDraft, setComposerDraft] = useState<ComposerSnapshot>(emptySnapshot);
  const draft = composerDraft.text;
  const setDraft = useCallback((text: string) => setComposerDraft(snapshotFromText(text)), []);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | undefined>(undefined);
  const [notice, setNotice] = useState<string | undefined>(undefined);
  const [startedAt, setStartedAt] = useState<number | null>(null);
  const [branchToken, setBranchToken] = useState<string | null>(null);
  const [tokenEphemeralId, setTokenEphemeralId] = useState<string | null>(null);
  const [branchedId, setBranchedId] = useState<string | null>(null);
  const [injectionStates, setInjectionStates] = useState<Record<string, "ready" | "sending" | "sent">>({});
  const injectionAvailable = useUpgradeAvailable(input.client, input.preview, "btw.inject");
  const steerAvailable = useUpgradeAvailable(input.client, input.preview, "btw.history.steer");
  const [historyConversation, setHistoryConversation] = useState<{ topicId: string; turn: number; value: BtwConversation }>();
  const [transfers, setTransfers] = useState<Record<string, "sending" | "sent">>({});

  const clientRef = useRef(input.client);
  clientRef.current = input.client;
  const snapshotRef = useRef(input.snapshot);
  snapshotRef.current = input.snapshot;
  const tRef = useRef(t);
  tRef.current = t;
  const pendingRef = useRef(false);
  const steeringRef = useRef(new Set<string>());
  const injectingRef = useRef(new Set<string>());

  const historyAvailable = useUpgradeAvailable(input.client, input.preview, "btw.history.list");
  const [topics, setTopics] = useState<readonly BtwTopicSummary[]>([]);
  const [turns, setTurns] = useState<readonly BtwHistoryTurn[]>([]);
  const [selectedTopicId, setSelectedTopicId] = useState<string | null>(null);
  const [historySnapshot, setHistorySnapshot] = useState<BtwSnapshot | null>(null);
  const [historyLoading, setHistoryLoading] = useState(false);
  const [questionImages, setQuestionImages] = useState<readonly PromptImageInput[]>([]);
  const [demoSnapshot, setDemoSnapshot] = useState<BtwSnapshot>();
  const demoHistory = useRef(createBtwPreviewHistory(zh));
  const demoSequence = useRef(0);
  const [newTopicDraft, setNewTopicDraft] = useState(false);
  const selectionGeneration = useRef(0);
  // Browsing another topic only invalidates the view. A command receipt still belongs to this session.
  const sessionGeneration = useRef(0);
  const seenRoundRef = useRef<string | null>(null);
  const expectedRoundRef = useRef<string | null>(null);
  const refreshHistory = useCallback(async (activate = true) => {
    if (input.preview) { setTopics(rows => rows.length ? rows : getPreviewBtwTopics(zhRef.current)); return; }
    if (!input.client || !historyAvailable) return;
    if (!activate && (!input.canCommand || !input.sessionId || input.targetActive === false)) return;
    const generation = selectionGeneration.current;
    try {
      if (activate) await input.prepareTarget?.();
      if (generation !== selectionGeneration.current) return;
      const result = await invokeUpgrade(input.client, "btw.history.list", {});
      if (generation === selectionGeneration.current && (!input.sessionId || result.sessionId === input.sessionId)) setTopics(result.topics);
    } catch (cause) { if (generation === selectionGeneration.current) setError(hostErrorMessage(cause, tRef.current("runtimeUpgrade.btwHistoryUnavailable"))); }
  }, [input.client, input.preview, input.sessionId, input.targetActive, input.canCommand, input.prepareTarget, historyAvailable]);
  const selectTopic = useCallback(async (topicId: string) => {
    const generation = ++selectionGeneration.current;
    setHistoryConversation(undefined);
    setSelectedTopicId(topicId); setNewTopicDraft(false); setDraft(""); setTurns([]); setHistorySnapshot(null); setHistoryLoading(true); setQuestionImages([]); setError(undefined);
    try {
      if (!input.preview) await input.prepareTarget?.();
      if (generation !== selectionGeneration.current) return;
      const result = input.preview ? { turns: demoHistory.current.get(topicId) ?? [] } : input.client ? await invokeUpgrade(input.client, "btw.history.read", { topicId }) : null;
      if (generation !== selectionGeneration.current || !result) return;
      if ("sessionId" in result && input.sessionId && input.sessionId !== result.sessionId) return;
      if ("conversation" in result && result.conversation) {
        setHistoryConversation({ topicId, turn: result.turns.length - 1, value: result.conversation });
      }
      setTurns(result.turns);
      const last = result.turns[result.turns.length - 1];
      if (last) {
        setQuestion(last.question);
        setQuestionImages(last.images ?? []);
        setHistorySnapshot({ ephemeralId: "history:" + topicId, topicId, question: last.question, text: last.answer, ...(last.injection ? { injection: last.injection } : {}), turnIndex: result.turns.length - 1,
          status: last.status === "complete" ? "completed" : last.status === "running" ? "running" : last.status === "error" ? "failed" : "aborted", ...(last.error ? { error: { code: "INTERNAL_ERROR", message: last.error } } : {}) });
      }
    } catch (cause) { if (generation === selectionGeneration.current) setError(hostErrorMessage(cause, tRef.current("runtimeUpgrade.btwHistoryUnavailable"))); }
    finally { if (generation === selectionGeneration.current) setHistoryLoading(false); }
  }, [input.client, input.preview, input.prepareTarget, input.sessionId]);
  const newTopic = useCallback(() => {
    selectionGeneration.current++;
    expectedRoundRef.current = null;
    seenRoundRef.current = null;
    setSelectedTopicId(null); setHistorySnapshot(null); setTurns([]); setNewTopicDraft(true);
    setHistoryConversation(undefined);
    setQuestion(""); setDraft(""); setQuestionImages([]); setHistoryLoading(false);
    setStartedAt(null); setBranchedId(null); setError(undefined); setNotice(undefined);
  }, []);
  useEffect(() => {
    pendingRef.current = false; setPending(false);
    steeringRef.current.clear(); injectingRef.current.clear();
    newTopic(); setTopics([]); setInjectionStates({}); setTransfers({}); setBranchToken(null); setTokenEphemeralId(null);
    setDemoSnapshot(undefined); demoHistory.current = createBtwPreviewHistory(zhRef.current); setNewTopicDraft(false);
    return () => { selectionGeneration.current++; sessionGeneration.current++; };
  }, [input.client, input.sessionId, input.preview]);
  useEffect(() => {
    if (prevZhRef.current === zh) return;
    const oldZh = prevZhRef.current;
    prevZhRef.current = zh;
    if (!input.preview) return;
    const prevTopicsById = new Map(getPreviewBtwTopics(oldZh).map(item => [item.topicId, item]));
    const nextTopicsById = new Map(getPreviewBtwTopics(zh).map(item => [item.topicId, item]));
    const prevHist = createBtwPreviewHistory(oldZh);
    const nextHist = createBtwPreviewHistory(zh);
    const prevDefaultAnswer = getPreviewBtwTurns(oldZh)[1]?.answer;
    const nextDefaultAnswer = getPreviewBtwTurns(zh)[1]?.answer;
    for (const [topicId, rows] of demoHistory.current.entries()) {
      const prevRows = prevHist.get(topicId);
      const nextRows = nextHist.get(topicId);
      demoHistory.current.set(topicId, rows.map((row, index) => {
        const prevTurn = prevRows?.[index];
        const nextTurn = nextRows?.[index];
        if (prevTurn && nextTurn && row.question === prevTurn.question && row.answer === prevTurn.answer) {
          return {
            ...row,
            question: nextTurn.question,
            answer: nextTurn.answer,
            ...(nextTurn.injection ? {
              injection: {
                ...nextTurn.injection,
                state: row.injection?.state ?? nextTurn.injection.state,
              },
            } : {}),
          };
        }
        if (row.answer === prevDefaultAnswer && nextDefaultAnswer) {
          const action = topicId === PREVIEW_ASIDE_TOPIC && row.injection ? previewAsideAction(index, zh) : undefined;
          return { ...row, answer: nextDefaultAnswer, ...(action && row.injection && {
            injection: { ...action, state: row.injection.state },
          }) };
        }
        return row;
      }));
    }
    setTopics(current => current.length === 0
      ? getPreviewBtwTopics(zh)
      : current.map(topic => {
          const prevTopic = prevTopicsById.get(topic.topicId);
          const nextTopic = nextTopicsById.get(topic.topicId);
          return prevTopic && nextTopic && topic.question === prevTopic.question
            ? { ...topic, question: nextTopic.question }
            : topic;
        }));
    if (selectedTopicId) {
      const updatedRows = demoHistory.current.get(selectedTopicId);
      if (updatedRows) {
        setTurns(updatedRows);
        const last = updatedRows.at(-1);
        if (last) {
          setQuestion(prev => prev ? last.question : prev);
          setHistorySnapshot(prev => prev?.ephemeralId === `history:${selectedTopicId}`
            ? {
                ...prev,
                question: last.question,
                text: last.answer,
                ...(last.injection ? { injection: last.injection } : {}),
              }
            : prev);
        }
      }
    }
    setDemoSnapshot(prev => {
      if (!prev?.topicId || prev.turnIndex === undefined) return prev;
      const turn = demoHistory.current.get(prev.topicId)?.[prev.turnIndex];
      return turn ? { ...prev, text: turn.answer, ...(turn.injection && { injection: turn.injection }) } : prev;
    });
  }, [input.preview, zh, selectedTopicId]);
  useEffect(() => { void refreshHistory(false); }, [refreshHistory, input.snapshot?.status]);
  useEffect(() => {
    setDemoSnapshot(undefined);
    if (input.preview && input.snapshot?.topicId) {
      const current = input.snapshot;
      demoHistory.current.set(current.topicId!, [{ question: current.question ?? input.previewQuestion ?? "", answer: current.text, status: current.status === "completed" ? "complete" : current.status === "running" ? "running" : current.status === "failed" ? "error" : "cancelled", createdAt: Date.now(), updatedAt: Date.now(), ...(current.error ? { error: current.error.message } : {}) }]);
    }
  }, [input.snapshot?.ephemeralId]);
  const source = input.preview ? demoSnapshot ?? input.snapshot : input.snapshot;
  const live = input.targetActive !== false && source && (!input.sessionId || !source.sessionId || source.sessionId === input.sessionId) ? source : null;
  const matchingLive = expectedRoundRef.current && live?.ephemeralId !== expectedRoundRef.current ? null : live;
  const rawSnapshot = newTopicDraft ? null : historyAvailable && selectedTopicId && matchingLive?.topicId !== selectedTopicId ? historySnapshot : matchingLive ?? historySnapshot;
  const snapshot = rawSnapshot?.injection && injectionStates[rawSnapshot.injection.id] ? { ...rawSnapshot, injection: { ...rawSnapshot.injection, state: injectionStates[rawSnapshot.injection.id]! } } : rawSnapshot;
  const roundId = snapshot?.ephemeralId ?? null;
  useEffect(() => {
    if (!newTopicDraft && !pending && !selectedTopicId && live?.topicId) setSelectedTopicId(live.topicId);
  }, [live?.topicId, newTopicDraft, pending, selectedTopicId]);
  useEffect(() => {
    if (input.preview || !input.client || !historyAvailable || !selectedTopicId || live?.topicId !== selectedTopicId || live.status === "running") return;
    const generation = selectionGeneration.current;
    let active = true;
    void invokeUpgrade(input.client, "btw.history.read", { topicId: selectedTopicId }).then(result => {
      if (!active || generation !== selectionGeneration.current || (input.sessionId && result.sessionId !== input.sessionId)) return;
      setHistoryConversation(result.conversation ? { topicId: selectedTopicId, turn: result.turns.length - 1, value: result.conversation } : undefined);
      setTurns(result.turns);
      setQuestionImages(result.turns.at(-1)?.images ?? []);
    }).catch(cause => { if (active && generation === selectionGeneration.current) setError(hostErrorMessage(cause, tRef.current("runtimeUpgrade.btwHistoryUnavailable"))); });
    return () => { active = false; };
  }, [input.client, input.preview, input.sessionId, historyAvailable, selectedTopicId, live?.ephemeralId, live?.status]);

  // A new ephemeralId is a new round: drop the previous token, restart the
  // clock, and clear the stale branch/error banners from the old answer.
  // The ask receipt can land before the first `btw.changed`; do not let that
  // lagging snapshot rewind the clock or drop the freshly minted token.
  useEffect(() => {
    if (expectedRoundRef.current === live?.ephemeralId) expectedRoundRef.current = null;
    if (expectedRoundRef.current !== null && roundId !== expectedRoundRef.current) {
      return;
    }
    if (seenRoundRef.current === roundId) return;
    seenRoundRef.current = roundId;
    if (roundId === null) {
      expectedRoundRef.current = null;
      setQuestion("");
      setStartedAt(null);
    } else if (expectedRoundRef.current !== roundId) {
      setStartedAt(snapshot?.status === "running" && !roundId.startsWith("history:") ? Date.now() : null);
    }
    setNotice(undefined);
    setError(undefined);
  }, [roundId, live?.ephemeralId]);

  // The token belongs to the round it was minted for.
  const activeToken = tokenEphemeralId !== null && tokenEphemeralId === roundId ? branchToken : null;

  const running = live?.status === "running" || (expectedRoundRef.current !== null && live?.ephemeralId !== expectedRoundRef.current);
  const canAbort = running && !pending;
  const canBranch = snapshot !== null && snapshot.status === "completed" && activeToken !== null && branchedId === null && !input.mainStreaming;
  const branchBlockedReason = useMemo(() => {
    if (canBranch) return undefined;
    if (input.mainStreaming) return t("btw.branchMainBusy");
    if (snapshot === null) return zh ? "还没有 BTW 答案" : "No BTW answer yet";
    if (branchedId !== null) return zh ? "本轮已分支" : "Already branched in this round";
    if (snapshot.status === "running") return zh ? "等答案写完再分支" : "Wait for the answer to finish before branching";
    if (snapshot.status !== "completed") return zh ? "只有已完成的答案可以分支" : "Only completed answers can be branched";
    if (turns.length > 1) return t("runtimeUpgrade.btwBranchBlockedHistory");
    return zh ? "分支凭据已失效，重新问一次" : "Branch token expired; ask again";
  }, [branchedId, canBranch, snapshot, turns.length, input.mainStreaming, t, zh]);

  const dispatch = useCallback(
    async <TResult>(name: CommandName, payload: unknown): Promise<TResult> => {
      const client = clientRef.current;
      if (client === null) throw new Error(zhRef.current ? "Host 未就绪" : "Host not ready");
      const handle = await client.command(name, payload as never);
      return await waitReceipt<TResult>(client, handle.requestId);
    },
    [],
  );

  const ask = useCallback(
    async (text: string, forceNewTopic = false, images?: import("@omp-studio/client-contract").PromptImageInput[], command?: { name: string; arguments: string }, onTopic?: (topicId: string) => void, working = false): Promise<boolean> => {
      const trimmed = text.trim();
      if (trimmed.length === 0) {
        setError(zhRef.current ? "先写下要问的问题" : "Enter a question first");
        return false;
      }
      if (input.preview) {
        setQuestion(trimmed);
        setError(undefined);
        if (marks) setNotice(zhRef.current ? "演示：未发往 Host" : "Demo: not sent to Host");
        const topicId = working ? PREVIEW_ASIDE_TOPIC : !forceNewTopic && selectedTopicId ? selectedTopicId : `demo-topic-${++demoSequence.current}`;
        const demoAnswer = getPreviewBtwTurns(zhRef.current)[1]!.answer;
        const earlier = demoHistory.current.get(topicId) ?? [];
        const injection = working ? previewAsideAction(earlier.length, zhRef.current) : undefined;
        const rows = [...earlier, { question: trimmed, ...(images?.length ? { images } : {}), answer: demoAnswer,
          ...(injection && { injection }), status: "complete" as const, createdAt: Date.now(), updatedAt: Date.now() }];
        demoHistory.current.set(topicId, rows);
        onTopic?.(topicId); setNewTopicDraft(false); setSelectedTopicId(topicId); setQuestionImages(images ?? []);
        setDemoSnapshot({ ...(working && { working: true }), ...(injection && { injection }), ephemeralId: `demo-round-${++demoSequence.current}`, topicId, question: trimmed, status: "completed", turnIndex: rows.length - 1, text: demoAnswer });
        setTurns(rows);
        setTopics(previous => [{ topicId, question: rows[0]!.question, status: "complete", updatedAt: Date.now(), turnCount: rows.length }, ...previous.filter(row => row.topicId !== topicId)]);
        return true;
      }
      if (!input.canCommand || !input.client) {
        setError(zhRef.current ? "当前会话不支持 BTW" : "BTW is not supported in this session");
        return false;
      }
      if (pendingRef.current) return false;
      setQuestion(trimmed);
      const generation = selectionGeneration.current;
      const owner = sessionGeneration.current;
      pendingRef.current = true;
      setPending(true);
      setError(undefined);
      setNotice(undefined);
      try {
        await input.prepareTarget?.();
        if (generation !== selectionGeneration.current) return false;
        if (input.targetActive !== false && snapshotRef.current?.status === "running" && !(working && snapshotRef.current.working)) throw new Error(tRef.current("runtimeUpgrade.btwWait"));
        setNewTopicDraft(false);
        const client = input.client;
        const currentSession = () => generation === selectionGeneration.current ? input.sessionId : undefined;
        if (!forceNewTopic && selectedTopicId && historyAvailable) {
          const previous = snapshot;
          if (!previous || previous.status === "running") throw new Error(tRef.current("runtimeUpgrade.btwWait"));
          const outcome = await sendBtwQuestion(client, trimmed, images, currentSession, zhRef.current,
            message => invokeUpgrade(client, "btw.followUp", { topicId: selectedTopicId, ...message }));
          if (generation !== selectionGeneration.current) return owner === sessionGeneration.current;
          const previousIndex = previous.turnIndex ?? Math.max(0, turns.length - (turns.at(-1)?.answer === previous.text ? 1 : 0));
          const previousTurns = [...turns.slice(0, previousIndex), { question: previous.question ?? question, images: questionImages, answer: previous.text, status: (previous.ephemeralId.startsWith("history:") ? turns[previousIndex]?.status : undefined) ?? (previous.status === "completed" ? "complete" as const : previous.status === "failed" ? "error" as const : "cancelled" as const), createdAt: turns[previousIndex]?.createdAt ?? startedAt ?? Date.now(), updatedAt: turns[previousIndex]?.updatedAt ?? Date.now(), ...(previous.error ? { error: previous.error.message } : {}) }];
          setTurns(previousTurns); setQuestionImages(images ?? []);
          setBranchToken(null); expectedRoundRef.current = outcome.ephemeralId; setStartedAt(Date.now());
          setHistorySnapshot({ ephemeralId: outcome.ephemeralId, topicId: selectedTopicId, question: trimmed, status: "running", text: "", turnIndex: previousTurns.length });
          return true;
        }
        const outcome = await sendBtwQuestion(client, working ? text : trimmed, images, currentSession, zhRef.current,
          message => dispatch<BtwAskOutcome>("btw.ask", { ...message, ...(working && { working: true }), ...(command && { command }) }));
        if (owner !== sessionGeneration.current) return false;
        const topicId = outcome.topicId ?? outcome.ephemeralId;
        onTopic?.(topicId);
        if (generation !== selectionGeneration.current) return true;
        setSelectedTopicId(historyAvailable ? topicId : null);
        if (outcome.queued) return true;
        if (selectedTopicId !== topicId) setTurns([]);
        setQuestionImages(images ?? []);
        setHistorySnapshot({ ephemeralId: outcome.ephemeralId, topicId, question: trimmed, status: "running", text: "", turnIndex: 0,
          ...(working && { working: true }) });
        setBranchToken(outcome.branchToken || null);
        setTokenEphemeralId(outcome.ephemeralId);
        // The receipt can land before the first btw.changed; start the clock
        // here so the status line does not sit at 0s waiting for the event.
        expectedRoundRef.current = outcome.ephemeralId;
        seenRoundRef.current = outcome.ephemeralId;
        setStartedAt(Date.now());
        setBranchedId(null);
        return true;
      } catch (cause) {
        if (generation === selectionGeneration.current) setError(hostErrorMessage(cause, zhRef.current ? "BTW 提问失败" : "Failed to ask BTW"));
        return false;
      } finally {
        if (owner === sessionGeneration.current) { pendingRef.current = false; setPending(false); }
      }
    },
    [dispatch, input.canCommand, input.preview, input.client, input.prepareTarget, input.sessionId, input.targetActive, selectedTopicId, historyAvailable, snapshot, turns, question, questionImages, startedAt, marks],
  );

  const abort = useCallback(async () => {
    if (input.preview) {
      if (live) {
        setDemoSnapshot({ ...live, status: "aborted" });
        if (live.topicId) {
          const rows = [...(demoHistory.current.get(live.topicId) ?? []).slice(0, live.turnIndex ?? 0), { question: live.question ?? question, images: questionImages, answer: live.text, status: "cancelled" as const, createdAt: Date.now(), updatedAt: Date.now() }];
          demoHistory.current.set(live.topicId, rows);
          if (selectedTopicId === live.topicId) setTurns(rows);
          setTopics(topics => topics.map(topic => topic.topicId === live.topicId ? { ...topic, status: "cancelled", updatedAt: Date.now() } : topic));
        }
      }
      if (marks) setNotice(zhRef.current ? "演示：未发往 Host" : "Demo: not sent to Host");
      return;
    }
    if (pendingRef.current) return;
    const id = expectedRoundRef.current ?? live?.ephemeralId;
    if (id === undefined) return;
    const generation = selectionGeneration.current;
    const owner = sessionGeneration.current;
    pendingRef.current = true; setPending(true);
    try {
      await dispatch("btw.abort", { ephemeralId: id });
      if (generation !== selectionGeneration.current) return;
      setError(undefined);
    } catch (cause) {
      if (generation === selectionGeneration.current) setError(hostErrorMessage(cause, zhRef.current ? "中止失败" : "Failed to abort"));
    } finally { if (owner === sessionGeneration.current) { pendingRef.current = false; setPending(false); } }
  }, [dispatch, input.preview, live, question, questionImages, selectedTopicId, marks]);

  const branch = useCallback(async () => {
    if (input.preview) {
      if (marks) setNotice(zhRef.current ? "演示：未发往 Host" : "Demo: not sent to Host");
      return;
    }
    if (activeToken === null || pendingRef.current) return;
    const generation = selectionGeneration.current;
    const onBranched = input.onBranched;
    const owner = sessionGeneration.current;
    pendingRef.current = true;
    setPending(true);
    try {
      const outcome = await dispatch<BtwBranchOutcome>("btw.branch", { branchToken: activeToken });
      if (generation !== selectionGeneration.current) return;
      if (!outcome.branched) {
        setError(outcome.reason ?? (zhRef.current ? "Runtime 拒绝了分支" : "Runtime rejected the branch"));
        return;
      }
      // One token, one branch. Keep it from being spent twice.
      setBranchedId(roundId);
      setError(undefined);
      setNotice(zhRef.current ? "已分支为新会话" : "Branched into a new session");
      if (outcome.newSessionId !== undefined) {
        try {
          await onBranched?.(outcome.newSessionId);
        } catch {
          // Selection is best-effort; the Runtime already created the session.
        }
      }
    } catch (cause) {
      if (generation === selectionGeneration.current) setError(hostErrorMessage(cause, zhRef.current ? "分支失败" : "Failed to branch"));
    } finally {
      if (owner === sessionGeneration.current) { pendingRef.current = false; setPending(false); }
    }
  }, [activeToken, dispatch, input.preview, input.onBranched, roundId, marks]);

  const copy = useCallback(async () => {
    const generation = selectionGeneration.current;
    const text = snapshot?.text.trim() ? snapshot.copy ?? snapshot.text : [...turns].reverse().find(turn => turn.answer.trim())?.answer ?? "";
    if (text.length === 0) return;
    try {
      await navigator.clipboard.writeText(text);
      if (generation !== selectionGeneration.current) return;
      setNotice(zhRef.current ? "已复制答案" : "Answer copied");
    } catch {
      if (generation === selectionGeneration.current) setError(zhRef.current ? "剪贴板不可用" : "Clipboard unavailable");
    }
  }, [snapshot?.copy, snapshot?.text, turns]);

  const inject = async (id = snapshot?.injection?.id) => {
    if (!id || !injectionAvailable || injectingRef.current.has(id) || injectionStates[id] === "sending" || injectionStates[id] === "sent") return;
    injectingRef.current.add(id);
    const generation = selectionGeneration.current;
    const owner = sessionGeneration.current;
    setError(undefined);
    setInjectionStates(current => ({ ...current, [id]: "sending" }));
    let sent = false;
    try {
      if (!input.preview) {
        await input.prepareTarget?.();
        if (generation !== selectionGeneration.current) return;
        if (!input.client || !input.sessionId) throw new Error(tRef.current("btw.unavailable"));
        const handle = await input.client.command("btw.inject", { sessionId: input.sessionId, injectId: id });
        await waitReceipt(input.client, handle.requestId);
      }
      sent = true;
    } catch (cause) {
      if (generation === selectionGeneration.current) setError(hostErrorMessage(cause, zhRef.current ? "注入失败，请重试" : "Injection failed; retry"));
    } finally {
      if (owner === sessionGeneration.current) {
        injectingRef.current.delete(id);
        setInjectionStates(current => ({ ...current, [id]: sent ? "sent" : "ready" }));
        if (sent) setTurns(current => current.map(turn => turn.injection?.id === id ? { ...turn, injection: { ...turn.injection, state: "sent" } } : turn));
      }
    }
  };

  const conversation = useMemo(() => {
    if (!snapshot?.topicId || snapshot.status === "running" || historyLoading) return;
    if (input.preview) {
      const rows = turns.length && snapshot.turnIndex === turns.length - 1 ? turns
        : [{ question: snapshot.title ?? snapshot.question ?? question, answer: snapshot.text }];
      return previewBtwConversation(snapshot.topicId, rows, snapshot.topicId !== PREVIEW_ASIDE_TOPIC);
    }
    if (historyConversation?.topicId === snapshot.topicId && historyConversation.turn === (snapshot.turnIndex ?? 0)) {
      return historyConversation.value;
    }
  }, [historyConversation, historyLoading, input.preview, snapshot, turns, question]);
  const transfer = conversation && (transfers[conversation.revision] ?? conversation.transfer);
  const steer = async () => {
    if (!conversation || !snapshot?.topicId || transfer !== "ready" || pending || running) return;
    const { revision } = conversation;
    if (steeringRef.current.has(revision)) return;
    steeringRef.current.add(revision);
    const owner = sessionGeneration.current;
    const generation = selectionGeneration.current;
    setError(undefined);
    setTransfers(previous => ({ ...previous, [revision]: "sending" }));
    try {
      if (!input.preview) {
        await input.prepareTarget?.();
        if (generation !== selectionGeneration.current || !input.client || !input.sessionId) return;
        await invokeUpgrade(input.client, "btw.history.steer", { sessionId: input.sessionId, topicId: snapshot.topicId, revision });
      }
      if (owner === sessionGeneration.current) setTransfers(previous => ({ ...previous, [revision]: "sent" }));
    } catch (cause) {
      if (generation === selectionGeneration.current) {
        setError(hostErrorMessage(cause, zhRef.current ? "转交失败，请重试" : "Could not send the conversation. Try again."));
      }
    } finally {
      if (owner === sessionGeneration.current) {
        steeringRef.current.delete(revision);
        setTransfers(previous => {
          if (previous[revision] !== "sending") return previous;
          const { [revision]: _pending, ...rest } = previous;
          return rest;
        });
      }
    }
  };

  const dismissNotice = useCallback(() => setNotice(undefined), []);

  return {
    ...(input.canCommand && input.targetActive !== false && btwInputServices(input.client, input.sessionId, input.preview)),
    draftScope: "btw:" + (input.sessionId ?? "new"),
    ...(snapshot?.ephemeralId.startsWith("history:") && turns.at(-1) ? { historyStatus: turns.at(-1)!.status } : {}),
    running, canAsk: (input.preview || input.canCommand) && !pending && !running && !historyLoading,
    canCopy: !!(snapshot?.text.trim() || turns.some(turn => turn.answer.trim())),
    ...(live?.topicId ? { activeTopicId: live.topicId } : {}), ...(live?.working && { activeAside: live }), historyLoading, questionImages,
    historyAvailable, topics, turns, selectedTopicId, selectTopic, newTopic, refreshHistory,
    snapshot,
    question: snapshot?.question ?? (question !== "" ? question : (input.preview ? (input.previewQuestion ?? "") : "")),
    draft,
    setDraft,
    composerDraft,
    setComposerDraft,
    startedAt,
    canAbort,
    canBranch,
    branchBlockedReason,
    pending,
    error,
    notice,
    ask,
    askAside: (text, images, onTopic) => ask(text, true, images, undefined, onTopic, true),
    abort,
    branch,
    ...(injectionAvailable ? { inject } : {}),
    ...(conversation && { conversation: { ...conversation, ...(transfer && { transfer }) } }),
    ...(steerAvailable && (input.preview || (input.canCommand && input.sessionId)) ? { steer } : {}),
    copy,
    dismissNotice,
  };
}
