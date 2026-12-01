import assert from "node:assert/strict";
import { test } from "node:test";
import type { ClientEvent, ClientTransport, WorkspaceId } from "@omp-studio/client-contract";
import { createDeferredClientTransport } from "../src/deferred-transport.js";

const context = { workspaceId: "project" as WorkspaceId };
const query = { queryName: "environment.get", input: {} } as const;
const command = { commandName: "workspace.open", input: context } as Parameters<ClientTransport["command"]>[0];
function requests(transport: ClientTransport) {
  return [transport.bootstrap(), transport.query(query), transport.command(command), transport.openContext!(context)];
}

test("waiting requests reach the bound Host with their original inputs and results", async () => {
  const { transport, bind } = createDeferredClientTransport();
  const calls: unknown[] = [];
  const target = {
    bootstrap() { calls.push("bootstrap"); return 1; },
    query(request: unknown) { calls.push(request); return 2; },
    command(request: unknown) { calls.push(request); return 3; },
    openContext(scope: unknown) { calls.push(scope); return target; },
  } as unknown as ClientTransport;
  const pending = requests(transport);
  assert.deepEqual(calls, []);
  bind(target);
  assert.deepEqual(await Promise.all(pending), [1, 2, 3, target]);
  assert.deepEqual(calls, ["bootstrap", query, command, context]);
});

test("only live subscriptions attach, receive events, and release the Host listener", () => {
  const { transport, bind } = createDeferredClientTransport();
  const scope = { scope: "all" } as const;
  let attached = 0;
  const listeners = new Set<(event: ClientEvent) => void>();
  const target = { subscribe(received, listener) {
    assert.equal(received, scope);
    attached++;
    listeners.add(listener);
    return () => { listeners.delete(listener); };
  } } satisfies Pick<ClientTransport, "subscribe">;
  transport.subscribe(scope, () => assert.fail("cancelled listener"))();
  const observed: ClientEvent[] = [];
  const off = transport.subscribe(scope, event => observed.push(event));
  bind(target as ClientTransport);
  const event = { kind: "state.changed" } as ClientEvent;
  for (const listener of listeners) listener(event);
  off();
  assert.equal(attached, 1);
  assert.deepEqual(observed, [event]);
  assert.equal(listeners.size, 0);
});

test("cancelling releases all pending requests and discards subscriptions, even on a late bind", async () => {
  const { transport, cancel, bind } = createDeferredClientTransport();
  const pending = requests(transport);
  transport.subscribe({ scope: "all" }, () => {});
  cancel();
  bind({ subscribe: () => assert.fail("late registration") } as unknown as ClientTransport);
  await Promise.all([...pending, ...requests(transport)].map(request => assert.rejects(request, /host unavailable/)));
});

test("closing the bound transport releases it once", async () => {
  let closed = 0;
  const { transport, bind } = createDeferredClientTransport();
  bind({ close: async () => { closed++; } } as ClientTransport);
  await Promise.all([transport.close(), transport.close()]);
  assert.equal(closed, 1);
  await assert.rejects(transport.bootstrap(), /host unavailable/);
});
