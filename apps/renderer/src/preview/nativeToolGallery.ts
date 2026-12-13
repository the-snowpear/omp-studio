import type { JsonValue } from "@omp-studio/client-contract";
import { isZh } from "../i18n";

import { demoPath } from "./demoPaths";
import { PREVIEW_COMPUTER_TOOL_MEDIA } from "./computerPreview";

/**
 * Preview-only copy of ver1 `D.nativeToolGallery` (scene 42).
 * Real mode must never import this.
 */
export function getNativeToolGallery(zh = isZh()): readonly { readonly [key: string]: JsonValue }[] {
  return [
    {
      kind: "think", name: "Think", status: "done", dur: "8s",
      preview: zh ? "先按 TUI 分型画每张展开卡，Plan 不再单独占一行。" : "Render each expanded card by TUI variant; Plan no longer occupies a separate row.",
      full: zh
        ? "### 展示结构\n\n对话只保留**文本块**和工具批次。\n\n- Thinking 进链，限高往上滚。\n- 每张工具卡对齐 OMP 原生 `renderer`。\n\n```ts\nconst fallback = [\"Args\", \"Output\"];\n```\n\n| 类型 | 展示 |\n| --- | --- |\n| 思考 | Markdown |\n| 未知工具 | Args + Output |"
        : "### Display structure\n\nConversation keeps **text blocks** and tool batches.\n\n- Thinking enters the chain and scrolls within its height cap.\n- Each tool card aligns with the native OMP `renderer`.\n\n```ts\nconst fallback = [\"Args\", \"Output\"];\n```\n\n| Kind | Display |\n| --- | --- |\n| Thinking | Markdown |\n| Unknown tool | Args + Output |",
    },
    {
      kind: "read", name: "Read", target: "src/tools/builtin-names.ts", status: "done", dur: "0.2s",
      lines: 67, encoding: "UTF-8", size: "1.8 KB", offset: 1,
      preview: ["export const BUILTIN_TOOL_NAMES = [", "\t\"read\",", "\t\"bash\",", "\t\"edit\",", "\t\"ast_grep\",", "\t\"write\",", "];"],
    },
    {
      kind: "write", name: "Write", target: "docs/UPSTREAM-SYNC.md", status: "done", dur: "1.8s",
      created: true, lines: 214, encoding: "UTF-8",
      preview: zh ? ["# 上游同步记录", "", "## graft 关联", "", "- git replace --graft"] : ["# Upstream sync notes", "", "## Graft linkage", "", "- git replace --graft"],
    },
    {
      kind: "edit", name: "Edit", target: "README.md", status: "done", dur: "0.6s",
      diff: [
        [" ", "46", "46", zh ? "- [更新日志](docs/CHANGELOG.md)" : "- [Changelog](docs/CHANGELOG.md)"],
        ["+", "", "47", zh ? "- [上游同步](docs/UPSTREAM-SYNC.md)" : "- [Upstream sync](docs/UPSTREAM-SYNC.md)"],
        [" ", "47", "48", zh ? "- [架构说明](docs/ARCH.md)" : "- [Architecture](docs/ARCH.md)"],
      ],
    },
    {
      kind: "bash", name: "Bash", target: "npm run typecheck", status: "done", dur: "11.2s",
      cmd: "npm ci && npm run typecheck", cwd: demoPath("omp-web"),
      resultData: { hasExecutionTrace: true, programChain: [
        { index: 0, program: "npm", command: "npm ci", status: "completed", durationMs: 7000, exitCode: 0 },
        { index: 1, program: "npm", command: "npm run typecheck", status: "completed", durationMs: 4200, exitCode: 0 },
      ] },
      output: [["> tsc --noEmit", "dim"], ["", ""], ["0 errors, 0 warnings", "ok"]], exit: 0,
      hasExecutionTrace: true,
      meta: { minimized: { filter: "tsc", inputBytes: 18240, outputBytes: 94, artifactId: "preview-typecheck-output" } },
    },
    {
      kind: "grep", name: "Grep", target: "UPSTREAM in *.md", status: "done", dur: "0.4s",
      pattern: "UPSTREAM", paths: "*.md", count: "2 matches · 2 files",
      matches: [
        { file: "docs/README.md", line: "12", text: zh ? "- [上游同步](docs/UPSTREAM-SYNC.md)" : "- [Upstream sync](docs/UPSTREAM-SYNC.md)" },
        { file: "README.md", line: "48", text: zh ? "详见 docs/UPSTREAM-SYNC.md" : "See docs/UPSTREAM-SYNC.md" },
      ],
    },
    {
      kind: "glob", name: "Glob", target: "src/tools/*.ts", status: "done", dur: "0.2s",
      pattern: "src/tools/*.ts",
      files: ["src/tools/read.ts", "src/tools/bash.ts", "src/tools/grep.ts", "src/tools/todo.ts"],
    },
    {
      kind: "ast_grep", name: "AST Grep", target: "console.log($MSG)", status: "done", dur: "0.7s",
      pattern: "console.log($MSG)", lang: "tsx", searched: 42,
      matches: [
        { file: "components/MermaidBlock.tsx", line: "88", text: "console.log(\"zoom\", scale)" },
        { file: "hooks/useCodeTheme.ts", line: "14", text: "console.log(theme)" },
      ],
    },
    {
      kind: "ast_edit", name: "AST Edit", target: "console.log($MSG) → void", status: "done", dur: "1.1s",
      pattern: "console.log($MSG)", rewrite: "() => {}", replacements: 2, filesChanged: 2,
      changes: [
        { file: "components/MermaidBlock.tsx", before: "console.log(\"zoom\", scale)", after: "" },
        { file: "hooks/useCodeTheme.ts", before: "console.log(theme)", after: "" },
      ],
    },
    {
      kind: "ask", name: "Ask", target: zh ? "是否一并修复这个类型错误？" : "Fix this type error as well?", status: "done", dur: "12s",
      question: zh ? "是否一并修复这个类型错误？" : "Fix this type error as well?",
      options: [
        { label: zh ? "修复它" : "Fix it", rec: true, selected: true },
        { label: zh ? "先不动，只记到文档" : "Leave it for now and document it" },
        { label: zh ? "让我自己改" : "Let me edit it myself" },
      ],
      answer: zh ? "修复它" : "Fix it",
      resultData: {
        answers: [{ name: "decision", question: zh ? "是否一并修复这个类型错误？" : "Fix this type error as well?", answer: zh ? "修复它" : "Fix it" }],
        notes: [{ name: "decision", option: zh ? "修复它" : "Fix it", text: zh ? "补一个回归测试。" : "Add a regression test." }],
      },
    },
    {
      kind: "debug", name: "Debug", target: "launch · omp-web", status: "done", dur: "3.4s",
      action: "launch", program: "bin/omp-web.js",
      snapshot: "paused at MermaidBlock.tsx:147",
      output: ["Debugger attached", "Breakpoint hit: TS2322 site"],
    },
    {
      kind: "eval", name: "Eval", target: "javascript", status: "done", dur: "0.8s",
      lang: "javascript",
      cells: [{ code: "print(await completion('Check the theme').attempts())", stdout: "{\"attempts\":[{\"model\":\"primary\",\"outcome\":\"failed\"},{\"model\":\"fallback\",\"outcome\":\"succeeded\"}]}", status: "ok",
        statusEvents: [{ op: "kernel_restart", runtime: "JS", stateLost: true }],
        views: [{ text: "{\"attempts\":[{\"model\":\"primary\",\"outcome\":\"failed\"},{\"model\":\"fallback\",\"outcome\":\"succeeded\"}]}", view: { kind: "json", value: { attempts: [{ model: "primary", outcome: "failed" }, { model: "fallback", outcome: "succeeded" }] } } }],
      }],
    },
    {
      kind: "github", name: "GitHub", target: "pr view #812", status: "done", dur: "1.4s",
      op: "pr_view", repo: "agegr/pi-web", pr: 812,
      output: { title: "v0.8.1 DirectoryPicker", state: "merged", user: "agegr" },
    },
    {
      kind: "lsp", name: "LSP", target: "diagnostics · MermaidBlock.tsx", status: "done", dur: "0.5s",
      action: "diagnostics",
      diagnostics: [
        { sev: "error", file: "components/MermaidBlock.tsx", line: 147, msg: "Type 'string' is not assignable to type 'MermaidTheme'." },
        { sev: "warning", file: "lib/rpc.ts", line: 40, msg: "Unused parameter ctx" },
      ],
    },
    {
      kind: "inspect_image", name: "Inspect", target: "docs/mermaid-zoom.png", status: "done", dur: "2.6s",
      question: zh ? "全屏拖拽有没有惯性？" : "Does fullscreen pan have inertia?", mime: "image/png", model: "gemini-3.6-flash",
      answer: zh ? "截图里松手后画布立即停下，没有惯性滑动。" : "The canvas stops immediately after release in the screenshot with no coasting.",
    },
    {
      kind: "browser", name: "Browser", target: "run · waitForSelector", status: "done", dur: "1.9s",
      action: "run", tab: "omp-web", nativeWindowIds: ["w17"], url: "http://127.0.0.1:30141",
      code: "await page.waitForSelector(\".mermaid\")",
      output: "ok · 1 node",
    },
    {
      kind: "computer", name: "Computer", target: "target frame", status: "done", dur: "4.2s",
      code: "const frame = await computer.screenshot()", shots: 1,
      output: "Captured the target window. No input was sent.",
      media: PREVIEW_COMPUTER_TOOL_MEDIA,
    },
    {
      kind: "eval", name: "Eval", target: "Computer · target frame", status: "done", dur: "1.1s", lang: "javascript",
      cells: [{ code: "await computer.screenshot()", stdout: "Captured the target window.", status: "completed" }],
      media: PREVIEW_COMPUTER_TOOL_MEDIA,
    },
    {
      kind: "checkpoint", name: "Checkpoint", target: zh ? "调查 Mermaid 类型错误前" : "Before investigating Mermaid type error", status: "done", dur: "0.9s",
      goal: zh ? "调查 Mermaid 类型错误前" : "Before investigating Mermaid type error", sha: "c12f9a1",
      args: { goal: zh ? "调查 Mermaid 类型错误前" : "Before investigating Mermaid type error" },
      output: "checkpoint c12f9a1 created",
    },
    {
      kind: "rewind", name: "Rewind", target: "c12f9a1", status: "done", dur: "1.3s",
      report: zh ? "类型修复已验证，工作区回到 checkpoint。" : "Type fix verified; workspace rewound to checkpoint.",
      args: { checkpoint: "c12f9a1" },
      output: "restored 3 files",
    },
    {
      kind: "security_scan", name: "Security Scan", target: "workspace", status: "done", dur: "6.8s",
      action: "scan",
      args: { action: "scan", target: "workspace" },
      output: { findings: 0, scanners: ["omp", "codex"] },
    },
    {
      kind: "task", name: "Task", status: "done", dur: "42s",
      spawn: {
        agent: "scout",
        isolated: true,
        context: zh
          ? "# Goal\n并行调研上游 v0.8.1 变更，确认依赖、文档要点与 Mermaid 全屏缩放。不需要交付完整文档。\n\n# Constraints\n- 只读调研，不要编辑、新建或删除任何文件\n- 不要跑 build、test、lint、formatter 或其它重命令\n- 核对 Preview 后可用 `sleep 45` 把总时长凑到约一分钟\n- 最终只交一段看过什么的摘要"
          : "# Goal\nInvestigate upstream v0.8.1 changes in parallel to confirm dependencies, release highlights, and Mermaid fullscreen zoom. Full documentation is not required.\n\n# Constraints\n- Read-only investigation; do not create, edit, or delete files\n- Do not run build, test, lint, formatter, or other heavy commands\n- After checking Preview, you may pad total duration to roughly one minute\n- Return only a short summary of findings",
        tasks: [
          { name: "deps", agent: "scout", task: zh ? "审计 @earendil-works/pi-* 0.82.1 变更" : "Audit @earendil-works/pi-* 0.82.1 changes" },
          { name: "docs", agent: "scout", task: zh ? "提取 v0.8.1 Release Notes 要点" : "Extract key takeaways from v0.8.1 Release Notes" },
          { name: "preview", agent: "scout", task: zh ? "核对 Mermaid 全屏缩放" : "Verify Mermaid fullscreen zoom" },
        ],
      },
      agents: [
        {
          id: "agent-019fcb01",
          name: "deps", status: "done", activity: "done", dur: "38s",
          resolvedModel: "gemini-3.6-flash", thinking: "max",
          tokens: "12.6k", tools: 8, requests: 4, cost: zh ? "¥ 0.51" : "$ 0.51", files: 6,
          lastTool: "Grep · \"pi-core\" in lockfile",
        },
        {
          id: "agent-019fc9d2",
          name: "docs", status: "done", activity: "done", dur: "41s",
          resolvedModel: "claude-sonnet-4.5", thinking: "high",
          tokens: "9.8k", tools: 5, requests: 3, cost: zh ? "¥ 0.36" : "$ 0.36", files: 2,
          lastTool: "Web Search · v0.8.1 notes",
        },
        {
          id: "agent-019fcb17",
          name: "preview", status: "running", activity: "tool", dur: "9s",
          resolvedModel: "gemini-3.6-flash", thinking: "max",
          tokens: "5.1k", tools: 3, requests: 2, cost: zh ? "¥ 0.18" : "$ 0.18",
          currentTool: { name: "Browser", args: "waitForSelector" },
          lastTool: "Browser · waitForSelector",
        },
      ],
    },
    {
      kind: "hub", name: "Hub", target: "IRC ➤ #omp", status: "done", dur: "0.4s",
      hubKind: "irc", to: "#omp", text: zh ? "typecheck 已通过" : "typecheck passed", receipt: "delivered",
    },
    {
      kind: "todo", name: "Todo", target: zh ? "update phase 验证" : "update phase Verification", status: "done", dur: "0.1s",
      op: "done",
      phases: [
        {
          name: zh ? "文档" : "Docs",
          tasks: [
            { content: zh ? "阅读 docs 与 package.json" : "Read docs and package.json", status: "completed" },
            { content: zh ? "写 UPSTREAM-SYNC.md" : "Write UPSTREAM-SYNC.md", status: "completed" },
          ],
        },
        {
          name: zh ? "验证" : "Verification",
          tasks: [
            { content: "typecheck / lint", status: "in_progress" },
            { content: zh ? "Preview 缩放" : "Preview zoom", status: "pending" },
          ],
        },
      ],
    },
    {
      kind: "web_search", name: "Web Search", target: "mermaid pan inertia", status: "done", dur: "2.2s",
      query: "mermaid fullscreen pan inertia", provider: "exa", sources: 2,
      answer: zh ? "大图平移普遍提供释放惯性。" : "Large canvas panning commonly includes release inertia.",
      cites: [
        { title: "d3-zoom inertia notes", url: "github.com/d3" },
        { title: "panzoom README", url: "github.com/anvaka" },
      ],
    },
    {
      kind: "retain", name: "Retain", status: "done", dur: "0.3s",
      stored: 2, items: zh ? ["omp-web 会话目录是 ~/.omp/agent/sessions/", "代码主题走 useCodeTheme"] : ["omp-web session dir is ~/.omp/agent/sessions/", "Code theme uses useCodeTheme"],
    },
    {
      kind: "recall", name: "Recall", target: zh ? "omp-web 路径适配" : "omp-web path adaptation", status: "done", dur: "0.4s",
      query: zh ? "omp-web 路径适配" : "omp-web path adaptation", count: 1,
      excerpts: [zh ? "会话、models.json、config.yml 都在 ~/.omp/agent/ 下，不要写回 pi-web 路径。" : "Sessions, models.json, and config.yml live under ~/.omp/agent/; do not write back pi-web paths."],
    },
    {
      kind: "reflect", name: "Reflect", target: zh ? "这次同步该保留什么？" : "What should this sync preserve?", status: "done", dur: "0.6s",
      query: zh ? "这次同步该保留什么？" : "What should this sync preserve?",
      answer: zh ? "保留包名、CLI 名、~/.omp/agent/ 路径和 useCodeTheme；吸纳 DirectoryPicker 与 loopback 监听。" : "Preserve package names, CLI name, ~/.omp/agent/ paths, and useCodeTheme; adopt DirectoryPicker and loopback listener.",
    },
    {
      kind: "memory_edit", name: "Memory Edit", target: "update mem_02", status: "done", dur: "0.2s",
      args: { op: "update", id: "mem_02" },
      output: "updated mem_02",
    },
    {
      kind: "learn", name: "Learn", target: zh ? "graft 后再走 3-way merge" : "Run 3-way merge after graft", status: "done", dur: "0.3s",
      args: { memory: zh ? "graft 后再走 3-way merge" : "Run 3-way merge after graft", skill: "upstream-sync" },
      output: "lesson stored · skill upstream-sync queued",
    },
    {
      kind: "manage_skill", name: "Manage Skill", target: "create upstream-sync", status: "done", dur: "0.5s",
      args: { action: "create", name: "upstream-sync" },
      output: "skill created at .omp/skills/upstream-sync/SKILL.md",
    },
    {
      kind: "yield", name: "Submit Result", target: "type: result", status: "done", dur: "0.1s",
      args: { type: "result" },
      output: { summary: zh ? "v0.8.1 同步完成" : "v0.8.1 sync complete", files: 4 },
    },
    {
      kind: "goal", name: "Goal", target: "create", status: "done", dur: "0.2s",
      op: "create", objective: zh ? "把上游同步过程写成可复查文档" : "Write upstream sync procedure as reviewable documentation",
      budget: "200k tokens · 30m", statusLabel: "active",
    },
    {
      kind: "generate_image", name: "GenerateImage", target: zh ? "graft 演进链示意" : "Graft history diagram", status: "done", dur: "5.1s",
      subject: zh ? "git replace --graft 把 omp-web 接到 pi-web v0.8.0" : "Connect omp-web onto pi-web v0.8.0 via git replace --graft",
      images: 1, output: "image attached · 1024×576",
    },
    {
      kind: "tts", name: "Speech Generation", target: "out/sync-done.wav", status: "done", dur: "2.8s",
      args: { text: zh ? "同步完成" : "Sync completed", output_path: "out/sync-done.wav", voice_id: "af_heart" },
      output: "wrote 248 KB wav · Phonon 31M",
    },
    {
      kind: "vibe", name: "Vibe Wait", target: "wait · preview-bot", status: "done", dur: "9.4s",
      vibeOp: "wait",
      sessions: [
        { id: "preview-bot", status: "done", tool: "browser", elapsed: "8.1s" },
        { id: "types-bot", status: "done", tool: "bash", elapsed: "11.2s" },
      ],
    },
    {
      kind: "mcp", name: "github.get_release", target: "MCP · github", status: "done", dur: "0.8s",
      args: "{ \"repo\": \"agegr/pi-web\", \"tag\": \"v0.8.1\" }",
      output: "{ \"name\": \"v0.8.1\", \"assets\": 3, \"published\": \"2026-08-02\" }",
    },
    {
      kind: "resolve", name: "Resolve", target: "Accept ast_edit preview", status: "done", dur: "0.2s",
      action: "accept", reason: zh ? "两处 console.log 都是调试残留" : "Both console.log calls are debug leftovers",
    },
  ];
}

export const NATIVE_TOOL_GALLERY: readonly { readonly [key: string]: JsonValue }[] = getNativeToolGallery();
