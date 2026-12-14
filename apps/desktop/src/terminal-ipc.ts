/**
 * Named Desktop-chrome IPC for the integrated local shell.
 *
 * Electron-free: Main injects `ipcMain`. Handlers reject untrusted senders
 * and validate every payload before touching a PTY. This channel set is
 * not part of the Host transport.
 */

import {
  TERMINAL_IPC_CHANNELS, TerminalIpcError,
  parseAckInput,
  parseCreateInput,
  parseDisposeInput,
  parseResizeInput,
  parseWriteInput,
  parseRecordingInput,
} from "./terminal-shared.js";
import type { TerminalSessionManager, TerminalSessionListeners } from "./terminal-pty.js";
import type { RemoteTerminalManager } from "./remote/terminal.js";
import type { TerminalRecordingManager } from "./terminal-recording.js";
import type { TmuxControlManager } from "./tmux/manager.js";
import { desktopText } from "./desktop-language-shared.js";
import { TMUX_IPC_CHANNELS, parseTmuxSessionsInput, parseTmuxAttachInput, parseTmuxCommandInput, parseTmuxDetachInput } from "./tmux/tmux-shared.js";

const tmuxHandlers = [TMUX_IPC_CHANNELS.sessions, TMUX_IPC_CHANNELS.attach, TMUX_IPC_CHANNELS.command, TMUX_IPC_CHANNELS.detach];

export interface TerminalSender {
  readonly id: number;
  isDestroyed(): boolean;
  getURL(): string;
  send(channel: string, payload: unknown): void;
  once(event: "destroyed" | "did-navigate" | "render-process-gone", listener: () => void): void;
  off(event: "destroyed" | "did-navigate" | "render-process-gone", listener: () => void): void;
}

export interface TerminalIpcMain {
  handle(
    channel: string,
    listener: (event: { sender: TerminalSender }, payload?: unknown) => unknown,
  ): void;
  removeHandler(channel: string): void;
}

export interface TerminalIpcOptions {
  readonly shared?: () => Promise<import("./web/client.js").SharedHostConnection>;
  readonly ipcMain: TerminalIpcMain;
  readonly isTrustedSender: (sender: TerminalSender) => boolean;
  /** Standalone test / embedding fallback. Desktop local sessions always use SharedTerminals. */
  readonly manager?: TerminalSessionManager;
  readonly remote?: RemoteTerminalManager;
  readonly tmux?: TmuxControlManager;
  readonly resolveWorkspaceCwd?: (workspaceId: string) => Promise<string>;
  readonly activeRemote?: () => string | null;
  readonly recordings?: TerminalRecordingManager;
}

export interface TerminalIpcHandle {
  dispose(): void;
}

function listenersFor(sender: TerminalSender, active: () => boolean = () => true): TerminalSessionListeners {
  return {
    onData(event) {
      if (active() && !sender.isDestroyed()) sender.send(TERMINAL_IPC_CHANNELS.data, event);
    },
    onExit(event) {
      if (active() && !sender.isDestroyed()) sender.send(TERMINAL_IPC_CHANNELS.exit, event);
    },
  };
}

export function registerTerminalIpc(options: TerminalIpcOptions): TerminalIpcHandle {
  const ipc = options.ipcMain;
  const tracked = new Map<number, { teardown(): void }>();
  const localManager = () => {
    if (!options.manager) throw new TerminalIpcError(desktopText("终端已关闭", "Terminal has closed"));
    return options.manager;
  };
  const sharedIds = new Set<string>();
  const sharedSenders = new Set<TerminalSender>();
  let sharedConnection: import("./web/client.js").SharedHostConnection | undefined;
  let offShared: (() => void) | undefined;
  let disposed = false;
  const bindShared = async (): Promise<import("./web/client.js").SharedHostConnection> => {
    if (!options.shared) throw new Error("Shared terminal Host is unavailable");
    const connection = await options.shared();
    if (disposed) return connection;
    if (sharedConnection === connection) return connection;
    offShared?.();
    sharedConnection = connection;
    offShared = connection.onEvent(event => {
      const send = (channel: string, payload: unknown) => { for (const sender of sharedSenders) if (!sender.isDestroyed()) sender.send(channel, payload); };
      if (event.kind === "terminal.data") send(TERMINAL_IPC_CHANNELS.data, event);
      if (event.kind === "terminal.exit") send(TERMINAL_IPC_CHANNELS.exit, event);
      if (event.kind === "terminal.snapshot") {
        const rows = event.rows as import("./web/terminals.js").SharedTerminal[];
        const current = new Set(rows.map(row => row.id));
        for (const id of sharedIds) if (!current.has(id)) sharedIds.delete(id);
        rows.forEach(row => sharedIds.add(row.id));
        send("omp-studio:shared-terminals", rows);
      }
    });
    return connection;
  };
  if (options.shared) void bindShared().catch(() => {});
  ipc.handle(TERMINAL_IPC_CHANNELS.rebind, (event, payload) => {
    assertTrusted(event.sender);
    return bindShared().then(connection => connection.call("terminals.rebind", payload));
  });
  if (options.shared) ipc.handle("omp-studio:shared-terminals:list", async ({ sender }) => {
    assertTrusted(sender);
    track(sender);
    sharedSenders.add(sender);
    const rows = await (await bindShared()).call<import("./web/terminals.js").SharedTerminal[]>("terminals.list");
    const current = new Set(rows.map(row => row.id));
    for (const id of sharedIds) if (!current.has(id)) sharedIds.delete(id);
    rows.forEach(row => sharedIds.add(row.id));
    return rows;
  });

  function assertTrusted(sender: TerminalSender): void {
    if (sender.isDestroyed() || !options.isTrustedSender(sender)) {
      throw new Error("desktop terminal: untrusted sender");
    }
  }

  function track(sender: TerminalSender) {
    const existing = tracked.get(sender.id);
    if (existing) return existing;
    const document = {
      teardown(): void {
        if (tracked.get(sender.id) !== document) return;
        tracked.delete(sender.id);
        sharedSenders.delete(sender);
        for (const event of ["destroyed", "did-navigate", "render-process-gone"] as const) sender.off(event, document.teardown);
        options.manager?.disposeWindow(sender.id);
        options.remote?.disposeWindow(sender.id);
        void options.tmux?.disposeWindow(sender.id);
      },
    };
    tracked.set(sender.id, document);
    for (const event of ["destroyed", "did-navigate", "render-process-gone"] as const) sender.once(event, document.teardown);
    return document;
  }

  ipc.removeHandler(TERMINAL_IPC_CHANNELS.create);
  for (const channel of tmuxHandlers) ipc.removeHandler(channel);
  ipc.handle(TMUX_IPC_CHANNELS.sessions, (event, payload) => {
    assertTrusted(event.sender); track(event.sender);
    if (!options.tmux) throw new Error(desktopText("tmux 暂不可用", "tmux is unavailable"));
    return options.tmux.sessions(event.sender.id, parseTmuxSessionsInput(payload));
  });
  ipc.handle(TMUX_IPC_CHANNELS.attach, (event, payload) => {
    assertTrusted(event.sender);
    const document = track(event.sender);
    if (!options.tmux) throw new Error(desktopText("tmux 暂不可用", "tmux is unavailable"));
    const active = () => tracked.get(event.sender.id) === document && !event.sender.isDestroyed();
    return options.tmux.attach(event.sender.id, parseTmuxAttachInput(payload), {
      ...listenersFor(event.sender, active),
      onTopology(topology) { if (active()) event.sender.send(TMUX_IPC_CHANNELS.topology, topology); },
    });
  });
  ipc.handle(TMUX_IPC_CHANNELS.command, (event, payload) => {
    assertTrusted(event.sender); track(event.sender);
    if (!options.tmux) throw new Error(desktopText("tmux 暂不可用", "tmux is unavailable"));
    return options.tmux.command(event.sender.id, parseTmuxCommandInput(payload));
  });
  ipc.handle(TMUX_IPC_CHANNELS.detach, (event, payload) => {
    assertTrusted(event.sender); track(event.sender);
    return options.tmux?.detach(event.sender.id, parseTmuxDetachInput(payload));
  });
  ipc.removeHandler(TERMINAL_IPC_CHANNELS.write);
  ipc.removeHandler(TERMINAL_IPC_CHANNELS.resize);
  ipc.removeHandler(TERMINAL_IPC_CHANNELS.dispose);
  ipc.removeHandler(TERMINAL_IPC_CHANNELS.ack);
  for (const channel of [TERMINAL_IPC_CHANNELS.recordingStart, TERMINAL_IPC_CHANNELS.recordingStop, TERMINAL_IPC_CHANNELS.recordingStatus]) ipc.removeHandler(channel);

  ipc.handle(TERMINAL_IPC_CHANNELS.recordingStart, (event, payload) => {
    assertTrusted(event.sender); track(event.sender);
    const input = parseRecordingInput(payload);
    if (sharedIds.has(input.id)) return bindShared().then(connection => connection.call("terminals.recordingStart", input));
    if (options.tmux?.owns(event.sender.id, input.id)) throw new Error(desktopText("tmux 窗格暂不支持录制", "tmux pane recording is not supported"));
    if (!options.recordings) throw new Error("Terminal recording is unavailable");
    if (options.remote?.owns(event.sender.id, input.id)) throw new Error("SSH terminal recording is not supported");
    localManager().flushOutput(event.sender.id, input.id);
    return options.recordings.start(event.sender.id, input, localManager().recordingTarget(event.sender.id, input.id));
  });
  ipc.handle(TERMINAL_IPC_CHANNELS.recordingStop, (event, payload) => {
    assertTrusted(event.sender); const input = parseDisposeInput(payload);
    if (sharedIds.has(input.id)) return bindShared().then(connection => connection.call("terminals.recordingStop", input));
    if (!options.recordings) throw new Error("Terminal recording is unavailable");
    localManager().flushOutput(event.sender.id, input.id);
    return options.recordings.stop(event.sender.id, input.id);
  });
  ipc.handle(TERMINAL_IPC_CHANNELS.recordingStatus, (event, payload) => {
    assertTrusted(event.sender); const input = parseDisposeInput(payload);
    if (sharedIds.has(input.id)) return bindShared().then(connection => connection.call("terminals.recordingStatus", input));
    if (!options.recordings) throw new Error("Terminal recording is unavailable");
    return options.recordings.status(event.sender.id, input.id);
  });

  ipc.handle(TERMINAL_IPC_CHANNELS.create, (event, payload) => {
    assertTrusted(event.sender);
    const document = track(event.sender);
    const listeners = listenersFor(event.sender, () => tracked.get(event.sender.id) === document);
    const size = parseCreateInput(payload);
    if (size.targetId) {
      if (!options.remote || !size.workspaceId) throw new Error("SSH terminal requires a remote workspace");
      return options.remote.create(event.sender.id, size.targetId, size.workspaceId, size, listeners);
    }
    if (options.shared) return bindShared().then(async connection => {
      const info = await connection.call<import("./terminal-shared.js").TerminalSessionInfo>("terminals.create", size);
      sharedIds.add(info.id); return info;
    });
    if (size.workspaceId && options.resolveWorkspaceCwd) return options.resolveWorkspaceCwd(size.workspaceId).then(cwd => {
      if (event.sender.isDestroyed() || tracked.get(event.sender.id) !== document) throw new Error("Terminal window has closed");
      return localManager().create(event.sender.id, size, listeners, cwd);
    });
    if (!size.workspaceId && options.activeRemote?.()) throw new Error("SSH workspace cannot open a local terminal implicitly");
    return localManager().create(event.sender.id, size, listeners);
  });

  ipc.handle(TERMINAL_IPC_CHANNELS.write, (event, payload) => {
    assertTrusted(event.sender);
    const input = parseWriteInput(payload);
    if (sharedIds.has(input.id)) return bindShared().then(connection => connection.call("terminals.write", input));
    if (options.tmux?.owns(event.sender.id, input.id)) options.tmux.write(event.sender.id, input.id, input.data);
    else if (options.remote?.owns(event.sender.id, input.id)) options.remote.write(event.sender.id, input.id, input.data);
    else options.manager?.write(event.sender.id, input.id, input.data);
  });

  ipc.handle(TERMINAL_IPC_CHANNELS.resize, (event, payload) => {
    assertTrusted(event.sender);
    const input = parseResizeInput(payload);
    if (sharedIds.has(input.id)) return bindShared().then(connection => connection.call("terminals.resize", input));
    if (options.tmux?.owns(event.sender.id, input.id)) return;
    if (options.remote?.owns(event.sender.id, input.id)) options.remote.resize(event.sender.id, input.id, input.cols, input.rows);
    else options.manager?.resize(event.sender.id, input.id, input.cols, input.rows);
  });

  // Flow control: the Renderer reports how much output it has written to
  // xterm. Not every renderer can ACK (older bundle), which is why `create`
  // decides whether this session is flow-controlled at all.
  ipc.handle(TERMINAL_IPC_CHANNELS.ack, (event, payload) => {
    assertTrusted(event.sender);
    const input = parseAckInput(payload);
    if (options.tmux?.owns(event.sender.id, input.id)) options.tmux.acknowledge(event.sender.id, input.id, input.bytes);
    else if (options.remote?.owns(event.sender.id, input.id)) options.remote.acknowledge(event.sender.id, input.id, input.bytes);
    else options.manager?.acknowledge(event.sender.id, input.id, input.bytes);
    return { ok: true };
  });

  ipc.handle(TERMINAL_IPC_CHANNELS.dispose, (event, payload) => {
    assertTrusted(event.sender);
    const input = parseDisposeInput(payload);
    if (sharedIds.has(input.id)) return bindShared().then(connection => connection.call("terminals.dispose", input));
    if (options.tmux?.owns(event.sender.id, input.id)) return;
    if (options.remote?.owns(event.sender.id, input.id)) options.remote.dispose(event.sender.id, input.id);
    else options.manager?.dispose(event.sender.id, input.id, listenersFor(event.sender));
  });

  return Object.freeze({
    dispose(): void {
      disposed = true;
      offShared?.(); sharedConnection = undefined; sharedSenders.clear(); ipc.removeHandler("omp-studio:shared-terminals:list");
      for (const document of [...tracked.values()]) document.teardown();
      for (const channel of tmuxHandlers) ipc.removeHandler(channel);
      ipc.removeHandler(TERMINAL_IPC_CHANNELS.create);
      ipc.removeHandler(TERMINAL_IPC_CHANNELS.write);
      ipc.removeHandler(TERMINAL_IPC_CHANNELS.resize);
      ipc.removeHandler(TERMINAL_IPC_CHANNELS.rebind);
      ipc.removeHandler(TERMINAL_IPC_CHANNELS.dispose);
      ipc.removeHandler(TERMINAL_IPC_CHANNELS.ack);
      for (const channel of [TERMINAL_IPC_CHANNELS.recordingStart, TERMINAL_IPC_CHANNELS.recordingStop, TERMINAL_IPC_CHANNELS.recordingStatus]) ipc.removeHandler(channel);
    },
  });
}
