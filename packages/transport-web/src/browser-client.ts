import type { ClientBootstrap, ClientCommandAccepted, ClientCommandRequest, ClientContextScope, ClientEvent, ClientQueryRequest, ClientQueryResponse, ClientTransport, CommandName, QueryName, SessionId, SubscribeOptions, SubscriptionScope, Unsubscribe, WorkspaceId } from '@omp-studio/client-contract';

export interface MobileBrowserSession { workspaceId: WorkspaceId; workspaceName: string; expiresAt: number; }

export interface WebSocketLike { send(data: string): void; close(): void; onopen?: () => void; onmessage?: (event: { data: string }) => void; onclose?: () => void; }
export interface BrowserWebClientOptions {
  baseUrl: string;
  contextId?: string;
  fetcher?: typeof fetch;
  webSocketFactory?: (url: string) => WebSocketLike;
  mobile?: { onDisconnect: () => void };
  headers?: () => Record<string, string>;
  onRecovered?: () => void;
  onSessionLost?: () => void;
  /** Readiness fallback timeout (ms) for normal Web mode against older servers; default 150ms. */
  eventsReadyFallbackMs?: number;
}

const DEFAULT_EVENTS_READY_FALLBACK_MS = 150;

/** Browser-side ClientTransport over the loopback HTTP/WebSocket adapter. */
export class BrowserWebClientTransport implements ClientTransport {
  readonly #connectionListeners = new Set<(connected: boolean) => void>();
  readonly #eventsReadyListeners = new Set<() => void>();
  readonly #waitingReads = new Set<() => void>();
  readonly #sockets = new Map<WebSocketLike, () => void>();
  readonly #retry = new Map<() => void, Unsubscribe>();
  readonly #children = new Set<BrowserWebClientTransport>();
  #parent: BrowserWebClientTransport | undefined;
  #link: "ready" | "recovering" | "offline" = "ready";
  #eventsReady = false;
  #ready: Promise<void> | undefined;
  #scope?: ClientContextScope;
  #contextId: string | undefined;
  reconnect(): void {
    if (this.#closed) return;
    for (const retry of this.#retry.keys()) retry();
    for (const child of this.#children) child.reconnect();
  }
  onConnectionChange(listener: (connected: boolean) => void): Unsubscribe {
    this.#connectionListeners.add(listener);
    return () => { this.#connectionListeners.delete(listener); };
  }
  onEventsReady(listener: () => void): Unsubscribe {
    this.#eventsReadyListeners.add(listener);
    return () => { this.#eventsReadyListeners.delete(listener); };
  }
  get eventsReady(): boolean { return this.#eventsReady; }
  readonly #options: BrowserWebClientOptions;
  readonly #base: string;
  readonly #fetch: typeof fetch;
  readonly #wsFactory?: (url: string) => WebSocketLike;
  #csrf?: string;
  #closed = false;
  #closing: Promise<void> | undefined;
  constructor(options: BrowserWebClientOptions) {
    this.#options = options;
    this.#contextId = options.contextId;
    this.#base = options.baseUrl.replace(/\/$/, "");
    this.#fetch = options.fetcher ?? globalThis.fetch.bind(globalThis);
    if (options.webSocketFactory) this.#wsFactory = options.webSocketFactory;
  }
  async pair(code: string, name?: string): Promise<void> { const r = await this.#fetch(this.#base+'/api/v1/pair',{method:'POST',credentials:'include',headers:{'content-type':'application/json'},body:JSON.stringify({code, name})}); if(!r.ok) throw new Error('pair_failed'); const b=await r.json() as {csrf?:string}; if(typeof b.csrf!=='string') throw new Error('pair_failed'); this.#csrf=b.csrf; }
  request(path: string, method = "GET", body?: unknown): Promise<unknown> { return this.req(path, method, body); }
  async restoreSession(): Promise<MobileBrowserSession> {
    const { csrf, ...session } = await this.req("/api/v1/session", "GET") as MobileBrowserSession & { csrf: string };
    this.#csrf = csrf;
    return session;
  }
  async openContext(scope: ClientContextScope): Promise<ClientTransport> {
    const result = await this.req('/api/v1/context/open', 'POST', scope) as { contextId: string };
    if (this.#closed) {
      await this.sendRequest('/api/v1/context/close', 'POST', {}, result.contextId).catch(() => {});
      throw new Error('transport_closed');
    }
    const client = new BrowserWebClientTransport({ ...this.#options, contextId: result.contextId });
    client.#parent = this;
    this.#children.add(client);
    client.#scope = scope;
    if (this.#csrf !== undefined) client.#csrf = this.#csrf;
    return client;
  }
  async bootstrap(): Promise<ClientBootstrap> {
    if (this.#closed) throw new Error('transport_closed');
    // A bootstrap issued during recovery belongs to the logical link, not
    // to a possibly short-lived retry socket. req() waits for that link.
    if (this.#link === "ready") await this.#ready;
    if (this.#closed) throw new Error('transport_closed');
    const state = await this.req('/api/v1/bootstrap','GET') as ClientBootstrap;
    if (this.#scope && state.selected.sessionId) this.#scope = { ...this.#scope, sessionId: state.selected.sessionId };
    return state;
  }
  async query<T extends QueryName>(request: ClientQueryRequest<T>, signal?: AbortSignal): Promise<ClientQueryResponse<T>> {
    return this.req('/api/v1/query', 'POST', request, signal) as Promise<ClientQueryResponse<T>>;
  }

  private finishRecovery(state: "ready" | "offline"): void {
    this.#link = state;
    for (const resume of this.#waitingReads) resume();
  }

  /** The root baseline can return while a child is still reopening its
   * context. Never let a child read fall through to the root HTTP endpoint. */
  private waitForContext(signal?: AbortSignal): Promise<void> {
    return new Promise(resolve => {
      const resume = () => {
        this.#waitingReads.delete(resume);
        signal?.removeEventListener("abort", resume);
        resolve();
      };
      this.#waitingReads.add(resume);
      signal?.addEventListener("abort", resume, { once: true });
    });
  }

  async command<T extends CommandName>(request: ClientCommandRequest<T>): Promise<ClientCommandAccepted<T>> { return this.req('/api/v1/command','POST',request) as Promise<ClientCommandAccepted<T>>; }
  subscribe(scope: SubscriptionScope, listener: (event: ClientEvent) => void, options?: SubscribeOptions): Unsubscribe {
    if (this.#closed) throw new Error("transport_closed");
    if (!this.#options.onRecovered) return this.subscribeOnce(scope, listener, options);
    return this.subscribeRecovering(scope, listener, options);
  }

  private subscribeRecovering(scope: SubscriptionScope, listener: (event: ClientEvent) => void, options?: SubscribeOptions): Unsubscribe {
    let stopped = false;
    let off: Unsubscribe | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let attempts = this.#link === "ready" ? 0 : 1;

    const connected = () => {
      if (!attempts) return;
      attempts = 0;
      for (const notify of this.#connectionListeners) notify(true);
      this.#options.onRecovered?.();
    };
    const lost = () => {
      if (stopped || this.#closed || timer) return;
      // The socket has already been detached. Keep the logical subscription,
      // including its history opt-in, across failed handshake attempts.
      off = undefined;
      this.#eventsReady = false;
      if (this.#link === "ready") {
        this.#link = "recovering";
        for (const notify of this.#connectionListeners) notify(false);
        this.#options.mobile?.onDisconnect();
      }
      if (stopped || this.#closed) return;
      if (++attempts > 8) { this.finishRecovery("offline"); return; }
      timer = setTimeout(() => { timer = undefined; void connect(); }, Math.min(1000 * 2 ** (attempts - 1), 15000));
    };
    const connect = async () => {
      try {
        if (attempts) {
          this.#link = "recovering";
          await this.restoreSession();
          if (stopped || this.#closed) return;
          if (this.#scope) {
            const previous = this.#contextId;
            this.#contextId = undefined;
            if (previous) await this.sendRequest('/api/v1/context/close', 'POST', {}, previous).catch(() => {});
            if (stopped || this.#closed) return;
            const result = await this.req('/api/v1/context/open', 'POST', this.#scope) as { contextId: string };
            if (stopped || this.#closed) {
              await this.sendRequest('/api/v1/context/close', 'POST', {}, result.contextId).catch(() => {});
              return;
            }
            this.#contextId = result.contextId;
          }
        }
        // The socket's own ready barrier completes recovery. A failed or
        // superseded socket must never resume reads from a later attempt.
        off = this.subscribeOnce(scope, listener, options, { connected, lost });
      } catch (error) {
        if (stopped || this.#closed) return;
        if (error instanceof Error && error.message === "unauthenticated") {
          attempts = 8;
          this.#options.onSessionLost?.();
        }
        lost();
      }
    };
    const retry = () => {
      // A sibling may already be healthy, or in the middle of a rebind.
      if (stopped || this.#closed || (!timer && this.#link !== "offline")) return;
      clearTimeout(timer);
      timer = undefined;
      attempts = 1;
      void connect();
    };
    const stop = () => {
      if (stopped) return;
      stopped = true;
      clearTimeout(timer);
      this.#retry.delete(retry);
      off?.();
      if (this.#link === "recovering") this.finishRecovery("offline");
    };
    this.#retry.set(retry, stop);
    void connect();
    return stop;
  }

  private subscribeOnce(
    scope: SubscriptionScope,
    listener: (event: ClientEvent) => void,
    options?: SubscribeOptions,
    recovery?: { connected(): void; lost(): void },
  ): Unsubscribe {
    if (!this.#wsFactory) throw new Error("websocket_unavailable");
    const wantHistoryEvents = options?.acceptHistoryChanged !== false;
    const params = new URLSearchParams();
    if (this.#contextId) params.set("contextId", this.#contextId);
    if (wantHistoryEvents) params.set("historyEvents", "1");
    const query = params.toString();
    const socket = this.#wsFactory(this.#base.replace(/^http/, "ws") + "/api/v1/events" + (query ? "?" + query : ""));
    this.#eventsReady = false;
    const phone = this.#options.mobile && !recovery;
    let barrier: "pending" | "fallback" | "confirmed" = "pending";
    let timeout: ReturnType<typeof setTimeout> | undefined;
    let resolveReady!: () => void;
    let rejectReady!: (error: Error) => void;
    const ready = new Promise<void>((resolve, reject) => { resolveReady = resolve; rejectReady = reject; });
    this.#ready = ready;
    void ready.catch(() => {}); // Direct event subscribers may never bootstrap.

    const releaseBarrier = (serverReady: boolean) => {
      if (!this.#sockets.has(socket) || barrier === "confirmed" || (barrier === "fallback" && !serverReady)) return;
      clearTimeout(timeout);
      const first = barrier === "pending";
      barrier = serverReady ? "confirmed" : "fallback";
      if (first) {
        resolveReady();
        if (recovery) this.finishRecovery("ready");
      }
      // A late server acknowledgement after a fallback merits another
      // directory reconcile, but never a second bootstrap or command replay.
      this.#eventsReady = true;
      for (const notify of [...this.#eventsReadyListeners]) {
        try { notify(); } catch {}
      }
      // Reopen the client's event gate synchronously, before the first
      // history change can arrive (including a legacy server's first frame).
      if (first && this.#sockets.has(socket)) recovery?.connected();
    };
    const fallback = () => {
      if (barrier !== "pending" || timeout !== undefined || !this.#sockets.has(socket)) return;
      timeout = setTimeout(() => releaseBarrier(false), this.#options.eventsReadyFallbackMs ?? DEFAULT_EVENTS_READY_FALLBACK_MS);
    };
    const detach = () => {
      if (!this.#sockets.delete(socket)) return false;
      clearTimeout(timeout);
      if (this.#ready === ready) {
        this.#ready = undefined;
        this.#eventsReady = false;
      }
      if (barrier === "pending") rejectReady(new Error(this.#closed ? "transport_closed" : "event_stream_closed"));
      return true;
    };
    const teardown = () => { if (detach()) socket.close(); };
    this.#sockets.set(socket, teardown);
    if (phone) timeout = setTimeout(() => socket.close(), 8_000);
    socket.onopen = () => {
      if (!this.#sockets.has(socket)) return;
      try {
        socket.send(JSON.stringify(wantHistoryEvents ? { scope, historyEvents: true } : { scope }));
      } catch {
        socket.close();
        return;
      }
      if (!phone) fallback();
    };
    socket.onmessage = ({ data }) => {
      if (!this.#sockets.has(socket)) return;
      try {
        const frame = JSON.parse(data) as ClientEvent | { kind: "mobile.ready" } | { kind: "events.ready" };
        if (frame.kind === "events.ready") {
          releaseBarrier(true);
        } else if (frame.kind === "mobile.ready") {
          // The phone server sends only mobile.ready. The paired Web UI
          // also uses the disconnect hook, but negotiates history separately.
          if (!wantHistoryEvents || phone) releaseBarrier(true);
          else fallback();
        } else {
          if (barrier === "pending" && !phone) releaseBarrier(false);
          if (!this.#sockets.has(socket)) return;
          if (frame.kind === "snapshot" && this.#scope) this.#scope = { ...this.#scope, sessionId: frame.snapshot.sessionId as SessionId };
          listener(frame);
        }
      } catch {}
    };
    socket.onclose = () => {
      if (!detach()) return;
      if (recovery) recovery.lost();
      else this.#options.mobile?.onDisconnect();
    };
    return teardown;
  }

  close(): Promise<void> {
    if (this.#closing) return this.#closing;
    if (this.#parent) this.#parent.#children.delete(this);
    this.#closing = this.#contextId
      ? this.req('/api/v1/context/close', 'POST', {}).then(() => {})
      : Promise.resolve();
    this.#closed = true;
    this.#eventsReady = false;
    this.finishRecovery("offline");
    for (const stop of this.#retry.values()) stop();
    for (const teardown of this.#sockets.values()) teardown();
    this.#eventsReadyListeners.clear();
    this.#connectionListeners.clear();
    return this.#closing;
  }

  private async req(path: string, method: string, body?: unknown, signal?: AbortSignal): Promise<unknown> {
    signal?.throwIfAborted();
    // Session restoration and context/open must not wait on the very
    // subscription they are establishing.
    const needsLink = path === '/api/v1/bootstrap' || (this.#scope && path === '/api/v1/query');
    if (needsLink && this.#link === "recovering") {
      await this.waitForContext(signal);
      signal?.throwIfAborted();
    }
    if (this.#closed) throw new Error('transport_closed');
    if (this.#link !== "ready" && (needsLink || path === '/api/v1/command')) throw new Error('connection_lost');
    const contextId = this.#contextId;
    const response = await this.sendRequest(path, method, body, contextId, signal);
    if (needsLink && this.#scope && contextId !== this.#contextId) throw new Error('connection_lost');
    return response;
  }

  private async sendRequest(path: string, method: string, body: unknown, contextId?: string, signal?: AbortSignal): Promise<unknown> {
    const headers: Record<string, string> = { ...this.#options.headers?.() };
    if (contextId) headers['X-Studio-Context'] = contextId;
    const init: RequestInit = { method, credentials: 'include', headers, ...(signal && { signal }) };
    if (body !== undefined) {
      headers['content-type'] = 'application/json';
      headers['X-Studio-CSRF'] = this.#csrf ?? '';
      init.body = JSON.stringify(body);
    }
    const response = await this.#fetch(this.#base + path, init);
    if (!response.ok) {
      const error = await response.json().catch(() => ({})) as { message?: string; error?: string };
      if (error.error === "body_too_large" && path === "/api/v1/command" &&
        ["workspace.file.writeText", "fs.file.writeText"].includes((body as ClientCommandRequest).commandName)) {
        throw { code: "INVALID_ARGUMENT", reason: "fileFrameTooLarge", message: "Request exceeds the Web Host transfer limit." };
      }
      throw new Error(error.message ?? error.error ?? `http_${response.status}`);
    }
    return response.json();
  }
}
