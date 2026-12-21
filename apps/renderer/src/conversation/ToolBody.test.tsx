import { TranscriptContentProvider } from "../content/TranscriptContent";
import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { flushHighlightWorker, installHighlightWorker } from "../test/highlightWorker";
import { ToolBody } from "./ToolBody";
import { TOOL_ROWS_MAX } from "./tools/primitives";
import { InternalResourceRouter } from "../content/resourceRoutes";
import { CHUNK_LINES } from "./textChunks";
import { I18nProvider } from "../i18n";
import { PreviewSurface } from "../preview/PreviewContext";
import type { ToolView } from "./conversationViewModel";
import { ChangesPanel } from "./ChangesPanel";
import { TurnDiffCard } from "./TurnDiffCard";
import { buildChangesDockMeter } from "./ChangesDockMeter";
import { chainItemDetail, toolTarget } from "./tools/batchMeta";
import { collectAgents } from "./subagentMeta";
import { collectTurnFileChanges } from "./turnChanges";
import { resolveToolTextOutput } from "./tools/envelope";
import { sessionFileDiffs } from "./sessionDiff";

beforeEach(installHighlightWorker);
afterEach(cleanup);

it.each(["bash", "eval"])("shows %s landed files on a failed nested call and switches zh/en without losing their identity", toolName => {
  const tool: ToolView = { toolCallId: "shell-child", parentToolCallId: "parent", toolName, status: "failed", result: {
    type: "toolResult", toolCallId: "shell-child", isError: true, data: { changes: [
      { tool: "write", mode: "execute", exitCode: 0, args: { path: "src/new.ts", content: "landed content" }, inner: { resolvedPath: "src/new.ts" } },
      { tool: "edit", mode: "execute", exitCode: 0, args: { path: "src/gone.ts", op: "delete" }, inner: { path: "src/gone.ts", op: "delete", diff: "", diffOmitted: true } },
    ] },
  } };
  const surface = (language: "zh" | "en") => <I18nProvider forcedLanguage={language}><ToolBody tool={tool} /></I18nProvider>;
  const view = render(surface("zh"));
  expect(view.getByLabelText("已落盘的文件变更")).toBeTruthy();
  expect(view.container.textContent).toContain("删除");
  const file = view.container.querySelector('[data-tool-call-id="shell-child"]');
  expect(file?.getAttribute("data-parent-tool-call-id")).toBe("parent");
  view.rerender(surface("en"));
  expect(view.getByLabelText("Applied file changes")).toBeTruthy();
  expect(view.container.textContent).toContain("Deleted");
  expect(view.container.textContent).toContain("landed content");
  expect(view.container.querySelector('[data-tool-call-id="shell-child"]')).toBe(file);
  view.rerender(surface("zh"));
  expect(view.getByLabelText("已落盘的文件变更")).toBeTruthy();
  view.unmount();

  const segments = [{ type: "batch" as const, key: "files", tools: [tool] }];
  const files = collectTurnFileChanges(segments);
  const diffs = sessionFileDiffs(segments);
  const review = render(<I18nProvider forcedLanguage="en"><ChangesPanel turns={[]} turnId="last" onTurnChange={() => {}} files={files.map(change => ({ file: change.path, add: change.add, del: change.del, ...diffs.get(change.path)! }))} expanded={new Set(files.map(change => change.path))} onToggle={() => {}} split={false} onSplit={() => {}} /><TurnDiffCard files={files} defaultOpen /></I18nProvider>);
  expect(review.container.textContent).toContain("The file was deleted");
  expect(review.container.textContent).toContain("Partial");
  expect(review.container.querySelector('[data-tool-call-id="shell-child"]')?.getAttribute("data-parent-tool-call-id")).toBe("parent");
  const meter = buildChangesDockMeter({ files, preview: false, marks: true, zh: false });
  expect(meter.label).toContain("Partial");
  expect(meter.detail).toContain("src/gone.ts · Deleted");
  review.unmount();
});

it.each([
  'Tool "eval" is blocked by tool policy.\nReason: Use a direct shell invocation.\n(Suggested tool: `bash`)',
  'Tool "eval" is blocked by tool policy.\nReason: Use a direct shell invocation.\nUse the `bash` tool instead.',
])("distinguishes tool-policy redirects from a user refusal and follows zh/en hot switching", output => {
  const tool: ToolView = { toolCallId: "redirect", toolName: "eval", status: "failed", result: {
    type: "toolResult", toolCallId: "redirect", toolName: "eval", isError: true, output,
  } };
  const view = render(<I18nProvider forcedLanguage="zh"><ToolBody tool={tool} /></I18nProvider>);
  expect(view.getByRole("status", { name: "规则建议改用" }).textContent).toContain("bash");
  expect(view.container.textContent).toContain("Use a direct shell invocation.");
  expect(view.container.querySelector(".tc-user-refusal")).toBeNull();
  view.rerender(<I18nProvider forcedLanguage="en"><ToolBody tool={tool} /></I18nProvider>);
  expect(view.getByRole("status", { name: "Redirected by tool rule" }).textContent).toContain("bash");
  view.rerender(<I18nProvider forcedLanguage="zh"><ToolBody tool={tool} /></I18nProvider>);
  expect(view.getByRole("status", { name: "规则建议改用" })).toBeTruthy();
});

it("keeps user refusal styling distinct and sends internal citations to the Runtime resource viewer", () => {
  const refused: ToolView = { toolCallId: "refused", toolName: "bash", status: "failed", output: "Denied by user" };
  const view = render(<I18nProvider forcedLanguage="zh"><ToolBody tool={refused} /></I18nProvider>);
  expect(view.container.querySelector(".tc-user-refusal")?.textContent).toBe("已由用户拒绝");
  expect(view.container.querySelector(".tc-policy-notice")).toBeNull();
  view.unmount();

  const open = vi.fn(), openUrl = vi.fn();
  (globalThis as unknown as { ompStudioChrome?: { openUrl: typeof openUrl } }).ompStudioChrome = { openUrl };
  const cited: ToolView = { toolCallId: "internal-cite", toolName: "web_search", status: "succeeded", result: {
    type: "toolResult", toolCallId: "internal-cite", toolName: "web_search", isError: false,
    data: { response: { sources: [{ title: "Commit", url: "git://commit/abcdef123456" }] } },
  } };
  const citation = render(<I18nProvider forcedLanguage="en"><InternalResourceRouter.Provider value={{ preview: false, read: open }}><ToolBody tool={cited} /></InternalResourceRouter.Provider></I18nProvider>);
  fireEvent.click(citation.getByRole("button", { name: "Commit" }));
  expect(open).toHaveBeenCalledWith("git://commit/abcdef123456");
  expect(openUrl).not.toHaveBeenCalled();
  delete (globalThis as unknown as { ompStudioChrome?: unknown }).ompStudioChrome;
});

describe("ToolBody: natural-language Markdown", () => {
  const markdown = "## Findings\n\n**Ready** with `foo_bar`.\n\n- Inspect\n- Verify\n\n```ts\nconst ok = true;\n```\n\n| Step | Result |\n| --- | --- |\n| Test | Pass |";
  const answerTool = (toolName: string, field = "answer", text = markdown): ToolView => ({
    toolCallId: "prose", toolName, status: "succeeded",
    result: { type: "toolResult", toolCallId: "prose", isError: false, data: { [field]: text } },
  });

  it.each([
    ["web_search", "answer"], ["web", "answer"], ["inspect_image", "answer"],
    ["reflect", "answer"], ["goal", "objective"], ["goal", "report"],
  ])("renders %s %s as structured Markdown inside tc-answer", (name, field) => {
    const { container } = render(<ToolBody tool={answerTool(name, field)} />);
    const answer = container.querySelector(".tc-answer")!;
    expect(answer.querySelector("h2")?.textContent).toBe("Findings");
    expect(answer.querySelector("strong")?.textContent).toBe("Ready");
    expect(answer.querySelector("code.chip-code")?.textContent).toBe("foo_bar");
    expect(answer.querySelectorAll("li")).toHaveLength(2);
    expect(answer.querySelector("pre code")?.textContent).toContain("const ok = true;");
    expect(answer.querySelector("table")?.textContent).toContain("Pass");
    expect(answer.textContent).not.toMatch(/\*\*|`/);
  });

  it.each(["output", "preview", "tool.output"])("renders omp:// documentation from %s with its path", (source) => {
    const tool: ToolView = {
      toolCallId: "doc", toolName: "read", status: "succeeded", arguments: { path: "omp://tools" },
      ...(source === "tool.output" ? { output: markdown } : {}),
      result: { type: "toolResult", toolCallId: "doc", isError: false,
        data: source === "output" ? { output: markdown, preview: "stale preview" } : source === "preview" ? { preview: markdown.split("\n") } : {} },
    };
    const { container } = render(<ToolBody tool={tool} />);
    expect(container.querySelector(".tc-kv")?.textContent).toContain("omp://tools");
    expect(container.querySelector(".tc-markdown h2")?.textContent).toBe("Findings");
    expect(container.querySelector(".tc-markdown table")?.textContent).toContain("Pass");
    expect(container.querySelector(".tc-code")).toBeNull();
  });

  it("keeps live Markdown past the row cap and applies the cap only when finished", () => {
    const text = "line\n".repeat(TOOL_ROWS_MAX) + "\n## Latest\n\n```ts\nconst newest = 1;";
    const tool = { ...answerTool("web_search", "answer", text), status: "running" as const };
    const view = render(<ToolBody tool={tool} />);
    expect(view.container.querySelector(".tc-answer")?.getAttribute("data-live")).toBe("tail");
    expect(view.container.querySelector(".is-streaming")).not.toBeNull();
    expect(view.container.querySelector("h2")?.textContent).toBe("Latest");
    expect(view.container.querySelector("pre code")?.textContent).toBe("const newest = 1;");
    expect(view.container.querySelector(".tc-note")).toBeNull();
    view.rerender(<ToolBody tool={{ ...tool, status: "succeeded" }} />);
    expect(view.container.querySelector(".is-streaming")).toBeNull();
    expect(view.container.querySelector("h2")).toBeNull();
    expect(view.container.querySelector(".tc-note")?.textContent).toContain("5");
  });

  it.each([false, true])("switches omission copy zh → en → zh without changing model text (preview=%s)", (preview) => {
    const tool = answerTool("reflect", "answer", `**模型原文**\n${"line\n".repeat(TOOL_ROWS_MAX)}`);
    const body = (language: "zh" | "en") => <PreviewSurface preview={preview}><I18nProvider forcedLanguage={language}><ToolBody tool={tool} /></I18nProvider></PreviewSurface>;
    const view = render(body("zh"));
    const answer = view.container.querySelector(".tc-answer");
    for (const language of ["zh", "en", "zh"] as const) {
      view.rerender(body(language));
      expect(view.container.querySelector(".tc-answer")).toBe(answer);
      expect(view.container.querySelector("strong")?.textContent).toBe("模型原文");
      expect(view.container.querySelector(".tc-note")?.textContent).toBe(language === "zh" ? "另有 2 行未展示" : "2 more lines omitted");
    }
  });
});

it("shows native Eval restart status and structured fallback attempts", async () => {
  const output = '{"attempts":[{"model":"primary","outcome":"failed"},{"model":"fallback","outcome":"succeeded"}]}';
  const view = render(<ToolBody tool={{ toolCallId: "eval-restart", toolName: "eval", status: "succeeded", result: {
    type: "toolResult", toolCallId: "eval-restart", isError: false, data: { cells: [{ code: "print(await handle.attempts())", output,
      statusEvents: [{ op: "kernel_restart", runtime: "JS", stateLost: true }],
      views: [{ text: output, view: { kind: "json", value: { attempts: [{ model: "primary", outcome: "failed" }, { model: "fallback", outcome: "succeeded" }] } } }],
    }] },
  } }} />);
  expect(view.getByRole("status").textContent).toMatch(/内核已重启|kernel restarted/);
  expect(view.container.querySelector(".tc-json details")).not.toBeNull();
  expect(view.container.textContent).toContain("attempts");
  fireEvent.click(view.getByText("attempts: [2]"));
  fireEvent.click(await view.findByText("1: {2}"));
  await waitFor(() => expect(view.container.textContent).toContain("fallback"));
  view.unmount();
});

describe("ToolBody: WebSearchBody", () => {
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it("renders structured citations with links, tooltips, and truncated text structure", () => {
    const web = {
      toolCallId: "web-search-1",
      toolName: "web_search",
      status: "succeeded" as const,
      arguments: { query: "DeepSeek最新动态" },
      output: "[1] 更新日志 https://api-docs.deepseek.com/zh-cn/updates/\n[2] DeepSeek V4 Pro",
      result: {
        type: "toolResult" as const,
        toolCallId: "web-search-1",
        toolName: "web_search",
        isError: false,
        data: {
          provider: "firecrawl",
          response: {
            provider: "firecrawl",
            sources: [
              {
                title: "更新日志",
                url: "https://api-docs.deepseek.com/zh-cn/updates/",
              },
              {
                title: "DeepSeek V4 Pro 突襲上線Agent能力大躍進、性能逼近",
                url: "https://tw.stock.yahoo.com/news/deepseek-v4-pro%E7%AA%81%E5%85%B2%E4%B8%8A%E7%B7%9A-agent%E8%83%BD%E5%8A%9B%E5%A4%A7%E8%BA%8D%E9%80%B2%E3%80%81%E6%80%A7%E8%83%BD%E9%80%BC%E8%BF%91-002714137.html",
              },
              "https://example.com/raw-url",
            ],
          },
        },
      },
    };

    const view = (language: "zh" | "en") => <I18nProvider forcedLanguage={language}><ToolBody tool={web} /></I18nProvider>;
    const { container, rerender } = render(view("zh"));
    for (const language of ["zh", "en", "zh"] as const) {
      rerender(view(language));
      expect(container.textContent).toContain(language === "zh" ? "提供方" : "Provider");
      expect(container.textContent).toContain(language === "zh" ? "来源数" : "Sources");
    }
    expect(container.textContent).toContain("firecrawl");
    expect(container.textContent).toContain("3");

    const cites = container.querySelectorAll<HTMLAnchorElement>(".tc-cite");
    expect(cites.length).toBe(3);

    // Item 1: Normal short citation
    expect(cites[0]!.getAttribute("href")).toBe("https://api-docs.deepseek.com/zh-cn/updates/");
    expect(cites[0]!.getAttribute("title")).toBe("更新日志 · https://api-docs.deepseek.com/zh-cn/updates/");
    expect(cites[0]!.querySelector(".tc-cite-title")?.textContent).toBe("更新日志");
    expect(cites[0]!.querySelector(".tc-cite-url")?.textContent).toContain("https://api-docs.deepseek.com/zh-cn/updates/");

    // Item 2: Long title and long encoded URL
    expect(cites[1]!.getAttribute("href")).toContain("tw.stock.yahoo.com");
    expect(cites[1]!.getAttribute("title")).toContain("DeepSeek V4 Pro 突襲上線");
    expect(cites[1]!.getAttribute("title")).toContain("tw.stock.yahoo.com");
    expect(cites[1]!.querySelector(".tc-cite-text")).not.toBeNull();

    // Item 3: String entry (raw URL)
    expect(cites[2]!.getAttribute("href")).toBe("https://example.com/raw-url");
    expect(cites[2]!.getAttribute("title")).toBe("https://example.com/raw-url");
    expect(cites[2]!.querySelector(".tc-cite-title")?.textContent).toBe("https://example.com/raw-url");
  });

  it("handles clicking on citation link via ompStudioChrome.openUrl or window.open", () => {
    const openUrlMock = vi.fn();
    (globalThis as unknown as { ompStudioChrome?: { openUrl: typeof openUrlMock } }).ompStudioChrome = {
      openUrl: openUrlMock,
    };

    const web = {
      toolCallId: "web-search-2",
      toolName: "web_search",
      status: "succeeded" as const,
      arguments: { query: "OMP Studio" },
      result: {
        type: "toolResult" as const,
        toolCallId: "web-search-2",
        toolName: "web_search",
        isError: false,
        data: {
          response: {
            sources: [{ title: "GitHub", url: "github.com/d3" }],
          },
        },
      },
    };

    const { container } = render(<ToolBody tool={web} />);
    const cite = container.querySelector<HTMLAnchorElement>(".tc-cite");
    expect(cite).not.toBeNull();
    
    fireEvent.click(cite!);
    expect(openUrlMock).toHaveBeenCalledWith({ url: "https://github.com/d3" });

    delete (globalThis as unknown as { ompStudioChrome?: unknown }).ompStudioChrome;
  });

  it("renders empty citations gracefully when no sources are available", () => {
    const web = {
      toolCallId: "web-search-3",
      toolName: "web_search",
      status: "succeeded" as const,
      arguments: { query: "nothing" },
      result: {
        type: "toolResult" as const,
        toolCallId: "web-search-3",
        toolName: "web_search",
        isError: false,
        data: {
          answer: "No results found.",
          response: { sources: [] },
        },
      },
    };

    const { container } = render(<ToolBody tool={web} />);
    expect(container.querySelector(".tc-answer")?.textContent).toBe("No results found.");
    expect(container.querySelector(".tc-cites")).toBeNull();
  });
});

/**
 * 按行渲染的工具卡不得随载荷长度无界铺 DOM。虚拟列表只限制挂载**行数**（120），
 * 不限制单行内的节点数，所以一次 Read 两万行的文件曾经在一张 220px 高的卡里
 * 挂出六万个元素。
 */
describe("ToolBody: 按行渲染的 DOM 上限", () => {
  afterEach(cleanup);

  function readTool(lineCount: number) {
    return {
      toolCallId: "read-1",
      toolName: "read",
      status: "succeeded" as const,
      arguments: { path: "big.txt" },
      result: {
        type: "toolResult" as const,
        toolCallId: "read-1",
        toolName: "read",
        isError: false,
        data: { preview: Array.from({ length: lineCount }, (_, index) => `line ${index + 1}`) },
      },
    };
  }

  it("caps Read output and hot-switches the omitted-line message without replacing the rows", () => {
    const tool = readTool(TOOL_ROWS_MAX + 500);
    const surface = (language: "zh" | "en") => <I18nProvider forcedLanguage={language}><ToolBody tool={tool} /></I18nProvider>;
    const view = render(surface("zh"));
    const firstLine = view.container.querySelector(".tc-code .cl");
    expect(view.container.querySelectorAll(".tc-code .cl").length).toBe(TOOL_ROWS_MAX);
    expect(view.container.querySelector(".tc-code .tc-note")?.textContent).toBe("另有 500 行未展示");
    view.rerender(surface("en"));
    expect(view.container.querySelector(".tc-code .tc-note")?.textContent).toBe("500 more lines omitted");
    expect(view.container.querySelector(".tc-code .cl")).toBe(firstLine);
    view.rerender(surface("zh"));
    expect(view.container.querySelector(".tc-code .tc-note")?.textContent).toBe("另有 500 行未展示");
    expect(view.container.querySelector(".tc-code .cl")).toBe(firstLine);
  });

  it("超过一块的行列表包进 cv 块，块数按 CHUNK_LINES 走", () => {
    const { container } = render(<ToolBody tool={readTool(CHUNK_LINES * 3)} />);
    const chunks = container.querySelectorAll(".tc-code .cv-chunk-rows");
    expect(chunks.length).toBe(3);
    // 占位高度要按块内真实行数声明，否则视口外的块会用错的高度占位。
    expect((chunks[0] as HTMLElement).style.getPropertyValue("--cv-lines")).toBe(String(CHUNK_LINES));
    expect(container.querySelectorAll(".tc-code .cl").length).toBe(CHUNK_LINES * 3);
  });

  it("不超过一块时不加包裹层，常见的小输出不多一层 DOM", () => {
    const { container } = render(<ToolBody tool={readTool(8)} />);
    expect(container.querySelectorAll(".tc-code .cv-chunk-rows").length).toBe(0);
    expect(container.querySelectorAll(".tc-code .cl").length).toBe(8);
    expect(container.querySelector(".tc-code .tc-note")).toBeNull();
  });

  it("行号仍然从 offset 起算", () => {
    const tool = { ...readTool(3), result: { ...readTool(3).result, data: { preview: ["a", "b", "c"], offset: 41 } } };
    const { container } = render(<ToolBody tool={tool} />);
    const numbers = [...container.querySelectorAll(".tc-code .ln")].map((node) => node.textContent);
    expect(numbers).toEqual(["41", "42", "43"]);
  });
});

describe("ToolBody: 代码视图语法高亮", () => {
  afterEach(cleanup);

  it("在 Read 源码视图中跨行保留块注释词法状态并保持行号对齐", async () => {
    const { container } = render(
      <ToolBody
        tool={{
          toolCallId: "read-ts",
          toolName: "read",
          status: "succeeded",
          arguments: { path: "src/App.tsx:1-5" },
          result: {
            type: "toolResult",
            toolCallId: "read-ts",
            isError: false,
            data: {
              offset: 1,
              preview: ["/* line 1", " * line 2 */", "export const answer = 42;"],
            },
          },
        }}
      />,
    );
    await flushHighlightWorker();
    expect(container.querySelector(".lx .syn-keyword")).toBeTruthy();
    const lines = [...container.querySelectorAll(".tc-code .cl")];
    expect(lines.map((row) => row.querySelector(".ln")?.textContent)).toEqual(["1", "2", "3"]);
    expect(lines[0]?.querySelector(".lx .syn-comment")?.textContent).toBe("/* line 1");
    expect(lines[1]?.querySelector(".lx .syn-comment")?.textContent).toBe(" * line 2 */");
    expect(lines[2]?.querySelector(".lx .syn-keyword")).not.toBeNull();
    expect(lines[2]?.querySelector(".lx .syn-number")?.textContent).toBe("42");
  });

  it("在 Edit diff 视图中分别高亮删除与新增代码行并保留增删类名", async () => {
    const { container } = render(
      <ToolBody
        tool={{
          toolCallId: "edit-ts",
          toolName: "edit",
          status: "succeeded",
          arguments: { path: "src/App.tsx" },
          result: {
            type: "toolResult",
            toolCallId: "edit-ts",
            isError: false,
            data: {
              path: "src/App.tsx",
              diff: [
                ["-", "10", "", "const oldVal = 1;"],
                ["+", "", "10", "const newVal = \"ok\";"],
              ],
            },
          },
        }}
      />,
    );
    await flushHighlightWorker();
    expect(container.querySelector(".tc-diff .dl.add .syn-string")).toBeTruthy();
    const delRow = container.querySelector(".tc-diff .dl.del .lc");
    const addRow = container.querySelector(".tc-diff .dl.add .lc");
    expect(delRow?.querySelector(".syn-keyword")?.textContent).toBe("const");
    expect(delRow?.querySelector(".syn-number")?.textContent).toBe("1");
    expect(addRow?.querySelector(".syn-keyword")?.textContent).toBe("const");
    expect(addRow?.querySelector(".syn-string")?.textContent).toBe("\"ok\"");
    expect(delRow?.querySelector(".syn-number .diff-inline-del")?.textContent).toBe("1");
    expect(addRow?.querySelector(".syn-string .diff-inline-add")?.textContent).toBe("\"ok\"");
  });

  it("在 Bash 命令头与 Eval 代码格中产出语法着色节点", async () => {
    const bashView = render(
      <ToolBody
        tool={{
          toolCallId: "bash-hl",
          toolName: "bash",
          status: "succeeded",
          arguments: { command: "npm run check -- --only renderer" },
          output: "ok",
        }}
      />,
    );
    await flushHighlightWorker();
    expect(bashView.container.querySelector(".c-cmd [class*=syn-]")).toBeTruthy();
    const cmd = bashView.container.querySelector(".c-cmd");
    expect(cmd?.textContent).toBe("$ npm run check -- --only renderer");
    expect(cmd?.querySelector("[class*='syn-']")).not.toBeNull();
    bashView.unmount();

    const evalView = render(
      <ToolBody
        tool={{
          toolCallId: "eval-hl",
          toolName: "eval",
          status: "succeeded",
          arguments: { lang: "py" },
          result: {
            type: "toolResult",
            toolCallId: "eval-hl",
            isError: false,
            data: {
              cells: [{ code: "def run():\n    return True", status: "ok" }],
            },
          },
        }}
      />,
    );
    await flushHighlightWorker();
    expect(evalView.container.querySelector(".ev-cell .tc-code .syn-keyword")).toBeTruthy();
    expect(evalView.container.querySelector(".ev-cell .tc-code .syn-keyword")?.textContent).toBe("def");
    expect(evalView.container.querySelector(".ev-cell .tc-code .syn-literal")?.textContent).toBe("True");
    evalView.unmount();
  });

  it("隔离 Grep 独立命中行的词法状态，未闭合块注释不会串染后续命中，且保留 Write 可执行提示", async () => {
    const grepView = render(
      <ToolBody
        tool={{
          toolCallId: "grep-isolated",
          toolName: "grep",
          status: "succeeded",
          result: {
            type: "toolResult",
            toolCallId: "grep-isolated",
            isError: false,
            data: {
              matches: [
                { file: "src/a.ts", line: 10, text: "/* unclosed comment" },
                { file: "src/b.ts", line: 20, text: "export const clean = 7;" },
              ],
            },
          },
        }}
      />,
    );
    await flushHighlightWorker();
    expect(grepView.container.querySelector(".tt-hit .m-text .syn-keyword")).toBeTruthy();
    const hits = [...grepView.container.querySelectorAll(".tt-hit .m-text")];
    expect(hits).toHaveLength(2);
    expect(hits[1]?.querySelector(".syn-keyword")?.textContent).toBe("export");
    expect(hits[1]?.querySelector(".syn-number")?.textContent).toBe("7");
    expect(hits[1]?.querySelector(".syn-comment")).toBeNull();
    grepView.unmount();

    const writeView = render(
      <ToolBody
        tool={{
          toolCallId: "write-exec",
          toolName: "write",
          status: "succeeded",
          arguments: { path: "scripts/run.sh" },
          result: {
            type: "toolResult",
            toolCallId: "write-exec",
            isError: false,
            data: { executable: true, preview: ["#!/usr/bin/env bash", "echo ok"] },
          },
        }}
      />,
    );
    expect(writeView.container.querySelector(".tc-note")?.textContent).toMatch(/已设为可执行|Marked executable/);
    writeView.unmount();
  });
});

it("keeps the public program chain in the title and expands each actual command after the raw trace was removed", () => {
  const programs = ["git", "git", "node", "git", "node", "git", "node"];
  const programChain = programs.map((program, index) => ({
    program, index, command: program + (index === 6 ? " fail.js" : " --version"),
    status: index === 6 ? "failed" : "completed", exitCode: index === 6 ? 3 : 0, durationMs: 500,
  }));
  const tool: ToolView = {
    toolCallId: "b", toolName: "bash", status: "failed", arguments: { command: "full script" },
    result: { type: "toolResult", toolCallId: "b", isError: true, output: "git version 2.53", data: { hasExecutionTrace: true, programChain, activeStep: programChain[6]! } },
  };
  expect(toolTarget(tool)).toBe("git ×2 · node · git · node · git · +1");
  expect(chainItemDetail(tool)).toBe(toolTarget(tool));
  const view = render(<I18nProvider forcedLanguage="en"><ToolBody tool={tool} /></I18nProvider>);
  fireEvent.click(view.getByRole("button", { name: /git ×2/ }));
  expect(view.getAllByRole("listitem")).toHaveLength(7);
  expect(view.getAllByText("500ms")).toHaveLength(7);
  expect(view.container.querySelector(".codeblock")?.textContent).toContain("git version 2.53");
  expect(view.getByText("node fail.js").closest("li")?.textContent).toContain("3");
  expect(view.container.querySelector(".c-cmd")?.textContent).toContain("full script");
});

it("renders native Ask results and notes by control name across language changes without rendering form HTML", () => {
  const tool: ToolView = {
    toolCallId: "a", toolName: "ask", status: "succeeded", arguments: { html: "<form>not history</form>" },
    result: { type: "toolResult", toolCallId: "a", isError: false, data: {
      answers: [
        { name: "decision", question: "Decision", answer: "保留" },
        { name: "optional", question: "Unused", answer: "" },
        { name: "export", question: "Export", answer: "Raw, Graph" },
        { name: "free", question: "Feedback", answer: "one\ntwo" },
      ],
      notes: [{ name: "export", question: "Export", option: "Graph", text: "include legend" }],
    } },
  };
  expect(toolTarget(tool)).toContain("保留");
  const surface = (language: "zh" | "en") => <I18nProvider forcedLanguage={language}><ToolBody tool={tool} /></I18nProvider>;
  const view = render(surface("zh"));
  for (const language of ["zh", "en", "zh"] as const) {
    view.rerender(surface(language));
    expect(view.container.textContent).not.toMatch(/无回答|No answer|not history|Unused/);
    expect(view.getAllByText("保留")).toHaveLength(1);
    const row = view.getByText("Export").closest("section")!;
    expect(row.textContent).toContain("Raw, Graph");
    expect(row.textContent).toContain(language === "zh" ? "备注" : "Note");
    expect(row.textContent).toContain("include legend");
    expect(view.container.textContent).toContain("one\ntwo");
  }
});

describe("tool output across live and persisted views", () => {
  const settled = (toolName: string, output: string): ToolView => ({
    toolCallId: "call", toolName, status: "succeeded",
    result: { type: "toolResult", toolCallId: "call", output, isError: false },
  });

  it.each(["read", "grep", "glob", "ask", "bash", "unknown_tool"])("recovers %s text after the stream disappears", name => {
    const tool = settled(name, "persisted.txt");
    const view = render(<ToolBody tool={tool} />);
    expect(view.container.textContent).toContain("persisted.txt");
  });

  it("prefers live output over a running job receipt, then honors an explicit final empty string", () => {
    const tool = settled("bash", "started");
    const pending: ToolView = { ...tool, status: "running", result: {
      ...tool.result!, data: { async: { state: "running", jobId: "build" } },
    } };
    expect(resolveToolTextOutput(pending)).toBe("started");
    expect(resolveToolTextOutput({ ...pending, output: "" })).toBe("");
    const view = render(<ToolBody tool={{ ...pending, output: "progress" }} />);
    expect(view.container.textContent).toContain("progress");
    expect(view.container.textContent).not.toContain("started");
    view.rerender(<ToolBody tool={{ ...settled("bash", ""), output: "progress" }} />);
    expect(view.container.textContent).not.toContain("progress");
    view.rerender(<ToolBody tool={{ ...settled("bash", "done"), output: "progress" }} />);
    expect(view.container.textContent).toContain("done");
    expect(view.container.textContent).not.toContain("progress");
  });

  it.each([
    ["mcp__server_read", { rawContent: [{ text: "private" }] }],
    ["bash", { toolCommands: [{ inner: { structuredContent: { token: "private" } } }] }],
    ["write", { xdev: { tool: "mcp__server_read", inner: { result: "private" } } }],
    ["bash", {}],
  ] as const)("never opens unverified %s payloads or probes deferred data", (name, data) => {
    const base = settled(name, "private");
    const tool: ToolView = { ...base, result: { ...base.result!, data }, omittedFields: [{
      location: { itemId: "m", toolCallId: "call", part: "data" },
      omission: { state: "deferred", ref: { ref: "old", source: "runtime", version: "1", totalBytes: 2048, part: "data" } },
    }] };
    const query = vi.fn();
    const view = render(<TranscriptContentProvider client={{ query } as never} sessionId="s" visible live loadContent={vi.fn()}>
      <ToolBody tool={tool} />
    </TranscriptContentProvider>);
    expect(resolveToolTextOutput(tool)).toBeUndefined();
    expect(view.container.textContent).not.toContain("private");
    expect(view.queryByRole("button")).toBeNull();
    expect(query).not.toHaveBeenCalled();
  });

  it("keeps a plain serverName on LSP and warns when only the UI shortened a Bash log", () => {
    const base = settled("lsp", "symbols");
    expect(resolveToolTextOutput({ ...base, result: { ...base.result!, data: { serverName: "tsserver" } } })).toBe("symbols");
    const view = render(<ToolBody tool={settled("bash", "old\n".repeat(1600) + "latest")} />);
    expect(view.getByRole("note").textContent).toMatch(/已截断|Truncated/);
    expect(view.container.textContent).toContain("latest");
  });

  it("shows native resolve, executable and subagent outcomes", () => {
    const tool = (name: string, data: NonNullable<ToolView["result"]>["data"]): ToolView => {
      const base = settled(name, "");
      return { ...base, result: { ...base.result!, data: data ?? {} } };
    };
    const view = render(<ToolBody tool={tool("resolve", { action: "apply" })} />);
    expect(view.container.textContent).toMatch(/已应用|Applied/);
    view.rerender(<ToolBody tool={tool("write", { madeExecutable: true })} />);
    expect(view.container.textContent).toMatch(/已设为可执行|Marked executable/);
    expect(collectAgents([tool("task", { results: [
      { name: "A", aborted: true, exitCode: 1 }, { name: "B", error: "failed" },
      { name: "C", exitCode: 2 }, { name: "D", exitCode: 0 },
    ] })]).map(agent => agent.status)).toEqual(["aborted", "failed", "failed", "done"]);
  });
});

it.each(["mcp__server_read", "bash", "write"])("uses the restricted public MCP body for %s with no automatic images or internal links", name => {
  const output = '![remote](https://example.invalid/icon.png) <img src="https://example.invalid/html.png" alt="html"> [log](artifact://77) [local](file:///private) [doc](omp://content)';
  const query = vi.fn();
  const tool: ToolView = { toolCallId: "x", toolName: name, status: "succeeded", result: {
    type: "toolResult", toolCallId: "x", toolName: name, toolProjection: "mcp-v1", output, isError: false,
    data: { serverName: "server", mcpToolName: "read", structuredContent: { accessToken: "[redacted]" } },
  } };
  const view = render(<TranscriptContentProvider client={{ query } as never} sessionId="s" visible live loadContent={vi.fn()}>
    <ToolBody tool={tool} />
  </TranscriptContentProvider>);
  expect(view.container.querySelector('[data-content-preset="mcp-content"]')).toBeTruthy();
  expect(view.container.querySelector("img")).toBeNull();
  expect(view.container.querySelectorAll('a[href^="artifact:"],a[href^="file:"],a[href^="omp:"]')).toHaveLength(0);
  fireEvent.click(view.container.querySelector('[data-content-preset="mcp-content"]')!);
  expect(query).not.toHaveBeenCalled();
});
