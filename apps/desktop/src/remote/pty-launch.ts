import { utilityProcess } from "electron";
import { fileURLToPath } from "node:url";
import type { PtyExitInfo, PtyProcess, PtySpawnOptions } from "../terminal-pty.js";
import { desktopText } from "../desktop-language-shared.js";

/** node-pty owns native handles. Isolate it from both Main and other sessions. */
export function startRemotePty(options: PtySpawnOptions): Promise<PtyProcess> {
  return new Promise((resolve, reject) => {
    const service = utilityProcess.fork(fileURLToPath(new URL("./pty-service.js", import.meta.url)), [], {
      serviceName: "Studio Remote Terminal", stdio: "ignore",
    });
    let data: ((text: string) => void) | undefined;
    let exit: ((info: PtyExitInfo) => void) | undefined;
    let ended = false;
    function finish(info: PtyExitInfo) {
      if (ended) return;
      ended = true;
      if (exit) exit(info);
      else reject(new Error(desktopText("远程终端未能启动", "The remote terminal could not start")));
    }
    service.once("spawn", () => service.postMessage(options));
    service.once("exit", code => finish({ exitCode: code }));
    service.on("message", message => {
      switch (message.kind) {
        case "error": reject(new Error(message.error)); break;
        case "exit": finish(message.info); break;
        case "data": data?.(message.text); break;
        case "ready":
          resolve({
            backend: "pty",
            onData(listener) { data = listener; }, onExit(listener) { exit = listener; },
            write: text => service.postMessage({ kind: "write", text }),
            resize: (cols, rows) => service.postMessage({ kind: "resize", cols, rows }),
            pause: () => service.postMessage({ kind: "pause" }),
            resume: () => service.postMessage({ kind: "resume" }),
            kill: () => service.postMessage({ kind: "kill" }),
          });
      }
    });
  });
}
