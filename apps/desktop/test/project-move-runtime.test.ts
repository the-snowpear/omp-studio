import assert from "node:assert/strict";
import childProcess, { type ChildProcess, type ExecFileException, type ExecFileOptions } from "node:child_process";
import { syncBuiltinESMExports } from "node:module";
import { test } from "node:test";
import type { RuntimeInstallationManifest } from "@omp-studio/studio-protocol";
import { runProjectMoveRuntime, supportsProjectMove } from "../src/project-move-runtime.js";

const manifest: RuntimeInstallationManifest = {
  runtimeVersion: "19.4.3-studio.1", upstreamVersion: "19.4.3", upstreamCommit: "commit", patchsetVersion: "studio.1",
  studioProtocol: { min: 1, max: 1 }, profile: "limited", capabilityHash: "capabilities", commandManifestHash: "commands",
  platform: "win32-x64", entrypoint: "omp.exe", channel: "stable",
};

test("project migration supports the first public 19.4.3 build and rejects older runtimes", () => {
  assert.equal(supportsProjectMove(manifest), true);
  assert.equal(supportsProjectMove({ ...manifest, patchsetVersion: "studio.0" }), false);
  assert.equal(supportsProjectMove({ ...manifest, upstreamVersion: "19.2.1", patchsetVersion: "studio.17" }), false);
  assert.equal(supportsProjectMove({ ...manifest, upstreamVersion: "19.4.4" }), true);
  for (const upstreamVersion of ["19.4", "19.4.4-rc1", "20.0.NaN", "Infinity.0.0", "20.Infinity.0"]) {
    assert.equal(supportsProjectMove({ ...manifest, upstreamVersion }), false, upstreamVersion);
  }
});

test("project migration uses a bounded native subprocess and reports timeout failure", async context => {
  let call: { executable: string; args: readonly string[]; options: ExecFileOptions } | undefined;
  let complete: ((error: ExecFileException | null, stdout: string, stderr: string) => void) | undefined;
  let request: { source: string; destination: string; requestId: string } | undefined;
  const probe = context.mock.method(childProcess, "execFile", ((
    executable: string,
    args: readonly string[],
    options: ExecFileOptions,
    callback: (error: ExecFileException | null, stdout: string, stderr: string) => void,
  ) => {
    call = { executable, args, options };
    complete = callback;
    // This in-process child double captures the request written to the worker's stdin.
    return { stdin: { on() {}, end(value: string) { request = JSON.parse(value); } } } as unknown as ChildProcess;
  }) as typeof childProcess.execFile);
  syncBuiltinESMExports();
  context.after(() => { probe.mock.restore(); syncBuiltinESMExports(); });
  const result = runProjectMoveRuntime("omp.exe", "workspace", { source: "source", destination: "destination" }, ["--isolated"]);
  assert.ok(call);
  assert.deepEqual(call.args, ["--isolated", "__omp_worker_project_move"]);
  assert.equal(call.options.timeout, 120_000);
  assert.equal(call.options.shell, false);
  assert.equal(call.options.cwd, "workspace");
  assert.equal(request?.source, "source");
  assert.equal(request?.destination, "destination");
  assert.ok(request?.requestId);
  assert.ok(complete);
  complete(Object.assign(new Error("timed out"), { killed: true }), "", "");
  await assert.rejects(result, /项目迁移进程意外退出|project move process exited unexpectedly/);
});
