/**
 * Renderer-side Desktop transport: forwards typed envelopes between the
 * Renderer and the Desktop shell's `OmpStudioDesktopApi` 1:1. Electron IPC
 * already copies payloads, so nothing is cloned here.
 *
 * `close()` is idempotent and unsubscribes every active listener; no
 * operation is accepted afterwards.
 */

import type {
  ClientBootstrap,
  ClientContextScope,
  ClientCommandAccepted,
  ClientCommandRequest,
  ClientEvent,
  ClientQueryRequest,
  ClientQueryResponse,
  ClientTransport,
  CommandName,
  QueryName,
  SubscriptionScope,
  Unsubscribe,
} from "@omp-studio/client-contract";

import type { OmpStudioDesktopApi } from "./desktop-api.js";

class TransportClosedError extends Error {
  constructor() {
    super("desktop transport is closed");
    this.name = "TransportClosedError";
  }
}

/** AbortSignal cannot cross Electron's context bridge. Only the owning
 * renderer may cancel the opaque read id. Old preloads simply finish the read. */
export async function cancellableQuery<T>(
  signal: AbortSignal | undefined,
  read: (id?: string) => Promise<T>,
  cancel?: (id: string) => Promise<void>,
): Promise<T> {
  signal?.throwIfAborted();
  if (!signal || !cancel) return read();
  const id = crypto.randomUUID();
  const abort = () => { void cancel(id).catch(() => {}); };
  signal.addEventListener("abort", abort, { once: true });
  try { return await read(id); }
  finally {
    signal.removeEventListener("abort", abort);
    signal.throwIfAborted();
  }
}

export class DesktopClientTransport implements ClientTransport {
  private closed = false;
  private closePromise: Promise<void> | null = null;
  private readonly subscriptions = new Set<Unsubscribe>();

  constructor(private readonly api: OmpStudioDesktopApi, private readonly contextId?: string) {}
  get supportsContexts(): boolean { return this.api.openContext !== undefined; }

  onConnectionChange(listener: (connected: boolean) => void): Unsubscribe {
    this.assertOpen();
    const off = this.api.onConnectionChange?.(listener, this.contextId) ?? (() => {});
    this.subscriptions.add(off);
    return () => { if (this.subscriptions.delete(off)) off(); };
  }

  async openContext(scope: ClientContextScope): Promise<ClientTransport> {
    this.assertOpen();
    if (!this.api.openContext) throw new Error("This Host needs an update to open concurrent conversations.");
    return new DesktopClientTransport(this.api, await this.api.openContext(scope));
  }

  async bootstrap(): Promise<ClientBootstrap> {
    this.assertOpen();
    return this.api.bootstrap(this.contextId);
  }

  async query<TName extends QueryName>(request: ClientQueryRequest<TName>, signal?: AbortSignal): Promise<ClientQueryResponse<TName>> {
    this.assertOpen();
    return cancellableQuery(signal, id => this.api.query(request, this.contextId, ...id ? [id] : []), this.api.cancelQuery);
  }

  async command<TName extends CommandName>(request: ClientCommandRequest<TName>): Promise<ClientCommandAccepted<TName>> {
    this.assertOpen();
    return this.api.command(request, this.contextId);
  }

  subscribe(scope: SubscriptionScope, listener: (event: ClientEvent) => void): Unsubscribe {
    this.assertOpen();
    // `stopApi` is the api-level cancellation: it drops this listener *and*
    // releases the Main-side registration behind it (preload -> `unsubscribe`
    // channel). Without that half, stopping a listener leaked a live Host
    // subscription and kept forwarding events nobody consumed.
    let active = true;
    const stopApi = this.api.subscribe(scope, (event) => {
      if (active) listener(event);
    }, this.contextId);
    const unsubscribe = (): void => {
      if (!active) return;
      active = false;
      this.subscriptions.delete(unsubscribe);
      stopApi();
    };
    this.subscriptions.add(unsubscribe);
    return unsubscribe;
  }

  close(): Promise<void> {
    if (this.closePromise !== null) return this.closePromise;
    this.closed = true;
    const active = [...this.subscriptions];
    this.subscriptions.clear();
    for (const unsubscribe of active) unsubscribe();
    this.closePromise = Promise.resolve().then(() => this.api.close(this.contextId));
    return this.closePromise;
  }

  private assertOpen(): void {
    if (this.closed) throw new TransportClosedError();
  }
}

/** Create a renderer-side `ClientTransport` bound to a Desktop shell api. */
export function createDesktopTransport(api: OmpStudioDesktopApi): ClientTransport {
  return new DesktopClientTransport(api);
}
