import { useEffect, useSyncExternalStore } from "react";
import type { ConversationSubmission, OutboxControl, OutboxEntry, PromptTextInput, StudioClient } from "@omp-studio/client-contract";
import { submitPromptWithImages } from "@omp-studio/client";
import { conversationAuthority, initializeConversationClient, onAuthorityRestored } from "../conversationWorkspace/client";
import { hostErrorMessage, waitReceipt } from "../hostError";
import type { ComposerDraftBook } from "./draftStore";
import type { ComposerSnapshot } from "./types";

type Delivery = {
  entry: OutboxEntry;
  snapshot?: ComposerSnapshot;
  bound?: (entry: OutboxEntry) => void;
  book?: ComposerDraftBook;
  local?: boolean;
};
const empty: readonly Delivery[] = [];

/** Projection of the Host's queue. Only transmission to the Host is serialized here. */
class Outbox {
  #items = new Map<string, Delivery>();
  #snapshot = empty;
  #subscribers = new Set<() => void>();
  #transfers = new Map<string, Promise<void>>();
  #target?: StudioClient;
  #unsubscribe?: () => void;
  subscribe = (listener: () => void) => {
    this.#subscribers.add(listener);
    return () => { this.#subscribers.delete(listener); };
  };
  read = () => this.#snapshot;
  #publish() {
    this.#snapshot = [...this.#items.values()];
    for (const listener of this.#subscribers) listener();
  }
  #receive = (entry: OutboxEntry) => {
    const item = this.#items.get(entry.id);
    if (entry.phase === "cancelled") {
      if (!item) return;
      this.#items.delete(entry.id);
      item.bound?.(entry);
      this.#publish();
      return;
    }
    if (item?.book && item.snapshot && entry.sessionId && entry.sessionId !== item.entry.sessionId && entry.phase !== "worktree") {
      item.book.set(entry.id, item.snapshot, { kind: "pending-prompt", promptSessionId: entry.sessionId,
        promptDraftId: entry.draftId, workspaceId: entry.workspaceId });
    }
    if (entry.phase === "submitted" || entry.phase === "removed") {
      if (!item) return;
      item.book?.deleteDraft(entry.id);
      this.#items.delete(entry.id);
    } else {
      this.#items.set(entry.id, { ...item, entry, local: false });
    }
    if (entry.sessionId && entry.phase !== "worktree" && entry.phase !== "removed") item?.bound?.(entry);
    this.#publish();
  };

  async connect(client: StudioClient) {
    const target = await conversationAuthority(client);
    if (this.#target === target) return target;
    const boot = await initializeConversationClient(target);
    if (!boot.conversationSubmit) return;
    if (this.#target !== target) {
      this.#unsubscribe?.();
      if (this.#target) {
        this.#items.clear();
        this.#publish();
      }
      this.#target = target;
      // Subscribe before reading the baseline. Events racing a slow read always win.
      let seen: Set<string> | undefined;
      const refresh = async () => {
        const changes = seen = new Set<string>();
        try {
          const rows = await target.query("conversation.outbox.get", {});
          if (this.#target !== target || changes !== seen) return;
          const ids = new Set(rows.map(row => row.id));
          for (const [id, item] of this.#items) {
            if (!item.local && !ids.has(id) && !changes.has(id)) this.#items.delete(id);
          }
          for (const row of rows) if (!changes.has(row.id)) this.#receive(row);
          this.#publish();
        } catch { /* The recovery copy remains available without a connection. */ }
        finally { if (seen === changes) seen = undefined; }
      };
      const off = target.subscribe({ scope: "all" }, event => {
        if (event.kind !== "conversation.outbox.changed") return;
        seen?.add(event.entry.id);
        this.#receive(event.entry);
      });
      const offRestore = onAuthorityRestored(target, () => void refresh());
      this.#unsubscribe = () => { off(); offRestore?.(); };
      void refresh();
    }
    return target;
  }

  submit(client: StudioClient, input: ConversationSubmission & { prompt: PromptTextInput }, snapshot: ComposerSnapshot,
    book: ComposerDraftBook, bound: (entry: OutboxEntry) => void, zh: boolean) {
    const { id, draftId, workspaceId, sessionId } = input;
    const scope = sessionId ?? draftId!;
    book.set(id, snapshot, { kind: "pending-prompt", promptSessionId: scope, promptDraftId: draftId, workspaceId,
      ...(input.create?.sessionKind && { sessionKind: input.create.sessionKind }) });
    const entry: OutboxEntry = { id, workspaceId, ...(sessionId && { sessionId }), ...(draftId && { draftId }), phase: "queued" };
    this.#items.set(id, { entry, snapshot, book, bound, local: true });
    this.#publish();
    const send = async () => {
      try {
        const blocked = [...this.#items.values()].some(item => item.local && item.entry.phase === "failed"
          && (item.entry.sessionId ?? item.entry.draftId) === scope);
        if (blocked) throw new Error(zh ? "前一条消息尚未确认，请手动恢复。" : "The previous message is unconfirmed. Restore manually.");
        const target = await this.connect(client);
        if (!target) throw new Error(zh ? "请升级 Host 后发送。消息已保留。" : "Upgrade the Host to send. Your message is saved.");
        if (input.literal && !(await initializeConversationClient(target)).literalPrompt) {
          throw new Error(zh ? "请升级 Host 后再作为正文发送。消息已保留。" : "Upgrade the Host to send as text. Your message is saved.");
        }
        if (input.worktree && !(await initializeConversationClient(target)).worktreeLaunch) {
          throw new Error(zh ? "请升级 Host 后再使用工作树选项。" : "Upgrade the Host to use worktree options.");
        }
        await book.flush();
        const receipt = await submitPromptWithImages(target, input.prompt, () => scope, zh, async prompt => {
          const handle = await target.command("conversation.submit", { ...input, prompt });
          return waitReceipt<OutboxEntry>(target, handle.requestId);
        }, "host");
        // A push event may have overtaken the acceptance receipt.
        if (this.#items.get(id)?.local) this.#receive(receipt);
      } catch (cause) {
        const item = this.#items.get(id);
        if (!item?.local) return;
        this.#items.set(id, { ...item, entry: { ...entry, phase: "failed",
          error: hostErrorMessage(cause, zh ? "消息未确认，请检查后恢复" : "Delivery unconfirmed. Check before restoring.") } });
        this.#publish();
      }
    };
    const transfer = (this.#transfers.get(scope) ?? Promise.resolve()).then(send);
    this.#transfers.set(scope, transfer);
    void transfer.finally(() => { if (this.#transfers.get(scope) === transfer) this.#transfers.delete(scope); });
  }

  async control(id: string, action: OutboxControl["action"]) {
    const item = this.#items.get(id);
    if (item?.local && action === "remove" && item.entry.phase === "failed") {
      const removed = { ...item.entry, phase: "removed" as const };
      this.#receive(removed);
      return removed;
    }
    if (!this.#target) return;
    const handle = await this.#target.command("conversation.outbox.control", { id, action });
    return waitReceipt<OutboxEntry>(this.#target, handle.requestId);
  }
}

const targets = new Map<string | null, Outbox>();
export function useOutbox(client: StudioClient, target: string | null, preview: boolean) {
  let store = targets.get(target);
  if (!store) { store = new Outbox(); targets.set(target, store); }
  const items = useSyncExternalStore(store.subscribe, store.read);
  useEffect(() => { if (!preview) void store.connect(client).catch(() => {}); }, [client, preview, store]);
  return { outbox: store, items: preview ? empty : items };
}
