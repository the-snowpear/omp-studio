import { IpcReads } from "../ipc-reads.js";
import { randomUUID } from "node:crypto";
import type { ClientContextScope, ClientEvent, ClientQueryRequest, ClientTransport, CommandName } from "@omp-studio/client-contract";
import { toClientError } from "@omp-studio/host-client-api";
import { parseClientCommandRequest, parseClientQueryRequest } from "@omp-studio/transport-desktop";
import { listWslDistributions } from "./wsl.js";
import { REMOTE_CHANNELS, remoteWorkspaceName, type RemoteConnectionProfile, type RemoteCredentials, type GatewaySelection } from "./shared.js";
import type { LiveRemote, RemoteConnectionManager } from "./manager.js";
import { RemoteOperationError } from "./wire.js";
import { desktopText, onDesktopLanguageChange } from "../desktop-language-shared.js";

interface Sender { getURL(): string; isDestroyed(): boolean; send(channel: string, payload: unknown): void; }
interface Ipc { handle(channel: string, listener: (event: { sender: Sender }, ...args: unknown[]) => unknown): void; removeHandler(channel: string): void; }
const WORKSPACE_CATALOG_COMMANDS = new Set<CommandName>([
  "workspace.open", "workspace.openPath", "workspace.remove", "workspace.move", "workspace.forgetUnavailable",
]);

export function registerRemoteIpc(options: { ipc: Ipc; manager: RemoteConnectionManager; isTrusted(sender: Sender): boolean; confirmDeployment?(profile: RemoteConnectionProfile): Promise<boolean>; installRuntime(id: string): Promise<{ installed: boolean }> }): { cancelPending(): Promise<void>; dispose(): void } {
  const { ipc, manager } = options;
  let disposed = false;
  const senders = new Set<Sender>();
  const contexts = new Map<string, { id: string; generation: number; transport: ClientTransport; off: () => void }>();
  const pruneContexts = (onlyId?: string): void => {
    for (const [contextId, entry] of contexts) {
      if (onlyId !== undefined && entry.id !== onlyId) continue;
      let alive = false;
      if (typeof manager.get === "function") {
        try {
          const remote = manager.get(entry.id);
          alive = remote.generation === entry.generation;
        } catch {
          alive = false;
        }
      }
      if (!alive) {
        contexts.delete(contextId);
        entry.off();
        void entry.transport.close().catch(() => {});
      }
    }
  };
  const target = (id: string, contextId?: unknown) => {
    const remote = manager.get(id);
    if (contextId === undefined) return remote.transport;
    const entry = contexts.get(String(contextId));
    if (!entry || entry.id !== id || entry.generation !== remote.generation) throw new Error("Conversation context needs reconnection");
    return entry.transport;
  };
  const connecting = new Map<string, { controller: AbortController; clearCredentials(): void }>();
  const reads = new IpcReads();
  const forSender = (channel: string, action: (sender: Sender, ...args: unknown[]) => unknown): void => {
    ipc.handle(channel, (event, ...args) => {
      if (disposed || event.sender.isDestroyed() || !options.isTrusted(event.sender)) throw new Error("Untrusted remote workspace client");
      senders.add(event.sender);
      return action(event.sender, ...args);
    });
  };
  const handle = (channel: string, action: (...args: unknown[]) => unknown) =>
    forSender(channel, (_sender, ...args) => action(...args));
  const idOf = (id: unknown): string => { if (typeof id !== "string" || !id.trim()) throw new Error("Connection identity is required"); return id; };
  type RemoteAction<T> = (remote: LiveRemote, assertCurrent: () => void) => Promise<T>;
  const read = async <T>(id: unknown, action: RemoteAction<T>): Promise<T> => {
    const target = idOf(id);
    const remote = manager.get(target);
    const generation = remote.generation;
    const assertCurrent = () => {
      if (disposed || manager.get(target) !== remote || remote.generation !== generation) throw new Error(desktopText("工作位置的连接已改变，请重新同步", "The execution target connection changed. Please synchronize again."));
    };
    const result = await action(remote, assertCurrent);
    assertCurrent();
    return result;
  };
  // Serialize reads and bookmark writes per target so a late catalog cannot overwrite a newer update.
  const catalogUpdates = new Map<string, Promise<unknown>>();
  const queueCatalog = <T>(id: string, action: () => Promise<T>): Promise<T> => {
    const pending = Promise.resolve(catalogUpdates.get(id)).catch(() => {}).then(action);
    catalogUpdates.set(id, pending);
    return pending.finally(() => {
      if (catalogUpdates.get(id) === pending) catalogUpdates.delete(id);
    });
  };
  const updateCatalog = <T>(id: string, action: RemoteAction<T>): Promise<T> => read(id, (remote, assertCurrent) => queueCatalog(id, () => {
    assertCurrent();
    return action(remote, assertCurrent);
  }));
  const queryWorkspaces = (id: string, request: ClientQueryRequest<"projects.list"> = { queryName: "projects.list", input: {} }, contextId?: unknown) =>
    updateCatalog(id, async (_remote, assertCurrent) => {
      const response = await target(id, contextId).query(request);
      assertCurrent();
      if (response.ok) await manager.syncWorkspaces(id, response.result);
      return response;
    });
  const cancelPending = async (): Promise<void> => {
    for (const attempt of connecting.values()) { attempt.controller.abort(); attempt.clearCredentials(); }
    connecting.clear();
    for (const sender of senders) reads.dispose(sender);
    senders.clear();
    for (const entry of contexts.values()) { entry.off(); await entry.transport.close().catch(() => {}); }
    contexts.clear();
    await manager.cancelPending();
  };
  handle(REMOTE_CHANNELS.wslDistributions, listWslDistributions);
  handle(REMOTE_CHANNELS.ensureWsl, distro => manager.ensureWsl(String(distro)));
  handle(REMOTE_CHANNELS.gatewayCandidates, id => manager.gatewayCandidates(idOf(id)));
  handle(REMOTE_CHANNELS.gatewayDecide, (id, selection) => manager.gatewayDecide(idOf(id), selection as GatewaySelection));
  handle(REMOTE_CHANNELS.list, () => manager.list());
  handle(REMOTE_CHANNELS.save, profile => manager.save(profile as Omit<RemoteConnectionProfile, "id"> & { id?: string }));
  handle(REMOTE_CHANNELS.remove, async id => {
    const target = idOf(id);
    try { return await manager.remove(target); }
    finally { pruneContexts(target); }
  });
  handle(REMOTE_CHANNELS.connect, async (id, input) => {
    const credentials = input as RemoteCredentials | undefined;
    const target = idOf(id);
    if (connecting.has(target)) { if (credentials) credentials.password = ""; throw new Error(desktopText("此连接正在准备中", "This connection is still being prepared")); }
    const attempt = { controller: new AbortController(), clearCredentials: () => { if (credentials) credentials.password = ""; } };
    connecting.set(target, attempt);
    let stopWaiting: (() => void) | undefined;
    try {
      await manager.list();
      attempt.controller.signal.throwIfAborted();
      const cancelled = new Promise<false>(resolve => {
        const onAbort = () => resolve(false);
        attempt.controller.signal.addEventListener("abort", onAbort, { once: true });
        stopWaiting = () => attempt.controller.signal.removeEventListener("abort", onAbort);
      });
      const confirmed = options.confirmDeployment ? await Promise.race([options.confirmDeployment(manager.profile(target)), cancelled]) : true;
      if (!confirmed || attempt.controller.signal.aborted || disposed) throw new Error(desktopText("连接已取消", "Connection cancelled"));
      await manager.connect(target, credentials, attempt.controller.signal, true);
    } finally {
      stopWaiting?.();
      if (connecting.get(target) === attempt) connecting.delete(target);
      if (credentials && typeof credentials === "object") credentials.password = "";
    }
  });
  handle(REMOTE_CHANNELS.installRuntime, id => options.installRuntime(idOf(id)));
  handle(REMOTE_CHANNELS.approve, id => manager.approveDeployment(idOf(id)));
  handle(REMOTE_CHANNELS.retryNetwork, id => read(id, remote => remote.transport.peer.request("network.reset")));
  handle(REMOTE_CHANNELS.disconnect, async id => {
    const target = idOf(id);
    const attempt = connecting.get(target);
    if (attempt) { attempt.controller.abort(); attempt.clearCredentials(); }
    try { return await manager.disconnect(target); }
    finally { pruneContexts(target); }
  });
  handle(REMOTE_CHANNELS.select, id => manager.select(id === null ? null : idOf(id)));
  handle(REMOTE_CHANNELS.openContext, async (id, scope) => {
    const name = idOf(id), remote = manager.get(name), generation = remote.generation;
    const transport = await remote.transport.openContext(scope as ClientContextScope);
    if (disposed || manager.get(name) !== remote || remote.generation !== generation) { await transport.close(); throw new Error(desktopText("打开对话时连接已改变", "Connection changed while opening the conversation")); }
    const contextId = randomUUID();
    const off = transport.subscribe({ scope: "all" }, event => forwardEvent({ id: name, generation, contextId, event }));
    contexts.set(contextId, { id: name, generation, transport, off }); return contextId;
  });
  handle(REMOTE_CHANNELS.closeContext, async (id, contextId) => {
    const entry = contexts.get(String(contextId)); if (!entry || entry.id !== idOf(id)) return;
    contexts.delete(String(contextId)); entry.off(); await entry.transport.close();
  });
  handle(REMOTE_CHANNELS.bootstrap, (id, contextId) => read(id, async () => {
    const name = idOf(id);
    const bootstrap = await target(name, contextId).bootstrap();
    const wsl = typeof manager.profile === "function" && manager.profile(name).kind === "wsl";
    const surface = bootstrap.surface && typeof bootstrap.surface === "object" ? bootstrap.surface : undefined;
    return {
      ...bootstrap,
      surface: {
        previewInput: false,
        ...surface,
        terminalAttach: true,
        fileReveal: wsl,
        openExternal: true,
      },
    };
  }));
  forSender(REMOTE_CHANNELS.cancelQuery, (sender, id) => reads.cancel(sender, id));
  forSender(REMOTE_CHANNELS.query, (sender, id, request, contextId, readId) => {
    const name = idOf(id);
    const query = parseClientQueryRequest(request);
    if (query.queryName === "projects.list") return queryWorkspaces(name, query as ClientQueryRequest<"projects.list">, contextId);
    return reads.run(sender, readId, signal => read(name, () => target(name, contextId).query(query, signal)));
  });
  handle(REMOTE_CHANNELS.command, async (id: unknown, request: unknown, contextId: unknown) => {
    const name = idOf(id);
    manager.assertWritable(name);
    const transport = target(name, contextId);
    const command = parseClientCommandRequest(request);
    try { return { ok: true, accepted: await transport.command(command) }; }
    catch (error) {
      // Send a plain ClientError. Structured cloning an Error drops its custom code and reason.
      if (error instanceof RemoteOperationError) return { ok: false, error: toClientError(error, "UNAVAILABLE") };
      const message = error instanceof Error ? error.message : desktopText("命令结果未知；未自动重发，请重新连接核对", "Command outcome is unknown; it was not resent — reconnect to verify");
      return { ok: false, error: { code: "OUTCOME_UNKNOWN", message } };
    }
  });
  handle(REMOTE_CHANNELS.directories, (id, path) => read(id, remote => remote.transport.peer.request("directories", typeof path === "string" ? { path } : {})));
  handle(REMOTE_CHANNELS.register, async (id, path, name) => {
    if (typeof path !== "string" || !path) throw new Error(desktopText("远端目录不能为空", "Remote directory cannot be empty"));
    const target = idOf(id);
    return updateCatalog(target, async (remote, assertCurrent) => {
      manager.assertWritable(target);
      const result = await remote.transport.registerWorkspace(path, remoteWorkspaceName(name));
      assertCurrent();
      await Promise.all([manager.rememberDirectory(target, path), manager.syncWorkspaces(target, result)]);
      return result;
    });
  });
  handle(REMOTE_CHANNELS.forgetWorkspace, async (id, workspaceId) => {
    const target = idOf(id);
    if (typeof workspaceId !== "string" || !workspaceId.trim()) throw new Error(desktopText("项目标识不能为空", "Workspace identity is required"));
    await queueCatalog(target, () => manager.forgetWorkspace(target, workspaceId));
  });
  const emit = (channel: string, payload: unknown): void => { for (const sender of senders) { if (sender.isDestroyed()) senders.delete(sender); else sender.send(channel, payload); } };
  const forwardEvent = (envelope: { id: string; generation: number; contextId?: string; event: ClientEvent }): void => {
    const { id, event } = envelope;
    if (event.kind === "command.receipt" && event.receipt.status === "completed" && WORKSPACE_CATALOG_COMMANDS.has(event.receipt.commandName)) {
      // A replayed receipt may contain an old catalog. Read the current one.
      void queryWorkspaces(id).catch(() => {});
    }
    emit(REMOTE_CHANNELS.event, envelope);
  };
  const offEvent = manager.onEvent(forwardEvent);
  const offChanged = manager.onChanged(() => { pruneContexts(); emit(REMOTE_CHANNELS.changed, {}); });
  const offLanguage = onDesktopLanguageChange(() => emit(REMOTE_CHANNELS.changed, {}));
  return { cancelPending, dispose() {
    disposed = true;
    void cancelPending().catch(() => {});
    offEvent(); offChanged(); offLanguage();
    for (const channel of Object.values(REMOTE_CHANNELS)) if (channel !== REMOTE_CHANNELS.event && channel !== REMOTE_CHANNELS.changed) ipc.removeHandler(channel);
  } };
}
