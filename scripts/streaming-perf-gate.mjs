/**
 * 流式渲染性能门禁（真 Chromium）。
 *
 * `npm test` 里的 streamingFrameCost 只量 jsdom 中 React 的 commit 时长 —— CSS 布局、
 * ResizeObserver、滚动写入、合成全部不在里面，所以"测试绿、真机掉帧"是可能的。这条门禁
 * 用 Playwright 起一个真 Chromium，加载 apps/renderer/perf-harness.html，按帧推进真实
 * runtime 事件，量的是 rAF 到 rAF 的间隔。
 *
 * 历史增长用比值，收尾帧与漂移使用绝对门禁：机器快慢会让绝对值飘，但"帧代价不随历史长度增长"
 * 和"展开动画不该把流式帧预算吃光"这两条不变量与机器无关。绝对上限只作为崩溃级兜底。
 *
 * 用法：
 *   npm run perf:streaming
 *   PERF_HEADED=1 npm run perf:streaming          # 想亲眼看一遍
 *   PERF_HISTORY_RATIO=3 npm run perf:streaming   # 临时放宽某条预算
 *
 * playwright 与 capture-readme-shots.mjs 一样按需装、不写进 package.json：主 CI 的三条
 * 门禁用不到它，没必要让每次 `npm ci` 都下 100MB 的 Chromium。
 */
import { mkdir, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { execFileSync } from "node:child_process";
import { cpus } from "node:os";

const root = fileURLToPath(new URL("..", import.meta.url));
const rendererRoot = join(root, "apps", "renderer");
const reportPath = process.env.PERF_REPORT ?? join(root, "outputs", "streaming-perf.json");
const RUNS = Number(process.env.PERF_RUNS ?? 5);
const production = process.env.PERF_BUILD_MODE === "production";
const git = (...args) => execFileSync("git", args, { cwd: root, encoding: "utf8" }).trim();
const identity = { commit: git("rev-parse", "HEAD"), dirty: git("status", "--porcelain"), node: process.version,
  buildMode: production ? "production" : "development", cpuCount: cpus().length,
  cpuModel: cpus()[0]?.model, runs: RUNS, optimizations: {} };
// Recording must retain its marks even when the dev cleanup module is loaded.
process.env.VITE_OMP_PRESERVE_PERFORMANCE_TIMELINE = "1";

/**
 * 历史越长、工具输出越多，单帧布局代价的允许放大倍数。
 *
 * 这是一条**棘轮**，不是理想值。2026-08-30 两个阶段的基线：
 * 首次实测 short 2.5ms/f → long 11.6ms/f（约 4.7×），放大来自在跑工具卡的行盒——
 * 1500 行保留输出每帧全量布局、可见的只有 320px 内的十几行；当天先用流式态动画
 * 剥离压住观感后比值仍 3~4.7。随后 `textChunks` 的 `content-visibility: auto` 分块
 * 落地（按 64 行切块、视口外跳过布局），长历史单帧布局降到 1.4~1.5ms，比值 1.3~1.4，
 * 棘轮随基线收到 2。
 *
 * 2026-08-31 重新定基到 2.5。**不是放宽，是分母变快了**：这一轮把每帧的固定开销拿掉了
 * （minimap 不再每帧对全量 rows 重算 marks、`renderItems` 改挂 shape 令牌不再随工具启停
 * 重算），而那些固定开销在短历史里占比更大。同机实测：
 *   HEAD（干净树）      short 1.25ms/f  long 2.17ms/f  比值 1.74
 *   本轮修复后          short 0.90ms/f  long 2.08ms/f  比值 2.31
 * 分子基本不动、分母降了 28%，所以比值反而升高。注意 HEAD 自己的 1.74 就已经高于上面
 * 记的 1.3~1.4 —— 那段基线在本轮之前就已经过时了。
 *
 * 这条判据的弱点也一并记下：`long/short` 只在两边固定开销相当时才等价于「历史无关性」。
 * 下次动它之前先看绝对值，别只看比值。
 */
const HISTORY_RATIO = Number(process.env.PERF_HISTORY_RATIO ?? 2.5);
/** 崩溃级兜底：最忙场景的 p95 帧间隔上限（ms）。 */
const FRAME_CEILING_MS = Number(process.env.PERF_FRAME_CEILING_MS ?? 120);
/** 崩溃级兜底：最忙场景里「连漏两帧以上」的比例上限。稳定 30fps 不算卡顿，只算偏慢；
 *  真正伤观感的是间隔跳到 48ms 以上的那些帧。本机同一份代码多次跑在 0.07~0.17 之间波
 *  动，所以阈值留够余量 —— 这条只负责拦崩溃级回归，细粒度的判定交给上面两条。 */
const STALL_RATIO = Number(process.env.PERF_STALL_RATIO ?? 0.35);

const FRAMES = Number(process.env.PERF_FRAMES ?? 90);

/**
 * 稳态下再推 N 个 token 的 JS 堆放大倍数上限。
 *
 * 单个流式 token 的**保留**量应当为 0：对话 store 有 2000 行 / 24MiB 的窗口，Host 侧
 * 的命令账本与快照发布也都有界，所以两批等量 token 之后的堆应当基本相等。1.25 是给
 * V8 自身的碎片与惰性回收留的余量 —— 真出现线性保留时这个比值会远大于它。采样前强制
 * GC，量的是保留量而不是垃圾。
 *
 * 2026-08-31 基线（Host 发布门控 + 账本淘汰 + 图片字节预算落地后）：12.9MiB → 13.0MiB，
 * 比值 1.01。修复前这条会随 token 数单调上升。
 */
const HEAP_RATIO = Number(process.env.PERF_HEAP_RATIO ?? 1.25);
/**
 * 工具输出行数翻倍时 DOM 节点数的放大倍数上限。
 *
 * 虚拟列表只限制挂载**行数**（120），限制不了单行内部的节点数；工具卡过去按行渲染、
 * 既无行数上限也没有 content-visibility，一次 Read 两万行就在一张卡里挂出六万个元素。
 * 加了 TOOL_ROWS_MAX 截断与 ChunkedRows 分块之后，输出翻倍不该让节点数跟着翻倍。
 *
 * 2026-08-31 基线：1200 行 → 691 节点，2400 行 → 691 节点，比值 1.00。
 */
const DOM_RATIO = Number(process.env.PERF_DOM_RATIO ?? 1.35);/** 折叠/展开的间隔帧数。--dur-slow 是 250ms，所以这个节奏能让相当一部分帧落在过渡里。 */
const TOGGLE_EVERY = Number(process.env.PERF_TOGGLE_EVERY ?? 20);
const SHORT_SEED = { turns: 3, toolsPerTurn: 1, outputLines: 40 };
const LONG_SEED = { turns: 24, toolsPerTurn: 3, outputLines: 1200 };

async function loadPlaywright() {
  try {
    if (process.env.PLAYWRIGHT_MODULE) return createRequire(import.meta.url)(process.env.PLAYWRIGHT_MODULE);
    return await import("playwright");
  } catch {
    throw new Error(
      "playwright 未安装。这条门禁必须在真 Chromium 里跑：\n"
        + "  npm i --no-save playwright@1.62.1\n"
        + "  npx playwright install chromium",
    );
  }
}

async function startServer() {
  if (process.env.PERF_URL) return { server: { close: async () => {} }, url: process.env.PERF_URL };
  if (production) {
    const { build, preview } = await import("vite");
    const outDir = join(root, "outputs", "perf", "harness-production");
    await build({ root: rendererRoot, configFile: join(rendererRoot, "vite.config.ts"), logLevel: "warn",
      build: { outDir, emptyOutDir: false, rollupOptions: { input: join(rendererRoot, "perf-harness.html") } } });
    const server = await preview({ root: rendererRoot, configFile: join(rendererRoot, "vite.config.ts"),
      build: { outDir }, preview: { host: "127.0.0.1", port: 5188, strictPort: false } });
    return { server: { close: () => new Promise((resolve) => server.httpServer.close(resolve)) },
      url: `${server.resolvedUrls.local[0]}perf-harness.html` };
  }
  const { createServer } = await import("vite");
  const server = await createServer({
    root: rendererRoot,
    configFile: join(rendererRoot, "vite.config.ts"),
    logLevel: "warn",
    server: { hmr: false, host: "127.0.0.1", port: Number(process.env.PERF_PORT ?? 5187), strictPort: false },
  });
  await server.listen();
  const url = server.resolvedUrls?.local?.[0];
  if (url === undefined) {
    await server.close();
    throw new Error("vite dev server 没有报告本地地址");
  }
  return { server, url: `${url.replace(/\/$/, "")}/perf-harness.html` };
}

/**
 * 一个场景：重置 → 预热一轮丢弃 → 正式量一轮。
 *
 * 除了帧间隔，还通过 CDP 取 `Performance.getMetrics` 的累积值做差。帧间隔被 vsync 量化
 * （60Hz 下只有 16.7 / 33.3 / 50 这些台阶），一旦掉到 30fps 就饱和了，"稍微更贵"和
 * "贵得多"读起来一样 —— 而 `LayoutDuration` / `RecalcStyleDuration` 是连续量，正好对应
 * 「工具卡在动画真实高度」这条结论。
 */
async function scenarioOnce(page, cdp, name, seed, runOptions) {
  await page.evaluate((value) => window.ompPerf.reset(value), seed);
  await page.evaluate(
    (value) => window.ompPerf.run(value),
    { ...runOptions, frames: Math.min(30, runOptions.frames) },
  );
  const before = await metrics(cdp);
  const tracing = process.env.PERF_TRACE === "1";
  if (tracing) await cdp.send("Tracing.start", { categories: "devtools.timeline", transferMode: "ReturnAsStream" });
  const result = await page.evaluate((value) => window.ompPerf.run(value), runOptions);
  const after = await metrics(cdp);
  const trace = tracing ? await finishTrace(cdp) : undefined;
  const cost = {
    layoutMsPerFrame: ((after.LayoutDuration - before.LayoutDuration) * 1000) / result.frames,
    styleMsPerFrame: ((after.RecalcStyleDuration - before.RecalcStyleDuration) * 1000) / result.frames,
    scriptMsPerFrame: ((after.ScriptDuration - before.ScriptDuration) * 1000) / result.frames,
  };
  console.log(
    `${name.padEnd(22)} layout ${cost.layoutMsPerFrame.toFixed(2)}ms/f  style ${cost.styleMsPerFrame.toFixed(2)}ms/f  `
      + `script ${cost.scriptMsPerFrame.toFixed(2)}ms/f  median ${result.median.toFixed(1)}ms  p95 ${result.p95.toFixed(1)}ms  `
      + `>48ms ${result.stalls}/${result.frames}  toggles ${result.toggles}  rows ${result.rows}`,
  );
  return { name, seed, ...result, ...cost, ...(trace === undefined ? {} : trace) };
}

async function finishTrace(cdp) {
  const done = new Promise((resolve) => cdp.once("Tracing.tracingComplete", resolve));
  await cdp.send("Tracing.end");
  const { stream } = await done;
  let text = "";
  try {
    for (;;) {
      const chunk = await cdp.send("IO.read", { handle: stream });
      text += chunk.base64Encoded ? Buffer.from(chunk.data, "base64").toString("utf8") : chunk.data;
      if (chunk.eof) break;
    }
  } finally { await cdp.send("IO.close", { handle: stream }); }
  const events = JSON.parse(text).traceEvents;
  const durations = (names) => {
    const samples = events.filter((event) => event.ph === "X" && names.includes(event.name) && typeof event.dur === "number")
      .map((event) => event.dur / 1000).sort((a, b) => a - b);
    if (samples.length === 0) throw new Error(`trace did not capture ${names.join("/")}`);
    return samples[Math.min(samples.length - 1, Math.floor(samples.length * 0.95))];
  };
  return { scriptTaskP95Ms: durations(["FunctionCall", "EvaluateScript", "RunMicrotasks"]), layoutTaskP95Ms: durations(["Layout"]) };
}

async function scenario(page, cdp, name, seed, runOptions) {
  const samples = [];
  for (let run = 0; run < RUNS; run++) samples.push(await scenarioOnce(page, cdp, name, seed, runOptions));
  const summary = { ...samples[0] };
  const worst = {};
  for (const key of Object.keys(summary)) {
    if (typeof summary[key] !== "number") continue;
    const values = samples.map((sample) => sample[key]).sort((a, b) => a - b);
    summary[key] = values[Math.floor(values.length / 2)];
    worst[key] = values.at(-1);
  }
  return { ...summary, samples, worstRun: worst };
}


/**
 * 强制 GC 后取一次内存采样。
 *
 * Runtime.getHeapUsage 是 JS 堆；Memory.getDOMCounters 的 nodes 是原生侧节点数 ——
 * 后者才抓得住「按行建 DOM」这类原生内存问题，JS 堆快照对它几乎无感。
 */
async function memorySample(cdp) {
  await cdp.send("HeapProfiler.collectGarbage");
  const heap = await cdp.send("Runtime.getHeapUsage");
  const dom = await cdp.send("Memory.getDOMCounters");
  return { heapBytes: heap.usedSize, nodes: dom.nodes, listeners: dom.jsEventListeners };
}

/**
 * 稳态堆保留：连推三批等量 token，比较后两批（都已进入稳态）的堆。第一批用来把 store
 * 的窗口与各级缓存填满，不参与判定。
 */
async function heapRetention(page, cdp, seed, runOptions) {
  await page.evaluate((value) => window.ompPerf.reset(value), seed);
  await page.evaluate((value) => window.ompPerf.run(value), runOptions);
  await memorySample(cdp);
  await page.evaluate((value) => window.ompPerf.run(value), runOptions);
  const first = await memorySample(cdp);
  await page.evaluate((value) => window.ompPerf.run(value), runOptions);
  const second = await memorySample(cdp);
  const mib = (bytes) => (bytes / 1048576).toFixed(1);
  console.log(
    `heap-retention         batch2 ${mib(first.heapBytes)}MiB  batch3 ${mib(second.heapBytes)}MiB  `
      + `nodes ${first.nodes} -> ${second.nodes}`,
  );
  return { first, second };
}

/** 工具输出行数翻倍时的节点数放大：量原生 DOM，不量 JS 堆。 */
async function domScaling(page, cdp, seed, runOptions) {
  await page.evaluate((value) => window.ompPerf.reset(value), seed);
  await page.evaluate((value) => window.ompPerf.run(value), runOptions);
  const lean = await memorySample(cdp);
  await page.evaluate((value) => window.ompPerf.reset(value), { ...seed, outputLines: seed.outputLines * 2 });
  await page.evaluate((value) => window.ompPerf.run(value), runOptions);
  const fat = await memorySample(cdp);
  console.log(
    `dom-scaling            ${seed.outputLines} lines -> ${lean.nodes} nodes,  `
      + `${seed.outputLines * 2} lines -> ${fat.nodes} nodes`,
  );
  return { lean, fat };
}

async function completedMessages(page, cdp) {
  const run = sample => page.evaluate(index => window.ompPerf.complete(index), sample);
  await run(-1);
  const before = await memorySample(cdp);
  const samples = [];
  for (let i = 0; i < Math.max(20, RUNS * 4); i++) samples.push(await run(i));
  const after = await memorySample(cdp);
  const times = samples.map(s => s.elapsed).sort((a, b) => a - b);
  const p95 = times[Math.ceil(times.length * 0.95) - 1];
  const worst = times.at(-1);
  const maxDrift = Math.max(...samples.map(s => s.drift));
  const remounts = samples.reduce((count, s) => count + s.remounts, 0);
  const maxLoaf = Math.max(...samples.map(s => s.longestFrame));
  console.log(`message.completed      p95 ${p95.toFixed(1)}ms  worst ${worst.toFixed(1)}ms  LoAF ${maxLoaf.toFixed(1)}ms  remounts ${remounts}  drift ${maxDrift.toFixed(1)}px`);
  return { samples, before, after, p95, worst, maxLoaf, remounts, maxDrift };
}

async function metrics(cdp) {
  const { metrics: entries } = await cdp.send("Performance.getMetrics");
  return Object.fromEntries(entries.map((entry) => [entry.name, entry.value]));
}

function check(name, actual, limit, detail) {
  const passed = actual <= limit;
  console.log(`${passed ? "PASS" : "FAIL"}  ${name}: ${actual.toFixed(2)} <= ${limit.toFixed(2)}  (${detail})`);
  return { name, actual: Number(actual.toFixed(3)), limit, status: passed ? "passed" : "failed", detail };
}

function assert(name, passed, detail) {
  console.log(`${passed ? "PASS" : "FAIL"}  ${name}  (${detail})`);
  return { name, status: passed ? "passed" : "failed", detail };
}

const started = await startServer();
const { chromium } = await loadPlaywright();
const browser = await chromium.launch({
  headless: process.env.PERF_HEADED !== "1",
  ...(process.env.PERF_BROWSER_EXECUTABLE ? { executablePath: process.env.PERF_BROWSER_EXECUTABLE } : {}),
  args: ["--disable-lcd-text", "--force-device-scale-factor=1"],
});
let scenarios = [];
let contract = null;
let switchContract = null;
let expandContract = null;
let detachedContract = null;
let relayContract = null;
let completion = null;
let heap = null;
let dom = null;
let longTurn = null;
let reading = null;
let error = null;
try {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  page.on("pageerror", (issue) => { throw issue; });
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Performance.enable");
  await page.goto(started.url, { waitUntil: "load" });
  await page.waitForFunction(() => typeof window.ompPerf === "object");
  identity.chromium = browser.version();
  identity.optimizations = await page.evaluate(() => window.ompPerf.renderWork.options);
  identity.trace = process.env.PERF_TRACE === "1";
  Object.assign(identity, await page.evaluate(async () => {
    const intervals = [];
    let before = await new Promise(requestAnimationFrame);
    for (let i = 0; i < 30; i++) {
      const now = await new Promise(requestAnimationFrame);
      intervals.push(now - before);
      before = now;
    }
    intervals.sort((a, b) => a - b);
    return { observedRefreshHz: 1000 / intervals[15], hardwareConcurrency: navigator.hardwareConcurrency };
  }));
  const base = { charsPerFrame: 48, toolLinesPerFrame: 2, toggleEveryFrames: 0, frames: FRAMES };
  scenarios = [
    await scenario(page, cdp, "short-history", SHORT_SEED, base),
    await scenario(page, cdp, "long-history", LONG_SEED, base),
    await scenario(page, cdp, "long+expanding-card", LONG_SEED, { ...base, toggleEveryFrames: TOGGLE_EVERY }),
  ];
  contract = await page.evaluate(() => window.ompPerf.cardTransition());
  console.log(`tool-card transition-property  streaming: [${contract.streaming}]  idle: [${contract.idle}]`);
  switchContract = await page.evaluate(() => window.ompPerf.sessionSwitch());
  console.log(
    `session switch             settling=${switchContract.sawSettling}  opacity<=${switchContract.settlingMaxOpacity.toFixed(3)}  `
      + `first-tail-distance=${switchContract.firstVisibleDistanceFromTail?.toFixed(1) ?? "n/a"}px  `
      + `visible-jumps=${switchContract.visiblePositionJumps}  max-shift=${switchContract.maxVisibleShiftPx.toFixed(1)}px`,
  );
  expandContract = await page.evaluate(() => window.ompPerf.expandJitter());
  console.log(
    `expand mid-card            clicked=${expandContract.clicked ?? "n/a"}  grew=${expandContract.grewPx}px  `
      + `below-shift=${expandContract.maxShiftPx.toFixed(1)}px  doc-bottom-shift=${expandContract.maxDocBottomShiftPx.toFixed(1)}px  `
      + `samples=${expandContract.samples}  tail-distance=${expandContract.tailDistancePx.toFixed(1)}px`,
  );
  detachedContract = await page.evaluate(() => window.ompPerf.detachedExpansion());
  console.log(`detached tool expansion    drift=${detachedContract.drift.toFixed(2)}px  grew=${detachedContract.grew.toFixed(1)}px  `
    + `samples=${detachedContract.samples}  tail-distance=${detachedContract.distance.toFixed(1)}px`);
  relayContract = await page.evaluate(() => window.ompPerf.toolRelay());
  console.log(
    `tool handoff               remounts=${relayContract.remounts}  `
      + relayContract.transitions
        .map((item) => `${item.outId}→${item.inId} ${item.exitAnimated ? "exit-anim" : "exit-JUMP"}/${item.entranceAnimated ? "entrance-anim" : "entrance-JUMP"}`)
        .join("  ")
      + `  scroll-gap-shift=${relayContract.maxScrollGapShift}px  frames=${relayContract.frames.length}`,
  );
  // 内存两项放在最后：它们会 reset 场景并强制 GC，不该影响上面的帧测量。
  // HeapProfiler 域也在这里才打开 —— 提前打开会给 V8 带上分配追踪开销，
  // 把上面的 script/layout 时间一起抬高，帧预算就白测了。
  await cdp.send("HeapProfiler.enable");
  completion = await completedMessages(page, cdp);
  // The completion probe deliberately leaves the reader in history. Reset the
  // document so the following measurements exercise the visible, streaming tail.
  await page.reload();
  await page.waitForFunction(() => !!window.ompPerf);
  heap = await heapRetention(page, cdp, LONG_SEED, base);
  dom = await domScaling(page, cdp, LONG_SEED, base);
  // Keep the same viewport and output size. More responses to a single
  // prompt must not make the mounted transcript grow with the entire turn.
  longTurn = await page.evaluate(async () => {
    async function sample(responsesPerTurn) {
      await window.ompPerf.reset({ turns: 1, responsesPerTurn, toolsPerTurn: 1, outputLines: 24 });
      const result = await window.ompPerf.run({ frames: 12, charsPerFrame: 8, toolLinesPerFrame: 1, toggleEveryFrames: 0 });
      const list = document.querySelector(".convo-virtual-list");
      const live = list.querySelector(".tl-item.is-running")?.getBoundingClientRect();
      const viewport = document.querySelector(".convo-scroll").getBoundingClientRect();
      return { rows: result.rows, nodes: list.querySelectorAll("*").length, live: !!live && live.top < viewport.bottom && live.bottom > viewport.top };
    }
    return { short: await sample(96), long: await sample(384) };
  });
  // A separate document keeps this idle, main-column case out of the streaming measurements.
  const url = new URL(started.url);
  url.searchParams.set("reading", "1");
  await page.goto(url.href);
  await page.waitForFunction(() => !!window.ompPerf);
  await page.evaluate(() => window.ompPerf.reset({ turns: 145, toolsPerTurn: 4, outputLines: 0 }));
  await page.setViewportSize({ width: 2560, height: 1392 });
  await page.waitForFunction(() => {
    const scroller = document.querySelector(".convo-scroll");
    return scroller?.clientHeight >= 1392 && Math.abs(scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight) <= 1;
  });
  reading = await page.evaluate(() => window.ompPerf.readingStability());
} catch (issue) {
  error = issue instanceof Error ? issue.message : String(issue);
} finally {
  await browser.close();
  await started.server.close();
}

const byName = Object.fromEntries(scenarios.map((entry) => [entry.name, entry]));
const short = byName["short-history"];
const long = byName["long-history"];
const busy = byName["long+expanding-card"];
const checks = [];
if (error === null && short !== undefined && long !== undefined && busy !== undefined && contract !== null && switchContract !== null && expandContract !== null && detachedContract !== null && relayContract !== null && heap !== null && dom !== null && completion !== null && reading !== null) {
  checks.push(assert("long-turn-visible", longTurn.long.rows > longTurn.short.rows && longTurn.short.live && longTurn.long.live,
    "单轮历史增长后仍挂载正在输出的工具卡"));
  checks.push(check("long-turn-dom-ratio", longTurn.long.nodes / longTurn.short.nodes, DOM_RATIO,
    "同一轮内助手消息增加至四倍时的挂载节点数比值"));
  checks.push(check("large-viewport-gaps", reading.gaps, 0, "放大后顶部虚拟占位进入视口的帧数"));
  checks.push(check("large-viewport-missing", reading.missing, 0, "可见工具摘要、变更卡、用户消息与回复头脱离视口或卸载的次数"));
  checks.push(check("large-viewport-drift-px", reading.drift, 2, "放大后静止阅读列最大漂移"));
  checks.push(check("message-completed-p95-ms", completion.p95, 32, "事件发出至首个完成态绘制"));
  checks.push(check("message-completed-worst-ms", completion.worst, 100, "单次严重卡顿上限"));
  checks.push(check("message-completed-loaf-ms", completion.maxLoaf, 100, "收尾长动画帧"));
  checks.push(check("message-completed-remounts", completion.remounts, 0, "已封口标题 DOM 身份翻转次数"));
  checks.push(check("reading-anchor-drift-px", completion.maxDrift, 2, "脱离跟底后追加富内容与收尾期间的最大阅读位移"));
  /* 布局时间是连续量，不像帧间隔那样被 vsync 台阶饱和，所以历史无关性拿它来判。 */
  checks.push(check(
    "layout-cost-independent-of-history",
    long.layoutMsPerFrame / Math.max(short.layoutMsPerFrame, 0.02),
    HISTORY_RATIO,
    "长历史 + 长工具输出下的单帧布局时间 / 短历史下的单帧布局时间",
  ));
  checks.push(assert(
    "height-transition-kept-while-streaming",
    contract.streaming.includes("grid-template-rows"),
    `流式态 transition-property = [${contract.streaming}]，工具卡收起/展开动画在流式期间必须保留（只按卡片是否运行取舍，见 BatchChain）`,
  ));
  checks.push(assert(
    "height-transition-kept-when-idle",
    contract.idle.includes("grid-template-rows"),
    `静止态 transition-property = [${contract.idle}]，展开动画本身必须还在`,
  ));
  /* 稳态之后每个 token 的保留量应当为 0：两批等量 token 之后的堆应当基本相等。 */
  checks.push(check(
    "heap-retention-per-token",
    heap.second.heapBytes / Math.max(heap.first.heapBytes, 1),
    HEAP_RATIO,
    "稳态第三批 token 后的 JS 堆 / 第二批后的 JS 堆（采样前强制 GC）",
  ));
  /* 原生 DOM：虚拟列表管不到单行内的节点数，工具卡的行分块与行数上限才管得到。 */
  checks.push(check(
    "dom-nodes-independent-of-tool-output",
    dom.fat.nodes / Math.max(dom.lean.nodes, 1),
    DOM_RATIO,
    "工具输出行数翻倍后的 DOM 节点数 / 翻倍前",
  ));
  checks.push(check("busy-p95-frame-interval-ms", busy.p95, FRAME_CEILING_MS, "崩溃级兜底"));
  checks.push(check("busy-stall-ratio", busy.stalls / Math.max(busy.frames, 1), STALL_RATIO, "间隔 >48ms 的帧占比；崩溃级兜底"));
  checks.push(assert("expand-scenario-actually-ran", busy.toggles > 0, `折叠/展开 ${busy.toggles} 次`));
  checks.push(assert(
    "incoming-session-held-until-old-content-left",
    switchContract.newContentMountedDuringLeave === false,
    "leaving 阶段不能把旧 transcript DOM 换成新会话",
  ));
  checks.push(assert(
    "incoming-session-settles-before-reveal",
    switchContract.sawSettling === true && switchContract.settlingMaxOpacity <= 0.01,
    `稳定阶段 opacity 最大 ${switchContract.settlingMaxOpacity.toFixed(3)}`,
  ));
  checks.push(check(
    "incoming-session-first-visible-tail-distance-px",
    switchContract.firstVisibleDistanceFromTail ?? Number.POSITIVE_INFINITY,
    1,
    "新正文第一次可见前已经贴底",
  ));
  checks.push(check(
    "incoming-session-visible-position-jumps",
    switchContract.visiblePositionJumps,
    0,
    `淡入后最大位移 ${switchContract.maxVisibleShiftPx.toFixed(1)}px`,
  ));
  checks.push(check("reader-resume-drift-px", switchContract.readerDriftPx, 2,
    "刚切入长会话即滚离尾部，隐藏再返回后阅读锚点的最大漂移"));
  /* 跟随尾部时展开一张中段工具卡：它下方的内容与文档底边一帧都不许动。绝对定位的虚拟行
     模型下这里量到 61px 的「先往下再归位」——行内长高当帧就推下去，容器高度却要等
     virtualizer 的 rAF + 异步提交，贴底补偿因此晚 2~3 帧。1.5px 是亚像素余量。 */
  checks.push(assert(
    "expand-probe-actually-clicked",
    expandContract.clicked !== null && expandContract.grewPx > 20,
    `点开的卡 ${expandContract.clicked ?? "没找到"}，撑出 ${expandContract.grewPx}px，采样 ${expandContract.samples} 帧`,
  ));
  checks.push(check(
    "expand-below-card-hold-position-px",
    expandContract.maxShiftPx,
    1.5,
    "展开点下方那张卡的表头逐帧最大位移",
  ));
  checks.push(check(
    "expand-doc-bottom-stays-pinned-px",
    expandContract.maxDocBottomShiftPx,
    1.5,
    `展开动画期间文档底边相对视口底边的最大位移；收场距尾部 ${expandContract.tailDistancePx.toFixed(1)}px`,
  ));
  checks.push(check(
    "detached-tool-expansion-anchor-drift-px", detachedContract.drift, 2,
    `脱离跟底后展开工具卡，点击的行头逐帧最大位移（采样 ${detachedContract.samples} 帧）`,
  ));
  /* 模型连续产出多个工具的交替：链条从一张卡长到多张卡时，首张卡必须原地收起、
     新卡动画进场。React 重挂载会把首张卡的展开状态连同过渡一起吞掉（实测 258px
     正文一帧消失），所以元素身份与两侧是否经过中间高度都要判。 */
  checks.push(check(
    "tool-handoff-no-remount",
    relayContract.remounts,
    0,
    "逐帧元素身份翻转次数；卡片被重挂载会让收起退化成跳变",
  ));
  const jumps = relayContract.transitions.filter((item) => !item.exitAnimated || !item.entranceAnimated);
  checks.push(assert(
    "tool-handoff-animates-both-sides",
    jumps.length === 0,
    jumps.length === 0
      ? `${relayContract.transitions.map((item) => `${item.outId}→${item.inId}`).join("、")} 两侧都经过中间高度`
      : `${jumps.map((item) => `${item.outId}→${item.inId} exit=${item.exitAnimated} entrance=${item.entranceAnimated}`).join("、")} 存在跳变`,
  ));
  checks.push(check(
    "tool-handoff-scroll-stays-pinned-px",
    relayContract.maxScrollGapShift,
    1.5,
    "交替期间视口底与文档底的最大偏差",
  ));
}

const failed = error !== null || checks.length === 0 || checks.some((entry) => entry.status === "failed");
await mkdir(dirname(reportPath), { recursive: true });
await writeFile(
  reportPath,
  `${JSON.stringify({
    generatedAt: new Date().toISOString(),
    identity,
    platform: `${process.platform}-${process.arch}`,
    frames: FRAMES,
    budgets: { HISTORY_RATIO, FRAME_CEILING_MS, STALL_RATIO },
    scenarios,
    longTurn,
    completion,
    reading,
  memory: heap === null || dom === null ? null : {
    heapBytes: { batch2: heap.first.heapBytes, batch3: heap.second.heapBytes },
    nodes: { lean: dom.lean.nodes, fat: dom.fat.nodes },
    listeners: { batch2: heap.first.listeners, batch3: heap.second.listeners },
  },
    ...(contract === null ? {} : { toolCardTransition: contract }),
    ...(switchContract === null ? {} : { sessionSwitch: switchContract }),
    ...(expandContract === null ? {} : { expandJitter: expandContract }),
    ...(detachedContract === null ? {} : { detachedExpansion: detachedContract }),
    ...(relayContract === null ? {} : { toolHandoff: relayContract }),
    checks,
    ...(error === null ? {} : { error }),
    status: failed ? "failed" : "passed",
  }, null, 2)}\n`,
  "utf8",
);
console.log(`streaming perf report: ${reportPath}`);
if (error !== null) console.error(error);
if (failed) process.exitCode = 1;
