import { useMemo, useSyncExternalStore } from "react";
import type { StudioClient } from "@omp-studio/client-contract";
import { connectionDisplaySource } from "./projectReads";

/** Reset only server data on identity changes. Locale changes keep drafts and controls mounted. */
export function useSecondaryOwner(client: StudioClient | undefined, workspaceId: string | undefined, sessionId: string | undefined, preview: boolean) {
  const source = connectionDisplaySource(preview ? undefined : client);
  const generation = useSyncExternalStore(source.subscribe, source.getSnapshot);
  return useMemo(() => ({ client, workspaceId, sessionId, preview, generation }),
    [client, workspaceId, sessionId, preview, generation]);
}
