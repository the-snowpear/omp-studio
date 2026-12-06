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
