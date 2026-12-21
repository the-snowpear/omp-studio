/**
 * Capture the nine legacy desktop previews in docs/images with an optional Playwright install.
 * The bilingual README artwork lives separately in docs/readme.
 * Run the renderer dev server on port 5179, then node scripts/capture-readme-shots.mjs.
 * SHOT_URL selects the preview harness, SHOT_DIR changes the output directory.
 */
import { mkdir } from "node:fs/promises";
import { createRequire } from "node:module";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const { chromium } = createRequire(import.meta.url)(process.env.PLAYWRIGHT_MODULE ?? "playwright");
const outDir = resolve(process.env.SHOT_DIR ?? fileURLToPath(new URL("../docs/images/", import.meta.url)));
const base = new URL(process.env.SHOT_URL ?? "http://127.0.0.1:5179/preview-app-harness.html");
base.searchParams.set("preview", "1");
base.searchParams.set("marks", "off");
base.searchParams.set("lang", "zh");
base.searchParams.set("theme", "light");

async function capture(page) {
  const open = async (route, selector) => {
    const url = new URL(base);
    url.searchParams.set("route", route);
    await page.goto(url.href, { waitUntil: "domcontentloaded" });
    await page.locator('html[data-qa-ready="true"]').waitFor();
    await page.locator(selector).first().waitFor();
  };
  const shot = async (name, locator) => {
    await locator.waitFor();
    await page.evaluate(() => document.fonts.ready.then(() => undefined));
    const path = join(outDir, `${name}.png`);
    await page.screenshot({ path, animations: "disabled", caret: "hide" });
    console.log("wrote", path);
  };

  await open("workbench", ".composer-region");
  await page.getByRole("button", { name: "新建对话", exact: true }).click();
  await shot("workbench", page.locator(".convo-empty"));

  await page.locator("#sidebar .thread").filter({ hasText: "跟踪上游 pi-web" }).first().click();
  await page.locator(".convo-empty").waitFor({ state: "hidden" });
  await page.locator('button[aria-controls="skillsDrawer"]').click();
  await shot("skills", page.locator("#skillsDrawer"));
  await page.keyboard.press("Escape");
  await page.locator("#skillsDrawer").waitFor({ state: "hidden" });

  await page.getByRole("button", { name: "Token 用量详情" }).click();
  await shot("telemetry", page.locator(".tok-pop"));
  await page.keyboard.press("Escape");

  await page.getByRole("button", { name: /^Git · / }).click();
  const quick = page.getByRole("region", { name: "Git 快捷卡" });
  await quick.getByRole("button", { name: "查看全部", exact: true }).click();
  await shot("git", page.locator('.dock-panel-content[data-dock-base="git"] .review-lines').first());

  await open("home", ".home-hero");
  const month = page.locator('.tk-views button[data-view="month"]');
  await month.click();
  await shot("home", month);

  await open("model-config", "#mcRoot");
  await shot("models", page.locator("#mcRoot .pv-head").first());
  await page.locator("#mcTabRoles").click();
  await shot("roles", page.locator("#mcPanelRoles"));

  await open("capabilities", ".cap-page");
  await shot("capabilities", page.locator(".cap-page h1"));

  await open("agent-hub", "#hubRoot");
  const deck = page.getByRole("region", { name: "Agent 指挥台" });
  await deck.getByRole("button", { name: /^打开对话 · / }).first().click();
  await shot("hub", page.getByRole("heading", { name: "产物与变更" }));
}

await mkdir(outDir, { recursive: true });
const browser = await chromium.launch({ headless: true });
try {
  const page = await browser.newPage({
    viewport: { width: 1440, height: 900 },
    deviceScaleFactor: 1.5,
    colorScheme: "light",
  });
  await capture(page);
} finally {
  await browser.close();
}
