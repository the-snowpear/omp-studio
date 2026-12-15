import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { WebContents } from "electron";

import {
  DEFAULT_WINDOW_CONTROLS_STATE,
  WINDOW_CONTROLS_CHANNELS,
  parseMaximizeButtonRect,
  parseWindowControlAction,
  type WindowControlsState,
  type WindowMaximizeButtonRect,
} from "../src/window-controls-shared.js";
import { registerWindowControlsIpc, type ControlledWindowLike } from "../src/window-controls.js";
import type { Win32SnapLayoutAddon } from "../src/platform/windows-snap-layout.js";
import { readPersistedWindowThemeSync, writePersistedWindowTheme } from "../src/shell-prefs-store.js";

class FakeWindow extends EventEmitter implements ControlledWindowLike {
  readonly sent: Array<{ channel: string; payload: unknown }> = [];
  readonly hwnd = Buffer.alloc(8, 7);
  maximized = false;
  focused = true;
  minimized = false;
  closed = false;
  destroyed = false;
  readonly webContents = {
    isDestroyed: () => this.destroyed,
    getURL: () => "http://localhost:5173/",
    send: (channel: string, payload: unknown) => {
      this.sent.push({ channel, payload });
    },
  };
  getNativeWindowHandle() { return this.hwnd; }
  isDestroyed() { return this.destroyed; }
  isMaximized() { return this.maximized; }
  isFocused() { return this.focused; }
  minimize() { this.minimized = true; }
  maximize() { this.maximized = true; this.emit("maximize"); }
  unmaximize() { this.maximized = false; this.emit("unmaximize"); }
  close() { this.closed = true; }
}

test("window control parsers accept valid actions and physical pixel rects only", () => {
  assert.equal(parseWindowControlAction("minimize"), "minimize");
  assert.equal(parseWindowControlAction("toggleMaximize"), "toggleMaximize");
  assert.equal(parseWindowControlAction("close"), "close");
  assert.equal(parseWindowControlAction("destroy"), undefined);

  assert.equal(parseMaximizeButtonRect(null), null);
  assert.deepEqual(
    parseMaximizeButtonRect({ left: 100.4, top: 0, right: 146.6, bottom: 36 }),
    { left: 100, top: 0, right: 147, bottom: 36 },
  );
  assert.equal(parseMaximizeButtonRect({ left: 50, top: 0, right: 50, bottom: 36 }), null);
  assert.equal(parseMaximizeButtonRect({ left: "10", top: 0, right: 20, bottom: 36 }), undefined);
});

test("window controls IPC drives minimize, toggleMaximize, close, and Win32 Snap Layout hover/click signals", async () => {
  const handlers = new Map<string, (event: { sender: WebContents }, payload?: unknown) => unknown>();
  const ipc = {
    handle: (channel: string, handler: (event: { sender: WebContents }, payload?: unknown) => unknown) => { handlers.set(channel, handler); },
    removeHandler: (channel: string) => { handlers.delete(channel); },
  };
  const win = new FakeWindow();
  let emitSignal: ((signal: string) => void) | undefined;
  const rects: Array<WindowMaximizeButtonRect | null> = [];
  let detached = false;
  const fakeAddon: Win32SnapLayoutAddon = {
    attach(_hwnd, onEvent) {
      emitSignal = onEvent;
      return true;
    },
    setMaximizeRect(_hwnd, rect) {
      rects.push(rect);
    },
    detach() {
      detached = true;
    },
  };

  const registry = registerWindowControlsIpc({
    ipc: ipc as never,
    isTrustedSender: () => true,
    windowFromSender: () => win,
    platform: "win32",
    snapAddon: fakeAddon,
  });
  registry.attach(win, { customChrome: true });

  const sender = win.webContents as unknown as WebContents;
  const initial = handlers.get(WINDOW_CONTROLS_CHANNELS.getState)!({ sender }) as WindowControlsState;
  assert.deepEqual(initial, {
    maximized: false,
    focused: true,
    snapLayoutActive: true,
    snapButtonState: "idle",
  });

  handlers.get(WINDOW_CONTROLS_CHANNELS.setMaximizeRect)!({ sender }, { left: 800, top: 0, right: 846, bottom: 36 });
  assert.deepEqual(rects, [{ left: 800, top: 0, right: 846, bottom: 36 }]);

  emitSignal?.("hover-enter");
  emitSignal?.("press-start");
  emitSignal?.("click");
  assert.equal(win.maximized, true);
  assert.deepEqual(
    win.sent.map(item => (item.payload as WindowControlsState).snapButtonState),
    ["hover", "active", "idle", "idle"],
  );
  assert.equal((win.sent.at(-1)?.payload as WindowControlsState).maximized, true);

  handlers.get(WINDOW_CONTROLS_CHANNELS.action)!({ sender }, "toggleMaximize");
  assert.equal(win.maximized, false);
  handlers.get(WINDOW_CONTROLS_CHANNELS.action)!({ sender }, "minimize");
  assert.equal(win.minimized, true);
  handlers.get(WINDOW_CONTROLS_CHANNELS.action)!({ sender }, "close");
  assert.equal(win.closed, true);

  registry.dispose();
  assert.equal(detached, true);
});

test("window controls gracefully degrade to DOM mode when the native Snap Layouts addon is absent", () => {
  const handlers = new Map<string, (event: { sender: WebContents }, payload?: unknown) => unknown>();
  const ipc = {
    handle: (channel: string, handler: (event: { sender: WebContents }, payload?: unknown) => unknown) => { handlers.set(channel, handler); },
    removeHandler: (channel: string) => { handlers.delete(channel); },
  };
  const win = new FakeWindow();
  const registry = registerWindowControlsIpc({
    ipc: ipc as never,
    isTrustedSender: () => true,
    windowFromSender: () => win,
    platform: "win32",
    snapAddon: null,
  });
  registry.attach(win, { customChrome: true });

  const sender = win.webContents as unknown as WebContents;
  const state = handlers.get(WINDOW_CONTROLS_CHANNELS.getState)!({ sender }) as WindowControlsState;
  assert.deepEqual(state, { ...DEFAULT_WINDOW_CONTROLS_STATE, snapLayoutActive: false });
  registry.dispose();
});

test("persisted window theme round-trips synchronously for cold-boot initialization", async () => {
  const dir = mkdtempSync(join(tmpdir(), "omp-window-theme-"));
  try {
    assert.equal(readPersistedWindowThemeSync(dir), undefined);
    await writePersistedWindowTheme(dir, "dark");
    assert.equal(readPersistedWindowThemeSync(dir), "dark");
    await writePersistedWindowTheme(dir, "light");
    assert.equal(readPersistedWindowThemeSync(dir), "light");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
