import { eventMatchesScope } from "@omp-studio/client";
import type { ClientBootstrap, ClientContextScope, ClientEvent, ClientTransport } from "@omp-studio/client-contract";
import type { SharedHostConnection } from "./client.js";
import { desktopText } from "../desktop-language-shared.js";

type Binding = { contextId: string; scope: ClientContextScope };

/** Keep the IPC view (and its window owner) stable. Only the authenticated
 * pipe knows the physical context ID. Never fall back to another view. */
export function logicalHostView(host: SharedHostConnection, initial?: Binding): ClientTransport {
  const listeners = new Set<(event: ClientEvent) => void>();
  const changes = new Set<(connected: boolean) => void>();
  let target = initial?.scope;
  let physical = initial?.contextId;
  let connected = true;
  let closed = false;
  let lifetime = new AbortController();
  let subscription: Promise<unknown> | undefined;
  let subscribedWithHistory = false;
  let wantsHistoryEvents = false;
  let rebinding: Promise<void> | undefined;
  const unavailable = () => new Error(desktopText("正在恢复与 Host 的连接。", "Reconnecting to the Host."));
  function observe(event: ClientEvent) {
    if (event.kind === "snapshot" && target) target = { ...target, sessionId: event.snapshot.sessionId };
    if (event.kind !== "command.receipt" || event.receipt.status !== "completed") return;
    const { commandName, result } = event.receipt;
    if (commandName === "workspace.open" || commandName === "workspace.pick" || commandName === "workspace.openPath") {
      const { activeWorkspaceId } = result as import("@omp-studio/client-contract").WorkspaceListReadModel;
      if (activeWorkspaceId && activeWorkspaceId !== target?.workspaceId) target = { workspaceId: activeWorkspaceId };
    }
  }
  const off = host.onEvent(event => {
    if (!connected || event.kind !== "host.event" || event.contextId !== (physical ?? "")) return;
    observe(event.event);
    for (const listener of listeners) listener(event.event);
  });
  function subscribe() {
    if (subscription && (!wantsHistoryEvents || subscribedWithHistory)) return subscription;
    subscribedWithHistory = wantsHistoryEvents;
    subscription = host.call(
      "subscribe",
      wantsHistoryEvents ? { historyEvents: true } : undefined,
      physical,
    );
    return subscription;
  }
  function notify(ready: boolean) {
    connected = ready;
    for (const listener of changes) listener(ready);
  }
  async function restore(signal: AbortSignal) {
    if (target) {
      const { contextId } = await host.call<Pick<Binding, "contextId">>("context.open", target);
      if (signal.aborted) {
        if (closed && signal === lifetime.signal) await host.call("context.close", undefined, contextId).catch(() => {});
        return;
      }
      physical = contextId;
    }
    if (listeners.size) await subscribe();
    // StudioClientImpl will acquire a new baseline on this same subscription.
    if (!signal.aborted) notify(true);
  }
  const unlink = host.onLink(ready => {
    if (!ready) {
      lifetime.abort();
      subscription = rebinding = physical = undefined;
      subscribedWithHistory = false;
      notify(false);
      return;
    }
    lifetime = new AbortController();
    rebinding = restore(lifetime.signal);
    // An unavailable project cannot delay unrelated contexts or the root.
    void rebinding.catch(() => {});
  });
  async function readable() {
    if (rebinding && !connected) await rebinding;
    if (closed || !connected) throw unavailable();
  }
  return {
    supportsContexts: true,
    onConnectionChange(listener) {
      changes.add(listener);
      return () => { changes.delete(listener); };
    },
    async openContext(scope) {
      await readable();
      const signal = lifetime.signal;
      const { contextId } = await host.call<Pick<Binding, "contextId">>("context.open", scope);
      if (signal.aborted) {
        if (closed && signal === lifetime.signal) await host.call("context.close", undefined, contextId).catch(() => {});
        throw unavailable();
      }
      return logicalHostView(host, { contextId, scope });
    },
    async bootstrap() {
      await readable();
      const signal = lifetime.signal;
      await subscribe();
      signal.throwIfAborted();
      const boot = await host.call<ClientBootstrap>("bootstrap", undefined, physical, signal);
      signal.throwIfAborted();
      const { workspaceId, sessionId } = boot.selected;
      if (workspaceId) target = { workspaceId, ...(sessionId && { sessionId }) };
      return boot;
    },
    async query(request, signal) {
      await readable();
      return host.call("query", request, physical, signal ? AbortSignal.any([signal, lifetime.signal]) : lifetime.signal);
    },
    command(request) {
      // A write may never wait across generations, even for a transient pipe failure.
      if (closed || !connected) return Promise.reject(unavailable());
      return host.call("command", request, physical);
    },
    subscribe(scope, listener, options) {
      if (options?.acceptHistoryChanged === true) wantsHistoryEvents = true;
      const selected = (event: ClientEvent) => {
        if (eventMatchesScope(event, scope)) listener(event);
      };
      listeners.add(selected);
      if (connected) void subscribe().catch(() => {});
      return () => { listeners.delete(selected); };
    },
    async close() {
      if (closed) return;
      closed = true;
      lifetime.abort();
      off();
      unlink();
      changes.clear();
      listeners.clear();
      if (physical) await host.call("context.close", undefined, physical);
    },
  };
}
