import { canRecolorTitleBarOverlay, floatWindowChromeKind, floatWindowChromeOptions } from "./platform/window-chrome.js";
import { TITLEBAR_OVERLAY, type TitlebarThemePayload } from "./titlebar-overlay-shared.js";
import { randomUUID } from "node:crypto";
import type { BrowserWindow, IpcMain, Rectangle, WebContents } from "electron";
import { FLOAT_WINDOW_CHANNELS as CHANNELS, type FloatWindowControl, type FloatWindowEvent, type FloatWindowPrepare, type FloatWindowTicket } from "./floating-windows-shared.js";
import { isExternalWebLink, isTrustedRendererUrl, secureWebPreferences } from "./security.js";

type Entry = { key: string; url: string; input: FloatWindowPrepare; window?: BrowserWindow; closing: boolean; openerGone?: boolean; rehomeRequested?: boolean };
export function visibleWindowBounds(rect: Rectangle, areas: readonly Rectangle[]): Rectangle {
  if (areas.length === 0) {
    return {
      x: Math.round(rect.x),
      y: Math.round(rect.y),
      width: Math.max(320, Math.round(rect.width)),
      height: Math.max(200, Math.round(rect.height)),
    };
  }
  const area = areas.find(a => rect.x < a.x + a.width && rect.x + rect.width > a.x && rect.y < a.y + a.height && rect.y + rect.height > a.y) ?? areas[0]!;
  const width = Math.min(Math.max(320, Math.round(rect.width)), area.width);
  const height = Math.min(Math.max(200, Math.round(rect.height)), area.height);
  return { x: Math.round(Math.max(area.x, Math.min(rect.x, area.x + area.width - width))), y: Math.round(Math.max(area.y, Math.min(rect.y, area.y + area.height - height))), width, height };
}

function intersectsArea(rect: Rectangle, area: Rectangle): boolean {
  return rect.x < area.x + area.width && rect.x + rect.width > area.x
    && rect.y < area.y + area.height && rect.y + rect.height > area.y;
}

/** The opener owns business state; these windows only host the existing panel DOM. */
export function registerFloatingWindows(options: {
  initialTheme?: TitlebarThemePayload["theme"];
  applyTheme?: (child: BrowserWindow, payload: TitlebarThemePayload, overlay: boolean) => void;
  parent: BrowserWindow; ipcMain: Pick<IpcMain, "handle" | "removeHandler">; allowedOrigin: string; preloadPath: string;
  areas: () => Rectangle[]; isQuitting: () => boolean; openExternal: (url: string) => void;
  /** Desktops without a reliable tray must retain a visible way back to the workbench. */
  restoreMainOnLastClose?: boolean;
  onVisibility?: (window: BrowserWindow) => void; onClosed?: (contents: WebContents) => void;
  onWillClose?: (window: BrowserWindow) => void;
  onCreated?: (window: BrowserWindow, chrome: FloatWindowTicket["chrome"]) => void;
  /** Optional shared throttle coordinator (e.g. Main combining floating windows + background tasks). */
  onThrottleChange?: (hasVisibleFloatingWindow: boolean) => void;
}) {
  const { parent, ipcMain } = options;
  const entries = new Map<string, Entry>();
  let theme: TitlebarThemePayload = { theme: options.initialTheme ?? "light" };
  const chrome = floatWindowChromeKind(process.platform);
  const native = chrome !== "frameless";
  const overlay = chrome === "native-hidden" && canRecolorTitleBarOverlay(process.platform);
  const updateTheme = (payload: TitlebarThemePayload) => {
    theme = payload;
    for (const { window } of entries.values()) {
      if (window && !window.isDestroyed()) options.applyTheme?.(window, payload, overlay);
    }
  };
  const hasWindows = () => [...entries.values()].some(entry => !!entry.window);
  const destroy = (window: BrowserWindow) => { options.onWillClose?.(window); window.destroy(); };
  const send = (event: FloatWindowEvent) => { if (!parent.webContents.isDestroyed()) parent.webContents.send(CHANNELS.changed, event); };
  const owns = (sender: { getURL(): string }) => [...entries.values()].some(entry => entry.window?.webContents === sender);
  const visible = () => [...entries.values()].some(entry => entry.window?.isVisible() && !entry.window.isMinimized());
  const refreshThrottle = () => {
    if (options.onThrottleChange) {
      options.onThrottleChange(visible());
      return;
    }
    if (!parent.webContents.isDestroyed()) parent.webContents.setBackgroundThrottling(!visible());
  };
  const showMain = () => { if (parent.isMinimized()) parent.restore(); parent.show(); parent.focus(); };
  const rehomeOffscreen = () => {
    if (options.isQuitting()) return;
    const areas = options.areas();
    if (areas.length === 0) return;
    const offscreen = [...entries.values()].filter(entry => {
      const child = entry.window;
      const bounds = child?.isMaximized() ? child.getBounds() : child?.getNormalBounds();
      return !!child && !entry.closing && !child.isDestroyed() && !!bounds && !areas.some(area => intersectsArea(bounds, area));
    });
    if (!offscreen.length) return;
    showMain();
    for (const entry of offscreen) {
      entry.rehomeRequested = true;
      send({ key: entry.key, id: entry.input.id, kind: "rehome" });
    }
  };

  ipcMain.handle(CHANNELS.prepare, (event, input: FloatWindowPrepare): FloatWindowTicket => {
    if (event.sender !== parent.webContents || !isTrustedRendererUrl(event.sender.getURL(), options.allowedOrigin)) throw new Error("Untrusted floating window request");
    if (!input || typeof input.id !== "string" || typeof input.title !== "string") throw new Error("Invalid floating window request");
    const existing = [...entries.values()].find(entry => entry.input.id === input.id);
    if (existing) return { key: existing.key, url: existing.url, chrome };
    const key = randomUUID();
    const url = new URL(parent.webContents.getURL());
    url.searchParams.set("dockHost", key); url.hash = "";
    entries.set(key, { key, url: url.href, input, closing: false });
    return { key, url: url.href, chrome };
  });

  parent.webContents.setWindowOpenHandler((details) => {
    const entry = [...entries.values()].find(item => !item.window && item.url === details.url && details.frameName === item.key);
    if (!entry) { if (isExternalWebLink(details.url)) options.openExternal(details.url); return { action: "deny" }; }
    const fallback = parent.getContentBounds(), zoom = parent.webContents.getZoomFactor(), source = entry.input.sourceRect;
    const initial = source ? { x: fallback.x + source.x * zoom, y: fallback.y + source.y * zoom, width: source.width * zoom, height: source.height * zoom } : { x: fallback.x + 100, y: fallback.y + 100, width: 560, height: 400 };
    const rect = visibleWindowBounds(entry.input.rect ?? initial, options.areas());
    return { action: "allow", outlivesOpener: true, overrideBrowserWindowOptions: { ...rect, useContentSize: false, minWidth: entry.input.minWidth ?? 320, minHeight: entry.input.minHeight ?? 200, show: false, backgroundColor: (theme.tint ?? TITLEBAR_OVERLAY[theme.theme]).color, ...floatWindowChromeOptions(process.platform, theme.theme), resizable: true, minimizable: true, maximizable: true, fullscreenable: false, skipTaskbar: false, title: entry.input.title, alwaysOnTop: native && entry.input.topmost, webPreferences: secureWebPreferences(options.preloadPath) } };
  });

  const didCreate = (child: BrowserWindow, details: { frameName: string }) => {
    const entry = entries.get(details.frameName);
    if (!entry) { child.destroy(); return; }
    entry.window = child;
    options.applyTheme?.(child, theme, overlay);
    options.onCreated?.(child, chrome);
    const contents = child.webContents;
    child.webContents.setWindowOpenHandler(({ url }) => { if (isExternalWebLink(url)) options.openExternal(url); return { action: "deny" }; });
    child.webContents.on("will-navigate", (event, url) => { if (url !== entry.url) event.preventDefault(); });
    let boundsTimer: ReturnType<typeof setTimeout> | undefined;
    let lastPublished: Extract<FloatWindowEvent, { kind: "state" }> | undefined;
    const publish = () => {
      if (boundsTimer !== undefined) { clearTimeout(boundsTimer); boundsTimer = undefined; }
      if (child.isDestroyed() || entry.closing) return;
      const state = { key: entry.key, id: entry.input.id, kind: "state" as const, rect: child.getNormalBounds(),
        minimized: child.isMinimized(), maximized: child.isMaximized(), visible: child.isVisible() && !child.isMinimized() };
      const previous = lastPublished;
      const { x, y, width, height } = state.rect;
      const tolerance = process.platform === "win32" ? 1 : 0;
      if (previous && previous.minimized === state.minimized && previous.maximized === state.maximized && previous.visible === state.visible
        && x === previous.rect.x && y === previous.rect.y && Math.abs(width - previous.rect.width) <= tolerance && Math.abs(height - previous.rect.height) <= tolerance) return;
      lastPublished = state;
      refreshThrottle(); options.onVisibility?.(child);
      send(state);
    };
    const scheduleBoundsPublish = () => {
      if (child.isDestroyed() || entry.closing) return;
      clearTimeout(boundsTimer);
      boundsTimer = setTimeout(publish, 250);
      boundsTimer.unref?.();
    };
    if (process.platform === "win32") { child.on("moved", publish); child.on("resized", publish); }
    child.on("move", scheduleBoundsPublish); child.on("resize", scheduleBoundsPublish); child.on("maximize", publish); child.on("unmaximize", publish);
    child.on("minimize", publish); child.on("restore", publish); child.on("show", publish); child.on("hide", publish);
    child.on("close", event => {
      if (options.isQuitting() || entry.closing) { options.onWillClose?.(child); return; }
      event.preventDefault(); publish(); send({ key: entry.key, id: entry.input.id, kind: "close-request" });
    });
    child.on("closed", () => {
      if (boundsTimer !== undefined) { clearTimeout(boundsTimer); boundsTimer = undefined; }
      entries.delete(entry.key); options.onClosed?.(contents); refreshThrottle();
      if (entry.openerGone) return;
      send({ key: entry.key, id: entry.input.id, kind: "closed" });
      if (options.restoreMainOnLastClose && !options.isQuitting() && !hasWindows() && !parent.isDestroyed() && !parent.isVisible()) showMain();
    });
  };
  parent.webContents.on("did-create-window", didCreate);
  const closeWindows = () => {
    for (const entry of entries.values()) { entry.closing = true; if (entry.window && !entry.window.isDestroyed()) destroy(entry.window); }
    entries.clear();
    refreshThrottle();
  };
  parent.webContents.on("did-navigate", closeWindows);
  const openerGone = () => {
    for (const entry of entries.values()) entry.openerGone = true;
    closeWindows();
  };
  parent.webContents.on("render-process-gone", openerGone);
  parent.webContents.once("destroyed", closeWindows);

  ipcMain.handle(CHANNELS.control, (event, input: FloatWindowControl) => {
    if (event.sender !== parent.webContents || !isTrustedRendererUrl(event.sender.getURL(), options.allowedOrigin)) throw new Error("Untrusted floating window control");
    if (!input || typeof input.key !== "string") throw new Error("Invalid floating window control");
    if (input.action === "showMain") { showMain(); return; }
    const entry = entries.get(input.key), child = entry?.window;
    if (input.action === "close") { if (entry) entry.closing = true; if (child && !child.isDestroyed()) destroy(child); entries.delete(input.key); refreshThrottle(); return; }
    if (!entry || !child || child.isDestroyed()) throw new Error("Floating window is unavailable");
    switch (input.action) {
      case "ready":
        child.show(); if (entry.input.maximized) child.maximize(); if (entry.input.minimized) child.minimize();
        if (entry.rehomeRequested) { entry.rehomeRequested = false; send({ key: entry.key, id: entry.input.id, kind: "rehome" }); }
        break;
      case "focus": if (child.isMinimized()) child.restore(); child.show(); child.focus(); break;
      case "minimize": child.minimize(); break;
      case "maximize": if (child.isMaximized()) child.unmaximize(); else child.maximize(); break;
      case "topmost": if (native) child.setAlwaysOnTop(input.topmost === true); break;
    }
  });
  return {
    windowFor: (key?: string) => key ? entries.get(key)?.window : parent,
    rehomeOffscreen,
    owns, hasWindows, updateTheme,
    hasTitleBarOverlay: (sender: WebContents) => overlay && owns(sender),
    dispose() {
      parent.webContents.removeListener("did-create-window", didCreate);
      parent.webContents.removeListener("did-navigate", closeWindows);
      parent.webContents.removeListener("render-process-gone", openerGone);
      parent.webContents.removeListener("destroyed", closeWindows);
      closeWindows();
      ipcMain.removeHandler(CHANNELS.prepare); ipcMain.removeHandler(CHANNELS.control);
    },
  };
}
