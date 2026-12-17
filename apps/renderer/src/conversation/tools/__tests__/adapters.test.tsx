import { act, cleanup, fireEvent, render, renderHook, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { JsonValue } from "@omp-studio/studio-protocol";
import { I18nProvider } from "../../../i18n";
import { PreviewModeProvider, PreviewSurface } from "../../../preview/PreviewContext";
import { getNativeToolGallery, nativeToolBlocks } from "../../../preview/nativeToolGallery";
import { getPreviewConvoLive } from "../../../preview/conversationFixtures";
import { highlightPool } from "../../../highlight/service";
import { ToolBody } from "../../ToolBody";
import { InternalResourceRouter } from "../../../content/resourceRoutes";
import { type ToolView, jsonRecord } from "../../conversationViewModel";
import { compareChanges, type InlineRequest, type InlineResponse } from "../inlineDiff";
import { useInlineDiff } from "../useInlineDiff";
import { normalizeToolEnvelope } from "../envelope";
import { extractChanges } from "../extractChanges";
import { resolveToolKind } from "../registry";

afterEach(() => { cleanup(); vi.unstubAllGlobals(); window.history.replaceState({}, "", "/"); });

function result(toolName: string, data: JsonValue, output?: string, failed = false): ToolView {
  return { toolName, itemId: "owner", toolCallId: "call", status: failed ? "failed" : "succeeded",
    result: { type: "toolResult", toolCallId: "call", data, isError: failed, ...(output !== undefined && { output }) } };
}

const surface = (tool: ToolView, lang: "en" | "zh" = "en") =>
  <I18nProvider forcedLanguage={lang}><ToolBody tool={tool} /></I18nProvider>;

// Independent expected visible details, including the four URI routes. A new
// fixture cannot make a result pass simply by copying its own summary text.
const visibleFacts = {
  read: "return theme;", write: "Diagram theme switching", documentation: "Read a range", config: "theme = system",
  edit: "Original lines no longer match", ast_edit: "Pending preview", resolve: "MermaidTheme", reject: "Discarded",
  grep: "UPSTREAM-SYNC.md", ast_grep: "draw(theme)", glob: "hooks/useScale.ts", find: "6 of 8",
  bash: "npm run typecheck", debug: "breakpoint", eval: "console.log(7 * 6)", lsp: "getCodeTheme",
  task: "2 groups completed", wait: "Diagram theme switching", process: "14 tests passed", agent_message: "theme-check",
  hub: "Diagram theme switching", vibe: "fast", github: "theme-fix", gitlab: "typecheck", mcp: "[team_tools]",
  retain: "Render charts again", recall: "Render charts again", reflect: "Render charts again",
  memory_edit: "theme-note", learn: "Render charts again", goal: "12100", todo: "Checks passed",
  ask: "Update docs", propose: "Render charts again", think: "Display structure",
  browser: "1280 × 800", computer: "win32", web_search: "Mermaid · Theme configuration", inspect_image: "Render charts again",
  generate_image: "docs/chart.png", tts: "alloy", checkpoint: "2026-08-15", rewind: "rewound",
  security_scan: "plan", context_notes: "bytes", new_context: "requested", manage_skill: "theme-check",
  yield: "checks", report_issue: "recorded",
};

describe("tool adapters", () => {
  const gallery = getNativeToolGallery(false);
  it.each(Object.entries(visibleFacts))("shows %s in live, receipt and history states", (kind, fact) => {
    const sample = gallery.find(entry => entry.kind === kind)!;
    const [call, block] = nativeToolBlocks(sample, "reused");
    if (call?.type !== "toolCall" || block?.type !== "toolResult") throw new Error(kind);
    const live: ToolView = { itemId: "owner", toolName: call.toolName, toolCallId: call.toolCallId, arguments: call.arguments!,
      status: "running", output: "live progress", toolProjection: block.toolProjection };
    expect(resolveToolKind(live)).toBe(kind);
    const view = render(surface(live));
    if (kind !== "think") expect(view.container.querySelector(".tc-state")?.textContent).toBe("Running");
    const pending: ToolView = { ...live, result: { ...block, data: { async: { state: "running", jobId: "job" } }, output: "started" } };
    view.rerender(surface(pending));
    expect(normalizeToolEnvelope(pending).textOutput).toBe("live progress");
    expect(view.container.textContent).not.toContain("started");
    const { output: _live, ...identity } = live;
    const settled: ToolView = { ...identity, result: block, status: block.isError ? "failed" : "succeeded" };
    view.rerender(surface(settled));
    expect(view.container.textContent).toContain(fact);
    expect(view.container.textContent).not.toMatch(/toolField\.|toolCard\.|live progress/);
    expect(view.container.querySelector(".tc-frame") === null).toBe(kind === "think");
  });

  it.each(["vibe_spawn", "vibe_send", "vibe_wait", "vibe_kill", "vibe_list"])(
    "routes %s by its actual native name and displays the worker screen", name => {
      const data = { op: name.slice(5), screens: [{ id: "review", cli: "good", state: "running", turns: 2, queued: 1,
        trace: ["read source.ts"], outputTail: ["reviewing"], lastActivityAt: 1500 }], hiddenKilled: ["old"] };
      const tool = result(name, data, "active");
      const { container, rerender } = render(surface(tool));
      expect(container.querySelector(".tc-vibe")?.textContent).toContain("reviewing");
      expect(container.textContent).toContain("read source.ts");
      expect(container.textContent).toContain("Terminated sessions not listed · 1");
      rerender(surface(result("write", { xdev: { tool: name, args: {}, inner: data } }, "active"), "zh"));
      expect(container.querySelector(".tc-vibe")?.textContent).toContain("reviewing");
      expect(container.textContent).toContain("已终止的会话");
    });

  it.each([true, false])("preserves expanded height, wrapping, file identity, and locale while switching zh/en/zh (preview=%s)", preview => {
    const tool = result("read", { summary: { lines: 4, elidedSpans: 1, elidedLines: 10 },
      displayContent: { text: "a\n…\nb", startLine: 8, lineNumbers: [8, null, 20] },
      displayReadTargets: ["one.ts", "two.ts"], displayReadTargetLinks: [null, null], conflictCount: 1 });
    const view = (lang: "zh" | "en") => <PreviewSurface preview={preview}>{surface(tool, lang)}</PreviewSurface>;
    const mounted = render(view("zh"));
    const row = document.querySelector(".tc-code .cl");
    fireEvent.click(screen.getByRole("button", { name: "展开更高" }));
    fireEvent.click(screen.getByRole("button", { name: "关闭自动折行" }));
    for (const lang of ["zh", "en", "zh"] as const) {
      mounted.rerender(view(lang));
      expect(document.querySelector(".tc-frame.is-raised:not(.is-wrapped)")).toBeTruthy();
      expect(document.querySelector(".tc-code .cl")).toBe(row);
      expect([...document.querySelectorAll(".tc-code .ln")].map(node => node.textContent)).toEqual(["8", "…", "20"]);
      expect(mounted.container.textContent).toContain(lang === "zh" ? "已省略区段" : "Omitted spans");
      expect(mounted.container.textContent).toContain("two.ts");
    }
  });

  it.each(["on", "off"])("honors marks=%s in a marked preview", marks => {
    window.history.replaceState({}, "", "?preview=1&marks=" + marks);
    render(<PreviewModeProvider>{surface(result("bash", { wallTimeMs: 431 }, "ls"))}</PreviewModeProvider>);
    expect(!!document.querySelector(".tc-head .tc-demo")).toBe(marks === "on");
    expect(screen.getByRole("button", { name: /Execution trace/ }).textContent?.includes("Demo")).toBe(marks === "on");
  });

  it.each(["host", "on", "off"])("renders a live argument tail without highlighting or losing card state (%s)", mode => {
    const preview = mode !== "host";
    window.history.replaceState({}, "", preview ? "?preview=1&marks=" + mode : "/");
    const patch = getPreviewConvoLive(false).find(event => event.kind === "conversation.tool.updated" && event.argsPreview);
    if (patch?.kind !== "conversation.tool.updated" || !patch.argsPreview) throw new Error("missing live fixture");
    const argsPreview = { ...patch.argsPreview, truncated: true };
    const tool: ToolView = { itemId: "m", toolCallId: "call", toolName: "edit", status: "running", arguments: {}, argsPreview };
    const highlight = vi.spyOn(highlightPool, "request");
    const view = (lang: "zh" | "en") => <PreviewModeProvider switchEnabled={false}>
      <I18nProvider forcedLanguage={lang}><ToolBody tool={tool} follow={false} /></I18nProvider>
    </PreviewModeProvider>;
    const mounted = render(view("zh"));
    const body = mounted.container.querySelector(".tc-args-preview");
    fireEvent.click(screen.getByRole("button", { name: "展开更高" }));
    fireEvent.click(screen.getByRole("button", { name: "关闭自动折行" }));
    for (const lang of ["zh", "en", "zh"] as const) {
      mounted.rerender(view(lang));
      expect(mounted.container.querySelector(".tc-frame.is-raised:not(.is-wrapped)")).toBeTruthy();
      expect(mounted.container.querySelector(".tc-args-preview")).toBe(body);
      expect(body?.textContent).toBe(argsPreview.text);
      expect(mounted.container.textContent).toContain(lang === "zh" ? "正在生成参数" : "Writing parameters");
      expect(mounted.container.textContent).toContain(lang === "zh" ? "仅显示末尾 32 KiB" : "Showing the last 32 KiB");
      expect(mounted.container.textContent).toContain("src/index.ts");
      expect(!!mounted.container.querySelector(".tc-demo")).toBe(mode === "on");
    }
    expect(highlight).not.toHaveBeenCalled();
    highlight.mockRestore();
    expect(extractChanges(tool)).toEqual([]);
  });

  it("keeps Bash generation out of drafts and switches the mounted card to authoritative content", () => {
    const tool: ToolView = { toolCallId: "bash", toolName: "bash", status: "running",
      arguments: { command: "earlier" }, argumentsVerbatim: true, argsPreview: { key: "command", text: "echo unfinished" } };
    const env = normalizeToolEnvelope(tool);
    expect(env.argsComplete).toBe(false);
    expect(env.textOutput).toBeUndefined();
    expect(env.args).toEqual({ command: "earlier" });
    const view = render(surface(tool));
    const frame = view.container.querySelector(".tc-frame");
    expect(frame?.textContent).toContain("echo unfinished");
    expect(frame?.textContent).not.toContain("earlier");
    expect(screen.queryByRole("button", { name: "Fill terminal draft" })).toBeNull();
    for (const output of ["", "first line"]) {
      view.rerender(surface({ ...tool, output }));
      expect(view.container.querySelector(".tc-frame")).toBe(frame);
      expect(frame?.querySelector(".tc-args-preview")).toBeNull();
      expect(frame?.textContent).toContain(output);
    }
    view.rerender(surface({ ...tool, ...result("bash", { exitCode: 0 }, "done") }));
    expect(frame?.textContent).toContain("done");
    expect(frame?.textContent).not.toContain("echo unfinished");
    expect(frame?.querySelector(".tc-args-context")).toBeNull();
  });

  it("switches the shell cause and child outcomes without translating the underlying errors", () => {
    const task = result("task", { results: [
      { id: "one", exitCode: 0, aborted: true },
      { id: "two", exitCode: 2, error: "E_TEST" },
      { id: "three", exitCode: 0 },
    ] });
    const shell = result("bash", { exitCode: 2 }, "\u001b[31mError: bad path\u001b[0m\nlast", true);
    const pair = (lang: "zh" | "en") => <>{surface(task, lang)}{surface(shell, lang)}</>;
    const view = render(pair("zh"));
    for (const lang of ["zh", "en", "zh"] as const) {
      view.rerender(pair(lang));
      const values = [...view.container.querySelectorAll(".tc-agent-result .tc-kv")].map(item => item.textContent);
      const expected = lang === "zh" ? ["已中止", "失败", "已完成"] : ["Aborted", "Failed", "Done"];
      expected.forEach((label, index) => expect(values[index]).toContain(label));
      expect(view.container.textContent).toContain("E_TEST");
      expect(view.container.querySelector(".tc-error-banner")?.textContent)
        .toBe((lang === "zh" ? "退出码 2" : "exit 2") + " · Error: bad path");
    }
  });

  it("keeps failure attempts separate from applied file content and prioritizes useful error details", () => {
    const tool = result("edit", { perFileResults: [
      { path: "ok.ts", diff: "-1│return original();\n+1│return changed();" },
      { path: "denied.ts", errorText: "denied", diff: "+1│attempt" },
      { path: "stale.ts", errorText: "internal", displayErrorText: "stale content", diff: "" },
    ], checkoutNotice: "other checkout", diagnostics: { server: "tsserver", errored: true, summary: "1 error", messages: ["bad call"] } }, "", true);
    const view = render(surface(tool));
    expect(view.container.querySelector(".tc-error-banner")?.textContent).toBe("denied");
    const failures = screen.getByRole("region", { name: "Files not applied" });
    expect(failures.textContent).toContain("stale content");
    expect(failures.textContent).toContain("attempt");
    expect(failures.textContent).not.toMatch(/ok\.ts|internal/);
    expect(view.container.querySelector(".diff-inline-del")?.textContent).toBe("original");
    expect(view.container.querySelector(".diff-inline-add")?.textContent).toBe("changed");
    const lsp = document.querySelector<HTMLDetailsElement>(".tc-footer .tc-diagnostics")!;
    expect(lsp.open).toBe(false);
    fireEvent.click(lsp.querySelector("summary")!);
    expect(lsp.open).toBe(true);
    expect(lsp.textContent).toContain("bad call");
  });

  it("does not count scanned AST files as hits, preserves unverified Find lines, and reveals more without a query", () => {
    const view = render(surface(result("ast_grep", { matchCount: 12, filesSearched: 245, fileCount: 3,
      displayContent: "# src/\n## lib.ts\n*14│const line = 1;" })));
    expect(view.container.textContent).toContain("Matching files3");
    expect(view.container.textContent).toContain("Files searched245");
    expect(view.container.textContent).toContain("src/lib.ts");
    const long = "q".repeat(360);
    const hits = Array.from({ length: 52 }, (_, i) => ({ rel: "file-" + i + ".ts", ranges: [
      { start: 2, end: 3, snippet: long },
    ] }));
    view.rerender(surface(result("find", { hits, coverage: "unavailable",
      lexicalFallback: [{ rel: "keyword.ts", snippet: long, line: 18 }] })));
    expect(screen.getByText("keyword.ts")).toBeTruthy();
    expect(view.container.querySelector(".tc-matches .m-text")?.textContent).toBe(long);
    expect(view.container.textContent).not.toContain("file-51.ts");
    fireEvent.click(screen.getByRole("button", { name: "Show 2 remaining" }));
    expect(view.container.textContent).toContain("file-51.ts");
    expect(view.container.textContent).toContain("Unavailable");
    view.rerender(surface(result("glob", { files: ["ok.ts"], timedOut: true, missingPaths: ["lost"] })));
    expect(view.container.textContent).toMatch(/Scan timed out[\s\S]*lost/);
  });

  it("keeps nested MCP authority inert across structured data, raw resources, markdown and metadata", () => {
    const open = vi.fn();
    const rawContent = [
      { type: "resource", resource: { uri: "artifact://777", name: "log", stripped: true, byteLength: 4096 } },
      { type: "resource_link", uri: "https://example.invalid/a.png", mimeType: "image/png", name: "outside" },
      { type: "audio", mimeType: "audio/wav", stripped: true, byteLength: 20 },
    ];
    const wrapper = result("bash", { toolCommands: [{ tool: "mcp__example_team_read", args: { type: "input" },
      inner: { serverName: "example_team", mcpToolName: "read", rawContent, structuredContent: { value: 72 } } }],
      meta: { truncation: { artifactId: "777" } } }, "[log](artifact://777) [Resource: artifact://777] <img src='https://example.invalid/a.png'>");
    const tool: ToolView = { ...wrapper, result: { ...wrapper.result!, toolProjection: "mcp-v1" } };
    const view = render(<InternalResourceRouter.Provider value={{ preview: false, read: open }}>{surface(tool)}</InternalResourceRouter.Provider>);
    const server = screen.getByText("[example_team]");
    expect(server).toBeTruthy();
    expect(view.container.textContent).toContain("audio/wav");
    expect(view.container.textContent).toContain("4 KiB");
    expect(view.container.querySelector("img, .md-resource, .tc-action")).toBeNull();
    expect(view.container.querySelector(".external-image-card")).toBeTruthy();
    for (const node of screen.getAllByText(/artifact:\/\/777/)) fireEvent.click(node);
    expect(open).not.toHaveBeenCalled();
  });

  it.each(["github", "gitlab"])("uses the restricted Forge content policy for %s", name => {
    const view = render(surface(result(name, { failedJobs: ["typecheck"], checkouts: [{ branch: "updates", remote: "origin", worktreePath: "trees/updates" }] },
      "**Ready** [project](omp://tools)")));
    const markdown = view.container.querySelector('[data-content-preset="forge-content"]')!;
    expect(markdown.querySelector("strong")?.textContent).toBe("Ready");
    expect(markdown.querySelector(".md-resource")).toBeNull();
    expect(view.container.textContent).toMatch(/typecheck[\s\S]*trees\/updates/);
  });

  it("distinguishes the five output notices and never calls a capped attachment complete", () => {
    const open = vi.fn();
    const tool = result("bash", { meta: { truncation: {
      headRange: { start: 1, end: 10 }, tailRange: { start: 95, end: 104 }, artifactId: "42", artifactElidedBytes: 4096,
    }, limits: { columnTruncated: { maxColumn: 220, unit: "chars", rawByteCap: 900, selectorBase: "src/table.tsv" } } } }, "preview");
    const show = (entry: ToolView) => <InternalResourceRouter.Provider value={{ preview: false, read: open }}>{surface(entry)}</InternalResourceRouter.Provider>;
    const view = render(show(tool));
    const footer = document.querySelector<HTMLElement>(".tc-footer")!;
    expect(footer.textContent).toContain("Lines 1–10 and 95–104");
    expect(footer.textContent).toMatch(/4 KiB.*not saved/);
    expect(footer.textContent).toContain("Source page");
    expect(footer.textContent).toContain("src/table.tsv");
    expect(footer.textContent).not.toContain("Full log");
    fireEvent.click(within(footer).getByRole("button", { name: "Head and tail sample" }));
    expect(open).toHaveBeenCalledWith("artifact://42");
    view.rerender(show(result("bash", { meta: { truncation: { artifactId: "54" } } })));
    expect(screen.getByRole("button", { name: "Full log" })).toBeTruthy();
    view.rerender(show(result("bash", { outputIncomplete: true, meta: { pagedSource: true, truncation: { nextOffset: 0 } } })));
    expect(view.container.querySelector(".tc-footer")?.firstChild?.textContent).toMatch(/Capture incomplete/);
    expect(view.container.textContent).toContain("Next offset 0");
  });

  it.each([{ value: 17 }, { value: "unstructured" }, { value: null }, { value: ["array item"] }])("retains non-object public data in a fallback card (%j)", ({ value }) => {
    const { container } = render(surface(result("opaque", value, "short receipt")));
    expect(container.querySelector(".tc-json")?.textContent).toContain(value === null ? "null" : String(value));
    expect(container.textContent).toContain("short receipt");
  });

  it("copies the visible diff and the omitted rows instead of the short edit receipt", async () => {
    const writeText = vi.fn(async (_text: string) => {});
    vi.stubGlobal("navigator", { clipboard: { writeText } });
    const diff = "-1│old\n+1│new\n" + " context\n".repeat(1900) + "+2000│tail";
    render(surface(result("edit", { perFileResults: [{ path: "src/change.ts", diff }] }, "Done")));
    const button = screen.getByRole("button", { name: "Copy card content" });
    fireEvent.click(button);
    expect(writeText).toHaveBeenCalledWith("src/change.ts\n" + diff);
  });

  it("keeps all three fallback surfaces with an unknown tool summary and removes duplicate pixel data from details", () => {
    const tool = { ...result("plugin", { summary: "quick", marker: 240, media: [{ data: "private-pixels", type: "image" }] }, "body"),
      arguments: { path: "tool-input" } };
    const view = render(surface(tool));
    expect(view.container.textContent).toMatch(/tool-input[\s\S]*quick[\s\S]*240[\s\S]*body/);
    expect(view.container.textContent).not.toContain("private-pixels");
    expect(jsonRecord(normalizeToolEnvelope(tool).result)?.marker).toBe(240);
  });
});

it("ignores late inline highlights from a replaced diff and stops decorating when streaming resumes", () => {
  const jobs: (() => void)[] = [];
  vi.stubGlobal("Worker", class {
    onmessage!: (event: { data: InlineResponse }) => void;
    postMessage({ id, changes }: InlineRequest) {
      jobs.push(() => this.onmessage({ data: { id, marks: compareChanges(changes) } }));
    }
    terminate() {}
  });
  const pairs = (before: string) => Array.from({ length: 20 }, () => [
    { mark: "-" as const, text: before, oldLn: "1", newLn: "" },
    { mark: "+" as const, text: "B", oldLn: "", newLn: "1" },
  ]).flat();
  const { result, rerender } = renderHook(({ rows, live }) => useInlineDiff(rows, live),
    { initialProps: { rows: pairs("earlier"), live: false } });
  rerender({ rows: pairs("new"), live: false });
  act(() => jobs[0]!());
  expect(result.current.size).toBe(0);
  act(() => jobs[1]!());
  expect(result.current.get(0)).toEqual([[0, 3]]);
  expect(result.current.size).toBe(40);
  rerender({ rows: pairs("new"), live: true });
  expect(result.current.size).toBe(0);
});
