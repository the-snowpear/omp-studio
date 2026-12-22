import { projectAgentTestRuns } from "./agentTestRuns";
import { AgentTestsPane } from "./AgentTestsPane";
import { revealConversationTool } from "./conversationReveal";
import { useRef } from "react";
import { act, cleanup, fireEvent, render, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ConvoTranscript } from "./ConvoTranscript";
import { revealConversationTarget } from "./conversationReveal";
import type { TimelineRow } from "./conversationViewModel";

beforeEach(() => {
  if (!HTMLElement.prototype.scrollTo) HTMLElement.prototype.scrollTo = () => {};
  vi.spyOn(HTMLElement.prototype, "scrollTo").mockImplementation(function (this: HTMLElement, options: ScrollToOptions | number) {
    if (typeof options === "object") this.scrollTop = options.top ?? 0;
    queueMicrotask(() => this.dispatchEvent(new Event("scroll")));
  });
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); });

it("mounts an offscreen virtual row before revealing the delegation and reports unloaded sources", async () => {
  const rows: TimelineRow[] = Array.from({ length: 150 }, (_, i) => ({ type: "user", itemId: `item-${i}`, createdAt: "2026-11-01T00:00:00Z", text: `message ${i}` }));
  let scroller: HTMLElement;
  function Surface() {
    const ref = useRef<HTMLElement | null>(null);
    return <section ref={node => { ref.current = node; if (node) scroller = node; }}><ConvoTranscript rows={rows} scrollerRef={ref} /></section>;
  }
  render(<Surface />);
  expect(document.querySelector('[data-item-id="item-100"]')).toBeNull();
  let found = false;
  await act(async () => {
    const promise = revealConversationTarget(scroller!, { itemId: "item-100" });
    // Allow the range update to commit before the reveal's animation frame.
    await new Promise(resolve => setTimeout(resolve, 40));
    void promise.then(result => { found = result; });
  });
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 40)); });
  expect(found).toBe(true);
  await expect(revealConversationTarget(scroller!, { toolCallId: "not-loaded" })).resolves.toBe(false);
});

it("preserves an advisor batch choice when offscreen navigation unmounts and remounts its virtual row", async () => {
  const rows: TimelineRow[] = Array.from({ length: 149 }, (_, i) => ({ type: "user", itemId: `item-${i}`, createdAt: "", text: `message ${i}` }));
  rows.push({ type: "advisor", itemId: "review", createdAt: "2026-11-21T05:40:00Z", notes: [
    { type: "text", severity: "concern", text: "First review note." },
    { type: "text", severity: "nit", text: "Second review note." },
  ] });
  let scroller: HTMLElement;
  function Surface() {
    const ref = useRef<HTMLElement | null>(null);
    return <section ref={node => { ref.current = node; if (node) scroller = node; }}><ConvoTranscript rows={rows} stateScopeKey="session" scrollerRef={ref} /></section>;
  }
  const view = render(<Surface />);
  const original = view.container.querySelector('[data-item-id="review"]')!;
  fireEvent.click(within(original as HTMLElement).getByRole("button", { expanded: false }));
  expect(view.getByText("First review note.")).toBeTruthy();

  let found = false;
  await act(async () => {
    const promise = revealConversationTarget(scroller!, { itemId: "item-10" });
    await new Promise(resolve => setTimeout(resolve, 40));
    void promise.then(result => { found = result; });
  });
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 40)); });
  expect(found).toBe(true);
  const remounted = view.container.querySelector('[data-item-id="review"]')!;
  expect(remounted).not.toBe(original);
  expect(within(remounted as HTMLElement).getByRole("button", { expanded: true })).toBeTruthy();
  expect(view.getByText("First review note.")).toBeTruthy();
  await expect(revealConversationTarget(scroller!, { itemId: "review" })).resolves.toBe(true);
});

it("independently reveals adjacent same-id commands within one merged reply and refuses a missing owner", async () => {
  const rows: TimelineRow[] = ["A", "B"].map(itemId => ({
    type: "assistant", status: "completed", itemId, createdAt: "now", turnId: "same-turn",
    segments: [{ type: "batch", key: itemId, tools: [{
      itemId, toolName: "bash", toolCallId: "tests", status: "succeeded", arguments: { command: "npm test -- " + itemId },
      result: { type: "toolResult", toolCallId: "tests", isError: false, output: "result " + itemId, data: { exitCode: 0 } },
    }] }],
  }));
  const runs = projectAgentTestRuns(rows);
  expect(runs.map(run => run.itemId)).toEqual(["B", "A"]);
  const errors = vi.spyOn(console, "error");
  let scroller: HTMLElement;
  const results: boolean[] = [];
  function Surface() {
    const ref = useRef<HTMLElement | null>(null);
    return <>
      <AgentTestsPane runs={runs} rerunDisabled rerunTitle="" onRerun={() => {}} onReveal={run => {
        void revealConversationTarget(ref.current, { itemId: run.itemId, toolCallId: run.toolCallId }).then(found => results.push(found));
      }} />
      <section ref={node => { ref.current = node; if (node) scroller = node; }}><ConvoTranscript rows={rows} scrollerRef={ref} /></section>
    </>;
  }
  const view = render(<Surface />);
  const card = (itemId: string) => view.container.querySelector<HTMLElement>(`.tl-item[data-tool-item-id="${itemId}"]`)!;
  const toggle = (itemId: string) => card(itemId).querySelector<HTMLButtonElement>(".tl-row")!;
  const clicks = [...view.container.querySelectorAll<HTMLButtonElement>(".test-open")];
  expect(clicks).toHaveLength(2);
  expect(card("A")).toBeNull();
  for (const [index, itemId] of ["B", "A", "B"].entries()) {
    fireEvent.click(clicks[index % 2]!);
    await waitFor(() => expect(toggle(itemId).getAttribute("aria-expanded")).toBe("true"));
    expect(card("A").closest("[data-item-id]")).toBe(card("B").closest("[data-item-id]"));
    expect(card(itemId).classList.contains("mm-flash")).toBe(true);
    expect(toggle(itemId === "A" ? "B" : "A").getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(toggle(itemId));
  }
  expect(results).toEqual([true, true, true]);
  expect(revealConversationTool(scroller!, { itemId: "missing", toolCallId: "tests" })).toBe(false);
  await expect(revealConversationTarget(scroller!, { itemId: "missing", toolCallId: "tests" })).resolves.toBe(false);
  await expect(revealConversationTarget(scroller!, { toolCallId: "tests" })).resolves.toBe(false);
  expect(toggle("A").getAttribute("aria-expanded")).toBe("false");
  expect(errors.mock.calls.flat().some(value => String(value).includes("same key"))).toBe(false);
});

it("keeps a long turn windowed and can open a tool inside an unmounted, collapsed group", async () => {
  const rows: TimelineRow[] = Array.from({ length: 384 }, (_, i) => ({
    type: "assistant", status: "completed", itemId: "response-" + i, createdAt: "", turnId: "one-turn",
    segments: [{ type: "batch", key: "calls-" + i, tools: [{
      itemId: "response-" + i, toolName: "bash", toolCallId: "build", status: "succeeded", output: "result " + i,
    }] }],
  }));
  const ref = { current: null as HTMLElement | null };
  const view = render(<section ref={ref}><ConvoTranscript rows={rows} scrollerRef={ref} /></section>);
  expect(view.container.querySelectorAll(".batch-sum").length).toBeGreaterThan(0);
  expect(view.container.querySelectorAll(".tl-item")).toHaveLength(0);
  expect(view.container.querySelector('[data-item-id="response-0"]')).toBeNull();
  // jsdom has no viewport. Observe the actual card activation while the
  // requested row is pinned, before the list can release it again.
  const opened: string[] = [];
  ref.current!.addEventListener("click", event => {
    const card = (event.target as Element).closest<HTMLElement>("[data-tool-item-id]");
    if (card) opened.push(card.dataset.toolItemId!);
  });
  let found: boolean | undefined;
  act(() => {
    void revealConversationTarget(ref.current, { itemId: "response-2", toolCallId: "build" }).then(result => { found = result; });
  });
  await waitFor(() => expect(found).toBe(true));
  expect(opened).toEqual(["response-2"]);
});

it("does not click mounted A while waiting for virtual B with the same id", async () => {
  const rows: TimelineRow[] = Array.from({ length: 162 }, (_, i) => ({ type: "user", itemId: "u" + i, text: "line " + i, createdAt: "" }));
  for (const [index, itemId] of [[15, "B"], [161, "A"]] as const) rows[index] = {
    type: "assistant", itemId, createdAt: "", status: "completed", segments: [{ type: "batch", key: itemId,
      tools: [{ itemId, toolCallId: "same", toolName: "bash", arguments: { command: "npm test" }, status: "succeeded" }] }],
  };
  let scroller: HTMLElement;
  function Surface() {
    const ref = useRef<HTMLElement | null>(null);
    return <section ref={node => { ref.current = node; if (node) scroller = node; }}><ConvoTranscript rows={rows} scrollerRef={ref} /></section>;
  }
  const view = render(<Surface />);
  const a = view.container.querySelector<HTMLElement>('[data-tool-item-id="A"]')!;
  expect(a).toBeTruthy();
  expect(view.container.querySelector('[data-tool-item-id="B"]')).toBeNull();
  const wrong = vi.fn();
  a.addEventListener("click", wrong);
  let found: boolean | undefined;
  await act(async () => {
    void revealConversationTarget(scroller!, { itemId: "B", toolCallId: "same" }).then(result => { found = result; });
    await new Promise(resolve => setTimeout(resolve, 40));
  });
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 65)); });
  expect(found).toBe(true);
  expect(wrong).not.toHaveBeenCalled();
  expect(a.classList.contains("mm-flash")).toBe(false);
});
