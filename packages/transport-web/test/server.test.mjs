import test from 'node:test';
import assert from 'node:assert/strict';
import { BrowserWebClientTransport, LoopbackWebAdapter, createLoopbackHttpServer } from '../dist/src/index.js';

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
  const transport = new BrowserWebClientTransport({
    baseUrl: 'http://localhost', contextId: 'existing',
    mobile: { onDisconnect() {} }, onRecovered() {},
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
  await new Promise(resolve => setTimeout(resolve, 10));
  assert.deepEqual(connection, [false, true]);
  assert.equal(sockets.length, 2);
  assert.equal(calls.filter(([url]) => url.endsWith('/api/v1/command')).length, 0);
  off();
  await transport.close();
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
