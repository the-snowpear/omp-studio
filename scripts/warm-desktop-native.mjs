import { rebuild } from "@electron/rebuild";
import { join } from "node:path";
import { buildWin32SnapLayout } from "./build-win32-snap-layout.mjs";
import { repositoryRoot } from "./omp-tooling.mjs";
import { assertLockedElectronVersion } from "./release-cache.mjs";
import { resolveTargetArch } from "./windows-architecture.mjs";

const arch = resolveTargetArch();
await rebuild({
  buildPath: join(repositoryRoot, "apps", "desktop"),
  projectRootPath: repositoryRoot,
  electronVersion: assertLockedElectronVersion(),
  arch,
  platform: process.platform,
});
if (process.platform === "win32") {
  buildWin32SnapLayout({ arch });
}
