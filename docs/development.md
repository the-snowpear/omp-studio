# Development

Windows is the main inner-loop platform; an Apple Silicon Mac or Linux desktop
runs the same source commands (see [Linux setup](linux.md)). Automatic CI builds
and runs core tests on Windows and Linux x64. Use npm workspaces with **Node.js
24 LTS (24.15.0 or later)** to match CI. The native build tools also support
Node.js 22.x from 22.22.2 and Node.js 26 or later. These requirements apply to
source builds. SSH hosts and the bundled Runtime keep their own requirements.
Bun is needed only for Runtime work.

## Layout

| Path | Role |
|---|---|
| `apps/desktop/` | Electron main, IPC, Host composition |
| `apps/renderer/` | Vite + React UI |
| `packages/` | Protocol, Host, client, transports, platform, testkit |
| `omp-patch/overlay/` | Studio-owned Runtime sources (`src/studio/**`) |
| `omp-patch/patches/` | Seam patches on upstream-owned files |
| `omp-patch/vendor/oh-my-pi/` | Pinned submodule; do not commit overlay dirt |
| `packaging/` | electron-builder / NSIS installer; macOS entitlements in `packaging/mac/` |
| [Feature index](../doc/feature-index.md) | Feature → file map |
| [Conversation architecture](architecture/conversations/README.md) | Host lifecycle, message delivery, rendering, directory updates, tool projections and regression tests |
| [File workbench](architecture/file-workbench.md) | Language resolution, shared buffers, conflict handling, file references and measured limits |
| [Design proposals](../doc/README.md#proposals) | File workbench design and planned work on Studio Connect and the SSH / WSL model gateway |

`backup/` is a local snapshot directory. It is gitignored. Do not send it
in a pull request.

## Everyday commands

```powershell
npm install
npm run omp:overlay:apply # once after cloning or changing the upstream pin
npm run check          # architecture rules, compile, core regression tests
npm run preview        # Electron from source
```

The first preview downloads the Electron binary. Keep Electron in the desktop
workspace and refresh `node-abi` in the lockfile when moving to a new Electron
major. The tooling tests compare the ABI used by `@electron/rebuild` with the
one shipped by Electron. On Windows, `npm run pack:win -- --native-only` also
builds the native modules without creating an installer.

The root `node-gyp` override keeps the Windows helpers and Electron's native
rebuild on the same toolchain. Use node-gyp 13.2 or later with tar 8. Earlier
versions use a streaming extraction API that tar 8 removed.

Choose other commands as needed; these are alternatives, not a checklist:

| Command | Use |
|---|---|
| `npm run check -- --fast` | Architecture rules, selector rules and an incremental compile only |
| `npm run check -- --only <package>` | Rebuild one dependency closure, then run that package's core suites |
| `npm run check -- --all` | Run every package test file instead of the core list |
| `npm run check -- --production` | Add the renderer and remote-host release bundles |
| `npm run build` | Production build, no tests |
| `npm test` | Build and run all workspace tests |
| `npm run test:tooling` | Build script dependencies and test packaging, signatures and updates |
| `npm run shots:readme` | Rebuild live embed and refresh bilingual light/dark README & website screenshots (+ OG cards) |
| `npm run pack:win` / `npm run pack:mac` / `npm run pack:linux` | Build and audit a desktop package on its native platform |

`scripts/check.mjs` is the only check entry point. Compilation is incremental
(`tsconfig.base.json` → `dist/.tsbuildinfo`) and runs in dependency order, so a
single package rebuilds in about two seconds and a cold full compile stays under
half a minute. A failing step prints the tail of its output only.

Renderer charts reuse the pinned native sources. Apply the overlay and generated seams before the first workspace build, including UI-only work. When editing native source, regenerate before reapplying so local edits are preserved. Ordinary builds need the applied sources but do not compile Rust or install the Runtime's Bun dependencies.

Scoped UI work:

```powershell
npm run check -- --only renderer
```

## Platform differences

Platform code lives in `apps/desktop/src/platform/`: paths, the login-shell
environment, process trees, window chrome, the native menu and lifecycle.
The renderer reads the platform only through `apps/renderer/src/platform.ts`.
Take a `platform` parameter instead of adding `process.platform` checks, and
keep Windows paths, names and behaviour pinned by tests. The 平台层 section of
[`doc/feature-index.md`](../doc/feature-index.md) maps each difference to its
file.

## Preview mode

The top-bar **预览** switch is a renderer display flag
(`apps/renderer/src/preview/mode.ts`). It is **not** a Host capability and
must not enter `client-contract`.

On Windows, `启动生产版.cmd` builds the current desktop and checks the Runtime
identity from the pinned upstream and patch series before opening it. It reuses
a matching signed artifact, downloads one from a release with the same source
digest when available, or builds and signs it locally. A new artifact is
verified and smoke-tested before activation. The Runtime, downloaded artifacts,
and update transactions are kept under `outputs/production-preview/`; the
installed application's Runtime is not replaced. Workspaces, conversations,
model credentials, and other profile data continue to use the normal user
profile. Close another running Studio instance before opening this preview.
After a successful build, the launcher caches its source and dependency
fingerprint and checks the output files on later starts. Unchanged inputs and
intact outputs skip the workspace build and reuse the staged Electron copy;
Runtime identity and signatures are still checked on every start. A changed or
missing input/output triggers a rebuild, and the last successful workspace build
remains in `outputs/production-preview/build-snapshots/` if that build fails.
The first launch after adding the cache builds once before it can be reused.
The production preview loads the build made at startup and does not watch or
automatically reload when source files change; restart it to pick up changes.
`启动预览.cmd` and `启动预览版.cmd` retain their development-preview behaviour.
If the vendor overlay or patches have uncaptured changes, preserve and capture
them using the normal Runtime workflow before starting production preview.

| | Read surfaces | Mutations |
|---|---|---|
| Preview on | Fixtures overlay the snapshot | Still the real API |
| Preview off | Host / desktop truth only | Same |

When you add a list, tree, or page, wire **both** paths. Do not fall back to
mock data when the real model is empty. Release builds keep
`PREVIEW_MODE_SWITCH_ENABLED` at `false`; turn it on only for fixture work.

### Refreshing README & website screenshots

All bilingual (`zh` / `en`) and themed (`light` / `dark`) product screenshots in
`docs/readme/` and `website/shared/shots/`, plus `website/public/og-image*.png`,
are generated from a single manifest in `scripts/readme-shots.mjs`:

```powershell
npm run shots:readme                              # rebuild live embed, capture all shots + OG cards
npm run shots:readme -- --dev --only workbench    # fast Vite dev server for iterating on specific routes
npm run shots:readme -- --readme-only             # update docs/readme/ only
npm run shots:readme:check                        # verify all expected WebP/PNG assets exist and are valid
```

The script resolves Playwright (`playwright` or `website/node_modules/playwright-core`)
and Chromium cross-platform, starts an ephemeral local HTTP server automatically,
and encodes WebP directly in Chromium without requiring Python or Pillow. If
Chromium is not installed yet, run `npx --prefix website playwright-core install chromium`.
You can also trigger `.github/workflows/readme-shots.yml` manually from GitHub Actions
to generate an artifact or open a pull request.

## Changing the Runtime fork

Two layers, never mixed:

1. **Overlay** — files upstream does not have. Edit
   `omp-patch/overlay/...` as ordinary source, **or** edit the applied copy
   under the vendor tree and regen.
2. **Seam** — edits to upstream-owned files. Only `omp-patch/patches/*.patch`,
   grouped by subsystem in `scripts/omp-seam.mjs`.

```powershell
npm run omp:overlay:apply     # idempotent: overlay + seam into vendor
# edit omp-patch/vendor/oh-my-pi if you need the full tree
npm run omp:patches:regen     # capture overlay, rewrite seam, bump series.json
npm run omp:verify:patches
```

Never hand-edit a `.patch`. Never `git submodule update` while the fork is
applied. Never `git add -A` at the repo root while the vendor tree is dirty.

Details: [`omp-patch/README.md`](../omp-patch/README.md).

## Tests

Tests should protect observable behaviour. Do not add fixture inventories,
source-text/AST equality checks, or tests that only pin a UI label or default
constant. Small copy/style changes usually need visual review, not new tests.

`npm run check` runs the architecture rules, the selector rules, an incremental
compile and the core list in `scripts/core-suites.mjs`: Bridge/client
communication, session lifecycle and history, Composer and approvals,
conversation state, local files, installation and update recovery. `npm test`
keeps the broader workspace regression suite available on demand. After a
current build, `test:core` and `test:built` rerun tests without rebuilding.
Package-local test commands are useful when editing one feature, and
`npm run check -- --only <package>` is the scoped equivalent of the full gate.

`scripts/architecture.test.mjs` runs before anything compiles. It fails on a new
workspace dependency cycle, a dependency outside the declared layering,
`electron` outside `apps/desktop`, `react` outside `apps/renderer`, Node built-ins
or `electron` in renderer sources, `@omp-studio/testkit` imported by a Host
package, or a second definition of `PREVIEW_MODE_SWITCH_ENABLED`. When a rule
must change, change the table and the code in the same commit.

Packaging scripts have a separate `test:tooling` entry. Runtime patch
verification is for Runtime/overlay/seam changes and upstream upgrades.
Performance benchmarks and `scripts/full-gui-e2e.mjs` are manual diagnostics for
affected behaviour.

For a focused Electron check, set `OMP_E2E_PACKAGED_EXE` to the packaged executable
and run `node scripts/full-gui-e2e.mjs --startup-only`. On a fresh profile this
waits for startup verification, opens a project, creates a session, checks
the managed Runtime and exercises the native terminal. Add `--early-session`
to request the session as soon as the UI permits. Check `sessionStartStage`
and `sessionReceiptMs` in the report to see whether the request overlapped
verification. Use separate `OMP_E2E_OUTPUT_DIR` values to keep both reports.

Release jobs build and package artifacts, audit the package, and verify the
signed update assets. They do not repeat source tests. The duplicate P5
readiness gate and the unused v1 asset generator have been removed; the
current builder still preserves the signed migration feed for old clients.

## CI

PRs and pushes to `main` / `0.2.0` run `npm run check -- --production` on Windows
and Ubuntu 24.04 x64: the
architecture rules, the compile, the core suite and the release bundles.
Documentation-only changes skip CI. The manual CI workflow has
four scopes:

- `core` (default): the same Windows and Linux checks.
- `full`: all workspace and tooling tests on Windows, macOS and Linux, plus native
  Runtime builds and patch verification.
- `macos-package`: an ad hoc signed test package and packaged Electron smoke
  checks, with evidence and installers retained for seven days; nothing is published.
- `linux-package`: native x64 AppImage / deb builds, package audits, installed
  X11 / Wayland acceptance, real Runtime / file-tool / PTY checks and data retention
  across reinstall / uninstall. Test packages and evidence are retained for 14 days.

The Linux core job checks source, tests and build output. Package acceptance is
the separate `linux-package` scope and is not repeated in the release workflow.

The Streaming perf workflow is manual only. Run it when investigating or
changing streaming performance. No paid model calls are needed for packaged
Electron checks; physical IME, Gatekeeper and TCC still require device testing
when those behaviours change.

## Feature map

Before editing a product surface, open [`doc/feature-index.md`](../doc/feature-index.md).
That file is the map; [`AGENTS.md`](../AGENTS.md) only routes to it.
