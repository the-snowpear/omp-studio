import { useMemo } from "react";
import type { StudioClient } from "@omp-studio/client-contract";
import type { TanSessionView } from "@omp-studio/studio-protocol";
import { waitReceipt } from "../hostError";
import type { TanActions } from "./TanCard";

/** Real-mode tan actions: `tan.followUp` and `tan.abort` commands, receipts awaited. */
export function useTanActions(client: StudioClient | null, sessionId: string | undefined, popOut?: (tan: TanSessionView) => void): TanActions {
  return useMemo(() => ({
    async followUp(tan, text) {
      if (!client || !sessionId) throw new Error("offline");
      const handle = await client.command("tan.followUp", { sessionId, tanId: tan.tanId, text });
      await waitReceipt(client, handle.requestId, 30_000);
    },
    async abort(tan) {
      if (!client || !sessionId) throw new Error("offline");
      const handle = await client.command("tan.abort", { sessionId, tanId: tan.tanId });
      await waitReceipt(client, handle.requestId, 15_000);
    },
    ...(popOut ? { popOut } : {}),
  }), [client, sessionId, popOut]);
}
