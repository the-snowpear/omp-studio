import { createHash } from "node:crypto";
import { readFile, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import type { CapabilityManifest, ModelAvailablePage, OperatorCommandManifest } from "@omp-studio/studio-protocol";
import { getAgentDir, getProjectConfigDir } from "./omp-discovery/paths.js";

export interface SharedModelSnapshotKey {
  readonly cwd: string | undefined;
  readonly locale: "zh" | "en";
  readonly runtimeVersion: string;
  readonly upstreamCommit: string;
}

export type RuntimeReadFingerprint = (cwd: string | undefined) => Promise<string>;

const ENVIRONMENT_READONLY_CAPABILITIES = new Set(["operator.manifest"]);

async function fileHash(path: string): Promise<string> {
  try {
    return createHash("sha256").update(await readFile(path)).digest("hex");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return "missing";
    throw error;
  }
}

async function fileStat(path: string): Promise<string> {
  try {
    const metadata = await stat(path);
    return `${metadata.mtimeMs}:${metadata.size}`;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return "missing";
    throw error;
  }
}

export async function fingerprintRuntimeModelFiles(cwd: string | undefined, home = homedir()): Promise<string> {
  const agentDir = getAgentDir(home);
  const projectConfigDir = cwd ? getProjectConfigDir(cwd) : undefined;
  const [models, globalConfig, projectConfig, authDb, authWal] = await Promise.all([
    fileHash(join(agentDir, "models.yml")),
    fileHash(join(agentDir, "config.yml")),
    projectConfigDir ? fileHash(join(projectConfigDir, "config.yml")) : Promise.resolve("no-project"),
    fileStat(join(agentDir, "agent.db")),
    fileStat(join(agentDir, "agent.db-wal")),
  ]);
  return JSON.stringify([models, globalConfig, projectConfig, authDb, authWal]);
}

/** One Host authority's verified Runtime projections; never shared across compositions. */
export class SharedRuntimeReadCache {
  readonly authorityId: string;
  readonly #fingerprint: RuntimeReadFingerprint;
  readonly #models = new Map<string, { readonly fingerprint: string; readonly page: ModelAvailablePage }>();
  readonly #latestModelKey = new Map<string, string>();
  readonly #pendingStores = new Map<string, Promise<void>>();
  #modelWriteEpoch = 0;
  #runtimeIdentity: string | undefined;
  #commandManifest: OperatorCommandManifest | undefined;
  #readonlyCapabilities: CapabilityManifest | undefined;

  constructor(options: { readonly authorityId: string; readonly fingerprint?: RuntimeReadFingerprint; readonly home?: string }) {
    this.authorityId = options.authorityId;
    this.#fingerprint = options.fingerprint ?? (cwd => fingerprintRuntimeModelFiles(cwd, options.home));
  }

  get modelWriteEpoch(): number {
    return this.#modelWriteEpoch;
  }

  fingerprint(cwd: string | undefined): Promise<string> {
    return this.#fingerprint(cwd);
  }

  /** Switching Runtime versions invalidates previously verified model availability. */
  setRuntimeIdentity(runtimeVersion = "", upstreamCommit = ""): void {
    const identity = JSON.stringify([runtimeVersion, upstreamCommit]);
    if (this.#runtimeIdentity !== undefined && this.#runtimeIdentity !== identity) {
      this.invalidateModels();
    }
    this.#runtimeIdentity = identity;
  }

  invalidateModels(): void {
    this.#modelWriteEpoch++;
    this.#models.clear();
    this.#latestModelKey.clear();
    this.#pendingStores.clear();
  }

  dispose(): void {
    this.invalidateModels();
    this.#runtimeIdentity = undefined;
    this.#commandManifest = undefined;
    this.#readonlyCapabilities = undefined;
  }

  async getModelSnapshot(input: Pick<SharedModelSnapshotKey, "cwd" | "locale">): Promise<ModelAvailablePage | undefined> {
    const scopeKey = JSON.stringify([this.authorityId, input.cwd ?? "", input.locale]);
    const pending = this.#pendingStores.get(scopeKey);
    if (pending) await pending;
    const environmentKey = JSON.stringify([this.authorityId, input.cwd ?? "", input.locale, this.#modelWriteEpoch]);
    const key = this.#latestModelKey.get(environmentKey);
    const cached = key === undefined ? undefined : this.#models.get(key);
    if (!cached) return undefined;
    const fingerprint = await this.#fingerprint(input.cwd);
    if (cached.fingerprint !== fingerprint) {
      this.#models.delete(key!);
      this.#latestModelKey.delete(environmentKey);
      return undefined;
    }
    return cached.page;
  }

  scheduleModelSnapshot(
    input: SharedModelSnapshotKey,
    page: ModelAvailablePage,
    expectedEpoch: number,
    expectedFingerprint: Promise<string | undefined>,
  ): void {
    const scopeKey = JSON.stringify([this.authorityId, input.cwd ?? "", input.locale]);
    const task = expectedFingerprint
      .then(fingerprint => fingerprint === undefined ? undefined : this.storeModelSnapshot(input, page, expectedEpoch, fingerprint))
      .catch(() => {})
      .finally(() => {
        if (this.#pendingStores.get(scopeKey) === task) this.#pendingStores.delete(scopeKey);
      });
    this.#pendingStores.set(scopeKey, task);
  }

  async storeModelSnapshot(
    input: SharedModelSnapshotKey,
    page: ModelAvailablePage,
    expectedEpoch: number,
    expectedFingerprint: string,
  ): Promise<void> {
    const fingerprint = await this.#fingerprint(input.cwd);
    if (this.#modelWriteEpoch !== expectedEpoch || fingerprint !== expectedFingerprint) return;
    const environmentKey = JSON.stringify([this.authorityId, input.cwd ?? "", input.locale, expectedEpoch]);
    const key = JSON.stringify([this.authorityId, input.runtimeVersion, input.upstreamCommit, input.cwd ?? "", input.locale, expectedEpoch]);
    this.#models.set(key, { fingerprint, page });
    this.#latestModelKey.set(environmentKey, key);
  }

  setCommandManifest(manifest: OperatorCommandManifest): void {
    this.#commandManifest = manifest;
  }

  getCommandManifest(): OperatorCommandManifest | undefined {
    return this.#commandManifest;
  }

  setCapabilityManifest(manifest: CapabilityManifest): void {
    const capabilities = manifest.capabilities.filter(capability => ENVIRONMENT_READONLY_CAPABILITIES.has(capability.id));
    if (capabilities.length === 0) {
      this.#readonlyCapabilities = undefined;
      return;
    }
    const hash = createHash("sha256").update(JSON.stringify(capabilities)).digest("hex");
    this.#readonlyCapabilities = { ...manifest, hash, capabilities };
  }

  getReadonlyCapabilities(): CapabilityManifest | undefined {
    return this.#readonlyCapabilities;
  }
}
