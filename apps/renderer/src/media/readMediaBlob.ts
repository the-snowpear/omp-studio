type MediaPart = { pending: true } | { pending?: false; data: string; mimeType?: string; next?: number };

const PENDING_DELAY_MS = 500;
const MAX_PENDING_POLLS = 240;

function sleep(ms: number, signal: AbortSignal): Promise<void> {
  if (signal.aborted) return Promise.reject(signal.reason ?? new DOMException("Aborted", "AbortError"));
  return new Promise((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal.reason ?? new DOMException("Aborted", "AbortError"));
    };
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    signal.addEventListener("abort", onAbort, { once: true });
  });
}

/** Read independently encoded chunks on demand and release them when the view closes. */
export async function readMediaBlob(load: (offset: number) => Promise<MediaPart>, signal: AbortSignal, type = "") {
  const chunks: BlobPart[] = [];
  let offset = 0;
  let pendingPolls = 0;
  for (;;) {
    signal.throwIfAborted();
    const part = await load(offset);
    signal.throwIfAborted();
    if (part.pending) {
      if (++pendingPolls > MAX_PENDING_POLLS) throw new Error("Media attachment timed out");
      await sleep(PENDING_DELAY_MS, signal);
      continue;
    }
    pendingPolls = 0;
    chunks.push(Uint8Array.from(atob(part.data), c => c.charCodeAt(0)));
    if (part.next === undefined) return new Blob(chunks, { type: part.mimeType ?? type });
    if (!Number.isFinite(part.next) || part.next <= offset) throw new Error("Invalid media chunk offset");
    offset = part.next;
  }
}
