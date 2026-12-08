// Re-records bilingual, themed website and README screenshots from the live embed.
// Needs the dev server running and Python with Pillow:
//   npm run live && npm run dev
//   node tools/posters.mjs
import { execFileSync } from "node:child_process";
import { copyFileSync, mkdirSync, readdirSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { chromium } from "playwright-core";

const cache = path.join(os.homedir(), "AppData/Local/ms-playwright");
const revision = readdirSync(cache).filter((d) => /^chromium-\d+$/.test(d)).sort((a, b) => Number(b.slice(9)) - Number(a.slice(9)))[0];
const out = path.join(import.meta.dirname, "../shared/shots");
const readme = path.join(import.meta.dirname, "../../docs/readme");
const tmp = path.join(import.meta.dirname, "../../output/playwright/posters");
mkdirSync(tmp, { recursive: true });

const browser = await chromium.launch({ executablePath: path.join(cache, revision ?? "", "chrome-win64/chrome.exe") });
const page = await browser.newPage({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 1.25 });
const errors = [];
page.on("pageerror", error => errors.push(error.message));
const routes = process.argv.slice(2);
if (!routes.length) routes.push("workbench", "home", "history", "agent-hub", "model-config", "capabilities", "settings", "canvas", "canvas-editor");
try {
  for (const lang of ["zh", "en"]) {
    const folder = lang === "en" ? "en" : "";
    mkdirSync(path.join(out, folder), { recursive: true });
    mkdirSync(path.join(readme, folder), { recursive: true });
    for (const theme of ["light", "dark"]) {
      for (const route of routes) {
        const appRoute = route === "canvas-editor" ? "canvas" : route;
        await page.goto(`http://localhost:5190/live/website-embed.html?preview=1&marks=off&embed=1&theme=${theme}&lang=${lang}&route=${appRoute}`);
        await page.locator('html[data-qa-ready="true"]').waitFor();
        if (route === "canvas-editor") {
          await page.locator('.cnv-card-open').first().click();
          await page.locator('.react-flow__node').first().waitFor();
        }
        await page.waitForTimeout(1200);
        if (errors.length) throw new Error(errors.join("\n"));
        const png = path.join(tmp, `${route}-${lang}-${theme}.png`);
        await page.screenshot({ path: png });
        const webp = path.join(out, folder, `${route}-${theme}.webp`);
        execFileSync("python", ["-c", "import sys;from PIL import Image;Image.open(sys.argv[1]).convert('RGB').save(sys.argv[2],quality=84,method=6)", png, webp]);
        if (appRoute !== "canvas") copyFileSync(webp, path.join(readme, folder, `${route}-${theme}.webp`));
        console.log(route, lang, theme);
      }
    }
  }
} finally {
  await browser.close();
}
