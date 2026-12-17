import { randomBytes } from "node:crypto";
import { homedir } from "node:os";
import type { PtyProcess, PtySpawnOptions, TerminalSessionListeners } from "../terminal-pty.js";
import { TerminalOutputBatcher } from "../terminal-batch.js";
import { TERMINAL_MAX_SESSIONS, type TerminalSessionInfo, type TerminalSize, type TerminalCommand } from "../terminal-shared.js";
import { commandArguments } from "../terminal-command.js";
import { type RemotePlatform } from "./platform.js";
import type { RemoteConnectionManager } from "./manager.js";
import { remoteSpawn } from "./channel.js";
import { desktopText } from "../desktop-language-shared.js";
import { targetNoun } from "./shared.js";

export function remoteTerminalCommand(platform: RemotePlatform, path: string, command?: TerminalCommand): string {
  const args = command ? commandArguments(command) : undefined;
  if (platform === "win32") {
    let script = `$ErrorActionPreference='Stop'; try { Set-Location -LiteralPath '${path.replaceAll("'", "''")}' } catch { [Console]::Error.WriteLine($_); exit 1 }`;
    if (command && args) {
      const executable = command.shell === "powershell" ? `(Get-Command pwsh.exe,powershell.exe -ErrorAction SilentlyContinue | Select-Object -First 1).Source`
        : command.shell === "zsh" ? `(Get-Command zsh.exe -ErrorAction Stop).Source`
        : `(Join-Path (Split-Path (Split-Path (Get-Command git.exe -ErrorAction Stop).Source)) 'bin\\${command.shell}.exe')`;
      script += `; & ${executable} ${args.map(arg => `'${arg.replaceAll("'", "''")}'`).join(" ")}; exit $LASTEXITCODE`;
    }
    return `"powershell.exe -NoLogo ${command ? "" : "-NoExit "}-EncodedCommand ${Buffer.from(script, "utf16le").toString("base64")}"`;
  }
  if (command && args) return `cd '${path.replaceAll("'", "'\\''")}' && exec ${command.shell === "powershell" ? "pwsh" : command.shell} ${args.map(arg => `'${arg.replaceAll("'", "'\\''")}'`).join(" ")}`;
  return `cd '${path.replaceAll("'", "'\\''")}' && exec "\${SHELL:-/bin/sh}" -l`;
}

interface RemoteSession {
  readonly windowId: number;
  readonly targetId: string;
  readonly process: PtyProcess;
  readonly listeners: TerminalSessionListeners;
  ended: boolean;
  cancelAuthentication(): void;
}

export class RemoteTerminalManager {
  readonly #sessions = new Map<string, RemoteSession>();
  readonly #pending = new Map<number, number>();
  readonly #windowEpochs = new Map<number, number>();
  /** Same batching/flow-control path as the local shell (`terminal-batch.ts`). */
  readonly #batcher = new TerminalOutputBatcher({
    sink: {
      send: (id, data, bytes) => {
        this.#sessions.get(id)?.listeners.onData({ id, data, bytes });
      },
      pauseSource: (id, paused) => {
        const process = this.#sessions.get(id)?.process;
        if (paused) process?.pause?.();
        else process?.resume?.();
      },
      release: (id) => {
        this.#sessions.delete(id);
      },
    },
  });
  #closed = false;

  constructor(readonly connections: RemoteConnectionManager, readonly pty: { spawn(options: PtySpawnOptions): PtyProcess | Promise<PtyProcess> }) {}

  async create(
    windowId: number,
    targetId: string,
    workspaceId: string,
    size: TerminalSize & { readonly flowControl?: boolean; readonly command?: TerminalCommand },
    listeners: TerminalSessionListeners,
  ): Promise<TerminalSessionInfo> {
    if (this.#closed) throw new Error("Terminal manager is closed");
    this.connections.assertWritable(targetId);
    const count = [...this.#sessions.values()].filter(value => value.windowId === windowId && !value.ended).length + (this.#pending.get(windowId) ?? 0);
    if (count >= TERMINAL_MAX_SESSIONS) throw new Error(desktopText("远程终端数量已达上限", "Remote terminal limit reached"));
    const epoch = this.#windowEpochs.get(windowId) ?? 0;
    this.#pending.set(windowId, (this.#pending.get(windowId) ?? 0) + 1);
    try {
      const remote = this.connections.get(targetId);
      const profile = this.connections.profile(targetId);
      const { path } = await remote.transport.peer.request<{ path: string }>("workspace.path", { workspaceId });
      if (this.#closed || epoch !== (this.#windowEpochs.get(windowId) ?? 0)) throw new Error("Terminal window has closed");
      this.connections.assertWritable(targetId);
      if (this.connections.get(targetId) !== remote) throw new Error(desktopText("打开终端时连接已改变", "Connection changed while opening the terminal"));
      const launch = remoteSpawn(profile, remoteTerminalCommand(remote.environment.platform, path, size.command), this.connections.authentication(targetId), { tty: true });
      const name = `${targetNoun(profile)} · ${profile.name}`;
      let process: PtyProcess;
      try { process = await this.pty.spawn({ file: launch.file, args: launch.args, name, cwd: homedir(), cols: size.cols, rows: size.rows, ...(launch.env ? { env: launch.env } : {}) }); }
      catch (error) { launch.dispose(); throw error; }
      try {
        if (this.#closed || epoch !== (this.#windowEpochs.get(windowId) ?? 0) || this.connections.get(targetId) !== remote)
          throw new Error(desktopText("打开终端时连接已改变", "Connection changed while opening the terminal"));
        this.connections.assertWritable(targetId);
      } catch (error) {
        launch.dispose();
        process.kill();
        throw error;
      }
      const id = randomBytes(16).toString("base64url");
      const session: RemoteSession = { windowId, targetId, process, listeners, ended: false, cancelAuthentication: () => launch.dispose() };
      this.#sessions.set(id, session);
      this.#batcher.open(id, { flowControl: size.flowControl === true });
      if (size.command) this.#batcher.push(id, size.command.text.replace(/\r?\n/g, "\r\n") + "\r\n\r\n");
      process.onData(data => this.#batcher.push(id, data));
      process.onExit(() => {
        // Deliver the tail before the exit event, like the local shell.
        this.#batcher.finish(id);
        const notify = !session.ended;
        session.ended = true;
        launch.dispose();
        if (notify) listeners.onExit({ id });
      });
      return { id, name, cwd: path };
    } finally {
      const remaining = (this.#pending.get(windowId) ?? 1) - 1;
      if (remaining > 0) this.#pending.set(windowId, remaining);
      else this.#pending.delete(windowId);
    }
  }

  hasTarget(targetId: string): boolean { return [...this.#sessions.values()].some(session => session.targetId === targetId && !session.ended); }
  owns(windowId: number, id: string): boolean { return this.#sessions.get(id)?.windowId === windowId; }
  write(windowId: number, id: string, data: string): void { const session = this.#sessions.get(id); if (session?.windowId === windowId && !session.ended) session.process.write(data); }
  resize(windowId: number, id: string, cols: number, rows: number): void {
    if (!this.owns(windowId, id) || this.#sessions.get(id)!.ended) return;
    // Output queued before the resize belongs to the old geometry.
    this.#batcher.flush(id);
    this.#sessions.get(id)!.process.resize(cols, rows);
  }
  /** Renderer acknowledged `bytes`; only the owning window may credit them. */
  acknowledge(windowId: number, id: string, bytes: number): void { if (this.owns(windowId, id)) this.#batcher.acknowledge(id, bytes); }
  dispose(windowId: number, id: string): void {
    if (!this.owns(windowId, id)) return;
    const session = this.#sessions.get(id)!;
    // Flush the tail while the session is still wired, then release it.
    this.#batcher.close(id);
    session.cancelAuthentication();
    if (!session.ended) session.process.kill();
  }
  disposeWindow(windowId: number): void {
    this.#windowEpochs.set(windowId, (this.#windowEpochs.get(windowId) ?? 0) + 1);
    for (const [id, session] of this.#sessions) if (session.windowId === windowId) this.dispose(windowId, id);
  }
  disposeAll(): void {
    this.#closed = true;
    for (const [id, session] of this.#sessions) this.dispose(session.windowId, id);
    this.#batcher.closeAll();
  }
}
