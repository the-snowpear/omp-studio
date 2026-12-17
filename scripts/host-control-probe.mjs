// Run after compiling desktop. Real authenticated local IPC, synthetic reads,
// and the production Host outbox held before session creation. No model calls.
import { strict as assert } from "node:assert";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { setTimeout as delay } from "node:timers/promises";
import { ConversationCoordinator } from "../apps/desktop/dist/src/conversation-coordinator.js";
import { connectLocalChannel, serveLocalChannel } from "../apps/desktop/dist/src/web/local-channel.js";

const echo = process.argv.includes("--wire-only");
const count = echo ? 30 : 60;
const root = await mkdtemp(join(tmpdir(), "studio-control-"));
const setup = Promise.withResolvers();
const outbox = new ConversationCoordinator(async (_scope, signal) => {
  setup.resolve();
  return new Promise((_, reject) => signal.addEventListener("abort", () => reject(signal.reason), { once: true }));
});
const payload = "文".repeat(170_000);
const owner = {};
let requests = 0;
const server = await serveLocalChannel(root, () => async call => {
  if (call.action === "query") { requests++; return payload; }
  const { commandName, input } = call.input;
  if (echo) return commandName;
  if (commandName === "conversation.outbox.control") return outbox.control(owner, input);
  if (commandName === "conversation.submit") return outbox.submit(owner, input);
  return commandName;
});
function summary(values) {
  const sorted = values.toSorted((a,b) => a-b);
  const percentile = p => Number(sorted[Math.ceil(sorted.length * p) - 1].toFixed(2));
  return { n: values.length, p50: percentile(.5), p95: percentile(.95), max: percentile(1),
    over100: sorted.filter(ms => ms > 100).length };
}
async function compareWire(peer) {
  const calls = ["conversation.outbox.control", "interaction.respond", "core.abort"];
  const samples = calls.map(() => []);
  let completed = 0;
  const start = performance.now();
  for (let round = 0; round < count; round++) {
    const reads = Array.from({ length: 32 }, async (_, i) => {
      const queryName = i % 2 ? "session.transcript.readPage" : "session.transcript.readBlock";
      const result = await peer.request("host.call", { action: "query", input: { queryName } });
      assert.equal(result, payload);
      completed++;
    });
    await delay(1);
    await Promise.all(calls.map(async (name, i) => {
      const t = performance.now();
      const result = await peer.request("host.call", {
        action: "command", input: { commandName: name, input: { action: "cancel", id: String(round) } },
      });
      assert.equal(result, name);
      samples[i].push(performance.now() - t);
    }));
    await Promise.all(reads);
  }
  console.log(JSON.stringify({ completed, elapsed: performance.now() - start, echo: samples.map(summary) }));
}

async function compareOutbox(peer) {
  const command = (commandName, input) => peer.request("host.call", { action: "command", input: { commandName, input } });
  for (let i=0; i<count; i++) {
    const id = String(i);
    await command("conversation.submit", { id, draftId: id, workspaceId: "fixture", prompt: { text: "fixture" }, preferences: {} });
  }
  await setup.promise;
  const times = { cancel: [], approval: [], stop: [] };
  let completed = 0;
  const readers = Array.from({ length: count*4 }, async (_, index) => {
    const queryName = index % 2 ? "session.transcript.readPage" : "session.transcript.readBlock";
    const text = await peer.request("host.call", { action: "query", input: { queryName } });
    assert.equal(text, payload);
    completed++;
  });
  let covered = 0;
  for (let i=0; i<count; i++) {
    await delay(1);
    if (requests && completed < readers.length) covered++;
    await Promise.all([
      ["cancel", "conversation.outbox.control"], ["approval", "interaction.respond"], ["stop", "core.abort"],
    ].map(async ([key, name]) => {
      const t = performance.now();
      const reply = await command(name, { action: "cancel", id: String(i) });
      times[key].push(performance.now()-t);
      if (key === "cancel") assert.equal(reply.phase, "cancelled");
      else assert.equal(reply, name);
    }));
  }
  await Promise.all(readers);
  assert.equal(completed, readers.length);
  assert.equal(outbox.list().filter(row => row.phase === "cancelled").length, count);
  assert.ok(covered >= 30);
  console.log(JSON.stringify({ completed, bytes: completed*Buffer.byteLength(payload), covered,
    cancel: summary(times.cancel), approvalEcho: summary(times.approval), stopEcho: summary(times.stop) }));
}

let peer;
try {
  peer = await connectLocalChannel(root);
  if (echo) await compareWire(peer);
  else await compareOutbox(peer);
} finally {
  peer?.close();
  await server.close();
  await outbox.close();
  await rm(root, { recursive: true, force: true });
}
