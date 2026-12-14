import { vi } from "vitest";
import { computeHighlight, computeHighlightBatch } from "../highlight/compute";
import { highlightPool } from "../highlight/service";
import type { HighlightWorkerPort } from "../highlight/pool";
import type { HighlightRequest } from "../highlight/protocol";

/** jsdom does not create module workers. Exercise the real tokenizer and transport asynchronously. */
class TestWorker implements HighlightWorkerPort {
  onmessage: HighlightWorkerPort["onmessage"] = null;
  onmessageerror = null;
  onerror = null;
  terminate() { this.onmessage = null; }
  async postMessage({ jobId, language, code, batch }: HighlightRequest) {
    const tokens = await (batch ? computeHighlightBatch : computeHighlight)(language, code);
    this.onmessage?.(new MessageEvent("message", { data: { version: 1, jobId, ok: true, tokens } }));
  }
}

export function installHighlightWorker() {
  vi.spyOn(highlightPool.options, "createWorker").mockImplementation(() => new TestWorker());
}
