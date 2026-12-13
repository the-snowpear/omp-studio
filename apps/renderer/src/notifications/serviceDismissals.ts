const LEGACY_KEY = "ompStudio.activity.dismissedServices.v1";
export const SERVICE_DISMISSAL_PREFIX = "ompStudio.activity.dismissedServices.v2:";
const MAX_CACHED_LOOKUPS = 512;

export type ServiceLocation = { targetId?: string | null | undefined; workspaceId?: string | undefined };

// The task key includes the daemon unit and launch generation. The Dock scope
// also contains the runtime epoch, which changes on reconnect.
function serviceFailureId(location: ServiceLocation, taskKey: string): string {
  return JSON.stringify([location.targetId ?? "local", location.workspaceId ?? "", taskKey]);
}

function readLegacyDismissals(): Set<string> {
  try {
    const entries: unknown = JSON.parse(globalThis.localStorage.getItem(LEGACY_KEY) ?? "[]");
    if (Array.isArray(entries)) return new Set(entries.filter((id): id is string => typeof id === "string"));
  } catch {
    // Storage can be disabled in a Web client.
  }
  return new Set();
}

export class ServiceDismissals {
  #legacy = readLegacyDismissals();
  readonly #memoryOnly = new Set<string>();
  // Look up only observed failures, once per change, without scanning the origin
  // or reading localStorage on every activity snapshot.
  readonly #cached = new Map<string, boolean>();

  has(location: ServiceLocation, taskKey: string): boolean {
    const id = serviceFailureId(location, taskKey);
    if (this.#memoryOnly.has(id) || this.#legacy.has(id)) return true;
    const cached = this.#cached.get(id);
    if (cached !== undefined) return cached;
    let dismissed = false;
    try {
      dismissed = globalThis.localStorage.getItem(SERVICE_DISMISSAL_PREFIX + id) === "1";
    } catch {
      // Avoid retrying a blocked storage read on every snapshot.
    }
    this.#cache(id, dismissed);
    return dismissed;
  }

  dismiss(location: ServiceLocation, taskKey: string): void {
    const id = serviceFailureId(location, taskKey);
    // Independent, idempotent writes. A different window or workspace cannot
    // overwrite or evict this run, even when both dismissals land together.
    try {
      globalThis.localStorage.setItem(SERVICE_DISMISSAL_PREFIX + id, "1");
      this.#cache(id, true);
    } catch {
      this.#memoryOnly.add(id);
    }
  }

  #cache(id: string, dismissed: boolean): void {
    // Only discard reproducible lookups, never acknowledgements.
    if (this.#cached.size >= MAX_CACHED_LOOKUPS) this.#cached.clear();
    this.#cached.set(id, dismissed);
  }

  refresh(key: string | null): boolean {
    if (key === null || key === LEGACY_KEY) {
      this.#legacy = readLegacyDismissals();
      this.#cached.clear();
    } else if (key.startsWith(SERVICE_DISMISSAL_PREFIX)) {
      this.#cached.delete(key.slice(SERVICE_DISMISSAL_PREFIX.length));
    } else {
      return false;
    }
    return true;
  }
}
