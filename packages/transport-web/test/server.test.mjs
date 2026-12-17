import test from 'node:test';
import assert from 'node:assert/strict';
import { BrowserWebClientTransport, LoopbackWebAdapter, attachWebEventConnection, createLoopbackHttpServer } from '../dist/src/index.js';

test('an expired mobile pairing code cannot grant access', async (t) => {
  const origin = 'http://localhost';
  let time = 0;
  const adapter = new LoopbackWebAdapter({
    host: host(), origins: [origin], now: () => time,
    mobile: { workspaceId: 'project', workspaceName: 'Project' },
  });
  const server = createLoopbackHttpServer(adapter);
  t.after(() => server.close());
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const endpoint = `http://127.0.0.1:${server.address().port}/api/v1/pair`;
  const pair = (code) => fetch(endpoint, {
    method: 'POST', headers: { origin, 'content-type': 'application/json' }, body: JSON.stringify({ code }),
  });
  const expiredCode = adapter.pairingCode;
  time = adapter.pairingExpiresAt;
  assert.equal((await pair(expiredCode)).status, 401);
  adapter.rotatePairingCode();
  assert.equal((await pair(adapter.pairingCode)).status, 200);
  await adapter.revokeAll();
});

function host() { return {
  bootstrap: async () => ({ contractVersion: 2 }),
  query: async (r) => ({ ok: true, queryName: r.queryName, result: {} }),
  command: async (r) => ({ commandName: r.commandName, status: 'accepted', requestId: 'r', acceptedAt: 't' }),
  subscribe: () => () => {},
}; }

test('pairing, csrf, and origin checks', async (t) => {
  const adapter = new LoopbackWebAdapter({ host: host(), origins: ['http://localhost'], pairingCode: '1234' });
  const server = createLoopbackHttpServer(adapter); t.after(() => server.close());
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port; const url = `http://127.0.0.1:${port}`;
  let r = await fetch(`${url}/api/v1/pair`, { method: 'POST', headers: { Origin: 'http://evil', 'content-type': 'application/json' }, body: '{"code":"1234"}' });
  assert.equal(r.status, 403);
  r = await fetch(`${url}/api/v1/pair`, { method: 'POST', headers: { Origin: 'http://localhost', 'content-type': 'application/json' }, body: '{"code":"1234"}' });
  assert.equal(r.status, 200); const cookie = r.headers.get('set-cookie').split(';')[0]; const csrf = (await r.json()).csrf;
  r = await fetch(`${url}/api/v1/command`, { method: 'POST', headers: { Origin: 'http://localhost', Cookie: cookie, 'content-type': 'application/json' }, body: '{}' });
  assert.equal(r.status, 401);
  r = await fetch(`${url}/api/v1/command`, { method: 'POST', headers: { Origin: 'http://localhost', Cookie: cookie, 'X-Studio-CSRF': csrf, 'content-type': 'application/json' }, body: '{"commandName":"session.resume"}' });
  assert.equal(r.status, 202);
  r = await fetch(`${url}/api/v1/pair`, { method: 'POST', headers: { Origin: 'http://localhost', 'content-type': 'application/json' }, body: '{"code":"1234"}' });
  assert.equal(r.status, 401);
});

test('health contains no sensitive details', async () => {
  const adapter = new LoopbackWebAdapter({ host: host(), origins: ['http://localhost'] });
  const server = createLoopbackHttpServer(adapter); await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const r = await fetch(`http://127.0.0.1:${server.address().port}/health`); assert.deepEqual(await r.json(), { ok: true, protocolVersion: 1 }); server.close();
});

test('a dropped browser stream reconnects its context without replaying a command', async () => {
  const sockets = [];
  const calls = [];
  const connection = [];
  const recovery = Promise.withResolvers();
  const transport = new BrowserWebClientTransport({
    baseUrl: 'http://localhost', contextId: 'existing',
    mobile: { onDisconnect() {} }, onRecovered: recovery.resolve,
    fetcher: async (url, init) => {
      calls.push([url, init?.method]);
      if (url.endsWith('/api/v1/session')) return Response.json({ csrf: 'restored', expiresAt: Date.now() + 10000 });
      return Response.json({ contractVersion: 2, selected: {} });
    },
    webSocketFactory: () => {
      const socket = { send() {}, close() { this.onclose?.(); } };
      sockets.push(socket);
      queueMicrotask(() => socket.onmessage?.({ data: JSON.stringify({ kind: 'mobile.ready' }) }));
      return socket;
    },
  });
  transport.onConnectionChange(connected => connection.push(connected));
  const off = transport.subscribe({ scope: 'all' }, () => {});
  await transport.bootstrap();
  sockets[0].onclose();
  await assert.rejects(transport.command({ commandName: 'core.prompt', input: { text: 'pending' } }), /connection_lost/);
  transport.reconnect();
  await recovery.promise; // This older server only sends mobile.ready.
  assert.deepEqual(connection, [false, true]);
  assert.equal(sockets.length, 2);
  assert.equal(calls.filter(([url]) => url.endsWith('/api/v1/command')).length, 0);
  off();
  await transport.close();
});

test('the replacement context binds history before releasing a queued page and bootstrap exactly once', async t => {
  const opening = Promise.withResolvers(), replacement = Promise.withResolvers(), attached = Promise.withResolvers();
  const reads = [], order = [], scopes = [], sockets = [], subscriptions = [];
  const transport = new BrowserWebClientTransport({
    baseUrl: 'http://localhost',
    mobile: { onDisconnect() {} }, // The paired Web workbench also receives mobile.ready.
    onRecovered: () => order.push('recovered'),
    async fetcher(url, init) {
      const ctx = init.headers['X-Studio-Context'];
      if (url.endsWith('/session')) return Response.json({ csrf: 'new' });
      if (url.endsWith('/context/open')) {
        scopes.push(JSON.parse(init.body));
        if (scopes.length === 1) return Response.json({ contextId: 'old' });
        opening.resolve();
        return replacement.promise;
      }
      if (url.endsWith('/query')) reads.push(['page', ctx, JSON.parse(init.body).input.offset]);
      if (url.endsWith('/bootstrap')) reads.push(['baseline', ctx]);
      return Response.json({ selected: { sessionId: 'selected' }, ok: true });
    },
    webSocketFactory(url) {
      const params = new URL(url).searchParams;
      const frames = [], sent = [];
      const remote = attachWebEventConnection({
        host: { ...host(), subscribe(scope, send, options) {
          subscriptions.push([params.get('contextId'), options.acceptHistoryChanged]);
          return () => {};
        } },
        historyEvents: params.get('historyEvents') === '1',
      }, frame => frames.push(frame));
      const socket = {
        frames, sent,
        send(data) { sent.push(JSON.parse(data)); remote.onMessage(data); },
        receive(frame) { this.onmessage({ data: JSON.stringify(frame) }); },
        close() { remote.dispose(); this.onclose(); },
      };
      sockets.push(socket);
      if (sockets.length > 1) attached.resolve(socket);
      return socket;
    },
  });
  const child = await transport.openContext({ workspaceId: 'project' });
  t.after(async () => { await child.close(); await transport.close(); });
  child.onConnectionChange(up => order.push(up ? 'up' : 'down'));
  child.onEventsReady(() => order.push('ready'));
  child.subscribe({ scope: 'all' }, event => order.push(event.kind), { acceptHistoryChanged: true });
  const [old] = sockets;
  old.onopen();
  for (const frame of old.frames) old.receive(frame);
  await child.bootstrap();
  old.close();
  assert.equal(child.eventsReady, false);

  const page = child.query({ queryName: 'session.transcript.readBlock', input: { offset: 98012 } });
  const boot = child.bootstrap();
  transport.reconnect();
  await opening.promise;
  transport.reconnect(); // A second click cannot open a parallel context.
  assert.deepEqual(scopes, [{ workspaceId: 'project' }, { workspaceId: 'project', sessionId: 'selected' }]);
  assert.deepEqual(reads, [['baseline', 'old']]);
  replacement.resolve(Response.json({ contextId: 'next' }));
  const next = await attached.promise;
  next.onopen();
  assert.deepEqual(subscriptions, [['old', true], ['next', true]]);
  for (const socket of sockets) assert.deepEqual(socket.sent, [{ scope: { scope: 'all' }, historyEvents: true }]);
  assert.deepEqual(next.frames.map(f => f.kind), ['mobile.ready', 'events.ready']);
  next.receive(next.frames[0]);
  old.receive({ kind: 'events.ready' });
  old.receive({ kind: 'history.changed' });
  old.onclose();
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(order, ['ready', 'down']);
  assert.deepEqual(reads, [['baseline', 'old']]);
  assert.equal(child.eventsReady, false);

  next.receive(next.frames[1]);
  next.receive({ kind: 'history.changed', change: { workspaceId: 'project', workspaceRevision: 2 } });
  next.receive(next.frames[1]);
  old.receive({ kind: 'history.changed' });
  await Promise.all([page, boot]);
  assert.deepEqual(order, ['ready', 'down', 'ready', 'up', 'recovered', 'history.changed']);
  assert.deepEqual(reads, [['baseline', 'old'], ['page', 'next', 98012], ['baseline', 'next']]);
  assert.equal(child.eventsReady, true);
  assert.equal(sockets.length, 2);
});

test('a failed Web handshake cannot release recovery, reuse an old timer, or restart after close', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const sockets = [], order = [], sent = [];
  const client = new BrowserWebClientTransport({
    baseUrl: 'http://localhost',
    onRecovered: () => order.push('recovered'),
    fetcher: async () => Response.json({ csrf: 'new', selected: {} }),
    webSocketFactory(url) {
      const socket = { url, send(data) { sent.push(JSON.parse(data)); }, close() { this.onclose(); } };
      sockets.push(socket);
      return socket;
    },
  });
  t.after(() => client.close());
  client.onEventsReady(() => order.push('ready'));
  client.onConnectionChange(up => order.push(up ? 'up' : 'down'));
  client.subscribe({ scope: 'all' }, event => order.push(event.kind), { acceptHistoryChanged: false });
  const reconnect = async () => {
    client.reconnect();
    await new Promise(resolve => setImmediate(resolve));
    const socket = sockets.at(-1);
    socket.onopen();
    return socket;
  };
  sockets[0].onopen();
  t.mock.timers.tick(150);
  await client.bootstrap();
  sockets[0].close();
  const failed = await reconnect();
  const baseline = client.bootstrap();
  // Closing a failed attempt must not reject a read belonging to the
  // logical connection or let it run against an unbound context.
  const result = baseline.then(() => "restored", error => error.message);
  t.mock.timers.tick(100);
  failed.close();
  const live = await reconnect();
  failed.onopen();
  failed.onmessage({ data: '{"kind":"events.ready"}' });
  t.mock.timers.tick(149);
  assert.equal(client.eventsReady, false);
  assert.deepEqual(order, ['ready', 'down']);
  t.mock.timers.tick(1);
  assert.deepEqual(order, ['ready', 'down', 'ready', 'up', 'recovered']);
  assert.equal(await result, "restored");
  assert.ok(sockets.every(socket => !new URL(socket.url).searchParams.has('historyEvents')));
  assert.deepEqual(sent, Array.from({ length: 3 }, () => ({ scope: { scope: 'all' } })));

  live.close();
  const pending = client.bootstrap();
  await new Promise(resolve => setImmediate(resolve));
  const closed = client.close();
  assert.equal(client.eventsReady, false);
  await assert.rejects(pending, /transport_closed/);
  t.mock.timers.tick(20_000);
  await closed;
  assert.equal(sockets.length, 3);
  assert.deepEqual(order, ['ready', 'down', 'ready', 'up', 'recovered', 'down']);
});

async function reconnectingChild(t) {
  const opening = Promise.withResolvers(), replacement = Promise.withResolvers(), sockets = [], reads = [], writes = [], closed = [], events = [];
  let first = true;
  const root = new BrowserWebClientTransport({
    baseUrl: 'http://localhost', mobile: { onDisconnect() {} }, onRecovered() {},
    fetcher: async (url, init) => {
      if (url.endsWith('/api/v1/session')) return Response.json({ csrf: 'restored' });
      if (url.endsWith('/api/v1/context/open')) {
        if (first) { first = false; return Response.json({ contextId: 'old' }); }
        opening.resolve();
        return replacement.promise;
      }
      if (url.endsWith('/api/v1/context/close')) closed.push(init.headers['X-Studio-Context']);
      if (url.endsWith('/api/v1/query')) reads.push([init.headers['X-Studio-Context'], JSON.parse(init.body).input.offset]);
      if (url.endsWith('/api/v1/command')) writes.push(url);
      return Response.json({ selected: { sessionId: 'A' }, ok: true });
    },
    webSocketFactory: () => {
      const socket = { send() {}, close() { this.onclose?.(); } };
      sockets.push(socket);
      queueMicrotask(() => socket.onmessage?.({ data: JSON.stringify({ kind: 'mobile.ready' }) }));
      return socket;
    },
  });
  const child = await root.openContext({ workspaceId: 'workspace', sessionId: 'A' });
  const off = child.subscribe({ scope: 'all' }, event => events.push(event));
  t.after(async () => { off(); await child.close(); await root.close(); });
  await child.bootstrap();
  sockets[0].close();
  root.reconnect();
  await opening.promise;
  const restore = () => replacement.resolve(Response.json({ contextId: 'replacement' }));
  return { child, restore, off, reads, writes, closed, sockets, events };
}

test('an open document waits for its own replacement context and never reads via the root', async t => {
  const { child, restore, off, reads, writes, sockets, events } = await reconnectingChild(t);
  const request = offset => ({ queryName: 'session.transcript.readBlock', input: { sessionId: 'A', offset } });
  const page = child.query(request(98012));
  const cancel = new AbortController();
  const stale = child.query(request(0), cancel.signal);
  cancel.abort();
  await assert.rejects(stale, { name: 'AbortError' });
  await assert.rejects(child.command({ commandName: 'core.prompt' }), /connection_lost/);
  assert.deepEqual(reads, []);
  restore();
  await page;
  const snapshot = sessionId => ({ kind: 'snapshot', snapshot: { sessionId } });
  sockets[0].onmessage({ data: JSON.stringify(snapshot('previous')) });
  sockets[1].onmessage({ data: JSON.stringify(snapshot('A')) });
  assert.deepEqual(events, [snapshot('A')]);
  assert.deepEqual(reads, [['replacement', 98012]]);
  assert.deepEqual(writes, []);

  sockets[1].close();
  const abandoned = child.query(request(196019));
  off();
  await assert.rejects(abandoned, /connection_lost|transport_closed/);
  assert.equal(reads.length, 1);
});

test('closing a document while its context is reopening releases the late context', async t => {
  const { child, restore, off, closed, sockets } = await reconnectingChild(t);
  off();
  await child.close();
  restore();
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(closed, ['old', 'replacement']);
  assert.equal(sockets.length, 1);
});

test('a paired browser can bootstrap with a normal same-origin GET without an Origin header', async t => {
  const origins = ['http://localhost'];
  const adapter = new LoopbackWebAdapter({ host: host(), origins, pairingCode: '1234' });
  const server = createLoopbackHttpServer(adapter);
  t.after(() => server.close());
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  origins.push(baseUrl);
  let cookie = '', getOrigin;
  const client = new BrowserWebClientTransport({ baseUrl, fetcher: async (url, init = {}) => {
    const headers = new Headers(init.headers);
    if (init.method === 'GET') {
      getOrigin = headers.get('Origin');
      headers.set('Sec-Fetch-Site', 'same-origin');
    } else headers.set('Origin', baseUrl);
    if (cookie) headers.set('Cookie', cookie);
    const response = await fetch(url, { ...init, headers });
    if (response.headers.has('set-cookie')) cookie = response.headers.get('set-cookie').split(';')[0];
    return response;
  } });
  await client.pair('1234');
  assert.deepEqual(await client.bootstrap(), { contractVersion: 2 });
  assert.equal(getOrigin, null);
  assert.equal((await client.command({ commandName: 'session.resume' })).status, 'accepted');
  const crossSite = await fetch(`${baseUrl}/api/v1/bootstrap`, { headers: { Cookie: cookie, 'Sec-Fetch-Site': 'cross-site' } });
  assert.equal(crossSite.status, 403);
  assert.equal(adapter.authenticateWebSocket({ url: '/api/v1/events', method: 'GET', headers: { host: new URL(baseUrl).host, cookie } }), undefined);
  await client.close();
});

test('closing a context releases local sockets even when the Host is unreachable', async () => {
  let requests = 0, closed = 0;
  const client = new BrowserWebClientTransport({
    baseUrl: 'http://localhost', contextId: 'conversation',
    fetcher: async () => { requests++; throw new Error('offline'); },
    webSocketFactory: () => ({ send() {}, close() { closed++; } }),
  });
  client.subscribe({ scope: 'all' }, () => {});
  await assert.rejects(client.close(), /offline/);
  await assert.rejects(client.bootstrap(), /transport_closed/);
  await assert.rejects(client.close(), /offline/);
  assert.equal(closed, 1);
  assert.equal(requests, 1);
});

test('revoking a browser session releases a context that is still opening', async t => {
  const opening = Promise.withResolvers();
  const requested = Promise.withResolvers();
  let closed = 0;
  const adapter = new LoopbackWebAdapter({
    host: { ...host(), openContext: async () => { requested.resolve(); return opening.promise; } },
    origins: ['http://localhost'], pairingCode: '1234',
  });
  const server = createLoopbackHttpServer(adapter);
  t.after(() => server.close());
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const url = `http://127.0.0.1:${server.address().port}`;
  const pair = await fetch(`${url}/api/v1/pair`, { method: 'POST', headers: { Origin: 'http://localhost', 'content-type': 'application/json' }, body: '{"code":"1234"}' });
  const cookie = pair.headers.get('set-cookie').split(';')[0];
  const csrf = (await pair.json()).csrf;
  const headers = { Origin: 'http://localhost', Cookie: cookie, 'X-Studio-CSRF': csrf, 'content-type': 'application/json' };
  const pending = fetch(`${url}/api/v1/context/open`, { method: 'POST', headers, body: '{"workspaceId":"workspace"}' });
  await requested.promise;
  const revoked = await fetch(`${url}/api/v1/session/revoke`, { method: 'POST', headers, body: '{}' });
  assert.equal(revoked.status, 200);
  opening.resolve({ ...host(), close: async () => { closed++; } });
  assert.equal((await pending).status, 401);
  assert.equal(closed, 1);
});

test('a WebSocket reconnect to a closed context is refused without throwing from the upgrade handler', async t => {
  const adapter = new LoopbackWebAdapter({ host: host(), origins: ['http://localhost'], pairingCode: '1234' });
  const server = createLoopbackHttpServer(adapter);
  t.after(() => server.close());
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const pair = await fetch(`http://127.0.0.1:${server.address().port}/api/v1/pair`, { method: 'POST', headers: { Origin: 'http://localhost', 'content-type': 'application/json' }, body: '{"code":"1234"}' });
  const cookie = pair.headers.get('set-cookie').split(';')[0];
  await pair.json();
  const result = adapter.authenticateWebSocket({ url: '/api/v1/events?contextId=closed-context', headers: { origin: 'http://localhost', cookie } });
  assert.equal(result, undefined);
});

test('normal Web BrowserWebClientTransport negotiates historyEvents, awaits events.ready barrier, and falls back on older servers', async () => {
  // 1) New server responding with events.ready: bootstrap waits for events.ready and fires onEventsReady.
  const sentFrames = [];
  const connectedUrls = [];
  let readyCalls = 0;
  let bootstrapFetched = false;
  let activeSocket;
  const modern = new BrowserWebClientTransport({
    baseUrl: 'http://localhost',
    fetcher: async () => {
      bootstrapFetched = true;
      return Response.json({ contractVersion: 2, selected: {} });
    },
    webSocketFactory: (url) => {
      connectedUrls.push(url);
      activeSocket = {
        send(data) { sentFrames.push(JSON.parse(data)); },
        close() { this.onclose?.(); },
      };
      return activeSocket;
    },
  });
  modern.onEventsReady(() => { readyCalls += 1; });
  const off = modern.subscribe({ scope: 'all' }, () => {});
  assert.match(connectedUrls[0], /historyEvents=1/);
  const bootPromise = modern.bootstrap();
  await new Promise(resolve => setTimeout(resolve, 10));
  assert.equal(bootstrapFetched, false, 'bootstrap must wait for events.ready barrier');
  activeSocket.onopen?.();
  assert.deepEqual(sentFrames, [{ scope: { scope: 'all' }, historyEvents: true }]);
  activeSocket.onmessage?.({ data: JSON.stringify({ kind: 'events.ready' }) });
  await bootPromise;
  assert.equal(bootstrapFetched, true);
  assert.equal(readyCalls, 1);
  assert.equal(modern.eventsReady, true);
  off();
  await modern.close();

  // 2) Old server that never sends events.ready: releases automatically after fallback window without blocking.
  let oldReadyCalls = 0;
  let oldSocket;
  const againstOld = new BrowserWebClientTransport({
    baseUrl: 'http://localhost',
    eventsReadyFallbackMs: 25,
    fetcher: async () => Response.json({ contractVersion: 2, selected: {} }),
    webSocketFactory: () => {
      oldSocket = { send() {}, close() { this.onclose?.(); } };
      return oldSocket;
    },
  });
  againstOld.onEventsReady(() => { oldReadyCalls += 1; });
  const offOld = againstOld.subscribe({ scope: 'all' }, () => {});
  const oldBoot = againstOld.bootstrap();
  oldSocket.onopen?.();
  await oldBoot;
  assert.equal(oldReadyCalls, 1);
  offOld();
  await againstOld.close();
});
