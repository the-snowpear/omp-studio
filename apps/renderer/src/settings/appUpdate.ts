import { useMemo, useSyncExternalStore } from "react";
import type { ComponentUpdateState, UnifiedUpdateSnapshot, UpdateComponent } from "@omp-studio/runtime-installer";
import { useI18n, type I18nContextValue } from "../i18n";
import { cancelUpdate, checkForUpdates, downloadUpdateToReady, fetchUpdatePrefs, getUpdatesState, saveUpdatePrefs, subscribeUpdates } from "./updates";

export type AppUpdateComponents = Pick<UnifiedUpdateSnapshot, "app" | "runtime">;
type Translate = I18nContextValue["t"];
type UpdateMessage = string | { key: string } | null;
export function displayUpdateMessage(message: UpdateMessage, t: Translate): string | null {
  return typeof message === "object" && message !== null ? t(message.key) : message;
}

interface UpdateFields {
  readonly hydrated: boolean;
  readonly components: AppUpdateComponents | null;
  readonly checking: boolean;
  readonly downloading: boolean;
  readonly applying: boolean;
  readonly checkError: UpdateMessage;
  readonly downloadError: UpdateMessage;
  readonly applyError: UpdateMessage;
  readonly applyNotice: UpdateMessage;
  readonly cancelError: UpdateMessage;
  readonly readyToApply: boolean;
  readonly rollbackVersion?: string | undefined;
  readonly rollbackReady?: boolean;
  readonly rollbackPending?: boolean;
  readonly preparingRollback?: boolean;
  readonly requiresSystemAuthorization?: boolean;
  readonly receivedBytes?: number | undefined;
  readonly totalBytes?: number | undefined;
  readonly updateInfo: {
    readonly available: boolean;
    readonly component?: UpdateComponent;
    readonly currentVersion: string;
    readonly plan?: "none" | "hot" | "full";
    readonly reason?: string | undefined;
    readonly blockedReason?: string | undefined;
    readonly manualInstallUrl?: string | undefined;
    readonly requiresSystemAuthorization?: boolean | undefined;
    readonly version?: string | undefined;
    readonly name?: string | undefined;
    readonly releaseNotes?: string | undefined;
    readonly publishedAt?: string | undefined;
    readonly htmlUrl?: string | undefined;
    readonly downloadUrl?: string | undefined;
    readonly assetName?: string | undefined;
    readonly assetSize?: number | undefined;
  } | null;
}

export interface AppUpdateState extends UpdateFields {
  readonly unified: boolean;
  readonly allTargetsReady: boolean;
  readonly hasDualComponents: boolean;
  readonly hasAvailableUpdate: boolean;
  readonly activeComponent: UpdateComponent | null;
  readonly progressRatio: number | undefined;
  readonly primaryPhase: "idle" | "available" | "downloading" | "applying" | "ready" | "error";
  readonly targetKey: string | null;
}

const clearedMessages = { checkError: null, downloadError: null, applyError: null, applyNotice: null, cancelError: null };
const initial: UpdateFields = { hydrated: false, components: null, checking: false, downloading: false, applying: false, readyToApply: false, updateInfo: null, ...clearedMessages };
const transferring = (part: ComponentUpdateState) => part.phase === "downloading" || part.phase === "verifying";

export function componentRatio(part: ComponentUpdateState): number | undefined {
  if (part.phase === "ready" || part.phase === "applying") return 1;
  if (!transferring(part)) return 0;
  if (part.method === "reuse") return 1;
  return byteRatio(part.receivedBytes, part.totalBytes);
}

function byteRatio(received?: number, total?: number): number | undefined {
  return total && total > 0 && received !== undefined ? Math.max(0, Math.min(0.99, received / total)) : undefined;
}

function aggregateRatio(parts: ComponentUpdateState[]): number | undefined {
  if (parts.length < 2) return parts[0] ? componentRatio(parts[0]) : undefined;
  const knownSizes = parts.every(part => part.totalBytes && part.totalBytes > 0 && part.method !== "reuse");
  let done = 0, total = 0, unknown = false;
  for (const part of parts) {
    const weight = knownSizes ? part.totalBytes! : 1;
    const ratio = componentRatio(part);
    total += weight;
    if (ratio === undefined) unknown = true;
    else done += weight * ratio;
  }
  return unknown && done === 0 ? undefined : done / total;
}

export function componentPhaseLabel(part: ComponentUpdateState, t: Translate): string {
  const key = { idle: "phasePending", checking: "phasePending", downloading: "phaseDownloading", verifying: "phaseVerifying", ready: "phaseReady", applying: "restarting", cancelled: "phaseCancelled", failed: "phaseFailed" }[part.phase];
  const ratio = part.phase === "downloading" ? componentRatio(part) : undefined;
  return t(`appUpdate.${key}`) + (ratio === undefined ? "" : ` ${Math.round(ratio * 100)}%`);
}

export function componentMethodLabel(part: ComponentUpdateState, t: Translate): string | undefined {
  const key = part.method && { differential: "downloadDifferential", full: "downloadFull", reuse: "downloadReuse" }[part.method];
  return key ? t(`appUpdate.${key}`) : undefined;
}

function project(fields: UpdateFields, previous?: AppUpdateState): AppUpdateState {
  const components = fields.components ? [fields.components.app, fields.components.runtime] : [];
  const parts = components.filter(p => p.version);
  const actionable = parts.filter(p => !p.manualInstallUrl && !p.blockedReason);
  const rollback = fields.rollbackPending || fields.rollbackReady || fields.preparingRollback;
  const hasAvailableUpdate = !rollback && fields.updateInfo?.available === true;
  const targetKey = parts.map(p => `${p.component}:${p.version}`).join("|") || (fields.updateInfo?.version ? `app:${fields.updateInfo.version}` : null);
  const allTargetsReady = !rollback && !fields.downloading && !fields.applying && fields.readyToApply
    && (!fields.components || (actionable.length > 0 && actionable.every(p => p.phase === "ready") && !components.some(p => p.phase === "failed" || p.phase === "cancelled")));
  const failed = fields.downloadError || fields.applyError || fields.checkError || parts.some(p => p.phase === "failed");
  let progressRatio = fields.downloading ? (fields.components ? aggregateRatio(actionable) : byteRatio(fields.receivedBytes, fields.totalBytes)) : undefined;
  // A late size, a bundled Runtime or a fallback from differential to full can change weights mid-transfer.
  if (fields.downloading && previous?.downloading && previous.targetKey === targetKey && previous.progressRatio !== undefined) {
    progressRatio = Math.max(previous.progressRatio, progressRatio ?? 0);
  }
  const primaryPhase = !hasAvailableUpdate ? "idle"
    : fields.applying ? "applying"
    : fields.downloading ? "downloading"
    : failed ? "error"
    : allTargetsReady ? "ready" : "available";
  return {
    ...fields, unified: fields.components !== null, hasAvailableUpdate, hasDualComponents: parts.length === 2,
    targetKey, allTargetsReady, primaryPhase, progressRatio, activeComponent: parts.find(transferring)?.component ?? null,
  };
}

/** The v2 snapshot retains both components, including independent errors, methods and manual targets. */
export function deriveUnifiedState(snapshot: UnifiedUpdateSnapshot, previous?: AppUpdateState, applyingRequest = false): AppUpdateState {
  const parts = [snapshot.app, snapshot.runtime];
  const active = parts.find(transferring);
  const readyPart = parts.find(p => p.phase === "ready" || p.phase === "applying");
  const current = (snapshot.app.manualInstallUrl ? readyPart : undefined) ?? (snapshot.app.version ? snapshot.app : snapshot.runtime);
  const applying = applyingRequest || parts.some(p => p.phase === "applying");
  const ready = !active && !!readyPart;
  const sameTarget = previous?.components?.app.version === snapshot.app.version && previous?.components?.runtime.version === snapshot.runtime.version;
  const reported: Partial<Record<"checkError" | "downloadError" | "applyError", string>> = {};
  const errors = snapshot.error ? [{ message: snapshot.error, errorStage: snapshot.errorStage ?? "check" }] : parts.filter(p => p.phase === "failed");
  for (const { errorStage, message } of errors) {
    if (message) reported[errorStage === "check" ? "checkError" : errorStage === "apply" || errorStage === "recovery" ? "applyError" : "downloadError"] = message;
  }
  return project({ ...initial, hydrated: true, checking: snapshot.checking, downloading: !!active, applying, readyToApply: ready,
    ...(previous && sameTarget && ready && !applying ? { applyError: previous.applyError, applyNotice: previous.applyNotice, cancelError: previous.cancelError } : {}), ...reported,
    components: { app: snapshot.app, runtime: snapshot.runtime }, receivedBytes: active?.receivedBytes, totalBytes: active?.totalBytes,
    rollbackVersion: snapshot.rollbackAppVersion, rollbackPending: snapshot.rollbackAppPending === true,
    rollbackReady: snapshot.rollbackAppPending === true && snapshot.app.phase === "ready",
    preparingRollback: previous?.preparingRollback === true, requiresSystemAuthorization: snapshot.app.requiresSystemAuthorization === true,
    updateInfo: { component: current.component, available: !!current.version, currentVersion: current.currentVersion ?? "", version: current.version,
      name: `${current.component === "runtime" ? "OMP Runtime" : "OMP Studio"} ${current.version ?? ""}`.trim(), reason: "restart-update",
      blockedReason: current.blockedReason, htmlUrl: snapshot.releaseNotesUrl, manualInstallUrl: current.manualInstallUrl,
      requiresSystemAuthorization: snapshot.app.requiresSystemAuthorization === true && (snapshot.app.phase === "ready" || snapshot.app.phase === "applying") },
  }, previous);
}

export interface UpdateBadgeInfo {
  readonly state?: "available" | "downloading" | "ready" | "error";
  readonly version?: string | undefined;
  readonly progressPct?: number | undefined;
  readonly phase?: "verifying" | "applying" | undefined;
}

export function toUpdateBadge(state: AppUpdateState): UpdateBadgeInfo | null {
  if (state.primaryPhase === "idle") return null;
  return { state: state.primaryPhase === "applying" ? "downloading" : state.primaryPhase, version: state.updateInfo?.version,
    progressPct: state.progressRatio === undefined ? undefined : Math.round(state.progressRatio * 100),
    phase: state.applying ? "applying" : state.activeComponent && state.components?.[state.activeComponent].phase === "verifying" ? "verifying" : undefined };
}

export function updateBadgeLabel(badge: UpdateBadgeInfo, t: Translate): string {
  const version = badge.version ? ` v${badge.version}` : "";
  if (badge.phase === "applying") return t("appUpdate.restarting");
  if (badge.state === "downloading") return t(badge.phase === "verifying" ? "appUpdate.phaseVerifying" : "appUpdate.downloadingInBackground") + (badge.progressPct === undefined ? "…" : ` ${badge.progressPct}%`);
  if (badge.state === "error") return `${t("appUpdate.prepareFailedShort")} · ${t("appUpdate.prepareFailedHint")}`;
  if (badge.state === "ready") return `${t("appUpdate.readyToRestartShort")}${version}`;
  return `${t("appUpdate.foundNewVersion")}${version}`;
}

let currentState = project(initial);
let applyInFlight = false;
let snapshotRevision = 0;
const listeners = new Set<() => void>();
export const getAppUpdateState = () => currentState;
export function subscribeAppUpdate(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}
function publish(next: AppUpdateState): void {
  currentState = next;
  for (const listener of listeners) listener();
}
function updateState(patch: Partial<UpdateFields>): void { publish(project({ ...currentState, ...patch }, currentState)); }

const unsubscribeLegacy = subscribeUpdates(() => {
  if (currentState.unified) return;
  const { check, checking, job, prefs, error } = getUpdatesState();
  updateState({ hydrated: !!check, checking, checkError: check?.error ?? (job?.phase === "failed" ? null : error),
    updateInfo: check ? { available: !check.error && check.app.plan !== "none" && check.app.version !== prefs?.skippedAppVersion,
      currentVersion: check.app.currentVersion ?? currentState.updateInfo?.currentVersion ?? "", version: check.app.version,
      plan: check.app.plan, reason: check.app.reason, assetSize: check.app.sizeBytes, htmlUrl: check.app.releaseNotesUrl } : null,
    ...(job?.kind === "app" ? { receivedBytes: job.receivedBytes, totalBytes: job.totalBytes,
      ...(job.phase === "failed" ? { downloadError: job.message ?? { key: "appUpdate.downloadFailed" }, readyToApply: false } : {}) } : {}),
  });
});

export function receiveUnifiedUpdate(snapshot: UnifiedUpdateSnapshot): void {
  snapshotRevision++;
  publish(deriveUnifiedState(snapshot, currentState, applyInFlight));
}

/** A pushed snapshot that arrived during a read/acceptance takes precedence over its older reply. */
async function refreshSnapshot(): Promise<boolean> {
  const revision = snapshotRevision;
  const snap = await globalThis.ompStudioChrome?.getUpdateSnapshot?.().catch(() => null);
  if (snap && revision === snapshotRevision) receiveUnifiedUpdate(snap);
  return currentState.unified;
}
/** One real stream per root window, not per MDI document or preview fixture import. */
export function connectAppUpdateStream(): () => void {
  const chrome = globalThis.ompStudioChrome;
  let connected = true;
  const off = chrome?.subscribeUpdates?.(receiveUnifiedUpdate);
  const revision = snapshotRevision;
  void chrome?.getUpdateSnapshot?.().then(snap => {
    if (connected && snap && revision === snapshotRevision) receiveUnifiedUpdate(snap);
  }).catch(() => {});
  return () => {
    connected = false;
    off?.();
    if (currentState.unified) updateState({ hydrated: false });
  };
}
if (import.meta.hot) import.meta.hot.dispose(unsubscribeLegacy);

export async function checkForAppUpdates(options?: { readonly silent?: boolean | undefined }): Promise<AppUpdateState["updateInfo"]> {
  const silent = options?.silent ?? true;
  if (!globalThis.ompStudioChrome?.checkUpdates) return null;
  try {
    if (silent) {
      const prefs = await fetchUpdatePrefs();
      if (!prefs?.autoCheck) return null;
      if (await refreshSnapshot()) return currentState.updateInfo;
    }
    const result = await checkForUpdates({ silent });
    if (result?.error && !silent) throw new Error(result.error);
    return currentState.updateInfo;
  } catch (error) {
    updateState({ checking: false, checkError: error instanceof Error ? error.message : String(error) });
    if (!silent) throw error;
    return null;
  }
}

/** null means this installation has the legacy opaque-job updater, not v2. */
async function prepareUnified(target: "all" | "runtime"): Promise<boolean | null> {
  const chrome = globalThis.ompStudioChrome;
  if (!chrome?.prepareUpdates || (!currentState.unified && !await refreshSnapshot())) return null;
  updateState(clearedMessages);
  const revision = snapshotRevision;
  try {
    const accepted = await chrome.prepareUpdates(target);
    if (revision === snapshotRevision) receiveUnifiedUpdate(accepted);
    return true;
  } catch (error) {
    await refreshSnapshot();
    if (!currentState.checkError && !currentState.downloadError && !currentState.applyError) {
      updateState({ downloadError: error instanceof Error ? error.message : String(error) });
    }
    return false;
  }
}

export const prepareRuntimeUpdate = () => prepareUnified("runtime");
export async function downloadAndInstallAppUpdate(): Promise<boolean> {
  if (!globalThis.ompStudioChrome || !currentState.updateInfo?.available) {
    updateState({ downloadError: { key: "appUpdate.noAvailableUpdate" } });
    return false;
  }
  if (currentState.updateInfo.blockedReason) { updateState({ applyNotice: currentState.updateInfo.blockedReason }); return false; }
  const accepted = await prepareUnified("all");
  if (accepted !== null) return accepted;
  updateState({ downloading: true, ...clearedMessages, readyToApply: false });
  try {
    await downloadUpdateToReady("app");
    updateState({ readyToApply: true });
  } catch (error) {
    updateState({ downloadError: error instanceof Error ? error.message : String(error) });
  } finally { updateState({ downloading: false }); }
  return false; // Legacy preparation never authorizes an install.
}

export async function applyAppUpdate(displayed = currentState.components): Promise<boolean> {
  if (!currentState.readyToApply || currentState.applying) return false;
  applyInFlight = true;
  updateState({ applying: true, ...clearedMessages });
  try {
    const chrome = globalThis.ompStudioChrome;
    const result = displayed ? await chrome?.applyUpdate({
      ...(displayed.app.phase === "ready" && displayed.app.version && { app: displayed.app.version }),
      ...(displayed.runtime.phase === "ready" && displayed.runtime.version && { runtime: displayed.runtime.version }),
    }) : await chrome?.applyUpdate();
    if (result?.deferred) { updateState({ applyNotice: result.message ?? { key: "appUpdate.applyDeferred" } }); return false; }
    if (!result?.ok) { updateState({ applyError: result?.message ?? { key: "updates.stateUnavailable" } }); return false; }
    return true;
  } catch (error) {
    updateState({ applyError: error instanceof Error ? error.message : String(error) });
    return false;
  } finally {
    applyInFlight = false;
    const parts = currentState.components;
    updateState({ applying: parts?.app.phase === "applying" || parts?.runtime.phase === "applying" });
  }
}

export async function skipAppUpdate(): Promise<boolean> {
  const target = currentState.updateInfo;
  if (!target?.version || target.component === "runtime") return false;
  if (!await saveUpdatePrefs({ skippedAppVersion: target.version })) return false;
  // A background transfer or a newly announced version may have arrived during the write.
  if (currentState.updateInfo?.version === target.version && !currentState.downloading && !currentState.readyToApply) dismissAppUpdate();
  return true;
}

export async function prepareDesktopRollback(): Promise<boolean> {
  const chrome = globalThis.ompStudioChrome;
  if (!chrome?.rollbackUpdate || !chrome.getUpdateSnapshot) return false;
  updateState({ downloading: true, preparingRollback: true, ...clearedMessages });
  try {
    const result = await chrome.rollbackUpdate();
    if (!result.ok || result.deferred) { updateState({ downloadError: result.message ?? { key: "updates.rollbackAppPrepareFailed" } }); return false; }
    if (!await refreshSnapshot()) { updateState({ downloadError: { key: "updates.stateUnavailable" } }); return false; }
    return currentState.rollbackReady === true;
  } catch (error) {
    updateState({ downloadError: error instanceof Error ? error.message : String(error) });
    return false;
  } finally { updateState({ downloading: !!currentState.components && Object.values(currentState.components).some(transferring), preparingRollback: false }); }
}

export async function cancelAppUpdate(): Promise<void> {
  updateState({ cancelError: null });
  try {
    if (currentState.unified) await globalThis.ompStudioChrome?.cancelUpdate("unified");
    else {
      const job = getUpdatesState().job;
      if (job?.kind !== "app") return;
      await cancelUpdate(job.jobId);
      updateState({ readyToApply: false });
    }
  } catch (error) { updateState({ cancelError: error instanceof Error ? error.message : String(error) }); }
}

export function dismissAppUpdate(): void { updateState({ updateInfo: null, ...clearedMessages }); }
export function __resetAppUpdateForTests(fields?: Partial<AppUpdateState>): void {
  applyInFlight = false;
  snapshotRevision++;
  publish(project({ ...initial, ...fields }));
}

const actions = { check: (silent?: boolean) => checkForAppUpdates({ silent }), downloadAndInstall: downloadAndInstallAppUpdate,
  dismiss: dismissAppUpdate, skip: skipAppUpdate, cancel: cancelAppUpdate, prepareRollback: prepareDesktopRollback };
export function useAppUpdate() {
  const state = useSyncExternalStore(subscribeAppUpdate, getAppUpdateState, getAppUpdateState);
  const { t } = useI18n();
  return useMemo(() => ({
    ...actions,
    apply: () => applyAppUpdate(state.components),
    state: { ...state,
      checkError: displayUpdateMessage(state.checkError, t),
      downloadError: displayUpdateMessage(state.downloadError, t),
      applyError: displayUpdateMessage(state.applyError, t),
      cancelError: displayUpdateMessage(state.cancelError, t),
      applyNotice: displayUpdateMessage(state.applyNotice, t),
    },
  }), [state, t]);
}
