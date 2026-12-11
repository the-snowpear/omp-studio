import { execFile } from "node:child_process";
import { join } from "node:path";
import { promisify } from "node:util";
import type { SystemPlaces } from "@omp-studio/client-contract";

const execute = promisify(execFile);
const systemTool = (name: string) => join(process.env.SystemRoot ?? "C:\\Windows", "System32", name);
type Volumes = SystemPlaces["volumes"];
let pending: Promise<Volumes> | undefined;

/** Mount Manager lists local volume roots without trying to connect a mapped network drive. */
export async function windowsLocalRoots(): Promise<Set<string>> {
  const { stdout } = await execute(systemTool("mountvol.exe"), [], { windowsHide: true, timeout: 3000 });
  return new Set(stdout.split(/\r?\n/u).map(line => line.trim().toUpperCase()).filter(line => /^[A-Z]:\\$/u.test(line)));
}

// Run capacity reads outside the desktop process: statfs on an offline share can block a libuv worker.
// Each completed drive is reported before the deadline, independently of other mounts.
const readCapacity = `
const { statfs } = require("node:fs/promises");
const timer = setTimeout(() => process.exit(0), 450);
Promise.all(process.argv.slice(1).map(async path => {
  try {
    const { blocks, bsize, bavail } = await statfs(path);
    process.stdout.write(JSON.stringify([path, blocks * bsize, bavail * bsize]) + "\\n");
  } catch {}
})).finally(() => clearTimeout(timer));
`;

async function probeWindowsVolumes(): Promise<Volumes> {
  const letters = await execute(systemTool("fsutil.exe"), ["fsinfo", "drives"], { windowsHide: true, timeout: 3000 })
    .then(({ stdout }) => stdout.match(/[A-Za-z]:\\/gu) ?? [], async () => [...await windowsLocalRoots()]);
  const volumes = new Map<string, Volumes[number]>(letters.map(path => [path, { path, label: path.slice(0, 2), ready: false }]));
  if (volumes.size === 0) return [];
  const output = await execute(process.execPath, ["-e", readCapacity, ...volumes.keys()], {
    env: { ...process.env, ELECTRON_RUN_AS_NODE: "1", UV_THREADPOOL_SIZE: String(volumes.size) },
    windowsHide: true, timeout: 3000,
  }).then(({ stdout }) => stdout, () => "");
  for (const line of output.trim().split("\n").filter(Boolean)) {
    const [path, totalBytes, freeBytes] = JSON.parse(line) as [string, number, number];
    const volume = volumes.get(path);
    if (volume) volumes.set(path, { ...volume, totalBytes, freeBytes, ready: true });
  }
  return [...volumes.values()];
}

export function windowsVolumes(): Promise<Volumes> {
  return pending ??= probeWindowsVolumes().finally(() => { pending = undefined; });
}
