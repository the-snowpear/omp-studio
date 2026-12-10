/** Opt-in retained-heap regression on the desktop's own V8. Run with Node. */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

if (!process.versions.electron) {
  execFileSync(createRequire(import.meta.url)("electron"), ["--expose-gc", fileURLToPath(import.meta.url)], {
    env: { ...process.env, ELECTRON_RUN_AS_NODE: "1" }, stdio: "inherit", windowsHide: true,
  });
} else {
  const { scanStreamingMarkdown } = await import("../apps/renderer/src/conversation/markdownBlocks.ts");
  const heap = () => { global.gc(); global.gc(); return process.memoryUsage().heapUsed; };
  const before = heap();
  let source = "", scan;
  for (let i = 0; i < 2304; i++) {
    source += String(i).padStart(5, "0") + " example paragraph for markdown allocation sample.\n\n";
    scan = scanStreamingMarkdown(source, scan);
  }
  const retained = heap() - before;
  // Read scan after the GC sample so its frozen chunks are still reachable.
  assert.equal(scan.frozen.length, 2302);
  console.log(`Electron ${process.versions.electron}: ${source.length} code units, ${(retained / 1048576).toFixed(2)} MiB retained`);
  assert.ok(retained < 2 * 1048576, "frozen paragraphs retained previous versions of the source");
}
