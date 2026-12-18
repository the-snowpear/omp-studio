import { extractFile } from "@electron/asar";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { readHostBundle } from "./host-bundle.mjs";

/** Read the packaged application, never the workspace build that produced it. */
export function auditDesktopEntries(resources, { allowLoose = false } = {}) {
  const archive = join(resources, "app.asar");
  const loose = allowLoose && !existsSync(archive);
  function read(path) {
    let bytes;
    try {
      bytes = loose ? readFileSync(join(resources, "app", path)) : extractFile(archive, join(path));
    } catch (cause) {
      throw new Error(`${path} is not in the packaged app. Run a full build before packaging.`, { cause });
    }
    if (!bytes.length) throw new Error(`Empty packaged file: ${path}`);
    return bytes;
  }

  const pkg = JSON.parse(read("package.json"));
  if (pkg.main !== "./dist/src/main.js") throw new Error("Packaged app package.json main entrypoint must be './dist/src/main.js'.");
  read(pkg.main.slice(2));
  read("dist/preload.cjs");
  for (const directory of ["web-host", "remote-host"]) {
    readHostBundle(name => read(`dist/${directory}/${name}`));
  }
  read("dist/src/remote/pty-service.js");
  return pkg;
}
