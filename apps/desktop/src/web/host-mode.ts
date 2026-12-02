import { readFile } from "node:fs/promises";
import { join } from "node:path";
import type { RememberedWebSession } from "@omp-studio/transport-web";

async function readWebState(path: string): Promise<unknown> {
  try {
    return JSON.parse(await readFile(path, "utf8"));
  } catch (error) {
    if (error instanceof SyntaxError || (error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
}

export async function readListenerConfig(path: string): Promise<{ ip?: string; port?: number }> {
  const config = await readWebState(path) as { ip?: string; port?: number } | undefined;
  return typeof config?.ip === "string" && config.ip.trim() ? config : {};
}

export async function readPairedDevices(path: string): Promise<RememberedWebSession[]> {
  const devices = await readWebState(path);
  return Array.isArray(devices) ? devices : [];
}

export async function resolveDesktopHostMode({ stateDirectory, env }: {
  stateDirectory: string;
  env: NodeJS.ProcessEnv;
}): Promise<"in-process" | "standalone"> {
  const override = env.OMP_STUDIO_HOST_MODE;
  if (override === "in-process" || override === "standalone") return override;
  const web = join(stateDirectory, "web");
  const [listener, local, lan] = await Promise.all([
    readListenerConfig(join(web, "listener.json")),
    readPairedDevices(join(web, "local-devices.json")),
    readPairedDevices(join(web, "lan-devices.json")),
  ]);
  return listener.ip || local.length || lan.length ? "standalone" : "in-process";
}
