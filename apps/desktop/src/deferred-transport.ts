import type { ClientTransport, Unsubscribe } from "@omp-studio/client-contract";

/** One window-facing transport while the Host starts. The composition owns Host shutdown. */
export function createDeferredClientTransport() {
  let target: ClientTransport | null | undefined;
  let wake!: () => void;
  const ready = new Promise<void>(resolve => { wake = resolve; });
  const subscriptions = new Set<(host: ClientTransport) => void>();

  async function host(): Promise<ClientTransport> {
    if (target === undefined) await ready;
    if (!target) throw new Error("desktop ipc: host unavailable");
    return target;
  }

  function cancel() {
    target = null;
    subscriptions.clear();
    wake();
  }

  function observe(start: (client: ClientTransport) => Unsubscribe | undefined): Unsubscribe {
    if (target) return start(target) ?? (() => {});
    if (target === null) return () => {};
    let off: Unsubscribe | undefined;
    const attach = (current: ClientTransport) => { off = start(current); };
    subscriptions.add(attach);
    return () => { subscriptions.delete(attach); off?.(); };
  }

  const transport: ClientTransport = {
    supportsContexts: true,
    bootstrap: async () => (await host()).bootstrap(),
    query: async (request, signal) => (await host()).query(request, signal),
    command: async request => (await host()).command(request),
    async openContext(scope) {
      const current = await host();
      if (!current.openContext) throw new Error("This Host needs an update to open concurrent conversations.");
      return current.openContext(scope);
    },
    subscribe: (scope, listener, options) => observe(client => client.subscribe(scope, listener, options)),
    onConnectionChange: listener => observe(client => client.onConnectionChange?.(listener)),
    async close() {
      const current = target;
      cancel();
      await current?.close();
    },
  };

  return {
    transport, cancel,
    bind(current: ClientTransport) {
      if (target !== undefined) return;
      target = current;
      wake();
      for (const attach of subscriptions) attach(current);
      subscriptions.clear();
    },
  };
}
