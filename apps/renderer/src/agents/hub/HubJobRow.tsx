import type { CSSProperties, Dispatch, SetStateAction } from "react";
import type { CapabilityManifest } from "@omp-studio/studio-protocol";
import { WorkspaceStatus } from "../../workspaces/Workspace";
import type { SessionId, StudioClient } from "@omp-studio/client-contract";
import type { OperatorStateSnapshot } from "@omp-studio/studio-protocol";
import { CompletionRing, JobWidget } from "../../conversation/JobWidget";
import { JobInspector } from "../../conversation/JobInspector";
import { type JobTreeInput, type JobTreeRow } from "../../conversation/jobTree";
import { Icon } from "../../icons";
import { previewJobInspections } from "../../hubPreview";
import { type HubAgent, type HubJob } from "./types";
import { contractFor, missingCap } from "./capabilities";
import { fmtDur } from "./projection";
import "./hubJobs.css";

/** Where a row sits in the drawn tree: whether it is its parent's last child,
 *  and, for each ancestor level, whether that level's line runs on past it. */
export type HubJobTreePos = { last: boolean; rails: boolean[] };

/** Works out the connector lines for a depth-first job tree. */
export function jobTreePositions<T extends JobTreeInput>(rows: readonly JobTreeRow<T>[]): HubJobTreePos[] {
  const last = rows.map((row, index) => {
    for (let next = index + 1; next < rows.length; next++) {
      const depth = rows[next]!.depth;
      if (depth < row.depth) return true;
      if (depth === row.depth) return false;
    }
    return true;
  });
  const open: boolean[] = [];
  return rows.map((row, index) => {
    open.length = row.depth;
    const rails = open.slice();
    open[row.depth] = !last[index];
    return { last: last[index]!, rails };
  });
}

interface HubJobRowProps {
  selectedJobId: string | null;
  setSelectedJobId: Dispatch<SetStateAction<string | null>>;
  zh: boolean;
  preview: boolean;
  viewingLive: boolean;
  commandBusy: boolean;
  connOnline: boolean;
  client: StudioClient | undefined;
  capabilities: CapabilityManifest | undefined;
  cancelJob: (job: HubJob) => void;
  parentSessionId: SessionId | undefined;
  snapshot: OperatorStateSnapshot | undefined;
  resyncRequired: boolean | undefined;
  row: JobTreeRow<HubJob>;
  agent: HubAgent | undefined;
  tree?: HubJobTreePos | undefined;
  index?: number | undefined;
}

export function HubJobRow({ selectedJobId, setSelectedJobId, zh, preview, viewingLive, commandBusy, connOnline, client, capabilities, cancelJob, parentSessionId, snapshot, resyncRequired, row, agent, tree, index = 0 }: HubJobRowProps) {

    const contract = contractFor(zh);
    const job = row.job;
    const cancelHint = !preview && !viewingLive ? contract.historicalWrite
      : !preview && missingCap(capabilities, "job.cancel") ? contract.cancel
      : job.source === "extension" && job.agentId ? contract.cancelWarning : undefined;
    const open = selectedJobId === job.id;
    const toggle = () => setSelectedJobId(open ? null : job.id);
    const percent = job.completionPercent === undefined ? undefined : Math.max(0, Math.min(100, Math.round(job.completionPercent)));
    const running = job.status === "running";
    const depth = row.depth;
    const pos = tree ?? { last: true, rails: [] };
    const wrapStyle = { "--depth": depth, "--i": Math.min(index, 8) } as CSSProperties;
    const tone = job.status === "running" ? "running" : job.status === "completed" ? "done" : job.status === "failed" ? "failed" : job.status === "queued" ? "queued" : "muted";
    return (
      <div className={`hjob${open ? " is-open" : ""}`} data-tone={tone} data-last={pos.last || undefined} style={wrapStyle}>
        {depth > 0 ? (
          <span className="hjob-rails" aria-hidden="true">
            {pos.rails.slice(1).map((on, level) => (on ? <i key={level} className="hjob-rail" style={{ "--lv": level } as CSSProperties} /> : null))}
            <i className="hjob-elbow" style={{ "--lv": depth - 1 } as CSSProperties} />
          </span>
        ) : null}
        {row.descendants > 0 ? <span className="hjob-stem" aria-hidden="true" /> : null}
        <div
          className={`hub-job${open ? " selected" : ""}`}
          role="button"
          tabIndex={0}
          aria-expanded={open}
          aria-label={`${job.label} · ${job.status}`}
          data-job-id={job.id}
          data-depth={row.depth}
          data-tone={tone}
          onClick={toggle}
          onKeyDown={(event) => {
            if (event.target !== event.currentTarget) return;
            if (event.key === "Enter" || event.key === " ") {
              event.preventDefault();
              toggle();
            }
          }}
        >
          <span
            className={`a-ic hjob-ic ${job.type === "bash" ? "blue" : "purple"}`}
            data-tone={tone}
            aria-hidden="true"
          >
            <Icon
              name={job.type === "bash" ? "terminal" : "bot"}
              extra="sm"
            />
            <i className="hjob-light" />
          </span>
          <div className="jb-label">
            <span className="hjob-title">
              <span className="ellipsis">{job.label}</span>
              {row.descendants > 0 ? (
                <span className="hjob-count" data-tip={zh ? `${row.descendants} 个子任务` : `${row.descendants} nested`}>
                  <Icon name="layers" extra="sm" />
                  {row.descendants}
                </span>
              ) : null}
            </span>
            {job.caption ? <span className="small muted hjob-caption">{job.caption}</span> : null}
            <span className="mono hub-job-meta">
              <span>{job.id}</span>
              <span className="hjob-sep">·</span>
              <span>{job.type}</span>
              <span className="hjob-sep">·</span>
              <span className="hjob-dur"><Icon name="clock" extra="sm" />{fmtDur(job.durationMs)}</span>
              {agent && job.ownerId !== agent.id ? <><span className="hjob-sep">·</span><span>owner {job.ownerId}</span></> : null}
              {row.descendants > 0 ? <><span className="hjob-sep">·</span><span>{`${row.descendants} ${zh ? "个子任务" : "nested"}`}</span></> : null}
              {percent !== undefined && running ? (
                <CompletionRing percent={percent} size={16} />
              ) : null}
            </span>
            {job.stage ?? job.widget?.stage ? (
              <span className="ellipsis hjob-stage">
                {job.stage ?? job.widget?.stage}
              </span>
            ) : null}
            {running ? (
              <span className={`hjob-progress${percent === undefined ? " is-sweep" : ""}`} aria-hidden="true">
                <i style={percent === undefined ? undefined : { width: `${percent}%` }} />
              </span>
            ) : null}
            {job.widget && job.widget.blocks.length > 0 && !open ? (
              <div className="hub-job-widget">
                <JobWidget view={job.widget} compact />
              </div>
            ) : null}
            {job.errorText ? (
              <span className="mono hjob-out is-err">
                <Icon name="alert" extra="sm" />
                <span>{job.errorText}</span>
              </span>
            ) : null}
            {job.resultText ? (
              <span className="mono hjob-out is-ok">
                <Icon name="check" extra="sm" />
                <span>{job.resultText}</span>
              </span>
            ) : null}
          </div>
          <div className="hjob-side">
            <WorkspaceStatus state={job.status} />
            {(job.status === "running" || job.status === "queued") &&
            (!agent || job.ownerId === agent.id) ? (
              <button
                className="btn small outline hjob-cancel"
                type="button"
                disabled={
                  preview ||
                  !viewingLive ||
                  commandBusy ||
                  !connOnline ||
                  !client ||
                  missingCap(capabilities, "job.cancel")
                }
                data-tip={cancelHint}
                aria-description={cancelHint}
                onClick={(event) => {
                  event.stopPropagation();
                  cancelJob(job);
                }}
              >
                {zh ? "取消" : "Cancel"}
              </button>
            ) : null}
            <span className="hjob-chev" aria-hidden="true"><Icon name="chevron-d" extra="sm" /></span>
          </div>
        </div>
        {open ? (
          <div className="hjob-fold">
            <div className="hjob-fold-inner">
              <JobInspector
                job={job}
                client={client}
                sessionId={parentSessionId ?? snapshot?.sessionId}
                available={!preview && viewingLive && connOnline && !resyncRequired}
                {...(preview ? { previewInspection: previewJobInspections(undefined, zh)[job.id] ?? null } : {})}
                onClose={() => setSelectedJobId(null)}
              />
            </div>
          </div>
        ) : null}
      </div>
    );
}
