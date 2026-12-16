import type { ShellProgramStep } from "./shell-view.js";

export interface EvalHelperSummary {
  readonly cell: number;
  readonly op: string;
  readonly target?: string;
  readonly result?: string;
  readonly error?: string;
}

export type WorkTapeDetails = {
  readonly programChain?: readonly ShellProgramStep[];
  readonly activeStep?: ShellProgramStep;
  readonly evalHelpers?: readonly EvalHelperSummary[];
  readonly waitingPhase?: string;
  readonly waitingAgentIds?: readonly string[];
  readonly changedFilesCount?: number;
  readonly changesOmitted?: number;
};

export type WorkTapeDomain = "eval" | "program" | "changes";
export type WorkTapePatch = WorkTapeDetails & { readonly workTapeCleared?: readonly WorkTapeDomain[] };

/** Preserve silent domains, replace present domains as groups, and carry
 * explicit clears until a newer value for that domain arrives. */
export function mergeWorkTape(previous: WorkTapePatch | undefined, next: WorkTapePatch): WorkTapePatch {
  const domains = {
    eval: ["evalHelpers", "waitingAgentIds", "waitingPhase"],
    program: ["programChain", "activeStep"],
    changes: ["changedFilesCount", "changesOmitted"],
  } as const;
  const result: Record<string, unknown> = {};
  const clears: WorkTapeDomain[] = [];
  for (const domain of Object.keys(domains) as WorkTapeDomain[]) {
    const fields = domains[domain];
    const source = fields.some(key => next[key] !== undefined) ? next :
      next.workTapeCleared?.includes(domain) ? undefined : previous;
    if (source && fields.some(key => source[key] !== undefined)) {
      for (const key of fields) if (source[key] !== undefined) result[key] = source[key];
    } else if (next.workTapeCleared?.includes(domain) || previous?.workTapeCleared?.includes(domain)) {
      clears.push(domain);
    }
  }
  return { ...result, ...(clears.length && { workTapeCleared: clears }) };
}

export function workTapeUpdate(details: unknown): WorkTapePatch {
  if (!record(details)) return {};
  const projected = projectWorkTape(details);
  const cleared: WorkTapeDomain[] = [];
  if ("cells" in details && !projected.evalHelpers) cleared.push("eval");
  if ("trace" in details && !projected.programChain) cleared.push("program");
  if (("changes" in details || "changesOmitted" in details) && projected.changedFilesCount === undefined) cleared.push("changes");
  if (Array.isArray(details.workTapeCleared)) cleared.push(...details.workTapeCleared as WorkTapeDomain[]);
  return mergeWorkTape(undefined, { ...projected, ...details, ...(cleared.length && { workTapeCleared: cleared }) });
}

function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function label(value: unknown): string | undefined {
  if (typeof value !== "string" && typeof value !== "number" && typeof value !== "boolean") return undefined;
  return String(value).replace(/[\u0000-\u001f]/gu, " ").trim().slice(0, 420) || undefined;
}

interface Invocation {
  at: number;
  command: string;
  program: string;
  end?: number;
  exit?: number;

}

function programSteps(trace: Record<string, unknown>, cursor?: number): Pick<WorkTapeDetails, "programChain" | "activeStep"> {
  if (trace.v !== 1 || typeof trace.script !== "string" || !Array.isArray(trace.units)) return {};
  const script = new TextEncoder().encode(trace.script);
  const decoder = new TextDecoder();
  const nodes = new Map<string, { program: string; command: string; node: Record<string, unknown> }>();
  for (const [unitId, unit] of trace.units.entries()) {
    // Only use spans of the authored script. Expanded argv, env and dynamic unit sources can contain secret values.
    if (!record(unit) || typeof unit.at !== "number" || unit.runner || unit.callout || !Array.isArray(unit.nodes)) continue;
    const offset = unit.at;
    const wordByParent = new Map<number, string>();
    for (const token of unit.nodes) {
      if (token?.k === "word" && typeof token.p === "number" && !wordByParent.has(token.p))
        wordByParent.set(token.p, decoder.decode(script.subarray(offset + token.lo, offset + token.hi)));
    }
    for (const [nodeId, node] of unit.nodes.entries()) {
      if (!record(node) || node.k !== "simple" || typeof node.res !== "string" ||
          ["intrinsic", "function", "none"].includes(node.res) || typeof node.lo !== "number" || typeof node.hi !== "number") continue;
      const command = label(decoder.decode(script.subarray(offset + node.lo, offset + node.hi)));
      const word = label(wordByParent.get(nodeId));
      if (command && word) nodes.set(unitId + ":" + nodeId, { command, program: word.split("/").at(-1) || word, node });
    }
  }
  const invocations: Invocation[] = [];
  const opened = new Map<string, Invocation>();
  const observed = new Set<string>();
  const history = Array.isArray(trace.history) ? trace.history : [];
  const length = cursor === undefined ? history.length : Math.min(cursor, history.length);
  for (let i = 0; i < length; i++) {
    const event = history[i];
    if (!record(event) || (event.kind !== "CmdStart" && event.kind !== "CmdEnd") || typeof event.t_ns !== "number") continue;
    const key = event.u + ":" + event.n, node = nodes.get(key);
    if (!node) continue;
    observed.add(key);
    const processKey = key + ":" + (event.vpid ?? "");
    if (event.kind === "CmdStart") {
      const run = { at: event.t_ns, command: node.command, program: node.program };
      opened.set(processKey, run);
      invocations.push(run);
    } else {
      let run = opened.get(processKey);
      if (!run) {
        run = { at: event.t_ns - (typeof event.dur_ns === "number" ? event.dur_ns : 0), command: node.command, program: node.program };
        invocations.push(run);
      }
      run.end = event.t_ns;
      if (typeof event.status === "number") run.exit = event.status;
      opened.delete(processKey);
    }
  }
  const settledCursor = cursor === undefined || cursor >= history.length;
  if (settledCursor) for (const [key, entry] of nodes) {
    const { node, command, program } = entry;
    if (observed.has(key) || typeof node.at !== "number") continue;
    invocations.push({ command, program, at: node.at,
      ...(!node.live && typeof node.end_ns === "number" ? { end: node.end_ns } : {}),
      ...(!node.live && typeof node.st === "number" ? { exit: node.st } : {}),
    });
  }
  if (!invocations.length) return {};
  invocations.sort((a, b) => a.at - b.at);
  const steps = invocations.map((run, index): ShellProgramStep => ({
    index, command: run.command, program: run.program,
    status: run.exit !== undefined ? (run.exit === 0 ? "completed" : "failed") : run.end !== undefined ? "completed" : settledCursor && trace.status !== undefined ? "aborted" : "running",
    ...(run.end !== undefined ? { durationMs: Math.max(0, (run.end - run.at) / 1e6) } : {}),
    ...(run.exit !== undefined ? { exitCode: run.exit } : {}),
  }));
  let running: ShellProgramStep | undefined;
  for (const step of steps) if (step.status === "running") running = step;
  let latest = 0;
  for (let i = 1; i < invocations.length; i++) if ((invocations[i]!.end ?? -1) >= (invocations[latest]!.end ?? -1)) latest = i;
  const activeStep = running ?? steps[latest]!;
  return { programChain: steps.slice(-128), activeStep };
}

/** Project facts retained in Bash and Eval results, without replaying the script or forwarding native trace internals. */
export function projectWorkTape(details: unknown, cursor?: number): WorkTapeDetails {
  if (!record(details)) return {};
  const shell = record(details.trace) ? programSteps(details.trace, cursor) : {};
  const nativeOmitted = typeof details.changesOmitted === "number" ? details.changesOmitted : 0;
  const changes = Array.isArray(details.changes) ? details.changes.length : 0;
  const changesOmitted = nativeOmitted + Math.max(0, changes - 32);
  const helpers: EvalHelperSummary[] = [];
  let waitingPhase: string | undefined;
  const agents = new Set<string>();
  for (const cell of Array.isArray(details.cells) ? details.cells : []) {
    if (!record(cell) || !Array.isArray(cell.statusEvents)) continue;
    for (const event of cell.statusEvents) {
      if (!record(event) || typeof event.op !== "string") continue;
      const op = event.op;
      const target = label(event.path ?? event.command ?? event.cmd ?? event.pattern ?? event.target ?? event.name ?? event.id ?? event.title ?? event.detail);
      const result = label(event.result ?? event.status ?? event.message ?? event.count ?? event.exitCode ?? event.chars);
      const error = label(event.error);
      helpers.push({ cell: typeof cell.index === "number" ? cell.index : 0, op, ...(target ? { target } : {}), ...(result ? { result } : {}), ...(error ? { error } : {}) });
      if (cell.status !== "running") continue;
      if (op === "phase") waitingPhase = label(event.title);
      if (op === "agent" && typeof event.id === "string" && !["completed", "failed", "aborted", "stopped", "done"].includes(String(event.status ?? event.state))) agents.add(event.id);
    }
  }
  return { ...shell, ...(helpers.length ? { evalHelpers: helpers.slice(-128) } : {}),
    ...(waitingPhase ? { waitingPhase } : {}), ...(agents.size ? { waitingAgentIds: [...agents] } : {}),
    ...(changes || changesOmitted ? { changedFilesCount: changes + nativeOmitted, changesOmitted } : {}) };
}

/** Keep authored tool metadata and bounded change cards. Raw trace argv and environment stay on the execution side. */
export function workTapeResultDetails(details: unknown, tape = projectWorkTape(details)): unknown {
  if (!record(details)) return details;
  const { trace, ...publicDetails } = details;
  return { ...publicDetails, ...tape,
    ...(record(trace) && trace.v === 1 ? { hasExecutionTrace: true } : trace !== undefined ? { trace } : {}),
    ...(Array.isArray(details.changes) && details.changes.length > 32 ? { changes: details.changes.slice(0, 32) } : {}) };
}
