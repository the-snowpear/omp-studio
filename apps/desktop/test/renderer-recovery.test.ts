import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { setImmediate as turn } from "node:timers/promises";
import { test, type TestContext } from "node:test";
import { createRendererRecovery } from "../src/renderer-recovery.js";
import { DesktopLiveAudio, registerLiveAudioIpc } from "../src/live-audio.js";
import { LIVE_AUDIO_CHANNELS } from "../src/live-audio-shared.js";
import { DesktopPrediction, registerPredictionIpc } from "../src/prediction.js";
import { PREDICTION_CHANNELS } from "../src/prediction-shared.js";
import type { TerminalIpcMain } from "../src/terminal-ipc.js";

function fixture(t: TestContext) {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: 1000 });
  const state = { active: true, visible: true, loads: 0, restored: 0, prompts: 0 };
  const log: string[] = [];
  let finishLoad!: () => void, failLoad!: () => void, answer!: (reload: boolean) => void;
  const recovery = createRendererRecovery({
    active: () => state.active, visible: () => state.visible,
    load: () => { state.loads++; return new Promise<void>((resolve, reject) => { finishLoad = resolve; failLoad = () => reject(new Error("load failed")); }); },
    loaded: () => { state.restored++; },
    askReload: () => { state.prompts++; return new Promise(resolve => { answer = resolve; }); },
    log: (_, detail) => { log.push(detail); },
  });
  const gone = () => recovery.gone("oom", -7);
  const exhaust = async () => {
    gone(); t.mock.timers.tick(1000); finishLoad(); await turn();
    gone(); t.mock.timers.tick(5000); failLoad(); await turn();
  };
  return { recovery, state, log, gone, exhaust, finish: () => finishLoad(), fail: () => failLoad(), answer: (reload: boolean) => answer(reload) };
}

test("two automatic attempts survive a successful navigation, then hidden windows wait for an explicit reopen", async t => {
  const f = fixture(t);
  f.state.visible = false;
  await f.exhaust();
  assert.equal(f.state.loads, 2); assert.equal(f.state.prompts, 0);
  f.state.visible = true;
  const prompt = f.recovery.opened();
  await f.recovery.opened();
  assert.equal(f.state.prompts, 1);
  f.answer(false); await prompt; await turn();
  assert.equal(f.state.prompts, 1);
  const again = f.recovery.opened();
  f.answer(true); await turn(); f.finish(); await again;
  assert.equal(f.state.loads, 3); assert.equal(f.state.restored, 2);
  assert.ok(f.log.some(line => line.includes("reason=oom exitCode=-7")));
  assert.ok(f.log.some(line => line.includes("source=automatic") && line.includes("load=failed")));
});

test("a crash supersedes its navigation rejection and retries expire after ten minutes", async t => {
  const f = fixture(t);
  const startup = f.recovery.start();
  f.gone(); f.fail(); await startup;
  f.gone(); // duplicate while waiting
  t.mock.timers.tick(999); assert.equal(f.state.loads, 1);
  t.mock.timers.tick(1); f.finish(); await turn();
  t.mock.timers.tick(600_000);
  f.gone(); t.mock.timers.tick(1000);
  assert.equal(f.state.loads, 3); assert.equal(f.state.prompts, 0);
  f.finish(); await turn();
});

test("clean exit and shutdown during backoff never restart the renderer", t => {
  const f = fixture(t);
  f.recovery.gone("clean-exit", 0); t.mock.timers.tick(6000);
  assert.equal(f.state.loads, 0);
  f.gone(); f.state.active = false; t.mock.timers.tick(1000);
  assert.equal(f.state.loads, 0);
});

test("an outstanding native dialog cannot reload a disposed window", async t => {
  const f = fixture(t);
  await f.exhaust();
  assert.equal(f.state.prompts, 1);
  f.recovery.dispose(); f.answer(true); await turn();
  assert.equal(f.state.loads, 2);
});

test("microphone and prediction IPC release the crashed document and accept a new attachment in the same window", async t => {
  const handlers = new Map<string, Parameters<TerminalIpcMain["handle"]>[1]>();
  const ipcMain: TerminalIpcMain = { handle: (key, handler) => { handlers.set(key, handler); }, removeHandler: key => { handlers.delete(key); } };
  const sender = Object.assign(new EventEmitter(), { id: 4, isDestroyed: () => false, getURL: () => "file:///studio/index.html", send() {} });
  const trusted = { ipcMain, isTrustedSender: () => true, isVisible: () => true };
  const audio = new DesktopLiveAudio({ directory: () => "", files: () => { throw new Error("no recording"); } });
  const prediction = new DesktopPrediction({ directory: () => "", socketDirectory: async () => "", chooseHistory: async () => undefined });
  const attached = [t.mock.method(audio, "attach", async () => {}), t.mock.method(prediction, "attach", async () => {})];
  const released = [t.mock.method(audio, "disposeWindow"), t.mock.method(prediction, "disposeWindow")];
  const audioIpc = registerLiveAudioIpc({ ...trusted, manager: audio });
  const predictionIpc = registerPredictionIpc({ ...trusted, manager: prediction });
  for (const document of [1, 2]) {
    await handlers.get(LIVE_AUDIO_CHANNELS.attach)!({ sender }, {});
    await handlers.get(PREDICTION_CHANNELS.attach)!({ sender }, {});
    sender.emit("render-process-gone");
    sender.emit("did-navigate");
    for (const method of [...attached, ...released]) assert.equal(method.mock.callCount(), document);
  }
  audioIpc.dispose(); predictionIpc.dispose();
});
