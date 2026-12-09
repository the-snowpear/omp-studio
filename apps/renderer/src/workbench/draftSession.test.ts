import { expect, it, vi } from "vitest";
import type { StudioClient } from "@omp-studio/client-contract";
import type { OperatorStateSnapshot } from "@omp-studio/studio-protocol";
import { applyDraftPreset } from "./draftSession";

it("does not apply the departed draft's permissions after its model change settles", async () => {
  let current = true;
  let finish!: () => void;
  const command = vi.fn(async () => ({ requestId: "model-change" }));
  const client = { command, subscribe: (_scope: unknown, receive: (event: unknown) => void) => {
    finish = () => receive({ kind: "command.receipt", receipt: { requestId: "model-change", status: "completed", result: {} } });
    return () => {};
  } } as unknown as StudioClient;
  const pending = applyDraftPreset(client, {} as OperatorStateSnapshot, {
    model: { selector: "provider/model", roleId: null }, approvalMode: "yolo",
  }, false, () => current);
  await vi.waitFor(() => expect(finish).toBeDefined());
  current = false;
  finish();
  await pending;
  expect(command.mock.calls).toEqual([["session.model.set", { selector: "provider/model" }]]);
});
