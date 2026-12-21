import type { StudioClient } from "@omp-studio/client-contract";
import type { StudioClientImpl } from "@omp-studio/client";
import { onAuthorityReset } from "../conversationWorkspace/projectReads";
import { inspectFileBackend, type DocumentFileInfo, type FileBackendTarget } from "./fileBackend";

type Client = StudioClient & Partial<Pick<StudioClientImpl, "getState" | "onState" | "currentBootstrap">>;
type Listener = () => void;
type Connection = {
  stamp: string; generation: number; listeners: Set<Listener>; stop?: () => void;
  opening: Map<string, Promise<DocumentFileInfo>>;
};
const connections = new WeakMap<Client, Connection>();
let generation = 0;
function stamp(client: Client) {
  const connection = client.getState?.()?.connection;
  const boot = client.currentBootstrap?.();
  if (connection?.resyncRequired || connection?.phase === "closed" || connection?.phase === "initial") return "";
  return JSON.stringify([boot?.fileInstallationId, connection?.authorityId ?? boot?.authority.authorityId,
    connection?.authorityEpoch ?? boot?.authority.authorityEpoch]);
}
function connectionFor(client: Client): Connection {
  const entry = connections.get(client);
  if (entry) {
    // A restored placeholder can be created before the client has a bootstrap or a state listener.
    if (!entry.stop) advance(client, entry);
    return entry;
  }
  const connection = { stamp: stamp(client), generation: ++generation, listeners: new Set<Listener>(), opening: new Map() };
  connections.set(client, connection);
  return connection;
}

function advance(client: Client, connection: Connection) {
  const current = stamp(client);
  if (current === connection.stamp) return;
  connection.stamp = current;
  connection.generation = ++generation;
  connection.opening.clear();
  for (const listener of connection.listeners) listener();
}

export function installationKey(target: string | null, id?: string) {
  return target !== null ? (id && "target:" + id) : globalThis.OMP_STUDIO_WEB_ENTRY ? (id && "web:" + id) : "desktop";
}

export function fileConnection(client: Client, target: string | null) {
  const connection = connectionFor(client);
  const installation = installationKey(target, client.currentBootstrap?.()?.fileInstallationId);
  return {
    generation: connection.generation,
    available: !!connection.stamp,
    installation,
    // No persisted association can be inferred from a legacy Host or a network address.
    key: installation || "connection:" + connection.generation,
  };
}

/** One connection observer per root client. A lost authority immediately invalidates all outstanding reads. */
export function watchFileConnection(client: Client, listener: Listener) {
  const connection = connectionFor(client);
  connection.listeners.add(listener);
  if (!connection.stop) {
    const changed = () => advance(client, connection);
    const offState = client.onState?.(changed);
    const offReset = client.onState && typeof client.subscribe === "function" ? onAuthorityReset(client, changed) : undefined;
    connection.stop = () => { offState?.(); offReset?.(); };
  }
  return () => {
    connection.listeners.delete(listener);
    if (!connection.listeners.size) {
      connection.stop?.();
      delete connection.stop;
      connections.delete(client);
    }
  };
}

export function inspectForOpen(client: Client, file: FileBackendTarget) {
  const { opening } = connectionFor(client);
  const key = JSON.stringify([file.source, file.workspaceId, file.path]);
  const existing = opening.get(key);
  if (existing) return existing;
  const task = inspectFileBackend(client, file).finally(() => {
    if (opening.get(key) === task) opening.delete(key);
  });
  opening.set(key, task);
  return task;
}
