import { useEffect, useSyncExternalStore } from "react";
import type { ClientBootstrap, ConversationSubmission, OutboxControl, OutboxEntry, PromptTextInput, StudioClient } from "@omp-studio/client-contract";
import { submitPromptWithImages, type ClientState } from "@omp-studio/client";
import { conversationAuthority, initializeConversationClient, onAuthorityRestored } from "../conversationWorkspace/client";
import { hostErrorMessage, waitReceipt } from "../hostError";
import { sessionComposerDraftBook, type ComposerDraftBook, type ComposerDraftRecord } from "./draftStore";
import { getDefaultThumbStore, thumbsFromDoc } from "../conversation/userMessageThumbs";
import { promptInputFromSnapshot } from "./richTextAdapter";
import { sanitizeDraftSnapshot } from "./draftSanitize";
import type { ComposerSnapshot } from "./types";

export type OutboxPrompt = Omit<ConversationSubmission, "prompt"> & { prompt: PromptTextInput };
export type Delivery = {
  entry: OutboxEntry;
  /** Local includes uploading. Flight starts immediately before invoking submit. */
  transfer: "local" | "flight" | "host";
  snapshot?: ComposerSnapshot;
  input?: OutboxPrompt;
  bound?: (entry: OutboxEntry) => void;
  cancelling?: boolean;
  returned?: boolean;
  problem?: "storage" | "attachment" | "secret" | "legacy" | "missing";
};
const empty: readonly Delivery[] = [];
const queueKey = ({ workspaceId, sessionId, draftId, steer }: ConversationSubmission) =>
  JSON.stringify([workspaceId, sessionId ?? null, draftId ?? null, steer === true]);
function sameQueue(item: Delivery, input: ConversationSubmission) {
  const { entry } = item;
  if (Boolean(entry.steering || item.input?.steer) !== Boolean(input.steer)) return false;
  return (item.input && queueKey(item.input) === queueKey(input)) ||
    (input.sessionId && entry.workspaceId === input.workspaceId && entry.sessionId === input.sessionId) ||
    (input.draftId && entry.draftId === input.draftId && (entry.sourceWorkspaceId ?? entry.workspaceId) === input.workspaceId);
}
const blocked = (entry: OutboxEntry) => entry.steering !== "admitted" && ["failed", "paused", "unknown", "cancelled"].includes(entry.phase);
const targetOf = ({ workspaceId, sessionId, draftId }: Pick<ConversationSubmission, "workspaceId" | "sessionId" | "draftId">) =>
  ({ workspaceId, ...(sessionId && { sessionId }), ...(draftId && { draftId }) });

export function sameDraft(original: ComposerSnapshot, current: ComposerSnapshot): boolean {
  return original.text === current.text && original.doc.literal === current.doc.literal &&
    original.images.length === current.images.length && original.images.every((image, index) =>
      image.data === current.images[index]?.data && image.mimeType === current.images[index]?.mimeType) &&
    JSON.stringify(original.richText) === JSON.stringify(current.richText);
}

function restoredInput(record: ComposerDraftRecord): OutboxPrompt | undefined {
  if (!record.submission || record.submission.needsSecret || record.pendingBlobIds?.length) return;
  const { outbound, needsSecret: _, ...input } = record.submission;
  const prompt = promptInputFromSnapshot(record.snapshot);
  return { id: record.key, ...input, prompt: { ...prompt, ...(input.literal && { text: record.snapshot.text }), ...outbound } };
}

/** A session switch must not abandon a sender. There is one outbox per
 * target draft book, independent of React windows and physical connections. */
export class Outbox {
  readonly #items = new Map<string, Delivery>();
  readonly #subscribers = new Set<() => void>();
  readonly #transfers = new Map<string, Promise<void>>();
  readonly #release = new Map<string, () => void>();
  readonly #controls = new Set<string>();
  readonly #observed = new Map<string, OutboxEntry>();
  readonly #bindings = new Map<string, OutboxEntry>();
  #snapshot = empty;
  #target?: StudioClient;
  #boot: ClientBootstrap | undefined;
  #unsubscribe?: () => void;
  #changes: Set<string> | undefined;
  #generation = 0;
  constructor(readonly book: ComposerDraftBook) {}
  recoveredBinding(workspaceId: string, draftId: string) {
    return this.#bindings.get(JSON.stringify([workspaceId, draftId]));
  }
  get canCancel() { return this.#boot?.conversationCancel === true; }
  get canReconcile() { return this.#boot?.conversationReconcile === true; }
  subscribe = (listener: () => void) => {
    this.#subscribers.add(listener);
    return () => { this.#subscribers.delete(listener); };
  };
  read = () => this.#snapshot;
  #publish() {
    this.#snapshot = [...this.#items.values()];
    for (const listener of this.#subscribers) listener();
  }
  #set(item: Delivery) {
    const { id } = item.entry;
    this.#items.set(id, item);
    // An acknowledgement or cancellation can overtake the original RPC.
    // Unblock its successors only after recording the authoritative result.
    if (item.transfer === "host" || blocked(item.entry)) this.#release.get(id)?.();
    if (item.input && blocked(item.entry)) {
      let after = false;
      for (const [key, later] of this.#items) {
        if (key === id) { after = true; continue; }
        if (after && later.transfer === "local" && later.entry.phase === "queued" && sameQueue(later, item.input))
          this.#items.set(key, { ...later, entry: { ...later.entry, phase: "paused" } });
      }
    }
    this.#publish();
  }
  #forget(id: string) {
    this.#release.get(id)?.();
    this.#items.delete(id);
    this.book.deleteDraft(id);
    this.#publish();
  }
  /** Only called after a view has actually accepted the recovery copy. */
  returned(id: string) {
    const item = this.#items.get(id);
    if (item?.entry.phase === "cancelled") this.#forget(id);
    else if (item?.entry.phase === "failed") this.#set({ ...item, returned: true });
  }

  #receive(entry: OutboxEntry) {
    const { id, revision } = entry;
    const previous = this.#observed.get(id);
    if (revision !== undefined && (previous?.revision ?? -1) >= revision) return;
    this.#observed.set(id, entry);
    if (this.#observed.size > 1024) this.#observed.delete(this.#observed.keys().next().value!);
    // A durable checkpoint can advance the revision without changing the
    // visible status. Keep the watermark but avoid rebinding every view.
    const current = this.#items.get(id);
    const displayed = current?.entry;
    if (current?.transfer === "host" && displayed && !current.cancelling && !current.problem &&
        !entry.launch && !displayed.launch && entry.phase === displayed.phase && entry.error === displayed.error &&
        entry.workspaceId === displayed.workspaceId && entry.sessionId === displayed.sessionId &&
        entry.attempt === displayed.attempt && entry.itemId === displayed.itemId && entry.steering === displayed.steering) return;
    this.#project(entry);
  }

  #adoptRestoredDraft(item: Delivery, entry: OutboxEntry) {
    const { draftId, sessionId, workspaceId } = entry;
    if (!draftId || !sessionId || item.bound || !item.snapshot || ["cancelled", "worktree", "removed"].includes(entry.phase)) return;
    const origin = this.book.getRecord(entry.id)?.submission;
    if (!origin || origin.draftId !== draftId || origin.workspaceId !== (entry.sourceWorkspaceId ?? workspaceId)) return;
    const source = origin.workspaceId;
    const draft = this.book.getRecord(draftId);
    if (draft?.boundSessionId && draft.boundSessionId !== sessionId) return;
    // A reloaded renderer has no original callback. Preserve the *next*
    // draft before retiring its predecessor, including a switched worktree.
    if (this.book.getRecord(sessionId)?.kind !== "session") {
      this.book.bindSession(draftId, sessionId);
      this.book.attachWorkspace(draftId, workspaceId);
      if (entry.phase === "submitted") this.book.promoteToHistory(sessionId);
    }
    for (const workspace of new Set([source, workspaceId])) {
      this.#bindings.set(JSON.stringify([workspace, draftId]), entry);
      if (this.#bindings.size > 512) this.#bindings.delete(this.#bindings.keys().next().value!);
    }
  }

  #finish(item: Delivery, entry: OutboxEntry) {
    const { id, sessionId, itemId } = entry;
    this.#release.get(id)?.();
    if (!item.snapshot) {
      // A push from another window may precede local metadata hydration.
      this.#items.delete(id);
      this.#publish();
      return;
    }
    // A hidden or freshly reopened document may have no mounted transcript
    // to transfer its thumbnail. Use the same coalescing store as live rows.
    const remember = (snapshot?: ComposerSnapshot) => {
      if (sessionId && itemId && snapshot?.images.length)
        void getDefaultThumbStore().save(sessionId, itemId, thumbsFromDoc(snapshot.doc), id).catch(() => {});
    };
    if (itemId && this.book.getRecord(id)?.pendingBlobIds?.length) {
      const confirmed = { ...item, entry };
      this.#items.set(id, confirmed);
      void this.book.ensureBlobsLoaded(id).then(remember, () => {}).finally(() => {
        if (this.#items.get(id)?.entry === entry) this.#forget(id);
      });
    } else {
      remember(item.snapshot);
      this.#forget(id);
    }
    item.bound?.(entry);
  }

  #project(entry: OutboxEntry) {
    const { id } = entry;
    const item = this.#items.get(id);
    // An old Host can mark the next user row submitted by position. It
    // cannot release this copy without a receipt for this specific write.
    const legacy = entry.phase === "submitted" && (!this.canReconcile || !entry.itemId);
    if (legacy) {
      if (!item) return;
      entry = { ...entry, phase: "unknown" };
    }
    if (item) this.#adoptRestoredDraft(item, entry);
    if (entry.phase === "submitted" || entry.phase === "removed") {
      if (item) this.#finish(item, entry);
      return;
    }
    if (entry.phase === "cancelled" && !item?.snapshot) return;
    if (entry.sessionId && entry.phase !== "worktree" && item?.snapshot && entry.sessionId !== item.entry.sessionId) {
      this.book.set(id, item.snapshot, { kind: "pending-prompt", promptSessionId: entry.sessionId,
        promptDraftId: entry.draftId, workspaceId: entry.workspaceId });
    }
    const cancelling = item?.cancelling && !["cancelled", "dispatching", "unknown", "failed"].includes(entry.phase);
    const { problem, ...live } = item ?? {};
    this.#set({ ...live, entry, transfer: "host", cancelling: Boolean(cancelling),
      ...(problem === "secret" || problem === "attachment" ? { problem } : legacy ? { problem: "legacy" } : {}) });
    if (entry.phase !== "worktree") item?.bound?.(entry);
  }

  #interrupted() {
    this.#generation++;
    this.#changes = undefined;
    this.#boot = undefined;
    this.#observed.clear();
    this.#bindings.clear();
    this.#controls.clear();
    for (const release of this.#release.values()) release();
    this.#release.clear();
    this.#transfers.clear();
    for (const [id, existing] of this.#items) {
      let item = existing;
      if (this.book.getRecord(id)?.submission?.needsSecret) {
        const { input: _, ...old } = existing;
        // The protected copy can stay in memory. Never offer an old
        // Runtime's ephemeral handles for reinsertion or replay.
        item = { ...old, ...(old.snapshot && { snapshot: sanitizeDraftSnapshot(old.snapshot) }), problem: "secret" };
        this.#items.set(id, item);
      }
      if (blocked(item.entry) || item.entry.phase === "submitted") continue;
      const phase = item.transfer === "local" ? "paused" : "unknown";
      this.#items.set(id, { ...item, cancelling: false, entry: { ...item.entry, phase } });
    }
    this.#publish();
  }

  async #refresh(target: StudioClient) {
    const generation = this.#generation;
    const changes = this.#changes = new Set<string>();
    const boot = await initializeConversationClient(target);
    if (generation !== this.#generation || target !== this.#target || changes !== this.#changes) return;
    this.#boot = boot;
    const rows = boot.conversationSubmit ? await target.query("conversation.outbox.get", {}) : [];
    if (generation !== this.#generation || target !== this.#target || changes !== this.#changes) return;
    const seen = new Set(rows.map(row => row.id));
    for (const row of rows) if (!changes.has(row.id)) this.#receive(row);
    for (const [id, item] of this.#items) {
      if (changes.has(id) || seen.has(id) || item.transfer === "local" ||
          (item.transfer === "flight" && item.entry.phase !== "unknown")) continue;
      if (!item.snapshot) this.#items.delete(id);
      else if (item.entry.phase !== "cancelled") {
        this.#items.set(id, { ...item, entry: { ...item.entry, phase: "unknown" }, problem: item.problem ?? "missing" });
      }
    }
    this.#changes = undefined;
    this.#publish();
  }

  async connect(client: StudioClient) {
    const target = await conversationAuthority(client);
    if (this.#target === target) return target;
    const boot = await initializeConversationClient(target);
    if (this.#target === target) return target;
    if (this.#target) { this.#unsubscribe?.(); this.#interrupted(); }
    this.#target = target;
    this.#boot = boot;
    const off = target.subscribe({ scope: "all" }, event => {
      if (target !== this.#target || !this.#boot || event.kind !== "conversation.outbox.changed") return;
      this.#changes?.add(event.entry.id);
      this.#receive(event.entry);
    });
    type Stateful = StudioClient & { onState?(listener: (state: ClientState) => void): () => void };
    const offLoss = (target as Stateful).onState?.(({ connection }) => {
      if (connection.resyncRequired && this.#boot) this.#interrupted();
    });
    const offRestore = onAuthorityRestored(target, () => {
      if (this.#boot) this.#interrupted();
      void this.#refresh(target).catch(() => {});
    });
    this.#unsubscribe = () => { off(); offLoss?.(); offRestore?.(); };
    // Subscribe first. The list may race both a push and local attachment hydration.
    void this.book.hydrateMetadata().then(() => {
      if (target !== this.#target) return;
      for (const record of this.book.pendingSubmissions()) {
        const id = record.key;
        const existing = this.#items.get(id);
        if (existing?.snapshot) continue;
        const selected = record.promptSessionId !== record.promptDraftId ? record.promptSessionId : undefined;
        const entry: OutboxEntry = existing?.entry ?? { id, ...targetOf(record.submission!),
          ...(selected && { sessionId: selected as NonNullable<OutboxEntry["sessionId"]> }),
          workspaceId: (record.workspaceId ?? record.submission!.workspaceId) as OutboxEntry["workspaceId"], phase: "unknown" };
        const input = restoredInput(record);
        this.#items.set(id, { entry, transfer: "host", snapshot: record.snapshot, ...(input && { input }),
          ...(record.submission?.needsSecret && { problem: "secret" }) });
        const raced = this.#observed.get(id);
        if (raced) this.#project(raced);
      }
      this.#publish();
      return this.#refresh(target);
    }).catch(() => {});
    return target;
  }

  async load(id: string, zh: boolean) {
    const item = this.#items.get(id);
    if (!item || !this.book.getRecord(id)?.pendingBlobIds?.length) return;
    try {
      await this.book.ensureBlobsLoaded(id, zh);
      const row = this.book.getRecord(id);
      const current = this.#items.get(id);
      if (!row || !current || current.entry.phase === "submitted" || current.snapshot !== item.snapshot) return;
      const input = restoredInput(row);
      const { problem: _, ...ready } = current;
      this.#set({ ...ready, snapshot: row.snapshot, ...(input && { input }),
        ...(row.submission?.needsSecret ? { problem: "secret" } : current.problem === "missing" ? { problem: "missing" } : {}) });
    } catch {
      const current = this.#items.get(id);
      if (current && current.entry.phase !== "submitted" && current.snapshot === item.snapshot) this.#set({ ...current, problem: "attachment" });
    }
  }

  submit(client: StudioClient, input: OutboxPrompt, snapshot: ComposerSnapshot,
    bound: (entry: OutboxEntry) => void, zh: boolean, replaceId?: string) {
    const { id } = input;
    this.book.protectSubmission(input, snapshot);
    const previous = this.#items.get(id)?.entry;
    const entry: OutboxEntry = { id, ...targetOf(input), phase: "queued", sourceWorkspaceId: input.workspaceId,
      ...(input.steer && { steering: "direct" }),
      ...(previous?.sessionId && { sessionId: previous.sessionId, workspaceId: previous.workspaceId }) };
    this.#changes?.add(id);
    this.#set({ entry, snapshot, input, bound, transfer: "local" });
    const key = queueKey(input);
    const generation = this.#generation;
    const { promise, resolve } = Promise.withResolvers<void>();
    const local = () => {
      const current = this.#items.get(id);
      return this.#release.get(id) === resolve && current?.input === input && current.transfer === "local" && current.entry.phase === "queued" &&
        !current.cancelling && this.#generation === generation;
    };
    const send = async () => {
      if (!local()) return;
      let saving = false;
      try {
        if (replaceId && (await this.control(replaceId, "remove"))?.phase !== "removed")
          throw new Error(zh ? "请先处理原消息。" : "Resolve the previous message first.");
        if (!local()) return;
        for (const other of this.#items.values()) {
          if (other.entry.id === id) break;
          if (sameQueue(other, input) && blocked(other.entry)) {
            this.#set({ ...this.#items.get(id)!, entry: { ...entry, phase: "paused" } });
            return;
          }
        }
        const target = await this.connect(client);
        if (!local()) return;
        const boot = this.#boot;
        if (!boot?.conversationSubmit) throw new Error(zh ? "请升级 Host 后发送。" : "Upgrade the Host to send.");
        if (input.literal && !boot.literalPrompt) throw new Error(zh ? "请升级 Host 后再作为正文发送。" : "Upgrade the Host to send as text.");
        if (input.worktree && !boot.worktreeLaunch) throw new Error(zh ? "请升级 Host 后再使用工作树选项。" : "Upgrade the Host to use worktree options.");
        saving = true;
        await this.book.confirmSubmission(id);
        saving = false;
        if (!local()) return;
        const receipt = await submitPromptWithImages(target, input.prompt, () => local() ? key : undefined, zh, async prompt => {
          if (!local()) return;
          this.#set({ ...this.#items.get(id)!, transfer: "flight" });
          const handle = await target.command("conversation.submit", { ...input, prompt });
          return waitReceipt<OutboxEntry>(target, handle.requestId);
        }, "host");
        const current = this.#items.get(id);
        if (receipt && generation === this.#generation && current?.input === input && current.transfer === "flight") this.#receive(receipt);
      } catch (cause) {
        const current = this.#items.get(id);
        if (generation !== this.#generation || current?.input !== input || current.transfer === "host" ||
            current.cancelling || (current.transfer === "local" && !local())) return;
        const inFlight = current.transfer === "flight";
        const failed: OutboxEntry = { ...entry, phase: inFlight ? "unknown" : "failed",
          ...(!saving && { error: hostErrorMessage(cause, zh ? "未收到发送回执" : "Delivery receipt unavailable") }) };
        this.#set({ ...current, entry: failed, ...(saving && { problem: "storage" }) });
        bound(failed);
      }
    };
    this.#release.set(id, resolve);
    const transfer = (this.#transfers.get(key) ?? Promise.resolve()).then(() => Promise.race([send(), promise]));
    this.#transfers.set(key, transfer);
    void transfer.finally(() => {
      if (this.#transfers.get(key) === transfer) this.#transfers.delete(key);
      if (this.#release.get(id) === resolve) this.#release.delete(id);
    });
  }

  async control(id: string, action: OutboxControl["action"]) {
    const item = this.#items.get(id);
    if (!item || this.#controls.has(id)) return;
    const generation = this.#generation;
    this.#controls.add(id);
    try {
      if (action === "cancel") {
        if (item.transfer !== "local" && !this.canCancel) return;
        this.#set({ ...item, cancelling: true });
        if (item.transfer === "local" && !item.input?.retry) {
          const cancelled = { ...item.entry, phase: "cancelled" as const };
          this.#set({ ...item, entry: cancelled });
          item.bound?.(cancelled);
          return cancelled;
        }
        if (!this.canCancel) {
          this.#set({ ...item, cancelling: false, entry: { ...item.entry, phase: "unknown" }, problem: "legacy" });
          return;
        }
      }
      if (action === "remove" && item.transfer === "flight" && item.entry.phase !== "unknown") return;
      if (action === "remove" && (item.transfer === "local" || item.entry.phase === "cancelled" || item.problem === "missing" || item.problem === "legacy")) {
        this.#forget(id);
        return { ...item.entry, phase: "removed" as const };
      }
      if (!this.#target || (action === "reconcile" && !this.canReconcile)) return;
      const target = this.#target;
      const handle = await target.command("conversation.outbox.control", {
        id, action, ...(action === "cancel" && item.input && { target: targetOf(item.input) }),
      });
      const result = await waitReceipt<OutboxEntry>(target, handle.requestId);
      if (generation !== this.#generation) return;
      if (result.id === id && this.#items.has(id)) {
        this.#receive(result);
        const current = this.#items.get(id);
        const observed = this.#observed.get(id);
        // A lost cancellation can turn a known Host revision into a local
        // uncertainty. A fresh read of that same revision is meaningful.
        if (action === "cancel" && current?.cancelling) this.#project(observed ?? result);
        else if (action === "reconcile" && current === item && item.entry.phase === "unknown" &&
          observed && observed.revision === result.revision) this.#project(observed);
      }
      return result;
    } catch (error) {
      if (generation !== this.#generation) return;
      const current = this.#items.get(id);
      if (action === "reconcile" && current === item && item.entry.phase === "unknown" && this.#target)
        void this.#refresh(this.#target).catch(() => {});
      if (action === "cancel" && current?.cancelling)
        this.#set({ ...current, cancelling: false, entry: { ...current.entry, phase: "unknown" } });
      throw error;
    } finally { if (generation === this.#generation) this.#controls.delete(id); }
  }
}

const targets = new WeakMap<ComposerDraftBook, Outbox>();
export function useOutbox(client: StudioClient, target: string | null, preview: boolean) {
  const book = sessionComposerDraftBook(target, preview);
  let store = targets.get(book);
  if (!store) { store = new Outbox(book); targets.set(book, store); }
  const items = useSyncExternalStore(store.subscribe, store.read);
  useEffect(() => { if (!preview) void store.connect(client).catch(() => {}); }, [client, preview, store]);
  return { outbox: store, items: preview ? empty : items };
}
