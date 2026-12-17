/**
 * Build the pure N-API Win32 Snap Layouts helper (`win32-snap-layout.node`)
 * into `apps/desktop/dist/native/win32-snap-layout.node`.
 *
 * - Non-Windows hosts exit cleanly with no output (macOS/Linux do not load it).
 * - Uses NAPI_VERSION=8 (pure Node-API), so it has no Electron header/ABI
 *   dependency and works across Node and Electron versions for the target CPU
 *   architecture (`x64` or `arm64`).
 * - Incremental: skips rebuilding when the compiled binary already matches the
 *   target architecture and is newer than `snap_layout.cc` and `binding.gyp`.
 *
 * Usage:
 *   node scripts/build-win32-snap-layout.mjs [--arch=x64|arm64] [--force]
 */

import { spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

import { repositoryRoot } from "./omp-tooling.mjs";
import { assertPeArchitecture, resolveTargetArch } from "./windows-architecture.mjs";

export const WIN32_SNAP_LAYOUT_SRC_DIR = join(repositoryRoot, "apps", "desktop", "native", "win32-snap-layout");
export const WIN32_SNAP_LAYOUT_DIST_DIR = join(repositoryRoot, "apps", "desktop", "dist", "native");
export const WIN32_SNAP_LAYOUT_BINARY = join(WIN32_SNAP_LAYOUT_DIST_DIR, "win32-snap-layout.node");
export const WIN32_PROCESS_BINARY = join(WIN32_SNAP_LAYOUT_DIST_DIR, "win32-process.node");
const META_PATH = join(WIN32_SNAP_LAYOUT_DIST_DIR, "win32-snap-layout.meta.json");

function parseArg(prefix) {
  const hit = process.argv.slice(2).find(arg => arg.startsWith(prefix));
  return hit ? hit.slice(prefix.length) : undefined;
}

function isUpToDate(arch) {
  if (!existsSync(WIN32_PROCESS_BINARY) || !existsSync(WIN32_SNAP_LAYOUT_BINARY) || !existsSync(META_PATH)) return false;
  try {
    const meta = JSON.parse(readFileSync(META_PATH, "utf8"));
    if (meta.arch !== arch) return false;
    const outMtime = statSync(WIN32_SNAP_LAYOUT_BINARY).mtimeMs;
    for (const file of ["snap_layout.cc", "process_handles.cc", "private_memory.cc", "binding.gyp"]) {
      if (statSync(join(WIN32_SNAP_LAYOUT_SRC_DIR, file)).mtimeMs > outMtime) return false;
    }
    assertPeArchitecture(WIN32_SNAP_LAYOUT_BINARY, arch);
    assertPeArchitecture(WIN32_PROCESS_BINARY, arch);
    return true;
  } catch {
    return false;
  }
}

export function buildWin32SnapLayout({ arch = resolveTargetArch(), force = false } = {}) {
  if (process.platform !== "win32") return { skipped: true, reason: "non-win32" };
  if (!force && isUpToDate(arch)) {
    return { skipped: true, reason: "up-to-date", arch, binary: WIN32_SNAP_LAYOUT_BINARY };
  }

  const nodeGypBin = join(repositoryRoot, "node_modules", "node-gyp", "bin", "node-gyp.js");
  if (!existsSync(nodeGypBin)) {
    throw new Error("node-gyp is missing. Run npm install.");
  }

  const result = spawnSync(
    process.execPath,
    [nodeGypBin, "rebuild", `--arch=${arch}`],
    {
      cwd: WIN32_SNAP_LAYOUT_SRC_DIR,
      stdio: "inherit",
      windowsHide: true,
      env: process.env,
    },
  );
  if (result.error) throw result.error;
  if (result.status !== 0) {
    throw new Error(`node-gyp rebuild for win32-snap-layout (${arch}) failed with exit code ${result.status}`);
  }

  const built = join(WIN32_SNAP_LAYOUT_SRC_DIR, "build", "Release", "win32_snap_layout.node");
  if (!existsSync(built)) {
    throw new Error(`Expected compiled addon at ${built}`);
  }
  assertPeArchitecture(built, arch);

  mkdirSync(WIN32_SNAP_LAYOUT_DIST_DIR, { recursive: true });
  const processes = join(WIN32_SNAP_LAYOUT_SRC_DIR, "build", "Release", "win32_process.node");
  assertPeArchitecture(processes, arch);
  copyFileSync(processes, WIN32_PROCESS_BINARY);
  copyFileSync(built, WIN32_SNAP_LAYOUT_BINARY);
  writeFileSync(META_PATH, JSON.stringify({ arch, napiVersion: 8 }, null, 2), "utf8");
  return { skipped: false, arch, binary: WIN32_SNAP_LAYOUT_BINARY };
}

const invoked = process.argv[1];
if (invoked !== undefined && fileURLToPath(import.meta.url).toLowerCase() === resolve(invoked).toLowerCase()) {
  const arch = parseArg("--arch=") ?? resolveTargetArch();
  const force = process.argv.slice(2).includes("--force");
  const outcome = buildWin32SnapLayout({ arch, force });
  if (!outcome.skipped) {
    console.log(`[win32-snap-layout] Built ${outcome.binary} (${outcome.arch})`);
  }
}
