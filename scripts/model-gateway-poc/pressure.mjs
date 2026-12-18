// A real peer, HTTP forwarder and slow upstream. Instrument writes, never throttle the sender here.
import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";
import { PassThrough, Transform } from "node:stream";
import { setTimeout as delay } from "node:timers/promises";
import { crc32, deflateSync } from "node:zlib";
import { GatewayForwarder } from "../../apps/desktop/dist/src/remote/gateway-forwarder.js";
import { NetworkStreams } from "../../apps/desktop/dist/src/remote/network-stream.js";
import { RemotePeer } from "../../apps/desktop/dist/src/remote/wire.js";

const streams = 24,
  size = 2 * 1024 * 1024;
const gatewayHost = "pressure-test.gateway.omp.invalid";
const upstream = "127.73.1.1";

// A self-contained, uncompressed RGB image keeps the payload deterministic across runs.
function imagePayload() {
  function chunk(name, data) {
    const bytes = Buffer.alloc(12 + data.length);
    bytes.writeUInt32BE(data.length);
    bytes.write(name, 4);
    data.copy(bytes, 8);
    bytes.writeUInt32BE(crc32(bytes.subarray(4, -4)), bytes.length - 4);
    return bytes;
  }
  const header = Buffer.alloc(13);
  header.writeUInt32BE(1024);
  header.writeUInt32BE(511, 4);
  header[8] = 8;
  header[9] = 2;
  const pixels = Buffer.alloc((1024 * 3 + 1) * 511);
  const png = Buffer.concat([
    Buffer.from("89504e470d0a1a0a", "hex"),
    chunk("IHDR", header),
    chunk("IDAT", deflateSync(pixels, { level: 0 })),
    chunk("IEND", Buffer.alloc(0)),
  ]);
  const content = [{ type: "input_image", image_url: "data:image/png;base64," + png.toString("base64") }];
  return Buffer.from(JSON.stringify({ model: "probe", input: [{ role: "user", content }] }).padEnd(size));
}

const payload = imagePayload();
assert.equal(payload.length, size);
const checksum = crc32(payload);
const slow = new Transform({
  transform(bytes, _, callback) {
    setImmediate(() => callback(null, bytes));
  },
});
const reverse = new PassThrough();
const remote = new RemotePeer(reverse, slow),
  local = new RemotePeer(slow, reverse);
let closed = false,
  consumed = 0,
  heartbeats = 0,
  brokerReplies = 0;
let queued = 0,
  peak = 0,
  maxPerStream = 0;
const outstanding = new Map();
remote.onClose(() => {
  closed = true;
});
local.handle(async () => true);
await remote.request("hello");
remote.handle(async () => "pong");

// Observe the actual frame bytes pending write completion and each unacknowledged window.
remote.onEvent(packet => {
  if (packet.kind === "credit" && outstanding.has(packet.id))
    outstanding.set(packet.id, outstanding.get(packet.id) - packet.bytes);
});
const publish = remote.publish.bind(remote);
remote.publish = (packet, written) => {
  if (packet.kind !== "data" || !outstanding.has(packet.id)) return publish(packet, written);
  const bytes = outstanding.get(packet.id) + Buffer.byteLength(packet.data, "base64");
  outstanding.set(packet.id, bytes);
  maxPerStream = Math.max(maxPerStream, bytes);
  const encoded = Buffer.byteLength(JSON.stringify({ type: "event", event: packet })) + 4;
  queued += encoded;
  peak = Math.max(peak, queued);
  publish(packet, () => {
    queued -= encoded;
    written();
  });
};

const server = createServer(async (req, res) => {
  let digest = 0,
    received = 0;
  for await (const bytes of req) {
    received += bytes.length;
    digest = crc32(bytes, digest);
    await delay(5);
  }
  assert.equal(digest, checksum);
  assert.equal(received, size);
  consumed += received;
  res.end("received");
});
const forwarder = new GatewayForwarder((_id, error) => assert.equal(error, undefined));
const [binding] = forwarder.replace(
  new Map([
    [
      gatewayHost,
      {
        providerId: "probe",
        api: "openai-responses",
        url: new URL("http://" + upstream + ":3425/v1"),
        headers: async () => ({}),
      },
    ],
  ]),
  1,
);
const sender = new NetworkStreams(remote);
const receiver = new NetworkStreams(local, async (destination, stream) => {
  if (destination.service === "broker") return new PassThrough();
  forwarder.accept(destination, stream);
});

async function imageRequest() {
  const stream = await sender.open({ service: "model-gateway", routeId: binding.routeId, revision: 1 });
  outstanding.set(stream.id, 0);
  stream.write(
    "POST /v1/responses HTTP/1.1\r\nHost: " +
      gatewayHost +
      "\r\nContent-Type: application/json\r\nContent-Length: " +
      size +
      "\r\nConnection: close\r\n\r\n",
  );
  // HTTP ends the body by Content-Length. A socket FIN here would cancel the response.
  stream.write(payload);
  let reply = "";
  for await (const bytes of stream) reply += bytes;
  stream.end();
  assert.match(reply, /^HTTP\/1\.1 200 /);
  assert.match(reply, /received/);
  outstanding.delete(stream.id);
}

try {
  server.listen(3425, upstream);
  await once(server, "listening");
  const transfers = Promise.all(Array.from({ length: streams }, imageRequest));
  for (let i = 0; i < 3; i++) {
    await delay(20);
    assert.equal(await local.request("ping", null, 5000), "pong");
    heartbeats++;
    const broker = await sender.open({ service: "broker", host: "broker", port: 80 });
    const data = once(broker, "data");
    broker.end("health");
    assert.equal((await data)[0].toString(), "health");
    brokerReplies++;
    broker.destroy();
    assert(consumed < streams * size);
  }
  await transfers;
  assert(!closed);
  assert.equal(consumed, streams * size);
  assert.equal(queued, 0);
  assert(peak <= 4 * 1024 * 1024 && peak > 3 * 1024 * 1024);
  assert(maxPerStream <= 256 * 1024 && maxPerStream > 0);
  console.log("P1-3", { streams, consumed, peak, maxPerStream, heartbeats, brokerReplies, overflow: closed });
} finally {
  forwarder.revoke();
  receiver.close();
  sender.close();
  local.close();
  remote.close();
  server.closeAllConnections();
  server.close();
}
