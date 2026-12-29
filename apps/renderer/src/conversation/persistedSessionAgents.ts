import { useEffect, useMemo, useRef, useState } from "react";
import type { SessionId, StudioClient } from "@omp-studio/client-contract";
import type { StudioAgentSnapshot } from "@omp-studio/studio-protocol";
import { getConnectionCached, readConnectionCached } from "../conversationWorkspace/projectReads";

/** Renderer-only provenance. Retry fallback routing is independent of where the model was read. */
export type RosterAgent = StudioAgentSnapshot & { modelFromHistory?: true };
type ModelRecord = Pick<StudioAgentSnapshot, "generation" | "resolvedModel" | "modelIsFallback">;
type RecentModels = ReadonlyMap<string, ModelRecord>;

function hasResolvedModel(value: string | undefined): value is string {
  return value !== undefined && value.trim().length > 0;
}

// Keep only the last explicit reading for each current generation, never a merged row.
function rememberModels(previous: RecentModels, live: readonly StudioAgentSnapshot[]): RecentModels {
  const next = new Map<string, ModelRecord>();
  let changed = false;
  for (const { agentId, kind, generation, resolvedModel, modelIsFallback } of live) {
    if (kind === "main" || next.has(agentId)) continue;
    const last = previous.get(agentId);
    const same = last?.generation === generation;
    if (hasResolvedModel(resolvedModel) && (!same || last.resolvedModel !== resolvedModel || last.modelIsFallback !== modelIsFallback)) {
      next.set(agentId, { generation, resolvedModel, ...(modelIsFallback === undefined ? {} : { modelIsFallback }) });
      changed = true;
    } else if (same) {
      next.set(agentId, last);
    }
  }
  return changed || next.size !== previous.size ? next : previous;
}

function fillFromPersisted(live: StudioAgentSnapshot, persisted: StudioAgentSnapshot | undefined, recent?: ModelRecord): RosterAgent {
  const needsUsage = live.usage === undefined && persisted?.usage !== undefined;
  const needsStartedAt = live.startedAt === undefined && persisted?.startedAt !== undefined;
  const needsIsolation = live.isolated === undefined && persisted?.isolated !== undefined;
  const needsPatches = live.nestedPatchPaths === undefined && persisted?.nestedPatchPaths !== undefined;
  // Desktop archives use generation 1 even after revival. A matching start can
  // identify the same transcript, but a reused name alone cannot.
  const sameRun = persisted && (live.generation === persisted.generation ||
    (live.startedAt !== undefined && live.startedAt === persisted.startedAt && live.hasTranscript));
  const recorded = recent?.generation === live.generation ? recent : sameRun ? persisted : undefined;
  const fillModel = !hasResolvedModel(live.resolvedModel) && recorded && hasResolvedModel(recorded.resolvedModel)
    ? recorded.resolvedModel
    : undefined;
  if (!needsUsage && !needsStartedAt && !needsIsolation && !needsPatches && fillModel === undefined) return live;
  const next: RosterAgent = {
    ...live,
    ...(needsUsage ? { usage: persisted.usage } : {}),
    ...(needsStartedAt ? { startedAt: persisted.startedAt } : {}),
    ...(needsIsolation ? { isolated: persisted.isolated, ...(persisted.isolated === true ? { canRevive: false } : {}) } : {}),
    ...(needsPatches ? { nestedPatchPaths: persisted.nestedPatchPaths } : {}),
  };
  if (fillModel !== undefined && recorded) {
    next.resolvedModel = fillModel;
    next.modelFromHistory = true;
    if (recorded.modelIsFallback !== undefined) next.modelIsFallback = recorded.modelIsFallback;
    else delete next.modelIsFallback;
  }
  return next;
}

export function mergeAgentRosters(
  live: readonly StudioAgentSnapshot[] | undefined,
  persisted: readonly StudioAgentSnapshot[] | undefined,
  recent?: RecentModels,
): RosterAgent[] {
  const byId = new Map<string, RosterAgent>();
  for (const agent of persisted ?? []) {
    if (agent.kind === "main") continue;
    byId.set(agent.agentId, agent);
  }
  for (const agent of live ?? []) {
    byId.set(agent.agentId, fillFromPersisted(agent, byId.get(agent.agentId), recent?.get(agent.agentId)));
  }
  return [...byId.values()];
}

export type PersistedSessionAgentsResult = {
  readonly agents: readonly RosterAgent[];
  readonly ready: boolean;
};

export function usePersistedSessionAgents(input: {
  readonly preview: boolean;
  readonly client: Pick<StudioClient, "query"> | null;
  readonly sessionId: string | undefined;
  readonly liveSessionId: string | undefined;
  readonly liveAgents: readonly StudioAgentSnapshot[] | undefined;
}): PersistedSessionAgentsResult {
  const idle = input.preview || input.client === null || input.sessionId === undefined;
  const cached = !idle ? getConnectionCached<{ agents: readonly StudioAgentSnapshot[] }>(input.client!, "session.agents.list", { sessionId: input.sessionId }) : undefined;
  const [persisted, setPersisted] = useState<readonly StudioAgentSnapshot[]>(cached?.agents ?? []);
  const [ready, setReady] = useState(idle || !!cached);
  const [seen, setSeen] = useState({ sessionId: input.sessionId, client: input.client, preview: input.preview });
  const [recent, setRecent] = useState<RecentModels>(() => new Map());
  const liveForView = !input.preview && input.liveSessionId === input.sessionId ? input.liveAgents : undefined;
  const next = useMemo(() => liveForView ? rememberModels(recent, liveForView) : recent, [recent, liveForView]);
  if (seen.sessionId !== input.sessionId || seen.client !== input.client || seen.preview !== input.preview) {
    setSeen({ sessionId: input.sessionId, client: input.client, preview: input.preview });
    setPersisted(cached?.agents ?? []);
    setRecent(new Map());
    setReady(idle || !!cached);
  } else if (next !== recent) {
    setRecent(next);
  }

  // Re-read on a new missing model or a park transition, never on token or activity ticks.
  const missing = useMemo(() => (liveForView ?? [])
    .filter(agent => agent.kind !== "main" && !hasResolvedModel(agent.resolvedModel))
    .map(agent => JSON.stringify([agent.agentId, agent.generation, agent.status === "parked"]))
    .sort().join("\n"), [liveForView]);
  const previousRead = useRef<typeof seen & { missing: string } | null>(null);
  useEffect(() => {
    const { client, sessionId, preview } = input;
    if (preview || client === null || sessionId === undefined) {
      previousRead.current = null;
      return;
    }
    const last = previousRead.current;
    const refresh = !!missing && last?.client === client && last.sessionId === sessionId && last.missing !== missing;
    previousRead.current = { client, sessionId, preview, missing };
    let cancelled = false;
    void readConnectionCached(client, "session.agents.list", { sessionId },
      () => client.query("session.agents.list", { sessionId: sessionId as SessionId }), 3_000, refresh)
      .then((result) => {
        if (!cancelled) setPersisted(result.agents);
      })
      .catch(() => {
        // A failed refresh must not discard the last successful archive read.
      })
      .finally(() => {
        if (!cancelled) setReady(true);
      });
    return () => {
      cancelled = true;
    };
  }, [input.preview, input.sessionId, input.client, missing]);
  const agents = useMemo(() => mergeAgentRosters(liveForView, persisted, recent), [liveForView, persisted, recent]);
  return { agents, ready };
}
