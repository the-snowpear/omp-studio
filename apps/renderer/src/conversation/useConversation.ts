import { useEffect, useLayoutEffect, useMemo, useRef, useSyncExternalStore } from "react";
import type { ConversationClient, ConversationIdentity } from "./conversationHost";
import { createConversationEngine, defaultConversationEngineInput, type ConversationEngine, type ConversationSnapshot } from "./conversationEngine";
import type { PendingUser } from "./conversationViewModel";
import { sessionSwitchPerformance } from "../sessionSwitchPerformance";
import { conversationBodyReady } from "../conversationWorkspace/projectReads";
import { useI18n } from "../i18n";

export type UseConversationInput = { readonly preview: boolean; readonly client: ConversationClient | null; readonly identity: ConversationIdentity | null; readonly canRead: boolean; readonly runtimeConnected: boolean; readonly syncRevision?: number; readonly deferHydrate?: boolean; readonly previewThreadId?: string; readonly enabled?: boolean };
export type UseConversationResult = ConversationSnapshot & { readonly engine: ConversationEngine; loadOlder: () => void; reload: () => Promise<void>; restoreFromUser: (itemId: string) => boolean; trackPending: (pending: PendingUser) => void; failPending: (requestId: string, error: string) => void; dropPending: (requestId: string) => void; settleOpenTurns: () => boolean };

export function retainConversationWhileRemounting(current: ConversationSnapshot, previous: ConversationSnapshot | undefined, sessionId: ConversationIdentity["sessionId"] | undefined): ConversationSnapshot {
  const remounting = current.state.hydrateStatus === "idle" || current.state.hydrateStatus === "loading";
  if (!remounting || current.rows.length > 0 || sessionId === undefined || previous === undefined || previous.rows.length === 0 || previous.state.identity?.sessionId !== sessionId) return current;
  return previous;
}

export function useConversation(input: UseConversationInput): UseConversationResult {
  const { resolvedLanguage } = useI18n();
  const previewLocale = input.preview ? resolvedLanguage : "";
  const liveConnected = Boolean(input.runtimeConnected && input.identity?.runtimeEpoch !== undefined);
  const engine = useMemo(() => createConversationEngine(defaultConversationEngineInput({ ...input, ...(input.enabled === false ? { preview: false, client: null, identity: null, canRead: false } : {}), runtimeConnected: liveConnected, zh: input.preview ? resolvedLanguage === "zh" : undefined })), [input.enabled, input.preview, input.client, input.identity?.sessionId, input.identity?.runtimeEpoch, input.identity?.transcriptRevision, input.canRead, liveConnected, input.deferHydrate, input.previewThreadId, previewLocale]);
  useEffect(() => { if (input.enabled !== false) engine.start(); return () => engine.dispose(); }, [engine, input.enabled]);
  useEffect(() => {
    if (input.preview || input.enabled === false) return;
    const restored = (event: Event) => {
      if ((event as CustomEvent<{ sessionId: string }>).detail.sessionId === input.identity?.sessionId) void engine.reload();
    };
    window.addEventListener("omp-time-travel-restored", restored);
    return () => window.removeEventListener("omp-time-travel-restored", restored);
  }, [engine, input.preview, input.identity?.sessionId, input.enabled]);
  const lastSync = useRef({ engine, revision: input.syncRevision });
  useEffect(() => {
    const previous = lastSync.current;
    lastSync.current = { engine, revision: input.syncRevision };
    if (previous.engine === engine && previous.revision !== input.syncRevision && !input.preview && input.enabled !== false) void engine.reload();
  }, [engine, input.syncRevision, input.preview, input.enabled]);
  // The workbench consumes only low-frequency metadata. Token/tool deltas are
  // subscribed inside ConversationPane so they cannot wake the whole canvas.
  const current = useSyncExternalStore(engine.subscribeMetadata, engine.getMetadataSnapshot, engine.getMetadataSnapshot);
  const firstBody = useRef(false);
  useLayoutEffect(() => {
    if (firstBody.current || input.preview || !(current.rows.length > 0 || current.state.hydrateStatus === "ready")) return;
    firstBody.current = true;
    sessionSwitchPerformance.mark("conversation.bodyCommit", { rows: current.rows.length });
    if (sessionSwitchPerformance.enabled()) performance.mark("conversation-body-commit");
  }, [input.preview, current.rows.length, current.state.hydrateStatus]);
  useEffect(() => {
    if (!input.preview && input.client && (current.rows.length > 0 || ["ready", "error", "unavailable"].includes(current.state.hydrateStatus))) conversationBodyReady(input.client);
  }, [input.client, input.preview, current.rows.length, current.state.hydrateStatus]);
  useEffect(() => { sessionSwitchPerformance.mark(`conversation.${current.state.hydrateStatus}`, { rows: current.rows.length }); }, [engine, current.state.hydrateStatus]);
  /* The hold exists only for a same-session engine remount (transcript
     revision / epoch / client swap). It is dropped as soon as the remount has
     settled, when the target is a different session, and on unmount — a
     component that is gone must not be the last owner of a transcript window. */
  const previous = useRef<ConversationSnapshot | undefined>(undefined);
  const retained = input.enabled === false ? current : retainConversationWhileRemounting(current, previous.current, input.identity?.sessionId);
  if (input.enabled === false) previous.current = undefined;
  if (retained.rows.length > 0) previous.current = retained;
  else if (current.state.hydrateStatus === "ready" || current.state.hydrateStatus === "error" || current.state.hydrateStatus === "unavailable") previous.current = undefined;
  if (previous.current !== undefined && previous.current.state.identity?.sessionId !== input.identity?.sessionId) previous.current = undefined;
  useEffect(() => () => { previous.current = undefined; }, []);
  const callbacks = useRef({
    loadOlder: () => engine.loadOlder(), reload: () => engine.reload(), restoreFromUser: (itemId: string) => engine.restoreFromUser(itemId),
    trackPending: (pending: PendingUser) => engine.trackPending(pending), failPending: (requestId: string, error: string) => engine.failPending(requestId, error), dropPending: (requestId: string) => engine.dropPending(requestId),
    settleOpenTurns: () => engine.settleOpenTurns(),
  });
  callbacks.current = { loadOlder: () => engine.loadOlder(), reload: () => engine.reload(), restoreFromUser: (itemId) => engine.restoreFromUser(itemId), trackPending: (pending) => engine.trackPending(pending), failPending: (requestId, error) => engine.failPending(requestId, error), dropPending: (requestId) => engine.dropPending(requestId), settleOpenTurns: () => engine.settleOpenTurns() };
  const stable = useRef({
    loadOlder: () => callbacks.current.loadOlder(), reload: () => callbacks.current.reload(), restoreFromUser: (itemId: string) => callbacks.current.restoreFromUser(itemId),
    trackPending: (pending: PendingUser) => callbacks.current.trackPending(pending), failPending: (requestId: string, error: string) => callbacks.current.failPending(requestId, error), dropPending: (requestId: string) => callbacks.current.dropPending(requestId),
    settleOpenTurns: () => callbacks.current.settleOpenTurns(),
  }).current;
  return { ...retained, engine, ...stable };
}
