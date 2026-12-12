import { useEffect, useRef, useState } from "react";
import type { StudioJobSnapshot } from "@omp-studio/studio-protocol";
import { Icon } from "../icons";
import { useI18n } from "../i18n";
import { MenuItem } from "../menus";
import { formatElapsed } from "../client/Runtime195Context";
import { summarizeChain } from "./WorkTapeDetailsView";
import "../client/runtime195.css";
import "./conversationBackgroundJobStrip.css";

const VISIBLE = 3;

export function runningJobs(jobs: readonly StudioJobSnapshot[] | undefined): StudioJobSnapshot[] {
  return (jobs ?? []).filter(job => job.status === "running" || job.status === "queued")
    .sort((a, b) => (Date.parse(b.startedAt ?? "") || 0) - (Date.parse(a.startedAt ?? "") || 0));
}

/**
 * Background jobs still running for this conversation, under the activity
 * line: name, the job's latest output line and a live clock. Left click
 * focuses Background Tasks; right click offers details or cancel.
 */
export function ConversationBackgroundJobStrip({ jobs, now, canCancel, cancelReason, onFocus, onInspect, onCancel }: {
  jobs: readonly StudioJobSnapshot[] | undefined;
  /** Shared clock so every row ticks together. */
  now: number;
  canCancel: boolean;
  cancelReason?: string | undefined;
  onFocus: (jobId?: string) => void;
  onInspect: (jobId: string) => void;
  onCancel: (job: StudioJobSnapshot) => void;
}) {
  const { t } = useI18n();
  const [menu, setMenu] = useState<{ jobId: string; x: number; y: number } | null>(null);
  const root = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!menu) return;
    const view = root.current?.ownerDocument.defaultView;
    const close = (event: Event) => { if (!(event.target as Element | null)?.closest?.(".cbj-menu")) setMenu(null); };
    const key = (event: KeyboardEvent) => { if (event.key === "Escape") setMenu(null); };
    view?.addEventListener("mousedown", close);
    view?.addEventListener("keydown", key);
    return () => { view?.removeEventListener("mousedown", close); view?.removeEventListener("keydown", key); };
  }, [menu]);
  const running = runningJobs(jobs);
  if (running.length === 0) return null;
  const shown = running.slice(0, VISIBLE);
  const menuJob = menu ? running.find(job => job.jobId === menu.jobId) : undefined;
  return (
    <div className="cbj-strip" ref={root} role="list" aria-label={t("r195.jobs.title", { count: running.length })}>
      {shown.map(job => {
        const started = Date.parse(job.startedAt ?? "");
        const elapsed = Number.isFinite(started) ? formatElapsed(now - started) : undefined;
        return (
          <button key={job.jobId} type="button" role="listitem" className={`cbj-row status-${job.status}`}
            data-tip={job.command ?? job.label}
            onClick={() => onFocus(job.jobId)}
            onContextMenu={event => {
              event.preventDefault();
              const box = root.current?.getBoundingClientRect();
              setMenu({ jobId: job.jobId, x: event.clientX - (box?.left ?? 0), y: event.clientY - (box?.top ?? 0) });
            }}>
            <span className="cbj-glyph" aria-hidden="true" />
            <span className="cbj-name">{job.label}</span>
            {job.programChain?.length ? <span className="cbj-line r195-mono" data-tip={job.activeStep?.command}>{summarizeChain(job.programChain, 3)}{job.activeStep ? <span className="cbj-active"> · {job.activeStep.program}</span> : null}</span>
              : job.latestLine ? <span className="cbj-line r195-mono">{job.latestLine}</span> : <span className="cbj-line muted">{job.status === "queued" ? t("r195.jobs.queued") : t("r195.jobs.noOutput")}</span>}
            {typeof job.completionPercent === "number" ? <span className="cbj-pct">{Math.round(job.completionPercent)}%</span> : null}
            {elapsed ? <span className="cbj-elapsed">{elapsed}</span> : null}
          </button>
        );
      })}
      {running.length > VISIBLE ? (
        <button type="button" className="cbj-more" onClick={() => onFocus()}>
          {t("r195.jobs.showAll", { count: running.length })}<Icon name="chevron-r" extra="xs" />
        </button>
      ) : null}
      {menu && menuJob ? (
        <div className="menu cbj-menu" role="menu" style={{ left: menu.x, top: menu.y }}>
          <MenuItem icon="info" onClick={() => { setMenu(null); onInspect(menuJob.jobId); }}>{t("r195.jobs.details")}</MenuItem>
          <MenuItem icon="stop" danger disabled={!canCancel} title={canCancel ? undefined : cancelReason}
            onClick={() => { setMenu(null); onCancel(menuJob); }}>{t("r195.jobs.cancel")}</MenuItem>
        </div>
      ) : null}
    </div>
  );
}
