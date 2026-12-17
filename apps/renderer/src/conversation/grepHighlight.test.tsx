import { cleanup, render, waitFor } from "@testing-library/react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { flushHighlightWorker, installHighlightWorker } from "../test/highlightWorker";
import { getNativeToolGallery } from "../preview/nativeToolGallery";
import type { ToolView } from "./conversationViewModel";
import { findGrepMatches, type GrepMatchRequest } from "./grepMatches";
import { publicCardText } from "./tools/cardText";
import { normalizeToolEnvelope } from "./tools/envelope";
import { ToolBody } from "./ToolBody";

class MatchWorker {
  onmessage?: (event: { data: ReturnType<typeof findGrepMatches> }) => void;
  stopped = false;
  postMessage(request: GrepMatchRequest) {
    queueMicrotask(() => { if (!this.stopped) this.onmessage?.({ data: findGrepMatches(request) }); });
  }
  terminate() { this.stopped = true; }
}

const grep = (args: NonNullable<ToolView["arguments"]>, data: NonNullable<ToolView["result"]>["data"]): ToolView => ({
  toolCallId: "grep-highlight", toolName: "grep", status: "succeeded", arguments: args,
  result: { type: "toolResult", toolCallId: "grep-highlight", isError: false, ...(data === undefined ? {} : { data }) },
});
const markedText = (container: HTMLElement) => [...container.querySelectorAll("mark.grep-match")].map((mark) => mark.textContent).join("");

describe("Grep result highlighting", () => {
  beforeAll(installHighlightWorker);
  beforeEach(() => vi.stubGlobal("Worker", MatchWorker));
  afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

  it("keeps syntax colors and original text when a match spans multiple tokens", async () => {
    const text = "export const result = 7;";
    const view = render(<ToolBody tool={grep({ pattern: "const result = 7" }, { matches: [{ file: "a.ts", line: 2, text }] })} />);
    await waitFor(() => expect(markedText(view.container)).toBe("const result = 7"));
    expect(view.container.querySelector(".m-text")?.textContent).toBe(text);
    await flushHighlightWorker();
    expect(view.container.querySelector(".syn-keyword mark")?.textContent).toBe("const");
    expect(view.container.querySelector(".syn-number mark")?.textContent).toBe("7");
  });

  it("highlights native display content with regex and case options, excluding headers and gutters", async () => {
    const display = "## Result.ts\n 9│// context\n*10│const Result = result;\n*11│const other = 1;";
    const data = { fileMatches: [{ path: "Result.ts", count: 2 }], displayContent: display };
    const view = render(<ToolBody tool={grep({ pattern: "\\bresult\\b", case: false }, data)} />);
    await waitFor(() => expect(markedText(view.container)).toBe("Resultresult"));
    expect(view.container.querySelector(".tc-matches")?.textContent).toContain("Result.ts");
    expect(view.container.querySelectorAll(".tt-hit .m-line")).toHaveLength(3);
    expect(publicCardText(normalizeToolEnvelope(grep({}, data)))).toBe(display);
    view.rerender(<ToolBody tool={grep({ pattern: "^const", case: true }, data)} />);
    expect(markedText(view.container)).toBe("");
    await waitFor(() => expect(markedText(view.container)).toBe("constconst"));
    view.rerender(<ToolBody tool={grep({ pattern: "result", case: true }, data)} />);
    await waitFor(() => expect(markedText(view.container)).toBe("result"));
  });

  it.each([true, false])("highlights the existing preview gallery (zh=%s)", async (zh) => {
    const card = getNativeToolGallery(zh).find((card) => card.kind === "grep")!;
    const view = render(<ToolBody tool={grep(card.args, card.details)} />);
    await waitFor(() => expect(markedText(view.container)).toBe("UPSTREAMUPSTREAM"));
  });

  it("maps multiline matches back across native gutters without changing copied output", async () => {
    const display = "## a.ts\n*4│first(\n 5│  value)\n  │...\n*9│first(";
    const view = render(<ToolBody tool={grep({ pattern: "first\\(\\n  value\\)" }, { displayContent: display })} />);
    await waitFor(() => expect(markedText(view.container)).toBe("first(  value)"));
    expect(view.container.querySelector(".tc-matches")?.textContent).toContain("a.ts");
    expect(publicCardText(normalizeToolEnvelope(grep({}, { displayContent: display })))).toBe(display);
  });

  it("keeps raw output readable for unsupported expressions and handles zero-width matches", async () => {
    const tool = { ...grep({ pattern: "[" }, undefined), output: "😀 result" };
    const view = render(<ToolBody tool={tool} />);
    expect(view.container.querySelector(".codeblock")?.textContent).toBe(tool.output);
    view.rerender(<ToolBody tool={{ ...tool, arguments: { pattern: "(?i)^|result" } }} />);
    await waitFor(() => expect(markedText(view.container)).toBe("result"));
  });
});
