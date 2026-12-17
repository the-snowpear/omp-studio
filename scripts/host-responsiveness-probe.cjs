// Run with node after compiling desktop. Only the disposable profile below is used.
// The blockage is injected into the authenticated Host handler, before dispatch.
const { spawn } = require("node:child_process");
const { mkdirSync, mkdtempSync, writeFileSync, existsSync, readFileSync } = require("node:fs");
const { join } = require("node:path");
const { setTimeout: delay } = require("node:timers/promises");
const { once } = require("node:events");
const { performance } = require("node:perf_hooks");
const directory = process.env.OMP_PROBE_DIRECTORY;
const mode = process.env.OMP_PROBE_MODE;
const duration = Number(process.env.OMP_PROBE_MS ?? 10000);
const stamp = file => join(directory, file);
const write = (name, value) => writeFileSync(stamp(name), JSON.stringify(value));
async function wait(file) {
  const end = Date.now() + 45000;
  while (!existsSync(stamp(file))) {
    if (Date.now() > end) throw new Error("Timed out waiting for " + file);
    await delay(25);
  }
  return JSON.parse(readFileSync(stamp(file), "utf8"));
}

async function serve() {
  const { RemotePeer } = await import("../apps/desktop/dist/src/remote/wire.js");
  const { startSharedHost } = await import("../apps/desktop/dist/src/web/daemon.js");
  const original = RemotePeer.prototype.handle;
  RemotePeer.prototype.handle = function (handle) {
    original.call(this, async (method, input) => {
      if (method === "host.call" && input?.action === "probe.block") {
        const start = Date.now();
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, duration);
        return { start, end: Date.now() };
      }
      return handle(method, input);
    });
  };
  const host = await startSharedHost({ rendererDirectory: directory, port: 0 });
  write("ready", Date.now());
  const timeout = setTimeout(() => void host.close(), 90000);
  timeout.unref();
}

async function desktop() {
  const { app, BrowserWindow, utilityProcess } = require("electron");
  app.setPath("appData", directory);
  app.setPath("userData", directory);
  await app.whenReady();
  const window = new BrowserWindow({ show: false, width: 600, height: 460, webPreferences: { backgroundThrottling: false } });
  await window.loadURL("data:text/html,<input autofocus>");
  const hwnd = Number(window.getNativeWindowHandle().readBigUInt64LE());
  write("handle", hwnd);
  const start = performance.now();
  let utility;
  if (mode === "in-process") await serve();
  if (mode === "utility") {
    utility = utilityProcess.fork(__filename, [], { env: { ...process.env, OMP_PROBE_SERVE: "1" }, stdio: "pipe" });
    utility.stderr.pipe(process.stderr);
    utility.stdout.resume();
  }
  const returned = performance.now() - start;
  await wait("ready");
  const { connectLocalChannel } = await import("../apps/desktop/dist/src/web/local-channel.js");
  const { desktopPaths } = await import("../apps/desktop/dist/src/platform/desktop-paths.js");
  const client = await connectLocalChannel(desktopPaths().stateRoot);
  const attach = performance.now() - start;
  const status = [];
  for (let i = 0; i < 30; i++) {
    const begin = performance.now();
    await client.request("host.call", { action: "identity" });
    status.push(performance.now() - begin);
  }
  await wait("sampling");
  const gaps = [];
  let mark = performance.now();
  const timer = setInterval(() => {
    const now = performance.now();
    gaps.push(now - mark);
    mark = now;
  }, 10);
  const block = await client.request("host.call", { action: "probe.block" }, duration + 5000);
  await delay(120);
  clearInterval(timer);
  write("result", { mode, returned, attach, block, status, gaps });
  const ended = once(client.input, "close");
  await client.request("host.call", { action: "shutdown", input: { force: true } });
  await ended;
  if (utility && utility.pid) await Promise.race([once(utility, "exit"), delay(3000)]);
  app.exit(0);
}

const monitor = String.raw`
$ProgressPreference='SilentlyContinue'
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public class ResponseProbe {
  [DllImport("user32.dll", SetLastError=true)]
  public static extern IntPtr SendMessageTimeout(IntPtr hwnd, uint msg, UIntPtr wp, IntPtr lp, uint flags, uint timeout, out UIntPtr result);
}
'@
$folder=$env:OMP_PROBE_DIRECTORY
$hwnd=[IntPtr][long](Get-Content -Raw -LiteralPath (Join-Path $folder handle))
[IO.File]::WriteAllText((Join-Path $folder sampling),"true")
$end=[datetime]::UtcNow.AddSeconds(45)
while (!(Test-Path -LiteralPath (Join-Path $folder result)) -and [datetime]::UtcNow -lt $end) {
  $result=[UIntPtr]::Zero
  $ts=[DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
  $clock=[Diagnostics.Stopwatch]::StartNew()
  $rc=[ResponseProbe]::SendMessageTimeout($hwnd,0,[UIntPtr]::Zero,[IntPtr]::Zero,1,100,[ref]$result)
  $ms=$clock.Elapsed.TotalMilliseconds
  [Console]::WriteLine("$ts $ms $($rc.ToInt64())")
  Start-Sleep -Milliseconds 55
}
`;
function summary(rows) {
  rows.sort((a,b) => a - b);
  const at = p => Number(rows[Math.ceil(rows.length*p)-1]?.toFixed(2));
  return { n: rows.length, p50: at(.50), p95: at(.95), max: at(1) };
}

async function compare() {
  if (process.platform !== "win32") throw new Error("WM_NULL requires Windows");
  const electron = require("electron");
  const root = join(process.cwd(), "tmp");
  mkdirSync(root, { recursive: true });
  for (const variant of ["in-process", "standalone", "utility"]) {
    const profile = mkdtempSync(join(root,"host-probe-"));
    writeFileSync(join(profile,"web.html"), "<!doctype html><title>Studio</title>");
    const env = { ...process.env, APPDATA: profile, LOCALAPPDATA: profile, HOME: profile, USERPROFILE: profile,
      PSModuleAnalysisCachePath: join(profile,"ps-cache"), OMP_AGENT_DIR: join(profile, "agent"), OMP_PROBE_DIRECTORY: profile, OMP_PROBE_MODE: variant };
    const run = (exe,args,environment=env) => {
      const child = spawn(exe,args,{windowsHide:true,env:environment,stdio:["ignore","pipe","pipe"]});
      child.stderr.on("data", data => console.log("child:", String(data)));
      return child;
    };
    async function until(file) {
      const end = Date.now() + 45000;
      while (!existsSync(join(profile,file))) {
        if (Date.now() >= end) throw new Error(variant + " did not publish " + file);
        await delay(25);
      }
    }
    if (variant === "standalone") {
      const host = run(electron,[__filename],{ ...env, ELECTRON_RUN_AS_NODE: "1", OMP_PROBE_SERVE: "1" });
      host.stdout.resume();
      await until("ready");
    }
    const main = run(electron, [__filename]);
    main.stdout.resume();
    const exited = once(main, "exit");
    await Promise.race([until("handle").then(() => until("ready")), exited.then(() => { throw new Error("Startup failed"); })]);
    const probe = run("powershell.exe", ["-NoProfile","-NonInteractive","-OutputFormat","Text","-Command",monitor]);
    let output = "";
    probe.stdout.on("data", chunk => { output += chunk; });
    await once(probe, "close");
    if ((await exited)[0] !== 0) throw new Error(variant + " exited with error");
    const { block, status, gaps, attach, returned } = JSON.parse(readFileSync(join(profile,"result"),"utf8"));
    const samples = output.trim().split(/\r?\n/u).map(row => row.split(" ").map(Number))
      .filter(([at]) => block.start <= at && at < block.end);
    if (!samples.length) throw new Error("No WM_NULL samples");
    const failures = samples.filter(row => !row[2]).length;
    const report = {variant, stallMs:block.end-block.start, returned, attach, rpcMs:summary(status),
      loopMs:summary(gaps), wmMs:summary(samples.map(row => row[1])), failures};
    writeFileSync(join(profile,"summary.json"),JSON.stringify(report));
    console.log(JSON.stringify(report));
  }
}

const action = process.env.OMP_PROBE_SERVE ? serve : process.type === "browser" ? desktop : compare;
action().catch(error => {
  console.error(error);
  process.exit(1);
});
