import assert from "node:assert/strict";
import { once } from "node:events";
import { test } from "node:test";
import { ManagedLaunchQueue, NodeRuntimeProcessPort } from "../src/index.js";
import type { SessionBinding } from "@omp-studio/studio-protocol";

test("an aborted queued launch is skipped and a session starts before pending idle work", async () => {
  const queue = new ManagedLaunchQueue();
  const start = await queue.reserve("probe");
  const order: string[] = [];
  const schedule = async (kind: "session" | "statistics", signal?: AbortSignal) => {
    const spawn = await queue.reserve(kind, signal);
    order.push(kind);
    const child = spawn(process.execPath, ["-e", "process.exit(0)"], { stdio: "ignore", windowsHide: true });
    assert.deepEqual(await once(child, "close"), [0, null]);
  };
  const idle = schedule("statistics");
  const cancel = new AbortController();
  const skipped = schedule("session", cancel.signal);
  const session = schedule("session");
  cancel.abort();
  await assert.rejects(skipped, { name: "AbortError" });
  assert.deepEqual(order, []);
  const failedProbe = start("no-such-omp-runtime-executable", [], { stdio: "ignore", windowsHide: true });
  const [error] = await once(failedProbe, "error");
  assert.equal(error.code, "ENOENT");
  await Promise.all([idle, session]);
  assert.deepEqual(order, ["session", "statistics"]);
});

test("cancellation during native creation reaps the late process without starting a handshake", async () => {
  const controller = new AbortController();
  const order: string[] = [];
  const port = new NodeRuntimeProcessPort({
    executable: process.execPath,
    cwd: process.cwd(),
    args: () => ["-e", "setInterval(() => {}, 1000)"],
    spawnOptions: { stdio: "ignore" },
    // This callback runs once creation has started, before 'spawn' delivers the PID.
    onChild() { controller.abort(); },
    waitUntilReady: async () => { order.push("handshake"); },
    containment: {
      attach(child) { assert.ok(child.pid); order.push("attach"); },
      requestStop(child) { child.kill(); },
      forceStop(child) { order.push("force"); child.kill("SIGKILL"); },
      release(child) { assert.ok(child.exitCode !== null || child.signalCode); order.push("exit"); },
    },
  });
  await assert.rejects(port.start({} as SessionBinding, controller.signal), { name: "AbortError" });
  await port.stop();
  assert.deepEqual(order, ["attach", "force", "exit"]);
});
