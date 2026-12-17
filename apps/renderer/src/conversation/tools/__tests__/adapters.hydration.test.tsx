import { useLayoutEffect } from "react";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { StudioClient } from "@omp-studio/client-contract";
import type { DeferredContentRef, SessionTranscriptReadBlockInput } from "@omp-studio/studio-protocol";
import { TranscriptContentProvider } from "../../../content/TranscriptContent";
import type { BlockPage, OmittedField } from "../../../content/blockReader";
import { expandedBlocksCache } from "../../../content/expandedBlocksCache";
import { I18nProvider } from "../../../i18n";
import { TerminalSessionsProvider, useTerminalStore } from "../../../terminalSessions";
import { type TimelineRow, type ToolView } from "../../conversationViewModel";
import { ToolBody } from "../../ToolBody";
import { mergeToolMedia } from "../envelope";

const command = "  printf 'first'\nprintf 'second'  \n";
const bash: ToolView = { itemId: "owner", toolCallId: "reused", toolName: "bash", status: "succeeded",
  arguments: { command }, argumentsVerbatim: true, result: {
    type: "toolResult", toolCallId: "reused", isError: false, output: "terminal output", toolProjection: "native-v1",
  } };

function connection() {
  const state = { connection: { phase: "bootstrapped", authorityEpoch: 4 } };
  const query = vi.fn<(_name: string, input: SessionTranscriptReadBlockInput, signal: AbortSignal) => Promise<BlockPage>>();
  const client = { query, getState: () => state, subscribe: () => () => {}, onState: () => () => {} } as unknown as StudioClient;
  return { query, client };
}

function field(part: "arguments" | "output" | "data", version = "v1", source: DeferredContentRef["source"] = "runtime"): OmittedField {
  return { location: { itemId: "owner", toolCallId: "reused", part }, toolProjection: "native-v1", omission: {
    state: "deferred", ref: { source, version, part, toolProjection: "native-v1", totalBytes: 128, ref: source + "." + part },
  } };
}
function page(target: OmittedField, text: string, proven = false): BlockPage {
  return { ...target.omission!.ref!, text, offset: 0, truncated: false, ...(proven && { argumentsVerbatim: true }) };
}

function body(client: StudioClient, tool: ToolView, generation = 1, language: "zh" | "en" = "en") {
  const rows: TimelineRow[] = [{ type: "assistant", itemId: tool.itemId ?? "owner", createdAt: "now", status: "completed",
    segments: [{ type: "batch", key: "target", tools: [tool] }] }];
  return <I18nProvider forcedLanguage={language}>
    <TranscriptContentProvider client={client} sessionId="session" childSessionId="child" visible live
      generation={generation} rows={rows} loadContent={async () => {}}>
      <ToolBody tool={tool} />
    </TranscriptContentProvider>
  </I18nProvider>;
}

function toggle(part: string) {
  const bar = document.querySelector<HTMLElement>(`.md-omission[data-part="${part}"]`)!;
  fireEvent.click(within(bar).getByRole("button", { name: /Expand public content|Collapse content/ }));
}
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

it("never writes, pastes or creates a terminal when filling or editing a draft, including trailing newlines and target changes", async () => {
  const api = { create: vi.fn(), write: vi.fn() }, paste = vi.fn();
  const { client, query } = connection();
  vi.stubGlobal("ompStudioTerminal", api);
  const writeText = vi.fn(async (_text: string) => {});
  vi.stubGlobal("navigator", { clipboard: { writeText } });
  function ActiveTerminal() {
    const store = useTerminalStore();
    useLayoutEffect(() => {
      store.hosts.set("running", { term: { paste, dispose: vi.fn() } as never });
      store.activeIds.set("session", "running");
    }, [store]);
    return null;
  }
  const view = (tool: ToolView, language: "zh" | "en" = "en") =>
    <TerminalSessionsProvider><ActiveTerminal />{body(client, tool, 1, language)}</TerminalSessionsProvider>;
  const mounted = render(view(bash));
  await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Copy command" })); });
  expect(writeText).toHaveBeenCalledWith(command);
  fireEvent.click(screen.getByRole("button", { name: "Fill terminal draft" }));
  const draft = screen.getByRole<HTMLTextAreaElement>("textbox");
  expect(draft.value).toEqual(command);
  fireEvent.change(draft, { target: { value: "updated\n" } });
  fireEvent.keyDown(draft, { key: "Enter" });
  for (const lang of ["zh", "en", "zh"] as const) {
    mounted.rerender(view(bash, lang));
    expect(screen.getByRole("textbox")).toBe(draft);
    expect(draft.value).toBe("updated\n");
  }
  mounted.rerender(view({ ...bash, itemId: "second" }));
  expect(screen.queryByRole("textbox")).toBeNull();
  for (const change of [
    { argumentsVerbatim: undefined }, { truncated: true }, { argumentSanitization: { hasRedactions: true as const } },
    { result: { ...bash.result!, output: "Denied by user" } },
    { result: { ...bash.result!, output: 'Tool "bash" is blocked by tool policy.\nReason: Restricted' } },
  ]) {
    mounted.rerender(view({ ...bash, ...change }));
    expect(screen.queryByRole("button", { name: "Fill terminal draft" })).toBeNull();
  }
  expect(query).not.toHaveBeenCalled();
  expect(api.write).not.toHaveBeenCalled();
  expect(paste).not.toHaveBeenCalled();
  expect(api.create).not.toHaveBeenCalled();
});

it("restores arguments, result data and output only on demand and never reuses a cached text as execution evidence", async () => {
  const { client, query } = connection();
  const args = field("arguments"), data = field("data"), output = field("output");
  const tool = { ...bash, arguments: { command: "preview" }, argumentsVerbatim: undefined, truncated: true,
    omittedFields: [args, output, data] };
  const full = JSON.stringify({ command });
  query.mockResolvedValueOnce(page(args, full, true))
    .mockResolvedValueOnce(page(data, JSON.stringify({ exitCode: 0, cwd: "project", wallTimeMs: 1800 })))
    .mockResolvedValueOnce(page(output, "full log"));
  const view = render(body(client, tool));
  expect(query).not.toHaveBeenCalled();
  expect(document.querySelectorAll(".tc-footer .md-omission")).toHaveLength(3);
  expect(screen.queryByRole("button", { name: "Fill terminal draft" })).toBeNull();
  toggle("arguments");
  const open = await screen.findByRole("button", { name: "Fill terminal draft" });
  fireEvent.click(open);
  expect(screen.getByRole<HTMLTextAreaElement>("textbox").value).toBe(command);
  toggle("data");
  await screen.findByText("project");
  expect(document.querySelector(".tc-head")?.textContent).toContain("1.80s");
  toggle("output");
  await screen.findByText("full log");
  expect(view.container.textContent).not.toContain("terminal output");
  expect(view.container.querySelector(".md-expanded-field")).toBeNull();
  toggle("arguments");
  expect(screen.queryByRole("textbox")).toBeNull();
  toggle("arguments");
  expect(view.container.querySelector(".c-cmd")?.textContent).toContain("second");
  expect(screen.queryByRole("button", { name: "Fill terminal draft" })).toBeNull();
  expect(query).toHaveBeenCalledTimes(3);
  view.rerender(body(client, tool, 2));
  expect(view.container.querySelector(".c-cmd")?.textContent).toContain("preview");
  expect(view.container.textContent).not.toMatch(/full log|project/);
});

it.each(["source", "version", "generation"] as const)("revokes a previously proven expansion on %s changes", async change => {
  const { client, query } = connection();
  const target = field("arguments");
  const tool = { ...bash, argumentsVerbatim: undefined, omittedFields: [target] };
  query.mockResolvedValueOnce(page(target, JSON.stringify({ command: "proven" }), true));
  const view = render(body(client, tool));
  toggle("arguments");
  fireEvent.click(await screen.findByRole("button", { name: "Fill terminal draft" }));
  const next = field("arguments", change === "version" ? "v2" : "v1", change === "source" ? "archive" : "runtime");
  view.rerender(body(client, { ...tool, omittedFields: [next] }, change === "generation" ? 2 : 1));
  expect(screen.queryByRole("button", { name: "Fill terminal draft" })).toBeNull();
  expect(screen.queryByRole("textbox")).toBeNull();
  expect(view.container.textContent).not.toContain("proven");
});

it("never revives a late expansion after a version switch, and restores a structured edit rather than a JSON preface", async () => {
  const { query, client } = connection();
  const early = field("data");
  const make = (target: OmittedField): ToolView => ({ ...bash, toolName: "edit", arguments: { path: "sample.ts" },
    omittedFields: [target], result: { ...bash.result!, output: "summary", data: {} } });
  const pending = Promise.withResolvers<BlockPage>();
  query.mockReturnValueOnce(pending.promise);
  const view = render(body(client, make(early)));
  toggle("data");
  const fresh = field("data", "v2");
  view.rerender(body(client, make(fresh)));
  expect(query.mock.calls[0]?.[2].aborted).toBe(true);
  await act(async () => pending.resolve(page(early, JSON.stringify({ diff: "+1│stale" }))));
  expect(view.container.textContent).not.toContain("stale");
  query.mockResolvedValueOnce(page(fresh, JSON.stringify({ perFileResults: [
    { path: "sample.ts", diff: "-1│const old = 1\n+1│const new = 1" },
  ] })));
  toggle("data");
  await waitFor(() => expect(view.container.querySelector(".tc-diff .diff-inline-add")?.textContent).toBe("new"));
  expect(view.container.querySelector(".md-expanded-field")).toBeNull();
  expect(view.container.textContent).not.toContain("summary");
});

it("follows a live argument preview in its read-only window and revokes it before execution", () => {
  const { client, query } = connection();
  const owner: ToolView = { itemId: "owner", toolCallId: "reused", toolName: "bash", status: "running", arguments: {} };
  const show = (text: string) => body(client, { ...owner, argsPreview: { key: "command", text } });
  const view = render(show("echo start"));
  fireEvent.click(screen.getByRole("button", { name: "Open in a separate window" }));
  const dialog = screen.getByRole("dialog");
  expect(dialog.querySelector(".md-document-text")?.textContent).toBe("echo start");
  view.rerender(show("echo next"));
  expect(screen.getByRole("dialog")).toBe(dialog);
  expect(dialog.querySelector(".md-document-text")?.textContent).toBe("echo next");
  view.rerender(body(client, { ...owner, arguments: { command: "echo final" } }));
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(document.body.textContent).not.toContain("echo next");
  expect(query).not.toHaveBeenCalled();
});

it("opens a read-only local viewer without another query or cache charge", async () => {
  const { client, query } = connection();
  const view = render(body(client, bash));
  const before = expandedBlocksCache.diagnostics();
  fireEvent.click(screen.getByRole("button", { name: "Open in a separate window" }));
  const dialog = await screen.findByRole("dialog");
  expect(dialog.querySelector(".md-document-text")?.textContent).toBe("terminal output");
  expect(dialog.querySelector("textarea, [contenteditable=true]")).toBeNull();
  expect(query).not.toHaveBeenCalled();
  expect(expandedBlocksCache.diagnostics()).toEqual(before);
  view.rerender(body(client, bash, 2));
  expect(screen.queryByRole("dialog")).toBeNull();
});

it("preserves media by frame identity and digest when a compacted prefix did not retain all references", () => {
  const image = (frameId: string, data?: string) => ({ computerFrame: { sessionId: "session", frameId }, ...(data && { data }) });
  const restored = mergeToolMedia({ media: [image("b", "pixelB"), { digest: "d", data: "pixelD" }] },
    { media: [image("a"), { digest: "c" }, { digest: "d" }, image("b")] });
  expect(restored).toEqual({ media: [image("a"), { digest: "c" }, { digest: "d", data: "pixelD" }, image("b", "pixelB")] });
});

it("discards the local document when an old wrapper loses its public projection", async () => {
  const { client, query } = connection();
  const mounted = render(body(client, bash));
  fireEvent.click(screen.getByRole("button", { name: "Open in a separate window" }));
  expect((await screen.findByRole("dialog")).textContent).toContain("terminal output");
  mounted.rerender(body(client, { ...bash, result: { ...bash.result!, toolProjection: "mcp-summary" } }));
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(document.body.textContent).not.toContain("terminal output");
  expect(query).not.toHaveBeenCalled();
});

it.each(["runtime", "archive"] as const)("replaces the open document on same-version source change from %s", async source => {
  const { client, query } = connection();
  const tool = (origin: DeferredContentRef["source"]): ToolView => {
    const output = field("output", "public", origin);
    const ref = { ...output.omission!.ref!, toolProjection: "mcp-v1" as const };
    return { ...bash, toolName: "mcp__catalog",
      result: { ...bash.result!, toolProjection: "mcp-v1", output: "preview" },
      omittedFields: [{ ...output, toolProjection: ref.toolProjection, omission: { state: "deferred", ref } }] };
  };
  const current = tool(source);
  const mounted = render(body(client, current));
  expect(query).not.toHaveBeenCalled();
  query.mockResolvedValueOnce(page(current.omittedFields![0]!, "trusted source"));
  const header = mounted.container.querySelector<HTMLElement>(".tc-head")!;
  fireEvent.click(within(header).getByRole("button", { name: "Open in a separate window" }));
  await screen.findByText("trusted source");
  const delayed = Promise.withResolvers<BlockPage>();
  query.mockReturnValueOnce(delayed.promise);
  const origin = source === "runtime" ? "archive" : "runtime";
  mounted.rerender(body(client, tool(origin)));
  expect(document.body.textContent).not.toContain("trusted source");
  expect(query.mock.calls[1]?.[1]).toMatchObject({ offset: 0, ref: origin + ".output" });
  expect(screen.getByRole("button", { name: "Copy this page" }).hasAttribute("disabled")).toBe(true);
  await act(async () => delayed.resolve(page(field("output", "public", origin), "untrusted")));
  expect(document.body.textContent).not.toContain("untrusted");
  expect(screen.getByRole("button", { name: "Copy this page" }).hasAttribute("disabled")).toBe(true);
});

it("matches same-sized images by their original ordinals when the first one was dropped", () => {
  const first = { type: "image", width: 8, height: 8, originalIndex: 0 };
  const second = { ...first, originalIndex: 1 };
  expect(mergeToolMedia({ media: [{ ...second, data: "pixelB" }] }, { media: [first, second] }))
    .toEqual({ media: [first, { ...second, data: "pixelB" }] });
});
