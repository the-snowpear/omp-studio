import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { copyFile, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

async function put(root, path, source) {
  const file = join(root, path);
  await mkdir(dirname(file), { recursive: true });
  await writeFile(file, source);
}

test("check --all follows source tests, ignoring deleted compiled suites while default stays core-only", async t => {
  const directory = await mkdtemp(join(tmpdir(), "omp-check-suites-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  await mkdir(join(directory, "scripts"));
  for (const name of ["check.mjs", "core-suites.mjs"]) {
    await copyFile(join(import.meta.dirname, name), join(directory, "scripts", name));
  }
  const unit = "packages/transport-web"; // Has an existing core .mjs suite.
  await put(directory, `${unit}/package.json`, '{"name":"@omp-studio/transport-web"}');
  // Exercise the real check CLI without compiling the workspace or needing npm.
  await put(directory, "node_modules/typescript/bin/tsc", "// fixture build: already emitted below\n");
  const marked = name => `import { writeFileSync } from "node:fs";\nwriteFileSync(new URL("./${name}", import.meta.url), "ran");\n`;
  await put(directory, `${unit}/test/server.test.mjs`, marked("core.ran"));
  await put(directory, `${unit}/test/extra.test.mjs`, marked("extra.ran"));
  await put(directory, `${unit}/test/fresh.test.ts`, "export {};\n");
  await put(directory, `${unit}/dist/test/fresh.test.js`, marked("fresh.ran"));
  await put(directory, `${unit}/test/nested/deep.test.ts`, "export {};\n");
  await put(directory, `${unit}/dist/test/nested/deep.test.js`, marked("deep.ran"));
  await put(directory, `${unit}/test/nested/module.test.mts`, "export {};\n");
  await put(directory, `${unit}/dist/test/nested/module.test.mjs`, marked("module.ran"));
  // A directory whose name matches a test suffix must not be selected as a test file.
  await mkdir(join(directory, unit, "test/not-a-file.test.mjs"), { recursive: true });
  await put(directory, `${unit}/test/deleted.test.ts`, "export {};\n");
  await put(directory, `${unit}/dist/test/deleted.test.js`, 'throw new Error("Deleted source test was selected");\n');
  await rm(join(directory, unit, "test/deleted.test.ts"));

  // check starts its own node --test; do not make that CLI inherit our runner.
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  const check = (...args) => execFileSync(process.execPath, [join(directory, "scripts/check.mjs"), "--only", "transport-web", ...args], {
    cwd: directory, env, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"],
  });
  const core = check();
  assert.match(core, /all checks passed/u);
  assert.match(core, /test:transport-web/u);
  assert.ok(existsSync(join(directory, unit, "test/core.ran")), core);
  assert.equal(existsSync(join(directory, unit, "test/extra.ran")), false);
  assert.equal(existsSync(join(directory, unit, "dist/test/fresh.ran")), false);
  assert.equal(existsSync(join(directory, unit, "dist/test/nested/deep.ran")), false);
  assert.equal(existsSync(join(directory, unit, "dist/test/nested/module.ran")), false);
  await rm(join(directory, unit, "test/core.ran"));

  assert.match(check("--all"), /all checks passed/u);
  for (const path of ["test/core.ran", "test/extra.ran", "dist/test/fresh.ran", "dist/test/nested/deep.ran", "dist/test/nested/module.ran"]) {
    assert.ok(existsSync(join(directory, unit, path)), `${path} must run`);
    await rm(join(directory, unit, path));
  }

  // --suite filters recursively across source-backed suites and supports repeated fragments.
  assert.match(check("--suite", "nested/deep", "--suite", "module.test"), /all checks passed/u);
  assert.ok(existsSync(join(directory, unit, "dist/test/nested/deep.ran")));
  assert.ok(existsSync(join(directory, unit, "dist/test/nested/module.ran")));
  assert.equal(existsSync(join(directory, unit, "test/core.ran")), false);
  assert.equal(existsSync(join(directory, unit, "test/extra.ran")), false);
  assert.equal(existsSync(join(directory, unit, "dist/test/fresh.ran")), false);

  assert.throws(() => check("--suite", "does-not-exist"), /No test suite matches/u);
  for (const args of [["--only"], ["--only", "--fast"], ["--only=--fast"]]) {
    assert.throws(() => execFileSync(process.execPath, [join(directory, "scripts/check.mjs"), ...args], {
      cwd: directory, env, encoding: "utf8", stdio: "pipe",
    }), /--only needs a group or unit name/u);
  }
  await put(directory, "apps/renderer/package.json", '{"name":"@omp-studio/renderer"}');
  await put(directory, "node_modules/vitest/vitest.mjs", marked("renderer.ran"));
  await rm(join(directory, unit, "test/core.ran"), { force: true });
  execFileSync(process.execPath, [join(directory, "scripts/check.mjs"), "--only", "packages"], {
    cwd: directory, env, encoding: "utf8", stdio: "pipe",
  });
  assert.ok(existsSync(join(directory, unit, "test/core.ran")));
  assert.equal(existsSync(join(directory, "node_modules/vitest/renderer.ran")), false);
});
