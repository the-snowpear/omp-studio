/**
 * Unified, cross-platform screenshot generator for README (zh/en, light/dark)
 * and website showcase assets (including OG share cards).
 *
 * Single command from repo root:
 *   npm run shots:readme
 *
 * Common options:
 *   npm run shots:readme -- --only workbench,home
 *   npm run shots:readme -- --dev --only workbench        # fast Vite dev server, no full live build
 *   npm run shots:readme -- --skip-build                  # reuse website/public/live/
 *   npm run shots:readme -- --readme-only                 # update docs/readme/ only
 *   npm run shots:readme -- --lang zh --theme dark        # subset of locale/theme matrix
 *   npm run shots:readme -- --check                       # verify expected files exist & are valid
 *   npm run shots:readme -- --list                        # print shot manifest and targets
 */
import { spawn } from "node:child_process";
import { createReadStream, existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import http from "node:http";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import process from "node:process";
import { fileURLToPath, pathToFileURL } from "node:url";

export const DEFAULT_VIEWPORT = Object.freeze({ width: 1280, height: 800 });
export const DEFAULT_DEVICE_SCALE_FACTOR = 1.25; // 1280x800 @ 1.25 -> 1600x1000
export const DEFAULT_WEBP_QUALITY = 0.86;
export const DEFAULT_WAIT_MS = 900;

export const LANGUAGES = Object.freeze(["zh", "en"]);
export const THEMES = Object.freeze(["light", "dark"]);

/**
 * Declarative shot registry — single source of truth for both README and website.
 * Add a route or flip `readme: true` here, then run `npm run shots:readme`.
 */
export const SHOTS = Object.freeze([
  { id: "workbench", route: "workbench", readme: true, website: true },
  {
    id: "home",
    route: "home",
    readme: true,
    website: true,
    async prepare(page) {
      // HomePage is lazy-loaded; wait for project cards and the Token chart to mount first.
      await page.locator("#projGrid .proj-card").first().waitFor({ timeout: 15_000 });
      await page.locator(".tk-card .tk-chart").waitFor({ timeout: 15_000 });
      // Keep a single row of 3 representative projects (Local + SSH + WSL) so the
      // Token usage curve and heatmap top row fit completely inside the 16:10 frame.
      await page.evaluate(() => {
        const cards = Array.from(document.querySelectorAll("#projGrid .proj-card"));
        if (cards.length <= 3) return;
        const keep = new Set([0, 3, 4].filter((idx) => idx < cards.length));
        for (let idx = 0; keep.size < 3 && idx < cards.length; idx += 1) keep.add(idx);
        cards.forEach((card, idx) => {
          if (!keep.has(idx)) card.style.display = "none";
        });
      });
    },
  },
  { id: "history", route: "history", readme: true, website: true },
  {
    id: "agent-hub",
    route: "agent-hub",
    readme: true,
    website: true,
    viewport: { width: 1440, height: 900 },
    async prepare(page) {
      const orbitTab = page.locator('.ad-tabs [role="tab"]').filter({ hasText: /星图|Orbit/i }).first();
      await orbitTab.click();
      await page.locator(".ad-orbit-svg .ad-orbit-node").first().waitFor({ timeout: 15_000 });
      await page.evaluate(() => {
        const deck = document.querySelector(".hub-cols.is-deck");
        if (deck) deck.style.minHeight = "525px";
      });
      await page.waitForTimeout(450);
      const zoomIn = page.locator(".ad-orbit-zoom button").nth(1);
      if (await zoomIn.count()) {
        await zoomIn.click();
        await page.waitForTimeout(250);
      }
      const depsNode = page.locator('.ad-orbit-svg .ad-orbit-node[data-node="agent-019fcb01"]').first();
      if (await depsNode.count()) {
        await depsNode.click();
      }
      // Move pointer off the SVG so hover-focus dimming does not fade sibling agents.
      await page.mouse.move(8, 8);
      // Align scroll AFTER clicks (Playwright clicks can scroll elements into view).
      await page.evaluate(() => {
        const deck = document.querySelector(".hub-cols.is-deck");
        const scroller = deck?.closest(".page-body");
        const tabbar = document.querySelector(".hub-page > .page-tabbar");
        const mainBanner = document.querySelector(".hub-main");
        if (scroller && mainBanner) {
          const topEdge = tabbar ? tabbar.getBoundingClientRect().bottom + 14 : scroller.getBoundingClientRect().top + 14;
          const delta = mainBanner.getBoundingClientRect().top - topEdge;
          if (Math.abs(delta) > 1) scroller.scrollTop += delta;
        }
      });
    },
  },
  { id: "model-config", route: "model-config", readme: true, website: true },
  { id: "capabilities", route: "capabilities", readme: true, website: true },
  { id: "settings", route: "settings", readme: true, website: true },
  { id: "canvas", route: "canvas", readme: false, website: true },
  {
    id: "canvas-editor",
    route: "canvas",
    readme: false,
    website: true,
    async prepare(page) {
      await page.locator(".cnv-card-open").first().click();
      await page.locator(".react-flow__node").first().waitFor({ timeout: 15_000 });
    },
  },
]);

const SHOT_BY_ID = new Map(SHOTS.map((shot) => [shot.id, shot]));

const MIME_TYPES = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".webp": "image/webp",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".ico": "image/x-icon",
  ".json": "application/json; charset=utf-8",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".ttf": "font/ttf",
  ".wasm": "application/wasm",
  ".webm": "video/webm",
  ".mp4": "video/mp4",
  ".wav": "audio/wav",
};

export function usage() {
  return `Usage: npm run shots:readme -- [options] [shot-ids...]

Options:
  --only <ids>      Comma-separated shot ids (repeatable), e.g. workbench,home
  --lang <langs>    Comma-separated languages: zh,en (default: zh,en)
  --theme <themes>  Comma-separated themes: light,dark (default: light,dark)
  --readme-only     Write only docs/readme/ (skip website/shared/shots and OG cards)
  --website-only    Write only website/shared/shots/ (skip docs/readme/)
  --no-og           Skip regenerating website/public/og-image*.png
  --og              Force regenerating website/public/og-image*.png
  --dev             Serve apps/renderer directly with Vite (fast iteration; skips live build)
  --skip-build      Reuse existing website/public/live/ without rebuilding
  --url <url>       Capture against an already-running website-embed.html URL
  --quality <0-1>   WebP quality in (0, 1] (default: ${DEFAULT_WEBP_QUALITY})
  --wait <ms>       Extra settle delay before screenshot in ms (default: ${DEFAULT_WAIT_MS})
  --keep-png <dir>  Also save lossless PNGs into <dir> for visual diffing
  --check           Verify expected README & website shot files exist and are valid
  --list            Print declared shots and target paths
  --help, -h        Show this help`;
}

function splitCsv(value) {
  return value
    .split(",")
    .map((part) => part.trim())
    .filter(Boolean);
}

function takeValue(argv, index, flagName) {
  const arg = argv[index];
  const eq = arg.indexOf("=");
  if (eq !== -1) {
    const val = arg.slice(eq + 1);
    if (!val) throw new Error(`${flagName} requires a value`);
    return { value: val, nextIndex: index };
  }
  const next = argv[index + 1];
  if (next === undefined || next.startsWith("--")) {
    throw new Error(`${flagName} requires a value`);
  }
  return { value: next, nextIndex: index + 1 };
}

export function parseCliArgs(argv) {
  const only = [];
  const langs = [];
  const themes = [];
  let includeReadme = true;
  let includeWebsite = true;
  let ogMode = "auto"; // "auto" | "force" | "skip"
  let mode = "live"; // "live" | "dev" | "url"
  let skipBuild = false;
  let customUrl = null;
  let quality = DEFAULT_WEBP_QUALITY;
  let waitMs = DEFAULT_WAIT_MS;
  let keepPngDir = null;
  let check = false;
  let list = false;
  let help = false;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--help" || arg === "-h") {
      help = true;
    } else if (arg === "--list") {
      list = true;
    } else if (arg === "--check") {
      check = true;
    } else if (arg === "--readme-only") {
      includeReadme = true;
      includeWebsite = false;
    } else if (arg === "--website-only") {
      includeReadme = false;
      includeWebsite = true;
    } else if (arg === "--no-og") {
      ogMode = "skip";
    } else if (arg === "--og") {
      ogMode = "force";
    } else if (arg === "--dev") {
      mode = "dev";
    } else if (arg === "--skip-build") {
      skipBuild = true;
    } else if (arg === "--only" || arg.startsWith("--only=")) {
      const taken = takeValue(argv, i, "--only");
      only.push(...splitCsv(taken.value));
      i = taken.nextIndex;
    } else if (arg === "--lang" || arg.startsWith("--lang=")) {
      const taken = takeValue(argv, i, "--lang");
      langs.push(...splitCsv(taken.value));
      i = taken.nextIndex;
    } else if (arg === "--theme" || arg.startsWith("--theme=")) {
      const taken = takeValue(argv, i, "--theme");
      themes.push(...splitCsv(taken.value));
      i = taken.nextIndex;
    } else if (arg === "--url" || arg.startsWith("--url=")) {
      const taken = takeValue(argv, i, "--url");
      customUrl = taken.value;
      mode = "url";
      i = taken.nextIndex;
    } else if (arg === "--quality" || arg.startsWith("--quality=")) {
      const taken = takeValue(argv, i, "--quality");
      const parsed = Number(taken.value);
      if (!Number.isFinite(parsed) || parsed <= 0 || parsed > 1) {
        throw new Error(`Invalid --quality value "${taken.value}" (expected number in (0, 1])`);
      }
      quality = parsed;
      i = taken.nextIndex;
    } else if (arg === "--wait" || arg.startsWith("--wait=")) {
      const taken = takeValue(argv, i, "--wait");
      const parsed = Number(taken.value);
      if (!Number.isFinite(parsed) || parsed < 0) {
        throw new Error(`Invalid --wait value "${taken.value}" (expected non-negative milliseconds)`);
      }
      waitMs = parsed;
      i = taken.nextIndex;
    } else if (arg === "--keep-png" || arg.startsWith("--keep-png=")) {
      const taken = takeValue(argv, i, "--keep-png");
      keepPngDir = taken.value;
      i = taken.nextIndex;
    } else if (arg.startsWith("-")) {
      throw new Error(`Unknown option: ${arg}`);
    } else {
      // Backwards-compatible positional shot ids (e.g. `node website/tools/posters.mjs workbench home`).
      only.push(...splitCsv(arg));
    }
  }

  const selectedLangs = langs.length ? [...new Set(langs)] : [...LANGUAGES];
  for (const lang of selectedLangs) {
    if (!LANGUAGES.includes(lang)) {
      throw new Error(`Unknown language "${lang}" (allowed: ${LANGUAGES.join(", ")})`);
    }
  }

  const selectedThemes = themes.length ? [...new Set(themes)] : [...THEMES];
  for (const theme of selectedThemes) {
    if (!THEMES.includes(theme)) {
      throw new Error(`Unknown theme "${theme}" (allowed: ${THEMES.join(", ")})`);
    }
  }

  const selectedShots = only.length
    ? [...new Set(only)].map((id) => {
        const shot = SHOT_BY_ID.get(id);
        if (!shot) {
          throw new Error(`Unknown shot "${id}" (allowed: ${SHOTS.map((s) => s.id).join(", ")})`);
        }
        return shot;
      })
    : SHOTS.filter((shot) => (includeReadme && shot.readme) || (includeWebsite && shot.website));

  if (!selectedShots.length && !help && !list) {
    throw new Error("No shots selected for the requested targets.");
  }

  const shouldGenerateOg =
    ogMode === "force"
      ? true
      : ogMode === "skip" || !includeWebsite
        ? false
        : selectedShots.some((shot) => shot.id === "workbench" || shot.id === "model-config");

  return {
    shots: selectedShots,
    langs: selectedLangs,
    themes: selectedThemes,
    includeReadme,
    includeWebsite,
    shouldGenerateOg,
    mode,
    skipBuild,
    customUrl,
    quality,
    waitMs,
    keepPngDir,
    check,
    list,
    help,
  };
}

export function plannedOutputs({
  rootDir,
  shots = SHOTS,
  langs = LANGUAGES,
  themes = THEMES,
  includeReadme = true,
  includeWebsite = true,
}) {
  const readmeDir = path.join(rootDir, "docs", "readme");
  const websiteDir = path.join(rootDir, "website", "shared", "shots");
  const rows = [];
  for (const lang of langs) {
    const subdir = lang === "en" ? "en" : "";
    for (const theme of themes) {
      for (const shot of shots) {
        const fileName = `${shot.id}-${theme}.webp`;
        const readmePath = includeReadme && shot.readme ? path.join(readmeDir, subdir, fileName) : null;
        const websitePath = includeWebsite && shot.website ? path.join(websiteDir, subdir, fileName) : null;
        if (!readmePath && !websitePath) continue;
        rows.push({ id: shot.id, route: shot.route, lang, theme, readmePath, websitePath, shot });
      }
    }
  }
  return rows;
}

export function isValidWebpBuffer(buf) {
  return (
    Buffer.isBuffer(buf) &&
    buf.length > 100 &&
    buf.subarray(0, 4).toString("ascii") === "RIFF" &&
    buf.subarray(8, 12).toString("ascii") === "WEBP"
  );
}

export function isValidPngBuffer(buf) {
  return (
    Buffer.isBuffer(buf) &&
    buf.length > 100 &&
    buf[0] === 0x89 &&
    buf[1] === 0x50 &&
    buf[2] === 0x4e &&
    buf[3] === 0x47 &&
    buf[4] === 0x0d &&
    buf[5] === 0x0a &&
    buf[6] === 0x1a &&
    buf[7] === 0x0a
  );
}

export function verifyShotOutputs({
  rootDir,
  shots = SHOTS,
  langs = LANGUAGES,
  themes = THEMES,
  includeReadme = true,
  includeWebsite = true,
  includeOg = true,
}) {
  const plan = plannedOutputs({ rootDir, shots, langs, themes, includeReadme, includeWebsite });
  const problems = [];
  const checked = new Set();

  const checkFile = (filePath, kind) => {
    if (checked.has(filePath)) return;
    checked.add(filePath);
    const rel = path.relative(rootDir, filePath).split(path.sep).join("/");
    if (!existsSync(filePath)) {
      problems.push(`missing: ${rel}`);
      return;
    }
    const buf = readFileSync(filePath);
    const valid = kind === "png" ? isValidPngBuffer(buf) : isValidWebpBuffer(buf);
    if (!valid) {
      problems.push(`invalid ${kind}: ${rel} (${buf.length} bytes)`);
    }
  };

  for (const row of plan) {
    if (row.readmePath) checkFile(row.readmePath, "webp");
    if (row.websitePath) checkFile(row.websitePath, "webp");
  }

  if (includeOg && includeWebsite) {
    if (langs.includes("zh")) checkFile(path.join(rootDir, "website", "public", "og-image.png"), "png");
    if (langs.includes("en")) checkFile(path.join(rootDir, "website", "public", "og-image-en.png"), "png");
  }

  return { checkedCount: checked.size, problems };
}

export function loadPlaywright(rootDir) {
  const candidates = [];
  if (process.env.PLAYWRIGHT_MODULE) {
    candidates.push({ from: rootDir, id: process.env.PLAYWRIGHT_MODULE });
  }
  candidates.push(
    { from: rootDir, id: "playwright" },
    { from: rootDir, id: "playwright-core" },
    { from: path.join(rootDir, "website"), id: "playwright-core" },
    { from: path.join(rootDir, "website"), id: "playwright" },
  );

  for (const candidate of candidates) {
    try {
      const req = createRequire(path.join(candidate.from, "package.json"));
      const mod = req(candidate.id);
      if (mod?.chromium) return mod;
    } catch {
      // Try next location.
    }
  }
  throw new Error(
    'Could not load "playwright" or "playwright-core". Run `npm --prefix website install` or set PLAYWRIGHT_MODULE.',
  );
}

function playwrightCacheDirs(platform, env, homeDir) {
  const dirs = [];
  if (env.PLAYWRIGHT_BROWSERS_PATH && env.PLAYWRIGHT_BROWSERS_PATH !== "0") {
    dirs.push(env.PLAYWRIGHT_BROWSERS_PATH);
  }
  if (platform === "win32") {
    dirs.push(path.join(env.LOCALAPPDATA || path.join(homeDir, "AppData", "Local"), "ms-playwright"));
  } else if (platform === "darwin") {
    dirs.push(path.join(homeDir, "Library", "Caches", "ms-playwright"));
  } else {
    dirs.push(path.join(env.XDG_CACHE_HOME || path.join(homeDir, ".cache"), "ms-playwright"));
  }
  return [...new Set(dirs)];
}

function cachedChromiumRelativePaths(platform) {
  if (platform === "win32") {
    return [
      "chrome-win64/chrome.exe",
      "chrome-win/chrome.exe",
      "chrome-headless-shell-win64/chrome-headless-shell.exe",
    ];
  }
  if (platform === "darwin") {
    return [
      "chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing",
      "chrome-mac-x64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing",
      "chrome-mac/Chromium.app/Contents/MacOS/Chromium",
      "chrome-headless-shell-mac-arm64/chrome-headless-shell",
      "chrome-headless-shell-mac-x64/chrome-headless-shell",
    ];
  }
  return [
    "chrome-linux64/chrome",
    "chrome-linux/chrome",
    "chrome-headless-shell-linux64/chrome-headless-shell",
  ];
}

function systemBrowserCandidates(platform, env) {
  if (platform === "win32") {
    const pf = env["ProgramFiles"] || "C:\\Program Files";
    const pf86 = env["ProgramFiles(x86)"] || "C:\\Program Files (x86)";
    const local = env.LOCALAPPDATA || "";
    return [
      path.join(pf, "Google", "Chrome", "Application", "chrome.exe"),
      path.join(pf86, "Google", "Chrome", "Application", "chrome.exe"),
      local ? path.join(local, "Google", "Chrome", "Application", "chrome.exe") : "",
      path.join(pf, "Microsoft", "Edge", "Application", "msedge.exe"),
      path.join(pf86, "Microsoft", "Edge", "Application", "msedge.exe"),
    ].filter(Boolean);
  }
  if (platform === "darwin") {
    return [
      "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
      "/Applications/Chromium.app/Contents/MacOS/Chromium",
      "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
    ];
  }
  return [
    "/usr/bin/chromium",
    "/usr/bin/chromium-browser",
    "/usr/bin/google-chrome",
    "/usr/bin/google-chrome-stable",
  ];
}

export function resolveChromiumExecutable(
  playwrightChromium,
  {
    platform = process.platform,
    env = process.env,
    homeDir = os.homedir(),
    fileExists = existsSync,
    readDir = readdirSync,
  } = {},
) {
  for (const key of ["PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH", "CHROME_PATH"]) {
    const explicit = env[key];
    if (explicit && fileExists(explicit)) return explicit;
  }

  try {
    const pwPath = playwrightChromium?.executablePath?.();
    if (pwPath && fileExists(pwPath)) return pwPath;
  } catch {
    // Ignore when playwright-core has no downloaded revision matching its own version.
  }

  const relCandidates = cachedChromiumRelativePaths(platform);
  for (const cacheDir of playwrightCacheDirs(platform, env, homeDir)) {
    if (!fileExists(cacheDir)) continue;
    let entries = [];
    try {
      entries = readDir(cacheDir);
    } catch {
      continue;
    }
    const revisions = entries
      .filter((name) => /^chromium(?:_headless_shell)?-\d+$/.test(name))
      .sort((a, b) => {
        const aHeadless = a.startsWith("chromium_headless_shell-") ? 1 : 0;
        const bHeadless = b.startsWith("chromium_headless_shell-") ? 1 : 0;
        if (aHeadless !== bHeadless) return aHeadless - bHeadless;
        const aRev = Number(a.slice(a.lastIndexOf("-") + 1));
        const bRev = Number(b.slice(b.lastIndexOf("-") + 1));
        return bRev - aRev;
      });
    for (const rev of revisions) {
      for (const rel of relCandidates) {
        const candidate = path.join(cacheDir, rev, rel);
        if (fileExists(candidate)) return candidate;
      }
    }
  }

  for (const candidate of systemBrowserCandidates(platform, env)) {
    if (fileExists(candidate)) return candidate;
  }

  throw new Error(
    "Could not find a Chromium executable. Install Playwright Chromium with `npx --prefix website playwright-core install chromium`, or set PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH.",
  );
}

function runNodeScript(scriptPath, args, cwd) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [scriptPath, ...args], {
      cwd,
      stdio: "inherit",
      windowsHide: true,
    });
    child.once("error", reject);
    child.once("exit", (code, signal) => {
      if (code === 0) resolve();
      else reject(new Error(`${path.basename(scriptPath)} exited with ${code ?? signal ?? "unknown"}`));
    });
  });
}

async function startStaticServer(rootDir) {
  const normalizedRoot = path.resolve(rootDir);
  const server = http.createServer((req, res) => {
    const rawUrl = (req.url || "/").split("?")[0];
    let decoded;
    try {
      decoded = decodeURIComponent(rawUrl);
    } catch {
      res.writeHead(400);
      res.end("Bad request");
      return;
    }
    const rel = decoded.replace(/^\/+/, "");
    const target = path.resolve(normalizedRoot, rel);
    if (!target.startsWith(normalizedRoot + path.sep) && target !== normalizedRoot) {
      res.writeHead(403);
      res.end("Forbidden");
      return;
    }
    if (!existsSync(target) || statSync(target).isDirectory()) {
      res.writeHead(404);
      res.end("Not found");
      return;
    }
    const ext = path.extname(target).toLowerCase();
    res.writeHead(200, { "Content-Type": MIME_TYPES[ext] || "application/octet-stream" });
    createReadStream(target).pipe(res);
  });

  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const address = server.address();
  const port = typeof address === "object" && address ? address.port : 0;
  return {
    baseUrl: `http://127.0.0.1:${port}/website-embed.html`,
    close: () =>
      new Promise((resolve) => {
        server.closeAllConnections?.();
        server.close(() => resolve());
      }),
  };
}

async function startRendererDevServer(rootDir) {
  const vitePath = path.join(rootDir, "node_modules", "vite", "dist", "node", "index.js");
  if (!existsSync(vitePath)) {
    throw new Error("Missing root node_modules/vite; run `npm install` at repo root.");
  }
  const vite = await import(pathToFileURL(vitePath).href);
  const rendererDir = path.join(rootDir, "apps", "renderer");
  const server = await vite.createServer({
    configFile: path.join(rendererDir, "vite.config.ts"),
    root: rendererDir,
    server: { host: "127.0.0.1", port: 0, strictPort: false },
    logLevel: "warn",
  });
  await server.listen();
  const address = server.httpServer?.address();
  const port = typeof address === "object" && address ? address.port : 5173;
  return {
    baseUrl: `http://127.0.0.1:${port}/website-embed.html`,
    close: () => server.close(),
  };
}

async function encodePngToWebp(encoderPage, pngBuffer, quality) {
  const webpBase64 = await encoderPage.evaluate(
    async ({ pngBase64, q }) => {
      const response = await fetch(`data:image/png;base64,${pngBase64}`);
      const blob = await response.blob();
      const bitmap = await createImageBitmap(blob);
      const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
      const ctx = canvas.getContext("2d");
      ctx.drawImage(bitmap, 0, 0);
      bitmap.close();
      const outBlob = await canvas.convertToBlob({ type: "image/webp", quality: q });
      const bytes = new Uint8Array(await outBlob.arrayBuffer());
      let binary = "";
      for (let i = 0; i < bytes.length; i += 8192) {
        binary += String.fromCharCode(...bytes.subarray(i, i + 8192));
      }
      return btoa(binary);
    },
    { pngBase64: pngBuffer.toString("base64"), q: quality },
  );
  return Buffer.from(webpBase64, "base64");
}

async function waitForPageSettled(page, waitMs) {
  await page.evaluate(async () => {
    try {
      await Promise.race([document.fonts.ready, new Promise((resolve) => setTimeout(resolve, 2000))]);
    } catch {
      // Ignore font readiness rejections.
    }
    const imgs = Array.from(document.querySelectorAll("img")).filter((img) => img.src);
    await Promise.all(imgs.map((img) => img.decode().catch(() => {})));
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  });
  if (waitMs > 0) await page.waitForTimeout(waitMs);
}

export async function runReadmeShots(options, rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..")) {
  const plan = plannedOutputs({
    rootDir,
    shots: options.shots,
    langs: options.langs,
    themes: options.themes,
    includeReadme: options.includeReadme,
    includeWebsite: options.includeWebsite,
  });

  if (options.list) {
    console.log("Shots:");
    for (const shot of SHOTS) {
      const targets = [shot.readme ? "readme" : null, shot.website ? "website" : null].filter(Boolean).join(", ");
      console.log(`  ${shot.id.padEnd(16)} route=${shot.route.padEnd(14)} targets=[${targets}]`);
    }
    console.log(`\nPlanned outputs (${plan.length}):`);
    for (const row of plan) {
      const dests = [row.readmePath, row.websitePath]
        .filter(Boolean)
        .map((p) => path.relative(rootDir, p).split(path.sep).join("/"));
      console.log(`  [${row.lang}/${row.theme}] ${row.id} -> ${dests.join(" , ")}`);
    }
    return;
  }

  if (options.check) {
    const result = verifyShotOutputs({
      rootDir,
      shots: options.shots,
      langs: options.langs,
      themes: options.themes,
      includeReadme: options.includeReadme,
      includeWebsite: options.includeWebsite,
      includeOg: options.shouldGenerateOg,
    });
    if (result.problems.length) {
      console.error(`Shot check failed (${result.problems.length} issue(s)):`);
      for (const issue of result.problems) console.error(`  - ${issue}`);
      process.exitCode = 1;
      return;
    }
    console.log(`Shot check passed (${result.checkedCount} files verified).`);
    return;
  }

  const startedAt = Date.now();
  let serverHandle = null;
  let baseUrl = options.customUrl;

  if (options.mode === "live") {
    const liveDir = path.join(rootDir, "website", "public", "live");
    const liveEntry = path.join(liveDir, "website-embed.html");
    const clientDist = path.join(rootDir, "packages", "client", "dist");
    const testkitDist = path.join(rootDir, "packages", "testkit", "dist");
    if (!existsSync(clientDist) || !existsSync(testkitDist)) {
      throw new Error("Workspace packages are not built yet. Run `npm run build:packages` first.");
    }
    if (!options.skipBuild || !existsSync(liveEntry)) {
      console.log("[shots] Building live renderer embed (website/public/live/)...");
      await runNodeScript(path.join(rootDir, "website", "tools", "build-live.mjs"), ["--force"], rootDir);
    } else {
      console.log("[shots] Reusing existing website/public/live/ (--skip-build).");
    }
    serverHandle = await startStaticServer(liveDir);
    baseUrl = serverHandle.baseUrl;
  } else if (options.mode === "dev") {
    console.log("[shots] Starting Vite dev server for apps/renderer (--dev)...");
    serverHandle = await startRendererDevServer(rootDir);
    baseUrl = serverHandle.baseUrl;
  }

  const playwright = loadPlaywright(rootDir);
  const executablePath = resolveChromiumExecutable(playwright.chromium);
  console.log(`[shots] Chromium: ${executablePath}`);
  console.log(`[shots] Source:   ${baseUrl}`);
  console.log(`[shots] Capturing ${plan.length} shot(s) (${options.langs.join(",")} × ${options.themes.join(",")})...`);

  const browser = await playwright.chromium.launch({
    executablePath,
    headless: true,
    args: ["--force-color-profile=srgb", "--hide-scrollbars"],
  });

  try {
    const encoderPage = await browser.newPage();
    await encoderPage.setContent("<!doctype html><meta charset=utf-8>");

    if (options.keepPngDir) mkdirSync(path.resolve(rootDir, options.keepPngDir), { recursive: true });

    let written = 0;
    for (const lang of options.langs) {
      for (const theme of options.themes) {
        const subset = plan.filter((row) => row.lang === lang && row.theme === theme);
        if (!subset.length) continue;

        const context = await browser.newContext({
          viewport: DEFAULT_VIEWPORT,
          deviceScaleFactor: DEFAULT_DEVICE_SCALE_FACTOR,
          colorScheme: theme,
          locale: lang === "en" ? "en-US" : "zh-CN",
        });
        const page = await context.newPage();
        const pageErrors = [];
        page.on("pageerror", (error) => pageErrors.push(error.message));

        try {
          for (const row of subset) {
            pageErrors.length = 0;
            const targetViewport = row.shot.viewport ?? DEFAULT_VIEWPORT;
            const currentViewport = page.viewportSize();
            if (!currentViewport || currentViewport.width !== targetViewport.width || currentViewport.height !== targetViewport.height) {
              await page.setViewportSize(targetViewport);
            }
            const url = new URL(baseUrl);
            url.searchParams.set("preview", "1");
            url.searchParams.set("marks", "off");
            url.searchParams.set("embed", "1");
            url.searchParams.set("theme", theme);
            url.searchParams.set("lang", lang);
            url.searchParams.set("route", row.route);

            await page.goto(url.href, { waitUntil: "domcontentloaded" });
            const readyTimeout = options.mode === "dev" ? 60_000 : 25_000;
            await page.locator('html[data-qa-ready="true"]').waitFor({ timeout: readyTimeout });
            if (row.shot.prepare) {
              await row.shot.prepare(page, { lang, theme });
            }
            await waitForPageSettled(page, options.waitMs);

            if (pageErrors.length) {
              throw new Error(`Page error on ${row.id} (${lang}/${theme}): ${pageErrors.join("; ")}`);
            }

            const pngBuffer = await page.screenshot({ animations: "disabled", caret: "hide" });
            if (options.keepPngDir) {
              const pngPath = path.join(path.resolve(rootDir, options.keepPngDir), `${row.id}-${lang}-${theme}.png`);
              writeFileSync(pngPath, pngBuffer);
            }

            const webpBuffer = await encodePngToWebp(encoderPage, pngBuffer, options.quality);
            if (!isValidWebpBuffer(webpBuffer)) {
              throw new Error(`WebP encoding failed for ${row.id} (${lang}/${theme})`);
            }

            const destinations = [row.websitePath, row.readmePath].filter(Boolean);
            for (const dest of destinations) {
              mkdirSync(path.dirname(dest), { recursive: true });
              writeFileSync(dest, webpBuffer);
            }
            written += 1;
            const kb = (webpBuffer.length / 1024).toFixed(1);
            console.log(`  ✓ ${row.id.padEnd(14)} ${lang}/${theme.padEnd(5)} ${kb.padStart(6)} KB`);
          }
        } finally {
          await context.close();
        }
      }
    }

    if (options.shouldGenerateOg) {
      const { generateOgImages } = await import(pathToFileURL(path.join(rootDir, "website", "tools", "og-image.mjs")).href);
      await generateOgImages({ browser, langs: options.langs });
    }

    const elapsed = ((Date.now() - startedAt) / 1000).toFixed(1);
    console.log(`\n[shots] Done: ${written} screenshot(s) updated in ${elapsed}s.`);
  } finally {
    await browser.close();
    if (serverHandle) await serverHandle.close();
  }
}

function isMainModule() {
  if (!process.argv[1]) return false;
  const selfPath = path.resolve(fileURLToPath(import.meta.url));
  const invokedPath = path.resolve(process.argv[1]);
  return process.platform === "win32"
    ? selfPath.toLowerCase() === invokedPath.toLowerCase()
    : selfPath === invokedPath;
}

async function main() {
  const options = parseCliArgs(process.argv.slice(2));
  if (options.help) {
    console.log(usage());
    return;
  }
  await runReadmeShots(options);
}

if (isMainModule()) {
  main().catch((error) => {
    console.error(`[shots] ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
  });
}
