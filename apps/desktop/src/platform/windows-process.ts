import { existsSync } from "node:fs";
import { createRequire } from "node:module";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { WindowsJobObjectContainment, type WindowsJobObjectApi } from "@omp-studio/studio-host";

interface WindowsProcesses extends WindowsJobObjectApi<object> {
  watch(pid: number): object;
  alive(process: object): boolean;
  close(handle: object): void;
  active(job: object): number;
  privateWorkingSet(pid: number): number | undefined;
}

function binary() {
  if (process.platform !== "win32") return;
  const here = dirname(fileURLToPath(import.meta.url));
  // tsc output, a bundled web/remote Host, or the signed remote archive root.
  const base = basename(here) === "platform" ? join(here, "../..")
    : ["web-host", "remote-host", "web"].includes(basename(here)) ? dirname(here) : here;
  const file = join(base, "native", "win32-process.node").replace(/app\.asar([\\/])/u, "app.asar.unpacked$1");
  return existsSync(file) ? file : undefined;
}

export const windowsProcessBinary = binary();
export const windowsProcesses = windowsProcessBinary
  ? createRequire(import.meta.url)(windowsProcessBinary) as WindowsProcesses
  : undefined;

/** Legacy JS-only payloads and headless installs may predate the native helper. */
export const windowsJobs = windowsProcesses ? new WindowsJobObjectContainment(windowsProcesses) : undefined;
