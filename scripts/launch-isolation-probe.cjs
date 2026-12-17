// Compare a shared broker with per-child stream owners. No model or installation required.
const { spawn, fork } = require("node:child_process");
const { Worker, isMainThread, parentPort, MessageChannel } = require("node:worker_threads");
const { once } = require("node:events");
const { setTimeout: delay } = require("node:timers/promises");
const assert = require("node:assert/strict");
const stall = Number(process.env.OMP_PROBE_MS ?? 10_000);

function executor() {
  const send = parentPort ? data => parentPort.postMessage(data) : data => process.send(data);
  const active = new Map();
  (parentPort ?? process).on("message", ({ kind, id }) => {
    if (kind === "stop") { active.get(id)?.kill(); return; }
    if (id === "cold") {
      send({ id, kind: "enter" });
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, stall);
    }
    const child = spawn(process.execPath, ["-e", "setInterval(() => console.log(Date.now()), 25)"], {
      stdio: ["ignore", "pipe", "pipe"], windowsHide: true, env: { ...process.env },
    });
    active.set(id, child);
    child.stderr.resume();
    child.stdout.on("data", () => send({ kind: "beat", id }));
    child.on("spawn", () => send({ kind: "created", id, pid: child.pid }));
    child.on("exit", () => { active.delete(id); send({ kind: "exit", id }); });
  });
  send({ kind: "ready" });
}

function alive(pid) {
  try { process.kill(pid, 0); return true; }
  catch (error) { return error.code !== "ESRCH"; }
}
function stats(values) {
  const rows = values.sort((a,b) => a - b);
  const pct = p => Number(rows[Math.ceil(rows.length * p) - 1]?.toFixed(2));
  return { n: rows.length, p50: pct(.5), p95: pct(.95), max: pct(1) };
}

async function compare(mode) {
  const owners = [], children = new Set(), heartbeatGaps = [], control = [];
  const channel = new MessageChannel();
  channel.port1.on("message", t => channel.port1.postMessage(t));
  channel.port2.on("message", t => control.push(performance.now()-t));
  const timer = setInterval(() => channel.port2.postMessage(performance.now()), 30);
  const marks = new Map(), waits = new Map();
  let prev, cancelled = false;
  function until(name) {
    if (marks.has(name)) return Promise.resolve(marks.get(name));
    return new Promise(resolve => waits.set(name, resolve));
  }
  function send(owner, id, kind = "start") {
    const msg = { id, kind };
    if (mode === "thread") owner.postMessage(msg);
    else owner.send(msg);
  }
  function create() {
    const start = performance.now();
    const owner = mode === "thread"
      ? new Worker(__filename, { env: { ...process.env } })
      : fork(__filename, ["broker"], { windowsHide: true, stdio: ["ignore","ignore","pipe","ipc"], env: { ...process.env } });
    const returned = performance.now() - start;
    owners.push(owner);
    owner.on("message", message => {
      const { kind, id, pid } = message;
      const name = kind + ":" + id;
      if (kind === "created") {
        children.add(pid);
        if (id === "cold" && cancelled) send(owner,id,"stop");
      }
      if (kind === "beat" && id === "warm") {
        const t = performance.now();
        if (prev) heartbeatGaps.push(t-prev);
        prev = t;
      }
      const value = { ...message, time: performance.now() };
      marks.set(name, value);
      waits.get(name)?.(value);
      waits.delete(name);
    });
    return { owner, returned };
  }
  async function kill(owner) {
    if (mode === "thread") await owner.terminate();
    else { const exit = once(owner, "exit"); owner.kill(); await exit; }
  }
  try {
    const { owner, returned } = create();
    await until("ready:undefined");
    send(owner,"warm");
    await until("beat:warm");
    await delay(300);
    // Start creation two only after the first native call has returned.
    const second = mode === "thread" ? create().owner : owner;
    send(second,"cold");
    await until("enter:cold");
    const cancelAt = performance.now();
    cancelled = true;
    send(second,"cold","stop");
    const acknowledged = performance.now()-cancelAt;
    const late = await until("created:cold");
    const reclaimed = await until("exit:cold");
    await delay(300);
    assert(!alive(late.pid));
    const running = (await until("created:warm")).pid;
    await kill(owner);
    owners.splice(owners.indexOf(owner),1);
    await delay(200);
    const survivesOwnerCrash = alive(running);
    console.log(JSON.stringify({mode, stall, returned, localCancelMs: acknowledged, lateCleanupMs: reclaimed.time-late.time,
      controlMs:stats(control), heartbeatGapMs:stats(heartbeatGaps), survivesOwnerCrash}));
  } finally {
    clearInterval(timer);
    channel.port1.close(); channel.port2.close();
    for (const pid of children) if (alive(pid)) process.kill(pid, "SIGKILL");
    for (const owner of owners) await kill(owner);
    await delay(150);
    assert([...children].every(pid => !alive(pid)));
  }
}
if (!isMainThread || process.argv[2] === "broker") executor();
else (async () => {
  const timeout = setTimeout(() => { throw new Error("Launch probe timed out"); }, 120_000);
  try { for (const mode of ["broker","thread"]) await compare(mode); }
  finally { clearTimeout(timeout); }
})();
