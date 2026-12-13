import { useCallback, useEffect, useRef, useState } from "react";
import type { SessionForkOutcome, SessionRewindOutcome, SessionTreeCommandOutcome } from "@omp-studio/client-contract";
import type { CapabilityManifest, SessionEditorRestore, SessionForkMode, SessionRewindExecuteInput } from "@omp-studio/studio-protocol";
import type { ClientStateSource } from "../workbench/types";
import type { ConversationEngine } from "./conversationEngine";
import { useI18n } from "../i18n";
import { waitReceipt } from "../hostError";
import { ForkDialog, type ForkAvailability, type ForkOpenMode, type ForkSource, type ForkSupport } from "./ForkDialog";
import { RewindDialog } from "./RewindDialog";
import { showConversationActionNotice } from "./ConversationActionNotice";
import { getPreviewConversationTree, registerPreviewFork } from "../preview/conversationFixtures";
import type { UserMessageEditorFill } from "./userMessageRestore";

export type ForkDestination = {
  sessionId: string; sourceSessionId: string; title?: string | undefined; hasMessages?: boolean | undefined;
  originLeafId?: string | undefined;
  keptItemIds?: readonly string[] | undefined; fill: UserMessageEditorFill; previewThreadId?: string | undefined;
};
export const editorFillFromOutcome = (outcome: SessionEditorRestore): UserMessageEditorFill => ({
  ...(outcome.editorText !== undefined ? { text: outcome.editorText } : {}),
  ...(outcome.editorRichText !== undefined ? { richText: outcome.editorRichText } : {}),
  ...(outcome.editorImages !== undefined ? { images: outcome.editorImages } : {}),
});
export function forkSupportFromManifest(manifest: CapabilityManifest | undefined): ForkSupport | undefined {
  const supports = (id: string) => manifest?.capabilities.some(capability => capability.id === id && capability.grade !== "unavailable");
  if (supports("session.fork.nonDestructive")) return "modern";
  if (supports("session.fork") || supports("session.tree.branch") || supports("session.tree")) return "legacy";
  return undefined;
}

type ForkRequest = { kind: "fork"; source: ForkSource; targetId: string | undefined; text: string | undefined; capability: ForkAvailability };
type Request = { kind: "rewind"; targetId: string; text: string; probe: boolean } | ForkRequest;
export function useConversationTreeActions(input: {
  client: ClientStateSource; sessionId: string | undefined; preview: boolean; marks: boolean; previewThreadId: string | undefined;
  conversationOnly?: boolean;
  engine: ConversationEngine; mdi: boolean; streaming: boolean; rewindSupported: boolean; forkSupport: ForkSupport | undefined;
  rewindDisabledReason: string | undefined; forkDisabledReason: string | undefined;
  prepare: () => Promise<void>; fillComposer: (fill: UserMessageEditorFill) => void; clearQueued: () => void;
  onTreeChanged?: (() => void) | undefined;
  onOpenMap?: ((targetId: string) => void) | undefined;
  onForked: (destination: ForkDestination, mode: ForkOpenMode) => Promise<void>;
}) {
  const { t, resolvedLanguage } = useI18n();
  const [request, setRequest] = useState<Request | null>(null);
  const [navigating, setNavigating] = useState(false);
  const navigationBusy = useRef(false);
  const preparedRewindSupport = useRef<boolean | undefined>(undefined);
  const current = useRef(input); current.current = input;
  const locale = useRef({ t, zh: resolvedLanguage === "zh" }); locale.current = { t, zh: resolvedLanguage === "zh" };
  useEffect(() => setRequest(null), [input.client, input.sessionId, input.previewThreadId, input.preview]);
  const resolveForkSupport = useCallback(async (value: typeof input): Promise<ForkAvailability> => {
    try {
      // A cold context's manifest can describe no Runtime (or a different
      // resident). Prepare first, then read on the same client as the write.
      const { client, sessionId } = value;
      await value.prepare();
      const prepared = client.getState?.().entities.snapshot;
      const manifest = await client.query("capabilities.get", {});
      const target = current.current;
      if (!sessionId || target.client !== client || target.sessionId !== sessionId || target.preview) return { status: "unavailable" };
      const live = client.getState?.();
      const snapshot = live?.entities.snapshot;
      if (live && (snapshot?.sessionId !== sessionId || snapshot.runtimeId !== prepared?.runtimeId || snapshot.runtimeEpoch !== prepared?.runtimeEpoch
        || live.connection.runtime?.status !== "connected" || live.connection.resyncRequired)) return { status: "unavailable" };
      const support = forkSupportFromManifest(manifest);
      return support ? { status: support } : { status: "unavailable" };
    } catch (error) {
      return { status: "unavailable", error };
    }
  }, []);
  const rewind = useCallback((targetId: string, text: string) => { if (!navigationBusy.current && !current.current.rewindDisabledReason) { preparedRewindSupport.current = undefined; setRequest({ kind: "rewind", targetId, text, probe: current.current.client.getState?.().entities.snapshot?.sessionId !== current.current.sessionId }); } }, []);
  const openFork = useCallback((source: ForkSource, targetId?: string, text?: string) => {
    const value = current.current;
    if (navigationBusy.current || value.forkDisabledReason) return;
    if (source === "assistant-after") {
      const item = value.engine.getSnapshot().state.items.find(item => item.itemId === targetId);
      if (item?.kind !== "message" || item.role !== "assistant") return;
    }
    const support = value.preview ? "modern" : value.forkSupport;
    const next: ForkRequest = { kind: "fork", source, targetId, text, capability: { status: support ?? "checking" } };
    setRequest(next);
    if (!support) void resolveForkSupport(value).then(capability => setRequest(active => active === next ? { ...next, capability } : active));
  }, [resolveForkSupport]);
  const forkUser = useCallback((targetId: string, text: string) => openFork("user-before", targetId, text), [openFork]);
  const forkAssistant = useCallback((targetId: string, text: string) => openFork("assistant-after", targetId, text), [openFork]);
  const forkPath = useCallback((id: string, prompt: string) => openFork("path", id, prompt), [openFork]);
  const forkHead = useCallback(() => openFork("session-head"), [openFork]);
  const latestUser = useCallback((kind: "rewind" | "fork") => {
    const value = current.current;
    const reason = kind === "rewind" ? value.rewindDisabledReason : value.forkDisabledReason;
    if (reason) { showConversationActionNotice({ key: "failed", preview: value.preview, error: { message: reason } }); return; }
    const rows = value.engine.getSnapshot().rows;
    const row = [...rows].reverse().find(row => row.type === "user" && !row.pending);
    if (row?.type === "user") { if (kind === "rewind") rewind(row.itemId, row.text); else forkUser(row.itemId, row.text); }
    else showConversationActionNotice({ key: "noUser", preview: value.preview });
  }, [rewind, forkUser]);
  // Activating a cold archive replaces its engine with a live one. A reload
  // on the captured (disposed) engine silently leaves the old path on screen.
  const currentTarget = (started: typeof input) => {
    const target = current.current;
    if (target.sessionId !== started.sessionId || target.client !== started.client || target.preview !== started.preview) {
      throw new Error(locale.current.t("conversationTree.wrongSession"));
    }
    return target;
  };
  const navigate = useCallback((leafId: string) => {
    const value = current.current;
    if (value.rewindDisabledReason || navigationBusy.current) return;
    navigationBusy.current = true;
    setNavigating(true);
    void (async () => {
      if (value.preview) getPreviewConversationTree(value.previewThreadId, locale.current.zh).navigate(leafId);
      else {
        await value.prepare();
        const handle = await currentTarget(value).client.command("session.tree.navigate", { targetId: leafId, exactLeaf: true });
        const outcome = await waitReceipt<SessionTreeCommandOutcome>(value.client, handle.requestId);
        if (outcome?.cancelled) return;
        await currentTarget(value).engine.reload();
        currentTarget(value).onTreeChanged?.();
      }
      // Deliberately do not consume editor fill or touch queued messages/files.
      showConversationActionNotice({ key: "switched", preview: value.preview });
    })().catch(error => showConversationActionNotice({ key: "failed", preview: value.preview, error })).finally(() => { navigationBusy.current = false; setNavigating(false); });
  }, []);
  const confirmRewind = async (operation: SessionRewindExecuteInput) => {
    const value = current.current;
    if (value.rewindDisabledReason && !(value.streaming && operation.stopInFlight)) throw new Error(value.rewindDisabledReason);
    const before = value.engine.getSnapshot().rows.find(row => row.type === "user" && row.itemId === operation.targetId);
    let fill: UserMessageEditorFill;
    let undo: (() => Promise<void>) | undefined;
    let count = 0;
    if (value.preview) {
      const tree = getPreviewConversationTree(value.previewThreadId, locale.current.zh);
      const result = tree.rewind(operation.targetId);
      fill = editorFillFromOutcome(result); count = operation.selectedPaths?.length ?? 0;
      undo = async () => { tree.undo(result.rewindId); };
    } else {
      await value.prepare();
      if (operation.granularity || (preparedRewindSupport.current ?? value.rewindSupported)) {
        const handle = await value.client.command("session.rewind.execute", operation);
        const result = await waitReceipt<SessionRewindOutcome>(value.client, handle.requestId);
        fill = editorFillFromOutcome(result); count = result.fileRevert?.restoredPaths.length ?? 0;
        undo = async () => {
          if (value.client.getState?.().entities.snapshot?.sessionId !== value.sessionId) throw new Error(locale.current.t("conversationTree.wrongSession"));
          const handle = await value.client.command("session.rewind.undo", { rewindId: result.rewindId });
          await waitReceipt(value.client, handle.requestId); await currentTarget(value).engine.reload();
        };
      } else {
        const handle = await value.client.command("session.tree.navigate", { targetId: operation.targetId });
        const result = await waitReceipt<SessionTreeCommandOutcome>(value.client, handle.requestId);
        if (result.cancelled) { setRequest(null); return; }
        fill = editorFillFromOutcome(result);
      }
      await currentTarget(value).engine.reload();
    }
    if (fill.text === undefined && before?.type === "user") fill = { ...fill, text: before.text, ...(fill.richText === undefined && before.richText ? { richText: before.richText } : {}) };
    const target = currentTarget(value);
    target.onTreeChanged?.();
    target.fillComposer(fill); target.clearQueued(); setRequest(null);
    showConversationActionNotice({ key: "rewound", preview: value.preview, count, ...(undo ? { action: { key: "undo" as const, run: async () => { await undo(); value.onTreeChanged?.(); showConversationActionNotice({ key: "undone", preview: value.preview }); } } } : {}) });
  };
  const confirmFork = async (openMode: ForkOpenMode): Promise<false | void> => {
    if (request?.kind !== "fork") return false;
    const value = current.current;
    if (value.forkDisabledReason) throw new Error(value.forkDisabledReason);
    const mode: SessionForkMode = request.source === "user-before" ? "before-user" : request.source === "assistant-after" || request.source === "path" ? "after-entry" : "head";
    let destination: ForkDestination;
    if (value.preview) {
      const source = getPreviewConversationTree(value.previewThreadId, locale.current.zh);
      const result = source.fork(mode, request.targetId);
      registerPreviewFork(result.tree);
      destination = { sessionId: result.tree.id, sourceSessionId: source.id, previewThreadId: result.tree.id, keptItemIds: result.keptItemIds, hasMessages: result.tree.page().items.some(item => item.kind === "message"), fill: editorFillFromOutcome(result) };
    } else {
      const capability = await resolveForkSupport(value);
      // If the Runtime changed while the dialog was open, show the new
      // options and require confirmation again rather than silently downgrading.
      if (capability.status !== request.capability.status) {
        setRequest(active => active === request ? { ...request, capability } : active);
        return false;
      }
      if (capability.status === "modern") {
        const handle = await value.client.command("session.fork", { mode, ...(request.targetId ? { targetId: request.targetId } : {}) });
        const result = await waitReceipt<SessionForkOutcome>(value.client, handle.requestId);
        destination = { sessionId: result.newSessionId, sourceSessionId: result.sourceSessionId, hasMessages: result.hasMessages, title: result.title, keptItemIds: result.keptItemIds, fill: editorFillFromOutcome(result) };
      } else if (capability.status === "legacy" && mode !== "after-entry") {
        const handle = mode === "before-user" ? await value.client.command("session.tree.branch", { targetId: request.targetId! }) : await value.client.command("session.fork", {});
        const result = await waitReceipt<SessionTreeCommandOutcome>(value.client, handle.requestId);
        if (result.cancelled) { setRequest(null); return; }
        destination = { sessionId: result.sessionId ?? result.snapshot.sessionId, sourceSessionId: value.sessionId!, fill: editorFillFromOutcome(result) };
      } else return false;
    }
    if (mode === "before-user" && destination.fill.text === undefined) destination.fill = { ...destination.fill, text: request.text ?? "" };
    if (request.source === "path") destination.originLeafId = request.targetId;
    // AppShell writes the destination draft and copies retained thumbnails before opening.
    await value.onForked(destination, openMode); setRequest(null);
  };
  return {
    rewind, confirmRewind, forkUser, forkAssistant, forkPath, forkHead, latestUser, navigate,
    navigating,
    dialog: request?.kind === "rewind" ? <RewindDialog targetId={request.targetId} supported={input.preview || input.rewindSupported || request.probe} demo={input.preview && input.marks}
      conversationOnly={input.conversationOnly === true}
      loadPreview={async () => {
        if (input.preview) return getPreviewConversationTree(input.previewThreadId, locale.current.zh).preview(request.targetId, locale.current.zh);
        // Runtime view reads do not wake cold historical sessions. Activate once,
        // then negotiate against that same target before sending a new query.
        if (input.client.getState?.().entities.snapshot?.sessionId !== input.sessionId) {
          await input.prepare();
          const manifest = await input.client.query("capabilities.get", {});
          preparedRewindSupport.current = manifest.capabilities.some(capability => capability.id === "session.rewind" && capability.grade !== "unavailable");
          if (!preparedRewindSupport.current) return null;
        }
        if (preparedRewindSupport.current === false) return null;
        return input.client.query("session.rewind.preview", { sessionId: input.sessionId!, targetId: request.targetId });
      }}
      onOpenMap={input.onOpenMap ? () => { setRequest(null); input.onOpenMap?.(request.targetId); } : undefined}
      onConfirm={confirmRewind} onCancel={() => setRequest(null)} />
      : request?.kind === "fork" ? <ForkDialog source={request.source} text={request.text} mdi={input.mdi} streaming={input.streaming}
        capability={request.capability} preview={input.preview} marks={input.marks} onConfirm={confirmFork} onCancel={() => setRequest(null)} /> : null,
  };
}
