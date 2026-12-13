export const SERVICE_DISMISSALS_KEY = "ompStudio.activity.dismissedServices.v1";
const MAX_DISMISSALS = 512;

export type ServiceLocation = { targetId?: string | null | undefined; workspaceId?: string | undefined };

// The task key already includes the daemon unit and launch generation. The
// Dock scope also contains the runtime epoch, which changes on reconnect.
export function serviceFailureId(location: ServiceLocation, taskKey: string): string {
  return JSON.stringify([location.targetId ?? "local", location.workspaceId ?? "", taskKey]);
}

export function readServiceDismissals(): Set<string> {
  try {
    const entries: unknown = JSON.parse(globalThis.localStorage.getItem(SERVICE_DISMISSALS_KEY) ?? "[]");
    if (Array.isArray(entries)) {
      return new Set(entries.slice(-MAX_DISMISSALS).filter((key): key is string => typeof key === "string"));
    }
  } catch {
    // Storage can be disabled in a Web client.
  }
  return new Set();
}

export function rememberServiceDismissal(current: ReadonlySet<string>, id: string): Set<string> {
  // Merge other windows' writes even if their storage event is still queued.
  const merged = new Set([...current, ...readServiceDismissals(), id]);
  const entries = [...merged].slice(-MAX_DISMISSALS);
  try {
    globalThis.localStorage.setItem(SERVICE_DISMISSALS_KEY, JSON.stringify(entries));
  } catch {
    // Keep the dismissal for this renderer's lifetime even if persistence fails.
  }
  return new Set(entries);
}
