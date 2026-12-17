import type {
  CommandReceipt,
  CommandRequestId,
  CommandState,
  RuntimeConnection,
  SessionId,
  StudioClient,
  WorkspaceId,
  ThreadId,
} from "@omp-studio/client-contract";
import { exactHistoryEntry } from "@omp-studio/client-contract";
import type { OperatorStateSnapshot } from "@omp-studio/studio-protocol";
import type { ClientStateSource } from "./workbench/types";
import { waitReceipt } from "./hostError";
import { pickLocale } from "./i18n";

export async function locateHistoryEntry(client: StudioClient, sessionId: string, workspaceId?: WorkspaceId) {
  const matches = await client.query("history.locate", { sessionId, ...(workspaceId !== undefined && { workspaceId }) });
  return exactHistoryEntry(matches, sessionId, workspaceId);
}

export type NewSessionWaitResult =
  | { readonly ok: true; readonly sessionId?: SessionId; readonly worktreeWorkspaceId?: string }
  | { readonly ok: false; readonly error: string; readonly cancelled?: boolean };

export type ResumeGenerationGate = {
  next(): number;
  isCurrent(generation: number): boolean;
};

export function createResumeGenerationGate(): ResumeGenerationGate {
  let current = 0;
  return {
    next() {
      current += 1;
      return current;
    },
    isCurrent(generation: number) {
      return generation === current;
    },
  };
}

export type CommandWaitClient = {
  subscribe(
    scope: { scope: "command"; requestId: CommandRequestId },
    listener: (event: { kind: string; receipt?: CommandReceipt }) => void,
  ): () => void;
  getState?: () => { readonly commands?: Readonly<Record<string, CommandState>> };
};

function terminalFromState(client: CommandWaitClient, requestId: CommandRequestId): CommandReceipt | undefined {
  const entry = client.getState?.()?.commands?.[requestId];
  if (entry === undefined) return undefined;
  if (entry.status === "completed" || entry.status === "failed" || entry.status === "rejected" || entry.status === "outcome_unknown") {
    return entry;
  }
  return undefined;
}

export function waitForCommandReceipt(
  client: CommandWaitClient,
  requestId: CommandRequestId,
): Promise<CommandReceipt> {
  const existing = terminalFromState(client, requestId);
  if (existing !== undefined) return Promise.resolve(existing);
  return new Promise((resolve) => {
    const unsubscribe = client.subscribe({ scope: "command", requestId }, (event) => {
      if (event.kind !== "command.receipt" || event.receipt === undefined) return;
      unsubscribe();
      resolve(event.receipt);
    });
    const raced = terminalFromState(client, requestId);
    if (raced !== undefined) {
      unsubscribe();
      resolve(raced);
    }
  });
}

export function connectedSessionId(connection?: RuntimeConnection | null, snapshot?: OperatorStateSnapshot | null): SessionId | undefined {
  return connection?.status === "connected" && connection.sessionBound !== false && snapshot && connection.runtimeId === snapshot.runtimeId && connection.runtimeEpoch === snapshot.runtimeEpoch
    ? snapshot.sessionId : undefined;
}

export async function ensureSelectedSessionActive(
  client: ClientStateSource,
  target: {
    readonly selectedSessionId?: SessionId;
    readonly selectedThreadId?: ThreadId;
    readonly model?: string;
  },
): Promise<void> {
  if (target.selectedSessionId === undefined) return;
  const state = client.getState?.();
  if (!state?.connection?.resyncRequired && connectedSessionId(state?.connection?.runtime, state?.entities?.snapshot) === target.selectedSessionId) return;
  if (target.selectedThreadId === undefined) {
    throw {
      code: "INVALID_ARGUMENT",
      message: pickLocale("当前历史会话缺少 threadId，无法自动恢复后发送。", "This history session has no threadId, so it cannot resume automatically before sending."),
    };
  }
  const handle = await client.command("session.resume", { threadId: target.selectedThreadId, ...(target.model === undefined ? {} : { model: target.model }) });
  const snapshot = await waitReceipt<OperatorStateSnapshot>(client, handle.requestId, 30_000);
  if (snapshot.sessionId !== target.selectedSessionId) {
    throw {
      code: "STATE_VERSION_CONFLICT",
      message: pickLocale(
        `恢复后的会话与发送目标不一致：期望 ${target.selectedSessionId}，实际 ${snapshot.sessionId}。`,
        `Resumed session does not match send target: expected ${target.selectedSessionId}, got ${snapshot.sessionId}.`,
      ),
    };
  }
}
