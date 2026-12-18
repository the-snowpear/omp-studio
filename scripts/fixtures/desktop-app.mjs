import { createHash } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

export function writeDesktopApp(root) {
  function put(path, content) {
    const file = join(root, path);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, content);
  }
  put("package.json", JSON.stringify({ main: "./dist/src/main.js" }));
  put("dist/src/main.js", "// main");
  put("dist/preload.cjs", "// preload");
  put("dist/src/remote/pty-service.js", "// terminal");
  const worker = "// archive worker";
  const hash = createHash("sha256").update(worker).digest("hex");
  const name = `archive-worker-${hash}.mjs`;
  for (const dir of ["web-host", "remote-host"]) {
    const host = `// ${dir} ./${name}`;
    put(`dist/${dir}/host.mjs`, host);
    put(`dist/${dir}/${name}`, worker);
    put(`dist/${dir}/host.json`, JSON.stringify({
      version: 1, sha256: createHash("sha256").update(host).digest("hex"),
      files: [dir === "web-host" ? name : { name, sha256: hash }],
    }));
  }
  return name;
}
