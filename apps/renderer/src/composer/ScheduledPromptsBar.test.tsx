import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { ClientBootstrap, StudioClient } from "@omp-studio/client-contract";
import type { ScheduledPromptsReadModel } from "@omp-studio/studio-protocol";
import { I18nProvider } from "../i18n";
import { PreviewModeProvider } from "../preview/PreviewContext";
import { PREVIEW_MODE_STORAGE_KEY } from "../preview/mode";
import { selectOption } from "../test/selectOption";
import { useRef, useState } from "react";
import { ScheduledPromptsBar, type ScheduledPromptAction, type ScheduledPromptsHandle } from "./ScheduledPromptsBar";
import { ComposerTray } from "./ComposerTray";
import { executeSlashCommand, type SlashExecution } from "./executeSlash";
import { visibleSlashCatalog } from "./commands";

afterEach(() => { cleanup(); localStorage.clear(); history.replaceState(null, "", "/"); vi.useRealTimers(); });
const capabilities = { capabilities: ["list", "add", "cancel", "cancelAll"].map(verb => ({ id: `session.schedule.${verb}`, grade: "stable" })) } as ClientBootstrap["capabilityManifest"];

it.each([false, true])("opens the schedule form and applies slash mutations in preview=%s", async preview => {
  if (preview) history.replaceState(null, "", "/?preview=1&marks=off");
  let result: ScheduledPromptsReadModel = { sessionId: "s", prompts: [] };
  const receipts: Record<string, unknown> = {};
  const command = vi.fn(async (name: string, input: { text?: string }) => {
    if (name === "session.schedule.add") result = { sessionId: "s", prompts: [
      { id: 1, text: input.text!, createdAt: Date.now(), dueAt: Date.now() + 600_000 },
    ] };
    const requestId = String(Object.keys(receipts).length);
    receipts[requestId] = { status: "completed", result: { result } };
    return { requestId };
  });
  const client = { command, getState: () => ({ commands: receipts }) } as unknown as StudioClient;
  const schedule = visibleSlashCatalog(false).find(row => row.name === "schedule")!;
  function ComposerSchedule() {
    const ref = useRef<ScheduledPromptsHandle>(null);
    const [openRequest, setOpenRequest] = useState<{ view: "add" | "list" }>();
    const dispatch = (args: string) => executeSlashCommand(schedule, args, {
      client, preview, sessionId: "s", zh: false,
      onNativeUi: (_ui, value) => setOpenRequest({ view: value === "list" ? "list" : "add" }),
      onSchedule: bound => ref.current!.run({ ...bound.input, kind: bound.name } as ScheduledPromptAction),
    } as SlashExecution);
    return <>
      <button onClick={() => void dispatch("")}>/schedule</button>
      <button onClick={() => void dispatch("list")}>/schedule list</button>
      <button onClick={() => void dispatch("10m /review status")}>/schedule 10m</button>
      <ComposerTray>
        <ScheduledPromptsBar ref={ref} openRequest={openRequest} client={client} sessionId="s" capabilities={capabilities} available pending={0} running={false} />
      </ComposerTray>
    </>;
  }
  render(<I18nProvider forcedLanguage="en"><PreviewModeProvider><ComposerSchedule /></PreviewModeProvider></I18nProvider>);
  fireEvent.click(screen.getByRole("button", { name: "/schedule" }));
  expect(screen.getByRole("form", { name: "Schedule a prompt" })).toBeTruthy();
  const field = () => screen.getByRole("textbox", { name: "Prompt (plain text)" }) as HTMLTextAreaElement;
  fireEvent.change(field(), { target: { value: "keep my draft" } });
  for (const name of ["/schedule", "/schedule list"]) {
    fireEvent.click(screen.getByRole("button", { name: "Collapse tray" }));
    expect(screen.getByRole("button", { name: "Expand tray" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name }));
    expect(screen.getByRole("button", { name: "Collapse tray" })).toBeTruthy();
    expect(field().value).toBe("keep my draft");
  }
  fireEvent.click(screen.getByRole("button", { name: "/schedule 10m" }));
  await screen.findByText("/review status");
  if (preview) expect(command).not.toHaveBeenCalled();
  else expect(command).toHaveBeenCalledWith("session.schedule.add", { sessionId: "s", when: "10m", text: "/review status" });
});

it("keeps schedule drafts and cancellations through zh to en to zh in preview without calling Host", async () => {
  localStorage.setItem(PREVIEW_MODE_STORAGE_KEY, "1");
  const client = { command: vi.fn() } as unknown as StudioClient;
  const page = (language: "zh" | "en") => <I18nProvider forcedLanguage={language}><PreviewModeProvider switchEnabled><ScheduledPromptsBar client={client} available={false} pending={0} running={false} /></PreviewModeProvider></I18nProvider>;
  const view = render(page("zh"));
  fireEvent.click(screen.getByRole("button", { name: /定时提示词.*2/ }));
  expect(screen.getByText("演示")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "取消定时提示词 1" }));
  fireEvent.click(screen.getByRole("button", { name: "添加定时" }));
  fireEvent.change(screen.getByRole("textbox", { name: "提示词（纯文本）" }), { target: { value: "/keep this draft 原样" } });
  fireEvent.change(screen.getByRole("textbox", { name: "时长" }), { target: { value: "1h30m" } });
  view.rerender(page("en"));
  expect(screen.getByText("Continue review after quota resets")).toBeTruthy();
  expect((screen.getByRole("textbox", { name: "Prompt (plain text)" }) as HTMLTextAreaElement).value).toBe("/keep this draft 原样");
  expect((screen.getByRole("textbox", { name: "Duration" }) as HTMLInputElement).value).toBe("1h30m");
  expect(screen.queryByRole("button", { name: "Cancel scheduled prompt 1" })).toBeNull();
  view.rerender(page("zh"));
  expect(screen.getByText("额度恢复后继续审核")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "添加" }));
  await screen.findByText("/keep this draft 原样");
  fireEvent.click(screen.getByRole("button", { name: "取消全部定时" }));
  await screen.findByText("没有待发送的定时提示词");
  expect(client.command).not.toHaveBeenCalled();
});

it("marks=off hides demo labels while retaining local scheduling and live countdown", async () => {
  history.replaceState(null, "", "/?preview=1&marks=off");
  vi.useFakeTimers();
  render(<I18nProvider forcedLanguage="en"><PreviewModeProvider switchEnabled><ScheduledPromptsBar client={{ command: vi.fn() } as unknown as StudioClient} available={false} pending={0} running={false} /></PreviewModeProvider></I18nProvider>);
  fireEvent.click(screen.getByRole("button", { name: /Scheduled prompts.*2/ }));
  expect(screen.queryByText("Demo")).toBeNull();
  expect(screen.getByText("In 10:00")).toBeTruthy();
  await act(() => vi.advanceTimersByTimeAsync(1000));
  expect(screen.getByText("In 9:59")).toBeTruthy();
});

it("leaves the tray once an idle session delivers its last pending schedule", async () => {
  vi.useFakeTimers();
  let result: ScheduledPromptsReadModel = { sessionId: "s", prompts: [{ id: 8, text: "due soon", dueAt: Date.now() + 1000, createdAt: Date.now() }] };
  const receipts: Record<string, unknown> = {};
  const client = {
    command: vi.fn(async () => {
      const requestId = String(Object.keys(receipts).length);
      receipts[requestId] = { status: "completed", result: { result } };
      return { requestId };
    }), getState: () => ({ commands: receipts }), subscribe: () => () => {},
  } as unknown as StudioClient;
  render(<I18nProvider forcedLanguage="en"><ScheduledPromptsBar client={client} sessionId="s" capabilities={capabilities} available pending={0} running={false} /></I18nProvider>);
  await act(async () => {});
  expect(screen.getByRole("button", { name: /Scheduled prompts.*1/ }).getAttribute("aria-expanded")).toBe("false");
  result = { ...result, prompts: [] };
  await act(() => vi.advanceTimersByTimeAsync(2000));
  // 没有待发送的定时提示词时不占托盘位置；入口回到 /schedule。
  expect(screen.queryByRole("button", { name: /Scheduled prompts/ })).toBeNull();
});

it("uses real schedule receipts and preserves draft and IDs through language switching", async () => {
  let result: ScheduledPromptsReadModel = { sessionId: "s", prompts: [{ id: 8, text: "real prompt", dueAt: Date.now() + 60_000, createdAt: Date.now() }] };
  const receipts: Record<string, unknown> = {};
  const client = {
    command: vi.fn(async (name: string, input: { id?: number; text?: string }) => {
      if (name === "session.schedule.cancel") result = { ...result, prompts: result.prompts.filter(row => row.id !== input.id) };
      if (name === "session.schedule.add") result = { ...result, prompts: [...result.prompts, { id: 9, text: input.text!, dueAt: Date.now() + 120_000, createdAt: Date.now() }] };
      const requestId = String(Object.keys(receipts).length);
      receipts[requestId] = { status: "completed", result: { result } };
      return { requestId };
    }), getState: () => ({ commands: receipts }), subscribe: () => () => {},
  } as unknown as StudioClient;
  const page = (language: "zh" | "en") => <I18nProvider forcedLanguage={language}><PreviewModeProvider switchEnabled><ScheduledPromptsBar client={client} sessionId="s" capabilities={capabilities} available pending={1} running={false} /></PreviewModeProvider></I18nProvider>;
  const view = render(page("zh"));
  await waitFor(() => expect(client.command).toHaveBeenCalledWith("session.schedule.list", { sessionId: "s" }));
  fireEvent.click(screen.getByRole("button", { name: /定时提示词/ }));
  await screen.findByText("real prompt");
  expect(screen.queryByText("检查测试结果并汇报")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "添加定时" }));
  fireEvent.change(screen.getByRole("textbox", { name: "提示词（纯文本）" }), { target: { value: "draft" } });
  view.rerender(page("en"));
  expect((screen.getByRole("textbox", { name: "Prompt (plain text)" }) as HTMLTextAreaElement).value).toBe("draft");
  selectOption(screen.getByRole("combobox", { name: "When" }), "After quota reset");
  view.rerender(page("zh"));
  fireEvent.click(screen.getByRole("button", { name: "添加" }));
  await waitFor(() => expect(client.command).toHaveBeenCalledWith("session.schedule.add", { sessionId: "s", when: { kind: "reset" }, text: "draft" }));
  fireEvent.click(screen.getByRole("button", { name: "取消定时提示词 8" }));
  await waitFor(() => expect(client.command).toHaveBeenCalledWith("session.schedule.cancel", { sessionId: "s", id: 8 }));
});
