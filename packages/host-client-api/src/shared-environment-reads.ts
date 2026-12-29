import { createHash } from "node:crypto";
import { stat } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import type { ModelConfigReadModel } from "@omp-studio/client-contract";
import type { CapabilityManifest, OperatorCommandManifest } from "@omp-studio/studio-protocol";
import { getAgentDir, getProjectConfigDir } from "./omp-discovery/paths.js";
import { SharedProjectReads } from "./shared-reads.js";

export interface RuntimeReadScope {
  readonly cwd: string | undefined;
  readonly locale: "zh" | "en";
}

export type RuntimeReadFingerprint = (cwd: string | undefined) => Promise<string>;

const ENVIRONMENT_READONLY_CAPABILITIES = new Set(["operator.manifest"]);

async function fileStat(path: string): Promise<string> {
  try {
    const metadata = await stat(path);
    return `${metadata.ino}:${metadata.ctimeMs}:${metadata.mtimeMs}:${metadata.size}`;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return "missing";
    throw error;
  }
}

export async function fingerprintRuntimeModelFiles(cwd: string | undefined, home = homedir()): Promise<string> {
  const agentDir = getAgentDir(home);
  const paths = ["models.yml", "config.yml", "settings.json", "agent.db", "agent.db-wal"].map(file => join(agentDir, file));
  if (cwd) paths.push(...["config.yml", "settings.json"].map(file => join(getProjectConfigDir(cwd), file)));
  return JSON.stringify(await Promise.all(paths.map(fileStat)));
}

type CachedModels = { readonly fingerprint: string; readonly model: ModelConfigReadModel };
const scopeKey = ({ cwd, locale }: RuntimeReadScope) => JSON.stringify([cwd, locale]);

/** One Host authority's verified Runtime projections; never shared across compositions. */
export class SharedRuntimeReadCache {
  readonly #fingerprint: RuntimeReadFingerprint;
  readonly #models = new SharedProjectReads();
  readonly #manifests = new SharedProjectReads();
  readonly #pendingStores = new Map<string, Promise<void>>();
  #modelWriteEpoch = 0;
  #runtimeIdentity: string | undefined;

  constructor(options: { readonly fingerprint?: RuntimeReadFingerprint; readonly home?: string } = {}) {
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
      this.#manifests.invalidate();
    }
    this.#runtimeIdentity = identity;
  }

  invalidateModels(): void {
    this.#modelWriteEpoch++;
    this.#models.invalidate();
    this.#pendingStores.clear();
  }

  dispose(): void {
    this.invalidateModels();
    this.#runtimeIdentity = undefined;
    this.#manifests.invalidate();
  }

  async getModels(input: RuntimeReadScope): Promise<ModelConfigReadModel | undefined> {
    const epoch = this.#modelWriteEpoch;
    const key = scopeKey(input);
    const pending = this.#pendingStores.get(key);
    if (pending) await pending;
    if (epoch !== this.#modelWriteEpoch) return undefined;
    const cached = this.#models.get<CachedModels>(key);
    if (!cached) return undefined;
    const fingerprint = await this.#fingerprint(input.cwd);
    if (epoch !== this.#modelWriteEpoch || cached.fingerprint !== fingerprint || this.#models.get(key) !== cached) return undefined;
    return cached.model;
  }

  rememberModels(
    input: RuntimeReadScope,
    model: ModelConfigReadModel,
    expectedEpoch: number,
    expectedFingerprint: Promise<string | undefined>,
  ): void {
    if (expectedEpoch !== this.#modelWriteEpoch) return;
    const key = scopeKey(input);
    // Workspace drafts must not inherit a transcript's role-dependent model allowlist.
    if (model.modelRoleStorage === "session" || model.roles.some(role => role.scope === "session")) {
      this.#pendingStores.delete(key);
      this.#models.delete(key);
      return;
    }
    const task = expectedFingerprint
      .then(async fingerprint => {
        if (fingerprint === undefined || expectedEpoch !== this.#modelWriteEpoch) return;
        if (fingerprint !== await this.#fingerprint(input.cwd)) return;
        if (expectedEpoch === this.#modelWriteEpoch && this.#pendingStores.get(key) === task) {
          this.#models.set(key, { fingerprint, model } satisfies CachedModels);
        }
      })
      .catch(() => {})
      .finally(() => {
        if (this.#pendingStores.get(key) === task) this.#pendingStores.delete(key);
      });
    this.#pendingStores.set(key, task);
  }

  setCommandManifest(scope: RuntimeReadScope, manifest: OperatorCommandManifest): void {
    this.#manifests.set(`commands:${scopeKey(scope)}`, manifest);
  }

  getCommandManifest(scope: RuntimeReadScope): OperatorCommandManifest | undefined {
    return this.#manifests.get(`commands:${scopeKey(scope)}`);
  }

  setCapabilityManifest(scope: RuntimeReadScope, manifest: CapabilityManifest): void {
    const capabilities = manifest.capabilities.filter(capability => ENVIRONMENT_READONLY_CAPABILITIES.has(capability.id));
    const hash = createHash("sha256").update(JSON.stringify(capabilities)).digest("hex");
    this.#manifests.set(`capabilities:${scopeKey(scope)}`, { ...manifest, hash, capabilities });
  }

  getReadonlyCapabilities(scope: RuntimeReadScope): CapabilityManifest | undefined {
    return this.#manifests.get(`capabilities:${scopeKey(scope)}`);
  }
}
