import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { MarkdownText } from "../../conversation/markdown";
import { TableChartPool } from "./tableChartPool";

afterEach(() => { cleanup(); vi.useRealTimers(); vi.unstubAllGlobals(); });

class ChartWorker {
  static all: ChartWorker[] = [];
  constructor() { ChartWorker.all.push(this); }
  postMessage = vi.fn();
  terminate = vi.fn();
  onmessage?: (e: { data: unknown }) => void;
}

it("leaves status and version tables alone, and never prints chart errors", async () => {
  ChartWorker.all = [];
  vi.stubGlobal("Worker", ChartWorker);
  const view = render(<MarkdownText text={"| id | state |\n|-|-|\n| v1.1 | offline |\n| v2.3 | ready |"} />);
  expect(ChartWorker.all).toHaveLength(0);
  expect(screen.getByRole("table")).toBeTruthy();
  view.rerender(<MarkdownText text={"| model | time |\n|-|-|\n| A | 35 ms |\n| B | 46 ms |"} />);
  await waitFor(() => expect(ChartWorker.all).toHaveLength(1));
  expect(ChartWorker.all[0]!.postMessage.mock.calls[0]?.[0].header).toEqual(["model", "time"]);
  ChartWorker.all[0]!.onmessage?.({ data: { ok: false, error: "Chart unavailable" } });
  expect(view.container.textContent).not.toContain("Chart unavailable");
  expect(screen.getByRole("table")).toBeTruthy();
});

it("shares work and cached charts, restarts a hung parser and idles out", () => {
  vi.useFakeTimers();
  ChartWorker.all = [];
  vi.stubGlobal("Worker", ChartWorker);
  const pool = new TableChartPool();
  const data = { header: ["model", "latency"], rows: [["A", "5"], ["B", "6"]] };
  const notify = vi.fn(), removed = vi.fn();
  const cancel = pool.request(data, removed);
  pool.request(data, notify);
  cancel();
  const worker = ChartWorker.all[0]!;
  expect(worker.postMessage).toHaveBeenCalledOnce();
  worker.onmessage?.({ data: { ok: true, figure: { svg: "<svg/>", alt: "chart" } } });
  pool.request(data, notify);
  expect(notify).toHaveBeenCalledTimes(2);
  expect(removed).not.toHaveBeenCalled();
  pool.request({ ...data, header: ["x", "y"] }, notify);
  pool.request({ ...data, header: ["a", "b"] }, notify);
  expect(ChartWorker.all).toHaveLength(1);
  vi.advanceTimersByTime(2001);
  expect(worker.terminate).toHaveBeenCalledOnce();
  const next = ChartWorker.all[1]!;
  next.onmessage?.({ data: { ok: false } });
  vi.advanceTimersByTime(30_000);
  expect(next.terminate).toHaveBeenCalledOnce();
  pool.dispose();
});
