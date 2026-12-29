import { useEffect } from "react";
import { useOwnerState } from "../conversationWorkspace/SessionSurface";
import type { ClientState } from "@omp-studio/client";
import type { StudioClient } from "@omp-studio/client-contract";

type StateSource = StudioClient & {
  getState?: () => ClientState;
  onState?: (listener: (state: ClientState) => void) => () => void;
};

export function modelConnection(state: ClientState | undefined) {
  const sessionId = state?.entities.snapshot?.sessionId;
  return {
    sessionId,
    modelCatalogRevision: state?.entities.snapshot?.modelCatalogRevision,
    workspaceId: (sessionId && state?.entities.residents?.residents.find(row => row.sessionId === sessionId)?.workspaceId) || state?.connection.selected?.workspaceId,
    runtimeStatus: state?.connection.runtime?.status,
    capabilities: state?.connection.capabilityManifest ?? undefined,
  };
}

export function useModelConnection(active: StateSource, target: { id: string | null; localClient?: StateSource }) {
  // Local conversations own their Runtime. SSH and WSL edit the local machine's configuration.
  const client = target.id === null ? active : target.localClient ?? active;
  const [selection, setSelection] = useOwnerState(client, () => ({ client, ...modelConnection(client.getState?.()) }));
  useEffect(() => {
    let previous = selection;
    const update = (state: ClientState | undefined) => {
      const next = modelConnection(state);
      if (previous.sessionId === next.sessionId && previous.workspaceId === next.workspaceId &&
          previous.modelCatalogRevision === next.modelCatalogRevision &&
          previous.runtimeStatus === next.runtimeStatus && previous.capabilities === next.capabilities) return;
      previous = { client, ...next };
      setSelection(previous);
    };
    const unsubscribe = client.onState?.(update);
    update(client.getState?.());
    return unsubscribe;
  }, [client]);
  return selection;
}
