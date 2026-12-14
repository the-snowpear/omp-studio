import { appendFileSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { MemoryClientTransport } from "@omp-studio/client";
import { contractFixtures } from "@omp-studio/testkit";
import type { ClientEvent, SessionId, WorkspaceId } from "@omp-studio/client-contract";
import { ConversationCoordinator } from "../../src/conversation-coordinator.js";
import { DeliveryJournal } from "../../src/delivery-journal.js";

const [, , root, fault] = process.argv;
const sessions = join(root!, "sessions", "synthetic");
mkdirSync(sessions, { recursive: true });
const { pendingInteraction: _, snapshot, ...boot } = contractFixtures.bootstrap;
const workspaceId = "work" as WorkspaceId;
let file: string, sessionId: SessionId, cursor = 0;
const die = () => process.kill(process.pid, "SIGKILL");
const journal = await DeliveryJournal.open(root!);
const coordinator = new ConversationCoordinator(async () => {
  const emit = (event: object) => transport.emit({ ...event, cursor: String(++cursor),
    authorityEpoch: boot.authority.authorityEpoch, runtimeEpoch: snapshot!.runtimeEpoch,
    stateVersion: snapshot!.stateVersion, occurredAt: new Date().toISOString() } as ClientEvent);
  const transport: MemoryClientTransport = new MemoryClientTransport({
    bootstrap: () => ({ ...boot, selected: { workspaceId }, cursor: "0" as never }),
    query: request => ({ ok: true, queryName: request.queryName,
      result: { capabilities: [{ id: "turn.submit", grade: "stable", version: 3 }] } } as never),
    command: async ({ commandName, input, requestId }) => {
      if (commandName === "session.create") {
        sessionId = (input as { sessionId: SessionId }).sessionId;
        file = join(sessions, "2026-08-16T10-00-00-000Z_" + sessionId + ".jsonl");
        writeFileSync(file, JSON.stringify({ type: "session", version: 3, id: sessionId, cwd: root, timestamp: new Date().toISOString() }) + "\n");
        if (fault === "created") die();
        emit({ kind: "snapshot", snapshot: { ...snapshot, sessionId, isStreaming: false, isCompacting: false } });
      } else if (commandName === "turn.submit") {
        if (fault === "written") appendFileSync(file, JSON.stringify({
          type: "message", id: "authoritative-row", parentId: null, timestamp: new Date().toISOString(),
          message: { role: "user", content: "private content", submissionSessionId: sessionId,
            clientSubmissionId: (input as { clientSubmissionId: string }).clientSubmissionId },
        }) + "\n");
        die(); // Crash after the gate, with or without a readable user row.
      } else throw new Error(commandName);
      const at = new Date().toISOString();
      emit({ kind: "command.receipt", receipt: { requestId, commandName, status: "completed",
        observedAt: at, result: { ...snapshot, sessionId } } });
      return { commandName, requestId, status: "accepted", acceptedAt: at };
    },
  });
  return transport;
}, journal);
setTimeout(() => process.exit(42), 15000);
await coordinator.admit({}, { workspaceId, id: "submission", draftId: "d", prompt: { text: "private content" }, preferences: {} });
