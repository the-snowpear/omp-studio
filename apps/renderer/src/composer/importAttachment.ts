import type { StudioClient } from "@omp-studio/client-contract";

// Base64 chunks must end at a complete quartet to preserve the decoded bytes.
export const CHUNK_CHARACTERS = Math.floor(512 * 1024 / 3) * 4;

export async function importComposerAttachment(
  client: StudioClient,
  sessionId: string,
  name: string,
  data: string,
  options: { onProgress?: (percent: number) => void; signal?: AbortSignal } = {},
): Promise<{ uri: string; path: string }> {
  const uploadId = crypto.randomUUID();
  try {
    for (let offset = 0; ; offset += CHUNK_CHARACTERS) {
      options.signal?.throwIfAborted();
      const end = Math.min(offset + CHUNK_CHARACTERS, data.length);
      const final = end === data.length;
      const result = await client.query("composer.attachment.import", {
        sessionId, name, uploadId, data: data.slice(offset, end), final,
      });
      options.onProgress?.(data.length ? Math.round(end / data.length * 100) : 100);
      if (final) return result;
    }
  } catch (error) {
    // Wait for the in-flight write before aborting so cleanup cannot race it.
    await client.query("composer.attachment.import", {
      sessionId, name, uploadId, data: "", abort: true,
    }).catch(() => {});
    throw error;
  }
}
