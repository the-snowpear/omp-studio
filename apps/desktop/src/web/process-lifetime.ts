import { setTimeout as delay } from "node:timers/promises";
import { windowsProcesses } from "../platform/windows-process.js";
import { desktopText } from "../desktop-language-shared.js";

/** A broken pipe says nothing about process liveness. Never signal an unverified PID. */
export function processAlive(pid: number): boolean {
  try { process.kill(pid, 0); return true; }
  catch (error) { return (error as NodeJS.ErrnoException).code !== "ESRCH"; }
}

/** On Windows the handle pins the process object even if its PID is later reused. */
export function watchProcess(pid: number) {
  const api = windowsProcesses;
  if (!api) return { alive: () => processAlive(pid), close() {} };
  const handle = api.watch(pid);
  return { alive: () => api.alive(handle), close: () => api.close(handle) };
}

export async function waitForHostExit(pid: number, watch = watchProcess(pid)): Promise<void> {
  try {
    await waitForExit(watch.alive);
  } finally { watch.close(); }
}

async function waitForExit(alive: () => boolean): Promise<void> {
  const deadline = performance.now() + 30_000;
  while (alive()) {
    if (performance.now() >= deadline)
      throw new Error(desktopText("旧 Host 尚未退出，已推迟更新。", "Update deferred because the previous Host is still running."));
    await delay(40);
  }
}
