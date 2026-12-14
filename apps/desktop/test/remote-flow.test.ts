import assert from "node:assert/strict";
import { test } from "node:test";
import { PassThrough, Transform } from "node:stream";
import { setTimeout as delay } from "node:timers/promises";
import { RemotePeer } from "../src/remote/wire.js";
import { SLICE_BYTES } from "../src/remote/traffic.js";

test("paging and block reads yield between bounded writes without starving cancellation or approvals", async t => {
  const toHost = new PassThrough();
  let maxWrite = 0, count = 0, notify!: () => void;
  const first = new Promise<void>(resolve => { notify = resolve; });
  const toDesktop = new Transform({ transform(bytes, _encoding, done) {
    maxWrite = Math.max(maxWrite, bytes.length);
    if (bytes.length > 1024 && ++count === 1) notify();
    setImmediate(() => done(null, bytes));
  }});
  const client = new RemotePeer(toDesktop, toHost), host = new RemotePeer(toHost, toDesktop);
  t.after(() => { client.close(); host.close(); });
  const text = "工具输出🌐".repeat(31_000);
  let opened = 0, completed = 0;
  host.handle(async (method, raw) => {
    if (method === "hello") return {};
    const input = raw as { commandName?: string; input?: { commandName?: string } };
    const name = input.commandName ?? input.input?.commandName;
    if (name) return name;
    opened++;
    return text;
  });
  await client.request("hello");
  const requests = Array.from({ length: 88 }, (_, i) => {
    const task = i % 2
      ? client.request("host.call", { action: "query", input: { queryName: "session.transcript.readBlock" } })
      : client.request("query", { contextId: "c", input: { queryName: "session.transcript.readPage" } });
    return task.then(value => { assert.equal(value, text); completed++; });
  });
  await first;
  assert.ok(opened <= 4);
  const responses = await Promise.all(["conversation.outbox.control", "interaction.respond", "core.abort"].map(commandName =>
    client.request("host.call", { action: "command", input: { commandName } })));
  assert.deepEqual(responses, ["conversation.outbox.control", "interaction.respond", "core.abort"]);
  assert.ok(completed < 4, "control should overtake the first group of reads");
  await Promise.all(requests);
  assert.ok(maxWrite < SLICE_BYTES * 1.4, "bounded base64 fragment and envelope");
  assert.equal(completed, 88);
});

test("hello with a large capability list is a single frame before both sides have opted into slicing", async t => {
  const a = new PassThrough(), b = new PassThrough();
  const client = new RemotePeer(a, b), host = new RemotePeer(b, a);
  t.after(() => { client.close(); host.close(); });
  const hello = { manifest: "capability".repeat(12_000) };
  host.handle(async () => hello);
  assert.deepEqual(await client.request("hello"), hello);
  assert.deepEqual(await client.request("bootstrap"), hello);
});

test("cancelling a written block signals only its Host reader, even if a fragment is still being written", async t => {
  const a = new PassThrough();
  const b = new Transform({ transform(bytes, _encoding, done) { setImmediate(() => done(null, bytes)); } });
  const client = new RemotePeer(a, b, 5000), host = new RemotePeer(b, a, 5000);
  t.after(() => { client.close(); host.close(); });
  let stopped!: () => void;
  const cancelled = new Promise<void>(resolve => { stopped = resolve; });
  host.handle(async (method, _input, signal) => {
    if (method !== "query") return "ready";
    assert.ok(signal);
    return new Promise(resolve => signal.addEventListener("abort", () => { stopped(); resolve("late"); }));
  });
  await client.request("hello");
  const controller = new AbortController();
  const block = client.request("query", { queryName: "session.transcript.readBlock", input: "x".repeat(80_000) }, 5000, controller.signal);
  controller.abort();
  await assert.rejects(block, { name: "AbortError" });
  await cancelled;
  assert.equal(await client.request("ping"), "ready");
});

test("closing a reader cancels unsent pages and an oversized reply cannot break control", async t => {
  const a = new PassThrough(), b = new PassThrough();
  const client = new RemotePeer(a,b), host = new RemotePeer(b,a);
  t.after(() => { client.close(); host.close(); });
  let reads = 0, release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  host.handle(async method => {
    if (method !== "query") return "ready";
    reads++;
    await gate;
    return reads > 4 ? "x".repeat(17 * 1024 * 1024) : "ok";
  });
  await client.request("hello");
  const read = (signal?: AbortSignal) => client.request("query", { queryName: "session.transcript.readPage" }, 30_000, signal);
  const busy = Array.from({ length: 4 }, () => read());
  const abort = new AbortController();
  const cancelled = read(abort.signal);
  abort.abort();
  await assert.rejects(cancelled, { name: "AbortError" });
  assert.equal(await client.request("ping"), "ready");
  release();
  await Promise.all(busy);
  await delay(5);
  assert.equal(reads, 4);
  await assert.rejects(read(), /Frame exceeds/u);
  assert.equal(await client.request("ping"), "ready");
});
