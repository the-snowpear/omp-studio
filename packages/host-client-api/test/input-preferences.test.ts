import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readInputPreferences } from "../src/input-preferences.js";

test("cold preferences merge project overrides and ignore invalid values or damaged YAML", async () => {
  const directory = await mkdtemp(join(tmpdir(), "input-preferences-"));
  const previous = process.env.PI_CODING_AGENT_DIR;
  try {
    process.env.PI_CODING_AGENT_DIR = directory;
    const project = join(directory, "project");
    await mkdir(join(project, ".omp"), { recursive: true });
    assert.equal((await readInputPreferences(project))["paste.autoFileThreshold"], 2000);
    await writeFile(join(directory, "config.yml"), "input:\n  confirmClear: confirm\n  confirmExit: double\ntools.approvalKeys: strict\npaste.autoFileThreshold: 5000\n");
    await writeFile(join(project, ".omp/config.yml"), "input:\n  confirmClear: off\n  confirmExit: broken\n  confirmInterrupt: true\n  continueShortcuts: []\npaste.largeMenuThreshold: -1\npaste:\n  autoFileThreshold: 0\n");
    assert.deepEqual(await readInputPreferences(project), {
      "input.confirmClear": "off", "input.confirmExit": "double", "input.confirmInterrupt": true, "input.continueShortcuts": [],
      "tools.approvalKeys": "strict", "paste.largeMenuThreshold": 100, "paste.autoFileThreshold": 0,
    });
    await writeFile(join(project, ".omp/config.yml"), "input: [broken");
    assert.equal((await readInputPreferences(project))["paste.autoFileThreshold"], 5000);
    assert.equal((await readInputPreferences(project))["input.confirmClear"], "confirm");
    assert.deepEqual((await readInputPreferences(project))["input.continueShortcuts"], [".", "c"]);
  } finally {
    if (previous === undefined) delete process.env.PI_CODING_AGENT_DIR;
    else process.env.PI_CODING_AGENT_DIR = previous;
    await rm(directory, { recursive: true, force: true });
  }
});
