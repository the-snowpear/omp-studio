import type { ClientBootstrap, CommandInput, StudioClient } from "@omp-studio/client-contract";
import type { WorkbenchViewKind, WorkbenchViewResults } from "@omp-studio/studio-protocol";
import type { ClientState } from "@omp-studio/client";
import { waitReceipt } from "./hostError";

export function supportsWorkbenchReads(manifest?: ClientBootstrap["capabilityManifest"]) {
  return manifest?.capabilities.some(row => row.id === "runtime.views.workbenchRead" && row.grade !== "unavailable") === true;
}

/** Never probe a legacy SSH peer with an unknown view. Use its original command envelope. */
export async function readWorkbench<K extends WorkbenchViewKind>(
  client: StudioClient & { getState?: () => ClientState },
  kind: K,
  input: CommandInput<K>,
  manifest?: ClientBootstrap["capabilityManifest"],
  timeout?: number,
  signal?: AbortSignal,
): Promise<WorkbenchViewResults[K]> {
  const negotiated = client.getState?.()?.connection?.capabilityManifest ?? manifest;
  if (supportsWorkbenchReads(negotiated)) {
    return await client.query(kind, input as never, ...signal ? [signal] : []) as WorkbenchViewResults[K];
  }
  const handle = await client.command(kind, input);
  const outcome = await waitReceipt<{ result: WorkbenchViewResults[K] } | WorkbenchViewResults["runtime.settings.get"]>(client, handle.requestId, timeout);
  return ("result" in outcome ? outcome.result : outcome) as WorkbenchViewResults[K];
}
