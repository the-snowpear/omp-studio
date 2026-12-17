import { StudioClientImpl } from "@omp-studio/client";
import type { ClientContextScope, ClientEvent, ClientTransport, SessionHistoryEntry, SessionId, WorkspaceId } from "@omp-studio/client-contract";
import { contractFixtures } from "@omp-studio/testkit";

type CommandRequest = Parameters<ClientTransport["command"]>[0];

/** An isolated archive scenario shared by App tests and the browser harness. */
export function createArchiveConfirmationFixture(options: { contexts?: boolean; running?: boolean; failArchiveRefresh?: boolean } = {}) {
  const base = structuredClone(contractFixtures.bootstrap);
  const history = contractFixtures.queryResponses["history.list"];
  if (!history.ok) throw new Error("Missing history fixture");
  const workspaceId = "archive-workspace" as WorkspaceId;
  const entries: SessionHistoryEntry[] = ["Alpha", "Beta", "Gamma", "Delta"].map(name => ({
    ...history.result.entries[0]!,
    historyId: `archive-${name.toLowerCase()}` as SessionHistoryEntry["historyId"],
    sessionId: `archive-${name.toLowerCase()}` as SessionId,
    threadId: `thread-${name.toLowerCase()}` as SessionHistoryEntry["threadId"],
    title: `Archive ${name}`,
    status: "active",
  }));
  const activeSessionId = entries[0]!.sessionId!;
  const commands: CommandRequest[] = [];
  const archived = new Set<string>();
  let nextFailure: string | undefined;
  let holdArchive = false;
  const pending: Array<() => void> = [];
  let cursor = 0;
  const projects = { activeWorkspaceId: workspaceId, workspaces: [{ workspaceId, name: "Archive acceptance", active: true, lastOpenedAt: "2026-12-08T00:00:00.000Z" }] };
  const residents = {
    generatedAt: "2026-12-08T00:00:00.000Z",
    activeSessionId,
    residents: options.running ? [{ sessionId: activeSessionId, workspaceId, phase: "running" as const, pendingMessages: 0, lastActivityAt: "2026-12-08T00:00:00.000Z" }] : [],
  };
  const snapshot = (sessionId = activeSessionId) => ({ ...base.snapshot!, sessionId, sessionTitle: entries.find(entry => entry.sessionId === sessionId)?.title ?? "Archive acceptance", isStreaming: options.running ?? false });

  function transport(scope?: ClientContextScope): ClientTransport {
    const contextSession = scope ? scope.sessionId : activeSessionId;
    const { snapshot: _snapshot, stateVersion: _version, ...bootstrap } = base;
    const listeners = new Set<(event: ClientEvent) => void>();
    return {
      ...(options.contexts ? { openContext: async (next: ClientContextScope) => transport(next) } : {}),
      bootstrap: async () => ({
        ...bootstrap,
        cursor: String(cursor) as never,
        ...(contextSession ? { snapshot: snapshot(contextSession), stateVersion: base.stateVersion } : {}),
        selected: contextSession ? { ...base.selected, workspaceId, sessionId: contextSession } : { workspaceId },
        residents,
      }),
      query: async request => {
        const response = structuredClone((contractFixtures.queryResponses as Record<string, unknown>)[request.queryName]) as { ok: boolean; result: unknown } | undefined;
        if (!response) throw new Error(`No archive fixture for ${request.queryName}`);
        if (request.queryName === "projects.list") response.result = projects;
        if (request.queryName === "history.locate") {
          const { sessionId: targetId } = request.input as { sessionId: string };
          const found = entries.filter(entry => entry.sessionId === targetId && !archived.has(entry.threadId));
          response.result = found.map(entry => ({ workspaceId, workspaceName: "Archive acceptance", entry }));
        }
        if (request.queryName === "history.list") {
          if (options.failArchiveRefresh && archived.size) throw new Error("History refresh failed");
          const visible = entries.filter(entry => !archived.has(entry.threadId));
          response.result = { entries: visible, total: visible.length };
        }
        if (request.queryName === "residents.list") response.result = residents;
        if (request.queryName === "session.state") response.result = contextSession ? snapshot(contextSession) : undefined;
        return response as never;
      },
      command: async request => {
        if (!["session.archive", "session.unarchive", "workspace.open", "session.resume"].includes(request.commandName)) {
          throw new Error(`Archive acceptance does not execute ${request.commandName}`);
        }
        commands.push(request);
        const failure = request.commandName === "session.archive" ? nextFailure : undefined;
        if (request.commandName === "session.archive") nextFailure = undefined;
        const complete = () => {
          if (!failure && request.commandName === "session.archive") archived.add((request.input as { threadId: string }).threadId);
          if (request.commandName === "session.unarchive") archived.delete((request.input as { threadId: string }).threadId);
          const receipt = {
            requestId: request.requestId, commandName: request.commandName, observedAt: new Date().toISOString(),
            ...(failure ? { status: "failed", error: { code: "INTERNAL_ERROR", message: failure } }
              : { status: "completed", result: request.commandName === "workspace.open" ? projects : snapshot() }),
          };
          const event = { kind: "command.receipt", authorityEpoch: base.authority.authorityEpoch, cursor: String(++cursor), occurredAt: new Date().toISOString(), receipt } as unknown as ClientEvent;
          for (const listener of listeners) listener(event);
        };
        if (request.commandName === "session.archive" && holdArchive) pending.push(complete);
        else queueMicrotask(complete);
        return { commandName: request.commandName, requestId: request.requestId, status: "accepted", acceptedAt: new Date().toISOString() };
      },
      subscribe: (_scope, listener) => { listeners.add(listener); return () => { listeners.delete(listener); }; },
      close: async () => { listeners.clear(); },
    };
  }

  return {
    createClient: () => new StudioClientImpl(transport()),
    commands,
    failNext: (message: string) => { nextFailure = message; },
    hold: () => { holdArchive = true; },
    releaseNext: () => pending.shift()?.(),
    release: () => { holdArchive = false; for (const complete of pending.splice(0)) complete(); },
  };
}
