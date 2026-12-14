import { setTimeout as delay } from "node:timers/promises";
import { desktopText } from "../desktop-language-shared.js";

/** A broken pipe says nothing about process liveness. Never signal an unverified PID. */
export function processAlive(pid: number): boolean {
  try { process.kill(pid, 0); return true; }
  catch (error) { return (error as NodeJS.ErrnoException).code !== "ESRCH"; }
}

export async function waitForHostExit(pid: number): Promise<void> {
  const deadline = performance.now() + 30_000;
  while (processAlive(pid)) {
    if (performance.now() >= deadline)
      throw new Error(desktopText("旧 Host 尚未退出，已推迟更新。", "Update deferred because the previous Host is still running."));
    await delay(40);
  }
}
