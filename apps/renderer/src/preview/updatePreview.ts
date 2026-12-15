import { useSyncExternalStore } from "react";
import type { ComponentUpdateState } from "@omp-studio/runtime-installer";
import { deriveUnifiedState, type AppUpdateState } from "../settings/appUpdate";
import { isAppUpdateDialogOpen } from "../settings/updateDialogState";
import { getPreviewAppUpdate } from "./fixtures";

interface PreviewInboxRecord { id: string; targetKey: string; occurredAt: string; read: boolean }
interface PreviewUpdate {
  state: AppUpdateState;
  demoAppliedNotice: boolean;
  inboxItems: readonly PreviewInboxRecord[];
  toast: PreviewInboxRecord | null;
}

// Only version and size belong here. Markdown and UI labels are formatted in the current locale.
const { currentVersion, version, assetSize, requiresSystemAuthorization } = getPreviewAppUpdate(false);
const app: ComponentUpdateState = { component: "app", currentVersion, version, totalBytes: assetSize, requiresSystemAuthorization, phase: "idle" };
const runtime: ComponentUpdateState = { component: "runtime", currentVersion: "18.12.5-studio.1", version: "18.12.6-studio.1", phase: "idle" };
function frame(desktop: Partial<ComponentUpdateState> = {}, engine: Partial<ComponentUpdateState> = {}) {
  return deriveUnifiedState({ schema: 2, checking: false, app: { ...app, ...desktop }, runtime: { ...runtime, ...engine } });
}
const initial = (): PreviewUpdate => ({ state: frame(), demoAppliedNotice: false, inboxItems: [], toast: null });
let snapshot = initial();
let sequence = 0;
const listeners = new Set<() => void>();
const timers: ReturnType<typeof setTimeout>[] = [];
const subscribe = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; };
export const getPreviewUpdate = () => snapshot;
export const usePreviewUpdate = () => useSyncExternalStore(subscribe, getPreviewUpdate, getPreviewUpdate);
function publish(patch: Partial<PreviewUpdate>) {
  snapshot = { ...snapshot, ...patch };
  for (const listener of listeners) listener();
}
function clearTimers() { timers.forEach(clearTimeout); timers.length = 0; }

export function startPreviewUpdateDownload(): void {
  if (snapshot.state.primaryPhase !== "available") return;
  const desktop = (ratio: number): Partial<ComponentUpdateState> => ({ method: "differential", receivedBytes: Math.round(assetSize * ratio), phase: ratio < 1 ? "downloading" : "ready" });
  const bundled = { method: "reuse", receivedBytes: 0, totalBytes: 0 } as const;
  publish({ state: frame(desktop(0.2)), demoAppliedNotice: false, toast: null });
  timers.push(setTimeout(() => publish({ state: frame(desktop(0.6)) }), 600));
  timers.push(setTimeout(() => publish({ state: frame(desktop(1), { ...bundled, phase: "downloading" }) }), 1200));
  timers.push(setTimeout(() => {
    clearTimers();
    const state = frame(desktop(1), { ...bundled, phase: "ready" });
    if (isAppUpdateDialogOpen()) { publish({ state }); return; }
    const record = { id: `preview-update:${++sequence}`, targetKey: state.targetKey!, occurredAt: new Date().toISOString(), read: false };
    publish({ state, toast: record, inboxItems: [record, ...snapshot.inboxItems].slice(0, 50) });
  }, 1600));
}

export function cancelPreviewUpdateDownload(): void {
  if (!snapshot.state.downloading) return;
  clearTimers();
  publish({ state: frame() });
}
export function applyPreviewUpdate(): void {
  if (!snapshot.state.allTargetsReady) return;
  publish({ state: frame({ phase: "applying", method: "differential" }, { phase: "applying", method: "reuse" }), toast: null });
  timers.push(setTimeout(() => { clearTimers(); publish({ state: frame(), demoAppliedNotice: true }); }, 600));
}
export function markPreviewUpdateInboxRead(id?: string): void {
  publish({ inboxItems: snapshot.inboxItems.map(item => !item.read && (!id || item.id === id) ? { ...item, read: true } : item) });
}
export const clearPreviewUpdateInbox = () => publish({ inboxItems: [] });
export const dismissPreviewUpdateToast = () => publish({ toast: null });
export function resetPreviewUpdate(): void { clearTimers(); publish(initial()); }
if (import.meta.hot) import.meta.hot.dispose(resetPreviewUpdate);
