import { skillFileId, type ExtensibilityReadModel, type SkillRecord, type StudioClient } from "@omp-studio/client-contract";
import { useEffect } from "react";
import type { ManagedSkillRecord, RuntimeSkillIdentity } from "@omp-studio/studio-protocol";
import { skillToPreview } from "../extensibilityMap";
import { waitReceipt } from "../hostError";
import type { SkillPreview } from "../skillsPreview";
const cache = new WeakMap<StudioClient, Map<string, { at: number; value: Promise<RuntimeSkillIdentity[]> }>>();
const listeners = new WeakMap<StudioClient, Set<() => void>>();

export function availableDraftSkill(skill: SkillRecord): boolean {
  return skill.enabled && !skill.hide && !skill.error;
}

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

export function runtimeSkillToPreview(skill: RuntimeSkillIdentity, model?: ExtensibilityReadModel): SkillPreview {
  const fileId = skill.path ? skillFileId(skill.path) : undefined;
  const byFile = fileId
    ? model?.skills.find(row => row.fileId === fileId) ?? model?.managedSkills?.find(row => row.fileId === fileId)
    : undefined;
  const hasFileIds = model?.skills.some(row => row.fileId !== undefined) ?? false;
  const matches = !byFile && !hasFileIds
    ? model?.skills.filter(row => row.name === skill.name && (!skill.scope || row.scope === skill.scope)) ?? []
    : [];
  const source = byFile ?? (skill.learned
    ? (model?.managedSkills ?? model?.skills)?.find(row => row.name === skill.name && row.sourceKind === "managed")
    : matches.length === 1 && !skill.conflict ? matches[0] : undefined);
  return {
    kind: "skill", name: skill.name,
    desc: skill.description,
    ...(skill.conflict ? { conflict: true } : {}),
    ...(source?.fileId ? { fileId: source.fileId } : {}),
    ...(source?.providerId ? { providerId: source.providerId } : {}),
    ...(source ? { hostInventory: true } : {}),
    src: [skill.namespace, skill.source].filter(Boolean).join(" · "),
    scope: skill.learned || source?.sourceKind === "managed" ? "learned" : skill.scope ?? "runtime", path: skill.path ?? "", enabled: source?.enabled ?? true,
    ...((skill.learned || source?.sourceKind === "managed") && { learned: true }),
    ...(source?.provenance && { provenance: source.provenance }),
    loaded: true, session: true,
  };
}

/** Overlay loaded facts by file, or by unambiguous name/scope on older Hosts without file IDs. */
export function mergeRuntimeSkills(
  model: ExtensibilityReadModel,
  identities: readonly RuntimeSkillIdentity[],
): SkillPreview[] {
  const configured = model.skills.map(skillToPreview);
  const byFile = new Map(configured.flatMap(row => row.fileId ? [[row.fileId, row] as const] : []));
  const legacyHost = configured.length > 0 && byFile.size === 0;
  const matchedLegacy = new Set<SkillPreview>();
  const runtimeOnly: SkillPreview[] = [];
  for (const identity of identities) {
    let row: SkillPreview | undefined;
    if (identity.path && byFile.size > 0) {
      const fileId = skillFileId(identity.path);
      row = byFile.get(fileId);
      if (row) byFile.delete(fileId);
    } else if (legacyHost && !identity.conflict && !identity.namespace) {
      const matches = configured.filter(
        candidate => !matchedLegacy.has(candidate) && candidate.name === identity.name && (!identity.scope || candidate.scope === identity.scope),
      );
      if (matches.length === 1) {
        row = matches[0];
        matchedLegacy.add(row!);
      }
    }
    if (row) {
      if (identity.path) row.path = identity.path;
      row.desc ||= identity.description;
      row.loaded = row.session = true;
      if (identity.conflict) row.conflict = true;
      if (identity.learned) row.learned = true;
      continue;
    }
    runtimeOnly.push(runtimeSkillToPreview(identity));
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
