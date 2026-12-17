import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createInterface } from "node:readline";
import { test } from "node:test";
import { spawnInWorker } from "@omp-studio/studio-host";
import { windowsJobs, windowsProcesses } from "../src/platform/windows-process.js";
import { watchProcess, waitForHostExit } from "../src/web/process-lifetime.js";

test("a nested Job reaps the managed worker and its independent grandchild", { skip: !windowsJobs }, async () => {
  const fixture = `
    process.stdin.once("data", () => {
      const child = require("node:child_process").spawn(process.execPath, ["-e", "setInterval(()=>{}, 1000)"], {
        windowsHide: true, stdio: "ignore",
      });
      child.once("spawn", () => console.log(child.pid));
    });
    setInterval(()=>{}, 1000);
  `;
  const processTree = spawnInWorker(process.execPath, ["-e", fixture], { windowsHide: true, stdio: "pipe" });
  const ended = once(processTree, "exit");
  const lines = createInterface({ input: processTree.stdout! });
  try {
    await once(processTree, "spawn");
    await windowsJobs!.attach(processTree);
    processTree.stdin!.end("start");
    const [line] = await once(lines, "line");
    const pid = Number(line);
    const watcher = watchProcess(pid);
    assert.equal(watcher.alive(), true);
    await windowsJobs!.forceStop(processTree);
    await ended;
    await windowsJobs!.release(processTree);
    await waitForHostExit(pid, watcher);
  } finally {
    lines.close();
    processTree.kill();
    await windowsJobs!.release(processTree);
  }
});

test("closing a kill-on-close job also stops a worker without a shutdown receipt", { skip: !windowsProcesses }, async () => {
  const api = windowsProcesses!;
  const job = api.createKillOnClose();
  const child = spawnInWorker(process.execPath, ["-e", "setInterval(()=>{},1000)"], { stdio: "ignore", windowsHide: true });
  try {
    await once(child, "spawn");
    const handle = await job;
    await api.assign(handle, child.pid!);
    assert.equal(api.active(handle), 1);
    const exited = once(child, "exit");
    api.close(handle);
    await exited;
    assert.throws(() => process.kill(child.pid!, 0), { code: "ESRCH" });
  } finally { child.kill(); }
});

test("killing the Host tears down a nested Runtime Job even if no JS cleanup can run", { skip: !windowsProcesses }, async () => {
  const entry = new URL("../src/platform/windows-process.js", import.meta.url).href;
  const script = `
    import { spawn } from "node:child_process";
    import { windowsJobs } from ${JSON.stringify(entry)};
    import { once } from "node:events";
    const runtime = spawn(process.execPath, ["-e", "setInterval(()=>{}, 1000)"], { windowsHide: true, stdio: "ignore" });
    await once(runtime, "spawn");
    await windowsJobs.attach(runtime);
    console.log(runtime.pid);
    setInterval(()=>{},1000);
  `;
  const host = spawn(process.execPath, ["--input-type=module", "-e", script], { windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
  const lines = createInterface({ input: host.stdout });
  try {
    const { value } = await lines[Symbol.asyncIterator]().next();
    const pid = Number(value);
    assert.ok(pid > 0);
    const watcher = watchProcess(pid);
    assert.equal(watcher.alive(), true);
    const ended = once(host, "exit");
    host.kill("SIGKILL");
    await ended;
    await waitForHostExit(pid, watcher);
  } finally {
    lines.close();
    if (host.exitCode === null && host.signalCode === null) host.kill();
  }
});
