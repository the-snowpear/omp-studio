import { describe, expect, it } from "vitest";
import type { AgentId, StudioAgentSnapshot } from "@omp-studio/studio-protocol";
import { mergeAgentRosters } from "./persistedSessionAgents";

function snapshot(overrides: Partial<StudioAgentSnapshot> = {}): StudioAgentSnapshot {
  return {
    agentId: "NodeHelios",
    generation: 1,
    kind: "sub",
    displayName: "NodeHelios",
    status: "parked",
    updatedAt: "2026-08-29T09:05:15.000Z",
    hasLiveSession: false,
    hasTranscript: true,
    unreadCount: 0,
    activeJobIds: [],
    ...overrides,
  } as StudioAgentSnapshot;
}

const ARCHIVED_USAGE = { tokens: 12_600, requests: 9, tools: 14, cost: 0.51, durationMs: 480_000, durationKind: "span" };

describe("mergeAgentRosters", () => {
  it("fills usage and startedAt from the archive when the live row lost them", () => {
    const merged = mergeAgentRosters(
      [snapshot({ displayName: "NodeHelios (live)" })],
      [snapshot({ startedAt: "2026-08-29T08:57:15.000Z", usage: ARCHIVED_USAGE })],
    );
    expect(merged).toHaveLength(1);
    expect(merged[0]).toMatchObject({
      displayName: "NodeHelios (live)",
      startedAt: "2026-08-29T08:57:15.000Z",
      usage: ARCHIVED_USAGE,
    });
  });

  it("never lets the archive overwrite live measurements", () => {
    const liveUsage = { tokens: 30, requests: 2, tools: 1, cost: 0.01, durationMs: 9000, durationKind: "active" };
    const merged = mergeAgentRosters(
      [snapshot({ status: "running", hasLiveSession: true, startedAt: "2026-08-29T09:00:00.000Z", usage: liveUsage })],
      [snapshot({ startedAt: "2026-08-29T08:57:15.000Z", usage: ARCHIVED_USAGE })],
    );
    expect(merged[0]).toMatchObject({
      status: "running",
      startedAt: "2026-08-29T09:00:00.000Z",
      usage: liveUsage,
    });
  });

  it("keeps archive-only rows and drops the persisted main agent", () => {
    const merged = mergeAgentRosters(
      [snapshot({ agentId: "NodeValkyrie" as AgentId, displayName: "NodeValkyrie" })],
      [snapshot({ agentId: "main" as AgentId, kind: "main", displayName: "main" }), snapshot({ usage: ARCHIVED_USAGE })],
    );
    expect(merged.map((agent) => agent.agentId).sort()).toEqual(["NodeHelios", "NodeValkyrie"]);
  });

  it("preserves persisted resolvedModel when it is the only missing field on the live row", () => {
    const live = snapshot({
      displayName: "NodeHelios (live)",
      status: "running",
      hasLiveSession: true,
      summary: "Investigating cache",
      unreadCount: 2,
      activeJobIds: ["job-1" as StudioAgentSnapshot["activeJobIds"][number]],
    });
    const merged = mergeAgentRosters(
      [live],
      [snapshot({
        displayName: "NodeHelios (archived)",
        status: "parked",
        hasLiveSession: false,
        summary: "Old summary",
        unreadCount: 0,
        activeJobIds: [],
        resolvedModel: "example/model:high",
      })],
    );
    expect(merged).toHaveLength(1);
    expect(merged[0]).toEqual({ ...live, resolvedModel: "example/model:high", modelFromHistory: true });
  });

  it("does not borrow a previous generation's model by name, but recognizes a revived transcript", () => {
    const startedAt = "2026-08-29T08:57:15.000Z";
    const archived = snapshot({ resolvedModel: "example/old", startedAt });
    const live = snapshot({ generation: 3 as StudioAgentSnapshot["generation"] });
    expect(mergeAgentRosters([live], [archived])[0]?.resolvedModel).toBeUndefined();
    expect(mergeAgentRosters([{ ...live, startedAt }], [archived])[0]).toMatchObject({
      resolvedModel: "example/old", modelFromHistory: true,
    });
  });

  it("fills persisted resolvedModel alongside usage and when the live value is empty or blank", () => {
    const withUsage = mergeAgentRosters(
      [snapshot({ displayName: "NodeHelios (live)" })],
      [snapshot({ resolvedModel: "example/model:high", usage: ARCHIVED_USAGE })],
    );
    expect(withUsage[0]).toMatchObject({
      displayName: "NodeHelios (live)",
      resolvedModel: "example/model:high",
      usage: ARCHIVED_USAGE,
    });

    const withEmptyLiveModel = mergeAgentRosters(
      [snapshot({ resolvedModel: "" })],
      [snapshot({ resolvedModel: "example/model:high" })],
    );
    expect(withEmptyLiveModel[0]?.resolvedModel).toBe("example/model:high");

    const withBlankLiveModel = mergeAgentRosters(
      [snapshot({ resolvedModel: "   " })],
      [snapshot({ resolvedModel: "example/model:high" })],
    );
    expect(withBlankLiveModel[0]?.resolvedModel).toBe("example/model:high");
  });

  it("keeps an explicit live resolvedModel and reflects later model switches", () => {
    const archived = snapshot({ resolvedModel: "example/old-model:high" });
    const initial = mergeAgentRosters(
      [snapshot({ status: "running", hasLiveSession: true, resolvedModel: "example/live-model:medium" })],
      [archived],
    );
    expect(initial[0]?.resolvedModel).toBe("example/live-model:medium");

    const switched = mergeAgentRosters(
      [snapshot({ status: "running", hasLiveSession: true, resolvedModel: "example/switched-model:xhigh" })],
      [archived],
    );
    expect(switched[0]?.resolvedModel).toBe("example/switched-model:xhigh");
    expect(switched[0]?.modelFromHistory).toBeUndefined();
  });

  it("leaves resolvedModel unset or empty cleanly when neither side has a valid model", () => {
    const neither = mergeAgentRosters([snapshot()], [snapshot()]);
    expect(neither[0]?.resolvedModel).toBeUndefined();

    const blankArchived = mergeAgentRosters([snapshot()], [snapshot({ resolvedModel: "   " })]);
    expect(blankArchived[0]?.resolvedModel).toBeUndefined();

    const emptyLiveAndBlankArchived = mergeAgentRosters(
      [snapshot({ resolvedModel: "" })],
      [snapshot({ resolvedModel: "   " })],
    );
    expect(emptyLiveAndBlankArchived[0]?.resolvedModel).toBe("");
  });

  it("reconciles modelIsFallback with persisted resolvedModel when filling a missing live model", () => {
    const cleared = mergeAgentRosters(
      [snapshot({ modelIsFallback: true })],
      [snapshot({ resolvedModel: "example/model:high" })],
    );
    expect(cleared[0]?.resolvedModel).toBe("example/model:high");
    expect("modelIsFallback" in cleared[0]!).toBe(false);

    const copied = mergeAgentRosters(
      [snapshot()],
      [snapshot({ resolvedModel: "example/fallback:high", modelIsFallback: true })],
    );
    expect(copied[0]).toMatchObject({
      resolvedModel: "example/fallback:high",
      modelIsFallback: true,
    });

    const explicitLive = mergeAgentRosters(
      [snapshot({ resolvedModel: "example/live:medium" })],
      [snapshot({ resolvedModel: "example/fallback:high", modelIsFallback: true })],
    );
    expect(explicitLive[0]?.resolvedModel).toBe("example/live:medium");
    expect("modelIsFallback" in explicitLive[0]!).toBe(false);
  });
});
