import assert from "node:assert/strict";
import childProcess, { type ChildProcess, type ExecFileException, type ExecFileOptions } from "node:child_process";
import { syncBuiltinESMExports } from "node:module";
import { test, type TestContext } from "node:test";
import { legacyWorkingSets, windowsPrivateWorkingSets as sample } from "../src/platform/windows-process-memory.js";

import { windowsProcesses } from "../src/platform/windows-process.js";

const windowsPrivateWorkingSets = (pids: number[]) => sample(pids, legacyWorkingSets);
test("native metrics count live resident pages and omit an unavailable pid", { skip: !windowsProcesses }, async () => {
  const values = await sample([process.pid, 0xffffffff]);
  assert.ok((values.get(process.pid) ?? 0) > 0);
  assert.equal(values.has(0xffffffff), false);
});

interface ProbeCall {
  file: string;
  args: readonly string[];
  options: ExecFileOptions;
  complete(stdout: string, error?: ExecFileException): void;
}

function mockProbe(t: TestContext): ProbeCall[] {
  const calls: ProbeCall[] = [];
  const probe = t.mock.method(childProcess, "execFile", ((
    file: string,
    args: readonly string[],
    options: ExecFileOptions,
    callback: (error: ExecFileException | null, stdout: string, stderr: string) => void,
  ) => {
    calls.push({ file, args, options, complete: (stdout, error) => callback(error ?? null, stdout, "") });
    return {} as ChildProcess;
  }) as typeof childProcess.execFile);
  syncBuiltinESMExports();
  t.after(() => { probe.mock.restore(); syncBuiltinESMExports(); });
  return calls;
}

function lastCall(calls: readonly ProbeCall[]): ProbeCall {
  const call = calls.at(-1);
  assert.ok(call);
  return call;
}

test("one hidden, bounded PID-filtered probe returns private resident KiB, not commit", async t => {
  const calls = mockProbe(t);
  const result = windowsPrivateWorkingSets([303, 101, 202]);
  assert.equal(calls.length, 1);
  const call = lastCall(calls);
  assert.equal(call.file, "powershell.exe");
  assert.deepEqual(call.args.slice(0, 3), ["-NoProfile", "-NonInteractive", "-Command"]);
  assert.equal(call.options.windowsHide, true);
  assert.equal(call.options.timeout, 3000);
  assert.equal(call.options.maxBuffer, 32 * 1024);
  assert.equal(call.options.encoding, "utf8");
  const script = call.args.at(-1) ?? "";
  assert.match(script, /-ClassName Win32_PerfRawData_PerfProc_Process\b/u);
  assert.match(script, /-Property IDProcess,WorkingSetPrivate\b/u);
  assert.match(script, /-Filter 'IDProcess = 101 OR IDProcess = 202 OR IDProcess = 303'/u);
  assert.doesNotMatch(script, /\b(?:PrivateBytes|WorkingSetSize|Name|ExecutablePath|CommandLine)\b/u);
  call.complete("101|4194304\r\n202|0\r\n");
  const values = await result;
  assert.deepEqual([...values], [[101, 4096], [202, 0]]);
  assert.equal(values.has(303), false, "an exited process is not reported as zero");
});

test("an empty PID batch never starts PowerShell", async t => {
  const calls = mockProbe(t);
  assert.deepEqual([...await windowsPrivateWorkingSets([])], []);
  assert.equal(calls.length, 0);
});

test("launch and CIM failures resolve empty without retries", async t => {
  const calls = mockProbe(t);
  for (const error of [
    Object.assign(new Error("PowerShell unavailable"), { code: "ENOENT" }),
    Object.assign(new Error("Performance counters unavailable"), { code: 1 }),
  ]) {
    const result = windowsPrivateWorkingSets([101]);
    lastCall(calls).complete("", error);
    assert.deepEqual([...await result], []);
  }
  assert.equal(calls.length, 2);
});

test("a timed-out probe preserves complete rows but not a truncated process value", async t => {
  const calls = mockProbe(t);
  const result = windowsPrivateWorkingSets([101, 202, 303]);
  lastCall(calls).complete("101|1048576\r\n202|4194", Object.assign(new Error("Probe timed out"), { killed: true }));
  assert.deepEqual([...await result], [[101, 1024]]);
  assert.equal(calls.length, 1);
});

test("identical concurrent batches coalesce, but a completed sample is never cached", async t => {
  const calls = mockProbe(t);
  const first = windowsPrivateWorkingSets([202, 101, 202]);
  const concurrent = windowsPrivateWorkingSets([101, 202]);
  assert.equal(concurrent, first);
  assert.equal(calls.length, 1);
  lastCall(calls).complete("101|1048576\n202|2097152\n");
  assert.deepEqual([...await first], [[101, 1024], [202, 2048]]);
  assert.equal(await concurrent, await first);

  const refreshed = windowsPrivateWorkingSets([101, 202]);
  assert.equal(calls.length, 2);
  lastCall(calls).complete("101|3145728\n");
  assert.deepEqual([...await refreshed], [[101, 3072]]);
});

test("different concurrent PID batches keep their results independent", async t => {
  const calls = mockProbe(t);
  const first = windowsPrivateWorkingSets([101]);
  const second = windowsPrivateWorkingSets([202]);
  assert.equal(calls.length, 2);
  lastCall(calls).complete("202|2097152\n");
  assert.deepEqual([...await second], [[202, 2048]]);
  calls[0]?.complete("101|1048576\n");
  assert.deepEqual([...await first], [[101, 1024]]);
});
