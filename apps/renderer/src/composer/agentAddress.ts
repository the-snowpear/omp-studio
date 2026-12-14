import type { StudioAgentSnapshot } from "@omp-studio/studio-protocol";
import type { ComposerSnapshot } from "./types";
import { normalizeDoc, snapshotFromDoc } from "./serialize";
import { isAddressableLocalAgent } from "./mentionScopes";

/** Only a leading local Agent address changes the destination. Mesh links remain references. */
export function composerAgentAddress(snapshot: ComposerSnapshot, agents: readonly StudioAgentSnapshot[]) {
  const nodes = [...snapshot.doc.nodes];
  const start = nodes.findIndex(node => node.type === "chip" ? node.chip.kind !== "mode" : !!node.value.trim());
  const node = nodes[start];
  if (!node) return undefined;
  // A configured role is prompt content, even if a running worker shares its name.
  const value = node.type === "text" ? node.value : node.chip.atom?.type === "mention" ? node.chip.atom.url : "";
  const match = /^\s*agent:\/\/([^\s/]+)(?:\s+|$)/u.exec(value);
  const typed = /^\s*@([^\s]+)\s+/u.exec(value);
  const name = match?.[1] ?? typed?.[1];
  if (!name || name === "all" || /^\d+$/u.test(name)) return undefined;
  const candidate = agents.find(row => row.agentId === name || row.displayName === name);
  const agent = candidate && isAddressableLocalAgent(candidate) ? candidate : undefined;
  // An explicit agent:// destination must never silently become a main prompt.
  if (!agent && !match) return undefined;
  if (candidate && (candidate.kind === "main" || candidate.kind === "advisor" || candidate.peer)) return undefined;
  if (node.type === "chip") nodes.splice(start, 1);
  else nodes[start] = { type: "text", value: node.value.slice((match ?? typed)![0].length) };
  return {
    id: candidate?.agentId ?? name,
    label: node.type === "chip" ? node.chip.label : candidate?.displayName ?? name,
    agent,
    body: snapshotFromDoc(normalizeDoc({ nodes })),
  };
}
