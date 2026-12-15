// Production fixture for manual performance runs. Keep out of the CI test suites.
const { spawnSync } = require("node:child_process");
const { mkdir, readFile, writeFile } = require("node:fs/promises");
const { join, resolve } = require("node:path");

const root = resolve(__dirname, "..");
const output = join(root, "tmp", "windowing-perf");
const entry = join(output, "workbench-perf.html");

// Install before React starts, only in the generated performance page. Stop
// counting at pointerup capture, before any work belonging to the drop itself.
function installCounters() {
  let commits = 0, hitTests = 0, rectReads = 0;
  const moving = () => document.body.classList.contains("dock-dragging");
  window.__REACT_DEVTOOLS_GLOBAL_HOOK__ = {
    supportsFiber: true,
    inject: () => 1,
    onCommitFiberRoot() { if (moving()) commits++; },
    onCommitFiberUnmount() {},
  };
  const read = Element.prototype.getBoundingClientRect;
  Element.prototype.getBoundingClientRect = function () {
    if (moving()) rectReads++;
    return read.call(this);
  };
  const hit = document.elementsFromPoint;
  document.elementsFromPoint = function (x, y) { hitTests++; return hit.call(this, x, y); };
  window.addEventListener("pointerdown", () => { commits = hitTests = rectReads = 0; }, true);
  window.addEventListener("pointerup", () => { window.dragCounts = { commits, hitTests, rectReads }; }, true);
}

async function buildAndLaunch() {
  const { build } = await import("vite");
  const renderer = join(root, "apps", "renderer");
  await build({
    root: renderer, logLevel: "warn",
    build: { outDir: output, target: "esnext", emptyOutDir: false, rollupOptions: { input: join(renderer, "workbench-perf.html") } },
  });
  await writeFile(join(output, "counters.js"), "(" + installCounters.toString() + ")();");
  const html = await readFile(entry, "utf8");
  await writeFile(entry, html.replace('<script type="module"', '<script src="./counters.js"></script>\n    <script type="module"'));
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  const child = spawnSync(env.ELECTRON_BINARY || require("electron"), [__filename], { stdio: "inherit", env });
  if (child.error) throw child.error;
  process.exitCode = child.status ?? 1;
}

async function measure() {
  const { app, BrowserWindow } = require("electron");
  const profile = join(output, "profile");
  await mkdir(profile, { recursive: true });
  app.setPath("userData", profile);
  await app.whenReady();
  const window = new BrowserWindow({ width: 1440, height: 900, show: false, webPreferences: { backgroundThrottling: false } });
  const results = [];
  window.showInactive();
  for (let run = 1; run <= 3; run++) {
    for (const crossing of [false, true]) {
      await window.loadFile(entry);
      const sample = await window.webContents.executeJavaScript(`(async () => {
        const deadline = performance.now() + 30000;
        while (!window.ompWorkbenchPerf && performance.now() < deadline) await new Promise(r => setTimeout(r, 50));
        const result = await window.ompWorkbenchPerf.windowDrag(${crossing});
        return { ...result, ...window.dragCounts };
      })()`);
      if (sample.frames < 30 || sample.commits === undefined) throw Error("Invalid drag sample. Keep the benchmark window visible.");
      results.push({ run, ...sample });
      console.log(JSON.stringify({ run, ...sample }));
    }
  }
  await writeFile(join(output, "samples.json"), JSON.stringify({ electron: process.versions.electron, results }, null, 2));
  app.quit();
}

(process.versions.electron ? measure() : buildAndLaunch()).catch(error => {
  console.error(error);
  if (process.versions.electron) require("electron").app.exit(1);
  else process.exitCode = 1;
});
