import { randomUUID } from "node:crypto";
import { watch, type FSWatcher } from "node:fs";
import { lstat, readFile, readdir, unlink } from "node:fs/promises";
import { join } from "node:path";
import type { WebContents } from "electron";
import type { ManagedBrowserPage } from "@omp-studio/studio-protocol";
import { desktopText } from "./desktop-language-shared.js";
import { normalizeBrowserAddress } from "./managed-browser-address.js";
import type { RelayDownloadItem } from "./managed-browser-shared.js";
import type { DesktopManagedBrowser, ManagedBrowserRuntime } from "./managed-browser.js";

type OverlayAction = "mount" | "unmount" | "hide" | "show";
interface Descriptor { version: number; sessionId: string; generation: string; endpoint: string; pid: number; }
// The relay protocol is pinned to the OMP runtime. Keep its native fields separate from Studio's tab identity.
const DOWNLOADS_PROTOCOL_VERSION = 2;
const DOWNLOAD_NAMING_TIMEOUT_MS = 2_000;
const DOWNLOAD_START_TIMEOUT_MS = 15_000;
interface TabSnapshot {
  studioPageId: string;
  studioDocumentId?: string;
  tabId: number;
  url: string;
  title: string;
  active: boolean;
  discarded: boolean;
  windowId: number;
  pinned: boolean;
  groupId: number;
  openerTabId?: number;
  status: "loading" | "complete" | "unloaded";
}
type NavigateRequest = { op: "navigateTab"; tabId: number; action: "goto" | "back" | "forward" | "reload"; url?: string; timeoutMs: number };
type RelayRequest = { t: "rpc"; id: number } & (
  | { op: "attach" | "detach" | "removeTab" | "activateTab"; tabId: number }
  | { op: "createTab"; url: string; active?: boolean }
  | { op: "send"; tabId: number; sessionId?: string; method: string; params?: Record<string, unknown> }
  | NavigateRequest
  | { op: "allowDownloads"; url: string }
  | { op: "nameDownloads"; active: boolean }
  | { op: "nameDownload"; downloadId: number; filename?: string }
  | { op: "download"; tabId: number; url: string }
  | { op: "group" | "ungroup"; tabIds: number[] }
  | { op: "overlay"; tabId: number; action: OverlayAction }
);
type IncomingMessage = RelayRequest
  | { t: "studioControlResult"; id: number; ok: boolean; error?: string }
  | { t: "reload" | "input" | "callResult" };
interface PendingDownload {
  pageId: string;
  url: string;
  resolve(id: number): void;
  reject(error: Error): void;
}
interface Attached { contents: WebContents; message: (event: Electron.Event, method: string, params: Record<string, unknown>, sessionId?: string) => void; detach: (event: Electron.Event, reason: string) => void; }
interface Link {
  descriptor: Descriptor;
  socket: WebSocket;
  signatures: Map<number, string>;
  attached: Map<number, Attached>;
  controls: Map<number, { resolve(): void; reject(error: Error): void; timer: NodeJS.Timeout }>;
  ready: boolean;
  nameDownloads: boolean;
  pendingNames: Map<number, (filename?: string) => void>;
  pendingDownloads: Set<PendingDownload>;
}

export class ManagedBrowserRelay implements ManagedBrowserRuntime {
  readonly #links = new Map<string, Link>();
  readonly #pageNumbers = new Map<string, number>();
  readonly #pagesByNumber = new Map<number, string>();
  readonly #openerNumbers = new Map<string, number>();
  readonly #instance = randomUUID();
  #nextPage = 1;
  #nextControl = 1;
  #disposed = false;
  #scanning = false;
  #rescan = false;
  #watchDir = "";
  #watcher: FSWatcher | undefined;
  #watchDebounce: NodeJS.Timeout | undefined;
  readonly #timer: NodeJS.Timeout;

  constructor(readonly options: { manager: DesktopManagedBrowser; directory(): string }) {
    options.manager.setRuntime(this);
    this.#timer = setInterval(() => { void this.#scan(); }, 5000);
    this.#timer.unref();
    void this.#scan();
  }
  #scheduleScan(): void {
    if (this.#disposed || this.#watchDebounce) return;
    this.#watchDebounce = setTimeout(() => {
      this.#watchDebounce = undefined;
      void this.#scan();
    }, 80);
    this.#watchDebounce.unref();
  }
  #syncWatcher(target: string): void {
    if (this.#disposed || this.#watchDir === target) return;
    this.#watcher?.close();
    this.#watcher = undefined;
    this.#watchDir = "";
    try {
      const watcher = watch(target, () => this.#scheduleScan());
      watcher.on("error", () => {
        if (this.#watcher === watcher) {
          watcher.close();
          this.#watcher = undefined;
          this.#watchDir = "";
        }
      });
      watcher.unref();
      this.#watcher = watcher;
      this.#watchDir = target;
    } catch {
      // Directory does not exist yet; fallback timer will pick it up once created.
    }
  }
  async #scan(): Promise<void> {
    if (this.#disposed) return;
    if (this.#scanning) { this.#rescan = true; return; }
    this.#scanning = true;
    try {
      do {
        this.#rescan = false;
        await this.options.manager.ready;
        if (this.#disposed) return;
        const rootDir = this.options.directory();
        const directory = join(rootDir, "managed-browser");
        let files: string[];
        try {
          files = await readdir(directory);
          this.#syncWatcher(directory);
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code === "ENOENT") {
            this.#syncWatcher(rootDir);
            continue;
          }
          throw error;
        }
        const candidates: { descriptor: Descriptor; modified: number }[] = [];
        for (const file of files) {
          if (!file.endsWith(".json")) continue;
          const filename = join(directory, file);
          let info;
          try { info = await lstat(filename); } catch { continue; }
          if (!info.isFile() || info.isSymbolicLink() || info.size > 4096) continue;
          let descriptor: Descriptor;
          try { descriptor = JSON.parse(await readFile(filename, "utf8")) as Descriptor; } catch { continue; }
          if (descriptor.version !== 1 || typeof descriptor.sessionId !== "string" || typeof descriptor.generation !== "string") continue;
          if (typeof descriptor.pid !== "number" || !Number.isInteger(descriptor.pid) || descriptor.pid <= 0) continue;
          let endpoint: URL;
          try { endpoint = new URL(descriptor.endpoint); } catch { continue; }
          if (endpoint.protocol !== "http:" || endpoint.hostname !== "127.0.0.1" || endpoint.username || endpoint.password || endpoint.search || endpoint.hash || !/^\/managed\/[a-f0-9]{64}$/u.test(endpoint.pathname)) continue;
          descriptor = { ...descriptor, endpoint: endpoint.href };
          try {
            process.kill(descriptor.pid, 0);
          } catch (error) {
            if ((error as NodeJS.ErrnoException).code === "ESRCH") await unlink(filename).catch(() => {});
            continue;
          }
          candidates.push({ descriptor, modified: info.mtimeMs });
        }
        const selected = new Set<string>();
        candidates.sort((first, second) => second.modified - first.modified || second.descriptor.generation.localeCompare(first.descriptor.generation));
        for (const { descriptor } of candidates) {
          if (selected.has(descriptor.sessionId)) continue;
          const current = this.#links.get(descriptor.sessionId);
          if (current?.descriptor.generation === descriptor.generation && current.socket.readyState < WebSocket.CLOSING) { selected.add(descriptor.sessionId); continue; }
          try {
            const response = await fetch(descriptor.endpoint + "/json/list", { signal: AbortSignal.timeout(1000) });
            if (!response.ok) continue;
            await response.body?.cancel();
          } catch { continue; }
          if (this.#disposed) return;
          selected.add(descriptor.sessionId);
          if (current) this.#disconnect(current);
          this.#connect(descriptor);
        }
      } while (this.#rescan && !this.#disposed);
    } catch (error) {
      if (!this.#disposed) console.warn("[managed-browser] Descriptor discovery failed", (error as NodeJS.ErrnoException).code ?? "unavailable");
    } finally { this.#scanning = false; }
  }
  #number(page: ManagedBrowserPage): number {
    let number = this.#pageNumbers.get(page.id);
    if (number === undefined) { number = this.#nextPage++; this.#pageNumbers.set(page.id, number); this.#pagesByNumber.set(number, page.id); }
    return number;
  }
  #snapshot(page: ManagedBrowserPage): TabSnapshot {
    const manager = this.options.manager;
    const opener = page.opener?.pageId ? manager.store.page(page.opener.pageId) : undefined;
    if (opener?.sessionId === page.sessionId) this.#openerNumbers.set(page.id, this.#number(opener));
    const openerTabId = this.#openerNumbers.get(page.id);
    const tabId = this.#number(page);
    const released = page.status === "released";
    const crashed = page.status === "crashed";
    return {
      studioPageId: page.id, ...(page.documentId ? { studioDocumentId: page.documentId } : {}),
      tabId, url: page.url, title: page.title,
      active: manager.store.state(page.sessionId).activePageId === page.id,
      discarded: crashed || page.devtools || manager.isReleased(page.id),
      windowId: 1, pinned: false, groupId: -1,
      ...(openerTabId === undefined ? {} : { openerTabId }),
      status: page.status === "loading" ? "loading" : released || crashed ? "unloaded" : "complete",
    };
  }
  #send(link: Link, message: unknown): void { if (link.socket.readyState === WebSocket.OPEN) link.socket.send(JSON.stringify(message)); }
  #connect(descriptor: Descriptor): void {
    const socket = new WebSocket(descriptor.endpoint.replace(/^http:/u, "ws:") + "/ext");
    const link: Link = {
      descriptor, socket, signatures: new Map(), attached: new Map(), controls: new Map(), ready: false,
      nameDownloads: false, pendingNames: new Map(), pendingDownloads: new Set(),
    };
    this.#links.set(descriptor.sessionId, link);
    this.options.manager.store.connection(descriptor.sessionId, "connecting");
    socket.addEventListener("open", () => {
      const tabs = this.options.manager.pages(descriptor.sessionId).map(page => this.#snapshot(page));
      for (const tab of tabs) link.signatures.set(tab.tabId, JSON.stringify(tab));
      // The embedded host provides tab, debugger and download events. Extension reload, overlay and panel are Chrome-only.
      this.#send(link, {
        t: "hello",
        userAgent: `OMP Studio Electron/${process.versions.electron ?? ""}`,
        browserVersion: process.versions.chrome ? `Chrome/${process.versions.chrome}` : "Chrome/unknown",
        tabs,
        attachedTabIds: [],
        discardedTabsProtocol: 1,
        downloadsProtocol: DOWNLOADS_PROTOCOL_VERSION,
        instanceId: this.#instance,
        browserSession: this.#instance,
      });
      const control = this.options.manager.store.initialControl(descriptor.sessionId) ?? "agent";
      void this.#requestControl(link, control === "waiting" ? "human" : control).then(() => {
        if (socket.readyState !== WebSocket.OPEN) return;
        link.ready = true; this.options.manager.store.connection(descriptor.sessionId, "connected");
        if (control === "waiting") this.options.manager.store.control(descriptor.sessionId, "human");
      }).catch(() => socket.close());
    });
    socket.addEventListener("message", event => {
      let message: IncomingMessage | null;
      try { message = JSON.parse(String(event.data)); } catch { socket.close(); return; }
      if (!message || typeof message !== "object") { socket.close(); return; }
      switch (message.t) {
        case "studioControlResult": {
          const pending = link.controls.get(message.id);
          if (pending) { clearTimeout(pending.timer); link.controls.delete(message.id); if (message.ok) pending.resolve(); else pending.reject(new Error(message.error ?? desktopText("浏览器控制权交接失败。", "Browser control handoff failed."))); }
          return;
        }
        case "rpc":
          void this.#rpc(link, message).then(result => this.#send(link, { t: "rpcResult", id: message.id, ok: true, result }), error => this.#send(link, { t: "rpcResult", id: message.id, ok: false, error: error instanceof Error ? error.message : desktopText("浏览器操作失败", "Browser operation failed") }));
          return;
        case "reload":
        case "input":
        case "callResult":
          // Electron is an embedded browser host rather than a Chrome extension, so extension reload,
          // page-overlay input pushes, and side-panel call replies are safe no-ops.
          return;
      }
    });
    socket.addEventListener("close", () => this.#disconnect(link));
    socket.addEventListener("error", () => socket.close());
  }
  #disconnect(link: Link): void {
    for (const pending of link.controls.values()) { clearTimeout(pending.timer); pending.reject(new Error(desktopText("浏览器控制权交接期间，Runtime 已断开连接。", "Runtime disconnected during browser control handoff."))); }
    link.controls.clear();
    for (const finish of link.pendingNames.values()) finish();
    for (const pending of link.pendingDownloads) pending.reject(new Error(desktopText("下载开始前，Runtime 已断开连接。", "Runtime disconnected before the download started.")));
    for (const tabId of [...link.attached.keys()]) this.#detach(link, tabId);
    link.ready = false;
    if (link.socket.readyState < WebSocket.CLOSING) link.socket.close();
    if (this.#links.get(link.descriptor.sessionId) === link) {
      this.#links.delete(link.descriptor.sessionId);
      this.options.manager.store.connection(link.descriptor.sessionId, "disconnected");
    }
  }
  #requestControl(link: Link, control: "human" | "agent"): Promise<void> {
    if (link.socket.readyState !== WebSocket.OPEN) return Promise.reject(new Error(desktopText("Runtime 浏览器连接不可用。", "Runtime browser connection is unavailable.")));
    const id = this.#nextControl++;
    return new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => { link.controls.delete(id); reject(new Error(desktopText("浏览器交接仍在等待当前操作，请在操作完成后重试。", "Browser handoff is still waiting for the current operation. Retry after it finishes."))); }, 60000);
      link.controls.set(id, { resolve, reject, timer });
      this.#send(link, { t: "studioControl", id, control });
    });
  }
  async control(sessionId: string, control: "human" | "agent"): Promise<void> {
    const link = this.#links.get(sessionId);
    if (!link) return;
    await this.#requestControl(link, control);
    if (control === "human") {
      link.nameDownloads = false;
      for (const finish of link.pendingNames.values()) finish();
    }
    this.changed(sessionId);
  }
  changed(sessionId: string): void {
    const link = this.#links.get(sessionId);
    if (!link || link.socket.readyState !== WebSocket.OPEN) return;
    const liveIds = new Set<number>();
    for (const page of this.options.manager.pages(sessionId)) {
      const tab = this.#snapshot(page), signature = JSON.stringify(tab); liveIds.add(tab.tabId);
      if (link.signatures.get(tab.tabId) === signature) continue;
      this.#send(link, { t: link.signatures.has(tab.tabId) ? "tabUpdated" : "tabCreated", tab });
      link.signatures.set(tab.tabId, signature);
    }
    for (const tabId of [...link.signatures.keys()]) if (!liveIds.has(tabId)) { this.#send(link, { t: "tabRemoved", tabId }); link.signatures.delete(tabId); }
  }
  ownsDebugger(pageId: string): boolean {
    const tabId = this.#pageNumbers.get(pageId);
    return tabId !== undefined && [...this.#links.values()].some(link => link.attached.has(tabId));
  }
  closed(pageId: string): void {
    const tabId = this.#pageNumbers.get(pageId);
    if (tabId === undefined) return;
    for (const link of this.#links.values()) if (link.attached.has(tabId)) this.#detach(link, tabId);
    if (!this.options.manager.store.page(pageId)) {
      this.#pageNumbers.delete(pageId);
      this.#pagesByNumber.delete(tabId);
      this.#openerNumbers.delete(pageId);
    }
  }
  #page(link: Link, tabId: number | undefined): ManagedBrowserPage {
    const pageId = tabId === undefined ? undefined : this.#pagesByNumber.get(tabId);
    const page = pageId ? this.options.manager.store.page(pageId) : undefined;
    if (!page || page.sessionId !== link.descriptor.sessionId) throw new Error(desktopText("此浏览器页面不属于已连接的对话。", "This browser page does not belong to the connected chat."));
    return page;
  }
  async #attach(link: Link, tabId: number): Promise<WebContents> {
    const page = this.#page(link, tabId);
    const contents = await this.options.manager.ensure(page.id);
    const release = this.options.manager.holdActivity(page.id);
    try {
      const existing = link.attached.get(tabId);
      if (existing) {
        if (contents.debugger.isAttached()) return contents;
        contents.debugger.removeListener("message", existing.message);
        contents.debugger.removeListener("detach", existing.detach);
        link.attached.delete(tabId);
      }
      if (contents.isDevToolsOpened()) throw new Error(desktopText("开发者工具已打开，请关闭后再交还浏览器控制权。", "DevTools is open. Return browser control after closing DevTools."));
      if (!contents.debugger.isAttached()) contents.debugger.attach("1.3");
      const message = (_event: Electron.Event, method: string, params: Record<string, unknown>, sessionId?: string) => this.#send(link, { t: "cdpEvent", tabId, method, params, ...(sessionId ? { sessionId } : {}) });
      const detach = (_event: Electron.Event, reason: string) => {
        contents.debugger.removeListener("message", message); link.attached.delete(tabId);
        this.#send(link, { t: "detached", tabId, reason, relayInitiated: this.options.manager.store.state(page.sessionId).control !== "agent" });
      };
      link.attached.set(tabId, { contents, message, detach });
      contents.debugger.on("message", message); contents.debugger.once("detach", detach);
      return contents;
    } finally { release(); }
  }
  #detach(link: Link, tabId: number): void {
    const attached = link.attached.get(tabId);
    if (!attached) return;
    link.attached.delete(tabId);
    attached.contents.debugger.removeListener("message", attached.message); attached.contents.debugger.removeListener("detach", attached.detach);
    if (!attached.contents.isDestroyed() && attached.contents.debugger.isAttached()) attached.contents.debugger.detach();
    this.#send(link, { t: "detached", tabId, reason: "studio-control", relayInitiated: true });
  }
  downloadStarted(page: ManagedBrowserPage, item: RelayDownloadItem, programmatic: boolean) {
    // A popup can close while its download is still active. Keep its original tab ID until the item settles.
    const tabId = this.#number(page);
    const publish = (download: RelayDownloadItem) => {
      const link = this.#links.get(page.sessionId);
      if (link) this.#send(link, { t: "download", download, tabId });
    };
    const link = this.#links.get(page.sessionId);
    if (!link) return { publish };
    const name = link.nameDownloads && this.options.manager.store.initialControl(page.sessionId) !== "human"
      ? new Promise<string | undefined>(resolve => {
          const finish = (filename?: string) => {
            clearTimeout(timer);
            link.pendingNames.delete(item.id);
            resolve(filename);
          };
          const timer = setTimeout(finish, DOWNLOAD_NAMING_TIMEOUT_MS);
          link.pendingNames.set(item.id, finish);
        })
      : undefined;
    publish(item);
    if (programmatic) {
      for (const pending of link.pendingDownloads) {
        if (pending.pageId !== page.id || pending.url !== item.url) continue;
        link.pendingDownloads.delete(pending);
        pending.resolve(item.id);
        break;
      }
    }
    if (!name) return { publish };
    return { publish, chooseName: async () => {
      const filename = await name;
      return this.#links.get(page.sessionId) === link && link.socket.readyState === WebSocket.OPEN ? filename : undefined;
    } };
  }
  async #download(link: Link, page: ManagedBrowserPage, address: string): Promise<{ downloadId: number }> {
    const url = URL.parse(address);
    if (!url || (url.protocol !== "http:" && url.protocol !== "https:") || url.username || url.password) {
      throw new Error(desktopText("请输入不含凭据的 HTTP 或 HTTPS 下载地址。", "Enter an HTTP or HTTPS download URL without embedded credentials."));
    }
    url.hash = "";
    const contents = await this.options.manager.ensure(page.id);
    const release = this.options.manager.holdActivity(page.id);
    let pending!: PendingDownload;
    const promise = new Promise<number>((resolve, reject) => { pending = { pageId: page.id, url: url.href, resolve, reject }; });
    const timer = setTimeout(() => pending.reject(new Error(desktopText("浏览器未开始下载。", "The browser did not start the download."))), DOWNLOAD_START_TIMEOUT_MS);
    link.pendingDownloads.add(pending);
    try {
      contents.downloadURL(url.href);
      return { downloadId: await promise };
    } finally {
      clearTimeout(timer);
      link.pendingDownloads.delete(pending);
      release();
    }
  }
  async #navigate(page: ManagedBrowserPage, request: NavigateRequest): Promise<{ tab: TabSnapshot }> {
    const manager = this.options.manager;
    const contents = await manager.ensure(page.id);
    const release = manager.holdActivity(page.id);
    let finished!: () => void;
    const promise = new Promise<void>(resolve => { finished = resolve; });
    const sameDocument = (_event: Electron.Event, _url: string, mainFrame: boolean) => {
      if (mainFrame) finished();
    };
    contents.once("did-stop-loading", finished);
    contents.on("did-navigate-in-page", sameDocument);
    contents.once("destroyed", finished);
    const timer = setTimeout(finished, request.timeoutMs); // The native relay returns the current snapshot on timeout.
    try {
      switch (request.action) {
        case "goto": {
          if (!request.url) throw new Error(desktopText("导航需要网址。", "Navigation requires a URL."));
          await Promise.race([promise, contents.loadURL(normalizeBrowserAddress(request.url)).catch(error => {
            if ((error as { code?: string }).code !== "ERR_ABORTED") throw error;
          })]);
          break;
        }
        case "back":
          if (contents.navigationHistory.canGoBack()) { contents.navigationHistory.goBack(); await promise; }
          break;
        case "forward":
          if (contents.navigationHistory.canGoForward()) { contents.navigationHistory.goForward(); await promise; }
          break;
        case "reload":
          contents.reload();
          await promise;
          break;
        default:
          throw new Error(desktopText(`不支持的浏览器导航方式 ${String(request.action)}。`, `Unsupported browser navigation ${String(request.action)}.`));
      }
      this.changed(page.sessionId);
      const current = manager.store.page(page.id);
      if (!current) throw new Error(desktopText("浏览器页面已关闭。", "Browser page no longer exists."));
      return { tab: this.#snapshot(current) };
    } finally {
      clearTimeout(timer);
      contents.removeListener("did-stop-loading", finished);
      contents.removeListener("did-navigate-in-page", sameDocument);
      contents.removeListener("destroyed", finished);
      release();
    }
  }
  async #rpc(link: Link, request: RelayRequest): Promise<unknown> {
    const manager = this.options.manager, sessionId = link.descriptor.sessionId;
    const operation = request.op;
    if (["detach", "attach", "send", "removeTab", "activateTab", "navigateTab", "download", "overlay"].includes(request.op)) {
      const tabId = "tabId" in request ? request.tabId : undefined;
      if (typeof tabId !== "number" || !Number.isSafeInteger(tabId) || tabId < 1) {
        throw new Error(desktopText("无效的浏览器标签页编号。", "Invalid browser tab ID."));
      }
    }
    if (request.op === "detach") { this.#detach(link, request.tabId); return {}; }
    if (manager.store.initialControl(sessionId) === "human" && ["createTab", "removeTab", "activateTab", "navigateTab", "download"].includes(request.op)) throw new Error(desktopText("此对话的浏览器正由用户控制。", "This chat's browser is under human control."));
    switch (request.op) {
      case "createTab":
        return {
          tab: this.#snapshot(
            await manager.create(
              sessionId,
              request.url ?? "about:blank",
              "agent",
              undefined,
              undefined,
              request.active === false ? { active: false } : undefined,
            ),
          ),
        };
      case "removeTab": { const page = this.#page(link, request.tabId); await manager.close(sessionId, page.id); return {}; }
      case "activateTab": { const page = this.#page(link, request.tabId); manager.store.select(sessionId, page.id); return {}; }
      case "group": return { grouped: {} };
      case "ungroup": return {};
      case "attach": await this.#attach(link, request.tabId); return {};
      case "overlay": return {};
      case "navigateTab": return this.#navigate(this.#page(link, request.tabId), request);
      case "download": return this.#download(link, this.#page(link, request.tabId), request.url);
      case "allowDownloads":
        // Electron exposes no Chrome automatic-downloads setting. Existing save preferences still apply.
        return { origin: new URL(request.url).origin, setting: null, changed: false };
      case "nameDownloads":
        link.nameDownloads = request.active;
        if (!request.active) for (const finish of link.pendingNames.values()) finish();
        return {};
      case "nameDownload": {
        const { filename } = request;
        if (filename !== undefined && (
          typeof filename !== "string" || !filename || filename === "." || filename === ".."
          || /[/\\:<>"|?*\p{Cc}]/u.test(filename)
          || /[. ]$/u.test(filename)
          || /^(?:CON|PRN|AUX|NUL|CLOCK\$|CONIN\$|CONOUT\$|COM[1-9¹²³]|LPT[1-9¹²³])(?: *\.| *$)/iu.test(filename)
        )) {
          throw new Error(desktopText("下载文件名不能包含目录或特殊字符。", "The download name must be a plain file name."));
        }
        link.pendingNames.get(request.downloadId)?.(filename);
        return {};
      }
      case "send": {
        await this.#attach(link, request.tabId);
        if (typeof request.method !== "string" || !request.method) throw new Error(desktopText("缺少 CDP 方法。", "Missing CDP method."));
        if (request.method === "Page.bringToFront") return {};
        if (request.method === "Browser.setDownloadBehavior") {
          if (request.params?.behavior === "allow" && typeof request.params.downloadPath === "string") {
            await manager.setDownloadDirectory(this.#page(link, request.tabId).id, request.params.downloadPath);
          }
          return {};
        }
        return manager.agentCommand(this.#page(link, request.tabId).id, request.method, request.params, request.sessionId);
      }
      default: throw new Error(desktopText(`不支持的 Studio 浏览器操作：${String(operation)}`, `Unsupported Studio browser operation: ${String(operation)}`));
    }
  }
  async dispose(): Promise<void> {
    this.#disposed = true;
    clearInterval(this.#timer);
    if (this.#watchDebounce) { clearTimeout(this.#watchDebounce); this.#watchDebounce = undefined; }
    this.#watcher?.close();
    this.#watcher = undefined;
    this.#watchDir = "";
    for (const link of [...this.#links.values()]) this.#disconnect(link);
  }
}
