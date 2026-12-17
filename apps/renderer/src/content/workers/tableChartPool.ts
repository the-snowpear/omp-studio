import { RenderCache, renderBytes } from "../../conversation/renderCache";
import type { NumericTableData } from "../../graphics/native-table-chart";
import { registerRendererResource } from "../../rendererResources";

export interface TableFigure { svg: string; alt: string }
type Receive = (figure?: TableFigure) => void;
interface Job { key: string; data: NumericTableData; listeners: Set<Receive> }

/** One parser for all visible tables. It owns no GPU resources. */
export class TableChartPool {
  private readonly cache = new RenderCache<TableFigure>(64, 4 * 1024 * 1024);
  private readonly pending = new Map<string, Job>();
  private worker?: Worker | undefined;
  private current?: Job | undefined;
  private timer?: ReturnType<typeof setTimeout> | undefined;

  request(data: NumericTableData, receive: Receive): () => void {
    const key = JSON.stringify(data);
    const cached = this.cache.get(key);
    if (cached) { receive(cached); return () => {}; }
    const job = this.pending.get(key) ?? { key, data, listeners: new Set<Receive>() };
    if (!this.pending.has(key) && this.pending.size >= 32) { receive(); return () => {}; }
    job.listeners.add(receive);
    this.pending.set(key, job);
    this.pump();
    return () => {
      job.listeners.delete(receive);
      if (!job.listeners.size && job !== this.current && this.pending.get(key) === job) this.pending.delete(key);
    };
  }

  diagnostics() {
    return { tableChartEntries: this.cache.size, tableChartBytes: this.cache.bytes, tableChartJobs: this.pending.size };
  }

  private stop() {
    clearTimeout(this.timer);
    this.worker?.terminate();
    this.worker = undefined;
  }

  dispose() {
    this.stop();
    this.current = undefined;
    this.pending.clear();
    this.cache.clear();
  }

  private pump() {
    if (this.current) return;
    clearTimeout(this.timer);
    const job = this.pending.values().next().value;
    if (!job) {
      if (this.worker) this.timer = setTimeout(() => this.stop(), 30_000);
      return;
    }
    this.current = job;
    const finish = (figure?: TableFigure, restart = false) => {
      if (this.current !== job) return;
      clearTimeout(this.timer);
      if (restart) this.stop();
      this.current = undefined;
      this.pending.delete(job.key);
      if (figure) {
        this.cache.put(job.key, figure, renderBytes(figure.svg) + renderBytes(figure.alt));
      }
      for (const notify of job.listeners) notify(figure);
      this.pump();
    };
    try {
      this.worker ??= new Worker(new URL("../../graphics/table-chart.worker.ts", import.meta.url), { type: "module" });
      this.worker.onmessage = (event: MessageEvent<{ ok: boolean; figure?: TableFigure }>) => finish(event.data.ok ? event.data.figure : undefined);
      this.worker.onerror = event => { event.preventDefault(); finish(undefined, true); };
      this.timer = setTimeout(() => finish(undefined, true), 2000);
      this.worker.postMessage(job.data);
    } catch { finish(undefined, true); }
  }
}

export const tableChartPool = new TableChartPool();
const unregister = registerRendererResource("content", () => tableChartPool.diagnostics());
import.meta.hot?.dispose(() => { unregister(); tableChartPool.dispose(); });
