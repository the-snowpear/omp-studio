import { selectOption } from "../test/selectOption";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { StudioClient } from "@omp-studio/client-contract";
import { I18nProvider } from "../i18n";
import { PreviewModeProvider } from "../preview/PreviewContext";
import { DisassemblerDatabaseTools } from "./DisassemblerDatabaseTools";
import { ResourcesPane } from "./ResourcesPane";
import { PREVIEW_DISASSEMBLER, PREVIEW_DISASSEMBLER_VIEWS } from "../preview/disassemblerDatabaseToolsPreview";
vi.mock("../hostError", () => ({ waitReceipt: async (client: { results: Record<string, unknown> }, id: string) => client.results[id], hostErrorMessage: (error: Error) => error.message }));
vi.mock("./CapabilityEditor", () => ({ CapabilityEditor: ({ label, value, onChange, readOnly }: { label: string; value: string; onChange?: (value: string) => void; readOnly?: boolean }) => <textarea aria-label={label} value={value} readOnly={readOnly} onChange={event => onChange?.(event.target.value)} /> }));
afterEach(() => { cleanup(); localStorage.clear(); });

async function selectDatabase() {
  fireEvent.click(screen.getByRole("combobox", { name: "IDA 数据库" }));
  fireEvent.click(await screen.findByRole("option", { name: "sample.exe · open" }));
}

it("IDA preview requires exact operation review and never reaches Host", async () => {
  localStorage.setItem("omp.previewMode", "1");
  const client = { command: vi.fn(), query: vi.fn() } as unknown as StudioClient;
  render(<I18nProvider forcedLanguage="zh"><PreviewModeProvider switchEnabled><DisassemblerDatabaseTools client={client} sessionId="s" available /></PreviewModeProvider></I18nProvider>);
  await selectDatabase();
  fireEvent.click(screen.getByRole("button", { name: "修改数据库" }));
  selectOption(screen.getByRole("combobox", { name: "IDA 操作" }), "保存数据库");
  fireEvent.click(screen.getByRole("button", { name: "检查操作" }));
  expect(await screen.findByRole("dialog", { name: "确认反汇编操作" })).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "确认执行" }));
  expect(await screen.findByText("演示操作已完成")).toBeTruthy();
  expect(client.command).not.toHaveBeenCalled(); expect(client.query).not.toHaveBeenCalled();
});

it("resource preview reads local fixtures without Host calls", async () => {
  localStorage.setItem("omp.previewMode", "1");
  const client = { command: vi.fn(), query: vi.fn() } as unknown as StudioClient;
  render(<I18nProvider forcedLanguage="zh"><PreviewModeProvider switchEnabled><ResourcesPane client={client} sessionId="s" available /></PreviewModeProvider></I18nProvider>);
  const uriTab = screen.queryByRole("tab", { name: /URI/ });
  if (uriTab) fireEvent.click(uriTab);
  fireEvent.change(screen.getByLabelText("Resource URI"), { target: { value: "local://notes.md" } });
  fireEvent.click(screen.getByRole("button", { name: "读取" }));
  await waitFor(() => expect(screen.getByDisplayValue(/This is a local preview/)).toBeTruthy());
  expect(client.command).not.toHaveBeenCalled(); expect(client.query).not.toHaveBeenCalled();
});

it.each(["resources", "disassembler"])("%s releases busy state after a late response from the previous session", async kind => {
  let complete!: (value: unknown) => void;
  const pending = new Promise(resolve => { complete = resolve; });
  const results: Record<string, unknown> = { status: { result: PREVIEW_DISASSEMBLER }, read: pending };
  const ids = kind === "disassembler" ? ["disassembler.status", "disassembler.query", "disassembler.edit.prepare", "disassembler.edit.apply"] : ["resource.read"];
  const client = { results, query: vi.fn(async () => ({ capabilities: ids.map(id => ({ id, grade: "native" })) })), command: vi.fn(async (name: string) => ({ requestId: name === "disassembler.status" ? "status" : "read" })) } as unknown as StudioClient;
  const surface = (sessionId: string) => <I18nProvider forcedLanguage="zh"><PreviewModeProvider switchEnabled>{kind === "disassembler" ? <DisassemblerDatabaseTools client={client} sessionId={sessionId} available /> : <ResourcesPane client={client} sessionId={sessionId} available />}</PreviewModeProvider></I18nProvider>;
  const { rerender } = render(surface("first"));
  if (kind === "disassembler") await selectDatabase();
  else { const tab = screen.queryByRole("tab", { name: /URI/ }); if (tab) fireEvent.click(tab); fireEvent.change(screen.getByLabelText("Resource URI"), { target: { value: "local://notes.md" } }); }
  await waitFor(() => expect(screen.getByRole("button", { name: "读取" })).toHaveProperty("disabled", false));
  fireEvent.click(screen.getByRole("button", { name: "读取" }));
  await waitFor(() => expect(screen.getByRole("button", { name: /读取/ })).toHaveProperty("disabled", true));
  rerender(surface("second"));
  await act(async () => { complete({ result: { text: "stale first session", offset: 0, total: 1, truncated: false } }); await pending; });
  if (kind === "disassembler") await selectDatabase();
  else { const tab = screen.queryByRole("tab", { name: /URI/ }); if (tab) fireEvent.click(tab); fireEvent.change(screen.getByLabelText("Resource URI"), { target: { value: "local://notes.md" } }); }
  await waitFor(() => expect(screen.getByRole("button", { name: "读取" })).toHaveProperty("disabled", false));
  expect(screen.queryByDisplayValue("stale first session")).toBeNull();
});

it("pages the original IDA view and version even if the address draft changed", async () => {
  const results = { "disassembler.status": { result: PREVIEW_DISASSEMBLER }, "disassembler.query": { result: { text: "first page", total: 120, offset: 0, nextOffset: 100, truncated: false } } };
  const command = vi.fn(async (kind: string) => ({ requestId: kind }));
  const client = { command, results, query: vi.fn(async () => ({ capabilities: ["disassembler.status", "disassembler.query"].map(id => ({ id, grade: "native" })) })) } as unknown as StudioClient;
  render(<I18nProvider forcedLanguage="zh"><PreviewModeProvider switchEnabled><DisassemblerDatabaseTools client={client} sessionId="s" available /></PreviewModeProvider></I18nProvider>);
  await selectDatabase();
  selectOption(screen.getByRole("combobox", { name: "查看内容" }), "函数");
  fireEvent.change(screen.getByLabelText("地址 / 符号"), { target: { value: "main" } });
  fireEvent.click(screen.getByRole("button", { name: "读取" }));
  await screen.findByDisplayValue("first page");
  fireEvent.change(screen.getByLabelText("地址 / 符号"), { target: { value: "other" } });
  fireEvent.click(screen.getByRole("button", { name: "下一页" }));
  await waitFor(() => expect(command).toHaveBeenLastCalledWith("disassembler.query", { sessionId: "s", dbId: "demo-db", identity: "preview-demo-db", version: 1, view: "functions", target: "main", offset: 100 }));
});

it.each([false, true])("switches from IDA Functions to Ghidra Overview (preview=%s)", async preview => {
  const page = (text: string) => ({ result: { text, total: 1, offset: 0, truncated: false } });
  const results = { "disassembler.status": { result: PREVIEW_DISASSEMBLER }, functions: page("IDA functions"), overview: page("Ghidra overview") };
  const command = vi.fn(async (kind: string, input: { view?: string }) => ({ requestId: input.view ?? kind }));
  const query = vi.fn(async () => ({ capabilities: ["disassembler.status", "disassembler.query"].map(id => ({ id, grade: "native" })) }));
  const client = { command, results, query } as unknown as StudioClient;
  const surface = (language: "zh" | "en") => <I18nProvider forcedLanguage={language}><PreviewModeProvider>
    <DisassemblerDatabaseTools client={client} sessionId="s" available />
  </PreviewModeProvider></I18nProvider>;
  if (preview) window.history.replaceState(null, "", "?preview=1&marks=off");
  try {
    const mounted = render(surface("zh"));
    await selectDatabase();
    selectOption(screen.getByRole("combobox", { name: "查看内容" }), "函数");
    const functions = preview ? PREVIEW_DISASSEMBLER_VIEWS.functions : "IDA functions";
    fireEvent.click(screen.getByRole("button", { name: "读取" }));
    expect(await screen.findByRole("textbox", { name: "数据库视图内容" })).toHaveProperty("value", functions);

    selectOption(screen.getByRole("combobox", { name: "IDA 数据库" }), "parser.dll · open");
    expect(screen.queryByRole("textbox", { name: "数据库视图内容" })).toBeNull();
    expect(screen.getByRole("combobox", { name: "查看内容" }).textContent).toBe("概览");
    fireEvent.click(screen.getByRole("button", { name: "读取" }));
    const contents = await screen.findByRole<HTMLTextAreaElement>("textbox", { name: "数据库视图内容" });
    expect(contents.value).toMatch(preview ? /Module +parser\.dll/ : "Ghidra overview");

    const target = screen.getByLabelText("地址 / 符号");
    fireEvent.change(target, { target: { value: "main" } });
    fireEvent.click(screen.getByRole("combobox", { name: "查看内容" }));
    expect(screen.getByRole("option", { name: "函数" })).toHaveProperty("disabled", true);
    expect(screen.getByText(/Ghidra 没有单独的函数列表视图/)).toBeTruthy();
    mounted.rerender(surface("en"));
    expect(screen.getByRole("option", { name: "Functions" })).toHaveProperty("disabled", true);
    expect(screen.getByText(/Ghidra has no separate Functions view/)).toBeTruthy();
    expect(screen.getByLabelText("Address / symbol")).toHaveProperty("value", "main");
    mounted.rerender(surface("zh"));
    expect(screen.getByRole("option", { name: "函数" })).toHaveProperty("disabled", true);
    expect(screen.getByLabelText("地址 / 符号")).toBe(target);
    if (preview) {
      expect(command).not.toHaveBeenCalled();
      expect(query).not.toHaveBeenCalled();
    } else {
      expect(command.mock.calls.filter(([kind]) => kind === "disassembler.query").map(([, input]) => input)).toMatchObject([
        { dbId: "demo-db", view: "functions" }, { dbId: "demo-library", view: "overview" },
      ]);
    }
  } finally { window.history.replaceState(null, "", "/"); }
});

it("consumes the reviewed token once and does not offer replay after a failed commit", async () => {
  const results = { "disassembler.status": { result: PREVIEW_DISASSEMBLER }, "disassembler.edit.prepare": { result: { token: "one-time-token", edit: { action: "save", dbId: "demo-db" }, identity: "preview-demo-db", version: 1, expiresAt: Date.now() + 300_000 } } };
  const command = vi.fn(async (kind: string) => { if (kind === "disassembler.edit.apply") throw Error("Database changed; review again"); return { requestId: kind }; });
  const client = { command, results, query: vi.fn(async () => ({ capabilities: ["disassembler.status", "disassembler.query", "disassembler.edit.prepare", "disassembler.edit.apply"].map(id => ({ id, grade: "native" })) })) } as unknown as StudioClient;
  render(<I18nProvider forcedLanguage="zh"><PreviewModeProvider switchEnabled><DisassemblerDatabaseTools client={client} sessionId="s" available /></PreviewModeProvider></I18nProvider>);
  await selectDatabase();
  fireEvent.click(screen.getByRole("button", { name: "修改数据库" }));
  selectOption(screen.getByRole("combobox", { name: "IDA 操作" }), "保存数据库");
  fireEvent.click(screen.getByRole("button", { name: "检查操作" }));
  fireEvent.click(await screen.findByRole("button", { name: "确认执行" }));
  await screen.findByText("Database changed; review again");
  expect(command).toHaveBeenCalledWith("disassembler.edit.apply", { sessionId: "s", token: "one-time-token" });
  expect(screen.queryByRole("button", { name: "确认执行" })).toBeNull();
});
