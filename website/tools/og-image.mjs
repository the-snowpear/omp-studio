// Renders 1200x630 Open Graph / Twitter share cards for both zh-CN and en pages.
// Usage: node tools/og-image.mjs
import { readFileSync } from "node:fs";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(import.meta.dirname, "..");
const REPO = path.resolve(ROOT, "..");
const PUB = path.join(ROOT, "public");
const SHOTS = path.join(ROOT, "shared", "shots");

const dataUrl = (file, mime) =>
  `data:${mime};base64,${readFileSync(file).toString("base64")}`;

const CARDS = [
  {
    key: "zh",
    out: path.join(PUB, "og-image.png"),
    lang: "zh-CN",
    eyebrow: "oh-my-pi (omp) · 开源 AI 编程工作台",
    title: "把 Agent 装进一张<br><span>随你摆放</span>的工作台",
    sub: "准备任务，并行运行 Agent，审查代码改动。对话、Git、终端与浏览器，在同一张可自由布局的工作台。",
    pills: ["Windows · macOS · Linux", "Agent Hub", "MCP · Skills · SSH"],
  },
  {
    key: "en",
    out: path.join(PUB, "og-image-en.png"),
    lang: "en",
    eyebrow: "oh-my-pi (omp) · Open-Source AI Coding Workbench",
    title: "Give your Agents<br>a desk <span>you arrange</span>",
    sub: "Prepare tasks, run agents in parallel, and review code. Keep conversations, Git, terminals and a browser in a workspace you arrange.",
    pills: ["Windows · macOS · Linux", "Agent Hub", "MCP · Skills · SSH"],
  },
];

export async function generateOgImages({ browser: sharedBrowser, langs = ["zh", "en"] } = {}) {
  const iconUrl = dataUrl(path.join(PUB, "icon-192.png"), "image/png");
  let browser = sharedBrowser;
  let ownsBrowser = false;

  if (!browser) {
    const { loadPlaywright, resolveChromiumExecutable } = await import("../../scripts/readme-shots.mjs");
    const playwright = loadPlaywright(REPO);
    const executablePath = resolveChromiumExecutable(playwright.chromium);
    browser = await playwright.chromium.launch({
      executablePath,
      headless: true,
      args: ["--force-color-profile=srgb", "--hide-scrollbars"],
    });
    ownsBrowser = true;
  }

  const page = await browser.newPage({ viewport: { width: 1200, height: 630 }, deviceScaleFactor: 1 });
  try {
    for (const c of CARDS) {
      if (!langs.includes(c.key)) continue;
      const folder = c.lang === "en" ? "en" : "";
      const lightShot = dataUrl(path.join(SHOTS, folder, "workbench-light.webp"), "image/webp");
      const darkShot = dataUrl(path.join(SHOTS, folder, "model-config-dark.webp"), "image/webp");
      await page.setContent(`<!doctype html>
<html lang="${c.lang}">
<head>
<meta charset="utf-8">
<style>
  * { box-sizing: border-box; margin: 0; }
  body {
    width: 1200px; height: 630px; overflow: hidden;
    font-family: "Segoe UI", "PingFang SC", "Microsoft YaHei", "Noto Sans CJK SC", system-ui, sans-serif;
    color: #15141a;
    background:
      radial-gradient(58% 68% at 14% 16%, #d9cffb 0%, transparent 72%),
      radial-gradient(52% 62% at 88% 20%, #f7cdee 0%, transparent 70%),
      radial-gradient(66% 70% at 72% 96%, #c6e2fd 0%, transparent 72%),
      #f4f4f7;
    display: grid;
    grid-template-columns: 540px 1fr;
    align-items: center;
    padding: 56px 56px 56px 64px;
    gap: 28px;
  }
  .copy { display: flex; flex-direction: column; gap: 20px; }
  .brand { display: flex; align-items: center; gap: 14px; }
  .brand img { width: 52px; height: 52px; border-radius: 14px; box-shadow: 0 10px 24px -8px rgba(45, 24, 110, 0.35); }
  .brand b { font-size: 26px; font-weight: 800; letter-spacing: -0.02em; }
  .eyebrow {
    display: inline-block; width: fit-content;
    padding: 5px 12px; border-radius: 999px;
    background: rgba(255, 255, 255, 0.72); border: 1px solid rgba(24, 20, 44, 0.1);
    font-size: 14px; font-weight: 600; color: #53515d;
  }
  h1 { font-size: ${c.lang === "en" ? "46px" : "44px"}; font-weight: 800; line-height: 1.15; letter-spacing: -0.03em; }
  h1 span {
    background: linear-gradient(96deg, #7c5cf0 8%, #2c8ee6 96%);
    -webkit-background-clip: text; background-clip: text; color: transparent;
  }
  .sub { font-size: 18px; line-height: 1.55; color: #474454; }
  .pills { display: flex; flex-wrap: wrap; gap: 10px; margin-top: 6px; }
  .pills span {
    padding: 6px 13px; border-radius: 10px;
    background: rgba(255, 255, 255, 0.85);
    border: 1px solid rgba(24, 20, 44, 0.09);
    font-size: 13.5px; font-weight: 600; color: #2b2936;
  }
  .stage { position: relative; height: 490px; }
  .shot {
    position: absolute; border-radius: 16px; overflow: hidden;
    border: 1px solid rgba(24, 20, 44, 0.12);
    box-shadow: 0 28px 60px -22px rgba(32, 18, 86, 0.42);
    background: #fff;
  }
  .shot img { display: block; width: 100%; height: auto; }
  .shot-back { width: 500px; right: -16px; top: 18px; transform: rotate(2deg); }
  .shot-front { width: 500px; left: 8px; bottom: 18px; transform: rotate(-1.5deg); }
</style>
</head>
<body>
  <div class="copy">
    <div class="brand"><img src="${iconUrl}" alt=""><b>OMP Studio</b></div>
    <span class="eyebrow">${c.eyebrow}</span>
    <h1>${c.title}</h1>
    <p class="sub">${c.sub}</p>
    <div class="pills">${c.pills.map((p) => `<span>${p}</span>`).join("")}</div>
  </div>
  <div class="stage">
    <div class="shot shot-back"><img src="${darkShot}" alt=""></div>
    <div class="shot shot-front"><img src="${lightShot}" alt=""></div>
  </div>
</body>
</html>`);
      await page.evaluate(() => document.fonts.ready.then(() => undefined));
      await page.waitForTimeout(150);
      await page.screenshot({ path: c.out, animations: "disabled", caret: "hide" });
      console.log(`  ✓ og-image       ${c.key} -> ${path.relative(REPO, c.out).split(path.sep).join("/")}`);
    }
  } finally {
    await page.close();
    if (ownsBrowser) await browser.close();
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

if (isMainModule()) {
  generateOgImages().catch((error) => {
    console.error(`[og] ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
  });
}
