import { execFileSync, spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

const SUBMODULE_PATH = "omp-patch/vendor/oh-my-pi";

function resolveNpmCli() {
  return (
    process.env.OMP_NPM_CLI
    ?? (process.platform === "win32" ? undefined : process.env.npm_execpath)
    ?? join(dirname(process.execPath), "node_modules", "npm", "bin", "npm-cli.js")
  );
}

/**
 * Locate the main (primary) git worktree root.
 * Returns null if not inside a git repository.
 */
export function findMainWorktreeRoot(cwd = process.cwd()) {
  try {
    const out = execFileSync("git", ["worktree", "list", "--porcelain"], {
      cwd,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    });
    for (const line of out.split(/\r?\n/)) {
      if (line.startsWith("worktree ")) {
        return resolve(line.slice("worktree ".length).trim());
      }
    }
  } catch {
    // Not a git checkout or git is unavailable.
  }
  return null;
}

/**
 * Detect whether `cwd` is a linked git worktree (as opposed to the main checkout).
 */
export function isLinkedWorktree(cwd = process.cwd()) {
  const mainRoot = findMainWorktreeRoot(cwd);
  if (!mainRoot) return false;
  return resolve(cwd).toLowerCase() !== mainRoot.toLowerCase();
}

function runCommand(command, args, cwd) {
  const result = spawnSync(command, args, {
    cwd,
    env: process.env,
    stdio: "inherit",
    windowsHide: true,
  });
  if (result.error) {
    throw result.error;
  }
  if (result.status !== 0) {
    throw new Error(`${command} ${args.join(" ")} exited with code ${result.status ?? "unknown"}`);
  }
}

/**
 * Ensure `omp-patch/vendor/oh-my-pi` is initialized in `root`.
 * Uses `--reference` against the main worktree's submodule when available so
 * initialization is local and takes only a few seconds without network access.
 */
export function ensureWorktreeSubmodule(root = process.cwd()) {
  const vendorPkg = join(root, SUBMODULE_PATH, "package.json");
  if (existsSync(vendorPkg)) {
    return false;
  }

  const mainRoot = findMainWorktreeRoot(root);
  const mainVendor = mainRoot ? join(mainRoot, SUBMODULE_PATH) : null;
  const canReference = Boolean(
    mainVendor
    && resolve(mainVendor).toLowerCase() !== resolve(join(root, SUBMODULE_PATH)).toLowerCase()
    && existsSync(join(mainVendor, ".git")),
  );

  const args = ["submodule", "update", "--init"];
  if (canReference && mainVendor) {
    args.push("--reference", mainVendor);
  }
  args.push(SUBMODULE_PATH);

  console.log(`[worktree] Initializing submodule ${SUBMODULE_PATH}${canReference ? " (local reference)" : ""}...`);
  runCommand("git", args, root);
  return true;
}

/**
 * Ensure workspace dependencies (`node_modules`) are installed in `root`.
 * Prefers offline cache and uses `.tools/build-cache/run.cjs` when available
 * in either `root` or the main worktree so caches stay off C: on Windows.
 */
export function ensureWorktreeDependencies(root = process.cwd()) {
  const cmdExt = process.platform === "win32" ? ".cmd" : "";
  const electronPkg = join(root, "node_modules", "electron", "package.json");
  const tscBin = join(root, "node_modules", ".bin", `tsc${cmdExt}`);
  const viteBin = join(root, "node_modules", ".bin", `vite${cmdExt}`);

  if (existsSync(electronPkg) && existsSync(tscBin) && existsSync(viteBin)) {
    return false;
  }

  const mainRoot = findMainWorktreeRoot(root);
  const cacheWrappers = [
    join(root, ".tools", "build-cache", "run.cjs"),
    ...(mainRoot ? [join(mainRoot, ".tools", "build-cache", "run.cjs")] : []),
  ];
  const cacheWrapper = cacheWrappers.find((candidate) => existsSync(candidate));

  const npmArgs = ["ci", "--prefer-offline", "--no-audit", "--no-fund"];
  console.log("[worktree] Installing workspace dependencies (npm ci --prefer-offline)...");

  if (cacheWrapper) {
    const npmBin = process.platform === "win32" ? "npm.cmd" : "npm";
    runCommand(process.execPath, [cacheWrapper, npmBin, ...npmArgs], root);
  } else {
    const npmCli = resolveNpmCli();
    runCommand(process.execPath, [npmCli, ...npmArgs], root);
  }
  return true;
}

/**
 * Ensure a worktree (or checkout) has both the vendor submodule and node_modules ready.
 */
export function ensureWorktreeReady(root = process.cwd(), options = {}) {
  const { skipSubmodule = false, skipDeps = false } = options;
  const didSubmodule = skipSubmodule ? false : ensureWorktreeSubmodule(root);
  const didDeps = skipDeps ? false : ensureWorktreeDependencies(root);
  return { didSubmodule, didDeps };
}

const isMain = process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url));
if (isMain) {
  const args = new Set(process.argv.slice(2));
  const skipSubmodule = args.has("--skip-submodule");
  const skipDeps = args.has("--skip-deps");

  try {
    const { didSubmodule, didDeps } = ensureWorktreeReady(process.cwd(), { skipSubmodule, skipDeps });
    if (!didSubmodule && !didDeps) {
      console.log("[worktree] Submodule and dependencies are already ready.");
    } else {
      console.log("[worktree] Worktree setup complete.");
    }
  } catch (error) {
    console.error(`[worktree] ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
  }
}
