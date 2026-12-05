/**
 * Renderer 请求一次进程内存采样（Main-only；preload 不得 import）。
 *
 * Electron-free：`app.getAppMetrics()` 由调用方注入，headless 测试不必加载 Electron。
 * 投影逻辑（去掉 pid / 路径、按工作集排序）在 `chrome-metrics-shared.ts` 里，
 * preload 与测试共用。
 */

import {
  CHROME_METRICS_CHANNELS,
  parseChromeMetricsPayload,
  projectProcessMemory,
  type ProcessMemorySample,
  type AppProcessMetric,
} from "./chrome-metrics-shared.js";

export interface ChromeMetricsSender {
  isDestroyed(): boolean;
  getURL(): string;
}

export interface ChromeMetricsIpcMain {
  handle(
    channel: string,
    listener: (event: { sender: ChromeMetricsSender }, payload?: unknown) => unknown,
  ): void;
  removeHandler(channel: string): void;
}

export interface ChromeMetricsActions {
  /** `app.getAppMetrics()`。返回值只被投影，不会原样外传。 */
  appMetrics(): readonly AppProcessMetric[];
  readonly platform?: string;
  privateWorkingSets?(pids: readonly number[]): Promise<ReadonlyMap<number, number>>;
  now(): Date;
}

export interface ChromeMetricsIpcOptions {
  readonly ipcMain: ChromeMetricsIpcMain;
  readonly isTrustedSender: (sender: ChromeMetricsSender) => boolean;
  readonly actions: ChromeMetricsActions;
}

export interface ChromeMetricsIpcHandle {
  dispose(): void;
}

export function registerChromeMetricsIpc(options: ChromeMetricsIpcOptions): ChromeMetricsIpcHandle {
  let pending: Promise<ProcessMemorySample | null> | undefined;
  const sample = async (): Promise<ProcessMemorySample | null> => {
    try {
      const metrics = options.actions.appMetrics();
      const platform = options.actions.platform;
      const pids = metrics.flatMap(entry => entry.pid === undefined ? [] : [entry.pid]);
      const privateWorkingSets = platform === "win32" && options.actions.privateWorkingSets
        ? await options.actions.privateWorkingSets(pids)
        : undefined;
      return projectProcessMemory(metrics, options.actions.now().toISOString(), {
        ...(platform === undefined ? {} : { platform }),
        ...(privateWorkingSets === undefined ? {} : { privateWorkingSets }),
      });
    } catch {
      return null;
    }
  };
  options.ipcMain.handle(CHROME_METRICS_CHANNELS.sample, (event, payload) => {
    const sender = event.sender;
    if (sender.isDestroyed() || !options.isTrustedSender(sender)) return null;
    if (!parseChromeMetricsPayload(payload)) return null;
    // Multiple Studio windows share one in-flight OS probe.
    return pending ??= sample().finally(() => { pending = undefined; });
  });
  return {
    dispose() {
      options.ipcMain.removeHandler(CHROME_METRICS_CHANNELS.sample);
    },
  };
}
