import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { ClientEvent, StudioClient } from "@omp-studio/client-contract";
import { I18nProvider } from "../i18n";
import { PreviewModeProvider } from "../preview/PreviewContext";
import { PREVIEW_MODE_STORAGE_KEY } from "../preview/mode";
import { EvaluationPage } from "./EvaluationWorkspace";
import { EvaluationResults } from "./EvaluationResults";
import type { EvaluationRecord } from "@omp-studio/studio-protocol";
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
  localStorage.clear();
  sessionStorage.clear();
});

it("coalesces slow workspace and history reads and resumes them when the window returns", async () => {
  vi.useFakeTimers();
  const hidden = vi.spyOn(document, "hidden", "get").mockReturnValue(false);
  const listeners = new Set<(event: ClientEvent) => void>();
  let release!: (value: { records: []; total: number }) => void;
  const pending = new Promise<{ records: []; total: number }>(resolve => { release = resolve; });
  const query = vi.fn().mockReturnValueOnce(pending).mockResolvedValue({ records: [], total: 0 });
  const client = {
    query,
    subscribe: (_scope: unknown, listener: (event: ClientEvent) => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  } as unknown as StudioClient;
  const changed = () => { for (const listener of listeners) listener({ kind: "evaluations.changed" } as ClientEvent); };
  const mounted = render(<I18nProvider forcedLanguage="en"><PreviewModeProvider switchEnabled>
    <EvaluationPage client={client} available />
  </PreviewModeProvider></I18nProvider>);
  for (let i = 0; i < 25; i++) await act(async () => changed());
  expect(query).toHaveBeenCalledTimes(1);
  await act(async () => { release({ records: [], total: 0 }); await vi.advanceTimersByTimeAsync(0); });
  expect(query).toHaveBeenCalledTimes(2);
  await act(async () => { fireEvent.click(screen.getByRole("button", { name: /^History/ })); });
  expect(query).toHaveBeenCalledTimes(3);
  await act(async () => {
    hidden.mockReturnValue(true);
    document.dispatchEvent(new Event("visibilitychange"));
    changed();
    await vi.advanceTimersByTimeAsync(60_000);
  });
  expect(query).toHaveBeenCalledTimes(3);
  await act(async () => {
    hidden.mockReturnValue(false);
    document.dispatchEvent(new Event("visibilitychange"));
  });
  expect(query).toHaveBeenCalledTimes(5);
  await act(async () => { changed(); });
  expect(query).toHaveBeenCalledTimes(7);
  mounted.unmount();
  expect(listeners.size).toBe(0);
  await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });
  expect(query).toHaveBeenCalledTimes(7);
});
it("keeps an unverified real workspace editable through locale changes and failed preparation", async () => {
  const command = vi.fn(async (_name: string) => { throw new Error("offline"); });
  const client = {
    query: async (name: string) => name === "evaluations.context"
      ? { available: false, models: [{ selector: "local/model", provider: "local", name: "Example", kind: "chat", image: false }] }
      : { records: [], total: 0 },
    command, subscribe: () => () => {},
  } as unknown as StudioClient;
  const page = (language: "zh" | "en") => <I18nProvider forcedLanguage={language}>
    <PreviewModeProvider switchEnabled><EvaluationPage client={client} workspaceId="workspace" available={false} /></PreviewModeProvider>
  </I18nProvider>;
  const { rerender } = render(page("zh"));
  fireEvent.click(await screen.findByRole("button", { name: "新建评测" }));
  const title = screen.getByLabelText<HTMLInputElement>("评测名称");
  fireEvent.change(title, { target: { value: "My test" } });
  fireEvent.click(await screen.findByRole("checkbox", { name: /Example/ }));
  rerender(page("en"));
  expect(screen.getByLabelText<HTMLInputElement>("Evaluation name").value).toBe("My test");
  rerender(page("zh"));
  expect(command).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "检查并准备开始" }));
  await screen.findByRole("alert");
  expect(command.mock.calls[0]?.[0]).toBe("evaluations.prepare");
  expect(screen.getByLabelText<HTMLInputElement>("评测名称").value).toBe("My test");
});

it("evaluation surfaces remain local in preview, including rerun review and Ratchet approval", async () => {
  localStorage.setItem(PREVIEW_MODE_STORAGE_KEY, "1");
  const client = { command: vi.fn(), query: vi.fn() } as unknown as StudioClient;
  render(
    <I18nProvider forcedLanguage="zh">
      <PreviewModeProvider switchEnabled>
        <EvaluationPage client={client} available={false} />
      </PreviewModeProvider>
    </I18nProvider>,
  );
  await screen.findByText("模型性能对比");
  fireEvent.click(screen.getByRole("button", { name: "按此配置复跑" }));
  fireEvent.click(screen.getByRole("button", { name: "检查并准备开始" }));
  const dialog = await screen.findByRole("dialog", { name: "确认评测配置" });
  expect(dialog.textContent).toContain("24");
  fireEvent.click(screen.getByRole("button", { name: "确认并开始" }));
  await screen.findByRole("button", { name: "按此配置复跑" });
  fireEvent.click(screen.getByRole("tab", { name: "指令遵循" }));
  await screen.findByText("连续指令测试");
  fireEvent.click(screen.getByRole("tab", { name: "工作记忆跨度" }));
  await screen.findByText("名单筛选跨度");
  expect(await screen.findByText("跨度估算")).toBeTruthy();
  fireEvent.click(screen.getByRole("tab", { name: "参数量估算" }));
  await screen.findByText("参数量校准估算");
  expect(await screen.findByText("参数量估算（十亿）")).toBeTruthy();
  fireEvent.click(screen.getByRole("tab", { name: "模型评判" }));
  await screen.findByText("支持工单分类");
  fireEvent.click(screen.getByRole("tab", { name: "Ratchet" }));
  await screen.findByText("支持工单路由优化");
  fireEvent.click(screen.getAllByRole("button", { name: "审查" })[2]!);
  await screen.findByRole("button", { name: "启动／继续迭代" });
  expect(client.command).not.toHaveBeenCalled();
  expect(client.query).not.toHaveBeenCalled();
});

it("keeps a working memory draft during zh → en → zh", async () => {
  localStorage.setItem(PREVIEW_MODE_STORAGE_KEY, "1");
  const client = { command: vi.fn(), query: vi.fn() } as unknown as StudioClient;
  const page = (language: "zh" | "en") => (
    <I18nProvider forcedLanguage={language}>
      <PreviewModeProvider switchEnabled>
        <EvaluationPage client={client} available />
      </PreviewModeProvider>
    </I18nProvider>
  );
  const { rerender } = render(page("zh"));
  fireEvent.click(screen.getByRole("tab", { name: "工作记忆跨度" }));
  fireEvent.click(await screen.findByRole("button", { name: "新建评测" }));
  const start = await screen.findByLabelText<HTMLInputElement>("起始名单长度");
  fireEvent.change(start, { target: { value: "16" } });
  rerender(page("en"));
  expect(screen.getByLabelText<HTMLInputElement>("Starting list length").value).toBe("16");
  rerender(page("zh"));
  expect(screen.getByLabelText<HTMLInputElement>("起始名单长度").value).toBe("16");
});

it("keeps RatchetChart ticks inside plot bounds on constant values and respects direction=lower", () => {
  const flatRecord = {
    id: "eval-flat",
    title: "Lower latency ratchet",
    state: "completed",
    createdAt: Date.now(),
    updatedAt: Date.now(),
    completed: 2,
    total: 2,
    failed: 0,
    cost: 0.02,
    spec: { kind: "ratchet", flow: "router", metric: "latency_ms", direction: "lower", assist: false },
    detail: { best: { variant: "v1" } },
    metrics: [
      { id: "v0", label: "Baseline", state: "baseline", completed: 1, total: 1, failed: 0, metrics: { train: 0.8, test: 0.8 } },
    ],
  } as unknown as EvaluationRecord;

  const { container, rerender } = render(
    <EvaluationResults record={flatRecord} page={{ rows: [], offset: 0, nextOffset: 0, total: 0 }} t={(_cn, en) => en} />,
  );
  const gridLines = Array.from(container.querySelectorAll<SVGLineElement>(".eval-chart-grid"));
  expect(gridLines.length).toBe(3);
  for (const line of gridLines) {
    const y = Number(line.getAttribute("y1"));
    expect(y).toBeGreaterThanOrEqual(0);
    expect(y).toBeLessThanOrEqual(100);
  }

  const lowerRecord = {
    ...flatRecord,
    metrics: [
      { id: "v0", label: "Baseline", state: "baseline", completed: 1, total: 1, failed: 0, metrics: { train: 1.0, test: 1.0 } },
      { id: "v1", label: "Round 1", state: "keep", completed: 1, total: 1, failed: 0, metrics: { train: 0.6, test: 0.65 } },
    ],
  } as unknown as EvaluationRecord;
  rerender(
    <EvaluationResults record={lowerRecord} page={{ rows: [], offset: 0, nextOffset: 0, total: 0 }} t={(_cn, en) => en} />,
  );
  // Negative delta for direction="lower" is an improvement ("up"), and lower cell gets .is-best.
  expect(container.querySelector(".eval-trend-best em")?.className).toBe("up");
  const bestCells = Array.from(container.querySelectorAll("td.is-best")).map((cell) => cell.textContent?.trim());
  expect(bestCells).toEqual(["0.6", "0.65"]);
});
