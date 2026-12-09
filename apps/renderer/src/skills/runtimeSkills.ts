import type { StudioClient } from "@omp-studio/client-contract";
import { useEffect } from "react";
import type { ExtensibilityReadModel } from "@omp-studio/client-contract";
import type { ManagedSkillRecord, RuntimeSkillIdentity } from "@omp-studio/studio-protocol";
import { skillToPreview } from "../extensibilityMap";
import { waitReceipt } from "../hostError";
import type { SkillPreview } from "../skillsPreview";
const cache = new WeakMap<StudioClient, Map<string, { at: number; value: Promise<RuntimeSkillIdentity[]> }>>();
const listeners = new WeakMap<StudioClient, Set<() => void>>();

export function invalidateRuntimeSkills(client: StudioClient): void {
  cache.delete(client);
  for (const listener of listeners.get(client) ?? []) listener();
}

export function useRuntimeSkillsRefresh(client: StudioClient, refresh: () => void): void {
  useEffect(() => {
    let subscriptions = listeners.get(client);
    if (!subscriptions) {
      subscriptions = new Set();
      listeners.set(client, subscriptions);
    }
    subscriptions.add(refresh);
    return () => { subscriptions.delete(refresh); };
  }, [client, refresh]);
}

export function loadRuntimeSkills(client: StudioClient, sessionId: string): Promise<RuntimeSkillIdentity[]> {
  let entries = cache.get(client);
  if (!entries) {
    entries = new Map();
    cache.set(client, entries);
  }
  const found = entries.get(sessionId);
  if (found && Date.now() - found.at < 15000) return found.value;
  const value = (async () => {
    const handle = await client.command("session.skills.list", { sessionId });
    const { result } = await waitReceipt<{ result: { skills: RuntimeSkillIdentity[] } }>(client, handle.requestId);
    return result.skills;
  })();
  entries.delete(sessionId);
  if (entries.size >= 20) {
    const oldest = entries.keys().next().value;
    if (oldest !== undefined) entries.delete(oldest);
  }
  entries.set(sessionId, { at: Date.now(), value });
  void value.catch(() => {
    if (entries.get(sessionId)?.value === value) entries.delete(sessionId);
  });
  return value;
}

export function runtimeSkillToPreview(skill: RuntimeSkillIdentity, model: ExtensibilityReadModel): SkillPreview {
  const matches = model.skills.filter(row => row.name === skill.name && (!skill.scope || row.scope === skill.scope));
  const source = skill.learned
    ? (model.managedSkills ?? model.skills).find(row => row.name === skill.name && row.sourceKind === "managed")
    : matches.length === 1 && !skill.conflict ? matches[0] : undefined;
  const managedScope = source?.scope === "workspace" ? "project" : source?.scope === "global" ? "user" : undefined;
  return {
    kind: "skill", name: skill.name,
    desc: skill.description,
    ...(skill.conflict ? { conflict: true } : {}),
    src: [skill.namespace, skill.source].filter(Boolean).join(" · "),
    scope: skill.learned || source?.sourceKind === "managed" ? "learned" : skill.scope ?? "runtime", path: skill.path ?? "", enabled: source?.enabled ?? true,
    ...(managedScope && { managedScope }),
    ...((skill.learned || source?.sourceKind === "managed") && { learned: true }),
    ...(source?.provenance && { provenance: source.provenance }),
    loaded: true, session: true,
  };
}

function withManagedScope(skill: SkillPreview): SkillPreview {
  const managedScope = skill.scope === "workspace" ? "project" : skill.scope === "global" ? "user" : undefined;
  return managedScope ? { ...skill, managedScope } : skill;
}

function matchesRuntimeIdentity(skill: SkillPreview, identity: RuntimeSkillIdentity): boolean {
  if (identity.scope === undefined || skill.scope === identity.scope) return true;
  if (identity.learned && skill.learned) return true;
  // Host classifies user-level plugin and managed skills as "builtin", while
  // Runtime classifies them by _source.level ("global" / "runtime").
  if (skill.scope === "builtin" && (identity.scope === "global" || identity.scope === "runtime")) return true;
  return false;
}

/** Keep the Host's discovered inventory visible and overlay the facts from the
 * current Runtime. A configured skill is still useful in the capability list
 * when this particular session has not loaded it yet. Runtime-only identities
 * (for example built-ins) remain visible as additional rows.
 */
export function mergeRuntimeSkills(
  model: ExtensibilityReadModel,
  identities: readonly RuntimeSkillIdentity[],
): SkillPreview[] {
  const configured = model.skills.map(skill => withManagedScope(skillToPreview(skill)));
  const used = new Set<number>();
  const byName = new Map<string, number[]>();
  configured.forEach((skill, index) => {
    const indices = byName.get(skill.name) ?? [];
    indices.push(index);
    byName.set(skill.name, indices);
  });

  const runtimeOnly: SkillPreview[] = [];
  for (const identity of identities) {
    const nameIndices = (byName.get(identity.name) ?? []).filter(index => !used.has(index));
    const exactCandidates = nameIndices.filter(index => {
      const skill = configured[index]!;
      return identity.scope === undefined || skill.scope === identity.scope;
    });
    const candidates = exactCandidates.length > 0
      ? exactCandidates
      : nameIndices.filter(index => matchesRuntimeIdentity(configured[index]!, identity));
    const matched = !identity.conflict && candidates.length === 1 ? candidates[0] : undefined;
    if (matched !== undefined) {
      used.add(matched);
      const base = configured[matched]!;
      configured[matched] = {
        ...base,
        desc: base.desc || identity.description,
        ...(identity.path ? { path: identity.path } : {}),
        loaded: true,
        session: true,
      };
    } else {
      runtimeOnly.push(runtimeSkillToPreview(identity, model));
    }
  }

  return [...configured, ...runtimeOnly];
}

export async function loadLearnedSkills(client: StudioClient, model: ExtensibilityReadModel, sessionId?: string): Promise<SkillPreview[]> {
  const configured = (model.managedSkills ?? model.skills.filter(skill => skill.sourceKind === "managed")).map(skillToPreview);
  if (!sessionId) return configured;
  const handle = await client.command("skills.managed.list", { sessionId });
  const { result } = await waitReceipt<{ result: { skills: ManagedSkillRecord[] } }>(client, handle.requestId);
  const byName = new Map(configured.map(skill => [skill.name, skill]));
  return result.skills.map(skill => {
    const host = byName.get(skill.name);
    const provenance = skill.provenance && host?.provenance?.generator === skill.provenance.generator
      && host.provenance.updated === skill.provenance.updated ? host.provenance : skill.provenance;
    return {
      kind: "skill", name: skill.name, desc: skill.description, learned: true,
      ...(provenance ? { provenance } : {}),
      scope: "learned", src: "", path: "", enabled: host?.enabled ?? true, loaded: false, session: false,
    };
  });
}
