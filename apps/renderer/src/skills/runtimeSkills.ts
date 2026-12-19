import { skillFileId, type ExtensibilityReadModel, type SkillRecord, type StudioClient } from "@omp-studio/client-contract";
import { useEffect } from "react";
import type { RuntimeSkillIdentity } from "@omp-studio/studio-protocol";
import { skillToPreview } from "../extensibilityMap";
import { readWorkbench } from "../workbenchRead";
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
  const value = readWorkbench(client, "session.skills.list", { sessionId }).then(result => result.skills);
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

function uniqueLegacySkill<T extends { name: string; scope?: string | undefined }>(
  skill: RuntimeSkillIdentity,
  rows: readonly T[],
): T | undefined {
  if (skill.conflict || skill.learned) return undefined;
  const matches = rows.filter(row => row.name === skill.name && (!skill.scope || row.scope === skill.scope));
  return matches.length === 1 ? matches[0] : undefined;
}

export function runtimeSkillToPreview(skill: RuntimeSkillIdentity, model?: ExtensibilityReadModel): SkillPreview {
  const fileId = skill.path ? skillFileId(skill.path) : undefined;
  const byFile = fileId
    ? model?.skills.find(row => row.fileId === fileId) ?? model?.managedSkills?.find(row => row.fileId === fileId)
    : undefined;
  const hasFileIds = model?.skills.some(row => row.fileId !== undefined) ?? false;
  const source = byFile ?? (skill.learned
    ? (model?.managedSkills ?? model?.skills)?.find(row => row.name === skill.name && row.sourceKind === "managed")
    : model && !hasFileIds ? uniqueLegacySkill(skill, model.skills) : undefined);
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

/** Only older Hosts without file identities can fall back to name and scope. */
export function mergeRuntimeSkills(
  model: ExtensibilityReadModel,
  identities: readonly RuntimeSkillIdentity[],
): SkillPreview[] {
  const configured = model.skills.map(skillToPreview);
  const byFile = new Map(configured.flatMap(row => row.fileId ? [[row.fileId, row] as const] : []));
  const legacy = byFile.size === 0;
  const legacyIdentities = legacy ? identities.filter(item => !item.conflict && !item.learned) : [];
  const runtimeOnly: SkillPreview[] = [];
  for (const identity of identities) {
    let row: SkillPreview | undefined;
    if (legacy) {
      const match = uniqueLegacySkill(identity, configured);
      if (match && !match.loaded && uniqueLegacySkill(identity, legacyIdentities)) row = match;
    } else if (identity.path) {
      const fileId = skillFileId(identity.path);
      row = byFile.get(fileId);
      if (row) byFile.delete(fileId);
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
  const result = await readWorkbench(client, "skills.managed.list", { sessionId });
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
