import { fileURLToPath } from "node:url";
import type { Plugin } from "vite";

/** Vite bundles the native implementations. tsconfig.app maps the same imports to declarations. */
export function vendorPrimitivesPlugin(): Plugin {
  return {
    name: "omp-vendor-browser-primitives",
    enforce: "pre",
    resolveId(source, importer) {
      // Only the secret scanner has a browser equivalent of its native dependency.
      if (source === "@oh-my-pi/pi-natives" && importer?.replaceAll("\\", "/").endsWith("/coding-agent/src/secrets/detect.ts")) {
        return fileURLToPath(new URL("./vendor-secret-tokens.ts", import.meta.url));
      }
    },
    config: () => ({
      resolve: {
        alias: [
          { find: "@omp-vendor/wrapped-music", replacement: fileURLToPath(new URL("../../omp-patch/vendor/oh-my-pi/packages/coding-agent/src/wrapped/music", import.meta.url)) },
          { find: /^@(?:omp-vendor|oh-my-pi\/pi-utils)\/math-delimiters$/, replacement: fileURLToPath(new URL("../../omp-patch/vendor/oh-my-pi/packages/utils/src/math-delimiters.ts", import.meta.url)) },
          { find: "@omp-vendor/markdown-directives", replacement: fileURLToPath(new URL("./vendor-directives.ts", import.meta.url)) },
          { find: "@oh-my-pi/pi-utils/marked", replacement: fileURLToPath(new URL("../../omp-patch/vendor/oh-my-pi/packages/utils/src/marked.ts", import.meta.url)) },
          { find: "@omp-vendor/markdown-stream", replacement: fileURLToPath(new URL("../../omp-patch/vendor/oh-my-pi/packages/tui/src/text/markdown/stream.ts", import.meta.url)) },
          { find: "@omp-vendor/auto-graph", replacement: fileURLToPath(new URL("./vendor-auto-graph.ts", import.meta.url)) },
          { find: "@omp-vendor/secrets-detect", replacement: fileURLToPath(new URL("./vendor-secret-detection.ts", import.meta.url)) },
          { find: "@oh-my-pi/pi-ai/utils/credential-pattern", replacement: fileURLToPath(new URL("../../omp-patch/vendor/oh-my-pi/packages/ai/src/utils/credential-pattern.ts", import.meta.url)) },
          { find: "@omp-vendor/svg-source", replacement: fileURLToPath(new URL("../../omp-patch/vendor/oh-my-pi/packages/coding-agent/src/ui/transcript/figures/svg-source.ts", import.meta.url)) },
        ],
      },
    }),
  };
}
