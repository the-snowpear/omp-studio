import type { CommandInput, CommandName, CommandResult, StudioClient } from "@omp-studio/client-contract";
import { waitReceipt } from "../hostError";

export async function invoke<K extends CommandName>(
  client: StudioClient,
  name: K,
  input: CommandInput<K>,
): Promise<CommandResult<K>> {
  const { requestId } = await client.command(name, input);
  return waitReceipt<CommandResult<K>>(client, requestId, 180_000);
}
