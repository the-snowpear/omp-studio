import { connectTcp } from "./network-proxy.js";
import { NetworkStreams } from "./network-stream.js";
import { localNetworkConnect } from "./local-network.js";
import { GatewayAttachment } from "./gateway-attachment.js";
import type { LocalCredentialVault } from "./local-vault.js";
import type { LiveRemote, RemoteConnectionManager } from "./manager.js";
import type { RemoteConnectionStatus } from "./shared.js";
import { RemoteConnectionError } from "./errors.js";
import type { MemoryCredentialStore } from "../memory-credentials.js";
import type { TimeTravelService } from "../time-travel-service.js";
import { desktopText } from "../desktop-language-shared.js";

export async function connectRemoteServices(manager: RemoteConnectionManager, id: string, remote: LiveRemote, signal: AbortSignal, report: (patch: Partial<RemoteConnectionStatus>) => void, vault: LocalCredentialVault, resolveProxy: (url: string) => Promise<string>, memoryCredentials?: MemoryCredentialStore, timeTravel?: TimeTravelService): Promise<() => void> {
  const profile = manager.profile(id);
  const transport = await manager.services.attachRemote(profile, remote.environment, remote, signal, manager.authentication(id), remote.attachment, true);
  const models = new GatewayAttachment(profile, remote.transport.hello, vault, manager.gatewayDecisions, remote.transport.peer, report, manager.existingProfile(id));
  const unbind = manager.bindGateway(id, models);
  let closed = false;
  const streams = new NetworkStreams(transport.peer, async (destination, stream) => {
    if (destination.service === "model-gateway") return models.accept(destination, stream);
    if (destination.service === "broker") { const endpoint = new URL((await models.broker()).url); return connectTcp(endpoint.hostname, Number(endpoint.port || 80)); }
    return localNetworkConnect(destination, profile.localProxyUrl, resolveProxy);
  });
  const offRoute = transport.peer.onEvent(event => {
    const value = event as { channel?: string; route?: "remote" | "local" };
    if (value?.channel === "network-route" && value.route) report({ networkRoute: value.route, networkMessage: value.route === "local" ? desktopText("正在通过本机联网", "Routing network via local machine") : desktopText("正在通过远端联网", "Routing network via remote machine") });
  });
  let memorySync = Promise.resolve();
  let timeTravelSync = Promise.resolve();
  const supportsTimeTravel = remote.transport.hello?.capabilities?.includes("timeTravel.settings") === true;
  const synchronizeTimeTravel = () => {
    report({ timeTravelSync: "pending" });
    timeTravelSync = timeTravelSync.catch(() => {}).then(async () => {
      if (closed || !timeTravel) return;
      await remote.transport.peer.request("timeTravel.settings.sync", await timeTravel.settings());
      if (!closed) report({ timeTravelSync: "synced" });
    }).catch(() => { if (!closed) report({ timeTravelSync: "error" }); });
    return timeTravelSync;
  };
  const offTimeTravel = supportsTimeTravel ? timeTravel?.subscribe(synchronizeTimeTravel) : undefined;
  const synchronizeMemory = async () => {
    if (!closed && memoryCredentials && remote.transport.hello?.capabilities?.includes("memory.credentials")) {
      await remote.transport.peer.request("memory.credentials.replace", await memoryCredentials.list(`ssh:${id}`));
    }
  };
  const offMemory = memoryCredentials?.subscribe(target => {
    if (target === `ssh:${id}`) memorySync = memorySync.catch(() => {}).then(synchronizeMemory).catch(() => { if (!closed) report({ networkMessage: desktopText("Hindsight 凭据同步失败，请重新连接", "Failed to sync Hindsight credentials; please reconnect") }); });
  });
  const dispose = () => {
    if (closed) return;
    closed = true;
    signal.removeEventListener("abort", dispose);
    unbind();
    models.close();
    offTimeTravel?.();
    offMemory?.();
    offRoute();
    streams.close();
    void transport.close();
  };
  signal.addEventListener("abort", dispose, { once:true });
  remote.transport.peer.onClose(dispose);
  transport.onDisconnect(() => {
    if (!closed) remote.transport.peer.close(new RemoteConnectionError("network",
      desktopText("本机联网通道已断开，需要重新同步", "Local network channel disconnected. Resynchronization is required.")));
  });
  try {
    signal.throwIfAborted();
    await models.start(remote.interactive === true);
    if (timeTravel && supportsTimeTravel) await synchronizeTimeTravel();
    else if (timeTravel) report({ timeTravelSync: "unsupported" });
    await synchronizeMemory().catch(() => { report({ networkMessage: desktopText("Hindsight 凭据同步失败，请检查加密存储", "Failed to sync Hindsight credentials; please check encrypted storage") }); });
    return dispose;
  } catch (error) {
    dispose();
    throw error;
  }
}
