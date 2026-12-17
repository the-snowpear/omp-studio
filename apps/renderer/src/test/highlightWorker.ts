import { act } from "@testing-library/react";
import { vi } from "vitest";
import { computeHighlight, computeHighlightBatch } from "../highlight/compute";
import { highlightPool } from "../highlight/service";
import type { HighlightWorkerPort } from "../highlight/pool";
import type { HighlightRequest } from "../highlight/protocol";

const pending = new Set<Promise<void>>();

/** Wait for the actual grammar import and tokenization, including queued batches. */
export async function flushHighlightWorker() {
  // The viewport effect may enqueue the *first* job during React's commit.
  do {
    await act(async () => { await Promise.all(pending); });
  } while (pending.size);
}

/** jsdom does not create module workers. Exercise the real tokenizer and transport asynchronously. */
class TestWorker implements HighlightWorkerPort {
  onmessage: HighlightWorkerPort["onmessage"] = null;
  onmessageerror = null;
  onerror = null;
  terminate() { this.onmessage = null; }
  postMessage({ jobId, language, code, batch }: HighlightRequest) {
    const task = (batch ? computeHighlightBatch : computeHighlight)(language, code).then(tokens => {
      this.onmessage?.(new MessageEvent("message", { data: { version: 1, jobId, ok: true, tokens } }));
    }).finally(() => pending.delete(task));
    pending.add(task);
  }
}

export function installHighlightWorker() {
  vi.spyOn(highlightPool.options, "createWorker").mockImplementation(() => new TestWorker());
}
