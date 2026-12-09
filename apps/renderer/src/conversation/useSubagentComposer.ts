import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { StudioClient } from "@omp-studio/client-contract";
import type { AgentCommandInvokeResult, Generation } from "@omp-studio/studio-protocol";
import {
  canFlushQueuedMessage,
  composerFollowUpEnabled,
  composerPromptEnabled,
  composerQueueEnabled,
} from "../composer/dispatch";
import {
  beginQueueEdit,
  cancelQueueEdit,
  commitQueueEdit,
  snapshotOfQueued,
  switchQueueEdit,
  type QueueEditState,
} from "../composer/queueEdit";
import { composerDocToRichText } from "../composer/richTextAdapter";
import type { RichTextPart } from "@omp-studio/studio-protocol";
import { snapshotIsEmpty } from "../composer/serialize";
import { emptySnapshot, type ComposerSnapshot, type PromptImage } from "../composer/types";
import type { ChipComposerHandle } from "../composer/ChipComposer";
import type { QueuedMessage } from "../MessageQueueBar";
import { hostErrorMessage, waitReceipt } from "../hostError";
import { useI18n } from "../i18n";
import { subagentComposerText, subagentSlashCatalog, subagentSlashCommands, type SubagentComposerAgent } from "./subagentComposerGate";
import { lookupSlashCommand, type StudioSlashCommand } from "../composer/commands";
import { snapshotFromText } from "../composer/serialize";
import { createSubagentViewState, useSubagentViewField, type SubagentViewState } from "./subagentViewState";

export type SubagentComposerClient = Pick<StudioClient, "command" | "subscribe">;

function queueEntryOf(payload: ComposerSnapshot, id: number, sessionId: string): QueuedMessage {
  return {
    id,
    text: payload.text,
    doc: payload.doc,
    richText: payload.richText ?? composerDocToRichText(payload.doc),
    sessionId,
    ...(payload.images.length > 0 ? { images: payload.images } : {}),
  };
}

export function useSubagentComposer(input: {
  readonly enabled: boolean;
  readonly preview?: boolean;
  readonly supportsRichText?: boolean;
  readonly running: boolean;
  readonly pendingInteraction?: boolean;
  readonly client: SubagentComposerClient | null;
  readonly agent: SubagentComposerAgent | undefined;
  readonly sessionId: string | undefined;
  readonly viewState?: SubagentViewState;
}) {
  const { t, resolvedLanguage } = useI18n();
  const composerRef = useRef<ChipComposerHandle | null>(null);
  const [localState] = useState(createSubagentViewState);
  const viewState = input.viewState ?? localState;
  const [draft, setDraftRaw] = useSubagentViewField(viewState, "draft");
  const [queued, setQueued] = useSubagentViewField(viewState, "queued");
  const [queueEdit, setQueueEdit] = useSubagentViewField(viewState, "queueEdit");
  const [sending, setSending] = useState(false);
  const sendingRef = useRef(false);
  const editRevisionRef = useRef(0);
  const setDraft = useCallback<typeof setDraftRaw>((action) => {
    editRevisionRef.current += 1;
    setDraftRaw(action);
  }, [setDraftRaw]);
  const [error, setError] = useSubagentViewField(viewState, "error");
  const flushBusyRef = useRef(false);
  const [flushTick, setFlushTick] = useState(0);

  const queueKey = input.sessionId;
  const preview = input.preview === true;
  const pendingInteraction = input.pendingInteraction === true;
  const channelReady = input.enabled && input.agent !== undefined && !sending && (preview || input.client !== null);
  const textReady = !snapshotIsEmpty(draft);
  const commandDraft = subagentComposerText(draft).kind === "command";
  const promptEnabled = commandDraft ? channelReady && textReady : composerPromptEnabled({
    textReady,
    running: input.running,
    pendingInteraction,
    promptChannelReady: channelReady,
  });
  const queueEnabled = !commandDraft && composerQueueEnabled({
    textReady,
    running: input.running,
    promptChannelReady: channelReady,
  });
  const followUpEnabled = composerFollowUpEnabled({
    textReady,
    running: input.running,
    pendingInteraction,
    followUpChannelReady: channelReady,
  });
  const steerEnabled = channelReady;

  const takeSnapshot = () => composerRef.current?.getSnapshot() ?? draft;

  const deliver = useCallback(async (
    mode: "prompt" | "steer" | "followUp",
    text: string,
    images?: readonly PromptImage[],
    richText?: readonly RichTextPart[],
  ): Promise<boolean> => {
    if (!input.enabled || sendingRef.current) return false;
    if (input.preview === true) return true;
    const client = input.client;
    const agent = input.agent;
    if (client === null || agent === undefined || agent.generation === undefined) return false;
    sendingRef.current = true;
    setSending(true);
    setError(undefined);
    try {
      const handle = await client.command("agent.send", {
        agentId: agent.agentId,
        expectedGeneration: agent.generation as Generation,
        text,
        mode,
        ...(input.supportsRichText && richText?.some(part => typeof part !== "string") ? { richText } : {}),
        ...(images !== undefined && images.length > 0 ? { images: [...images] } : {}),
      });
      await waitReceipt(client as StudioClient, handle.requestId);
      return true;
    } catch (cause) {
      setError({ kind: "sendFailed", detail: hostErrorMessage(cause, "") });
      return false;
    } finally {
      sendingRef.current = false;
      setSending(false);
    }
  }, [input.agent, input.client, input.preview, input.enabled, input.supportsRichText, setError]);

  const invokeCommand = useCallback(async (name: string, args: string): Promise<boolean> => {
    if (!input.enabled || sendingRef.current) return false;
    const command = lookupSlashCommand(name, subagentSlashCatalog(resolvedLanguage === "zh", input.agent), resolvedLanguage === "zh")?.name ?? name;
    const commands = subagentSlashCommands(input.agent);
    if (!commands.includes(command)) {
      setError({ kind: "slashUnavailable", commands });
      return false;
    }
    if (input.preview) { setError(undefined); return true; }
    const { client, agent } = input;
    if (!client || agent?.generation === undefined) return false;
    sendingRef.current = true;
    setSending(true);
    setError(undefined);
    try {
      const handle = await client.command("agent.command.invoke", {
        agentId: agent.agentId, expectedGeneration: agent.generation as Generation, command,
        ...(args ? { args } : {}),
      });
      const { result } = await waitReceipt<{ result: AgentCommandInvokeResult }>(client, handle.requestId);
      if (!result.ok) {
        setError({ kind: "sendFailed", detail: result.message ?? result.output ?? "" });
        return false;
      }
      return true;
    } catch (cause) {
      setError({ kind: "sendFailed", detail: hostErrorMessage(cause, "") });
      return false;
    } finally {
      sendingRef.current = false;
      setSending(false);
    }
  }, [input.agent, input.client, input.enabled, input.preview, resolvedLanguage, setError]);

  const sendSnapshot = useCallback(async (payload: ComposerSnapshot, mode: "prompt" | "steer" | "followUp"): Promise<boolean> => {
    const parsed = subagentComposerText(payload);
    if (parsed.kind === "empty") return false;
    if (parsed.kind === "command") return invokeCommand(parsed.command, parsed.args);
    return deliver(mode, parsed.text, parsed.images, payload.richText ?? composerDocToRichText(payload.doc));
  }, [deliver, invokeCommand]);

  const clearDraft = () => {
    composerRef.current?.clear();
    setDraft(emptySnapshot());
  };

  const commitEditing = () => {
    const editing = viewState.queueEdit;
    if (!editing) return false;
    applyQueueEdit(commitQueueEdit({ queue: viewState.queued, editing, composer: takeSnapshot() }));
    return true;
  };

  const submitNow = (mode: "prompt" | "followUp") => {
    if (commitEditing() || sendingRef.current || !(mode === "prompt" ? promptEnabled : followUpEnabled)) return;
    const payload = takeSnapshot();
    if (snapshotIsEmpty(payload)) return;
    const revision = editRevisionRef.current;
    void sendSnapshot(payload, mode).then(ok => {
      if (ok && editRevisionRef.current === revision && takeSnapshot().text === payload.text) clearDraft();
    });
  };

  const enqueueNow = () => {
    if (commitEditing()) return;
    const payload = takeSnapshot();
    const parsed = subagentComposerText(payload);
    if (snapshotIsEmpty(payload) || parsed.kind === "empty") return;
    if (parsed.kind === "command") {
      const revision = editRevisionRef.current;
      void sendSnapshot(payload, "prompt").then(ok => {
        if (ok && editRevisionRef.current === revision) clearDraft();
      });
      return;
    }
    if (!channelReady || !input.running || queueKey === undefined) return;
    viewState.nextQueueId += 1;
    setQueued((queue) => [...queue, { ...queueEntryOf(payload, viewState.nextQueueId, queueKey),
      ...(input.agent?.generation === undefined ? {} : { agentGeneration: input.agent.generation }) }]);
    clearDraft();
    setError(undefined);
  };

  const draftActionRef = useRef({
    submitNow, enqueueNow, viewState, sessionId: input.sessionId, generation: input.agent?.generation, client: input.client, preview,
  });
  draftActionRef.current = {
    submitNow, enqueueNow, viewState, sessionId: input.sessionId, generation: input.agent?.generation, client: input.client, preview,
  };

  const whenDraftReady = (apply: (latest: typeof draftActionRef.current) => void): void => {
    const pending = composerRef.current?.waitForAttachments?.();
    if (!pending) { apply(draftActionRef.current); return; }
    const editing = viewState.queueEdit;
    const before = draftActionRef.current;
    void pending.then(ready => {
      if (!ready) return;
      const latest = draftActionRef.current;
      if (composerRef.current === null || viewState.queueEdit !== editing || latest.viewState !== before.viewState ||
        latest.sessionId !== before.sessionId || latest.generation !== before.generation ||
        latest.client !== before.client || latest.preview !== before.preview) return;
      apply(latest);
    });
  };

  const submitPrompt = () => whenDraftReady(latest => latest.submitNow("prompt"));
  const submitFollowUp = () => whenDraftReady(latest => latest.submitNow("followUp"));
  const enqueueDraft = () => whenDraftReady(latest => latest.enqueueNow());

  const applyQueueEdit = (result: { queue: readonly QueuedMessage[]; editing: QueueEditState | undefined; composer: ComposerSnapshot }) => {
    setQueued([...result.queue]);
    setQueueEdit(result.editing);
    composerRef.current?.setSnapshot(result.composer);
    setDraft(result.composer);
  };

  const editQueued = (entry: QueuedMessage) => {
    const composer = takeSnapshot();
    if (queueEdit?.entryId === entry.id) {
      composerRef.current?.focus();
      return;
    }
    applyQueueEdit(
      queueEdit === undefined
        ? beginQueueEdit({ queue: queued, composer, entry })
        : switchQueueEdit({ queue: queued, editing: queueEdit, composer, entry }),
    );
    composerRef.current?.focus();
  };

  const cancelEdit = () => {
    if (queueEdit === undefined) return;
    applyQueueEdit(cancelQueueEdit({ queue: queued, editing: queueEdit }));
    composerRef.current?.focus();
  };

  const removeQueued = (entry: QueuedMessage) => {
    if (queueEdit?.entryId === entry.id) {
      applyQueueEdit(cancelQueueEdit({ queue: queued, editing: queueEdit }));
    }
    setQueued((queue) => queue.filter((item) => item.id !== entry.id));
  };

  const dispatchQueuedNow = (entry: QueuedMessage) => {
    if (sendingRef.current || !(input.running ? steerEnabled : channelReady)) return;
    let target = entry;
    const editing = viewState.queueEdit;
    if (editing?.entryId === entry.id) {
      if (!viewState.queued.some(item => item.id === entry.id)) return;
      const result = commitQueueEdit({ queue: viewState.queued, editing, composer: takeSnapshot() });
      applyQueueEdit(result);
      const updated = result.queue.find((item) => item.id === entry.id);
      if (updated === undefined) return;
      target = updated;
    }
    if (!viewState.queued.some(item => item.id === target.id)) return;
    if (sending) return;
    const mode = input.running ? "steer" : "prompt";
    if (input.running && !steerEnabled) return;
    if (!input.running && !channelReady) return;
    setQueued((queue) => queue.filter((item) => item.id !== target.id));
    void sendSnapshot(snapshotOfQueued(target), mode).then((ok) => {
      if (!ok) setQueued((queue) => [{ ...target }, ...queue]);
    });
  };

  const queuedDispatchRef = useRef({ dispatch: dispatchQueuedNow, viewState, sessionId: input.sessionId, generation: input.agent?.generation, client: input.client, preview });
  queuedDispatchRef.current = { dispatch: dispatchQueuedNow, viewState, sessionId: input.sessionId, generation: input.agent?.generation, client: input.client, preview };
  const sendQueuedNow = async (entry: QueuedMessage) => {
    const editing = viewState.queueEdit;
    const before = queuedDispatchRef.current;
    if (editing?.entryId === entry.id) {
      if (await composerRef.current?.waitForAttachments?.() === false) return;
      const current = queuedDispatchRef.current;
      if (composerRef.current === null || viewState.queueEdit !== editing || current.viewState !== viewState || current.sessionId !== before.sessionId ||
        current.generation !== before.generation || current.client !== before.client || current.preview !== before.preview) return;
    }
    queuedDispatchRef.current.dispatch(entry);
  };

  // Restore only when the editor mounts or switches viewState, never overwrite active IME typing on status updates.
  useLayoutEffect(() => {
    const editor = composerRef.current;
    editor?.setSnapshot(viewState.draft, { preserveFocus: true });
    return () => { if (editor) viewState.draft = editor.getSnapshot(); };
  }, [viewState]);

  useEffect(() => {
    if (queueKey === undefined || flushBusyRef.current || sending) return;
    const head = queued[0];
    if (head === undefined) return;
    // A revived/replaced instance must not inherit automatic sends from its predecessor.
    if (head.sessionId !== queueKey || head.agentGeneration !== input.agent?.generation) return;
    if (
      !canFlushQueuedMessage({
        running: input.running,
        pendingInteraction,
        promptChannelReady: channelReady,
        entryId: head.id,
        ...(queueEdit === undefined ? {} : { pausedEntryId: queueEdit.entryId }),
        selectedSessionId: queueKey,
        liveSessionId: queueKey,
        ...(head.sessionId === undefined ? {} : { entrySessionId: head.sessionId }),
      })
    ) {
      return;
    }
    flushBusyRef.current = true;
    setQueued((queue) => queue.filter((item) => item.id !== head.id));
    void sendSnapshot(snapshotOfQueued(head), "prompt").then((ok) => {
      if (!ok) setQueued((queue) => [{ ...head }, ...queue]);
      flushBusyRef.current = false;
      setFlushTick((tick) => tick + 1);
    });
  }, [channelReady, input.running, input.agent?.generation, pendingInteraction, queueEdit, queueKey, queued, sendSnapshot, sending, flushTick, setQueued]);

  const runCommand = (command: StudioSlashCommand, args: string) => {
    const payload = snapshotFromText(`/${command.name}${args ? ` ${args}` : ""}`);
    const revision = editRevisionRef.current;
    // ChipComposer clears accepted menu items synchronously. Restore a rejected
    // command only if the operator has not already started another draft.
    void sendSnapshot(payload, "prompt").then(ok => {
      if (!ok && editRevisionRef.current <= revision + 1 && snapshotIsEmpty(takeSnapshot())) {
        composerRef.current?.setSnapshot(payload);
        setDraft(payload);
      }
    });
  };
  const zh = resolvedLanguage === "zh";
  const errorText = typeof error === "string" ? error : error?.kind === "slashUnavailable"
    ? t("agentControl.slashUnavailable", { commands: error.commands.map(name => `/${name}`).join(", ") })
    : error?.kind === "sendFailed" ? `${t("agentControl.operationFailed")}${error.detail ? ` · ${error.detail}` : ""}` : undefined;

  return {
    composerRef,
    draft,
    setDraft,
    queued,
    staleQueue: queued.some(entry => entry.sessionId !== queueKey || entry.agentGeneration !== input.agent?.generation),
    queueEdit,
    error: errorText,
    slashCatalog: subagentSlashCatalog(zh, input.agent),
    commandDraft,
    running: input.running,
    promptEnabled,
    queueEnabled,
    followUpEnabled,
    steerEnabled,
    submitPrompt,
    submitFollowUp,
    enqueueDraft,
    editQueued,
    cancelEdit,
    removeQueued,
    sendQueuedNow,
    runCommand,
    setError,
  };
}
