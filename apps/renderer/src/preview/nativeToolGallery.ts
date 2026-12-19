import { projectToolResultCore, type ConversationContentBlock, type JsonValue, type StreamingToolArgsPreview } from "@omp-studio/studio-protocol";
import { PREVIEW_COMPUTER_TOOL_MEDIA } from "./computerPreview";
import { demoPath } from "./demoPaths";

/** A generation sample belongs to the live demo only, never to a transcript. */
export const previewEditArguments: StreamingToolArgsPreview = {
  key: "input",
  targetPath: "src/index.ts",
  text: [
    "*** Begin Patch",
    "*** Update File: src/index.ts",
    "@@",
    '-export const port: number = "30141";',
    "+export const port: number = 30141;",
  ].join("\n"),
};

export type NativeToolSample = {
  readonly kind: string;
  readonly name: string;
  readonly args: Readonly<Record<string, JsonValue>>;
  readonly details: JsonValue;
  readonly output: string;
  readonly isError: boolean;
  readonly images: readonly JsonValue[];
};

/** Only the preview renderer calls this builder. Use the same public projection
 * as history, including its one media slot and MCP guarantees. No execution
 * evidence can be supplied by a fixture. */
export function nativeToolBlocks(sample: NativeToolSample, toolCallId: string): ConversationContentBlock[] {
  const { name: toolName, args, details, output, isError, images } = sample;
  const content = [{ type: "text", text: output }, ...images];
  const result = projectToolResultCore({ toolName, toolCallId, content, details, isError }, toolCallId, { args });
  return [
    { type: "toolCall", toolName, toolCallId, arguments: args, ...(result.toolProjection && { toolProjection: result.toolProjection }) },
    result,
  ];
}

function sample(kind: string, args: NativeToolSample["args"], details: JsonValue, output = "", options: {
  name?: string; isError?: boolean; images?: readonly JsonValue[];
} = {}): NativeToolSample {
  return { kind, name: options.name ?? kind, args, details, output, isError: options.isError ?? false, images: options.images ?? [] };
}

/** OMP 19.5.0 tool calls from a single project story. Keep user content and
 * result details in separate structures, as they are on the Bridge. */
export function getNativeToolGallery(zh: boolean): readonly NativeToolSample[] {
  const path = "components/MermaidBlock.tsx";
  const cwd = demoPath("omp-web");
  const title = zh ? "图表主题切换" : "Diagram theme switching";
  const thought = zh
    ? "### 展示结构\n\n先核对图表的**主题类型**，再检查亮色与暗色下的 `MermaidTheme`。"
    : "### Display structure\n\nCheck the **theme type** and verify `MermaidTheme` in both light and dark mode.";
  const output = zh ? "检查通过" : "Checks passed";
  const command = "npm ci && npm run typecheck";
  const read = "export const getCodeTheme = (): MermaidTheme => {\n  …\n  return theme;\n};";
  const docs = "docs/UPSTREAM-SYNC.md";
  const ast = { totalReplacements: 1, filesTouched: 1, filesSearched: 42, applied: false, limitReached: false,
    fileReplacements: [{ path, count: 1 }], displayContent: "# components/\n## MermaidBlock.tsx\n-147│const theme: string = getCodeTheme();\n+147│const theme: MermaidTheme = getCodeTheme();" };
  const question = zh ? "是否同步更新文档？" : "Update the documentation too?";
  const answer = zh ? "更新文档" : "Update docs";
  const repo = "studio/omp-web";
  const task = zh ? "核对主题切换后的图表样式" : "Check chart styling after a theme switch";
  const note = zh ? "切换主题后重新绘制图表。" : "Render charts again after a theme change.";
  const agent = "theme-check";
  const watch = { id: "preview-ui", type: "task", status: "completed", label: title, durationMs: 984, resultText: output, exitCode: 0 };
  const changes = { files: [path, docs], checks: 14 };
  const pin = "2026-08-15T06:02:00.000Z";
  const url = "https://mermaid.js.org/config/theming.html";
  const config = "cfg://theme";
  const stage = zh ? "验证" : "Verification";
  const goals = { id: "review", objective: task, status: "complete", tokenBudget: 16000, tokensUsed: 3900, timeUsedSeconds: 49,
    createdAt: 1786773720000, updatedAt: 1786773769000 };
  return [
    sample("think", { thoughts: thought }, {}, thought),
    sample("read", { path: "hooks/useCodeTheme.ts:1-2,41-42" }, {
      resolvedPath: "hooks/useCodeTheme.ts", fileSize: 1840, totalLines: 42, rowPrefixes: true,
      displayContent: { text: read, startLine: 1, lineNumbers: [1, null, 41, 42] },
      summary: { lines: 42, elidedSpans: 1, elidedLines: 38 },
    }, read),
    sample("write", { path: docs, content: "# " + title + "\n\n" + note }, { resolvedPath: docs }, output),
    sample("edit", { input: "*** Begin Patch\n*** Update File: " + path + "\n@@\n-const theme: string = getCodeTheme();\n+const theme: MermaidTheme = getCodeTheme();\n*** End Patch" },
      { diff: "", perFileResults: [
        { path, op: "update", diff: " 146│useEffect(() => {\n-147│  const theme: string = getCodeTheme();\n+147│  const theme: MermaidTheme = getCodeTheme();\n 148│  draw(theme);" },
        { sourcePath: "theme/old.ts", path: "theme/current.ts", move: "theme/current.ts", op: "update", diff: "" },
        { path: "hooks/useCodeTheme.ts", isError: true, diff: "", displayErrorText: zh ? "源文件已更新，未能匹配原行。" : "The source changed. Original lines no longer match." },
      ], diagnostics: { server: "typescript", summary: zh ? "1 条警告" : "1 warning", errored: false,
        messages: [path + ":148:3 [warning] Missing dependency 'theme'"] } }, "", { isError: true }),
    sample("bash", { command }, {
      cwd, wallTimeMs: 11200, hasExecutionTrace: true, programChain: [
        { index: 0, program: "npm", command: "npm ci", status: "completed", durationMs: 7000, exitCode: 0 },
        { index: 1, program: "npm", command: "npm run typecheck", status: "completed", durationMs: 4200, exitCode: 0 },
      ], meta: { minimized: { filter: "tsc", inputBytes: 18240, outputBytes: 94, artifactId: "preview-typecheck-output" } },
    }, "> tsc --noEmit\n\n0 errors, 0 warnings"),
    sample("grep", { pattern: "UPSTREAM", path: "*.md" }, {
      cwd, scopePath: "*.md", matchCount: 2, fileCount: 2, fileMatches: [{ path: "docs/README.md", count: 1 }, { path: "README.md", count: 1 }],
      displayContent: "# docs/\n## README.md\n*12│- [" + title + "](UPSTREAM-SYNC.md)\n\n# README.md\n*48│" + docs,
    }, docs),
    sample("glob", { path: "hooks/*.ts" }, { fileCount: 3, files: ["hooks/useCodeTheme.ts", "hooks/useTheme.ts", "hooks/useScale.ts"], cwd }),
    sample("ast_grep", { pat: "draw($THEME)", lang: "tsx" }, {
      matchCount: 1, fileCount: 1, filesSearched: 42, limitReached: false, displayContent: "# " + path + "\n*148│  draw(theme);",
    }),
    sample("ast_edit", { pat: "const theme: string = $A", rewrite: "const theme: MermaidTheme = $A", lang: "tsx" }, ast),
    sample("resolve", { reason: title }, { action: "apply", reason: title, label: path, sourceToolName: "ast_edit", sourceResultDetails: { ...ast, applied: true } }, output),
    sample("reject", { reason: note }, { action: "discard", reason: note, sourceToolName: "ast_edit", label: docs }),
    sample("find", { query: task }, { query: task, keywords: ["theme"], threshold: 0.8, coverage: "partial", elapsedMs: 123,
      timeout: { verified: 6, passages: 8 }, cwd, hits: [{ rel: path, contentScore: 0.96, linesSeen: 160, truncated: false,
        ranges: [{ start: 147, end: 148, p: 0.96, snippet: "const theme: MermaidTheme = getCodeTheme();" }] }],
      stats: { listed: 42, requests: 3, failed: 0, unanswered: 0, judged: 42, filesRead: 8, filesVerified: 6, fileBytes: 8192,
        inputTokens: 3500, outputTokens: 472, cost: 0, apiMs: 80, windowsJudged: 8, windowsPruned: 0, mapCards: 8, failures: [] } }),
    sample("ask", { html: "<form><label>" + question + "</label></form>" },
      { answers: [{ name: "docs", question, answer }], notes: [{ name: "docs", option: answer, text: note }] }, answer),
    sample("debug", { action: "stack" }, { action: "stack", success: true, snapshot: {
      id: "render", adapter: "node", status: "stopped", cwd, program: "scripts/preview.ts", frameName: "draw",
      stopReason: "breakpoint", source: { path }, line: 148, column: 3, needsConfigurationDone: false,
    } }, "draw(theme)"),
    sample("eval", { language: "js", cells: [{ code: "console.log(7 * 6)" }] }, {
      language: "js", languages: ["js"], cells: [{ index: 0, code: "console.log(7 * 6)", output: "42", status: "complete", durationMs: 35 }],
    }, "42"),
    sample("lsp", { action: "references", file: path }, { serverName: "typescript", action: "references",
      success: true, request: { file: path, line: 147, action: "references" } }, "hooks/useCodeTheme.ts:41:3 · getCodeTheme"),
    sample("documentation", { path: "omp://tools/read" }, {}, "## Read\n\n" + (zh ? "可按行范围读取文件。" : "Read a range of lines."), { name: "read" }),
    sample("config", { path: config }, { cfg: { path: "theme", count: 3, modified: 1 } }, "theme = system", { name: "read" }),
    sample("process", { path: "proc://preview-ui" }, { proc: { job: watch, log: "14 tests passed" } }, output, { name: "read" }),
    sample("agent_message", { path: "agent://" + agent, content: task }, { touchesNoFiles: true, message: { op: "send", to: agent, toLabel: agent } }, output, { name: "write" }),
    sample("task", { agent: "scout", name: agent, task }, { projectAgentsDir: null, totalDurationMs: 4200, results: [{
      index: 0, id: agent, agent: "scout", agentSource: "bundled", task, exitCode: 0, output, stderr: "", truncated: false,
      durationMs: 4200, tokens: 1296, requests: 3, taskSteps: { prompts: [task, note], sent: 2, completed: 2, phase: "completed" },
      structuredOutput: { source: "caller", mode: "strict", status: "valid", data: changes },
    }] }, output),
    sample("wait", { ids: [watch.id] }, { op: "wait", jobs: [watch], hasNewOutput: true }, output),
    sample("hub", { op: "status" }, { jobs: [watch] }, output),
    sample("vibe", { sessions: [agent] }, { op: "wait", screens: [{ id: agent, cli: "fast", state: "idle", turns: 2, queued: 0,
      trace: ["read " + path], outputTail: [output], lastActivityAt: 1786773769000 }],
      wait: { settled: [{ id: agent, jobId: watch.id, status: "completed" }], stillRunning: [], timedOut: false } }, output, { name: "vibe_wait" }),
    sample("github", { op: "checkout", repo, pr: 812 }, { repo, branch: "theme-fix", checkouts: [{
      prNumber: 812, branch: "theme-fix", worktreePath: cwd, remote: "origin", remoteBranch: "theme-fix", reused: true,
    }] }, "### #812 · " + title + "\n\n" + note),
    sample("gitlab", { op: "pipeline_watch", repo }, { repo, pipelineId: 217, status: "failed", failedJobs: ["typecheck"] },
      "### !47 · " + title + "\n\n`typecheck`", { isError: true }),
    sample("mcp", { repo, branch: "theme-fix" }, { serverName: "team_tools", mcpToolName: "review_status",
      rawContent: [{ type: "text", text: JSON.stringify(changes) }], structuredContent: changes },
      JSON.stringify(changes), { name: "mcp__team_tools_review_status" }),
    sample("retain", { items: [{ content: note, context: repo }] }, { count: 1 }, output),
    sample("recall", { query: title }, {}, "**" + title + "**\n\n" + note),
    sample("reflect", { query: task }, {}, "### " + title + "\n\n" + note),
    sample("memory_edit", { op: "update", id: "theme-note", content: note }, { status: "updated", bank: "project" }, output),
    sample("learn", { memory: note, context: title }, {}, output),
    sample("goal", { op: "complete" }, { op: "complete", goal: goals, remainingTokens: 12100, completionBudgetReport: "3,900 / 16,000 tokens" }, output),
    sample("todo", { op: "view" }, { op: "view", storage: "session", phases: [{
      name: stage, tasks: [{ content: task, status: "completed", details: note, notes: [output] }],
    }] }, output),
    sample("propose", { title, plan: note }, { planContent: "## " + title + "\n\n" + note }, "Plan ready for review."),
    sample("web_search", { query: "mermaid theme configuration" }, { provider: "web", response: {
      sources: [{ title: "Mermaid · Theme configuration", url }], answer: note,
    } }, note),
    sample("browser", { action: "run", code: "return document.title" }, { action: "run", name: "docs",
      url, browser: "chromium", viewport: { width: 1280, height: 800 }, value: "Theme configuration" }, "Theme configuration"),
    sample("computer", { action: "capabilities" }, { backend: "win32", readOnly: true, capturePermission: "granted",
      inputPermission: "denied", axPermission: "granted", screenshots: [], value: { title: "OMP Studio" } },
      "OMP Studio", { images: PREVIEW_COMPUTER_TOOL_MEDIA }),
    sample("inspect_image", { path: "docs/chart.png", question }, {}, note),
    sample("generate_image", { prompt: title }, {}, "docs/chart.png"),
    sample("tts", { text: output, output_path: "out/check.wav" }, { bytes: 34520, voiceId: "alloy", codec: "wav", backend: "openai-speech" }, "out/check.wav"),
    sample("checkpoint", { goal: task }, { goal: task, startedAt: pin }, output),
    sample("rewind", { report: note }, { report: note, rewound: true }, note),
    sample("context_notes", { text: note }, { entryId: "theme", text: note, bytes: new TextEncoder().encode(note).byteLength }, output),
    sample("new_context", {}, { requested: true }, output),
    sample("security_scan", { action: "status" }, { action: "status", plan: { id: "scan", fingerprint: "3dfe27" } }, output),
    sample("manage_skill", { action: "update", name: "theme-check" }, { action: "update", name: "theme-check" }, output),
    sample("yield", { result: changes }, changes, output),
    sample("report_issue", { title, category: "renderer" }, { recorded: true }, output),
  ];
}
