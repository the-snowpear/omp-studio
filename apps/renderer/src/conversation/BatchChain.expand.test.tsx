import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { BatchChain, type ChainItem } from "./BatchChain";
import type { ToolView } from "./conversationViewModel";
import { I18nProvider } from "../i18n";
import { PreviewModeProvider, PreviewSurface } from "../preview/PreviewContext";
import { getNativeToolGallery } from "../preview/nativeToolGallery";

afterEach(cleanup);

function bash(id: string, output: string): ToolView {
  return { toolCallId: id, toolName: "bash", arguments: { command: "ls" }, status: "succeeded", output };
}

async function nextFrame(): Promise<void> {
  await act(async () => {
    await new Promise<void>((resolve) => {
      requestAnimationFrame(() => resolve());
    });
  });
}

describe("BatchChain expand", () => {
  it("combines adjacent open waits with their total time, leaving terminal results and interruptions inspectable", async () => {
    const wait = (id: string, data: Record<string, boolean | number | { status: string }[]>): ChainItem => ({
      kind: "tool", tool: { toolName: "wait", toolCallId: id, status: "succeeded", result: {
        type: "toolResult", toolCallId: id, isError: false, data, output: `result ${id}`,
      } },
    });
    const items = [
      wait("a", { jobs: [{ status: "running" }], elapsedMs: 1000 }),
      wait("b", { expired: true, elapsedMs: 1500 }),
      wait("c", { hasNewOutput: true, jobs: [{ status: "running" }], elapsedMs: 500 }),
      wait("d", { interrupted: true, elapsedMs: 2000 }),
      { kind: "tool" as const, tool: bash("separate", "done") },
      wait("e", { expired: true }),
    ];
    const view = render(<I18nProvider forcedLanguage="en"><BatchChain items={items} batchKey="polls" expandAll /></I18nProvider>);
    expect(Array.from(view.container.querySelectorAll<HTMLElement>(".tl-item"), el => el.dataset.toolCallId)).toEqual(["c", "d", "separate", "e"]);
    expect(view.container.querySelector(".tl-name")?.textContent).toContain("×3");
    expect(view.container.querySelector(".tl-elapsed")?.textContent).toBe("3.0s");
    const earlier = view.getByText("Earlier waits (2)").parentElement as HTMLDetailsElement;
    fireEvent.click(earlier.querySelector("summary")!);
    await view.findByText("result a");
    expect(earlier.textContent).toContain("result b");
  });

  it("keeps all concurrent bodies live in invocation order and preserves per-call collapse when a sibling completes", () => {
    const first = { ...bash("first", "first running"), status: "running" as const };
    const second = { ...bash("second", "second running"), status: "running" as const, parentToolCallId: "parent-eval" };
    const items: ChainItem[] = [{ kind: "tool", tool: first }, { kind: "tool", tool: second }];
    const view = render(<BatchChain items={items} batchKey="parallel" />);
    const cards = () => [...view.container.querySelectorAll<HTMLElement>(".tl-item")];
    expect(cards().map(card => card.dataset.toolCallId)).toEqual(["first", "second"]);
    expect(cards().map(card => card.querySelector(".tc-body")?.textContent)).toEqual(expect.arrayContaining([expect.stringContaining("first running"), expect.stringContaining("second running")]));
    const firstCard = cards()[0]!;
    fireEvent.click(firstCard.querySelector(".tl-row")!);
    expect(firstCard.querySelector(".tc-body")?.childElementCount).toBe(0);
    view.rerender(<BatchChain items={[{ kind: "tool", tool: first }, { kind: "tool", tool: { ...second, status: "succeeded", output: "second done" } }]} batchKey="parallel" />);
    expect(cards()[0]).toBe(firstCard);
    expect(firstCard.querySelector(".tc-body")?.childElementCount).toBe(0);
    expect(cards()[1]?.dataset.parentToolCallId).toBe("parent-eval");
    expect(cards().map(card => card.dataset.toolCallId)).toEqual(["first", "second"]);
  });

  it("mounts a tool body on first open and only then starts the transition", async () => {
    const items: ChainItem[] = [{ kind: "tool", tool: bash("b1", "first output") }, { kind: "tool", tool: bash("b2", "second output") }];
    const { container } = render(<BatchChain items={items} batchKey="chain" />);
    expect(container.querySelector(".tl-item")).toBeNull();
    fireEvent.click(container.querySelector(".batch-sum")!);
    const item = container.querySelector<HTMLElement>('[data-tool-call-id="b1"]')!;
    expect(item.querySelector(".tc-body")!.childElementCount).toBe(0);
    expect(item.className).not.toContain("open");

    act(() => {
      fireEvent.click(item.querySelector(".tl-row")!);
    });
    // The body lands first; the `open` class waits one frame so the 250ms
    // transition is not spent laying the body out.
    expect(item.querySelector(".tc-body")!.textContent).toContain("first output");
    expect(item.className).not.toContain("open");

    await nextFrame();
    expect(item.className).toContain("open");
  });

  it("keeps the body mounted through a collapse so the animation has content", async () => {
    const items: ChainItem[] = [{ kind: "tool", tool: bash("b1", "first output") }, { kind: "tool", tool: bash("b2", "second output") }];
    const { container } = render(<BatchChain items={items} batchKey="chain" />);
    fireEvent.click(container.querySelector(".batch-sum")!);
    const item = container.querySelector<HTMLElement>('[data-tool-call-id="b1"]')!;
    act(() => {
      fireEvent.click(item.querySelector(".tl-row")!);
    });
    await nextFrame();
    act(() => {
      fireEvent.click(item.querySelector(".tl-row")!);
    });
    expect(item.className).not.toContain("open");
    expect(item.querySelector(".tc-body")!.textContent).toContain("first output");
  });

  it("drops the body once the collapse transition has finished", async () => {
    // A collapsed card is invisible, so keeping its body mounted means a running
    // tool keeps re-rendering thousands of output rows behind a closed card on
    // every published frame.
    vi.useFakeTimers();
    try {
      const items: ChainItem[] = [{ kind: "tool", tool: bash("b1", "first output") }, { kind: "tool", tool: bash("b2", "second output") }];
      const { container } = render(<BatchChain items={items} batchKey="chain" />);
      fireEvent.click(container.querySelector(".batch-sum")!);
      const item = container.querySelector<HTMLElement>('[data-tool-call-id="b1"]')!;
      act(() => { fireEvent.click(item.querySelector(".tl-row")!); });
      await act(async () => { await vi.advanceTimersByTimeAsync(50); });
      expect(item.className).toContain("open");
      act(() => { fireEvent.click(item.querySelector(".tl-row")!); });
      expect(item.querySelector(".tc-body")!.textContent).toContain("first output");
      await act(async () => { await vi.advanceTimersByTimeAsync(400); });
      expect(item.querySelector(".tc-body")!.childElementCount).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it("unmounts a running tool immediately when its card is collapsed", () => {
    const running: ToolView = {
      toolCallId: "live",
      toolName: "bash",
      arguments: { command: "npm test" },
      status: "running",
      output: "live output",
    };
    const items: ChainItem[] = [{ kind: "tool", tool: running }, { kind: "tool", tool: bash("done", "done") }];
    const { container } = render(<BatchChain items={items} batchKey="live-chain" liveTail />);
    const item = container.querySelector<HTMLElement>('[data-tool-call-id="live"]')!;
    expect(item.querySelector(".tc-body")?.textContent).toContain("live output");
    act(() => { fireEvent.click(item.querySelector(".tl-row")!); });
    expect(item.querySelector(".tc-body")?.childElementCount).toBe(0);
  });

  it("animates the auto-expanded running tail card instead of jumping open", async () => {
    const running: ToolView = {
      toolCallId: "live",
      toolName: "bash",
      arguments: { command: "npm test" },
      status: "running",
      output: "live output",
    };
    const items: ChainItem[] = [{ kind: "tool", tool: bash("done", "done") }, { kind: "tool", tool: running }];
    const { container } = render(<BatchChain items={items} batchKey="live-chain" liveTail />);
    const item = container.querySelector<HTMLElement>('[data-tool-call-id="live"]')!;
    // 正文同步挂载，但 `open` 类等下一帧：流式尾部的自动展开走 0fr→1fr 过渡而不是跳变。
    expect(item.querySelector(".tc-body")?.textContent).toContain("live output");
    expect(item.className).not.toContain("open");
    await nextFrame();
    expect(item.className).toContain("open");
  });

  it("keeps a completed card mounted through its collapse inside a live chain", async () => {
    // 流式期间已完成的卡片正文已冻结：收起走完整过渡，不再随链级 instant 硬切卸载。
    vi.useFakeTimers();
    try {
      const running: ToolView = {
        toolCallId: "live",
        toolName: "bash",
        arguments: { command: "npm test" },
        status: "running",
        output: "live output",
      };
      const items: ChainItem[] = [{ kind: "tool", tool: bash("b1", "first output") }, { kind: "tool", tool: running }];
      const { container } = render(<BatchChain items={items} batchKey="live-chain" liveTail />);
      const item = container.querySelector<HTMLElement>('[data-tool-call-id="b1"]')!;
      act(() => { fireEvent.click(item.querySelector(".tl-row")!); });
      await act(async () => { await vi.advanceTimersByTimeAsync(50); });
      expect(item.className).toContain("open");
      act(() => { fireEvent.click(item.querySelector(".tl-row")!); });
      expect(item.className).not.toContain("open");
      expect(item.querySelector(".tc-body")!.textContent).toContain("first output");
      await act(async () => { await vi.advanceTimersByTimeAsync(400); });
      expect(item.querySelector(".tc-body")!.childElementCount).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it("keeps the first card mounted through the handoff when a second tool arrives", async () => {
    const first = bash("b1", "first output");
    const live: ToolView = {
      toolCallId: "live",
      toolName: "bash",
      arguments: { command: "npm test" },
      status: "running",
      output: "live output",
    };
    const { container, rerender } = render(<BatchChain items={[{ kind: "tool", tool: first }]} batchKey="chain" liveTail />);
    const single = container.querySelector<HTMLElement>('[data-tool-call-id="b1"]')!;
    expect(single.className).toContain("open");
    expect(container.querySelector(".batch-sum")).toBeNull();

    rerender(<BatchChain items={[{ kind: "tool", tool: first }, { kind: "tool", tool: live }]} batchKey="chain" liveTail />);

    // 链条从一张卡长到两张卡时不再重挂载首张卡：元素身份保持、展开状态保留，
    // 收起走完整过渡，过渡与延迟卸载期间正文仍挂着（不是瞬间消失）。
    const handoff = container.querySelector<HTMLElement>('[data-tool-call-id="b1"]')!;
    expect(handoff).toBe(single);
    expect(handoff.className).not.toContain("open");
    expect(handoff.querySelector(".tc-body")!.textContent).toContain("first output");
    expect(container.querySelector(".batch-sum")).not.toBeNull();

    // 新卡按两帧节奏进场：先挂正文，下一帧才加 open 类，过渡从已排好的布局起跳。
    const next = container.querySelector<HTMLElement>('[data-tool-call-id="live"]')!;
    expect(next.querySelector(".tc-body")?.textContent).toContain("live output");
    expect(next.className).not.toContain("open");
    await nextFrame();
    expect(next.className).toContain("open");
  });

  it("keeps completed cards mounted when a live tail chain without running tools collapses", () => {
    // 尾链只剩思考/正文在流式、工具都已结束时，整链收起同样走过渡：卡片留在 DOM 里，
    // 由链条自己的 0fr 收起；不再像链级 instant 那样同步卸载整链卡片。
    const items: ChainItem[] = [{ kind: "tool", tool: bash("b1", "first output") }, { kind: "tool", tool: bash("b2", "second output") }];
    const { container } = render(<BatchChain items={items} batchKey="tail-chain" liveTail />);
    const tail = container.querySelector<HTMLElement>('[data-tool-call-id="b2"]')!;
    expect(tail.className).toContain("open");
    act(() => { fireEvent.click(container.querySelector(".batch-sum")!); });
    expect(container.querySelector(".batch-chain-inner")?.childElementCount).toBeGreaterThan(0);
    expect(tail.querySelector(".tc-body")?.textContent).toContain("second output");
  });

  it("unmounts the whole running chain immediately when its summary is collapsed", () => {
    const running: ToolView = {
      toolCallId: "live",
      toolName: "bash",
      arguments: { command: "npm test" },
      status: "running",
      output: "live output",
    };
    const items: ChainItem[] = [{ kind: "tool", tool: running }, { kind: "tool", tool: bash("done", "done") }];
    const { container } = render(<BatchChain items={items} batchKey="live-chain" liveTail />);
    expect(container.querySelector(".batch-chain-inner")?.childElementCount).toBeGreaterThan(0);
    act(() => { fireEvent.click(container.querySelector(".batch-sum")!); });
    expect(container.querySelector(".batch-chain-inner")?.childElementCount).toBe(0);
  });

  it("renders native reasoning as Markdown while preserving the truncation notice", () => {
    const text = "# Reasoning\n\nCheck **types** and `foo_bar_baz`.\n\n- First\n- Second\n\n```ts\nconst answer = 42;\n```\n\n| Step | State |\n| --- | --- |\n| Read | Ready |";
    const { container } = render(
      <BatchChain items={[{ kind: "think", think: { key: "t1", text, truncated: true } }]} batchKey="chain" expandAll />,
    );
    const scroll = container.querySelector<HTMLElement>(".think-scroll")!;
    expect(scroll.classList.contains("convo-plain")).toBe(false);
    expect(scroll.querySelector("h1")?.textContent).toBe("Reasoning");
    expect(scroll.querySelector("strong")?.textContent).toBe("types");
    expect(scroll.querySelector("code.chip-code")?.textContent).toBe("foo_bar_baz");
    expect(scroll.querySelectorAll("li")).toHaveLength(2);
    expect(scroll.querySelector("pre code")?.textContent).toContain("const answer = 42;");
    expect(scroll.querySelector("table")?.textContent).toContain("Ready");
    expect(scroll.querySelector('[role="note"]')).not.toBeNull();
    expect(scroll.textContent).not.toMatch(/\*\*|`/);
  });

  it("uses injected ThinkTool thoughts before its placeholder output and streams by tool status", () => {
    const tool: ToolView = { toolCallId: "injected", toolName: "think", status: "running", arguments: { thoughts: "## Check\n\n**types**" }, output: "------" };
    const { container, rerender } = render(<BatchChain items={[{ kind: "tool", tool }]} batchKey="chain" expandAll />);
    expect(container.querySelector(".think-scroll h2")?.textContent).toBe("Check");
    expect(container.querySelector(".think-scroll strong")?.textContent).toBe("types");
    expect(container.querySelector(".think-scroll")?.textContent).not.toContain("------");
    expect(container.querySelector(".think-scroll .is-streaming")).not.toBeNull();
    expect(container.querySelector(".think-scroll")?.getAttribute("data-live")).toBe("tail");
    rerender(<BatchChain items={[{ kind: "tool", tool: { ...tool, status: "succeeded",
      result: { type: "toolResult", toolCallId: "injected", isError: false, output: "------" } } }]} batchKey="chain" expandAll />);
    expect(container.querySelector(".think-scroll strong")?.textContent).toBe("types");
    expect(container.querySelector(".think-scroll .is-streaming")).toBeNull();
    expect(container.querySelector(".think-scroll")?.hasAttribute("data-live")).toBe(false);
  });

  it("cleans collapsed card and batch summaries without changing snake_case identifiers", () => {
    const text = "<!-- -->\n# **Plan**\n> - `foo_bar_baz`\n1. [docs](https://example.com) ![diagram](diagram.png)\n~~~ts\nconst a_b = 1;\n~~~\n__ready__ ~~old~~ *next* _last_";
    const { container } = render(<BatchChain items={[
      { kind: "think", think: { key: "t1", text } },
      { kind: "think", think: { key: "t2", text: "Next" } },
    ]} batchKey="chain" />);
    const expected = "Plan foo_bar_baz docs diagram const a_b = 1; ready old next last";
    expect(container.querySelector(".batch-text")?.textContent).toContain(expected.slice(0, 36));
    fireEvent.click(container.querySelector(".batch-sum")!);
    expect(container.querySelector(".tl-detail")?.textContent).toBe(expected);
    expect(container.querySelector(".think-scroll .ev-body")).toBeNull();
  });

  it("keeps an explicit preview unchanged", () => {
    const tool: ToolView = { toolCallId: "preview", toolName: "think", status: "succeeded", arguments: { preview: "Explicit **preview**", full: "# Body" } };
    const { container } = render(<BatchChain items={[{ kind: "tool", tool }]} batchKey="chain" />);
    expect(container.querySelector(".tl-detail")?.textContent).toBe("Explicit **preview**");
  });

  it("appends an open fence, settles to Markdown, and unloads after collapse", async () => {
    vi.useFakeTimers();
    try {
      const reasoning = (text: string, liveTail = true) => <BatchChain items={[{ kind: "think", think: { key: "t1", text } }]} batchKey="chain" liveTail={liveTail} />;
      const prefix = "## Plan\n\n**Check**\n\n```ts\nconst foo_bar =";
      const { container, rerender } = render(reasoning(prefix));
      const scroll = container.querySelector(".think-scroll")!;
      expect(scroll.querySelector(".is-streaming")).not.toBeNull();
      expect(scroll.querySelector("pre code")?.textContent).toBe("const foo_bar =");
      rerender(reasoning(`${prefix} 42;\n`));
      expect(scroll.querySelector("pre code")?.textContent).toBe("const foo_bar = 42;\n");
      rerender(reasoning(prefix + " 42;\n```\n\n**Done**", false));
      expect(scroll.querySelector(".is-streaming")).toBeNull();
      expect(scroll.hasAttribute("data-live")).toBe(false);
      expect(scroll.textContent).toContain("Done");
      // Completing the turn collapses the automatic tail card; its transition retains the body.
      expect(scroll.querySelector(".ev-body")).not.toBeNull();
      await act(async () => { await vi.advanceTimersByTimeAsync(400); });
      expect(scroll.querySelector(".ev-body")).toBeNull();
      fireEvent.click(container.querySelector(".tl-row")!);
      await act(async () => { await vi.advanceTimersByTimeAsync(50); });
      expect(scroll.querySelector("pre code")?.textContent).toContain("const foo_bar = 42;");
      fireEvent.click(container.querySelector(".tl-row")!);
      await act(async () => { await vi.advanceTimersByTimeAsync(400); });
      expect(scroll.querySelector(".ev-body")).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it.each([false, true])("updates locale on a mounted thinking card while preserving expansion (preview=%s)", async (preview) => {
    const card = (language: "zh" | "en") => {
      const data = getNativeToolGallery(language === "zh")[0]!;
      const items: ChainItem[] = preview
        ? [{ kind: "tool", tool: { toolCallId: "gallery-think", toolName: "think", status: "succeeded", arguments: data.args, output: data.output } }]
        : [{ kind: "think", think: { key: "real-think", text: "### User reasoning\n\n**Keep** `foo_bar`." } }];
      return <PreviewSurface preview={preview}><I18nProvider forcedLanguage={language}><BatchChain items={items} batchKey="locale" /></I18nProvider></PreviewSurface>;
    };
    const view = render(card("zh"));
    const toggle = view.container.querySelector(".tl-row")!;
    fireEvent.click(toggle);
    await nextFrame();
    for (const language of ["en", "zh"] as const) {
      view.rerender(card(language));
      expect(view.container.querySelector(".tl-row")).toBe(toggle);
      expect(toggle.getAttribute("aria-expanded")).toBe("true");
      expect(toggle.getAttribute("aria-label")).toContain(language === "zh" ? "收起" : "collapse");
      expect(view.container.querySelector(".think-scroll h3")?.textContent).toBe(preview ? (language === "zh" ? "展示结构" : "Display structure") : "User reasoning");
    }
  });

  it("floats thinking actions and optional duration as capsules over the scroll surface", () => {
    const plain = render(
      <I18nProvider forcedLanguage="zh">
        <BatchChain items={[{ kind: "think", think: { key: "plain", text: "Check layout" } }]} batchKey="plain" expandAll />
      </I18nProvider>,
    );
    expect(plain.container.querySelector(".think-tools")).toBeNull();
    expect(plain.container.querySelector(".think-float-meta")).toBeNull();
    expect(plain.container.querySelectorAll(".think-surface > .think-float-actions button")).toHaveLength(3);
    plain.unmount();

    const timedTool: ToolView = {
      toolCallId: "timed-think",
      toolName: "think",
      status: "succeeded",
      arguments: { thoughts: "Verify capsules" },
      result: { type: "toolResult", toolCallId: "timed-think", isError: false, data: { wallTimeMs: 2400 }, output: "Verify capsules" },
    };
    const renderTimed = (language: "zh" | "en") => (
      <PreviewModeProvider switchEnabled={false}>
        <I18nProvider forcedLanguage={language}>
          <BatchChain items={[{ kind: "tool", tool: timedTool }]} batchKey="timed" expandAll />
        </I18nProvider>
      </PreviewModeProvider>
    );
    window.history.replaceState({}, "", "?preview=1&marks=on");
    try {
      const view = render(renderTimed("zh"));
      expect(view.container.querySelector(".tl-row .tc-demo")).not.toBeNull();
      expect(view.container.querySelector(".think-float-meta")?.textContent).toBe("思考了 2.40s");
      const taller = view.getByRole("button", { name: "展开更高" });
      fireEvent.click(taller);
      expect(view.container.querySelector(".think-surface.is-raised")).not.toBeNull();
      expect(view.container.querySelector(".think-scroll.is-raised")).not.toBeNull();
      for (const language of ["en", "zh"] as const) {
        view.rerender(renderTimed(language));
        expect(view.container.querySelector(".think-surface.is-raised")).not.toBeNull();
        expect(view.container.querySelector(".think-float-meta")?.textContent).toBe(language === "zh" ? "思考了 2.40s" : "Thought for 2.40s");
        expect(view.container.querySelector(".think-float-actions")?.getAttribute("aria-label")).toBe(language === "zh" ? "思考" : "Thinking");
      }
      view.unmount();

      window.history.replaceState({}, "", "?preview=1&marks=off");
      const unmarked = render(renderTimed("en"));
      expect(unmarked.container.querySelector(".tl-row .tc-demo")).toBeNull();
      expect(unmarked.container.querySelector(".think-float-meta")?.textContent).toBe("Thought for 2.40s");
    } finally {
      window.history.replaceState({}, "", "/");
    }
  });
});

it("retains Think output on history reload without a live view", () => {
  const tool: ToolView = { toolName: "think", toolCallId: "thought", status: "succeeded",
    result: { type: "toolResult", toolCallId: "thought", isError: false, output: "**kept**" } };
  const view = render(<BatchChain items={[{ kind: "tool", tool }]} batchKey="history" expandAll />);
  expect(view.container.querySelector(".think-scroll strong")?.textContent).toBe("kept");
});

it("keeps separate slots for same-id tools in adjacent assistant messages", () => {
  const items: ChainItem[] = ["A", "B"].map(itemId => ({ kind: "tool", tool: { ...bash("shared", itemId), itemId } }));
  const view = render(<BatchChain items={items} batchKey="merged" expandAll />);
  const expanded = () => [...view.container.querySelectorAll(".tl-row")].map(row => row.getAttribute("aria-expanded"));
  const second = view.container.querySelector('[data-tool-item-id="B"] .tl-row')!;
  expect(expanded()).toEqual(["true", "true"]);
  fireEvent.click(second);
  expect(expanded()).toEqual(["true", "false"]);
  fireEvent.click(second);
  expect(expanded()).toEqual(["true", "true"]);
});

it("updates only the running elapsed label on second ticks and switches immediately to execution time", async () => {
  vi.useFakeTimers();
  try {
    vi.setSystemTime(new Date("2026-04-19T10:00:03Z"));
    let cardReads = 0;
    const tool: ToolView = {
      ...bash("running", "some output"),
      get status() { cardReads++; return "running" as const; },
      startedAt: "2026-04-19T10:00:00Z",
      workTape: { waitingPhase: "checking files" },
      progress: { progress: 1, message: "earlier message" },
    };
    const view = (entry: ToolView) => <BatchChain items={[{ kind: "tool", tool: entry }]} batchKey="run" />;
    const { container, rerender } = render(view(tool));
    await act(async () => { await vi.advanceTimersByTimeAsync(400); });
    const row = container.querySelector(".tl-row")!;
    expect(row.querySelector(".tl-phase")?.textContent).toBe("checking files");
    expect(row.querySelector("time")?.textContent).toBe("3s");
    const settled = cardReads;
    await act(async () => { await vi.advanceTimersByTimeAsync(3000); });
    expect(row.querySelector("time")?.textContent).toBe("6s");
    expect(cardReads).toBe(settled);
    rerender(view({ ...tool, status: "succeeded", result: {
      type: "toolResult", toolCallId: "running", isError: false, data: { wallTimeMs: 4231 },
    } }));
    expect(row.querySelector("time")).toBeNull();
    expect(row.querySelector(".tl-elapsed")?.textContent).toBe("4.23s");
  } finally { vi.useRealTimers(); }
});

it("leaves error, language server, policy and clipping evidence visible while a batch is closed", () => {
  const failed: ToolView = { ...bash("failed", "failure"), status: "failed" };
  const blocked: ToolView = { ...bash("blocked", "Denied by user"), status: "failed" };
  const lsp: ToolView = { ...bash("notes", ""), toolName: "write", result: {
    type: "toolResult", toolCallId: "notes", isError: false, data: { diagnostics: { summary: "issue", errored: true, messages: ["x"] } },
  } };
  const items = [failed, blocked, lsp, { ...bash("clip", ""), truncated: true }].map(tool => ({ kind: "tool" as const, tool }));
  const { container } = render(<I18nProvider forcedLanguage="en"><BatchChain items={items} batchKey="rollup" /></I18nProvider>);
  const summary = container.querySelector(".batch-sum")!;
  expect(summary.querySelector(".batch-chev")).not.toBeNull();
  for (const phrase of ["1 failed", "LSP errors · 1", "1 blocked", "1 truncated"]) expect(summary.textContent).toContain(phrase);
  fireEvent.click(summary);
  expect(container.querySelectorAll(".tl-row.is-error")).toHaveLength(2);
});

it("counts file-level diagnostics once per card and clipping even without a bridge omission", () => {
  const file = { diagnostics: { summary: "file error", errored: true, messages: ["issue"] } };
  const edit: ToolView = { ...bash("notes", ""), toolName: "edit", result: {
    type: "toolResult", toolCallId: "notes", isError: false, data: { perFileResults: [file, file] },
  } };
  const items = [edit, bash("many", "line\n".repeat(1501)), bash("wide", "x".repeat(65537)), bash("short", "ok")]
    .map(tool => ({ kind: "tool" as const, tool }));
  const { container } = render(<I18nProvider forcedLanguage="en"><BatchChain items={items} batchKey="files" /></I18nProvider>);
  const summary = container.querySelector(".batch-sum")!;
  expect(summary.textContent).toContain("LSP errors · 1");
  expect(summary.textContent).toContain("2 truncated");
});
