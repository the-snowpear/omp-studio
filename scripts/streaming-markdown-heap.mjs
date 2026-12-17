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
  // Bundle the production scanner with the same native primitives as Vite.
  const { build } = await import("esbuild");
  const root = fileURLToPath(new URL("../", import.meta.url));
  const math = "./omp-patch/vendor/oh-my-pi/packages/utils/src/math-delimiters.ts";
  const { outputFiles } = await build({
    absWorkingDir: root, entryPoints: ["apps/renderer/src/content/blockScanner.ts"],
    bundle: true, platform: "node", format: "esm", write: false,
    alias: {
      "@omp-vendor/markdown-stream": "./omp-patch/vendor/oh-my-pi/packages/tui/src/text/markdown/stream.ts",
      "@omp-vendor/math-delimiters": math, "@oh-my-pi/pi-utils/math-delimiters": math,
    },
  });
  const { scanBlocks } = await import("data:text/javascript;base64," + Buffer.from(outputFiles[0].contents).toString("base64"));
  scanBlocks("warm up\n\nnext");
  const heap = () => { global.gc(); global.gc(); return process.memoryUsage().heapUsed; };
  const before = heap();
  let source = "", scan;
  for (let i = 0; i < 2304; i++) {
    source += String(i).padStart(5, "0") + " example paragraph for markdown allocation sample.\n\n";
    scan = scanBlocks(source, scan);
  }
  const retained = heap() - before;
  // Read scan after the GC sample so its frozen chunks are still reachable.
  assert.equal(scan.blocks.length, 2304);
  assert.equal(scan.blocks.at(-1).source, source.trimEnd().split("\n\n").at(-1));
  console.log(`Electron ${process.versions.electron}: ${source.length} code units, ${(retained / 1048576).toFixed(2)} MiB retained`);
  assert.ok(retained < 2 * 1048576, "frozen paragraphs retained previous versions of the source");
}
