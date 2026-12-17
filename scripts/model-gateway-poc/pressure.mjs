// The existing WireFlow reserves 4 MiB each for control and read waiters.
// Prototype a shared credit budget and exercise the actual framing path under load.
import assert from "node:assert/strict";
import { PassThrough, Transform } from "node:stream";
import { once } from "node:events";
import { setTimeout as delay } from "node:timers/promises";
import { RemotePeer } from "../../apps/desktop/dist/src/remote/wire.js";
import { NetworkStreams } from "../../apps/desktop/dist/src/remote/network-stream.js";

const streams = 24, size = 2 * 1024 * 1024, chunk = 48 * 1024, credit = 256 * 1024;
const budget = 4 * 1024 * 1024;
const slow = new Transform({ transform(bytes, _, callback) { setImmediate(() => callback(null, bytes)); } });
const reverse = new PassThrough();
const remote = new RemotePeer(reverse, slow), local = new RemotePeer(slow, reverse);
let closed = false, consumed = 0, heartbeats = 0, inFlight = 0, peak = 0, maxPerStream = 0;
remote.onClose(() => { closed = true; });
local.handle(async () => true);
await remote.request("hello");
remote.handle(async () => "pong");
const sender = new NetworkStreams(remote);
const pending = new Map();
const waiters = [];
const sent = new Map();
const publish = remote.publish.bind(remote);
remote.publish = (packet, written) => {
  if (packet.kind === "data" && pending.has(packet.id)) {
    const bytes = (sent.get(packet.id) ?? 0) + Buffer.byteLength(packet.data, "base64");
    sent.set(packet.id, bytes);
    maxPerStream = Math.max(maxPerStream, bytes);
  }
  publish(packet, written);
};
local.onEvent(packet => {
  if (packet?.kind !== "data" || !pending.has(packet.id)) return;
  const length = Buffer.byteLength(packet.data, "base64");
  inFlight -= length;
  sent.set(packet.id, sent.get(packet.id) - length);
  pending.set(packet.id, pending.get(packet.id) - length);
  waiters.shift()?.();
});
const receiver = new NetworkStreams(local, async ({service}) => {
  if (service === "broker") return new PassThrough();
  return new Transform({ transform(bytes, _, callback) { consumed += bytes.length; setTimeout(callback, 4); } });
});
async function image() {
  const stream = await sender.open({host:"probe.gateway.omp.invalid",port:80});
  pending.set(stream.id, 0);
  const data = Buffer.alloc(chunk, 0x41);
  const finished = once(stream, "end");
  stream.resume();
  for (let n=0;n<size;n+=chunk) {
    const bytes = data.subarray(0, Math.min(size - n, chunk));
    while (inFlight + bytes.length > budget) await new Promise(resolve => waiters.push(resolve));
    inFlight += bytes.length;
    peak = Math.max(peak, inFlight);
    pending.set(stream.id, pending.get(stream.id) + bytes.length);
    await new Promise((resolve,reject) => stream.write(bytes, error => error ? reject(error) : resolve()));
  }
  stream.end();
  await finished;
  pending.delete(stream.id);
}
try {
  const transfers = Promise.all(Array.from({length:streams}, image));
  await delay(50);
  const probe = async () => {
    assert.equal(await local.request("ping",null,5000),"pong");
    heartbeats++;
    const broker = await sender.open({service:"broker",host:"broker",port:80});
    const data = once(broker, "data");
    broker.write("health");
    assert.equal((await data)[0].toString(),"health");
    broker.destroy();
  };
  for(let i=0;i<3;i++) await probe();
  await transfers;
  assert(!closed);
  assert.equal(consumed, streams*size);
  assert.equal(inFlight,0);
  assert(peak <= budget && peak >= budget - chunk);
  assert(maxPerStream <= credit);
  console.log("P1-3", {streams, consumed, peak, maxPerStream, heartbeats, overflow:closed});
} finally {
  receiver.close(); sender.close(); local.close(); remote.close();
}
