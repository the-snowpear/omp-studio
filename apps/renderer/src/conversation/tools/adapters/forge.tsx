import { ActionsSteps } from "../../ActionsSteps";
import { ChunkedText } from "../../textChunks";
import { Icon, type IconName } from "../../../icons";
import { JsonBlock, Kv, ScrollPane, displayValue } from "../primitives";
import { type JsonValue } from "@omp-studio/client-contract";
import { ContentView } from "../../../content";
import { OmpResourceChip } from "../../../content/inline/OmpResourceChip";
import { toolActionsView, type ToolBodyProps } from "../envelope";
import { forgeTone, forgeToneIcon, useForgeStatus } from "../../../git/ForgeCollection";
import { jsonNumber, jsonStringArray } from "../values";
import { jsonRecord, jsonString } from "../../conversationViewModel";
import { parseMergeRequestLink } from "../../../git/mrLink";
import { useI18n } from "../../../i18n";

/** Both forges use the same status vocabulary, checkouts, failure list and
 * restricted markup policy. Native Actions watches retain their step view. */
export function ForgeBody({ env }: ToolBodyProps) {
  const github = env.kind === "github";
  const actions = github ? toolActionsView(env.tool) : undefined;
  const { resolvedLanguage } = useI18n();
  const zh = resolvedLanguage === "zh";
  const status = useForgeStatus();
  const { args, result: data } = env;
  const op = jsonString(args.op ?? data.op) ?? "";
  const path = jsonString(args.path ?? data.path);
  const mr = path ? parseMergeRequestLink(path) : undefined;
  const watch = github ? undefined : jsonRecord(data.watch);
  const rows = (value: JsonValue | undefined) => Array.isArray(value)
    ? value.map(row => jsonRecord(row)).filter(row => row !== undefined) : [];
  const jobs = rows(watch?.jobs);
  const failed = rows(watch?.failedLogs);
  const checkouts = rows(data.checkouts);
  const failedNames = jsonStringArray(data.failedJobs) ?? [];
  const output = env.textOutput ?? jsonString(data.output) ?? "";
  const [headline, headIcon]: [string, IconName] = github ? ["GitHub", "commit"] : op === "job_log" ? [zh ? "任务日志" : "Job log", "console"]
    : op === "mr_checkout" ? [zh ? "检出合并请求" : "Merge request checkouts", "worktree"]
      : op.startsWith("pipeline") ? [zh ? "持续集成流水线" : "CI pipelines", "pulse"]
        : op === "search_mrs" || mr?.kind === "list" ? [zh ? "合并请求列表" : "Merge requests", "pull-request"]
          : mr?.kind === "diff" ? [zh ? "合并请求差异" : "Merge request diff", "diff"]
            : op === "mr_discussions" ? [zh ? "合并请求讨论" : "Merge request discussions", "message"]
              : op.startsWith("mr_") || mr ? [zh ? "合并请求" : "Merge request", "pull-request"] : ["GitLab", "branch"];
  const pipelineId = watch?.pipelineId ?? data.pipelineId ?? args.pipeline;
  const jobId = data.jobId ?? args.job;
  const state = jsonString(watch?.status ?? data.conclusion ?? data.status);
  const stateTone = forgeTone(state);
  const facts: Array<readonly [string, IconName, string]> = [];
  const fact = (label: string, icon: IconName, value: JsonValue | undefined, id = false) => {
    const text = displayValue(value);
    if (text === undefined || text === "") return;
    facts.push([label, icon, id && /^\d+$/.test(String(text)) ? `#${text}` : String(text)]);
  };
  fact(zh ? "项目" : "Project", "folder", data.repo ?? args.repo);
  if (github) {
    fact(zh ? "拉取请求" : "Pull request", "pull-request", args.pr, true);
    fact(zh ? "运行" : "Run", "pulse", data.runId, true);
  } else fact(zh ? "流水线" : "Pipeline", "pulse", pipelineId, true);
  fact(zh ? "任务" : "Job", "console", jobId, true);
  fact(zh ? "分支" : "Branch", "branch", watch?.ref ?? data.branch ?? args.ref);
  const groupHead = (label: string, count: number) => <div className="tc-gl-group-head">{label}<span className="tc-gl-count">{count}</span></div>;
  return <div className="tc-gitlab">
    <div className="tc-gl-head">
      <span className="tc-gl-icon" aria-hidden="true"><Icon name={headIcon} extra="sm" /></span>
      <span className="tc-gl-title">{headline}</span>
      {state ? <span className="tc-gl-pill" data-tone={stateTone}><Icon name={forgeToneIcon(stateTone)} extra="xs" />{status(state)}</span> : null}
    </div>
    {facts.length ? <div className="tc-gl-facts">{facts.map(([label, icon, value]) => <span className="tc-gl-fact" key={label}>
      <Icon name={icon} extra="xs" /><span className="k">{label}</span><span className="v">{value}</span>
    </span>)}</div> : null}
    {actions && <ActionsSteps view={actions} zh={zh} />}
    {path && mr ? <OmpResourceChip uri={path} readOnly>{path}</OmpResourceChip> : null}
    {jobs.length ? <section className="tc-forge-group" aria-label={zh ? "流水线任务" : "Pipeline jobs"}>
      {groupHead(zh ? "流水线任务" : "Pipeline jobs", jobs.length)}
      {jobs.map((job, index) => {
        const jobStatus = jsonString(job.status);
        const tone = forgeTone(jobStatus);
        return <div className="tc-forge-row" key={jsonNumber(job.id) ?? index}>
          <span className="tc-gl-dot" data-tone={tone} aria-hidden="true"><Icon name={forgeToneIcon(tone)} extra="xs" /></span>
          <strong>{jsonString(job.name)}</strong>
          {jsonString(job.stage) ? <span className="tc-gl-stage">{jsonString(job.stage)}</span> : null}
          <span className="tc-gl-pill" data-tone={tone}>{status(jobStatus)}</span>
          {jsonString(job.failureReason) ? <small>{jsonString(job.failureReason)}</small> : null}
        </div>;
      })}
    </section> : null}
    {failed.length || failedNames.length ? <section className="tc-forge-group is-failed" aria-label={zh ? "失败任务" : "Failed jobs"}>
      {groupHead(zh ? "失败任务" : "Failed jobs", failed.length || failedNames.length)}
      {failed.length ? failed.map((job, index) => <details key={jsonNumber(job.jobId) ?? index} className="tc-forge-log">
        <summary data-marker="none">
          <Icon name="chevron-r" extra="xs" />
          <span className="tc-gl-dot" data-tone="fail" aria-hidden="true"><Icon name="x" extra="xs" /></span>
          <strong>{jsonString(job.jobName)}</strong>
          {jsonString(job.stage) ? <span className="tc-gl-stage">{jsonString(job.stage)}</span> : null}
        </summary>
        {job.available === true && typeof job.tail === "string"
          ? <ScrollPane className="tc-scroll"><ChunkedText text={job.tail} /></ScrollPane>
          : <p className="tc-note">{jsonString(job.unavailableReason) ?? (zh ? "日志暂不可用" : "Log unavailable")}</p>}
      </details>) : failedNames.map((name, index) => <div className="tc-forge-row" key={index}>
        <span className="tc-gl-dot" data-tone="fail" aria-hidden="true"><Icon name="x" extra="xs" /></span><strong>{name}</strong>
      </div>)}
    </section> : null}
    {checkouts.length ? <section className="tc-forge-group" aria-label={zh ? "检出结果" : "Checkout results"}>
      {groupHead(zh ? "检出结果" : "Checkout results", checkouts.length)}
      {checkouts.map((checkout, index) => <div className="tc-forge-checkout" key={index}>
        <span className="tc-gl-dot" data-tone={checkout.reused === true ? "muted" : "pass"} aria-hidden="true"><Icon name="worktree" extra="xs" /></span>
        <div className="tc-gl-checkout-main">
          <div className="tc-gl-checkout-title">
            {checkout.prNumber ? <strong>#{String(checkout.prNumber)}</strong> : null}
            {checkout.mrIid ? <strong>!{String(checkout.mrIid)}</strong> : null}
            {jsonString(checkout.branch) ? <code>{jsonString(checkout.branch)}</code> : null}
            {checkout.reused === true ? <span className="tc-gl-reused">{zh ? "已复用" : "Reused"}</span> : null}
          </div>
          <Kv pairs={[
            ["remote", checkout.remote],
            ["worktree", checkout.worktreePath],
          ]} />
        </div>
      </div>)}
    </section> : null}
    {output ? <div className="tc-forge-output">
      <ContentView preset="forge-content" text={output} streaming={env.isLive} />
    </div> : data.output !== undefined ? <JsonBlock value={data.output} /> : null}
  </div>;
}
