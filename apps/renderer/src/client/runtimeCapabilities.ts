import type { CapabilityManifest } from "@omp-studio/studio-protocol";

/**
 * Runtime feature gates for the OMP v19.5.0 surfaces.
 *
 * The Host negotiates optional operations during the handshake and answers a
 * missing one with `CAPABILITY_UNAVAILABLE`. The renderer only needs to know
 * which entries to show: an older Runtime hides passive entries, and a tab the
 * user opens on purpose shows one line asking for the upgrade. Never a blank
 * page, a raw error popup or a button that does nothing.
 */
export const RUNTIME_195_MIN_VERSION = "19.5.0";

/** Capability ids the Host negotiates for v19.5.0 (see the contract ledger, Phase 1). */
export type Runtime195Feature =
  | "tan.live"
  | "extensions.layers.get"
  | "extensions.layers.set"
  | "session.move"
  | "secrets.session.list"
  | "secrets.session.remove"
  | "session.handoff.local"
  | "loop.draftHold"
  | "session.tree.graph"
  | "session.rewind.fineGrained"
  | "session.import.agy"
  | "diagnostics.request.read"
  | "diagnostics.perf.read"
  | "session.capabilities"
  | "request.stall";

export const RUNTIME_195_FEATURES: readonly Runtime195Feature[] = [
  "tan.live", "extensions.layers.get", "extensions.layers.set", "session.move", "secrets.session.list", "secrets.session.remove",
  "session.handoff.local", "loop.draftHold", "session.tree.graph", "session.rewind.fineGrained", "session.import.agy",
  "diagnostics.request.read", "diagnostics.perf.read", "session.capabilities", "request.stall",
];

export type RuntimeCapabilities = {
  /** Version as the Runtime reported it, e.g. `19.5.0-studio.5`; undefined while disconnected. */
  readonly version: string | undefined;
  /** True when the Runtime is v19.5.0 or newer, or preview mode stands in for it. */
  readonly runtime195: boolean;
  readonly has: (feature: Runtime195Feature) => boolean;
};

/** Numeric `major.minor.patch` triple; prerelease and build tags (`-studio.5`) belong to the same release. */
export function parseRuntimeVersion(version: string | undefined): readonly [number, number, number] | undefined {
  const match = /^v?(\d+)\.(\d+)\.(\d+)/.exec(version?.trim() ?? "");
  return match ? [Number(match[1]), Number(match[2]), Number(match[3])] : undefined;
}

export function compareRuntimeVersions(a: readonly [number, number, number], b: readonly [number, number, number]): number {
  return a[0] - b[0] || a[1] - b[1] || a[2] - b[2];
}

export function isRuntimeAtLeast(version: string | undefined, minimum = RUNTIME_195_MIN_VERSION): boolean {
  const current = parseRuntimeVersion(version), floor = parseRuntimeVersion(minimum);
  return !!current && !!floor && compareRuntimeVersions(current, floor) >= 0;
}

/**
 * A manifest entry wins over the version: a Runtime may report the release but
 * lack an optional operation. Only snapshot-only fields use the version fallback.
 */
export function resolveRuntimeCapabilities({ version, manifest, preview = false }: {
  version: string | undefined;
  manifest?: CapabilityManifest | undefined;
  preview?: boolean;
}): RuntimeCapabilities {
  const runtime195 = preview || isRuntimeAtLeast(version);
  const grades = new Map((manifest?.capabilities ?? []).map(entry => [entry.id, entry.grade]));
  return {
    version,
    runtime195,
    has: feature => {
      if (preview) return true;
      const grade = grades.get(feature);
      if (grade !== undefined) return grade !== "unavailable";
      return runtime195 && (!manifest || feature === "session.capabilities" || feature === "request.stall");
    },
  };
}

/** The Host's typed answer for an optional operation an older Runtime does not serve. */
export function isCapabilityUnavailable(error: unknown): boolean {
  if (error === null || typeof error !== "object") return false;
  const record = error as { code?: unknown; error?: { code?: unknown } };
  return record.code === "CAPABILITY_UNAVAILABLE" || record.error?.code === "CAPABILITY_UNAVAILABLE";
}
