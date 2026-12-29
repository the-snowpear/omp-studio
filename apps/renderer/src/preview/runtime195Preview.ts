import { previewPaths } from "./fixtures";
/**
 * Preview fixtures for the OMP v19.5.0 surfaces. Shapes are the real
 * `@omp-studio/studio-protocol` contracts; values read like a real session.
 * Preview only: real mode never falls back to these.
 */
import type {
  ExtensionLayersReadResult, LiveRequestDiagnostics, PerfSamplingReport, RequestStallState, SessionBranchComparison,
  SessionBranchGraph, SessionEnabledCapabilities, ShellProgramStep, StudioJobSnapshot, TanSessionView, WorkTapeDetails,
} from "@omp-studio/studio-protocol";

const MINUTE = 60_000;

export const PREVIEW_HANDOFF_PATH = "~/.omp/agent/sessions/workbench/artifacts/brief.json";

export function previewSessionCapabilities(threadId: string | undefined): SessionEnabledCapabilities | undefined {
  if (threadId === "t2") return { browser: { active: true, pageCount: 2, mode: "managed" } };
  return {
    browser: { active: true, pageCount: 3, mode: "managed" },
    computer: { active: true, observing: false },
    integrations: [
      { name: "linear", label: "Linear", status: "connected" },
      { name: "sentry", label: "Sentry", status: "connecting" },
    ],
  };
}

/** Preview thread that carries the live v19.5.0 conversation surfaces. */
export const PREVIEW_195_THREAD = "t1";

const isoAgo = (now: number, ms: number) => new Date(now - ms).toISOString();

const PREVIEW_CHAIN: ShellProgramStep[] = [
  { index: 0, program: "rg", command: "rg -n TODO src", status: "completed", durationMs: 420, exitCode: 0 },
  { index: 1, program: "sed", command: "sed 's/:.*//'", status: "completed", durationMs: 38, exitCode: 0 },
  { index: 2, program: "sort", command: "sort -u", status: "running" },
];

/** Work Tape for a finished shell + eval call, shown on `?surface=195`. */
export function previewWorkTape(): WorkTapeDetails {
  const steps: ShellProgramStep[] = [
    { index: 0, program: "git", command: "git status --short", status: "completed", durationMs: 96, exitCode: 0 },
    { index: 1, program: "npm", command: "npm run check:motion", status: "completed", durationMs: 2_140, exitCode: 0 },
    { index: 2, program: "npm", command: "npm run check:selects", status: "completed", durationMs: 1_870, exitCode: 0 },
    { index: 3, program: "tsc", command: "npx tsc --noEmit -p tsconfig.app.json", status: "failed", durationMs: 41_300, exitCode: 2 },
    { index: 4, program: "vitest", command: "npx vitest run src/composer", status: "running" },
  ];
  return {
    programChain: steps, activeStep: steps[4]!,
    evalHelpers: [
      { cell: 1, op: "read", target: "src/composer/commands.ts", result: "412 lines" },
      { cell: 1, op: "grep", target: "filterSlashCommands", result: "3 matches" },
      { cell: 2, op: "write", target: "src/composer/commandFrecency.ts", error: "EACCES: read-only file system" },
    ],
    waitingPhase: "review", waitingAgentIds: ["reviewer-1", "reviewer-2"],
    changedFilesCount: 41, changesOmitted: 9,
  };
}

export function previewBackgroundJobs(now: number): StudioJobSnapshot[] {
  const job = (id: string, label: string, ago: number, extra: Partial<StudioJobSnapshot>): StudioJobSnapshot => ({
    jobId: id as StudioJobSnapshot["jobId"], generation: 1 as StudioJobSnapshot["generation"], ownerAgentId: "main" as StudioJobSnapshot["ownerAgentId"],
    type: "bash", label, status: "running", startedAt: isoAgo(now, ago), ...extra,
  });
  return [
    job("job-dev", "npm run dev", 4 * MINUTE + 12_000, { command: "npm run dev -w @omp-studio/renderer", latestLine: "VITE v6.3.5  ready in 812 ms  ➜  Local: http://localhost:5173/" }),
    job("job-test", "vitest --watch", 92_000, { command: "npx vitest --watch src/composer", latestLine: "✓ src/composer/commandFrecency.test.ts (6 tests) 14ms", completionPercent: 64 }),
    job("job-tsc", "tsc -b --watch", 38_000, { command: "npx tsc -b --watch", latestLine: "Found 0 errors. Watching for file changes." }),
    job("job-grep", "rg | sed | sort", 14_000, { command: "rg -n TODO src | sed 's/:.*//' | sort -u", programChain: PREVIEW_CHAIN.slice(0, 3), activeStep: PREVIEW_CHAIN[2]! }),
    job("job-lint", "eslint .", 6_000, { status: "queued", command: "npx eslint ." }),
  ];
}

export function previewRequestStall(now: number): RequestStallState {
  return {
    requestId: "req_01JF8Q2M7X", agentId: "main", phase: "retrying", stalledSince: now - 41_000, silentMs: 41_000,
    keepaliveCount: 7, eventCount: 0, eventsPerSecond: 0,
    retry: { attempt: 2, maxAttempts: 5, nextRetryAt: now + 9_000, status: 529, message: "overloaded_error: Overloaded. The upstream is shedding load; retrying with backoff." },
    timeline: [
      { at: now - 52_000, kind: "request.sent", detail: "anthropic · claude-opus · 182k ctx" },
      { at: now - 50_500, kind: "headers", detail: "HTTP 200 · x-request-id req_01JF8Q2M7X" },
      { at: now - 41_000, kind: "keepalive", detail: "ping" },
      { at: now - 21_000, kind: "error", detail: "529 overloaded_error" },
      { at: now - 20_800, kind: "retry.scheduled", detail: "attempt 2 in 30s" },
    ],
  };
}

export function previewTans(now: number): Record<string, TanSessionView> {
  const tans: TanSessionView[] = [
    {
      tanId: "tan-ci", name: "ci-flake", agentId: "tan-ci" as TanSessionView["agentId"], status: "running",
      work: "Find why apps/renderer vitest flakes on Windows CI and propose a fix",
      activity: "Reading .github/workflows/ci.yml and the last 6 failed runs…",
      startedAt: isoAgo(now, 74_000), followUps: [], canFollowUp: false,
      usage: { tokens: 18_420, requests: 6, tools: 11, cost: 0.21, durationMs: 74_000 },
    },
    {
      tanId: "tan-deps", name: "deps-audit", agentId: "tan-deps" as TanSessionView["agentId"], status: "completed",
      work: "Audit renderer dependencies for unused packages",
      report: "**3 packages look unused** in `apps/renderer`:\n\n- `lodash.debounce` — replaced by `useDebouncedValue` in May\n- `react-window` — no imports since the virtual list moved to `VirtualRows`\n- `classnames` — every call site now uses template strings\n\nRemoving them saves about **146 kB** from the lockfile. Nothing in `packages/**` depends on them.",
      startedAt: isoAgo(now, 9 * MINUTE), completedAt: isoAgo(now, 6 * MINUTE), durationMs: 3 * MINUTE + 4_000,
      usage: { tokens: 42_910, requests: 9, tools: 23, cost: 0.38, durationMs: 184_000 },
      followUps: [{ id: "fu-1", prompt: "Is react-window used by any test harness?", reply: "No. The two harness files that imported it were deleted in the dock rewrite; `rg react-window apps` finds only the lockfile.", status: "completed", startedAt: isoAgo(now, 5 * MINUTE), completedAt: isoAgo(now, 5 * MINUTE - 11_000) }],
      canFollowUp: true,
    },
  ];
  return Object.fromEntries(tans.map(tan => [tan.tanId, tan]));
}

export function previewRequestDiagnostics(now: number, mode: "request" | "raw-sse" | "logs"): LiveRequestDiagnostics {
  const startedAt = now - 47_000;
  return {
    sessionId: "preview", requestId: "req_01JF8Q2M7X", provider: "anthropic", model: "claude-opus", phase: "streaming",
    startedAt, ttftMs: 2_340, elapsedMs: 47_000, keepaliveCount: 7, eventCount: 412, eventsPerSecond: 38.4,
    responseHeaders: { "content-type": "text/event-stream", "anthropic-ratelimit-requests-remaining": "3998", "x-request-id": "req_01JF8Q2M7X", "retry-after": "30" },
    retries: [{ attempt: 1, maxAttempts: 5, at: startedAt + 3_100, status: 529, delayMs: 30_000, message: "overloaded_error" }],
    timeline: [
      { at: startedAt, kind: "request.sent", detail: "182k context · 64k max output" },
      { at: startedAt + 1_200, kind: "headers", detail: "HTTP 200" },
      { at: startedAt + 2_340, kind: "first-event", detail: "message_start" },
      { at: startedAt + 3_100, kind: "error", detail: "529 overloaded_error" },
      { at: startedAt + 33_400, kind: "retry", detail: "attempt 2" },
      { at: startedAt + 35_900, kind: "content", detail: "thinking block started" },
    ],
    ...(mode === "raw-sse" ? { rawSseLines: [
      "event: message_start", 'data: {"type":"message_start","message":{"id":"msg_01","model":"claude-opus"}}', "",
      "event: content_block_start", 'data: {"type":"content_block_start","index":0,"content_block":{"type":"thinking"}}', "",
      "event: ping", 'data: {"type":"ping"}', "",
      "event: content_block_delta", 'data: {"type":"content_block_delta","index":0,"delta":{"type":"thinking_delta","thinking":"Looking at the failing test first…"}}',
    ] } : {}),
    ...(mode === "logs" ? { logLines: [
      "12:04:11.208 provider=anthropic request=req_01JF8Q2M7X send 182k ctx",
      "12:04:12.410 headers 200 ratelimit-remaining=3998",
      "12:04:14.310 sse error 529 overloaded_error → backoff 30s",
      "12:04:44.612 retry attempt=2",
      "12:04:47.105 first content event after 2.49s",
    ] } : {}),
  };
}

/** Extension layers for the Capabilities › Extensions tab (preview only). */
export function previewExtensionLayers(): ExtensionLayersReadResult {
  return {
    activeScope: "project",
    projectAvailable: true,
    items: [
      { id: "ext.git-guard", name: "git-guard", description: "Blocks force pushes and history rewrites on shared branches.", source: "builtin", enabled: true, locked: false, globalState: "enabled", projectState: "default" },
      { id: "ext.lint-on-save", name: "lint-on-save", description: "Runs the project linter after every edit batch.", source: "project", enabled: true, locked: false, globalState: "default", projectState: "enabled" },
      { id: "ext.telemetry-bridge", name: "telemetry-bridge", description: "Streams tool spans to the team's tracing backend.", source: "plugin", enabled: false, locked: true, lockedByLayer: "global", lockReason: "disabled-by-global", globalState: "disabled", projectState: "default" },
      { id: "ext.secrets-scan", name: "secrets-scan", description: "Scans staged diffs for credentials before commit.", source: "user", enabled: true, locked: true, lockedByLayer: "policy", lockReason: "policy-locked", globalState: "enabled", projectState: "default" },
      { id: "ext.focus-mode", name: "focus-mode", description: "Hides non-essential tool output in the transcript.", source: "user", enabled: false, locked: false, globalState: "default", projectState: "disabled" },
    ],
  };
}

/** A session with two forks: one after the first answer, one at a tool call. */
/** Graph for the same conversation that supplies the sidebar path examples. */
export function previewSidebarGraph(zh: boolean, active?: string): SessionBranchGraph {
  const paths = previewPaths(zh);
  const current = paths.find(path => path.leafId === active)?.leafId ?? paths.find(path => path.isActive)?.leafId ?? null;
  return {
    sessionId: "t1", activeLeafId: current, emptyBranchesFiltered: 0, supportsFineGrainedRewind: true,
    nodes: [{ id: "sync", messageId: "sync", parentId: null, kind: "user", label: zh ? "上游同步" : "Upstream sync",
      preview: paths[0]!.firstPrompt, branchCount: paths.length, createdAt: paths[0]!.lastActiveAt, onActivePath: true, lane: 0 },
      ...paths.map((path, lane) => ({ id: path.leafId!, messageId: path.leafId!, parentId: "sync", kind: "user" as const,
        label: path.firstPrompt, preview: path.firstPrompt, createdAt: path.lastActiveAt, onActivePath: path.leafId === current, branchCount: 1, lane }))],
  };
}

export function previewBranchGraph(now: number, zh: boolean): SessionBranchGraph {
  const at = (minutes: number) => new Date(now - minutes * MINUTE).toISOString();
  const n = (id: string, parentId: string | null, kind: SessionBranchGraph["nodes"][number]["kind"], label: string, preview: string, minutes: number, lane: number, active: boolean, extra: Partial<SessionBranchGraph["nodes"][number]> = {}): SessionBranchGraph["nodes"][number] => ({
    id, parentId, kind, messageId: `m-${id}`, label, preview, createdAt: at(minutes), onActivePath: active, lane, branchCount: 1, ...extra,
  });
  const nodes = [
    n("u1", null, "user", zh ? "你" : "You", zh ? "把 chat 模式的输入框改成行首也能用斜杠命令" : "Let slash commands work at the start of any composer line", 46, 0, true),
    n("a1", "u1", "assistantText", "Claude", zh ? "我先读 ChipComposer 和 editorDom，确认光标所在行的取法。" : "I'll read ChipComposer and editorDom first to see how the caret line is found.", 45, 0, true, { branchCount: 2, forkedSessionIds: ["sess_fork_first_line"] }),
    n("thought", "a1", "thinking", zh ? "思考" : "Thinking", zh ? "先确认草稿是否包含图片。" : "Check whether the draft includes images.", 45, 0, true, { blockIndex: 0 }),
    n("t1", "thought", "toolCall", "read", "src/composer/ChipComposer.tsx", 44, 0, true, { toolCallId: "call_read_1", toolName: "read", blockIndex: 1 }),
    n("t2", "t1", "toolCall", "edit", "src/composer/editorDom.ts", 41, 0, true, { toolCallId: "call_edit_2", toolName: "edit", blockIndex: 2, branchCount: 2 }),
    n("a2", "t2", "assistantText", "Claude", zh ? "已加入 lineSlashAtCaret，回车只执行命令并保留草稿。" : "Added lineSlashAtCaret; Enter runs the command and keeps the draft.", 38, 0, true),
    n("q1", "a2", "ask", "ask", zh ? "常用命令要排在最前面吗？" : "Should recent commands come first?", 37, 0, true, { hasAskForm: true }),
    n("u2", "q1", "user", zh ? "你" : "You", zh ? "要，按 7 天半衰期排序" : "Yes, rank them with a 7-day half-life", 35, 0, true),
    n("k1", "u2", "compaction", zh ? "压缩" : "Compaction", zh ? "上下文已压缩：保留 12 条，摘要 2.1k tokens" : "Context compacted: kept 12 entries, summary 2.1k tokens", 30, 0, true),
    n("u3", "a1", "user", zh ? "你" : "You", zh ? "换个思路：只在第一行支持" : "Different idea: only support the first line", 43, 1, false, { ownerSessionId: "sess_fork_first_line" }),
    n("a3", "u3", "assistantText", "Claude", zh ? "那样改动最小，但多行草稿里写的命令不会被识别。" : "That's the smallest change, but commands typed in multi-line drafts won't be recognized.", 42, 1, false, { ownerSessionId: "sess_fork_first_line" }),
    n("t3", "t2", "toolCall", "bash", "npx vitest run src/composer", 40, 2, false, { toolCallId: "call_bash_3", toolName: "bash", blockIndex: 3 }),
    n("a4", "t3", "assistantText", "Claude", zh ? "测试有 2 处失败，先回到修改前。" : "Two tests failed; going back to before the edit.", 39, 2, false),
  ];
  return { sessionId: "preview", activeLeafId: "k1", nodes, emptyBranchesFiltered: 1, supportsFineGrainedRewind: true };
}

export function previewBranchComparison(forkPointId: string, now: number, zh: boolean): SessionBranchComparison {
  const at = (minutes: number) => new Date(now - minutes * MINUTE).toISOString();
  if (forkPointId === "sync") return { forkPointId, branches: previewPaths(zh).map((path, i) => ({
    branchLeafId: path.leafId!, label: (zh ? "路径 " : "Path ") + (i + 1), firstPrompt: path.firstPrompt,
    createdAt: path.lastActiveAt, entries: [{ id: path.leafId!, role: "user", kind: "text", preview: path.firstPrompt }],
  })) };
  if (forkPointId === "t2") return {
    forkPointId,
    branches: [
      { branchLeafId: "k1", label: zh ? "当前分支" : "Current branch", firstPrompt: zh ? "把 chat 模式的输入框改成行首也能用斜杠命令" : "Let slash commands work at the start of any composer line", createdAt: at(38), entries: [
        { id: "a2", role: "assistant", kind: "text", preview: zh ? "已加入 lineSlashAtCaret，回车只执行命令并保留草稿。" : "Added lineSlashAtCaret; Enter runs the command and keeps the draft." },
        { id: "q1", role: "assistant", kind: "ask", preview: zh ? "常用命令要排在最前面吗？" : "Should recent commands come first?" },
        { id: "u2", role: "user", kind: "text", preview: zh ? "要，按 7 天半衰期排序" : "Yes, rank them with a 7-day half-life" },
      ] },
      { branchLeafId: "a4", label: zh ? "测试分支" : "Test branch", firstPrompt: zh ? "把 chat 模式的输入框改成行首也能用斜杠命令" : "Let slash commands work at the start of any composer line", createdAt: at(40), entries: [
        { id: "t3", role: "assistant", kind: "toolCall", toolName: "bash", preview: "npx vitest run src/composer", isError: true },
        { id: "a4", role: "assistant", kind: "text", preview: zh ? "测试有 2 处失败，先回到修改前。" : "Two tests failed; going back to before the edit." },
      ] },
    ],
  };
  return {
    forkPointId,
    branches: [
      { branchLeafId: "k1", label: zh ? "当前分支" : "Current branch", firstPrompt: zh ? "把 chat 模式的输入框改成行首也能用斜杠命令" : "Let slash commands work at the start of any composer line", createdAt: at(44), entries: [
        { id: "t1", role: "assistant", kind: "toolCall", toolName: "read", preview: "src/composer/ChipComposer.tsx" },
        { id: "t2", role: "assistant", kind: "toolCall", toolName: "edit", preview: "src/composer/editorDom.ts" },
        { id: "a2", role: "assistant", kind: "text", preview: zh ? "已加入 lineSlashAtCaret，回车只执行命令并保留草稿。" : "Added lineSlashAtCaret; Enter runs the command and keeps the draft." },
      ] },
      { branchLeafId: "a3", forkedSessionId: "sess_fork_first_line", label: zh ? "只支持第一行" : "First line only", firstPrompt: zh ? "换个思路：只在第一行支持" : "Different idea: only support the first line", createdAt: at(43), entries: [
        { id: "u3", role: "user", kind: "text", preview: zh ? "换个思路：只在第一行支持" : "Different idea: only support the first line" },
        { id: "a3", role: "assistant", kind: "text", preview: zh ? "那样改动最小，但多行草稿里写的命令不会被识别。" : "That's the smallest change, but commands typed in multi-line drafts won't be recognized." },
      ] },
    ],
  };
}

/** Seven days of sampling on a busy workspace: a few long stalls during big diffs. */
export function previewPerfReport(days: number, now: number): PerfSamplingReport {
  const buckets = Math.max(6, Math.min(30, days * 4));
  const span = (days * 24 * 60 * MINUTE) / buckets;
  const eventLoopStalls = Array.from({ length: buckets }, (_, index) => {
    const wave = Math.abs(Math.sin(index * 1.7)) * 120 + (index % 7 === 3 ? 640 : 0) + (index % 11 === 5 ? 320 : 0);
    const max = Math.round(40 + wave);
    return { bucketAt: new Date(now - (buckets - index) * span).toISOString(), maxLagMs: max, p95LagMs: Math.round(max * 0.42), stallCount: max > 300 ? 3 + (index % 4) : max > 140 ? 1 : 0 };
  });
  const totalStalls = eventLoopStalls.reduce((sum, bucket) => sum + bucket.stallCount, 0);
  return {
    enabled: true, days, sampleCount: buckets * 37,
    summary: { totalStalls, maxLagMs: Math.max(...eventLoopStalls.map(bucket => bucket.maxLagMs)), avgLagMs: 23.6 },
    cpuHotspots: [
      { name: "HastRenderer", module: "content/hastRenderer", selfMs: 4120, totalMs: 9800, share: 0.21 },
      { name: "compareChanges", module: "conversation/tools/inlineDiff", selfMs: 3310, totalMs: 4020, share: 0.17 },
      { name: "JSON.parse", module: "(native)", selfMs: 2150, totalMs: 2150, share: 0.11 },
      { name: "projectWorkTape", module: "studio-protocol/work-tape", selfMs: 980, totalMs: 1410, share: 0.05 },
      { name: "compute", module: "highlight/compute", selfMs: 760, totalMs: 2240, share: 0.04 },
    ],
    eventLoopStalls,
  };
}
