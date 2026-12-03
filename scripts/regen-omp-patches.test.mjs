import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

test("patch regeneration preserves clean-applied new files and staged/unstaged edits without changing the index", async t => {
  const directory = await mkdtemp(join(tmpdir(), "omp-seam-regen-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  await cp(import.meta.dirname, join(directory, "scripts"), { recursive: true });
  const vendor = join(directory, "omp-patch/vendor/oh-my-pi");
  const patches = join(directory, "omp-patch/patches");
  const overlay = join(directory, "omp-patch/overlay/packages/coding-agent/src/studio");
  const git = (...args) => execFileSync("git", ["-C", vendor, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
  await mkdir(join(vendor, "packages/coding-agent/src/studio"), { recursive: true });
  await mkdir(patches, { recursive: true });
  await mkdir(overlay, { recursive: true });
  git("init", "--quiet");
  git("config", "core.autocrlf", "false");
  const main = "packages/coding-agent/src/main.ts";
  const cli = "packages/coding-agent/src/cli.ts";
  await writeFile(join(vendor, main), "export const main = 1;\n");
  await writeFile(join(vendor, cli), "export const cli = 1;\n");
  git("add", "--", main, cli);
  git("-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", "commit", "--quiet", "-m", "upstream");
  const upstreamCommit = git("rev-parse", "HEAD");
  const added = [
    ["packages/coding-agent/src/ui/transcript/figures/svg-source.ts", "0003-studio-modes-and-pause.patch"],
    ["packages/coding-agent/src/tools/html-form/model.ts", "0004-studio-extensibility.patch"],
  ];
  const seedPatches = new Map();
  for (const [path, name] of added) {
    await mkdir(dirname(join(vendor, path)), { recursive: true });
    await writeFile(join(vendor, path), "export const added = true;\n");
    git("add", "--intent-to-add", "--", path);
    const patch = `${git("diff", "--abbrev=10", "HEAD", "--", path)}\n`;
    await writeFile(join(patches, name), patch);
    seedPatches.set(name, patch);
  }
  // Reproduce clean apply: new files have no index entry, unlike a regen tree
  // where developers may already have staged them or used `git add -N`.
  git("restore", "--staged", "--", ...added.map(([path]) => path));
  for (const [path, name] of added) {
    await rm(join(vendor, path));
    git("apply", join(patches, name));
  }
  assert.deepEqual(git("ls-files", "--others", "--exclude-standard", "--", ...added.map(([path]) => path)).split(/\r?\n/u).sort(), added.map(([path]) => path).sort());
  await writeFile(join(vendor, main), "export const main = 2;\n");
  await writeFile(join(vendor, cli), "export const cli = 2;\n");
  git("add", "--", main, cli);
  await writeFile(join(vendor, cli), "export const cli = 2;\nexport const unstaged = true;\n");
  const bridge = 'const PATCHSET_VERSION = "studio.1";\n';
  await writeFile(join(overlay, "bridge-server.ts"), bridge);
  await writeFile(join(vendor, "packages/coding-agent/src/studio/bridge-server.ts"), bridge);
  await writeFile(join(patches, "series.json"), JSON.stringify({ upstreamCommit, patchsetVersion: "studio.1", patches: [] }));
  git("-C", directory, "init", "--quiet");
  const regenerate = () => execFileSync(process.execPath, [join(directory, "scripts/regen-omp-patches.mjs")], { cwd: directory, stdio: "pipe" });
  const indexFile = git("rev-parse", "--path-format=absolute", "--git-path", "index");
  const index = await readFile(indexFile);
  regenerate();
  assert.deepEqual(await readFile(indexFile), index);
  const patchFile = join(patches, "0001-studio-cli-entry.patch");
  const patch = await readFile(patchFile, "utf8");
  assert.match(patch, /\+export const main = 2;/);
  assert.match(patch, /\+export const cli = 2;/);
  assert.match(patch, /\+export const unstaged = true;/);
  git("apply", "--reverse", "--check", patchFile);
  for (const [name, seed] of seedPatches) {
    assert.match(seed, /new file mode 100644/u);
    assert.equal(await readFile(join(patches, name), "utf8"), seed);
    git("apply", "--reverse", "--check", join(patches, name));
  }
  const series = await readFile(join(patches, "series.json"), "utf8");
  assert.deepEqual(JSON.parse(series).patches, ["0001-studio-cli-entry.patch", ...seedPatches.keys()]);
  git("config", "core.abbrev", "16");
  git("config", "diff.noprefix", "true");
  git("config", "diff.mnemonicPrefix", "true");
  regenerate();
  assert.deepEqual(await readFile(indexFile), index);
  assert.equal(await readFile(patchFile, "utf8"), patch);
  for (const [name, seed] of seedPatches) assert.equal(await readFile(join(patches, name), "utf8"), seed);
  assert.equal(await readFile(join(patches, "series.json"), "utf8"), series);
});
