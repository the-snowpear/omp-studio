import { modelConfigHasUnsavedChanges } from "../models/modelConfigState";
import { PLATFORM } from "../platform";
import { usePreviewMode } from "../preview/PreviewContext";
import { useI18n } from "../i18n";
import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type Dispatch, type ReactNode, type SetStateAction } from "react";
import { StudioClientImpl } from "@omp-studio/client";
import type { StudioClient, WorkspaceId, WorkspaceListReadModel } from "@omp-studio/client-contract";
import type { RemoteApi, RemoteTargetKind, WslInventory, RemoteInventory, RemoteConnectionProfile, RemoteCredentials } from "../../../desktop/src/remote/shared";
import { ModelGatewayProvider } from "./ModelGateway";
import { SshPasswordDialog } from "./SshPasswordDialog";
import { SshPreparationDialog } from "./SshPreparationDialog";
import { createRemoteTransport, type RemoteTransportState } from "./remoteTransport";

interface ExecutionTargetContextValue {
  kind: RemoteTargetKind | "local";
  wsl: WslInventory | undefined;
  refreshWsl(): void;
  localClient?: StudioClient;
  id: string | null;
  name: string;
  inventory: RemoteInventory;
  api: RemoteApi | undefined;
  inventoryError: string;
  syncRevision: number;
  syncError: string;
  /** Per-target workspace catalogs (null = local, string = remote profileId). */
  targetCatalogs: ReadonlyMap<string | null, WorkspaceListReadModel>;
  reportCatalog(targetId: string | null, model: WorkspaceListReadModel): void;
  forgetRemoteWorkspace(targetId: string, workspaceId: string): Promise<void>;
  refresh(): Promise<void>;
  connect(id: string): Promise<void>;
  cancelConnection(id: string): Promise<void>;
  select(id: string | null, workspaceId?: WorkspaceId): Promise<void>;
  openDirectory(): void;
  directoryRequest: number;
  memory: Map<string, unknown>;
}
const EMPTY_CATALOGS: ReadonlyMap<string | null, WorkspaceListReadModel> = new Map();
const Context = createContext<ExecutionTargetContextValue>({ id: null, kind: "local", wsl: undefined, refreshWsl() {}, name: "This computer", inventory: { profiles: [], statuses: [] }, api: undefined, inventoryError: "", syncRevision: 0, syncError: "", targetCatalogs: EMPTY_CATALOGS, reportCatalog() {}, forgetRemoteWorkspace: async () => {}, refresh: async () => {}, connect: async () => {}, cancelConnection: async () => {}, select: async () => {}, openDirectory: () => {}, directoryRequest: 0, memory: new Map() });
export function useExecutionTarget() { return useContext(Context); }
export async function registerRemoteWorkspaceDirectory(target: Pick<ExecutionTargetContextValue, "api" | "reportCatalog" | "select">, targetId: string, path: string) {
  const model = await target.api!.register(targetId, path);
  target.reportCatalog(targetId, model);
  await target.select(targetId, model.activeWorkspaceId);
}
export interface ConnectedTarget {
  readonly targetId: string | null;
  readonly client: StudioClient;
  readonly generation: number;
}
export interface ExecutionInventorySnapshot {
  readonly inventory: {
    readonly profiles: readonly Readonly<RemoteConnectionProfile>[];
    readonly statuses: readonly Readonly<RemoteInventory["statuses"][number]>[];
    readonly activeId?: string | null;
  };
  readonly targetCatalogs: ReadonlyMap<string | null, WorkspaceListReadModel>;
  readonly connected: readonly ConnectedTarget[];
}
export interface TargetRegistry {
  subscribeInventory(listener: () => void): () => void;
  getInventorySnapshot(): ExecutionInventorySnapshot;
  listConnectedTargets(): readonly ConnectedTarget[];
  existingClient(id: string | null): StudioClient | undefined;
  client(id: string | null): StudioClient;
  readyClient(id: string | null): Promise<StudioClient>;
  scope(id: string | null, memoryKey: string): ExecutionTargetContextValue;
}
const Registry = createContext<TargetRegistry | null>(null);
export function useExecutionTargets() {
  const value = useContext(Registry);
  if (!value) throw new Error("ExecutionTargets is required");
  return value;
}
export function ExecutionTargetScope({ id, memoryKey, onSelect, children }: { id: string | null; memoryKey: string; onSelect?: ExecutionTargetContextValue["select"]; children: ReactNode }) {
  const registry = useExecutionTargets();
  const value = registry.scope(id, memoryKey);
  const [directoryRequest, setDirectoryRequest] = useState(0);
  return <Context.Provider value={{ ...value, select: onSelect ?? value.select, directoryRequest, openDirectory: () => setDirectoryRequest(request => request + 1) }}>{children}</Context.Provider>;
}
export function useTargetMemory<T>(key: string, initial: () => T) {
  const { memory } = useExecutionTarget();
  const seed = useMemo(() => memory.has(key) ? memory.get(key) as T : initial(), [memory, key]);
  const [, refresh] = useState(0);
  const update = useCallback<Dispatch<SetStateAction<T>>>(action => {
    // A late callback still owns the document that created it, even after the
    // same view has switched to another document and back.
    const previous = memory.has(key) ? memory.get(key) as T : seed;
    const next = typeof action === "function" ? (action as (previous: T) => T)(previous) : action;
    memory.set(key, next);
    if (!Object.is(next, previous)) refresh(revision => revision + 1);
  }, [memory, key, seed]);
  return [memory.has(key) ? memory.get(key) as T : seed, update] as const;
}

export function ExecutionTargets({ client, children }: { client: StudioClient; children(client: StudioClient, key: string): ReactNode }) {
  const { resolvedLanguage, t } = useI18n();
  const zh = resolvedLanguage === "zh";
  const zhRef = useRef(zh);
  zhRef.current = zh;
  const text = useCallback((zhText: string, enText: string) => (zhRef.current ? zhText : enText), []);
  const api = globalThis.ompStudioRemote;
  const { preview } = usePreviewMode();
  const [wslInventory, setWslInventory] = useState<WslInventory>();
  const wslSequence = useRef(0);
  const discover = !preview && PLATFORM === "win32" ? api?.wslDistributions : undefined;
  const refreshWsl = useCallback(() => {
    if (!discover) return;
    const sequence = ++wslSequence.current;
    void discover().then(value => {
      if (sequence === wslSequence.current) setWslInventory(value);
    }, () => {
      if (sequence === wslSequence.current) setWslInventory(last => last ?? { available: false, distributions: [] });
    });
  }, [discover]);
  useEffect(() => { refreshWsl(); return () => { wslSequence.current++; }; }, [refreshWsl]);
  const [id, setId] = useState<string | null>(null);
  const [ready, setReady] = useState(!api);
  const [generation, setGeneration] = useState(0);
  const [rawInventory, setInventory] = useState<RemoteInventory>({ profiles: [], statuses: [] });
  const profilesRef = useRef(rawInventory.profiles);
  const noun = (targetId: string) => profilesRef.current.find(item => item.id === targetId)?.kind === "wsl" ? "WSL" : "SSH";
  const [inventoryError, setInventoryError] = useState("");
  const [directoryRequest, setDirectoryRequest] = useState(0);
  const [targetCatalogs, setTargetCatalogs] = useState<ReadonlyMap<string | null, WorkspaceListReadModel>>(() => new Map());
  const [passwordProfile, setPasswordProfile] = useState<RemoteConnectionProfile>();
  const passwordRequest = useRef<{ id: string; resolve(password: string | null): void } | undefined>(undefined);
  const connectionLock = useRef<{ id: string; token: symbol } | undefined>(undefined);
  const clients = useRef(new Map<string, StudioClientImpl>());
  const transports = useRef(new Map<string, RemoteTransportState>());
  const synchronizing = useRef(new Map<string, { revision: number; promise: Promise<void> }>());
  const memories = useRef(new Map<string, Map<string, unknown>>());
  const selecting = useRef(false);
  const refreshSequence = useRef(0);
  const initialized = useRef(false);
  const mounted = useRef(true);
  const memoryKey = id ?? "local";
  if (!memories.current.has(memoryKey)) memories.current.set(memoryKey, new Map());
  const memory = memories.current.get(memoryKey)!;
  const stateFor = useCallback((targetId: string) => {
    let state = transports.current.get(targetId);
    if (!state) { state = { available: false, generation: 0, revision: 0, synchronized: false, syncRevision: 0 }; transports.current.set(targetId, state); }
    return state;
  }, []);
  const clientFor = useCallback((targetId: string) => {
    let value = clients.current.get(targetId);
    if (!value) {
      const state = stateFor(targetId);
      value = new StudioClientImpl(createRemoteTransport(api!, targetId, state));
      clients.current.set(targetId, value);
      if (!state.available) value.transportLost(text(`${noun(targetId)} 尚未同步，暂停写操作`, `${noun(targetId)} not synchronized; write operations paused`));
    }
    return value;
  }, [api, stateFor]);
  const reportCatalog = useCallback((targetId: string | null, model: WorkspaceListReadModel) => {
    setTargetCatalogs((current) => {
      if (current.get(targetId) === model) return current;
      const next = new Map(current);
      next.set(targetId, model);
      return next;
    });
  }, []);

  const synchronize = useCallback(async (targetId: string, force = false) => {
    const state = stateFor(targetId);
    if (!state.available) throw new Error(text(`${noun(targetId)} 通道尚未恢复，请稍候或重新连接`, `${noun(targetId)} channel is still recovering; please wait or reconnect`));
    if (state.synchronized && !force) return;
    const revision = state.revision;
    const pending = synchronizing.current.get(targetId);
    if (pending?.revision === revision) return pending.promise;
    delete state.error;
    const targetClient = clientFor(targetId);
    state.synchronized = false;
    setInventory((value) => ({ ...value }));
    const run = Promise.resolve().then(async () => {
      try {
        await targetClient.bootstrap();
        if (!mounted.current || state.revision !== revision || !state.available) return;
        if (targetClient.getState().connection.resyncRequired) throw new Error(text("同步期间事件发生缺口，请重新同步", "An event gap occurred during sync; please resync"));
        state.synchronized = true;
        state.syncRevision++;
        if (typeof targetClient.query === "function") {
          void targetClient.query("projects.list", {}).then((model) => {
            if (mounted.current && state.revision === revision && state.available && model) {
              reportCatalog(targetId, model);
            }
          }).catch(() => {});
        }
      } catch (error) {
        if (mounted.current && state.revision === revision && state.available) {
          state.error = error instanceof Error ? error.message : text("无法同步远端状态", "Unable to sync remote state");
          targetClient.transportLost(text("远端状态同步失败，写操作仍暂停", "Remote state sync failed; write operations remain paused"));
        }
        throw error;
      } finally {
        if (mounted.current && state.revision === revision) setInventory((value) => ({ ...value }));
      }
    });
    const attempt = { revision, promise: run };
    synchronizing.current.set(targetId, attempt);
    try { await run; } finally { if (synchronizing.current.get(targetId) === attempt) synchronizing.current.delete(targetId); }
  }, [clientFor, reportCatalog, stateFor]);
  const adoptInventory = useCallback((next: RemoteInventory) => {
    profilesRef.current = next.profiles;
    for (const status of next.statuses) {
      const state = stateFor(status.id);
      const available = status.state === "connected";
      const nextGeneration = status.generation ?? 0;
      if (state.available !== available || state.generation !== nextGeneration) {
        state.revision++;
        state.synchronized = false;
        delete state.error;
        clients.current.get(status.id)?.transportLost(text(`${noun(status.id)} 连接已改变，命令结果未知，未自动重发`, `${noun(status.id)} connection changed; command outcome unknown and was not resent`));
      }
      state.available = available;
      state.generation = nextGeneration;
    }
    for (const [targetId, state] of transports.current) if (!next.profiles.some(profile => profile.id === targetId)) {
      state.available = false; state.revision++;
      void clients.current.get(targetId)?.close();
      clients.current.delete(targetId); transports.current.delete(targetId); memories.current.delete(targetId);
      setTargetCatalogs((current) => {
        if (!current.has(targetId)) return current;
        const copy = new Map(current);
        copy.delete(targetId);
        return copy;
      });
    }
    setInventory(next);
    setInventoryError("");
  }, [stateFor]);
  const refresh = useCallback(async () => {
    if (!api) return;
    const sequence = ++refreshSequence.current;
    let next: RemoteInventory;
    try { next = await api.list(); }
    catch (error) { if (mounted.current && sequence === refreshSequence.current) setInventoryError(error instanceof Error ? error.message : text("无法读取工作位置", "Unable to read execution targets")); throw error; }
    if (!mounted.current || sequence !== refreshSequence.current) return;
    adoptInventory(next);
    if (!initialized.current) {
      initialized.current = true;
      if (next.activeId) {
        clientFor(next.activeId);
        setId(next.activeId);
      }
      setReady(true);
    }
    await Promise.allSettled(next.statuses.filter(status => {
      const state = stateFor(status.id);
      return status.state === "connected" && !state.synchronized && (!preview || clients.current.has(status.id));
    }).map(status => synchronize(status.id)));
  }, [api, adoptInventory, clientFor, preview, stateFor, synchronize]);

  const forgetRemoteWorkspace = useCallback(async (targetId: string, workspaceId: string) => {
    if (!api?.forgetWorkspace) throw new Error(t("shell.forgetRemoteUpdateRequired"));
    await api.forgetWorkspace(targetId, workspaceId);
    await refresh();
  }, [api, refresh, t]);

  useEffect(() => {
    if (!api) return;
    const off = api.onChanged(() => { void refresh().catch(() => {}); });
    void refresh().catch(() => {});
    return off;
  }, [api, refresh]);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      refreshSequence.current++;
      passwordRequest.current?.resolve(null);
      const activeLock = connectionLock.current;
      connectionLock.current = undefined;
      if (activeLock) {
        void api?.disconnect(activeLock.id).catch(() => {});
      }
      for (const state of transports.current.values()) { state.available = false; state.revision++; state.synchronized = false; }
      for (const value of clients.current.values()) void value.close();
      clients.current.clear();
    };
  }, [api]);

  const finishPassword = useCallback((password: string | null) => {
    const pending = passwordRequest.current;
    passwordRequest.current = undefined;
    setPasswordProfile(undefined);
    pending?.resolve(password);
  }, []);
  const connect = useCallback(async (targetId: string) => {
    if (!api) throw new Error(text("远程连接需要桌面客户端", "Remote connections require the desktop app"));
    if (connectionLock.current) throw new Error(text("另一个连接正在准备中", "Another connection is already being prepared"));
    const token = Symbol();
    connectionLock.current = { id: targetId, token };
    let credentials: RemoteCredentials | undefined;
    try {
      let inventory = rawInventory;
      if (!inventory.profiles.some(value => value.id === targetId)) inventory = await api.list();
      if (connectionLock.current?.token !== token) throw new Error(text("连接已取消", "Connection cancelled"));
      const profile = inventory.profiles.find(value => value.id === targetId);
      if (!profile) throw new Error(text("工作位置不存在", "Execution target does not exist"));
      const status = inventory.statuses.find(value => value.id === targetId);
      if (status?.state === "connected") { await synchronize(targetId); return; }
      if (status && ["connecting", "awaiting-approval", "recovering", "degraded", "synchronizing"].includes(status.state)) throw new Error(text(`${noun(targetId)} 正在恢复或同步，请等待或取消`, `${noun(targetId)} is recovering or synchronizing. Wait or cancel.`));
      if (profile.authMode === "password") {
        let password = await new Promise<string | null>(resolve => {
          passwordRequest.current = { id: targetId, resolve };
          setPasswordProfile(profile);
        });
        if (password === null) throw new Error(text("连接已取消", "Connection cancelled"));
        credentials = { password };
        password = null;
      }
      if (connectionLock.current?.token !== token) throw new Error(text("连接已取消", "Connection cancelled"));
      const pending = api.connect(targetId, credentials);
      if (credentials) credentials.password = "";
      await pending;
      if (connectionLock.current?.token !== token) throw new Error(text("连接已取消", "Connection cancelled"));
      await refresh();
    } finally {
      if (credentials) credentials.password = "";
      if (connectionLock.current?.token === token) {
        connectionLock.current = undefined;
        finishPassword(null);
      }
    }
  }, [api, rawInventory, refresh, finishPassword, synchronize]);
  const cancelConnection = useCallback(async (targetId: string) => {
    if (connectionLock.current?.id === targetId) connectionLock.current = undefined;
    if (passwordRequest.current?.id === targetId) { finishPassword(null); return; }
    const state = stateFor(targetId);
    state.available = false; state.synchronized = false; state.revision++;
    clients.current.get(targetId)?.transportLost(text(`${noun(targetId)} 连接已取消，已发送命令未重发`, `${noun(targetId)} connection cancelled; in-flight commands were not resent`));
    await api?.disconnect(targetId);
    await refresh();
  }, [api, finishPassword, refresh, stateFor]);

  const select = useCallback(async (next: string | null) => {
    if (!api) return;
    if (selecting.current) throw new Error(text("正在切换工作位置，请稍候", "Switching workspace location, please wait"));
    if (next !== id && modelConfigHasUnsavedChanges()) throw new Error(text("请先保存或放弃模型配置更改，再切换工作位置", "Save or discard model configuration changes before switching workspace location"));
    selecting.current = true;
    try {
      if (next !== null) {
        await synchronize(next, true);
        if (!clientFor(next).getState().connection.selected?.workspaceId) throw new Error(text("请先选择远端项目目录", "Please select a remote project directory first"));
      }
      await api.select(next);
      if (next !== id) { setId(next); setGeneration(value => value + 1); }
    } finally { selecting.current = false; }
  }, [api, clientFor, id, synchronize]);
  const inventory = useMemo<RemoteInventory>(() => ({ ...rawInventory, statuses: rawInventory.statuses.map(status => {
    const state = transports.current.get(status.id);
    return status.state === "connected" && clients.current.has(status.id) && state && !state.synchronized
      ? { ...status, state: state.error ? "failed" as const : "synchronizing" as const, message: state.error ? (zh ? `状态同步失败：${state.error}` : `Status sync failed: ${state.error}`) : (zh ? `${noun(status.id)} 已连通，正在同步页面；写操作仍暂停` : `${noun(status.id)} connected, syncing pages; write operations remain paused`) }
      : status;
  }) }), [rawInventory, zh]);
  const profile = inventory.profiles.find(value => value.id === id);
  const syncRevision = id === null ? 0 : transports.current.get(id)?.syncRevision ?? 0;
  const syncError = id === null ? "" : transports.current.get(id)?.error ?? "";
  const kind: RemoteTargetKind | "local" = id === null ? "local" : profile?.kind ?? "ssh";
  // Ensure the local project list is populated even when the session starts directly on a remote target.
  useEffect(() => {
    if (preview || targetCatalogs.has(null) || typeof client.query !== "function") return;
    let active = true;
    void client.query("projects.list", {}).then((model) => {
      if (active && mounted.current && model) reportCatalog(null, model);
    }).catch(() => {});
    return () => { active = false; };
  }, [client, preview, reportCatalog, targetCatalogs]);
  const value = useMemo(() => ({ kind, wsl: discover ? wslInventory : undefined, refreshWsl, localClient: client, id, name: id === null ? (zh ? "此计算机" : "This computer") : profile?.name ?? "SSH", inventory, api, inventoryError, syncRevision, syncError, targetCatalogs, reportCatalog, forgetRemoteWorkspace, refresh, connect, cancelConnection, select, openDirectory: () => setDirectoryRequest(value => value + 1), directoryRequest, memory }), [client, id, kind, discover, wslInventory, refreshWsl, profile?.name, inventory, api, inventoryError, syncRevision, syncError, targetCatalogs, reportCatalog, forgetRemoteWorkspace, refresh, connect, cancelConnection, select, directoryRequest, memory, zh]);
  const preparing = rawInventory.statuses.find(status => ["connecting", "awaiting-approval", "synchronizing"].includes(status.state) && connectionLock.current?.id === status.id);
  const preparingProfile = preparing && rawInventory.profiles.find(profile => profile.id === preparing.id);
  const activeClient = id === null ? client : clientFor(id);
  // Retained registry consumers see only committed catalogs and synchronized
  // targets. Listing them never creates a client or changes the active target.
  const snapshot = useMemo<ExecutionInventorySnapshot>(() => {
    const connected: ConnectedTarget[] = [{ targetId: null, client, generation: 0 }];
    for (const status of inventory.statuses) {
      const remote = clients.current.get(status.id);
      if (remote && status.state === "connected" && transports.current.get(status.id)?.synchronized) {
        connected.push({ targetId: status.id, client: remote, generation: status.generation ?? 0 });
      }
    }
    return { inventory, targetCatalogs, connected };
  }, [client, inventory, targetCatalogs]);
  const committed = useRef(snapshot);
  const listeners = useRef(new Set<() => void>());
  useLayoutEffect(() => {
    if (committed.current === snapshot) return;
    committed.current = snapshot;
    for (const listener of listeners.current) listener();
  }, [snapshot]);
  const registry: TargetRegistry = {
    subscribeInventory: listener => {
      listeners.current.add(listener);
      return () => { listeners.current.delete(listener); };
    },
    getInventorySnapshot: () => committed.current,
    listConnectedTargets: () => committed.current.connected,
    existingClient: target => target === null ? client : clients.current.get(target),
    client: target => target === null ? client : clientFor(target),
    readyClient: async target => { if (target === null) return client; await synchronize(target); return clientFor(target); },
    scope: (target, key) => {
      const memoryKey = `${target ?? "local"}:document:${key}`;
      if (!memories.current.has(memoryKey)) memories.current.set(memoryKey, new Map());
      const state = target === null ? undefined : stateFor(target);
      const targetProfile = inventory.profiles.find(item => item.id === target);
      return { ...value, kind: target === null ? "local" : targetProfile?.kind ?? "ssh", id: target, name: target === null ? (zh ? "此计算机" : "This computer") : targetProfile?.name ?? "SSH",
        memory: memories.current.get(memoryKey)!, syncRevision: state?.syncRevision ?? 0, syncError: state?.error ?? "" };
    },
  };
  return <Registry.Provider value={registry}><Context.Provider value={value}>
    <ModelGatewayProvider api={api} statuses={rawInventory.statuses} client={key => clients.current.get(key)}
      prompt={preparing?.gatewayPrompt && !passwordProfile ? preparingProfile : undefined}>
    {ready ? children(activeClient, `${id ?? "local"}:${generation}`) : <div className="empty" role="status"><p>{inventoryError || (zh ? "正在恢复工作位置…" : "Restoring workspace location…")}</p>{inventoryError ? <button className="btn outline" onClick={() => globalThis.location.reload()}>{zh ? "重新加载" : "Reload"}</button> : null}</div>}
    {passwordProfile ? <SshPasswordDialog profile={passwordProfile} onSubmit={finishPassword} onCancel={() => finishPassword(null)} /> : null}
    {preparing && !preparing.gatewayPrompt && preparingProfile && !passwordProfile ? <SshPreparationDialog profile={preparingProfile} status={preparing} onApprove={() => { void api?.approveDeployment(preparing.id).catch(() => {}); }} onCancel={() => { void cancelConnection(preparing.id).catch(() => {}); }} /> : null}
    </ModelGatewayProvider>
  </Context.Provider></Registry.Provider>;
}
