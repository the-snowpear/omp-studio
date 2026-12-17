import { useState } from "react";
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { StudioClient } from "@omp-studio/client-contract";
import {
  fitTranscriptFrame, locatePublicField, projectToolResultCore, projectionAuthority, readBlockSlice,
  type ConversationContentBlock, type ConversationMessageItem, type JsonValue, type PlanState, type SessionTranscriptReadBlockInput,
} from "@omp-studio/studio-protocol";
import { TranscriptContentProvider } from "../content/TranscriptContent";
import { I18nProvider } from "../i18n";
import { PlanReviewDeck, PlanViewDialog } from "../deck/PlanCard";
import { usePlanNavigation } from "../workbench/usePlanNavigation";
import { ConvoTranscript } from "./ConvoTranscript";
import { buildTimeline, emptyConversationState } from "./conversationViewModel";
import { collectLatestPlanDocument, collectPlanProposal, isPlanProposeTool, planProposalRawTitle, planProposedContent } from "./planExtraction";

beforeEach(() => { vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} }); });
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

function call(toolName: string, args: JsonValue, details: JsonValue, toolCallId = "same"): ConversationContentBlock[] {
  return [
    { type: "toolCall", toolName, toolCallId, arguments: args },
    projectToolResultCore({ toolCallId, toolName, details, content: [{ type: "text", text: "ok" }] }, toolCallId, { args }),
  ];
}
const message = (itemId: string, content: ConversationContentBlock[]): ConversationMessageItem =>
  ({ kind: "message", itemId, parentId: null, role: "assistant", createdAt: "now", content });
const history = (...items: ConversationMessageItem[]) => buildTimeline({ ...emptyConversationState(), items });
const draft = (content: string) => ({ path: "local://alpha-plan.md", content });
const dispatch = (tool: string, args: JsonValue, inner: JsonValue) => ({ tool, args, inner, mode: "execute", exitCode: 0 });
const button = (title: string) => screen.getByRole("button", { name: "Open plan: " + title });

it.each(["bash", "eval"])("recognizes ordered %s draft and proposal dispatches, ignoring help and failed siblings", tool => {
  const formal = { title: "Alpha", planContent: "# Approved" };
  const propose = dispatch("propose", { title: "slug" }, formal);
  const wrapper = tool === "bash" ? propose :
    dispatch("write", { path: "xd://propose", content: "slug" }, { xdev: propose });
  const rows = history(
    message("draft", call("write", draft("# Old"), {})),
    message("submit", call(tool, {}, { toolCommands: [
      dispatch("write", draft("# New"), {}), wrapper,
      { ...propose, exitCode: 1, inner: { title: "Failed" } },
      { ...propose, mode: "help", inner: { title: "Help" } },
      dispatch("write", { path: "xd://propose", mode: "help" }, { title: "Lookup" }),
    ] })),
  );
  const doc = { title: formal.title, body: formal.planContent };
  expect(collectLatestPlanDocument(rows)).toEqual(doc);
  const segments = rows.flatMap(row => row.type === "assistant" ? [...row.segments] : []);
  expect(collectPlanProposal(segments)).toEqual(doc);
  const submit = segments.flatMap(segment => segment.type === "batch" ? [...segment.tools] : []).at(-1)!;
  expect(isPlanProposeTool(submit)).toBe(true);
  expect(planProposalRawTitle(submit)).toBe(formal.title);
  expect(planProposedContent(submit)).toBe(formal.planContent);
  const onOpen = vi.fn();
  render(<I18nProvider forcedLanguage="en"><ConvoTranscript rows={rows} planLink={{ onOpen }} /></I18nProvider>);
  fireEvent.click(button("Alpha"));
  expect(onOpen).toHaveBeenCalledExactlyOnceWith(button("Alpha"), doc);
});

it("uses a nested draft for the following receipt and never for an earlier proposal", () => {
  const rows = history(message("tools", call("bash", {}, { toolCommands: [
    dispatch("write", draft("# First"), {}), dispatch("write", { path: "xd://propose", content: "Alpha" }, {}),
    dispatch("write", draft("# Next"), {}),
  ] })), message("next", call("propose", { title: "Beta" }, {})));
  const onOpen = vi.fn();
  render(<I18nProvider forcedLanguage="en"><ConvoTranscript rows={rows} planLink={{ onOpen }} /></I18nProvider>);
  fireEvent.click(button("Alpha"));
  fireEvent.click(button("Beta"));
  expect(onOpen.mock.calls.map(([, doc]) => doc)).toEqual([{ title: "Alpha", body: "# First" }, { title: "Beta", body: "# Next" }]);
});

it.each(["read", "propose"])("keeps adjacent owners distinct when a %s reuses the proposal ID", other => {
  const rows = history(
    message("a", call("propose", {}, { title: "Alpha", planContent: "# First" })),
    message("b", other === "read" ? call("read", { path: "notes.md" }, {}) : call("propose", {}, { title: "Beta", planContent: "# Second" })),
  );
  const onOpen = vi.fn();
  const { container } = render(<I18nProvider forcedLanguage="en"><ConvoTranscript rows={rows} planLink={{ onOpen }} /></I18nProvider>);
  expect(container.querySelectorAll(".ev-assistant")).toHaveLength(1);
  const titles = [...container.querySelectorAll(".plan-created-title")].map(node => node.textContent);
  expect(titles).toEqual(other === "read" ? ["Alpha"] : ["Alpha", "Beta"]);
  fireEvent.click(button("Alpha"));
  expect(onOpen).toHaveBeenCalledExactlyOnceWith(button("Alpha"), { title: "Alpha", body: "# First" });
  if (other === "read") expect(container.querySelector(".ev-batch")).not.toBeNull();
  else {
    fireEvent.click(button("Beta"));
    expect(onOpen).toHaveBeenLastCalledWith(button("Beta"), { title: "Beta", body: "# Second" });
  }
});

const editedPlan = "a".repeat(250 * 1024 - 6) + "edited";
const reviewRef = {
  reviewId: "approval", source: "runtime", ref: "runtime.live-review", version: "after-save", part: "text",
  totalBytes: new TextEncoder().encode(editedPlan).length,
} as const;

function compressed(kind: "propose" | "bash" | "draft" | "xdev" | "nested draft") {
  // Both a plain 250 KiB plan and a JSON-escaped plan above the inline display budget.
  const body = kind === "xdev" ? "x\n".repeat(125 * 1024) : "a".repeat(250 * 1024);
  const details = { title: "Alpha", planContent: body, planFilePath: "local://alpha-plan.md" };
  const propose = dispatch("propose", { title: "slug" }, details);
  const tools = kind === "draft" ? [...call("write", draft(body), { resolvedPath: "/tmp/alpha-plan.md" }, "draft"), ...call("propose", {}, { title: "Alpha" })]
    : kind === "nested draft" ? [...call("eval", {}, { toolCommands: [dispatch("write", draft(body), {})] }, "draft"), ...call("propose", {}, { title: "Alpha" })]
    : kind === "xdev" ? call("write", { path: "xd://propose", content: "slug" }, { xdev: propose })
    : kind === "bash" ? call("bash", {}, { toolCommands: [propose] }) : call("propose", {}, details);
  const full = message("answer", tools);
  const authority = projectionAuthority("runtime", ["session"], text => String(text.length), () => "mac", Object.is);
  const question = { ...message("q", [{ type: "text", text: "x".repeat(800 * 1024) }]), role: "user" as const };
  const fitted = fitTranscriptFrame([question, full], items => items, authority)![1] as ConversationMessageItem;
  const rows = history(fitted);
  const query = vi.fn(async (name: string, input: SessionTranscriptReadBlockInput, _signal: AbortSignal) => {
    expect(name).toBe("session.transcript.readBlock");
    expect(input).toMatchObject({ sessionId: "session", childSessionId: "child" });
    if (input.ref === reviewRef.ref) return readBlockSlice(reviewRef, new TextEncoder().encode(editedPlan), input)!;
    const location = authority.resolve(input.ref!, input.version!)!;
    expect(location).toMatchObject({ itemId: "answer", part: kind === "draft" ? "arguments" : "data" });
    const field = locatePublicField(full, location)!;
    return readBlockSlice({ ...authority.reference(location, field.text), ...field.evidence }, new TextEncoder().encode(field.text), input)!;
  });
  const client = { query, getState: () => ({ connection: { authorityEpoch: 1 } }), onState: () => () => {}, subscribe: () => () => {} } as unknown as StudioClient;
  const onOpen = vi.fn();
  const view = (generation = 1, language: "en" | "zh" = "en") => <I18nProvider forcedLanguage={language}>
    <TranscriptContentProvider client={client} sessionId="session" childSessionId="child" visible live
      generation={generation} rows={rows} loadContent={vi.fn()}>
      <ConvoTranscript rows={rows} planLink={{ onOpen }} />
    </TranscriptContentProvider>
  </I18nProvider>;
  return { body, query, view, onOpen, rows, client };
}

it.each(["propose", "bash", "draft", "xdev", "nested draft"] as const)("loads deferred %s markdown only on click", async kind => {
  const { body, query, view, onOpen } = compressed(kind);
  const mounted = render(view());
  fireEvent.scroll(mounted.container);
  mounted.rerender(view());
  expect(query).not.toHaveBeenCalled();
  const card = button("Alpha");
  fireEvent.click(card);
  await waitFor(() => expect(onOpen).toHaveBeenCalledTimes(1));
  expect(onOpen).toHaveBeenCalledWith(card, { title: "Alpha", body });
  const offsets = query.mock.calls.map(([, input]) => input.offset);
  expect(offsets.length).toBeGreaterThan(1);
  expect(offsets).toEqual([...new Set(offsets)].sort((a, b) => a! - b!));
  if (kind === "propose") {
    fireEvent.click(card);
    await waitFor(() => expect(onOpen).toHaveBeenCalledTimes(2));
    expect(query).toHaveBeenCalledTimes(offsets.length);
  }
});

it("keeps the original title card intact and shows the entire deferred plan only in PlanViewDialog", async () => {
  const { body, query, view, onOpen } = compressed("bash");
  onOpen.mockImplementation((origin, doc) => {
    render(<I18nProvider forcedLanguage="en"><PlanViewDialog {...doc} originRef={{ current: origin }} onClose={vi.fn()} /></I18nProvider>);
  });
  const mounted = render(view(1, "zh"));
  const card = screen.getByRole("button", { name: "打开计划：Alpha" });
  const original = card.textContent;
  expect(original).toBe("已创建计划Alpha");
  mounted.rerender(view(1, "en"));
  expect(button("Alpha")).toBe(card);
  mounted.rerender(view(1, "zh"));
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(mounted.container.textContent).not.toContain(body.slice(-100));
  expect(query).not.toHaveBeenCalled();
  fireEvent.click(card);
  const dialog = await screen.findByRole("dialog", { name: "Plan · Alpha" });
  expect(dialog.querySelector(".plan-view-doc")?.textContent).toBe(body);
  expect(card.textContent).toBe(original);
  expect(mounted.container.textContent).not.toContain(body.slice(-100));
  expect(mounted.container.querySelector(".plan-view-doc")).toBeNull();
});

it("allows cancellation and explicit retry without opening stale data or falling back to an unrelated plan", async () => {
  const { query, view, onOpen, body } = compressed("draft");
  const pending = Promise.withResolvers<Awaited<ReturnType<typeof query>>>();
  query.mockReturnValueOnce(pending.promise).mockRejectedValueOnce(new Error("session unavailable"));
  render(view());
  const card = button("Alpha");
  fireEvent.click(card);
  fireEvent.click(screen.getByRole("button", { name: "Cancel reading · Alpha" }));
  expect(query.mock.calls[0]![2].aborted).toBe(true);
  await act(async () => { pending.resolve({ source: "runtime", part: "arguments", ref: "stale", version: "v1",
    totalBytes: 2, offset: 0, text: "{}", truncated: false }); });
  fireEvent.click(card);
  const retry = await screen.findByRole("button", { name: "Retry · Alpha" });
  expect(query).toHaveBeenCalledTimes(2);
  expect(onOpen).not.toHaveBeenCalled();
  fireEvent.click(retry);
  await waitFor(() => expect(onOpen).toHaveBeenCalledExactlyOnceWith(card, { title: "Alpha", body }));
});

const reference = "local://alpha-plan.md";
const active = { status: "review", planReference: reference, title: "Alpha", body: "## Goal\n\nLive approval" } as const;

function routed(plan: PlanState | undefined, withOlder = false, reopened: PlanState = active) {
  const { rows, client, body, query } = compressed("bash");
  const shown = withOlder ? [...history(message("older", call("propose", {}, {
    title: "Older", planContent: "# Earlier", planFilePath: reference,
  }))), ...rows] : rows;
  const owner = {};
  const openFile = vi.fn((_path: string, _fallback: () => void) => true);
  const reopen = vi.fn(async () => true);
  const decision = vi.fn(() => true);
  function Surface() {
    const [current, setPlan] = useState(plan);
    const navigation = usePlanNavigation(owner, "session", 1, {
      plan: current, openFile, reopen: async () => {
        const opened = await reopen();
        if (opened) setPlan(reopened);
        return opened;
      },
    });
    return <I18nProvider forcedLanguage="en">
      <TranscriptContentProvider client={client} sessionId="session" childSessionId="child" visible live
        generation={1} rows={shown} loadContent={vi.fn()}>
        <ConvoTranscript rows={shown} planLink={{ onOpen: navigation.openHistory, onSelect: navigation.select,
          liveBody: current?.bodyRef, planFilePath: current?.planReference }} />
      </TranscriptContentProvider>
      {current?.status === "review" && <PlanReviewDeck title={current.title!} body={navigation.reviewBody}
        expanded={navigation.expanded} originRef={navigation.originRef} onExpandedChange={navigation.setExpanded}
        onSaveMarkdown={navigation.complete ? async () => true : undefined} onAction={decision} />}
      {navigation.history && <PlanViewDialog {...navigation.history} historical originRef={navigation.originRef}
        onClose={() => navigation.setExpanded(false)} />}
    </I18nProvider>;
  }
  render(<Surface />);
  return { openFile, reopen, decision, query, body };
}

it.each([false, true])("reopens the actionable review without reading an archive (hidden=%s)", async hidden => {
  const { openFile, reopen, decision, query } = routed(hidden ? { status: "active", reviewHidden: true, planReference: reference } : active);
  fireEvent.click(button("Alpha"));
  const dialog = await screen.findByRole("dialog", { name: "Plan Review · Alpha" });
  expect(reopen).toHaveBeenCalledTimes(hidden ? 1 : 0);
  expect(within(dialog).getByText("Live approval")).toBeTruthy();
  expect(within(dialog).getByRole("button", { name: "Edit" })).toBeTruthy();
  expect(within(dialog).getByRole("button", { name: "Annotate Goal" })).toBeTruthy();
  expect(within(dialog).getByRole("button", { name: "Approve and execute" })).toBeTruthy();
  expect(within(dialog).getByRole("button", { name: "Refine plan" })).toBeTruthy();
  expect(decision).not.toHaveBeenCalled();
  expect(openFile).not.toHaveBeenCalled();
  expect(query).not.toHaveBeenCalled();
});

it.each(["off", "active", "paused"] as const)("opens the file for a retired submission (%s), with history only on failure", async status => {
  const { openFile, reopen, query, body } = routed({ status, planReference: reference });
  fireEvent.click(button("Alpha"));
  expect(openFile).toHaveBeenCalledExactlyOnceWith(reference, expect.any(Function));
  expect(query).not.toHaveBeenCalled();
  expect(screen.queryByRole("dialog")).toBeNull();
  act(() => openFile.mock.calls[0]![1]());
  const dialog = await screen.findByRole("dialog", { name: "Plan · Alpha" });
  expect(dialog.querySelector(".plan-view-doc")?.textContent).toBe(body);
  expect(within(dialog).getByText("Historical version")).toBeTruthy();
  expect(within(dialog).queryByText("Approved")).toBeNull();
  expect(reopen).not.toHaveBeenCalled();
});

it("shares one pending reopen across repeated clicks and waits for the review before showing actions", async () => {
  const { reopen, openFile } = routed({ status: "active", reviewHidden: true, planReference: reference });
  const delayed = Promise.withResolvers<boolean>();
  reopen.mockReturnValueOnce(delayed.promise);
  fireEvent.click(button("Alpha"));
  fireEvent.click(button("Alpha"));
  expect(reopen).toHaveBeenCalledTimes(1);
  expect(screen.queryByRole("dialog")).toBeNull();
  await act(async () => delayed.resolve(true));
  expect(screen.getByRole("dialog", { name: "Plan Review · Alpha" })).toBeTruthy();
  expect(openFile).not.toHaveBeenCalled();
});

it("cannot activate an unrelated review for the newest visible file", () => {
  const { openFile, query } = routed({ ...active, planReference: "local://other-plan.md" });
  fireEvent.click(button("Alpha"));
  expect(openFile).toHaveBeenCalledExactlyOnceWith(reference, expect.any(Function));
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(query).not.toHaveBeenCalled();
});

it("never borrows a newer approval for a prior card even when the file and tool ID are reused", async () => {
  const { openFile, query } = routed(active, true);
  fireEvent.click(button("Older"));
  expect(openFile).toHaveBeenCalledExactlyOnceWith(reference, expect.any(Function));
  fireEvent.click(button("Alpha"));
  act(() => openFile.mock.calls[0]![1]());
  expect(screen.getByRole("dialog", { name: "Plan Review · Alpha" })).toBeTruthy();
  expect(screen.queryByRole("dialog", { name: "Plan · Older" })).toBeNull();
  expect(query).not.toHaveBeenCalled();
});

it.each([false, true])("restores the full body before enabling edits on a clipped live review (hidden=%s)", async hidden => {
  const clipped: PlanState = { ...active, bodyTruncated: true, bodyRef: reviewRef, body: editedPlan.slice(0, 32768) };
  const { openFile, query, body } = routed(hidden ? { status: "active", reviewHidden: true, planReference: reference } : clipped, false, clipped);
  expect(query).not.toHaveBeenCalled();
  fireEvent.click(button("Alpha"));
  const dialog = await screen.findByRole("dialog", { name: "Plan Review · Alpha" });
  expect(within(dialog).getByRole("button", { name: "Edit" })).toBeTruthy();
  expect(dialog.textContent?.includes(editedPlan)).toBe(true);
  expect(dialog.textContent?.includes(body)).toBe(false);
  expect(query.mock.calls.every(([, input]) => input.ref === reviewRef.ref)).toBe(true);
  expect(openFile).not.toHaveBeenCalled();
});

it("keeps saved text beyond the snapshot prefix while the same review is collapsed", () => {
  const owner = {}, prefix = "x".repeat(32768), openFile = vi.fn();
  const { result, rerender } = renderHook(({ generation }) => usePlanNavigation(owner, "s", generation, {
    plan: { ...active, bodyTruncated: true, bodyRef: reviewRef, body: prefix }, openFile,
  }), { initialProps: { generation: 1 } });
  act(() => result.current.setExpanded(true));
  act(() => result.current.saved(prefix + "updated ending"));
  act(() => result.current.setExpanded(false));
  expect(result.current.expanded).toBe(false);
  expect(result.current.reviewBody).toBe(prefix + "updated ending");
  act(() => result.current.setExpanded(true));
  expect(result.current.reviewBody).toBe(prefix + "updated ending");
  rerender({ generation: 2 });
  expect(result.current.expanded).toBe(false);
  expect(result.current.complete).toBe(false);
});

it("never shows another plan when a dismissed file is missing, or retries a review on a retired version", async () => {
  const { reopen, openFile, body } = routed({ status: "active", reviewHidden: true, planReference: reference });
  reopen.mockResolvedValueOnce(false);
  fireEvent.click(button("Alpha"));
  const dialog = await screen.findByRole("dialog", { name: "Plan · Alpha" });
  expect(dialog.querySelector(".plan-view-doc")?.textContent).toBe(body);
  expect(openFile).not.toHaveBeenCalled();
  expect(reopen).toHaveBeenCalledTimes(1);
});

it("cancels a pending plan read on generation change, with no automatic retry or stale dialog", async () => {
  const { query, view, onOpen } = compressed("propose");
  const pending = Promise.withResolvers<Awaited<ReturnType<typeof query>>>();
  query.mockReturnValueOnce(pending.promise);
  const mounted = render(view());
  fireEvent.click(button("Alpha"));
  expect(query).toHaveBeenCalledTimes(1);
  mounted.rerender(view(2));
  expect(query.mock.calls[0]![2].aborted).toBe(true);
  await act(async () => { pending.resolve({ source: "runtime", ref: "old", version: "old", part: "data",
    toolProjection: "native-v1", totalBytes: 2, offset: 0, text: "{}", truncated: false }); });
  expect(onOpen).not.toHaveBeenCalled();
  expect(query).toHaveBeenCalledTimes(1);
});
