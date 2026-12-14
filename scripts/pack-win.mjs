/**
 * Windows NSIS pack pipeline for OMP Studio.
 *
 *   npm run pack:win
 *
 * Steps: optional host rebuild → workspace build → sandboxed preload →
 * public Runtime key copy → electron-builder → fail-closed audit of the
 * unpacked tree and the Setup exe (no private key, renderer, omp.exe).
 *
 * Flags:
 *   --skip-host   reuse packages/runtime-installer/dist/artifacts (still
 *                 fails if the signed tree is missing)
 *   --skip-build  skip `npm run build` (preload is still bundled)
 *   --native-only  build/cache the Electron native dependencies without packaging
 *
 * Env: CSC_IDENTITY_AUTO_DISCOVERY=false so an unsigned 0.1.0 preview does
 * not pick a random machine certificate.
 */

import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import process from "node:process";

import { npmInvocation, repositoryRoot, run } from "./omp-tooling.mjs";
import { auditInstallerOutput, defaultInstallerOutputDirectory } from "./audit-installer.mjs";
import { assertLockedElectronVersion } from "./release-cache.mjs";
import { buildInstallerHost } from "./build-installer-host.mjs";
import { buildWin32SnapLayout } from "./build-win32-snap-layout.mjs";
import { bundlePreload } from "./preload-bundle.mjs";
import { resolveTargetArch, assertNativeRuntimeBuild } from "./windows-architecture.mjs";

const electronBuilderCli = join(repositoryRoot, "node_modules", "electron-builder", "cli.js");

function hasFlag(name) {
  return process.argv.slice(2).includes(name);
}

function prepareWindowsNodePtyBuild() {
  const ptyRoot = join(repositoryRoot, "node_modules", "node-pty");
  if (!existsSync(ptyRoot)) {
    throw new Error("node-pty is missing. Run npm install.");
  }
  // VS 2022 Community often lacks Spectre-mitigated libs (MSB8040). node-pty's
  // gyp hard-codes Spectre; Directory.Build.targets wins after the vcxproj.
  writeFileSync(
    join(ptyRoot, "Directory.Build.targets"),
    `<Project>
  <PropertyGroup>
    <SpectreMitigation>false</SpectreMitigation>
  </PropertyGroup>
</Project>
`,
    "utf8",
  );
  for (const rel of ["binding.gyp", join("deps", "winpty", "src", "winpty.gyp")]) {
    const path = join(ptyRoot, rel);
    if (!existsSync(path)) continue;
    const text = readFileSync(path, "utf8");
    // CMD may disable implicit current-directory lookup; keep that setting and name the scripts explicitly.
    const next = text
      .replaceAll("'SpectreMitigation': 'Spectre'", "'SpectreMitigation': 'false'")
      .replaceAll("&& GetCommitHash.bat", String.raw`&& .\\GetCommitHash.bat`)
      .replaceAll("&& UpdateGenVersion.bat", String.raw`&& .\\UpdateGenVersion.bat`);
    if (next !== text) writeFileSync(path, next);
  }
}

async function main() {
  if (process.platform !== "win32") {
    throw new Error("Windows NSIS packaging is the only installer target.");
  }
  if (!existsSync(electronBuilderCli)) {
    throw new Error("electron-builder is missing. Run npm install.");
  }

  const electronVersion = assertLockedElectronVersion();
  const skipHost = hasFlag("--skip-host") || process.env.OMP_PACK_SKIP_HOST === "1";
  const skipBuild = hasFlag("--skip-build") || process.env.OMP_PACK_SKIP_BUILD === "1";
  const npm = npmInvocation();
  const targetArch = resolveTargetArch();
  const outputDirectory = defaultInstallerOutputDirectory();
  if (!skipHost) assertNativeRuntimeBuild(targetArch);
  const env = {
    ...process.env,
    OMP_TARGET_ARCH: targetArch,
    OMP_INSTALLER_ARTIFACT_PLATFORM: `win32-${targetArch}`,
    CSC_IDENTITY_AUTO_DISCOVERY: "false",
    CSC_LINK: "",
    WIN_CSC_LINK: "",
  };

  if (hasFlag("--native-only")) {
    prepareWindowsNodePtyBuild();
    const { rebuild } = await import("@electron/rebuild");
    const task = rebuild({
      buildPath: join(repositoryRoot, "apps", "desktop"),
      projectRootPath: repositoryRoot,
      electronVersion,
      arch: targetArch,
      platform: "win32",
      disablePreGypCopy: true,
    });
    task.lifecycle.on("module-skip", name => console.log(`[pack:win] Reused ${name} for Electron ${electronVersion} (${targetArch})`));
    await task;
    buildWin32SnapLayout({ arch: targetArch });
    console.log(`[pack:win] Electron native dependencies ready (${targetArch})`);
    return;
  }

  if (!skipHost) {
    console.log("[pack:win] Building signed Runtime host artifact...");
    run(npm.command, [...npm.prefix, "run", "omp:build:host"], { env });
  } else {
    console.log("[pack:win] Skipping host rebuild (OMP_PACK_SKIP_HOST / --skip-host)");
  }

  if (!skipBuild) {
    if (skipHost) {
      console.log("[pack:win] Building workspace...");
      run(npm.command, [...npm.prefix, "run", "build"], { env });
    }
  } else {
    console.log("[pack:win] Skipping workspace build");
  }

  console.log("[pack:win] Bundling sandboxed preload...");
  bundlePreload();

  const rendererIndex = join(repositoryRoot, "apps", "renderer", "dist", "index.html");
  if (!existsSync(rendererIndex)) {
    throw new Error(`Renderer bundle missing at ${rendererIndex}. Run npm run build.`);
  }

  console.log("[pack:win] Preparing installer public Runtime key...");
  run(npm.command, [...npm.prefix, "run", "pack:win:prepare"], { env });

  console.log("[pack:win] Building HTML installer UI host...");
  await buildInstallerHost();

  console.log("[pack:win] Preparing node-pty Windows build compatibility...");
  prepareWindowsNodePtyBuild();

  console.log(`[pack:win] Ensuring win32-snap-layout native addon (${targetArch})...`);
  buildWin32SnapLayout({ arch: targetArch });

  console.log("[pack:win] electron-builder NSIS...");
  run(
    process.execPath,
    [electronBuilderCli, "--config", "packaging/electron-builder-win.cjs", `--config.directories.output=${outputDirectory}`, "--win", "nsis", `--${targetArch}`, "--publish", "never"],
    { env },
  );

  const report = auditInstallerOutput(outputDirectory, targetArch);
  console.log(`[pack:win] Audit passed: ${report.installerExe}`);
  for (const line of report.notes) {
    console.log(`[pack:win]   ${line}`);
  }
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
