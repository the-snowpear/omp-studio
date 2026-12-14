import type { ComposerMentionItem, SessionKind, StudioAgentSnapshot } from "@omp-studio/studio-protocol";
import { parseSessionUri } from "./sessionReference";
import type { MentionCandidate, MentionScope } from "./types";

/** `@mcp:` was renamed to `@int:` in v19.5.0; the old prefix still resolves to the same scope. */
export const MENTION_SCOPES = ["files", "models", "agents", "skills", "chat", "vcs", "int", "ssh", "secrets"] as const;
const CHAT_MENTION_SCOPES = ["files", "models", "chat", "secrets"] as const;

export function composerMentionScopes(kind: SessionKind): readonly MentionScope[] {
  return kind === "chat" ? CHAT_MENTION_SCOPES : MENTION_SCOPES;
}

const NAMESPACE: Record<MentionScope, string> = {
  files: "file:",
  models: "m:",
  agents: "agent:",
  skills: "skill:",
  chat: "chat:",
  vcs: "git:",
  int: "int:",
  mcp: "mcp:",
  ssh: "ssh:",
  secrets: "s:",
};
export const DEPRECATED_MENTION_PREFIX = "mcp:";

/** True while the query still uses the old `@mcp:` namespace. */
export function isDeprecatedMentionQuery(query: string): boolean {
  return query.startsWith(DEPRECATED_MENTION_PREFIX);
}

/** Prefix completion is local so an empty catalog or a slow connection never hides it. */
export function mentionShortcuts(query: string, modern: boolean, zh: boolean, kind: SessionKind = "agent"): MentionCandidate[] {
  if (!query || query.includes(":")) return [];
  const needle = query.toLowerCase();
  const scopes = composerMentionScopes(kind).map(scope => !modern && scope === "int" ? "mcp" as const : scope);
  return scopes.flatMap(category => {
    if (kind === "chat" && category === "files") return [];
    const prefix = NAMESPACE[category];
    const legacy = category === "int" && DEPRECATED_MENTION_PREFIX.startsWith(needle);
    if (!legacy && !prefix.startsWith(needle)) return [];
    return [{
      kind: "file" as const, category, id: `scope:${category}`, namespaceShortcut: true,
      label: legacy ? "@mcp: → @int:" : `@${prefix}`, insertText: `@${prefix}`,
      detail: legacy ? (zh ? "集成已更名 · 补全为 @int:" : "Integrations renamed · complete as @int:")
        : (zh ? "进入分类" : "Search category"),
    }];
  });
}

/** `mcp:github` → `int:github`, keeping the search text and caret meaning. */
export function canonicalMentionQuery(query: string): string {
  return isDeprecatedMentionQuery(query) ? `${NAMESPACE.int}${query.slice(DEPRECATED_MENTION_PREFIX.length)}` : query;
}

export function mentionScope(query: string): MentionScope | undefined {
  if (query.startsWith("file://")) return undefined;
  if (isDeprecatedMentionQuery(query)) return "int";
  return MENTION_SCOPES.find(scope => NAMESPACE[scope] && query.startsWith(NAMESPACE[scope]));
}

export function mentionSearch(query: string): string {
  if (isDeprecatedMentionQuery(query)) return query.slice(DEPRECATED_MENTION_PREFIX.length);
  const scope = mentionScope(query);
  return scope ? query.slice(NAMESPACE[scope].length) : query;
}

export function scopedMentionQuery(scope: MentionScope, query: string): string {
  return `${NAMESPACE[scope]}${mentionSearch(query)}`;
}

export function mentionCategory(item: MentionCandidate): MentionScope {
  return item.category ?? ({ model: "models", agent: "agents", session: "chat", secret: "secrets", skill: "skills", file: "files", dir: "files" } as const)[item.kind];
}

/** Group candidates by first-seen category so visual list order matches keyboard activeIndex. */
export function orderMentionCandidates(items: readonly MentionCandidate[]): MentionCandidate[] {
  if (items.length <= 1) return [...items];
  const buckets = new Map<MentionScope, MentionCandidate[]>();
  for (const item of items) {
    const category = mentionCategory(item);
    const list = buckets.get(category);
    if (list) list.push(item);
    else buckets.set(category, [item]);
  }
  const ordered: MentionCandidate[] = [];
  for (const list of buckets.values()) ordered.push(...list);
  return ordered;
}

function parseFileInsertPath(insertText: string, directory?: boolean): string {
  let raw = insertText.startsWith("@") ? insertText.slice(1) : insertText;
  if (raw.startsWith('"')) {
    raw = raw.slice(1);
    if (raw.endsWith('"')) raw = raw.slice(0, -1);
  } else if (raw.startsWith("'") && raw.endsWith("'")) {
    raw = raw.slice(1, -1);
  }
  if (directory) raw = raw.replace(/\/+$/u, "");
  return raw;
}

export function nativeMentionCandidate(item: ComposerMentionItem): MentionCandidate {
  if (item.namespaceShortcut) {
    return {
      id: item.id,
      label: item.label,
      kind: "file",
      category: item.category,
      insertText: item.insertText,
      namespaceShortcut: true,
      appendSpace: false,
      ...(item.detail ? { detail: item.detail } : {}),
    };
  }
  if (item.category === "files") {
    const path = parseFileInsertPath(item.insertText, item.directory);
    return {
      id: item.id,
      label: item.label,
      kind: item.directory ? "dir" : "file",
      category: "files",
      path,
      insertText: item.insertText,
      ...(item.directory || item.appendSpace === false ? { appendSpace: false } : {}),
      ...(item.detail ? { detail: item.detail } : {}),
      ...(item.status ? { status: item.status } : {}),
    };
  }
  if (item.category === "models" && item.insertText.startsWith("^")) {
    const selector = item.insertText.slice(1);
    return {
      id: item.id,
      label: item.label,
      kind: "model",
      category: "models",
      name: selector,
      insertText: item.insertText,
      ...(item.detail ? { detail: item.detail } : {}),
      ...(item.status ? { status: item.status } : {}),
      atom: { type: "model", selector, name: item.label },
    };
  }
  if (item.category === "secrets" && item.insertText.startsWith("@s:")) {
    const name = item.insertText.slice(3);
    return {
      id: item.id,
      label: item.label,
      kind: "secret",
      category: "secrets",
      name,
      insertText: item.insertText,
      ...(item.detail ? { detail: item.detail } : {}),
      ...(item.status ? { status: item.status } : {}),
    };
  }
  const url = item.insertText;
  const isAgent = url.startsWith("agent://");
  const isSession = parseSessionUri(url) !== undefined;
  const rest = isAgent ? url.slice("agent://".length) : "";
  const localAgent = isAgent && !!rest && rest !== "all" && !/^\d+$/u.test(rest) && !rest.includes("/");
  return {
    id: item.id,
    label: item.label,
    kind: isAgent ? "agent" : isSession ? "session" : item.directory ? "dir" : "file",
    category: item.category,
    insertText: url,
    ...(item.appendSpace === false ? { appendSpace: false } : {}),
    ...(item.detail ? { detail: item.detail } : {}),
    ...(item.status ? { status: item.status } : {}),
    ...(item.capabilityActivation ? { capability: item.capabilityActivation } : {}),
    atom: {
      type: "mention",
      url,
      category: item.category,
      label: item.label,
      ...(localAgent ? { agent: rest } : {}),
    },
  };
}

export function isAddressableLocalAgent(agent: StudioAgentSnapshot): boolean {
  if (agent.kind === "main" || agent.kind === "advisor" || agent.peer || agent.readOnly) return false;
  if (agent.status === "aborted" || agent.status === "released") return false;
  if (agent.status === "parked" && (agent.isolated === true || agent.canRevive === false)) return false;
  return true;
}

export function localAgentMentions(agents: readonly StudioAgentSnapshot[], query: string): MentionCandidate[] {
  const needle = mentionSearch(query).toLowerCase();
  const category = mentionScope(query) === "chat" ? "chat" : "agents";
  return agents
    .filter(agent => isAddressableLocalAgent(agent) && `${agent.displayName} ${agent.agentId}`.toLowerCase().includes(needle))
    .map(agent => ({
      kind: "agent",
      category,
      id: `local-agent:${agent.agentId}`,
      label: agent.displayName,
      status: agent.status,
      insertText: `agent://${agent.agentId}`,
      atom: { type: "mention", url: `agent://${agent.agentId}`, category: "chat", label: agent.displayName, agent: agent.agentId },
    }));
}
