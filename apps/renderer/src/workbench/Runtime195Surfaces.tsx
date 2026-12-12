/**
 * Glue between the workbench and the v19.5.0 conversation surfaces, so the
 * 3.6k-line canvas only gains a few props. Real mode reads the live snapshot
 * and client entities; preview mode uses local fixtures and never calls the Host.
 */
import { useCallback, useMemo, useState } from "react";
import type { StudioClient } from "@omp-studio/client-contract";
import type { OperatorStateSnapshot, StudioJobSnapshot, TanSessionView } from "@omp-studio/studio-protocol";
import { hostErrorMessage, waitReceipt } from "../hostError";
import { useI18n } from "../i18n";
import { resolveRuntimeCapabilities, type RuntimeCapabilities } from "../client/runtimeCapabilities";
import type { CapabilityManifest } from "@omp-studio/studio-protocol";
import { useNow } from "../client/useNow";
import { ConversationBackgroundJobStrip, runningJobs } from "../conversation/ConversationBackgroundJobStrip";
import { RequestStallDetails } from "../conversation/RequestStallDetails";
import { TanCard, type TanActions } from "../tan/TanCard";
import { useTanActions } from "../tan/useTanActions";
import { PREVIEW_195_THREAD, previewBackgroundJobs, previewRequestStall, previewTans } from "../preview/runtime195Preview";

export function useRuntime195Value({ upstreamVersion, runtimeVersion, manifest, preview }: {
  upstreamVersion: string | undefined;
  runtimeVersion: string | undefined;
  manifest: CapabilityManifest | undefined;
  preview: boolean;
}): RuntimeCapabilities {
  return useMemo(() => resolveRuntimeCapabilities({ version: upstreamVersion ?? runtimeVersion, manifest, preview }), [upstreamVersion, runtimeVersion, manifest, preview]);
}

/** Preview-only /tan store: follow-ups and aborts change the local view, never the Host. */
export function usePreviewTans(active: boolean): { tans: Record<string, TanSessionView>; actions: Omit<TanActions, "popOut"> } {
  const zh = useI18n().resolvedLanguage === "zh";
  const [tans, setTans] = useState<Record<string, TanSessionView>>(() => previewTans(Date.now()));
  const patch = useCallback((tanId: string, update: (tan: TanSessionView) => TanSessionView) => setTans(current => current[tanId] ? { ...current, [tanId]: update(current[tanId]!) } : current), []);
  const actions = useMemo<Omit<TanActions, "popOut">>(() => ({
    async followUp(tan, text) {
      const id = `fu-${Date.now()}`, startedAt = new Date().toISOString();
      patch(tan.tanId, current => ({ ...current, followUps: [...current.followUps, { id, prompt: text, status: "running", startedAt }] }));
      setTimeout(() => patch(tan.tanId, current => ({
        ...current,
        followUps: current.followUps.map(entry => entry.id === id ? { ...entry, status: "completed", completedAt: new Date().toISOString(), reply: zh ? "锁文件中只剩测试工具链的间接引用，主应用未使用该依赖。" : "The lockfile only contains a transitive reference from the test tools. The app does not use this dependency." } : entry),
      })), 1400);
    },
    async abort(tan) { patch(tan.tanId, ({ activity: _activity, ...current }) => ({ ...current, status: "aborted", completedAt: new Date().toISOString() })); },
  }), [patch, zh]);
  return { tans: active ? tans : {}, actions };
}

/** Background job strip and request-stall card, rendered under the activity line. */
export function ConversationLiveStrips({ client, snapshot, sessionId, preview, marks, previewThreadId, available, canCancelJobs, canRetry, onFocusJobs, onInspectJob, onOpenRequestDebug, onStatus }: {
  client: StudioClient;
  snapshot: OperatorStateSnapshot | undefined;
  sessionId: string | undefined;
  preview: boolean;
  marks: boolean;
  previewThreadId: string | undefined;
  available: boolean;
  canCancelJobs: boolean;
  canRetry: boolean;
  onFocusJobs: (jobId?: string) => void;
  onInspectJob: (jobId: string) => void;
  onOpenRequestDebug: () => void;
  onStatus: (message: string) => void;
}) {
  const { t } = useI18n();
  const demo = preview && previewThreadId === PREVIEW_195_THREAD;
  const [demoStallDismissed, setDemoStallDismissed] = useState(false);
  const [demoCancelled, setDemoCancelled] = useState<ReadonlySet<string>>(new Set());
  const [demoStart] = useState(() => Date.now());
  const jobs: readonly StudioJobSnapshot[] | undefined = preview ? (demo ? previewBackgroundJobs(demoStart).filter(job => !demoCancelled.has(job.jobId)) : undefined) : snapshot?.jobs;
  const stall = preview ? (demo && !demoStallDismissed ? previewRequestStall(demoStart) : undefined) : snapshot?.requestStall;
  const now = useNow(runningJobs(jobs).length > 0 || stall !== undefined);
  if (!jobs?.length && !stall) return null;
  return (
    <>
      <ConversationBackgroundJobStrip jobs={jobs} now={now}
        canCancel={preview || (available && canCancelJobs)}
        cancelReason={available ? t("r195.common.unknown") : t("common.unavailable")}
        onFocus={onFocusJobs} onInspect={onInspectJob}
        onCancel={job => {
          if (preview) { setDemoCancelled(current => new Set([...current, job.jobId])); return; }
          void client.command("job.cancel", { jobId: job.jobId, expectedGeneration: job.generation })
            .then(handle => waitReceipt(client, handle.requestId))
            .then(() => onStatus(t("r195.jobs.cancelSent", { name: job.label })), cause => onStatus(hostErrorMessage(cause, t("r195.jobs.cancel"))));
        }} />
      {stall ? (
        <RequestStallDetails stall={stall} now={now} demo={demo} marks={marks}
          canRetry={preview || (available && canRetry && sessionId !== undefined)}
          retryReason={t("r195.stall.retryUnavailable")}
          onOpenDebug={onOpenRequestDebug}
          onAbortAndRetry={async () => {
            if (preview) { setDemoStallDismissed(true); return; }
            const handle = await client.command("diagnostics.request.abortAndRetry", { sessionId: sessionId!, ...(stall.agentId ? { agentId: stall.agentId } : {}) });
            await waitReceipt(client, handle.requestId, 30_000);
          }} />
      ) : null}
    </>
  );
}

/** /tan cards for the conversation; each can pop out to a `tan-view:` Dock window. */
export function ConversationTans({ tans, actions, demo, marks, disabledReason }: {
  tans: Readonly<Record<string, TanSessionView>>;
  actions: TanActions;
  demo: boolean;
  marks: boolean;
  disabledReason?: string | undefined;
}) {
  const list = Object.values(tans).sort((a, b) => Date.parse(a.startedAt) - Date.parse(b.startedAt));
  const now = useNow(list.some(tan => tan.status === "running" || tan.followUps.some(entry => entry.status === "running")));
  if (list.length === 0) return null;
  return <div className="tan-stack">{list.map(tan => <TanCard key={tan.tanId} tan={tan} now={now} actions={actions} demo={demo} marks={marks} disabledReason={disabledReason} />)}</div>;
}

export { useTanActions };
