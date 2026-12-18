type MediaPart = { pending: true } | { pending?: false; data: string; mimeType?: string; next?: number };

/** Read independently encoded chunks on demand and release them when the view closes. */
export async function readMediaBlob(load: (offset: number) => Promise<MediaPart>, signal: AbortSignal, type = "") {
  const chunks: BlobPart[] = [];
  let offset = 0;
  for (;;) {
    signal.throwIfAborted();
    const part = await load(offset);
    signal.throwIfAborted();
    if (part.pending) {
      await new Promise(resolve => setTimeout(resolve, 500));
      continue;
    }
    chunks.push(Uint8Array.from(atob(part.data), c => c.charCodeAt(0)));
    if (part.next === undefined) return new Blob(chunks, { type: part.mimeType ?? type });
    offset = part.next;
  }
}
