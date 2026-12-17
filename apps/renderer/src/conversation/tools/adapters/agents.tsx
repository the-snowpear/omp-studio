import { CompletionRing, JobTile, type JobTileData } from "../../JobWidget";
import { Icon } from "../../../icons";
import { type JobWidgetView } from "@omp-studio/studio-protocol";
import { FallbackToolBody, JsonBlock, Kv, ScrollPane, ToolMarkdown, stringLines, useLocalPage } from "../primitives";
import { type JsonValue } from "@omp-studio/client-contract";
import { type ToolBodyProps } from "../envelope";
import { durationText, jsonNumber } from "../values";
import { parseTaskBrief, saPill, subagentStatus, taskJobs } from "../../subagentMeta";
import { jsonRecord, jsonString } from "../../conversationViewModel";
import { useI18n } from "../../../i18n";

function inlineCode(text: string): Array<string | { code: string }> {
  const parts: Array<string | { code: string }> = [];
  const pattern = /`([^`]+)`/g;
  let last = 0;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(text))) {
    if (match.index > last) parts.push(text.slice(last, match.index));
    parts.push({ code: match[1]! });
    last = match.index + match[0].length;
  }
  if (last < text.length) parts.push(text.slice(last));
  return parts;
}

function RichText({ text }: { text: string }) {
  return (
    <>
      {inlineCode(text).map((part, index) => (
        typeof part === "string" ? <span key={index}>{part}</span> : <span key={index} className="chip-code">{part.code}</span>
      ))}
    </>
  );
}

export function TaskBody({ env }: ToolBodyProps) {
  const { tool } = env;
  const { t, resolvedLanguage } = useI18n();
  const zh = resolvedLanguage === "zh";
  const fields = tool.result ? env.result : env.args;
  const brief = parseTaskBrief(env.args);
  const jobs = taskJobs(env.args);
  const progress = Array.isArray(fields.progress) ? fields.progress : [];
  const spawnAgent = jsonString(jsonRecord(env.args.spawn)?.agent ?? env.args.agent);
  const results = Array.isArray(fields.results) ? fields.results : [];
  return (
    <div className="tc-task">
      {results.map((result, index) => {
        const row = jsonRecord(result) ?? {};
        const steps = jsonRecord(row.taskSteps);
        const prompts = Array.isArray(steps?.prompts) ? steps.prompts : [];
        const output = jsonString(row.output);
        const error = jsonString(row.error ?? row.abortReason ?? row.stderr);
        return <section className="tc-agent-result" key={jsonString(row.id) ?? index}>
          <Kv pairs={[["name", row.id ?? row.agent], ["status", saPill(subagentStatus(row), zh).label],
            ["exit", row.exitCode], ["duration", durationText(row.durationMs)],
            ["requestCount", row.requests], ["tokensUsed", row.tokens]]} />
          {steps && <details className="tc-disclosure">
            <summary data-marker="none"><Icon name="chevron-r" extra="xs" />{t("toolCard.agentSteps")} · {jsonString(steps.phase)}
              <span>{t("toolCard.sent", { count: Number(steps.sent) })}</span>
              <span>{t("toolCard.completed", { count: Number(steps.completed) })}</span>
            </summary>
            <ol>{prompts.map((prompt, i) => <li key={i}>{String(prompt)}</li>)}</ol>
            {jsonString(steps.reason) && <p>{jsonString(steps.reason)}</p>}
          </details>}
          {row.structuredOutput !== undefined && <details className="tc-disclosure">
            <summary data-marker="none"><Icon name="chevron-r" extra="xs" />{t("runtimeUpgrade.structuredResult")}
              <code>{jsonString(jsonRecord(row.structuredOutput)?.status)}</code>
            </summary>
            <JsonBlock value={row.structuredOutput} />
          </details>}
          {output && <ToolMarkdown text={output} />}
          {error && <div className="tc-warning">{error}</div>}
        </section>;
      })}
      {fields.output !== undefined && typeof fields.output === "object" ? <details><summary>{t("runtimeUpgrade.structuredResult")}</summary><JsonBlock value={fields.output} /></details> : null}
      {fields.result !== undefined && typeof fields.result === "object" ? <details><summary>{t("runtimeUpgrade.structuredResult")}</summary><JsonBlock value={fields.result} /></details> : null}
      {brief.goal ? (
        <div className="task-sec">
          <div className="task-h">{t("toolCard.goal")}</div>
          <div className="task-p">{brief.goal.split("\n").map((line, index) => (
            <span key={index}>{index > 0 ? <br /> : null}<RichText text={line} /></span>
          ))}</div>
        </div>
      ) : null}
      {brief.constraints.length ? (
        <div className="task-sec">
          <div className="task-h">{t("toolCard.constraints")}</div>
          <ul className="task-ul">
            {brief.constraints.map((line) => (
              <li key={line}><RichText text={line} /></li>
            ))}
          </ul>
        </div>
      ) : null}
      {jobs.length && !results.length && progress.length === 0 ? (
        <div className="task-agents">
          {jobs.map((job) => {
            const agent = job.agent ?? spawnAgent ?? "";
            const tag = agent && !/^(default|worker)$/i.test(agent);
            return (
              <div key={job.name} className="task-agent">
                <span className="task-dot" aria-hidden="true" />
                <span className="task-aname">{job.name}</span>
                {tag ? <span className="task-atype">[{agent}]</span> : null}
              </div>
            );
          })}
        </div>
      ) : null}
      {progress.length && (env.isLive || !results.length) ? (
        <div className="task-agents">
          {progress.map((entry, index) => {
            const item = jsonRecord(entry) ?? {};
            const name = jsonString(item.id) ?? jsonString(item.name) ?? `agent-${index + 1}`;
            const status = jsonString(item.status) ?? "pending";
            const stage = jsonString(item.stage)?.trim();
            const percent = jsonNumber(item.completionPercent);
            return (
              <div key={name} className="task-agent">
                <span className="task-dot" aria-hidden="true" />
                <span className="task-aname">{name}</span>
                <span className="task-atype">[{saPill(status, zh).label}]</span>
                {stage ? <span className="task-stage" title={stage}>{stage}</span> : null}
                {percent !== undefined && status === "running" ? <CompletionRing percent={percent} size={18} /> : null}
                {durationText(item.durationMs) ? <span className="tc-dur">{durationText(item.durationMs)}</span> : null}
              </div>
            );
          })}
        </div>
      ) : null}
      {!results.length && env.textOutput && <ToolMarkdown text={env.textOutput} />}
      {!results.length && !env.textOutput && !brief.goal && !brief.constraints.length && !jobs.length && !progress.length
        && <FallbackToolBody env={env} />}
    </div>
  );
}

/** A Runtime `JobWidgetView` riding on a tool result; anything else is ignored. */
function widgetView(value: JsonValue | undefined): JobWidgetView | undefined {
  const record = jsonRecord(value);
  if (!record || typeof record.title !== "string" || !Array.isArray(record.blocks)) return undefined;
  return record as unknown as JobWidgetView;
}

/** One `wait` / `job` snapshot (upstream `JobSnapshot`) as a tile. */
function jobTileData(entry: JsonValue, index: number): JobTileData {
  const job = jsonRecord(entry) ?? {};
  const widget = widgetView(job.widget);
  const stage = jsonString(job.stage)?.trim();
  const percent = jsonNumber(job.completionPercent);
  const exitCode = jsonNumber(job.exitCode);
  const durationMs = jsonNumber(job.durationMs);
  return {
    id: jsonString(job.id) ?? `job-${index + 1}`,
    status: jsonString(job.status) ?? "unknown",
    label: jsonString(job.label) ?? jsonString(job.id) ?? `job-${index + 1}`,
    ...(jsonString(job.type) ? { type: jsonString(job.type)! } : {}),
    ...(stage ? { stage } : {}),
    ...(percent === undefined ? {} : { completionPercent: percent }),
    ...(exitCode === undefined ? {} : { exitCode }),
    ...(durationMs === undefined ? {} : { durationMs }),
    ...(widget ? { widget } : {}),
  };
}

export function HubBody({ env }: ToolBodyProps) {
  const { tool } = env;
  const fields = tool.result ? env.result : env.args;
  const jobs = Array.isArray(fields.jobs) ? fields.jobs : [];
  if (jobs.length > 0) {
    return (
      <>
        <Kv pairs={[["op", (env.args.op ?? fields.op)], ["jobs", jobs.length], ["queue", fields.queue], ["concurrency", (env.args.concurrency ?? fields.concurrency)]]} />
        <div className="job-tiles">
          {jobs.map((entry, index) => {
            const tile = jobTileData(entry, index);
            return <JobTile key={tile.id} job={tile} />;
          })}
        </div>
      </>
    );
  }
  if (fields.status !== undefined || fields.jobId !== undefined || fields.result !== undefined) {
    return <>
      <Kv pairs={[["status", fields.status], ["job", fields.jobId ?? env.args.id ?? fields.id], ["op", env.args.op ?? fields.op]]} />
      {fields.result !== undefined ? <JsonBlock value={fields.result} /> : null}
      {env.textOutput && <ToolMarkdown text={env.textOutput} />}
    </>;
  }
  if (jsonString((env.args.hubKind ?? fields.hubKind)) === "irc") {
    return (
      <>
        <Kv pairs={[["to", (env.args.to ?? fields.to)], ["receipt", fields.receipt]]} />
        <div className="tc-answer">{jsonString(fields.text) ?? ""}</div>
      </>
    );
  }
  if (jsonString((env.args.hubKind ?? fields.hubKind)) === "launch") {
    const log = stringLines(fields.log);
    return (
      <>
        <Kv pairs={[["name", (env.args.app ?? fields.app)], ["pid", (env.args.pid ?? fields.pid)], ["state", fields.state]]} />
        {log ? (
          <ScrollPane className="codeblock">
            {log.map((line, index) => <div key={index}>{line}</div>)}
          </ScrollPane>
        ) : null}
      </>
    );
  }
  return <FallbackToolBody env={env} />;
}

export function CoordinationBody({ env }: ToolBodyProps) {
  const { result, textOutput } = env;
  const fields = jsonRecord(result.proc) ?? jsonRecord(result.message) ?? result;
  const daemons = Array.isArray(fields.daemons) ? fields.daemons : fields.daemon ? [fields.daemon] : [];
  const jobs = Array.isArray(fields.jobs) ? fields.jobs : fields.job ? [fields.job] : [];
  const page = useLocalPage(daemons);
  const log = stringLines(fields.terminalRows ?? fields.log)?.join("\n");
  return <>
    <Kv pairs={[["op", fields.op ?? fields.action], ["from", fields.from],
      ["to", fields.toLabel ?? fields.to], ["mode", fields.mode], ["jobs", jobs.length || undefined]]} />
    {jobs.length > 0 && <div className="job-tiles">{jobs.map((job, index) => {
      const tile = jobTileData(job, index);
      const row = jsonRecord(job);
      const answer = jsonString(row?.errorText ?? row?.resultText);
      return <section key={tile.id}><JobTile job={tile} />
        {answer && answer !== textOutput && <ToolMarkdown text={answer} />}
        {row?.structured !== undefined && <JsonBlock value={row.structured} />}
      </section>;
    })}</div>}
    {page.items.map((value, index) => {
      const daemon = jsonRecord(value) ?? {};
      return <Kv key={index} pairs={[["service", daemon.name], ["state", daemon.state], ["pid", daemon.pid],
        ["ready", daemon.readyAt], ["exit", daemon.exitCode], ["persist", daemon.persist]]} />;
    })}
    {page.control}
    {fields.agents !== undefined && <JsonBlock value={fields.agents} />}
    {fields.receipts !== undefined && <JsonBlock value={fields.receipts} />}
    {fields.cancelled !== undefined && <JsonBlock value={fields.cancelled} />}
    {log && <ScrollPane className="codeblock">{log}</ScrollPane>}
    {textOutput && textOutput !== log && <ScrollPane className="codeblock">{textOutput}</ScrollPane>}
  </>;
}

function vibeIcon(status: string) {
  if (status === "running" || status === "starting") return <span className="spinner" />;
  if (status === "done" || status === "idle") return <Icon name="check" extra="sm" />;
  if (status === "error") return <Icon name="x" extra="sm" />;
  if (status === "pending") return <Icon name="clock" extra="sm" />;
  if (status === "aborted" || status === "dead") return <Icon name="stop" extra="sm" />;
  return <Icon name="box" extra="sm" />;
}

export function VibeBody({ env }: ToolBodyProps) {
  const { result, args, textOutput } = env;
  const { t } = useI18n();
  const sessions = Array.isArray(result.screens) ? result.screens : [];
  return <>
    <Kv pairs={[["op", result.op ?? args.op], ["session", args.session ?? args.sessions],
      ["cli", args.cli], ["name", args.name]]} />
    {!!sessions.length && <div className="tc-vibe">{sessions.map((entry, index) => {
      const screen = jsonRecord(entry) ?? {};
      const state = jsonString(screen.state) ?? "";
      const lines = stringLines(screen.outputTail);
      const trace = stringLines(screen.trace);
      return <section key={jsonString(screen.id) ?? index}>
        <div className="vibe-row">
          <span className={`tc-st ${state}`}>{vibeIcon(state)}</span>
          <strong className="ta-name">{jsonString(screen.id)}</strong>
          <span className="ta-detail">{jsonString(screen.currentTool ?? screen.lastActivity ?? screen.turnMessage)}</span>
        </div>
        <Kv pairs={[["cli", screen.cli], ["state", state], ["model", screen.model],
          ["turns", screen.turns], ["queued", screen.queued]]} />
        {!!trace?.length && <details className="tc-disclosure">
          <summary data-marker="none"><Icon name="chevron-r" extra="xs" />{t("toolCard.vibeTrace", { count: trace.length })}</summary>
          <ScrollPane className="codeblock">{trace.join("\n")}</ScrollPane>
        </details>}
        {lines?.length ? <ScrollPane className="codeblock">{lines.join("\n")}</ScrollPane> : null}
      </section>;
    })}</div>}
    {Array.isArray(result.hiddenKilled) && result.hiddenKilled.length > 0 &&
      <div className="tc-note">{t("toolCard.hiddenWorkers", { count: result.hiddenKilled.length })}</div>}
    {(["spawned", "send", "wait", "killed"] as const).map(key => {
      const item = result[key];
      return item !== undefined && <section key={key}>
        <div className="tc-label">{t("toolField." + key)}</div><JsonBlock value={item} />
      </section>;
    })}
    {textOutput && <ToolMarkdown text={textOutput} />}
  </>;
}
