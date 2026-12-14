import assert from "node:assert/strict";
import test from "node:test";
import { createStartupProgress, installReporter } from "../src/startup-progress.js";
import { registerStartupProgressIpc } from "../src/startup-progress-ipc.js";
import { STARTUP_CHANNELS, type StartupSnapshot } from "../src/startup-progress-shared.js";

test("attaching mid-update preserves earlier steps and ignores a late Host snapshot", () => {
  const desktop = createStartupProgress(() => {});
  desktop.report("archive", "update");
  desktop.report("activate");
  const follow = desktop.followHost();
  const host = createStartupProgress(() => {});
  host.report("check");
  const initial = host.current();
  host.report("resolve");
  follow(host.current());
  follow(initial);
  assert.equal(desktop.current().stage, "resolve");
  assert.equal(desktop.current().mode, "update");
  assert.deepEqual(desktop.current().history, ["host", "archive", "activate", "host", "check"]);
  host.report("failed");
  host.report("resolve");
  follow(host.current());
  assert.equal(desktop.current().mode, "normal");
});

test("reloads recover pre-window progress; only a live trusted main window can follow recovery", () => {
  let deliver: ((s: StartupSnapshot) => void) | undefined;
  const progress = createStartupProgress(s => deliver?.(s));
  progress.report("source", "install");
  const install = installReporter(progress.report);
  install("source", 1, 100);
  install("source", 64, 100);
  const sent: StartupSnapshot[] = [];
  let url = "studio", destroyed = false, crashed = false;
  const main = {
    getURL: () => url, isDestroyed: () => destroyed, isCrashed: () => crashed,
    send(channel: string, s: StartupSnapshot) { assert.equal(channel, STARTUP_CHANNELS.changed); sent.push(s); },
  };
  let read!: (event: { sender: typeof main }) => StartupSnapshot | null;
  const ipc = registerStartupProgressIpc({
    windowContents: main, current: progress.current, trustedUrl: value => value === "studio",
    ipcMain: { handle(_, listener) { read = listener; }, removeHandler(channel) { assert.equal(channel, STARTUP_CHANNELS.snapshot); } },
  });
  deliver = ipc.push;
  const initial = read({ sender: main })!;
  assert.equal(initial.bytes, 64);
  assert.deepEqual(initial.history, ["host"]);
  assert.equal(read({ sender: { ...main } }), null);
  url = "external";
  assert.equal(read({ sender: main }), null);
  install("copy");
  url = "studio";
  crashed = true;
  progress.report("failed");
  crashed = false;
  assert.equal(read({ sender: main })!.stage, "failed");
  assert.equal(progress.current().mode, "normal", "a failed installation must not label the fallback as setup");
  progress.report("restore", "recovery");
  destroyed = true;
  progress.report("settled");
  assert.equal(read({ sender: main }), null);
  assert.deepEqual(sent.map(s => s.stage), ["restore"]);
  assert.equal(sent[0]!.bytes, undefined);
  assert.deepEqual(sent[0]!.history, ["host", "source", "copy", "failed"]);
  assert.ok(sent[0]!.revision > initial.revision);
  ipc.dispose();
});
