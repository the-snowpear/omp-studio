import { SUBAGENT_SLASH_COMMAND_KINDS } from "@omp-studio/studio-protocol";
import { parseSlashDraft, typedSlashSource, visibleSlashCatalog, type StudioSlashCommand } from "../composer/commands";
import type { ComposerSnapshot, PromptImage } from "../composer/types";
import type { ConversationState } from "./conversationViewModel";

/** Roster fields the inspect composer needs; matches Agent Hub `caps.chat`. */
export type SubagentComposerAgent = {
  readonly agentId: string;
  readonly displayName?: string;
  readonly kind: string;
  readonly status: string;
  readonly readOnly?: boolean;
  readonly generation?: number;
  readonly allowedSlashCommands?: readonly string[];
};

const TERMINAL_STATUS = new Set(["aborted", "failed", "released"]);

/**
 * Whether the inspect / Hub conversation pane may render a ChipComposer.
 * Preview is display-only unless `previewComposer` is on (Hub chat preview);
 * that path still never writes Host.
 */
export function subagentComposerVisible(input: {
  readonly preview: boolean;
  readonly previewComposer?: boolean;
  readonly runtimeConnected: boolean;
  readonly hasClient: boolean;
  readonly canSend: boolean;
  readonly agent: SubagentComposerAgent | undefined;
}): boolean {
  const agent = input.agent;
  if (agent === undefined) return false;
  if (agent.kind === "advisor" || agent.readOnly === true) return false;
  if (TERMINAL_STATUS.has(agent.status)) return false;
  if (input.preview) return input.previewComposer === true;
  if (!input.runtimeConnected || !input.hasClient || !input.canSend) return false;
  return true;
}

export function findSubagentComposerAgent<T extends SubagentComposerAgent>(
  agents: readonly T[],
  agentId: string,
): T | undefined {
  return agents.find((agent) => agent.agentId === agentId);
}

/** Live turn of THIS subagent session — not the parent `snapshot.isStreaming`. */
export function subagentTurnRunning(state: ConversationState): boolean {
  if (Object.keys(state.liveMessages).length > 0) return true;
  if (Object.keys(state.liveTools).length > 0) return true;
  return Object.keys(state.openTurnItems).length > 0;
}

/** Commands are target-scoped operations, never model prompts or main-session UI actions. */
export function subagentComposerText(snapshot: ComposerSnapshot):
  | { kind: "ready"; text: string; images?: readonly PromptImage[] }
  | { kind: "command"; command: string; args: string }
  | { kind: "empty" } {
  const text = snapshot.text.trim();
  if (text.length === 0) return { kind: "empty" };
  const draft = parseSlashDraft(typedSlashSource(snapshot.doc), visibleSlashCatalog(false));
  if (draft) return { kind: "command", command: draft.name, args: draft.args };
  if (snapshot.images.length > 0) return { kind: "ready", text, images: snapshot.images };
  return { kind: "ready", text };
}

export function subagentSlashCommands(agent?: SubagentComposerAgent): readonly string[] {
  return agent?.allowedSlashCommands?.filter(name => (SUBAGENT_SLASH_COMMAND_KINDS as readonly string[]).includes(name))
    ?? SUBAGENT_SLASH_COMMAND_KINDS;
}

export function subagentSlashCatalog(zh: boolean, agent?: SubagentComposerAgent): StudioSlashCommand[] {
  const catalog = visibleSlashCatalog(zh);
  return subagentSlashCommands(agent).map(name => {
    const native = catalog.find(item => item.name === name);
    return {
      name, aliases: native?.aliases ?? [], group: native?.group ?? "session",
      description: native?.description ?? (zh ? "在此子代理的会话中执行" : "Run in this subagent's session"),
      allowArgs: true, availability: "available", risk: "normal", select: "complete-args",
    };
  });
}
