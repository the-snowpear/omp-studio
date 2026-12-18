import assert from "node:assert/strict";
import { mkdtemp, mkdir, rename, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createPackage } from "@electron/asar";
import { finished } from "node:stream/promises";
import { writeDesktopApp } from "./fixtures/desktop-app.mjs";
import { auditDesktopEntries } from "./audit-desktop.mjs";

import { assertWindowsPtyHelper, assertWindowsSnapLayoutAddon, auditInstallerOutput, findInstallerExecutable, findPrivateKeyFiles } from "./audit-installer.mjs";

test("Windows x64 packaging must retain the WinPTY helper outside asar", async () => {
  const unpacked = await mkdtemp(join(tmpdir(), "omp-audit-winpty-"));
  assert.throws(() => assertWindowsPtyHelper(unpacked, "x64"), /winpty-agent\.exe is missing/u);
  const directory = join(unpacked, "resources", "app.asar.unpacked", "node_modules", "node-pty", "build", "Release");
  await mkdir(directory, { recursive: true });
  await writeFile(join(directory, "winpty-agent.exe"), "packaged-helper-fixture");
  assert.doesNotThrow(() => assertWindowsPtyHelper(unpacked, "x64"));
  const prebuilt = join(unpacked, "resources", "app.asar.unpacked", "node_modules", "node-pty", "prebuilds", "win32-x64");
  await mkdir(prebuilt, { recursive: true });
  await rename(join(directory, "winpty-agent.exe"), join(prebuilt, "winpty-agent.exe"));
  assert.doesNotThrow(() => assertWindowsPtyHelper(unpacked, "x64"));
  // Windows ARM64 starts at Windows 11 and uses ConPTY, not the x64 WinPTY helper.
  assert.doesNotThrow(() => assertWindowsPtyHelper(join(unpacked, "arm64"), "arm64"));
});

test("Windows packaging must retain the win32-snap-layout N-API addon outside asar", async () => {
  const unpacked = await mkdtemp(join(tmpdir(), "omp-audit-snap-"));
  assert.throws(() => assertWindowsSnapLayoutAddon(unpacked), /win32-snap-layout\.node is missing/u);
  const directory = join(unpacked, "resources", "app.asar.unpacked", "dist", "native");
  await mkdir(directory, { recursive: true });
  await writeFile(join(directory, "win32-snap-layout.node"), "packaged-addon-fixture");
  assert.throws(() => assertWindowsSnapLayoutAddon(unpacked), /win32-process\.node is missing/u);
  await writeFile(join(directory, "win32-process.node"), "packaged-addon-fixture");
  assert.doesNotThrow(() => assertWindowsSnapLayoutAddon(unpacked));
});

test("the installer audit selects the current version and architecture even when older Setup files remain", async () => {
  const root = await mkdtemp(join(tmpdir(), "omp-audit-version-"));
  for (const name of ["OMP-Studio-Setup-0.1.5-windows-x64.exe", "OMP-Studio-Setup-0.1.14-windows-x64.exe", "OMP-Studio-Setup-0.1.14-windows-arm64.exe"]) await writeFile(join(root, name), "fixture");
  assert.equal(findInstallerExecutable(root, "0.1.14", "x64"), join(root, "OMP-Studio-Setup-0.1.14-windows-x64.exe"));
  assert.equal(findInstallerExecutable(root, "0.1.14", "arm64"), join(root, "OMP-Studio-Setup-0.1.14-windows-arm64.exe"));
  assert.throws(() => findInstallerExecutable(root, "0.1.15", "x64"), /NSIS Setup exe missing/);
});

test("findPrivateKeyFiles reports a PEM private key and ignores a public key", async () => {
  const root = await mkdtemp(join(tmpdir(), "omp-audit-keys-"));
  await mkdir(join(root, "runtime-keys"), { recursive: true });
  await writeFile(join(root, "runtime-keys", "trusted-public.pem"), "-----BEGIN PUBLIC KEY-----\nabc\n-----END PUBLIC KEY-----\n");
  await writeFile(join(root, "runtime-keys", "signing-private.pem"), "-----BEGIN PRIVATE KEY-----\nsecret\n-----END PRIVATE KEY-----\n");
  const hits = findPrivateKeyFiles(root).map((path) => path.replaceAll("\\", "/"));
  assert.ok(hits.some((path) => path.endsWith("signing-private.pem")));
  assert.equal(
    hits.some((path) => path.endsWith("trusted-public.pem")),
    false,
  );
});

test("auditInstallerOutput fails closed when the renderer extraResources tree is missing", async () => {
  const output = await mkdtemp(join(tmpdir(), "omp-audit-out-"));
  await mkdir(join(output, "win-unpacked"), { recursive: true });
  await writeFile(join(output, "win-unpacked", "OMP Studio.exe"), "fake-exe\n");
  await writeFile(join(output, "OMP-Studio-Setup-0.1.0-win-x64.exe"), "fake-setup\n");
  await assert.throws(
    () => auditInstallerOutput(output),
    /Renderer extraResources missing/u,
  );
});

test("Windows rejects a packaged desktop with no shared Host even when the preload is present", async () => {
  const output = await mkdtemp(join(tmpdir(), "omp-audit-host-"));
  const unpacked = join(output, "win-unpacked");
  const resources = join(unpacked, "resources");
  const renderer = join(resources, "renderer", "dist");
  await mkdir(renderer, { recursive: true });
  await writeFile(join(unpacked, "OMP Studio.exe"), "app");
  await writeFile(join(renderer, "index.html"), '<meta http-equiv="Content-Security-Policy">');
  const app = join(output, "source");
  writeDesktopApp(app);
  await rename(join(app, "dist/web-host"), join(output, "excluded"));
  await finished(await createPackage(app, join(resources, "app.asar")));
  assert.throws(() => auditInstallerOutput(output), /dist\/web-host\/host\.mjs/u);
});

test("both Hosts need the matching archive Worker in the shipped application", async () => {
  const resources = await mkdtemp(join(tmpdir(), "omp-audit-worker-"));
  const app = join(resources, "app");
  const worker = writeDesktopApp(app);
  const inspect = () => auditDesktopEntries(resources, { allowLoose: true });
  inspect();
  await writeFile(join(app, "dist/remote-host", worker), "stale worker");
  assert.throws(inspect, /checksum mismatch: archive-worker/u);
  await rename(join(app, "dist/web-host", worker), join(resources, "excluded"));
  assert.throws(inspect, /web-host\/archive-worker/u);
});

test("auditInstallerOutput fails when trusted-keys.json is missing", async () => {
  const { readFileSync } = await import("node:fs");
  const { SERIES_JSON_PATH, VENDOR_CODING_AGENT_PACKAGE_JSON, deriveRuntimeVersion } = await import("./runtime-artifact.mjs");
  const output = await mkdtemp(join(tmpdir(), "omp-audit-no-tk-"));
  const unpacked = join(output, "win-unpacked");
  await mkdir(join(unpacked, "resources", "renderer", "dist"), { recursive: true });
  await writeFile(join(unpacked, "OMP Studio.exe"), "fake-exe\n");
  await writeFile(join(output, "OMP-Studio-Setup-0.1.0-win-x64.exe"), "fake-setup\n");
  await writeFile(
    join(unpacked, "resources", "renderer", "dist", "index.html"),
    '<html><head><meta http-equiv="Content-Security-Policy" content="default-src \'self\'"></head></html>',
  );
  writeDesktopApp(join(unpacked, "resources", "app"));

  const series = JSON.parse(readFileSync(SERIES_JSON_PATH, "utf8"));
  const vendorPkg = JSON.parse(readFileSync(VENDOR_CODING_AGENT_PACKAGE_JSON, "utf8"));
  const expectedVersion = deriveRuntimeVersion(vendorPkg.version, series);

  const versionDir = join(unpacked, "runtime", "versions", expectedVersion);
  await mkdir(versionDir, { recursive: true });
  await writeFile(join(versionDir, "omp.exe"), "omp");
  await writeFile(
    join(versionDir, "runtime-manifest.json"),
    JSON.stringify({ runtimeVersion: expectedVersion }),
  );

  const keysDir = join(unpacked, "runtime-keys");
  await mkdir(keysDir, { recursive: true });
  await writeFile(join(keysDir, "key-id.txt"), "test-key\n");
  await writeFile(join(keysDir, "trusted-public.pem"), "-----BEGIN PUBLIC KEY-----\nabc\n-----END PUBLIC KEY-----\n");

  assert.throws(
    () => auditInstallerOutput(output),
    /trusted-keys\.json missing/u,
  );
});

test("auditInstallerOutput fails when a trusted key contains a private key marker", async () => {
  const { readFileSync } = await import("node:fs");
  const { SERIES_JSON_PATH, VENDOR_CODING_AGENT_PACKAGE_JSON, deriveRuntimeVersion } = await import("./runtime-artifact.mjs");
  const output = await mkdtemp(join(tmpdir(), "omp-audit-priv-tk-"));
  const unpacked = join(output, "win-unpacked");
  await mkdir(join(unpacked, "resources", "renderer", "dist"), { recursive: true });
  await writeFile(join(unpacked, "OMP Studio.exe"), "fake-exe\n");
  await writeFile(join(output, "OMP-Studio-Setup-0.1.0-win-x64.exe"), "fake-setup\n");
  await writeFile(
    join(unpacked, "resources", "renderer", "dist", "index.html"),
    '<html><head><meta http-equiv="Content-Security-Policy" content="default-src \'self\'"></head></html>',
  );
  writeDesktopApp(join(unpacked, "resources", "app"));

  const series = JSON.parse(readFileSync(SERIES_JSON_PATH, "utf8"));
  const vendorPkg = JSON.parse(readFileSync(VENDOR_CODING_AGENT_PACKAGE_JSON, "utf8"));
  const expectedVersion = deriveRuntimeVersion(vendorPkg.version, series);

  const versionDir = join(unpacked, "runtime", "versions", expectedVersion);
  await mkdir(versionDir, { recursive: true });
  await writeFile(join(versionDir, "omp.exe"), "omp");
  await writeFile(
    join(versionDir, "runtime-manifest.json"),
    JSON.stringify({ runtimeVersion: expectedVersion }),
  );

  const keysDir = join(unpacked, "runtime-keys");
  await mkdir(keysDir, { recursive: true });
  await writeFile(join(keysDir, "key-id.txt"), "test-key\n");
  await writeFile(join(keysDir, "trusted-public.pem"), "-----BEGIN PUBLIC KEY-----\nabc\n-----END PUBLIC KEY-----\n");
  await writeFile(
    join(keysDir, "trusted-keys.json"),
    JSON.stringify({
      schema: 1,
      activeKeyId: "test-key",
      keys: { "test-key": "bad-key.pem" },
    }),
  );
  await writeFile(
    join(keysDir, "bad-key.pem"),
    "-----BEGIN PUBLIC KEY-----\nabc\n-----END PUBLIC KEY-----\n-----BEGIN PRIVATE KEY-----\nsecret\n-----END PRIVATE KEY-----\n",
  );

  assert.throws(
    () => auditInstallerOutput(output),
    /contains a private key marker/u,
  );
});

test("auditInstallerOutput fails when packaged package.json main entrypoint is invalid", async () => {
  const output = await mkdtemp(join(tmpdir(), "omp-audit-main-"));
  const unpacked = join(output, "win-unpacked");
  await mkdir(join(unpacked, "resources", "renderer", "dist"), { recursive: true });
  await mkdir(join(unpacked, "resources", "app"), { recursive: true });
  await writeFile(join(unpacked, "OMP Studio.exe"), "fake-exe\n");
  await writeFile(join(output, "OMP-Studio-Setup-0.1.0-win-x64.exe"), "fake-setup\n");
  await writeFile(
    join(unpacked, "resources", "renderer", "dist", "index.html"),
    '<html><head><meta http-equiv="Content-Security-Policy" content="default-src \'self\'"></head></html>',
  );
  await writeFile(join(unpacked, "resources", "app", "package.json"), JSON.stringify({ main: "./invalid.js" }));

  assert.throws(
    () => auditInstallerOutput(output),
    /package\.json main entrypoint must be '\.\/dist\/src\/main\.js'/u,
  );
});

test("auditInstallerOutput rejects a malformed asar containing plausible entrypoint text", async () => {
  const output = await mkdtemp(join(tmpdir(), "omp-audit-corrupt-asar-"));
  const resources = join(output, "win-unpacked", "resources");
  await mkdir(join(resources, "renderer", "dist"), { recursive: true });
  await writeFile(join(output, "win-unpacked", "OMP Studio.exe"), "fake-exe");
  await writeFile(join(resources, "renderer", "dist", "index.html"), '<meta http-equiv="Content-Security-Policy" content="default-src self">');
  await writeFile(join(resources, "app.asar"), 'not an asar: preload.cjs {"main":"./dist/src/main.js"}');
  assert.throws(() => auditInstallerOutput(output));
});
