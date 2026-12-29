import { useCallback, useEffect, useRef, useState } from "react";
import type { ClientBootstrap, StudioClient } from "@omp-studio/client-contract";
import type { AgentModelInspection } from "@omp-studio/studio-protocol";
import { useSurfaceDocument } from "../dock/SurfaceContext";
import { waitReceipt } from "../hostError";
import { usePreviewMode } from "../preview/PreviewContext";
import { previewAgentModel } from "../preview/agentModelPreview";

const POLL_MS = 3000;

export type AgentModelChange = "agent.model.set" | "agent.effort.set";

export interface AgentModelSource {
  client?: StudioClient | undefined;
  sessionId?: string | undefined;
  agentId: string;
  available: boolean;
  capabilities?: ClientBootstrap["capabilityManifest"] | undefined;
  running: boolean;
  /** The model the roster reports. A new one means a switch or a fallback, so it is read again at once. */
  model?: string | undefined;
  previewSaved?: boolean;
}

export interface AgentModelState {
  enabled: boolean;
  data: AgentModelInspection | undefined;
  failure: { action: "inspect" | "change"; cause: unknown } | undefined;
  changing: boolean;
  change: (kind: AgentModelChange, value: string) => Promise<void>;
  refresh: () => void;
}

type ChangeListener = (client: StudioClient, sessionId: string, next: AgentModelInspection) => void;
/** An idle agent is not polled, so a switch made in one view is handed to every other view of that agent. */
const changeListeners = new Set<ChangeListener>();

/**
 * One agent's models and thinking levels, read from its own session. Reads only
 * while `active`, and repeats only while the agent runs, so the roster is never
 * polled. A reading belongs to one agent on one connection: it is dropped when
 * either changes, never shown for the next one.
 */
export function useAgentModelInspection(
  { client, sessionId, agentId, available, capabilities, running, model, previewSaved = false }: AgentModelSource,
  active: boolean,
): AgentModelState {
  const { preview } = usePreviewMode();
  const surface = useSurfaceDocument();
  const [data, setData] = useState<AgentModelInspection>();
  const [failure, setFailure] = useState<AgentModelState["failure"]>();
  const [changing, setChanging] = useState(false);
  const [serial, setSerial] = useState(0);
  /** Bumped whenever a reading in flight stops being current. */
  const epoch = useRef(0);
  /** Bumped whenever the hook moves on to another agent or connection. */
  const owner = useRef(0);
  const enabled = preview || !!(client && sessionId && available && capabilities?.capabilities.some(
    row => row.id === "agent.model.inspect" && row.grade !== "unavailable",
  ));

  useEffect(() => {
    owner.current++;
    setData(undefined);
    setFailure(undefined);
  }, [client, sessionId, agentId, enabled, preview]);

  useEffect(() => {
    if (preview || !enabled) return;
    const listener: ChangeListener = (owner, session, next) => {
      if (owner !== client || session !== sessionId || next.agentId !== agentId) return;
      epoch.current++;
      setData(next);
      setFailure(undefined);
    };
    changeListeners.add(listener);
    return () => { changeListeners.delete(listener); };
  }, [client, sessionId, agentId, enabled, preview]);

  useEffect(() => {
    if (!enabled || !active) return;
    if (preview) {
      setData(current => current ?? previewAgentModel(agentId, model, previewSaved));
      return;
    }
    let reading = false;
    const load = async () => {
      if (reading || surface.hidden) return;
      reading = true;
      const current = epoch.current;
      try {
        const handle = await client!.command("agent.model.inspect", { sessionId: sessionId!, agentId });
        const next = (await waitReceipt<{ result: AgentModelInspection }>(client!, handle.requestId)).result;
        if (current !== epoch.current) return;
        setData(next);
        setFailure(undefined);
      } catch (cause) {
        if (current === epoch.current) setFailure({ action: "inspect", cause });
      } finally {
        reading = false;
      }
    };
    void load();
    const timer = running ? setInterval(() => void load(), POLL_MS) : undefined;
    const onVisibility = () => void load();
    surface.addEventListener("visibilitychange", onVisibility);
    return () => {
      epoch.current++;
      clearInterval(timer);
      surface.removeEventListener("visibilitychange", onVisibility);
    };
  }, [client, sessionId, agentId, enabled, active, preview, model, previewSaved, running, serial, surface]);

  const change = async (kind: AgentModelChange, value: string) => {
    if (!data) return;
    if (preview) {
      setData({ ...data, ...(kind === "agent.model.set"
        ? { selectedModel: value, servingModel: value, usingFallback: false }
        : { configuredThinking: value, effectiveThinking: value === "auto" ? "high" : value }) });
      return;
    }
    const current = owner.current;
    setChanging(true);
    setFailure(undefined);
    try {
      const target = { sessionId: sessionId!, agentId };
      const handle = kind === "agent.model.set"
        ? await client!.command(kind, { ...target, model: value })
        : await client!.command(kind, { ...target, effort: value });
      const next = (await waitReceipt<{ result: AgentModelInspection }>(client!, handle.requestId)).result;
      for (const listener of changeListeners) listener(client!, target.sessionId, next);
    } catch (cause) {
      if (current === owner.current) setFailure({ action: "change", cause });
    } finally {
      setChanging(false);
    }
  };

  return {
    enabled,
    // Effects clear the last agent's reading after paint; never hand it out in between.
    data: enabled && data?.agentId === agentId ? data : undefined,
    failure: enabled ? failure : undefined,
    changing,
    change,
    refresh: useCallback(() => setSerial(value => value + 1), []),
  };
}

/**
 * The level the agent is thinking at now. Undefined whenever that is not known:
 * a parked agent only has its saved configuration, a failed read proves nothing,
 * and a model without reasoning has no level.
 */
export function liveThinking({ data, failure }: AgentModelState): { auto: boolean; level: string | undefined } | undefined {
  if (data?.source !== "live" || failure?.action === "inspect" || data.thinkingLevels?.length === 0) return undefined;
  const auto = data.configuredThinking === "auto";
  return auto || data.effectiveThinking !== undefined ? { auto, level: data.effectiveThinking } : undefined;
}
