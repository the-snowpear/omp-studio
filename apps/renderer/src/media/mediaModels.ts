import type { ClientBootstrap, StudioClient } from "@omp-studio/client-contract";
import type { MediaModelChoice } from "@omp-studio/studio-protocol";
import { readWorkbench } from "../workbenchRead";

/** Both the canvas and the media page consume the complete, session-scoped catalog. */
export async function readMediaModels(
  client: StudioClient, sessionId: string, manifest?: ClientBootstrap["capabilityManifest"], signal?: AbortSignal,
) {
  const models: MediaModelChoice[] = [];
  const seen = new Set<string>();
  let cursor: string | undefined;
  for (;;) {
    const page = await readWorkbench(client, "media.models", { sessionId, ...(cursor && { cursor }) }, manifest, 180_000, signal);
    signal?.throwIfAborted();
    models.push(...page.models);
    cursor = page.nextCursor;
    if (!cursor) return { models, available: page.available };
    if (seen.has(cursor) || seen.size >= 99) throw new Error("Media catalog exceeds its page limit");
    seen.add(cursor);
  }
}
