/**
 * Desktop-chrome terminal IPC tests.
 *
 * Headless: fake ipcMain + fake PTY. No Electron, no native addon.
 */

import assert from "node:assert/strict";
import { describe, test } from "node:test";

import {
  TERMINAL_IPC_CHANNELS,
  TERMINAL_MAX_SESSIONS,
  parseCreateInput,
  parseDisposeInput,
  parseResizeInput,
  parseWriteInput,
  TerminalIpcError,
} from "../src/terminal-shared.js";
import {
  TerminalSessionManager,
  resolveDefaultShell,
  type PtyProcess,
  type PtySpawner,
} from "../src/terminal-pty.js";
import {
  registerTerminalIpc,
  type TerminalIpcMain,
  type TerminalSender,
} from "../src/terminal-ipc.js";
import type { TerminalBatchTimers } from "../src/terminal-batch.js";
import { TMUX_IPC_CHANNELS } from "../src/tmux/tmux-shared.js";
import type { TmuxControlManager } from "../src/tmux/manager.js";
import type { SharedHostConnection } from "../src/web/client.js";

/** Manual clock: the manager batches output, so tests decide when a window ends. */
class ManualTimers implements TerminalBatchTimers {
  readonly scheduled: Array<{ handler: () => void; cancelled: boolean }> = [];

  setTimeout(handler: () => void): unknown {
    const timer = { handler, cancelled: false };
    this.scheduled.push(timer);
    return timer;
  }

  clearTimeout(handle: unknown): void {
    const timer = handle as { cancelled: boolean };
    timer.cancelled = true;
    const index = this.scheduled.indexOf(timer as { handler: () => void; cancelled: boolean });
    if (index >= 0) this.scheduled.splice(index, 1);
  }

  run(): void {
    for (const timer of this.scheduled.splice(0)) if (!timer.cancelled) timer.handler();
  }
}

interface FakePty extends PtyProcess {
  readonly writes: string[];
  readonly resizes: Array<{ cols: number; rows: number }>;
  killed: boolean;
  emitData(data: string): void;
  emitExit(): void;
}

function makePty(): FakePty {
  const dataListeners: Array<(data: string) => void> = [];
  const exitListeners: Array<(info: { exitCode: number }) => void> = [];
  return {
    writes: [],
    resizes: [],
    killed: false,
    write(data) {
      this.writes.push(data);
    },
    resize(cols, rows) {
      this.resizes.push({ cols, rows });
    },
    kill() {
      this.killed = true;
    },
    onData(listener) {
      dataListeners.push(listener);
    },
    onExit(listener) {
      exitListeners.push(listener);
    },
    emitData(data) {
      for (const listener of dataListeners) listener(data);
    },
    emitExit() {
      for (const listener of exitListeners) listener({ exitCode: 0 });
    },
  };
}

function makeSpawner(ptys: FakePty[]): PtySpawner {
  return {
    spawn() {
      const pty = makePty();
      ptys.push(pty);
      return pty;
    },
  };
}

interface FakeSender extends TerminalSender {
  destroyed: boolean;
  readonly sent: Array<{ channel: string; payload: unknown }>;
  readonly onceListeners: Map<string, Set<() => void>>;
  fireOnce(event: string): void;
}

function makeSender(id: number): FakeSender {
  const onceListeners = new Map<string, Set<() => void>>();
  return {
    id,
    destroyed: false,
    sent: [],
    onceListeners,
    isDestroyed() {
      return this.destroyed;
    },
    getURL() {
      return "http://127.0.0.1:5173/";
    },
    send(channel, payload) {
      this.sent.push({ channel, payload });
    },
    once(event, listener) {
      let set = onceListeners.get(event);
      if (set === undefined) {
        set = new Set();
        onceListeners.set(event, set);
      }
      set.add(listener);
    },
    off(event, listener) {
      onceListeners.get(event)?.delete(listener);
    },
    fireOnce(event) {
      for (const listener of [...(onceListeners.get(event) ?? [])]) listener();
      onceListeners.delete(event);
    },
  };
}

interface FakeIpc extends TerminalIpcMain {
  readonly handlers: Map<string, (event: { sender: TerminalSender }, payload?: unknown) => unknown>;
  readonly removed: string[];
}

function makeIpc(): FakeIpc {
  return {
    handlers: new Map(),
    removed: [],
    handle(channel, listener) {
      this.handlers.set(channel, listener);
    },
    removeHandler(channel) {
      this.removed.push(channel);
      this.handlers.delete(channel);
    },
  };
}

function register(trusted: (sender: TerminalSender) => boolean = () => true, resolveWorkspaceCwd?: (workspaceId: string) => Promise<string>, tmux?: TmuxControlManager) {
  const ipc = makeIpc();
  const ptys: FakePty[] = [];
  const timers = new ManualTimers();
  const manager = new TerminalSessionManager({
    spawner: makeSpawner(ptys),
    resolveShell: () => ({ name: "pwsh", file: "pwsh.exe" }),
    resolveCwd: () => "D:\\work",
    newId: () => `term-${ptys.length + 1}xxxx`,
    output: { timers },
  });
  const handle = registerTerminalIpc({ ipcMain: ipc, isTrustedSender: trusted, manager, ...(resolveWorkspaceCwd ? { resolveWorkspaceCwd } : {}), ...(tmux ? { tmux } : {}) });
  return {
    ipc,
    ptys,
    manager,
    handle,
    timers,
    invoke(channel: string, sender: TerminalSender, payload?: unknown) {
      const handler = ipc.handlers.get(channel);
      assert.ok(handler, `no handler for ${channel}`);
      return handler({ sender }, payload);
    },
  };
}

describe("terminal payload validation", () => {
  test("create defaults missing size and rejects extras", () => {
    assert.deepEqual(parseCreateInput(undefined), { cols: 80, rows: 24, flowControl: false });
    assert.deepEqual(parseCreateInput({}), { cols: 80, rows: 24, flowControl: false });
    assert.deepEqual(parseCreateInput({ cols: 120, rows: 30 }), { cols: 120, rows: 30, flowControl: false });
    assert.deepEqual(parseCreateInput({ flowControl: true }), { cols: 80, rows: 24, flowControl: true });
    assert.throws(() => parseCreateInput({ cols: 120, rows: 30, extra: true }), TerminalIpcError);
    assert.throws(() => parseCreateInput({ cols: 0, rows: 24 }), TerminalIpcError);
  });

  test("write / resize / dispose reject malformed envelopes", () => {
    assert.deepEqual(parseWriteInput({ id: "term-abcdxxxx", data: "ls\r" }), {
      id: "term-abcdxxxx",
      data: "ls\r",
    });
    assert.throws(() => parseWriteInput({ id: "bad", data: "x" }), TerminalIpcError);
    assert.throws(() => parseWriteInput({ id: "term-abcdxxxx" }), TerminalIpcError);
    assert.deepEqual(parseResizeInput({ id: "term-abcdxxxx", cols: 40, rows: 12 }), {
      id: "term-abcdxxxx",
      cols: 40,
      rows: 12,
    });
    assert.throws(() => parseResizeInput({ id: "term-abcdxxxx", cols: 1, rows: 12 }), TerminalIpcError);
    assert.deepEqual(parseDisposeInput({ id: "term-abcdxxxx" }), { id: "term-abcdxxxx" });
    assert.throws(() => parseDisposeInput({ id: "term-abcdxxxx", extra: 1 }), TerminalIpcError);
  });
});

describe("resolveDefaultShell", () => {
  test("prefers pwsh on Windows when the file exists", () => {
    const shell = resolveDefaultShell({
      platform: "win32",
      env: { ProgramFiles: "C:\\Program Files", SystemRoot: "C:\\Windows" },
      exists: (path) => path.endsWith("PowerShell\\7\\pwsh.exe"),
    });
    assert.equal(shell.name, "pwsh");
    assert.equal(shell.file, "C:\\Program Files\\PowerShell\\7\\pwsh.exe");
  });

  test("falls back to ComSpec when no PowerShell is present", () => {
    const shell = resolveDefaultShell({
      platform: "win32",
      env: { ComSpec: "C:\\Windows\\System32\\cmd.exe", SystemRoot: "C:\\Windows" },
      exists: () => false,
    });
    assert.equal(shell.name, "cmd");
    assert.equal(shell.file, "C:\\Windows\\System32\\cmd.exe");
  });
});

describe("registerTerminalIpc", () => {
  test("a shared PTY keeps serving other documents while a crashed subscriber reconnects", async () => {
    const ipc = makeIpc(), sender = makeSender(1), sibling = makeSender(2);
    let publish!: (event: { kind: string; id: string; data: string }) => void;
    const calls: string[] = [];
    const connection = {
      onEvent(listener: typeof publish) { publish = listener; return () => {}; },
      async call(method: string) { calls.push(method); return [{ id: "pty" }]; },
    };
    const bridge = registerTerminalIpc({ ipcMain: ipc, isTrustedSender: () => true,
      manager: new TerminalSessionManager({ spawner: makeSpawner([]) }), shared: async () => connection as unknown as SharedHostConnection });
    const listen = (sender: TerminalSender) => ipc.handlers.get("omp-studio:shared-terminals:list")!({ sender });
    await listen(sender); await listen(sibling);
    sender.fireOnce("render-process-gone");
    const data = { kind: "terminal.data", id: "pty", data: "a" };
    publish(data);
    assert.equal(sender.sent.length, 0); assert.equal(sibling.sent.length, 1);
    await listen(sender);
    publish(data);
    assert.equal(sender.sent.length, 1); assert.equal(sibling.sent.length, 2);
    assert.deepEqual(calls, ["terminals.list", "terminals.list", "terminals.list"]);
    bridge.dispose();
  });
  test("registers the shell, recording and tmux inbound channels", () => {
    const { ipc, handle } = register();
    assert.deepEqual(
      [...ipc.handlers.keys()].sort(),
      [
        TERMINAL_IPC_CHANNELS.create,
        TERMINAL_IPC_CHANNELS.dispose,
        TERMINAL_IPC_CHANNELS.resize,
        TERMINAL_IPC_CHANNELS.rebind,
        TERMINAL_IPC_CHANNELS.write,
        TERMINAL_IPC_CHANNELS.recordingStart,
        TERMINAL_IPC_CHANNELS.recordingStop,
        TERMINAL_IPC_CHANNELS.recordingStatus,
        TERMINAL_IPC_CHANNELS.ack,
        TMUX_IPC_CHANNELS.sessions,
        TMUX_IPC_CHANNELS.attach,
        TMUX_IPC_CHANNELS.command,
        TMUX_IPC_CHANNELS.detach,
      ].sort(),
    );
    assert.equal(ipc.handlers.has(TERMINAL_IPC_CHANNELS.data), false);
    handle.dispose();
  });

  test("tmux pane input and credits route to tmux; local resize, dispose and recording cannot affect a pane", async () => {
    const calls: unknown[][] = [];
    const tmux = { owns: (windowId: number, id: string) => windowId === 1 && id === "term-1xxxx", write: (...args: unknown[]) => calls.push(["write", ...args]), acknowledge: (...args: unknown[]) => calls.push(["ack", ...args]), disposeWindow: async () => {} } as unknown as TmuxControlManager;
    const f = register(undefined, undefined, tmux), sender = makeSender(1);
    f.invoke(TERMINAL_IPC_CHANNELS.create, sender);
    await f.invoke(TERMINAL_IPC_CHANNELS.write, sender, { id: "term-1xxxx", data: "ls" });
    await f.invoke(TERMINAL_IPC_CHANNELS.ack, sender, { id: "term-1xxxx", bytes: 2 });
    await f.invoke(TERMINAL_IPC_CHANNELS.resize, sender, { id: "term-1xxxx", cols: 80, rows: 24 });
    await f.invoke(TERMINAL_IPC_CHANNELS.dispose, sender, { id: "term-1xxxx" });
    assert.deepEqual(calls, [["write", 1, "term-1xxxx", "ls"], ["ack", 1, "term-1xxxx", 2]]);
    assert.deepEqual(f.ptys[0]!.writes, []); assert.deepEqual(f.ptys[0]!.resizes, []); assert.equal(f.ptys[0]!.killed, false);
    assert.throws(() => f.invoke(TERMINAL_IPC_CHANNELS.recordingStart, sender, { id: "term-1xxxx" }), /tmux pane recording/);
    f.handle.dispose();
  });

  test("rejects untrusted senders before spawning", () => {
    const { invoke, ptys, handle } = register(() => false);
    const sender = makeSender(1);
    assert.throws(() => invoke(TERMINAL_IPC_CHANNELS.create, sender, {}), /untrusted sender/);
    assert.equal(ptys.length, 0);
    handle.dispose();
  });

  test("create / write / resize / data / exit / dispose", () => {
    const { invoke, ptys, handle, timers } = register();
    const sender = makeSender(7);
    const created = invoke(TERMINAL_IPC_CHANNELS.create, sender, { cols: 80, rows: 24 }) as {
      id: string;
      name: string;
      cwd: string;
    };
    assert.equal(created.name, "pwsh");
    assert.equal(created.cwd, "D:\\work");
    assert.equal(ptys.length, 1);
    invoke(TERMINAL_IPC_CHANNELS.write, sender, { id: created.id, data: "dir\r" });
    assert.deepEqual(ptys[0]?.writes, ["dir\r"]);
    invoke(TERMINAL_IPC_CHANNELS.resize, sender, { id: created.id, cols: 100, rows: 20 });
    assert.deepEqual(ptys[0]?.resizes, [{ cols: 100, rows: 20 }]);
    ptys[0]?.emitData("hello");
    assert.equal(sender.sent.length, 0, "output is batched, not forwarded per chunk");
    timers.run();
    assert.deepEqual(sender.sent, [
      { channel: TERMINAL_IPC_CHANNELS.data, payload: { id: created.id, data: "hello", bytes: 5 } },
    ]);
    ptys[0]?.emitExit();
    assert.equal(sender.sent.at(-1)?.channel, TERMINAL_IPC_CHANNELS.exit);
    invoke(TERMINAL_IPC_CHANNELS.dispose, sender, { id: created.id });
    handle.dispose();
  });

  test("caps sessions per window and tears down on destroy", () => {
    const { invoke, ptys, handle } = register();
    const sender = makeSender(3);
    for (let i = 0; i < TERMINAL_MAX_SESSIONS; i += 1) {
      invoke(TERMINAL_IPC_CHANNELS.create, sender, {});
    }
    assert.equal(ptys.length, TERMINAL_MAX_SESSIONS);
    assert.throws(() => invoke(TERMINAL_IPC_CHANNELS.create, sender, {}), /at most/);
    sender.fireOnce("destroyed");
    assert.ok(ptys.every((pty) => pty.killed));
    handle.dispose();
  });

  for (const event of ["did-navigate", "render-process-gone", "destroyed", "dispose"] as const) {
    test(`does not spawn a late workspace terminal after ${event}`, async () => {
      let finish!: (cwd: string) => void;
      const source = register(() => true, () => new Promise(resolve => { finish = resolve; }));
      const sender = makeSender(3);
      try {
        const opening = source.invoke(TERMINAL_IPC_CHANNELS.create, sender, { workspaceId: "workspace" }) as Promise<unknown>;
        const rejected = assert.rejects(opening, /window has closed/);
        if (event === "dispose") source.handle.dispose();
        else { if (event === "destroyed") sender.destroyed = true; sender.fireOnce(event); }
        const fresh = event === "did-navigate" || event === "render-process-gone"
          ? source.invoke(TERMINAL_IPC_CHANNELS.create, sender, {}) as { id: string }
          : undefined;
        finish("D:\\late-workspace");
        await rejected;
        assert.equal(source.ptys.length, fresh ? 1 : 0);
        if (fresh) {
          source.invoke(TERMINAL_IPC_CHANNELS.write, sender, { id: fresh.id, data: "new document\r" });
          assert.deepEqual(source.ptys[0]?.writes, ["new document\r"]);
          assert.equal(source.ptys[0]?.killed, false);
        }
      } finally { source.handle.dispose(); }
    });
  }

  test("natural exits free running slots while their tails remain wired", () => {
    const { invoke, ptys, handle, timers } = register();
    const sender = makeSender(3);
    const foreign = makeSender(4);
    const sessions = Array.from({ length: TERMINAL_MAX_SESSIONS }, () =>
      invoke(TERMINAL_IPC_CHANNELS.create, sender, {}) as { id: string },
    );
    ptys[0]?.emitExit();
    const replacement = invoke(TERMINAL_IPC_CHANNELS.create, sender, {}) as { id: string };
    assert.ok(replacement.id);
    assert.throws(() => invoke(TERMINAL_IPC_CHANNELS.create, sender, {}), /at most/);
    invoke(TERMINAL_IPC_CHANNELS.write, foreign, { id: sessions[1]!.id, data: "foreign" });
    invoke(TERMINAL_IPC_CHANNELS.dispose, foreign, { id: sessions[1]!.id });
    assert.deepEqual(ptys[1]?.writes, []);
    assert.equal(ptys[1]?.killed, false);
    ptys[0]?.emitData("late tail");
    timers.run();
    assert.deepEqual(sender.sent.at(-1), {
      channel: TERMINAL_IPC_CHANNELS.data,
      payload: { id: sessions[0]!.id, data: "late tail", bytes: 9 },
    });
    handle.dispose();
  });

  test("dispose removes inbound handlers", () => {
    const { ipc, handle } = register();
    handle.dispose();
    assert.equal(ipc.handlers.size, 0);
    assert.ok(ipc.removed.includes(TERMINAL_IPC_CHANNELS.create));
  });
});
