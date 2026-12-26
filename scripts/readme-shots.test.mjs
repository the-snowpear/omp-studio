import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import {
  DEFAULT_VIEWPORT,
  SHOTS,
  isValidPngBuffer,
  isValidWebpBuffer,
  parseCliArgs,
  plannedOutputs,
  resolveChromiumExecutable,
  verifyShotOutputs,
} from "./readme-shots.mjs";

const FAKE_WEBP = Buffer.concat([
  Buffer.from("RIFF"),
  Buffer.alloc(4),
  Buffer.from("WEBP"),
  Buffer.alloc(128, 0x2a),
]);

const FAKE_PNG = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  Buffer.alloc(128, 0x11),
]);

test("parseCliArgs defaults to all README + website shots, bilingual themes and auto OG", () => {
  const opts = parseCliArgs([]);
  assert.deepEqual(opts.langs, ["zh", "en"]);
  assert.deepEqual(opts.themes, ["light", "dark"]);
  assert.equal(opts.includeReadme, true);
  assert.equal(opts.includeWebsite, true);
  assert.equal(opts.shouldGenerateOg, true);
  assert.equal(opts.mode, "live");
  assert.equal(opts.shots.length, SHOTS.length);
});

test("parseCliArgs supports --only, positional routes, --readme-only, --dev and rejects unknown inputs", () => {
  const only = parseCliArgs(["--only", "workbench,home", "--lang=zh", "--theme", "dark", "--dev"]);
  assert.deepEqual(only.shots.map((s) => s.id), ["workbench", "home"]);
  assert.deepEqual(only.langs, ["zh"]);
  assert.deepEqual(only.themes, ["dark"]);
  assert.equal(only.mode, "dev");
  assert.equal(only.shouldGenerateOg, true);

  const readmeOnly = parseCliArgs(["--readme-only"]);
  assert.equal(readmeOnly.includeWebsite, false);
  assert.equal(readmeOnly.shouldGenerateOg, false);
  assert.equal(readmeOnly.shots.some((s) => s.id === "canvas"), false);
  assert.equal(readmeOnly.shots.length, 7);

  const positional = parseCliArgs(["settings", "canvas-editor"]);
  assert.deepEqual(positional.shots.map((s) => s.id), ["settings", "canvas-editor"]);
  assert.equal(positional.shouldGenerateOg, false);

  assert.throws(() => parseCliArgs(["--only", "not-a-route"]), /Unknown shot/);
  assert.throws(() => parseCliArgs(["--lang", "fr"]), /Unknown language/);
  assert.throws(() => parseCliArgs(["--theme", "sepia"]), /Unknown theme/);
  assert.throws(() => parseCliArgs(["--quality", "2"]), /Invalid --quality/);
});

test("plannedOutputs maps README and website paths accurately", () => {
  const root = path.resolve("/repo");
  const rows = plannedOutputs({ rootDir: root });
  assert.equal(rows.length, SHOTS.length * 4);

  const zhWorkbench = rows.find((r) => r.id === "workbench" && r.lang === "zh" && r.theme === "light");
  assert.equal(zhWorkbench.readmePath, path.join(root, "docs", "readme", "workbench-light.webp"));
  assert.equal(zhWorkbench.websitePath, path.join(root, "website", "shared", "shots", "workbench-light.webp"));

  const enCanvas = rows.find((r) => r.id === "canvas-editor" && r.lang === "en" && r.theme === "dark");
  assert.equal(enCanvas.readmePath, null);
  assert.equal(enCanvas.websitePath, path.join(root, "website", "shared", "shots", "en", "canvas-editor-dark.webp"));
});

test("resolveChromiumExecutable prefers env override, then Playwright path, then newest ms-playwright cache", () => {
  const explicit = "/custom/chrome";
  assert.equal(
    resolveChromiumExecutable(null, {
      platform: "linux",
      env: { PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH: explicit },
      fileExists: (p) => p === explicit,
    }),
    explicit,
  );

  const cacheRoot = path.join("C:\\Users\\dev", "AppData", "Local", "ms-playwright");
  const newer = path.join(cacheRoot, "chromium-1254", "chrome-win64", "chrome.exe");
  const older = path.join(cacheRoot, "chromium-1180", "chrome-win64", "chrome.exe");
  const headless = path.join(cacheRoot, "chromium_headless_shell-1300", "chrome-headless-shell-win64", "chrome-headless-shell.exe");
  const existing = new Set([cacheRoot, older, newer, headless]);
  assert.equal(
    resolveChromiumExecutable(
      { executablePath: () => "/missing/pw-chrome" },
      {
        platform: "win32",
        env: {},
        homeDir: "C:\\Users\\dev",
        fileExists: (p) => existing.has(p),
        readDir: () => ["chromium-1180", "chromium-1254", "chromium_headless_shell-1300"],
      },
    ),
    newer,
  );
});

test("verifyShotOutputs validates RIFF/WEBP and PNG files and reports missing/corrupt assets", async (t) => {
  const dir = await mkdtemp(path.join(tmpdir(), "omp-shots-test-"));
  t.after(() => rm(dir, { recursive: true, force: true }));

  assert.equal(isValidWebpBuffer(FAKE_WEBP), true);
  assert.equal(isValidWebpBuffer(Buffer.from("not-webp")), false);
  assert.equal(isValidPngBuffer(FAKE_PNG), true);
  assert.equal(isValidPngBuffer(Buffer.from("not-png")), false);

  const subset = SHOTS.filter((s) => s.id === "workbench");
  const plan = plannedOutputs({ rootDir: dir, shots: subset });
  for (const row of plan) {
    for (const target of [row.readmePath, row.websitePath].filter(Boolean)) {
      await mkdir(path.dirname(target), { recursive: true });
      await writeFile(target, FAKE_WEBP);
    }
  }
  await mkdir(path.join(dir, "website", "public"), { recursive: true });
  await writeFile(path.join(dir, "website", "public", "og-image.png"), FAKE_PNG);
  await writeFile(path.join(dir, "website", "public", "og-image-en.png"), FAKE_PNG);

  const ok = verifyShotOutputs({ rootDir: dir, shots: subset });
  assert.deepEqual(ok.problems, []);
  assert.equal(ok.checkedCount, 10);

  await writeFile(path.join(dir, "docs", "readme", "workbench-dark.webp"), Buffer.from("corrupt"));
  const bad = verifyShotOutputs({ rootDir: dir, shots: subset });
  assert.equal(bad.problems.length, 1);
  assert.match(bad.problems[0], /invalid webp: docs\/readme\/workbench-dark\.webp/);
});

test("every WebP screenshot referenced by README.md and README.en.md is declared in SHOTS", () => {
  const repoRoot = path.resolve(import.meta.dirname, "..");
  const generated = new Set(
    plannedOutputs({ rootDir: repoRoot })
      .map((row) => row.readmePath && path.relative(repoRoot, row.readmePath).split(path.sep).join("/"))
      .filter(Boolean),
  );
  for (const readmeFile of ["README.md", "README.en.md"]) {
    const content = readFileSync(path.join(repoRoot, readmeFile), "utf8");
    const refs = [...content.matchAll(/docs\/readme\/[^"\s)]+\.webp/g)].map((m) => m[0]);
    assert.ok(refs.length > 0, `expected WebP screenshot references in ${readmeFile}`);
    const uncovered = refs.filter((ref) => !generated.has(ref));
    assert.deepEqual(uncovered, [], `${readmeFile} references WebP screenshots missing from SHOTS`);
  }
  for (const shot of SHOTS) {
    const vp = shot.viewport ?? DEFAULT_VIEWPORT;
    assert.equal(vp.width * 10, vp.height * 16, `${shot.id} viewport must stay 16:10`);
  }
});
