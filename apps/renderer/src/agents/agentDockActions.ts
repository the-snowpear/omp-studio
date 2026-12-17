import type { StudioAgentSnapshot } from "@omp-studio/studio-protocol";
import type { SubagentHubTarget } from "../conversation/subagentMeta";
import type { DockStore } from "../dock/store";
import { agentPanelId } from "../dock/types";

// The Dock stores the catalog callback in its next context value. Build the
// callback outside the workbench render so it cannot retain the previous context.
export function agentDockActions(store: DockStore, scope: string, parentSessionId: string | undefined, agents: readonly StudioAgentSnapshot[]) {
  const openAgentDetail = (target: SubagentHubTarget) => {
    const agent = agents.find(item => item.agentId === target.agentId);
    store.dispatch({
      type: "agent-open",
      panel: agentPanelId(scope, target.agentId),
      descriptor: {
        scope,
        target: {
          ...target,
          ...(agent?.resolvedModel === undefined ? {} : { resolvedModel: agent.resolvedModel }),
          ...(parentSessionId === undefined ? {} : { parentSessionId }),
        },
      },
    });
  };
  const openAgentFromCatalog = (agentId: string) => {
    const agent = agents.find(item => item.agentId === agentId);
    openAgentDetail({
      agentId,
      ...(agent?.displayName === undefined ? {} : { displayName: agent.displayName }),
      ...(agent?.assignment === undefined ? {} : { task: agent.assignment }),
    });
  };
  return { openAgentDetail, openAgentFromCatalog };
}
