// Executable architecture rules. These encode the constraints AGENTS.md asks
// reviewers to remember, so a wrong import fails in seconds instead of surviving
// review. They run in `npm run check` before anything is compiled.
//
// If a rule becomes intentionally wrong, change the table or the allowance in the
// same commit as the code — that diff is the decision record.
import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { builtinModules } from "node:module";
import { basename, dirname, extname, join, relative, resolve, sep } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const scope = "@omp-studio/";
const builtins = new Set(builtinModules.map(name => name.replace(/^node:/, "")));

// Internal dependency direction. A package may only depend on what its row allows;
// units without a row (testkit, desktop, renderer) are not constrained here.
const ALLOWED_INTERNAL_DEPS = {
  "studio-protocol": [],
  "client-contract": ["studio-protocol"],
  client: ["client-contract", "studio-protocol"],
  "transport-desktop": ["client-contract"],
  "transport-web": ["client-contract"],
  platform: [],
  "platform-win32": ["platform"],
  "platform-darwin": ["platform"],
  "runtime-installer": ["studio-protocol"],
  "studio-host": ["runtime-installer", "studio-protocol"],
  "host-client-api": ["client-contract", "studio-host", "studio-protocol"],
};

function readUnits() {
  const found = [];
  for (const parent of ["packages", "apps"]) {
    const base = join(root, parent);
    if (!existsSync(base)) continue;
    for (const name of readdirSync(base)) {
      const dir = join(base, name);
      const manifest = join(dir, "package.json");
      if (!existsSync(manifest)) continue;
      const pkg = JSON.parse(readFileSync(manifest, "utf8"));
      if (!pkg.name?.startsWith(scope)) continue;
      const declared = Object.keys({ ...pkg.dependencies, ...pkg.devDependencies });
      found.push({
        key: pkg.name.slice(scope.length),
        dir,
        relativeDir: `${parent}/${name}`,
        internal: declared.filter(dep => dep.startsWith(scope)).map(dep => dep.slice(scope.length)),
        declared,
      });
    }
  }
  return found.sort((left, right) => left.key.localeCompare(right.key));
}

const units = readUnits();
const byKey = new Map(units.map(unit => [unit.key, unit]));
const sourceFileCache = new Map();
const sourceTextCache = new Map();
const importCache = new Map();

// Only implementation sources: tests and fixtures may use whatever they need.
function sourceFiles(dir) {
  const cached = sourceFileCache.get(dir);
  if (cached) return cached;
  const files = [];
  if (existsSync(dir)) {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) {
        if (entry.name === "node_modules" || entry.name === "dist") continue;
        files.push(...sourceFiles(path));
      } else if (/\.[cm]?[jt]sx?$/.test(entry.name) && !/\.test\.[cm]?[jt]sx?$/.test(entry.name)) {
        files.push(path);
      }
    }
  }
  sourceFileCache.set(dir, files);
  return files;
}

// All rules inspect the same source snapshot for this process.
function sourceText(file) {
  let text = sourceTextCache.get(file);
  if (text === undefined) {
    text = readFileSync(file, "utf8");
    sourceTextCache.set(file, text);
  }
  return text;
}

const IMPORT = /(?:^\s*import\s+(?:type\s+)?[^"']*?from\s*|^\s*export\s+(?:type\s+)?[^"']*?from\s*|^\s*import\s*|require\s*\(\s*|import\s*\(\s*)["']([^"']+)["']/gm;

function importsOf(file) {
  const cached = importCache.get(file);
  if (cached) return cached;
  const found = [];
  for (const match of sourceText(file).matchAll(IMPORT)) found.push(match[1]);
  importCache.set(file, found);
  return found;
}

const name = file => relative(root, file).split(sep).join("/");

test("workspace units form no dependency cycle", () => {
  const cycles = [];
  const done = new Set();
  const stack = [];
  const onStack = new Set();
  const visit = key => {
    if (done.has(key)) return;
    stack.push(key);
    onStack.add(key);
    for (const dep of byKey.get(key)?.internal ?? []) {
      if (!byKey.has(dep)) continue;
      if (onStack.has(dep)) cycles.push([...stack.slice(stack.indexOf(dep)), dep].join(" -> "));
      else visit(dep);
    }
    stack.pop();
    onStack.delete(key);
    done.add(key);
  };
  for (const unit of units) visit(unit.key);
  assert.deepEqual(cycles, [], "workspace dependency cycle");
});

test("packages keep the declared one-way layering", () => {
  const violations = [];
  for (const unit of units) {
    const allowed = ALLOWED_INTERNAL_DEPS[unit.key];
    if (!allowed) continue;
    for (const dep of unit.internal) {
      if (allowed.includes(dep)) continue;
      violations.push(`${unit.key} must not depend on ${dep} (allowed: ${allowed.join(", ") || "none"})`);
    }
  }
  assert.deepEqual(violations, [], "layering violation");
});

test("only the desktop app depends on electron", () => {
  const violations = [];
  for (const unit of units) {
    if (unit.declared.includes("electron") && unit.key !== "desktop") {
      violations.push(`${unit.key} declares electron`);
    }
    for (const file of sourceFiles(join(unit.dir, "src"))) {
      for (const specifier of importsOf(file)) {
        if (specifier === "electron" && unit.key !== "desktop") violations.push(`${name(file)} imports electron`);
      }
    }
  }
  assert.deepEqual(violations, [], "electron leaked outside the desktop app");
});

test("only the renderer depends on react", () => {
  const violations = [];
  for (const unit of units) {
    const react = unit.declared.filter(dep => dep === "react" || dep === "react-dom" || dep.startsWith("@testing-library/"));
    if (react.length && unit.key !== "renderer") violations.push(`${unit.key} declares ${react.join(", ")}`);
  }
  assert.deepEqual(violations, [], "react leaked into a non-renderer unit");
});

test("renderer sources do not reach for node or electron", () => {
  const violations = [];
  for (const file of sourceFiles(join(root, "apps", "renderer", "src"))) {
    for (const specifier of importsOf(file)) {
      const isBuiltin = specifier.startsWith("node:") || builtins.has(specifier.split("/")[0]);
      if (isBuiltin || specifier === "electron") violations.push(`${name(file)} imports ${specifier}`);
    }
  }
  assert.deepEqual(violations, [], "renderer must go through the preload bridge");
});

test("renderer sources use the browser primitive boundary for vendor TypeScript", () => {
  const violations = [];
  for (const file of sourceFiles(join(root, "apps/renderer/src"))) {
    for (const specifier of importsOf(file)) {
      if (!/^\.{1,2}[/\\]/.test(specifier)) continue;
      const path = name(resolve(dirname(file), specifier.split(/[?#]/, 1)[0]));
      const extension = extname(path);
      if (path.startsWith("omp-patch/vendor/") && (!extension || /^\.[cm]?[jt]sx?$/.test(extension))) {
        violations.push(`${name(file)} imports ${specifier}`);
      }
    }
  }
  assert.deepEqual(violations, [], "use the Vite browser primitives and their separate declarations");
});

const LEGACY_VERSIONED_SETTINGS = new Set([
  "apps/renderer/src/settings/runtime18180Settings.ts",
  "apps/renderer/src/settings/runtime18202Settings.ts",
  "apps/renderer/src/settings/Runtime1844Rows.tsx",
  "apps/renderer/src/settings/runtime1921Settings.ts",
]);

test("production files are organized by feature, not runtime version", () => {
  const directories = [
    join(root, "apps/renderer/src/settings"),
    ...units.filter(unit => unit.relativeDir.startsWith("packages/")).map(unit => join(unit.dir, "src")),
  ];
  const violations = directories.flatMap(sourceFiles)
    .filter(file => /runtime\d+/i.test(basename(file)))
    .map(name)
    .filter(file => !LEGACY_VERSIONED_SETTINGS.has(file));
  assert.deepEqual(violations, [], "name new production files for the feature they implement");
});

const COMPOSITION_ROOT_STUDIO_IMPORTS = {
  "cli.ts": [
    "studio/antigravity-mcp-smoke",
    "studio/antigravity-mcp-worker",
    "studio/session-purge-worker",
    "studio/session-telemetry-probe",
    "studio/stats-worker",
  ],
  "main.ts": [
    "studio/hindsight-credential",
    "studio/locale",
    "studio/services/loop-service",
    "studio/services/mode-control-service",
    "studio/settings-defaults",
    "studio/studio-host-mode",
  ],
  "sdk.ts": ["studio/antigravity-mcp-command"],
};

// Remove an entry in the same change that moves or removes its import.
const LEGACY_UPSTREAM_STUDIO_IMPORTS = {
  "daemon/client.ts": ["studio/locale"],
  "modes/controllers/command-controller.ts": ["studio/services/queued-compaction-service"],
  "modes/interactive-mode.ts": [
    "studio/services/loop-service",
    "studio/services/mode-control-service",
    "studio/services/pause-service",
  ],
  "ratchet/prelude-definition.ts": ["studio/services/ratchet-boundary"],
  "session/agent-session.ts": ["studio/computer-runtime-lifecycle"],
  "session/context-usage-runtime.ts": ["studio/services/session-compaction-policy"],
  "session/session-maintenance.ts": ["studio/services/session-compaction-policy"],
  "session/session-manager.ts": ["studio/session-titles-protocol"],
  "thread/services/index.ts": ["studio/services/studio-thread-service"],
  "thread/session-mirror.ts": ["studio/services/conversation-entry-identity"],
  "thread/session-publisher.ts": ["studio/services/conversation-entry-identity"],
  "tools/browser.ts": ["studio/services/browser-tab-control", "studio/services/managed-browser-service"],
  "tools/browser/tab-supervisor.ts": ["studio/services/browser-tab-control"],
  "tools/computer.ts": ["studio/computer-runtime-lifecycle"],
  "tools/computer/protocol.ts": ["studio/computer-runtime-lifecycle"],
  "tools/computer/supervisor.ts": ["studio/computer-runtime-lifecycle"],
  "tools/computer/worker.ts": ["studio/computer-runtime-lifecycle"],
};

// A hunk can begin midway through an import, so match its `from` clause directly.
const PATCH_STUDIO_IMPORT = /(?:\bfrom\s*|\b(?:import|require)\s*\(\s*|^\s*import\s*)(["'])(?:\.\/|(?:\.\.\/)+|@oh-my-pi\/pi-coding-agent\/)(studio(?:\/[^"'\r\n]+)?)\1/dgm;
const studioImportPair = (file, module) => `${file} → ${module}`;

function studioImportsInPatch(patch) {
  const pairs = new Set();
  for (const diff of patch.split(/^diff --git /m).slice(1)) {
    const file = /^a\/.+? b\/([^\r\n]+)/.exec(diff)?.[1];
    if (!file || !/^packages\/[^/]+\/src\/.*\.[cm]?[jt]sx?$/.test(file) || /\/test\/|\.test\./.test(file)) continue;

    for (const hunk of diff.split(/^@@ [^\r\n]*/m).slice(1)) {
      const addedLineStarts = new Set();
      let source = "";
      for (const line of hunk.split(/\r?\n/u)) {
        if (line.startsWith("+") && !line.startsWith("+++")) addedLineStarts.add(source.length);
        else if (!line.startsWith(" ")) continue;
        source += `${line.slice(1)}\n`;
      }
      // Keep unchanged context for multiline syntax. Only a specifier on an added line counts.
      for (const { 2: module, indices } of source.matchAll(PATCH_STUDIO_IMPORT)) {
        const lineStart = source.lastIndexOf("\n", indices[2][0] - 1) + 1;
        if (addedLineStarts.has(lineStart)) pairs.add(studioImportPair(file, module));
      }
    }
  }
  return pairs;
}

function compareStudioImports(actual, registered) {
  return {
    unregistered: [...actual].filter(pair => !registered.has(pair)).sort(),
    stale: [...registered].filter(pair => !actual.has(pair)).sort(),
  };
}

test("patch import scan finds new production dependencies across import forms", () => {
  const patch = `diff --git a/packages/example/src/item.ts b/packages/example/src/item.ts
--- a/packages/example/src/item.ts
+++ b/packages/example/src/item.ts
@@ -1,4 +1,15 @@
 import { kept } from "../../studio/unchanged";
-import { replaced } from "./studio/removed";
+import { one } from "../studio/static";
 import {
+  two,
+} from "../../studio/multiline";
+import "./studio/side-effect";
+const dynamic = import(
+  "@oh-my-pi/pi-coding-agent/studio/dynamic"
+);
+const repeated = require("../studio/dynamic");
+const required = require("./studio/require");
+const unrelated = "./studio/plain-string";
@@ -50,1 +61,1 @@
-} from "../studio/replaced";
+} from "../studio/hunk-continuation";
${[
  "packages/example/test/fixture.ts",
  "packages/example/src/test/fixture.ts",
  "packages/example/src/fixture.test.mts",
  "packages/example/scripts/fixture.ts",
].map(file => `diff --git a/${file} b/${file}
--- a/${file}
+++ b/${file}
@@ -1 +1 @@
+import "./studio/non-production";`).join("\n")}`;
  const file = "packages/example/src/item.ts";
  const actual = studioImportsInPatch(patch);
  assert.deepEqual(actual, new Set([
    "static", "multiline", "side-effect", "dynamic", "require", "hunk-continuation",
  ].map(module => studioImportPair(file, `studio/${module}`))));
  const forgotten = studioImportPair(file, "studio/removed");
  const added = studioImportPair(file, "studio/static");
  const registered = new Set([...actual].filter(pair => pair !== added).concat(forgotten));
  assert.deepEqual(compareStudioImports(actual, registered), { unregistered: [added], stale: [forgotten] });
});

test("upstream patch imports of Studio match the frozen entry points and legacy pairs", () => {
  const directory = join(root, "omp-patch/patches");
  const actual = new Set(readdirSync(directory).filter(file => file.endsWith(".patch"))
    .flatMap(file => [...studioImportsInPatch(sourceText(join(directory, file)))]));
  const registered = new Set([COMPOSITION_ROOT_STUDIO_IMPORTS, LEGACY_UPSTREAM_STUDIO_IMPORTS]
    .flatMap(table => Object.entries(table).flatMap(([file, modules]) => modules.map(module =>
      studioImportPair(`packages/coding-agent/src/${file}`, module)))));
  assert.deepEqual(compareStudioImports(actual, registered), { unregistered: [], stale: [] },
    "Keep upstream-to-Studio imports frozen and remove entries when their imports go away");
});

test("host packages never import the test fixtures", () => {
  const violations = [];
  for (const unit of units) {
    if (unit.key === "testkit" || unit.key === "desktop" || unit.key === "renderer") continue;
    for (const file of sourceFiles(join(unit.dir, "src"))) {
      for (const specifier of importsOf(file)) {
        if (specifier === `${scope}testkit`) violations.push(`${name(file)} imports testkit`);
      }
    }
  }
  assert.deepEqual(violations, [], "demo data belongs in the renderer preview layer");
});

// Runtime operations are validated once, in the overlay `*-protocol.ts`. The
// contracts package is types, kind lists and pure helpers; only these files may
// throw, each being the sole check of a Host-side service (or a pure parser).
const CONTRACTS_THAT_MAY_THROW = {
  "annotations.ts": "validateAnnotationBundle — Renderer imports user annotation files",
  "artifacts.ts": "validateArtifactTextInput — artifact library saveText",
  "gui-settings.ts": "validateGuiSetting — GUI settings service and snapshot parsing",
  "session-compaction.ts": "parseSessionCompactionInput — parses user-typed threshold text",
  "workbench.ts": "validateServiceSpec — desktop stored service definitions",
};

test("protocol contracts do not grow duplicate validators", () => {
  const contracts = join(root, "packages", "studio-protocol", "src", "contracts");
  const throwing = sourceFiles(contracts)
    .filter(file => /\bthrow\b/.test(sourceText(file)))
    .map(file => relative(contracts, file).split(sep).join("/"));
  const stray = throwing.filter(file => !Object.hasOwn(CONTRACTS_THAT_MAY_THROW, file));
  assert.deepEqual(stray, [], "validate Runtime operations in the overlay *-protocol.ts, not in contracts");
});

const ALLOWED_EVENT_PARSERS = new Set(["parseStudioEventEnvelope"]);

test("no layer re-validates another layer's output", () => {
  const OUTPUT_VALIDATOR = /\b(?:function\s+|const\s+)((?:validate|assert|parse)\w*(?:Result|Event)\w*)\b/g;
  const dirs = [...units.map(unit => join(unit.dir, "src")), join(root, "omp-patch", "overlay")];
  const found = [];
  for (const file of dirs.flatMap(sourceFiles)) {
    for (const match of sourceText(file).matchAll(OUTPUT_VALIDATOR)) {
      if (ALLOWED_EVENT_PARSERS.has(match[1])) continue;
      found.push(`${name(file)}: ${match[1]}`);
    }
  }
  assert.deepEqual(found, [], "results and events are typed with `as`, not re-validated");
});

test("the preview switch is defined once", () => {
  const definitions = [];
  const readers = [];
  for (const file of sourceFiles(join(root, "apps"))) {
    const text = sourceText(file);
    if (!text.includes("PREVIEW_MODE_SWITCH_ENABLED")) continue;
    if (/export\s+const\s+PREVIEW_MODE_SWITCH_ENABLED\s*=/.test(text)) definitions.push(name(file));
    else readers.push(name(file));
  }
  assert.deepEqual(definitions, ["apps/renderer/src/preview/mode.ts"], "preview switch must have a single definition");
  const strayReaders = readers.filter(file => !file.startsWith("apps/renderer/src/preview/"));
  assert.deepEqual(strayReaders, [], "preview switch is only read by the preview layer");
});
