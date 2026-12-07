import { useCallback, useMemo, useSyncExternalStore } from "react";
import type { ClientState } from "@omp-studio/client";
import type { StudioClient } from "@omp-studio/client-contract";
import { usePreviewMode } from "../preview/PreviewContext";
import { useConversationView } from "../conversationWorkspace/Context";
import { useExecutionTarget } from "../workspaces/ExecutionTargets";

export type SecretsChannel = { readonly client: Pick<StudioClient, "query">; readonly sessionId: string };

type StatefulStudioClient = StudioClient & {
  getState?(): ClientState;
  onState?(listener: (state: ClientState) => void): () => void;
};

const noopSubscribe = () => () => {};

/**
 * The channel is a session context, not an unscoped global credential client.
 * Never triggers `bootstrap()` or `openContext()` on mount or in preview mode:
 * explicit callers pass their already-scoped client directly, and ambient
 * callers (such as Settings) read the already-bootstrapped local session state.
 */
export function useSecretsChannel(explicit?: SecretsChannel | false | null, sessionId?: string, _workspaceId?: string): SecretsChannel | undefined {
  const { preview } = usePreviewMode();
  const target = useExecutionTarget();
  const view = useConversationView();
  const source = (target.id === null ? target.localClient : undefined) as StatefulStudioClient | undefined;
  const owner = sessionId ?? view?.document.ref.sessionId;
  const subscribe = useCallback(
    (listener: () => void) => (explicit === undefined && !preview && source?.onState ? source.onState(() => listener()) : noopSubscribe()),
    [explicit, preview, source],
  );
  const activeSessionId = useSyncExternalStore(
    subscribe,
    () => {
      if (explicit !== undefined || preview || !source) return undefined;
      const state = source.getState?.();
      return state?.entities.snapshot?.sessionId ?? state?.connection.selected?.sessionId ?? undefined;
    },
    () => undefined,
  );
  return useMemo(() => {
    if (explicit === false || explicit === null) return undefined;
    if (explicit) return explicit;
    if (preview || !source || !activeSessionId) return undefined;
    if (owner && owner !== activeSessionId) return undefined;
    return { client: source, sessionId: activeSessionId };
  }, [explicit, preview, source, owner, activeSessionId]);
}
