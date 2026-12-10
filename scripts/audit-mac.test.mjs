import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { finished } from "node:stream/promises";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { auditMacOutput } from "./audit-mac.mjs";
import { MAC_USAGE_DESCRIPTIONS, MAC_USAGE_DESCRIPTIONS_ZH, buildPlist, infoPlistStrings } from "./mac-bundle.mjs";

const require = createRequire(import.meta.url);
const VERSION = "9.9.9";
const RUNTIME = "18.2.5-studio.99";

function machO(arch = "arm64") {
  const bytes = Buffer.alloc(64);
  bytes.writeUInt32LE(0xfeedfacf, 0);
  bytes.writeUInt32LE(arch === "arm64" ? 0x0100000c : 0x01000007, 4);
  return bytes;
}

function write(path, content) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, content);
}

function infoPlist({ omit = [] } = {}) {
  const info = {
    CFBundleIdentifier: "com.ompstudio.desktop",
    CFBundleShortVersionString: VERSION,
    CFBundleExecutable: "OMP Studio",
    LSMinimumSystemVersion: "13.0",
    LSApplicationCategoryType: "public.app-category.developer-tools",
    ...MAC_USAGE_DESCRIPTIONS,
  };
  for (const key of omit) delete info[key];
  return buildPlist(info);
}

async function bundle(arch = "arm64", { omitWebHost = false } = {}) {
  const out = mkdtempSync(join(tmpdir(), "omp-audit-mac-"));
  const app = join(out, `mac-${arch}`, "OMP Studio.app");
  const contents = join(app, "Contents");
  const resources = join(contents, "Resources");
  write(join(contents, "Info.plist"), infoPlist());
  write(join(contents, "PkgInfo"), "APPL????");
  write(join(contents, "MacOS", "OMP Studio"), machO(arch));
  mkdirSync(join(contents, "Frameworks"), { recursive: true });
  write(join(contents, "_CodeSignature", "CodeResources"), "<plist/>");

  const appSource = join(out, "app-source");
  write(join(appSource, "package.json"), JSON.stringify({ main: "./dist/src/main.js" }));
  write(join(appSource, "dist", "preload.cjs"), "module.exports = {};");
  if (!omitWebHost) write(join(appSource, "dist", "web-host", "host.mjs"), "// shared host");
  // asar 3.4.1 resolves with an ended WriteStream before its buffered bytes
  // finish writing. Reading immediately can yield a zero-filled package.json.
  const archive = await require("@electron/asar").createPackage(appSource, join(resources, "app.asar"));
  await finished(archive);
  rmSync(appSource, { recursive: true, force: true });

  write(join(resources, "renderer", "dist", "index.html"), '<meta http-equiv="Content-Security-Policy" content="default-src \'self\'">');
  write(join(resources, "darwin", "trayTemplate.png"), "png");
  write(join(resources, "darwin", "trayTemplate@2x.png"), "png");
  write(join(resources, "zh_CN.lproj", "InfoPlist.strings"), infoPlistStrings(MAC_USAGE_DESCRIPTIONS_ZH));

  const runtime = join(resources, "runtime", "versions", RUNTIME);
  write(join(runtime, "omp"), machO(arch));
  write(join(runtime, "runtime-manifest.json"), JSON.stringify({ runtimeVersion: RUNTIME, platform: `darwin-${arch}`, entrypoint: "omp" }));
  const keys = join(resources, "runtime-keys");
  write(join(keys, "key-id.txt"), "k1\n");
  write(join(keys, "trusted-public.pem"), "-----BEGIN PUBLIC KEY-----\nabc\n-----END PUBLIC KEY-----\n");
  write(join(keys, "trusted-keys.json"), JSON.stringify({ schema: 1, activeKeyId: "k1", keys: { k1: "trusted-public.pem" } }));

  const pty = join(resources, "app.asar.unpacked", "node_modules", "node-pty", "prebuilds", `darwin-${arch}`);
  write(join(pty, "pty.node"), machO(arch));
  write(join(pty, "spawn-helper"), machO(arch));

  write(join(out, `OMP-Studio-${VERSION}-macos-${arch}.dmg`), "dmg");
  write(join(out, `OMP-Studio-${VERSION}-macos-${arch}.zip`), "zip");
  return { out, app, contents, resources };
}

const EXECUTABLES = /[\\/](omp|spawn-helper|OMP Studio)$/u;

function harness(app, { fail, modeOf, dmgApp = app, zipApp = app } = {}) {
  const calls = [];
  const exec = (file, args) => {
    calls.push([file, ...args].join(" "));
    if (fail?.(file, args)) throw new Error(`${file} ${args.join(" ")} failed with exit 1`);
    if (file === "/usr/bin/hdiutil" && args[0] === "attach") {
      cpSync(dmgApp, join(args[args.indexOf("-mountpoint") + 1], "OMP Studio.app"), { recursive: true });
    }
    if (file === "/usr/bin/hdiutil" && args[0] === "detach") {
      rmSync(join(args[1], "OMP Studio.app"), { recursive: true, force: true });
    }
    if (file === "/usr/bin/ditto" && args[0] === "-x") cpSync(zipApp, join(args[3], "OMP Studio.app"), { recursive: true });
    if (file === "/usr/bin/codesign" && args[0] === "-dv") return "Identifier=com.ompstudio.desktop\nSignature=adhoc\n";
    return "";
  };
  return {
    calls,
    options: {
      version: VERSION,
      runtimeVersion: RUNTIME,
      exec,
      modeOf: modeOf ?? ((path) => (EXECUTABLES.test(path) ? 0o100755 : 0o100644)),
      verifyRuntime: async () => undefined,
    },
  };
}

test("a complete ad hoc bundle passes every check", async () => {
  const { out, app } = await bundle();
  const { calls, options } = harness(app);
  const report = await auditMacOutput(out, options);
  assert.equal(report.appPath, app);
  assert.ok(report.notes.some((note) => note.includes("(ad hoc)")));
  assert.ok(calls.includes(`/usr/bin/codesign --verify --deep --strict --verbose=2 ${app}`));
  assert.ok(calls.some((call) => call.startsWith("/usr/bin/codesign --verify --strict ") && call.endsWith(`${RUNTIME}${app.includes("\\") ? "\\" : "/"}omp`)));
  assert.ok(calls.some((call) => call.startsWith("/usr/bin/hdiutil verify ")));
  assert.ok(calls.some((call) => call.startsWith("/usr/bin/ditto -x -k ")));
  assert.equal(calls.filter((call) => call.startsWith("/usr/bin/codesign --verify --deep --strict")).length, 3, "the app, the app in the DMG and the copy restored from the ZIP");
});

test("a complete darwin-x64 bundle passes with arch x64", async () => {
  const { out, app } = await bundle("x64");
  const report = await auditMacOutput(out, { ...harness(app).options, arch: "x64" });
  assert.equal(report.appPath, app);
  assert.ok(report.notes.some((note) => note.includes("node-pty x64")), report.notes.join("\n"));
});

test("an Intel audit checks the architecture inside both the DMG and ZIP", async (t) => {
  const intel = await bundle("x64");
  const silicon = await bundle("arm64");
  t.after(() => { for (const { out } of [intel, silicon]) rmSync(out, { recursive: true, force: true }); });

  const dmg = harness(intel.app, { dmgApp: silicon.app });
  await assert.rejects(() => auditMacOutput(intel.out, { ...dmg.options, arch: "x64" }), /omp-mac-dmg-.*expected a darwin-x64 executable, found arm64/u);
  assert.ok(dmg.calls.some((call) => call.startsWith("/usr/bin/hdiutil detach ")));

  const zip = harness(intel.app, { zipApp: silicon.app });
  await assert.rejects(() => auditMacOutput(intel.out, { ...zip.options, arch: "x64" }), /omp-mac-zip-.*expected a darwin-x64 executable, found arm64/u);

  write(join(silicon.contents, "MacOS", "OMP Studio"), machO("x64"));
  await assert.rejects(() => auditMacOutput(intel.out, { ...zip.options, arch: "x64" }), /Runtime platform darwin-arm64 does not match target darwin-x64/u);
});

test("the DMG and ZIP copies keep the node-pty target and the Runtime signature", async (t) => {
  const intel = await bundle("x64");
  t.after(() => rmSync(intel.out, { recursive: true, force: true }));

  // DMG copy carries an arm64 pty.node while the unpacked app is x64.
  const foreignRoot = mkdtempSync(join(tmpdir(), "omp-mac-foreign-pty-"));
  t.after(() => rmSync(foreignRoot, { recursive: true, force: true }));
  const foreignPtyApp = join(foreignRoot, "OMP Studio.app");
  cpSync(intel.app, foreignPtyApp, { recursive: true });
  write(join(foreignPtyApp, "Contents", "Resources", "app.asar.unpacked", "node_modules", "node-pty", "prebuilds", "darwin-x64", "pty.node"), machO("arm64"));
  const dmg = harness(intel.app, { dmgApp: foreignPtyApp });
  await assert.rejects(() => auditMacOutput(intel.out, { ...dmg.options, arch: "x64" }), /pty\.node is not x64/u);

  // ZIP copy's spawn-helper loses its execute bit (the restore scratch dir is omp-mac-zip-*).
  const zip = harness(intel.app);
  const zipOptions = {
    ...zip.options,
    modeOf: (path) => (path.includes("omp-mac-zip-") && path.endsWith("spawn-helper") ? 0o100644 : zip.options.modeOf(path)),
  };
  await assert.rejects(() => auditMacOutput(intel.out, { ...zipOptions, arch: "x64" }), /spawn-helper is not executable/u);

  // ZIP copy's Runtime omp fails its own codesign check.
  const omp = harness(intel.app, {
    fail: (file, args) => file === "/usr/bin/codesign" && args[0] === "--verify" && args[1] === "--strict" && String(args[2]).includes("omp-mac-zip-"),
  });
  await assert.rejects(() => auditMacOutput(intel.out, { ...omp.options, arch: "x64" }), /--verify --strict .*omp failed/u);
});

test("standalone audit normalizes explicit architecture values and rejects an empty override", (t) => {
  const out = mkdtempSync(join(tmpdir(), "omp-audit-cli-"));
  t.after(() => rmSync(out, { recursive: true, force: true }));
  const cli = fileURLToPath(new URL("./audit-mac.mjs", import.meta.url));
  const run = (arch) => spawnSync(process.execPath, [cli], {
    env: { ...process.env, OMP_PACK_OUTPUT_DIR: out, OMP_TARGET_PLATFORM: "darwin", OMP_TARGET_ARCH: arch },
    encoding: "utf8",
  });
  const normalized = run(" X64 ");
  assert.equal(normalized.status, 1);
  assert.match(normalized.stderr, /OMP Studio\.app is missing under .*mac-x64/u);
  const empty = run("");
  assert.equal(empty.status, 1);
  assert.match(empty.stderr, /Unsupported target platform: darwin-/u);
});

test("a bundle without the shared web-host fails", async () => {
  const { out, app } = await bundle("arm64", { omitWebHost: true });
  await assert.rejects(() => auditMacOutput(out, harness(app).options), /dist\/web-host\/host\.mjs is not in the packaged app/u);
});

test("anything outside Contents/Resources fails: the Windows extraFiles layout breaks the seal", async () => {
  const { out, app, contents } = await bundle();
  mkdirSync(join(contents, "runtime", "versions"), { recursive: true });
  await assert.rejects(() => auditMacOutput(out, harness(app).options), /Unsealed entries .*runtime/u);
});

test("a missing privacy purpose string fails before macOS would kill the app", async () => {
  const { out, app, contents } = await bundle();
  write(join(contents, "Info.plist"), infoPlist({ omit: ["NSMicrophoneUsageDescription"] }));
  await assert.rejects(() => auditMacOutput(out, harness(app).options), /NSMicrophoneUsageDescription/u);
});

test("the Runtime must stay 0755 and arm64", async () => {
  const { out, app, resources } = await bundle();
  const notExecutable = harness(app, { modeOf: (path) => (path.endsWith("omp") ? 0o100644 : 0o100755) }).options;
  await assert.rejects(() => auditMacOutput(out, notExecutable), /0755/u);
  write(join(resources, "runtime", "versions", RUNTIME, "omp"), machO("x64"));
  await assert.rejects(() => auditMacOutput(out, harness(app).options), /expected a darwin-arm64 executable/u);
});

test("Windows native payloads and a non-executable spawn-helper fail", async () => {
  const { out, app, resources } = await bundle();
  const helperMode = harness(app, { modeOf: (path) => (path.endsWith("spawn-helper") ? 0o100644 : 0o100755) }).options;
  await assert.rejects(() => auditMacOutput(out, helperMode), /spawn-helper is not executable/u);
  mkdirSync(join(resources, "app.asar.unpacked", "node_modules", "node-pty", "prebuilds", "win32-x64"), { recursive: true });
  await assert.rejects(() => auditMacOutput(out, harness(app).options), /other platforms: win32-x64/u);
});

test("a failing code signature verification fails, for the app and for the zip round trip", async () => {
  const { out, app } = await bundle();
  const broken = harness(app, { fail: (file, args) => file === "/usr/bin/codesign" && args.includes("--deep") && args.at(-1) === app }).options;
  await assert.rejects(() => auditMacOutput(out, broken), /codesign/u);
  const brokenZip = harness(app, { fail: (file, args) => file === "/usr/bin/codesign" && args.includes("--deep") && args.at(-1).includes("omp-mac-zip-") }).options;
  await assert.rejects(() => auditMacOutput(out, brokenZip), /codesign/u);
  const lostBits = harness(app, { modeOf: (path) => (path.includes("omp-mac-zip-") ? 0o100644 : EXECUTABLES.test(path) ? 0o100755 : 0o100644) }).options;
  await assert.rejects(() => auditMacOutput(out, lostBits), /must be mode 0755/u);
});

test("a private key anywhere in the bundle fails", async () => {
  const { out, app, resources } = await bundle();
  write(join(resources, "runtime", "versions", RUNTIME, "notes.txt"), "-----BEGIN PRIVATE KEY-----\nsecret\n-----END PRIVATE KEY-----\n");
  await assert.rejects(() => auditMacOutput(out, harness(app).options), /private signing key/u);
});
