import { ConversationItemView, userBlockText } from "../conversation/ConversationItemView";
import { buildPersistedTimelineRow, emptyConversationState } from "../conversation/conversationViewModel";
import { projectUserMessageBlocks, type ConversationContentBlock } from "@omp-studio/studio-protocol";
import type { TimelineRow, ToolView } from "../conversation/conversationViewModel";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { StudioClient } from "@omp-studio/client-contract";
import type { DeferredContentRef, SessionTranscriptReadBlockInput } from "@omp-studio/studio-protocol";
import { I18nProvider } from "../i18n";
import { TranscriptContentProvider } from "./TranscriptContent";
import { TruncatedBlockBar } from "./blocks/TruncatedBlockBar";
import type { BlockPage, OmittedField } from "./blockReader";

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

const location = { itemId: "owner", toolCallId: "tool", part: "output" } as const;
const ref: DeferredContentRef = { source: "runtime", ref: "runtime.opaque", version: "version", totalBytes: 400000, part: "output" };
const field: OmittedField = { location, omission: { state: "deferred", ref } };

function connection() {
  const state = (authorityEpoch: number, resyncRequired = false) => ({ connection: { phase: "bootstrapped", authorityEpoch, resyncRequired } });
  let notify: ((value: ReturnType<typeof state>) => void) | undefined;
  const query = vi.fn(async (_name: string, input: SessionTranscriptReadBlockInput, _signal: AbortSignal): Promise<BlockPage> =>
    input.offset ? { ...ref, text: "second page", offset: input.offset, truncated: false }
      : { ...ref, text: "first page", offset: 0, nextOffset: 10000, truncated: true });
  const client = {
    query, subscribe: () => () => {}, getState: () => state(19),
    onState(listener: typeof notify) { notify = listener; return () => { notify = undefined; }; },
  } as unknown as StudioClient;
  return { client, query, announce: (epoch: number, resync = false) => act(() => notify?.(state(epoch, resync))) };
}

function view(client: StudioClient | null, fields: OmittedField[] = [field], language: "zh" | "en" = "zh", live = true, session = "parent") {
  return <I18nProvider forcedLanguage={language}>
    <TranscriptContentProvider client={client} sessionId={session} agentId="agent" childSessionId="child" visible live={live} loadContent={async () => {}}>
      <TruncatedBlockBar fields={fields}><p>preview</p></TruncatedBlockBar>
    </TranscriptContentProvider>
  </I18nProvider>;
}
const click = (name: string) => fireEvent.click(screen.getByRole("button", { name }));

it("resumes a read-only child window across epoch changes, same-epoch reconnect and archive failover", async () => {
  const { client, query, announce } = connection();
  const writeText = vi.fn();
  vi.stubGlobal("navigator", { clipboard: { writeText } });
  const mounted = render(view(client));
  click("在独立窗口查看");
  await screen.findByText("first page");
  expect(query.mock.calls[0]).toMatchObject(["session.transcript.readBlock", {
    sessionId: "parent", agentId: "agent", childSessionId: "child", ref: "runtime.opaque", version: "version",
  }, expect.anything()]);
  click("下一页");
  await screen.findByText("second page");
  expect(screen.queryByText("first page")).toBeNull();
  click("关闭自动折行");
  mounted.rerender(view(client, [field], "en"));
  expect(screen.getByRole("button", { name: "Wrap lines" })).toBeDefined();
  expect(screen.getByText("Page 2")).toBeDefined();
  click("Copy this page");
  expect(writeText).toHaveBeenCalledWith("second page");
  click("Minimize window");
  click("Restore content window");
  expect(query).toHaveBeenCalledTimes(2);
  mounted.rerender(view(client));
  announce(2);
  await waitFor(() => expect(query).toHaveBeenCalledTimes(3));
  const relocated = { sessionId: "parent", agentId: "agent", childSessionId: "child", offset: 10000,
    relocate: { ...location, previousVersion: "version" } };
  expect(query.mock.calls[2]![1]).toMatchObject(relocated);
  expect(query.mock.calls[2]![1].ref).toBeUndefined();
  announce(2, true);
  announce(2);
  await waitFor(() => expect(query).toHaveBeenCalledTimes(4));
  expect(query.mock.calls[3]![1]).toMatchObject(relocated);
  query.mockResolvedValueOnce({ ...ref, source: "archive", ref: "archive.new", version: "replacement",
    offset: 0, text: "<img src='https://example.invalid/'>", truncated: false, restartedFromZero: true });
  mounted.rerender(view(client, [field], "zh", false));
  await screen.findByText("内容已更新，已从首页重新读取");
  expect(query.mock.calls[4]![1]).toMatchObject(relocated);
  expect(screen.getByText("第 1 页")).toBeDefined();
  expect(screen.queryByRole("img")).toBeNull();
  expect(screen.queryByText("second page")).toBeNull();
  expect(screen.getByRole("button", { name: "上一页" }).hasAttribute("disabled")).toBe(true);
  click("关闭内容窗口");
  expect(screen.queryByRole("dialog")).toBeNull();
});

it("cancels an obsolete page and never displays a late response after changing sessions", async () => {
  const { client, query } = connection();
  const pending = Promise.withResolvers<BlockPage>();
  query.mockReturnValueOnce(pending.promise);
  const mounted = render(view(client));
  click("在独立窗口查看");
  await screen.findByText("正在读取…");
  mounted.rerender(view(client, [field], "zh", true, "elsewhere"));
  expect(query.mock.calls[0]![2].aborted).toBe(true);
  await act(async () => { pending.resolve({ ...ref, text: "late response", offset: 0, truncated: false }); });
  expect(screen.queryByText("late response")).toBeNull();
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(query).toHaveBeenCalledTimes(1);
});

it("keeps cached inline expansions live, and relocates legacy rows without a token", async () => {
  const { client, query, announce } = connection();
  const small = { ...ref, totalBytes: 12 };
  query.mockResolvedValue({ ...small, offset: 0, text: "full content", truncated: false });
  const fields: OmittedField[] = [{ location, omission: { state: "deferred", ref: small } }];
  const mounted = render(view(client, fields));
  click("展开完整内容");
  await screen.findByText("full content");
  expect(screen.queryByText("preview")).toBeNull();
  click("收起全文");
  expect(screen.getByText("preview")).toBeDefined();
  click("展开完整内容");
  expect(screen.getByText("full content")).toBeDefined();
  expect(query).toHaveBeenCalledTimes(1);
  query.mockResolvedValueOnce({ ...small, offset: 0, version: "revised", text: "new response", truncated: false, restartedFromZero: true });
  announce(20);
  await screen.findByText("new response");
  expect(query.mock.calls[1]![1].relocate).toMatchObject(location);
  mounted.rerender(view(client, [{ location }]));
  click("展开完整内容");
  await screen.findByText("full content");
  expect(query.mock.calls[2]![1].relocate).toEqual(location);
});

it("exposes no read action for unavailable and redacted fields or demo data", () => {
  const { client, query } = connection();
  const mounted = render(view(client, [
    { location, omission: { state: "redacted" } },
    { location: { ...location, part: "data" }, omission: { state: "unavailable", reason: "binary_image" } },
  ]));
  expect(screen.getByText(/已脱敏/)).toBeDefined();
  expect(screen.getByText(/未包含二进制图像/)).toBeDefined();
  expect(screen.queryByRole("button")).toBeNull();
  mounted.rerender(view(null));
  expect(screen.queryByRole("button")).toBeNull();
  expect(query).not.toHaveBeenCalled();
});

it.each([true, false])("revokes an open MCP page on an unproven or failed source switch, legacy=%s", async legacy => {
  const { query, client } = connection();
  const projected = { ...ref, toolProjection: "mcp-v1" as const };
  const target = { ...field, toolProjection: "mcp-v1" as const, omission: { state: "deferred" as const, ref: projected } };
  query.mockResolvedValueOnce({ ...projected, text: "trusted old", offset: 0, nextOffset: 22000, truncated: true });
  query.mockResolvedValueOnce({ ...projected, text: "trusted next", offset: 22000, truncated: false });
  const mounted = render(view(client, [target]));
  click("在独立窗口查看");
  await screen.findByText("trusted old");
  click("下一页");
  await screen.findByText("trusted next");
  const slow = Promise.withResolvers<BlockPage>();
  query.mockReturnValueOnce(slow.promise);
  mounted.rerender(view(client, [target], "zh", false));
  expect(screen.queryByText("trusted next")).toBeNull();
  expect(query.mock.calls.at(-1)?.[1].offset).toBe(22000);
  await act(async () => {
    if (legacy) slow.resolve({ ...ref, source: "archive", ref: "archive.other", text: "private next", offset: 22000, truncated: false });
    else slow.reject(new Error("unavailable"));
  });
  await screen.findByText("重试");
  expect(document.body.textContent).not.toMatch(/trusted next|private next/);
  expect(screen.getByRole("button", { name: /复制.*页/ }).hasAttribute("disabled")).toBe(true);
});

it("drops an expanded cached MCP result synchronously on reset, including its copy action", async () => {
  const { client, query, announce } = connection();
  const projected = { ...ref, toolProjection: "mcp-v1" as const, totalBytes: 12 };
  query.mockResolvedValueOnce({ ...projected, text: "trusted text", offset: 0, truncated: false });
  const fields: OmittedField[] = [{ location, toolProjection: "mcp-v1", omission: { state: "deferred", ref: projected } }];
  render(view(client, fields));
  click("展开完整内容");
  await screen.findByText("trusted text");
  click("收起全文");
  click("展开完整内容");
  expect(query).toHaveBeenCalledTimes(1);
  const pending = Promise.withResolvers<BlockPage>();
  query.mockReturnValueOnce(pending.promise);
  announce(20);
  expect(screen.queryByText("trusted text")).toBeNull();
  expect(screen.queryByRole("button", { name: /复制全文/ })).toBeNull();
  await act(async () => pending.resolve({ ...ref, source: "archive", ref: "archive.other", totalBytes: 12,
    text: "private next", offset: 0, truncated: false }));
  await screen.findByText("重试");
  expect(document.body.textContent).not.toContain("private next");
});

it.each(["NEW", "", undefined])("revokes the old open document when a large receipt settles to %j", async replacement => {
  const { client, query } = connection();
  const receipt = { ...ref, totalBytes: 820004, toolProjection: "native-v1" as const };
  const pending: OmittedField = { location, toolProjection: "native-v1", omission: { state: "deferred", ref: receipt } };
  const tool: ToolView = {
    toolName: "bash", itemId: "owner", toolCallId: "tool", status: "running", omittedFields: [pending],
    result: { type: "toolResult", toolCallId: "tool", toolProjection: "native-v1", isError: false,
      data: { async: { state: "running", jobId: "job" } } },
  };
  const show = (selected: ToolView) => {
    const rows: TimelineRow[] = [{ type: "assistant", itemId: "owner", createdAt: "now", status: "completed",
      segments: [{ type: "batch", key: "k", tools: [selected] }] }];
    return <I18nProvider forcedLanguage="zh"><TranscriptContentProvider client={client} sessionId="s" visible live rows={rows} loadContent={async () => {}}>
      <TruncatedBlockBar fields={selected.omittedFields} />
    </TranscriptContentProvider></I18nProvider>;
  };
  query.mockResolvedValueOnce({ ...receipt, text: "OLD-RECEIPT", offset: 0, truncated: true, nextOffset: 10000 });
  const mounted = render(show(tool));
  click("在独立窗口查看");
  await screen.findByText("OLD-RECEIPT");
  const { omittedFields: _oldFields, ...clean } = tool;
  if (replacement !== undefined) query.mockResolvedValueOnce({
    ...receipt, version: "v2", totalBytes: replacement.length, text: replacement, offset: 0, truncated: false,
  });
  mounted.rerender(show({ ...clean, status: "succeeded", result: {
    type: "toolResult", isError: false, toolCallId: "tool", data: { async: { state: "completed", jobId: "job" } },
    ...(replacement === undefined ? { toolProjection: "mcp-summary" as const } : { toolProjection: "native-v1" as const, output: replacement }),
  } }));
  expect(screen.queryByText("OLD-RECEIPT")).toBeNull();
  if (replacement === undefined) {
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(query).toHaveBeenCalledTimes(1);
  } else {
    await waitFor(() => expect(query).toHaveBeenCalledTimes(2));
    expect(query.mock.calls[1]?.[1]).toMatchObject({ relocate: { ...location, previousVersion: ref.version } });
    expect(document.querySelector(".md-document-text")?.textContent).toBe(replacement);
  }
});

function textBlock(text: string, id: string): ConversationContentBlock {
  return { type: "text", text, truncated: true, omissions: { text: { state: "deferred", ref: {
    source: "runtime", ref: id, version: "v1", part: "text", totalBytes: 48,
  } } } };
}

function userRow(content: readonly ConversationContentBlock[]) {
  const row = buildPersistedTimelineRow(emptyConversationState(), {
    kind: "message", itemId: "user", parentId: null, role: "user", createdAt: "2026-01-01T00:00:00Z", content,
  });
  if (row.type !== "user") throw new Error("Expected a user row");
  return row;
}

it.each([
  ["A\n", "B", "A\n\nX\nB"],
  ["A", "\nB", "A\nX\n\nB"],
])("restores a middle block between %j and %j without guessing a newline", (first, last, expected) => {
  const content = Object.freeze([{ type: "text", text: first } as const, textBlock("", "middle"), { type: "text", text: last } as const]);
  const row = userRow(content);
  expect(row.text).toBe("A\n\n\nB");
  expect(row.blocks).toBe(content);
  expect(userBlockText(row, new Map([[1, "X"]]))).toBe(expected);
});

it("restores independent user fields in reverse order, retaining an unavailable image position, tail and exact copied text", async () => {
  const { client, query } = connection();
  const first = Promise.withResolvers<BlockPage>(), second = Promise.withResolvers<BlockPage>();
  query.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
  const content = [textBlock("a", "first"), ...projectUserMessageBlocks([{ type: "image" }]),
    textBlock("b", "second"), { type: "text" as const, text: "tail" }];
  const row = userRow(content);
  expect(row.omittedFields?.map(field => field.location.blockIndex)).toEqual([0, 1, 2]);
  const writeText = vi.fn(async (_text: string) => {});
  vi.stubGlobal("navigator", { clipboard: { writeText } });
  const mounted = render(<I18nProvider forcedLanguage="en">
    <TranscriptContentProvider client={client} sessionId="s" visible live loadContent={async () => {}}>
      <ConversationItemView row={row} />
    </TranscriptContentProvider>
  </I18nProvider>);
  expect(query).not.toHaveBeenCalled();
  const controls = screen.getAllByRole("button", { name: "Show full content" });
  for (const button of controls) fireEvent.click(button);
  const page = { ...ref, offset: 0, part: "text" as const, version: "v1", totalBytes: 48, truncated: false };
  await act(async () => second.resolve({ ...page, ref: "second", text: "BETA\n" }));
  expect(mounted.container.textContent).toContain("BETA");
  await act(async () => first.resolve({ ...page, ref: "first", text: "ALPHA" }));
  expect(mounted.container.textContent).toMatch(/ALPHA[\s\S]*BETA[\s\S]*tail/);
  expect(mounted.container.querySelector(".md-omission.is-disabled")?.textContent).toMatch(/image/i);
  await act(async () => { click("Copy message"); });
  expect(writeText).toHaveBeenCalledWith("ALPHA\n\nBETA\n\ntail");
  fireEvent.click(controls[0]!);
  expect(mounted.container.textContent).not.toContain("ALPHA");
  expect(mounted.container.textContent).toContain("BETA");
  expect(row.text).toBe("a\n\nb\ntail");
});

it("isolates identical field addresses from two children and cancels an in-flight read on branch changes", async () => {
  const { client, query } = connection();
  const small = { ...ref, totalBytes: 12 };
  const target: OmittedField = { location, omission: { state: "deferred", ref: small } };
  const child = (id: string, generation: number) =>
    <TranscriptContentProvider key={id} client={client} sessionId="parent" agentId="agent" childSessionId={id}
      visible live generation={generation} loadContent={async () => {}}>
      <TruncatedBlockBar fields={[target]}>sample</TruncatedBlockBar>
    </TranscriptContentProvider>;
  const both = (generation: number) => <I18nProvider forcedLanguage="zh">{child("a", 1)}{child("b", generation)}</I18nProvider>;
  query.mockImplementation(async (_, input) => ({ ...small, text: "child " + input.childSessionId, offset: 0, truncated: false }));
  const mounted = render(both(1));
  fireEvent.click(screen.getAllByRole("button", { name: "展开完整内容" })[0]!);
  await screen.findByText("child a");
  click("展开完整内容");
  await screen.findByText("child b");
  expect(query).toHaveBeenCalledTimes(2);
  mounted.rerender(both(2));
  const delayed = Promise.withResolvers<BlockPage>();
  query.mockReturnValueOnce(delayed.promise);
  click("展开完整内容");
  mounted.rerender(both(3));
  expect(query.mock.calls[2]?.[2].aborted).toBe(true);
  await act(async () => delayed.resolve({ ...small, text: "old branch", offset: 0, truncated: false }));
  expect(screen.getByText("child a")).toBeDefined();
  expect(screen.queryByText("child b")).toBeNull();
  expect(screen.queryByText("old branch")).toBeNull();
});
